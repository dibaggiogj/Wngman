import { hashAdminPasswordPbkdf2 } from "./auth";
import { GlobalAdminDO } from "./do-admin";
import { CrewRoomDO } from "./do-crew-room";
import { StationHubDO } from "./do-station-hub";
import type { WorkerEnv } from "./types";

export const TEST_JWT_SECRET = "wngman_unit_test_hmac_secret_key_2026_v2";
export const TEST_TOTP_BASE32 = "JBSWY3DPEHPK3PXP";
export const TEST_CREW_CODE = "RAMP-CREW-737";

type RowObj = Record<string, SqlStorageValue>;

class InMemorySqlStorage {
  private readonly kv = new Map<string, string>();
  private readonly meta = new Map<string, string>();
  private readonly groups = new Map<string, RowObj>();
  private readonly devices = new Map<string, RowObj>();
  private readonly roomSummary = new Map<string, RowObj>();
  private readonly aircraftBoard = new Map<string, RowObj>();
  private readonly messages = new Map<string, RowObj>();
  private readonly messagePings = new Map<string, RowObj>();
  private readonly feedback = new Map<string, RowObj>();
  private readonly costs = new Map<string, RowObj>();

  public exec<T extends Record<string, SqlStorageValue>>(
    queryRaw: string,
    ...bindings: SqlStorageValue[]
  ): { toArray: () => T[] } {
    const q = queryRaw.replace(/\s+/g, " ").trim();
    const out = this.runQuery(q, bindings) as T[];
    return { toArray: () => out };
  }

