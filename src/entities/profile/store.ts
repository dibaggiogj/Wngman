import { sanitizeCarrierFilterCodes } from "@shared/config/carriers";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { sortFleetCodes } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import {
  formatDateKeyMmDdYy,
  getStationTimezone,
  makeId,
  normalizeStation3,
  toIcaoStation
} from "@shared/lib/format";
import { registerAuthTokenProviders } from "@shared/lib/http";
import {
  idbClear,
  idbDelete,
  idbGet,
  idbGetAll,
  idbPut,
  idbPutMany
} from "@shared/storage/idb";
import {
  deleteLocalBinary,
  readLocalBlob,
  writeLocalBinary
} from "@shared/storage/opfs";

export type ThemeMode = "dark" | "light" | "red";
export type TempUnit = "F" | "C";
export type WindUnit = "MPH" | "KT";
export type WalletCardSide = "front" | "back";
export type ProfileCardId =
  | "identity"
  | "fleets"
  | "display"
  | "permissions"
  | "workspace"
  | "history";

const VALID_PROFILE_CARD_IDS = new Set<ProfileCardId>([
  "identity",
  "fleets",
  "display",
  "permissions",
  "workspace",
  "history"
]);

export interface MyFleetsSelection {
  readonly commercialEnabled: boolean;
  readonly gaEnabled: boolean;
  readonly fleets: readonly string[];
}

export interface ProfilePreferences {
  readonly key: "singleton";
  readonly deviceId: string;
  readonly lastName: string;
  readonly firstInitial: string;
  readonly station: string;
  readonly myFleets: MyFleetsSelection;
  readonly carrierFilter: readonly string[];
  readonly runTaxiExp: string;
  readonly hasRunTaxiFront: boolean;
  readonly hasRunTaxiBack: boolean;
  readonly theme: ThemeMode;
  readonly railIconsOnly: boolean;
  readonly uiScale: number;
  readonly tempUnit: TempUnit;
  readonly windUnit: WindUnit;
  readonly lockedCards: readonly ProfileCardId[];
  readonly lastSeenWhatsNew: string;
  readonly crewToken: string;
  readonly crewGroupId: string;
  readonly crewSharePayload: string;
  readonly crewGraceExpiresAt: number | null;
  readonly lastDeviceCheckinAt: number;
  readonly updatedAt: number;
}

export interface CrewGraceState {
  readonly inGrace: boolean;
  readonly daysRemaining: number;
  readonly expiresAt: number | null;
}

export interface RunTaxiStatus {
  readonly state: "none" | "valid" | "expiring" | "expired";
  readonly daysRemaining: number;
  readonly label: string;
}

export interface FavoriteLobbyRecord {
  readonly roomId: string;
  readonly station: string;
  readonly lobbyName: string;
  readonly starred: boolean;
  readonly lastReadTs: number;
  readonly updatedAt: number;
}

export interface WorkHistoryEntry {
  readonly id: string;
  readonly tail: string;
  readonly station: string;
  readonly dateKey: string;
  readonly closedAt: number;
}

export interface WorkHistoryDateGroup {
  readonly dateKey: string;
  readonly latestTs: number;
  readonly entries: readonly WorkHistoryEntry[];
}

const RUN_TAXI_PATHS: Readonly<Record<WalletCardSide, string>> = {
  front: "wngman/run-taxi/front.webp",
  back: "wngman/run-taxi/back.webp"
};

const THEME_STORAGE_KEY = "wngman_theme_v2";

export function sanitizeThemeMode(raw: unknown): ThemeMode {
  if (raw === "light" || raw === "red" || raw === "dark") {
    return raw;
  }
  return "dark";
}

function sanitizeUiScale(raw: unknown): number {
  const num = typeof raw === "number" && Number.isFinite(raw) ? raw : LIMITS.UI_SCALE_DEFAULT;
  const snapped = Math.round(num / LIMITS.UI_SCALE_STEP) * LIMITS.UI_SCALE_STEP;
  return Math.min(LIMITS.UI_SCALE_MAX, Math.max(LIMITS.UI_SCALE_MIN, snapped));
}

