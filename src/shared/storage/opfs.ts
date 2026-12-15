import { IDB_STORES } from "@shared/config/constants";
import { recordBreadcrumb, recordDiagnosticError } from "@shared/lib/diagnostics";
import { makeId } from "@shared/lib/format";
import {
  idbDelete,
  idbDeletePrefixByKeyRange,
  idbGet,
  idbPut
} from "@shared/storage/idb";
import type {
  OpfsWorkerRequest,
  OpfsWorkerResponse
} from "@shared/storage/opfs.worker";

interface FallbackBlobRecord {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly updatedAt: number;
}

interface PendingOp {
  readonly resolve: (res: OpfsWorkerResponse) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

type BackendMode = "uninitialized" | "opfs" | "idb_fallback";

const WORKER_OP_TIMEOUT_MS = 6_000;

let backendMode: BackendMode = "uninitialized";
let initPromise: Promise<BackendMode> | null = null;
let opfsWorker: Worker | null = null;
const pendingOps = new Map<string, PendingOp>();

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const obj = err as { readonly name?: unknown; readonly code?: unknown; readonly message?: unknown };
  if (obj.name === "QuotaExceededError" || obj.code === "QUOTA_EXCEEDED") {
    return true;
  }
  return (
    typeof obj.message === "string" &&
    /quotaexceeded|quota_exceeded|storage quota/i.test(obj.message)
  );
}

export function canonicalizeOpfsPath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!cleaned) {
    throw new Error("EMPTY_OPFS_PATH");
  }
  const parts = cleaned.split("/").filter((seg) => seg.length > 0);
  for (const part of parts) {
    if (part === "." || part === ".." || !/^[a-zA-Z0-9._-]+$/.test(part)) {
      throw new Error("INVALID_OPFS_PATH_SEGMENT");
    }
  }
  const withRoot = parts[0] === "downlock" ? parts : ["downlock", ...parts];
  return withRoot.join("/");
}

async function toOwnedArrayBuffer(
  data: ArrayBuffer | Uint8Array | Blob
): Promise<ArrayBuffer> {
  if (data instanceof ArrayBuffer) {
    return data.slice(0);
  }
  if (ArrayBuffer.isView(data)) {
    const copy = new Uint8Array(data.byteLength);
    copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return copy.buffer;
  }
  if (Object.prototype.toString.call(data) === "[object ArrayBuffer]") {
    const view = new Uint8Array(data as unknown as ArrayBuffer);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  if (typeof data.arrayBuffer === "function") {
    return await data.arrayBuffer();
  }
  return await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      const res = reader.result;
      if (res && typeof res === "object") {
        const view = new Uint8Array(res as ArrayBuffer);
        const copy = new Uint8Array(view.byteLength);
        copy.set(view);
        resolve(copy.buffer);
        return;
      }
      reject(new Error("BLOB_READ_EMPTY"));
    };
    reader.onerror = (): void => {
      reject(new Error("BLOB_READ_FAILED"));
    };
    reader.readAsArrayBuffer(data);
  });
}

function teardownWorker(): void {
  if (opfsWorker) {
    opfsWorker.terminate();
    opfsWorker = null;
  }
  for (const [id, pending] of pendingOps.entries()) {
    clearTimeout(pending.timer);
    pending.reject(new Error("OPFS_WORKER_TERMINATED"));
    pendingOps.delete(id);
  }
}

function sendWorkerRequest(
  req: OpfsWorkerRequest,
  transfer: Transferable[] = [],
  timeoutMs = WORKER_OP_TIMEOUT_MS
): Promise<OpfsWorkerResponse> {
  return new Promise<OpfsWorkerResponse>((resolve, reject) => {
    if (!opfsWorker) {
      reject(new Error("OPFS_WORKER_NOT_READY"));
      return;
    }

    const timer = setTimeout(() => {
      pendingOps.delete(req.id);
      reject(new Error("OPFS_WORKER_TIMEOUT"));
    }, timeoutMs);

    pendingOps.set(req.id, { resolve, reject, timer });

    try {
      opfsWorker.postMessage(req, transfer);
    } catch (err: unknown) {
      clearTimeout(timer);
      pendingOps.delete(req.id);
      reject(err instanceof Error ? err : new Error("OPFS_POST_FAILED"));
    }
  });
}

async function trySpawnAndPingOpfsWorker(): Promise<boolean> {
  try {
    const worker = new Worker(
      new URL("./opfs.worker.ts", import.meta.url),
      { type: "module" }
    );

    worker.onmessage = (event: MessageEvent<OpfsWorkerResponse>): void => {
      const msg = event.data;
      if (!msg || typeof msg.id !== "string") return;
      const pending = pendingOps.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingOps.delete(msg.id);
      pending.resolve(msg);
    };

    worker.onerror = (): void => {
      recordDiagnosticError("OPFS", "WORKER_RUNTIME_ERR");
      teardownWorker();
      backendMode = "idb_fallback";
    };

    opfsWorker = worker;
    const pingRes = await sendWorkerRequest(
      { id: makeId("opfs"), op: "ping" },
      [],
      2_500
    );
    if (pingRes.ok) {
      return true;
    }
  } catch {
    // Caller retries once before latching fallback
  }
  teardownWorker();
  return false;
}

