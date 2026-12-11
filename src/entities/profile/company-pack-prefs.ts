import { normalizeAircraftLaunchTail } from "@entities/aircraft/store-helpers";
import { sanitizeCarrierFilterCodes } from "@shared/config/carriers";
import { IDB_STORES } from "@shared/config/constants";
import {
  ALL_KNOWN_FLEETS,
  normalizeFleetCode,
  sortFleetCodes
} from "@shared/config/fleets";
import {
  DEFAULT_ETOPS_ATA_PRESET,
  normalizeEtopsAtaChaptersList,
  type EtopsControlVisibility,
  type EtopsMode
} from "@shared/lib/etops-rules";
import { onAppEvent } from "@shared/lib/events";
import { sanitizeOptionalPackId } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbGet, idbPut } from "@shared/storage/idb";

export const COMPANY_FLEET_ROSTER_IDB_KEY = "company_fleet_roster_v1" as const;
export const COMPANY_ETOPS_PREFS_IDB_KEY = "company_etops_prefs_v1" as const;

export interface CompanyFleetRosterEntry {
  readonly tail: string;
  readonly nose?: string;
  readonly fleet: string;
  readonly etops: boolean;
  readonly packId?: string;
}

export interface StoredCompanyFleetRosterRecord {
  readonly key: typeof COMPANY_FLEET_ROSTER_IDB_KEY;
  readonly entries: readonly CompanyFleetRosterEntry[];
  readonly updatedAt: number;
}

export interface StoredCompanyEtopsPrefsRecord {
  readonly key: typeof COMPANY_ETOPS_PREFS_IDB_KEY;
  readonly etopsControl: EtopsControlVisibility;
  readonly etopsControlManualOverride: boolean;
  readonly activePackId: string | null;
  readonly etopsMode: EtopsMode;
  readonly etopsAtaChapters: readonly string[];
  readonly companyFleets: readonly string[];
  readonly carrierFilter: string | null;
  readonly updatedAt: number;
}

function createDefaultEtopsPrefs(nowMs = 0): StoredCompanyEtopsPrefsRecord {
  return {
    key: COMPANY_ETOPS_PREFS_IDB_KEY,
    etopsControl: "show",
    etopsControlManualOverride: false,
    activePackId: null,
    etopsMode: "none",
    etopsAtaChapters: [...DEFAULT_ETOPS_ATA_PRESET],
    companyFleets: [],
    carrierFilter: null,
    updatedAt: nowMs
  };
}

let cachedRosterList: CompanyFleetRosterEntry[] = [];
let cachedRosterByTail = new Map<string, CompanyFleetRosterEntry>();
let cachedEtopsPrefs: StoredCompanyEtopsPrefsRecord = createDefaultEtopsPrefs();
const prefsListeners = new Set<() => void>();