  private runQuery(q: string, b: SqlStorageValue[]): RowObj[] {
    if (q.startsWith("CREATE TABLE")) return [];

    // kv_store & meta
    if (q.startsWith("SELECT val FROM kv_store WHERE key = ?")) {
      const val = this.kv.get(String(b[0]));
      return val !== undefined ? [{ val }] : [];
    }
    if (q.startsWith("INSERT OR REPLACE INTO kv_store")) {
      this.kv.set(String(b[0]), String(b[1]));
      return [];
    }
    if (q.startsWith("SELECT val FROM meta WHERE key = ?")) {
      const val = this.meta.get(String(b[0]));
      return val !== undefined ? [{ val }] : [];
    }
    if (q.startsWith("INSERT OR REPLACE INTO meta")) {
      this.meta.set(String(b[0]), String(b[1]));
      return [];
    }
    if (q.startsWith("DELETE FROM meta WHERE key = 'ac_state'")) {
      this.meta.delete("ac_state");
      return [];
    }

    // crew_groups
    if (q.startsWith("SELECT * FROM crew_groups WHERE is_default = 1")) {
      for (const r of this.groups.values()) {
        if (r.is_default === 1) return [{ ...r }];
      }
      return [];
    }
    if (q.startsWith("SELECT * FROM crew_groups ORDER BY created_at ASC LIMIT 1")) {
      const sorted = Array.from(this.groups.values()).sort(
        (x, y) => Number(x.created_at) - Number(y.created_at)
      );
      return sorted[0] ? [{ ...sorted[0] }] : [];
    }
    if (q.startsWith("SELECT * FROM crew_groups ORDER BY is_default DESC")) {
      return Array.from(this.groups.values())
        .sort(
          (x, y) =>
            Number(y.is_default) - Number(x.is_default) ||
            Number(x.created_at) - Number(y.created_at)
        )
        .map((r) => ({ ...r }));
    }
    if (q.startsWith("SELECT * FROM crew_groups WHERE group_id = ?")) {
      const r = this.groups.get(String(b[0]));
      return r ? [{ ...r }] : [];
    }
    if (q === "SELECT * FROM crew_groups") {
      return Array.from(this.groups.values()).map((r) => ({ ...r }));
    }
    if (q.startsWith("SELECT COUNT(*) as c FROM crew_groups WHERE group_id = ?")) {
      return [{ c: this.groups.has(String(b[0])) ? 1 : 0 }];
    }
    if (
      q.startsWith(
        "SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_norm = ? AND group_id != ?"
      )
    ) {
      const norm = String(b[0]);
      const excludeId = String(b[1]);
      let c = 0;
      for (const r of this.groups.values()) {
        if (r.backup_code_norm === norm && r.group_id !== excludeId) c += 1;
      }
      return [{ c }];
    }
    if (q.startsWith("SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_norm = ?")) {
      const norm = String(b[0]);
      let c = 0;
      for (const r of this.groups.values()) {
        if (r.backup_code_norm === norm) c += 1;
      }
      return [{ c }];
    }
    if (q.startsWith("INSERT INTO crew_groups")) {
      const isDefault = q.includes("VALUES (?, 1,") ? 1 : 0;
      if (isDefault === 1) {
        const row: RowObj = {
          group_id: b[0]!,
          is_default: 1,
          label: "DEFAULT GROUP",
          notes: "",
          contacts_json: "[]",
          active_version: b[1]!,
          grace_version: null,
          grace_expires_at: null,
          grace_days: 7,
          rotated_at: b[2]!,
          backup_code: b[3]!,
          backup_code_norm: b[4]!,
          headcount_limit: 0,
          block_over_limit: 0,
          status: "ACTIVE",
          created_at: b[5]!,
          updated_at: b[6]!
        };
        this.groups.set(String(row.group_id), row);
      } else {
        const row: RowObj = {
          group_id: b[0]!,
          is_default: 0,
          label: b[1]!,
          notes: b[2]!,
          contacts_json: b[3]!,
          active_version: 1,
          grace_version: null,
          grace_expires_at: null,
          grace_days: b[4]!,
          rotated_at: b[5]!,
          backup_code: b[6]!,
          backup_code_norm: b[7]!,
          headcount_limit: b[8]!,
          block_over_limit: b[9]!,
          status: "ACTIVE",
          created_at: b[10]!,
          updated_at: b[11]!
        };
        this.groups.set(String(row.group_id), row);
      }
      return [];
    }
    if (q.startsWith("UPDATE crew_groups SET is_default = 1 WHERE group_id = ?")) {
      const r = this.groups.get(String(b[0]));
      if (r) r.is_default = 1;
      return [];
    }
    if (q.startsWith("UPDATE crew_groups SET label = ?")) {
      const r = this.groups.get(String(b[10]));
      if (r) {
        r.label = b[0]!;
        r.notes = b[1]!;
        r.contacts_json = b[2]!;
        r.grace_days = b[3]!;
        r.backup_code = b[4]!;
        r.backup_code_norm = b[5]!;
        r.headcount_limit = b[6]!;
        r.block_over_limit = b[7]!;
        r.status = b[8]!;
        r.updated_at = b[9]!;
      }
      return [];
    }
    if (q.startsWith("UPDATE crew_groups SET active_version = ?")) {
      const r = this.groups.get(String(b[8]));
      if (r) {
        r.active_version = b[0]!;
        r.grace_version = b[1] ?? null;
        r.grace_expires_at = b[2] ?? null;
        r.grace_days = b[3]!;
        r.rotated_at = b[4]!;
        r.backup_code = b[5]!;
        r.backup_code_norm = b[6]!;
        r.updated_at = b[7]!;
      }
      return [];
    }
    if (q.startsWith("UPDATE crew_groups SET grace_version = NULL")) {
      const r = this.groups.get(String(b[1]));
      if (r) {
        r.grace_version = null;
        r.grace_expires_at = null;
        r.updated_at = b[0]!;
      }
      return [];
    }

    // crew_group_devices
    if (q.startsWith("DELETE FROM crew_group_devices WHERE last_seen_at < ?")) {
      const cutoff = Number(b[0]);
      for (const [k, r] of this.devices.entries()) {
        if (Number(r.last_seen_at) < cutoff) this.devices.delete(k);
      }
      return [];
    }
    if (q.startsWith("SELECT group_id, COUNT(*) as c FROM crew_group_devices GROUP BY group_id")) {
      const counts = new Map<string, number>();
      for (const r of this.devices.values()) {
        const gid = String(r.group_id);
        counts.set(gid, (counts.get(gid) ?? 0) + 1);
      }
      return Array.from(counts.entries()).map(([group_id, c]) => ({ group_id, c }));
    }
    if (
      q.startsWith(
        "SELECT COUNT(*) as c FROM crew_group_devices WHERE group_id = ? AND device_id = ?"
      )
    ) {
      const key = `${String(b[0])}:${String(b[1])}`;
      return [{ c: this.devices.has(key) ? 1 : 0 }];
    }
    if (q.startsWith("SELECT COUNT(*) as c FROM crew_group_devices WHERE group_id = ?")) {
      const gid = String(b[0]);
      let c = 0;
      for (const r of this.devices.values()) {
        if (r.group_id === gid) c += 1;
      }
      return [{ c }];
    }
    if (q.startsWith("INSERT OR REPLACE INTO crew_group_devices")) {
      const gid = String(b[0]);
      const did = String(b[1]);
      this.devices.set(`${gid}:${did}`, {
        group_id: gid,
        device_id: did,
        last_seen_at: b[2]!
      });
      return [];
    }

    // room_summary (StationHubDO)
    if (q.startsWith("DELETE FROM room_summary WHERE room_id LIKE")) {
      const prefix = q.includes("'ac:%'") ? "ac:" : "lobby:";
      const cutoff = Number(b[0]);
      for (const [k, r] of this.roomSummary.entries()) {
        if (
          k.startsWith(prefix) &&
          Number(r.crew_count) <= 0 &&
          Number(r.voice_count) <= 0 &&
          Number(r.updated_at) < cutoff
        ) {
          this.roomSummary.delete(k);
        }
      }
      return [];
    }
    if (q.startsWith("SELECT * FROM room_summary WHERE room_id = ?")) {
      const r = this.roomSummary.get(String(b[0]));
      return r ? [{ ...r }] : [];
    }
    if (q.startsWith("SELECT room_id FROM room_summary WHERE room_id LIKE 'lobby:%'")) {
      return Array.from(this.roomSummary.values())
        .filter((r) => String(r.room_id).startsWith("lobby:"))
        .map((r) => ({ room_id: r.room_id! }));
    }
    if (q === "SELECT * FROM room_summary") {
      return Array.from(this.roomSummary.values()).map((r) => ({ ...r }));
    }
    if (q.startsWith("INSERT OR REPLACE INTO room_summary")) {
      const row: RowObj = {
        room_id: b[0]!,
        lobby_name: b[1]!,
        is_custom_lobby: b[2]!,
        last_msg_ts: b[3]!,
        last_msg_id: b[4]!,
        last_sender_device: b[5]!,
        last_sender_name: b[6]!,
        voice_count: b[7]!,
        crew_count: b[8]!,
        hot_mic_count: b[9]!,
        updated_at: b[10]!
      };
      this.roomSummary.set(String(row.room_id), row);
      return [];
    }
    if (q.startsWith("INSERT INTO room_summary")) {
      const row: RowObj = {
        room_id: b[0]!,
        lobby_name: b[1]!,
        is_custom_lobby: 1,
        last_msg_ts: 0,
        last_msg_id: "",
        last_sender_device: "",
        last_sender_name: "",
        voice_count: 0,
        crew_count: 0,
        hot_mic_count: 0,
        updated_at: b[2]!
      };
      this.roomSummary.set(String(row.room_id), row);
      return [];
    }
    if (q.startsWith("UPDATE room_summary SET updated_at = ? WHERE room_id = ?")) {
      const r = this.roomSummary.get(String(b[1]));
      if (r) r.updated_at = b[0]!;
      return [];
    }

    // aircraft_board (StationHubDO LIVE BOARD)
    if (q.startsWith("DELETE FROM aircraft_board WHERE last_action_at < ?")) {
      const cutoff = Number(b[0]);
      for (const [k, r] of this.aircraftBoard.entries()) {
        if (Number(r.last_action_at) < cutoff) {
          this.aircraftBoard.delete(k);
        }
      }
      return [];
    }
    if (q.startsWith("DELETE FROM aircraft_board WHERE tail = ?")) {
      this.aircraftBoard.delete(String(b[0]));
      return [];
    }
    if (q.startsWith("SELECT * FROM aircraft_board WHERE tail = ?")) {
      const r = this.aircraftBoard.get(String(b[0]));
      return r ? [{ ...r }] : [];
    }
    if (q === "SELECT * FROM aircraft_board") {
      return Array.from(this.aircraftBoard.values()).map((r) => ({ ...r }));
    }
    if (q.startsWith("INSERT OR REPLACE INTO aircraft_board")) {
      const row: RowObj = {
        tail: b[0]!,
        turn_id: b[1]!,
        station_icao: b[2]!,
        fleet: b[3]!,
        area: b[4]!,
        board_status: b[5]!,
        status_reason: b[6]!,
        status_updated_by: b[7]!,
        status_updated_at: b[8]!,
        flight: b[9]!,
        gate: b[10]!,
        ron: b[11]!,
        eta: b[12]!,
        crew_names_json: b[13]!,
        crew_count: b[14]!,
        last_action_at: b[15]!
      };
      this.aircraftBoard.set(String(row.tail), row);
      return [];
    }

    // messages (CrewRoomDO)
    if (q.startsWith("DELETE FROM messages WHERE ts < ?")) {
      const cutoff = Number(b[0]);
      for (const [k, r] of this.messages.entries()) {
        if (Number(r.ts) < cutoff) this.messages.delete(k);
      }
      return [];
    }
    if (q.startsWith("SELECT id, sender, device_id, text, ts FROM messages")) {
      return Array.from(this.messages.values())
        .sort((x, y) => Number(x.ts) - Number(y.ts))
        .slice(0, 120)
        .map((r) => ({ ...r }));
    }
    if (q.startsWith("INSERT INTO messages")) {
      this.messages.set(String(b[0]), {
        id: b[0]!,
        sender: b[1]!,
        device_id: b[2]!,
        text: b[3]!,
        ts: b[4]!
      });
      return [];
    }
    if (q.startsWith("DELETE FROM message_pings WHERE ts < ?")) {
      const cutoff = Number(b[0]);
      for (const [k, r] of this.messagePings.entries()) {
        if (Number(r.ts) < cutoff) this.messagePings.delete(k);
      }
      return [];
    }
    if (q.startsWith("SELECT id, color FROM message_pings")) {
      return Array.from(this.messagePings.values()).map((r) => ({ ...r }));
    }
    if (q.startsWith("INSERT OR REPLACE INTO message_pings")) {
      this.messagePings.set(String(b[0]), { id: b[0]!, color: b[1]!, ts: b[2]! });
      return [];
    }

    // feedback_items & cost_entries
    if (q.startsWith("INSERT INTO feedback_items")) {
      this.feedback.set(String(b[0]), {
        id: b[0]!,
        category: b[1]!,
        status: b[2]!,
        payload_json: b[3]!,
        created_at: b[4]!,
        updated_at: b[5]!
      });
      return [];
    }
    if (q.startsWith("SELECT COUNT(*) as c FROM feedback_items WHERE status = 'OPEN'")) {
      let c = 0;
      for (const r of this.feedback.values()) if (r.status === "OPEN") c += 1;
      return [{ c }];
    }
    if (q.startsWith("SELECT COUNT(*) as c FROM cost_entries WHERE status = 'UNSUBMITTED'")) {
      let c = 0;
      for (const r of this.costs.values()) if (r.status === "UNSUBMITTED") c += 1;
      return [{ c }];
    }

    return [];
  }
}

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
  readonly getAlarm: () => number | null;
  readonly getSockets: () => MockHibernatingSocket[];
}

