import { handleCrewRoomAircraftHttp } from "./do-crew-room-aircraft-http";
import {
  broadcastRoomSocketsJson,
  ejectRevokedRoomSockets,
  handleCrewRoomChatFrame,
  initCrewRoomSqlTables,
  pruneExpiredRoomChatMessages,
  readRecentRoomMessages,
  rejectRoomAtCapacityUpgrade,
  supersedePriorDeviceSockets,
  type RoomChatMessageDto
} from "./do-crew-room-chat";
import {
  buildLiveBoardRollupFromState,
  upgradeOpenTurnState,
  upsertTurnParticipants,
  type ActiveSocketActor,
  type RoomMetaRecord,
  type StoredAircraftState
} from "./do-crew-room-helpers";
import {
  StationHubNotifyCoalescer,
  WsTicketStore,
  applySocketVoiceStateTransition,
  buildRosterFromSockets,
  buildWebSocketUpgradeResponse,
  checkWsFrameGuard,
  computeOpaqueRoomMemberId,
  countUniqueSocketDevices,
  ensureCrewRoomAlarmScheduled,
  handleIssueWsTicketRequest,
  handleVerifyVoiceTracksRequest,
  resolveCrewRoomWsUpgradeIdentity,
  type HubChatMessageMeta,
  type RosterMemberPayload,
  type SocketAttachment
} from "./do-crew-room-ws";
import { runDoSchemaMigrations, type DoSchemaMigration } from "./do-migrations";
import { runObservedDoFetch, runObservedDoTask } from "./observability";
import {
  CREW_ROOM_POLICY_CHECK_MS,
  MAX_ROOM_SOCKETS,
  STALE_AC_RETENTION_MS,
  errorJson,
  getStationHubStub,
  type WorkerEnv
} from "./types";

interface MetaRow extends Record<string, SqlStorageValue> {
  val: string;
}

const CREW_ROOM_MIGRATIONS: readonly DoSchemaMigration[] = [
  {
    version: 1,
    name: "v1_crew_room_baseline",
    up: (sql: SqlStorage): void => {
      initCrewRoomSqlTables(sql);
    }
  }
];

