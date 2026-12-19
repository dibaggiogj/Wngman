import {
  hashAdminPasswordPbkdf2,
  timingSafeEqualStrings,
  verifyAdminPasswordPbkdf2,
  verifyTotpCodeReturningStep
} from "./auth-crypto";
import { PORTAL_INVITE_TTL_MS, appendOrgAuditEvent } from "./do-portal-keys";
import type { OrgSqlRow, PortalOrgDto } from "./do-portal";
import {
  buildTotpAad,
  decryptAesGcmAtRest,
  encryptAesGcmAtRest,
  generatePortalInviteToken,
  generatePortalOpaqueId,
  generatePortalTotpSecretBase32,
  hashPortalInviteToken
} from "./portal-crypto";
import type { PortalAuthProvider, PortalRole, PortalUserStatus } from "./types";

const PORTAL_LOGIN_MAX_FAILS = 5;
const PORTAL_LOCKOUT_MS = 15 * 60 * 1000;

export interface PortalUserSqlRow extends Record<string, SqlStorageValue> {
  user_id: string;
  org_id: string;
  email: string;
  role: string;
  status: string;
  display_name: string;
  employee_number: string;
  auth_provider: string;
  external_subject_id: string | null;
  assigned_space_ids_json: string;
  password_hash: string;
  totp_secret_enc: string;
  last_totp_step: number;
  fail_count: number;
  locked_until: number;
  session_version: number;
  invite_token_hash: string;
  invite_expires_at: number;
  created_at: number;
  updated_at: number;
}

export interface PortalUserDto {
  readonly userId: string;
  readonly orgId: string;
  readonly email: string;
  readonly role: PortalRole;
  readonly status: PortalUserStatus;
  readonly displayName: string;
  readonly employeeNumber: string;
  readonly authProvider: PortalAuthProvider;
  readonly assignedSpaceIds: readonly string[];
  readonly sessionVersion: number;
  readonly inviteExpiresAt: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export function formatPortalAuditorDisplay(user: {
  readonly displayName: string;
  readonly employeeNumber: string;
  readonly email: string;
}): string {
  const baseName =
    user.displayName.trim().toUpperCase() ||
    (user.email.split("@")[0] ?? "AUDITOR").trim().toUpperCase() ||
    "AUDITOR";
  const empClean = user.employeeNumber
    .trim()
    .toUpperCase()
    .replace(/^EMP\s*#?\s*/i, "")
    .replace(/^#/, "");
  const combined = empClean ? `${baseName} • EMP #${empClean}` : baseName;
  return combined.slice(0, 80);
}

export function parsePortalSpaceIdArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .filter((x): x is string => typeof x === "string")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      )
    );
  } catch {
    return [];
  }
}

