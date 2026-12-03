import { IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode, type FleetCategory } from "@shared/config/fleets";
import { apiFetchJson, fetchSameOriginJson } from "@shared/lib/http";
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
}

export interface FaaCommercialPack {
  readonly version: number;
  readonly generatedAt: string;
  readonly tails: Readonly<Record<string, FaaRegistryEntry>>;
}

export interface TailLookupMatch {
  readonly tail: string;
  readonly fleet: string;
  readonly mfr: string;
  readonly model: string;
  readonly category: FleetCategory;
  readonly etopsRemembered: boolean;
  readonly isMyFleet: boolean;
}

const MAX_NOSE_MATCH_RESULTS = 30;

const knownTailsMap = new Map<string, KnownTailRecord>();
let commercialPackCache: Readonly<Record<string, FaaRegistryEntry>> | null = null;
let commercialPackPromise: Promise<Readonly<Record<string, FaaRegistryEntry>>> | null = null;
const gaShardMemCache = new Map<string, Readonly<Record<string, FaaRegistryEntry>>>();

function cleanTailKey(rawTail: string): string {
  const clean = rawTail.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!clean) return "";
  return clean.startsWith("N") ? clean : `N${clean}`;
}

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
  const nextRecord: KnownTailRecord = {
    tail,
    etops: patch.etops !== undefined ? patch.etops : (existing?.etops ?? false),
    fleetOverride:
      patch.fleetOverride !== undefined
        ? normalizeFleetCode(patch.fleetOverride)
        : (existing?.fleetOverride ?? ""),
    updatedAt: Date.now()
  };

  knownTailsMap.set(tail, nextRecord);
  await idbPut(IDB_STORES.KNOWN_TAILS, nextRecord);
  return nextRecord;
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
      // Offline cold-boot before SW precache or test environment without static server
    }
    commercialPackCache = {};
    return commercialPackCache;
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
  const commPack = await ensureCommercialPackLoaded();
  let faaEntry = commPack[tail];

  if (!faaEntry && tail.length >= 3) {
    const shard = await fetchGaShard(getGaShardPrefix(tail));
    faaEntry = shard[tail];
  }

  const registryFleet = faaEntry ? normalizeFleetCode(faaEntry.fleet) : "";
  const resolvedFleet = localMem?.fleetOverride || registryFleet;

  return {
    tail,
    fleet: resolvedFleet,
    etops: localMem?.etops ?? false,
    mfr: faaEntry?.mfr ?? "",
    model: faaEntry?.model ?? ""
  };
}

export async function searchTailsByNosePrefix(
  noseDigitsRaw: string,
  myFleets: readonly string[],
  includeGa: boolean
): Promise<TailLookupMatch[]> {
  const digits = noseDigitsRaw.trim().replace(/[^0-9]/g, "");
  if (digits.length < 3 || digits.length > 4) return [];

  const targetPrefix = `N${digits}`;
  const myFleetSet = new Set(myFleets.map((f) => normalizeFleetCode(f)));
  const commPack = await ensureCommercialPackLoaded();

  const candidateEntries: [string, FaaRegistryEntry][] = [];
  for (const [tail, entry] of Object.entries(commPack)) {
    if (tail.startsWith(targetPrefix)) {
      candidateEntries.push([tail, entry]);
    }
  }

  if (includeGa) {
    const gaShard = await fetchGaShard(digits.slice(0, 2));
    for (const [tail, entry] of Object.entries(gaShard)) {
      if (tail.startsWith(targetPrefix)) {
        candidateEntries.push([tail, entry]);
      }
    }
  }

  const matches: TailLookupMatch[] = candidateEntries.map(([tail, entry]) => {
    const localMem = knownTailsMap.get(tail);
    const fleet = localMem?.fleetOverride || normalizeFleetCode(entry.fleet);
    return {
      tail,
      fleet,
      mfr: entry.mfr,
      model: entry.model,
      category: entry.cat,
      etopsRemembered: Boolean(localMem?.etops),
      isMyFleet: myFleetSet.has(fleet)
    };
  });

  matches.sort((a, b) => {
    if (a.isMyFleet !== b.isMyFleet) return a.isMyFleet ? -1 : 1;
    return a.tail.localeCompare(b.tail);
  });

  return matches.slice(0, MAX_NOSE_MATCH_RESULTS);
}

export function seedCommercialPackForTests(
  tails: Readonly<Record<string, FaaRegistryEntry>>
): void {
  commercialPackCache = tails;
}
