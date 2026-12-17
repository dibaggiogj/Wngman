import { RATING_KEYS } from "./do-admin-helpers";
import { FEEDBACK_RETENTION_CAP } from "./feedback-diagnostics";
import { jsonResponse, type ApiSettingsRecord } from "./types";

interface CountRow extends Record<string, SqlStorageValue> {
  c: number;
}

export interface FeedbackSqlRow extends Record<string, SqlStorageValue> {
  id: string;
  category: string;
  status: string;
  payload_json: string;
  created_at: number;
  updated_at: number;
}

export interface CostSqlRow extends Record<string, SqlStorageValue> {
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

export interface MonthlyUsageRecord {
  month: string;
  units: number;
  lookups: number;
  boards: number;
  updatedAt?: string;
}

export interface AdminDoLedgerContext {
  readonly sql: SqlStorage;
  readonly defaultGroupId: string;
  readonly getKv: <T>(key: string, fallback: T) => T;
  readonly setKv: (key: string, value: unknown) => void;
}

const MAX_STORED_FEEDBACK_ITEMS = FEEDBACK_RETENTION_CAP;

export const DEFAULT_API_SETTINGS: ApiSettingsRecord = {
  provider: "APIMARKET",
  monthlyUnitCap: 4800,
  fidsCacheMinutes: 15,
  tailCacheMinutes: 5,
  updatedAt: "2026-12-03T00:00:00.000Z"
};

export function currentUtcMonthKey(): string {
  const d = new Date(Date.now());
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function currentUtcDayKey(): string {
  return new Date(Date.now()).toISOString().slice(0, 10);
}

export function computeGroupDailyUnitBudget(monthlyUnitCap: number): number {
  return Math.min(
    monthlyUnitCap,
    Math.max(200, Math.ceil(monthlyUnitCap * 0.25))
  );
}

export function clampStarScore(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(5, Math.round(n)));
}

export async function handleAdminDoLedgerSubroute(
  path: string,
  url: URL,
  request: Request,
  ledger: AdminDoLedgerContext
): Promise<Response | null> {
  // 1. Flight API Settings & Monthly Unit Circuit Breaker (5,000,000 Max Clamp)
  if (path === "/api-settings" && request.method === "GET") {
    const month = currentUtcMonthKey();
    const settings = ledger.getKv<ApiSettingsRecord>(
      "api_settings",
      DEFAULT_API_SETTINGS
    );
    const usage = ledger.getKv<MonthlyUsageRecord>(`api_usage_${month}`, {
      month,
      units: 0,
      lookups: 0,
      boards: 0
    });
    return jsonResponse({ settings, usage });
  }

  if (path === "/api-settings" && (request.method === "PUT" || request.method === "POST")) {
    const body = (await request.json().catch(() => ({}))) as Partial<ApiSettingsRecord>;
    const cur = ledger.getKv<ApiSettingsRecord>(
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
    ledger.setKv("api_settings", next);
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
      paidFirstThresholdPct?: number;
    };
    const month = currentUtcMonthKey();
    const day = currentUtcDayKey();
    const cleanGroup =
      String(body.groupId ?? ledger.defaultGroupId)
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, "") || ledger.defaultGroupId;
    const settings = ledger.getKv<ApiSettingsRecord>(
      "api_settings",
      DEFAULT_API_SETTINGS
    );
    const usage = ledger.getKv<MonthlyUsageRecord>(`api_usage_${month}`, {
      month,
      units: 0,
      lookups: 0,
      boards: 0
    });
    const groupDayKey = `api_usage_grp_${day}_${cleanGroup}`;
    const groupDayUsage = ledger.getKv<{ units: number }>(groupDayKey, {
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
    if (
      path === "/api-usage/check" &&
      typeof body.paidFirstThresholdPct === "number"
    ) {
      const pct = Math.max(10, Math.min(100, body.paidFirstThresholdPct));
      const trialUnitCeiling = Math.floor(
        settings.monthlyUnitCap * (pct / 100)
      );
      if (usage.units + addUnits > trialUnitCeiling) {
        return jsonResponse({
          allowed: false,
          reason: "trial_paid_first_threshold",
          usage,
          settings
        });
      }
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
    ledger.setKv(`api_usage_${month}`, usage);
    ledger.setKv(groupDayKey, { units: groupDayUsage.units + addUnits });
    return jsonResponse({ allowed: true, usage, settings });
  }

  // 2. Feedback Submission & Inbox Management
  if (path === "/feedback" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const rawCat = String(body.category ?? "FEEDBACK").toUpperCase();
    const category =
      rawCat === "BUG" || rawCat === "FEATURE" ? rawCat : "FEEDBACK";
    const id = `fb_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();

    ledger.sql.exec(
      `INSERT INTO feedback_items (id, category, status, payload_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      category,
      "OPEN",
      JSON.stringify({ ...body, category }),
      now,
      now
    );
    ledger.sql.exec(
      "DELETE FROM feedback_items WHERE id NOT IN (SELECT id FROM feedback_items ORDER BY created_at DESC LIMIT ?)",
      MAX_STORED_FEEDBACK_ITEMS
    );
    const reportCode =
      typeof body.reportCode === "string" && body.reportCode
        ? body.reportCode
        : undefined;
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

    const statusRows = ledger.sql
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

    const fetchedRows = ledger.sql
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
    ledger.sql.exec(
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
      ledger.sql.exec("DELETE FROM feedback_items WHERE id = ?", id);
    }
    return jsonResponse({ ok: true });
  }

  // 3. Infrastructure Costs & Reimbursement Ledger
  if (path === "/costs" && request.method === "GET") {
    const entries = ledger.sql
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

    ledger.sql.exec(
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
      ledger.sql.exec("DELETE FROM cost_entries WHERE id = ?", id);
    }
    return jsonResponse({ ok: true });
  }

  // 4. Admin Badge Counts Summary
  if (path === "/summary" && request.method === "GET") {
    const openFb =
      ledger.sql
        .exec<CountRow>(
          "SELECT COUNT(*) as c FROM feedback_items WHERE status = 'OPEN'"
        )
        .toArray()[0]?.c ?? 0;
    const unsubCosts =
      ledger.sql
        .exec<CountRow>(
          "SELECT COUNT(*) as c FROM cost_entries WHERE status = 'UNSUBMITTED'"
        )
        .toArray()[0]?.c ?? 0;
    return jsonResponse({
      openFeedback: Number(openFb),
      unsubmittedCosts: Number(unsubCosts)
    });
  }

  return null;
}
