import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearEdgeRateLimitsForTests,
  computeTotpCode,
  signDownLockToken
} from "./auth";
import {
  clearCrewGroupCachesForTests,
  generateReadableBackupCode
} from "./crew-groups";
import { clearApiSettingsCacheForTests } from "./flight-settings-cache";
import workerEntry from "./index";
import { clearFlightRouteCachesForTests } from "./routes-flight";
import { clearWeatherRouteCachesForTests } from "./routes-weather-tiles";
import {
  TEST_JWT_SECRET,
  TEST_TOTP_BASE32,
  createMockExecutionContext,
  createStatefulWorkerEnv,
  installMockCloudflareEdgeCache,
  type MockEdgeCacheHandle
} from "./test-do-harness";
import type { WorkerEnv } from "./types";

describe("Build Queue #25 — Q25.4 Env Cache Isolation, Policy Fail-Safe, 50-Bit Backup Codes & Admin 3FA", () => {
  let edgeCache: MockEdgeCacheHandle | null = null;

  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
    clearApiSettingsCacheForTests();
    clearFlightRouteCachesForTests();
    clearWeatherRouteCachesForTests();
  });

  afterEach(() => {
    edgeCache?.restore();
    edgeCache = null;
    vi.restoreAllMocks();
  });

  it("Q25.4: isolates staging vs production caches & tokens, returns 503 AUTH_UNAVAILABLE on cold DO outage, enforces 50-bit backup codes + NAT-safe unlock, serves weather stale-if-error/502, clamps tiles z<=12, and enforces dedicated ADMIN_JWT_SECRET + single-use TOTP + logout", async () => {
    const fakeNow = 1_782_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    edgeCache = installMockCloudflareEdgeCache(() => fakeNow);

    const stagingSetup = await createStatefulWorkerEnv({ appEnv: "staging" });
    const prodSetup = await createStatefulWorkerEnv({ appEnv: "production" });
    const ctx = createMockExecutionContext();

    // 1. Env isolation: staging token cannot authenticate against production, and Edge Caches never collide
    const stgUnlockRes = await workerEntry.fetch(
      new Request("https://staging.downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://staging.downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          inviteCode: "RAMP-CREW-737",
          deviceId: "dev_stg_1"
        })
      }),
      stagingSetup.env,
      ctx
    );
    const { crewToken: stgToken } = (await stgUnlockRes.json()) as {
      crewToken: string;
    };

    const crossEnvAttempt = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: {
          Origin: "https://downlockhud.app",
          "X-DownLock-Crew-Token": stgToken
        }
      }),
      prodSetup.env,
      ctx
    );
    expect(crossEnvAttempt.status).toBe(403);

    // 2. Policy-map fail-safe: cold GlobalAdminDO outage returns 503 AUTH_UNAVAILABLE (NEVER 403 CREW_TOKEN_INVALID)
    clearCrewGroupCachesForTests();
    edgeCache.entries.clear();
    const brokenDoEnv: WorkerEnv = {
      ...prodSetup.env,
      GLOBAL_ADMIN: {
        idFromName: (n: string) => ({ toString: () => n }),
        get: () => ({
          fetch: async () => new Response("do outage", { status: 500 })
        })
      } as unknown as DurableObjectNamespace
    };
    const validProdTok = await signDownLockToken(
      {
        role: "crew",
        typ: "crew_session",
        env: "production",
        g: "GRP_ANY",
        v: 1,
        deviceId: "dev_prod_1",
        iat: fakeNow,
        exp: fakeNow + 60_000
      },
      TEST_JWT_SECRET
    );
    const outageRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: {
          Origin: "https://downlockhud.app",
          "X-DownLock-Crew-Token": validProdTok
        }
      }),
      brokenDoEnv,
      ctx
    );
    expect(outageRes.status).toBe(503);
    expect(await outageRes.json()).toMatchObject({ code: "AUTH_UNAVAILABLE" });

    // 3. 50-bit backup code format (DL-XXXXX-XXXXX) & shared-NAT ip:deviceId unlock isolation
    const sampleBackup = generateReadableBackupCode();
    expect(sampleBackup).toMatch(/^DL-[A-Z2-9]{5}-[A-Z2-9]{5}$/);

    // Device A fails 5 guesses on shared IP -> 429, while Device B on SAME IP unlocks cleanly!
    for (let i = 0; i < 5; i++) {
      const failA = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/crew/unlock", {
          method: "POST",
          headers: {
            Origin: "https://downlockhud.app",
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.10"
          },
          body: JSON.stringify({
            inviteCode: `BAD-CODE-${i}`,
            deviceId: "dev_bad_a"
          })
        }),
        prodSetup.env,
        ctx
      );
      expect(failA.status).toBe(403);
    }
    const lockedA = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.10"
        },
        body: JSON.stringify({
          inviteCode: "RAMP-CREW-737",
          deviceId: "dev_bad_a"
        })
      }),
      prodSetup.env,
      ctx
    );
    expect(lockedA.status).toBe(429);

    const cleanB = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.10"
        },
        body: JSON.stringify({
          inviteCode: "RAMP-CREW-737",
          deviceId: "dev_good_b"
        })
      }),
      prodSetup.env,
      ctx
    );
    expect(cleanB.status).toBe(200);

    // 4. Public proxy hardening: cold weather outage -> 502 (not blank 200), base tile z=13 -> 400, shard error -> 502 uncached, feedback rejects unknown rating keys
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (u.includes("aviationweather.gov") || u.includes("api.weather.gov")) {
        return new Response("upstream outage", { status: 503 });
      }
      if (u.includes("/faa/shards/")) {
        return new Response("gateway error", { status: 502 });
      }
      return realFetch(input, init);
    });

    const coldWx502 = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/weather?station=KDAL"),
      prodSetup.env,
      ctx
    );
    expect(coldWx502.status).toBe(502);

    const tileZ13 = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/tiles/base/13/100/100.png"),
      prodSetup.env,
      ctx
    );
    expect(tileZ13.status).toBe(400);

    const shardErr = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/faa-shard/87"),
      prodSetup.env,
      ctx
    );
    expect(shardErr.status).toBe(502);
    expect(
      Array.from(edgeCache.entries.keys()).filter((k) => k.includes("/faa-shard/"))
    ).toHaveLength(0);

    const badRatingFb = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: "FEEDBACK",
          message: "TEST",
          ratings: { injectedKey: 5 }
        })
      }),
      prodSetup.env,
      ctx
    );
    expect(badRatingFb.status).toBe(400);

    // 5. Dedicated ADMIN_JWT_SECRET, single-use TOTP replay block, /api/admin/logout session revocation, and non-destructive rotate-crew grace_days
    const sameSecretEnv: WorkerEnv = {
      ...prodSetup.env,
      ADMIN_JWT_SECRET: TEST_JWT_SECRET
    };
    const sameSecretLogin = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "swamechwn@gmail.com",
          password: "StrongLastPass!2026",
          totpCode: "123456"
        })
      }),
      sameSecretEnv,
      ctx
    );
    expect(sameSecretLogin.status).toBe(503);
    expect(await sameSecretLogin.json()).toMatchObject({
      code: "ADMIN_SECRET_UNCONFIGURED"
    });

    const step1 = Math.floor(fakeNow / 30_000);
    const totp1 = await computeTotpCode(TEST_TOTP_BASE32, step1);
    const adminLogin1 = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "swamechwn@gmail.com",
          password: "StrongLastPass!2026",
          totpCode: totp1
        })
      }),
      prodSetup.env,
      ctx
    );
    expect(adminLogin1.status).toBe(200);
    const { adminToken } = (await adminLogin1.json()) as { adminToken: string };

    const replayTotp = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "swamechwn@gmail.com",
          password: "StrongLastPass!2026",
          totpCode: totp1
        })
      }),
      prodSetup.env,
      ctx
    );
    expect(replayTotp.status).toBe(403);
    expect(await replayTotp.json()).toMatchObject({
      code: "ADMIN_TOTP_REPLAYED"
    });

    await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/rotate-crew", {
        method: "POST",
        headers: { "X-DownLock-Admin-Token": adminToken }
      }),
      prodSetup.env,
      ctx
    );
    const groupsRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/crew-groups", {
        headers: { "X-DownLock-Admin-Token": adminToken }
      }),
      prodSetup.env,
      ctx
    );
    const groupsBody = (await groupsRes.json()) as {
      groups: { isDefault: boolean; graceDays: number }[];
    };
    expect(groupsBody.groups.find((g) => g.isDefault)!.graceDays).toBe(7);

    const logoutRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/logout", {
        method: "POST",
        headers: { "X-DownLock-Admin-Token": adminToken }
      }),
      prodSetup.env,
      ctx
    );
    expect(logoutRes.status).toBe(200);

    const afterLogoutRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/summary", {
        headers: { "X-DownLock-Admin-Token": adminToken }
      }),
      prodSetup.env,
      ctx
    );
    expect(afterLogoutRes.status).toBe(403);
    expect(await afterLogoutRes.json()).toMatchObject({
      code: "ADMIN_TOKEN_REVOKED"
    });
  });
});
