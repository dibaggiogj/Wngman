import type { z } from "zod";
import { timingSafeEqualStrings } from "./auth";
import {
  formatBackupCodeDisplay,
  generateOpaqueGroupId,
  generateReadableBackupCode,
  hashNormalizedBackupCode,
  isValidManualBackupCode,
  normalizeBackupCode,
  type AdminCreateGroupSchema,
  type AdminUpdateGroupSchema
} from "./crew-group-policy";
import {
  ACTIVE_DEVICE_WINDOW_MS,
  type AdminCrewGroupRecord,
  type CompactGroupPolicy,
  type CompactPolicyMapDto,
  type CrewGroupStatus
} from "./types";

export * from "./crew-group-policy";

export interface CrewGroupSqlRow extends Record<string, SqlStorageValue> {
  group_id: string;
  is_default: number;
  label: string;
  notes: string;
  contacts_json: string;
  active_version: number;
  grace_version: number | null;
  grace_expires_at: number | null;
  grace_days: number;
  rotated_at: number;
  backup_code: string;
  backup_code_norm: string;
  backup_code_hash: string | null;
  headcount_limit: number;
  block_over_limit: number;
  status: string;
  created_at: number;
  updated_at: number;
}

interface DeviceCountSqlRow extends Record<string, SqlStorageValue> {
  group_id: string;
  c: number;
}

interface SingleCountRow extends Record<string, SqlStorageValue> {
  c: number;
}

