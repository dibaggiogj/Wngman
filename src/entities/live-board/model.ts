import { IDB_STORES } from "@shared/config/constants";
import { idbDelete, idbGet, idbGetAll, idbPut } from "@shared/storage/idb";

export type AircraftArea = "LINE" | "HGR";
export type AircraftBoardStatus = "GREEN" | "HELP" | "OTS";

export const LIVE_BOARD_INACTIVITY_MS = 6 * 60 * 60 * 1000;
export const LIVE_BOARD_CACHE_PREFIX = "live_board:";

export const BOARD_STATUS_PRESET_REASONS = [
  "HANDS",
  "TUG / GSE",
  "PARTS",
  "AVIONICS",
  "INSP / RII"
] as const;

export interface LiveBoardEntry {
  readonly tail: string;
  readonly turnId: string;
  readonly stationIcao: string;
  readonly fleet: string;
  readonly etops?: boolean;
  readonly area: AircraftArea;
  readonly status: AircraftBoardStatus;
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

export interface CachedLiveBoardSnapshot {
  readonly id: string;
  readonly groupId: string;
  readonly stationIcao: string;
  readonly fetchedAt: number;
  readonly aircraft: readonly LiveBoardEntry[];
}

const STATUS_SORT_RANK: Readonly<Record<AircraftBoardStatus, number>> = {
  OTS: 0,
  HELP: 1,
  GREEN: 2
};

export function normalizeAircraftArea(raw: unknown): AircraftArea {
  return String(raw ?? "")
    .trim()
    .toUpperCase() === "HGR"
    ? "HGR"
    : "LINE";
}

export function normalizeAircraftBoardStatus(raw: unknown): AircraftBoardStatus {
  const up = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (up === "OTS") return "OTS";
  if (up === "HELP") return "HELP";
  return "GREEN";
}

export function sanitizeAircraftStatusReason(raw: unknown, status: AircraftBoardStatus): string {
  if (status === "GREEN") return "";
  return String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 20)
    .trim();
}

export function normalizeLiveBoardEntry(raw: Partial<LiveBoardEntry>): LiveBoardEntry | null {
  const tail = String(raw.tail ?? "")
    .trim()
    .toUpperCase();
  if (!tail) return null;
  const status = normalizeAircraftBoardStatus(raw.status);
  const crewNames = Array.isArray(raw.crewNames)
    ? raw.crewNames
        .filter((x): x is string => typeof x === "string")
        .map((s) => s.trim().toUpperCase().replace(/\.+$/g, "").trim())
        .filter(Boolean)
    : [];
  return {
    tail,
    turnId: String(raw.turnId ?? "").trim(),
    stationIcao: String(raw.stationIcao ?? "")
      .trim()
      .toUpperCase(),
    fleet: String(raw.fleet ?? "")
      .trim()
      .toUpperCase(),
    ...(typeof raw.etops === "boolean" ? { etops: raw.etops } : {}),
    area: normalizeAircraftArea(raw.area),
    status,
    statusReason: sanitizeAircraftStatusReason(raw.statusReason, status),
    statusUpdatedBy: String(raw.statusUpdatedBy ?? "")
      .trim()
      .toUpperCase()
      .replace(/\.+$/g, "")
      .trim(),
    statusUpdatedAt: Math.max(0, Number(raw.statusUpdatedAt) || 0),
    flight: String(raw.flight ?? "")
      .trim()
      .toUpperCase(),
    gate: String(raw.gate ?? "")
      .trim()
      .toUpperCase(),
    ron: String(raw.ron ?? "")
      .trim()
      .toUpperCase(),
    eta: String(raw.eta ?? "")
      .trim()
      .toUpperCase(),
    crewNames,
    crewCount: Math.max(1, Number(raw.crewCount) || crewNames.length || 1),
    lastActionAt: Math.max(0, Number(raw.lastActionAt) || 0)
  };
}

export function compareTailsNaturalNumeric(aRaw: string, bRaw: string): number {
  const a = aRaw.trim().toUpperCase();
  const b = bRaw.trim().toUpperCase();
  if (a === b) return 0;

  const aParts = a.split(/(\d+)/).filter(Boolean);
  const bParts = b.split(/(\d+)/).filter(Boolean);
  const len = Math.min(aParts.length, bParts.length);

  for (let i = 0; i < len; i++) {
    const pa = aParts[i]!;
    const pb = bParts[i]!;
    if (pa === pb) continue;

    const aIsNum = /^\d+$/.test(pa);
    const bIsNum = /^\d+$/.test(pb);
    if (aIsNum && bIsNum) {
      const diff = Number(pa) - Number(pb);
      if (diff !== 0) return diff;
      if (pa.length !== pb.length) return pa.length - pb.length;
      continue;
    }
    return pa < pb ? -1 : 1;
  }

  return aParts.length - bParts.length;
}

export function sortLiveBoardEntries(entries: readonly LiveBoardEntry[]): LiveBoardEntry[] {
  return [...entries].sort((a, b) => {
    const rankDiff = STATUS_SORT_RANK[a.status] - STATUS_SORT_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;
    return compareTailsNaturalNumeric(a.tail, b.tail);
  });
}

