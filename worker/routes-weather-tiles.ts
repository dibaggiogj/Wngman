import { checkEdgeRateLimit } from "./auth";
import {
  fetchTimed,
  getEdgeCache,
  handleFaaShardRoute,
  handleTileProxyRoute
} from "./routes-tiles-faa";
import {
  WORKER_USER_AGENT,
  buildEnvCacheUrl,
  errorJson,
  jsonResponse,
  normalizeAppEnv,
  normalizeWorkerStationIcao,
  toWorkerStation3,
  type WorkerEnv
} from "./types";

export { handleFaaShardRoute, handleTileProxyRoute };

interface GridpointCacheEntry {
  readonly lat: number;
  readonly lon: number;
  readonly forecastHourly: string;
  readonly updatedAt: string;
}

const WX_FORCE_COOLDOWN_MS = 60_000;
const wxForceCooldownMap = new Map<string, number>();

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

export async function runScheduledGridpointRefresh(_env: WorkerEnv): Promise<void> {
  // NWS gridpoints are cached on-demand in 7-day env-namespaced Edge Cache (zero KV dependency)
}
