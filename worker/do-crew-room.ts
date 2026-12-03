import {
  CHAT_RETENTION_MS,
  STALE_AC_RETENTION_MS,
  errorJson,
  getStationHubStub,
  jsonResponse,
  type WorkerEnv
} from "./types";

interface MetaRow extends Record<string, SqlStorageValue> {
  val: string;
}

interface ChatRow extends Record<string, SqlStorageValue> {
  id: string;
  sender: string;
  device_id: string;
  text: string;
  ts: number;
}

interface SocketAttachment {
  roomId: string;
  station: string;
  clientId: string;
  deviceId: string;
  name: string;
  inView: boolean;
  superseded: boolean;
  voiceJoined: boolean;
  talking: boolean;
  hotMic: boolean;
  sfuSessionId: string;
  audioTrackName: string;
}

interface RosterMemberPayload {
  readonly clientId: string;
  readonly deviceId: string;
  readonly name: string;
  readonly voiceJoined: boolean;
  readonly talking: boolean;
  readonly hotMic: boolean;
  readonly sfuSessionId: string;
  readonly audioTrackName: string;
}

interface StoredAircraftState extends Record<string, unknown> {
  readonly tail?: string;
  readonly stationIcao?: string;
  readonly closed?: boolean;
  readonly closedBy?: string;
  readonly closedAt?: number;
  readonly updatedAt?: number;
}