function sanitizeLockedCards(
  raw: unknown,
  identityReady: boolean,
  fleetsReady: boolean
): ProfileCardId[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<ProfileCardId>();
  for (const item of raw) {
    if (typeof item === "string" && VALID_PROFILE_CARD_IDS.has(item as ProfileCardId)) {
      const id = item as ProfileCardId;
      if (id === "identity" && !identityReady) continue;
      if (id === "fleets" && !fleetsReady) continue;
      out.add(id);
    }
  }
  return Array.from(out);
}

export function parseUnsignedCrewTokenClaims(tokenRaw: string): {
  readonly g?: string;
  readonly v?: number;
  readonly deviceId?: string;
} | null {
  const tok = tokenRaw.trim();
  if (!tok.startsWith("wng_")) return null;
  const body = tok.slice(4);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0) return null;
  const b64Url = body.slice(0, dotIdx);
  try {
    const padded =
      b64Url.length % 4 === 0
        ? b64Url
        : b64Url + "=".repeat(4 - (b64Url.length % 4));
    const jsonText = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    return {
      ...(typeof parsed.g === "string" && parsed.g.trim()
        ? { g: parsed.g.trim().toUpperCase() }
        : {}),
      ...(typeof parsed.v === "number" ? { v: parsed.v } : {}),
      ...(typeof parsed.deviceId === "string" ? { deviceId: parsed.deviceId } : {})
    };
  } catch {
    return null;
  }
}

function createDefaultProfile(): ProfilePreferences {
  return {
    key: "singleton",
    deviceId: makeId("dev"),
    lastName: "",
    firstInitial: "",
    station: "",
    myFleets: {
      commercialEnabled: true,
      gaEnabled: false,
      fleets: []
    },
    carrierFilter: [],
    runTaxiExp: "",
    hasRunTaxiFront: false,
    hasRunTaxiBack: false,
    theme: "dark",
    railIconsOnly: false,
    uiScale: LIMITS.UI_SCALE_DEFAULT,
    tempUnit: "F",
    windUnit: "MPH",
    lockedCards: [],
    lastSeenWhatsNew: "",
    crewToken: "",
    crewGroupId: "",
    crewSharePayload: "",
    crewGraceExpiresAt: null,
    lastDeviceCheckinAt: 0,
    updatedAt: Date.now()
  };
}

let cachedProfile: ProfilePreferences = createDefaultProfile();
const favoritesCache = new Map<string, FavoriteLobbyRecord>();
let historyCache: WorkHistoryEntry[] = [];

registerAuthTokenProviders({
  getCrewToken: () => (cachedProfile.crewToken ? cachedProfile.crewToken : null),
  getDeviceId: () => cachedProfile.deviceId
});

export function getProfile(): ProfilePreferences {
  return cachedProfile;
}

export function getCrewGraceState(
  prof: ProfilePreferences = cachedProfile,
  nowMs = Date.now()
): CrewGraceState {
  const exp = prof.crewGraceExpiresAt;
  if (!prof.crewToken.trim() || typeof exp !== "number" || exp <= nowMs) {
    return { inGrace: false, daysRemaining: 0, expiresAt: null };
  }
  const days = Math.max(1, Math.ceil((exp - nowMs) / 86_400_000));
  return { inGrace: true, daysRemaining: days, expiresAt: exp };
}

export function isIdentityComplete(prof: ProfilePreferences = cachedProfile): boolean {
  const hasLast = prof.lastName.trim().length > 0;
  const hasInit = /^[A-Z]$/.test(prof.firstInitial.trim().toUpperCase());
  const hasSta = normalizeStation3(prof.station).length === 3;
  return hasLast && hasInit && hasSta;
}

export function isProfileUnlocked(prof: ProfilePreferences = cachedProfile): boolean {
  return isIdentityComplete(prof) && prof.myFleets.fleets.length > 0;
}

