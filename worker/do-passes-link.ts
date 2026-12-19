import type { PassDeviceSqlRow, PassDto, PassLinkTokenSqlRow, PassSqlRow } from "./do-passes";

export function rowToPassDto(row: PassSqlRow): PassDto {
  return {
    passId: row.pass_id,
    passType:
      row.pass_type === "INDIVIDUAL" || row.pass_type === "SPONSORED"
        ? row.pass_type
        : "AUTO_TRIAL",
    status: row.status === "expired" || row.status === "revoked" ? row.status : "active",
    activeSpaceId: row.active_space_id,
    passVer: Number(row.pass_ver) || 1,
    expiresAt: Number(row.expires_at) || 0,
    sponsoredGroupId: row.sponsored_group_id ?? null
  };
}

export function findPassRowByAnchorHash(
  sql: SqlStorage,
  anchorHash: string
): PassSqlRow | undefined {
  if (!anchorHash) return undefined;
  const direct = sql
    .exec<PassSqlRow>("SELECT * FROM passes WHERE anchor_hash = ? LIMIT 1", anchorHash)
    .toArray()[0];
  if (direct) return direct;
  const devRow = sql
    .exec<PassDeviceSqlRow>("SELECT * FROM pass_devices WHERE anchor_hash = ? LIMIT 1", anchorHash)
    .toArray()[0];
  if (!devRow) return undefined;
  return sql
    .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", devRow.pass_id)
    .toArray()[0];
}

export function executeRehydrateByAnchor(
  sql: SqlStorage,
  params: {
    readonly anchorHash: string;
    readonly deviceId: string;
    readonly nowMs?: number;
  }
):
  | { readonly ok: true; readonly pass: PassDto }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } {
  const now = params.nowMs ?? Date.now();
  const passRow = findPassRowByAnchorHash(sql, params.anchorHash);
  if (!passRow) {
    return {
      ok: false,
      status: 404,
      code: "PASS_NOT_FOUND",
      error: "NO ACTIVE PASS FOUND FOR DEVICE ANCHOR"
    };
  }
  if (passRow.status === "revoked") {
    return { ok: false, status: 403, code: "PASS_REVOKED", error: "PASS ACCESS REVOKED" };
  }
  if (passRow.status === "expired" || now >= Number(passRow.expires_at)) {
    return { ok: false, status: 403, code: "PASS_EXPIRED", error: "PASS EXPIRED" };
  }

  const devices = sql
    .exec<PassDeviceSqlRow>("SELECT * FROM pass_devices WHERE pass_id = ?", passRow.pass_id)
    .toArray();
  const matchingAnchorSlot = devices.find((d) => d.anchor_hash === params.anchorHash);
  if (matchingAnchorSlot) {
    if (matchingAnchorSlot.device_id !== params.deviceId) {
      sql.exec(
        "DELETE FROM pass_devices WHERE pass_id = ? AND device_id = ?",
        passRow.pass_id,
        matchingAnchorSlot.device_id
      );
    }
    sql.exec(
      "INSERT OR REPLACE INTO pass_devices (pass_id, device_id, anchor_hash, linked_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
      passRow.pass_id,
      params.deviceId,
      params.anchorHash,
      matchingAnchorSlot.linked_at,
      now
    );
  } else if (devices.some((d) => d.device_id === params.deviceId) || devices.length < 2) {
    sql.exec(
      "INSERT OR REPLACE INTO pass_devices (pass_id, device_id, anchor_hash, linked_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
      passRow.pass_id,
      params.deviceId,
      params.anchorHash,
      now,
      now
    );
  } else {
    return {
      ok: false,
      status: 403,
      code: "PASS_DEVICE_CAP_REACHED",
      error: "2-DEVICE PASS LIMIT REACHED"
    };
  }

  return { ok: true, pass: rowToPassDto(passRow) };
}

export function executeIssueDeviceLinkToken(
  sql: SqlStorage,
  params: {
    readonly passId: string;
    readonly deviceId: string;
    readonly tokenHash: string;
    readonly expiresAt: number;
    readonly nowMs?: number;
  }
):
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } {
  const now = params.nowMs ?? Date.now();
  sql.exec(
    "DELETE FROM pass_link_tokens WHERE expires_at < ? AND used_at IS NULL",
    now - 86_400_000
  );
  const passRow = sql
    .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", params.passId)
    .toArray()[0];
  if (!passRow || passRow.status !== "active" || now >= Number(passRow.expires_at)) {
    return {
      ok: false,
      status: 403,
      code: "PASS_INACTIVE",
      error: "ACTIVE PASS REQUIRED TO LINK DEVICE"
    };
  }
  const devices = sql
    .exec<PassDeviceSqlRow>("SELECT * FROM pass_devices WHERE pass_id = ?", params.passId)
    .toArray();
  if (!devices.some((d) => d.device_id === params.deviceId)) {
    return {
      ok: false,
      status: 403,
      code: "PASS_DEVICE_UNBOUND",
      error: "DEVICE NOT BOUND TO THIS PASS"
    };
  }
  if (devices.length >= 2) {
    return {
      ok: false,
      status: 403,
      code: "PASS_DEVICE_CAP_REACHED",
      error: "2-DEVICE PASS LIMIT REACHED"
    };
  }
  sql.exec(
    "INSERT INTO pass_link_tokens (token_hash, pass_id, issued_by_device, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)",
    params.tokenHash,
    params.passId,
    params.deviceId,
    params.expiresAt
  );
  return { ok: true };
}

