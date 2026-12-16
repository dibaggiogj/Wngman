import { strToU8 } from "fflate";
import type { AircraftSyncedSnapshot } from "@entities/aircraft/model";
import { exportOpenAircraftSnapshot } from "@entities/aircraft/store";
import {
  ensurePhoneBookLoaded,
  ensurePhoneLinksPackMetaLoaded,
  ensureQuickLinksLoaded,
  exportPhoneBookSnapshot,
  exportPhoneLinksPackMetaSnapshot,
  exportQuickLinksSnapshot,
  type PhoneContactRecord,
  type PhoneLinksPackCategoryMeta,
  type QuickLinkRecord
} from "@entities/docs/phone-links";
import {
  getAllDocFolders,
  getAllDocuments,
  readDocumentBinary,
  type LocalDocFolder,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  exportHomeNotesSnapshot,
  type ChecklistNoteItem
} from "@entities/home-workspace/store";
import {
  getAllKnownTails,
  type KnownTailRecord
} from "@entities/known-tails/store";
import {
  getLotoConfig,
  type LotoConfigRecord
} from "@entities/loto-config/store";
import {
  readCertificationWalletImage,
  toPortableCertificationCards,
  type CertificationCardPortable,
  type WalletCardSide
} from "@entities/profile/certifications";
import {
  getCompanyEtopsPrefs,
  getCompanyFleetRoster,
  type CompanyFleetRosterEntry,
  type StoredCompanyEtopsPrefsRecord
} from "@entities/profile/company-pack-prefs";
import {
  exportQuickPingsSnapshot,
  initQuickPingsStore,
  type QuickPingChip
} from "@entities/profile/quick-pings";
import { recordCompletedFullBackup } from "@entities/profile/storage-health";
import {
  exportFavoritesAndHistorySnapshot,
  getProfile,
  type FavoriteLobbyRecord,
  type WorkHistoryEntry
} from "@entities/profile/store";
import {
  getWorkScreenTipsMode,
  initWorkScreenTipsStore,
  type WorkScreenTipsMode
} from "@entities/profile/work-tips";
import {
  exportTaskTemplatesSnapshot,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  exportCustomCalcsSnapshot,
  initCustomCalcsStore,
  type CustomCalcRecord
} from "@entities/toolkit/custom-calcs";
import {
  exportToolPresetsForBackup,
  initToolPresetsStore,
  type ToolPresetsSnapshot
} from "@entities/toolkit/presets";
import {
  exportToolLayoutSnapshot,
  type ToolLayoutSnapshot
} from "@entities/toolkit/store";
import {
  applyCompanyPackRestore,
  computeCompanyPackDiffPreview,
  type CompanyPackDiffPreview,
  type CompanyPackInstallResult,
  type CompanyPackTaskConflictResolution,
  type InspectedCompanyPackPayload
} from "@features/backup-io/pack-restore";
import { readBlobBytesCompat } from "@features/backup-io/backup-inspect";
import {
  applyInspectedBackup,
  inspectBackupFile,
  resolveBackupDocExtAndMime,
  type BackupRestoreOptions,
  type BackupRestoreSummary,
  type InspectedBackupPackage
} from "@features/backup-io/backup-restore-engine";
import type { SafeProfilePreferencePatch } from "@features/backup-io/backup-schemas";
import { buildZipArchiveAsync } from "@features/backup-io/backup-zip-client";
import type { ZipBuildEntryInput } from "@features/backup-io/backup-zip.worker";
import {
  APP_VERSION,
  BACKUP_LIMITS,
  LIMITS
} from "@shared/config/constants";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { formatDateKeyMmDdYy } from "@shared/lib/format";
import {
  downloadBlobWithTtl,
  pickLocalFile,
  shareOrDownloadGeneratedFile,
  type FileShareResult
} from "@shared/ui/file-share";
import { showToast } from "@shared/ui/toast-modal";

