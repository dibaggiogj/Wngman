import { validateSafePackDownloadZipUrl } from "@features/backup-io/pack-schemas";
import { extractPass1ComparableBaselineFromZipBytes } from "@pages/studio/studio-changelog";
import {
  appendChangelogOverflowToDirectoryArchive,
  compileMasterPackZipWithChangelog,
  computeStudioTotalPackBytes,
  formatMasterPackReleaseFilename,
  syncStudioPackToDirectoryHandle,
  writeMasterPackReleaseToDirectoryHandle
} from "@pages/studio/studio-fs";
import { detectStudioTaskDoorFleetMismatch } from "@pages/studio/studio-loto-modals";
import {
  findForbiddenAuthViolation,
  PackIdSchema,
  PackWeatherAlertEntrySchema
} from "@pages/studio/studio-schemas";
import {
  flushStudioReadWriteSyncNow,
  getEffectiveStudioReviewBaseline,
  getStudioReleaseNotesDraft,
  getStudioState,
  markStudioDirty,
  recordStudioCompiledCandidate,
  setStudioReleaseNotesDraft,
  updateStudioSelection,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { BACKUP_LIMITS } from "@shared/config/constants";
import { downloadBlobWithTtl } from "@shared/ui/file-share";

export interface StudioPackCompileSummary {
  readonly companyFleetsCount: number;
  readonly carrierFilter: string | null;
  readonly fleetRosterCount: number;
  readonly etopsMode: "none" | "by_tail";
  readonly etopsTailCount: number;
  readonly foldersCount: number;
  readonly pdfImageDocsCount: number;
  readonly quickRefCardsCount: number;
  readonly tasksCount: number;
  readonly customLotoItemsCount: number;
  readonly phoneCount: number;
  readonly linksCount: number;
  readonly weatherAlertsCount: number;
  readonly categoriesCount: number;
  readonly stationsCount: number;
  readonly totalBinaryBytes: number;
  readonly maxArchiveBytes: number;
  readonly releaseFileName: string;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
  readonly canCompile: boolean;
}

export interface StudioMasterPackCompileResult {
  readonly fileName: string;
  readonly zipBytes: Uint8Array;
  readonly savedToReleases: boolean;
}

export function formatArchiveMegabytes(bytes: number): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  return `${mb.toFixed(2)} MB`;
}

export function inspectStudioPackPreCompile(
  pack: StudioWorkspacePack
): StudioPackCompileSummary {
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!PackIdSchema.safeParse(pack.packId).success) {
    errors.push(
      "PACK ID MUST USE LETTERS, NUMBERS, PERIODS, HYPHENS, OR UNDERSCORES"
    );
  }
  const cleanVersion = pack.version.trim();
  if (!cleanVersion || cleanVersion.length > 32) {
    errors.push("VERSION IS REQUIRED (1–32 CHARACTERS)");
  }
  if (!pack.packName.trim()) {
    errors.push("PACK NAME IS REQUIRED");
  }
  if (
    pack.packDownloadUrl !== undefined &&
    pack.packDownloadUrl.trim() !== "" &&
    validateSafePackDownloadZipUrl(pack.packDownloadUrl) === null
  ) {
    errors.push(
      "STEP 1 MASTER PACK DOWNLOAD URL MUST BE A STRICT HTTPS PORT 443 URL"
    );
  }

  let pdfImageDocsCount = 0;
  let quickRefCardsCount = 0;
  for (const doc of pack.documents) {
    if (doc.kind === "card") {
      quickRefCardsCount += 1;
      if (!doc.cardBody.trim()) {
        errors.push(`CARD "${doc.title}" HAS EMPTY BODY TEXT`);
      }
    } else {
      pdfImageDocsCount += 1;
      if (!doc.binaryBytes || doc.binaryBytes.byteLength === 0) {
        errors.push(`MISSING BINARY CONTENT FOR "${doc.title}"`);
      }
    }
  }

  const totalBinaryBytes = computeStudioTotalPackBytes(pack);
  if (totalBinaryBytes > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    errors.push("PACK DOCUMENTS EXCEED 150 MB ARCHIVE CAP");
  }

  const seenDocIds = new Set<string>();
  for (const doc of pack.documents) {
    if (seenDocIds.has(doc.packItemId)) {
      errors.push(`DUPLICATE DOCUMENT ID "${doc.packItemId}"`);
    }
    seenDocIds.add(doc.packItemId);
  }

  for (const task of pack.tasks) {
    if (!task.title.trim()) {
      errors.push(`TASK "${task.packItemId}" REQUIRES A TITLE`);
    }
    for (const cowl of task.cowlSteps) {
      const mismatch = detectStudioTaskDoorFleetMismatch(
        task,
        cowl.cardId,
        pack.lotoConfig.customDoors
      );
      if (mismatch) {
        warnings.push(`TASK "${task.title}": ${cowl.label} — ${mismatch}`);
      }
    }
  }

  const seenWxIds = new Set<string>();
  for (const wx of pack.weatherAlerts) {
    if (seenWxIds.has(wx.packItemId)) {
      errors.push(`DUPLICATE WEATHER ALERT ID "${wx.packItemId}"`);
    }
    seenWxIds.add(wx.packItemId);
    const parsedWx = PackWeatherAlertEntrySchema.safeParse(wx);
    if (!parsedWx.success) {
      errors.push(
        parsedWx.error.issues[0]?.message ??
          `WEATHER ALERT "${wx.title || wx.packItemId}" HAS INVALID FIELDS`
      );
    }
  }

  const authViolation = findForbiddenAuthViolation({
    packId: pack.packId,
    packName: pack.packName,
    version: pack.version,
    ...(pack.packDownloadUrl ? { packDownloadUrl: pack.packDownloadUrl } : {}),
    companyProfile: pack.companyProfile,
    etopsConfig: pack.etopsConfig,
    fleetRoster: pack.fleetRoster,
    changelog: pack.changelogEntries,
    releaseNotesDraft: getStudioReleaseNotesDraft(),
    categories: pack.categories,
    stations: pack.stations,
    folders: pack.folders,
    lotoConfig: pack.lotoConfig,
    tasks: pack.tasks,
    phoneBook: pack.phoneBook,
    links: pack.links,
    weatherAlerts: pack.weatherAlerts
  });
  if (authViolation) {
    errors.push(authViolation);
  }

  const customLotoItemsCount =
    pack.lotoConfig.customTypes.length +
    pack.lotoConfig.customFields.length +
    pack.lotoConfig.customDoors.length;

  const etopsTailCount =
    pack.etopsConfig.mode === "by_tail"
      ? pack.fleetRoster.filter((r) => r.etops).length
      : 0;

  return {
    companyFleetsCount: pack.companyProfile.companyFleets.length,
    carrierFilter: pack.companyProfile.carrierFilter,
    fleetRosterCount: pack.fleetRoster.length,
    etopsMode: pack.etopsConfig.mode,
    etopsTailCount,
    foldersCount: pack.folders.length,
    pdfImageDocsCount,
    quickRefCardsCount,
    tasksCount: pack.tasks.length,
    customLotoItemsCount,
    phoneCount: pack.phoneBook.length,
    linksCount: pack.links.length,
    weatherAlertsCount: pack.weatherAlerts.length,
    categoriesCount: pack.categories.length,
    stationsCount: pack.stations.length,
    totalBinaryBytes,
    maxArchiveBytes: BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES,
    releaseFileName: formatMasterPackReleaseFilename({
      packId: pack.packId || "company-pack",
      version: cleanVersion || "0.0.0"
    }),
    warnings,
    errors,
    canCompile: errors.length === 0
  };
}