export function createMockDoState(): InspectableDoState {
  const sql = new InMemorySqlStorage();
  let scheduledAlarm: number | null = null;
  const sockets: MockHibernatingSocket[] = [];

  const state = {
    storage: {
      sql,
      setAlarm: async (ts: number | Date): Promise<void> => {
        scheduledAlarm = typeof ts === "number" ? ts : ts.getTime();
      },
      getAlarm: async (): Promise<number | null> => scheduledAlarm
    },
    acceptWebSocket: (ws: unknown): void => {
      sockets.push(ws as MockHibernatingSocket);
    },
    getWebSockets: (): WebSocket[] =>
      sockets.filter((s) => s.closedCode === null) as unknown as WebSocket[],
    setWebSocketAutoResponse: (): void => {},
    waitUntil: (_p: Promise<unknown>): void => {}
  } as unknown as DurableObjectState;

  return {
    state,
    getAlarm: () => scheduledAlarm,
    getSockets: () => sockets
  };
}

export function createMockExecutionContext(): ExecutionContext {
  return {
    waitUntil: (_p: Promise<unknown>): void => {},
    passThroughOnException: (): void => {},
    props: {}
  } as unknown as ExecutionContext;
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
    typeof req === "string"
      ? req
      : req instanceof URL
        ? req.toString()
        : req.url;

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
}): Promise<{
  readonly env: WorkerEnv;
  readonly stats: {
    policyMapFetches: number;
    adminDoRequests: number;
    apiSettingsReads: number;
    hubLiveBoardReads: number;
  };
  readonly hubsByName: Map<string, StationHubDO>;
  readonly roomsByName: Map<string, { do: CrewRoomDO; inspect: InspectableDoState }>;
}> {
  const passwordHash = await hashAdminPasswordPbkdf2(
    "StrongLastPass!2026",
    new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
    15_000
  );

  const stats = {
    policyMapFetches: 0,
    adminDoRequests: 0,
    apiSettingsReads: 0,
    hubLiveBoardReads: 0
  };
  const hubsByName = new Map<string, StationHubDO>();
  const roomsByName = new Map<
    string,
    { do: CrewRoomDO; inspect: InspectableDoState }
  >();
  let adminDoInstance: GlobalAdminDO | null = null;
  const envHolder: { current: WorkerEnv | null } = { current: null };

  const adminNs = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: () => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (!adminDoInstance) {
          adminDoInstance = new GlobalAdminDO(createMockDoState().state, envHolder.current!);
        }
        const req = input instanceof Request ? input : new Request(input.toString(), init);
        const p = new URL(req.url).pathname;
        stats.adminDoRequests += 1;
        if (p === "/groups/policy-map") {
          stats.policyMapFetches += 1;
        }
        if (p === "/api-settings" && req.method === "GET") {
          stats.apiSettingsReads += 1;
        }
        return adminDoInstance.fetch(req);
      }
    })
  } as unknown as DurableObjectNamespace;

  const hubNs = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString: () => string }) => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const key = id.toString();
        let hub = hubsByName.get(key);
        if (!hub) {
          hub = new StationHubDO(createMockDoState().state, envHolder.current!);
          hubsByName.set(key, hub);
        }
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
        const req = input instanceof Request ? input : new Request(input.toString(), init);
        return entry.do.fetch(req);
      }
    })
  } as unknown as DurableObjectNamespace;

  const env: WorkerEnv = {
    CREW_ROOMS: roomNs,
    STATION_HUBS: hubNs,
    GLOBAL_ADMIN: adminNs,
    APP_ENV: "production",
    JWT_SECRET: TEST_JWT_SECRET,
    CREW_INVITE_CODE: options?.crewInviteCode ?? TEST_CREW_CODE,
    ADMIN_EMAILS: "swamechwn@gmail.com,dibaggiogj@gmail.com",
    ADMIN_PASSWORD_HASH: passwordHash,
    ADMIN_TOTP_SECRET: TEST_TOTP_BASE32,
    ...(options?.aeroDataBoxApiKey
      ? { AERODATABOX_API_KEY: options.aeroDataBoxApiKey }
      : {})
  };
  envHolder.current = env;

  return { env, stats, hubsByName, roomsByName };
}
