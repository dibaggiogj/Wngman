import { tryExecAdminSqlQuery, type SqlRowObj } from "./test-sql-admin-tables";
import {
  createPassSpaceSqlTablesStore,
  tryExecPassSpaceSqlQuery
} from "./test-sql-pass-space-tables";
import {
  createPortalSqlTablesStore,
  tryExecPortalSqlQuery
} from "./test-sql-portal-tables";

export class InMemorySqlStorage {
  public writeCount = 0;
  private readonly kv = new Map<string, string>();
  private readonly meta = new Map<string, string>();
  private readonly groups = new Map<string, SqlRowObj>();
  private readonly devices = new Map<string, SqlRowObj>();
  private readonly roomSummary = new Map<string, SqlRowObj>();
  private readonly aircraftBoard = new Map<string, SqlRowObj>();
  private readonly messages = new Map<string, SqlRowObj>();
  private readonly messagePings = new Map<string, SqlRowObj>();
  private readonly feedback = new Map<string, SqlRowObj>();
  private readonly costs = new Map<string, SqlRowObj>();
  private readonly passSpace = createPassSpaceSqlTablesStore();
  private readonly portal = createPortalSqlTablesStore();

  public exec<T extends Record<string, SqlStorageValue>>(
    queryRaw: string,
    ...bindings: SqlStorageValue[]
  ): { toArray: () => T[] } {
    const q = queryRaw.replace(/\s+/g, " ").trim();
    const out = this.runQuery(q, bindings) as T[];
    return { toArray: () => out };
  }

  private runQuery(q: string, b: SqlStorageValue[]): SqlRowObj[] {
    if (
      q.startsWith("CREATE TABLE") ||
      q.startsWith("CREATE INDEX") ||
      q.startsWith("ALTER TABLE")
    ) {
      return [];
    }
    if (
      q.startsWith("INSERT ") ||
      q.startsWith("UPDATE ") ||
      q.startsWith("DELETE ")
    ) {
      this.writeCount += 1;
    }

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

    // GlobalAdminDO SQL tables (crew_groups, crew_group_devices, feedback_items, cost_entries)
    const adminResult = tryExecAdminSqlQuery(q, b, {
      groups: this.groups,
      devices: this.devices,
      feedback: this.feedback,
      costs: this.costs
    });
    if (adminResult !== null) {
      return adminResult;
    }

    const passSpaceResult = tryExecPassSpaceSqlQuery(q, b, this.passSpace);
    if (passSpaceResult !== null) {
      return passSpaceResult;
    }

    const portalResult = tryExecPortalSqlQuery(q, b, this.portal);
    if (portalResult !== null) {
      return portalResult;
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
    if (q.startsWith("SELECT * FROM room_summary")) {
      const limitMatch = /LIMIT (\d+)/i.exec(q);
      const limit = limitMatch ? Number(limitMatch[1]) : 10_000;
      const rows = Array.from(this.roomSummary.values());
      if (q.includes("ORDER BY updated_at DESC")) {
        rows.sort((x, y) => Number(y.updated_at) - Number(x.updated_at));
      }
      return rows.slice(0, limit).map((r) => ({ ...r }));
    }
    if (q.startsWith("INSERT OR REPLACE INTO room_summary")) {
      const row: SqlRowObj = {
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
      const row: SqlRowObj = {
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
        if (Number(r.last_action_at) < cutoff) this.aircraftBoard.delete(k);
      }
      return [];
    }
    if (
      q.startsWith(
        "DELETE FROM aircraft_board WHERE tail NOT IN (SELECT tail FROM aircraft_board ORDER BY last_action_at DESC LIMIT ?)"
      )
    ) {
      const keepLimit = Math.max(1, Number(b[0]) || 120);
      const keepTails = new Set(
        Array.from(this.aircraftBoard.values())
          .sort((x, y) => Number(y.last_action_at) - Number(x.last_action_at))
          .slice(0, keepLimit)
          .map((r) => String(r.tail))
      );
      for (const tail of Array.from(this.aircraftBoard.keys())) {
        if (!keepTails.has(tail)) this.aircraftBoard.delete(tail);
      }
      return [];
    }
    if (
      q.startsWith(
        "DELETE FROM aircraft_board WHERE station_icao = ? AND tail = ? AND turn_id = ?"
      )
    ) {
      const stationIcao = String(b[0]);
      const tail = String(b[1]);
      const turnId = String(b[2]);
      const existing = this.aircraftBoard.get(tail);
      if (
        existing &&
        String(existing.station_icao) === stationIcao &&
        String(existing.turn_id) === turnId
      ) {
        this.aircraftBoard.delete(tail);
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
    if (q.startsWith("SELECT * FROM aircraft_board")) {
      const limitMatch = /LIMIT (\d+)/i.exec(q);
      const limit = limitMatch ? Number(limitMatch[1]) : 10_000;
      const rows = Array.from(this.aircraftBoard.values());
      if (q.includes("ORDER BY last_action_at DESC")) {
        rows.sort((x, y) => Number(y.last_action_at) - Number(x.last_action_at));
      }
      return rows.slice(0, limit).map((r) => ({ ...r }));
    }
    if (q.startsWith("INSERT OR REPLACE INTO aircraft_board")) {
      const row: SqlRowObj = {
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

    // messages & message_pings (CrewRoomDO)
    if (q.startsWith("DELETE FROM messages WHERE ts < ?")) {
      const cutoff = Number(b[0]);
      for (const [k, r] of this.messages.entries()) {
        if (Number(r.ts) < cutoff) this.messages.delete(k);
      }
      return [];
    }
    if (
      q.startsWith(
        "DELETE FROM messages WHERE id NOT IN (SELECT id FROM messages ORDER BY ts DESC LIMIT ?)"
      )
    ) {
      const keepLimit = Math.max(1, Number(b[0]) || 200);
      const keepIds = new Set(
        Array.from(this.messages.values())
          .sort((x, y) => Number(y.ts) - Number(x.ts))
          .slice(0, keepLimit)
          .map((r) => String(r.id))
      );
      for (const id of Array.from(this.messages.keys())) {
        if (!keepIds.has(id)) this.messages.delete(id);
      }
      return [];
    }
    if (q.startsWith("DELETE FROM message_pings WHERE id NOT IN (SELECT id FROM messages)")) {
      for (const id of Array.from(this.messagePings.keys())) {
        if (!this.messages.has(id)) this.messagePings.delete(id);
      }
      return [];
    }
    if (q.startsWith("SELECT id, sender, device_id, text, ts FROM messages")) {
      const desc = q.includes("ORDER BY ts DESC");
      const limitMatch = /LIMIT (\d+)/i.exec(q);
      const limit = limitMatch ? Number(limitMatch[1]) : 120;
      return Array.from(this.messages.values())
        .sort((x, y) =>
          desc ? Number(y.ts) - Number(x.ts) : Number(x.ts) - Number(y.ts)
        )
        .slice(0, limit)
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

    throw new Error(`UNRECOGNIZED_TEST_SQL: ${q}`);
  }
}
