import type { z } from "zod";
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
  createCrewGroupUnlockState,
  executeRedeemCrewUnlock,
  pruneExpiredGroupDevices,
  queryCrewGroupRow,
  queryGroupDeviceCountsMap,
  recordGroupDeviceCheckin,
  type CrewGroupSqlRow,
  type CrewGroupUnlockState,
  type RedeemUnlockParams,
  type RedeemUnlockResult,
  type SingleCountSqlRow
} from "./crew-groups-unlock";
import type {
  AdminCrewGroupRecord,
  CompactGroupPolicy,
  CompactPolicyMapDto,
  CrewGroupStatus
} from "./types";

export * from "./crew-group-policy";
export type { CrewGroupSqlRow, RedeemUnlockParams, RedeemUnlockResult };

export class CrewGroupsRepo {
  private readonly sql: SqlStorage;
  private memoizedDefaultRow: CrewGroupSqlRow | null = null;
  private readonly unlockState: CrewGroupUnlockState = createCrewGroupUnlockState();

  public static initSchema(sql: SqlStorage): void {
    sql.exec(`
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
      sql.exec("ALTER TABLE crew_groups ADD COLUMN backup_code_hash TEXT NOT NULL DEFAULT ''");
    } catch {
      // Column already exists on initialized SQLite tables
    }
    sql.exec(
      "CREATE INDEX IF NOT EXISTS idx_crew_groups_code_hash ON crew_groups(backup_code_hash)"
    );
    const rows = sql.exec<CrewGroupSqlRow>("SELECT * FROM crew_groups").toArray();
    for (const r of rows) {
      if (!r.backup_code_hash && r.backup_code_norm) {
        sql.exec(
          "UPDATE crew_groups SET backup_code_hash = ? WHERE group_id = ?",
          hashNormalizedBackupCode(r.backup_code_norm),
          r.group_id
        );
      }
    }
  }

  public constructor(sql: SqlStorage, options?: { readonly skipSchemaInit?: boolean }) {
    this.sql = sql;
    if (!options?.skipSchemaInit) {
      CrewGroupsRepo.initSchema(this.sql);
    }
  }

  public ensureDefaultGroupSeeded(
    legacyMeta: { readonly version: number; readonly rotatedAt: string },
    legacyEnvCode?: string,
    nowMs = Date.now()
  ): CrewGroupSqlRow {
    if (this.memoizedDefaultRow) return this.memoizedDefaultRow;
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
      this.sql.exec(
        "UPDATE crew_groups SET is_default = 1 WHERE group_id = ?",
        anyExisting.group_id
      );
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
        .exec<SingleCountSqlRow>(
          "SELECT COUNT(*) as c FROM crew_groups WHERE group_id = ?",
          candidate
        )
        .toArray()[0]?.c;
      if (!exists) return candidate;
    }
    return generateOpaqueGroupId();
  }

  private generateUniqueBackupCode(): string {
    for (let i = 0; i < 30; i++) {
      const candidate = generateReadableBackupCode();
      const hash = hashNormalizedBackupCode(normalizeBackupCode(candidate));
      const exists = this.sql
        .exec<SingleCountSqlRow>(
          "SELECT COUNT(*) as c FROM crew_groups WHERE backup_code_hash = ?",
          hash
        )
        .toArray()[0]?.c;
      if (!exists) return candidate;
    }
    return `${generateReadableBackupCode()}-${Math.floor(10 + Math.random() * 89)}`;
  }

  public pruneExpiredDevices(nowMs = Date.now(), force = false): void {
    pruneExpiredGroupDevices(this.sql, this.unlockState, nowMs, force);
  }

  public getGroupRow(groupId: string): CrewGroupSqlRow | undefined {
    return queryCrewGroupRow(this.sql, groupId);
  }

  public findGroupIdByBackupCode(rawCode: string | undefined): string | null {
    const norm = normalizeBackupCode(rawCode ?? "");
    if (!norm) return null;
    const row = this.sql
      .exec<CrewGroupSqlRow>(
        "SELECT * FROM crew_groups WHERE backup_code_hash = ? LIMIT 1",
        hashNormalizedBackupCode(norm)
      )
      .toArray()[0];
    return row && row.backup_code_norm === norm ? row.group_id : null;
  }

  private formatAdminRecord(
    row: CrewGroupSqlRow,
    countsByGroup: ReadonlyMap<string, number>,
    nowMs = Date.now()
  ): AdminCrewGroupRecord {
    let contacts: string[] = [];
    try {
      const parsed = JSON.parse(row.contacts_json) as unknown;
      if (Array.isArray(parsed))
        contacts = parsed.filter((x): x is string => typeof x === "string");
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

  public listAdminGroups(nowMs = Date.now()): AdminCrewGroupRecord[] {
    const counts = queryGroupDeviceCountsMap(this.sql, this.unlockState, nowMs);
    const rows = this.sql
      .exec<CrewGroupSqlRow>("SELECT * FROM crew_groups ORDER BY is_default DESC, created_at ASC")
      .toArray();
    return rows.map((r) => this.formatAdminRecord(r, counts, nowMs));
  }

  public getAdminGroup(groupId: string, nowMs = Date.now()): AdminCrewGroupRecord | null {
    const row = this.getGroupRow(groupId);
    if (!row) return null;
    const counts = queryGroupDeviceCountsMap(this.sql, this.unlockState, nowMs);
    return this.formatAdminRecord(row, counts, nowMs);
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
      const hash = hashNormalizedBackupCode(normalizeBackupCode(input.backupCode));
      const dup = this.sql
        .exec<SingleCountSqlRow>(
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
    | {
        readonly ok: false;
        readonly status: number;
        readonly code: string;
        readonly error: string;
      } {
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
          .exec<SingleCountSqlRow>(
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
      persistGraceSetting && overrideGraceDays !== undefined ? effectiveGraceDays : cur.grace_days;
    const nextActive = cur.active_version + 1;
    const graceVersion = effectiveGraceDays > 0 ? cur.active_version : null;
    const graceExpiresAt = effectiveGraceDays > 0 ? nowMs + effectiveGraceDays * 86_400_000 : null;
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
    recordGroupDeviceCheckin(this.sql, this.unlockState, groupId, deviceIdRaw, nowMs);
  }

  public redeemUnlock(params: RedeemUnlockParams): RedeemUnlockResult {
    return executeRedeemCrewUnlock(this.sql, this.unlockState, params);
  }
}
