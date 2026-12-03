import {
  CHAT_RETENTION_MS,
  LOBBY_IDLE_PRUNE_MS,
  MAX_STATION_CUSTOM_LOBBIES,
  STALE_AC_RETENTION_MS,
  errorJson,
  jsonResponse,
  type WorkerEnv
} from "./types";

interface RoomSummaryRow extends Record<string, SqlStorageValue> {
  room_id: string;
  lobby_name: string;
  is_custom_lobby: number;
  last_msg_ts: number;
  last_msg_id: string;
  last_sender_device: string;
  last_sender_name: string;
  voice_count: number;
  crew_count: number;
  hot_mic_count: number;
  updated_at: number;
}

interface HubNotifyBody {
  readonly roomId?: string;
  readonly lobbyName?: string;
  readonly lastMsgTs?: number | null;
  readonly lastMsgId?: string | null;
  readonly lastSenderDeviceId?: string | null;
  readonly lastSenderName?: string | null;
  readonly voiceCount?: number;
  readonly crewCount?: number;
  readonly hotMicCount?: number;
}

interface CreateLobbyBody {
  readonly station?: string;
  readonly lobbyName?: string;
}

interface FormattedRoomSummary {
  readonly roomId: string;
  readonly lobbyName?: string;
  readonly lastMsgTs: number;
  readonly lastMsgId: string;
  readonly lastSenderDeviceId: string;
  readonly lastSenderName: string;
  readonly voiceCount: number;
  readonly crewCount: number;
  readonly hotMicCount: number;
}

function cleanLobbyLabel(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 -]/g, "")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .slice(0, 24)
    .trim();
}

function formatSummaryRow(
  row: RoomSummaryRow,
  chatCutoffMs: number
): FormattedRoomSummary {
  const isFreshMsg = row.last_msg_ts >= chatCutoffMs;
  const parsedLobby =
    row.lobby_name ||
    (row.room_id.startsWith("lobby:")
      ? row.room_id.split(":").slice(2).join(":")
      : "");

  return {
    roomId: row.room_id,
    ...(parsedLobby ? { lobbyName: parsedLobby } : {}),
    lastMsgTs: isFreshMsg ? row.last_msg_ts : 0,
    lastMsgId: isFreshMsg ? row.last_msg_id : "",
    lastSenderDeviceId: isFreshMsg ? row.last_sender_device : "",
    lastSenderName: isFreshMsg ? row.last_sender_name : "",
    voiceCount: Math.max(0, Number(row.voice_count) || 0),
    crewCount: Math.max(0, Number(row.crew_count) || 0),
    hotMicCount: Math.max(0, Number(row.hot_mic_count) || 0)
  };
}

export class StationHubDO implements DurableObject {
  private readonly ctx: DurableObjectState;