export function formatPortalUserDto(row: PortalUserSqlRow): PortalUserDto {
  return {
    userId: row.user_id,
    orgId: row.org_id,
    email: row.email,
    role: row.role as PortalRole,
    status: row.status as PortalUserStatus,
    displayName: row.display_name,
    employeeNumber: row.employee_number,
    authProvider: (row.auth_provider as PortalAuthProvider) || "password_totp",
    assignedSpaceIds: parsePortalSpaceIdArray(row.assigned_space_ids_json),
    sessionVersion: row.session_version,
    inviteExpiresAt: row.invite_expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export interface PortalUserOpsContext {
  readonly sql: SqlStorage;
  readonly getOrgRow: (orgId: string) => OrgSqlRow | undefined;
  readonly formatOrgDto: (row: OrgSqlRow) => PortalOrgDto;
  readonly listOrgSpaceIds: (orgId: string) => string[];
}

export function queryPortalUserById(sql: SqlStorage, userId: string): PortalUserSqlRow | undefined {
  return sql
    .exec<PortalUserSqlRow>("SELECT * FROM portal_users WHERE user_id = ?", userId)
    .toArray()[0];
}

export function queryPortalUserByEmail(
  sql: SqlStorage,
  emailRaw: string
): PortalUserSqlRow | undefined {
  return sql
    .exec<PortalUserSqlRow>(
      "SELECT * FROM portal_users WHERE email = ? LIMIT 1",
      emailRaw.trim().toLowerCase()
    )
    .toArray()[0];
}

export function listPortalOrgUsers(sql: SqlStorage, orgId: string): PortalUserDto[] {
  return sql
    .exec<PortalUserSqlRow>(
      "SELECT * FROM portal_users WHERE org_id = ? ORDER BY created_at ASC",
      orgId
    )
    .toArray()
    .map(formatPortalUserDto);
}

export async function executeCreatePortalInvite(
  ctx: PortalUserOpsContext,
  params: {
    readonly orgId: string;
    readonly email: string;
    readonly role: PortalRole;
    readonly displayName?: string;
    readonly employeeNumber?: string;
    readonly assignedSpaceIds?: readonly string[];
    readonly aesKey: CryptoKey;
    readonly actorId: string;
    readonly actorEmail: string;
    readonly actorRole: string;
    readonly nowMs?: number;
  }
): Promise<
  | { readonly ok: true; readonly user: PortalUserDto; readonly inviteToken: string }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const now = params.nowMs ?? Date.now();
  if (!ctx.getOrgRow(params.orgId)) {
    return { ok: false, status: 404, code: "ORG_NOT_FOUND", error: "ORGANIZATION NOT FOUND" };
  }
  const cleanEmail = params.email.trim().toLowerCase();
  if (queryPortalUserByEmail(ctx.sql, cleanEmail)) {
    return {
      ok: false,
      status: 409,
      code: "EMAIL_ALREADY_REGISTERED",
      error: "CORPORATE EMAIL IS ALREADY REGISTERED IN PORTAL"
    };
  }
  const orgSpaceSet = new Set(ctx.listOrgSpaceIds(params.orgId));
  const scopedSpaces =
    params.role === "STATION_ADMIN"
      ? (params.assignedSpaceIds ?? []).filter((id) => orgSpaceSet.has(id))
      : [];

  const userId = generatePortalOpaqueId("USR", 10);
  const inviteToken = generatePortalInviteToken();
  const inviteHash = await hashPortalInviteToken(inviteToken);
  const totpBase32 = generatePortalTotpSecretBase32();
  const totpEnc = await encryptAesGcmAtRest(
    new TextEncoder().encode(totpBase32),
    params.aesKey,
    buildTotpAad(params.orgId, userId)
  );

  ctx.sql.exec(
    `INSERT INTO portal_users
      (user_id, org_id, email, role, status, display_name, employee_number, auth_provider, external_subject_id, assigned_space_ids_json, password_hash, totp_secret_enc, last_totp_step, fail_count, locked_until, session_version, invite_token_hash, invite_expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'INVITED', ?, ?, 'password_totp', NULL, ?, '', ?, 0, 0, 0, 1, ?, ?, ?, ?)`,
    userId,
    params.orgId,
    cleanEmail,
    params.role,
    (params.displayName ?? "").trim().toUpperCase().slice(0, 80),
    (params.employeeNumber ?? "").trim().toUpperCase().slice(0, 32),
    JSON.stringify(scopedSpaces),
    totpEnc,
    inviteHash,
    now + PORTAL_INVITE_TTL_MS,
    now,
    now
  );

  appendOrgAuditEvent({
    sql: ctx.sql,
    orgId: params.orgId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    actorRole: params.actorRole,
    action: "USER_INVITED",
    targetId: userId,
    meta: { invitedEmail: cleanEmail, role: params.role, assignedSpaceIds: scopedSpaces },
    nowMs: now
  });

  return {
    ok: true,
    user: formatPortalUserDto(queryPortalUserById(ctx.sql, userId)!),
    inviteToken
  };
}

export async function executeInspectPortalInvite(
  ctx: PortalUserOpsContext,
  inviteTokenRaw: string,
  aesKey: CryptoKey,
  nowMs = Date.now()
): Promise<
  | {
      readonly ok: true;
      readonly user: PortalUserDto;
      readonly orgName: string;
      readonly totpSecretBase32: string;
      readonly otpauthUri: string;
    }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const hash = await hashPortalInviteToken(inviteTokenRaw);
  const row = ctx.sql
    .exec<PortalUserSqlRow>("SELECT * FROM portal_users WHERE invite_token_hash = ? LIMIT 1", hash)
    .toArray()[0];
  if (!row || !row.invite_token_hash || !timingSafeEqualStrings(row.invite_token_hash, hash)) {
    return {
      ok: false,
      status: 403,
      code: "INVITE_INVALID",
      error: "INVALID OR ALREADY-USED PORTAL INVITE LINK"
    };
  }
  if (row.status === "DISABLED" || nowMs > row.invite_expires_at) {
    return {
      ok: false,
      status: 403,
      code: "INVITE_EXPIRED",
      error: "PORTAL INVITE LINK HAS EXPIRED — REQUEST A FRESH INVITE"
    };
  }
  const orgRow = ctx.getOrgRow(row.org_id);
  if (!orgRow || orgRow.status !== "ACTIVE") {
    return {
      ok: false,
      status: 403,
      code: "ORG_SUSPENDED",
      error: "ORGANIZATION ACCESS IS CURRENTLY SUSPENDED"
    };
  }
  const totpBytes = await decryptAesGcmAtRest(
    row.totp_secret_enc,
    aesKey,
    buildTotpAad(row.org_id, row.user_id)
  );
  const totpSecretBase32 = new TextDecoder().decode(totpBytes);
  totpBytes.fill(0);
  const otpauthUri = `otpauth://totp/${encodeURIComponent(`DownLock HUD:${row.email}`)}?secret=${totpSecretBase32}&issuer=${encodeURIComponent("DownLock HUD Portal")}&algorithm=SHA1&digits=6&period=30`;
  return {
    ok: true,
    user: formatPortalUserDto(row),
    orgName: orgRow.name,
    totpSecretBase32,
    otpauthUri
  };
}

