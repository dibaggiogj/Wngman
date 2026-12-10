import { checkEdgeRateLimit } from "./auth";
import {
  WORKER_USER_AGENT,
  buildCorsHeaders,
  buildEnvCacheUrl,
  errorJson,
  jsonResponse,
  normalizeAppEnv,
  normalizeWorkerStationIcao,
  toWorkerStation3,
  type WorkerEnv
} from "./types";

interface GridpointCacheEntry {
  readonly lat: number;
  readonly lon: number;
  readonly forecastHourly: string;
  readonly updatedAt: string;
}

const WX_FORCE_COOLDOWN_MS = 60_000;
const wxForceCooldownMap = new Map<string, number>();

const ALLOWED_NEXRAD_LAYERS = new Set<string>([
  "nexrad-n0q-900913-m50m",
  "nexrad-n0q-900913-m45m",
  "nexrad-n0q-900913-m40m",
  "nexrad-n0q-900913-m35m",
  "nexrad-n0q-900913-m30m",
  "nexrad-n0q-900913-m25m",
  "nexrad-n0q-900913-m20m",
  "nexrad-n0q-900913-m15m",
  "nexrad-n0q-900913-m10m",
  "nexrad-n0q-900913-m05m",
  "nexrad-n0q-900913"
]);

const COMPASS_TO_DEG: Readonly<Record<string, number>> = {
  N: 0,
  NNE: 22.5,
  NE: 45,
  ENE: 67.5,
  E: 90,
  ESE: 112.5,
  SE: 135,
  SSE: 157.5,
  S: 180,
  SSW: 202.5,
  SW: 225,
  WSW: 247.5,
  W: 270,
  WNW: 292.5,
  NW: 315,
  NNW: 337.5
};

export function clearWeatherRouteCachesForTests(): void {
  wxForceCooldownMap.clear();
}

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

