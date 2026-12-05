export interface WorkerEnv {
  readonly CREW_ROOMS: DurableObjectNamespace;
  readonly STATION_HUBS: DurableObjectNamespace;
  readonly GLOBAL_ADMIN: DurableObjectNamespace;
  readonly MASTER_LIBRARY?: KVNamespace;

  readonly APP_ENV?: string;
  readonly AERODATABOX_PROVIDER?: string;
  readonly FLIGHT_API_MIN_INTERVAL_MS?: string;

  readonly JWT_SECRET?: string;
  readonly CREW_INVITE_CODE?: string;
  readonly ADMIN_EMAILS?: string;
  readonly ADMIN_PASSWORD_HASH?: string;
  readonly ADMIN_TOTP_SECRET?: string;

  readonly AERODATABOX_API_KEY?: string;
  readonly FLIGHTAWARE_API_KEY?: string;
  readonly REALTIME_APP_ID?: string;
  readonly REALTIME_APP_TOKEN?: string;
  readonly TURN_TOKEN_ID?: string;
  readonly TURN_API_TOKEN?: string;
}

export interface SignedTokenPayload {
  readonly role: "crew" | "admin";
  readonly v?: number;
  readonly email?: string;
  readonly deviceId?: string;
  readonly iat: number;
  readonly exp?: number;
}

export interface ApiSettingsRecord {
  readonly provider: "APIMARKET" | "RAPIDAPI" | "DIRECT";
  readonly monthlyUnitCap: number;
  readonly fidsCacheMinutes: number;
  readonly tailCacheMinutes: number;
  readonly updatedAt: string;
}

export const WORKER_VERSION = "2.0.0";
export const WORKER_USER_AGENT = `MX-Wngman/${WORKER_VERSION} (https://wngman.app)`;

export const CHAT_RETENTION_MS = 10 * 60 * 60 * 1000;
export const STALE_AC_RETENTION_MS = 14 * 60 * 60 * 1000;
export const LOBBY_IDLE_PRUNE_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_STATION_CUSTOM_LOBBIES = 50;

const NON_K_ICAO_BY_IATA3: Readonly<Record<string, string>> = {
  ANC: "PANC",
  FAI: "PAFA",
  JNU: "PAJN",
  HNL: "PHNL",
  OGG: "PHOG",
  KOA: "PHKO",
  LIH: "PHLI",
  ITO: "PHTO",
  SJU: "TJSJ",
  STT: "TIST",
  STX: "TISX",
  GUM: "PGUM"
};

const IATA3_BY_NON_K_ICAO: Readonly<Record<string, string>> = Object.entries(
  NON_K_ICAO_BY_IATA3
).reduce<Record<string, string>>((acc, [iata, icao]) => {
  acc[icao] = iata;
  return acc;
}, {});

export function normalizeWorkerStationIcao(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (clean.length < 3) return "";
  if (clean.length >= 4) return clean.slice(0, 4);
  return NON_K_ICAO_BY_IATA3[clean] ?? `K${clean}`;
}

export function toWorkerStation3(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (clean.length < 3) return "";
  if (clean.length === 3) return clean;
  const trimmed4 = clean.slice(0, 4);
  if (IATA3_BY_NON_K_ICAO[trimmed4]) return IATA3_BY_NON_K_ICAO[trimmed4]!;
  if ((trimmed4.startsWith("K") || trimmed4.startsWith("C")) && trimmed4.length === 4) {
    return trimmed4.slice(1);
  }
  return trimmed4.slice(-3);
}

export function isAllowedOrigin(originHeader: string | null, appEnv?: string): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    const host = parsed.hostname.toLowerCase();
    if (
      host === "wngman.app" ||
      host === "www.wngman.app" ||
      host === "staging.wngman.app"
    ) {
      return parsed.protocol === "https:";
    }
    if (appEnv !== "production" && (host === "localhost" || host === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildCorsHeaders(
  request: Request | null,
  appEnv?: string
): Record<string, string> {
  const reqOrigin = request?.headers.get("Origin") ?? null;
  const allowOrigin =
    reqOrigin && isAllowedOrigin(reqOrigin, appEnv)
      ? reqOrigin
      : "https://wngman.app";

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Accept, X-Wngman-Crew-Token, X-Wngman-Admin-Token",
    "Access-Control-Max-Age": "86400",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin"
  };
}

export function jsonResponse(
  data: unknown,
  status = 200,
  request: Request | null = null,
  appEnv?: string,
  extraHeaders: Readonly<Record<string, string>> = {}
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildCorsHeaders(request, appEnv),
      ...extraHeaders
    }
  });
}

export function errorJson(
  error: string,
  code: string,
  status: number,
  request: Request | null = null,
  appEnv?: string
): Response {
  return jsonResponse({ error, code }, status, request, appEnv);
}

export function getAdminDoStub(env: WorkerEnv): DurableObjectStub {
  return env.GLOBAL_ADMIN.get(env.GLOBAL_ADMIN.idFromName("global:admin"));
}

export function getStationHubStub(
  env: WorkerEnv,
  stationRaw: string
): DurableObjectStub {
  const icao = normalizeWorkerStationIcao(stationRaw) || "KDAL";
  return env.STATION_HUBS.get(env.STATION_HUBS.idFromName(`hub:${icao}`));
}

export function getCrewRoomStub(
  env: WorkerEnv,
  roomId: string
): DurableObjectStub {
  return env.CREW_ROOMS.get(env.CREW_ROOMS.idFromName(roomId));
}
