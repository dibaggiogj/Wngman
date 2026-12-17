import { normalizeAircraftLaunchTail } from "@entities/aircraft/store-helpers";
import {
  getCompanyEtopsMode,
  getCompanyFleetRoster,
  getCompanyRosterEntryByTail,
  getInstalledCompanyPackSummary
} from "@entities/profile/company-pack-prefs";
import { markDurableUnsavedChange } from "@entities/profile/storage-health";
import { IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode, type FleetCategory } from "@shared/config/fleets";
import { apiFetchJson, fetchSameOriginJson } from "@shared/lib/http";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbClear, idbGetAll, idbPut, idbPutMany } from "@shared/storage/idb";

export interface KnownTailRecord {
  readonly tail: string;
  readonly etops: boolean;
  readonly fleetOverride: string;
  readonly updatedAt: number;
}

export interface FaaRegistryEntry {
  readonly mfr: string;
  readonly model: string;
  readonly fleet: string;
  readonly cat: FleetCategory;
  readonly hex?: string;
  readonly reg?: string;
}

export interface FaaCommercialPack {
  readonly version: number;
  readonly generatedAt: string;
  readonly tails: Readonly<Record<string, FaaRegistryEntry>>;
}

export type NoseMatchTier = 1 | 2 | 3;

export interface TailLookupMatch {
  readonly tail: string;
  readonly fleet: string;
  readonly mfr: string;
  readonly model: string;
  readonly category: FleetCategory;
  readonly etopsRemembered: boolean;
  readonly isMyFleet: boolean;
  readonly reg?: string;
  readonly isKnownTail?: boolean;
  readonly isLeasedTrust?: boolean;
  readonly isCompanyRoster?: boolean;
  readonly rosterNose?: string;
  readonly tier?: NoseMatchTier;
}

export interface NosePrefixSearchOptions {
  readonly carrierFilter?: readonly string[];
  readonly showAllCarriers?: boolean;
  readonly onHiddenCarrierCount?: (hiddenCount: number) => void;
}

const MAX_NOSE_MATCH_RESULTS = 30;

const knownTailsMap = new Map<string, KnownTailRecord>();
let commercialPackCache: Readonly<Record<string, FaaRegistryEntry>> | null = null;
let commercialPackPromise: Promise<Readonly<Record<string, FaaRegistryEntry>>> | null = null;
const gaShardMemCache = new Map<string, Readonly<Record<string, FaaRegistryEntry>>>();

const cleanTailKey = normalizeAircraftLaunchTail;

function getGaShardPrefix(tail: string): string {
  const body = tail.replace(/^N/i, "").toUpperCase();
  return body.slice(0, 2).padEnd(2, "_");
}

export async function initKnownTailsStore(): Promise<void> {
  const records = await idbGetAll<KnownTailRecord>(IDB_STORES.KNOWN_TAILS);
  knownTailsMap.clear();
  for (const rec of records) {
    if (rec.tail) {
      knownTailsMap.set(rec.tail.toUpperCase(), rec);
    }
  }
}

export function getKnownTail(tailRaw: string): KnownTailRecord | undefined {
  const key = cleanTailKey(tailRaw);
  return key ? knownTailsMap.get(key) : undefined;
}

