import {
  planMergedLotoConfig,
  type LotoConfigRecord
} from "@entities/loto-config/store";
import {
  COMPANY_ETOPS_PREFS_IDB_KEY,
  COMPANY_FLEET_ROSTER_IDB_KEY,
  getCompanyEtopsPrefs,
  getCompanyFleetRoster,
  initCompanyPackPrefsStore,
  sanitizeCompanyEtopsPrefsRecord,
  sanitizeCompanyFleetRosterEntries,
  sanitizeOptionalPackName,
  sanitizeOptionalPackVersion,
  type CompanyFleetRosterEntry,
  type StoredCompanyEtopsPrefsRecord,
  type StoredCompanyFleetRosterRecord
} from "@entities/profile/company-pack-prefs";
import {
  getProfile,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import {
  areDocEtopsScopesEqual,
  commitCompanyPackStoresTx,
  computeCanonicalTaskFingerprint,
  normalizePackAta,
  planTaskTemplatesRestore,
  reloadCompanyPackStoresAndBroadcast,
  resolveBackupDocExtAndMime,
  resolveNormalizedDocEtopsScope,
  stageCompanyPackDocsAndFolders
} from "@features/backup-io/pack-company-stage-tx";
import { sanitizeKnownCompanyFleets } from "@features/backup-io/pack-etops-roster";
import type {
  InspectedCompanyPackPayload,
  ValidatedMasterPackManifest
} from "@features/backup-io/pack-schemas";
import {
  getCarrierOptionByCode,
  sanitizeCarrierFilterCodes
} from "@shared/config/carriers";
import {
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  sortFleetCodes
} from "@shared/config/fleets";
import {
  DEFAULT_ETOPS_ATA_PRESET,
  normalizeEtopsAtaChaptersList,
  type EtopsControlVisibility,
  type EtopsMode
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

function extractPackProfileHeader(manifest: ValidatedMasterPackManifest) {
  const operatedFleets = sanitizeKnownCompanyFleets(
    manifest.companyProfile?.companyFleets
  );
  const carrierCodes = manifest.companyProfile?.carrierFilter
    ? sanitizeCarrierFilterCodes([manifest.companyProfile.carrierFilter])
    : [];
  return {
    operatedFleets,
    carrierCodes,
    carrierFilter: carrierCodes[0] ?? null,
    etopsMode: (manifest.etopsConfig?.mode === "by_tail"
      ? "by_tail"
      : "none") as EtopsMode
  };
}

export function computeCompanyPackProfilePreviewInfo(
  payload: InspectedCompanyPackPayload
): CompanyPackProfilePreviewInfo {
  const { manifest, fleetRoster } = payload;
  const { operatedFleets, carrierFilter, etopsMode } =
    extractPackProfileHeader(manifest);
  const carrierDisplayLabel =
    (carrierFilter && getCarrierOptionByCode(carrierFilter)?.label) ||
    carrierFilter ||
    "NONE";
  const etopsTailCount =
    etopsMode === "by_tail"
      ? fleetRoster.filter((e) => Boolean(e.etops)).length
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
    if (notices.length > 0) v2DeltaNotice = notices.join(" • ");
  }

  return {
    operatedFleets,
    carrierFilter,
    carrierDisplayLabel,
    fleetRosterCount: fleetRoster.length,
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
  const { operatedFleets, carrierFilter, etopsMode } =
    extractPackProfileHeader(manifest);
  const etopsAtaChapters =
    etopsMode === "by_tail"
      ? normalizeEtopsAtaChaptersList(
          manifest.etopsConfig?.etopsAtaChapters ?? [
            ...DEFAULT_ETOPS_ATA_PRESET
          ]
        )
      : [];
  const incomingRoster: CompanyFleetRosterEntry[] = fleetRoster.map(
    (entry) => ({
      tail: entry.tail,
      ...(entry.nose ? { nose: entry.nose } : {}),
      fleet: entry.fleet,
      etops: etopsMode === "by_tail" && Boolean(entry.etops),
      packId: manifest.packId
    })
  );
  const mergedRoster = sanitizeCompanyFleetRosterEntries([
    ...getCompanyFleetRoster().filter(
      (r) => r.packId && r.packId !== manifest.packId
    ),
    ...sanitizeCompanyFleetRosterEntries(incomingRoster, manifest.packId)
  ]);

  const prevPrefs = getCompanyEtopsPrefs();
  const wasEtopsLocked = Boolean(
    prevPrefs.activePackId && prevPrefs.etopsMode === "by_tail"
  );
  const keepManual =
    etopsMode !== "by_tail" &&
    prevPrefs.activePackId === manifest.packId &&
    prevPrefs.etopsMode === etopsMode &&
    prevPrefs.etopsControlManualOverride;
  const etopsControl: EtopsControlVisibility =
    etopsMode === "by_tail" || wasEtopsLocked
      ? "show"
      : keepManual
        ? prevPrefs.etopsControl
        : "hide";

  return {
    rosterRecord: {
      key: COMPANY_FLEET_ROSTER_IDB_KEY,
      entries: mergedRoster,
      updatedAt: nowMs
    },
    prefsRecord: {
      key: COMPANY_ETOPS_PREFS_IDB_KEY,
      etopsControl,
      etopsControlManualOverride: keepManual,
      activePackId: manifest.packId,
      activePackName:
        sanitizeOptionalPackName(manifest.packName) ??
        manifest.packId.toUpperCase(),
      activePackVersion: sanitizeOptionalPackVersion(manifest.version) ?? "1.0",
      etopsMode,
      etopsAtaChapters,
      companyFleets: sortFleetCodes(operatedFleets),
      carrierFilter,
      updatedAt: nowMs
    }
  };
}

export function planCompanyPackLotoConfig(
  baseConfig: LotoConfigRecord,
  packId: string,
  packLoto: ValidatedMasterPackManifest["lotoConfig"],
  nowMs: number
): LotoConfigRecord {
  const keptBase: LotoConfigRecord = {
    ...baseConfig,
    lotoTypes: baseConfig.lotoTypes.filter(
      (t) => t.isBuiltIn || t.packId !== packId
    ),
    customFields: baseConfig.customFields.filter((f) => f.packId !== packId),
    doorDefinitions: baseConfig.doorDefinitions.filter(
      (d) => d.isBuiltIn || d.packId !== packId
    )
  };
  return planMergedLotoConfig(
    {
      ...keptBase,
      lotoTypes: keptBase.lotoTypes.filter((t) => Boolean(t.isBuiltIn)),
      customFields: [],
      doorDefinitions: keptBase.doorDefinitions.filter((d) =>
        Boolean(d.isBuiltIn)
      )
    },
    {
      cbDisplayFormat: packLoto.cbFormatMode,
      lotoTypes: [
        ...packLoto.customTypes.map((t) => ({ ...t, packId })),
        ...keptBase.lotoTypes.filter((t) => !t.isBuiltIn)
      ],
      customFields: [
        ...packLoto.customFields.map((f) => ({ ...f, packId })),
        ...keptBase.customFields
      ],
      doorDefinitions: [
        ...packLoto.customDoors.map((d) => ({ ...d, packId })),
        ...keptBase.doorDefinitions.filter((d) => !d.isBuiltIn)
      ]
    },
    nowMs
  );
}

export async function applyFirstRunCompanyPackProfilePrefill(
  manifest: ValidatedMasterPackManifest
): Promise<boolean> {
  const prof = getProfile();
  if (isProfileUnlocked(prof)) return false;

  const companyFleets = sanitizeKnownCompanyFleets(
    manifest.companyProfile?.companyFleets
  );
  const carrierCodes = manifest.companyProfile?.carrierFilter
    ? sanitizeCarrierFilterCodes([manifest.companyProfile.carrierFilter])
    : [];
  if (companyFleets.length === 0 && carrierCodes.length === 0) return false;

  const hasComm = companyFleets.some((f) => COMMERCIAL_FLEET_SET.has(f));
  const hasGa = companyFleets.some((f) => GA_FLEET_SET.has(f));
  await updateProfile({
    ...(companyFleets.length > 0
      ? {
          myFleets: {
            commercialEnabled:
              prof.myFleets.commercialEnabled || hasComm || !hasGa,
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
  nowMs: number,
  rawPackMeta?: readonly {
    readonly packId?: string;
    readonly packName?: string;
    readonly version?: string;
  }[]
): {
  readonly rosterRecord: StoredCompanyFleetRosterRecord | null;
  readonly prefsRecord: StoredCompanyEtopsPrefsRecord | null;
} {
  const primaryMeta = rawPackMeta?.[0];
  const rosterRecord: StoredCompanyFleetRosterRecord | null =
    rawRoster !== undefined
      ? {
          key: COMPANY_FLEET_ROSTER_IDB_KEY,
          entries: sanitizeCompanyFleetRosterEntries(
            rawRoster,
            primaryMeta?.packId
          ),
          updatedAt: nowMs
        }
      : null;
  const prefsRecord: StoredCompanyEtopsPrefsRecord | null =
    rawPrefs !== undefined
      ? sanitizeCompanyEtopsPrefsRecord(rawPrefs, nowMs, {
          packId: primaryMeta?.packId ?? null,
          packName: primaryMeta?.packName ?? null,
          version: primaryMeta?.version ?? null
        })
      : primaryMeta?.packId
        ? sanitizeCompanyEtopsPrefsRecord(
            { activePackId: primaryMeta.packId },
            nowMs,
            {
              packId: primaryMeta.packId,
              packName: primaryMeta.packName ?? null,
              version: primaryMeta.version ?? null
            }
          )
        : null;
  return { rosterRecord, prefsRecord };
}

export {
  areDocEtopsScopesEqual,
  commitCompanyPackStoresTx,
  COMPANY_ETOPS_PREFS_IDB_KEY,
  COMPANY_FLEET_ROSTER_IDB_KEY,
  computeCanonicalTaskFingerprint,
  initCompanyPackPrefsStore,
  normalizePackAta,
  planTaskTemplatesRestore,
  reloadCompanyPackStoresAndBroadcast,
  resolveBackupDocExtAndMime,
  resolveNormalizedDocEtopsScope,
  stageCompanyPackDocsAndFolders
};