  public constructor(ctx: DurableObjectState, _env: WorkerEnv) {
    this.ctx = ctx;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS room_summary (
        room_id TEXT PRIMARY KEY,
        lobby_name TEXT NOT NULL DEFAULT '',
        is_custom_lobby INTEGER NOT NULL DEFAULT 0,
        last_msg_ts INTEGER NOT NULL DEFAULT 0,
        last_msg_id TEXT NOT NULL DEFAULT '',
        last_sender_device TEXT NOT NULL DEFAULT '',
        last_sender_name TEXT NOT NULL DEFAULT '',
        voice_count INTEGER NOT NULL DEFAULT 0,
        crew_count INTEGER NOT NULL DEFAULT 0,
        hot_mic_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  private pruneExpiredRooms(nowMs = Date.now()): void {
    const acCutoff = nowMs - STALE_AC_RETENTION_MS;
    const lobbyCutoff = nowMs - LOBBY_IDLE_PRUNE_MS;

    this.ctx.storage.sql.exec(
      `DELETE FROM room_summary
       WHERE room_id LIKE 'ac:%'
         AND crew_count <= 0
         AND voice_count <= 0
         AND updated_at < ?`,
      acCutoff
    );

    this.ctx.storage.sql.exec(
      `DELETE FROM room_summary
       WHERE room_id LIKE 'lobby:%'
         AND crew_count <= 0
         AND voice_count <= 0
         AND updated_at < ?`,
      lobbyCutoff
    );
  }

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const now = Date.now();

    if (path === "/notify" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as HubNotifyBody;
      const roomId = String(body.roomId ?? "").trim();
      if (!roomId) {
        return errorJson("MISSING_ROOM_ID", "BAD_REQUEST", 400);
      }

      const existing = this.ctx.storage.sql
        .exec<RoomSummaryRow>(
          "SELECT * FROM room_summary WHERE room_id = ?",
          roomId
        )
        .toArray()[0];

      const chatCutoff = now - CHAT_RETENTION_MS;
      const keepPrevMsg =
        existing !== undefined && existing.last_msg_ts >= chatCutoff;

      const nextMsgTs =
        typeof body.lastMsgTs === "number" && body.lastMsgTs > 0
          ? body.lastMsgTs
          : keepPrevMsg
            ? existing.last_msg_ts
            : 0;
      const nextMsgId =
        typeof body.lastMsgId === "string" && body.lastMsgId
          ? body.lastMsgId
          : keepPrevMsg
            ? existing.last_msg_id
            : "";
      const nextSenderDev =
        typeof body.lastSenderDeviceId === "string"
          ? body.lastSenderDeviceId
          : keepPrevMsg
            ? existing.last_sender_device
            : "";
      const nextSenderName =
        typeof body.lastSenderName === "string"
          ? body.lastSenderName
          : keepPrevMsg
            ? existing.last_sender_name
            : "";

      const isLobby = roomId.startsWith("lobby:");
      const lobbyName = isLobby
        ? cleanLobbyLabel(
            body.lobbyName ||
              existing?.lobby_name ||
              roomId.split(":").slice(2).join(":")
          )
        : "";

      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO room_summary
          (room_id, lobby_name, is_custom_lobby, last_msg_ts, last_msg_id, last_sender_device, last_sender_name, voice_count, crew_count, hot_mic_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        roomId,
        lobbyName,
        isLobby ? 1 : 0,
        nextMsgTs,
        nextMsgId,
        nextSenderDev,
        nextSenderName,
        Math.max(0, Number(body.voiceCount) || 0),
        Math.max(0, Number(body.crewCount) || 0),
        Math.max(0, Number(body.hotMicCount) || 0),
        now
      );

      await this.ctx.storage.setAlarm(now + STALE_AC_RETENTION_MS);
      return jsonResponse({ ok: true });
    }

    if (path === "/create-lobby" && request.method === "POST") {
      this.pruneExpiredRooms(now);
      const body = (await request.json().catch(() => ({}))) as CreateLobbyBody;
      const station = String(body.station ?? "").trim().toUpperCase();
      const lobbyName = cleanLobbyLabel(String(body.lobbyName ?? ""));

      if (station.length !== 4 || lobbyName.length < 2) {
        return errorJson(
          "LOBBY NAME MUST BE 2–24 VALID CHARACTERS",
          "INVALID_LOBBY_NAME",
          400
        );
      }

      const roomId = `lobby:${station}:${lobbyName}`;
      const existing = this.ctx.storage.sql
        .exec<RoomSummaryRow>(
          "SELECT * FROM room_summary WHERE room_id = ?",
          roomId
        )
        .toArray()[0];

      if (!existing) {
        const lobbyRows = this.ctx.storage.sql
          .exec<RoomSummaryRow>(
            "SELECT room_id FROM room_summary WHERE room_id LIKE 'lobby:%'"
          )
          .toArray();

        if (lobbyRows.length >= MAX_STATION_CUSTOM_LOBBIES) {
          return errorJson(
            `MAXIMUM ${MAX_STATION_CUSTOM_LOBBIES} ACTIVE LOBBIES REACHED AT ${station}`,
            "STATION_LOBBY_CAP",
            429
          );
        }

        this.ctx.storage.sql.exec(
          `INSERT INTO room_summary
            (room_id, lobby_name, is_custom_lobby, last_msg_ts, last_msg_id, last_sender_device, last_sender_name, voice_count, crew_count, hot_mic_count, updated_at)
           VALUES (?, ?, 1, 0, '', '', '', 0, 0, 0, ?)`,
          roomId,
          lobbyName,
          now
        );
      } else {
        this.ctx.storage.sql.exec(
          "UPDATE room_summary SET updated_at = ? WHERE room_id = ?",
          now,
          roomId
        );
      }

      await this.ctx.storage.setAlarm(now + STALE_AC_RETENTION_MS);
      return jsonResponse({ ok: true, roomId, lobbyName });
    }

    if (path === "/status" && request.method === "GET") {
      this.pruneExpiredRooms(now);
      const roomsCsv = url.searchParams.get("rooms") ?? "";
      const requestedSet = new Set(
        roomsCsv
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 35)
      );

      const allRows = this.ctx.storage.sql
        .exec<RoomSummaryRow>("SELECT * FROM room_summary")
        .toArray();

      const chatCutoff = now - CHAT_RETENTION_MS;
      const statuses: Record<string, FormattedRoomSummary> = {};
      const stationLobbies: FormattedRoomSummary[] = [];

      for (const row of allRows) {
        const formatted = formatSummaryRow(row, chatCutoff);
        if (requestedSet.has(row.room_id)) {
          statuses[row.room_id] = formatted;
        }
        if (row.room_id.startsWith("lobby:")) {
          stationLobbies.push(formatted);
        }
      }

      return jsonResponse({ statuses, stationLobbies });
    }

    return errorJson("NOT_FOUND", "NOT_FOUND", 404);
  }

  public async alarm(): Promise<void> {
    this.pruneExpiredRooms(Date.now());
  }
}
