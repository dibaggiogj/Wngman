import { hashAdminPasswordPbkdf2 } from "../../auth";
import { GlobalAdminDO } from "../../do-admin";
import { CrewRoomDO } from "../../do-crew-room";
import { CrewSpaceDO } from "../../do-crew-space";
import { StationHubDO } from "../../do-station-hub";
import type { WorkerEnv } from "../../types";
import { NodeSqliteStorage, registerPreCloseSqliteHook } from "./node-sqlite-storage";

export const TEST_JWT_SECRET = "downlock_unit_test_hmac_secret_key_2026_v1";
export const TEST_ADMIN_JWT_SECRET = "downlock_admin_unit_test_hmac_secret_2026_v2";
export const TEST_PORTAL_JWT_SECRET = "downlock_portal_unit_test_hmac_secret_2026_v3";
export const TEST_SSO_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY"; // 32 bytes ("0123456789abcdef0123456789abcdef")
export const TEST_TOTP_BASE32 = "JBSWY3DPEHPK3PXP";
export const TEST_CREW_CODE = "RAMP-CREW-737";
export const TEST_OWNER_EMAIL = "owner@downlock.test";
export const TEST_OWNER_BACKUP_EMAIL = "owner-backup@downlock.test";

export class MockHibernatingSocket {
  public attachment: unknown = null;
  public closedCode: number | null = null;
  public closedReason = "";
  public sentMessages: string[] = [];

  public serializeAttachment(val: unknown): void {
    this.attachment = JSON.parse(JSON.stringify(val));
  }
  public deserializeAttachment(): unknown {
    return this.attachment ? JSON.parse(JSON.stringify(this.attachment)) : null;
  }
  public send(msg: string): void {
    this.sentMessages.push(msg);
  }
  public close(code = 1000, reason = ""): void {
    this.closedCode = code;
    this.closedReason = reason;
  }
}

export interface InspectableDoState {
  readonly state: DurableObjectState;
  readonly storage: DurableObjectStorage;
  readonly sql: NodeSqliteStorage;
  readonly getAlarm: () => number | null;
  readonly getSockets: () => MockHibernatingSocket[];
  readonly flushWaitUntil: () => Promise<void>;
  readonly waitForBlockConcurrency: () => Promise<void>;
  readonly close: () => void;
}

const openMockDoStates = new Set<InspectableDoState>();

registerPreCloseSqliteHook(async () => {
  for (const st of Array.from(openMockDoStates)) {
    await st.flushWaitUntil();
    await st.waitForBlockConcurrency();
  }
  openMockDoStates.clear();
});

export function createMockDoState(): InspectableDoState {
  const sql = new NodeSqliteStorage();
  let scheduledAlarm: number | null = null;
  const sockets: MockHibernatingSocket[] = [];
  const waitPromises: Promise<unknown>[] = [];
  let concurrencyInFlight = 0;
  let concurrencyTail: Promise<void> | null = null;

  const storage = {
    sql,
    transactionSync: <T>(closure: () => T): T => sql.transactionSync(closure),
    setAlarm: async (ts: number | Date): Promise<void> => {
      scheduledAlarm = typeof ts === "number" ? ts : ts.getTime();
    },
    getAlarm: async (): Promise<number | null> => scheduledAlarm
  } as unknown as DurableObjectStorage;

  const blockConcurrencyWhile = <T>(callback: () => Promise<T>): Promise<T> => {
    const startNow = concurrencyInFlight === 0 && concurrencyTail === null;
    concurrencyInFlight += 1;

    let run: Promise<T>;
    if (startNow) {
      try {
        run = Promise.resolve(callback());
      } catch (err) {
        run = Promise.reject(err);
      }
    } else {
      const prev = concurrencyTail ?? Promise.resolve();
      run = prev.then(() => callback());
    }

    concurrencyTail = run
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        concurrencyInFlight -= 1;
        if (concurrencyInFlight === 0) {
          concurrencyTail = null;
        }
      });

    return run;
  };

  const state = {
    storage,
    blockConcurrencyWhile,
    acceptWebSocket: (ws: unknown): void => {
      sockets.push(ws as MockHibernatingSocket);
    },
    getWebSockets: (): WebSocket[] =>
      sockets.filter((s) => s.closedCode === null) as unknown as WebSocket[],
    setWebSocketAutoResponse: (): void => {},
    waitUntil: (p: Promise<unknown>): void => {
      waitPromises.push(Promise.resolve(p).catch(() => {}));
    }
  } as unknown as DurableObjectState;

  const inspectable: InspectableDoState = {
    state,
    storage,
    sql,
    getAlarm: () => scheduledAlarm,
    getSockets: () => sockets,
    flushWaitUntil: async (): Promise<void> => {
      while (waitPromises.length > 0) {
        const batch = waitPromises.splice(0, waitPromises.length);
        await Promise.all(batch);
      }
    },
    waitForBlockConcurrency: async (): Promise<void> => {
      while (concurrencyTail !== null) {
        const current = concurrencyTail;
        await current;
      }
    },
    close: (): void => {
      openMockDoStates.delete(inspectable);
      sql.close();
    }
  };
  openMockDoStates.add(inspectable);
  return inspectable;
}