export {
  applyCompanyPackRestore,
  applyInspectedBackup,
  computeCompanyPackDiffPreview,
  downloadBlobWithTtl,
  inspectBackupFile,
  pickLocalFile,
  shareOrDownloadGeneratedFile,
  type BackupRestoreOptions,
  type BackupRestoreSummary,
  type CompanyPackDiffPreview,
  type CompanyPackInstallResult,
  type CompanyPackTaskConflictResolution,
  type FileShareResult,
  type InspectedBackupPackage,
  type InspectedCompanyPackPayload
};

export interface WorkspaceBackupJson {
  readonly schema: "downlock_workspace_v2";
  readonly appVersion: string;
  readonly exportedAt: string;
  readonly profile: SafeProfilePreferencePatch & {
    readonly certifications?: readonly CertificationCardPortable[];
  };
  readonly knownTails: readonly KnownTailRecord[];
  readonly openAircraft: readonly AircraftSyncedSnapshot[];
  readonly homeNotes: readonly ChecklistNoteItem[];
  readonly tasks: readonly TaskTemplateRecord[];
  readonly lotoConfig: LotoConfigRecord;
  readonly toolLayout?: ToolLayoutSnapshot;
  readonly workScreenTips?: WorkScreenTipsMode;
  readonly quickPings?: readonly QuickPingChip[];
  readonly customCalcs?: readonly CustomCalcRecord[];
  readonly toolPresets?: ToolPresetsSnapshot;
  readonly phoneBook?: readonly PhoneContactRecord[];
  readonly quickLinks?: readonly QuickLinkRecord[];
  readonly phoneLinksPackMeta?: readonly PhoneLinksPackCategoryMeta[];
  readonly companyFleetRoster?: readonly CompanyFleetRosterEntry[];
  readonly companyEtopsPrefs?: StoredCompanyEtopsPrefsRecord;
  readonly favorites?: readonly FavoriteLobbyRecord[];
  readonly workHistory?: readonly WorkHistoryEntry[];
}

async function readStoredCustomCalcs(): Promise<
  readonly CustomCalcRecord[] | undefined
> {
  await initCustomCalcsStore();
  const snap = exportCustomCalcsSnapshot();
  return snap.length > 0 ? snap : undefined;
}

async function readStoredToolPresets(): Promise<
  ToolPresetsSnapshot | undefined
> {
  await initToolPresetsStore();
  return exportToolPresetsForBackup();
}

async function collectLibraryDocZipEntries(): Promise<{
  readonly zipEntries: ZipBuildEntryInput[];
  readonly manifestDocs: { readonly meta: LocalDocumentMeta; readonly zipEntryPath: string }[];
}> {
  const docs = getAllDocuments();
  const zipEntries: ZipBuildEntryInput[] = [];
  const manifestDocs: { readonly meta: LocalDocumentMeta; readonly zipEntryPath: string }[] = [];

  for (const doc of docs) {
    if (doc.kind === "card") {
      manifestDocs.push({ meta: doc, zipEntryPath: "" });
      continue;
    }
    const buf = await readDocumentBinary(doc.id);
    if (!buf) continue;
    const { ext } = resolveBackupDocExtAndMime(doc.kind, doc.fileName, doc.mimeType);
    const entryPath = `files/${doc.id}.${ext}`;
    zipEntries.push({
      path: entryPath,
      data: new Uint8Array(buf),
      compress: false
    });
    manifestDocs.push({ meta: doc, zipEntryPath: entryPath });
  }
  return { zipEntries, manifestDocs };
}

export async function estimateUnifiedBackupSizeBytes(options?: {
  readonly includeCertPhotos?: boolean;
}): Promise<number> {
  const docs = getAllDocuments();
  let total = 16_384;
  for (const doc of docs) {
    total +=
      doc.kind === "card"
        ? doc.cardBody.length * 2 + 512
        : Math.max(0, doc.fileSize || 0);
  }
  if (options?.includeCertPhotos) {
    for (const card of getProfile().certifications) {
      for (const side of ["front", "back"] as const) {
        const hasSide = side === "front" ? card.hasFront : card.hasBack;
        if (!hasSide) continue;
        const blob = await readCertificationWalletImage(card.id, side);
        if (blob) total += blob.size;
      }
    }
  }
  return total;
}

