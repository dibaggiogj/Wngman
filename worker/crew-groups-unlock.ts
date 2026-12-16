import { timingSafeEqualStrings } from "./auth-crypto";
import {
  hashNormalizedBackupCode,
  normalizeBackupCode
} from "./crew-group-policy";
import { ACTIVE_DEVICE_WINDOW_MS } from "./types";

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

export interface SingleCountSqlRow extends Record<string, SqlStorageValue> {
  c: number;
}

export interface RedeemUnlockParams {
  readonly mode: "qr" | "code";
  readonly groupId?: string;
  readonly tokenVersion?: number;
  readonly backupCode?: string;
  readonly deviceId?: string;
  readonly currentGroupId?: string;
  readonly confirmSwitch?: boolean;
  readonly nowMs?: number;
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

export interface CrewGroupUnlockState {
  lastPrunedDevicesAt: number;
  backupCodeFailureTs: number[];
}

const DEVICE_PRUNE_THROTTLE_MS = 10 * 60 * 1000;
const DO_BACKUP_CODE_FAIL_WINDOW_MS = 15 * 60 * 1000;
const DO_BACKUP_CODE_FAIL_MAX = 25;

export function createCrewGroupUnlockState(): CrewGroupUnlockState {
  return {
    lastPrunedDevicesAt: 0,
    backupCodeFailureTs: []
  };
}

export function queryCrewGroupRow(
  sql: SqlStorage,
  groupId: string
): CrewGroupSqlRow | undefined {
  return sql
    .exec<CrewGroupSqlRow>(
      "SELECT * FROM crew_groups WHERE group_id = ?",
      groupId
    )
    .toArray()[0];
}

export function pruneExpiredGroupDevices(
  sql: SqlStorage,
  state: CrewGroupUnlockState,
  nowMs = Date.now(),
  force = false
): void {
  if (
    !force &&
    state.lastPrunedDevicesAt > 0 &&
    Math.abs(nowMs - state.lastPrunedDevicesAt) < DEVICE_PRUNE_THROTTLE_MS
  ) {
    return;
  }
  state.lastPrunedDevicesAt = nowMs;
  sql.exec(
    "DELETE FROM crew_group_devices WHERE last_seen_at < ?",
    nowMs - ACTIVE_DEVICE_WINDOW_MS
  );
}

export function queryGroupDeviceCountsMap(
  sql: SqlStorage,
  state: CrewGroupUnlockState,
  nowMs = Date.now()
): Map<string, number> {
  pruneExpiredGroupDevices(sql, state, nowMs);
  const rows = sql
    .exec<DeviceCountSqlRow>(
      "SELECT group_id, COUNT(*) as c FROM crew_group_devices GROUP BY group_id"
    )
    .toArray();
  const map = new Map<string, number>();
  for (const r of rows) {
    map.set(r.group_id, Number(r.c) || 0);
  }
  return map;
}

export function recordGroupDeviceCheckin(
  sql: SqlStorage,
  state: CrewGroupUnlockState,
  groupId: string,
  deviceIdRaw: string,
  nowMs = Date.now()
): void {
  const deviceId = deviceIdRaw.trim().slice(0, 64);
  if (!groupId || !deviceId) return;
  pruneExpiredGroupDevices(sql, state, nowMs);
  sql.exec(
    "INSERT OR REPLACE INTO crew_group_devices (group_id, device_id, last_seen_at) VALUES (?, ?, ?)",
    groupId,
    deviceId,
    nowMs
  );
}

export function executeRedeemCrewUnlock(
  sql: SqlStorage,
  state: CrewGroupUnlockState,
  params: RedeemUnlockParams
): RedeemUnlockResult {
  const now = params.nowMs ?? Date.now();
  pruneExpiredGroupDevices(sql, state, now);

  let targetRow: CrewGroupSqlRow | undefined;
  let issuedVersion = 1;
  let isGrace = false;
  let graceExpiresAt: number | null = null;

  if (params.mode === "code") {
    state.backupCodeFailureTs = state.backupCodeFailureTs.filter(
      (ts) => now - ts < DO_BACKUP_CODE_FAIL_WINDOW_MS
    );
    if (state.backupCodeFailureTs.length >= DO_BACKUP_CODE_FAIL_MAX) {
      return {
        ok: false,
        status: 429,
        code: "RATE_LIMITED",
        error:
          "TOO MANY BACKUP CODE ATTEMPTS — SCAN CREW QR OR WAIT 15 MINUTES"
      };
    }
    const submittedNorm = normalizeBackupCode(params.backupCode ?? "");
    if (!submittedNorm) {
      state.backupCodeFailureTs.push(now);
      return {
        ok: false,
        status: 403,
        code: "CREW_ACCESS_DENIED",
        error: "INVALID CREW INVITE CODE"
      };
    }
    const submittedHash = hashNormalizedBackupCode(submittedNorm);
    const indexedCandidate = sql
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
      state.backupCodeFailureTs.push(now);
      return {
        ok: false,
        status: 403,
        code: "CREW_ACCESS_DENIED",
        error: "INVALID CREW INVITE CODE"
      };
    }
    if (targetRow.status === "SUSPENDED") {
      return {
        ok: false,
        status: 403,
        code: "CREW_GROUP_SUSPENDED",
        error: "CREW ACCESS SUSPENDED"
      };
    }
    if (targetRow.status !== "ACTIVE") {
      return {
        ok: false,
        status: 403,
        code: "CREW_ACCESS_DENIED",
        error: "CREW ACCESS ARCHIVED"
      };
    }
    issuedVersion = targetRow.active_version;
  } else {
    const requestedGroupId = (params.groupId ?? "").trim().toUpperCase();
    targetRow = requestedGroupId
      ? queryCrewGroupRow(sql, requestedGroupId)
      : sql
          .exec<CrewGroupSqlRow>(
            "SELECT * FROM crew_groups WHERE is_default = 1 LIMIT 1"
          )
          .toArray()[0];
    if (!targetRow) {
      return {
        ok: false,
        status: 403,
        code: "CREW_TOKEN_INVALID",
        error: "INVALID CREW ACCESS TOKEN"
      };
    }
    if (targetRow.status === "SUSPENDED") {
      return {
        ok: false,
        status: 403,
        code: "CREW_GROUP_SUSPENDED",
        error: "CREW ACCESS SUSPENDED"
      };
    }
    if (targetRow.status !== "ACTIVE") {
      return {
        ok: false,
        status: 403,
        code: "CREW_TOKEN_REVOKED",
        error: "CREW ACCESS REVOKED"
      };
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
      sql
        .exec<SingleCountSqlRow>(
          "SELECT COUNT(*) as c FROM crew_group_devices WHERE group_id = ? AND device_id = ?",
          targetRow.group_id,
          cleanDeviceId
        )
        .toArray()[0]?.c
    );

  if (
    !alreadyKnownDevice &&
    targetRow.block_over_limit === 1 &&
    targetRow.headcount_limit > 0
  ) {
    const currentActive =
      sql
        .exec<SingleCountSqlRow>(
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
  if (
    currentGroupId &&
    currentGroupId !== targetRow.group_id &&
    !params.confirmSwitch
  ) {
    return {
      ok: true,
      requiresSwitchConfirm: true,
      groupId: targetRow.group_id
    };
  }

  if (cleanDeviceId) {
    recordGroupDeviceCheckin(sql, state, targetRow.group_id, cleanDeviceId, now);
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
