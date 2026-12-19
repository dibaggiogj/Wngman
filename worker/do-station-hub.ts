import {
  sanitizeWorkerBoardArea,
  sanitizeWorkerBoardStatus,
  sanitizeWorkerStatusReason
} from "./do-crew-room-helpers";
import { runDoSchemaMigrations, type DoSchemaMigration } from "./do-migrations";
import { runObservedDoFetch, runObservedDoTask } from "./observability";
import {
  CHAT_RETENTION_MS,
  LIVE_BOARD_INACTIVITY_MS,
  LOBBY_IDLE_PRUNE_MS,
  MAX_STATION_BOARD_AIRCRAFT,
  MAX_STATION_CUSTOM_LOBBIES,
  STALE_AC_RETENTION_MS,
  cleanLobbyLabel,
  errorJson,
  jsonResponse,
  type LiveBoardAircraftRecord,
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

interface AircraftBoardRow extends Record<string, SqlStorageValue> {
  tail: string;
  turn_id: string;
  station_icao: string;
  fleet: string;
  area: string;
  board_status: string;
  status_reason: string;
  status_updated_by: string;
  status_updated_at: number;
  flight: string;
  gate: string;
  ron: string;
  eta: string;
  crew_names_json: string;
  crew_count: number;
  last_action_at: number;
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

function formatSummaryRow(row: RoomSummaryRow, chatCutoffMs: number): FormattedRoomSummary {
  const isFreshMsg = row.last_msg_ts >= chatCutoffMs;
  const parsedLobby =
    row.lobby_name ||
    (row.room_id.startsWith("lobby:") ? row.room_id.split(":").slice(2).join(":") : "");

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

function formatAircraftBoardRow(row: AircraftBoardRow): LiveBoardAircraftRecord {
  let crewNames: string[] = [];
  try {
    const parsed = JSON.parse(row.crew_names_json) as unknown;
    if (Array.isArray(parsed)) {
      crewNames = parsed
        .filter((x): x is string => typeof x === "string")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .slice(0, 12);
    }
  } catch {
    crewNames = [];
  }

  const status = sanitizeWorkerBoardStatus(row.board_status);
  return {
    tail: String(row.tail ?? "")
      .trim()
      .toUpperCase(),
    turnId: String(row.turn_id ?? "").trim(),
    stationIcao: String(row.station_icao ?? "")
      .trim()
      .toUpperCase(),
    fleet: String(row.fleet ?? "")
      .trim()
      .toUpperCase(),
    area: sanitizeWorkerBoardArea(row.area),
    status,
    statusReason: sanitizeWorkerStatusReason(row.status_reason, status),
    statusUpdatedBy: String(row.status_updated_by ?? "")
      .trim()
      .toUpperCase(),
    statusUpdatedAt: Math.max(0, Number(row.status_updated_at) || 0),
    flight: String(row.flight ?? "")
      .trim()
      .toUpperCase(),
    gate: String(row.gate ?? "")
      .trim()
      .toUpperCase(),
    ron: String(row.ron ?? "")
      .trim()
      .toUpperCase(),
    eta: String(row.eta ?? "")
      .trim()
      .toUpperCase(),
    crewNames,
    crewCount: Math.max(1, Number(row.crew_count) || crewNames.length || 1),
    lastActionAt: Math.max(0, Number(row.last_action_at) || 0)
  };
}

const STATION_HUB_MIGRATIONS: readonly DoSchemaMigration[] = [
  {
    version: 1,
    name: "v1_station_hub_baseline",
    up: (sql: SqlStorage): void => {
      sql.exec(`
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
        CREATE INDEX IF NOT EXISTS idx_room_summary_updated ON room_summary(updated_at);
        CREATE TABLE IF NOT EXISTS aircraft_board (
          tail TEXT PRIMARY KEY,
          turn_id TEXT NOT NULL DEFAULT '',
          station_icao TEXT NOT NULL DEFAULT '',
          fleet TEXT NOT NULL DEFAULT '',
          area TEXT NOT NULL DEFAULT 'LINE',
          board_status TEXT NOT NULL DEFAULT 'GREEN',
          status_reason TEXT NOT NULL DEFAULT '',
          status_updated_by TEXT NOT NULL DEFAULT '',
          status_updated_at INTEGER NOT NULL DEFAULT 0,
          flight TEXT NOT NULL DEFAULT '',
          gate TEXT NOT NULL DEFAULT '',
          ron TEXT NOT NULL DEFAULT '',
          eta TEXT NOT NULL DEFAULT '',
          crew_names_json TEXT NOT NULL DEFAULT '[]',
          crew_count INTEGER NOT NULL DEFAULT 1,
          last_action_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_aircraft_board_action ON aircraft_board(last_action_at);
      `);
    }
  }
];

export class StationHubDO implements DurableObject {
  private readonly ctx: DurableObjectState;

  public constructor(ctx: DurableObjectState, _env: WorkerEnv) {
    this.ctx = ctx;
    this.ctx.blockConcurrencyWhile(async () => {
      runDoSchemaMigrations(this.ctx.storage, STATION_HUB_MIGRATIONS);
    });
  }

  private async ensureHubAlarmScheduled(nowMs: number): Promise<void> {
    const target = nowMs + LIVE_BOARD_INACTIVITY_MS;
    const existing = await this.ctx.storage.getAlarm();
    if (existing !== null && existing > nowMs && existing <= target) {
      return;
    }
    await this.ctx.storage.setAlarm(target);
  }

  private isExpiredIdleRoomRow(row: RoomSummaryRow, nowMs: number): boolean {
    if (Number(row.crew_count) > 0 || Number(row.voice_count) > 0) {
      return false;
    }
    const updatedAt = Number(row.updated_at) || 0;
    if (row.room_id.startsWith("ac:")) {
      return updatedAt < nowMs - STALE_AC_RETENTION_MS;
    }
    if (row.room_id.startsWith("lobby:")) {
      return updatedAt < nowMs - LOBBY_IDLE_PRUNE_MS;
    }
    return false;
  }

  private pruneExpiredAircraftBoard(nowMs = Date.now()): void {
    const boardCutoff = nowMs - LIVE_BOARD_INACTIVITY_MS;
    this.ctx.storage.sql.exec("DELETE FROM aircraft_board WHERE last_action_at < ?", boardCutoff);
  }

  private pruneExpiredRooms(nowMs = Date.now()): void {
    this.pruneExpiredAircraftBoard(nowMs);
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
    return runObservedDoFetch("StationHubDO", request, () => this.handleFetch(request));
  }

  private async handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const now = Date.now();

    if (path === "/aircraft-upsert" && request.method === "POST") {
      this.pruneExpiredAircraftBoard(now);
      const body = (await request.json().catch(() => ({}))) as Partial<LiveBoardAircraftRecord>;
      const tail = String(body.tail ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 12);
      if (!tail || !/^[A-Z0-9-]{2,12}$/.test(tail)) {
        return errorJson("MISSING_TAIL", "BAD_REQUEST", 400);
      }
      const expectedTail = (request.headers.get("X-Internal-Expected-Tail") ?? "")
        .trim()
        .toUpperCase();
      if (expectedTail && expectedTail !== tail) {
        return errorJson("TAIL_MISMATCH", "TAIL_MISMATCH", 400);
      }
      const stationIcao = String(body.stationIcao ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 4);
      const expectedStation = (request.headers.get("X-Internal-Expected-Station") ?? "")
        .trim()
        .toUpperCase();
      if (expectedStation && stationIcao && expectedStation !== stationIcao) {
        return errorJson("STATION_MISMATCH", "STATION_MISMATCH", 400);
      }

      const lastActionAt = Number(body.lastActionAt) || 0;
      if (lastActionAt <= 0 || lastActionAt < now - LIVE_BOARD_INACTIVITY_MS) {
        this.ctx.storage.sql.exec("DELETE FROM aircraft_board WHERE tail = ?", tail);
        return jsonResponse({ ok: true, pruned: true });
      }

      const status = sanitizeWorkerBoardStatus(body.status);
      const statusReason = sanitizeWorkerStatusReason(body.statusReason, status);
      const crewNames = Array.isArray(body.crewNames)
        ? body.crewNames
            .filter((x): x is string => typeof x === "string")
            .map((s) => s.trim().toUpperCase().slice(0, 22))
            .filter(Boolean)
            .slice(0, 12)
        : [];
      const crewCount = Math.max(1, Number(body.crewCount) || crewNames.length || 1);

      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO aircraft_board
          (tail, turn_id, station_icao, fleet, area, board_status, status_reason, status_updated_by, status_updated_at, flight, gate, ron, eta, crew_names_json, crew_count, last_action_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        tail,
        String(body.turnId ?? "")
          .trim()
          .slice(0, 64),
        String(body.stationIcao ?? "")
          .trim()
          .toUpperCase()
          .slice(0, 4),
        String(body.fleet ?? "")
          .trim()
          .toUpperCase()
          .slice(0, 24),
        sanitizeWorkerBoardArea(body.area),
        status,
        statusReason,
        String(body.statusUpdatedBy ?? "")
          .trim()
          .toUpperCase()
          .slice(0, 22),
        Math.max(0, Number(body.statusUpdatedAt) || 0),
        String(body.flight ?? "")
          .trim()
          .toUpperCase()
          .slice(0, 16),
        String(body.gate ?? "")
          .trim()
          .toUpperCase()
          .slice(0, 10),
        String(body.ron ?? "")
          .trim()
          .toUpperCase()
          .slice(0, 16),
        String(body.eta ?? "")
          .trim()
          .toUpperCase()
          .slice(0, 12),
        JSON.stringify(crewNames),
        crewCount,
        Math.min(now, Math.floor(lastActionAt))
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM aircraft_board WHERE tail NOT IN (SELECT tail FROM aircraft_board ORDER BY last_action_at DESC LIMIT ?)",
        MAX_STATION_BOARD_AIRCRAFT
      );

      await this.ensureHubAlarmScheduled(now);
      return jsonResponse({ ok: true });
    }

    if (path === "/aircraft-remove" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        tail?: unknown;
        station?: unknown;
        stationIcao?: unknown;
        turnId?: unknown;
      };
      const tail = String(body.tail ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 12);
      if (!tail || !/^[A-Z0-9-]{2,12}$/.test(tail)) {
        return errorJson("MISSING_TAIL", "BAD_REQUEST", 400);
      }
      const expectedTail = (request.headers.get("X-Internal-Expected-Tail") ?? "")
        .trim()
        .toUpperCase();
      if (expectedTail && expectedTail !== tail) {
        return errorJson("TAIL_MISMATCH", "TAIL_MISMATCH", 400);
      }

      const rawStation = String(body.station ?? body.stationIcao ?? "")
        .trim()
        .toUpperCase();
      if (rawStation && !/^[A-Z]{4}$/.test(rawStation)) {
        return errorJson("INVALID_STATION", "BAD_REQUEST", 400);
      }
      const expectedStation = (request.headers.get("X-Internal-Expected-Station") ?? "")
        .trim()
        .toUpperCase();
      if (expectedStation && rawStation && expectedStation !== rawStation) {
        return errorJson("STATION_MISMATCH", "STATION_MISMATCH", 400);
      }

      const reqTurn = String(body.turnId ?? "")
        .trim()
        .slice(0, 128);
      if (!reqTurn) {
        return errorJson("MISSING_TURN_ID", "MISSING_TURN_ID", 400);
      }

      const existing = this.ctx.storage.sql
        .exec<AircraftBoardRow>("SELECT * FROM aircraft_board WHERE tail = ?", tail)
        .toArray()[0];

      if (!existing) {
        return jsonResponse({ ok: true, deleted: false });
      }
      if (rawStation && existing.station_icao && existing.station_icao !== rawStation) {
        return errorJson("STATION_MISMATCH", "STATION_MISMATCH", 400);
      }
      if (existing.turn_id !== reqTurn) {
        return jsonResponse({ ok: true, ignoredStaleTurn: true });
      }

      const targetStation = rawStation || existing.station_icao;
      this.ctx.storage.sql.exec(
        "DELETE FROM aircraft_board WHERE station_icao = ? AND tail = ? AND turn_id = ?",
        targetStation,
        tail,
        reqTurn
      );
      return jsonResponse({ ok: true, deleted: true });
    }

    if (path === "/live-board" && request.method === "GET") {
      const boardCutoff = now - LIVE_BOARD_INACTIVITY_MS;
      const rows = this.ctx.storage.sql
        .exec<AircraftBoardRow>(
          "SELECT * FROM aircraft_board ORDER BY last_action_at DESC LIMIT 120"
        )
        .toArray()
        .filter((row) => (Number(row.last_action_at) || 0) >= boardCutoff);
      const aircraft = rows.map((row) => formatAircraftBoardRow(row));
      return jsonResponse({ aircraft, serverNow: now });
    }

    if (path === "/notify" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as HubNotifyBody;
      const roomId = String(body.roomId ?? "").trim();
      if (!roomId) {
        return errorJson("MISSING_ROOM_ID", "BAD_REQUEST", 400);
      }

      const existing = this.ctx.storage.sql
        .exec<RoomSummaryRow>("SELECT * FROM room_summary WHERE room_id = ?", roomId)
        .toArray()[0];

      const chatCutoff = now - CHAT_RETENTION_MS;
      const keepPrevMsg = existing !== undefined && existing.last_msg_ts >= chatCutoff;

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
            body.lobbyName || existing?.lobby_name || roomId.split(":").slice(2).join(":")
          )
        : "";
      if (isLobby && lobbyName.length < 2) {
        return errorJson("INVALID_LOBBY_NAME", "INVALID_LOBBY_NAME", 400);
      }
      if (isLobby && !existing) {
        this.pruneExpiredRooms(now);
        const lobbyRows = this.ctx.storage.sql
          .exec<RoomSummaryRow>("SELECT room_id FROM room_summary WHERE room_id LIKE 'lobby:%'")
          .toArray();
        if (lobbyRows.length >= MAX_STATION_CUSTOM_LOBBIES) {
          return errorJson(
            `MAXIMUM ${MAX_STATION_CUSTOM_LOBBIES} ACTIVE LOBBIES REACHED`,
            "STATION_LOBBY_CAP",
            429
          );
        }
      }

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

      await this.ensureHubAlarmScheduled(now);
      return jsonResponse({ ok: true });
    }

    if (path === "/create-lobby" && request.method === "POST") {
      this.pruneExpiredRooms(now);
      const body = (await request.json().catch(() => ({}))) as CreateLobbyBody;
      const station = String(body.station ?? "")
        .trim()
        .toUpperCase();
      const lobbyName = cleanLobbyLabel(String(body.lobbyName ?? ""));

      if (station.length !== 4 || lobbyName.length < 2) {
        return errorJson("LOBBY NAME MUST BE 2–24 VALID CHARACTERS", "INVALID_LOBBY_NAME", 400);
      }

      const roomId = `lobby:${station}:${lobbyName}`;
      const existing = this.ctx.storage.sql
        .exec<RoomSummaryRow>("SELECT * FROM room_summary WHERE room_id = ?", roomId)
        .toArray()[0];

      if (!existing) {
        const lobbyRows = this.ctx.storage.sql
          .exec<RoomSummaryRow>("SELECT room_id FROM room_summary WHERE room_id LIKE 'lobby:%'")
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

      await this.ctx.storage.setAlarm(now + LIVE_BOARD_INACTIVITY_MS);
      return jsonResponse({ ok: true, roomId, lobbyName });
    }

    if (path === "/status" && request.method === "GET") {
      const roomsCsv = url.searchParams.get("rooms") ?? "";
      const requestedSet = new Set(
        roomsCsv
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 35)
      );

      const allRows = this.ctx.storage.sql
        .exec<RoomSummaryRow>("SELECT * FROM room_summary ORDER BY updated_at DESC LIMIT 200")
        .toArray();

      const chatCutoff = now - CHAT_RETENTION_MS;
      const statuses: Record<string, FormattedRoomSummary> = {};
      const allRooms: Record<string, FormattedRoomSummary> = {};
      const stationLobbies: FormattedRoomSummary[] = [];

      for (const row of allRows) {
        if (this.isExpiredIdleRoomRow(row, now)) continue;
        const formatted = formatSummaryRow(row, chatCutoff);
        allRooms[row.room_id] = formatted;
        if (requestedSet.has(row.room_id)) {
          statuses[row.room_id] = formatted;
        }
        if (row.room_id.startsWith("lobby:")) {
          stationLobbies.push(formatted);
        }
      }

      return jsonResponse({ statuses, allRooms, stationLobbies });
    }

    return errorJson("NOT_FOUND", "NOT_FOUND", 404);
  }

  public async alarm(): Promise<void> {
    return runObservedDoTask("StationHubDO", () => this.handleAlarm());
  }

  private async handleAlarm(): Promise<void> {
    const now = Date.now();
    this.pruneExpiredRooms(now);
    const hasRemaining =
      this.ctx.storage.sql.exec<RoomSummaryRow>("SELECT * FROM room_summary LIMIT 1").toArray()
        .length > 0 ||
      this.ctx.storage.sql.exec<AircraftBoardRow>("SELECT * FROM aircraft_board LIMIT 1").toArray()
        .length > 0;
    if (hasRemaining) {
      await this.ensureHubAlarmScheduled(now);
    }
  }
}
