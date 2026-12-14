import { unzipSync, zipSync, type Zippable } from "fflate";
import { BACKUP_LIMITS, LIMITS } from "@shared/config/constants";

export interface ZipBuildEntryInput {
  readonly path: string;
  readonly data: Uint8Array;
  readonly compress: boolean;
}

export function executeZipBuildSync(
  entries: readonly ZipBuildEntryInput[]
): Uint8Array {
  let rawTotal = 0;
  const zippable: Zippable = {};
  for (const item of entries) {
    rawTotal += item.data.byteLength;
    if (rawTotal > BACKUP_LIMITS.MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error("BACKUP EXCEEDS 250 MB UNCOMPRESSED SAFETY LIMIT");
    }
    zippable[item.path] = [item.data, { level: item.compress ? 6 : 0 }];
  }

  const zipped = zipSync(zippable);
  if (zipped.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error(
      "BACKUP EXCEEDS 150 MB SAFETY LIMIT — REMOVE OVERSIZED PDFS OR UNCHECK CERT PHOTOS"
    );
  }
  return zipped;
}

export function executeUnzipPass1ManifestSync(archive: Uint8Array): Uint8Array {
  if (archive.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY LIMIT");
  }

  let foundManifest = false;
  const pass1 = unzipSync(archive, {
    filter: (file) => {
      if (file.name !== "manifest.json") return false;
      foundManifest = true;
      if (file.originalSize > BACKUP_LIMITS.MAX_ZIP_MANIFEST_BYTES) {
        throw new Error("BACKUP MANIFEST EXCEEDS 1 MB SAFETY LIMIT");
      }
      return true;
    }
  });

  const manifestBytes = pass1["manifest.json"];
  if (!foundManifest || !manifestBytes) {
    throw new Error("INVALID DOWNLOCK HUD .ZIP — MISSING MANIFEST");
  }
  if (manifestBytes.byteLength > BACKUP_LIMITS.MAX_ZIP_MANIFEST_BYTES) {
    throw new Error("BACKUP MANIFEST EXCEEDS 1 MB SAFETY LIMIT");
  }
  return manifestBytes;
}

function assertExtractedEntryCap(name: string, size: number, cumulative: number): number {
  const isJson =
    name === "workspace.json" || name === "fleet-roster.json" || name === "changelog.json";
  if (size > (isJson ? BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES : LIMITS.MAX_DOC_BYTES)) {
    throw new Error(
      isJson
        ? `${name.toUpperCase()} IN .ZIP EXCEEDS 10 MB SAFETY LIMIT`
        : "DOCUMENT IN .ZIP EXCEEDS 15 MB PER-FILE SAFETY LIMIT"
    );
  }
  const next = cumulative + size;
  if (next > BACKUP_LIMITS.MAX_ZIP_UNCOMPRESSED_BYTES) {
    throw new Error("BACKUP EXCEEDS 250 MB UNCOMPRESSED SAFETY LIMIT");
  }
  return next;
}

export function executeUnzipPass2EntriesSync(
  archive: Uint8Array,
  allowedPaths: readonly string[]
): Readonly<Record<string, Uint8Array>> {
  if (archive.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY LIMIT");
  }
  if (allowedPaths.length === 0) return {};

  const allowSet = new Set(allowedPaths);
  let headerBytes = 0;
  const extracted = unzipSync(archive, {
    filter: (file) => {
      if (!allowSet.has(file.name)) return false;
      headerBytes = assertExtractedEntryCap(file.name, file.originalSize, headerBytes);
      return true;
    }
  });

  let actualBytes = 0;
  for (const [name, bytes] of Object.entries(extracted)) {
    actualBytes = assertExtractedEntryCap(name, bytes.byteLength, actualBytes);
  }
  return extracted;
}
