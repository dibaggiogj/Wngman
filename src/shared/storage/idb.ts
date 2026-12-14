import {
  IDB_NAME,
  IDB_STORES,
  IDB_VERSION,
  type IdbStoreName
} from "@shared/config/constants";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent } from "@shared/lib/events";

const STORE_KEY_PATHS: Readonly<Record<IdbStoreName, string>> = {
  [IDB_STORES.PROFILE_PREFS]: "key",
  [IDB_STORES.KNOWN_TAILS]: "tail",
  [IDB_STORES.AIRCRAFT_TABS]: "id",
  [IDB_STORES.HOME_WORKSPACE]: "id",
  [IDB_STORES.DOCS_META]: "id",
  [IDB_STORES.DOC_FOLDERS]: "id",
  [IDB_STORES.TASK_TEMPLATES]: "id",
  [IDB_STORES.LOTO_CONFIG]: "id",
  [IDB_STORES.WEATHER_CACHE]: "station",
  [IDB_STORES.LOBBY_FAVORITES]: "roomId",
  [IDB_STORES.WORK_HISTORY]: "id",
  [IDB_STORES.OPFS_FALLBACK]: "path"
};

let dbPromise: Promise<IDBDatabase> | null = null;

function isDisconnectedDbError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { readonly name?: unknown }).name;
  return name === "InvalidStateError";
}

export function openDownLockDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      dbPromise = null;
      recordDiagnosticError("IDB", "UNSUPPORTED_ENV");
      reject(new Error("IndexedDB is unavailable in this environment."));
      return;
    }

    const request = indexedDB.open(IDB_NAME, IDB_VERSION);

    request.onupgradeneeded = (): void => {
      const db = request.result;
      const entries = Object.entries(STORE_KEY_PATHS) as [IdbStoreName, string][];
      for (const [storeName, keyPath] of entries) {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath });
        }
      }
    };

    request.onsuccess = (): void => {
      const db = request.result;
      db.onclose = (): void => {
        dbPromise = null;
      };
      db.onversionchange = (): void => {
        db.close();
        dbPromise = null;
        emitAppEvent("idb_version_change", {});
      };
      resolve(db);
    };

    request.onerror = (): void => {
      dbPromise = null;
      recordDiagnosticError("IDB", "OPEN_FAILED");
      if (request.error?.name === "VersionError") {
        emitAppEvent("idb_version_change", {});
      }
      reject(request.error ?? new Error("Failed to open IndexedDB."));
    };

    request.onblocked = (): void => {
      recordDiagnosticError("IDB", "OPEN_BLOCKED");
    };
  });

  return dbPromise;
}

async function withDbConnectionRetry<T>(
  op: (db: IDBDatabase) => Promise<T>
): Promise<T> {
  const db = await openDownLockDb();
  try {
    return await op(db);
  } catch (err: unknown) {
    if (!isDisconnectedDbError(err)) {
      throw err;
    }
    recordDiagnosticError("IDB", "RECONNECT_AFTER_CLOSE");
    dbPromise = null;
    const reopened = await openDownLockDb();
    return op(reopened);
  }
}

export async function closeAndResetIdb(): Promise<void> {
  if (!dbPromise) return;
  try {
    const db = await dbPromise;
    db.close();
  } catch {
    // Ignore close errors on failed open promises
  } finally {
    dbPromise = null;
  }
}

export async function idbGet<T>(
  storeName: IdbStoreName,
  key: IDBValidKey
): Promise<T | undefined> {
  return withDbConnectionRetry(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const store = tx.objectStore(storeName);
        const req = store.get(key);

        req.onsuccess = (): void => {
          resolve(req.result as T | undefined);
        };
        req.onerror = (): void => {
          recordDiagnosticError("IDB", "GET_FAILED");
          reject(req.error ?? new Error(`IndexedDB get failed on ${storeName}`));
        };
        tx.onabort = (): void => {
          recordDiagnosticError("IDB", "GET_ABORTED");
          reject(tx.error ?? new Error(`IndexedDB get aborted on ${storeName}`));
        };
      })
  );
}

export async function idbGetAll<T>(storeName: IdbStoreName): Promise<T[]> {
  return withDbConnectionRetry(
    (db) =>
      new Promise<T[]>((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const store = tx.objectStore(storeName);
        const req = store.getAll();

        req.onsuccess = (): void => {
          resolve((req.result as T[] | undefined) ?? []);
        };
        req.onerror = (): void => {
          recordDiagnosticError("IDB", "GET_ALL_FAILED");
          reject(req.error ?? new Error(`IndexedDB getAll failed on ${storeName}`));
        };
        tx.onabort = (): void => {
          recordDiagnosticError("IDB", "GET_ALL_ABORTED");
          reject(tx.error ?? new Error(`IndexedDB getAll aborted on ${storeName}`));
        };
      })
  );
}