export async function buildLibraryZipBytes(): Promise<Uint8Array> {
  const folders = getAllDocFolders();
  const tasks = exportTaskTemplatesSnapshot();
  const lotoConfig = getLotoConfig();
  const { zipEntries, manifestDocs } = await collectLibraryDocZipEntries();

  const manifest = {
    schema: "downlock_library_zip_v2" as const,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    folders,
    documents: manifestDocs,
    tasks,
    lotoConfig
  };
  zipEntries.push({
    path: "manifest.json",
    data: strToU8(JSON.stringify(manifest, null, 2)),
    compress: true
  });
  return buildZipArchiveAsync(zipEntries);
}

export async function buildSingleItemLibraryZipBytes(
  item:
    | { readonly kind: "task"; readonly task: TaskTemplateRecord }
    | { readonly kind: "card"; readonly doc: LocalDocumentMeta }
    | { readonly kind: "loto_config"; readonly lotoConfig: LotoConfigRecord }
): Promise<Uint8Array> {
  const manifest = {
    schema: "downlock_library_zip_v2" as const,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    folders: [] as readonly LocalDocFolder[],
    documents:
      item.kind === "card" ? [{ meta: item.doc, zipEntryPath: "" }] : [],
    tasks: item.kind === "task" ? [item.task] : [],
    lotoConfig:
      item.kind === "loto_config" ? item.lotoConfig : getLotoConfig()
  };
  return buildZipArchiveAsync([
    {
      path: "manifest.json",
      data: strToU8(JSON.stringify(manifest, null, 2)),
      compress: true
    }
  ]);
}

export function buildWorkspaceBackupPayload(options?: {
  readonly excludeWorkHistory?: boolean;
  readonly customCalcs?: readonly CustomCalcRecord[];
  readonly toolPresets?: ToolPresetsSnapshot;
  readonly phoneBook?: readonly PhoneContactRecord[];
  readonly quickLinks?: readonly QuickLinkRecord[];
}): WorkspaceBackupJson {
  const prof = getProfile();
  const { favorites, history } = exportFavoritesAndHistorySnapshot();
  const toolPresets = options?.toolPresets ?? exportToolPresetsForBackup();

  return {
    schema: "downlock_workspace_v2",
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    profile: {
      lastName: prof.lastName,
      firstInitial: prof.firstInitial,
      station: prof.station,
      myFleets: prof.myFleets,
      carrierFilter: prof.carrierFilter,
      runTaxiExp: prof.runTaxiExp,
      photoStampEnabled: prof.photoStampEnabled,
      certifications: toPortableCertificationCards(prof.certifications),
      theme: prof.theme,
      railIconsOnly: prof.railIconsOnly,
      uiScale: prof.uiScale,
      tempUnit: prof.tempUnit,
      windUnit: prof.windUnit,
      lockedCards: prof.lockedCards
    },
    knownTails: getAllKnownTails(),
    openAircraft: exportOpenAircraftSnapshot(),
    homeNotes: exportHomeNotesSnapshot(),
    tasks: exportTaskTemplatesSnapshot(),
    lotoConfig: getLotoConfig(),
    toolLayout: exportToolLayoutSnapshot(),
    workScreenTips: getWorkScreenTipsMode(),
    quickPings: exportQuickPingsSnapshot(),
    ...(options?.customCalcs && options.customCalcs.length > 0
      ? { customCalcs: options.customCalcs }
      : {}),
    ...(toolPresets ? { toolPresets } : {}),
    phoneBook: options?.phoneBook ?? exportPhoneBookSnapshot(),
    quickLinks: options?.quickLinks ?? exportQuickLinksSnapshot(),
    ...(exportPhoneLinksPackMetaSnapshot().length > 0
      ? { phoneLinksPackMeta: exportPhoneLinksPackMetaSnapshot() }
      : {}),
    ...(getCompanyFleetRoster().length > 0
      ? { companyFleetRoster: getCompanyFleetRoster() }
      : {}),
    ...(getCompanyEtopsPrefs().activePackId !== null ||
    getCompanyEtopsPrefs().etopsControlManualOverride
      ? { companyEtopsPrefs: getCompanyEtopsPrefs() }
      : {}),
    favorites,
    ...(options?.excludeWorkHistory ? {} : { workHistory: history })
  };
}

