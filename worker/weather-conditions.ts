export const WORKER_WEATHER_CONDITIONS = [
  "THUNDERSTORM / LIGHTNING",
  "FREEZING PRECIP",
  "SNOW / SLEET",
  "RAIN / SHOWERS",
  "FOG / LOW VISIBILITY"
] as const;

export type WorkerWeatherCondition = (typeof WORKER_WEATHER_CONDITIONS)[number];

export interface WorkerHourlyForecastPoint {
  readonly timeIso: string;
  readonly tempC: number;
  readonly dewPointC: number | null;
  readonly humidityPct: number | null;
  readonly windSpeedKt: number;
  readonly windGustKt: number | null;
  readonly windDirDeg: number | null;
  readonly popPct: number;
  readonly shortForecast: string;
  readonly conditionCodes: readonly WorkerWeatherCondition[];
}

export interface ParsedWeatherApiPayload {
  readonly lat: number | null;
  readonly lon: number | null;
  readonly current: {
    readonly tempC: number | null;
    readonly dewPointC: number | null;
    readonly humidityPct: number | null;
    readonly windSpeedKt: number | null;
    readonly windGustKt: number | null;
    readonly windDirDeg: number | null;
    readonly altimeterInHg: number | null;
    readonly conditionCodes: readonly WorkerWeatherCondition[];
  } | null;
  readonly hourly: readonly WorkerHourlyForecastPoint[];
}

const WXAPI_THUNDER = new Set<number>([1087, 1273, 1276, 1279, 1282]);
const WXAPI_FREEZING_PRECIP = new Set<number>([1072, 1168, 1171, 1198, 1201]);
const WXAPI_SNOW_SLEET = new Set<number>([
  1066, 1069, 1114, 1117, 1204, 1207, 1210, 1213, 1216, 1219, 1222, 1225,
  1237, 1249, 1252, 1255, 1258, 1261, 1264, 1279, 1282
]);
const WXAPI_RAIN_SHOWERS = new Set<number>([
  1063, 1150, 1153, 1180, 1183, 1186, 1189, 1192, 1195, 1240, 1243, 1246,
  1273, 1276
]);
const WXAPI_FOG_LOW_VIS = new Set<number>([1030, 1135, 1147]);

const WMO_WX_TOKEN_RE =
  /^(?:\+|-|VC)?(?:MI|PR|BC|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)+$|^(?:\+|-|VC)?(?:TS|SH|FG)$|^LTG[A-Z]*$/;