export async function idbPut<T>(
  storeName: IdbStoreName,
  value: T
): Promise<void> {
  return withDbConnectionRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        store.put(value);

        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => {
          recordDiagnosticError("IDB", "PUT_FAILED");
          reject(tx.error ?? new Error(`IndexedDB put failed on ${storeName}`));
        };
        tx.onabort = (): void => {
          recordDiagnosticError("IDB", "PUT_ABORTED");
          reject(tx.error ?? new Error(`IndexedDB put aborted on ${storeName}`));
        };
      })
  );
}

export async function idbPutMany<T>(
  storeName: IdbStoreName,
  values: readonly T[]
): Promise<void> {
  if (values.length === 0) return;
  return withDbConnectionRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        for (const item of values) {
          store.put(item);
        }

        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => {
          recordDiagnosticError("IDB", "PUT_MANY_FAILED");
          reject(tx.error ?? new Error(`IndexedDB putMany failed on ${storeName}`));
        };
        tx.onabort = (): void => {
          recordDiagnosticError("IDB", "PUT_MANY_ABORTED");
          reject(tx.error ?? new Error(`IndexedDB putMany aborted on ${storeName}`));
        };
      })
  );
}

export async function idbDelete(
  storeName: IdbStoreName,
  key: IDBValidKey
): Promise<void> {
  return withDbConnectionRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        store.delete(key);

        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => {
          recordDiagnosticError("IDB", "DELETE_FAILED");
          reject(tx.error ?? new Error(`IndexedDB delete failed on ${storeName}`));
        };
        tx.onabort = (): void => {
          recordDiagnosticError("IDB", "DELETE_ABORTED");
          reject(tx.error ?? new Error(`IndexedDB delete aborted on ${storeName}`));
        };
      })
  );
}

export async function idbDeletePrefixByKeyRange(
  storeName: IdbStoreName,
  prefix: string
): Promise<void> {
  if (!prefix) return;
  return withDbConnectionRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);

        store.delete(prefix);
        if (
          typeof IDBKeyRange !== "undefined" &&
          typeof store.getAllKeys === "function"
        ) {
          const childStart = `${prefix}/`;
          const range = IDBKeyRange.bound(childStart, `${childStart}\uffff`);
          const keysReq = store.getAllKeys(range);
          keysReq.onsuccess = (): void => {
            for (const key of keysReq.result ?? []) {
              store.delete(key);
            }
          };
        }

        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => {
          recordDiagnosticError("IDB", "DELETE_PREFIX_FAILED");
          reject(
            tx.error ?? new Error(`IndexedDB deletePrefix failed on ${storeName}`)
          );
        };
        tx.onabort = (): void => {
          recordDiagnosticError("IDB", "DELETE_PREFIX_ABORTED");
          reject(
            tx.error ?? new Error(`IndexedDB deletePrefix aborted on ${storeName}`)
          );
        };
      })
  );
}

export async function idbClear(storeName: IdbStoreName): Promise<void> {
  return withDbConnectionRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        store.clear();

        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => {
          recordDiagnosticError("IDB", "CLEAR_FAILED");
          reject(tx.error ?? new Error(`IndexedDB clear failed on ${storeName}`));
        };
        tx.onabort = (): void => {
          recordDiagnosticError("IDB", "CLEAR_ABORTED");
          reject(tx.error ?? new Error(`IndexedDB clear aborted on ${storeName}`));
        };
      })
  );
}

export async function idbRunReadwriteTransaction(
  storeNames: readonly IdbStoreName[],
  mutate: (tx: IDBTransaction) => void
): Promise<void> {
  const uniqueStores = Array.from(new Set(storeNames));
  if (uniqueStores.length === 0) return;
  return withDbConnectionRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(uniqueStores, "readwrite");
        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => {
          recordDiagnosticError("IDB", "MULTI_TX_FAILED");
          reject(
            tx.error ?? new Error("IndexedDB multi-store transaction failed")
          );
        };
        tx.onabort = (): void => {
          recordDiagnosticError("IDB", "MULTI_TX_ABORTED");
          reject(
            tx.error ?? new Error("IndexedDB multi-store transaction aborted")
          );
        };
        try {
          mutate(tx);
        } catch (err: unknown) {
          try {
            tx.abort();
          } catch {
            // Ignore abort error if tx already inactive
          }
          reject(
            err instanceof Error
              ? err
              : new Error("IndexedDB transaction callback failed")
          );
        }
      })
  );
}