async function ensureBackendMode(): Promise<BackendMode> {
  if (backendMode !== "uninitialized") return backendMode;
  if (initPromise) return initPromise;

  initPromise = (async (): Promise<BackendMode> => {
    const canSpawnWorker =
      typeof Worker === "function" &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.storage && "getDirectory" in navigator.storage);

    if (!canSpawnWorker) {
      backendMode = "idb_fallback";
      return backendMode;
    }

    // Retry cold-boot OPFS worker ping once before latching idb_fallback
    for (let attempt = 0; attempt < 2; attempt++) {
      if (await trySpawnAndPingOpfsWorker()) {
        backendMode = "opfs";
        return backendMode;
      }
    }

    recordDiagnosticError("OPFS", "INIT_FALLBACK_IDB");
    recordBreadcrumb("STORAGE:idb_fallback");
    backendMode = "idb_fallback";
    return backendMode;
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

export async function isOpfsBacked(): Promise<boolean> {
  const mode = await ensureBackendMode();
  return mode === "opfs";
}

export async function writeLocalBinary(
  rawPath: string,
  data: ArrayBuffer | Uint8Array | Blob
): Promise<void> {
  const path = canonicalizeOpfsPath(rawPath);
  const mode = await ensureBackendMode();

  if (mode === "opfs") {
    const transferBuf = await toOwnedArrayBuffer(data);
    try {
      const res = await sendWorkerRequest(
        { id: makeId("opfs"), op: "write", path, buffer: transferBuf },
        [transferBuf]
      );
      if (res.ok) {
        // Clear any stale IDB fallback counterpart so reads never return old bytes
        await idbDelete(IDB_STORES.OPFS_FALLBACK, path).catch(() => {});
        return;
      }
      recordDiagnosticError("OPFS", res.code);
      if (res.code === "QUOTA_EXCEEDED") {
        recordBreadcrumb("STORAGE:quota_exceeded");
        throw new DOMException(
          "Device storage quota exceeded",
          "QuotaExceededError"
        );
      }
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) {
        throw err;
      }
      recordDiagnosticError("OPFS", "WRITE_FALLBACK_IDB");
    }
  }

  const fallbackBuf = await toOwnedArrayBuffer(data);
  const record: FallbackBlobRecord = {
    path,
    bytes: new Uint8Array(fallbackBuf),
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.OPFS_FALLBACK, record);
}

export async function readLocalBinary(rawPath: string): Promise<ArrayBuffer | null> {
  const path = canonicalizeOpfsPath(rawPath);
  const mode = await ensureBackendMode();

  if (mode === "opfs") {
    try {
      const res = await sendWorkerRequest({ id: makeId("opfs"), op: "read", path });
      if (res.ok && res.exists && res.buffer) {
        return res.buffer;
      }
      if (!res.ok) {
        recordDiagnosticError("OPFS", res.code);
      }
    } catch {
      recordDiagnosticError("OPFS", "READ_FALLBACK_IDB");
    }
  }

  const fallback = await idbGet<FallbackBlobRecord>(IDB_STORES.OPFS_FALLBACK, path);
  if (!fallback) return null;
  const copy = new Uint8Array(fallback.bytes.byteLength);
  copy.set(fallback.bytes);
  return copy.buffer;
}

export async function readLocalBlob(
  rawPath: string,
  mimeType: string
): Promise<Blob | null> {
  const buffer = await readLocalBinary(rawPath);
  if (!buffer) return null;
  return new Blob([buffer], { type: mimeType || "application/octet-stream" });
}

export async function deleteLocalBinary(rawPath: string): Promise<void> {
  const path = canonicalizeOpfsPath(rawPath);
  const mode = await ensureBackendMode();

  if (mode === "opfs") {
    try {
      const first = await sendWorkerRequest({ id: makeId("opfs"), op: "delete", path });
      if (!first.ok) {
        const retry = await sendWorkerRequest({ id: makeId("opfs"), op: "delete", path });
        if (!retry.ok) {
          recordDiagnosticError("OPFS", retry.code);
        }
      }
    } catch {
      recordDiagnosticError("OPFS", "DELETE_ERR");
    }
  }

  await idbDelete(IDB_STORES.OPFS_FALLBACK, path);
}

export async function deleteLocalPrefix(rawPrefix: string): Promise<void> {
  const prefix = canonicalizeOpfsPath(rawPrefix);
  const mode = await ensureBackendMode();

  if (mode === "opfs") {
    try {
      const first = await sendWorkerRequest({
        id: makeId("opfs"),
        op: "deletePrefix",
        prefix
      });
      if (!first.ok) {
        const retry = await sendWorkerRequest({
          id: makeId("opfs"),
          op: "deletePrefix",
          prefix
        });
        if (!retry.ok) {
          recordDiagnosticError("OPFS", retry.code);
        }
      }
    } catch {
      recordDiagnosticError("OPFS", "DELETE_PREFIX_ERR");
    }
  }

  await idbDeletePrefixByKeyRange(IDB_STORES.OPFS_FALLBACK, prefix);
}

export function resetOpfsClientForTests(): void {
  teardownWorker();
  backendMode = "uninitialized";
  initPromise = null;
}
