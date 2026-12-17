import {
  tagObservedErrorResponse,
  wrapObservedDoStub
} from "./observability";
import {
  WORKER_IATA3_BY_NON_K_ICAO,
  WORKER_NON_K_ICAO_BY_IATA3,
  normalizeWorkerAircraftTail
} from "./station-fleet-catalog";

export { normalizeWorkerAircraftTail };

export interface WorkerEnv {
  readonly CREW_ROOMS: DurableObjectNamespace;
  readonly STATION_HUBS: DurableObjectNamespace;
  readonly GLOBAL_ADMIN: DurableObjectNamespace;
  readonly CREW_SPACES?: DurableObjectNamespace;

  readonly APP_ENV?: string;
  readonly AERODATABOX_PROVIDER?: string;
  readonly FLIGHT_API_MIN_INTERVAL_MS?: string;
  readonly WEATHERAPI_ATTRIBUTION_ENABLED?: string;

  readonly JWT_SECRET?: string;
  readonly ADMIN_JWT_SECRET?: string;
  readonly PORTAL_JWT_SECRET?: string;
  readonly SSO_ENCRYPTION_KEY?: string;
  readonly POSTMARK_SERVER_TOKEN?: string;
  readonly CREW_INVITE_CODE?: string;
  readonly ADMIN_EMAILS?: string;
  readonly ADMIN_PASSWORD_HASH?: string;
  readonly ADMIN_TOTP_SECRET?: string;

  readonly AERODATABOX_API_KEY?: string;
  readonly FLIGHTAWARE_API_KEY?: string;
  readonly WEATHERAPI_API_KEY?: string;
  readonly REALTIME_APP_ID?: string;
  readonly REALTIME_APP_TOKEN?: string;
  readonly TURN_TOKEN_ID?: string;
  readonly TURN_API_TOKEN?: string;
}

export type CrewGroupStatus = "ACTIVE" | "SUSPENDED" | "ARCHIVED";
export type PassType = "AUTO_TRIAL" | "INDIVIDUAL" | "SPONSORED";
export type PassStatus = "active" | "expired" | "revoked";
export type CrewSpaceType = "PERSONAL" | "BYOP" | "SPONSORED";
export type TrialDurationDays = 90 | 60 | 30 | 14 | 0;

export type PortalRole = "ORG_ADMIN" | "STATION_ADMIN" | "PACK_AUDITOR";
export type PortalUserStatus = "INVITED" | "ACTIVE" | "DISABLED";
export type PortalAuthProvider = "password_totp" | "oidc_sso";
export type OrgStatus = "ACTIVE" | "SUSPENDED";
export type PackReleasePolicy = "STRICT_QA_AUDIT" | "STREAMLINED";

export interface OrgPublicSigningKeyDto {
  readonly keyId: string;
  readonly publicKeySpkiB64: string;
  readonly createdAt: number;
  readonly retiredAt?: number | null;
}

export interface OrgTrustAnchorDto {
  readonly orgId: string;
  readonly orgName: string;
  readonly packReleasePolicy: PackReleasePolicy;
  readonly activeKey: OrgPublicSigningKeyDto | null;
  readonly retiredKeys: readonly OrgPublicSigningKeyDto[];
}

export interface TrialSettingsRecord {
  readonly durationDays: TrialDurationDays;
  readonly spaceJoinVelocityCap30d: number;
  readonly paidFirstThresholdPct: number;
  readonly updatedAt: number;
}

export interface PassCountsSummary {
  readonly AUTO_TRIAL: number;
  readonly INDIVIDUAL: number;
  readonly SPONSORED: number;
}

export interface CompactCrewSpacePolicy {
  readonly spaceId: string;
  readonly spaceType: "BYOP";
  readonly creatorPassId: string;
  readonly activeVersion: number;
  readonly graceVersion: number | null;
  readonly graceExpiresAt: number | null;
  readonly frozen: boolean;
  readonly unavailable?: boolean;
}

export interface SignedTokenPayload {
  readonly role: "crew" | "admin" | "portal";
  readonly typ?:
    | "crew_invite"
    | "crew_session"
    | "admin_session"
    | "portal_session";
  readonly env?: string;
  readonly sv?: number;
  readonly g?: string;
  readonly v?: number;
  readonly passId?: string;
  readonly passVer?: number;
  readonly passType?: PassType;
  readonly spaceId?: string;
  readonly spaceVer?: number;
  readonly spaceType?: CrewSpaceType;
  readonly uid?: string;
  readonly orgId?: string;
  readonly pRole?: PortalRole;
  readonly email?: string;
  readonly deviceId?: string;
  readonly iat: number;
  readonly exp?: number;
}

export interface CompactGroupPolicy {
  readonly groupId: string;
  readonly isDefault: boolean;
  readonly activeVersion: number;
  readonly graceVersion: number | null;
  readonly graceExpiresAt: number | null;
  readonly status: CrewGroupStatus;
  readonly orgTrust?: OrgTrustAnchorDto | null;
}