export interface InspectableExecutionContext extends ExecutionContext {
  readonly flushWaitUntil: () => Promise<void>;
}

export function createMockExecutionContext(): InspectableExecutionContext {
  const waitPromises: Promise<unknown>[] = [];
  return {
    waitUntil: (p: Promise<unknown>): void => {
      waitPromises.push(Promise.resolve(p).catch(() => {}));
    },
    passThroughOnException: (): void => {},
    props: {},
    flushWaitUntil: async (): Promise<void> => {
      while (waitPromises.length > 0) {
        const batch = waitPromises.splice(0, waitPromises.length);
        await Promise.all(batch);
      }
    }
  } as unknown as InspectableExecutionContext;
}

export interface MockEdgeCacheHandle {
  readonly entries: Map<
    string,
    {
      readonly body: string;
      readonly headers: Record<string, string>;
      readonly status: number;
      readonly expiresAt: number;
    }
  >;
  readonly restore: () => void;
}

export function installMockCloudflareEdgeCache(
  getNowMs: () => number = () => Date.now()
): MockEdgeCacheHandle {
  const prevCaches = (globalThis as { caches?: unknown }).caches;
  const entries = new Map<
    string,
    {
      readonly body: string;
      readonly headers: Record<string, string>;
      readonly status: number;
      readonly expiresAt: number;
    }
  >();

  const toKey = (req: RequestInfo | URL): string =>
    typeof req === "string" ? req : req instanceof URL ? req.toString() : req.url;

  const mockDefaultCache = {
    match: async (req: RequestInfo | URL): Promise<Response | undefined> => {
      const key = toKey(req);
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (getNowMs() >= hit.expiresAt) {
        entries.delete(key);
        return undefined;
      }
      return new Response(hit.body, {
        status: hit.status,
        headers: hit.headers
      });
    },
    put: async (req: RequestInfo | URL, res: Response): Promise<void> => {
      const key = toKey(req);
      const cc = res.headers.get("Cache-Control") ?? "";
      const maxAgeMatch = /max-age=(\d+)/i.exec(cc);
      const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 60_000;
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k] = v;
      });
      entries.set(key, {
        body: await res.clone().text(),
        headers,
        status: res.status,
        expiresAt: getNowMs() + ttlMs
      });
    },
    delete: async (req: RequestInfo | URL): Promise<boolean> => {
      return entries.delete(toKey(req));
    }
  };

  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: { default: mockDefaultCache }
  });

  return {
    entries,
    restore: (): void => {
      if (prevCaches === undefined) {
        delete (globalThis as { caches?: unknown }).caches;
      } else {
        Object.defineProperty(globalThis, "caches", {
          configurable: true,
          value: prevCaches
        });
      }
    }
  };
}