function notifyCompanyPrefsChanged(): void {
  for (const fn of Array.from(prefsListeners)) {
    try {
      fn();
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function onCompanyPackPrefsChange(listener: () => void): () => void {
  prefsListeners.add(listener);
  return (): void => {
    prefsListeners.delete(listener);
  };
}

function rebuildRosterMemory(entries: readonly CompanyFleetRosterEntry[]): void {
  const byTail = new Map<string, CompanyFleetRosterEntry>();
  for (const entry of entries) {
    if (entry.tail) byTail.set(entry.tail, entry);
  }
  cachedRosterList = Array.from(byTail.values()).sort((a, b) =>
    a.tail.localeCompare(b.tail)
  );
  cachedRosterByTail = byTail;
}

export function clearCompanyPackPrefsMemory(): void {
  cachedRosterList = [];
  cachedRosterByTail = new Map();
  cachedEtopsPrefs = createDefaultEtopsPrefs();
  notifyCompanyPrefsChanged();
}

onAppEvent("storage_reset_pre_teardown", clearCompanyPackPrefsMemory);

export function sanitizeCompanyFleetRosterEntries(
  rawList: unknown,
  fallbackPackId?: string
): CompanyFleetRosterEntry[] {
  if (!Array.isArray(rawList)) return [];
  const byTail = new Map<string, CompanyFleetRosterEntry>();
  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const tail = normalizeAircraftLaunchTail(String(obj.tail ?? ""));
    if (!tail || !/^[A-Z0-9][A-Z0-9-]{1,11}$/.test(tail)) continue;
    const fleet = normalizeFleetCode(String(obj.fleet ?? ""));
    if (!fleet || !ALL_KNOWN_FLEETS.includes(fleet)) continue;
    const noseRaw = String(obj.nose ?? "").trim().toUpperCase();
    const nose =
      noseRaw && /^[A-Z0-9][A-Z0-9-]{0,11}$/.test(noseRaw)
        ? noseRaw
        : undefined;
    const packId =
      sanitizeOptionalPackId(obj.packId) ??
      sanitizeOptionalPackId(fallbackPackId);
    byTail.set(tail, {
      tail,
      ...(nose ? { nose } : {}),
      fleet,
      etops: Boolean(obj.etops),
      ...(packId ? { packId } : {})
    });
    if (byTail.size >= 10_000) break;
  }
  return Array.from(byTail.values()).sort((a, b) =>
    a.tail.localeCompare(b.tail)
  );
}

export function sanitizeCompanyEtopsPrefsRecord(
  raw: unknown,
  nowMs = Date.now()
): StoredCompanyEtopsPrefsRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return createDefaultEtopsPrefs(nowMs);
  }
  const obj = raw as Record<string, unknown>;
  const etopsControl: EtopsControlVisibility =
    obj.etopsControl === "hide" ? "hide" : "show";
  const etopsMode: EtopsMode = obj.etopsMode === "by_tail" ? "by_tail" : "none";
  const activePackId = sanitizeOptionalPackId(obj.activePackId) ?? null;
  const rawChapters = Array.isArray(obj.etopsAtaChapters)
    ? obj.etopsAtaChapters.map((c) => String(c ?? ""))
    : [];
  const normalizedChapters = normalizeEtopsAtaChaptersList(rawChapters);
  const etopsAtaChapters =
    normalizedChapters.length > 0 || (activePackId && etopsMode === "by_tail")
      ? normalizedChapters
      : [...DEFAULT_ETOPS_ATA_PRESET];

  const companyFleets = Array.isArray(obj.companyFleets)
    ? sortFleetCodes(
        obj.companyFleets
          .map((f) => normalizeFleetCode(String(f ?? "")))
          .filter((f) => ALL_KNOWN_FLEETS.includes(f))
      )
    : [];
  const carrierCodes = obj.carrierFilter
    ? sanitizeCarrierFilterCodes([String(obj.carrierFilter)])
    : [];

  return {
    key: COMPANY_ETOPS_PREFS_IDB_KEY,
    etopsControl,
    etopsControlManualOverride: Boolean(obj.etopsControlManualOverride),
    activePackId,
    etopsMode,
    etopsAtaChapters,
    companyFleets,
    carrierFilter: carrierCodes[0] ?? null,
    updatedAt:
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
        ? Math.floor(obj.updatedAt)
        : nowMs
  };
}

export async function initCompanyPackPrefsStore(): Promise<void> {
  const [storedRoster, storedPrefs] = await Promise.all([
    idbGet<Partial<StoredCompanyFleetRosterRecord>>(
      IDB_STORES.PROFILE_PREFS,
      COMPANY_FLEET_ROSTER_IDB_KEY
    ),
    idbGet<Partial<StoredCompanyEtopsPrefsRecord>>(
      IDB_STORES.PROFILE_PREFS,
      COMPANY_ETOPS_PREFS_IDB_KEY
    )
  ]);

  rebuildRosterMemory(
    sanitizeCompanyFleetRosterEntries(storedRoster?.entries ?? [])
  );
  cachedEtopsPrefs = storedPrefs
    ? sanitizeCompanyEtopsPrefsRecord(storedPrefs, storedPrefs.updatedAt ?? 0)
    : createDefaultEtopsPrefs(0);
  notifyCompanyPrefsChanged();
}

