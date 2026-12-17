import { z } from "zod";
import {
  generatePortalOpaqueId,
  generateWrappedOrgEcdsaKeypair
} from "./portal-crypto";
import type {
  OrgPublicSigningKeyDto,
  OrgTrustAnchorDto,
  PackReleasePolicy
} from "./types";

export const ORG_AUDIT_RETENTION_MS = 548 * 24 * 60 * 60 * 1000; // 18 months (within 12-24m window)
export const PORTAL_INVITE_TTL_MS = 72 * 60 * 60 * 1000; // 72h single-use invite expiry
export const SPACE_ROTATION_WINDOW_MS = 24 * 60 * 60 * 1000;
export const SPACE_ROTATION_MAX_PER_24H = 3;

export const PortalRoleSchema = z.enum([
  "ORG_ADMIN",
  "STATION_ADMIN",
  "PACK_AUDITOR"
]);

export const PackReleasePolicySchema = z.enum([
  "STRICT_QA_AUDIT",
  "STREAMLINED"
]);

export const PortalAuthProviderSchema = z.enum(["password_totp", "oidc_sso"]);

const SafeSpaceIdSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_-]{2,24}$/)
  .refine((id) => !id.startsWith("SPC_") && !id.startsWith("P_"), {
    message: "BYOP OR PERSONAL SPACES CANNOT BE ASSIGNED TO AN ORGANIZATION"
  });

export const AdminCreateOrgSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    packReleasePolicy: PackReleasePolicySchema.optional(),
    spaceIds: z.array(SafeSpaceIdSchema).max(200).optional(),
    initialAdminEmail: z.string().trim().email().max(120).optional(),
    initialAdminDisplayName: z.string().trim().max(80).optional(),
    initialAdminEmployeeNumber: z.string().trim().max(32).optional()
  })
  .strict();

export const AdminUpdateOrgSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    status: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
    billingHold: z.boolean().optional(),
    packReleasePolicy: PackReleasePolicySchema.optional(),
    spaceIds: z.array(SafeSpaceIdSchema).max(200).optional()
  })
  .strict();

export const PortalInviteUserSchema = z
  .object({
    email: z.string().trim().email().max(120),
    role: PortalRoleSchema,
    displayName: z.string().trim().max(80).optional(),
    employeeNumber: z.string().trim().max(32).optional(),
    assignedSpaceIds: z.array(SafeSpaceIdSchema).max(200).optional()
  })
  .strict();

export const PortalUpdateUserSchema = z
  .object({
    role: PortalRoleSchema.optional(),
    status: z.enum(["ACTIVE", "DISABLED"]).optional(),
    displayName: z.string().trim().max(80).optional(),
    employeeNumber: z.string().trim().max(32).optional(),
    assignedSpaceIds: z.array(SafeSpaceIdSchema).max(200).optional()
  })
  .strict();

export const AdminResetPortalUserSchema = z
  .object({
    action: z.enum(["DISABLE", "ENABLE", "RESET_TOTP"])
  })
  .strict();

export const PortalLoginSchema = z
  .object({
    email: z.string().trim().email().max(120),
    password: z.string().min(1).max(200),
    totpCode: z.string().trim().regex(/^\d{6}$/),
    ttlHours: z.number().int().min(1).max(8).optional()
  })
  .strict();

export const PortalInviteInspectSchema = z
  .object({
    inviteToken: z.string().trim().min(16).max(256)
  })
  .strict();

export const PortalInviteAcceptSchema = z
  .object({
    inviteToken: z.string().trim().min(16).max(256),
    password: z.string().min(12).max(200),
    totpCode: z.string().trim().regex(/^\d{6}$/),
    displayName: z.string().trim().max(80).optional(),
    employeeNumber: z.string().trim().max(32).optional()
  })
  .strict();

export const PortalSpaceRotateSchema = z
  .object({
    graceDays: z.number().int().min(0).max(30)
  })
  .strict();

export const PortalSpaceFreezeSchema = z
  .object({
    frozen: z.boolean()
  })
  .strict();

export const PortalGovernanceUpdateSchema = z
  .object({
    packReleasePolicy: PackReleasePolicySchema
  })
  .strict();

