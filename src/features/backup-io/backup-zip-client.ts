import {
  executeUnzipPass1ManifestSync,
  executeUnzipPass2EntriesSync,
  executeZipBuildSync,
  type ZipBuildEntryInput
} from "@features/backup-io/backup-zip.worker";

/**
 * Builds a .zip archive using the shared precached `vendor-qr-zip` fflate engine
 * (level-0 STORE for binary PDFs/photos, DEFLATE for JSON manifests) while enforcing
 * the 250 MB uncompressed and 150 MB archive caps.
 */
export async function buildZipArchiveAsync(
  entries: readonly ZipBuildEntryInput[]
): Promise<Uint8Array> {
  await Promise.resolve();
  return executeZipBuildSync(entries);
}

/**
 * 2-Pass .zip extraction enforcing Q20.2 bounds:
 * - Pass 1: inspects ONLY `manifest.json` (`<= 1 MB`) inside `<= 150 MB` archives.
 * - Pass 2: extracts ONLY manifest-allowlisted paths with `250 MB` cumulative
 *   uncompressed zip-bomb protection (both pre-filter and post-inflate).
 */
export async function extractZipTwoPassAsync(params: {
  readonly archiveBytes: Uint8Array;
  readonly resolveAllowedPathsFromManifest: (
    manifestBytes: Uint8Array
  ) => readonly string[];
}): Promise<{
  readonly manifestBytes: Uint8Array;
  readonly files: Readonly<Record<string, Uint8Array>>;
}> {
  await Promise.resolve();
  const manifestBytes = executeUnzipPass1ManifestSync(params.archiveBytes);
  const allowedPaths = params.resolveAllowedPathsFromManifest(manifestBytes);
  if (allowedPaths.length === 0) {
    return { manifestBytes, files: {} };
  }
  await Promise.resolve();
  return {
    manifestBytes,
    files: executeUnzipPass2EntriesSync(params.archiveBytes, allowedPaths)
  };
}