export function getAllKnownTails(): KnownTailRecord[] {
  return Array.from(knownTailsMap.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveKnownTailPreferences(
  tailRaw: string,
  patch: { readonly etops?: boolean; readonly fleetOverride?: string }
): Promise<KnownTailRecord | null> {
  const tail = cleanTailKey(tailRaw);
  if (!tail) return null;

  const existing = knownTailsMap.get(tail);
  const rosterDefaultEtops =
    getCompanyEtopsMode() === "by_tail" &&
    Boolean(getCompanyRosterEntryByTail(tail)?.etops);
  const nextRecord: KnownTailRecord = {
    tail,
    etops:
      patch.etops !== undefined
        ? patch.etops
        : (existing?.etops ?? rosterDefaultEtops),
    fleetOverride:
      patch.fleetOverride !== undefined
        ? normalizeFleetCode(patch.fleetOverride)
        : (existing?.fleetOverride ?? ""),
    updatedAt: Date.now()
  };

  await idbPut(IDB_STORES.KNOWN_TAILS, nextRecord);
  knownTailsMap.set(tail, nextRecord);
  void markDurableUnsavedChange(1);
  broadcastTabStoreMutation("known_tails");
  return nextRecord;
}

export function sanitizeKnownTailsForRestore(
  records: readonly Partial<KnownTailRecord>[],
  existingRecords: readonly KnownTailRecord[],
  merge = true
): KnownTailRecord[] {
  const map = new Map<string, KnownTailRecord>();
  if (merge) {
    for (const ex of existingRecords) {
      map.set(ex.tail, ex);
    }
  }
  for (const item of records) {
    const tail = cleanTailKey(String(item?.tail ?? ""));
    if (!tail) continue;
    const incomingTs =
      typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
        ? Math.floor(item.updatedAt)
        : Date.now();
    const current = map.get(tail);
    if (current && current.updatedAt > incomingTs) continue;
    map.set(tail, {
      tail,
      etops: Boolean(item.etops),
      fleetOverride: normalizeFleetCode(String(item.fleetOverride ?? "")),
      updatedAt: incomingTs
    });
  }
  return Array.from(map.values());
}

export async function importKnownTailsSnapshot(
  records: readonly KnownTailRecord[],
  merge = true
): Promise<void> {
  if (!merge) {
    knownTailsMap.clear();
    await idbClear(IDB_STORES.KNOWN_TAILS);
  }

  const sanitized: KnownTailRecord[] = [];
  for (const item of records) {
    const tail = cleanTailKey(item.tail);
    if (!tail) continue;
    const current = knownTailsMap.get(tail);
    if (current && current.updatedAt > item.updatedAt) continue;

    const normalized: KnownTailRecord = {
      tail,
      etops: Boolean(item.etops),
      fleetOverride: normalizeFleetCode(item.fleetOverride ?? ""),
      updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now()
    };
    knownTailsMap.set(tail, normalized);
    sanitized.push(normalized);
  }

  await idbPutMany(IDB_STORES.KNOWN_TAILS, sanitized);
}

async function ensureCommercialPackLoaded(): Promise<
  Readonly<Record<string, FaaRegistryEntry>>
> {
  if (commercialPackCache) return commercialPackCache;
  if (commercialPackPromise) return commercialPackPromise;

  commercialPackPromise = (async () => {
    try {
      const data = await fetchSameOriginJson<FaaCommercialPack>(
        "/faa/commercial-pack.json",
        { diagnosticScope: "FAA_PACK" }
      );
      if (data && data.tails && typeof data.tails === "object") {
        commercialPackCache = data.tails;
        return commercialPackCache;
      }
    } catch {
      // Offline cold-boot before SW precache or test environment without static server:
      // leave commercialPackCache = null so future calls retry cleanly instead of latching {}.
    }
    return {};
  })();

  try {
    return await commercialPackPromise;
  } finally {
    commercialPackPromise = null;
  }
}

async function fetchGaShard(
  prefixRaw: string
): Promise<Readonly<Record<string, FaaRegistryEntry>>> {
  const prefix = prefixRaw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "")
    .slice(0, 2);
  if (prefix.length < 2) return {};

  const mem = gaShardMemCache.get(prefix);
  if (mem) return mem;

  try {
    const shard = await apiFetchJson<Record<string, FaaRegistryEntry>>(
      `/api/faa-shard/${encodeURIComponent(prefix)}`,
      { auth: "public", timeoutMs: 4_500, diagnosticScope: "FAA_SHARD" }
    );
    if (shard && typeof shard === "object") {
      gaShardMemCache.set(prefix, shard);
      return shard;
    }
  } catch {
    // Graceful offline fallback when GA shard has not been cached yet
  }
  return {};
}

export async function resolveTailMetadata(tailRaw: string): Promise<{
  readonly tail: string;
  readonly fleet: string;
  readonly etops: boolean;
  readonly mfr: string;
  readonly model: string;
}> {
  const tail = cleanTailKey(tailRaw);
  const localMem = knownTailsMap.get(tail);
  const rosterEntry = getCompanyRosterEntryByTail(tail);
  const commPack = await ensureCommercialPackLoaded();
  let faaEntry = commPack[tail];

  if (!faaEntry && !rosterEntry && tail.startsWith("N") && tail.length >= 3) {
    const shard = await fetchGaShard(getGaShardPrefix(tail));
    faaEntry = shard[tail];
  }

  const registryFleet = faaEntry ? normalizeFleetCode(faaEntry.fleet) : "";
  const resolvedFleet =
    localMem?.fleetOverride || rosterEntry?.fleet || registryFleet;
  const resolvedEtops =
    localMem !== undefined
      ? localMem.etops
      : rosterEntry
        ? getCompanyEtopsMode() === "by_tail" && Boolean(rosterEntry.etops)
        : false;

  return {
    tail,
    fleet: resolvedFleet,
    etops: resolvedEtops,
    mfr: faaEntry?.mfr ?? "",
    model: faaEntry?.model ?? ""
  };
}

export interface UnifiedTailLookupPrefix {
  readonly targetPrefix: string;
  readonly gaShardPrefix: string;
  readonly isUsRegistryPrefix: boolean;
}

export function normalizeUnifiedTailLookupPrefix(
  rawQuery: string
): UnifiedTailLookupPrefix | null {
  const rawClean = rawQuery
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!rawClean) return null;

  if (rawClean.includes("-") && !rawClean.startsWith("N-")) {
    if (rawClean.length < 3) return null;
    return {
      targetPrefix: rawClean,
      gaShardPrefix: "",
      isUsRegistryPrefix: false
    };
  }

  const alnum = rawClean.replace(/[^A-Z0-9]/g, "");
  if (!alnum) return null;

  if (alnum.startsWith("N")) {
    const body = alnum.slice(1);
    if (body.length < 3 || body.length > 5 || !/^[0-9][0-9A-Z]*$/.test(body)) {
      return null;
    }
    return {
      targetPrefix: `N${body}`,
      gaShardPrefix: body.slice(0, 2),
      isUsRegistryPrefix: true
    };
  }

  if (
    /^\d{3,4}$/.test(alnum) ||
    (/^[1-9][0-9A-Z]{2,4}$/.test(alnum) && alnum.length <= 5)
  ) {
    return {
      targetPrefix: `N${alnum}`,
      gaShardPrefix: alnum.slice(0, 2),
      isUsRegistryPrefix: true
    };
  }

  if (/^[A-MO-Z][A-Z0-9]{2,6}$/.test(alnum)) {
    return {
      targetPrefix: alnum,
      gaShardPrefix: "",
      isUsRegistryPrefix: false
    };
  }

  return null;
}

