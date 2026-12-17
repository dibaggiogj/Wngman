import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import { serializePackChangelogJson } from "@pages/studio/studio-changelog";
import {
  parseStudioFolderVirtualFiles,
  type VirtualFolderFileEntry
} from "@pages/studio/studio-fs";
import {
  syncStudioPackToDirectoryHandle as syncPackWriter,
  verifyStrictBinaryMagicBytes
} from "@pages/studio/studio-fs-writer";
import {
  FLEET_ROSTER_FILENAME,
  PACK_CHANGELOG_FILENAME,
  serializeFleetRosterJson,
  serializeStudioJsonConfig,
  serializeWeatherAlertsJson,
  WEATHER_ALERTS_FILENAME
} from "@pages/studio/studio-schemas";
import type {
  FileSystemDirectoryHandleLike,
  StudioDocumentItem,
  StudioWorkspacePack
} from "@pages/studio/studio-state";
import { BACKUP_LIMITS, LIMITS } from "@shared/config/constants";
import {
  makeId,
  readBlobBytesCompat,
  sha256Hex
} from "@shared/lib/format";
import { truncateFileNamePreservingExt } from "@shared/lib/media-file";

/**
 * Recursively enumerates a Studio Master Pack directory handle up to 4 folder levels,
 * skipping hidden dot-entries and nested subfolders under RELEASES/.
 */
async function walkDirectoryHandle(
  dir: FileSystemDirectoryHandleLike,
  prefix: readonly string[],
  out: VirtualFolderFileEntry[]
): Promise<void> {
  if (prefix.length > 4) return;
  for await (const [name, handle] of dir.entries()) {
    if (name.startsWith(".")) continue;
    const nextSegs = [...prefix, name];
    if (handle.kind === "file") {
      out.push({
        relativePathSegments: nextSegs,
        file: await handle.getFile()
      });
    } else if (
      handle.kind === "directory" &&
      (prefix.length > 0 || name.toUpperCase() !== "RELEASES" || prefix.length === 0)
    ) {
      if (prefix.length === 1 && prefix[0]!.toUpperCase() === "RELEASES") {
        continue;
      }
      await walkDirectoryHandle(handle, nextSegs, out);
    }
  }
}

/**
 * Loads a Studio workspace pack from a browser FileSystemDirectoryHandle (read/write or read-only).
 */
export async function loadStudioPackFromDirectoryHandle(
  dirHandle: FileSystemDirectoryHandleLike,
  sourceMode: "folder_rw" | "folder_ro" = "folder_rw"
): Promise<StudioWorkspacePack> {
  const virtualEntries: VirtualFolderFileEntry[] = [];
  await walkDirectoryHandle(dirHandle, [], virtualEntries);
  const loaded = await parseStudioFolderVirtualFiles(
    virtualEntries,
    sourceMode,
    sourceMode === "folder_rw" ? dirHandle : null,
    dirHandle.name || "COMPANY MASTER PACK"
  );
  loaded.readDirHandle = dirHandle;
  return loaded;
}

/**
 * Loads a read-only Studio workspace pack from a `<input webkitdirectory>` FileList fallback.
 */
export async function loadStudioPackFromWebkitDirectoryFiles(
  fileList: ArrayLike<File>
): Promise<StudioWorkspacePack> {
  const entries: VirtualFolderFileEntry[] = [];
  let rootName = "COMPANY MASTER PACK";
  for (let i = 0; i < fileList.length; i++) {
    const f = fileList[i];
    if (!f) continue;
    const rel = (
      (f as File & { readonly webkitRelativePath?: string })
        .webkitRelativePath || f.name
    )
      .replace(/\\/g, "/")
      .split("/")
      .filter(Boolean);
    if (rel.length > 1) {
      rootName = rel[0]!;
      entries.push({ relativePathSegments: rel.slice(1), file: f });
    } else {
      entries.push({ relativePathSegments: rel, file: f });
    }
  }
  return parseStudioFolderVirtualFiles(entries, "folder_ro", null, rootName);
}