export class CrewRoomDO implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: WorkerEnv;
  private readonly msgRateBuckets = new Map<string, number[]>();
  private readonly wsFrameBuckets = new Map<string, number[]>();
  private readonly wsTickets = new WsTicketStore();
  private readonly hubNotifier = new StationHubNotifyCoalescer();

  public constructor(ctx: DurableObjectState, env: WorkerEnv) {
    this.ctx = ctx;
    this.env = env;
    try {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    } catch {
      // Fallback handled in webSocketMessage when running in local mocks
    }
    this.ctx.blockConcurrencyWhile(async () => {
      runDoSchemaMigrations(this.ctx.storage, CREW_ROOM_MIGRATIONS);
    });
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

  private getActiveSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      return Boolean(att && !att.superseded);
    });
  }

  private getSocketActors(): ActiveSocketActor[] {
    const out: ActiveSocketActor[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att || att.superseded) continue;
      out.push({
        deviceId: att.deviceId || att.clientId,
        name: att.name || "MECH"
      });
    }
    return out;
  }

  private async scheduleRoomAlarm(nowMs = Date.now()): Promise<void> {
    await ensureCrewRoomAlarmScheduled(this.ctx.storage, this.getActiveSockets().length, nowMs);
  }

  private async syncStationHubLiveBoard(
    groupId: string,
    station: string,
    acState: StoredAircraftState | null,
    nowMs = Date.now()
  ): Promise<void> {
    if (!groupId || !station) return;
    const rollup = buildLiveBoardRollupFromState(acState, station, this.getSocketActors(), nowMs);
    if (!rollup) return;
    const hub = getStationHubStub(this.env, groupId, station);
    await hub
      .fetch("https://internal/aircraft-upsert", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Expected-Tail": rollup.tail,
          "X-Internal-Expected-Station": rollup.stationIcao
        },
        body: JSON.stringify(rollup)
      })
      .catch(() => {});
  }

  private async removeStationHubLiveBoard(
    groupId: string,
    station: string,
    tail: string,
    turnId: string
  ): Promise<void> {
    if (!groupId || !station || !tail) return;
    const hub = getStationHubStub(this.env, groupId, station);
    await hub
      .fetch("https://internal/aircraft-remove", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Expected-Tail": tail,
          "X-Internal-Expected-Station": station
        },
        body: JSON.stringify({ tail, station, turnId })
      })
      .catch(() => {});
  }

  private async enforceActiveSocketsPolicy(nowMs = Date.now()): Promise<void> {
    const sweep = await ejectRevokedRoomSockets({
      sockets: this.getActiveSockets(),
      env: this.env,
      waitUntil: (promise) => this.ctx.waitUntil(promise),
      nowMs
    });
    if (sweep.ejectedAny) {
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() });
      const meta = this.getMeta<RoomMetaRecord | null>("room_meta", null);
      await this.notifyStationHub(
        sweep.lastGroup || meta?.groupId || "DEFAULT",
        sweep.lastRoom || meta?.roomId || "",
        sweep.lastStation || meta?.station || ""
      );
    }
  }

  private getActiveRoster(): RosterMemberPayload[] {
    return buildRosterFromSockets(this.ctx.getWebSockets());
  }

  private countConnectedDevices(): number {
    return countUniqueSocketDevices(this.ctx.getWebSockets());
  }

  private broadcastJson(payload: unknown, excludeWs?: WebSocket): void {
    broadcastRoomSocketsJson(this.ctx.getWebSockets(), payload, excludeWs);
  }

  private getRecentMessages(nowMs = Date.now()): RoomChatMessageDto[] {
    return readRecentRoomMessages(this.ctx.storage.sql, nowMs);
  }

  private async notifyStationHub(
    groupId: string,
    roomId: string,
    station: string,
    msgMeta?: HubChatMessageMeta
  ): Promise<void> {
    await this.hubNotifier.notify({
      ctx: this.ctx,
      env: this.env,
      groupId,
      roomId,
      station,
      getCounts: () => {
        const roster = this.getActiveRoster();
        return {
          voiceCount: roster.filter((r) => r.voiceJoined).length,
          hotMicCount: roster.filter((r) => r.voiceJoined && r.hotMic).length,
          crewCount: this.countConnectedDevices()
        };
      },
      ...(msgMeta ? { msgMeta } : {})
    });
  }

  private ensureOpenTurnState(state: StoredAircraftState | null): StoredAircraftState | null {
    const res = upgradeOpenTurnState(state);
    if (res.upgraded && res.state) {
      this.setMeta("ac_state", res.state);
    }
    return res.state;
  }

  public async fetch(request: Request): Promise<Response> {
    return runObservedDoFetch("CrewRoomDO", request, () => this.handleFetch(request));
  }

  private async handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // 1. WebSocket Upgrade for Group-Isolated Lobby & Aircraft Rooms
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const resolved = await resolveCrewRoomWsUpgradeIdentity(url, this.wsTickets, this.env);
      if (!resolved.ok) return resolved.response;
      const { groupId, tokenVersion, roomId, station, clientId, deviceId, memberId, name, inView } =
        resolved.identity;

      supersedePriorDeviceSockets(this.ctx.getWebSockets(), deviceId, inView, clientId);
      if (this.getActiveSockets().length >= MAX_ROOM_SOCKETS) {
        return rejectRoomAtCapacityUpgrade(this.ctx);
      }

      const pair = new WebSocketPair();
      const clientWs = pair[0];
      const serverWs = pair[1];

      this.ctx.acceptWebSocket(serverWs);
      const attachment: SocketAttachment = {
        groupId,
        tokenVersion,
        roomId,
        station,
        clientId,
        deviceId,
        memberId,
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
      this.setMeta("room_meta", { groupId, roomId, station });

      let currentAc = roomId.startsWith("ac:")
        ? this.ensureOpenTurnState(this.getMeta<StoredAircraftState | null>("ac_state", null))
        : null;
      if (currentAc && !currentAc.closed && deviceId) {
        const nextParticipants = upsertTurnParticipants(currentAc.turnParticipants, deviceId);
        if (nextParticipants.length !== (currentAc.turnParticipants?.length ?? 0)) {
          currentAc = { ...currentAc, turnParticipants: nextParticipants };
          this.setMeta("ac_state", currentAc);
        }
      }

      serverWs.send(
        JSON.stringify({
          type: "init",
          roomId,
          selfMemberId: memberId,
          roster: this.getActiveRoster(),
          messages: this.getRecentMessages(),
          aircraft: currentAc
        })
      );
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() }, serverWs);
      this.ctx.waitUntil(this.notifyStationHub(groupId, roomId, station));
      if (currentAc && !currentAc.closed) {
        this.ctx.waitUntil(this.syncStationHubLiveBoard(groupId, station, currentAc));
      }
      await this.scheduleRoomAlarm();

      return buildWebSocketUpgradeResponse(clientWs);
    }

    if (path === "/issue-ws-ticket") {
      return handleIssueWsTicketRequest(request, this.wsTickets);
    }

    if (path === "/verify-voice-tracks") {
      const activeAttachments = this.getActiveSockets()
        .map((ws) => ws.deserializeAttachment() as SocketAttachment | null)
        .filter((att): att is SocketAttachment => Boolean(att && !att.superseded));
      return handleVerifyVoiceTracksRequest(request, activeAttachments);
    }

    // 2. Shared Aircraft Sync HTTP Endpoints
    const acHttpRes = await handleCrewRoomAircraftHttp(path, request, {
      getAcState: () => this.getMeta<StoredAircraftState>("ac_state", {}),
      getAcStateOrNull: () => this.getMeta<StoredAircraftState | null>("ac_state", null),
      setAcState: (state) => this.setMeta("ac_state", state),
      getRoomMeta: () => this.getMeta<RoomMetaRecord | null>("room_meta", null),
      setRoomMeta: (meta) => this.setMeta("room_meta", meta),
      ensureOpenTurnState: (state) => this.ensureOpenTurnState(state),
      countConnectedDevices: () => this.countConnectedDevices(),
      getSocketDeviceIds: () => this.getSocketActors().map((s) => s.deviceId),
      activeSocketCount: () => this.getActiveSockets().length,
      countTurnChatMessages: (turnOpenedAtMs) =>
        this.getRecentMessages().filter((m) => m.ts >= turnOpenedAtMs).length,
      computeMemberId: (g, r, dev) =>
        computeOpaqueRoomMemberId(this.env.JWT_SECRET ?? "", g, r, dev),
      broadcastJson: (payload) => this.broadcastJson(payload),
      syncLiveBoard: (g, s, ac, nowMs) => this.syncStationHubLiveBoard(g, s, ac, nowMs),
      removeLiveBoard: (g, s, t, turn) => this.removeStationHubLiveBoard(g, s, t, turn),
      notifyStationHubIfChanged: async (g, r, s) => {
        if (this.hubNotifier.hasPriorBaseline() || this.getActiveSockets().length > 0) {
          await this.notifyStationHub(g, r, s);
        }
      },
      scheduleRoomAlarm: (nowMs) => this.scheduleRoomAlarm(nowMs),
      setCloseAlarm: (whenMs) => this.ctx.storage.setAlarm(whenMs)
    });
    if (acHttpRes) {
      return acHttpRes;
    }

    return errorJson("NOT_FOUND", "NOT_FOUND", 404);
  }

  public async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    return runObservedDoTask("CrewRoomDO", () => this.handleWsMessage(ws, rawMessage));
  }

  private async handleWsMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    if (typeof rawMessage !== "string") return;
    if (rawMessage === "ping") {
      ws.send("pong");
      return;
    }

    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || att.superseded) return;

    const frameCheck = checkWsFrameGuard(
      this.wsFrameBuckets,
      `${att.groupId}:${att.deviceId || att.clientId}:${att.clientId}`,
      rawMessage,
      Date.now()
    );
    if (!frameCheck.ok) {
      try {
        ws.send(JSON.stringify({ type: "error", code: frameCheck.code }));
      } catch {
        // Ignore closed socket
      }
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

    if (msg.type === "view_state") {
      att.inView = Boolean(msg.inView);
      ws.serializeAttachment(att);
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() });
      await this.notifyStationHub(att.groupId, att.roomId, att.station);
      return;
    }

    if (msg.type === "voice_state") {
      const outcome = applySocketVoiceStateTransition(ws, att, msg, this.getActiveSockets());
      if (outcome === "capped") return;
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() });
      await this.notifyStationHub(att.groupId, att.roomId, att.station);
      return;
    }

    if (msg.type === "chat" || msg.type === "quick_ping") {
      await handleCrewRoomChatFrame({
        ws,
        sql: this.ctx.storage.sql,
        msgRateBuckets: this.msgRateBuckets,
        att,
        msg,
        broadcastJson: (payload) => this.broadcastJson(payload),
        notifyStationHub: (g, r, s, meta) => this.notifyStationHub(g, r, s, meta),
        getAcStateOrNull: () => this.getMeta<StoredAircraftState | null>("ac_state", null),
        setAcState: (state) => this.setMeta("ac_state", state),
        syncLiveBoard: (g, s, ac, nowMs) => this.syncStationHubLiveBoard(g, s, ac, nowMs)
      });
    }
  }

  public async webSocketClose(ws: WebSocket): Promise<void> {
    return runObservedDoTask("CrewRoomDO", () => this.handleWsClose(ws));
  }

  private async handleWsClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att && !att.superseded) {
      att.superseded = true;
      ws.serializeAttachment(att);
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() });
      await this.notifyStationHub(att.groupId, att.roomId, att.station);
      if (att.roomId.startsWith("ac:")) {
        const curAc = this.getMeta<StoredAircraftState | null>("ac_state", null);
        if (curAc && curAc.tail && !curAc.closed) {
          await this.syncStationHubLiveBoard(att.groupId, att.station, curAc);
        }
      }
    } else {
      this.broadcastJson({ type: "roster", roster: this.getActiveRoster() });
    }
    try {
      ws.close(1000, "closed");
    } catch {
      // Already closed
    }
    await this.scheduleRoomAlarm();
  }

  public async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  public async alarm(): Promise<void> {
    return runObservedDoTask("CrewRoomDO", () => this.handleAlarm());
  }

  private async handleAlarm(): Promise<void> {
    const now = Date.now();
    pruneExpiredRoomChatMessages(this.ctx.storage.sql, now);
    if (this.getActiveSockets().length > 0) {
      await this.enforceActiveSocketsPolicy(now);
      if (this.getActiveSockets().length > 0) {
        const jitterMs = Math.floor(Math.random() * 1_500);
        await this.ctx.storage.setAlarm(now + CREW_ROOM_POLICY_CHECK_MS + jitterMs);
        return;
      }
      await this.ctx.storage.setAlarm(now + STALE_AC_RETENTION_MS);
      return;
    }

    const ac = this.getMeta<StoredAircraftState | null>("ac_state", null);
    if (ac && (ac.closed || (ac.updatedAt ?? 0) < now - STALE_AC_RETENTION_MS)) {
      this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'ac_state'");
    }
  }
}
