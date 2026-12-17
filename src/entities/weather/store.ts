import type { TempUnit, WindUnit } from "@entities/profile/store";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import {
  formatTime24,
  getStationTimezone,
  normalizeStation3,
  toIcaoStation
} from "@shared/lib/format";
import { apiFetchJson } from "@shared/lib/http";
import { idbGet, idbPut } from "@shared/storage/idb";

export const WEATHER_CONDITION_VALUES = [
  "THUNDERSTORM / LIGHTNING",
  "FREEZING PRECIP",
  "SNOW / SLEET",
  "RAIN / SHOWERS",
  "FOG / LOW VISIBILITY"
] as const;

export type WeatherConditionCode = (typeof WEATHER_CONDITION_VALUES)[number];

const WEATHER_CONDITION_SET = new Set<string>(WEATHER_CONDITION_VALUES);

export interface WeatherHourlyPoint {
  readonly timeIso: string;
  readonly tempC: number;
  readonly dewPointC?: number | null;
  readonly humidityPct?: number | null;
  readonly windSpeedKt: number;
  readonly windGustKt?: number | null;
  readonly windDirDeg: number | null;
  readonly popPct: number;
  readonly shortForecast: string;
  readonly conditionCodes?: readonly WeatherConditionCode[];
}

export interface WeatherAlertItem {
  readonly id: string;
  readonly event: string;
  readonly headline: string;
  readonly severity: string;
}

export interface WeatherStationSnapshot {
  readonly station: string;
  readonly station3: string;
  readonly lat: number;
  readonly lon: number;
  readonly tempC: number | null;
  readonly dewPointC?: number | null;
  readonly humidityPct: number | null;
  readonly windDirDeg: number | null;
  readonly windVariable?: boolean;
  readonly windSpeedKt: number | null;
  readonly windGustKt: number | null;
  readonly altimeterInHg: number | null;
  readonly rawMetar: string;
  readonly conditionCodes?: readonly WeatherConditionCode[];
  readonly attributionEnabled?: boolean;
  readonly alerts: readonly WeatherAlertItem[];
  readonly hourly: readonly WeatherHourlyPoint[];
  readonly fetchedAt: number;
}

export interface WeatherFetchResult {
  readonly snapshot: WeatherStationSnapshot | null;
  readonly fromOfflineCache: boolean;
  readonly error?: string;
}

const DEFAULT_STATION_COORDS: Readonly<Record<string, readonly [number, number]>> = {
  ABQ: [35.0402, -106.609],
  ANC: [61.1744, -149.9964],
  ATL: [33.6407, -84.4277],
  AUS: [30.1975, -97.6664],
  BNA: [36.1263, -86.6774],
  BOS: [42.3656, -71.0096],
  BWI: [39.1754, -76.6684],
  CLT: [35.214, -80.9431],
  DAL: [32.8471, -96.8518],
  DCA: [38.8512, -77.0402],
  DEN: [39.8561, -104.6737],
  DFW: [32.8998, -97.0403],
  DTW: [42.2162, -83.3554],
  EWR: [40.6895, -74.1745],
  FLL: [26.0742, -80.1506],
  HNL: [21.3187, -157.9225],
  HOU: [29.6454, -95.2789],
  IAD: [38.9531, -77.4565],
  IAH: [29.9902, -95.3368],
  IND: [39.7173, -86.2944],
  JFK: [40.6413, -73.7781],
  LAS: [36.084, -115.1537],
  LAX: [33.9416, -118.4085],
  LGA: [40.7769, -73.874],
  MCI: [39.2976, -94.7139],
  MCO: [28.4312, -81.3081],
  MDW: [41.7868, -87.7522],
  MEM: [35.0424, -89.9767],
  MIA: [25.7959, -80.287],
  MKE: [42.9472, -87.8966],
  MSP: [44.8848, -93.2223],
  MSY: [29.9934, -90.258],
  OAK: [37.7213, -122.2208],
  OGG: [20.8986, -156.4305],
  OKC: [35.3931, -97.6007],
  ONT: [34.056, -117.6012],
  ORD: [41.9742, -87.9073],
  PDX: [45.5898, -122.5951],
  PHL: [39.8744, -75.2424],
  PHX: [33.4373, -112.0078],
  PIT: [40.4915, -80.2329],
  RDU: [35.8801, -78.788],
  SAN: [32.7338, -117.1933],
  SAT: [29.5337, -98.4698],
  SDF: [38.1744, -85.736],
  SEA: [47.4502, -122.3088],
  SFO: [37.6213, -122.379],
  SJC: [37.3639, -121.9289],
  SJU: [18.4394, -66.0018],
  SLC: [40.7899, -111.9791],
  SMF: [38.6954, -121.5908],
  SNA: [33.6762, -117.8675],
  STL: [38.7487, -90.37],
  TPA: [27.9755, -82.5332],
  TUL: [36.1984, -95.8881]
};

