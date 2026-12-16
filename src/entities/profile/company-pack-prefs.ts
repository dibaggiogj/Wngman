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
import { CompanyPackLockError } from "@shared/lib/pack-ownership";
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
  readonly activePackName: string | null;
  readonly activePackVersion: string | null;
  readonly etopsMode: EtopsMode;
  readonly etopsAtaChapters: readonly string[];
  readonly companyFleets: readonly string[];
  readonly carrierFilter: string | null;
  readonly updatedAt: number;
}

export interface InstalledCompanyPackSummary {
  readonly packId: string;
  readonly packName: string;
  readonly version: string;
  readonly etopsEnabled: boolean;
}

export const sanitizeOptionalPackName = (raw: unknown): string | null =>
  typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").toUpperCase().slice(0, 80) || null : null;

export const sanitizeOptionalPackVersion = (raw: unknown): string | null =>
  typeof raw === "string" ? raw.trim().replace(/\s+/g, "").slice(0, 32) || null : null;

export const createDefaultCompanyEtopsPrefs = (nowMs = 0): StoredCompanyEtopsPrefsRecord => ({
  key: COMPANY_ETOPS_PREFS_IDB_KEY,
  etopsControl: "show",
  etopsControlManualOverride: false,
  activePackId: null,
  activePackName: null,
  activePackVersion: null,
  etopsMode: "none",
  etopsAtaChapters: [...DEFAULT_ETOPS_ATA_PRESET],
  companyFleets: [],
  carrierFilter: null,
  updatedAt: nowMs
});

let cachedRosterList: CompanyFleetRosterEntry[] = [];
let cachedRosterByTail = new Map<string, CompanyFleetRosterEntry>();
let cachedEtopsPrefs: StoredCompanyEtopsPrefsRecord = createDefaultCompanyEtopsPrefs();
const prefsListeners = new Set<() => void>();

function notifyCompanyPrefsChanged(): void {
  for (const fn of Array.from(prefsListeners)) {
    try { fn(); } catch { /* Isolate subscriber errors */ }
  }
}

export function onCompanyPackPrefsChange(listener: () => void): () => void {
  prefsListeners.add(listener);
  return (): void => { prefsListeners.delete(listener); };
}

function rebuildRosterMemory(entries: readonly CompanyFleetRosterEntry[]): void {
  const byTail = new Map<string, CompanyFleetRosterEntry>();
  for (const entry of entries) {
    if (entry.tail) byTail.set(entry.tail, entry);
  }
  cachedRosterList = Array.from(byTail.values()).sort((a, b) => a.tail.localeCompare(b.tail));
  cachedRosterByTail = byTail;
}

export function clearCompanyPackPrefsMemory(): void {
  cachedRosterList = [];
  cachedRosterByTail = new Map();
  cachedEtopsPrefs = createDefaultCompanyEtopsPrefs();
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
    const nose = noseRaw && /^[A-Z0-9][A-Z0-9-]{0,11}$/.test(noseRaw) ? noseRaw : undefined;
    const packId = sanitizeOptionalPackId(obj.packId) ?? sanitizeOptionalPackId(fallbackPackId);
    byTail.set(tail, {
      tail,
      ...(nose ? { nose } : {}),
      fleet,
      etops: Boolean(obj.etops),
      ...(packId ? { packId } : {})
    });
    if (byTail.size >= 10_000) break;
  }
  return Array.from(byTail.values()).sort((a, b) => a.tail.localeCompare(b.tail));
}

