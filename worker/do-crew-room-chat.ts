import { evaluateUnifiedTenantPolicy } from "./auth";
import { getCachedGroupPolicyMap } from "./crew-groups";
import type { CompactPolicyMapDto } from "./types";
import {
  upsertCrewContributors,
  type StoredAircraftState
} from "./do-crew-room-helpers";
import {
  checkRoomMessageRateLimit,
  sanitizeWorkerQuickPingPayload,
  type WorkerQuickPingColor
} from "./do-crew-room-sanitizers";
import {
  buildWebSocketUpgradeResponse,
  teardownRevokedSfuSession,
  type HubChatMessageMeta,
  type SocketAttachment
} from "./do-crew-room-ws";
import {
  CHAT_RETENTION_MS,
  MAX_ROOM_STORED_MESSAGES,
  type WorkerEnv
} from "./types";

export interface ChatRow extends Record<string, SqlStorageValue> {
  id: string;
  sender: string;
  device_id: string;
  text: string;
  ts: number;
}

export interface PingRow extends Record<string, SqlStorageValue> {
  id: string;
  color: string;
}

export interface RoomChatMessageDto {
  readonly id: string;
  readonly sender: string;
  readonly deviceId: string;
  readonly text: string;
  readonly ts: number;
  readonly kind?: "quick_ping";
  readonly color?: WorkerQuickPingColor;
}