const memWeather = new Map<string, WeatherStationSnapshot>();

export function clearWeatherMemoryCache(): void {
  memWeather.clear();
  emitAppEvent("weather_changed", { station: "", hasAlert: false });
}

onAppEvent("storage_reset_pre_teardown", clearWeatherMemoryCache);

export function getDefaultStationCoords(
  stationRaw: string
): readonly [number, number] {
  const sta3 = normalizeStation3(stationRaw);
  return DEFAULT_STATION_COORDS[sta3] ?? [39.8283, -98.5795];
}

export function formatTempValue(tempC: number | null, unit: TempUnit): string {
  if (tempC === null || !Number.isFinite(tempC)) {
    return `--°${unit}`;
  }
  const val = unit === "F" ? Math.round((tempC * 9) / 5 + 32) : Math.round(tempC);
  return `${val}°${unit}`;
}

export function convertKnotsToUnit(speedKt: number, unit: WindUnit): number {
  return unit === "MPH" ? Math.round(speedKt * 1.15078) : Math.round(speedKt);
}

export function formatSustainedWindValue(
  speedKt: number | null,
  unit: WindUnit,
  windVariable = false
): string {
  if (speedKt === null || !Number.isFinite(speedKt)) {
    return "--";
  }
  if (speedKt <= 0) {
    return "CALM";
  }
  const main = convertKnotsToUnit(speedKt, unit);
  return windVariable ? `VRB ${main} ${unit}` : `${main} ${unit}`;
}

export function formatWindGustValue(
  gustKt: number | null,
  speedKt: number | null,
  unit: WindUnit,
  isLoaded = true
): string {
  const hasWindTelemetry =
    (speedKt !== null && Number.isFinite(speedKt)) ||
    (gustKt !== null && Number.isFinite(gustKt));
  if (!isLoaded || !hasWindTelemetry) {
    return "--";
  }
  if (
    gustKt === null ||
    !Number.isFinite(gustKt) ||
    gustKt <= 0 ||
    (speedKt !== null && Number.isFinite(speedKt) && gustKt <= speedKt)
  ) {
    return "NONE";
  }
  return `${convertKnotsToUnit(gustKt, unit)} ${unit}`;
}

export function formatWindValue(
  speedKt: number | null,
  _gustKt: number | null,
  unit: WindUnit,
  windVariable = false
): string {
  return formatSustainedWindValue(speedKt, unit, windVariable);
}

export function formatAltimeterValue(altimInHg: number | null): string {
  if (altimInHg === null || !Number.isFinite(altimInHg)) {
    return "--.-- IN HG";
  }
  return `${altimInHg.toFixed(2)} IN HG`;
}

export function formatWeatherLastUpdated(
  fetchedAt: number,
  stationRaw: string
): string {
  const tz = getStationTimezone(stationRaw);
  return `UPDATED • ${formatTime24(fetchedAt, tz)}`;
}

