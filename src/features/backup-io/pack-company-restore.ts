import {
  COMPANY_ETOPS_PREFS_IDB_KEY,
  COMPANY_FLEET_ROSTER_IDB_KEY,
  getCompanyEtopsPrefs,
  initCompanyPackPrefsStore,
  planPackRosterAndEtopsRecords,
  sanitizeCompanyEtopsPrefsRecord,
  sanitizeCompanyFleetRosterEntries,
  type CompanyFleetRosterEntry,
  type StoredCompanyEtopsPrefsRecord,
  type StoredCompanyFleetRosterRecord
} from "@entities/profile/company-pack-prefs";
import {
  getProfile,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import type {
  InspectedCompanyPackPayload,
  ValidatedMasterPackManifest
} from "@features/backup-io/pack-schemas";
import {
  getCarrierOptionByCode,
  sanitizeCarrierFilterCodes
} from "@shared/config/carriers";
import {
  ALL_KNOWN_FLEETS,
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  normalizeFleetCode,
  sortFleetCodes
} from "@shared/config/fleets";
import {
  DEFAULT_ETOPS_ATA_PRESET,
  isDefaultAllEtopsScope,
  normalizeEtopsAtaChaptersList,
  normalizeItemEtopsScope,
  type EtopsMode,
  type EtopsScopeValue
} from "@shared/lib/etops-rules";

const COMMERCIAL_FLEET_SET = new Set<string>(
  COMMERCIAL_OEM_GROUPS.flatMap((g) => g.fleets)
);
const GA_FLEET_SET = new Set<string>(GA_OEM_GROUPS.flatMap((g) => g.fleets));

export interface CompanyPackProfilePreviewInfo {
  readonly operatedFleets: readonly string[];
  readonly carrierFilter: string | null;
  readonly carrierDisplayLabel: string;
  readonly fleetRosterCount: number;
  readonly etopsMode: EtopsMode;
  readonly etopsTailCount: number;
  readonly isFirstRunPreLock: boolean;
  readonly v2DeltaNotice: string | null;
}

export function resolveNormalizedDocEtopsScope(
  isGeneral: boolean,
  rawScope: EtopsScopeValue | undefined
): EtopsScopeValue | undefined {
  if (isGeneral || !rawScope || isDefaultAllEtopsScope(rawScope)) {
    return undefined;
  }
  return normalizeItemEtopsScope(rawScope);
}

export function areDocEtopsScopesEqual(
  a: EtopsScopeValue | undefined,
  b: EtopsScopeValue | undefined
): boolean {
  const normA = normalizeItemEtopsScope(a);
  const normB = normalizeItemEtopsScope(b);
  return normA.etops === normB.etops && normA.nonEtops === normB.nonEtops;
}

export function computeCompanyPackProfilePreviewInfo(
  payload: InspectedCompanyPackPayload
): CompanyPackProfilePreviewInfo {
  const { manifest, fleetRoster } = payload;
  const operatedFleets = sortFleetCodes(
    (manifest.companyProfile?.companyFleets ?? [])
      .map((f) => normalizeFleetCode(f))
      .filter((f) => ALL_KNOWN_FLEETS.includes(f))
  );
  const carrierCodes = manifest.companyProfile?.carrierFilter
    ? sanitizeCarrierFilterCodes([manifest.companyProfile.carrierFilter])
    : [];
  const carrierFilter = carrierCodes[0] ?? null;
  const carrierOpt = carrierFilter
    ? getCarrierOptionByCode(carrierFilter)
    : undefined;
  const carrierDisplayLabel = carrierOpt
    ? carrierOpt.label
    : (carrierFilter ?? "NONE");

  const etopsMode: EtopsMode =
    manifest.etopsConfig?.mode === "by_tail" ? "by_tail" : "none";
  const fleetRosterCount = fleetRoster.length;
  const etopsTailCount =
    etopsMode === "by_tail"
      ? fleetRoster.filter((entry) => Boolean(entry.etops)).length
      : 0;

  const prof = getProfile();
  const isFirstRunPreLock = !isProfileUnlocked(prof);
  let v2DeltaNotice: string | null = null;

  if (!isFirstRunPreLock) {
    const prevPrefs = getCompanyEtopsPrefs();
    const notices: string[] = [];
    if (
      operatedFleets.length > 0 &&
      JSON.stringify(prevPrefs.companyFleets) !== JSON.stringify(operatedFleets)
    ) {
      const missingFromMine = operatedFleets.filter(
        (fl) => !prof.myFleets.fleets.includes(fl)
      );
      if (missingFromMine.length > 0) {
        notices.push(
          `PACK FLEETS INCLUDE ${missingFromMine.join(", ")} (YOUR MY FLEETS STAY UNCHANGED)`
        );
      } else if (prevPrefs.activePackId === manifest.packId) {
        notices.push(
          `PACK OPERATED FLEETS: ${operatedFleets.join(", ")} (YOUR MY FLEETS STAY UNCHANGED)`
        );
      }
    }
    if (
      carrierFilter &&
      prevPrefs.carrierFilter !== carrierFilter &&
      !prof.carrierFilter.includes(carrierFilter)
    ) {
      notices.push(
        `PACK CARRIER FILTER: ${carrierDisplayLabel} (YOUR CARRIER FILTER STAYS UNCHANGED)`
      );
    }
    if (notices.length > 0) {
      v2DeltaNotice = notices.join(" • ");
    }
  }

  return {
    operatedFleets,
    carrierFilter,
    carrierDisplayLabel,
    fleetRosterCount,
    etopsMode,
    etopsTailCount,
    isFirstRunPreLock,
    v2DeltaNotice
  };
}

export function planCompanyPackRosterAndPrefs(
  payload: InspectedCompanyPackPayload,
  nowMs: number
): {
  readonly rosterRecord: StoredCompanyFleetRosterRecord;
  readonly prefsRecord: StoredCompanyEtopsPrefsRecord;
} {
  const { manifest, fleetRoster } = payload;
  const etopsMode: EtopsMode =
    manifest.etopsConfig?.mode === "by_tail" ? "by_tail" : "none";
  const rawChapters = manifest.etopsConfig?.etopsAtaChapters;
  const incomingAtaChapters =
    etopsMode === "by_tail"
      ? rawChapters !== undefined
        ? normalizeEtopsAtaChaptersList(rawChapters)
        : [...DEFAULT_ETOPS_ATA_PRESET]
      : [];
  const companyFleets = sortFleetCodes(
    (manifest.companyProfile?.companyFleets ?? [])
      .map((f) => normalizeFleetCode(f))
      .filter((f) => ALL_KNOWN_FLEETS.includes(f))
  );
  const carrierCodes = manifest.companyProfile?.carrierFilter
    ? sanitizeCarrierFilterCodes([manifest.companyProfile.carrierFilter])
    : [];
  const incomingRoster: CompanyFleetRosterEntry[] = fleetRoster.map((entry) => ({
    tail: entry.tail,
    ...(entry.nose ? { nose: entry.nose } : {}),
    fleet: entry.fleet,
    etops: etopsMode === "by_tail" ? Boolean(entry.etops) : false,
    packId: manifest.packId
  }));

  return planPackRosterAndEtopsRecords({
    packId: manifest.packId,
    incomingRoster,
    incomingMode: etopsMode,
    incomingAtaChapters,
    incomingCompanyFleets: companyFleets,
    incomingCarrierFilter: carrierCodes[0] ?? null,
    nowMs
  });
}

export async function applyFirstRunCompanyPackProfilePrefill(
  manifest: ValidatedMasterPackManifest
): Promise<boolean> {
  const prof = getProfile();
  // STRICT GUARDRAIL: NEVER overwrite mechanic-owned fields on an already-unlocked device!
  if (isProfileUnlocked(prof)) {
    return false;
  }

  const companyFleets = sortFleetCodes(
    (manifest.companyProfile?.companyFleets ?? [])
      .map((f) => normalizeFleetCode(f))
      .filter((f) => ALL_KNOWN_FLEETS.includes(f))
  );
  const carrierCodes = manifest.companyProfile?.carrierFilter
    ? sanitizeCarrierFilterCodes([manifest.companyProfile.carrierFilter])
    : [];

  if (companyFleets.length === 0 && carrierCodes.length === 0) {
    return false;
  }

  const hasComm = companyFleets.some((f) => COMMERCIAL_FLEET_SET.has(f));
  const hasGa = companyFleets.some((f) => GA_FLEET_SET.has(f));

  await updateProfile({
    ...(companyFleets.length > 0
      ? {
          myFleets: {
            commercialEnabled: prof.myFleets.commercialEnabled || hasComm || !hasGa,
            gaEnabled: prof.myFleets.gaEnabled || hasGa,
            fleets: companyFleets
          }
        }
      : {}),
    ...(carrierCodes.length > 0 ? { carrierFilter: carrierCodes } : {})
  });
  return true;
}

export function sanitizeBackupCompanyRecords(
  rawRoster: unknown,
  rawPrefs: unknown,
  nowMs: number
): {
  readonly rosterRecord: StoredCompanyFleetRosterRecord | null;
  readonly prefsRecord: StoredCompanyEtopsPrefsRecord | null;
} {
  const rosterRecord: StoredCompanyFleetRosterRecord | null =
    rawRoster !== undefined
      ? {
          key: COMPANY_FLEET_ROSTER_IDB_KEY,
          entries: sanitizeCompanyFleetRosterEntries(rawRoster),
          updatedAt: nowMs
        }
      : null;
  const prefsRecord: StoredCompanyEtopsPrefsRecord | null =
    rawPrefs !== undefined
      ? sanitizeCompanyEtopsPrefsRecord(rawPrefs, nowMs)
      : null;
  return { rosterRecord, prefsRecord };
}

export {
  COMPANY_ETOPS_PREFS_IDB_KEY,
  COMPANY_FLEET_ROSTER_IDB_KEY,
  initCompanyPackPrefsStore
};
