import { timingSafeEqualStrings } from "./auth-crypto";
import { runDoSchemaMigrations, type DoSchemaMigration } from "./do-migrations";
import { runObservedDoFetch } from "./observability";
import {
  ACTIVE_DEVICE_WINDOW_MS,
  jsonResponse,
  type CompactCrewSpacePolicy,
  type CrewSpaceType,
  type WorkerEnv
} from "./types";

export interface CrewSpaceMetaSqlRow extends Record<string, SqlStorageValue> {
  space_id: string;
  space_type: string;
  name: string;
  creator_pass_id: string;
  space_ver: number;
  invite_hash: string;
  prev_invite_hash: string | null;
  grace_until: number | null;
  frozen: number;
  created_at: number;
  updated_at: number;
}

export interface SpaceMemberSqlRow extends Record<string, SqlStorageValue> {
  pass_id: string;
  role: string;
  joined_at: number;
}

export interface SpaceJoinEventSqlRow extends Record<string, SqlStorageValue> {
  pass_id: string;
  joined_at: number;
}

export interface PassActiveSpaceSqlRow extends Record<string, SqlStorageValue> {
  pass_id: string;
  active_space_id: string;
  space_type: string;
  space_ver: number;
  updated_at: number;
}

interface CountRow extends Record<string, SqlStorageValue> {
  c: number;
}

