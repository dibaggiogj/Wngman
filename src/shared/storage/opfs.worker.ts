export type OpfsWorkerRequest =
  | { readonly id: string; readonly op: "ping" }
  | {
      readonly id: string;
      readonly op: "write";
      readonly path: string;
      readonly buffer: ArrayBuffer;
    }
  | { readonly id: string; readonly op: "read"; readonly path: string }
  | { readonly id: string; readonly op: "delete"; readonly path: string }
  | { readonly id: string; readonly op: "deletePrefix"; readonly prefix: string };

export type OpfsWorkerResponse =
  | {
      readonly id: string;
      readonly ok: true;
      readonly buffer?: ArrayBuffer;
      readonly exists?: boolean;
    }
  | {
      readonly id: string;
      readonly ok: false;
      readonly code: string;
      readonly message: string;
    };

interface SyncAccessHandleLike {
  truncate(newSize: number): void;
  write(buffer: BufferSource, options?: { at?: number }): number;
  flush(): void;
  close(): void;
}

interface WritableFileStreamLike {
  write(data: BufferSource): Promise<void>;
  close(): Promise<void>;
}

interface WorkerFileHandle extends FileSystemFileHandle {
  createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
  createWritable?: () => Promise<WritableFileStreamLike>;
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

function normalizeWngmanSegments(rawPath: string): string[] {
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
  if (parts[0] !== "wngman") {
    return ["wngman", ...parts];
  }
  return parts;
}

async function getRootDir(): Promise<FileSystemDirectoryHandle> {
  if (!navigator.storage || typeof navigator.storage.getDirectory !== "function") {
    throw new Error("OPFS_UNSUPPORTED");
  }
  return navigator.storage.getDirectory();
}

async function resolveParentDirectory(
  segments: readonly string[],
  create: boolean
): Promise<{ readonly dir: FileSystemDirectoryHandle; readonly leafName: string }> {
  const leafName = segments[segments.length - 1];
  if (!leafName) {
    throw new Error("INVALID_OPFS_LEAF");
  }
  let current = await getRootDir();
  for (let i = 0; i < segments.length - 1; i++) {
    const dirName = segments[i];
    if (!dirName) continue;
    current = await current.getDirectoryHandle(dirName, { create });
  }
  return { dir: current, leafName };
}

async function writeBinaryFile(rawPath: string, buffer: ArrayBuffer): Promise<void> {
  const segments = normalizeWngmanSegments(rawPath);
  const { dir, leafName } = await resolveParentDirectory(segments, true);
  const fileHandle = (await dir.getFileHandle(leafName, { create: true })) as WorkerFileHandle;

  if (typeof fileHandle.createSyncAccessHandle === "function") {
    const syncHandle = await fileHandle.createSyncAccessHandle();
    try {
      syncHandle.truncate(0);
      syncHandle.write(new Uint8Array(buffer), { at: 0 });
      syncHandle.flush();
    } finally {
      syncHandle.close();
    }
    return;
  }

  if (typeof fileHandle.createWritable === "function") {
    const writable = await fileHandle.createWritable();
    await writable.write(buffer);
    await writable.close();
    return;
  }

  throw new Error("OPFS_WRITE_HANDLE_UNSUPPORTED");
}

async function readBinaryFile(rawPath: string): Promise<ArrayBuffer | null> {
  const segments = normalizeWngmanSegments(rawPath);
  try {
    const { dir, leafName } = await resolveParentDirectory(segments, false);
    const fileHandle = await dir.getFileHandle(leafName, { create: false });
    const file = await fileHandle.getFile();
    return await file.arrayBuffer();
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === "NotFoundError") {
      return null;
    }
    throw err;
  }
}

async function deleteEntry(rawPath: string, recursive: boolean): Promise<void> {
  const segments = normalizeWngmanSegments(rawPath);
  try {
    const { dir, leafName } = await resolveParentDirectory(segments, false);
    await dir.removeEntry(leafName, { recursive });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === "NotFoundError") {
      return;
    }
    throw err;
  }
}

async function handleRequest(msg: OpfsWorkerRequest): Promise<void> {
  try {
    switch (msg.op) {
      case "ping": {
        await getRootDir();
        const res: OpfsWorkerResponse = { id: msg.id, ok: true, exists: true };
        workerScope.postMessage(res);
        return;
      }
      case "write": {
        await writeBinaryFile(msg.path, msg.buffer);
        const res: OpfsWorkerResponse = { id: msg.id, ok: true };
        workerScope.postMessage(res);
        return;
      }
      case "read": {
        const buf = await readBinaryFile(msg.path);
        if (!buf) {
          const res: OpfsWorkerResponse = { id: msg.id, ok: true, exists: false };
          workerScope.postMessage(res);
          return;
        }
        const res: OpfsWorkerResponse = {
          id: msg.id,
          ok: true,
          exists: true,
          buffer: buf
        };
        workerScope.postMessage(res, [buf]);
        return;
      }
      case "delete": {
        await deleteEntry(msg.path, false);
        const res: OpfsWorkerResponse = { id: msg.id, ok: true };
        workerScope.postMessage(res);
        return;
      }
      case "deletePrefix": {
        await deleteEntry(msg.prefix, true);
        const res: OpfsWorkerResponse = { id: msg.id, ok: true };
        workerScope.postMessage(res);
        return;
      }
    }
  } catch (err: unknown) {
    const code =
      err instanceof Error && /^[A-Z0-9_]+$/.test(err.message)
        ? err.message
        : "OPFS_WORKER_ERROR";
    const res: OpfsWorkerResponse = {
      id: msg.id,
      ok: false,
      code,
      message: err instanceof Error ? err.message : "OPFS worker failure"
    };
    workerScope.postMessage(res);
  }
}

if (typeof workerScope.addEventListener === "function") {
  workerScope.addEventListener("message", (event: MessageEvent<OpfsWorkerRequest>) => {
    if (!event.data || typeof event.data.id !== "string") return;
    void handleRequest(event.data);
  });
}
