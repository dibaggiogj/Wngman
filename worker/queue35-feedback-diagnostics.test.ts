import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests, computeTotpCode } from "./auth";
import {
  FEEDBACK_RETENTION_CAP,
  MAX_FEEDBACK_BODY_BYTES,
  REPORT_CODE_ALPHABET,
  generateFeedbackReportCode
} from "./feedback-diagnostics";
import workerEntry from "./index";
import {
  TEST_TOTP_BASE32,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./test-do-harness";

describe("Build Queue #35 — Q35.3 Worker /api/feedback Validation, 12KB Guard, Server-Side Scrub, DL-XXXX Code & 150 Retention", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("generates unambiguous DL-XXXX codes excluding 0/O/1/I, enforces <= 12 KB (413) & Zod (400/403/405/429), scrubs PII/tokens/tails server-side, and retains newest 150 reports", async () => {
    // 1. Unambiguous DL-XXXX report code alphabet check
    expect(REPORT_CODE_ALPHABET).not.toMatch(/[0O1I]/);
    for (let i = 0; i < 64; i++) {
      const code = generateFeedbackReportCode();
      expect(code).toMatch(/^DL-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    }

    const fakeNow = 1_790_000_000_000;
    let clockOffset = 0;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow + clockOffset);

    const { env } = await createStatefulWorkerEnv({ appEnv: "production" });
    const ctx = createMockExecutionContext();

    // 2. Negative route checks: 403 disallowed Origin, 405 GET, 413 > 12 KB, 400 invalid schema
    const badOrigin = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/feedback", {
        method: "POST",
        headers: {
          Origin: "https://attacker.example",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ type: "bug", description: "test" })
      }),
      env,
      ctx
    );
    expect(badOrigin.status).toBe(403);

    const badMethod = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/feedback", {
        method: "GET",
        headers: { Origin: "https://downlockhud.app" }
      }),
      env,
      ctx
    );
    expect(badMethod.status).toBe(405);

    const oversizedBody = JSON.stringify({
      type: "bug",
      description: "A".repeat(MAX_FEEDBACK_BODY_BYTES + 256)
    });
    const tooLargeRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/feedback", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: oversizedBody
      }),
      env,
      ctx
    );
    expect(tooLargeRes.status).toBe(413);

    for (const invalidPayload of [
      { type: "invalid_kind", description: "bad type" },
      { type: "bug", area: "UNKNOWN_AREA", description: "bad area" },
      { type: "bug", description: "   " },
      { type: "bug", description: "injected field", extraKey: true }
    ]) {
      const badRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/feedback", {
          method: "POST",
          headers: {
            Origin: "https://downlockhud.app",
            "Content-Type": "application/json"
          },
          body: JSON.stringify(invalidPayload)
        }),
        env,
        ctx
      );
      expect(badRes.status).toBe(400);
    }

    // 3. Valid structured bug report with server-side PII/token/tail scrub across description & diagnostics
    const dirtySubmission = {
      type: "bug",
      area: "AIRCRAFT",
      flags: { offline: true, always: true },
      description:
        "Tapped LOTO on N8918Q & C-FGDT with Bearer secretJwt999 dl_tok_abc123 DLCREW1:Z:payload DLSPACE1:K:xyz DL-4829-KILO tech@airline.com",
      diagnostics: {
        build: "2.0.0+3b3fa49",
        env: "staging",
        swState: "active",
        swCacheVersion: "84f2526c30a4",
        platform: "iPadOS Standalone PWA",
        displayMode: "STANDALONE",
        viewport: "834x1194 portrait @2x",
        uiScale: 100,
        theme: "dark",
        online: false,
        storageBackend: "opfs",
        storagePersisted: true,
        quotaPct: 1.5,
        usedMb: "6.2",
        privateMode: false,
        lastBackupDaysAgo: 2,
        activePage: "loto",
        activeModal: null,
        openTailsCount: 2,
        libraryDocsCount: 12,
        tasksCount: 4,
        pendingOutboxCount: 1,
        commsState: "offline",
        voiceMode: "idle",
        companyPackInstalled: true,
        companyPackSchemaVersion: 1,
        etopsEnabled: true,
        breadcrumbs: [
          {
            event: "NAV:overview->loto on N8918Q dl_leak123",
            atUtc: "04:10:00Z"
          }
        ],
        errors: [
          {
            scope: "HTTP",
            code: "HTTP_502",
            detail: "Failed for 9V-SMA with DLCREW1:Z:secret",
            status: 502,
            atUtc: "04:10:05Z"
          }
        ],
        apiCorrelation: {
          path: "/api/aircraft/:tail/update",
          status: 502,
          cfRay: "8f9123abc-DFW",
          requestId: "req_corr_77",
          atUtc: "04:10:05Z"
        }
      }
    };

    const okRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/feedback", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.44",
          "X-DownLock-Device-Id": "dev_scrub_test"
        },
        body: JSON.stringify(dirtySubmission)
      }),
      env,
      ctx
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      id: string;
      reportCode: string;
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.reportCode).toMatch(
      /^DL-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/
    );

    // 4. Rate limit check (> 10 submissions/min from same IP + device -> 429)
    let hit429 = false;
    for (let k = 0; k < 12; k++) {
      const r = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/feedback", {
          method: "POST",
          headers: {
            Origin: "https://downlockhud.app",
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.99",
            "X-DownLock-Device-Id": "dev_flood"
          },
          body: JSON.stringify({
            type: "suggestion",
            description: `Flood check ${k}`
          })
        }),
        env,
        ctx
      );
      if (r.status === 429) hit429 = true;
    }
    expect(hit429).toBe(true);

    // 5. Unlock Owner Admin (3FA) and verify stored item was scrubbed server-side
    const totp = await computeTotpCode(
      TEST_TOTP_BASE32,
      Math.floor(fakeNow / 30_000)
    );
    const loginRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/login", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email: "swamechwn@gmail.com",
          password: "StrongLastPass!2026",
          totpCode: totp
        })
      }),
      env,
      ctx
    );
    expect(loginRes.status).toBe(200);
    const { adminToken } = (await loginRes.json()) as { adminToken: string };
    const adminHeaders = {
      Origin: "https://downlockhud.app",
      "Content-Type": "application/json",
      "X-DownLock-Admin-Token": adminToken
    };

    const inboxRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/feedback?limit=50", {
        headers: adminHeaders
      }),
      env,
      ctx
    );
    expect(inboxRes.status).toBe(200);
    const inboxData = (await inboxRes.json()) as {
      items: Array<Record<string, unknown>>;
    };
    const storedBug = inboxData.items.find(
      (it) => it.reportCode === okJson.reportCode
    );
    expect(storedBug).toBeDefined();
    const serialized = JSON.stringify(storedBug);
    for (const secret of [
      "N8918Q",
      "C-FGDT",
      "9V-SMA",
      "secretJwt999",
      "dl_tok_abc123",
      "dl_leak123",
      "DLCREW1:",
      "DLSPACE1:",
      "DL-4829-KILO",
      "tech@airline.com"
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain("[REDACTED]");
    expect(serialized).toContain("8f9123abc-DFW");
    expect(serialized).toContain("req_corr_77");

    // 6. Rolling newest-150 retention cap check
    clearEdgeRateLimitsForTests();
    for (let idx = 1; idx <= 160; idx++) {
      clockOffset += 1_000;
      if (idx % 8 === 0) clearEdgeRateLimitsForTests();
      const r = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/feedback", {
          method: "POST",
          headers: {
            Origin: "https://downlockhud.app",
            "Content-Type": "application/json",
            "CF-Connecting-IP": `203.0.113.${(idx % 200) + 1}`
          },
          body: JSON.stringify({
            type: idx % 2 === 0 ? "bug" : "suggestion",
            area: "TOOL BOX",
            description: `RETENTION_ENTRY_${idx}`
          })
        }),
        env,
        ctx
      );
      expect(r.status).toBe(200);
    }

    const p1Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/feedback?limit=100", {
        headers: adminHeaders
      }),
      env,
      ctx
    );
    const p1 = (await p1Res.json()) as {
      items: Array<{ description?: string }>;
      nextCursor: string | null;
      summary: { total: number };
    };
    expect(p1.summary.total).toBe(FEEDBACK_RETENTION_CAP);
    expect(p1.items).toHaveLength(100);
    expect(p1.items[0]?.description).toBe("RETENTION_ENTRY_160");
    expect(p1.nextCursor).toBeTruthy();

    const p2Res = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/admin/feedback?limit=100&cursor=${encodeURIComponent(p1.nextCursor!)}`,
        { headers: adminHeaders }
      ),
      env,
      ctx
    );
    const p2 = (await p2Res.json()) as {
      items: Array<{ description?: string }>;
    };
    expect(p2.items).toHaveLength(50);
    expect(p2.items[p2.items.length - 1]?.description).toBe(
      "RETENTION_ENTRY_11"
    );
  });
});