export const PortalAuditSignSchema = z
  .object({
    packId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    version: z.string().trim().min(1).max(32),
    canonicalSha256: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[0-9a-f]{64}$/),
    verdict: z.enum(["PASS", "FAIL"]),
    findingsSummary: z.string().trim().max(600).optional()
  })
  .strict();

export interface OrgSigningKeySqlRow extends Record<string, SqlStorageValue> {
  key_id: string;
  org_id: string;
  status: string;
  public_key_spki_b64: string;
  private_key_pkcs8_enc: string;
  created_at: number;
  retired_at: number | null;
}

export interface OrgAuditLogSqlRow extends Record<string, SqlStorageValue> {
  event_id: string;
  org_id: string;
  actor_id: string;
  actor_email: string;
  actor_role: string;
  action: string;
  target_id: string;
  meta_json: string;
  created_at: number;
}

export interface OrgAuditEventDto {
  readonly eventId: string;
  readonly orgId: string;
  readonly actorId: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly action: string;
  readonly targetId: string;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

export function initPortalKeyAndAuditTables(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS org_signing_keys (
      key_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      public_key_spki_b64 TEXT NOT NULL,
      private_key_pkcs8_enc TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      retired_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_org_keys_org ON org_signing_keys(org_id);
    CREATE TABLE IF NOT EXISTS org_audit_log (
      event_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_email TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_id TEXT NOT NULL DEFAULT '',
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_org_audit_org_ts ON org_audit_log(org_id, created_at DESC);
  `);
}

export async function provisionOrRotateOrgSigningKey(
  sql: SqlStorage,
  aesKey: CryptoKey,
  orgId: string,
  nowMs = Date.now()
): Promise<OrgPublicSigningKeyDto> {
  const existingRows = sql
    .exec<OrgSigningKeySqlRow>(
      "SELECT * FROM org_signing_keys WHERE org_id = ? ORDER BY created_at DESC",
      orgId
    )
    .toArray();

  for (const row of existingRows) {
    if (row.status === "ACTIVE") {
      sql.exec(
        "UPDATE org_signing_keys SET status = 'RETIRED', private_key_pkcs8_enc = '', retired_at = ? WHERE key_id = ?",
        nowMs,
        row.key_id
      );
    }
  }

  const generated = await generateWrappedOrgEcdsaKeypair(aesKey, orgId);
  sql.exec(
    `INSERT INTO org_signing_keys
      (key_id, org_id, status, public_key_spki_b64, private_key_pkcs8_enc, created_at, retired_at)
     VALUES (?, ?, 'ACTIVE', ?, ?, ?, NULL)`,
    generated.keyId,
    orgId,
    generated.publicKeySpkiB64,
    generated.encryptedPrivateKeyPkcs8,
    nowMs
  );

  return {
    keyId: generated.keyId,
    publicKeySpkiB64: generated.publicKeySpkiB64,
    createdAt: nowMs,
    retiredAt: null
  };
}

export function getActiveOrgSigningKeyRow(
  sql: SqlStorage,
  orgId: string
): OrgSigningKeySqlRow | null {
  const rows = sql
    .exec<OrgSigningKeySqlRow>(
      "SELECT * FROM org_signing_keys WHERE org_id = ? ORDER BY created_at DESC",
      orgId
    )
    .toArray();
  return (
    rows.find(
      (r) => r.status === "ACTIVE" && Boolean(r.private_key_pkcs8_enc)
    ) ?? null
  );
}

export function buildOrgTrustAnchorFromKeys(params: {
  readonly sql: SqlStorage;
  readonly orgId: string;
  readonly orgName: string;
  readonly packReleasePolicy: PackReleasePolicy;
}): OrgTrustAnchorDto {
  const rows = params.sql
    .exec<OrgSigningKeySqlRow>(
      "SELECT * FROM org_signing_keys WHERE org_id = ? ORDER BY created_at DESC",
      params.orgId
    )
    .toArray();

  let activeKey: OrgPublicSigningKeyDto | null = null;
  const retiredKeys: OrgPublicSigningKeyDto[] = [];

  for (const r of rows) {
    const pub: OrgPublicSigningKeyDto = {
      keyId: r.key_id,
      publicKeySpkiB64: r.public_key_spki_b64,
      createdAt: r.created_at,
      retiredAt: r.retired_at
    };
    if (r.status === "ACTIVE" && !activeKey) {
      activeKey = pub;
    } else if (retiredKeys.length < 12) {
      retiredKeys.push(pub);
    }
  }

  return {
    orgId: params.orgId,
    orgName: params.orgName,
    packReleasePolicy: params.packReleasePolicy,
    activeKey,
    retiredKeys
  };
}

export function appendOrgAuditEvent(params: {
  readonly sql: SqlStorage;
  readonly orgId: string;
  readonly actorId: string;
  readonly actorEmail: string;
  readonly actorRole: string;
  readonly action: string;
  readonly targetId?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly nowMs?: number;
}): OrgAuditEventDto {
  const now = params.nowMs ?? Date.now();
  params.sql.exec(
    "DELETE FROM org_audit_log WHERE created_at < ?",
    now - ORG_AUDIT_RETENTION_MS
  );

  const eventId = generatePortalOpaqueId("AUD", 10);
  const safeEmail = params.actorEmail.trim().toLowerCase().slice(0, 120) || "owner";
  const safeTarget = (params.targetId ?? "").trim().slice(0, 96);
  const safeMeta = params.meta ?? {};

  params.sql.exec(
    `INSERT INTO org_audit_log
      (event_id, org_id, actor_id, actor_email, actor_role, action, target_id, meta_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    eventId,
    params.orgId,
    params.actorId.trim().slice(0, 48),
    safeEmail,
    params.actorRole.trim().toUpperCase().slice(0, 32),
    params.action.trim().toUpperCase().slice(0, 48),
    safeTarget,
    JSON.stringify(safeMeta),
    now
  );

  return {
    eventId,
    orgId: params.orgId,
    actorId: params.actorId,
    actorEmail: safeEmail,
    actorRole: params.actorRole,
    action: params.action,
    targetId: safeTarget,
    meta: safeMeta,
    createdAt: now
  };
}

export function listOrgAuditEvents(
  sql: SqlStorage,
  orgId: string,
  limit = 250,
  allowedTargets?: ReadonlySet<string>
): OrgAuditEventDto[] {
  const rows = sql
    .exec<OrgAuditLogSqlRow>(
      "SELECT * FROM org_audit_log WHERE org_id = ? ORDER BY created_at DESC LIMIT ?",
      orgId,
      Math.max(1, Math.min(1_000, limit))
    )
    .toArray();

  const out: OrgAuditEventDto[] = [];
  for (const r of rows) {
    if (allowedTargets && !allowedTargets.has(r.target_id)) {
      continue;
    }
    let meta: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(r.meta_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        meta = parsed as Record<string, unknown>;
      }
    } catch {
      meta = {};
    }
    out.push({
      eventId: r.event_id,
      orgId: r.org_id,
      actorId: r.actor_id,
      actorEmail: r.actor_email,
      actorRole: r.actor_role,
      action: r.action,
      targetId: r.target_id,
      meta,
      createdAt: r.created_at
    });
  }
  return out;
}

export function escapeFormulaSafeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? "" : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function serializeOrgAuditCsv(events: readonly OrgAuditEventDto[]): string {
  const lines = [
    "EVENT_ID,TIMESTAMP_UTC,ORG_ID,ACTOR_ID,ACTOR_EMAIL,ACTOR_ROLE,ACTION,TARGET_ID,SUMMARY_JSON"
  ];
  for (const ev of events) {
    lines.push(
      [
        escapeFormulaSafeCsvCell(ev.eventId),
        escapeFormulaSafeCsvCell(new Date(ev.createdAt).toISOString()),
        escapeFormulaSafeCsvCell(ev.orgId),
        escapeFormulaSafeCsvCell(ev.actorId),
        escapeFormulaSafeCsvCell(ev.actorEmail),
        escapeFormulaSafeCsvCell(ev.actorRole),
        escapeFormulaSafeCsvCell(ev.action),
        escapeFormulaSafeCsvCell(ev.targetId),
        escapeFormulaSafeCsvCell(JSON.stringify(ev.meta))
      ].join(",")
    );
  }
  return lines.join("\r\n");
}
