import { unzipSync, zipSync, type AsyncZippable, type Zippable } from "fflate";
import { BACKUP_LIMITS, LIMITS } from "@shared/config/constants";

export interface ZipBuildEntryInput {
  readonly path: string;
  readonly data: Uint8Array;
  readonly compress: boolean;
}

export interface ZipWorkerBuildRequest {
  readonly id: number;
  readonly op: "zip_build";
  readonly entries: readonly ZipBuildEntryInput[];
}

export interface ZipWorkerExtractManifestRequest {
  readonly id: number;
  readonly op: "unzip_manifest";
  readonly archive: Uint8Array;
}

export interface ZipWorkerExtractEntriesRequest {
  readonly id: number;
  readonly op: "unzip_entries";
  readonly archive: Uint8Array;
  readonly allowedPaths: readonly string[];
}

export type ZipWorkerRequest =
  | ZipWorkerBuildRequest
  | ZipWorkerExtractManifestRequest
  | ZipWorkerExtractEntriesRequest;

export type ZipWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly zipped: Uint8Array }
  | { readonly id: number; readonly ok: true; readonly manifestBytes: Uint8Array }
  | {
      readonly id: number;
      readonly ok: true;
      readonly files: Readonly<Record<string, Uint8Array>>;
    }
  | { readonly id: number; readonly ok: false; readonly error: string };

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
    zippable[item.path] = item.compress
      ? [item.data, { level: 6 }]
      : [item.data, { level: 0 }];
  }

  void (null as unknown as AsyncZippable);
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

export function executeUnzipPass2EntriesSync(
  archive: Uint8Array,
  allowedPaths: readonly string[]
): Readonly<Record<string, Uint8Array>> {
  if (archive.byteLength > BACKUP_LIMITS.MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error("ZIP ARCHIVE EXCEEDS 150 MB SAFETY LIMIT");
  }
  if (allowedPaths.length === 0) {
    return {};
  }

  const allowSet = new Set(allowedPaths);
  let headerCumulativeBytes = 0;

  const extracted = unzipSync(archive, {
    filter: (file) => {
      if (!allowSet.has(file.name)) return false;
      const isJsonSidecar =
        file.name === "workspace.json" || file.name === "fleet-roster.json";
      const perEntryCap = isJsonSidecar
        ? BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES
        : LIMITS.MAX_DOC_BYTES;
      if (file.originalSize > perEntryCap) {
        throw new Error(
          isJsonSidecar
            ? `${file.name.toUpperCase()} IN .ZIP EXCEEDS 10 MB SAFETY LIMIT`
            : "DOCUMENT IN .ZIP EXCEEDS 15 MB PER-FILE SAFETY LIMIT"
        );
      }
      headerCumulativeBytes += file.originalSize;
      if (headerCumulativeBytes > BACKUP_LIMITS.MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error("BACKUP EXCEEDS 250 MB UNCOMPRESSED SAFETY LIMIT");
      }
      return true;
    }
  });

  // Post-inflate actual byte verification (blocks spoofed originalSize=0 zip bombs)
  let actualCumulativeBytes = 0;
  for (const [name, bytes] of Object.entries(extracted)) {
    const isJsonSidecar =
      name === "workspace.json" || name === "fleet-roster.json";
    const perEntryCap = isJsonSidecar
      ? BACKUP_LIMITS.MAX_JSON_BACKUP_BYTES
      : LIMITS.MAX_DOC_BYTES;
    if (bytes.byteLength > perEntryCap) {
      throw new Error(
        isJsonSidecar
          ? `${name.toUpperCase()} IN .ZIP EXCEEDS 10 MB SAFETY LIMIT`
          : "DOCUMENT IN .ZIP EXCEEDS 15 MB PER-FILE SAFETY LIMIT"
      );
    }
    actualCumulativeBytes += bytes.byteLength;
    if (actualCumulativeBytes > BACKUP_LIMITS.MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error("BACKUP EXCEEDS 250 MB UNCOMPRESSED SAFETY LIMIT");
    }
  }

  return extracted;
}

if (
  typeof self !== "undefined" &&
  typeof DedicatedWorkerGlobalScope !== "undefined" &&
  self instanceof DedicatedWorkerGlobalScope
) {
  self.onmessage = (ev: MessageEvent<ZipWorkerRequest>): void => {
    const req = ev.data;
    try {
      if (req.op === "zip_build") {
        const zipped = executeZipBuildSync(req.entries);
        const transferBuf =
          zipped.byteOffset === 0 && zipped.byteLength === zipped.buffer.byteLength
            ? zipped.buffer
            : zipped.slice().buffer;
        self.postMessage(
          {
            id: req.id,
            ok: true,
            zipped: new Uint8Array(transferBuf)
          } satisfies ZipWorkerResponse,
          [transferBuf]
        );
        return;
      }

      if (req.op === "unzip_manifest") {
        const manifestBytes = executeUnzipPass1ManifestSync(req.archive);
        self.postMessage({
          id: req.id,
          ok: true,
          manifestBytes
        } satisfies ZipWorkerResponse);
        return;
      }

      if (req.op === "unzip_entries") {
        const files = executeUnzipPass2EntriesSync(req.archive, req.allowedPaths);
        self.postMessage({
          id: req.id,
          ok: true,
          files
        } satisfies ZipWorkerResponse);
      }
    } catch (err: unknown) {
      self.postMessage({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : "ZIP WORKER OPERATION FAILED"
      } satisfies ZipWorkerResponse);
    }
  };
}
