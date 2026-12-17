import { z } from "zod";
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
import {
  isWeatherApiAttributionEnabled,
  mphToKnotsExact,
  normalizeMetarWeatherConditions,
  parseWeatherApiForecastPayload,
  type ParsedWeatherApiPayload,
  type WorkerWeatherCondition
} from "./weather-conditions";

export {
  handleFaaShardRoute,
  handleTileProxyRoute,
  isWeatherApiAttributionEnabled,
  normalizeMetarWeatherConditions,
  parseWeatherApiForecastPayload,
  type WorkerWeatherCondition
};

const WX_FORCE_COOLDOWN_MS = 60_000;
const WX_FRESH_TTL_SEC = 600;
const WX_STALE_TTL_SEC = 21_600;
const wxForceCooldownMap = new Map<string, number>();

const WeatherQuerySchema = z.object({
  station: z.string().max(16).optional(),
  icao: z.string().max(16).optional(),
  force: z.string().max(4).optional()
});

export function clearWeatherRouteCachesForTests(): void {
  wxForceCooldownMap.clear();
}

function calcMagnusHumidityPct(tempC: unknown, dewpC: unknown): number | null {
  if (typeof tempC !== "number" || typeof dewpC !== "number") return null;
  if (!Number.isFinite(tempC) || !Number.isFinite(dewpC)) return null;
  const num = Math.exp((17.625 * dewpC) / (243.04 + dewpC));
  const den = Math.exp((17.625 * tempC) / (243.04 + tempC));
  if (!den) return null;
  return Math.max(0, Math.min(100, Math.round((100 * num) / den)));
}