async function fetchTimed(
  url: string,
  headers: Readonly<Record<string, string>>,
  timeoutMs = 8_000
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function calcMagnusHumidityPct(tempC: unknown, dewpC: unknown): number | null {
  if (typeof tempC !== "number" || typeof dewpC !== "number") return null;
  const num = Math.exp((17.625 * dewpC) / (243.04 + dewpC));
  const den = Math.exp((17.625 * tempC) / (243.04 + tempC));
  if (!den) return null;
  return Math.max(0, Math.min(100, Math.round((100 * num) / den)));
}

function parseAltimeterInHg(metarObj: Record<string, unknown> | null): number | null {
  if (!metarObj) return null;
  const altim = metarObj.altim;
  if (typeof altim === "number" && altim > 0) {
    if (altim > 800) {
      return Number((altim * 0.0295299830714).toFixed(2));
    }
    if (altim >= 25 && altim <= 35) {
      return Number(altim.toFixed(2));
    }
  }
  const rawOb = String(metarObj.rawOb ?? "");
  const match = rawOb.match(/\bA(\d{4})\b/);
  if (match?.[1]) {
    return Number((parseInt(match[1], 10) / 100).toFixed(2));
  }
  return null;
}

export function parseNwsWindSpeedKt(windSpeedStr: string): number {
  const clean = windSpeedStr.trim();
  const match = clean.match(/(\d+(?:\.\d+)?)/);
  if (!match?.[1]) return 0;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (/\b(?:kt|kts|knot|knots)\b/i.test(clean)) {
    return Number(val.toFixed(4));
  }
  return Number((val / 1.15078).toFixed(4));
}

export async function handleWeatherRoute(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (
    !checkEdgeRateLimit(`wx-ip:${ip}`, 60, 60_000) ||
    !checkEdgeRateLimit(`wx-global:${normalizeAppEnv(env.APP_ENV)}`, 600, 60_000)
  ) {
    return errorJson(
      "WEATHER RATE LIMIT EXCEEDED",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const rawSta = url.searchParams.get("station") ?? "";
  const station = normalizeWorkerStationIcao(rawSta);
  if (station.length !== 4) {
    return errorJson(
      "VALID AIRPORT STATION REQUIRED",
      "INVALID_STATION",
      400,
      request,
      env.APP_ENV
    );
  }

  const nowMs = Date.now();
  const envKey = normalizeAppEnv(env.APP_ENV);
  const requestedForce = url.searchParams.get("force") === "1";
  const forceKey = `${envKey}:${station}`;
  const lastForcedAt = wxForceCooldownMap.get(forceKey) ?? 0;
  const allowForceBypass =
    requestedForce && (lastForcedAt === 0 || nowMs - lastForcedAt >= WX_FORCE_COOLDOWN_MS);

  const edgeCache = getEdgeCache();
  const wxCacheReq = new Request(buildEnvCacheUrl(env.APP_ENV, `weather/v4/${station}`));
  const wxStaleReq = new Request(
    buildEnvCacheUrl(env.APP_ENV, `weather-stale/v4/${station}`)
  );
  const gridCacheReq = new Request(
    buildEnvCacheUrl(env.APP_ENV, `nws-gridpoint/v2/${station}`)
  );

  if (!allowForceBypass && edgeCache) {
    const cached = await edgeCache.match(wxCacheReq);
    if (cached) {
      const data: unknown = await cached.json();
      return jsonResponse(data, 200, request, env.APP_ENV, {
        "Cache-Control": "public, max-age=300, stale-if-error=21600"
      });
    }
  }

  const upstreamHeaders = {
    "User-Agent": WORKER_USER_AGENT,
    Accept: "application/json"
  };

  const [metarRes, cachedGridHit] = await Promise.all([
    fetchTimed(
      `https://aviationweather.gov/api/data/metar?ids=${encodeURIComponent(station)}&format=json`,
      upstreamHeaders
    ),
    edgeCache ? edgeCache.match(gridCacheReq).catch(() => undefined) : Promise.resolve(undefined)
  ]);

  const cachedGrid = cachedGridHit
    ? ((await cachedGridHit.json().catch(() => null)) as GridpointCacheEntry | null)
    : null;

  const metarCt = (metarRes?.headers.get("content-type") ?? "").toLowerCase();
  const metarArr =
    metarRes && metarRes.ok && metarCt.includes("application/json")
      ? ((await metarRes.json().catch(() => [])) as unknown[])
      : [];
  const m0 =
    Array.isArray(metarArr) && metarArr[0] && typeof metarArr[0] === "object"
      ? (metarArr[0] as Record<string, unknown>)
      : null;

  const lat =
    typeof m0?.lat === "number"
      ? m0.lat
      : typeof cachedGrid?.lat === "number"
        ? cachedGrid.lat
        : null;
  const lon =
    typeof m0?.lon === "number"
      ? m0.lon
      : typeof cachedGrid?.lon === "number"
        ? cachedGrid.lon
        : null;

  let alerts: {
    readonly id: string;
    readonly event: string;
    readonly headline: string;
    readonly severity: string;
  }[] = [];
  let alertsUnavailable = false;

  let hourly: {
    readonly timeIso: string;
    readonly tempC: number;
    readonly windSpeedKt: number;
    readonly windDirDeg: number | null;
    readonly popPct: number;
    readonly shortForecast: string;
  }[] = [];

  if (typeof lat === "number" && typeof lon === "number") {
    let hourlyUrl = cachedGrid?.forecastHourly ?? "";
    const [alertsRes, pointsRes] = await Promise.all([
      fetchTimed(
        `https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`,
        upstreamHeaders
      ),
      hourlyUrl
        ? Promise.resolve(null)
        : fetchTimed(
            `https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`,
            upstreamHeaders
          )
    ]);

    const alertsCt = (alertsRes?.headers.get("content-type") ?? "").toLowerCase();
    if (alertsRes && alertsRes.ok && (alertsCt.includes("json") || alertsCt === "")) {
      const aJson = (await alertsRes.json().catch(() => null)) as {
        features?: Record<string, unknown>[];
      } | null;
      if (aJson && typeof aJson === "object") {
        alerts = (aJson.features ?? []).slice(0, 6).map((f, idx) => {
          const props = (f.properties as Record<string, unknown> | undefined) ?? {};
          return {
            id: String(f.id ?? `alert_${idx}`),
            event: String(props.event ?? "").toUpperCase(),
            headline: String(props.headline ?? "").toUpperCase(),
            severity: String(props.severity ?? "MODERATE").toUpperCase()
          };
        });
      } else {
        alertsUnavailable = true;
      }
    } else {
      alertsUnavailable = true;
    }

    if (!hourlyUrl && pointsRes && pointsRes.ok) {
      const pJson = (await pointsRes.json().catch(() => ({}))) as {
        properties?: { forecastHourly?: string };
      };
      hourlyUrl = pJson.properties?.forecastHourly ?? "";
      if (hourlyUrl && edgeCache) {
        const entry: GridpointCacheEntry = {
          lat,
          lon,
          forecastHourly: hourlyUrl,
          updatedAt: new Date(nowMs).toISOString()
        };
        ctx.waitUntil(
          edgeCache
            .put(
              gridCacheReq,
              new Response(JSON.stringify(entry), {
                headers: {
                  "Content-Type": "application/json",
                  "Cache-Control": "public, max-age=604800"
                }
              })
            )
            .catch(() => {})
        );
      }
    }

    if (hourlyUrl) {
      const hRes = await fetchTimed(hourlyUrl, upstreamHeaders);
      if (hRes && hRes.ok) {
        const hJson = (await hRes.json().catch(() => ({}))) as {
          properties?: { periods?: Record<string, unknown>[] };
        };
        hourly = (hJson.properties?.periods ?? []).slice(0, 12).map((p) => {
          const rawTemp = Number(p.temperature ?? 0);
          const unit = String(p.temperatureUnit ?? "F").toUpperCase();
          const tempC =
            unit === "F" ? Number((((rawTemp - 32) * 5) / 9).toFixed(1)) : rawTemp;
          const popObj = p.probabilityOfPrecipitation as { value?: number } | undefined;
          const dirStr = String(p.windDirection ?? "").trim().toUpperCase();

          return {
            timeIso: String(p.startTime ?? ""),
            tempC,
            windSpeedKt: parseNwsWindSpeedKt(String(p.windSpeed ?? "0")),
            windDirDeg: COMPASS_TO_DEG[dirStr] ?? null,
            popPct: Math.max(0, Math.round(Number(popObj?.value ?? 0))),
            shortForecast: String(p.shortForecast ?? "").toUpperCase()
          };
        });
      }
    }
  }

  // Cold + upstream down: serve stale-if-error backup if available, else 502 so client IDB weather survives!
  if (!m0 && hourly.length === 0) {
    if (edgeCache) {
      const staleHit = await edgeCache.match(wxStaleReq);
      if (staleHit) {
        const staleData = (await staleHit.json()) as Record<string, unknown>;
        return jsonResponse(
          { ...staleData, staleFallback: true },
          200,
          request,
          env.APP_ENV
        );
      }
    }
    return errorJson(
      "WEATHER UPSTREAM UNAVAILABLE",
      "WEATHER_UPSTREAM_ERR",
      502,
      request,
      env.APP_ENV
    );
  }

  if (allowForceBypass) {
    if (wxForceCooldownMap.size >= 1_024) {
      const oldest = wxForceCooldownMap.keys().next().value;
      if (oldest) wxForceCooldownMap.delete(oldest);
    }
    wxForceCooldownMap.set(forceKey, nowMs);
  }

  const rawMetar = String(m0?.rawOb ?? "").toUpperCase();
  const rawWdir = m0?.wdir;
  const windVariable =
    String(rawWdir ?? "").trim().toUpperCase() === "VRB" ||
    /\bVRB\d{2,3}(?:G\d{2,3})?KT\b/.test(rawMetar);
  const windDirDeg =
    !windVariable && typeof rawWdir === "number" && Number.isFinite(rawWdir)
      ? rawWdir
      : null;

  const snapshot = {
    station,
    station3: toWorkerStation3(station),
    ...(typeof lat === "number" ? { lat } : {}),
    ...(typeof lon === "number" ? { lon } : {}),
    tempC: typeof m0?.temp === "number" ? m0.temp : null,
    humidityPct: calcMagnusHumidityPct(m0?.temp, m0?.dewp),
    windDirDeg,
    windVariable,
    windSpeedKt: typeof m0?.wspd === "number" ? m0.wspd : null,
    windGustKt: typeof m0?.wgst === "number" ? m0.wgst : null,
    altimeterInHg: parseAltimeterInHg(m0),
    rawMetar,
    alerts,
    hourly,
    ...(alertsUnavailable ? { degraded: true, alertsUnavailable: true } : {}),
    fetchedAt: nowMs
  };

  // Never cache partial alerts: [] when NWS alerts failed alongside 200 METAR
  if (edgeCache && !alertsUnavailable) {
    const serialized = JSON.stringify(snapshot);
    ctx.waitUntil(
      Promise.all([
        edgeCache.put(
          wxCacheReq,
          new Response(serialized, {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=600"
            }
          })
        ),
        edgeCache.put(
          wxStaleReq,
          new Response(serialized, {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=21600"
            }
          })
        )
      ]).catch(() => {})
    );
  }

  return jsonResponse(snapshot, 200, request, env.APP_ENV);
}

export async function handleTileProxyRoute(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (
    !checkEdgeRateLimit(`tile-ip:${ip}`, 360, 60_000) ||
    !checkEdgeRateLimit(`tile-global:${normalizeAppEnv(env.APP_ENV)}`, 3_000, 60_000)
  ) {
    return errorJson(
      "TILE RATE LIMIT EXCEEDED",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const baseMatch = url.pathname.match(
    /^\/api\/tiles\/base\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/
  );
  const nexradMatch = url.pathname.match(
    /^\/api\/tiles\/nexrad\/([a-z0-9-]+)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/
  );

  let upstreamUrl = "";
  let ttlSec = 120;

  if (baseMatch) {
    const z = Number(baseMatch[1]);
    const x = Number(baseMatch[2]);
    const y = Number(baseMatch[3]);
    const maxTile = 1 << z;
    // Clamp base map tiles strictly to z <= 12 to prevent OSM tile scraping
    if (z < 0 || z > 12 || x >= maxTile || y >= maxTile) {
      return errorJson(
        "INVALID TILE COORDS",
        "INVALID_TILE_PARAMS",
        400,
        request,
        env.APP_ENV
      );
    }
    upstreamUrl = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
    ttlSec = 604_800;
  } else if (nexradMatch) {
    const layer = nexradMatch[1]!;
    const z = Number(nexradMatch[2]);
    const x = Number(nexradMatch[3]);
    const y = Number(nexradMatch[4]);
    const maxTile = 1 << z;
    if (!ALLOWED_NEXRAD_LAYERS.has(layer) || z < 0 || z > 12 || x >= maxTile || y >= maxTile) {
      return errorJson(
        "INVALID RADAR TILE",
        "INVALID_TILE_PARAMS",
        400,
        request,
        env.APP_ENV
      );
    }
    upstreamUrl = `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/${layer}/${z}/${x}/${y}.png`;
    ttlSec = layer === "nexrad-n0q-900913" ? 90 : 300;
  } else {
    return errorJson("INVALID TILE PATH", "INVALID_TILE_PARAMS", 400, request, env.APP_ENV);
  }

  const staleTtlSec = Math.max(ttlSec * 4, 86_400);
  const edgeCache = getEdgeCache();
  const cacheKeyReq = new Request(buildEnvCacheUrl(env.APP_ENV, `tiles/v2${url.pathname}`));
  const staleKeyReq = new Request(
    buildEnvCacheUrl(env.APP_ENV, `tiles-stale/v2${url.pathname}`)
  );

  if (edgeCache) {
    const cachedTile = await edgeCache.match(cacheKeyReq);
    if (cachedTile) {
      return new Response(cachedTile.body, {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": `public, max-age=${ttlSec}, stale-if-error=${staleTtlSec}`,
          ...buildCorsHeaders(request, env.APP_ENV)
        }
      });
    }
  }

  const upRes = await fetchTimed(upstreamUrl, {
    "User-Agent": WORKER_USER_AGENT,
    Accept: "image/png,image/*;q=0.8"
  });

  const ct = (upRes?.headers.get("content-type") ?? "").toLowerCase();
  if (!upRes || !upRes.ok || !ct.startsWith("image/")) {
    if (edgeCache) {
      const staleTile = await edgeCache.match(staleKeyReq);
      if (staleTile) {
        return new Response(staleTile.body, {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=30",
            ...buildCorsHeaders(request, env.APP_ENV)
          }
        });
      }
    }
    return errorJson("UPSTREAM TILE UNAVAILABLE", "TILE_UPSTREAM_ERR", 502, request, env.APP_ENV);
  }

  const pngBytes = await upRes.arrayBuffer();
  if (edgeCache) {
    ctx.waitUntil(
      Promise.all([
        edgeCache.put(
          cacheKeyReq,
          new Response(pngBytes.slice(0), {
            headers: {
              "Content-Type": "image/png",
              "Cache-Control": `public, max-age=${ttlSec}`
            }
          })
        ),
        edgeCache.put(
          staleKeyReq,
          new Response(pngBytes.slice(0), {
            headers: {
              "Content-Type": "image/png",
              "Cache-Control": `public, max-age=${staleTtlSec}`
            }
          })
        )
      ]).catch(() => {})
    );
  }

  return new Response(pngBytes, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": `public, max-age=${ttlSec}, stale-if-error=${staleTtlSec}`,
      ...buildCorsHeaders(request, env.APP_ENV)
    }
  });
}

