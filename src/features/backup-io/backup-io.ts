import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { AircraftSyncedSnapshot } from "@entities/aircraft/model";
import {
  exportOpenAircraftSnapshot,
  importOpenAircraftSnapshot
} from "@entities/aircraft/store";
import {
  findDocumentBySha256,
  getAllDocFolders,
  getAllDocuments,
  mergeImportedFolders,
  moveDocumentToFolder,
  readDocumentBinary,
  saveBinaryDocument,
  saveTextCardDocument,
  type LocalDocFolder,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  exportHomeNotesSnapshot,
  importHomeNotesSnapshot,
  type ChecklistNoteItem
} from "@entities/home-workspace/store";
import {
  getAllKnownTails,
  importKnownTailsSnapshot,
  type KnownTailRecord
} from "@entities/known-tails/store";
import {
  getLotoConfig,
  mergeImportedLotoConfig,
  type LotoConfigRecord
} from "@entities/loto-config/store";
import {
  exportFavoritesAndHistorySnapshot,
  getProfile,
  importCertificationsFromBackup,
  importFavoritesAndHistorySnapshot,
  toPortableCertificationCards,
  updateProfile,
  type CertificationCardPortable,
  type FavoriteLobbyRecord,
  type ProfilePreferences,
  type WorkHistoryEntry
} from "@entities/profile/store";
import {
  exportTaskTemplatesSnapshot,
  importTaskTemplatesSnapshot,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  exportToolLayoutSnapshot,
  importToolLayoutSnapshot,
  type ToolLayoutSnapshot
} from "@entities/toolkit/store";
import { APP_VERSION, LIMITS } from "@shared/config/constants";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent } from "@shared/lib/events";
import { formatDateKeyMmDdYy } from "@shared/lib/format";
import { showToast } from "@shared/ui/toast-modal";

interface LibraryZipManifestDoc {
  readonly meta: LocalDocumentMeta;
  readonly zipEntryPath: string;
}

interface LibraryZipManifest {
  readonly schema:
    | "downlock_library_zip_v2"
    | "downlock_library_zip_v1"
    | "wngman_library_zip_v2"
    | "wngman_library_zip_v1";
  readonly appVersion: string;
  readonly exportedAt: string;
  readonly folders?: readonly LocalDocFolder[];
  readonly documents: readonly LibraryZipManifestDoc[];
  readonly tasks: readonly TaskTemplateRecord[];
  readonly lotoConfig: LotoConfigRecord;
}

interface WorkspaceBackupJson {
  readonly schema: "downlock_workspace_v2" | "wngman_workspace_v2";
  readonly appVersion: string;
  readonly exportedAt: string;
  readonly profile: Partial<
    Pick<
      ProfilePreferences,
      | "lastName"
      | "firstInitial"
      | "station"
      | "myFleets"
      | "carrierFilter"
      | "runTaxiExp"
      | "theme"
      | "railIconsOnly"
      | "uiScale"
      | "tempUnit"
      | "windUnit"
      | "lockedCards"
    >
  > & {
    readonly certifications?: readonly CertificationCardPortable[];
  };
  readonly knownTails: readonly KnownTailRecord[];
  readonly openAircraft: readonly AircraftSyncedSnapshot[];
  readonly homeNotes: readonly ChecklistNoteItem[];
  readonly tasks: readonly TaskTemplateRecord[];
  readonly lotoConfig: LotoConfigRecord;
  readonly toolLayout?: ToolLayoutSnapshot;
  readonly favorites: readonly FavoriteLobbyRecord[];
  readonly workHistory: readonly WorkHistoryEntry[];
}

const MAX_ZIP_ARCHIVE_BYTES = 150 * 1024 * 1024;
const MAX_JSON_BACKUP_BYTES = 10 * 1024 * 1024;

async function shareOrDownloadGeneratedFile(
  blob: Blob,
  fileName: string,
  shareTitle: string
): Promise<void> {
  const file = new File([blob], fileName, { type: blob.type });

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  ) {
    try {
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ title: shareTitle, files: [file] });
        return;
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(url);
  }, 1_500);
}

export function pickLocalFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.className = "hidden";
    document.body.appendChild(input);

    input.addEventListener(
      "change",
      () => {
        const picked = input.files?.[0] ?? null;
        input.remove();
        resolve(picked);
      },
      { once: true }
    );

    input.click();
  });
}