export interface CompactPolicyMapDto {
  readonly defaultGroupId: string;
  readonly groups: Readonly<Record<string, CompactGroupPolicy>>;
  readonly unavailable?: boolean;
}

export interface AdminCrewGroupRecord {
  readonly groupId: string;
  readonly isDefault: boolean;
  readonly label: string;
  readonly notes: string;
  readonly contacts: readonly string[];
  readonly activeVersion: number;
  readonly graceVersion: number | null;
  readonly graceExpiresAt: number | null;
  readonly graceDays: number;
  readonly rotatedAt: number;
  readonly backupCode: string;
  readonly headcountLimit: number;
  readonly blockOverLimit: boolean;
  readonly activeDevices30d: number;
  readonly status: CrewGroupStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SendTemplateRecord {
  readonly subject: string;
  readonly body: string;
  readonly updatedAt: number;
}

export interface ApiSettingsRecord {
  readonly provider: "APIMARKET" | "RAPIDAPI" | "DIRECT";
  readonly monthlyUnitCap: number;
  readonly fidsCacheMinutes: number;
  readonly tailCacheMinutes: number;
  readonly updatedAt: string;
}

export type WorkerAircraftArea = "LINE" | "HGR";
export type WorkerAircraftBoardStatus = "GREEN" | "HELP" | "OTS";

export interface LiveBoardAircraftRecord {
  readonly tail: string;
  readonly turnId: string;
  readonly stationIcao: string;
  readonly fleet: string;
  readonly area: WorkerAircraftArea;
  readonly status: WorkerAircraftBoardStatus;
  readonly statusReason: string;
  readonly statusUpdatedBy: string;
  readonly statusUpdatedAt: number;
  readonly flight: string;
  readonly gate: string;
  readonly ron: string;
  readonly eta: string;
  readonly crewNames: readonly string[];
  readonly crewCount: number;
  readonly lastActionAt: number;
}

export const WORKER_VERSION = "2.0.0";
export const WORKER_USER_AGENT = `DownLock-HUD/${WORKER_VERSION} (https://downlockhud.app)`;

export const CHAT_RETENTION_MS = 10 * 60 * 60 * 1000;
export const LIVE_BOARD_INACTIVITY_MS = 6 * 60 * 60 * 1000;
export const STALE_AC_RETENTION_MS = 14 * 60 * 60 * 1000;
export const LOBBY_IDLE_PRUNE_MS = 30 * 24 * 60 * 60 * 1000;
export const ACTIVE_DEVICE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const GROUP_POLICY_CACHE_TTL_MS = 30 * 1000;
export const SPACE_POLICY_CACHE_TTL_MS = 30 * 1000;
export const PASS_INSPECT_CACHE_TTL_MS = 30 * 1000;
export const TRIAL_SETTINGS_CACHE_TTL_MS = 60 * 1000;
export const PASS_LINK_TTL_MS = 10 * 60 * 1000;
export const DEV_ANCHOR_MAX_AGE_SEC = 34_560_000;
export const API_SETTINGS_CACHE_TTL_MS = 60 * 1000;
export const CREW_ROOM_POLICY_CHECK_MS = 30 * 1000;
export const DEVICE_CHECKIN_THROTTLE_MS = 24 * 60 * 60 * 1000;
export const MAX_STATION_CUSTOM_LOBBIES = 50;
export const MAX_STATION_BOARD_AIRCRAFT = 120;
export const MAX_ROOM_VOICE_PEERS = 25;
export const MAX_ROOM_SOCKETS = 120;
export const MAX_ROOM_STORED_MESSAGES = 200;
export const MAX_WS_FRAME_BYTES = 4_096;

export function cleanLobbyLabel(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 -]/g, "")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .slice(0, 24)
    .trim();
}

export function normalizeAppEnv(rawEnv?: string): string {
  const clean = (rawEnv ?? "production")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  return clean || "production";
}

export function buildEnvCacheUrl(
  appEnv: string | undefined,
  subPath: string
): string {
  const envSlug = normalizeAppEnv(appEnv);
  const cleanSub = subPath.replace(/^\/+/, "");
  return `https://cache.downlockhud.internal/${envSlug}/${cleanSub}`;
}

export function normalizeWorkerStationIcao(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (clean.length < 3) return "";
  if (clean.length >= 4) return clean.slice(0, 4);
  return WORKER_NON_K_ICAO_BY_IATA3[clean] ?? `K${clean}`;
}

export function toWorkerStation3(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (clean.length < 3) return "";
  if (clean.length === 3) return clean;
  const trimmed4 = clean.slice(0, 4);
  if (WORKER_IATA3_BY_NON_K_ICAO[trimmed4]) {
    return WORKER_IATA3_BY_NON_K_ICAO[trimmed4]!;
  }
  if ((trimmed4.startsWith("K") || trimmed4.startsWith("C")) && trimmed4.length === 4) {
    return trimmed4.slice(1);
  }
  return trimmed4.slice(-3);
}

