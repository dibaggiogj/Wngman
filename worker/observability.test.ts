import { afterEach, describe, expect, it, vi } from "vitest";
import workerEntry from "./index";
import {
  attachObservedRequestIdHeader,
  computeLatencyBucket,
  emitWorkerErrorLog,
  normalizeObservedRoute,
  resolveObservedRequestId,
  runObservedDoFetch,
  runObservedDoTask,
  sanitizeObservedErrorCode,
  type WorkerErrorLogEvent
} from "./observability";
import type { WorkerEnv } from "./types";

function makeMockCtx(): ExecutionContext {
  return {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
    props: {}
  } as unknown as ExecutionContext;
}

function makeBaseEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  const emptyNs = {
    idFromName: (n: string) => ({ toString: () => n }),
    get: () => ({
      fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
  } as unknown as DurableObjectNamespace;

  return {
    APP_ENV: "staging",
    JWT_SECRET: "unit-test-crew-jwt-secret-key-32chars",
    ADMIN_JWT_SECRET: "unit-test-admin-jwt-secret-key-32ch",
    CREW_ROOMS: emptyNs,
    STATION_HUBS: emptyNs,
    GLOBAL_ADMIN: emptyNs,
    ...overrides
  };
}

describe("Q36A.2 — Zero-PII Structured Worker Error Observability (worker/observability.ts)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizes dynamic paths & strips query strings, tails, room IDs, group IDs, tokens, and unknown segments", () => {
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/flight?tail=N8918Q&station=KDAL&token=dl_secret123"
      )
    ).toBe("/api/flight");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/tiles/nexrad/n0q/7/31/48.png?key=secret"
      )
    ).toBe("/api/tiles/:layer/:z/:x/:y");
    expect(
      normalizeObservedRoute("https://staging.downlockhud.app/api/faa-shard/89")
    ).toBe("/api/faa-shard/:prefix");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/admin/crew-groups/GRP_DAL_LINE/rotate"
      )
    ).toBe("/api/admin/crew-groups/:groupId/rotate");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/admin/crew-groups/GRP_DAL_LINE/end-grace"
      )
    ).toBe("/api/admin/crew-groups/:groupId/end-grace");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/admin/crew-groups/GRP_DAL_LINE"
      )
    ).toBe("/api/admin/crew-groups/:groupId");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/admin/feedback/fb_98127_smith"
      )
    ).toBe("/api/admin/feedback/:id");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/admin/costs/entry"
      )
    ).toBe("/api/admin/costs/entry");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/admin/costs/inv_2026_09"
      )
    ).toBe("/api/admin/costs/:id");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/api/aircraft/N8918Q/KOWALSKI?note=HYD_LEAK"
      )
    ).toBe("/api/*");
    expect(
      normalizeObservedRoute(
        "https://staging.downlockhud.app/N8918Q/dl_secret_token"
      )
    ).toBe("/*");
    expect(normalizeObservedRoute("scheduled:gridpoint_refresh")).toBe(
      "scheduled:gridpoint_refresh"
    );
    expect(normalizeObservedRoute("do:crew_room")).toBe("do:crew_room");
  });

  it("computes exact latency buckets and sanitizes errorCode tokens against PII/secret injection", () => {
    expect(computeLatencyBucket(-5)).toBe("<50ms");
    expect(computeLatencyBucket(0)).toBe("<50ms");
    expect(computeLatencyBucket(49.9)).toBe("<50ms");
    expect(computeLatencyBucket(50)).toBe("50-200ms");
    expect(computeLatencyBucket(200)).toBe("50-200ms");
    expect(computeLatencyBucket(200.1)).toBe("200-1000ms");
    expect(computeLatencyBucket(1_000)).toBe("200-1000ms");
    expect(computeLatencyBucket(1_001)).toBe(">1000ms");

    expect(sanitizeObservedErrorCode("FORBIDDEN_ORIGIN", 403)).toBe(
      "FORBIDDEN_ORIGIN"
    );
    expect(sanitizeObservedErrorCode("CREW_TOKEN_INVALID", 403)).toBe(
      "CREW_TOKEN_INVALID"
    );
    expect(sanitizeObservedErrorCode("dl_eyJhbGciOiJIUzI1NiJ9.sig", 403)).toBe(
      "FORBIDDEN"
    );
    expect(sanitizeObservedErrorCode("DL_4829K_9921X", 403)).toBe("FORBIDDEN");
    expect(sanitizeObservedErrorCode("KOWALSKI", 400)).toBe("BAD_REQUEST");
    expect(sanitizeObservedErrorCode("N8918Q", 404)).toBe("NOT_FOUND");
    expect(sanitizeObservedErrorCode("tech@airline.com", 401)).toBe(
      "UNAUTHORIZED"
    );
  });

  it("correlates cf-ray and validated UUID/hex X-Request-Id while rejecting untrusted PII headers and preserving 101 WebSocket upgrades", () => {
    const withCfRay = new Request("https://staging.downlockhud.app/api/health", {
      headers: {
        "cf-ray": "8f29c1a04d1b2e3a-DFW",
        "X-Request-Id": "req_0123456789abcdef01234567"
      }
    });
    expect(resolveObservedRequestId(withCfRay)).toBe("8f29c1a04d1b2e3a-DFW");

    const withValidUuid = new Request(
      "https://staging.downlockhud.app/api/health",
      {
        headers: {
          "X-Request-Id": "550e8400-e29b-41d4-a716-446655440000"
        }
      }
    );
    expect(resolveObservedRequestId(withValidUuid)).toBe(
      "550e8400-e29b-41d4-a716-446655440000"
    );

    const withSpoofedPiiHeader = new Request(
      "https://staging.downlockhud.app/api/health",
      {
        headers: {
          "X-Request-Id": "SMITH_J_N8918Q_dl_secret_203.0.113.42"
        }
      }
    );
    const minted = resolveObservedRequestId(withSpoofedPiiHeader);
    expect(minted).toMatch(/^req_[0-9a-f]{24}$/);
    expect(minted).not.toContain("SMITH");
    expect(minted).not.toContain("N8918Q");

    // 101 WebSocket upgrade response passthrough check (mocked status / webSocket property)
    const fakeWsUpgrade = Object.defineProperty(new Response(null, { status: 200 }), "webSocket", {
      value: { send: vi.fn() }
    });
    const passed = attachObservedRequestIdHeader(fakeWsUpgrade, minted);
    expect(passed).toBe(fakeWsUpgrade);
    expect(passed.headers.get("X-Request-Id")).toBeNull();
  });

  it("emits strictly the 7 zero-PII JSON keys on 4xx/5xx/DO exceptions and 0 logs on 2xx/204 responses", async () => {
    const errorLogs: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errorLogs.push(args.map(String).join(" "));
    });

    const env = makeBaseEnv({
      GLOBAL_ADMIN: {
        idFromName: (n: string) => ({ toString: () => n }),
        get: () => ({
          fetch: async () => new Response("admin sql boom", { status: 500 })
        })
      } as unknown as DurableObjectNamespace
    });

    // 1. Healthy 200 /api/health -> 0 error logs + X-Request-Id echoed
    const okRes = await workerEntry.fetch(
      new Request("https://staging.downlockhud.app/api/health", {
        headers: {
          Origin: "https://staging.downlockhud.app",
          "cf-ray": "9123456789abcdef-DAL"
        }
      }),
      env,
      makeMockCtx()
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("X-Request-Id")).toBe("9123456789abcdef-DAL");
    expect(okRes.headers.get("Access-Control-Expose-Headers")).toContain(
      "X-Request-Id"
    );
    expect(errorLogs).toHaveLength(0);

    // 2. Disallowed origin + PII-stuffed URL/headers/body -> 403 FORBIDDEN_ORIGIN with 0 PII in log
    const badOriginRes = await workerEntry.fetch(
      new Request(
        "https://staging.downlockhud.app/api/aircraft/update?tail=N8918Q&name=KOWALSKI_M&email=tech@airline.com&note=HYD_LEAK",
        {
          method: "POST",
          headers: {
            Origin: "https://evil.pages.dev",
            "CF-Connecting-IP": "203.0.113.42",
            "X-DownLock-Crew-Token": "dl_eyJhbGciOiJIUzI1NiJ9.secret_sig",
            "X-Request-Id": "KOWALSKI_N8918Q_DL-4829K-9921X"
          },
          body: JSON.stringify({
            tail: "N8918Q",
            mechanic: "KOWALSKI M",
            inviteCode: "DL-4829K-9921X",
            notes: "MEL 29-11 HYD LEAK"
          })
        }
      ),
      env,
      makeMockCtx()
    );
    expect(badOriginRes.status).toBe(403);
    expect(errorLogs).toHaveLength(1);

    const parsed403 = JSON.parse(errorLogs[0]!) as WorkerErrorLogEvent;
    expect(Object.keys(parsed403)).toEqual([
      "event",
      "route",
      "status",
      "errorCode",
      "latencyBucket",
      "doClass",
      "requestId"
    ]);
    expect(parsed403).toMatchObject({
      event: "worker_error",
      route: "/api/aircraft/update",
      status: 403,
      errorCode: "FORBIDDEN_ORIGIN",
      doClass: null
    });
    expect(parsed403.requestId).toMatch(/^req_[0-9a-f]{24}$/);

    // 3. Oversized >64KB payload -> 413 PAYLOAD_TOO_LARGE
    const hugeRes = await workerEntry.fetch(
      new Request("https://staging.downlockhud.app/api/feedback", {
        method: "POST",
        headers: {
          Origin: "https://staging.downlockhud.app",
          "Content-Length": "90000"
        },
        body: "x"
      }),
      env,
      makeMockCtx()
    );
    expect(hugeRes.status).toBe(413);
    expect(JSON.parse(errorLogs[1]!)).toMatchObject({
      event: "worker_error",
      route: "/api/feedback",
      status: 413,
      errorCode: "PAYLOAD_TOO_LARGE",
      doClass: null
    });

    // 4. DO uncaught exception wrappers (runObservedDoFetch & runObservedDoTask)
    await expect(
      runObservedDoFetch(
        "CrewRoomDO",
        new Request("https://internal/join?tail=N8918Q", {
          headers: { "cf-ray": "aa11bb22cc33dd44-ORD" }
        }),
        async () => {
          throw new Error("SQLite N8918Q KOWALSKI dl_secret failure");
        }
      )
    ).rejects.toThrow();

    await expect(
      runObservedDoTask("StationHubDO", async () => {
        throw new Error("Hub alarm N8918Q tech@airline.com failure");
      })
    ).rejects.toThrow();

    emitWorkerErrorLog({
      route: "https://staging.downlockhud.app/api/admin/crew-groups/GRP_SECRET_1",
      status: 503,
      errorCode: "AUTH_UNAVAILABLE",
      elapsedMs: 320,
      requestId: "req_abcdef0123456789abcdef01"
    });

    const combinedRaw = errorLogs.join("\n");
    for (const forbidden of [
      "N8918Q",
      "KOWALSKI",
      "SMITH",
      "tech@airline.com",
      "203.0.113.42",
      "dl_eyJ",
      "secret_sig",
      "DL-4829K-9921X",
      "HYD_LEAK",
      "GRP_SECRET_1",
      "SQLite"
    ]) {
      expect(combinedRaw).not.toContain(forbidden);
    }
  });
});