export function isProfileCardLocked(
  cardId: ProfileCardId,
  prof: ProfilePreferences = cachedProfile
): boolean {
  if (cardId === "identity" && !isIdentityComplete(prof)) return false;
  if (cardId === "fleets" && prof.myFleets.fleets.length === 0) return false;
  return prof.lockedCards.includes(cardId);
}

export async function setProfileCardLocked(
  cardId: ProfileCardId,
  locked: boolean
): Promise<ProfilePreferences> {
  const nextSet = new Set<ProfileCardId>(cachedProfile.lockedCards);
  if (locked) nextSet.add(cardId);
  else nextSet.delete(cardId);
  return updateProfile({ lockedCards: Array.from(nextSet) });
}

export function isCrewUnlocked(prof: ProfilePreferences = cachedProfile): boolean {
  return prof.crewToken.trim().length > 0;
}

export const hasCrewAccess = isCrewUnlocked;

export function getActorStamp(prof: ProfilePreferences = cachedProfile): string {
  const last = prof.lastName.trim().toUpperCase();
  const init = prof.firstInitial.trim().toUpperCase().slice(0, 1);
  if (!last) return "MECH";
  return init ? `${last} ${init}.` : last;
}

export function getHomeStation3(prof: ProfilePreferences = cachedProfile): string {
  return normalizeStation3(prof.station);
}

export function getHomeStationIcao(prof: ProfilePreferences = cachedProfile): string {
  return toIcaoStation(prof.station);
}

export function applyProfileDomPreferences(prof: ProfilePreferences = cachedProfile): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const body = document.body;

  const clampedScale = Math.min(
    LIMITS.UI_SCALE_MAX,
    Math.max(LIMITS.UI_SCALE_MIN, prof.uiScale || LIMITS.UI_SCALE_DEFAULT)
  );

  const cleanTheme = sanitizeThemeMode(prof.theme);
  root.setAttribute("data-theme", cleanTheme);
  body?.setAttribute("data-theme", cleanTheme);
  root.style.setProperty("--ui-scale", (clampedScale / 100).toFixed(2));

  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute(
      "content",
      cleanTheme === "light"
        ? "#eef2f7"
        : cleanTheme === "red"
          ? "#000000"
          : "#0b111a"
    );
  }
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, cleanTheme);
    } catch {
      // Ignore storage quota / private mode restrictions
    }
  }

  root.classList.toggle("rail-icons-only", prof.railIconsOnly);
  body?.classList.toggle("rail-icons-only", prof.railIconsOnly);
  body?.classList.toggle("profile-locked", !isProfileUnlocked(prof));
}