export async function buildUnifiedFullBackupZipBytes(options?: {
  readonly includeCertPhotos?: boolean;
}): Promise<Uint8Array> {
  const includeCertPhotos = Boolean(options?.includeCertPhotos);
  const [customCalcs, toolPresets] = await Promise.all([
    readStoredCustomCalcs(),
    readStoredToolPresets(),
    initWorkScreenTipsStore(),
    initQuickPingsStore(),
    ensurePhoneBookLoaded(),
    ensureQuickLinksLoaded(),
    ensurePhoneLinksPackMetaLoaded()
  ]);
  const workspacePayload = buildWorkspaceBackupPayload({
    excludeWorkHistory: true,
    ...(customCalcs ? { customCalcs } : {}),
    ...(toolPresets ? { toolPresets } : {})
  });
  const folders = getAllDocFolders();
  const { zipEntries, manifestDocs } = await collectLibraryDocZipEntries();

  const walletPhotos: {
    readonly cardId: string;
    readonly side: WalletCardSide;
    readonly mimeType: string;
    readonly zipEntryPath: string;
  }[] = [];

  if (includeCertPhotos) {
    for (const card of getProfile().certifications) {
      for (const side of ["front", "back"] as const) {
        const hasSide = side === "front" ? card.hasFront : card.hasBack;
        if (!hasSide) continue;
        const blob = await readCertificationWalletImage(card.id, side);
        if (!blob) continue;
        const bytes = await readBlobBytesCompat(blob);
        if (bytes.byteLength === 0 || bytes.byteLength > LIMITS.MAX_DOC_BYTES) {
          continue;
        }
        const entryPath = `wallet/${card.id}/${side}.webp`;
        zipEntries.push({
          path: entryPath,
          data: bytes,
          compress: false
        });
        walletPhotos.push({
          cardId: card.id,
          side,
          mimeType: "image/webp",
          zipEntryPath: entryPath
        });
      }
    }
  }

  zipEntries.push({
    path: "workspace.json",
    data: strToU8(JSON.stringify(workspacePayload, null, 2)),
    compress: true
  });

  const manifest = {
    schema: "downlock_full_backup_zip_v1" as const,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    workspaceEntryPath: "workspace.json" as const,
    includeCertPhotos,
    folders,
    documents: manifestDocs,
    walletPhotos
  };

  zipEntries.push({
    path: "manifest.json",
    data: strToU8(JSON.stringify(manifest, null, 2)),
    compress: true
  });

  return buildZipArchiveAsync(zipEntries);
}

async function runBackupShareExport(params: {
  readonly gestureStartedAtMs: number;
  readonly diagCode: string;
  readonly fallbackErrMsg: string;
  readonly successToast: string;
  readonly shareTitle: string;
  readonly buildArtifact: () => Promise<{ readonly blob: Blob; readonly fileName: string }>;
  readonly onSaved?: () => Promise<void>;
}): Promise<FileShareResult> {
  try {
    const { blob, fileName } = await params.buildArtifact();
    const res = await shareOrDownloadGeneratedFile({
      blob,
      fileName,
      shareTitle: params.shareTitle,
      gestureStartedAtMs: params.gestureStartedAtMs,
      preferSaveFilePicker: true
    });
    if (res.outcome !== "cancelled") {
      await params.onSaved?.();
      showToast(params.successToast, "success");
    }
    return res;
  } catch (err: unknown) {
    recordDiagnosticError("BACKUP_IO", params.diagCode);
    showToast(err instanceof Error ? err.message : params.fallbackErrMsg, "error");
    return { outcome: "cancelled" };
  }
}

