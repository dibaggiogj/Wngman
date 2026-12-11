type RowObj = Record<string, SqlStorageValue>;

export class InMemorySqlStorage {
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
    if (
      q.startsWith("CREATE TABLE") ||
      q.startsWith("CREATE INDEX") ||
      q.startsWith("ALTER TABLE")
    ) {
      return [];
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
    if (q.startsWith("SELECT * FROM crew_groups WHERE backup_code_hash = ?")) {
      const hash = String(b[0]);
      for (const r of this.groups.values()) {
        if (r.backup_code_hash === hash) return [{ ...r }];
      }
      return [];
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
    if (
      q.startsWith(
        "SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_hash = ? AND group_id != ?"
      )
    ) {
      const hash = String(b[0]);
      const excludeId = String(b[1]);
      let c = 0;
      for (const r of this.groups.values()) {
        if (r.backup_code_hash === hash && r.group_id !== excludeId) c += 1;
      }
      return [{ c }];
    }
    if (q.startsWith("SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_hash = ?")) {
      const hash = String(b[0]);
      let c = 0;
      for (const r of this.groups.values()) {
        if (r.backup_code_hash === hash) c += 1;
      }
      return [{ c }];
    }
    if (q.startsWith("INSERT INTO crew_groups")) {
      const hasHash = q.includes("backup_code_hash");
      const isDefault = q.includes("VALUES (?, 1,") ? 1 : 0;
      if (isDefault === 1) {
        const row: RowObj = hasHash
          ? {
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
              backup_code_hash: b[5]!,
              headcount_limit: 0,
              block_over_limit: 0,
              status: "ACTIVE",
              created_at: b[6]!,
              updated_at: b[7]!
            }
          : {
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
        const row: RowObj = hasHash
          ? {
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
              backup_code_hash: b[8]!,
              headcount_limit: b[9]!,
              block_over_limit: b[10]!,
              status: "ACTIVE",
              created_at: b[11]!,
              updated_at: b[12]!
            }
          : {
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
    if (q.startsWith("UPDATE crew_groups SET backup_code_hash = ? WHERE group_id = ?")) {
      const r = this.groups.get(String(b[1]));
      if (r) r.backup_code_hash = b[0]!;
      return [];
    }
    if (q.startsWith("UPDATE crew_groups SET label = ?")) {
      const hasHash = q.includes("backup_code_hash = ?");
      const r = this.groups.get(String(b[hasHash ? 11 : 10]));
      if (r) {
        r.label = b[0]!;
        r.notes = b[1]!;
        r.contacts_json = b[2]!;
        r.grace_days = b[3]!;
        r.backup_code = b[4]!;
        r.backup_code_norm = b[5]!;
        if (hasHash) {
          r.backup_code_hash = b[6]!;
          r.headcount_limit = b[7]!;
          r.block_over_limit = b[8]!;
          r.status = b[9]!;
          r.updated_at = b[10]!;
        } else {
          r.headcount_limit = b[6]!;
          r.block_over_limit = b[7]!;
          r.status = b[8]!;
          r.updated_at = b[9]!;
        }
      }
      return [];
    }
    if (q.startsWith("UPDATE crew_groups SET active_version = ?")) {
      const hasHash = q.includes("backup_code_hash = ?");
      const r = this.groups.get(String(b[hasHash ? 9 : 8]));
      if (r) {
        r.active_version = b[0]!;
        r.grace_version = b[1] ?? null;
        r.grace_expires_at = b[2] ?? null;
        r.grace_days = b[3]!;
        r.rotated_at = b[4]!;
        r.backup_code = b[5]!;
        r.backup_code_norm = b[6]!;
        if (hasHash) {
          r.backup_code_hash = b[7]!;
          r.updated_at = b[8]!;
        } else {
          r.updated_at = b[7]!;
        }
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
    if (
      q.startsWith(
        "DELETE FROM feedback_items WHERE id NOT IN (SELECT id FROM feedback_items ORDER BY created_at DESC LIMIT ?)"
      )
    ) {
      const keepLimit = Math.max(1, Number(b[0]) || 5000);
      const keepIds = new Set(
        Array.from(this.feedback.values())
          .sort((x, y) => Number(y.created_at) - Number(x.created_at))
          .slice(0, keepLimit)
          .map((r) => String(r.id))
      );
      for (const id of Array.from(this.feedback.keys())) {
        if (!keepIds.has(id)) this.feedback.delete(id);
      }
      return [];
    }
    if (q.startsWith("SELECT COUNT(*) as c FROM feedback_items WHERE status = 'OPEN'")) {
      let c = 0;
      for (const r of this.feedback.values()) if (r.status === "OPEN") c += 1;
      return [{ c }];
    }
    if (q.startsWith("SELECT status, COUNT(*) as c FROM feedback_items GROUP BY status")) {
      const counts = new Map<string, number>();
      for (const r of this.feedback.values()) {
        const st = String(r.status);
        counts.set(st, (counts.get(st) ?? 0) + 1);
      }
      return Array.from(counts.entries()).map(([status, c]) => ({ status, c }));
    }
    if (q.startsWith("SELECT * FROM feedback_items")) {
      let rows = Array.from(this.feedback.values());
      let bindIdx = 0;
      if (q.includes("status = ?")) {
        const st = String(b[bindIdx++]);
        rows = rows.filter((r) => String(r.status) === st);
      }
      if (q.includes("category = ?")) {
        const cat = String(b[bindIdx++]);
        rows = rows.filter((r) => String(r.category) === cat);
      }
      if (q.includes("created_at < ?")) {
        const curTs = Number(b[bindIdx++]);
        rows = rows.filter((r) => Number(r.created_at) < curTs);
      }
      rows.sort(
        (x, y) =>
          Number(y.created_at) - Number(x.created_at) ||
          String(y.id).localeCompare(String(x.id))
      );
      const limit = q.includes("LIMIT ?")
        ? Number(b[bindIdx++])
        : /LIMIT (\d+)/i.exec(q)
          ? Number(/LIMIT (\d+)/i.exec(q)![1])
          : 500;
      return rows.slice(0, limit).map((r) => ({ ...r }));
    }
    if (q.startsWith("UPDATE feedback_items SET status = ?, updated_at = ? WHERE id = ?")) {
      const r = this.feedback.get(String(b[2]));
      if (r) {
        r.status = b[0]!;
        r.updated_at = b[1]!;
      }
      return [];
    }
    if (q.startsWith("DELETE FROM feedback_items WHERE id = ?")) {
      this.feedback.delete(String(b[0]));
      return [];
    }
    if (q.startsWith("SELECT COUNT(*) as c FROM cost_entries WHERE status = 'UNSUBMITTED'")) {
      let c = 0;
      for (const r of this.costs.values()) if (r.status === "UNSUBMITTED") c += 1;
      return [{ c }];
    }
    if (q.startsWith("SELECT * FROM cost_entries")) {
      return Array.from(this.costs.values())
        .sort(
          (x, y) =>
            String(y.billing_month ?? "").localeCompare(String(x.billing_month ?? "")) ||
            String(y.billing_date ?? "").localeCompare(String(x.billing_date ?? "")) ||
            Number(y.updated_at ?? 0) - Number(x.updated_at ?? 0)
        )
        .slice(0, 200)
        .map((r) => ({ ...r }));
    }
    if (q.startsWith("INSERT OR REPLACE INTO cost_entries") || q.startsWith("INSERT INTO cost_entries")) {
      this.costs.set(String(b[0]), {
        id: b[0]!,
        billing_month: b[1]!,
        vendor: b[2]!,
        billing_date: b[3]!,
        invoice_ref: b[4]!,
        amount: b[5]!,
        status: b[6]!,
        notes: b[7]!,
        created_by: b[8]!,
        updated_at: b[9]!
      });
      return [];
    }
    if (q.startsWith("UPDATE cost_entries SET status = ?, updated_at = ? WHERE id = ?")) {
      const r = this.costs.get(String(b[2]));
      if (r) {
        r.status = b[0]!;
        r.updated_at = b[1]!;
      }
      return [];
    }
    if (q.startsWith("DELETE FROM cost_entries WHERE id = ?")) {
      this.costs.delete(String(b[0]));
      return [];
    }

    throw new Error(`UNRECOGNIZED_TEST_SQL: ${q}`);
  }
}