export function initCrewRoomSqlTables(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      val TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      sender TEXT NOT NULL,
      device_id TEXT NOT NULL,
      text TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts);
    CREATE TABLE IF NOT EXISTS message_pings (
      id TEXT PRIMARY KEY,
      color TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_message_pings_ts ON message_pings(ts);
  `);
}

export function pruneExpiredRoomChatMessages(
  sql: SqlStorage,
  nowMs = Date.now()
): void {
  const cutoff = nowMs - CHAT_RETENTION_MS;
  sql.exec("DELETE FROM messages WHERE ts < ?", cutoff);
  sql.exec("DELETE FROM message_pings WHERE ts < ?", cutoff);
}

export function readRecentRoomMessages(
  sql: SqlStorage,
  nowMs = Date.now()
): RoomChatMessageDto[] {
  pruneExpiredRoomChatMessages(sql, nowMs);
  const rows = sql
    .exec<ChatRow>(
      "SELECT id, sender, device_id, text, ts FROM messages ORDER BY ts DESC LIMIT 120"
    )
    .toArray()
    .reverse();
  const pingRows = sql
    .exec<PingRow>("SELECT id, color FROM message_pings")
    .toArray();
  const pingMap = new Map<string, WorkerQuickPingColor>();
  for (const p of pingRows) {
    if (
      p.color === "neutral" ||
      p.color === "green" ||
      p.color === "amber" ||
      p.color === "red"
    ) {
      pingMap.set(p.id, p.color);
    }
  }
  return rows.map((r) => {
    const color = pingMap.get(r.id);
    return {
      id: r.id,
      sender: r.sender,
      deviceId: r.device_id,
      text: r.text,
      ts: r.ts,
      ...(color ? { kind: "quick_ping" as const, color } : {})
    };
  });
}

export type PersistIncomingChatOutcome =
  | { readonly status: "error"; readonly code: string }
  | { readonly status: "ignored" }
  | {
      readonly status: "persisted";
      readonly chatMsg: RoomChatMessageDto;
      readonly nowMs: number;
    };

export function persistIncomingRoomChatMessage(params: {
  readonly sql: SqlStorage;
  readonly msgRateBuckets: Map<string, number[]>;
  readonly att: SocketAttachment;
  readonly msg: Readonly<Record<string, unknown>>;
  readonly nowMs?: number;
}): PersistIncomingChatOutcome {
  const now = params.nowMs ?? Date.now();
  const { sql, msgRateBuckets, att, msg } = params;
  const actorRateKey = `${att.groupId}:${att.deviceId || att.clientId}`;
  if (!checkRoomMessageRateLimit(msgRateBuckets, actorRateKey, now)) {
    return { status: "error", code: "RATE_LIMITED" };
  }

  const isQuickPing = msg.type === "quick_ping" || msg.kind === "quick_ping";
  let cleanText = "";
  let pingColor: WorkerQuickPingColor | null = null;
  if (isQuickPing) {
    const validated = sanitizeWorkerQuickPingPayload(msg);
    if (!validated.ok) {
      return { status: "error", code: validated.code };
    }
    cleanText = validated.text;
    pingColor = validated.color;
  } else {
    cleanText = String(msg.text ?? "").trim().toUpperCase().slice(0, 800);
    if (!cleanText) {
      return { status: "ignored" };
    }
  }

  const id = `msg_${now}_${crypto.randomUUID().slice(0, 6)}`;
  pruneExpiredRoomChatMessages(sql, now);
  sql.exec(
    "INSERT INTO messages (id, sender, device_id, text, ts) VALUES (?, ?, ?, ?, ?)",
    id,
    att.name,
    att.deviceId,
    cleanText,
    now
  );
  if (pingColor) {
    sql.exec(
      "INSERT OR REPLACE INTO message_pings (id, color, ts) VALUES (?, ?, ?)",
      id,
      pingColor,
      now
    );
  }
  sql.exec(
    "DELETE FROM messages WHERE id NOT IN (SELECT id FROM messages ORDER BY ts DESC LIMIT ?)",
    MAX_ROOM_STORED_MESSAGES
  );
  sql.exec(
    "DELETE FROM message_pings WHERE id NOT IN (SELECT id FROM messages)"
  );

  return {
    status: "persisted",
    nowMs: now,
    chatMsg: {
      id,
      sender: att.name,
      deviceId: att.deviceId,
      text: cleanText,
      ts: now,
      ...(pingColor ? { kind: "quick_ping" as const, color: pingColor } : {})
    }
  };
}

export async function handleCrewRoomChatFrame(params: {
  readonly ws: WebSocket;
  readonly sql: SqlStorage;
  readonly msgRateBuckets: Map<string, number[]>;
  readonly att: SocketAttachment;
  readonly msg: Readonly<Record<string, unknown>>;
  readonly broadcastJson: (payload: unknown) => void;
  readonly notifyStationHub: (
    groupId: string,
    roomId: string,
    station: string,
    msgMeta: HubChatMessageMeta
  ) => Promise<void>;
  readonly getAcStateOrNull: () => StoredAircraftState | null;
  readonly setAcState: (state: StoredAircraftState) => void;
  readonly syncLiveBoard: (
    groupId: string,
    station: string,
    acState: StoredAircraftState,
    nowMs: number
  ) => Promise<void>;
}): Promise<void> {
  const outcome = persistIncomingRoomChatMessage({
    sql: params.sql,
    msgRateBuckets: params.msgRateBuckets,
    att: params.att,
    msg: params.msg
  });
  if (outcome.status === "error") {
    try {
      params.ws.send(JSON.stringify({ type: "error", code: outcome.code }));
    } catch {
      // Ignore closed socket
    }
    return;
  }
  if (outcome.status === "ignored") return;

  const { att } = params;
  const { chatMsg, nowMs } = outcome;
  params.broadcastJson({ type: "chat", message: chatMsg });
  await params.notifyStationHub(att.groupId, att.roomId, att.station, {
    lastMsgTs: nowMs,
    lastMsgId: chatMsg.id,
    lastSenderDeviceId: att.deviceId,
    lastSenderName: att.name
  });

  // Aircraft room chat is a real mechanic action that refreshes 6h LIVE BOARD freshness
  if (att.roomId.startsWith("ac:")) {
    const curAc = params.getAcStateOrNull();
    if (curAc && curAc.tail && !curAc.closed) {
      const bumpedAc: StoredAircraftState = {
        ...curAc,
        lastActionAt: nowMs,
        updatedAt: nowMs,
        crewContributors: upsertCrewContributors(
          curAc.crewContributors,
          att.deviceId,
          att.name,
          nowMs
        )
      };
      params.setAcState(bumpedAc);
      await params.syncLiveBoard(att.groupId, att.station, bumpedAc, nowMs);
    }
  }
}

export function broadcastRoomSocketsJson(
  sockets: readonly WebSocket[],
  payload: unknown,
  excludeWs?: WebSocket
): void {
  const encoded = JSON.stringify(payload);
  for (const ws of sockets) {
    if (ws === excludeWs) continue;
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att?.superseded) continue;
    try {
      ws.send(encoded);
    } catch {
      // Ignore closed socket send errors
    }
  }
}

export function supersedePriorDeviceSockets(
  sockets: readonly WebSocket[],
  deviceId: string,
  inView: boolean,
  clientId: string
): void {
  for (const existing of sockets) {
    const prev = existing.deserializeAttachment() as SocketAttachment | null;
    if (
      prev &&
      prev.deviceId === deviceId &&
      prev.inView === inView &&
      prev.clientId !== clientId
    ) {
      prev.superseded = true;
      existing.serializeAttachment(prev);
      try {
        existing.close(4000, "superseded");
      } catch {
        // Ignore already-closing socket
      }
    }
  }
}

export function rejectRoomAtCapacityUpgrade(ctx: DurableObjectState): Response {
  const capPair = new WebSocketPair();
  const capClientWs = capPair[0];
  const capServerWs = capPair[1];
  ctx.acceptWebSocket(capServerWs);
  try {
    capServerWs.close(4429, "room_at_capacity");
  } catch {
    // Ignore close race
  }
  return buildWebSocketUpgradeResponse(capClientWs);
}

export async function ejectRevokedRoomSockets(params: {
  readonly sockets: readonly WebSocket[];
  readonly env: WorkerEnv;
  readonly waitUntil: (promise: Promise<unknown>) => void;
  readonly nowMs?: number;
}): Promise<{
  readonly ejectedAny: boolean;
  readonly lastGroup: string;
  readonly lastRoom: string;
  readonly lastStation: string;
}> {
  const nowMs = params.nowMs ?? Date.now();
  if (params.sockets.length === 0) {
    return { ejectedAny: false, lastGroup: "", lastRoom: "", lastStation: "" };
  }

  let lazyPolicyMap: CompactPolicyMapDto | null = null;
  const loadGroupPolicyMap = async (): Promise<CompactPolicyMapDto> => {
    if (!lazyPolicyMap) {
      lazyPolicyMap = await getCachedGroupPolicyMap(params.env, nowMs);
    }
    return lazyPolicyMap;
  };
  let ejectedAny = false;
  let lastGroup = "";
  let lastRoom = "";
  let lastStation = "";

  for (const ws of params.sockets) {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || att.superseded) continue;
    const check = await evaluateUnifiedTenantPolicy(
      params.env,
      loadGroupPolicyMap,
      att.groupId,
      att.tokenVersion,
      nowMs
    );
    if (!check.ok && check.status === 503) {
      continue;
    }
    if (!check.ok) {
      const revokedSfuSessionId = att.sfuSessionId;
      att.superseded = true;
      att.voiceJoined = false;
      att.talking = false;
      att.hotMic = false;
      att.sfuSessionId = "";
      att.audioTrackName = "";
      ws.serializeAttachment(att);
      lastGroup = att.groupId;
      lastRoom = att.roomId;
      lastStation = att.station;
      ejectedAny = true;
      if (revokedSfuSessionId) {
        params.waitUntil(
          teardownRevokedSfuSession(params.env, revokedSfuSessionId)
        );
      }
      try {
        ws.close(4403, check.code.toLowerCase());
      } catch {
        // Ignore already-closing socket
      }
    }
  }

  return { ejectedAny, lastGroup, lastRoom, lastStation };
}