export async function exportUnifiedFullBackupZip(options?: {
  readonly includeCertPhotos?: boolean;
  readonly gestureStartedAtMs?: number;
}): Promise<FileShareResult> {
  return runBackupShareExport({
    gestureStartedAtMs: options?.gestureStartedAtMs ?? Date.now(),
    diagCode: "FULL_ZIP_EXPORT_ERR",
    fallbackErrMsg: "FULL BACKUP EXPORT FAILED",
    successToast: "FULL BACKUP SAVED (DOWNLOCK-BACKUP.ZIP)",
    shareTitle: "DOWNLOCK HUD FULL BACKUP",
    onSaved: recordCompletedFullBackup,
    buildArtifact: async () => {
      const zipped = await buildUnifiedFullBackupZipBytes({
        includeCertPhotos: options?.includeCertPhotos ?? false
      });
      return {
        blob: new Blob([zipped as BlobPart], { type: "application/zip" }),
        fileName: BACKUP_LIMITS.UNIFIED_BACKUP_FILENAME
      };
    }
  });
}

export async function exportLibraryZipArchive(
  gestureStartedAtMs = Date.now()
): Promise<FileShareResult> {
  return runBackupShareExport({
    gestureStartedAtMs,
    diagCode: "LIBRARY_ZIP_EXPORT_ERR",
    fallbackErrMsg: "LIBRARY EXPORT FAILED",
    successToast: "LIBRARY .ZIP READY",
    shareTitle: "DOWNLOCK HUD LIBRARY BACKUP",
    buildArtifact: async () => {
      const zipped = await buildLibraryZipBytes();
      const dateStamp = formatDateKeyMmDdYy(Date.now()).replace(/\//g, "-");
      return {
        blob: new Blob([zipped as BlobPart], { type: "application/zip" }),
        fileName: `downlock-hud-library-${dateStamp}.zip`
      };
    }
  });
}

export async function exportWorkspaceJsonBackup(
  gestureStartedAtMs = Date.now()
): Promise<FileShareResult> {
  return runBackupShareExport({
    gestureStartedAtMs,
    diagCode: "WORKSPACE_EXPORT_ERR",
    fallbackErrMsg: "WORKSPACE EXPORT FAILED",
    successToast: "WORKSPACE .JSON READY",
    shareTitle: "DOWNLOCK HUD WORKSPACE BACKUP",
    buildArtifact: async () => {
      const [customCalcs, toolPresets] = await Promise.all([
        readStoredCustomCalcs(),
        readStoredToolPresets(),
        initWorkScreenTipsStore(),
        initQuickPingsStore(),
        ensurePhoneBookLoaded(),
        ensureQuickLinksLoaded()
      ]);
      const payload = buildWorkspaceBackupPayload({
        ...(customCalcs ? { customCalcs } : {}),
        ...(toolPresets ? { toolPresets } : {})
      });
      const dateStamp = formatDateKeyMmDdYy(Date.now()).replace(/\//g, "-");
      return {
        blob: new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
        fileName: `downlock-hud-workspace-${dateStamp}.json`
      };
    }
  });
}

export async function importLibraryZipArchive(
  file: File,
  options?: BackupRestoreOptions
): Promise<{
  readonly docsImported: number;
  readonly tasksImported: number;
}> {
  const pkg = await inspectBackupFile(file);
  const res = await applyInspectedBackup(pkg, options);
  return {
    docsImported: res.docsImported,
    tasksImported: res.tasksImported
  };
}

export async function importWorkspaceJsonBackup(
  file: File,
  options?: BackupRestoreOptions
): Promise<void> {
  const pkg = await inspectBackupFile(file);
  await applyInspectedBackup(pkg, options);
}