const CREW_SPACE_MIGRATIONS: readonly DoSchemaMigration[] = [
  {
    version: 1,
    name: "v1_crew_space_baseline",
    up: (sql: SqlStorage): void => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS crew_space_meta (
          space_id TEXT PRIMARY KEY,
          space_type TEXT NOT NULL DEFAULT 'BYOP',
          name TEXT NOT NULL,
          creator_pass_id TEXT NOT NULL,
          space_ver INTEGER NOT NULL DEFAULT 1,
          invite_hash TEXT NOT NULL,
          prev_invite_hash TEXT,
          grace_until INTEGER,
          frozen INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS space_members (
          pass_id TEXT PRIMARY KEY,
          role TEXT NOT NULL DEFAULT 'MEMBER',
          joined_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS space_join_events (
          pass_id TEXT PRIMARY KEY,
          joined_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS pass_active_space (
          pass_id TEXT PRIMARY KEY,
          active_space_id TEXT NOT NULL,
          space_type TEXT NOT NULL,
          space_ver INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );
      `);
    }
  }
];

export class CrewSpaceDO implements DurableObject {
  private readonly ctx: DurableObjectState;

  public constructor(ctx: DurableObjectState, _env: WorkerEnv) {
    this.ctx = ctx;
    this.ctx.blockConcurrencyWhile(async () => {
      runDoSchemaMigrations(this.ctx.storage, CREW_SPACE_MIGRATIONS);
    });
  }

  public async fetch(request: Request): Promise<Response> {
    return runObservedDoFetch("CrewSpaceDO", request, () => this.handleFetch(request));
  }

  private getMeta(): CrewSpaceMetaSqlRow | undefined {
    return this.ctx.storage.sql
      .exec<CrewSpaceMetaSqlRow>("SELECT * FROM crew_space_meta LIMIT 1")
      .toArray()[0];
  }

  private evaluateInviteAndVelocity(params: {
    readonly meta: CrewSpaceMetaSqlRow;
    readonly inviteHash: string;
    readonly passId?: string;
    readonly velocityCap30d: number;
    readonly nowMs: number;
  }):
    | {
        readonly ok: true;
        readonly issuedVersion: number;
        readonly isGrace: boolean;
        readonly graceExpiresAt: number | null;
      }
    | {
        readonly ok: false;
        readonly status: number;
        readonly code: string;
        readonly error: string;
      } {
    const { meta, inviteHash, passId, velocityCap30d, nowMs } = params;
    if (Number(meta.frozen) === 1) {
      return {
        ok: false,
        status: 403,
        code: "SPACE_FROZEN",
        error: "CREW SPACE IS FROZEN"
      };
    }

    const activeVer = Number(meta.space_ver) || 1;
    let issuedVersion = activeVer;
    let isGrace = false;
    let graceExpiresAt: number | null = null;

    if (timingSafeEqualStrings(inviteHash, meta.invite_hash)) {
      issuedVersion = activeVer;
    } else if (
      meta.prev_invite_hash &&
      meta.grace_until !== null &&
      nowMs < Number(meta.grace_until) &&
      timingSafeEqualStrings(inviteHash, meta.prev_invite_hash)
    ) {
      issuedVersion = Math.max(1, activeVer - 1);
      isGrace = true;
      graceExpiresAt = Number(meta.grace_until);
    } else {
      return {
        ok: false,
        status: 403,
        code: "SPACE_QR_ROTATED",
        error: "CREW SPACE QR ROTATED — SCAN UPDATED CREW SPACE QR"
      };
    }

    const alreadyCounted = Boolean(
      passId &&
      this.ctx.storage.sql
        .exec<SpaceJoinEventSqlRow>("SELECT * FROM space_join_events WHERE pass_id = ?", passId)
        .toArray()[0]
    );
    if (!alreadyCounted) {
      const joins30d =
        this.ctx.storage.sql
          .exec<CountRow>("SELECT COUNT(*) as c FROM space_join_events")
          .toArray()[0]?.c ?? 0;
      if (Number(joins30d) >= velocityCap30d) {
        return {
          ok: false,
          status: 429,
          code: "SPACE_VELOCITY_CAP_REACHED",
          error: "CREW SPACE 30-DAY JOIN LIMIT REACHED"
        };
      }
    }

    return { ok: true, issuedVersion, isGrace, graceExpiresAt };
  }

  private async handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // 1. Per-space policy lookup (30s Edge-Cached per spaceId — 0 GlobalAdminDO hits)
    if (path === "/policy" && request.method === "GET") {
      const meta = this.getMeta();
      if (!meta) {
        return jsonResponse({ error: "SPACE_NOT_FOUND", code: "SPACE_NOT_FOUND" }, 404);
      }
      const now = Date.now();
      const activeVersion = Number(meta.space_ver) || 1;
      const graceActive =
        Boolean(meta.prev_invite_hash) &&
        meta.grace_until !== null &&
        now < Number(meta.grace_until);
      const policy: CompactCrewSpacePolicy = {
        spaceId: meta.space_id,
        spaceType: "BYOP",
        creatorPassId: meta.creator_pass_id,
        activeVersion,
        graceVersion: graceActive ? Math.max(1, activeVersion - 1) : null,
        graceExpiresAt: graceActive ? Number(meta.grace_until) : null,
        frozen: Number(meta.frozen) === 1
      };
      return jsonResponse(policy);
    }

    if (path === "/member-check" && request.method === "GET") {
      const passId = (url.searchParams.get("passId") ?? "").trim().toUpperCase();
      const row = this.ctx.storage.sql
        .exec<SpaceMemberSqlRow>("SELECT * FROM space_members WHERE pass_id = ?", passId)
        .toArray()[0];
      return jsonResponse({ member: Boolean(row) });
    }

    // 2. Create BYOP Space
    if (path === "/create" && request.method === "POST") {
      const b = (await request.json().catch(() => ({}))) as {
        spaceId?: string;
        name?: string;
        creatorPassId?: string;
        inviteHash?: string;
        nowMs?: number;
      };
      const existing = this.getMeta();
      if (existing) {
        return jsonResponse({ ok: false, error: "SPACE ALREADY EXISTS", code: "CONFLICT" }, 409);
      }
      const now = typeof b.nowMs === "number" ? b.nowMs : Date.now();
      const spaceId = String(b.spaceId ?? "")
        .trim()
        .toUpperCase();
      const name =
        String(b.name ?? "CREW SPACE")
          .trim()
          .slice(0, 48) || "CREW SPACE";
      const creatorPassId = String(b.creatorPassId ?? "")
        .trim()
        .toUpperCase();
      const inviteHash = String(b.inviteHash ?? "").trim();

      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO crew_space_meta (space_id, space_type, name, creator_pass_id, space_ver, invite_hash, prev_invite_hash, grace_until, frozen, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        spaceId,
        "BYOP",
        name,
        creatorPassId,
        1,
        inviteHash,
        null,
        null,
        0,
        now,
        now
      );
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO space_members (pass_id, role, joined_at) VALUES (?, ?, ?)",
        creatorPassId,
        "CREATOR",
        now
      );
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO space_join_events (pass_id, joined_at) VALUES (?, ?)",
        creatorPassId,
        now
      );
      return jsonResponse({
        ok: true,
        space: {
          spaceId,
          spaceType: "BYOP",
          name,
          creatorPassId,
          spaceVer: 1
        }
      });
    }

    // 3. Preflight Join (used before auto-minting trial pass so failed joins mint 0 passes)
    if (path === "/preflight-join" && request.method === "POST") {
      const b = (await request.json().catch(() => ({}))) as {
        inviteHash?: string;
        passId?: string;
        velocityCap30d?: number;
        nowMs?: number;
      };
      const meta = this.getMeta();
      if (!meta) {
        return jsonResponse(
          { ok: false, status: 404, code: "SPACE_NOT_FOUND", error: "CREW SPACE NOT FOUND" },
          404
        );
      }
      const now = typeof b.nowMs === "number" ? b.nowMs : Date.now();
      this.ctx.storage.sql.exec(
        "DELETE FROM space_join_events WHERE joined_at < ?",
        now - ACTIVE_DEVICE_WINDOW_MS
      );
      const check = this.evaluateInviteAndVelocity({
        meta,
        inviteHash: String(b.inviteHash ?? ""),
        ...(b.passId ? { passId: String(b.passId).toUpperCase() } : {}),
        velocityCap30d: Math.max(2, Number(b.velocityCap30d) || 25),
        nowMs: now
      });
      if (!check.ok) {
        return jsonResponse(check, check.status);
      }
      return jsonResponse({
        ok: true,
        spaceId: meta.space_id,
        name: meta.name,
        spaceVer: check.issuedVersion,
        isGrace: check.isGrace,
        graceExpiresAt: check.graceExpiresAt
      });
    }

    // 4. Commit Join BYOP Space
    if (path === "/join" && request.method === "POST") {
      const b = (await request.json().catch(() => ({}))) as {
        passId?: string;
        inviteHash?: string;
        velocityCap30d?: number;
        nowMs?: number;
      };
      const meta = this.getMeta();
      if (!meta) {
        return jsonResponse(
          { ok: false, status: 404, code: "SPACE_NOT_FOUND", error: "CREW SPACE NOT FOUND" },
          404
        );
      }
      const now = typeof b.nowMs === "number" ? b.nowMs : Date.now();
      const passId = String(b.passId ?? "")
        .trim()
        .toUpperCase();
      this.ctx.storage.sql.exec(
        "DELETE FROM space_join_events WHERE joined_at < ?",
        now - ACTIVE_DEVICE_WINDOW_MS
      );
      const check = this.evaluateInviteAndVelocity({
        meta,
        inviteHash: String(b.inviteHash ?? ""),
        passId,
        velocityCap30d: Math.max(2, Number(b.velocityCap30d) || 25),
        nowMs: now
      });
      if (!check.ok) {
        return jsonResponse(check, check.status);
      }

      const role = passId === meta.creator_pass_id ? "CREATOR" : "MEMBER";
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO space_members (pass_id, role, joined_at) VALUES (?, ?, ?)",
        passId,
        role,
        now
      );
      const existingJoin = this.ctx.storage.sql
        .exec<SpaceJoinEventSqlRow>("SELECT * FROM space_join_events WHERE pass_id = ?", passId)
        .toArray()[0];
      if (!existingJoin) {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO space_join_events (pass_id, joined_at) VALUES (?, ?)",
          passId,
          now
        );
      }
      return jsonResponse({
        ok: true,
        spaceId: meta.space_id,
        name: meta.name,
        spaceVer: check.issuedVersion,
        isGrace: check.isGrace,
        graceExpiresAt: check.graceExpiresAt
      });
    }

    // 5. Creator-Only Rotate Crew Space QR (7-day grace / 0-day immediate kill)
    if (path === "/rotate" && request.method === "POST") {
      const b = (await request.json().catch(() => ({}))) as {
        callerPassId?: string;
        newInviteHash?: string;
        graceDays?: number;
        nowMs?: number;
      };
      const meta = this.getMeta();
      if (!meta) {
        return jsonResponse(
          { ok: false, status: 404, code: "SPACE_NOT_FOUND", error: "CREW SPACE NOT FOUND" },
          404
        );
      }
      const callerPassId = String(b.callerPassId ?? "")
        .trim()
        .toUpperCase();
      if (!callerPassId || callerPassId !== meta.creator_pass_id) {
        return jsonResponse(
          {
            ok: false,
            status: 403,
            code: "SPACE_CREATOR_REQUIRED",
            error: "ONLY THE CREW SPACE CREATOR CAN ROTATE THE SPACE QR"
          },
          403
        );
      }
      const now = typeof b.nowMs === "number" ? b.nowMs : Date.now();
      const graceDays =
        typeof b.graceDays === "number" ? Math.max(0, Math.min(90, Math.floor(b.graceDays))) : 7;
      const nextVer = (Number(meta.space_ver) || 1) + 1;
      const prevHash = graceDays > 0 ? meta.invite_hash : null;
      const graceUntil = graceDays > 0 ? now + graceDays * 86_400_000 : null;
      const newInviteHash = String(b.newInviteHash ?? "").trim();

      this.ctx.storage.sql.exec(
        "UPDATE crew_space_meta SET space_ver = ?, invite_hash = ?, prev_invite_hash = ?, grace_until = ?, updated_at = ? WHERE space_id = ?",
        nextVer,
        newInviteHash,
        prevHash,
        graceUntil,
        now,
        meta.space_id
      );
      return jsonResponse({
        ok: true,
        spaceId: meta.space_id,
        name: meta.name,
        spaceVer: nextVer,
        graceDays,
        graceExpiresAt: graceUntil
      });
    }

    // 6. Leave BYOP Space
    if (path === "/leave" && request.method === "POST") {
      const b = (await request.json().catch(() => ({}))) as { passId?: string };
      const passId = String(b.passId ?? "")
        .trim()
        .toUpperCase();
      if (passId) {
        this.ctx.storage.sql.exec("DELETE FROM space_members WHERE pass_id = ?", passId);
      }
      return jsonResponse({ ok: true });
    }

    // 7. Sharded per-pass active-space pointer (on `space:personal:<PASS_ID>` shards)
    if (path === "/active-space" && request.method === "GET") {
      const passId = (url.searchParams.get("passId") ?? "").trim().toUpperCase();
      const row = this.ctx.storage.sql
        .exec<PassActiveSpaceSqlRow>("SELECT * FROM pass_active_space WHERE pass_id = ?", passId)
        .toArray()[0];
      if (!row) {
        return jsonResponse({ found: false });
      }
      const st: CrewSpaceType =
        row.space_type === "BYOP" || row.space_type === "SPONSORED" ? row.space_type : "PERSONAL";
      return jsonResponse({
        found: true,
        activeSpaceId: row.active_space_id,
        spaceType: st,
        spaceVer: Number(row.space_ver) || 1,
        updatedAt: Number(row.updated_at) || 0
      });
    }

    if (path === "/bind-active-space" && request.method === "POST") {
      const b = (await request.json().catch(() => ({}))) as {
        passId?: string;
        activeSpaceId?: string;
        spaceType?: CrewSpaceType;
        spaceVer?: number;
        nowMs?: number;
      };
      const passId = String(b.passId ?? "")
        .trim()
        .toUpperCase();
      const activeSpaceId = String(b.activeSpaceId ?? `personal:${passId}`).trim();
      const spaceType: CrewSpaceType =
        b.spaceType === "BYOP" || b.spaceType === "SPONSORED" ? b.spaceType : "PERSONAL";
      const spaceVer = Math.max(1, Math.floor(Number(b.spaceVer) || 1));
      const now = typeof b.nowMs === "number" ? b.nowMs : Date.now();

      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO pass_active_space (pass_id, active_space_id, space_type, space_ver, updated_at) VALUES (?, ?, ?, ?, ?)",
        passId,
        activeSpaceId,
        spaceType,
        spaceVer,
        now
      );
      return jsonResponse({
        ok: true,
        activeSpaceId,
        spaceType,
        spaceVer,
        updatedAt: now
      });
    }

    return jsonResponse({ error: "NOT_FOUND" }, 404);
  }
}