/**
 * Serializes Studio JSON metadata files (`studio.json`, roster, changelog, LOTO, directory, tasks).
 */
export function serializeStudioPackToFolderTextFiles(
  pack: StudioWorkspacePack
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  const hasCompanyProfile =
    pack.companyProfile.companyFleets.length > 0 ||
    pack.companyProfile.carrierFilter !== null;
  out["studio.json"] = JSON.stringify(
    serializeStudioJsonConfig({
      schema: "downlock_studio_v1",
      packId: pack.packId,
      packName: pack.packName,
      version: pack.version,
      categories: pack.categories,
      stations: pack.stations,
      ...(pack.packDownloadUrl ? { packDownloadUrl: pack.packDownloadUrl } : {}),
      ...(hasCompanyProfile ? { companyProfile: pack.companyProfile } : {}),
      etopsConfig: pack.etopsConfig
    }),
    null,
    2
  );
  if (pack.fleetRoster.length > 0) {
    out[FLEET_ROSTER_FILENAME] = serializeFleetRosterJson(pack.fleetRoster);
  }
  if ((pack.changelogEntries ?? []).length > 0) {
    out[PACK_CHANGELOG_FILENAME] = serializePackChangelogJson(
      pack.packId,
      pack.changelogEntries ?? []
    );
  }
  out["loto-config.json"] = JSON.stringify(pack.lotoConfig, null, 2);
  out["phone-book.json"] = JSON.stringify({ entries: pack.phoneBook }, null, 2);
  out["links.json"] = JSON.stringify({ entries: pack.links }, null, 2);
  out[WEATHER_ALERTS_FILENAME] = serializeWeatherAlertsJson(pack.weatherAlerts);

  for (const task of pack.tasks) {
    const safeFile = task.packItemId.replace(/[^A-Za-z0-9._-]/g, "_");
    out[`TASKS/${safeFile}.task.json`] = JSON.stringify(task, null, 2);
  }
  return out;
}

export function computeStudioTotalPackBytes(
  pack: StudioWorkspacePack
): number {
  return pack.documents.reduce((sum, doc) => sum + doc.fileSize, 0);
}

/**
 * Validates size caps and strict binary magic bytes before ingesting a PDF/image into Studio RAM.
 */
export async function ingestStudioBinaryFile(
  pack: StudioWorkspacePack,
  file: Blob | File,
  rawFileName: string,
  targetFolderId: string | null
): Promise<StudioDocumentItem> {
  const bytes = await readBlobBytesCompat(file);
  if (bytes.byteLength === 0 || bytes.byteLength > LIMITS.MAX_DOC_BYTES) {
    throw new Error("FILE MUST BE BETWEEN 1 BYTE AND 15 MB");
  }
  if (
    computeStudioTotalPackBytes(pack) + bytes.byteLength >
    BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES
  ) {
    throw new Error("PACK EXCEEDS 150 MB TOTAL ARCHIVE CAP");
  }
  const magic = verifyStrictBinaryMagicBytes(bytes);
  const sha256 = await sha256Hex(bytes);
  const cleanFileName = truncateFileNamePreservingExt(
    rawFileName || "document",
    magic.ext,
    64
  );
  const stemTitle =
    sanitizeUpperTitleField(cleanFileName.replace(/\.[A-Za-z0-9]+$/, ""), 80) ||
    "DOCUMENT";
  const slug = stemTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  const packItemId = makeId(`doc_${slug || "file"}`).slice(0, 96);

  return {
    packItemId,
    kind: magic.kind,
    title: stemTitle,
    ata: "GENERAL",
    fleets: [],
    allFleets: true,
    folderId: targetFolderId,
    pinned: false,
    notes: "",
    cardBody: "",
    fileName: cleanFileName,
    mimeType: magic.mimeType,
    fileSize: bytes.byteLength,
    sha256,
    binaryBytes: bytes
  };
}

export async function syncStudioPackToDirectoryHandle(
  pack: StudioWorkspacePack
): Promise<void> {
  return syncPackWriter(pack, serializeStudioPackToFolderTextFiles);
}
