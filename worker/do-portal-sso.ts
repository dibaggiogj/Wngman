import { z } from "zod";
import { base64UrlEncode, sha256HexWebCrypto, timingSafeEqualStrings } from "./auth-crypto";
import type { OrgSqlRow, PortalOrgDto, PortalRepo } from "./do-portal";
import { PortalRoleSchema, appendOrgAuditEvent } from "./do-portal-keys";
import {
  formatPortalUserDto,
  listPortalOrgUsers,
  queryPortalUserByEmail,
  queryPortalUserById,
  type PortalUserDto
} from "./do-portal-users";
import {
  normalizeAndValidateCorporateDomain,
  normalizeAndValidateOidcIssuerUrl,
  type VerifiedOidcIdentity
} from "./oidc-client";
import {
  buildOrgSsoSecretAad,
  decryptAesGcmAtRest,
  encryptAesGcmAtRest,
  hashPortalInviteToken,
  resolveSsoEncryptionKey
} from "./portal-crypto";
import { jsonResponse, type PortalRole, type WorkerEnv } from "./types";

const HANDOFF_TICKET_TTL_MS = 60_000;
const ImmutableGroupKeySchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._:-]{2,128}$/);

export const PortalHrdDiscoverSchema = z
  .object({ email: z.string().trim().email().max(120) })
  .strict();

export const PortalSsoStartQuerySchema = z.object({
  orgId: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^ORG_[A-Z0-9]{6,16}$/),
  loginHint: z.string().trim().email().max(120).optional(),
  ttlHours: z.coerce.number().int().min(1).max(8).optional()
});

export const PortalSsoDomainSchema = z
  .object({ domain: z.string().trim().min(3).max(253) })
  .strict();

export const PortalSsoConfigUpdateSchema = z
  .object({
    issuerUrl: z.string().trim().max(512).optional(),
    clientId: z.string().trim().max(256).optional(),
    clientSecret: z.string().min(8).max(512).optional(),
    secretExpiresAt: z.number().int().min(0).max(4_102_444_800_000).optional(),
    enabled: z.boolean().optional(),
    enforceSso: z.boolean().optional(),
    roleGroupMap: z.record(ImmutableGroupKeySchema, PortalRoleSchema).optional()
  })
  .strict();

export const PortalSsoTestConnectionSchema = z
  .object({
    issuerUrl: z.string().trim().min(8).max(512),
    clientId: z.string().trim().min(2).max(256),
    clientSecret: z.string().min(8).max(512).optional()
  })
  .strict();

export interface OrgSsoConfigSqlRow extends Record<string, SqlStorageValue> {
  org_id: string;
  enabled: number;
  enforce_sso: number;
  verified_domains_json: string;
  pending_domains_json: string;
  issuer_url: string;
  client_id: string;
  encrypted_client_secret: string;
  secret_expires_at: number;
  role_group_map_json: string;
  last_tested_at: number;
  updated_at: number;
}

export interface SsoHandoffTicketSqlRow extends Record<string, SqlStorageValue> {
  ticket_hash: string;
  org_id: string;
  user_id: string;
  ttl_hours: number;
  expires_at: number;
}

export interface OrgSsoPendingDomainDto {
  readonly domain: string;
  readonly txtHost: string;
  readonly txtValue: string;
  readonly createdAt: number;
}

export interface OrgSsoConfigDto {
  readonly orgId: string;
  readonly enabled: boolean;
  readonly enforceSso: boolean;
  readonly verifiedDomains: readonly string[];
  readonly pendingDomains: readonly OrgSsoPendingDomainDto[];
  readonly issuerUrl: string;
  readonly clientId: string;
  readonly hasClientSecret: boolean;
  readonly secretExpiresAt: number;
  readonly roleGroupMap: Readonly<Record<string, PortalRole>>;
  readonly lastTestedAt: number;
  readonly updatedAt: number;
}

export interface AdminOrgSsoSummaryDto {
  readonly enabled: boolean;
  readonly enforceSso: boolean;
  readonly verifiedDomains: readonly string[];
  readonly issuerUrl: string;
  readonly hasClientSecret: boolean;
  readonly secretExpiresAt: number;
  readonly lastTestedAt: number;
  readonly updatedAt: number;
}

