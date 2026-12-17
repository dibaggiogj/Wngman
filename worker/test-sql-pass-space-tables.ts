import type { SqlRowObj } from "./test-sql-admin-tables";

export interface PassSpaceSqlTablesStore {
  readonly passes: Map<string, SqlRowObj>;
  readonly passDevices: Map<string, SqlRowObj>;
  readonly passLinkTokens: Map<string, SqlRowObj>;
  readonly trialSettings: Map<number, SqlRowObj>;
  readonly powNonces: Map<string, SqlRowObj>;
  readonly crewSpaceMeta: Map<string, SqlRowObj>;
  readonly spaceMembers: Map<string, SqlRowObj>;
  readonly spaceJoinEvents: Map<string, SqlRowObj>;
  readonly passActiveSpace: Map<string, SqlRowObj>;
}

export function createPassSpaceSqlTablesStore(): PassSpaceSqlTablesStore {
  return {
    passes: new Map(),
    passDevices: new Map(),
    passLinkTokens: new Map(),
    trialSettings: new Map(),
    powNonces: new Map(),
    crewSpaceMeta: new Map(),
    spaceMembers: new Map(),
    spaceJoinEvents: new Map(),
    passActiveSpace: new Map()
  };
}

export function tryExecPassSpaceSqlQuery(
  q: string,
  b: SqlStorageValue[],
  store: PassSpaceSqlTablesStore
): SqlRowObj[] | null {
  // 1. trial_settings
  if (q.startsWith("SELECT * FROM trial_settings WHERE id = 1")) {
    const r = store.trialSettings.get(1);
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("INSERT OR REPLACE INTO trial_settings")) {
    store.trialSettings.set(1, {
      id: 1,
      duration_days: b[0]!,
      space_join_velocity_cap_30d: b[1]!,
      paid_first_threshold_pct: b[2]!,
      updated_at: b[3]!
    });
    return [];
  }

  // 2. pow_nonces
  if (q.startsWith("DELETE FROM pow_nonces WHERE expires_at < ?")) {
    const cutoff = Number(b[0]);
    for (const [id, r] of store.powNonces.entries()) {
      if (Number(r.expires_at) < cutoff) store.powNonces.delete(id);
    }
    return [];
  }
  if (q.startsWith("SELECT challenge_id FROM pow_nonces WHERE challenge_id = ?")) {
    const r = store.powNonces.get(String(b[0]));
    return r ? [{ challenge_id: r.challenge_id! }] : [];
  }
  if (q.startsWith("INSERT INTO pow_nonces")) {
    store.powNonces.set(String(b[0]), {
      challenge_id: b[0]!,
      expires_at: b[1]!
    });
    return [];
  }

  // 3. passes
  if (q.startsWith("SELECT * FROM passes WHERE pass_id = ?")) {
    const r = store.passes.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("SELECT * FROM passes WHERE anchor_hash = ? LIMIT 1")) {
    const target = String(b[0]);
    for (const r of store.passes.values()) {
      if (r.anchor_hash === target) return [{ ...r }];
    }
    return [];
  }
  if (
    q.startsWith(
      "SELECT pass_type, COUNT(*) as c FROM passes WHERE status = 'active' AND expires_at > ? GROUP BY pass_type"
    )
  ) {
    const now = Number(b[0]);
    const counts = new Map<string, number>();
    for (const r of store.passes.values()) {
      if (r.status === "active" && Number(r.expires_at) > now) {
        const pt = String(r.pass_type);
        counts.set(pt, (counts.get(pt) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([pass_type, c]) => ({
      pass_type,
      c
    }));
  }
  if (q.startsWith("INSERT INTO passes")) {
    const row: SqlRowObj = {
      pass_id: b[0]!,
      pass_type: b[1]!,
      status: b[2]!,
      active_space_id: b[3]!,
      pass_ver: b[4]!,
      expires_at: b[5]!,
      created_at: b[6]!,
      updated_at: b[7]!,
      sponsored_group_id: b[8] ?? null,
      anchor_hash: b[9] ?? null
    };
    store.passes.set(String(row.pass_id), row);
    return [];
  }
  if (
    q.startsWith(
      "UPDATE passes SET status = ?, pass_ver = ?, updated_at = ? WHERE pass_id = ?"
    )
  ) {
    const r = store.passes.get(String(b[3]));
    if (r) {
      r.status = b[0]!;
      r.pass_ver = b[1]!;
      r.updated_at = b[2]!;
    }
    return [];
  }
  if (
    q.startsWith(
      "UPDATE passes SET expires_at = ?, updated_at = ? WHERE pass_id = ?"
    )
  ) {
    const r = store.passes.get(String(b[2]));
    if (r) {
      r.expires_at = b[0]!;
      r.updated_at = b[1]!;
    }
    return [];
  }

  // 4. pass_devices
  if (q.startsWith("SELECT * FROM pass_devices WHERE pass_id = ?")) {
    const pid = String(b[0]);
    const out: SqlRowObj[] = [];
    for (const r of store.passDevices.values()) {
      if (r.pass_id === pid) out.push({ ...r });
    }
    return out;
  }
  if (q.startsWith("SELECT * FROM pass_devices WHERE anchor_hash = ? LIMIT 1")) {
    const ah = String(b[0]);
    for (const r of store.passDevices.values()) {
      if (r.anchor_hash === ah) return [{ ...r }];
    }
    return [];
  }
  if (q.startsWith("INSERT OR REPLACE INTO pass_devices")) {
    const pid = String(b[0]);
    const did = String(b[1]);
    store.passDevices.set(`${pid}:${did}`, {
      pass_id: pid,
      device_id: did,
      anchor_hash: b[2]!,
      linked_at: b[3]!,
      last_seen_at: b[4]!
    });
    return [];
  }
  if (
    q.startsWith(
      "DELETE FROM pass_devices WHERE pass_id = ? AND device_id = ?"
    )
  ) {
    store.passDevices.delete(`${String(b[0])}:${String(b[1])}`);
    return [];
  }
  if (q.startsWith("DELETE FROM pass_devices WHERE pass_id = ?")) {
    const pid = String(b[0]);
    for (const [k, r] of store.passDevices.entries()) {
      if (r.pass_id === pid) store.passDevices.delete(k);
    }
    return [];
  }

  // 5. pass_link_tokens
  if (
    q.startsWith(
      "DELETE FROM pass_link_tokens WHERE expires_at < ? AND used_at IS NULL"
    )
  ) {
    const cutoff = Number(b[0]);
    for (const [k, r] of store.passLinkTokens.entries()) {
      if (r.used_at === null && Number(r.expires_at) < cutoff) {
        store.passLinkTokens.delete(k);
      }
    }
    return [];
  }
  if (q.startsWith("SELECT * FROM pass_link_tokens WHERE token_hash = ?")) {
    const r = store.passLinkTokens.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("INSERT INTO pass_link_tokens")) {
    store.passLinkTokens.set(String(b[0]), {
      token_hash: b[0]!,
      pass_id: b[1]!,
      issued_by_device: b[2]!,
      expires_at: b[3]!,
      used_at: null
    });
    return [];
  }
  if (
    q.startsWith("UPDATE pass_link_tokens SET used_at = ? WHERE token_hash = ?")
  ) {
    const r = store.passLinkTokens.get(String(b[1]));
    if (r) r.used_at = b[0]!;
    return [];
  }

  // 6. crew_space_meta (CrewSpaceDO)
  if (q.startsWith("SELECT * FROM crew_space_meta LIMIT 1")) {
    const first = store.crewSpaceMeta.values().next().value;
    return first ? [{ ...first }] : [];
  }
  if (q.startsWith("INSERT OR REPLACE INTO crew_space_meta")) {
    const row: SqlRowObj = {
      space_id: b[0]!,
      space_type: b[1]!,
      name: b[2]!,
      creator_pass_id: b[3]!,
      space_ver: b[4]!,
      invite_hash: b[5]!,
      prev_invite_hash: b[6] ?? null,
      grace_until: b[7] ?? null,
      frozen: b[8]!,
      created_at: b[9]!,
      updated_at: b[10]!
    };
    store.crewSpaceMeta.set(String(row.space_id), row);
    return [];
  }
  if (q.startsWith("UPDATE crew_space_meta SET space_ver = ?")) {
    const r = store.crewSpaceMeta.get(String(b[5]));
    if (r) {
      r.space_ver = b[0]!;
      r.invite_hash = b[1]!;
      r.prev_invite_hash = b[2] ?? null;
      r.grace_until = b[3] ?? null;
      r.updated_at = b[4]!;
    }
    return [];
  }

  // 7. space_members & space_join_events (CrewSpaceDO)
  if (q.startsWith("SELECT * FROM space_members WHERE pass_id = ?")) {
    const r = store.spaceMembers.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("SELECT COUNT(*) as c FROM space_members")) {
    return [{ c: store.spaceMembers.size }];
  }
  if (q.startsWith("INSERT OR REPLACE INTO space_members")) {
    store.spaceMembers.set(String(b[0]), {
      pass_id: b[0]!,
      role: b[1]!,
      joined_at: b[2]!
    });
    return [];
  }
  if (q.startsWith("DELETE FROM space_members WHERE pass_id = ?")) {
    store.spaceMembers.delete(String(b[0]));
    return [];
  }
  if (q.startsWith("DELETE FROM space_join_events WHERE joined_at < ?")) {
    const cutoff = Number(b[0]);
    for (const [k, r] of store.spaceJoinEvents.entries()) {
      if (Number(r.joined_at) < cutoff) store.spaceJoinEvents.delete(k);
    }
    return [];
  }
  if (q.startsWith("SELECT * FROM space_join_events WHERE pass_id = ?")) {
    const r = store.spaceJoinEvents.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("SELECT COUNT(*) as c FROM space_join_events")) {
    return [{ c: store.spaceJoinEvents.size }];
  }
  if (q.startsWith("INSERT OR REPLACE INTO space_join_events")) {
    store.spaceJoinEvents.set(String(b[0]), {
      pass_id: b[0]!,
      joined_at: b[1]!
    });
    return [];
  }

  // 8. pass_active_space (CrewSpaceDO personal shard)
  if (q.startsWith("SELECT * FROM pass_active_space WHERE pass_id = ?")) {
    const r = store.passActiveSpace.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("INSERT OR REPLACE INTO pass_active_space")) {
    store.passActiveSpace.set(String(b[0]), {
      pass_id: b[0]!,
      active_space_id: b[1]!,
      space_type: b[2]!,
      space_ver: b[3]!,
      updated_at: b[4]!
    });
    return [];
  }

  return null;
}