const ALLOWED_HTTPS_APP_HOSTS = new Set<string>([
  "downlockhud.app",
  "www.downlockhud.app",
  "staging.downlockhud.app"
]);

export function isAllowedOrigin(originHeader: string | null, appEnv?: string): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_HTTPS_APP_HOSTS.has(host)) {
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
      : "https://downlockhud.app";

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Accept, X-DownLock-Crew-Token, X-DownLock-Admin-Token, X-DownLock-Portal-Token, X-DownLock-Device-Id, X-Request-Id",
    "Access-Control-Expose-Headers": "X-Request-Id",
    "Access-Control-Max-Age": "86400",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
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
      "Cache-Control": "private, no-store",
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
  return tagObservedErrorResponse(
    jsonResponse({ error, code }, status, request, appEnv),
    code
  );
}

export function getAdminDoStub(env: WorkerEnv): DurableObjectStub {
  return wrapObservedDoStub(
    env.GLOBAL_ADMIN.get(env.GLOBAL_ADMIN.idFromName("global:admin")),
    "GlobalAdminDO"
  );
}

export function getCrewSpaceStub(
  env: WorkerEnv,
  shardName: string
): DurableObjectStub | null {
  if (!env.CREW_SPACES) return null;
  return wrapObservedDoStub(
    env.CREW_SPACES.get(env.CREW_SPACES.idFromName(shardName)),
    "CrewSpaceDO"
  );
}

export function spaceIdToOperationalGroupId(
  spaceIdRaw: string,
  spaceType?: CrewSpaceType
): string {
  const trimmed = spaceIdRaw.trim();
  if (
    spaceType === "PERSONAL" ||
    trimmed.toLowerCase().startsWith("personal:")
  ) {
    const rawPass = trimmed.replace(/^personal:/i, "").trim().toUpperCase();
    const core = rawPass
      .replace(/^PS_/, "")
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 20);
    return core ? `P_${core}` : "P_PERSONAL";
  }
  return (
    trimmed
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "")
      .slice(0, 24) || "DEFAULT"
  );
}

export function getStationHubStub(
  env: WorkerEnv,
  groupId: string,
  stationRaw: string
): DurableObjectStub {
  const cleanGroup = groupId.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "") || "DEFAULT";
  const icao = normalizeWorkerStationIcao(stationRaw) || "KDAL";
  return wrapObservedDoStub(
    env.STATION_HUBS.get(env.STATION_HUBS.idFromName(`hub:${cleanGroup}:${icao}`)),
    "StationHubDO"
  );
}

export function buildLiveBoardEdgeCacheUrl(
  groupIdRaw: string,
  stationRaw: string,
  appEnv?: string
): string {
  const cleanGroup =
    groupIdRaw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "") || "DEFAULT";
  const icao = normalizeWorkerStationIcao(stationRaw) || "KDAL";
  return buildEnvCacheUrl(
    appEnv,
    `live-board/v2/${encodeURIComponent(cleanGroup)}/${icao}`
  );
}

export function getCrewRoomStub(
  env: WorkerEnv,
  doRoomId: string
): DurableObjectStub {
  return wrapObservedDoStub(
    env.CREW_ROOMS.get(env.CREW_ROOMS.idFromName(doRoomId)),
    "CrewRoomDO"
  );
}

export function buildScopedDoRoomId(
  groupIdRaw: string,
  stationIcao: string,
  rawRoomId: string
): { readonly clientRoomId: string; readonly doRoomId: string } | null {
  const groupId = groupIdRaw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (!groupId || stationIcao.length !== 4 || !rawRoomId || rawRoomId.length > 96) {
    return null;
  }

  for (const kind of ["lobby", "ac"] as const) {
    const directPrefix = `${kind}:${stationIcao}:`;
    const scopedPrefix = `${kind}:${groupId}:${stationIcao}:`;
    let rawSuffix = "";
    if (rawRoomId.startsWith(directPrefix)) {
      rawSuffix = rawRoomId.slice(directPrefix.length).trim();
    } else if (rawRoomId.startsWith(scopedPrefix)) {
      rawSuffix = rawRoomId.slice(scopedPrefix.length).trim();
    } else {
      continue;
    }
    if (!rawSuffix || rawSuffix.includes(":")) return null;

    if (kind === "lobby") {
      const normalizedUpper = rawSuffix.toUpperCase().replace(/\s+/g, " ").trim();
      const clean = cleanLobbyLabel(rawSuffix);
      if (clean.length < 2 || clean.length > 24 || clean !== normalizedUpper) {
        return null;
      }
      return {
        clientRoomId: `lobby:${stationIcao}:${clean}`,
        doRoomId: `lobby:${groupId}:${stationIcao}:${clean}`
      };
    }

    const cleanTail = normalizeWorkerAircraftTail(rawSuffix);
    if (!cleanTail) return null;
    return {
      clientRoomId: `ac:${stationIcao}:${cleanTail}`,
      doRoomId: `ac:${groupId}:${stationIcao}:${cleanTail}`
    };
  }
  return null;
}