export class CrewRoomDO implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: WorkerEnv;

  public constructor(ctx: DurableObjectState, env: WorkerEnv) {
    this.ctx = ctx;
    this.env = env;
    try {
      this.ctx.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair("ping", "pong")
      );
    } catch {
      // Fallback handled in webSocketMessage when running in local mocks
    }
    this.ctx.storage.sql.exec(`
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
    `);
  }

  private getMeta<T>(key: string, fallback: T): T {
    const rows = this.ctx.storage.sql
      .exec<MetaRow>("SELECT val FROM meta WHERE key = ?", key)
      .toArray();
    const raw = rows[0]?.val;
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private setMeta(key: string, value: unknown): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO meta (key, val) VALUES (?, ?)",
      key,
      JSON.stringify(value)
    );
  }

  private getActiveRoster(): RosterMemberPayload[] {
    const list: RosterMemberPayload[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att || !att.clientId || att.superseded) continue;
      if (!att.inView && !att.voiceJoined) continue;

      list.push({
        clientId: att.clientId,
        deviceId: att.deviceId || att.clientId,
        name: att.name || "MECH",
        voiceJoined: Boolean(att.voiceJoined),
        talking: Boolean(att.talking && att.voiceJoined),
        hotMic: Boolean(att.hotMic && att.voiceJoined),
        sfuSessionId: att.voiceJoined ? att.sfuSessionId : "",
        audioTrackName: att.voiceJoined ? att.audioTrackName : ""
      });
    }
    return list;
  }

  private countConnectedDevices(): number {
    const devices = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att || att.superseded) continue;
      devices.add(att.deviceId || att.clientId);
    }
    return devices.size;
  }

  private broadcastJson(payload: unknown, excludeWs?: WebSocket): void {
    const encoded = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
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

  private getRecentMessages(nowMs = Date.now()): {
    readonly id: string;
    readonly sender: string;
    readonly deviceId: string;
    readonly text: string;
    readonly ts: number;
  }[] {
    const cutoff = nowMs - CHAT_RETENTION_MS;
    this.ctx.storage.sql.exec("DELETE FROM messages WHERE ts < ?", cutoff);
    const rows = this.ctx.storage.sql
      .exec<ChatRow>(
        "SELECT id, sender, device_id, text, ts FROM messages ORDER BY ts ASC LIMIT 120"
      )
      .toArray();

    return rows.map((r) => ({
      id: r.id,
      sender: r.sender,
      deviceId: r.device_id,
      text: r.text,
      ts: r.ts
    }));
  }

  private async notifyStationHub(
    roomId: string,
    station: string,
    msgMeta?: {
      readonly lastMsgTs: number;
      readonly lastMsgId: string;
      readonly lastSenderDeviceId: string;
      readonly lastSenderName: string;
    }
  ): Promise<void> {
    if (!roomId || !station) return;
    const roster = this.getActiveRoster();
    const voiceCount = roster.filter((r) => r.voiceJoined).length;
    const hotMicCount = roster.filter((r) => r.voiceJoined && r.hotMic).length;
    const crewCount = this.countConnectedDevices();

    const hub = getStationHubStub(this.env, station);
    await hub
      .fetch("https://internal/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId,
          voiceCount,
          crewCount,
          hotMicCount,
          ...(msgMeta ?? {})
        })
      })
      .catch(() => {});
  }

  private mergeAircraftSnapshot(
    current: StoredAircraftState,
    patch: Record<string, unknown>
  ): StoredAircraftState {
    const rawStatus =
      patch.status !== undefined
        ? String(patch.status ?? "")
        : String(current.status ?? "");
    const cleanStatus = rawStatus.toUpperCase().includes("LOOKING UP")
      ? String(current.status ?? "")
      : rawStatus;

    return {
      ...current,
      ...patch,
      status: cleanStatus,
      closed: false,
      updatedAt: Date.now()
    };
  }

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // 1. WebSocket Upgrade for Lobby & Aircraft Rooms
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const roomId = (url.searchParams.get("roomId") ?? "").trim();
      const station = (url.searchParams.get("station") ?? "").trim().toUpperCase();
      const clientId = (url.searchParams.get("clientId") ?? crypto.randomUUID()).slice(0, 48);
      const deviceId = (url.searchParams.get("deviceId") ?? clientId).slice(0, 48);
      const name = (url.searchParams.get("name") ?? "MECH")
        .trim()
        .toUpperCase()
        .slice(0, 32);
      const inView = url.searchParams.get("inView") !== "0";

      for (const existing of this.ctx.getWebSockets()) {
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

      const pair = new WebSocketPair();
      const clientWs = pair[0];
      const serverWs = pair[1];

      this.ctx.acceptWebSocket(serverWs);
      const attachment: SocketAttachment = {
        roomId,
        station,
        clientId,
        deviceId,
        name,
        inView,
        superseded: false,
        voiceJoined: false,
        talking: false,
        hotMic: false,
        sfuSessionId: "",
        audioTrackName: ""
      };
      serverWs.serializeAttachment(attachment);
      this.setMeta("room_meta", { roomId, station });

      const initMsg = {
        type: "init",
        roomId,
        roster: this.getActiveRoster(),
        messages: this.getRecentMessages(),
        aircraft: roomId.startsWith("ac:")
          ? this.getMeta<StoredAircraftState | null>("ac_state", null)
          : null
      };
      serverWs.send(JSON.stringify(initMsg));
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() }, serverWs);
      this.ctx.waitUntil(this.notifyStationHub(roomId, station));
      await this.ctx.storage.setAlarm(Date.now() + STALE_AC_RETENTION_MS);

      return new Response(null, { status: 101, webSocket: clientWs });
    }

    // 2. Shared Aircraft Sync HTTP Endpoints
    if (path === "/join" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        roomId?: string;
        station?: string;
        aircraft?: Record<string, unknown>;
      };
      const cur = this.getMeta<StoredAircraftState>("ac_state", {});
      const next =
        cur.tail && !cur.closed
          ? cur
          : this.mergeAircraftSnapshot({}, body.aircraft ?? {});
      this.setMeta("ac_state", next);
      if (body.roomId && body.station) {
        this.setMeta("room_meta", { roomId: body.roomId, station: body.station });
      }
      await this.ctx.storage.setAlarm(Date.now() + STALE_AC_RETENTION_MS);
      return jsonResponse({
        aircraft: next,
        crewCount: Math.max(1, this.countConnectedDevices())
      });
    }

    if (path === "/sync" && request.method === "GET") {
      const ac = this.getMeta<StoredAircraftState | null>("ac_state", null);
      return jsonResponse({
        aircraft: ac,
        crewCount: Math.max(1, this.countConnectedDevices())
      });
    }

    if (path === "/update" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        deviceId?: string;
        patch?: Record<string, unknown>;
      };
      const cur = this.getMeta<StoredAircraftState>("ac_state", {});
      if (cur.closed) {
        return jsonResponse({ aircraft: cur, closed: true });
      }
      const next = this.mergeAircraftSnapshot(cur, body.patch ?? {});
      this.setMeta("ac_state", next);
      this.broadcastJson({
        type: "ac_update",
        aircraft: next,
        senderDeviceId: String(body.deviceId ?? "")
      });
      await this.ctx.storage.setAlarm(Date.now() + STALE_AC_RETENTION_MS);
      return jsonResponse({ aircraft: next });
    }

    if (path === "/close" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        actorName?: string;
        deviceId?: string;
      };
      const cur = this.getMeta<StoredAircraftState>("ac_state", {});
      const closedState: StoredAircraftState = {
        ...cur,
        closed: true,
        closedBy: String(body.actorName ?? "CREW").toUpperCase().slice(0, 32),
        closedAt: Date.now()
      };
      this.setMeta("ac_state", closedState);
      this.broadcastJson({
        type: "ac_closed",
        closedBy: closedState.closedBy,
        senderDeviceId: String(body.deviceId ?? "")
      });
      await this.ctx.storage.setAlarm(Date.now() + 10 * 60 * 1000);
      return jsonResponse({ ok: true, aircraft: closedState });
    }

    return errorJson("NOT_FOUND", "NOT_FOUND", 404);
  }

  public async webSocketMessage(
    ws: WebSocket,
    rawMessage: string | ArrayBuffer
  ): Promise<void> {
    if (typeof rawMessage !== "string") return;
    if (rawMessage === "ping") {
      ws.send("pong");
      return;
    }

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawMessage) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.type === "ping") {
      ws.send("pong");
      return;
    }

    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || att.superseded) return;

    if (msg.type === "view_state") {
      att.inView = Boolean(msg.inView);
      ws.serializeAttachment(att);
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() });
      await this.notifyStationHub(att.roomId, att.station);
      return;
    }

    if (msg.type === "voice_state") {
      att.voiceJoined = Boolean(msg.voiceJoined);
      att.talking = Boolean(msg.talking && att.voiceJoined);
      att.hotMic = Boolean(msg.hotMic && att.voiceJoined);
      att.sfuSessionId = att.voiceJoined
        ? String(msg.sfuSessionId ?? "").slice(0, 96)
        : "";
      att.audioTrackName = att.voiceJoined
        ? String(msg.audioTrackName ?? "").slice(0, 64)
        : "";
      ws.serializeAttachment(att);
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() });
      await this.notifyStationHub(att.roomId, att.station);
      return;
    }

    if (msg.type === "chat") {
      const cleanText = String(msg.text ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 800);
      if (!cleanText) return;

      const now = Date.now();
      const id = `msg_${now}_${crypto.randomUUID().slice(0, 6)}`;
      this.ctx.storage.sql.exec(
        "DELETE FROM messages WHERE ts < ?",
        now - CHAT_RETENTION_MS
      );
      this.ctx.storage.sql.exec(
        "INSERT INTO messages (id, sender, device_id, text, ts) VALUES (?, ?, ?, ?, ?)",
        id,
        att.name,
        att.deviceId,
        cleanText,
        now
      );

      const chatMsg = {
        id,
        sender: att.name,
        deviceId: att.deviceId,
        text: cleanText,
        ts: now
      };
      this.broadcastJson({ type: "chat", message: chatMsg });
      await this.notifyStationHub(att.roomId, att.station, {
        lastMsgTs: now,
        lastMsgId: id,
        lastSenderDeviceId: att.deviceId,
        lastSenderName: att.name
      });
    }
  }

  public async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    try {
      ws.close(1000, "closed");
    } catch {
      // Already closed
    }
    this.broadcastJson({ type: "roster", roster: this.getActiveRoster() });
    if (att && !att.superseded) {
      await this.notifyStationHub(att.roomId, att.station);
    }
  }

  public async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  public async alarm(): Promise<void> {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      "DELETE FROM messages WHERE ts < ?",
      now - CHAT_RETENTION_MS
    );
    if (this.ctx.getWebSockets().length === 0) {
      const ac = this.getMeta<StoredAircraftState | null>("ac_state", null);
      if (
        ac &&
        (ac.closed || (ac.updatedAt ?? 0) < now - STALE_AC_RETENTION_MS)
      ) {
        this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'ac_state'");
      }
    }
  }
}
