import {
  jsonResponse,
  type ApiSettingsRecord,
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

const DEFAULT_API_SETTINGS: ApiSettingsRecord = {
  provider: "APIMARKET",
  monthlyUnitCap: 4800,
  fidsCacheMinutes: 15,
  tailCacheMinutes: 5,
  updatedAt: "2026-12-03T00:00:00.000Z"
};

const RATING_KEYS = [
  "overall",
  "safety",
  "voice",
  "library",
  "speed"
] as const;

function currentUtcMonthKey(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function clampStarScore(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(5, Math.round(n)));
}

export class GlobalAdminDO implements DurableObject {
  private readonly ctx: DurableObjectState;

  public constructor(ctx: DurableObjectState, _env: WorkerEnv) {
    this.ctx = ctx;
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

    // 1. Crew Invite Version & 1-Tap Rotation
    if (path === "/invite-version" && request.method === "GET") {
      return jsonResponse(this.getInviteMeta());
    }

    if (path === "/rotate-invite" && request.method === "POST") {
      const prev = this.getInviteMeta();
      const next: InviteVersionMeta = {
        version: prev.version + 1,
        rotatedAt: new Date().toISOString().slice(0, 16).replace("T", " ") + "Z"
      };
      this.setKv("crew_invite_meta", next);
      return jsonResponse(next);
    }

    // 2. Flight API Settings & Monthly Unit Circuit Breaker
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
          Math.min(50_000, Number(body.monthlyUnitCap) || cur.monthlyUnitCap)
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

    if (path === "/api-usage/consume" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        units?: number;
        kind?: "board" | "tail";
      };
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
      const addUnits = Math.max(0, Number(body.units) || 0);
      if (usage.units + addUnits > settings.monthlyUnitCap) {
        return jsonResponse({
          allowed: false,
          usage,
          settings
        });
      }
      usage.units += addUnits;
      if (body.kind === "board") usage.boards += 1;
      else usage.lookups += 1;
      usage.updatedAt = new Date().toISOString();
      this.setKv(`api_usage_${month}`, usage);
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
      return jsonResponse({ ok: true, id });
    }

    if (path === "/feedback" && request.method === "GET") {
      const rows = this.ctx.storage.sql
        .exec<FeedbackSqlRow>(
          "SELECT * FROM feedback_items ORDER BY created_at DESC LIMIT 300"
        )
        .toArray();

      let openCount = 0;
      const sums: Record<string, number> = {};
      const counts: Record<string, number> = {};

      const items = rows.map((r) => {
        if (r.status === "OPEN") openCount += 1;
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
        summary: {
          total: items.length,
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