function sanitizeSnapshot(
  raw: Partial<WeatherStationSnapshot>,
  fallbackIcao: string
): WeatherStationSnapshot {
  const station = toIcaoStation(raw.station || fallbackIcao) || fallbackIcao;
  const station3 = normalizeStation3(station);
  const [defLat, defLon] = getDefaultStationCoords(station3);

  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;

  const sanitizeConditions = (v: unknown): WeatherConditionCode[] =>
    Array.isArray(v)
      ? v.filter(
          (item): item is WeatherConditionCode =>
            typeof item === "string" && WEATHER_CONDITION_SET.has(item)
        )
      : [];

  const sanitizeHourly = (v: unknown): WeatherHourlyPoint[] => {
    if (!Array.isArray(v)) return [];
    const out: WeatherHourlyPoint[] = [];
    for (const item of v.slice(0, 12)) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const tempC = numOrNull(obj.tempC);
      if (tempC === null) continue;
      out.push({
        timeIso: String(obj.timeIso ?? ""),
        tempC,
        dewPointC: numOrNull(obj.dewPointC),
        humidityPct: numOrNull(obj.humidityPct),
        windSpeedKt: numOrNull(obj.windSpeedKt) ?? 0,
        windGustKt: numOrNull(obj.windGustKt),
        windDirDeg: numOrNull(obj.windDirDeg),
        popPct: numOrNull(obj.popPct) ?? 0,
        shortForecast: String(obj.shortForecast ?? "").toUpperCase(),
        conditionCodes: sanitizeConditions(obj.conditionCodes)
      });
    }
    return out;
  };

  const rawMetar = typeof raw.rawMetar === "string" ? raw.rawMetar.toUpperCase() : "";
  const windVariable =
    Boolean(raw.windVariable) || /\bVRB\d{2,3}(?:G\d{2,3})?KT\b/.test(rawMetar);

  return {
    station,
    station3,
    lat: typeof raw.lat === "number" && Number.isFinite(raw.lat) ? raw.lat : defLat,
    lon: typeof raw.lon === "number" && Number.isFinite(raw.lon) ? raw.lon : defLon,
    tempC: numOrNull(raw.tempC),
    dewPointC: numOrNull(raw.dewPointC),
    humidityPct: numOrNull(raw.humidityPct),
    windDirDeg: windVariable ? null : numOrNull(raw.windDirDeg),
    windVariable,
    windSpeedKt: numOrNull(raw.windSpeedKt),
    windGustKt: numOrNull(raw.windGustKt),
    altimeterInHg: numOrNull(raw.altimeterInHg),
    rawMetar,
    conditionCodes: sanitizeConditions(raw.conditionCodes),
    ...(typeof raw.attributionEnabled === "boolean"
      ? { attributionEnabled: raw.attributionEnabled }
      : {}),
    alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
    hourly: sanitizeHourly(raw.hourly),
    fetchedAt:
      typeof raw.fetchedAt === "number" && Number.isFinite(raw.fetchedAt)
        ? raw.fetchedAt
        : Date.now()
  };
}

export async function initWeatherStore(
  homeStationRaw: string
): Promise<WeatherStationSnapshot | null> {
  const icao = toIcaoStation(homeStationRaw);
  if (!icao) return null;

  const stored = await idbGet<WeatherStationSnapshot>(
    IDB_STORES.WEATHER_CACHE,
    icao
  );
  if (!stored) return null;

  const clean = sanitizeSnapshot(stored, icao);
  memWeather.set(icao, clean);
  emitAppEvent("weather_changed", {
    station: clean.station3,
    hasAlert: clean.alerts.length > 0
  });
  return clean;
}

export function getCachedWeather(
  stationRaw: string
): WeatherStationSnapshot | null {
  const icao = toIcaoStation(stationRaw);
  if (!icao) return null;
  return memWeather.get(icao) ?? null;
}

export async function fetchStationWeather(
  stationRaw: string,
  force = false
): Promise<WeatherFetchResult> {
  const icao = toIcaoStation(stationRaw);
  if (!icao) {
    return { snapshot: null, fromOfflineCache: false, error: "SET HOME STATION FIRST" };
  }

  let cached = memWeather.get(icao);
  if (!cached) {
    const fromIdb = await idbGet<WeatherStationSnapshot>(
      IDB_STORES.WEATHER_CACHE,
      icao
    );
    if (fromIdb) {
      cached = sanitizeSnapshot(fromIdb, icao);
      memWeather.set(icao, cached);
    }
  }

  if (!force && cached && Date.now() - cached.fetchedAt < 5 * 60 * 1000) {
    return { snapshot: cached, fromOfflineCache: false };
  }

  try {
    const qs = new URLSearchParams({
      station: icao,
      ...(force ? { force: "1" } : {})
    });
    const remote = await apiFetchJson<Partial<WeatherStationSnapshot>>(
      `/api/weather?${qs.toString()}`,
      { auth: "public", diagnosticScope: "WEATHER" }
    );
    const clean = sanitizeSnapshot(
      { ...remote, fetchedAt: Date.now() },
      icao
    );
    memWeather.set(icao, clean);
    try {
      await idbPut(IDB_STORES.WEATHER_CACHE, clean);
    } catch {
      // Keep fresh HTTP 200 weather snapshot in memory if IDB quota is exhausted
    }
    emitAppEvent("weather_changed", {
      station: clean.station3,
      hasAlert: clean.alerts.length > 0
    });
    return { snapshot: clean, fromOfflineCache: false };
  } catch (err: unknown) {
    if (cached) {
      emitAppEvent("weather_changed", {
        station: cached.station3,
        hasAlert: cached.alerts.length > 0
      });
    }
    return {
      snapshot: cached ?? null,
      fromOfflineCache: true,
      error: err instanceof Error ? err.message : "OFFLINE WEATHER CACHE"
    };
  }
}