export function executeRedeemDeviceLinkToken(
  sql: SqlStorage,
  params: {
    readonly tokenHash: string;
    readonly deviceId: string;
    readonly anchorHash: string;
    readonly existingPassId?: string;
    readonly nowMs?: number;
  }
):
  | { readonly ok: true; readonly pass: PassDto; readonly clampedTrialMerge: boolean }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } {
  const now = params.nowMs ?? Date.now();
  const linkRow = sql
    .exec<PassLinkTokenSqlRow>(
      "SELECT * FROM pass_link_tokens WHERE token_hash = ?",
      params.tokenHash
    )
    .toArray()[0];
  if (!linkRow) {
    return {
      ok: false,
      status: 403,
      code: "PASS_LINK_INVALID",
      error: "INVALID DEVICE LINK TOKEN"
    };
  }
  if (linkRow.used_at !== null && linkRow.used_at !== undefined) {
    return {
      ok: false,
      status: 409,
      code: "PASS_LINK_ALREADY_USED",
      error: "DEVICE LINK QR ALREADY USED"
    };
  }
  if (now > Number(linkRow.expires_at)) {
    return { ok: false, status: 403, code: "PASS_LINK_EXPIRED", error: "DEVICE LINK QR EXPIRED" };
  }

  sql.exec("UPDATE pass_link_tokens SET used_at = ? WHERE token_hash = ?", now, params.tokenHash);

  const passA = sql
    .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", linkRow.pass_id)
    .toArray()[0];
  if (!passA || passA.status !== "active" || now >= Number(passA.expires_at)) {
    return {
      ok: false,
      status: 403,
      code: "PASS_INACTIVE",
      error: "TARGET PASS IS NO LONGER ACTIVE"
    };
  }

  const devicesA = sql
    .exec<PassDeviceSqlRow>("SELECT * FROM pass_devices WHERE pass_id = ?", passA.pass_id)
    .toArray();
  const alreadyBound = devicesA.some((d) => d.device_id === params.deviceId);
  if (!alreadyBound && devicesA.length >= 2) {
    return {
      ok: false,
      status: 403,
      code: "PASS_DEVICE_CAP_REACHED",
      error: "2-DEVICE PASS LIMIT REACHED"
    };
  }

  let passB: PassSqlRow | undefined;
  if (params.existingPassId && params.existingPassId !== passA.pass_id) {
    passB = sql
      .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", params.existingPassId)
      .toArray()[0];
  }
  if (!passB && params.anchorHash) {
    const anchorCandidate = findPassRowByAnchorHash(sql, params.anchorHash);
    if (anchorCandidate && anchorCandidate.pass_id !== passA.pass_id) {
      passB = anchorCandidate;
    }
  }

  let clampedTrialMerge = false;
  if (passB && passB.pass_id !== passA.pass_id) {
    if (passA.pass_type === "AUTO_TRIAL" && passB.pass_type === "AUTO_TRIAL") {
      const clampedExp = Math.min(Number(passA.expires_at), Number(passB.expires_at));
      if (clampedExp < Number(passA.expires_at)) {
        sql.exec(
          "UPDATE passes SET expires_at = ?, updated_at = ? WHERE pass_id = ?",
          clampedExp,
          now,
          passA.pass_id
        );
        clampedTrialMerge = true;
      }
    }
    if (passB.status === "active") {
      sql.exec(
        "UPDATE passes SET status = ?, pass_ver = ?, updated_at = ? WHERE pass_id = ?",
        "revoked",
        Number(passB.pass_ver) + 1,
        now,
        passB.pass_id
      );
    }
    sql.exec("DELETE FROM pass_devices WHERE pass_id = ?", passB.pass_id);
  }

  sql.exec(
    "INSERT OR REPLACE INTO pass_devices (pass_id, device_id, anchor_hash, linked_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
    passA.pass_id,
    params.deviceId,
    params.anchorHash,
    now,
    now
  );

  const updatedPassA = sql
    .exec<PassSqlRow>("SELECT * FROM passes WHERE pass_id = ?", passA.pass_id)
    .toArray()[0]!;
  return { ok: true, pass: rowToPassDto(updatedPassA), clampedTrialMerge };
}