export type RedeemUnlockResult =
  | {
      readonly ok: true;
      readonly requiresSwitchConfirm: true;
      readonly groupId: string;
    }
  | {
      readonly ok: true;
      readonly requiresSwitchConfirm: false;
      readonly groupId: string;
      readonly version: number;
      readonly isGrace: boolean;
      readonly graceExpiresAt: number | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

const DEVICE_PRUNE_THROTTLE_MS = 10 * 60 * 1000;
const DO_BACKUP_CODE_FAIL_WINDOW_MS = 15 * 60 * 1000;
const DO_BACKUP_CODE_FAIL_MAX = 25;

export class CrewGroupsRepo {
  private readonly sql: SqlStorage;
  private memoizedDefaultRow: CrewGroupSqlRow | null = null;
  private lastPrunedDevicesAt = 0;
  private backupCodeFailureTs: number[] = [];

  public constructor(sql: SqlStorage) {
    this.sql = sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS crew_groups (
        group_id TEXT PRIMARY KEY,
        is_default INTEGER NOT NULL DEFAULT 0,
        label TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        contacts_json TEXT NOT NULL DEFAULT '[]',
        active_version INTEGER NOT NULL DEFAULT 1,
        grace_version INTEGER,
        grace_expires_at INTEGER,
        grace_days INTEGER NOT NULL DEFAULT 7,
        rotated_at INTEGER NOT NULL,
        backup_code TEXT NOT NULL,
        backup_code_norm TEXT NOT NULL UNIQUE,
        backup_code_hash TEXT NOT NULL DEFAULT '',
        headcount_limit INTEGER NOT NULL DEFAULT 0,
        block_over_limit INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS crew_group_devices (
        group_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        last_seen_at INTEGER NOT NULL,
        PRIMARY KEY (group_id, device_id)
      );
      CREATE INDEX IF NOT EXISTS idx_crew_devices_seen ON crew_group_devices(last_seen_at);
    `);
    try {
      this.sql.exec(
        "ALTER TABLE crew_groups ADD COLUMN backup_code_hash TEXT NOT NULL DEFAULT ''"
      );
    } catch {
      // Column already exists on initialized SQLite tables
    }
    this.sql.exec(
      "CREATE INDEX IF NOT EXISTS idx_crew_groups_code_hash ON crew_groups(backup_code_hash)"
    );
    this.backfillMissingBackupCodeHashes();
  }

  private backfillMissingBackupCodeHashes(): void {
    const rows = this.sql.exec<CrewGroupSqlRow>("SELECT * FROM crew_groups").toArray();
    for (const r of rows) {
      if (!r.backup_code_hash && r.backup_code_norm) {
        this.sql.exec(
          "UPDATE crew_groups SET backup_code_hash = ? WHERE group_id = ?",
          hashNormalizedBackupCode(r.backup_code_norm),
          r.group_id
        );
      }
    }
  }

  public ensureDefaultGroupSeeded(
    legacyMeta: { readonly version: number; readonly rotatedAt: string },
    legacyEnvCode?: string,
    nowMs = Date.now()
  ): CrewGroupSqlRow {
    if (this.memoizedDefaultRow) {
      return this.memoizedDefaultRow;
    }
    const existingDefault = this.sql
      .exec<CrewGroupSqlRow>("SELECT * FROM crew_groups WHERE is_default = 1 LIMIT 1")
      .toArray()[0];
    if (existingDefault) {
      this.memoizedDefaultRow = existingDefault;
      return existingDefault;
    }

    const anyExisting = this.sql
      .exec<CrewGroupSqlRow>("SELECT * FROM crew_groups ORDER BY created_at ASC LIMIT 1")
      .toArray()[0];
    if (anyExisting) {
      this.sql.exec("UPDATE crew_groups SET is_default = 1 WHERE group_id = ?", anyExisting.group_id);
      const promoted = { ...anyExisting, is_default: 1 };
      this.memoizedDefaultRow = promoted;
      return promoted;
    }

    const groupId = this.generateUniqueGroupId();
    const version = Math.max(1, Math.floor(Number(legacyMeta.version) || 1));
    const parsedRot = Date.parse(legacyMeta.rotatedAt);
    const rotatedAt = Number.isFinite(parsedRot) ? parsedRot : nowMs;

    const trimmedLegacyCode = (legacyEnvCode ?? "").trim();
    const normLegacy = normalizeBackupCode(trimmedLegacyCode);
    const displayCode =
      normLegacy.length >= 4
        ? formatBackupCodeDisplay(trimmedLegacyCode)
        : this.generateUniqueBackupCode();

    const cleanNorm = normalizeBackupCode(displayCode);
    this.sql.exec(
      `INSERT INTO crew_groups
        (group_id, is_default, label, notes, contacts_json, active_version, grace_version, grace_expires_at, grace_days, rotated_at, backup_code, backup_code_norm, backup_code_hash, headcount_limit, block_over_limit, status, created_at, updated_at)
       VALUES (?, 1, 'DEFAULT GROUP', '', '[]', ?, NULL, NULL, 7, ?, ?, ?, ?, 0, 0, 'ACTIVE', ?, ?)`,
      groupId,
      version,
      rotatedAt,
      displayCode,
      cleanNorm,
      hashNormalizedBackupCode(cleanNorm),
      nowMs,
      nowMs
    );
    const created = this.getGroupRow(groupId)!;
    this.memoizedDefaultRow = created;
    return created;
  }

  private generateUniqueGroupId(): string {
    for (let i = 0; i < 20; i++) {
      const candidate = generateOpaqueGroupId();
      const exists = this.sql
        .exec<SingleCountRow>("SELECT COUNT(*) as c FROM crew_groups WHERE group_id = ?", candidate)
        .toArray()[0]?.c;
      if (!exists) return candidate;
    }
    return generateOpaqueGroupId();
  }

  private generateUniqueBackupCode(): string {
    for (let i = 0; i < 30; i++) {
      const candidate = generateReadableBackupCode();
      const norm = normalizeBackupCode(candidate);
      const hash = hashNormalizedBackupCode(norm);
      const exists = this.sql
        .exec<SingleCountRow>(
          "SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_hash = ?",
          hash
        )
        .toArray()[0]?.c;
      if (!exists) return candidate;
    }
    return `${generateReadableBackupCode()}-${Math.floor(10 + Math.random() * 89)}`;
  }

  public pruneExpiredDevices(nowMs = Date.now(), force = false): void {
    if (
      !force &&
      this.lastPrunedDevicesAt > 0 &&
      Math.abs(nowMs - this.lastPrunedDevicesAt) < DEVICE_PRUNE_THROTTLE_MS
    ) {
      return;
    }
    this.lastPrunedDevicesAt = nowMs;
    this.sql.exec(
      "DELETE FROM crew_group_devices WHERE last_seen_at < ?",
      nowMs - ACTIVE_DEVICE_WINDOW_MS
    );
  }

  public getGroupRow(groupId: string): CrewGroupSqlRow | undefined {
    return this.sql
      .exec<CrewGroupSqlRow>("SELECT * FROM crew_groups WHERE group_id = ?", groupId)
      .toArray()[0];
  }

  private formatAdminRecord(
    row: CrewGroupSqlRow,
    countsByGroup: ReadonlyMap<string, number>,
    nowMs = Date.now()
  ): AdminCrewGroupRecord {
    let contacts: string[] = [];
    try {
      const parsed = JSON.parse(row.contacts_json) as unknown;
      if (Array.isArray(parsed)) contacts = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      contacts = [];
    }
    const graceActive =
      row.grace_version !== null && row.grace_expires_at !== null && nowMs < row.grace_expires_at;

    return {
      groupId: row.group_id,
      isDefault: row.is_default === 1,
      label: row.label,
      notes: row.notes,
      contacts,
      activeVersion: row.active_version,
      graceVersion: graceActive ? row.grace_version : null,
      graceExpiresAt: graceActive ? row.grace_expires_at : null,
      graceDays: row.grace_days,
      rotatedAt: row.rotated_at,
      backupCode: row.backup_code,
      headcountLimit: row.headcount_limit,
      blockOverLimit: row.block_over_limit === 1,
      activeDevices30d: countsByGroup.get(row.group_id) ?? 0,
      status: (row.status as CrewGroupStatus) || "ACTIVE",
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private getDeviceCountsMap(nowMs = Date.now()): Map<string, number> {
    this.pruneExpiredDevices(nowMs);
    const rows = this.sql
      .exec<DeviceCountSqlRow>(
        "SELECT group_id, COUNT(*) as c FROM crew_group_devices GROUP BY group_id"
      )
      .toArray();
    const map = new Map<string, number>();
    for (const r of rows) map.set(r.group_id, Number(r.c) || 0);
    return map;
  }

  public listAdminGroups(nowMs = Date.now()): AdminCrewGroupRecord[] {
    const counts = this.getDeviceCountsMap(nowMs);
    const rows = this.sql
      .exec<CrewGroupSqlRow>("SELECT * FROM crew_groups ORDER BY is_default DESC, created_at ASC")
      .toArray();
    return rows.map((r) => this.formatAdminRecord(r, counts, nowMs));
  }

  public getAdminGroup(groupId: string, nowMs = Date.now()): AdminCrewGroupRecord | null {
    const row = this.getGroupRow(groupId);
    if (!row) return null;
    return this.formatAdminRecord(row, this.getDeviceCountsMap(nowMs), nowMs);
  }

  public getCompactPolicyMap(nowMs = Date.now()): CompactPolicyMapDto {
    const rows = this.sql.exec<CrewGroupSqlRow>("SELECT * FROM crew_groups").toArray();
    let defaultGroupId = "";
    const groups: Record<string, CompactGroupPolicy> = {};
    for (const r of rows) {
      if (r.is_default === 1) defaultGroupId = r.group_id;
      const graceActive =
        r.grace_version !== null && r.grace_expires_at !== null && nowMs < r.grace_expires_at;
      groups[r.group_id] = {
        groupId: r.group_id,
        isDefault: r.is_default === 1,
        activeVersion: r.active_version,
        graceVersion: graceActive ? r.grace_version : null,
        graceExpiresAt: graceActive ? r.grace_expires_at : null,
        status: (r.status as CrewGroupStatus) || "ACTIVE"
      };
    }
    return { defaultGroupId, groups };
  }

  public createGroup(
    input: z.infer<typeof AdminCreateGroupSchema>,
    nowMs = Date.now()
  ):
    | { readonly ok: true; readonly group: AdminCrewGroupRecord }
    | { readonly ok: false; readonly code: string; readonly error: string } {
    const groupId = this.generateUniqueGroupId();
    let displayCode: string;
    if (input.backupCode && input.backupCode.trim()) {
      if (!isValidManualBackupCode(input.backupCode)) {
        return {
          ok: false,
          code: "INVALID_BACKUP_CODE",
          error: "BACKUP CODE MUST BE AT LEAST 8 ALPHANUMERIC CHARACTERS"
        };
      }
      const norm = normalizeBackupCode(input.backupCode);
      const hash = hashNormalizedBackupCode(norm);
      const dup = this.sql
        .exec<SingleCountRow>(
          "SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_hash = ?",
          hash
        )
        .toArray()[0]?.c;
      if (dup) {
        return {
          ok: false,
          code: "DUPLICATE_BACKUP_CODE",
          error: "BACKUP CODE IS ALREADY USED BY ANOTHER GROUP"
        };
      }
      displayCode = formatBackupCodeDisplay(input.backupCode);
    } else {
      displayCode = this.generateUniqueBackupCode();
    }

    const contacts = Array.from(
      new Set((input.contacts ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean))
    );
    const createdNorm = normalizeBackupCode(displayCode);
    this.sql.exec(
      `INSERT INTO crew_groups
        (group_id, is_default, label, notes, contacts_json, active_version, grace_version, grace_expires_at, grace_days, rotated_at, backup_code, backup_code_norm, backup_code_hash, headcount_limit, block_over_limit, status, created_at, updated_at)
       VALUES (?, 0, ?, ?, ?, 1, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      groupId,
      input.label.trim().slice(0, 80),
      (input.notes ?? "").trim().slice(0, 1000),
      JSON.stringify(contacts),
      input.graceDays ?? 7,
      nowMs,
      displayCode,
      createdNorm,
      hashNormalizedBackupCode(createdNorm),
      input.headcountLimit ?? 0,
      input.blockOverLimit ? 1 : 0,
      nowMs,
      nowMs
    );
    return { ok: true, group: this.getAdminGroup(groupId, nowMs)! };
  }

  public updateGroup(
    groupId: string,
    input: z.infer<typeof AdminUpdateGroupSchema>,
    nowMs = Date.now()
  ):
    | { readonly ok: true; readonly group: AdminCrewGroupRecord }
    | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } {
    const cur = this.getGroupRow(groupId);
    if (!cur) return { ok: false, status: 404, code: "GROUP_NOT_FOUND", error: "GROUP NOT FOUND" };

    let nextDisplayCode = cur.backup_code;
    let nextNormCode = cur.backup_code_norm;
    if (input.backupCode !== undefined && input.backupCode.trim() !== "") {
      if (!isValidManualBackupCode(input.backupCode)) {
        return {
          ok: false,
          status: 400,
          code: "INVALID_BACKUP_CODE",
          error: "BACKUP CODE MUST BE AT LEAST 8 ALPHANUMERIC CHARACTERS"
        };
      }
      const candidateNorm = normalizeBackupCode(input.backupCode);
      const candidateHash = hashNormalizedBackupCode(candidateNorm);
      if (candidateNorm !== cur.backup_code_norm) {
        const dup = this.sql
          .exec<SingleCountRow>(
            "SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_hash = ? AND group_id != ?",
            candidateHash,
            groupId
          )
          .toArray()[0]?.c;
        if (dup) {
          return {
            ok: false,
            status: 400,
            code: "DUPLICATE_BACKUP_CODE",
            error: "BACKUP CODE IS ALREADY USED BY ANOTHER GROUP"
          };
        }
      }
      nextDisplayCode = formatBackupCodeDisplay(input.backupCode);
      nextNormCode = candidateNorm;
    }

    const nextContactsJson =
      input.contacts !== undefined
        ? JSON.stringify(
            Array.from(new Set(input.contacts.map((e) => e.trim().toLowerCase()).filter(Boolean)))
          )
        : cur.contacts_json;

    this.sql.exec(
      `UPDATE crew_groups
       SET label = ?, notes = ?, contacts_json = ?, grace_days = ?, backup_code = ?, backup_code_norm = ?, backup_code_hash = ?, headcount_limit = ?, block_over_limit = ?, status = ?, updated_at = ?
       WHERE group_id = ?`,
      input.label !== undefined ? input.label.trim().slice(0, 80) : cur.label,
      input.notes !== undefined ? input.notes.trim().slice(0, 1000) : cur.notes,
      nextContactsJson,
      input.graceDays !== undefined ? input.graceDays : cur.grace_days,
      nextDisplayCode,
      nextNormCode,
      hashNormalizedBackupCode(nextNormCode),
      input.headcountLimit !== undefined ? input.headcountLimit : cur.headcount_limit,
      input.blockOverLimit !== undefined ? (input.blockOverLimit ? 1 : 0) : cur.block_over_limit,
      input.status ?? cur.status,
      nowMs,
      groupId
    );
    if (this.memoizedDefaultRow?.group_id === groupId) {
      this.memoizedDefaultRow = this.getGroupRow(groupId) ?? null;
    }
    return { ok: true, group: this.getAdminGroup(groupId, nowMs)! };
  }

  public rotateGroup(
    groupId: string,
    overrideGraceDays?: number,
    nowMs = Date.now(),
    persistGraceSetting = true
  ): AdminCrewGroupRecord | null {
    const cur = this.getGroupRow(groupId);
    if (!cur) return null;

    const effectiveGraceDays =
      overrideGraceDays !== undefined
        ? Math.max(0, Math.min(90, Math.floor(overrideGraceDays)))
        : cur.grace_days;
    const storedGraceDays =
      persistGraceSetting && overrideGraceDays !== undefined
        ? effectiveGraceDays
        : cur.grace_days;
    const nextActive = cur.active_version + 1;
    const graceVersion = effectiveGraceDays > 0 ? cur.active_version : null;
    const graceExpiresAt =
      effectiveGraceDays > 0 ? nowMs + effectiveGraceDays * 86_400_000 : null;
    const freshCode = this.generateUniqueBackupCode();
    const freshNorm = normalizeBackupCode(freshCode);

    this.sql.exec(
      `UPDATE crew_groups
       SET active_version = ?, grace_version = ?, grace_expires_at = ?, grace_days = ?, rotated_at = ?, backup_code = ?, backup_code_norm = ?, backup_code_hash = ?, updated_at = ?
       WHERE group_id = ?`,
      nextActive,
      graceVersion,
      graceExpiresAt,
      storedGraceDays,
      nowMs,
      freshCode,
      freshNorm,
      hashNormalizedBackupCode(freshNorm),
      nowMs,
      groupId
    );
    if (this.memoizedDefaultRow?.group_id === groupId) {
      this.memoizedDefaultRow = this.getGroupRow(groupId) ?? null;
    }
    return this.getAdminGroup(groupId, nowMs);
  }

  public endGraceNow(groupId: string, nowMs = Date.now()): AdminCrewGroupRecord | null {
    const cur = this.getGroupRow(groupId);
    if (!cur) return null;
    this.sql.exec(
      "UPDATE crew_groups SET grace_version = NULL, grace_expires_at = NULL, updated_at = ? WHERE group_id = ?",
      nowMs,
      groupId
    );
    if (this.memoizedDefaultRow?.group_id === groupId) {
      this.memoizedDefaultRow = this.getGroupRow(groupId) ?? null;
    }
    return this.getAdminGroup(groupId, nowMs);
  }

  public recordDeviceCheckin(groupId: string, deviceIdRaw: string, nowMs = Date.now()): void {
    const deviceId = deviceIdRaw.trim().slice(0, 64);
    if (!groupId || !deviceId) return;
    this.pruneExpiredDevices(nowMs);
    this.sql.exec(
      "INSERT OR REPLACE INTO crew_group_devices (group_id, device_id, last_seen_at) VALUES (?, ?, ?)",
      groupId,
      deviceId,
      nowMs
    );
  }

  public redeemUnlock(params: {
    readonly mode: "qr" | "code";
    readonly groupId?: string;
    readonly tokenVersion?: number;
    readonly backupCode?: string;
    readonly deviceId?: string;
    readonly currentGroupId?: string;
    readonly confirmSwitch?: boolean;
    readonly nowMs?: number;
  }): RedeemUnlockResult {
    const now = params.nowMs ?? Date.now();
    this.pruneExpiredDevices(now);

    let targetRow: CrewGroupSqlRow | undefined;
    let issuedVersion = 1;
    let isGrace = false;
    let graceExpiresAt: number | null = null;

    if (params.mode === "code") {
      this.backupCodeFailureTs = this.backupCodeFailureTs.filter(
        (ts) => now - ts < DO_BACKUP_CODE_FAIL_WINDOW_MS
      );
      if (this.backupCodeFailureTs.length >= DO_BACKUP_CODE_FAIL_MAX) {
        return {
          ok: false,
          status: 429,
          code: "RATE_LIMITED",
          error: "TOO MANY BACKUP CODE ATTEMPTS — SCAN CREW QR OR WAIT 15 MINUTES"
        };
      }
      const submittedNorm = normalizeBackupCode(params.backupCode ?? "");
      if (!submittedNorm) {
        this.backupCodeFailureTs.push(now);
        return { ok: false, status: 403, code: "CREW_ACCESS_DENIED", error: "INVALID CREW INVITE CODE" };
      }
      const submittedHash = hashNormalizedBackupCode(submittedNorm);
      const indexedCandidate = this.sql
        .exec<CrewGroupSqlRow>(
          "SELECT * FROM crew_groups WHERE backup_code_hash = ? LIMIT 1",
          submittedHash
        )
        .toArray()[0];
      if (
        indexedCandidate &&
        timingSafeEqualStrings(submittedNorm, indexedCandidate.backup_code_norm)
      ) {
        targetRow = indexedCandidate;
      }
      if (!targetRow) {
        this.backupCodeFailureTs.push(now);
        return { ok: false, status: 403, code: "CREW_ACCESS_DENIED", error: "INVALID CREW INVITE CODE" };
      }
      if (targetRow.status === "SUSPENDED") {
        return { ok: false, status: 403, code: "CREW_GROUP_SUSPENDED", error: "CREW ACCESS SUSPENDED" };
      }
      if (targetRow.status !== "ACTIVE") {
        return { ok: false, status: 403, code: "CREW_ACCESS_DENIED", error: "CREW ACCESS ARCHIVED" };
      }
      issuedVersion = targetRow.active_version;
    } else {
      const requestedGroupId = (params.groupId ?? "").trim().toUpperCase();
      targetRow = requestedGroupId
        ? this.getGroupRow(requestedGroupId)
        : this.sql
            .exec<CrewGroupSqlRow>("SELECT * FROM crew_groups WHERE is_default = 1 LIMIT 1")
            .toArray()[0];
      if (!targetRow) {
        return { ok: false, status: 403, code: "CREW_TOKEN_INVALID", error: "INVALID CREW ACCESS TOKEN" };
      }
      if (targetRow.status === "SUSPENDED") {
        return { ok: false, status: 403, code: "CREW_GROUP_SUSPENDED", error: "CREW ACCESS SUSPENDED" };
      }
      if (targetRow.status !== "ACTIVE") {
        return { ok: false, status: 403, code: "CREW_TOKEN_REVOKED", error: "CREW ACCESS REVOKED" };
      }
      const tokVer = params.tokenVersion ?? 1;
      if (tokVer === targetRow.active_version) {
        issuedVersion = targetRow.active_version;
      } else if (
        targetRow.grace_version !== null &&
        tokVer === targetRow.grace_version &&
        targetRow.grace_expires_at !== null &&
        now < targetRow.grace_expires_at
      ) {
        issuedVersion = targetRow.grace_version;
        isGrace = true;
        graceExpiresAt = targetRow.grace_expires_at;
      } else {
        return {
          ok: false,
          status: 403,
          code: "CREW_TOKEN_REVOKED",
          error: "CREW QR ROTATED — SCAN UPDATED CREW QR"
        };
      }
    }

    const cleanDeviceId = (params.deviceId ?? "").trim().slice(0, 64);
    const alreadyKnownDevice =
      cleanDeviceId.length > 0 &&
      Boolean(
        this.sql
          .exec<SingleCountRow>(
            "SELECT COUNT(*) as c FROM crew_group_devices WHERE group_id = ? AND device_id = ?",
            targetRow.group_id,
            cleanDeviceId
          )
          .toArray()[0]?.c
      );

    if (!alreadyKnownDevice && targetRow.block_over_limit === 1 && targetRow.headcount_limit > 0) {
      const currentActive =
        this.sql
          .exec<SingleCountRow>(
            "SELECT COUNT(*) as c FROM crew_group_devices WHERE group_id = ?",
            targetRow.group_id
          )
          .toArray()[0]?.c ?? 0;
      if (Number(currentActive) >= targetRow.headcount_limit) {
        return {
          ok: false,
          status: 403,
          code: "GROUP_OVER_LIMIT",
          error: "CREW GROUP HEADCOUNT LIMIT REACHED"
        };
      }
    }

    const currentGroupId = (params.currentGroupId ?? "").trim().toUpperCase();
    if (currentGroupId && currentGroupId !== targetRow.group_id && !params.confirmSwitch) {
      return { ok: true, requiresSwitchConfirm: true, groupId: targetRow.group_id };
    }

    if (cleanDeviceId) {
      this.recordDeviceCheckin(targetRow.group_id, cleanDeviceId, now);
    }

    return {
      ok: true,
      requiresSwitchConfirm: false,
      groupId: targetRow.group_id,
      version: issuedVersion,
      isGrace,
      graceExpiresAt
    };
  }
}