export async function executeStudioMasterPackCompile(
  pack: StudioWorkspacePack
): Promise<StudioMasterPackCompileResult> {
  const precheck = inspectStudioPackPreCompile(pack);
  if (!precheck.canCompile) {
    throw new Error(precheck.errors[0] ?? "UNABLE TO COMPILE MASTER PACK");
  }

  await flushStudioReadWriteSyncNow();
  const baselineSnapshot = getEffectiveStudioReviewBaseline(pack);
  const compiled = await compileMasterPackZipWithChangelog(pack, {
    releaseNotes: getStudioReleaseNotesDraft()
  });
  const { zipBytes } = compiled;
  const fileName = formatMasterPackReleaseFilename(pack);
  const proposedSnapshot =
    extractPass1ComparableBaselineFromZipBytes(zipBytes).snapshot;

  if (
    pack.autoBaseline &&
    pack.autoBaseline.version !== compiled.currentSnap.version
  ) {
    pack.previousBaseline = pack.autoBaseline;
  } else if (!pack.autoBaseline) {
    pack.previousBaseline = null;
  }
  pack.changelogEntries = compiled.activeEntries;
  pack.autoBaseline = proposedSnapshot;
  setStudioReleaseNotesDraft("");

  if (pack.sourceMode === "folder_rw" && pack.dirHandle) {
    await syncStudioPackToDirectoryHandle(pack);
    if (compiled.overflowEntries.length > 0) {
      pack.knownArchiveCount = await appendChangelogOverflowToDirectoryArchive(
        pack.dirHandle,
        pack.packId,
        compiled.overflowEntries
      );
    }
    await writeMasterPackReleaseToDirectoryHandle(
      pack.dirHandle,
      fileName,
      zipBytes
    );
    markStudioDirty(false);
    if (getStudioState().pack === pack) {
      recordStudioCompiledCandidate({
        fileName,
        zipBytes,
        proposedSnapshot,
        baselineSnapshot
      });
    } else {
      updateStudioSelection({});
    }
    return { fileName, zipBytes, savedToReleases: true };
  }

  downloadBlobWithTtl(
    new Blob([zipBytes as BlobPart], { type: "application/zip" }),
    fileName
  );
  markStudioDirty(false);
  if (getStudioState().pack === pack) {
    recordStudioCompiledCandidate({
      fileName,
      zipBytes,
      proposedSnapshot,
      baselineSnapshot
    });
  } else {
    updateStudioSelection({});
  }
  return { fileName, zipBytes, savedToReleases: false };
}