export async function executeAcceptPortalInvite(
  ctx: PortalUserOpsContext,
  params: {
    readonly inviteToken: string;
    readonly password: string;
    readonly totpCode: string;
    readonly displayName?: string;
    readonly employeeNumber?: string;
    readonly aesKey: CryptoKey;
    readonly nowMs?: number;
  }
): Promise<
  | { readonly ok: true; readonly user: PortalUserDto; readonly org: PortalOrgDto }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const now = params.nowMs ?? Date.now();
  const inspected = await executeInspectPortalInvite(ctx, params.inviteToken, params.aesKey, now);
  if (!inspected.ok) return inspected;
  const totpStep = await verifyTotpCodeReturningStep(
    params.totpCode,
    inspected.totpSecretBase32,
    now
  );
  if (totpStep === null) {
    return {
      ok: false,
      status: 403,
      code: "PORTAL_TOTP_INVALID",
      error: "INVALID 6-DIGIT AUTHENTICATOR CODE"
    };
  }
  const row = queryPortalUserById(ctx.sql, inspected.user.userId)!;
  const passHash = await hashAdminPasswordPbkdf2(params.password);
  const nextDisplay = params.displayName?.trim()
    ? params.displayName.trim().toUpperCase().slice(0, 80)
    : row.display_name;
  const nextEmp = params.employeeNumber?.trim()
    ? params.employeeNumber.trim().toUpperCase().slice(0, 32)
    : row.employee_number;

  ctx.sql.exec(
    `UPDATE portal_users
     SET status = 'ACTIVE', display_name = ?, employee_number = ?, password_hash = ?, last_totp_step = ?, fail_count = 0, locked_until = 0, session_version = ?, invite_token_hash = '', invite_expires_at = 0, updated_at = ?
     WHERE user_id = ?`,
    nextDisplay,
    nextEmp,
    passHash,
    totpStep,
    row.session_version + 1,
    now,
    row.user_id
  );
  appendOrgAuditEvent({
    sql: ctx.sql,
    orgId: row.org_id,
    actorId: row.user_id,
    actorEmail: row.email,
    actorRole: row.role,
    action: "INVITE_ACCEPTED",
    targetId: row.user_id,
    meta: { role: row.role },
    nowMs: now
  });
  return {
    ok: true,
    user: formatPortalUserDto(queryPortalUserById(ctx.sql, row.user_id)!),
    org: ctx.formatOrgDto(ctx.getOrgRow(row.org_id)!)
  };
}

