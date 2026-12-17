import type { SqlRowObj } from "./test-sql-admin-tables";

export interface PortalSqlTablesStore {
  readonly orgs: Map<string, SqlRowObj>;
  readonly portalUsers: Map<string, SqlRowObj>;
  readonly orgSpaces: Map<string, SqlRowObj>;
  readonly orgSigningKeys: Map<string, SqlRowObj>;
  readonly orgAuditLog: Map<string, SqlRowObj>;
  readonly orgSsoConfigs: Map<string, SqlRowObj>;
  readonly ssoHandoffTickets: Map<string, SqlRowObj>;
}

export function createPortalSqlTablesStore(): PortalSqlTablesStore {
  return {
    orgs: new Map(),
    portalUsers: new Map(),
    orgSpaces: new Map(),
    orgSigningKeys: new Map(),
    orgAuditLog: new Map(),
    orgSsoConfigs: new Map(),
    ssoHandoffTickets: new Map()
  };
}

export function tryExecPortalSqlQuery(
  q: string,
  b: SqlStorageValue[],
  store: PortalSqlTablesStore
): SqlRowObj[] | null {
  // 1. orgs
  if (q === "SELECT * FROM orgs") {
    return Array.from(store.orgs.values()).map((r) => ({ ...r }));
  }
  if (q.startsWith("SELECT * FROM orgs ORDER BY created_at ASC")) {
    return Array.from(store.orgs.values())
      .sort((a, c) => Number(a.created_at) - Number(c.created_at))
      .map((r) => ({ ...r }));
  }
  if (q.startsWith("SELECT * FROM orgs WHERE org_id = ?")) {
    const r = store.orgs.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("INSERT INTO orgs")) {
    const row: SqlRowObj = {
      org_id: b[0]!,
      name: b[1]!,
      status: "ACTIVE",
      pack_release_policy: b[2]!,
      billing_hold: 0,
      send_template_json: "",
      created_at: b[3]!,
      updated_at: b[4]!
    };
    store.orgs.set(String(row.org_id), row);
    return [];
  }
  if (
    q.startsWith(
      "UPDATE orgs SET name = ?, status = ?, pack_release_policy = ?, billing_hold = ?, updated_at = ? WHERE org_id = ?"
    )
  ) {
    const r = store.orgs.get(String(b[5]));
    if (r) {
      r.name = b[0]!;
      r.status = b[1]!;
      r.pack_release_policy = b[2]!;
      r.billing_hold = b[3]!;
      r.updated_at = b[4]!;
    }
    return [];
  }
  if (q.startsWith("UPDATE orgs SET pack_release_policy = ?, updated_at = ? WHERE org_id = ?")) {
    const r = store.orgs.get(String(b[2]));
    if (r) {
      r.pack_release_policy = b[0]!;
      r.updated_at = b[1]!;
    }
    return [];
  }
  if (q.startsWith("UPDATE orgs SET send_template_json = ?, updated_at = ? WHERE org_id = ?")) {
    const r = store.orgs.get(String(b[2]));
    if (r) {
      r.send_template_json = b[0]!;
      r.updated_at = b[1]!;
    }
    return [];
  }
  if (q.startsWith("DELETE FROM orgs WHERE org_id = ?")) {
    store.orgs.delete(String(b[0]));
    return [];
  }

  // 2. portal_users
  if (q.startsWith("SELECT * FROM portal_users WHERE user_id = ?")) {
    const r = store.portalUsers.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("SELECT * FROM portal_users WHERE email = ?")) {
    const target = String(b[0]);
    for (const r of store.portalUsers.values()) {
      if (r.email === target) return [{ ...r }];
    }
    return [];
  }
  if (q.startsWith("SELECT * FROM portal_users WHERE invite_token_hash = ?")) {
    const target = String(b[0]);
    for (const r of store.portalUsers.values()) {
      if (r.invite_token_hash === target) return [{ ...r }];
    }
    return [];
  }
  if (q.startsWith("SELECT * FROM portal_users WHERE org_id = ? ORDER BY created_at ASC")) {
    const oid = String(b[0]);
    return Array.from(store.portalUsers.values())
      .filter((r) => r.org_id === oid)
      .sort((a, c) => Number(a.created_at) - Number(c.created_at))
      .map((r) => ({ ...r }));
  }
  if (q.startsWith("INSERT INTO portal_users")) {
    const row: SqlRowObj = {
      user_id: b[0]!,
      org_id: b[1]!,
      email: b[2]!,
      role: b[3]!,
      status: "INVITED",
      display_name: b[4]!,
      employee_number: b[5]!,
      auth_provider: "password_totp",
      external_subject_id: null,
      assigned_space_ids_json: b[6]!,
      password_hash: "",
      totp_secret_enc: b[7]!,
      last_totp_step: 0,
      fail_count: 0,
      locked_until: 0,
      session_version: 1,
      invite_token_hash: b[8]!,
      invite_expires_at: b[9]!,
      created_at: b[10]!,
      updated_at: b[11]!
    };
    store.portalUsers.set(String(row.user_id), row);
    return [];
  }
  if (
    q.startsWith(
      "UPDATE portal_users SET status = 'ACTIVE', display_name = ?, employee_number = ?, password_hash = ?, last_totp_step = ?, fail_count = 0, locked_until = 0, session_version = ?, invite_token_hash = '', invite_expires_at = 0, updated_at = ? WHERE user_id = ?"
    )
  ) {
    const r = store.portalUsers.get(String(b[6]));
    if (r) {
      r.status = "ACTIVE";
      r.display_name = b[0]!;
      r.employee_number = b[1]!;
      r.password_hash = b[2]!;
      r.last_totp_step = b[3]!;
      r.fail_count = 0;
      r.locked_until = 0;
      r.session_version = b[4]!;
      r.invite_token_hash = "";
      r.invite_expires_at = 0;
      r.updated_at = b[5]!;
    }
    return [];
  }
  if (
    q.startsWith(
      "UPDATE portal_users SET fail_count = ?, locked_until = ?, updated_at = ? WHERE user_id = ?"
    )
  ) {
    const r = store.portalUsers.get(String(b[3]));
    if (r) {
      r.fail_count = b[0]!;
      r.locked_until = b[1]!;
      r.updated_at = b[2]!;
    }
    return [];
  }
  if (
    q.startsWith(
      "UPDATE portal_users SET last_totp_step = ?, fail_count = 0, locked_until = 0, updated_at = ? WHERE user_id = ?"
    )
  ) {
    const r = store.portalUsers.get(String(b[2]));
    if (r) {
      r.last_totp_step = b[0]!;
      r.fail_count = 0;
      r.locked_until = 0;
      r.updated_at = b[1]!;
    }
    return [];
  }
  if (
    q.startsWith(
      "UPDATE portal_users SET session_version = ?, updated_at = ? WHERE user_id = ?"
    )
  ) {
    const r = store.portalUsers.get(String(b[2]));
    if (r) {
      r.session_version = b[0]!;
      r.updated_at = b[1]!;
    }
    return [];
  }
  if (
    q.startsWith(
      "UPDATE portal_users SET role = ?, status = ?, display_name = ?, employee_number = ?, assigned_space_ids_json = ?, session_version = ?, updated_at = ? WHERE user_id = ?"
    )
  ) {
    const r = store.portalUsers.get(String(b[7]));
    if (r) {
      r.role = b[0]!;
      r.status = b[1]!;
      r.display_name = b[2]!;
      r.employee_number = b[3]!;
      r.assigned_space_ids_json = b[4]!;
      r.session_version = b[5]!;
      r.updated_at = b[6]!;
    }
    return [];
  }
  if (
    q.startsWith(
      "UPDATE portal_users SET status = ?, session_version = ?, updated_at = ? WHERE user_id = ?"
    )
  ) {
    const r = store.portalUsers.get(String(b[3]));
    if (r) {
      r.status = b[0]!;
      r.session_version = b[1]!;
      r.updated_at = b[2]!;
    }
    return [];
  }
  if (
    q.startsWith(
      "UPDATE portal_users SET status = 'INVITED', password_hash = '', totp_secret_enc = ?, last_totp_step = 0, fail_count = 0, locked_until = 0, session_version = ?, invite_token_hash = ?, invite_expires_at = ?, updated_at = ? WHERE user_id = ?"
    )
  ) {
    const r = store.portalUsers.get(String(b[5]));
    if (r) {
      r.status = "INVITED";
      r.password_hash = "";
      r.totp_secret_enc = b[0]!;
      r.last_totp_step = 0;
      r.fail_count = 0;
      r.locked_until = 0;
      r.session_version = b[1]!;
      r.invite_token_hash = b[2]!;
      r.invite_expires_at = b[3]!;
      r.updated_at = b[4]!;
    }
    return [];
  }
  if (
    q.startsWith(
      "UPDATE portal_users SET status = 'ACTIVE', role = ?, display_name = ?, auth_provider = 'oidc_sso', external_subject_id = ?, fail_count = 0, locked_until = 0, session_version = ?, invite_token_hash = '', invite_expires_at = 0, updated_at = ? WHERE user_id = ?"
    )
  ) {
    const r = store.portalUsers.get(String(b[5]));
    if (r) {
      r.status = "ACTIVE";
      r.role = b[0]!;
      r.display_name = b[1]!;
      r.auth_provider = "oidc_sso";
      r.external_subject_id = b[2]!;
      r.fail_count = 0;
      r.locked_until = 0;
      r.session_version = b[3]!;
      r.invite_token_hash = "";
      r.invite_expires_at = 0;
      r.updated_at = b[4]!;
    }
    return [];
  }
  if (q.startsWith("DELETE FROM portal_users WHERE org_id = ?")) {
    const oid = String(b[0]);
    for (const [uid, r] of store.portalUsers.entries()) {
      if (r.org_id === oid) store.portalUsers.delete(uid);
    }
    return [];
  }

  // 3. org_spaces
  if (q === "SELECT * FROM org_spaces") {
    return Array.from(store.orgSpaces.values()).map((r) => ({ ...r }));
  }
  if (q.startsWith("SELECT * FROM org_spaces WHERE space_id = ?")) {
    const r = store.orgSpaces.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("SELECT * FROM org_spaces WHERE org_id = ? ORDER BY assigned_at ASC")) {
    const oid = String(b[0]);
    return Array.from(store.orgSpaces.values())
      .filter((r) => r.org_id === oid)
      .sort((a, c) => Number(a.assigned_at) - Number(c.assigned_at))
      .map((r) => ({ ...r }));
  }
  if (q.startsWith("INSERT INTO org_spaces")) {
    store.orgSpaces.set(String(b[0]), {
      space_id: b[0]!,
      org_id: b[1]!,
      rotation_timestamps_json: "[]",
      freeze_new_scans: 0,
      assigned_at: b[2]!
    });
    return [];
  }
  if (q.startsWith("UPDATE org_spaces SET rotation_timestamps_json = ? WHERE space_id = ?")) {
    const r = store.orgSpaces.get(String(b[1]));
    if (r) r.rotation_timestamps_json = b[0]!;
    return [];
  }
  if (q.startsWith("UPDATE org_spaces SET freeze_new_scans = ? WHERE space_id = ?")) {
    const r = store.orgSpaces.get(String(b[1]));
    if (r) r.freeze_new_scans = b[0]!;
    return [];
  }
  if (q.startsWith("DELETE FROM org_spaces WHERE space_id = ?")) {
    store.orgSpaces.delete(String(b[0]));
    return [];
  }
  if (q.startsWith("DELETE FROM org_spaces WHERE org_id = ?")) {
    const oid = String(b[0]);
    for (const [sid, r] of store.orgSpaces.entries()) {
      if (r.org_id === oid) store.orgSpaces.delete(sid);
    }
    return [];
  }

  // 4. org_signing_keys
  if (q.startsWith("SELECT * FROM org_signing_keys WHERE org_id = ? ORDER BY created_at DESC")) {
    const oid = String(b[0]);
    return Array.from(store.orgSigningKeys.values())
      .filter((r) => r.org_id === oid)
      .sort((a, c) => Number(c.created_at) - Number(a.created_at))
      .map((r) => ({ ...r }));
  }
  if (
    q.startsWith(
      "UPDATE org_signing_keys SET status = 'RETIRED', private_key_pkcs8_enc = '', retired_at = ? WHERE key_id = ?"
    )
  ) {
    const r = store.orgSigningKeys.get(String(b[1]));
    if (r) {
      r.status = "RETIRED";
      r.private_key_pkcs8_enc = "";
      r.retired_at = b[0]!;
    }
    return [];
  }
  if (q.startsWith("INSERT INTO org_signing_keys")) {
    store.orgSigningKeys.set(String(b[0]), {
      key_id: b[0]!,
      org_id: b[1]!,
      status: "ACTIVE",
      public_key_spki_b64: b[2]!,
      private_key_pkcs8_enc: b[3]!,
      created_at: b[4]!,
      retired_at: null
    });
    return [];
  }
  if (q.startsWith("DELETE FROM org_signing_keys WHERE org_id = ?")) {
    const oid = String(b[0]);
    for (const [kid, r] of store.orgSigningKeys.entries()) {
      if (r.org_id === oid) store.orgSigningKeys.delete(kid);
    }
    return [];
  }

  // 5. org_audit_log
  if (q.startsWith("DELETE FROM org_audit_log WHERE created_at < ?")) {
    const cutoff = Number(b[0]);
    for (const [eid, r] of store.orgAuditLog.entries()) {
      if (Number(r.created_at) < cutoff) store.orgAuditLog.delete(eid);
    }
    return [];
  }
  if (q.startsWith("INSERT INTO org_audit_log")) {
    store.orgAuditLog.set(String(b[0]), {
      event_id: b[0]!,
      org_id: b[1]!,
      actor_id: b[2]!,
      actor_email: b[3]!,
      actor_role: b[4]!,
      action: b[5]!,
      target_id: b[6]!,
      meta_json: b[7]!,
      created_at: b[8]!
    });
    return [];
  }
  if (
    q.startsWith(
      "SELECT * FROM org_audit_log WHERE org_id = ? ORDER BY created_at DESC LIMIT ?"
    )
  ) {
    const oid = String(b[0]);
    const limit = Number(b[1]) || 250;
    return Array.from(store.orgAuditLog.values())
      .filter((r) => r.org_id === oid)
      .sort((a, c) => Number(c.created_at) - Number(a.created_at))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  if (q.startsWith("DELETE FROM org_audit_log WHERE org_id = ?")) {
    const oid = String(b[0]);
    for (const [eid, r] of store.orgAuditLog.entries()) {
      if (r.org_id === oid) store.orgAuditLog.delete(eid);
    }
    return [];
  }

  // 6. org_sso_configs & sso_handoff_tickets
  if (q === "SELECT * FROM org_sso_configs") {
    return Array.from(store.orgSsoConfigs.values()).map((r) => ({ ...r }));
  }
  if (q.startsWith("SELECT * FROM org_sso_configs WHERE org_id = ?")) {
    const r = store.orgSsoConfigs.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("INSERT OR REPLACE INTO org_sso_configs")) {
    store.orgSsoConfigs.set(String(b[0]), {
      org_id: b[0]!,
      enabled: b[1]!,
      enforce_sso: b[2]!,
      verified_domains_json: b[3]!,
      pending_domains_json: b[4]!,
      issuer_url: b[5]!,
      client_id: b[6]!,
      encrypted_client_secret: b[7]!,
      secret_expires_at: b[8]!,
      role_group_map_json: b[9]!,
      last_tested_at: b[10]!,
      updated_at: b[11]!
    });
    return [];
  }
  if (q.startsWith("DELETE FROM org_sso_configs WHERE org_id = ?")) {
    store.orgSsoConfigs.delete(String(b[0]));
    return [];
  }
  if (q.startsWith("SELECT * FROM sso_handoff_tickets WHERE ticket_hash = ?")) {
    const r = store.ssoHandoffTickets.get(String(b[0]));
    return r ? [{ ...r }] : [];
  }
  if (q.startsWith("INSERT INTO sso_handoff_tickets")) {
    store.ssoHandoffTickets.set(String(b[0]), {
      ticket_hash: b[0]!,
      org_id: b[1]!,
      user_id: b[2]!,
      ttl_hours: b[3]!,
      expires_at: b[4]!
    });
    return [];
  }
  if (q.startsWith("DELETE FROM sso_handoff_tickets WHERE expires_at < ?")) {
    const cutoff = Number(b[0]);
    for (const [th, r] of store.ssoHandoffTickets.entries()) {
      if (Number(r.expires_at) < cutoff) store.ssoHandoffTickets.delete(th);
    }
    return [];
  }
  if (q.startsWith("DELETE FROM sso_handoff_tickets WHERE ticket_hash = ?")) {
    store.ssoHandoffTickets.delete(String(b[0]));
    return [];
  }
  if (q.startsWith("DELETE FROM sso_handoff_tickets WHERE org_id = ?")) {
    const oid = String(b[0]);
    for (const [th, r] of store.ssoHandoffTickets.entries()) {
      if (r.org_id === oid) store.ssoHandoffTickets.delete(th);
    }
    return [];
  }

  return null;
}
