import {
  executeUnzipPass1ManifestSync,
  executeUnzipPass2EntriesSync,
  executeZipBuildSync,
  type ZipBuildEntryInput,
  type ZipWorkerRequest,
  type ZipWorkerResponse
} from "@features/backup-io/backup-zip.worker";

let zipWorker: Worker | null = null;
let workerUnavailable = false;
let reqSeq = 0;

const pendingMap = new Map<
  number,
  {
    readonly resolve: (res: ZipWorkerResponse) => void;
    readonly reject: (err: Error) => void;
  }
>();

function getOrCreateZipWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === "undefined") return null;
  if (zipWorker) return zipWorker;

  try {
    const w = new Worker(new URL("./backup-zip.worker.ts", import.meta.url), {
      type: "module"
    });
    w.onmessage = (ev: MessageEvent<ZipWorkerResponse>): void => {
      const msg = ev.data;
      const waiter = pendingMap.get(msg.id);
      if (!waiter) return;
      pendingMap.delete(msg.id);
      waiter.resolve(msg);
    };
    w.onerror = (): void => {
      workerUnavailable = true;
      for (const [, waiter] of Array.from(pendingMap.entries())) {
        waiter.reject(new Error("ZIP_WORKER_RUNTIME_ERROR"));
      }
      pendingMap.clear();
      try {
        w.terminate();
      } catch {
        // Ignore terminate race
      }
      zipWorker = null;
    };
    zipWorker = w;
    return w;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

async function dispatchZipWorker(
  buildReq: (id: number) => ZipWorkerRequest,
  transfer: Transferable[] = []
): Promise<ZipWorkerResponse | null> {
  const worker = getOrCreateZipWorker();
  if (!worker) return null;
  reqSeq += 1;
  const id = reqSeq;
  const payload = buildReq(id);

  try {
    return await new Promise<ZipWorkerResponse>((resolve, reject) => {
      pendingMap.set(id, { resolve, reject });
      try {
        worker.postMessage(payload, transfer);
      } catch (err: unknown) {
        pendingMap.delete(id);
        reject(err instanceof Error ? err : new Error("ZIP_WORKER_POST_ERR"));
      }
    });
  } catch {
    return null;
  }
}

export async function buildZipArchiveAsync(
  entries: readonly ZipBuildEntryInput[]
): Promise<Uint8Array> {
  const res = await dispatchZipWorker((id) => ({
    id,
    op: "zip_build",
    entries
  }));
  if (res) {
    if (!res.ok) throw new Error(res.error);
    if ("zipped" in res) return res.zipped;
  }
  return executeZipBuildSync(entries);
}

export async function extractZipTwoPassAsync(params: {
  readonly archiveBytes: Uint8Array;
  readonly resolveAllowedPathsFromManifest: (
    manifestBytes: Uint8Array
  ) => readonly string[];
}): Promise<{
  readonly manifestBytes: Uint8Array;
  readonly files: Readonly<Record<string, Uint8Array>>;
}> {
  let manifestBytes: Uint8Array;
  const pass1Res = await dispatchZipWorker((id) => ({
    id,
    op: "unzip_manifest",
    archive: params.archiveBytes
  }));

  if (pass1Res) {
    if (!pass1Res.ok) throw new Error(pass1Res.error);
    manifestBytes =
      "manifestBytes" in pass1Res
        ? pass1Res.manifestBytes
        : executeUnzipPass1ManifestSync(params.archiveBytes);
  } else {
    manifestBytes = executeUnzipPass1ManifestSync(params.archiveBytes);
  }

  const allowedPaths = params.resolveAllowedPathsFromManifest(manifestBytes);
  if (allowedPaths.length === 0) {
    return { manifestBytes, files: {} };
  }

  const pass2Res = await dispatchZipWorker((id) => ({
    id,
    op: "unzip_entries",
    archive: params.archiveBytes,
    allowedPaths
  }));

  if (pass2Res) {
    if (!pass2Res.ok) throw new Error(pass2Res.error);
    if ("files" in pass2Res) {
      return { manifestBytes, files: pass2Res.files };
    }
  }

  return {
    manifestBytes,
    files: executeUnzipPass2EntriesSync(params.archiveBytes, allowedPaths)
  };
}