export async function buildLibraryZipBytes(): Promise<Uint8Array> {
  const docs = getAllDocuments();
  const folders = getAllDocFolders();
  const tasks = exportTaskTemplatesSnapshot();
  const lotoConfig = getLotoConfig();

  const zipEntries: Record<string, Uint8Array> = {};
  const manifestDocs: LibraryZipManifestDoc[] = [];

  for (const doc of docs) {
    if (doc.kind === "card") {
      manifestDocs.push({ meta: doc, zipEntryPath: "" });
      continue;
    }
    const buf = await readDocumentBinary(doc.id);
    if (!buf) continue;

    const ext =
      doc.kind === "pdf"
        ? "pdf"
        : doc.mimeType.includes("png")
          ? "png"
          : doc.mimeType.includes("webp")
            ? "webp"
            : "jpg";
    const entryPath = `files/${doc.id}.${ext}`;
    zipEntries[entryPath] = new Uint8Array(buf);
    manifestDocs.push({ meta: doc, zipEntryPath: entryPath });
  }

  const manifest: LibraryZipManifest = {
    schema: "downlock_library_zip_v2",
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    folders,
    documents: manifestDocs,
    tasks,
    lotoConfig
  };

  zipEntries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  return zipSync(zipEntries, { level: 6 });
}

export async function exportLibraryZipArchive(): Promise<void> {
  try {
    const zipped = await buildLibraryZipBytes();
    const dateStamp = formatDateKeyMmDdYy(Date.now()).replace(/\//g, "-");
    const fileName = `downlock-hud-library-${dateStamp}.zip`;
    const copyBuf = new Uint8Array(zipped.byteLength);
    copyBuf.set(zipped);

    await shareOrDownloadGeneratedFile(
      new Blob([copyBuf.buffer], { type: "application/zip" }),
      fileName,
      "DOWNLOCK HUD LIBRARY BACKUP"
    );
    showToast("LIBRARY .ZIP READY", "success");
  } catch {
    recordDiagnosticError("BACKUP_IO", "LIBRARY_ZIP_EXPORT_ERR");
    showToast("LIBRARY EXPORT FAILED", "error");
  }
}

export async function importLibraryZipArchive(file: File): Promise<{
  readonly docsImported: number;
  readonly tasksImported: number;
}> {
  if (file.size > MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY LIMIT");
  }

  const ab = await file.arrayBuffer();
  const unzipped = unzipSync(new Uint8Array(ab));
  const manifestBytes = unzipped["manifest.json"];
  if (!manifestBytes) {
    throw new Error("INVALID DOWNLOCK HUD LIBRARY .ZIP — MISSING MANIFEST");
  }

  const manifest = JSON.parse(strFromU8(manifestBytes)) as Partial<LibraryZipManifest>;
  if (
    manifest.schema !== "downlock_library_zip_v2" &&
    manifest.schema !== "downlock_library_zip_v1" &&
    manifest.schema !== "wngman_library_zip_v2" &&
    manifest.schema !== "wngman_library_zip_v1"
  ) {
    throw new Error("UNSUPPORTED LIBRARY ARCHIVE VERSION");
  }

  const folderRemap = await mergeImportedFolders(manifest.folders);

  let docsImported = 0;
  for (const entry of manifest.documents ?? []) {
    const meta = entry?.meta;
    if (!meta?.title) continue;

    const mappedFolderId =
      typeof meta.folderId === "string" && meta.folderId
        ? folderRemap.get(meta.folderId) ?? null
        : null;

    const existingBySha = meta.sha256 ? findDocumentBySha256(meta.sha256) : undefined;
    if (existingBySha) {
      if (existingBySha.folderId === null && mappedFolderId !== null) {
        await moveDocumentToFolder(existingBySha.id, mappedFolderId);
      }
      continue;
    }

    if (meta.kind === "card") {
      await saveTextCardDocument({
        title: meta.title,
        ataChapter: meta.ataChapter,
        isGeneral: Boolean(meta.isGeneral),
        effectivity: Array.isArray(meta.effectivity) ? meta.effectivity : [],
        folderId: mappedFolderId,
        pinned: Boolean(meta.pinned),
        notes: meta.notes,
        cardBody: meta.cardBody
      });
      docsImported += 1;
      continue;
    }

    if (!entry.zipEntryPath) continue;
    const fileBytes = unzipped[entry.zipEntryPath];
    if (!fileBytes || fileBytes.byteLength > LIMITS.MAX_DOC_BYTES) continue;

    await saveBinaryDocument({
      title: meta.title,
      ataChapter: meta.ataChapter,
      isGeneral: Boolean(meta.isGeneral),
      effectivity: Array.isArray(meta.effectivity) ? meta.effectivity : [],
      folderId: mappedFolderId,
      pinned: Boolean(meta.pinned),
      notes: meta.notes,
      fileName: meta.fileName || `${meta.id}.pdf`,
      mimeType: meta.mimeType,
      data: fileBytes
    });
    docsImported += 1;
  }

  const tasksImported = Array.isArray(manifest.tasks)
    ? await importTaskTemplatesSnapshot(manifest.tasks, true)
    : 0;

  if (manifest.lotoConfig && typeof manifest.lotoConfig === "object") {
    await mergeImportedLotoConfig(manifest.lotoConfig);
  }

  emitAppEvent("library_changed", { scope: "all" });
  return { docsImported, tasksImported };
}

export function buildWorkspaceBackupPayload(): WorkspaceBackupJson {
  const prof = getProfile();
  const { favorites, history } = exportFavoritesAndHistorySnapshot();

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
    favorites,
    workHistory: history
  };
}