export function partitionAndSortLiveBoard(
  entries: readonly LiveBoardEntry[],
  nowMs = Date.now()
): {
  readonly line: LiveBoardEntry[];
  readonly hgr: LiveBoardEntry[];
} {
  const cutoff = nowMs - LIVE_BOARD_INACTIVITY_MS;
  const fresh = entries.filter((item) => item.lastActionAt > 0 && item.lastActionAt >= cutoff);
  return {
    line: sortLiveBoardEntries(fresh.filter((item) => item.area === "LINE")),
    hgr: sortLiveBoardEntries(fresh.filter((item) => item.area === "HGR"))
  };
}

export function formatLiveBoardCrewSummary(
  crewNames: readonly string[],
  crewCount: number,
  maxShown = 2
): string {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of crewNames) {
    const name = raw.trim().toUpperCase().replace(/\.+$/g, "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    cleaned.push(name);
  }
  const total = Math.max(cleaned.length, Math.floor(Number(crewCount) || 0));
  if (cleaned.length === 0) {
    return total > 0 ? `CREW (${total})` : "--";
  }
  const cap = Math.max(1, maxShown);
  const shown = cleaned.slice(0, cap);
  if (total > shown.length) {
    return `${shown.join(", ")} (${total})`;
  }
  return shown.join(", ");
}

export function formatLiveBoardGateRonEta(
  entry: Pick<LiveBoardEntry, "gate" | "ron" | "eta">,
  compact = false
): string {
  const parts: string[] = [];
  const gate = entry.gate.trim().toUpperCase();
  const ron = entry.ron.trim().toUpperCase();
  const eta = entry.eta.trim().toUpperCase();

  if (gate) {
    parts.push(compact ? gate : `GATE ${gate}`);
  }
  if (ron) {
    parts.push(
      ron === "RON" || ron === "YES" || ron === "Y" ? "RON" : compact ? `RON ${ron}` : `RON ${ron}`
    );
  }
  if (eta) {
    parts.push(compact ? eta : `ETA ${eta}`);
  }

  return parts.length > 0 ? parts.join(" • ") : compact ? "RAMP" : "NO GATE / ETA";
}

export function formatUtcHhMmZ(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return "--:--Z";
  const d = new Date(epochMs);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}Z`;
}

export function makeLiveBoardCacheKey(groupIdRaw: string, stationIcaoRaw: string): string {
  const grp = groupIdRaw.trim().toUpperCase() || "DEFAULT";
  const sta = stationIcaoRaw.trim().toUpperCase() || "KDAL";
  return `${LIVE_BOARD_CACHE_PREFIX}${grp}:${sta}`;
}

export async function saveCachedLiveBoardSnapshot(params: {
  readonly groupId: string;
  readonly stationIcao: string;
  readonly aircraft: readonly LiveBoardEntry[];
  readonly fetchedAt?: number;
}): Promise<CachedLiveBoardSnapshot> {
  const groupId = params.groupId.trim().toUpperCase() || "DEFAULT";
  const stationIcao = params.stationIcao.trim().toUpperCase() || "KDAL";
  const record: CachedLiveBoardSnapshot = {
    id: makeLiveBoardCacheKey(groupId, stationIcao),
    groupId,
    stationIcao,
    fetchedAt: params.fetchedAt ?? Date.now(),
    aircraft: params.aircraft
  };
  await idbPut(IDB_STORES.HOME_WORKSPACE, record);
  return record;
}

export async function loadCachedLiveBoardSnapshot(
  groupIdRaw: string,
  stationIcaoRaw: string
): Promise<CachedLiveBoardSnapshot | null> {
  const groupId = groupIdRaw.trim().toUpperCase() || "DEFAULT";
  const stationIcao = stationIcaoRaw.trim().toUpperCase() || "KDAL";
  const key = makeLiveBoardCacheKey(groupId, stationIcao);
  const stored = await idbGet<Partial<CachedLiveBoardSnapshot>>(IDB_STORES.HOME_WORKSPACE, key);
  if (
    !stored ||
    stored.groupId !== groupId ||
    stored.stationIcao !== stationIcao ||
    !Array.isArray(stored.aircraft)
  ) {
    return null;
  }
  const normalized = stored.aircraft
    .map((item) => normalizeLiveBoardEntry(item))
    .filter((item): item is LiveBoardEntry => item !== null);
  return {
    id: key,
    groupId,
    stationIcao,
    fetchedAt: Number(stored.fetchedAt) || 0,
    aircraft: normalized
  };
}

export async function purgeCachedLiveBoards(keepGroupIdRaw?: string): Promise<void> {
  const keepGroup = keepGroupIdRaw?.trim().toUpperCase() ?? "";
  const all = await idbGetAll<{ readonly id?: string; readonly groupId?: string }>(
    IDB_STORES.HOME_WORKSPACE
  );
  for (const row of all) {
    const id = typeof row?.id === "string" ? row.id : "";
    if (!id.startsWith(LIVE_BOARD_CACHE_PREFIX)) continue;
    if (keepGroup && String(row.groupId ?? "").toUpperCase() === keepGroup) {
      continue;
    }
    await idbDelete(IDB_STORES.HOME_WORKSPACE, id);
  }
}