function parseAltimeterInHg(metarObj: Record<string, unknown> | null): number | null {
  if (!metarObj) return null;
  const altim = metarObj.altim;
  if (typeof altim === "number" && Number.isFinite(altim) && altim > 0) {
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
  return mphToKnotsExact(val);
}

async function fetchWeatherApiJson(
  apiKey: string,
  queryParam: string,
  headers: Readonly<Record<string, string>>,
  nowMs: number
): Promise<ParsedWeatherApiPayload | null> {
  const endpoint = `https://api.weatherapi.com/v1/forecast.json?key=${encodeURIComponent(
    apiKey
  )}&q=${encodeURIComponent(queryParam)}&days=2&aqi=no&alerts=no`;
  const res = await fetchTimed(endpoint, headers);
  const ct = (res?.headers.get("content-type") ?? "").toLowerCase();
  if (!res || !res.ok || !ct.includes("json")) {
    return null;
  }
  const rawJson = (await res.json().catch(() => null)) as unknown;
  return parseWeatherApiForecastPayload(rawJson, nowMs);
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

  const parsedQuery = WeatherQuerySchema.safeParse({
    station: url.searchParams.get("station") ?? undefined,
    icao: url.searchParams.get("icao") ?? undefined,
    force: url.searchParams.get("force") ?? undefined
  });
  if (!parsedQuery.success) {
    return errorJson(
      "VALID AIRPORT STATION REQUIRED",
      "INVALID_STATION",
      400,
      request,
      env.APP_ENV
    );
  }

  const rawSta = parsedQuery.data.station ?? parsedQuery.data.icao ?? "";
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
  const attributionEnabled = isWeatherApiAttributionEnabled(
    env.WEATHERAPI_ATTRIBUTION_ENABLED
  );
  const requestedForce = parsedQuery.data.force === "1";
  const forceKey = `${envKey}:${station}`;
  const lastForcedAt = wxForceCooldownMap.get(forceKey) ?? 0;
  const allowForceBypass =
    requestedForce && (lastForcedAt === 0 || nowMs - lastForcedAt >= WX_FORCE_COOLDOWN_MS);

  const edgeCache = getEdgeCache();
  const wxCacheReq = new Request(
    buildEnvCacheUrl(env.APP_ENV, `weather/v5/${station}`)
  );
  const wxStaleReq = new Request(
    buildEnvCacheUrl(env.APP_ENV, `weather-stale/v5/${station}`)
  );

  if (!allowForceBypass && edgeCache) {
    const cached = await edgeCache.match(wxCacheReq);
    if (cached) {
      const data = (await cached.json()) as Record<string, unknown>;
      return jsonResponse(
        { ...data, attributionEnabled },
        200,
        request,
        env.APP_ENV,
        {
          "Cache-Control": `public, max-age=${WX_FRESH_TTL_SEC}, stale-if-error=${WX_STALE_TTL_SEC}`
        }
      );
    }
  }

  const upstreamHeaders = {
    "User-Agent": WORKER_USER_AGENT,
    Accept: "application/json"
  };
  const wxApiKey = (env.WEATHERAPI_API_KEY ?? "").trim();

  const [metarRes, initialWxApi] = await Promise.all([
    fetchTimed(
      `https://aviationweather.gov/api/data/metar?ids=${encodeURIComponent(station)}&format=json`,
      upstreamHeaders
    ),
    wxApiKey
      ? fetchWeatherApiJson(wxApiKey, `metar:${station}`, upstreamHeaders, nowMs)
      : Promise.resolve(null)
  ]);

  const metarCt = (metarRes?.headers.get("content-type") ?? "").toLowerCase();
  const metarArr =
    metarRes && metarRes.ok && metarCt.includes("application/json")
      ? ((await metarRes.json().catch(() => [])) as unknown[])
      : [];
  const m0 =
    Array.isArray(metarArr) && metarArr[0] && typeof metarArr[0] === "object"
      ? (metarArr[0] as Record<string, unknown>)
      : null;

  const metarLat =
    typeof m0?.lat === "number" && Number.isFinite(m0.lat) ? m0.lat : null;
  const metarLon =
    typeof m0?.lon === "number" && Number.isFinite(m0.lon) ? m0.lon : null;

  let wxApi = initialWxApi;
  if (!wxApi && wxApiKey && metarLat !== null && metarLon !== null) {
    wxApi = await fetchWeatherApiJson(
      wxApiKey,
      `${metarLat.toFixed(4)},${metarLon.toFixed(4)}`,
      upstreamHeaders,
      nowMs
    );
  }

  const hasForecast = Boolean(wxApi && wxApi.hourly.length > 0);
  const hasCurrent = Boolean(m0 || wxApi?.current);

  if (!hasCurrent && !hasForecast) {
    if (edgeCache) {
      const staleHit = await edgeCache.match(wxStaleReq);
      if (staleHit) {
        const staleData = (await staleHit.json()) as Record<string, unknown>;
        return jsonResponse(
          { ...staleData, attributionEnabled, staleFallback: true },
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

  const lat = metarLat ?? wxApi?.lat ?? null;
  const lon = metarLon ?? wxApi?.lon ?? null;
  const rawMetar = String(m0?.rawOb ?? "").toUpperCase();
  const rawWdir = m0?.wdir;
  const windVariable = m0
    ? String(rawWdir ?? "").trim().toUpperCase() === "VRB" ||
      /\bVRB\d{2,3}(?:G\d{2,3})?KT\b/.test(rawMetar)
    : false;
  const metarWindDir =
    !windVariable && typeof rawWdir === "number" && Number.isFinite(rawWdir)
      ? rawWdir
      : null;

  const metarTempC =
    typeof m0?.temp === "number" && Number.isFinite(m0.temp) ? m0.temp : null;
  const metarDewC =
    typeof m0?.dewp === "number" && Number.isFinite(m0.dewp) ? m0.dewp : null;
  const metarWspd =
    typeof m0?.wspd === "number" && Number.isFinite(m0.wspd) ? m0.wspd : null;
  const metarWgst =
    typeof m0?.wgst === "number" && Number.isFinite(m0.wgst) && m0.wgst > 0
      ? m0.wgst
      : null;

  const tempC = metarTempC ?? wxApi?.current?.tempC ?? null;
  const dewPointC = metarDewC ?? wxApi?.current?.dewPointC ?? null;
  const humidityPct =
    calcMagnusHumidityPct(metarTempC, metarDewC) ??
    wxApi?.current?.humidityPct ??
    calcMagnusHumidityPct(tempC, dewPointC);
  const windDirDeg = m0 ? metarWindDir : (wxApi?.current?.windDirDeg ?? null);
  const windSpeedKt = metarWspd ?? wxApi?.current?.windSpeedKt ?? null;
  const windGustKt = m0
    ? metarWgst
    : (wxApi?.current?.windGustKt ?? null);
  const altimeterInHg =
    parseAltimeterInHg(m0) ?? wxApi?.current?.altimeterInHg ?? null;

  const metarConditions = normalizeMetarWeatherConditions(m0);
  const conditionCodes = m0
    ? metarConditions
    : (wxApi?.current?.conditionCodes ?? []);

  const forecastDegraded = Boolean(wxApiKey && !wxApi);

  const snapshot = {
    station,
    station3: toWorkerStation3(station),
    ...(lat !== null ? { lat } : {}),
    ...(lon !== null ? { lon } : {}),
    tempC,
    dewPointC,
    humidityPct,
    windDirDeg,
    windVariable,
    windSpeedKt,
    windGustKt,
    altimeterInHg,
    rawMetar,
    conditionCodes,
    alerts: [] as readonly never[],
    hourly: wxApi?.hourly ?? [],
    attributionEnabled,
    ...(forecastDegraded ? { degraded: true } : {}),
    fetchedAt: nowMs
  };

  if (edgeCache && !forecastDegraded) {
    const serialized = JSON.stringify(snapshot);
    ctx.waitUntil(
      Promise.all([
        edgeCache.put(
          wxCacheReq,
          new Response(serialized, {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": `public, max-age=${WX_FRESH_TTL_SEC}`
            }
          })
        ),
        edgeCache.put(
          wxStaleReq,
          new Response(serialized, {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": `public, max-age=${WX_STALE_TTL_SEC}`
            }
          })
        )
      ]).catch(() => {})
    );
  }

  return jsonResponse(snapshot, 200, request, env.APP_ENV, {
    "Cache-Control": `public, max-age=${WX_FRESH_TTL_SEC}, stale-if-error=${WX_STALE_TTL_SEC}`
  });
}

export async function runScheduledGridpointRefresh(_env: WorkerEnv): Promise<void> {
  // Hybrid NOAA/AWC + WeatherAPI.com responses use 10-min station-keyed Edge Cache (zero KV/DO load)
}