function finiteOrNull(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

export function mphToKnotsExact(mph: number): number {
  if (!Number.isFinite(mph) || mph <= 0) return 0;
  return Number((mph / 1.15078).toFixed(4));
}

function speedToKnots(mphRaw: unknown, kphRaw: unknown): number | null {
  const mph = finiteOrNull(mphRaw);
  if (mph !== null && mph >= 0) return mphToKnotsExact(mph);
  const kph = finiteOrNull(kphRaw);
  if (kph !== null && kph >= 0) return Number((kph / 1.852).toFixed(4));
  return null;
}

export function isWeatherApiAttributionEnabled(rawFlag?: string): boolean {
  const clean = (rawFlag ?? "").trim().toLowerCase();
  if (clean === "false" || clean === "0" || clean === "off" || clean === "no") {
    return false;
  }
  return true;
}

function orderConditions(set: ReadonlySet<WorkerWeatherCondition>): WorkerWeatherCondition[] {
  return WORKER_WEATHER_CONDITIONS.filter((c) => set.has(c));
}

function parseMetarVisibSm(metarObj: Record<string, unknown>, preRmk: string): number | null {
  const rawVis = metarObj.visib;
  if (typeof rawVis === "number" && Number.isFinite(rawVis) && rawVis >= 0) {
    return rawVis;
  }
  if (typeof rawVis === "string") {
    const trimmed = rawVis.trim().replace(/\+$/, "");
    const num = Number(trimmed);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  const fracMatch = preRmk.match(/\b(?:(\d+)\s+)?(\d+)\/(\d+)SM\b/);
  if (fracMatch?.[2] && fracMatch[3]) {
    const whole = fracMatch[1] ? Number(fracMatch[1]) : 0;
    const den = Number(fracMatch[3]);
    if (den > 0) return whole + Number(fracMatch[2]) / den;
  }
  const intMatch = preRmk.match(/\b(\d+(?:\.\d+)?)SM\b/);
  if (intMatch?.[1]) {
    const val = Number(intMatch[1]);
    if (Number.isFinite(val)) return val;
  }
  return null;
}

export function normalizeMetarWeatherConditions(
  metarObj: Record<string, unknown> | null
): WorkerWeatherCondition[] {
  if (!metarObj) return [];
  const matched = new Set<WorkerWeatherCondition>();
  const rawOb = String(metarObj.rawOb ?? "").toUpperCase();
  const preRmk = rawOb.split(/\bRMK\b/)[0] ?? "";
  const wxStr = String(metarObj.wxString ?? "").toUpperCase();

  const candidateTokens: string[] = [];
  if (wxStr.trim()) {
    for (const tok of wxStr.trim().split(/\s+/)) {
      if (tok) candidateTokens.push(tok);
    }
  }
  const bodyTokens = preRmk
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  // Skip METAR/SPECI, 4-letter station ID, and DDHHMMZ timestamp so station codes never false-match
  let startIdx = 0;
  if (bodyTokens[startIdx] === "METAR" || bodyTokens[startIdx] === "SPECI") {
    startIdx += 1;
  }
  if (bodyTokens[startIdx] && /^[A-Z0-9]{4}$/.test(bodyTokens[startIdx]!)) {
    startIdx += 1;
  }
  if (bodyTokens[startIdx] && /^\d{6}Z$/.test(bodyTokens[startIdx]!)) {
    startIdx += 1;
  }
  for (let i = startIdx; i < bodyTokens.length; i++) {
    const tok = bodyTokens[i]!;
    if (tok === "AUTO" || tok === "COR" || tok === "NIL") continue;
    if (WMO_WX_TOKEN_RE.test(tok)) {
      candidateTokens.push(tok);
    }
  }

  let hasObscuration = false;
  for (const rawTok of candidateTokens) {
    const tok = rawTok.replace(/^(?:\+|-)/, "");
    if (tok.includes("TS") || tok.startsWith("LTG")) {
      matched.add("THUNDERSTORM / LIGHTNING");
    }
    if (tok.includes("FZRA") || tok.includes("FZDZ") || tok.includes("FZUP")) {
      matched.add("FREEZING PRECIP");
    }
    if (/(?:SN|PL|SG|IC|GS|GR)/.test(tok)) {
      matched.add("SNOW / SLEET");
    }
    const strippedFreezing = tok.replace(/FZ(?:RA|DZ|UP)/g, "");
    if (
      /(?:RA|DZ|UP)/.test(strippedFreezing) ||
      tok === "SH" ||
      tok === "VCSH"
    ) {
      matched.add("RAIN / SHOWERS");
    }
    if (tok.includes("FG")) {
      matched.add("FOG / LOW VISIBILITY");
    }
    if (/(?:BR|HZ|FU|VA|DU|SA|PY)/.test(tok)) {
      hasObscuration = true;
    }
  }

  const visibSm = parseMetarVisibSm(metarObj, preRmk);
  if (visibSm !== null && (visibSm < 1 || (visibSm < 3 && hasObscuration))) {
    matched.add("FOG / LOW VISIBILITY");
  }

  return orderConditions(matched);
}

export function normalizeWeatherApiConditions(
  codeRaw: unknown,
  textRaw?: unknown
): WorkerWeatherCondition[] {
  const matched = new Set<WorkerWeatherCondition>();
  const code = typeof codeRaw === "number" && Number.isFinite(codeRaw) ? Math.trunc(codeRaw) : null;

  if (code !== null) {
    if (WXAPI_THUNDER.has(code)) matched.add("THUNDERSTORM / LIGHTNING");
    if (WXAPI_FREEZING_PRECIP.has(code)) matched.add("FREEZING PRECIP");
    if (WXAPI_SNOW_SLEET.has(code)) matched.add("SNOW / SLEET");
    if (WXAPI_RAIN_SHOWERS.has(code)) matched.add("RAIN / SHOWERS");
    if (WXAPI_FOG_LOW_VIS.has(code)) matched.add("FOG / LOW VISIBILITY");
    return orderConditions(matched);
  }

  const text = String(textRaw ?? "").trim().toUpperCase();
  if (!text) return [];
  if (/\b(?:THUNDER|THUNDERY|LIGHTNING|TSRA)\b/.test(text)) {
    matched.add("THUNDERSTORM / LIGHTNING");
  }
  if (/\bFREEZING\s+(?:RAIN|DRIZZLE|PRECIP)/.test(text)) {
    matched.add("FREEZING PRECIP");
  }
  if (/\b(?:SNOW|SLEET|BLIZZARD|ICE\s+PELLETS|HAIL)\b/.test(text)) {
    matched.add("SNOW / SLEET");
  }
  if (!/\bFREEZING\s+(?:RAIN|DRIZZLE)\b/.test(text) && /\b(?:RAIN|DRIZZLE|SHOWER|SHOWERS)\b/.test(text)) {
    matched.add("RAIN / SHOWERS");
  }
  if (/\b(?:FOG|MIST)\b/.test(text)) {
    matched.add("FOG / LOW VISIBILITY");
  }
  return orderConditions(matched);
}

export function parseWeatherApiForecastPayload(
  rawJson: unknown,
  nowMs: number
): ParsedWeatherApiPayload | null {
  if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) {
    return null;
  }
  const root = rawJson as Record<string, unknown>;
  const loc =
    root.location && typeof root.location === "object"
      ? (root.location as Record<string, unknown>)
      : null;
  const cur =
    root.current && typeof root.current === "object"
      ? (root.current as Record<string, unknown>)
      : null;
  const forecast =
    root.forecast && typeof root.forecast === "object"
      ? (root.forecast as Record<string, unknown>)
      : null;

  const lat = finiteOrNull(loc?.lat);
  const lon = finiteOrNull(loc?.lon);

  let currentParsed: ParsedWeatherApiPayload["current"] = null;
  if (cur) {
    const condObj =
      cur.condition && typeof cur.condition === "object"
        ? (cur.condition as Record<string, unknown>)
        : null;
    const windKt = speedToKnots(cur.wind_mph, cur.wind_kph);
    const rawGustKt = speedToKnots(cur.gust_mph, cur.gust_kph);
    const gustKt =
      rawGustKt !== null &&
      rawGustKt > 0 &&
      (windKt === null || rawGustKt > windKt)
        ? rawGustKt
        : null;
    const pressIn = finiteOrNull(cur.pressure_in);
    const hum = finiteOrNull(cur.humidity);
    currentParsed = {
      tempC: finiteOrNull(cur.temp_c),
      dewPointC: finiteOrNull(cur.dewpoint_c),
      humidityPct: hum !== null ? Math.max(0, Math.min(100, Math.round(hum))) : null,
      windSpeedKt: windKt,
      windGustKt: gustKt,
      windDirDeg: finiteOrNull(cur.wind_degree),
      altimeterInHg:
        pressIn !== null && pressIn >= 25 && pressIn <= 35
          ? Number(pressIn.toFixed(2))
          : null,
      conditionCodes: normalizeWeatherApiConditions(condObj?.code, condObj?.text)
    };
  }

  const days = Array.isArray(forecast?.forecastday) ? forecast.forecastday : [];
  const rawHours: { readonly epochSec: number; readonly point: WorkerHourlyForecastPoint }[] = [];

  for (const dayEntry of days) {
    if (!dayEntry || typeof dayEntry !== "object") continue;
    const hours = (dayEntry as { hour?: unknown }).hour;
    if (!Array.isArray(hours)) continue;
    for (const hRaw of hours) {
      if (!hRaw || typeof hRaw !== "object") continue;
      const h = hRaw as Record<string, unknown>;
      const tempC = finiteOrNull(h.temp_c);
      if (tempC === null) continue;
      const epochVal = finiteOrNull(h.time_epoch);
      const parsedStrMs = typeof h.time === "string" ? Date.parse(h.time) : Number.NaN;
      const epochSec =
        epochVal !== null
          ? Math.trunc(epochVal)
          : Number.isFinite(parsedStrMs)
            ? Math.trunc(parsedStrMs / 1000)
            : 0;
      const timeIso =
        epochSec > 0
          ? new Date(epochSec * 1000).toISOString()
          : String(h.time ?? "");
      if (!timeIso) continue;

      const condObj =
        h.condition && typeof h.condition === "object"
          ? (h.condition as Record<string, unknown>)
          : null;
      const windKt = speedToKnots(h.wind_mph, h.wind_kph) ?? 0;
      const rawGustKt = speedToKnots(h.gust_mph, h.gust_kph);
      const gustKt =
        rawGustKt !== null && rawGustKt > 0 && rawGustKt > windKt
          ? rawGustKt
          : null;
      const hum = finiteOrNull(h.humidity);
      const popRain = finiteOrNull(h.chance_of_rain) ?? 0;
      const popSnow = finiteOrNull(h.chance_of_snow) ?? 0;

      rawHours.push({
        epochSec,
        point: {
          timeIso,
          tempC,
          dewPointC: finiteOrNull(h.dewpoint_c),
          humidityPct: hum !== null ? Math.max(0, Math.min(100, Math.round(hum))) : null,
          windSpeedKt: windKt,
          windGustKt: gustKt,
          windDirDeg: finiteOrNull(h.wind_degree),
          popPct: Math.max(0, Math.min(100, Math.round(Math.max(popRain, popSnow)))),
          shortForecast: String(condObj?.text ?? "").trim().toUpperCase(),
          conditionCodes: normalizeWeatherApiConditions(condObj?.code, condObj?.text)
        }
      });
    }
  }

  rawHours.sort((a, b) => a.epochSec - b.epochSec);
  const anchorEpochSec =
    finiteOrNull(loc?.localtime_epoch) ??
    finiteOrNull(cur?.last_updated_epoch) ??
    Math.floor(nowMs / 1000);
  const floorHourSec = Math.floor(anchorEpochSec / 3600) * 3600;
  const upcoming = rawHours.filter((entry) => entry.epochSec >= floorHourSec);
  const selected = (upcoming.length > 0 ? upcoming : rawHours)
    .slice(0, 12)
    .map((entry) => entry.point);

  return {
    lat,
    lon,
    current: currentParsed,
    hourly: selected
  };
}