export function sanitizeCompanyEtopsPrefsRecord(
  raw: unknown,
  nowMs = Date.now(),
  fallbackMeta?: {
    readonly packId?: string | null;
    readonly packName?: string | null;
    readonly version?: string | null;
  }
): StoredCompanyEtopsPrefsRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return createDefaultCompanyEtopsPrefs(nowMs);
  }
  const obj = raw as Record<string, unknown>;
  const etopsMode: EtopsMode = obj.etopsMode === "by_tail" ? "by_tail" : "none";
  const activePackId =
    obj.activePackId !== undefined
      ? (sanitizeOptionalPackId(obj.activePackId) ?? null)
      : (sanitizeOptionalPackId(fallbackMeta?.packId) ?? null);
  const isLocked = Boolean(activePackId && etopsMode === "by_tail");
  const etopsControl: EtopsControlVisibility = isLocked
    ? "show"
    : obj.etopsControl === "hide" ? "hide" : "show";
  const activePackName = activePackId
    ? sanitizeOptionalPackName(obj.activePackName) ??
      sanitizeOptionalPackName(fallbackMeta?.packName) ??
      activePackId.toUpperCase()
    : null;
  const activePackVersion = activePackId
    ? sanitizeOptionalPackVersion(obj.activePackVersion) ??
      sanitizeOptionalPackVersion(fallbackMeta?.version) ??
      "1.0"
    : null;
  const normChapters = normalizeEtopsAtaChaptersList(
    Array.isArray(obj.etopsAtaChapters) ? obj.etopsAtaChapters.map((c) => String(c ?? "")) : []
  );
  const companyFleets = Array.isArray(obj.companyFleets)
    ? sortFleetCodes(
        obj.companyFleets
          .map((f) => normalizeFleetCode(String(f ?? "")))
          .filter((f) => ALL_KNOWN_FLEETS.includes(f))
      )
    : [];
  const carrierCodes = obj.carrierFilter ? sanitizeCarrierFilterCodes([String(obj.carrierFilter)]) : [];

  return {
    key: COMPANY_ETOPS_PREFS_IDB_KEY,
    etopsControl,
    etopsControlManualOverride: isLocked ? false : Boolean(obj.etopsControlManualOverride),
    activePackId,
    activePackName,
    activePackVersion,
    etopsMode,
    etopsAtaChapters: normChapters.length > 0 || isLocked ? normChapters : [...DEFAULT_ETOPS_ATA_PRESET],
    companyFleets,
    carrierFilter: carrierCodes[0] ?? null,
    updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? Math.floor(obj.updatedAt) : nowMs
  };
}

export async function initCompanyPackPrefsStore(): Promise<void> {
  const [storedRoster, storedPrefs, storedMeta] = await Promise.all([
    idbGet<Partial<StoredCompanyFleetRosterRecord>>(IDB_STORES.PROFILE_PREFS, COMPANY_FLEET_ROSTER_IDB_KEY),
    idbGet<Partial<StoredCompanyEtopsPrefsRecord>>(IDB_STORES.PROFILE_PREFS, COMPANY_ETOPS_PREFS_IDB_KEY),
    idbGet<{ readonly packs?: readonly { readonly packName?: string; readonly version?: string }[] }>(
      IDB_STORES.PROFILE_PREFS,
      "phone_links_pack_meta_v1"
    )
  ]);
  const meta = storedMeta?.packs?.[0];
  rebuildRosterMemory(sanitizeCompanyFleetRosterEntries(storedRoster?.entries ?? []));
  cachedEtopsPrefs = storedPrefs
    ? sanitizeCompanyEtopsPrefsRecord(storedPrefs, storedPrefs.updatedAt ?? 0, {
        packName: meta?.packName ?? null,
        version: meta?.version ?? null
      })
    : createDefaultCompanyEtopsPrefs(0);
  notifyCompanyPrefsChanged();
}

export const getCompanyFleetRoster = (): readonly CompanyFleetRosterEntry[] => cachedRosterList;
export const getCompanyEtopsPrefs = (): StoredCompanyEtopsPrefsRecord => cachedEtopsPrefs;
export const getCompanyEtopsMode = (): EtopsMode => cachedEtopsPrefs.etopsMode;

export function getCompanyRosterEntryByTail(tailRaw: string): CompanyFleetRosterEntry | undefined {
  const norm = normalizeAircraftLaunchTail(tailRaw);
  return norm ? cachedRosterByTail.get(norm) : undefined;
}

export function isCompanyPackEtopsLocked(): boolean {
  return Boolean(cachedEtopsPrefs.activePackId && cachedEtopsPrefs.etopsMode === "by_tail");
}

export function getInstalledCompanyPackSummary(): InstalledCompanyPackSummary | null {
  if (!cachedEtopsPrefs.activePackId) return null;
  return {
    packId: cachedEtopsPrefs.activePackId,
    packName: cachedEtopsPrefs.activePackName ?? cachedEtopsPrefs.activePackId.toUpperCase(),
    version: cachedEtopsPrefs.activePackVersion ?? "1.0",
    etopsEnabled: cachedEtopsPrefs.etopsMode === "by_tail"
  };
}

export function getEtopsControlVisibility(): EtopsControlVisibility {
  return isCompanyPackEtopsLocked() ? "show" : cachedEtopsPrefs.etopsControl;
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
  if (next === "hide" && isCompanyPackEtopsLocked()) {
    throw new CompanyPackLockError("ETOPS REQUIRED BY COMPANY PACK");
  }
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