export function getCompanyFleetRoster(): readonly CompanyFleetRosterEntry[] {
  return cachedRosterList;
}

export function getCompanyRosterEntryByTail(
  tailRaw: string
): CompanyFleetRosterEntry | undefined {
  const norm = normalizeAircraftLaunchTail(tailRaw);
  return norm ? cachedRosterByTail.get(norm) : undefined;
}

export function getCompanyEtopsPrefs(): StoredCompanyEtopsPrefsRecord {
  return cachedEtopsPrefs;
}

export function getEtopsControlVisibility(): EtopsControlVisibility {
  return cachedEtopsPrefs.etopsControl;
}

export function getCompanyEtopsMode(): EtopsMode {
  return cachedEtopsPrefs.etopsMode;
}

export function getActiveEtopsAtaChapters(): readonly string[] {
  return cachedEtopsPrefs.etopsMode === "by_tail"
    ? cachedEtopsPrefs.etopsAtaChapters
    : DEFAULT_ETOPS_ATA_PRESET;
}

export async function setEtopsControlVisibility(
  nextRaw: EtopsControlVisibility
): Promise<EtopsControlVisibility> {
  const next: EtopsControlVisibility = nextRaw === "hide" ? "hide" : "show";
  const record: StoredCompanyEtopsPrefsRecord = {
    ...cachedEtopsPrefs,
    key: COMPANY_ETOPS_PREFS_IDB_KEY,
    etopsControl: next,
    etopsControlManualOverride: true,
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.PROFILE_PREFS, record);
  cachedEtopsPrefs = record;
  notifyCompanyPrefsChanged();
  broadcastTabStoreMutation("profile");
  return next;
}

export function planPackRosterAndEtopsRecords(params: {
  readonly packId: string;
  readonly incomingRoster: readonly CompanyFleetRosterEntry[];
  readonly incomingMode: EtopsMode;
  readonly incomingAtaChapters: readonly string[];
  readonly incomingCompanyFleets: readonly string[];
  readonly incomingCarrierFilter: string | null;
  readonly nowMs: number;
}): {
  readonly rosterRecord: StoredCompanyFleetRosterRecord;
  readonly prefsRecord: StoredCompanyEtopsPrefsRecord;
} {
  const retainedOtherPacks = cachedRosterList.filter(
    (r) => r.packId && r.packId !== params.packId
  );
  const packStamped = sanitizeCompanyFleetRosterEntries(
    params.incomingRoster,
    params.packId
  );
  const mergedRoster = sanitizeCompanyFleetRosterEntries([
    ...retainedOtherPacks,
    ...packStamped
  ]);

  const samePackAndMode =
    cachedEtopsPrefs.activePackId === params.packId &&
    cachedEtopsPrefs.etopsMode === params.incomingMode;
  const defaultControl: EtopsControlVisibility =
    params.incomingMode === "by_tail" ? "show" : "hide";
  const etopsControl =
    samePackAndMode && cachedEtopsPrefs.etopsControlManualOverride
      ? cachedEtopsPrefs.etopsControl
      : defaultControl;
  const etopsAtaChapters =
    params.incomingMode === "by_tail"
      ? normalizeEtopsAtaChaptersList(params.incomingAtaChapters)
      : [];

  return {
    rosterRecord: {
      key: COMPANY_FLEET_ROSTER_IDB_KEY,
      entries: mergedRoster,
      updatedAt: params.nowMs
    },
    prefsRecord: {
      key: COMPANY_ETOPS_PREFS_IDB_KEY,
      etopsControl,
      etopsControlManualOverride:
        samePackAndMode && cachedEtopsPrefs.etopsControlManualOverride,
      activePackId: params.packId,
      etopsMode: params.incomingMode,
      etopsAtaChapters,
      companyFleets: sortFleetCodes(params.incomingCompanyFleets),
      carrierFilter: params.incomingCarrierFilter,
      updatedAt: params.nowMs
    }
  };
}
