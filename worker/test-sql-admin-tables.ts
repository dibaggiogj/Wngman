export type SqlRowObj = Record<string, SqlStorageValue>;

export interface AdminSqlTablesStore {
  readonly groups: Map<string, SqlRowObj>;
  readonly devices: Map<string, SqlRowObj>;
  readonly feedback: Map<string, SqlRowObj>;
  readonly costs: Map<string, SqlRowObj>;
}

export function tryExecAdminSqlQuery(
  q: string,
  b: SqlStorageValue[],
  store: AdminSqlTablesStore
): SqlRowObj[] | null {
  // crew_groups
  if (q.startsWith("SELECT * FROM crew_groups WHERE is_default = 1")) {
    for (const r of store.groups.values()) {
      if (r.is_default === 1) return [{ ...r }];
    }
    return [];
  }
  if (q.startsWith("SELECT * FROM crew_groups ORDER BY created_at ASC LIMIT 1")) {
    const sorted = Array.from(store.groups.values()).sort(
      (x, y) => Number(x.created_at) - Number(y.created_at)
    );
    return sorted[0] ? [{ ...sorted[0] }] : [];
  }
  if (q.startsWith("SELECT * FROM crew_groups ORDER BY is_default DESC")) {
    return Array.from(store.groups.values())
      .sort(
        (x, y) =>
          Number(y.is_default) - Number(x.is_default) ||
          Number(x.created_at) - Number(y.created_at)
      )
      .map((r) => ({ ...r }));
  }
  if (q.startsWith("SELECT * FROM crew_groups WHERE group_id = ?")) {
    const r = store.groups.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("SELECT * FROM crew_groups WHERE backup_code_hash = ?")) {
    const hash = String(b[0]);
    for (const r of store.groups.values()) {
      if (r.backup_code_hash === hash) return [{ ...r }];
    }
    return [];
  }
  if (q === "SELECT * FROM crew_groups") {
    return Array.from(store.groups.values()).map((r) => ({ ...r }));
  }
  if (q.startsWith("SELECT COUNT(*) as c FROM crew_groups WHERE group_id = ?")) {
    return [{ c: store.groups.has(String(b[0])) ? 1 : 0 }];
  }
  if (
    q.startsWith(
      "SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_norm = ? AND group_id != ?"
    )
  ) {
    const norm = String(b[0]);
    const excludeId = String(b[1]);
    let c = 0;
    for (const r of store.groups.values()) {
      if (r.backup_code_norm === norm && r.group_id !== excludeId) c += 1;
    }
    return [{ c }];
  }
  if (q.startsWith("SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_norm = ?")) {
    const norm = String(b[0]);
    let c = 0;
    for (const r of store.groups.values()) {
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
    for (const r of store.groups.values()) {
      if (r.backup_code_hash === hash && r.group_id !== excludeId) c += 1;
    }
    return [{ c }];
  }
  if (q.startsWith("SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_hash = ?")) {
    const hash = String(b[0]);
    let c = 0;
    for (const r of store.groups.values()) {
      if (r.backup_code_hash === hash) c += 1;
    }
    return [{ c }];
  }
  if (q.startsWith("INSERT INTO crew_groups")) {
    const hasHash = q.includes("backup_code_hash");
    const isDefault = q.includes("VALUES (?, 1,") ? 1 : 0;
    if (isDefault === 1) {
      const row: SqlRowObj = hasHash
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
      store.groups.set(String(row.group_id), row);
    } else {
      const row: SqlRowObj = hasHash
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
      store.groups.set(String(row.group_id), row);
    }
    return [];
  }
  if (q.startsWith("UPDATE crew_groups SET is_default = 1 WHERE group_id = ?")) {
    const r = store.groups.get(String(b[0]));
    if (r) r.is_default = 1;
    return [];
  }
  if (q.startsWith("UPDATE crew_groups SET backup_code_hash = ? WHERE group_id = ?")) {
    const r = store.groups.get(String(b[1]));
    if (r) r.backup_code_hash = b[0]!;
    return [];
  }
  if (q.startsWith("UPDATE crew_groups SET label = ?")) {
    const hasHash = q.includes("backup_code_hash = ?");
    const r = store.groups.get(String(b[hasHash ? 11 : 10]));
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
    const r = store.groups.get(String(b[hasHash ? 9 : 8]));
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
    const r = store.groups.get(String(b[1]));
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
    for (const [k, r] of store.devices.entries()) {
      if (Number(r.last_seen_at) < cutoff) store.devices.delete(k);
    }
    return [];
  }
  if (q.startsWith("SELECT group_id, COUNT(*) as c FROM crew_group_devices GROUP BY group_id")) {
    const counts = new Map<string, number>();
    for (const r of store.devices.values()) {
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
    return [{ c: store.devices.has(key) ? 1 : 0 }];
  }
  if (q.startsWith("SELECT COUNT(*) as c FROM crew_group_devices WHERE group_id = ?")) {
    const gid = String(b[0]);
    let c = 0;
    for (const r of store.devices.values()) {
      if (r.group_id === gid) c += 1;
    }
    return [{ c }];
  }
  if (q.startsWith("INSERT OR REPLACE INTO crew_group_devices")) {
    const gid = String(b[0]);
    const did = String(b[1]);
    store.devices.set(`${gid}:${did}`, {
      group_id: gid,
      device_id: did,
      last_seen_at: b[2]!
    });
    return [];
  }

  // feedback_items & cost_entries
  if (q.startsWith("INSERT INTO feedback_items")) {
    store.feedback.set(String(b[0]), {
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
      Array.from(store.feedback.values())
        .sort((x, y) => Number(y.created_at) - Number(x.created_at))
        .slice(0, keepLimit)
        .map((r) => String(r.id))
    );
    for (const id of Array.from(store.feedback.keys())) {
      if (!keepIds.has(id)) store.feedback.delete(id);
    }
    return [];
  }
  if (q.startsWith("SELECT COUNT(*) as c FROM feedback_items WHERE status = 'OPEN'")) {
    let c = 0;
    for (const r of store.feedback.values()) if (r.status === "OPEN") c += 1;
    return [{ c }];
  }
  if (q.startsWith("SELECT status, COUNT(*) as c FROM feedback_items GROUP BY status")) {
    const counts = new Map<string, number>();
    for (const r of store.feedback.values()) {
      const st = String(r.status);
      counts.set(st, (counts.get(st) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([status, c]) => ({ status, c }));
  }
  if (q.startsWith("SELECT * FROM feedback_items")) {
    let rows = Array.from(store.feedback.values());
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
    const r = store.feedback.get(String(b[2]));
    if (r) {
      r.status = b[0]!;
      r.updated_at = b[1]!;
    }
    return [];
  }
  if (q.startsWith("DELETE FROM feedback_items WHERE id = ?")) {
    store.feedback.delete(String(b[0]));
    return [];
  }
  if (q.startsWith("SELECT COUNT(*) as c FROM cost_entries WHERE status = 'UNSUBMITTED'")) {
    let c = 0;
    for (const r of store.costs.values()) if (r.status === "UNSUBMITTED") c += 1;
    return [{ c }];
  }
  if (q.startsWith("SELECT * FROM cost_entries")) {
    return Array.from(store.costs.values())
      .sort(
        (x, y) =>
          String(y.billing_month ?? "").localeCompare(String(x.billing_month ?? "")) ||
          String(y.billing_date ?? "").localeCompare(String(x.billing_date ?? "")) ||
          Number(y.updated_at ?? 0) - Number(x.updated_at ?? 0)
      )
      .slice(0, 200)
      .map((r) => ({ ...r }));
  }
  if (
    q.startsWith("INSERT OR REPLACE INTO cost_entries") ||
    q.startsWith("INSERT INTO cost_entries")
  ) {
    store.costs.set(String(b[0]), {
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
    const r = store.costs.get(String(b[2]));
    if (r) {
      r.status = b[0]!;
      r.updated_at = b[1]!;
    }
    return [];
  }
  if (q.startsWith("DELETE FROM cost_entries WHERE id = ?")) {
    store.costs.delete(String(b[0]));
    return [];
  }

  return null;
}