export function initPortalSsoTables(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS org_sso_configs (
      org_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      enforce_sso INTEGER NOT NULL DEFAULT 0,
      verified_domains_json TEXT NOT NULL DEFAULT '[]',
      pending_domains_json TEXT NOT NULL DEFAULT '[]',
      issuer_url TEXT NOT NULL DEFAULT '',
      client_id TEXT NOT NULL DEFAULT '',
      encrypted_client_secret TEXT NOT NULL DEFAULT '',
      secret_expires_at INTEGER NOT NULL DEFAULT 0,
      role_group_map_json TEXT NOT NULL DEFAULT '{}',
      last_tested_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sso_handoff_tickets (
      ticket_hash TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      ttl_hours INTEGER NOT NULL DEFAULT 4,
      expires_at INTEGER NOT NULL
    );
  `);
}

function parseStringArray(raw: string): string[] {
  try {
    const p = JSON.parse(raw) as unknown;
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function parsePendingDomains(raw: string): OrgSsoPendingDomainDto[] {
  try {
    const p = JSON.parse(raw) as unknown;
    if (!Array.isArray(p)) return [];
    return p.filter((x): x is OrgSsoPendingDomainDto =>
      Boolean(
        x &&
        typeof x === "object" &&
        typeof (x as OrgSsoPendingDomainDto).domain === "string" &&
        typeof (x as OrgSsoPendingDomainDto).txtHost === "string" &&
        typeof (x as OrgSsoPendingDomainDto).txtValue === "string"
      )
    );
  } catch {
    return [];
  }
}

function parseRoleGroupMap(raw: string): Record<string, PortalRole> {
  try {
    const p = JSON.parse(raw) as unknown;
    if (!p || typeof p !== "object" || Array.isArray(p)) return {};
    const out: Record<string, PortalRole> = {};
    for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
      if (
        /^[A-Za-z0-9._:-]{2,128}$/.test(k) &&
        (v === "ORG_ADMIN" || v === "STATION_ADMIN" || v === "PACK_AUDITOR")
      ) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getOrgSsoRow(sql: SqlStorage, orgId: string): OrgSsoConfigSqlRow | undefined {
  return sql
    .exec<OrgSsoConfigSqlRow>("SELECT * FROM org_sso_configs WHERE org_id = ?", orgId)
    .toArray()[0];
}

function upsertOrgSsoRow(sql: SqlStorage, row: OrgSsoConfigSqlRow): void {
  sql.exec(
    `INSERT OR REPLACE INTO org_sso_configs
      (org_id, enabled, enforce_sso, verified_domains_json, pending_domains_json, issuer_url, client_id, encrypted_client_secret, secret_expires_at, role_group_map_json, last_tested_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.org_id,
    row.enabled,
    row.enforce_sso,
    row.verified_domains_json,
    row.pending_domains_json,
    row.issuer_url,
    row.client_id,
    row.encrypted_client_secret,
    row.secret_expires_at,
    row.role_group_map_json,
    row.last_tested_at,
    row.updated_at
  );
}

const emptyOrgSsoRow = (orgId: string): OrgSsoConfigSqlRow => ({
  org_id: orgId,
  enabled: 0,
  enforce_sso: 0,
  verified_domains_json: "[]",
  pending_domains_json: "[]",
  issuer_url: "",
  client_id: "",
  encrypted_client_secret: "",
  secret_expires_at: 0,
  role_group_map_json: "{}",
  last_tested_at: 0,
  updated_at: 0
});

export function formatOrgSsoConfigDto(sql: SqlStorage, orgId: string): OrgSsoConfigDto {
  const r = getOrgSsoRow(sql, orgId) ?? emptyOrgSsoRow(orgId);
  return {
    orgId,
    enabled: r.enabled === 1,
    enforceSso: r.enforce_sso === 1,
    verifiedDomains: parseStringArray(r.verified_domains_json),
    pendingDomains: parsePendingDomains(r.pending_domains_json),
    issuerUrl: r.issuer_url,
    clientId: r.client_id,
    hasClientSecret: Boolean(r.encrypted_client_secret),
    secretExpiresAt: r.secret_expires_at,
    roleGroupMap: parseRoleGroupMap(r.role_group_map_json),
    lastTestedAt: r.last_tested_at,
    updatedAt: r.updated_at
  };
}

export function formatAdminOrgSsoSummaryDto(sql: SqlStorage, orgId: string): AdminOrgSsoSummaryDto {
  const d = formatOrgSsoConfigDto(sql, orgId);
  return {
    enabled: d.enabled,
    enforceSso: d.enforceSso,
    verifiedDomains: d.verifiedDomains,
    issuerUrl: d.issuerUrl,
    hasClientSecret: d.hasClientSecret,
    secretExpiresAt: d.secretExpiresAt,
    lastTestedAt: d.lastTestedAt,
    updatedAt: d.updatedAt
  };
}

export function isOrgSsoEnforced(sql: SqlStorage, orgId: string): boolean {
  const r = getOrgSsoRow(sql, orgId);
  return Boolean(r && r.enabled === 1 && r.enforce_sso === 1);
}

export function isOrgSsoEnforcedForEmail(sql: SqlStorage, emailRaw: string): boolean {
  const u = queryPortalUserByEmail(sql, emailRaw);
  return u ? isOrgSsoEnforced(sql, u.org_id) : false;
}

export async function isOrgSsoEnforcedForInviteToken(
  sql: SqlStorage,
  inviteTokenRaw: string
): Promise<boolean> {
  const hash = await hashPortalInviteToken(inviteTokenRaw);
  const rows = sql
    .exec<{ org_id: string }>(
      "SELECT * FROM portal_users WHERE invite_token_hash = ? LIMIT 1",
      hash
    )
    .toArray();
  return rows[0]?.org_id ? isOrgSsoEnforced(sql, rows[0].org_id) : false;
}

function findOrgClaimingVerifiedDomain(sql: SqlStorage, domain: string): string | null {
  for (const r of sql.exec<OrgSsoConfigSqlRow>("SELECT * FROM org_sso_configs").toArray()) {
    if (parseStringArray(r.verified_domains_json).includes(domain)) return r.org_id;
  }
  return null;
}

export function discoverHrdForEmail(
  sql: SqlStorage,
  getOrgRow: (orgId: string) => OrgSqlRow | undefined,
  emailRaw: string
): {
  readonly ok: true;
  readonly mode: "password_totp" | "sso_optional" | "sso_required";
  readonly ssoRequired: boolean;
  readonly orgId?: string;
} {
  const clean = emailRaw.trim().toLowerCase();
  const at = clean.lastIndexOf("@");
  const domain = at > 0 ? clean.slice(at + 1) : "";
  const ownerOrgId = domain ? findOrgClaimingVerifiedDomain(sql, domain) : null;
  if (!ownerOrgId) return { ok: true, mode: "password_totp", ssoRequired: false };
  const ssoRow = getOrgSsoRow(sql, ownerOrgId);
  const orgRow = getOrgRow(ownerOrgId);
  if (!ssoRow || ssoRow.enabled !== 1 || !orgRow || orgRow.status !== "ACTIVE") {
    return { ok: true, mode: "password_totp", ssoRequired: false };
  }
  const ssoRequired = ssoRow.enforce_sso === 1;
  return {
    ok: true,
    mode: ssoRequired ? "sso_required" : "sso_optional",
    ssoRequired,
    orgId: ownerOrgId
  };
}

const hashHandoffTicket = (ticketId: string): Promise<string> =>
  sha256HexWebCrypto(`downlock-sso-handoff:v1:${ticketId.trim()}`);

const ROLE_PRIVILEGE_RANK: Readonly<Record<PortalRole, number>> = {
  STATION_ADMIN: 1,
  PACK_AUDITOR: 2,
  ORG_ADMIN: 3
};

function resolveGroupMappedRole(
  currentRole: PortalRole,
  roleGroupMap: Readonly<Record<string, PortalRole>>,
  groups: readonly string[],
  canDemoteOrgAdmin: boolean
): PortalRole {
  if (Object.keys(roleGroupMap).length === 0 || groups.length === 0) return currentRole;
  let best: PortalRole | null = null;
  for (const gid of groups) {
    const mapped = roleGroupMap[gid];
    if (mapped && (!best || ROLE_PRIVILEGE_RANK[mapped] > ROLE_PRIVILEGE_RANK[best])) best = mapped;
  }
  if (!best) return currentRole;
  if (currentRole === "ORG_ADMIN" && best !== "ORG_ADMIN" && !canDemoteOrgAdmin) return "ORG_ADMIN";
  return best;
}

export async function handleAdminDoPortalSsoSubroute(params: {
  readonly path: string;
  readonly request: Request;
  readonly env: WorkerEnv;
  readonly portalRepo: PortalRepo;
  readonly actorUser?: PortalUserDto;
  readonly actorOrg?: PortalOrgDto;
}): Promise<Response | null> {
  const { path, request, env, portalRepo, actorUser, actorOrg } = params;
  const sql = portalRepo.sql;
  const now = Date.now();

  const breakGlassMatch = /^\/admin-orgs\/(ORG_[A-Z0-9]{6,16})\/sso-break-glass$/.exec(path);
  if (breakGlassMatch && request.method === "POST") {
    const orgId = breakGlassMatch[1]!;
    if (!portalRepo.getOrgRow(orgId))
      return jsonResponse({ error: "ORGANIZATION NOT FOUND", code: "ORG_NOT_FOUND" }, 404);
    const body = (await request.json().catch(() => ({}))) as { ownerEmail?: string };
    const cur = getOrgSsoRow(sql, orgId) ?? emptyOrgSsoRow(orgId);
    upsertOrgSsoRow(sql, { ...cur, enforce_sso: 0, updated_at: now });
    appendOrgAuditEvent({
      sql,
      orgId,
      actorId: "OWNER",
      actorEmail: body.ownerEmail ?? "OWNER",
      actorRole: "OWNER",
      action: "OWNER_SSO_BREAK_GLASS_DISABLED",
      targetId: orgId,
      meta: { enforceSso: false },
      nowMs: now
    });
    return jsonResponse({ ok: true, sso: formatAdminOrgSsoSummaryDto(sql, orgId) });
  }

  if (path === "/portal/sso-public/discover" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { email?: string };
    return jsonResponse(
      discoverHrdForEmail(sql, (id) => portalRepo.getOrgRow(id), String(body.email ?? ""))
    );
  }

  if (path === "/portal/sso-public/runtime" && request.method === "POST") {
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
    const body = (await request.json().catch(() => ({}))) as { orgId?: string };
    const orgId = String(body.orgId ?? "")
      .trim()
      .toUpperCase();
    const orgRow = portalRepo.getOrgRow(orgId);
    const ssoRow = getOrgSsoRow(sql, orgId);
    if (!orgRow || orgRow.status !== "ACTIVE" || !ssoRow || ssoRow.enabled !== 1) {
      return jsonResponse(
        { error: "ORGANIZATION ENTERPRISE SSO IS NOT ENABLED", code: "SSO_NOT_ENABLED" },
        403
      );
    }
    const verifiedDomains = parseStringArray(ssoRow.verified_domains_json);
    if (
      !ssoRow.issuer_url ||
      !ssoRow.client_id ||
      !ssoRow.encrypted_client_secret ||
      verifiedDomains.length === 0
    ) {
      return jsonResponse(
        { error: "SSO CONFIGURATION INCOMPLETE", code: "SSO_MISCONFIGURED" },
        403
      );
    }
    const secretBytes = await decryptAesGcmAtRest(
      ssoRow.encrypted_client_secret,
      keyRes.key,
      buildOrgSsoSecretAad(orgId)
    );
    const clientSecret = new TextDecoder().decode(secretBytes);
    secretBytes.fill(0);
    return jsonResponse({
      ok: true,
      orgId,
      issuerUrl: ssoRow.issuer_url,
      clientId: ssoRow.client_id,
      clientSecret,
      verifiedDomains
    });
  }

  if (path === "/portal/sso-public/complete-login" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      orgId: string;
      ttlHours?: number;
      identity: VerifiedOidcIdentity;
    };
    const orgId = String(body.orgId ?? "")
      .trim()
      .toUpperCase();
    const orgRow = portalRepo.getOrgRow(orgId);
    const ssoRow = getOrgSsoRow(sql, orgId);
    if (!orgRow || orgRow.status !== "ACTIVE" || !ssoRow || ssoRow.enabled !== 1) {
      return jsonResponse({ error: "ORGANIZATION SSO UNAVAILABLE", code: "SSO_NOT_ENABLED" }, 403);
    }
    const identity = body.identity;
    const userRow = queryPortalUserByEmail(sql, identity.email);
    if (!userRow || userRow.org_id !== orgId) {
      appendOrgAuditEvent({
        sql,
        orgId,
        actorId: "OIDC_UNINVITED",
        actorEmail: "uninvited",
        actorRole: "NONE",
        action: "SSO_LOGIN_DENIED_UNINVITED",
        targetId: identity.domain,
        meta: { reason: "PORTAL_USER_NOT_INVITED" },
        nowMs: now
      });
      return jsonResponse(
        {
          error:
            "YOUR CORPORATE ACCOUNT IS NOT INVITED TO THIS AIRLINE PORTAL — CONTACT YOUR ORG_ADMIN",
          code: "PORTAL_USER_NOT_INVITED"
        },
        403
      );
    }
    if (userRow.status === "DISABLED") {
      return jsonResponse(
        { error: "PORTAL ACCOUNT IS DISABLED", code: "PORTAL_USER_DISABLED" },
        403
      );
    }
    if (
      userRow.external_subject_id &&
      !timingSafeEqualStrings(userRow.external_subject_id, identity.externalSubjectId)
    ) {
      appendOrgAuditEvent({
        sql,
        orgId,
        actorId: userRow.user_id,
        actorEmail: userRow.email,
        actorRole: userRow.role,
        action: "SSO_LOGIN_BLOCKED_SUBJECT_MISMATCH",
        targetId: userRow.user_id,
        meta: { alg: identity.alg },
        nowMs: now
      });
      return jsonResponse(
        {
          error: "SSO DIRECTORY SUBJECT CHANGED FOR THIS EMAIL — CONTACT YOUR ORG_ADMIN",
          code: "OIDC_SUBJECT_MISMATCH"
        },
        403
      );
    }

    const activeAdmins = listPortalOrgUsers(sql, orgId).filter(
      (u) => u.role === "ORG_ADMIN" && u.status === "ACTIVE"
    );
    const canDemote = !(
      userRow.role === "ORG_ADMIN" &&
      userRow.status === "ACTIVE" &&
      activeAdmins.length <= 1
    );
    const nextRole = resolveGroupMappedRole(
      userRow.role as PortalRole,
      parseRoleGroupMap(ssoRow.role_group_map_json),
      identity.groups,
      canDemote
    );
    const nextDisplay = userRow.display_name || identity.displayName;
    const isFirstBind = !userRow.external_subject_id;

    sql.exec(
      `UPDATE portal_users
       SET status = 'ACTIVE', role = ?, display_name = ?, auth_provider = 'oidc_sso', external_subject_id = ?, fail_count = 0, locked_until = 0, session_version = ?, invite_token_hash = '', invite_expires_at = 0, updated_at = ?
       WHERE user_id = ?`,
      nextRole,
      nextDisplay,
      identity.externalSubjectId,
      userRow.session_version + 1,
      now,
      userRow.user_id
    );

    const ticketId = `ssoh_${base64UrlEncode(crypto.getRandomValues(new Uint8Array(24)))}`;
    const ticketHash = await hashHandoffTicket(ticketId);
    const ttlHours = Math.max(1, Math.min(8, Math.floor(Number(body.ttlHours) || 4)));
    sql.exec("DELETE FROM sso_handoff_tickets WHERE expires_at < ?", now);
    sql.exec(
      "INSERT INTO sso_handoff_tickets (ticket_hash, org_id, user_id, ttl_hours, expires_at) VALUES (?, ?, ?, ?, ?)",
      ticketHash,
      orgId,
      userRow.user_id,
      ttlHours,
      now + HANDOFF_TICKET_TTL_MS
    );

    appendOrgAuditEvent({
      sql,
      orgId,
      actorId: userRow.user_id,
      actorEmail: userRow.email,
      actorRole: nextRole,
      action: isFirstBind ? "SSO_SUBJECT_BOUND" : "SSO_LOGIN_SUCCEEDED",
      targetId: userRow.user_id,
      meta: { alg: identity.alg, kid: identity.kid, role: nextRole },
      nowMs: now
    });
    return jsonResponse({ ok: true, ticketId, exp: now + HANDOFF_TICKET_TTL_MS });
  }

  if (path === "/portal/sso-public/exchange-handoff" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { ticketId?: string; orgId?: string };
    const ticketHash = await hashHandoffTicket(String(body.ticketId ?? ""));
    const tRow = sql
      .exec<SsoHandoffTicketSqlRow>(
        "SELECT * FROM sso_handoff_tickets WHERE ticket_hash = ?",
        ticketHash
      )
      .toArray()[0];
    sql.exec("DELETE FROM sso_handoff_tickets WHERE ticket_hash = ?", ticketHash);
    if (!tRow || tRow.org_id !== body.orgId || now > tRow.expires_at) {
      return jsonResponse(
        { error: "SSO HANDOFF EXPIRED OR ALREADY USED", code: "OIDC_HANDOFF_EXPIRED" },
        403
      );
    }
    const uRow = queryPortalUserById(sql, tRow.user_id);
    const oRow = portalRepo.getOrgRow(tRow.org_id);
    if (!uRow || uRow.status !== "ACTIVE" || !oRow || oRow.status !== "ACTIVE") {
      return jsonResponse(
        { error: "PORTAL ACCOUNT UNAVAILABLE", code: "PORTAL_SESSION_REVOKED" },
        403
      );
    }
    return jsonResponse({
      ok: true,
      user: formatPortalUserDto(uRow),
      org: portalRepo.formatOrgDto(oRow),
      ttlHours: tRow.ttl_hours
    });
  }

  if (!path.startsWith("/portal/sso/")) return null;
  if (!actorUser || !actorOrg || actorUser.role !== "ORG_ADMIN") {
    return jsonResponse({ error: "ORG_ADMIN ROLE REQUIRED", code: "PORTAL_ROLE_FORBIDDEN" }, 403);
  }
  const orgId = actorOrg.orgId;
  const cur = getOrgSsoRow(sql, orgId) ?? emptyOrgSsoRow(orgId);

  if (path === "/portal/sso/config" && request.method === "POST") {
    return jsonResponse({ ok: true, sso: formatOrgSsoConfigDto(sql, orgId) });
  }
  if (actorOrg.billingHold) {
    return jsonResponse(
      {
        error: "ORGANIZATION ACCOUNT IS ON BILLING HOLD — CONTACT OWNER SUPPORT",
        code: "ORG_BILLING_HOLD"
      },
      403
    );
  }

  if (path === "/portal/sso/config" && request.method === "PUT") {
    const body = (await request.json().catch(() => ({}))) as z.infer<
      typeof PortalSsoConfigUpdateSchema
    >;
    let nextIssuer = cur.issuer_url;
    if (body.issuerUrl !== undefined) {
      if (body.issuerUrl === "") nextIssuer = "";
      else {
        const v = normalizeAndValidateOidcIssuerUrl(body.issuerUrl);
        if (!v.ok) return jsonResponse({ error: v.error, code: v.code }, v.status);
        nextIssuer = v.issuerUrl;
      }
    }
    const nextClientId = body.clientId !== undefined ? body.clientId.trim() : cur.client_id;
    let nextEncSecret = cur.encrypted_client_secret;
    if (body.clientSecret !== undefined) {
      const keyRes = await resolveSsoEncryptionKey(env);
      if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
      nextEncSecret = await encryptAesGcmAtRest(
        new TextEncoder().encode(body.clientSecret),
        keyRes.key,
        buildOrgSsoSecretAad(orgId)
      );
    }
    const coordsChanged = nextIssuer !== cur.issuer_url || nextClientId !== cur.client_id;
    const nextTestedAt = coordsChanged ? 0 : cur.last_tested_at;
    const verifiedDomains = parseStringArray(cur.verified_domains_json);
    const nextEnabled = body.enabled !== undefined ? body.enabled : cur.enabled === 1;
    const nextEnforce = nextEnabled
      ? body.enforceSso !== undefined
        ? body.enforceSso
        : cur.enforce_sso === 1
      : false;

    if (
      (nextEnabled || nextEnforce) &&
      (verifiedDomains.length === 0 ||
        !nextIssuer ||
        !nextClientId ||
        !nextEncSecret ||
        nextTestedAt <= 0)
    ) {
      return jsonResponse(
        {
          error:
            "VERIFY AT LEAST ONE DOMAIN, SAVE CLIENT SECRET & TEST CONNECTION BEFORE ENABLING SSO",
          code: "SSO_PREREQUISITES_INCOMPLETE"
        },
        400
      );
    }
    const nextExpires =
      body.secretExpiresAt !== undefined ? body.secretExpiresAt : cur.secret_expires_at;
    const nextGroupMap =
      body.roleGroupMap !== undefined ? JSON.stringify(body.roleGroupMap) : cur.role_group_map_json;

    upsertOrgSsoRow(sql, {
      ...cur,
      issuer_url: nextIssuer,
      client_id: nextClientId,
      encrypted_client_secret: nextEncSecret,
      secret_expires_at: nextExpires,
      role_group_map_json: nextGroupMap,
      enabled: nextEnabled ? 1 : 0,
      enforce_sso: nextEnforce ? 1 : 0,
      last_tested_at: nextTestedAt,
      updated_at: now
    });
    appendOrgAuditEvent({
      sql,
      orgId,
      actorId: actorUser.userId,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: "SSO_CONFIG_UPDATED",
      targetId: orgId,
      meta: {
        enabled: nextEnabled,
        enforceSso: nextEnforce,
        issuerUrl: nextIssuer,
        hasClientSecret: Boolean(nextEncSecret),
        secretExpiresAt: nextExpires
      },
      nowMs: now
    });
    return jsonResponse({ ok: true, sso: formatOrgSsoConfigDto(sql, orgId) });
  }

  if (path === "/portal/sso/record-test" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      issuerUrl: string;
      clientId: string;
      clientSecret?: string;
    };
    const v = normalizeAndValidateOidcIssuerUrl(body.issuerUrl);
    if (!v.ok) return jsonResponse({ error: v.error, code: v.code }, v.status);
    let nextEnc = cur.encrypted_client_secret;
    if (body.clientSecret) {
      const keyRes = await resolveSsoEncryptionKey(env);
      if (!keyRes.ok) return jsonResponse({ error: keyRes.error, code: keyRes.code }, 503);
      nextEnc = await encryptAesGcmAtRest(
        new TextEncoder().encode(body.clientSecret),
        keyRes.key,
        buildOrgSsoSecretAad(orgId)
      );
    } else if (!nextEnc) {
      return jsonResponse(
        { error: "CLIENT SECRET REQUIRED FOR TEST", code: "CLIENT_SECRET_MISSING" },
        400
      );
    }
    upsertOrgSsoRow(sql, {
      ...cur,
      issuer_url: v.issuerUrl,
      client_id: body.clientId.trim(),
      encrypted_client_secret: nextEnc,
      last_tested_at: now,
      updated_at: now
    });
    appendOrgAuditEvent({
      sql,
      orgId,
      actorId: actorUser.userId,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: "SSO_CONNECTION_TESTED",
      targetId: orgId,
      meta: { issuerUrl: v.issuerUrl },
      nowMs: now
    });
    return jsonResponse({ ok: true, sso: formatOrgSsoConfigDto(sql, orgId) });
  }

  if (path === "/portal/sso/domains/challenge" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { domain?: string };
    const domRes = normalizeAndValidateCorporateDomain(String(body.domain ?? ""));
    if (!domRes.ok) return jsonResponse({ error: domRes.error, code: domRes.code }, domRes.status);
    const domain = domRes.domain;
    const owner = findOrgClaimingVerifiedDomain(sql, domain);
    if (owner && owner !== orgId)
      return jsonResponse(
        {
          error: "DOMAIN IS ALREADY VERIFIED BY ANOTHER ORGANIZATION",
          code: "DOMAIN_ALREADY_CLAIMED"
        },
        409
      );
    if (owner === orgId)
      return jsonResponse(
        { error: "DOMAIN IS ALREADY VERIFIED", code: "DOMAIN_ALREADY_VERIFIED" },
        409
      );
    const existingPending = parsePendingDomains(cur.pending_domains_json).filter(
      (p) => p.domain !== domain
    );
    const challenge: OrgSsoPendingDomainDto = {
      domain,
      txtHost: `_downlock-verify.${domain}`,
      txtValue: `downlock-verify=${base64UrlEncode(crypto.getRandomValues(new Uint8Array(24)))}`,
      createdAt: now
    };
    upsertOrgSsoRow(sql, {
      ...cur,
      pending_domains_json: JSON.stringify([...existingPending.slice(-9), challenge]),
      updated_at: now
    });
    appendOrgAuditEvent({
      sql,
      orgId,
      actorId: actorUser.userId,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: "SSO_DOMAIN_CHALLENGE_CREATED",
      targetId: domain,
      meta: { txtHost: challenge.txtHost },
      nowMs: now
    });
    return jsonResponse({ ok: true, challenge, sso: formatOrgSsoConfigDto(sql, orgId) });
  }

  if (path === "/portal/sso/domains/pending-lookup" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { domain?: string };
    const domRes = normalizeAndValidateCorporateDomain(String(body.domain ?? ""));
    if (!domRes.ok) return jsonResponse({ error: domRes.error, code: domRes.code }, domRes.status);
    const owner = findOrgClaimingVerifiedDomain(sql, domRes.domain);
    if (owner && owner !== orgId)
      return jsonResponse(
        {
          error: "DOMAIN IS ALREADY VERIFIED BY ANOTHER ORGANIZATION",
          code: "DOMAIN_ALREADY_CLAIMED"
        },
        409
      );
    const found = parsePendingDomains(cur.pending_domains_json).find(
      (p) => p.domain === domRes.domain
    );
    if (!found)
      return jsonResponse(
        {
          error: "GENERATE A DNS TXT CHALLENGE FOR THIS DOMAIN FIRST",
          code: "CHALLENGE_NOT_FOUND"
        },
        404
      );
    return jsonResponse({ ok: true, challenge: found });
  }

  if (path === "/portal/sso/domains/mark-verified" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { domain?: string };
    const domain = String(body.domain ?? "")
      .trim()
      .toLowerCase();
    const owner = findOrgClaimingVerifiedDomain(sql, domain);
    if (owner && owner !== orgId)
      return jsonResponse(
        {
          error: "DOMAIN IS ALREADY VERIFIED BY ANOTHER ORGANIZATION",
          code: "DOMAIN_ALREADY_CLAIMED"
        },
        409
      );
    const nextVerified = Array.from(
      new Set([...parseStringArray(cur.verified_domains_json), domain])
    );
    const nextPending = parsePendingDomains(cur.pending_domains_json).filter(
      (p) => p.domain !== domain
    );
    upsertOrgSsoRow(sql, {
      ...cur,
      verified_domains_json: JSON.stringify(nextVerified),
      pending_domains_json: JSON.stringify(nextPending),
      updated_at: now
    });
    appendOrgAuditEvent({
      sql,
      orgId,
      actorId: actorUser.userId,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: "SSO_DOMAIN_VERIFIED",
      targetId: domain,
      meta: { verifiedDomains: nextVerified },
      nowMs: now
    });
    return jsonResponse({ ok: true, sso: formatOrgSsoConfigDto(sql, orgId) });
  }

  if (path === "/portal/sso/domains/remove" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { domain?: string };
    const domain = String(body.domain ?? "")
      .trim()
      .toLowerCase();
    const nextVerified = parseStringArray(cur.verified_domains_json).filter((d) => d !== domain);
    const nextPending = parsePendingDomains(cur.pending_domains_json).filter(
      (p) => p.domain !== domain
    );
    const keepEnabled = nextVerified.length > 0 && cur.enabled === 1;
    upsertOrgSsoRow(sql, {
      ...cur,
      verified_domains_json: JSON.stringify(nextVerified),
      pending_domains_json: JSON.stringify(nextPending),
      enabled: keepEnabled ? 1 : 0,
      enforce_sso: keepEnabled && cur.enforce_sso === 1 ? 1 : 0,
      updated_at: now
    });
    appendOrgAuditEvent({
      sql,
      orgId,
      actorId: actorUser.userId,
      actorEmail: actorUser.email,
      actorRole: actorUser.role,
      action: "SSO_DOMAIN_REMOVED",
      targetId: domain,
      meta: { remainingVerifiedCount: nextVerified.length },
      nowMs: now
    });
    return jsonResponse({ ok: true, sso: formatOrgSsoConfigDto(sql, orgId) });
  }

  return null;
}