export async function initProfileStore(): Promise<ProfilePreferences> {
  const [stored, favs, hist] = await Promise.all([
    idbGet<ProfilePreferences>(IDB_STORES.PROFILE_PREFS, "singleton"),
    idbGetAll<FavoriteLobbyRecord>(IDB_STORES.LOBBY_FAVORITES),
    idbGetAll<WorkHistoryEntry>(IDB_STORES.WORK_HISTORY)
  ]);

  if (stored) {
    const mergedFleets: MyFleetsSelection = {
      commercialEnabled: stored.myFleets?.commercialEnabled ?? true,
      gaEnabled: stored.myFleets?.gaEnabled ?? false,
      fleets: Array.isArray(stored.myFleets?.fleets)
        ? sortFleetCodes(stored.myFleets.fleets)
        : []
    };
    const fallbackProf = createDefaultProfile();
    const inferredClaims = stored.crewToken
      ? parseUnsignedCrewTokenClaims(stored.crewToken)
      : null;
    const tempProf: ProfilePreferences = {
      ...fallbackProf,
      ...stored,
      key: "singleton",
      deviceId: stored.deviceId?.trim() || fallbackProf.deviceId,
      myFleets: mergedFleets,
      carrierFilter: sanitizeCarrierFilterCodes(stored.carrierFilter),
      theme: sanitizeThemeMode(stored.theme),
      uiScale: sanitizeUiScale(stored.uiScale),
      crewGroupId:
        stored.crewGroupId?.trim().toUpperCase() || inferredClaims?.g || "",
      crewGraceExpiresAt:
        typeof stored.crewGraceExpiresAt === "number"
          ? stored.crewGraceExpiresAt
          : null,
      lastDeviceCheckinAt:
        typeof stored.lastDeviceCheckinAt === "number"
          ? stored.lastDeviceCheckinAt
          : 0
    };
    cachedProfile = {
      ...tempProf,
      lockedCards: sanitizeLockedCards(
        stored.lockedCards,
        isIdentityComplete(tempProf),
        mergedFleets.fleets.length > 0
      )
    };
  } else {
    cachedProfile = createDefaultProfile();
    await idbPut(IDB_STORES.PROFILE_PREFS, cachedProfile);
  }

  favoritesCache.clear();
  for (const fav of favs) {
    favoritesCache.set(fav.roomId, fav);
  }

  historyCache = hist;
  await pruneWorkHistory30Days();

  applyProfileDomPreferences(cachedProfile);
  emitAppEvent("profile_changed", {
    unlocked: isProfileUnlocked(cachedProfile),
    station: getHomeStation3(cachedProfile)
  });
  return cachedProfile;
}

export async function updateProfile(
  patch: Partial<Omit<ProfilePreferences, "key" | "deviceId">>
): Promise<ProfilePreferences> {
  const cleanLast =
    patch.lastName !== undefined
      ? patch.lastName.trim().toUpperCase().slice(0, 32)
      : cachedProfile.lastName;
  const cleanInit =
    patch.firstInitial !== undefined
      ? patch.firstInitial.trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 1)
      : cachedProfile.firstInitial;
  const cleanSta =
    patch.station !== undefined
      ? normalizeStation3(patch.station)
      : cachedProfile.station;

  const cleanScale = sanitizeUiScale(patch.uiScale ?? cachedProfile.uiScale);
  const cleanTheme = sanitizeThemeMode(patch.theme ?? cachedProfile.theme);

  const rawFleets = patch.myFleets ?? cachedProfile.myFleets;
  const nextFleets: MyFleetsSelection = {
    commercialEnabled: Boolean(rawFleets.commercialEnabled),
    gaEnabled: Boolean(rawFleets.gaEnabled),
    fleets: sortFleetCodes(rawFleets.fleets ?? [])
  };
  const idReady =
    cleanLast.length > 0 &&
    /^[A-Z]$/.test(cleanInit) &&
    cleanSta.length === 3;
  const flReady = nextFleets.fleets.length > 0;
  const cleanLockedCards = sanitizeLockedCards(
    patch.lockedCards ?? cachedProfile.lockedCards,
    idReady,
    flReady
  );
  const cleanCarriers = sanitizeCarrierFilterCodes(
    patch.carrierFilter !== undefined ? patch.carrierFilter : cachedProfile.carrierFilter
  );

  const nextToken =
    patch.crewToken !== undefined ? patch.crewToken : cachedProfile.crewToken;
  const inferredGroup = nextToken
    ? parseUnsignedCrewTokenClaims(nextToken)?.g ?? ""
    : "";
  const nextGroupId =
    patch.crewGroupId !== undefined
      ? patch.crewGroupId.trim().toUpperCase()
      : nextToken
        ? cachedProfile.crewGroupId || inferredGroup
        : "";

  cachedProfile = {
    ...cachedProfile,
    ...patch,
    key: "singleton",
    deviceId: cachedProfile.deviceId,
    lastName: cleanLast,
    firstInitial: cleanInit,
    station: cleanSta,
    myFleets: nextFleets,
    carrierFilter: cleanCarriers,
    theme: cleanTheme,
    uiScale: cleanScale,
    lockedCards: cleanLockedCards,
    crewGroupId: nextGroupId,
    updatedAt: Date.now()
  };

  await idbPut(IDB_STORES.PROFILE_PREFS, cachedProfile);
  applyProfileDomPreferences(cachedProfile);
  emitAppEvent("profile_changed", {
    unlocked: isProfileUnlocked(cachedProfile),
    station: getHomeStation3(cachedProfile)
  });
  return cachedProfile;
}