export function isManagedCompanyRosterActive(): boolean {
  return (
    Boolean(getInstalledCompanyPackSummary()) &&
    getCompanyFleetRoster().length > 0
  );
}

export async function searchTailsUnified(
  rawQuery: string,
  myFleets: readonly string[],
  includeGa: boolean,
  options: NosePrefixSearchOptions = {}
): Promise<TailLookupMatch[]> {
  const rawClean = rawQuery
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const rawAlnum = rawClean.replace(/[^A-Z0-9]/g, "");
  const parsedPrefix = normalizeUnifiedTailLookupPrefix(rawQuery);
  const companyRoster = getCompanyFleetRoster();

  if (!parsedPrefix && (companyRoster.length === 0 || rawAlnum.length < 3)) {
    options.onHiddenCarrierCount?.(0);
    return [];
  }

  const myFleetSet = new Set(myFleets.map((f) => normalizeFleetCode(f)));
  const selectedCarriers = new Set(
    (options.carrierFilter ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean)
  );
  const managedRosterActive = isManagedCompanyRosterActive();
  const filterActive = selectedCarriers.size > 0;
  const etopsByTailActive = getCompanyEtopsMode() === "by_tail";

  // Priority 1: Company TAIL ROSTER matches by normalized TAIL or NOSE #
  const rosterMatchedTails = new Set<string>();
  const rosterMatches: TailLookupMatch[] = [];
  if (companyRoster.length > 0 && rawAlnum.length >= 3) {
    const usPrefix = parsedPrefix?.isUsRegistryPrefix ? parsedPrefix.targetPrefix : "";
    for (const entry of companyRoster) {
      const tailAlnum = entry.tail.replace(/-/g, "");
      const noseClean = entry.nose ?? "";
      const noseAlnum = noseClean.replace(/-/g, "");
      const tailHit =
        entry.tail.startsWith(rawClean) ||
        tailAlnum.startsWith(rawAlnum) ||
        (Boolean(usPrefix) && entry.tail.startsWith(usPrefix));
      const noseHit =
        Boolean(noseClean) &&
        (noseClean.startsWith(rawClean) || noseAlnum.startsWith(rawAlnum));
      if (!tailHit && !noseHit) continue;

      rosterMatchedTails.add(entry.tail);
      const localMem = knownTailsMap.get(entry.tail);
      const fleet = localMem?.fleetOverride || entry.fleet;
      const etopsRemembered =
        localMem !== undefined
          ? Boolean(localMem.etops)
          : etopsByTailActive && Boolean(entry.etops);
      rosterMatches.push({
        tail: entry.tail,
        fleet,
        mfr: "",
        model: "",
        category: "COMMERCIAL",
        etopsRemembered,
        isMyFleet: myFleetSet.has(fleet),
        isKnownTail: Boolean(localMem),
        isLeasedTrust: false,
        isCompanyRoster: true,
        ...(entry.nose ? { rosterNose: entry.nose } : {}),
        tier: 1
      });
    }

    rosterMatches.sort((a, b) => {
      const exactA =
        a.tail === rawClean ||
        (Boolean(usPrefix) && a.tail === usPrefix) ||
        a.rosterNose === rawClean ||
        a.rosterNose === rawAlnum;
      const exactB =
        b.tail === rawClean ||
        (Boolean(usPrefix) && b.tail === usPrefix) ||
        b.rosterNose === rawClean ||
        b.rosterNose === rawAlnum;
      if (exactA !== exactB) return exactA ? -1 : 1;
      if (a.isMyFleet !== b.isMyFleet) return a.isMyFleet ? -1 : 1;
      return a.tail.localeCompare(b.tail);
    });
  }

  if (!parsedPrefix) {
    options.onHiddenCarrierCount?.(0);
    return rosterMatches.slice(0, MAX_NOSE_MATCH_RESULTS);
  }

  const { targetPrefix, gaShardPrefix, isUsRegistryPrefix } = parsedPrefix;

  const candidateEntries = new Map<string, FaaRegistryEntry>();
  if (isUsRegistryPrefix) {
    const commPack = await ensureCommercialPackLoaded();
    for (const [tail, entry] of Object.entries(commPack)) {
      if (tail.startsWith(targetPrefix) && !rosterMatchedTails.has(tail)) {
        candidateEntries.set(tail, entry);
      }
    }

    if (includeGa && gaShardPrefix.length === 2) {
      const gaShard = await fetchGaShard(gaShardPrefix);
      for (const [tail, entry] of Object.entries(gaShard)) {
        if (
          tail.startsWith(targetPrefix) &&
          !rosterMatchedTails.has(tail) &&
          !candidateEntries.has(tail)
        ) {
          candidateEntries.set(tail, entry);
        }
      }
    }
  }

  // Ensure locally remembered known_tails matching the prefix are always included
  for (const [tail, mem] of knownTailsMap.entries()) {
    if (
      tail.startsWith(targetPrefix) &&
      !rosterMatchedTails.has(tail) &&
      !candidateEntries.has(tail)
    ) {
      candidateEntries.set(tail, {
        mfr: "",
        model: "",
        fleet: mem.fleetOverride || "",
        cat: "COMMERCIAL"
      });
    }
  }

  const allMatches: TailLookupMatch[] = Array.from(candidateEntries.entries()).map(
    ([tail, entry]) => {
      const localMem = knownTailsMap.get(tail);
      const isKnownTail = Boolean(localMem);
      const fleet = localMem?.fleetOverride || normalizeFleetCode(entry.fleet);
      const isMyFleet = myFleetSet.has(fleet);
      const reg = entry.reg ? entry.reg.trim().toUpperCase() : "";
      const isLeasedTrust = reg === "TRUST";

      let tier: NoseMatchTier = 1;
      if (managedRosterActive) {
        tier = 3;
      } else if (filterActive) {
        if (isKnownTail || (reg && selectedCarriers.has(reg))) {
          tier = 1;
        } else if (isLeasedTrust && isMyFleet) {
          tier = 2;
        } else {
          tier = 3;
        }
      }

      return {
        tail,
        fleet,
        mfr: entry.mfr,
        model: entry.model,
        category: entry.cat,
        etopsRemembered: Boolean(localMem?.etops),
        isMyFleet,
        ...(reg ? { reg } : {}),
        isKnownTail,
        isLeasedTrust,
        tier
      };
    }
  );

  allMatches.sort((a, b) => {
    const tierA = a.tier ?? 1;
    const tierB = b.tier ?? 1;
    if (tierA !== tierB) return tierA - tierB;
    const exactA = a.tail === targetPrefix;
    const exactB = b.tail === targetPrefix;
    if (exactA !== exactB) return exactA ? -1 : 1;
    if (a.isMyFleet !== b.isMyFleet) return a.isMyFleet ? -1 : 1;
    return a.tail.localeCompare(b.tail);
  });

  if (!filterActive && !managedRosterActive) {
    options.onHiddenCarrierCount?.(0);
    return [...rosterMatches, ...allMatches].slice(0, MAX_NOSE_MATCH_RESULTS);
  }

  const tier3Count = allMatches.filter((m) => m.tier === 3).length;
  if (options.showAllCarriers) {
    options.onHiddenCarrierCount?.(0);
    return [...rosterMatches, ...allMatches].slice(0, MAX_NOSE_MATCH_RESULTS);
  }

  options.onHiddenCarrierCount?.(tier3Count);
  return [
    ...rosterMatches,
    ...allMatches.filter((m) => m.tier !== 3)
  ].slice(0, MAX_NOSE_MATCH_RESULTS);
}

export async function searchTailsByNosePrefix(
  noseDigitsRaw: string,
  myFleets: readonly string[],
  includeGa: boolean,
  options: NosePrefixSearchOptions = {}
): Promise<TailLookupMatch[]> {
  const digits = noseDigitsRaw.trim().replace(/[^0-9]/g, "");
  if (digits.length < 3 || digits.length > 4) {
    options.onHiddenCarrierCount?.(0);
    return [];
  }
  return searchTailsUnified(digits, myFleets, includeGa, options);
}

export function seedCommercialPackForTests(
  tails: Readonly<Record<string, FaaRegistryEntry>> | null
): void {
  commercialPackCache = tails;
}
