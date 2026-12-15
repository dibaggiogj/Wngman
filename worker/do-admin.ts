import {
  AdminCreateGroupSchema,
  AdminRotateGroupSchema,
  AdminSendTemplateSchema,
  AdminUpdateGroupSchema,
  CrewGroupsRepo,
  DEFAULT_SEND_TEMPLATE
} from "./crew-groups";
import {
  RATING_KEYS,
  handleAdminDoAuthSubroute
} from "./do-admin-helpers";
import { FEEDBACK_RETENTION_CAP } from "./feedback-diagnostics";
import {
  jsonResponse,
  type ApiSettingsRecord,
  type SendTemplateRecord,
  type WorkerEnv
} from "./types";

interface KvRow extends Record<string, SqlStorageValue> {
  val: string;
}

interface CountRow extends Record<string, SqlStorageValue> {
  c: number;
}

interface FeedbackSqlRow extends Record<string, SqlStorageValue> {
  id: string;
  category: string;
  status: string;
  payload_json: string;
  created_at: number;
  updated_at: number;
}

interface CostSqlRow extends Record<string, SqlStorageValue> {
  id: string;
  billing_month: string;
  vendor: string;
  billing_date: string;
  invoice_ref: string;
  amount: number;
  status: string;
  notes: string;
  created_by: string;
  updated_at: number;
}

interface InviteVersionMeta {
  readonly version: number;
  readonly rotatedAt: string;
}

interface MonthlyUsageRecord {
  month: string;
  units: number;
  lookups: number;
  boards: number;
  updatedAt?: string;
}

const MAX_STORED_FEEDBACK_ITEMS = FEEDBACK_RETENTION_CAP;

const DEFAULT_API_SETTINGS: ApiSettingsRecord = {
  provider: "APIMARKET",
  monthlyUnitCap: 4800,
  fidsCacheMinutes: 15,
  tailCacheMinutes: 5,
  updatedAt: "2026-12-03T00:00:00.000Z"
};

function currentUtcMonthKey(): string {
  const d = new Date(Date.now());
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function currentUtcDayKey(): string {
  return new Date(Date.now()).toISOString().slice(0, 10);
}

function computeGroupDailyUnitBudget(monthlyUnitCap: number): number {
  return Math.min(
    monthlyUnitCap,
    Math.max(200, Math.ceil(monthlyUnitCap * 0.25))
  );
}

function clampStarScore(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(5, Math.round(n)));
}