export function computeRunTaxiStatus(
  expDateIso: string,
  nowMs = Date.now()
): RunTaxiStatus {
  const clean = expDateIso.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return { state: "none", daysRemaining: 0, label: "" };
  }
  const expEndMs = Date.parse(`${clean}T23:59:59`);
  if (!Number.isFinite(expEndMs)) {
    return { state: "none", daysRemaining: 0, label: "" };
  }
  const days = Math.ceil((expEndMs - nowMs) / (24 * 60 * 60 * 1000));
  if (days < 0) {
    return { state: "expired", daysRemaining: days, label: `EXPIRED (${clean})` };
  }
  if (days <= LIMITS.RUN_TAXI_EXPIRING_DAYS) {
    return { state: "expiring", daysRemaining: days, label: `EXPIRES IN ${days}D (${clean})` };
  }
  return { state: "valid", daysRemaining: days, label: `CURRENT • EXP ${clean}` };
}

export async function saveRunTaxiWalletImage(
  side: WalletCardSide,
  blob: Blob
): Promise<void> {
  await writeLocalBinary(RUN_TAXI_PATHS[side], blob);
  await updateProfile(
    side === "front" ? { hasRunTaxiFront: true } : { hasRunTaxiBack: true }
  );
}

export async function readRunTaxiWalletImage(side: WalletCardSide): Promise<Blob | null> {
  return readLocalBlob(RUN_TAXI_PATHS[side], "image/webp");
}

export async function deleteRunTaxiWalletImage(side: WalletCardSide): Promise<void> {
  await deleteLocalBinary(RUN_TAXI_PATHS[side]);
  await updateProfile(
    side === "front" ? { hasRunTaxiFront: false } : { hasRunTaxiBack: false }
  );
}

export function getStarredLobbiesForStation(stationIcao: string): FavoriteLobbyRecord[] {
  const target = stationIcao.trim().toUpperCase();
  return Array.from(favoritesCache.values())
    .filter((f) => f.starred && f.station === target)
    .sort((a, b) => a.lobbyName.localeCompare(b.lobbyName));
}

export function isLobbyStarred(roomId: string): boolean {
  return Boolean(favoritesCache.get(roomId)?.starred);
}

export async function toggleFavoriteLobby(
  stationIcao: string,
  lobbyName: string
): Promise<{ readonly ok: boolean; readonly starred: boolean; readonly error?: string }> {
  const sta = stationIcao.trim().toUpperCase();
  const cleanName = lobbyName.trim().toUpperCase().replace(/\s+/g, " ");
  const roomId = `lobby:${sta}:${cleanName}`;
  const existing = favoritesCache.get(roomId);
  const nextStarred = !existing?.starred;

  if (nextStarred) {
    const currentStarredCount = Array.from(favoritesCache.values()).filter(
      (f) => f.starred
    ).length;
    if (currentStarredCount >= LIMITS.MAX_FAVORITE_LOBBIES) {
      return {
        ok: false,
        starred: false,
        error: `MAXIMUM ${LIMITS.MAX_FAVORITE_LOBBIES} FAVORITE LOBBIES REACHED`
      };
    }
  }

  const updated: FavoriteLobbyRecord = {
    roomId,
    station: sta,
    lobbyName: cleanName,
    starred: nextStarred,
    lastReadTs: existing?.lastReadTs ?? 0,
    updatedAt: Date.now()
  };
  favoritesCache.set(roomId, updated);
  await idbPut(IDB_STORES.LOBBY_FAVORITES, updated);
  return { ok: true, starred: nextStarred };
}