export async function handleFaaShardRoute(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (
    !checkEdgeRateLimit(`shard-ip:${ip}`, 60, 60_000) ||
    !checkEdgeRateLimit(`shard-global:${normalizeAppEnv(env.APP_ENV)}`, 600, 60_000)
  ) {
    return errorJson(
      "FAA SHARD RATE LIMIT EXCEEDED",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const match = url.pathname.match(/^\/api\/faa-shard\/([A-Za-z0-9_]{2})$/);
  if (!match?.[1]) {
    return errorJson(
      "INVALID FAA SHARD PREFIX",
      "INVALID_SHARD_PREFIX",
      400,
      request,
      env.APP_ENV
    );
  }

  const prefix = match[1].toUpperCase();
  const edgeCache = getEdgeCache();
  const cacheReq = new Request(buildEnvCacheUrl(env.APP_ENV, `faa-shard/v3/${prefix}`));

  if (edgeCache) {
    const hit = await edgeCache.match(cacheReq);
    if (hit) {
      return jsonResponse(await hit.json(), 200, request, env.APP_ENV, {
        "Cache-Control": "public, max-age=86400"
      });
    }
  }

  const assetUrl = `${url.origin}/faa/shards/${prefix}.json`;
  const assetRes = await fetchTimed(assetUrl, { Accept: "application/json" }, 5_000);
  const ct = (assetRes?.headers.get("content-type") ?? "").toLowerCase();

  if (!assetRes || !assetRes.ok || !ct.includes("application/json")) {
    const status = assetRes?.status === 404 ? 404 : 502;
    return errorJson(
      "FAA SHARD UNAVAILABLE",
      "FAA_SHARD_UNAVAILABLE",
      status,
      request,
      env.APP_ENV
    );
  }

  const payload = (await assetRes.json().catch(() => null)) as unknown;
  if (!payload || typeof payload !== "object") {
    return errorJson(
      "INVALID FAA SHARD JSON",
      "FAA_SHARD_UNAVAILABLE",
      502,
      request,
      env.APP_ENV
    );
  }

  if (edgeCache) {
    ctx.waitUntil(
      edgeCache
        .put(
          cacheReq,
          new Response(JSON.stringify(payload), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=86400"
            }
          })
        )
        .catch(() => {})
    );
  }

  return jsonResponse(payload, 200, request, env.APP_ENV, {
    "Cache-Control": "public, max-age=86400"
  });
}

export async function runScheduledGridpointRefresh(_env: WorkerEnv): Promise<void> {
  // NWS gridpoints are cached on-demand in 7-day env-namespaced Edge Cache (zero KV dependency)
}
