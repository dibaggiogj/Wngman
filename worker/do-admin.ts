import {
  AdminCreateGroupSchema,
  AdminRotateGroupSchema,
  AdminSendTemplateSchema,
  AdminUpdateGroupSchema,
  CrewGroupsRepo,
  DEFAULT_SEND_TEMPLATE
} from "./crew-groups";
import { handleAdminDoAuthSubroute } from "./do-admin-helpers";
import { handleAdminDoLedgerSubroute } from "./do-admin-ledger";
import { runDoSchemaMigrations, type DoSchemaMigration } from "./do-migrations";
import { PassesRepo, handleAdminDoPassSubroute } from "./do-passes";
import { PortalRepo } from "./do-portal";
import { handleAdminDoPortalSubroute } from "./do-portal-http";
import { runObservedDoFetch } from "./observability";
import {
  jsonResponse,
  type CompactGroupPolicy,
  type SendTemplateRecord,
  type WorkerEnv
} from "./types";

interface KvRow extends Record<string, SqlStorageValue> {
  val: string;
}

interface InviteVersionMeta {
  readonly version: number;
  readonly rotatedAt: string;
}

const GLOBAL_ADMIN_MIGRATIONS: readonly DoSchemaMigration[] = [
  {
    version: 1,
    name: "v1_global_admin_baseline",
    up: (sql: SqlStorage): void => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS kv_store (
          key TEXT PRIMARY KEY,
          val TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS feedback_items (
          id TEXT PRIMARY KEY,
          category TEXT NOT NULL,
          status TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_feedback_status ON feedback_items(status);
        CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback_items(created_at DESC);
        CREATE TABLE IF NOT EXISTS cost_entries (
          id TEXT PRIMARY KEY,
          billing_month TEXT NOT NULL,
          vendor TEXT NOT NULL,
          billing_date TEXT NOT NULL,
          invoice_ref TEXT NOT NULL,
          amount REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'UNSUBMITTED',
          notes TEXT NOT NULL,
          created_by TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
      CrewGroupsRepo.initSchema(sql);
      PassesRepo.initSchema(sql);
      PortalRepo.initSchema(sql);
    }
  }
];

export class GlobalAdminDO implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: WorkerEnv;
  private readonly groupsRepo: CrewGroupsRepo;
  private readonly passesRepo: PassesRepo;
  private readonly portalRepo: PortalRepo;

  public constructor(ctx: DurableObjectState, env: WorkerEnv) {
    this.ctx = ctx;
    this.env = env;
    this.groupsRepo = new CrewGroupsRepo(this.ctx.storage.sql, { skipSchemaInit: true });
    this.passesRepo = new PassesRepo(this.ctx.storage.sql, { skipSchemaInit: true });
    this.portalRepo = new PortalRepo(this.ctx.storage.sql, { skipSchemaInit: true });
    this.ctx.blockConcurrencyWhile(async () => {
      runDoSchemaMigrations(this.ctx.storage, GLOBAL_ADMIN_MIGRATIONS);
      this.groupsRepo.ensureDefaultGroupSeeded(this.getInviteMeta(), this.env.CREW_INVITE_CODE);
    });
  }

  private getKv<T>(key: string, fallback: T): T {
    const rows = this.ctx.storage.sql
      .exec<KvRow>("SELECT val FROM kv_store WHERE key = ?", key)
      .toArray();
    const raw = rows[0]?.val;
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private setKv(key: string, value: unknown): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO kv_store (key, val) VALUES (?, ?)",
      key,
      JSON.stringify(value)
    );
  }

  private getInviteMeta(): InviteVersionMeta {
    return this.getKv<InviteVersionMeta>("crew_invite_meta", {
      version: 1,
      rotatedAt: "INITIAL"
    });
  }

  public async fetch(request: Request): Promise<Response> {
    return runObservedDoFetch("GlobalAdminDO", request, () => this.handleFetch(request));
  }

  private async handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const adminAuthRes = await handleAdminDoAuthSubroute(
      path,
      request,
      (k, f) => this.getKv(k, f),
      (k, v) => this.setKv(k, v)
    );
    if (adminAuthRes) {
      return adminAuthRes;
    }

    const defRow = this.groupsRepo.ensureDefaultGroupSeeded(
      this.getInviteMeta(),
      this.env.CREW_INVITE_CODE
    );

    // 1. Multi-Group Crew Access, Policy Map, Check-In & Send Template
    if (path === "/groups/policy-map" && request.method === "GET") {
      const baseMap = this.groupsRepo.getCompactPolicyMap();
      const orgMap = this.portalRepo.getOrgTrustByGroupIdMap();
      if (orgMap.size === 0) return jsonResponse(baseMap);
      const mergedGroups: Record<string, CompactGroupPolicy> = {};
      for (const [gid, gp] of Object.entries(baseMap.groups)) {
        const orgInfo = orgMap.get(gid);
        mergedGroups[gid] = orgInfo
          ? {
              ...gp,
              status: orgInfo.orgStatus === "SUSPENDED" ? "SUSPENDED" : gp.status,
              orgTrust: orgInfo.trust
            }
          : gp;
      }
      return jsonResponse({
        defaultGroupId: baseMap.defaultGroupId,
        groups: mergedGroups
      });
    }

    if (path === "/groups/unlock" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        mode?: "qr" | "code";
        groupId?: string;
        tokenVersion?: number;
        backupCode?: string;
        deviceId?: string;
        currentGroupId?: string;
        confirmSwitch?: boolean;
        nowMs?: number;
      };
      const candidateGroupId =
        body.mode === "qr"
          ? (body.groupId ?? defRow.group_id).trim().toUpperCase()
          : this.groupsRepo.findGroupIdByBackupCode(body.backupCode);
      if (candidateGroupId) {
        const orgGate = this.portalRepo.checkGroupOrgUnlockGate(candidateGroupId, body.deviceId);
        if (!orgGate.ok) {
          return jsonResponse(orgGate, orgGate.status);
        }
      }
      const res = this.groupsRepo.redeemUnlock({
        mode: body.mode === "qr" ? "qr" : "code",
        ...(body.groupId !== undefined ? { groupId: body.groupId } : {}),
        ...(body.tokenVersion !== undefined ? { tokenVersion: body.tokenVersion } : {}),
        ...(body.backupCode !== undefined ? { backupCode: body.backupCode } : {}),
        ...(body.deviceId !== undefined ? { deviceId: body.deviceId } : {}),
        ...(body.currentGroupId !== undefined ? { currentGroupId: body.currentGroupId } : {}),
        ...(body.confirmSwitch !== undefined ? { confirmSwitch: body.confirmSwitch } : {}),
        ...(body.nowMs !== undefined ? { nowMs: body.nowMs } : {})
      });
      if (!res.ok || res.requiresSwitchConfirm) {
        return jsonResponse(res, res.ok ? 200 : res.status);
      }
      const resolvedGate = this.portalRepo.checkGroupOrgUnlockGate(res.groupId, body.deviceId);
      return jsonResponse({
        ...res,
        orgTrust: resolvedGate.ok ? resolvedGate.orgTrust : null
      });
    }

    if (path === "/groups/checkin" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        groupId?: string;
        deviceId?: string;
        nowMs?: number;
      };
      this.groupsRepo.recordDeviceCheckin(
        String(body.groupId ?? defRow.group_id),
        String(body.deviceId ?? ""),
        typeof body.nowMs === "number" ? body.nowMs : Date.now()
      );
      return jsonResponse({ ok: true });
    }

    if (path === "/groups" && request.method === "GET") {
      return jsonResponse({ groups: this.groupsRepo.listAdminGroups() });
    }

    if (path === "/groups" && request.method === "POST") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminCreateGroupSchema.safeParse(raw);
      if (!parsed.success) {
        return jsonResponse({ error: "INVALID GROUP PAYLOAD", code: "BAD_REQUEST" }, 400);
      }
      const created = this.groupsRepo.createGroup(parsed.data);
      if (!created.ok) {
        return jsonResponse({ error: created.error, code: created.code }, 400);
      }
      return jsonResponse({ ok: true, group: created.group });
    }

    const groupMatch = /^\/groups\/([A-Z0-9_-]{2,24})(?:\/(rotate|end-grace))?$/.exec(path);
    if (groupMatch) {
      const groupId = groupMatch[1]!;
      const action = groupMatch[2];

      if (!action && request.method === "PUT") {
        const raw = await request.json().catch(() => null);
        const parsed = AdminUpdateGroupSchema.safeParse(raw);
        if (!parsed.success) {
          return jsonResponse({ error: "INVALID GROUP SETTINGS", code: "BAD_REQUEST" }, 400);
        }
        const updated = this.groupsRepo.updateGroup(groupId, parsed.data);
        if (!updated.ok) {
          return jsonResponse({ error: updated.error, code: updated.code }, updated.status);
        }
        return jsonResponse({ ok: true, group: updated.group });
      }

      if (action === "rotate" && request.method === "POST") {
        const raw = await request.json().catch(() => ({}));
        const parsed = AdminRotateGroupSchema.safeParse(raw);
        if (!parsed.success) {
          return jsonResponse({ error: "INVALID ROTATION OPTIONS", code: "BAD_REQUEST" }, 400);
        }
        const rotated = this.groupsRepo.rotateGroup(groupId, parsed.data.graceDays);
        if (!rotated) {
          return jsonResponse({ error: "GROUP NOT FOUND", code: "GROUP_NOT_FOUND" }, 404);
        }
        return jsonResponse({ ok: true, group: rotated });
      }

      if (action === "end-grace" && request.method === "POST") {
        const updated = this.groupsRepo.endGraceNow(groupId);
        if (!updated) {
          return jsonResponse({ error: "GROUP NOT FOUND", code: "GROUP_NOT_FOUND" }, 404);
        }
        return jsonResponse({ ok: true, group: updated });
      }
    }

    if (path === "/send-template" && request.method === "GET") {
      const tpl = this.getKv<SendTemplateRecord>("send_template", DEFAULT_SEND_TEMPLATE);
      return jsonResponse({ template: tpl });
    }

    if (path === "/send-template" && (request.method === "PUT" || request.method === "POST")) {
      const raw = await request.json().catch(() => null);
      const parsed = AdminSendTemplateSchema.safeParse(raw);
      if (!parsed.success) {
        return jsonResponse({ error: "INVALID SEND TEMPLATE", code: "BAD_REQUEST" }, 400);
      }
      const next: SendTemplateRecord = {
        subject: parsed.data.subject,
        body: parsed.data.body,
        updatedAt: Date.now()
      };
      this.setKv("send_template", next);
      return jsonResponse({ ok: true, template: next });
    }

    // Legacy single-group aliases mapped cleanly to DEFAULT GROUP
    if (path === "/invite-version" && request.method === "GET") {
      return jsonResponse({
        groupId: defRow.group_id,
        version: defRow.active_version,
        rotatedAt: new Date(defRow.rotated_at).toISOString().slice(0, 16).replace("T", " ") + "Z"
      });
    }

    if (path === "/rotate-invite" && request.method === "POST") {
      // Legacy emergency 0-day alias: applies 0-day grace for THIS rotation only without zeroing stored grace_days
      const rotated = this.groupsRepo.rotateGroup(defRow.group_id, 0, Date.now(), false)!;
      const rotatedAt =
        new Date(rotated.rotatedAt).toISOString().slice(0, 16).replace("T", " ") + "Z";
      this.setKv("crew_invite_meta", {
        version: rotated.activeVersion,
        rotatedAt
      });
      return jsonResponse({
        groupId: rotated.groupId,
        version: rotated.activeVersion,
        rotatedAt
      });
    }

    const portalRes = await handleAdminDoPortalSubroute({
      path,
      request,
      env: this.env,
      portalRepo: this.portalRepo,
      groupsRepo: this.groupsRepo
    });
    if (portalRes) {
      return portalRes;
    }

    const passRes = await handleAdminDoPassSubroute(path, url, request, this.passesRepo);
    if (passRes) {
      return passRes;
    }

    // 2. Flight API Quota Settings, Feedback Inbox, Cost Ledger & Summary
    const ledgerRes = await handleAdminDoLedgerSubroute(path, url, request, {
      sql: this.ctx.storage.sql,
      defaultGroupId: defRow.group_id,
      getKv: (k, f) => this.getKv(k, f),
      setKv: (k, v) => this.setKv(k, v)
    });
    if (ledgerRes) {
      return ledgerRes;
    }

    return jsonResponse({ error: "NOT_FOUND" }, 404);
  }
}
