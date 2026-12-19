import { DEFAULT_SEND_TEMPLATE, type CrewGroupsRepo } from "./crew-groups";
import {
  SPACE_ROTATION_MAX_PER_24H,
  SPACE_ROTATION_WINDOW_MS,
  appendOrgAuditEvent,
  buildOrgTrustAnchorFromKeys,
  getActiveOrgSigningKeyRow,
  initPortalKeyAndAuditTables,
  listOrgAuditEvents,
  provisionOrRotateOrgSigningKey,
  serializeOrgAuditCsv,
  type OrgAuditEventDto
} from "./do-portal-keys";
import {
  formatAdminOrgSsoSummaryDto,
  initPortalSsoTables,
  type AdminOrgSsoSummaryDto
} from "./do-portal-sso";
import {
  executeAcceptPortalInvite,
  executeAuthenticatePortalUser,
  executeBreakGlassResetUser,
  executeCreatePortalInvite,
  executeInspectPortalInvite,
  executeUpdateUserByOrgAdmin,
  formatPortalAuditorDisplay,
  formatPortalUserDto,
  listPortalOrgUsers,
  queryPortalUserByEmail,
  queryPortalUserById,
  type PortalUserDto,
  type PortalUserOpsContext,
  type PortalUserSqlRow
} from "./do-portal-users";
import { generatePortalOpaqueId, signCanonicalPackAuditEcdsa } from "./portal-crypto";
import type {
  AdminCrewGroupRecord,
  OrgStatus,
  OrgTrustAnchorDto,
  PackReleasePolicy,
  PortalRole,
  SendTemplateRecord
} from "./types";

export { formatPortalAuditorDisplay, type PortalUserDto, type PortalUserSqlRow };

export interface OrgSqlRow extends Record<string, SqlStorageValue> {
  org_id: string;
  name: string;
  status: string;
  pack_release_policy: string;
  billing_hold: number;
  send_template_json: string;
  created_at: number;
  updated_at: number;
}

export interface OrgSpaceSqlRow extends Record<string, SqlStorageValue> {
  space_id: string;
  org_id: string;
  rotation_timestamps_json: string;
  freeze_new_scans: number;
  assigned_at: number;
}

export interface PortalOrgDto {
  readonly orgId: string;
  readonly name: string;
  readonly status: OrgStatus;
  readonly packReleasePolicy: PackReleasePolicy;
  readonly billingHold: boolean;
  readonly sendTemplate: SendTemplateRecord;
  readonly spaceIds: readonly string[];
  readonly trust: OrgTrustAnchorDto;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PortalSpaceSummaryDto extends AdminCrewGroupRecord {
  readonly freezeNewScans: boolean;
  readonly rotationsLast24h: number;
}

function parseSendTemplateJson(raw: string): SendTemplateRecord {
  if (!raw) return DEFAULT_SEND_TEMPLATE;
  try {
    const p = JSON.parse(raw) as Partial<SendTemplateRecord>;
    if (typeof p.subject === "string" && typeof p.body === "string") {
      return {
        subject: p.subject,
        body: p.body,
        updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : 0
      };
    }
  } catch {
    // Fallback
  }
  return DEFAULT_SEND_TEMPLATE;
}

function parseRotationTimestamps(raw: string, nowMs: number): number[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((n) => Number(n))
      .filter((n) => Number.isFinite(n) && nowMs - n < SPACE_ROTATION_WINDOW_MS);
  } catch {
    return [];
  }
}

export class PortalRepo {
  public readonly sql: SqlStorage;