export async function markRoomRead(roomId: string, tsMs = Date.now()): Promise<void> {
  const existing = favoritesCache.get(roomId);
  const parts = roomId.split(":");
  const updated: FavoriteLobbyRecord = {
    roomId,
    station: existing?.station ?? (parts[1] ?? ""),
    lobbyName: existing?.lobbyName ?? (parts.slice(2).join(":") || roomId),
    starred: existing?.starred ?? false,
    lastReadTs: Math.max(existing?.lastReadTs ?? 0, tsMs),
    updatedAt: Date.now()
  };
  favoritesCache.set(roomId, updated);
  await idbPut(IDB_STORES.LOBBY_FAVORITES, updated);
}

export function getRoomLastReadTs(roomId: string): number {
  return favoritesCache.get(roomId)?.lastReadTs ?? 0;
}

export async function pruneWorkHistory30Days(nowMs = Date.now()): Promise<void> {
  const cutoff = nowMs - LIMITS.WORK_HISTORY_RETENTION_MS;
  const expired = historyCache.filter((h) => h.closedAt < cutoff);
  if (expired.length === 0) return;
  historyCache = historyCache.filter((h) => h.closedAt >= cutoff);
  await Promise.all(expired.map((h) => idbDelete(IDB_STORES.WORK_HISTORY, h.id)));
}

export async function addWorkHistoryEntry(
  tail: string,
  stationRaw: string,
  closedAt = Date.now()
): Promise<WorkHistoryEntry> {
  await pruneWorkHistory30Days(closedAt);
  const sta3 = normalizeStation3(stationRaw) || getHomeStation3() || "---";
  const tz = getStationTimezone(sta3);
  const entry: WorkHistoryEntry = {
    id: makeId("hist"),
    tail: tail.trim().toUpperCase(),
    station: sta3,
    dateKey: formatDateKeyMmDdYy(closedAt, tz),
    closedAt
  };
  historyCache = [entry, ...historyCache];
  await idbPut(IDB_STORES.WORK_HISTORY, entry);
  return entry;
}

export function getWorkHistoryGroupedByDate(): WorkHistoryDateGroup[] {
  const groups = new Map<string, WorkHistoryEntry[]>();
  for (const item of historyCache) {
    const list = groups.get(item.dateKey) ?? [];
    list.push(item);
    groups.set(item.dateKey, list);
  }
  return Array.from(groups.entries())
    .map(([dateKey, entries]) => {
      const sorted = [...entries].sort((a, b) => b.closedAt - a.closedAt);
      return {
        dateKey,
        latestTs: sorted[0]?.closedAt ?? 0,
        entries: sorted
      };
    })
    .sort((a, b) => b.latestTs - a.latestTs);
}

export async function clearWorkHistory(): Promise<void> {
  historyCache = [];
  await idbClear(IDB_STORES.WORK_HISTORY);
}

export async function importFavoritesAndHistorySnapshot(
  favorites: readonly FavoriteLobbyRecord[],
  history: readonly WorkHistoryEntry[]
): Promise<void> {
  const cappedFavs = favorites.slice(0, LIMITS.MAX_FAVORITE_LOBBIES * 3);
  favoritesCache.clear();
  for (const fav of cappedFavs) {
    favoritesCache.set(fav.roomId, fav);
  }
  await idbClear(IDB_STORES.LOBBY_FAVORITES);
  await idbPutMany(IDB_STORES.LOBBY_FAVORITES, cappedFavs);

  historyCache = [...history];
  await idbClear(IDB_STORES.WORK_HISTORY);
  await idbPutMany(IDB_STORES.WORK_HISTORY, historyCache);
  await pruneWorkHistory30Days();
}

export function exportFavoritesAndHistorySnapshot(): {
  readonly favorites: readonly FavoriteLobbyRecord[];
  readonly history: readonly WorkHistoryEntry[];
} {
  return {
    favorites: Array.from(favoritesCache.values()),
    history: [...historyCache]
  };
}