export class GlobalAdminDO implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: WorkerEnv;
  private readonly groupsRepo: CrewGroupsRepo;

  public constructor(ctx: DurableObjectState, env: WorkerEnv) {
    this.ctx = ctx;
    this.env = env;
    this.ctx.storage.sql.exec(`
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
    this.groupsRepo = new CrewGroupsRepo(this.ctx.storage.sql);
    this.groupsRepo.ensureDefaultGroupSeeded(
      this.getInviteMeta(),
      this.env.CREW_INVITE_CODE
    );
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
      return jsonResponse(this.groupsRepo.getCompactPolicyMap());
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
      return jsonResponse(res, res.ok ? 200 : res.status);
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
        return jsonResponse(
          { error: "INVALID GROUP PAYLOAD", code: "BAD_REQUEST" },
          400
        );
      }
      const created = this.groupsRepo.createGroup(parsed.data);
      if (!created.ok) {
        return jsonResponse({ error: created.error, code: created.code }, 400);
      }
      return jsonResponse({ ok: true, group: created.group });
    }

    const groupMatch = /^\/groups\/([A-Z0-9_-]{2,24})(?:\/(rotate|end-grace))?$/.exec(
      path
    );
    if (groupMatch) {
      const groupId = groupMatch[1]!;
      const action = groupMatch[2];

      if (!action && request.method === "PUT") {
        const raw = await request.json().catch(() => null);
        const parsed = AdminUpdateGroupSchema.safeParse(raw);
        if (!parsed.success) {
          return jsonResponse(
            { error: "INVALID GROUP SETTINGS", code: "BAD_REQUEST" },
            400
          );
        }
        const updated = this.groupsRepo.updateGroup(groupId, parsed.data);
        if (!updated.ok) {
          return jsonResponse(
            { error: updated.error, code: updated.code },
            updated.status
          );
        }
        return jsonResponse({ ok: true, group: updated.group });
      }

      if (action === "rotate" && request.method === "POST") {
        const raw = await request.json().catch(() => ({}));
        const parsed = AdminRotateGroupSchema.safeParse(raw);
        if (!parsed.success) {
          return jsonResponse(
            { error: "INVALID ROTATION OPTIONS", code: "BAD_REQUEST" },
            400
          );
        }
        const rotated = this.groupsRepo.rotateGroup(
          groupId,
          parsed.data.graceDays
        );
        if (!rotated) {
          return jsonResponse(
            { error: "GROUP NOT FOUND", code: "GROUP_NOT_FOUND" },
            404
          );
        }
        return jsonResponse({ ok: true, group: rotated });
      }

      if (action === "end-grace" && request.method === "POST") {
        const updated = this.groupsRepo.endGraceNow(groupId);
        if (!updated) {
          return jsonResponse(
            { error: "GROUP NOT FOUND", code: "GROUP_NOT_FOUND" },
            404
          );
        }
        return jsonResponse({ ok: true, group: updated });
      }
    }

    if (path === "/send-template" && request.method === "GET") {
      const tpl = this.getKv<SendTemplateRecord>(
        "send_template",
        DEFAULT_SEND_TEMPLATE
      );
      return jsonResponse({ template: tpl });
    }

    if (
      path === "/send-template" &&
      (request.method === "PUT" || request.method === "POST")
    ) {
      const raw = await request.json().catch(() => null);
      const parsed = AdminSendTemplateSchema.safeParse(raw);
      if (!parsed.success) {
        return jsonResponse(
          { error: "INVALID SEND TEMPLATE", code: "BAD_REQUEST" },
          400
        );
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
      const rotated = this.groupsRepo.rotateGroup(
        defRow.group_id,
        0,
        Date.now(),
        false
      )!;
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

    // 2. Flight API Settings & Monthly Unit Circuit Breaker (5,000,000 Max Clamp)
    if (path === "/api-settings" && request.method === "GET") {
      const month = currentUtcMonthKey();
      const settings = this.getKv<ApiSettingsRecord>(
        "api_settings",
        DEFAULT_API_SETTINGS
      );
      const usage = this.getKv<MonthlyUsageRecord>(`api_usage_${month}`, {
        month,
        units: 0,
        lookups: 0,
        boards: 0
      });
      return jsonResponse({ settings, usage });
    }

    if (path === "/api-settings" && (request.method === "PUT" || request.method === "POST")) {
      const body = (await request.json().catch(() => ({}))) as Partial<ApiSettingsRecord>;
      const cur = this.getKv<ApiSettingsRecord>(
        "api_settings",
        DEFAULT_API_SETTINGS
      );
      const provRaw = String(body.provider ?? cur.provider).toUpperCase();
      const provider: ApiSettingsRecord["provider"] =
        provRaw === "RAPIDAPI" || provRaw === "DIRECT" ? provRaw : "APIMARKET";

      const next: ApiSettingsRecord = {
        provider,
        monthlyUnitCap: Math.max(
          100,
          Math.min(5_000_000, Number(body.monthlyUnitCap) || cur.monthlyUnitCap)
        ),
        fidsCacheMinutes: Math.max(
          1,
          Math.min(120, Number(body.fidsCacheMinutes) || cur.fidsCacheMinutes)
        ),
        tailCacheMinutes: Math.max(
          1,
          Math.min(60, Number(body.tailCacheMinutes) || cur.tailCacheMinutes)
        ),
        updatedAt: new Date().toISOString()
      };
      this.setKv("api_settings", next);
      return jsonResponse({ ok: true, settings: next });
    }

    if (
      (path === "/api-usage/check" || path === "/api-usage/consume") &&
      request.method === "POST"
    ) {
      const body = (await request.json().catch(() => ({}))) as {
        units?: number;
        kind?: "board" | "tail";
        groupId?: string;
      };
      const month = currentUtcMonthKey();
      const day = currentUtcDayKey();
      const cleanGroup =
        String(body.groupId ?? defRow.group_id)
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9_-]/g, "") || defRow.group_id;
      const settings = this.getKv<ApiSettingsRecord>(
        "api_settings",
        DEFAULT_API_SETTINGS
      );
      const usage = this.getKv<MonthlyUsageRecord>(`api_usage_${month}`, {
        month,
        units: 0,
        lookups: 0,
        boards: 0
      });
      const groupDayKey = `api_usage_grp_${day}_${cleanGroup}`;
      const groupDayUsage = this.getKv<{ units: number }>(groupDayKey, {
        units: 0
      });
      const addUnits = Math.max(0, Number(body.units) || 0);
      const dailyBudget = computeGroupDailyUnitBudget(settings.monthlyUnitCap);

      if (usage.units + addUnits > settings.monthlyUnitCap) {
        return jsonResponse({
          allowed: false,
          reason: "monthly_cap",
          usage,
          settings
        });
      }
      if (groupDayUsage.units + addUnits > dailyBudget) {
        return jsonResponse({
          allowed: false,
          reason: "group_daily_cap",
          usage,
          settings
        });
      }
      if (path === "/api-usage/check") {
        return jsonResponse({ allowed: true, usage, settings });
      }

      usage.units += addUnits;
      if (body.kind === "board") usage.boards += 1;
      else usage.lookups += 1;
      usage.updatedAt = new Date(Date.now()).toISOString();
      this.setKv(`api_usage_${month}`, usage);
      this.setKv(groupDayKey, { units: groupDayUsage.units + addUnits });
      return jsonResponse({ allowed: true, usage, settings });
    }

    // 3. Feedback Submission & Inbox Management
    if (path === "/feedback" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const rawCat = String(body.category ?? "FEEDBACK").toUpperCase();
      const category =
        rawCat === "BUG" || rawCat === "FEATURE" ? rawCat : "FEEDBACK";
      const id = `fb_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
      const now = Date.now();

      this.ctx.storage.sql.exec(
        `INSERT INTO feedback_items (id, category, status, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        category,
        "OPEN",
        JSON.stringify({ ...body, category }),
        now,
        now
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM feedback_items WHERE id NOT IN (SELECT id FROM feedback_items ORDER BY created_at DESC LIMIT ?)",
        MAX_STORED_FEEDBACK_ITEMS
      );
      const reportCode = typeof body.reportCode === "string" && body.reportCode ? body.reportCode : undefined;
      return jsonResponse({ ok: true, id, ...(reportCode ? { reportCode } : {}) });
    }

    if (path === "/feedback" && request.method === "GET") {
      const validStatuses = new Set(["OPEN", "REVIEWING", "PLANNED", "RESOLVED", "ARCHIVED"]);
      const validCategories = new Set(["FEEDBACK", "BUG", "FEATURE"]);
      const rawStatus = (url.searchParams.get("status") ?? "").trim().toUpperCase();
      const rawCategory = (url.searchParams.get("category") ?? "").trim().toUpperCase();
      const statusFilter = validStatuses.has(rawStatus) ? rawStatus : "";
      const categoryFilter = validCategories.has(rawCategory) ? rawCategory : "";
      const rawCursor = Number(url.searchParams.get("cursor") ?? "0");
      const cursorTs = Number.isFinite(rawCursor) && rawCursor > 0 ? Math.floor(rawCursor) : 0;
      const limit = Math.max(1, Math.min(100, Math.floor(Number(url.searchParams.get("limit")) || 50)));

      const statusRows = this.ctx.storage.sql
        .exec<{ status: string; c: number }>(
          "SELECT status, COUNT(*) as c FROM feedback_items GROUP BY status"
        )
        .toArray();
      let totalCount = 0;
      let openCount = 0;
      for (const sr of statusRows) {
        const cnt = Number(sr.c) || 0;
        totalCount += cnt;
        if (String(sr.status) === "OPEN") openCount += cnt;
      }

      const whereClauses: string[] = [];
      const bindings: SqlStorageValue[] = [];
      if (statusFilter) {
        whereClauses.push("status = ?");
        bindings.push(statusFilter);
      }
      if (categoryFilter) {
        whereClauses.push("category = ?");
        bindings.push(categoryFilter);
      }
      if (cursorTs > 0) {
        whereClauses.push("created_at < ?");
        bindings.push(cursorTs);
      }
      const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(" AND ")}` : "";
      bindings.push(limit + 1);

      const fetchedRows = this.ctx.storage.sql
        .exec<FeedbackSqlRow>(
          `SELECT * FROM feedback_items${whereSql} ORDER BY created_at DESC LIMIT ?`,
          ...bindings
        )
        .toArray();
      const hasMore = fetchedRows.length > limit;
      const rows = hasMore ? fetchedRows.slice(0, limit) : fetchedRows;
      const nextCursor =
        hasMore && rows.length > 0 ? String(rows[rows.length - 1]!.created_at) : null;

      const sums: Record<string, number> = {};
      const counts: Record<string, number> = {};

      const items = rows.map((r) => {
        let parsedPayload: Record<string, unknown> = {};
        try {
          parsedPayload = JSON.parse(r.payload_json) as Record<string, unknown>;
        } catch {
          parsedPayload = {};
        }
        const ratings = parsedPayload.ratings as Record<string, unknown> | undefined;
        if (ratings && typeof ratings === "object") {
          for (const k of RATING_KEYS) {
            const score = clampStarScore(ratings[k]);
            if (score > 0) {
              sums[k] = (sums[k] ?? 0) + score;
              counts[k] = (counts[k] ?? 0) + 1;
            }
          }
        }
        return {
          ...parsedPayload,
          id: r.id,
          category: r.category,
          status: r.status,
          createdAt: r.created_at,
          updatedAt: r.updated_at
        };
      });

      const averages: Record<string, number> = {};
      for (const k of RATING_KEYS) {
        const cnt = counts[k] ?? 0;
        averages[k] = cnt > 0 ? Number(((sums[k] ?? 0) / cnt).toFixed(2)) : 0;
      }

      return jsonResponse({
        items,
        nextCursor,
        summary: {
          total: totalCount,
          openCount,
          averages
        }
      });
    }

    if (path === "/feedback" && request.method === "PUT") {
      const body = (await request.json().catch(() => ({}))) as {
        id?: string;
        status?: string;
      };
      if (!body.id) return jsonResponse({ error: "MISSING_ID" }, 400);
      const nextStatus = String(body.status ?? "OPEN").toUpperCase();
      this.ctx.storage.sql.exec(
        "UPDATE feedback_items SET status = ?, updated_at = ? WHERE id = ?",
        nextStatus,
        Date.now(),
        body.id
      );
      return jsonResponse({ ok: true });
    }

    if (path === "/feedback" && request.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (id) {
        this.ctx.storage.sql.exec("DELETE FROM feedback_items WHERE id = ?", id);
      }
      return jsonResponse({ ok: true });
    }

    // 4. Infrastructure Costs & Reimbursement Ledger
    if (path === "/costs" && request.method === "GET") {
      const entries = this.ctx.storage.sql
        .exec<CostSqlRow>(
          "SELECT * FROM cost_entries ORDER BY billing_month DESC, billing_date DESC LIMIT 200"
        )
        .toArray();
      return jsonResponse({ entries });
    }

    if (path === "/costs/entry" && request.method === "POST") {
      const b = (await request.json().catch(() => ({}))) as Partial<CostSqlRow>;
      const id = b.id || `cost_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
      const dateStr = String(
        b.billing_date || new Date().toISOString().slice(0, 10)
      ).slice(0, 10);
      const monthStr = String(b.billing_month || dateStr.slice(0, 7)).slice(0, 7);

      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO cost_entries
          (id, billing_month, vendor, billing_date, invoice_ref, amount, status, notes, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        monthStr,
        String(b.vendor || "VENDOR").trim().slice(0, 64),
        dateStr,
        String(b.invoice_ref || "").trim().slice(0, 64),
        Number(b.amount) || 0,
        String(b.status || "UNSUBMITTED").toUpperCase().slice(0, 24),
        String(b.notes || "").trim().slice(0, 240),
        String(b.created_by || "OWNER").slice(0, 64),
        Date.now()
      );
      return jsonResponse({ ok: true, id });
    }

    if (path === "/costs/entry" && request.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (id) {
        this.ctx.storage.sql.exec("DELETE FROM cost_entries WHERE id = ?", id);
      }
      return jsonResponse({ ok: true });
    }

    // 5. Admin Badge Counts Summary
    if (path === "/summary" && request.method === "GET") {
      const openFb =
        this.ctx.storage.sql
          .exec<CountRow>(
            "SELECT COUNT(*) as c FROM feedback_items WHERE status = 'OPEN'"
          )
          .toArray()[0]?.c ?? 0;
      const unsubCosts =
        this.ctx.storage.sql
          .exec<CountRow>(
            "SELECT COUNT(*) as c FROM cost_entries WHERE status = 'UNSUBMITTED'"
          )
          .toArray()[0]?.c ?? 0;
      return jsonResponse({
        openFeedback: Number(openFb),
        unsubmittedCosts: Number(unsubCosts)
      });
    }

    return jsonResponse({ error: "NOT_FOUND" }, 404);
  }
}