  public static initSchema(sql: SqlStorage): void {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS orgs (
        org_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        pack_release_policy TEXT NOT NULL DEFAULT 'STRICT_QA_AUDIT',
        billing_hold INTEGER NOT NULL DEFAULT 0,
        send_template_json TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS portal_users (
        user_id TEXT PRIMARY KEY,
        org_id TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'INVITED',
        display_name TEXT NOT NULL DEFAULT '',
        employee_number TEXT NOT NULL DEFAULT '',
        auth_provider TEXT NOT NULL DEFAULT 'password_totp',
        external_subject_id TEXT,
        assigned_space_ids_json TEXT NOT NULL DEFAULT '[]',
        password_hash TEXT NOT NULL DEFAULT '',
        totp_secret_enc TEXT NOT NULL DEFAULT '',
        last_totp_step INTEGER NOT NULL DEFAULT 0,
        fail_count INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER NOT NULL DEFAULT 0,
        session_version INTEGER NOT NULL DEFAULT 1,
        invite_token_hash TEXT NOT NULL DEFAULT '',
        invite_expires_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_portal_users_org ON portal_users(org_id);
      CREATE INDEX IF NOT EXISTS idx_portal_users_invite ON portal_users(invite_token_hash);
      CREATE TABLE IF NOT EXISTS org_spaces (
        space_id TEXT PRIMARY KEY,
        org_id TEXT NOT NULL,
        rotation_timestamps_json TEXT NOT NULL DEFAULT '[]',
        freeze_new_scans INTEGER NOT NULL DEFAULT 0,
        assigned_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_org_spaces_org ON org_spaces(org_id);
    `);
    initPortalKeyAndAuditTables(sql);
    initPortalSsoTables(sql);
  }

  public constructor(sql: SqlStorage, options?: { readonly skipSchemaInit?: boolean }) {
    this.sql = sql;
    if (!options?.skipSchemaInit) {
      PortalRepo.initSchema(this.sql);
    }
  }

  private userCtx(): PortalUserOpsContext {
    return {
      sql: this.sql,
      getOrgRow: (id) => this.getOrgRow(id),
      formatOrgDto: (r) => this.formatOrgDto(r),
      listOrgSpaceIds: (id) => this.listOrgSpaceRows(id).map((s) => s.space_id)
    };
  }

  public getOrgRow(orgId: string): OrgSqlRow | undefined {
    return this.sql.exec<OrgSqlRow>("SELECT * FROM orgs WHERE org_id = ?", orgId).toArray()[0];
  }

  public getUserById(userId: string): PortalUserSqlRow | undefined {
    return queryPortalUserById(this.sql, userId);
  }

  public getUserByEmail(emailRaw: string): PortalUserSqlRow | undefined {
    return queryPortalUserByEmail(this.sql, emailRaw);
  }

  public formatUserDto(row: PortalUserSqlRow): PortalUserDto {
    return formatPortalUserDto(row);
  }

  public getOrgSpaceRow(spaceId: string): OrgSpaceSqlRow | undefined {
    return this.sql
      .exec<OrgSpaceSqlRow>("SELECT * FROM org_spaces WHERE space_id = ?", spaceId)
      .toArray()[0];
  }

  public listOrgSpaceRows(orgId: string): OrgSpaceSqlRow[] {
    return this.sql
      .exec<OrgSpaceSqlRow>(
        "SELECT * FROM org_spaces WHERE org_id = ? ORDER BY assigned_at ASC",
        orgId
      )
      .toArray();
  }

  public listOrgUsers(orgId: string): PortalUserDto[] {
    return listPortalOrgUsers(this.sql, orgId);
  }

  public listActiveOrgAdminEmails(orgId: string): string[] {
    return this.listOrgUsers(orgId)
      .filter((u) => u.role === "ORG_ADMIN" && u.status === "ACTIVE")
      .map((u) => u.email);
  }

  public formatOrgDto(row: OrgSqlRow): PortalOrgDto {
    const spaces = this.listOrgSpaceRows(row.org_id).map((s) => s.space_id);
    const policy: PackReleasePolicy =
      row.pack_release_policy === "STREAMLINED" ? "STREAMLINED" : "STRICT_QA_AUDIT";
    return {
      orgId: row.org_id,
      name: row.name,
      status: (row.status as OrgStatus) || "ACTIVE",
      packReleasePolicy: policy,
      billingHold: row.billing_hold === 1,
      sendTemplate: parseSendTemplateJson(row.send_template_json),
      spaceIds: spaces,
      trust: buildOrgTrustAnchorFromKeys({
        sql: this.sql,
        orgId: row.org_id,
        orgName: row.name,
        packReleasePolicy: policy
      }),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  public listAllOrgs(): Array<{
    readonly org: PortalOrgDto;
    readonly users: readonly PortalUserDto[];
    readonly sso: AdminOrgSsoSummaryDto;
  }> {
    return this.sql
      .exec<OrgSqlRow>("SELECT * FROM orgs ORDER BY created_at ASC")
      .toArray()
      .map((r) => ({
        org: this.formatOrgDto(r),
        users: this.listOrgUsers(r.org_id),
        sso: formatAdminOrgSsoSummaryDto(this.sql, r.org_id)
      }));
  }

  public getOrgTrustByGroupIdMap(): Map<
    string,
    { readonly orgStatus: OrgStatus; readonly trust: OrgTrustAnchorDto }
  > {
    const orgsById = new Map<string, PortalOrgDto>();
    for (const r of this.sql.exec<OrgSqlRow>("SELECT * FROM orgs").toArray()) {
      orgsById.set(r.org_id, this.formatOrgDto(r));
    }
    const out = new Map<
      string,
      { readonly orgStatus: OrgStatus; readonly trust: OrgTrustAnchorDto }
    >();
    for (const sp of this.sql.exec<OrgSpaceSqlRow>("SELECT * FROM org_spaces").toArray()) {
      const org = orgsById.get(sp.org_id);
      if (org) out.set(sp.space_id, { orgStatus: org.status, trust: org.trust });
    }
    return out;
  }

  public checkGroupOrgUnlockGate(
    groupIdRaw: string,
    deviceIdRaw: string | undefined
  ):
    | { readonly ok: true; readonly orgTrust: OrgTrustAnchorDto | null }
    | {
        readonly ok: false;
        readonly status: number;
        readonly code: string;
        readonly error: string;
      } {
    const groupId = groupIdRaw.trim().toUpperCase();
    const sp = this.getOrgSpaceRow(groupId);
    if (!sp) return { ok: true, orgTrust: null };
    const orgRow = this.getOrgRow(sp.org_id);
    if (!orgRow) return { ok: true, orgTrust: null };
    if (orgRow.status === "SUSPENDED") {
      return {
        ok: false,
        status: 403,
        code: "CREW_GROUP_SUSPENDED",
        error: "ORGANIZATION CREW ACCESS SUSPENDED"
      };
    }
    if (sp.freeze_new_scans === 1) {
      const cleanDev = (deviceIdRaw ?? "").trim().slice(0, 64);
      const known =
        cleanDev.length > 0 &&
        Boolean(
          this.sql
            .exec<{ c: number }>(
              "SELECT COUNT(*) as c FROM crew_group_devices WHERE group_id = ? AND device_id = ?",
              groupId,
              cleanDev
            )
            .toArray()[0]?.c
        );
      if (!known) {
        return {
          ok: false,
          status: 403,
          code: "SPACE_NEW_SCANS_FROZEN",
          error: "NEW CREW QR SCANS BLOCKED BY ORGANIZATION ADMIN"
        };
      }
    }
    return { ok: true, orgTrust: this.formatOrgDto(orgRow).trust };
  }

  public assignSpacesToOrg(
    orgId: string,
    spaceIds: readonly string[],
    groupsRepo: CrewGroupsRepo,
    nowMs = Date.now()
  ):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly status: number;
        readonly code: string;
        readonly error: string;
      } {
    const normalized = Array.from(
      new Set(spaceIds.map((s) => s.trim().toUpperCase()).filter(Boolean))
    );
    for (const sid of normalized) {
      if (sid.startsWith("SPC_") || sid.startsWith("P_")) {
        return {
          ok: false,
          status: 400,
          code: "BYOP_SPACE_FORBIDDEN",
          error: "BYOP SPACES REMAIN SHARDED IN CREWSPACEDO"
        };
      }
      if (!groupsRepo.getGroupRow(sid)) {
        return {
          ok: false,
          status: 404,
          code: "GROUP_NOT_FOUND",
          error: `CREW GROUP ${sid} NOT FOUND`
        };
      }
      const existing = this.getOrgSpaceRow(sid);
      if (existing && existing.org_id !== orgId) {
        return {
          ok: false,
          status: 409,
          code: "SPACE_ALREADY_ASSIGNED",
          error: `CREW GROUP ${sid} IS ALREADY ASSIGNED TO ANOTHER ORGANIZATION`
        };
      }
    }
    const currentRows = this.listOrgSpaceRows(orgId);
    const keepSet = new Set(normalized);
    for (const cur of currentRows) {
      if (!keepSet.has(cur.space_id))
        this.sql.exec("DELETE FROM org_spaces WHERE space_id = ?", cur.space_id);
    }
    for (const sid of normalized) {
      if (!currentRows.some((r) => r.space_id === sid)) {
        this.sql.exec(
          "INSERT INTO org_spaces (space_id, org_id, rotation_timestamps_json, freeze_new_scans, assigned_at) VALUES (?, ?, '[]', 0, ?)",
          sid,
          orgId,
          nowMs
        );
      }
    }
    return { ok: true };
  }

  public async createOrg(params: {
    readonly name: string;
    readonly packReleasePolicy?: PackReleasePolicy;
    readonly spaceIds?: readonly string[];
    readonly aesKey: CryptoKey;
    readonly groupsRepo: CrewGroupsRepo;
    readonly actorEmail: string;
    readonly nowMs?: number;
  }) {
    const now = params.nowMs ?? Date.now();
    const orgId = generatePortalOpaqueId("ORG", 8);
    const cleanName = params.name.trim().toUpperCase().slice(0, 80);
    const policy = params.packReleasePolicy ?? "STRICT_QA_AUDIT";
    if (params.spaceIds?.length) {
      const check = this.assignSpacesToOrg(orgId, params.spaceIds, params.groupsRepo, now);
      if (!check.ok) return check;
    }
    this.sql.exec(
      "INSERT INTO orgs (org_id, name, status, pack_release_policy, billing_hold, send_template_json, created_at, updated_at) VALUES (?, ?, 'ACTIVE', ?, 0, '', ?, ?)",
      orgId,
      cleanName,
      policy,
      now,
      now
    );
    const key = await provisionOrRotateOrgSigningKey(this.sql, params.aesKey, orgId, now);
    appendOrgAuditEvent({
      sql: this.sql,
      orgId,
      actorId: "OWNER",
      actorEmail: params.actorEmail,
      actorRole: "OWNER",
      action: "ORG_PROVISIONED",
      targetId: orgId,
      meta: { name: cleanName, keyId: key.keyId, packReleasePolicy: policy },
      nowMs: now
    });
    return { ok: true as const, org: this.formatOrgDto(this.getOrgRow(orgId)!) };
  }

  public updateOrgByOwner(params: {
    readonly orgId: string;
    readonly name?: string;
    readonly status?: OrgStatus;
    readonly billingHold?: boolean;
    readonly packReleasePolicy?: PackReleasePolicy;
    readonly spaceIds?: readonly string[];
    readonly groupsRepo: CrewGroupsRepo;
    readonly ownerEmail: string;
    readonly nowMs?: number;
  }) {
    const now = params.nowMs ?? Date.now();
    const cur = this.getOrgRow(params.orgId);
    if (!cur)
      return {
        ok: false as const,
        status: 404,
        code: "ORG_NOT_FOUND",
        error: "ORGANIZATION NOT FOUND"
      };
    if (params.spaceIds !== undefined) {
      const spRes = this.assignSpacesToOrg(params.orgId, params.spaceIds, params.groupsRepo, now);
      if (!spRes.ok) return spRes;
    }
    const nextName =
      params.name !== undefined ? params.name.trim().toUpperCase().slice(0, 80) : cur.name;
    const nextStatus = params.status ?? ((cur.status as OrgStatus) || "ACTIVE");
    const nextPolicy =
      params.packReleasePolicy ??
      (cur.pack_release_policy === "STREAMLINED" ? "STREAMLINED" : "STRICT_QA_AUDIT");
    const nextHold =
      params.billingHold !== undefined ? (params.billingHold ? 1 : 0) : cur.billing_hold;
    this.sql.exec(
      "UPDATE orgs SET name = ?, status = ?, pack_release_policy = ?, billing_hold = ?, updated_at = ? WHERE org_id = ?",
      nextName,
      nextStatus,
      nextPolicy,
      nextHold,
      now,
      params.orgId
    );
    if (nextStatus === "SUSPENDED" && cur.status !== "SUSPENDED") {
      for (const u of this.listOrgUsers(params.orgId)) this.bumpUserSessionVersion(u.userId, now);
    }
    appendOrgAuditEvent({
      sql: this.sql,
      orgId: params.orgId,
      actorId: "OWNER",
      actorEmail: params.ownerEmail,
      actorRole: "OWNER",
      action: "OWNER_ORG_UPDATED",
      targetId: params.orgId,
      meta: { status: nextStatus, billingHold: nextHold === 1, packReleasePolicy: nextPolicy },
      nowMs: now
    });
    return { ok: true as const, org: this.formatOrgDto(this.getOrgRow(params.orgId)!) };
  }

  public createInvite = (p: Parameters<typeof executeCreatePortalInvite>[1]) =>
    executeCreatePortalInvite(this.userCtx(), p);
  public inspectInvite = (tok: string, aesKey: CryptoKey, nowMs?: number) =>
    executeInspectPortalInvite(this.userCtx(), tok, aesKey, nowMs);
  public acceptInvite = (p: Parameters<typeof executeAcceptPortalInvite>[1]) =>
    executeAcceptPortalInvite(this.userCtx(), p);
  public authenticateUser = (p: Parameters<typeof executeAuthenticatePortalUser>[1]) =>
    executeAuthenticatePortalUser(this.userCtx(), p);
  public updateUserByOrgAdmin = (p: Parameters<typeof executeUpdateUserByOrgAdmin>[1]) =>
    executeUpdateUserByOrgAdmin(this.userCtx(), p);
  public breakGlassResetUserByOwner = (p: Parameters<typeof executeBreakGlassResetUser>[1]) =>
    executeBreakGlassResetUser(this.userCtx(), p);

  public bumpUserSessionVersion(userId: string, nowMs = Date.now()): boolean {
    const row = this.getUserById(userId);
    if (!row) return false;
    this.sql.exec(
      "UPDATE portal_users SET session_version = ?, updated_at = ? WHERE user_id = ?",
      row.session_version + 1,
      nowMs,
      userId
    );
    return true;
  }

  public purgeOrgOffboard(orgId: string): boolean {
    if (!this.getOrgRow(orgId)) return false;
    for (const tbl of [
      "sso_handoff_tickets",
      "org_sso_configs",
      "org_audit_log",
      "org_signing_keys",
      "org_spaces",
      "portal_users",
      "orgs"
    ]) {
      this.sql.exec(`DELETE FROM ${tbl} WHERE org_id = ?`, orgId);
    }
    return true;
  }

  public checkAndRecordSpaceRotation(orgId: string, spaceId: string, nowMs = Date.now()) {
    const sp = this.getOrgSpaceRow(spaceId);
    if (!sp || sp.org_id !== orgId) {
      return {
        ok: false as const,
        status: 403,
        code: "STATION_SCOPE_FORBIDDEN",
        error: "SPACE NOT ASSIGNED TO ORGANIZATION"
      };
    }
    const recent = parseRotationTimestamps(sp.rotation_timestamps_json, nowMs);
    if (recent.length >= SPACE_ROTATION_MAX_PER_24H) {
      return {
        ok: false as const,
        status: 429,
        code: "ROTATION_RATE_LIMITED",
        error: "SPACE QR ROTATION LIMIT REACHED (MAX 3 PER 24 HOURS)"
      };
    }
    const next = [...recent, nowMs];
    this.sql.exec(
      "UPDATE org_spaces SET rotation_timestamps_json = ? WHERE space_id = ?",
      JSON.stringify(next),
      spaceId
    );
    return { ok: true as const, rotationsLast24h: next.length };
  }

  public setSpaceFreezeNewScans(orgId: string, spaceId: string, frozen: boolean): boolean {
    const sp = this.getOrgSpaceRow(spaceId);
    if (!sp || sp.org_id !== orgId) return false;
    this.sql.exec(
      "UPDATE org_spaces SET freeze_new_scans = ? WHERE space_id = ?",
      frozen ? 1 : 0,
      spaceId
    );
    return true;
  }

  public updateOrgPolicyByAdmin(
    orgId: string,
    policy: PackReleasePolicy,
    actor: PortalUserDto,
    nowMs = Date.now()
  ): PortalOrgDto | null {
    if (!this.getOrgRow(orgId)) return null;
    this.sql.exec(
      "UPDATE orgs SET pack_release_policy = ?, updated_at = ? WHERE org_id = ?",
      policy,
      nowMs,
      orgId
    );
    appendOrgAuditEvent({
      sql: this.sql,
      orgId,
      actorId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: "POLICY_UPDATED",
      targetId: orgId,
      meta: { packReleasePolicy: policy },
      nowMs
    });
    return this.formatOrgDto(this.getOrgRow(orgId)!);
  }

  public updateOrgSendTemplate(
    orgId: string,
    tpl: SendTemplateRecord,
    actor: PortalUserDto,
    nowMs = Date.now()
  ): SendTemplateRecord | null {
    if (!this.getOrgRow(orgId)) return null;
    const saved: SendTemplateRecord = { subject: tpl.subject, body: tpl.body, updatedAt: nowMs };
    this.sql.exec(
      "UPDATE orgs SET send_template_json = ?, updated_at = ? WHERE org_id = ?",
      JSON.stringify(saved),
      nowMs,
      orgId
    );
    appendOrgAuditEvent({
      sql: this.sql,
      orgId,
      actorId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: "SEND_TEMPLATE_UPDATED",
      targetId: orgId,
      meta: { subject: saved.subject },
      nowMs
    });
    return saved;
  }

  public async rotateSigningKeyByAdmin(
    orgId: string,
    aesKey: CryptoKey,
    actor: PortalUserDto,
    nowMs = Date.now()
  ) {
    if (!this.getOrgRow(orgId)) return null;
    const key = await provisionOrRotateOrgSigningKey(this.sql, aesKey, orgId, nowMs);
    appendOrgAuditEvent({
      sql: this.sql,
      orgId,
      actorId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: "SIGNING_KEY_ROTATED",
      targetId: key.keyId,
      meta: { keyId: key.keyId },
      nowMs
    });
    return this.formatOrgDto(this.getOrgRow(orgId)!);
  }

  public listScopedPortalSpaces(
    orgId: string,
    role: PortalRole,
    assignedSpaceIds: readonly string[],
    groupsRepo: CrewGroupsRepo,
    nowMs = Date.now()
  ): PortalSpaceSummaryDto[] {
    if (role === "PACK_AUDITOR") return [];
    const allowedSet = role === "STATION_ADMIN" ? new Set(assignedSpaceIds) : null;
    const out: PortalSpaceSummaryDto[] = [];
    for (const sp of this.listOrgSpaceRows(orgId)) {
      if (allowedSet && !allowedSet.has(sp.space_id)) continue;
      const grp = groupsRepo.getAdminGroup(sp.space_id, nowMs);
      if (!grp) continue;
      out.push({
        ...grp,
        freezeNewScans: sp.freeze_new_scans === 1,
        rotationsLast24h: parseRotationTimestamps(sp.rotation_timestamps_json, nowMs).length
      });
    }
    return out;
  }

  public async signPackAuditHash(params: {
    readonly orgId: string;
    readonly actorUser: PortalUserDto;
    readonly packId: string;
    readonly version: string;
    readonly canonicalSha256: string;
    readonly verdict: "PASS" | "FAIL";
    readonly findingsSummary?: string;
    readonly aesKey: CryptoKey;
    readonly nowMs?: number;
  }) {
    const now = params.nowMs ?? Date.now();
    const orgRow = this.getOrgRow(params.orgId);
    if (!orgRow || orgRow.status !== "ACTIVE") {
      return {
        ok: false as const,
        status: 403,
        code: "ORG_SUSPENDED",
        error: "ORGANIZATION SUSPENDED"
      };
    }
    const keyRow = getActiveOrgSigningKeyRow(this.sql, params.orgId);
    if (!keyRow) {
      return {
        ok: false as const,
        status: 503,
        code: "SIGNING_KEY_MISSING",
        error: "ORG SIGNING KEY NOT PROVISIONED"
      };
    }
    const signature =
      params.verdict === "PASS"
        ? await signCanonicalPackAuditEcdsa({
            encryptedPkcs8: keyRow.private_key_pkcs8_enc,
            aesKey: params.aesKey,
            orgId: params.orgId,
            keyId: keyRow.key_id,
            packId: params.packId,
            version: params.version,
            canonicalSha256: params.canonicalSha256
          })
        : null;
    const signedAt = new Date(now).toISOString();
    const auditedBy = formatPortalAuditorDisplay(params.actorUser);
    appendOrgAuditEvent({
      sql: this.sql,
      orgId: params.orgId,
      actorId: params.actorUser.userId,
      actorEmail: params.actorUser.email,
      actorRole: params.actorUser.role,
      action: params.verdict === "PASS" ? "PACK_AUDIT_SIGNED" : "PACK_AUDIT_REJECTED",
      targetId: `${params.packId}@${params.version}`,
      meta: {
        packId: params.packId,
        version: params.version,
        canonicalSha256: params.canonicalSha256,
        verdict: params.verdict,
        keyId: keyRow.key_id,
        ...(params.findingsSummary ? { findingsSummary: params.findingsSummary } : {})
      },
      nowMs: now
    });
    return {
      ok: true as const,
      orgId: params.orgId,
      orgName: orgRow.name,
      keyId: keyRow.key_id,
      algorithm: "ECDSA-P256-SHA256" as const,
      signature,
      signedAt,
      auditedBy,
      employeeNumber: params.actorUser.employeeNumber
    };
  }

  public getAuditEventsOrCsv(params: {
    readonly orgId: string;
    readonly role: PortalRole;
    readonly assignedSpaceIds: readonly string[];
    readonly formatCsv: boolean;
  }): { readonly events: OrgAuditEventDto[]; readonly csv?: string } {
    const allowed = params.role === "STATION_ADMIN" ? new Set(params.assignedSpaceIds) : undefined;
    const events = listOrgAuditEvents(this.sql, params.orgId, 300, allowed);
    return params.formatCsv ? { events, csv: serializeOrgAuditCsv(events) } : { events };
  }
}