export async function executeAuthenticatePortalUser(
  ctx: PortalUserOpsContext,
  params: {
    readonly email: string;
    readonly password: string;
    readonly totpCode: string;
    readonly aesKey: CryptoKey;
    readonly nowMs?: number;
  }
): Promise<
  | { readonly ok: true; readonly user: PortalUserDto; readonly org: PortalOrgDto }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const now = params.nowMs ?? Date.now();
  const row = queryPortalUserByEmail(ctx.sql, params.email);
  if (!row || row.status !== "ACTIVE" || !row.password_hash || !row.totp_secret_enc) {
    return {
      ok: false,
      status: 403,
      code: "PORTAL_AUTH_FAILED",
      error: "INVALID CORPORATE CREDENTIALS OR AUTHENTICATOR CODE"
    };
  }
  if (row.locked_until > now) {
    return {
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      error: "TOO MANY PORTAL LOGIN FAILURES — WAIT 15 MINUTES"
    };
  }
  const orgRow = ctx.getOrgRow(row.org_id);
  if (!orgRow || orgRow.status !== "ACTIVE") {
    return {
      ok: false,
      status: 403,
      code: "ORG_SUSPENDED",
      error: "ORGANIZATION PORTAL ACCESS IS SUSPENDED"
    };
  }
  const totpBytes = await decryptAesGcmAtRest(
    row.totp_secret_enc,
    params.aesKey,
    buildTotpAad(row.org_id, row.user_id)
  );
  const totpSecretBase32 = new TextDecoder().decode(totpBytes);
  totpBytes.fill(0);

  const [passOk, totpStep] = await Promise.all([
    verifyAdminPasswordPbkdf2(params.password, row.password_hash),
    verifyTotpCodeReturningStep(params.totpCode, totpSecretBase32, now)
  ]);
  if (!passOk || totpStep === null) {
    const nextFails = row.fail_count + 1;
    const lockedUntil = nextFails >= PORTAL_LOGIN_MAX_FAILS ? now + PORTAL_LOCKOUT_MS : 0;
    ctx.sql.exec(
      "UPDATE portal_users SET fail_count = ?, locked_until = ?, updated_at = ? WHERE user_id = ?",
      lockedUntil > 0 ? 0 : nextFails,
      lockedUntil,
      now,
      row.user_id
    );
    return lockedUntil > 0
      ? {
          ok: false,
          status: 429,
          code: "RATE_LIMITED",
          error: "TOO MANY PORTAL LOGIN FAILURES — WAIT 15 MINUTES"
        }
      : {
          ok: false,
          status: 403,
          code: "PORTAL_AUTH_FAILED",
          error: "INVALID CORPORATE CREDENTIALS OR AUTHENTICATOR CODE"
        };
  }
  if (totpStep <= row.last_totp_step) {
    return {
      ok: false,
      status: 403,
      code: "PORTAL_TOTP_REPLAYED",
      error: "AUTHENTICATOR CODE ALREADY USED — WAIT FOR NEXT 30S CODE"
    };
  }
  ctx.sql.exec(
    "UPDATE portal_users SET last_totp_step = ?, fail_count = 0, locked_until = 0, updated_at = ? WHERE user_id = ?",
    totpStep,
    now,
    row.user_id
  );
  return {
    ok: true,
    user: formatPortalUserDto(queryPortalUserById(ctx.sql, row.user_id)!),
    org: ctx.formatOrgDto(orgRow)
  };
}

export function executeUpdateUserByOrgAdmin(
  ctx: PortalUserOpsContext,
  params: {
    readonly orgId: string;
    readonly targetUserId: string;
    readonly actorId: string;
    readonly actorEmail: string;
    readonly role?: PortalRole;
    readonly status?: "ACTIVE" | "DISABLED";
    readonly displayName?: string;
    readonly employeeNumber?: string;
    readonly assignedSpaceIds?: readonly string[];
    readonly nowMs?: number;
  }
):
  | { readonly ok: true; readonly user: PortalUserDto }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } {
  const now = params.nowMs ?? Date.now();
  const cur = queryPortalUserById(ctx.sql, params.targetUserId);
  if (!cur || cur.org_id !== params.orgId) {
    return { ok: false, status: 404, code: "USER_NOT_FOUND", error: "PORTAL USER NOT FOUND" };
  }
  const nextRole = params.role ?? (cur.role as PortalRole);
  const nextStatus =
    params.status ?? (cur.status === "INVITED" ? "INVITED" : (cur.status as "ACTIVE" | "DISABLED"));
  if (
    cur.role === "ORG_ADMIN" &&
    cur.status === "ACTIVE" &&
    (nextRole !== "ORG_ADMIN" || nextStatus !== "ACTIVE")
  ) {
    const activeAdmins = listPortalOrgUsers(ctx.sql, params.orgId).filter(
      (u) => u.role === "ORG_ADMIN" && u.status === "ACTIVE"
    );
    if (activeAdmins.length <= 1) {
      return {
        ok: false,
        status: 409,
        code: "LAST_ORG_ADMIN_REQUIRED",
        error: "AT LEAST ONE ACTIVE ORG_ADMIN MUST REMAIN ASSIGNED"
      };
    }
  }
  const orgSpaceSet = new Set(ctx.listOrgSpaceIds(params.orgId));
  const curSpaces = parsePortalSpaceIdArray(cur.assigned_space_ids_json);
  const nextSpaces =
    nextRole === "STATION_ADMIN"
      ? (params.assignedSpaceIds !== undefined ? params.assignedSpaceIds : curSpaces).filter((id) =>
          orgSpaceSet.has(id)
        )
      : [];
  const nextDisplay =
    params.displayName !== undefined
      ? params.displayName.trim().toUpperCase().slice(0, 80)
      : cur.display_name;
  const nextEmp =
    params.employeeNumber !== undefined
      ? params.employeeNumber.trim().toUpperCase().slice(0, 32)
      : cur.employee_number;
  const shouldRevoke =
    nextRole !== cur.role ||
    nextStatus !== cur.status ||
    JSON.stringify(nextSpaces) !== JSON.stringify(curSpaces);

  ctx.sql.exec(
    `UPDATE portal_users
     SET role = ?, status = ?, display_name = ?, employee_number = ?, assigned_space_ids_json = ?, session_version = ?, updated_at = ?
     WHERE user_id = ?`,
    nextRole,
    nextStatus,
    nextDisplay,
    nextEmp,
    JSON.stringify(nextSpaces),
    shouldRevoke ? cur.session_version + 1 : cur.session_version,
    now,
    cur.user_id
  );
  appendOrgAuditEvent({
    sql: ctx.sql,
    orgId: params.orgId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    actorRole: "ORG_ADMIN",
    action: nextStatus === "DISABLED" ? "USER_DISABLED" : "USER_UPDATED",
    targetId: cur.user_id,
    meta: { role: nextRole, status: nextStatus, assignedSpaceIds: nextSpaces },
    nowMs: now
  });
  return { ok: true, user: formatPortalUserDto(queryPortalUserById(ctx.sql, cur.user_id)!) };
}

