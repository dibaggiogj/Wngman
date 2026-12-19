import { z } from "zod";
import { generateOpaqueGroupId } from "./crew-group-policy";
import {
  executeIssueDeviceLinkToken,
  executeRedeemDeviceLinkToken,
  executeRehydrateByAnchor,
  findPassRowByAnchorHash,
  rowToPassDto
} from "./do-passes-link";
import {
  jsonResponse,
  type PassCountsSummary,
  type PassStatus,
  type PassType,
  type TrialDurationDays,
  type TrialSettingsRecord
} from "./types";

export interface PassSqlRow extends Record<string, SqlStorageValue> {
  pass_id: string;
  pass_type: string;
  status: string;
  active_space_id: string;
  pass_ver: number;
  expires_at: number;
  created_at: number;
  updated_at: number;
  sponsored_group_id: string | null;
  anchor_hash: string | null;
}

export interface PassDeviceSqlRow extends Record<string, SqlStorageValue> {
  pass_id: string;
  device_id: string;
  anchor_hash: string;
  linked_at: number;
  last_seen_at: number;
}

export interface PassLinkTokenSqlRow extends Record<string, SqlStorageValue> {
  token_hash: string;
  pass_id: string;
  issued_by_device: string;
  expires_at: number;
  used_at: number | null;
}

export interface TrialSettingsSqlRow extends Record<string, SqlStorageValue> {
  id: number;
  duration_days: number;
  space_join_velocity_cap_30d: number;
  paid_first_threshold_pct: number;
  updated_at: number;
}

interface PassTypeCountRow extends Record<string, SqlStorageValue> {
  pass_type: string;
  c: number;
}

export const DEFAULT_TRIAL_SETTINGS: TrialSettingsRecord = {
  durationDays: 90,
  spaceJoinVelocityCap30d: 25,
  paidFirstThresholdPct: 80,
  updatedAt: 0
};

export const AdminTrialSettingsUpdateSchema = z.object({
  durationDays: z
    .union([z.literal(90), z.literal(60), z.literal(30), z.literal(14), z.literal(0)])
    .optional(),
  spaceJoinVelocityCap30d: z.number().int().min(2).max(500).optional(),
  paidFirstThresholdPct: z.number().int().min(10).max(100).optional()
});

export interface PassDto {
  readonly passId: string;
  readonly passType: PassType;
  readonly status: PassStatus;
  readonly activeSpaceId: string;
  readonly passVer: number;
  readonly expiresAt: number;
  readonly sponsoredGroupId: string | null;
}

export class PassesRepo {
  private readonly sql: SqlStorage;