export async function exportWorkspaceJsonBackup(): Promise<void> {
  try {
    const payload = buildWorkspaceBackupPayload();

    const json = JSON.stringify(payload, null, 2);
    const dateStamp = formatDateKeyMmDdYy(Date.now()).replace(/\//g, "-");
    const fileName = `downlock-hud-workspace-${dateStamp}.json`;

    await shareOrDownloadGeneratedFile(
      new Blob([json], { type: "application/json" }),
      fileName,
      "DOWNLOCK HUD WORKSPACE BACKUP"
    );
    showToast("WORKSPACE .JSON READY", "success");
  } catch {
    recordDiagnosticError("BACKUP_IO", "WORKSPACE_EXPORT_ERR");
    showToast("WORKSPACE EXPORT FAILED", "error");
  }
}

export async function importWorkspaceJsonBackup(file: File): Promise<void> {
  if (file.size > MAX_JSON_BACKUP_BYTES) {
    throw new Error("WORKSPACE .JSON EXCEEDS 10 MB LIMIT");
  }

  const rawText = await file.text();
  const parsed = JSON.parse(rawText) as Partial<WorkspaceBackupJson>;
  if (
    parsed.schema !== "downlock_workspace_v2" &&
    parsed.schema !== "wngman_workspace_v2"
  ) {
    throw new Error("INVALID DOWNLOCK HUD WORKSPACE .JSON FILE");
  }

  if (parsed.profile && typeof parsed.profile === "object") {
    const { certifications: incomingCerts, ...restProfile } = parsed.profile;
    await updateProfile(restProfile);
    if (incomingCerts !== undefined || restProfile.runTaxiExp !== undefined) {
      await importCertificationsFromBackup(incomingCerts, restProfile.runTaxiExp);
    }
  }
  if (Array.isArray(parsed.knownTails)) {
    await importKnownTailsSnapshot(parsed.knownTails, true);
  }
  if (parsed.lotoConfig && typeof parsed.lotoConfig === "object") {
    await mergeImportedLotoConfig(parsed.lotoConfig);
  }
  if (parsed.toolLayout && typeof parsed.toolLayout === "object") {
    await importToolLayoutSnapshot(parsed.toolLayout);
  }
  if (Array.isArray(parsed.tasks)) {
    await importTaskTemplatesSnapshot(parsed.tasks, true);
  }
  if (Array.isArray(parsed.homeNotes)) {
    await importHomeNotesSnapshot(parsed.homeNotes, true);
  }
  if (Array.isArray(parsed.openAircraft)) {
    await importOpenAircraftSnapshot(parsed.openAircraft);
  }
  if (Array.isArray(parsed.favorites) || Array.isArray(parsed.workHistory)) {
    await importFavoritesAndHistorySnapshot(
      parsed.favorites ?? [],
      parsed.workHistory ?? []
    );
  }
}