export async function executeBreakGlassResetUser(
  ctx: PortalUserOpsContext,
  params: {
    readonly orgId: string;
    readonly userId: string;
    readonly action: "DISABLE" | "ENABLE" | "RESET_TOTP";
    readonly aesKey: CryptoKey;
    readonly ownerEmail: string;
    readonly nowMs?: number;
  }
): Promise<
  | { readonly ok: true; readonly user: PortalUserDto; readonly inviteToken?: string }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const now = params.nowMs ?? Date.now();
  const cur = queryPortalUserById(ctx.sql, params.userId);
  if (!cur || cur.org_id !== params.orgId) {
    return { ok: false, status: 404, code: "USER_NOT_FOUND", error: "PORTAL USER NOT FOUND" };
  }
  if (params.action === "DISABLE" || params.action === "ENABLE") {
    const nextSt =
      params.action === "DISABLE" ? "DISABLED" : cur.password_hash ? "ACTIVE" : "INVITED";
    ctx.sql.exec(
      "UPDATE portal_users SET status = ?, session_version = ?, updated_at = ? WHERE user_id = ?",
      nextSt,
      cur.session_version + 1,
      now,
      cur.user_id
    );
    appendOrgAuditEvent({
      sql: ctx.sql,
      orgId: params.orgId,
      actorId: "OWNER",
      actorEmail: params.ownerEmail,
      actorRole: "OWNER",
      action: `OWNER_USER_${params.action}`,
      targetId: cur.user_id,
      meta: { status: nextSt },
      nowMs: now
    });
    return { ok: true, user: formatPortalUserDto(queryPortalUserById(ctx.sql, cur.user_id)!) };
  }
  const inviteToken = generatePortalInviteToken();
  const inviteHash = await hashPortalInviteToken(inviteToken);
  const totpEnc = await encryptAesGcmAtRest(
    new TextEncoder().encode(generatePortalTotpSecretBase32()),
    params.aesKey,
    buildTotpAad(cur.org_id, cur.user_id)
  );
  ctx.sql.exec(
    `UPDATE portal_users
     SET status = 'INVITED', password_hash = '', totp_secret_enc = ?, last_totp_step = 0, fail_count = 0, locked_until = 0, session_version = ?, invite_token_hash = ?, invite_expires_at = ?, updated_at = ?
     WHERE user_id = ?`,
    totpEnc,
    cur.session_version + 1,
    inviteHash,
    now + PORTAL_INVITE_TTL_MS,
    now,
    cur.user_id
  );
  appendOrgAuditEvent({
    sql: ctx.sql,
    orgId: params.orgId,
    actorId: "OWNER",
    actorEmail: params.ownerEmail,
    actorRole: "OWNER",
    action: "OWNER_USER_TOTP_RESET",
    targetId: cur.user_id,
    meta: { email: cur.email },
    nowMs: now
  });
  return {
    ok: true,
    user: formatPortalUserDto(queryPortalUserById(ctx.sql, cur.user_id)!),
    inviteToken
  };
}