export async function createStatefulWorkerEnv(options?: {
  readonly crewInviteCode?: string;
  readonly aeroDataBoxApiKey?: string;
  readonly appEnv?: string;
  readonly adminJwtSecret?: string;
  readonly portalJwtSecret?: string;
  readonly ssoEncryptionKey?: string;
  readonly postmarkServerToken?: string;
}): Promise<{
  readonly env: WorkerEnv;
  readonly getAdminInspect: () => InspectableDoState | null;
  readonly stats: {
    policyMapFetches: number;
    adminDoRequests: number;
    adminDoWrites: number;
    spaceDoRequests: number;
    apiSettingsReads: number;
    hubLiveBoardReads: number;
  };
  readonly hubsByName: Map<string, StationHubDO>;
  readonly roomsByName: Map<string, { do: CrewRoomDO; inspect: InspectableDoState }>;
  readonly spacesByName: Map<string, { do: CrewSpaceDO; inspect: InspectableDoState }>;
  readonly close: () => void;
}> {
  const passwordHash = await hashAdminPasswordPbkdf2(
    "StrongLastPass!2026",
    new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
    15_000
  );

  const stats = {
    policyMapFetches: 0,
    adminDoRequests: 0,
    adminDoWrites: 0,
    spaceDoRequests: 0,
    apiSettingsReads: 0,
    hubLiveBoardReads: 0
  };
  const hubsByName = new Map<string, StationHubDO>();
  const hubInspectsByName = new Map<string, InspectableDoState>();
  const roomsByName = new Map<string, { do: CrewRoomDO; inspect: InspectableDoState }>();
  const spacesByName = new Map<string, { do: CrewSpaceDO; inspect: InspectableDoState }>();
  let adminDoInstance: GlobalAdminDO | null = null;
  let adminInspect: InspectableDoState | null = null;
  const envHolder: { current: WorkerEnv | null } = { current: null };

  const adminNs = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: () => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (!adminDoInstance || !adminInspect) {
          adminInspect = createMockDoState();
          adminDoInstance = new GlobalAdminDO(adminInspect.state, envHolder.current!);
        }
        await adminInspect.waitForBlockConcurrency();
        const req = input instanceof Request ? input : new Request(input.toString(), init);
        const p = new URL(req.url).pathname;
        stats.adminDoRequests += 1;
        if (p === "/groups/policy-map") {
          stats.policyMapFetches += 1;
        }
        if (p === "/api-settings" && req.method === "GET") {
          stats.apiSettingsReads += 1;
        }
        const writesBefore = adminInspect.sql.writeCount;
        const res = await adminDoInstance.fetch(req);
        stats.adminDoWrites += Math.max(0, adminInspect.sql.writeCount - writesBefore);
        return res;
      }
    })
  } as unknown as DurableObjectNamespace;

  const spacesNs = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString: () => string }) => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const key = id.toString();
        let entry = spacesByName.get(key);
        if (!entry) {
          const inspect = createMockDoState();
          entry = { do: new CrewSpaceDO(inspect.state, envHolder.current!), inspect };
          spacesByName.set(key, entry);
        }
        await entry.inspect.waitForBlockConcurrency();
        const req = input instanceof Request ? input : new Request(input.toString(), init);
        stats.spaceDoRequests += 1;
        return entry.do.fetch(req);
      }
    })
  } as unknown as DurableObjectNamespace;

  const hubNs = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString: () => string }) => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const key = id.toString();
        let hub = hubsByName.get(key);
        let hubInspect = hubInspectsByName.get(key);
        if (!hub || !hubInspect) {
          hubInspect = createMockDoState();
          hub = new StationHubDO(hubInspect.state, envHolder.current!);
          hubsByName.set(key, hub);
          hubInspectsByName.set(key, hubInspect);
        }
        await hubInspect.waitForBlockConcurrency();
        const req = input instanceof Request ? input : new Request(input.toString(), init);
        if (new URL(req.url).pathname === "/live-board") {
          stats.hubLiveBoardReads += 1;
        }
        return hub.fetch(req);
      }
    })
  } as unknown as DurableObjectNamespace;

  const roomNs = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString: () => string }) => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const key = id.toString();
        let entry = roomsByName.get(key);
        if (!entry) {
          const inspect = createMockDoState();
          entry = { do: new CrewRoomDO(inspect.state, envHolder.current!), inspect };
          roomsByName.set(key, entry);
        }
        await entry.inspect.waitForBlockConcurrency();
        const req = input instanceof Request ? input : new Request(input.toString(), init);
        return entry.do.fetch(req);
      }
    })
  } as unknown as DurableObjectNamespace;

  const env: WorkerEnv = {
    CREW_ROOMS: roomNs,
    STATION_HUBS: hubNs,
    GLOBAL_ADMIN: adminNs,
    CREW_SPACES: spacesNs,
    APP_ENV: options?.appEnv ?? "production",
    JWT_SECRET: TEST_JWT_SECRET,
    ADMIN_JWT_SECRET: options?.adminJwtSecret ?? TEST_ADMIN_JWT_SECRET,
    PORTAL_JWT_SECRET: options?.portalJwtSecret ?? TEST_PORTAL_JWT_SECRET,
    SSO_ENCRYPTION_KEY: options?.ssoEncryptionKey ?? TEST_SSO_ENCRYPTION_KEY,
    ...(options?.postmarkServerToken ? { POSTMARK_SERVER_TOKEN: options.postmarkServerToken } : {}),
    CREW_INVITE_CODE: options?.crewInviteCode ?? TEST_CREW_CODE,
    ADMIN_EMAILS: `${TEST_OWNER_EMAIL},${TEST_OWNER_BACKUP_EMAIL}`,
    ADMIN_PASSWORD_HASH: passwordHash,
    ADMIN_TOTP_SECRET: TEST_TOTP_BASE32,
    ...(options?.aeroDataBoxApiKey ? { AERODATABOX_API_KEY: options.aeroDataBoxApiKey } : {})
  };
  envHolder.current = env;

  return {
    env,
    getAdminInspect: () => adminInspect,
    stats,
    hubsByName,
    roomsByName,
    spacesByName,
    close: (): void => {
      adminInspect?.close();
      for (const insp of hubInspectsByName.values()) insp.close();
      for (const r of roomsByName.values()) r.inspect.close();
      for (const s of spacesByName.values()) s.inspect.close();
    }
  };
}