  public static initSchema(sql: SqlStorage): void {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS passes (
        pass_id TEXT PRIMARY KEY,
        pass_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        active_space_id TEXT NOT NULL,
        pass_ver INTEGER NOT NULL DEFAULT 1,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        sponsored_group_id TEXT,
        anchor_hash TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_passes_anchor ON passes(anchor_hash);
      CREATE TABLE IF NOT EXISTS pass_devices (
        pass_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        anchor_hash TEXT NOT NULL DEFAULT '',
        linked_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        PRIMARY KEY (pass_id, device_id)
      );
      CREATE TABLE IF NOT EXISTS pass_link_tokens (
        token_hash TEXT PRIMARY KEY,
        pass_id TEXT NOT NULL,
        issued_by_device TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS trial_settings (
        id INTEGER PRIMARY KEY,
        duration_days INTEGER NOT NULL DEFAULT 90,
        space_join_velocity_cap_30d INTEGER NOT NULL DEFAULT 25,
        paid_first_threshold_pct INTEGER NOT NULL DEFAULT 80,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pow_nonces (
        challenge_id TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  public constructor(sql: SqlStorage, options?: { readonly skipSchemaInit?: boolean }) {
    this.sql = sql;
    if (!options?.skipSchemaInit) {
      PassesRepo.initSchema(this.sql);
    }
  }

  public getTrialSettings(): TrialSettingsRecord {
    const row = this.sql
      .exec<TrialSettingsSqlRow>("SELECT * FROM trial_settings WHERE id = 1")
      .toArray()[0];
    if (!row) return DEFAULT_TRIAL_SETTINGS;
    const dur = Number(row.duration_days);
    const validDur: TrialDurationDays =
      dur === 90 || dur === 60 || dur === 30 || dur === 14 || dur === 0 ? dur : 90;
    return {
      durationDays: validDur,
      spaceJoinVelocityCap30d: Math.max(
        2,
        Math.min(500, Number(row.space_join_velocity_cap_30d) || 25)
      ),
      paidFirstThresholdPct: Math.max(
        10,
        Math.min(100, Number(row.paid_first_threshold_pct) || 80)
      ),
      updatedAt: Number(row.updated_at) || 0
    };
  }

  public updateTrialSettings(
    patch: z.infer<typeof AdminTrialSettingsUpdateSchema>,
    nowMs = Date.now()
  ): TrialSettingsRecord {
    const cur = this.getTrialSettings();
    const next: TrialSettingsRecord = {
      durationDays: patch.durationDays !== undefined ? patch.durationDays : cur.durationDays,
      spaceJoinVelocityCap30d:
        patch.spaceJoinVelocityCap30d !== undefined
          ? patch.spaceJoinVelocityCap30d
          : cur.spaceJoinVelocityCap30d,
      paidFirstThresholdPct:
        patch.paidFirstThresholdPct !== undefined
          ? patch.paidFirstThresholdPct
          : cur.paidFirstThresholdPct,
      updatedAt: nowMs
    };
    this.sql.exec(
      "INSERT OR REPLACE INTO trial_settings (id, duration_days, space_join_velocity_cap_30d, paid_first_threshold_pct, updated_at) VALUES (1, ?, ?, ?, ?)",
      next.durationDays,
      next.spaceJoinVelocityCap30d,
      next.paidFirstThresholdPct,
      next.updatedAt
    );
    return next;
  }

  public getPassCountsSummary(nowMs = Date.now()): PassCountsSummary {
    const rows = this.sql
      .exec<PassTypeCountRow>(
        "SELECT pass_type, COUNT(*) as c FROM passes WHERE status = 'active' AND expires_at > ? GROUP BY pass_type",
        nowMs
      )
      .toArray();
    let autoTrial = 0;
    let individual = 0;
    let sponsored = 0;
    for (const r of rows) {
      const cnt = Number(r.c) || 0;
      if (r.pass_type === "AUTO_TRIAL") autoTrial += cnt;
      else if (r.pass_type === "INDIVIDUAL") individual += cnt;
      else if (r.pass_type === "SPONSORED") sponsored += cnt;
    }
    return { AUTO_TRIAL: autoTrial, INDIVIDUAL: individual, SPONSORED: sponsored };
  }

  private generateUniquePassId(): string {
    for (let i = 0; i < 16; i++) {
      const candidate = `PS_${generateOpaqueGroupId()}`;
      const existing = this.sql
        .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", candidate)
        .toArray()[0];
      if (!existing) return candidate;
    }
    return `PS_${generateOpaqueGroupId()}`;
  }

  public hasClaimedAnchor(anchorHash: string): boolean {
    return Boolean(findPassRowByAnchorHash(this.sql, anchorHash));
  }

  public mintTrialPass(params: {
    readonly challengeId: string;
    readonly challengeExpiresAt: number;
    readonly deviceId: string;
    readonly anchorHash: string;
    readonly initialSpaceId?: string;
    readonly nowMs?: number;
  }):
    | { readonly ok: true; readonly pass: PassDto }
    | {
        readonly ok: false;
        readonly status: number;
        readonly code: string;
        readonly error: string;
      } {
    const now = params.nowMs ?? Date.now();
    this.sql.exec("DELETE FROM pow_nonces WHERE expires_at < ?", now);

    if (params.anchorHash && findPassRowByAnchorHash(this.sql, params.anchorHash)) {
      return {
        ok: false,
        status: 409,
        code: "TRIAL_ALREADY_CLAIMED",
        error: "FREE TRIAL ALREADY USED ON THIS DEVICE"
      };
    }

    const used = this.sql
      .exec<{ challenge_id: string }>(
        "SELECT challenge_id FROM pow_nonces WHERE challenge_id = ?",
        params.challengeId
      )
      .toArray()[0];
    if (used) {
      return {
        ok: false,
        status: 409,
        code: "POW_CHALLENGE_REPLAYED",
        error: "VERIFICATION CHALLENGE ALREADY USED"
      };
    }

    const settings = this.getTrialSettings();
    if (settings.durationDays === 0) {
      return {
        ok: false,
        status: 503,
        code: "TRIALS_PAUSED",
        error: "FREE TRIAL ENROLLMENT TEMPORARILY PAUSED"
      };
    }

    this.sql.exec(
      "INSERT INTO pow_nonces (challenge_id, expires_at) VALUES (?, ?)",
      params.challengeId,
      params.challengeExpiresAt
    );

    const passId = this.generateUniquePassId();
    const expiresAt = now + settings.durationDays * 86_400_000;
    const activeSpaceId = params.initialSpaceId?.trim() || `personal:${passId}`;

    this.sql.exec(
      "INSERT INTO passes (pass_id, pass_type, status, active_space_id, pass_ver, expires_at, created_at, updated_at, sponsored_group_id, anchor_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      passId,
      "AUTO_TRIAL",
      "active",
      activeSpaceId,
      1,
      expiresAt,
      now,
      now,
      null,
      params.anchorHash
    );
    this.sql.exec(
      "INSERT OR REPLACE INTO pass_devices (pass_id, device_id, anchor_hash, linked_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
      passId,
      params.deviceId,
      params.anchorHash,
      now,
      now
    );

    const row = this.sql
      .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", passId)
      .toArray()[0]!;
    return { ok: true, pass: rowToPassDto(row) };
  }

  public seedProvisionedPass(params: {
    readonly passType: PassType;
    readonly deviceId: string;
    readonly anchorHash: string;
    readonly expiresAt: number;
    readonly sponsoredGroupId?: string | null;
    readonly nowMs?: number;
  }): PassDto {
    const now = params.nowMs ?? Date.now();
    const passId = this.generateUniquePassId();
    const sponsoredGroup = params.sponsoredGroupId?.trim().toUpperCase() || null;
    const activeSpaceId =
      params.passType === "SPONSORED" && sponsoredGroup ? sponsoredGroup : `personal:${passId}`;

    this.sql.exec(
      "INSERT INTO passes (pass_id, pass_type, status, active_space_id, pass_ver, expires_at, created_at, updated_at, sponsored_group_id, anchor_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      passId,
      params.passType,
      "active",
      activeSpaceId,
      1,
      params.expiresAt,
      now,
      now,
      sponsoredGroup,
      params.anchorHash
    );
    this.sql.exec(
      "INSERT OR REPLACE INTO pass_devices (pass_id, device_id, anchor_hash, linked_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
      passId,
      params.deviceId,
      params.anchorHash,
      now,
      now
    );
    const row = this.sql
      .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", passId)
      .toArray()[0]!;
    return rowToPassDto(row);
  }

  public inspectPassAndDevice(
    passId: string,
    deviceId: string
  ):
    | { readonly found: false }
    | { readonly found: true; readonly pass: PassDto; readonly deviceBound: boolean } {
    const passRow = this.sql
      .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", passId)
      .toArray()[0];
    if (!passRow) return { found: false };
    const devices = this.sql
      .exec<PassDeviceSqlRow>("SELECT * FROM pass_devices WHERE pass_id = ?", passId)
      .toArray();
    return {
      found: true,
      pass: rowToPassDto(passRow),
      deviceBound: devices.some((d) => d.device_id === deviceId)
    };
  }

  public rehydrateByAnchor = (p: Parameters<typeof executeRehydrateByAnchor>[1]) =>
    executeRehydrateByAnchor(this.sql, p);
  public issueDeviceLinkToken = (p: Parameters<typeof executeIssueDeviceLinkToken>[1]) =>
    executeIssueDeviceLinkToken(this.sql, p);
  public redeemDeviceLinkToken = (p: Parameters<typeof executeRedeemDeviceLinkToken>[1]) =>
    executeRedeemDeviceLinkToken(this.sql, p);
}

export async function handleAdminDoPassSubroute(
  path: string,
  url: URL,
  request: Request,
  repo: PassesRepo
): Promise<Response | null> {
  if (path === "/trial-settings" && request.method === "GET") {
    return jsonResponse({
      settings: repo.getTrialSettings(),
      passCounts: repo.getPassCountsSummary()
    });
  }
  if (path === "/trial-settings" && (request.method === "POST" || request.method === "PUT")) {
    const parsed = AdminTrialSettingsUpdateSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonResponse({ error: "INVALID TRIAL SETTINGS", code: "BAD_REQUEST" }, 400);
    }
    return jsonResponse({
      ok: true,
      settings: repo.updateTrialSettings(parsed.data),
      passCounts: repo.getPassCountsSummary()
    });
  }
  if (path === "/passes/check-anchor" && request.method === "GET") {
    const anchorHash = (url.searchParams.get("anchorHash") ?? "").trim();
    return jsonResponse({ claimed: Boolean(anchorHash && repo.hasClaimedAnchor(anchorHash)) });
  }
  if (path === "/passes/inspect" && request.method === "GET") {
    const passId = (url.searchParams.get("passId") ?? "").trim().toUpperCase();
    const deviceId = (url.searchParams.get("deviceId") ?? "").trim();
    return jsonResponse(repo.inspectPassAndDevice(passId, deviceId));
  }
  if (path === "/passes/mint-trial" && request.method === "POST") {
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const res = repo.mintTrialPass({
      challengeId: String(b.challengeId ?? ""),
      challengeExpiresAt: Number(b.challengeExpiresAt) || 0,
      deviceId: String(b.deviceId ?? ""),
      anchorHash: String(b.anchorHash ?? ""),
      ...(typeof b.initialSpaceId === "string" ? { initialSpaceId: b.initialSpaceId } : {}),
      ...(typeof b.nowMs === "number" ? { nowMs: b.nowMs } : {})
    });
    return jsonResponse(res, res.ok ? 200 : res.status);
  }
  if (path === "/passes/seed" && request.method === "POST") {
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const pt =
      b.passType === "INDIVIDUAL" || b.passType === "SPONSORED" ? b.passType : "AUTO_TRIAL";
    const pass = repo.seedProvisionedPass({
      passType: pt,
      deviceId: String(b.deviceId ?? ""),
      anchorHash: String(b.anchorHash ?? ""),
      expiresAt: Number(b.expiresAt) || Date.now() + 365 * 86_400_000,
      sponsoredGroupId: typeof b.sponsoredGroupId === "string" ? b.sponsoredGroupId : null,
      ...(typeof b.nowMs === "number" ? { nowMs: b.nowMs } : {})
    });
    return jsonResponse({ ok: true, pass });
  }
  if (path === "/passes/rehydrate" && request.method === "POST") {
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const res = repo.rehydrateByAnchor({
      anchorHash: String(b.anchorHash ?? ""),
      deviceId: String(b.deviceId ?? ""),
      ...(typeof b.nowMs === "number" ? { nowMs: b.nowMs } : {})
    });
    return jsonResponse(res, res.ok ? 200 : res.status);
  }
  if (path === "/passes/link-issue" && request.method === "POST") {
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const res = repo.issueDeviceLinkToken({
      passId: String(b.passId ?? ""),
      deviceId: String(b.deviceId ?? ""),
      tokenHash: String(b.tokenHash ?? ""),
      expiresAt: Number(b.expiresAt) || 0,
      ...(typeof b.nowMs === "number" ? { nowMs: b.nowMs } : {})
    });
    return jsonResponse(res, res.ok ? 200 : res.status);
  }
  if (path === "/passes/link-redeem" && request.method === "POST") {
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const res = repo.redeemDeviceLinkToken({
      tokenHash: String(b.tokenHash ?? ""),
      deviceId: String(b.deviceId ?? ""),
      anchorHash: String(b.anchorHash ?? ""),
      ...(typeof b.existingPassId === "string" ? { existingPassId: b.existingPassId } : {}),
      ...(typeof b.nowMs === "number" ? { nowMs: b.nowMs } : {})
    });
    return jsonResponse(res, res.ok ? 200 : res.status);
  }
  return null;
}
