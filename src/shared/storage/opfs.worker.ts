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

type WorkerFileHandle = Omit<
  FileSystemFileHandle,
  "createSyncAccessHandle" | "createWritable"
> &
  Partial<
    Pick<FileSystemFileHandle, "createSyncAccessHandle" | "createWritable">
  > & {
    move?: (newEntryName: string) => Promise<void>;
  };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;
const pathQueues = new Map<string, Promise<void>>();

export function normalizeDownLockSegments(rawPath: string): string[] {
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
  if (parts[0] !== "downlock") {
    return ["downlock", ...parts];
  }
  return parts;
}

function enqueuePathOperation<T>(
  lockKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = pathQueues.get(lockKey) ?? Promise.resolve();
  const nextResult = previous.then(fn, fn);
  const tail = nextResult.then(
    () => undefined,
    () => undefined
  );
  pathQueues.set(lockKey, tail);
  void tail.finally(() => {
    if (pathQueues.get(lockKey) === tail) {
      pathQueues.delete(lockKey);
    }
  });
  return nextResult;
}

async function awaitMatchingPrefixQueues(prefixKey: string): Promise<void> {
  const childPrefix = `${prefixKey}/`;
  const matching: Promise<void>[] = [];
  for (const [key, queue] of pathQueues.entries()) {
    if (key === prefixKey || key.startsWith(childPrefix)) {
      matching.push(queue);
    }
  }
  if (matching.length > 0) {
    await Promise.allSettled(matching);
  }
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

async function writeHandleContents(
  fileHandle: WorkerFileHandle,
  bytes: Uint8Array
): Promise<void> {
  if (typeof fileHandle.createSyncAccessHandle === "function") {
    const syncHandle = await fileHandle.createSyncAccessHandle();
    try {
      syncHandle.truncate(0);
      syncHandle.write(bytes, { at: 0 });
      syncHandle.flush();
    } finally {
      syncHandle.close();
    }
    return;
  }

  if (typeof fileHandle.createWritable === "function") {
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(bytes);
      await writable.close();
    } catch (err: unknown) {
      await writable.abort().catch(() => {});
      throw err;
    }
    return;
  }

  throw new Error("OPFS_WRITE_HANDLE_UNSUPPORTED");
}

async function writeBinaryFileAtomic(
  segments: readonly string[],
  buffer: ArrayBuffer,
  opId: string
): Promise<void> {
  const { dir, leafName } = await resolveParentDirectory(segments, true);
  const suffix = opId.replace(/[^a-zA-Z0-9_-]/g, "").slice(-10) || "tmp";
  const tempLeafName = `${leafName}.tmp_${suffix}`;
  const bytes = new Uint8Array(buffer);

  const tempHandle = (await dir.getFileHandle(tempLeafName, {
    create: true
  })) as WorkerFileHandle;

  try {
    await writeHandleContents(tempHandle, bytes);

    if (typeof tempHandle.move === "function") {
      await tempHandle.move(leafName);
      return;
    }

    const destHandle = (await dir.getFileHandle(leafName, {
      create: true
    })) as WorkerFileHandle;
    await writeHandleContents(destHandle, bytes);
    await dir.removeEntry(tempLeafName).catch(() => {});
  } catch (err: unknown) {
    await dir.removeEntry(tempLeafName).catch(() => {});
    throw err;
  }
}

async function readBinaryFile(segments: readonly string[]): Promise<ArrayBuffer | null> {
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

async function deleteEntry(
  segments: readonly string[],
  recursive: boolean
): Promise<void> {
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

export function classifyOpfsWorkerErrorCode(err: unknown): string {
  if (err instanceof DOMException && err.name === "QuotaExceededError") {
    return "QUOTA_EXCEEDED";
  }
  if (
    err &&
    typeof err === "object" &&
    (err as { readonly name?: unknown }).name === "QuotaExceededError"
  ) {
    return "QUOTA_EXCEEDED";
  }
  if (err instanceof Error && /^[A-Z0-9_]+$/.test(err.message)) {
    return err.message;
  }
  return "OPFS_WORKER_ERROR";
}

export async function handleRequest(
  msg: OpfsWorkerRequest,
  postReply: (
    res: OpfsWorkerResponse,
    transfer?: Transferable[]
  ) => void = (res, transfer) =>
    transfer ? workerScope.postMessage(res, transfer) : workerScope.postMessage(res)
): Promise<void> {
  try {
    switch (msg.op) {
      case "ping": {
        await getRootDir();
        const res: OpfsWorkerResponse = { id: msg.id, ok: true, exists: true };
        postReply(res);
        return;
      }
      case "write": {
        const segments = normalizeDownLockSegments(msg.path);
        const key = segments.join("/");
        await enqueuePathOperation(key, () =>
          writeBinaryFileAtomic(segments, msg.buffer, msg.id)
        );
        const res: OpfsWorkerResponse = { id: msg.id, ok: true };
        postReply(res);
        return;
      }
      case "read": {
        const segments = normalizeDownLockSegments(msg.path);
        const key = segments.join("/");
        const buf = await enqueuePathOperation(key, () => readBinaryFile(segments));
        if (!buf) {
          const res: OpfsWorkerResponse = { id: msg.id, ok: true, exists: false };
          postReply(res);
          return;
        }
        const res: OpfsWorkerResponse = {
          id: msg.id,
          ok: true,
          exists: true,
          buffer: buf
        };
        postReply(res, [buf]);
        return;
      }
      case "delete": {
        const segments = normalizeDownLockSegments(msg.path);
        const key = segments.join("/");
        await enqueuePathOperation(key, () => deleteEntry(segments, false));
        const res: OpfsWorkerResponse = { id: msg.id, ok: true };
        postReply(res);
        return;
      }
      case "deletePrefix": {
        const segments = normalizeDownLockSegments(msg.prefix);
        const key = segments.join("/");
        await awaitMatchingPrefixQueues(key);
        await enqueuePathOperation(key, () => deleteEntry(segments, true));
        const res: OpfsWorkerResponse = { id: msg.id, ok: true };
        postReply(res);
        return;
      }
    }
  } catch (err: unknown) {
    const code = classifyOpfsWorkerErrorCode(err);
    const res: OpfsWorkerResponse = {
      id: msg.id,
      ok: false,
      code,
      message: err instanceof Error ? err.message : "OPFS worker failure"
    };
    postReply(res);
  }
}

if (typeof workerScope.addEventListener === "function") {
  workerScope.addEventListener("message", (event: MessageEvent<OpfsWorkerRequest>) => {
    if (!event.data || typeof event.data.id !== "string") return;
    void handleRequest(event.data);
  });
}
