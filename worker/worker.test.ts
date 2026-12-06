import { beforeEach, describe, expect, it } from "vitest";
import {
  clearEdgeRateLimitsForTests,
  computeTotpCode,
  signWngmanToken
} from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  TEST_CREW_CODE,
  TEST_JWT_SECRET,
  TEST_TOTP_BASE32,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./test-do-harness";

describe("Cloudflare Worker Edge Security, Validation, 3FA Admin & Zero-Lockout Migration", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  it("blocks unauthorized Origin headers (403) and oversized POST bodies (413)", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();

    const badOriginRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/health", {
        headers: { Origin: "https://evil.example.com" }
      }),
      env,
      ctx
    );
    expect(badOriginRes.status).toBe(403);
    expect(await badOriginRes.json()).toMatchObject({
      code: "FORBIDDEN_ORIGIN"
    });

    const allowedOriginRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/health", {
        headers: { Origin: "https://wngman.app" }
      }),
      env,
      ctx
    );
    expect(allowedOriginRes.status).toBe(200);

    const hugeBody = JSON.stringify({ message: "A".repeat(70_000) });
    const hugeRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: hugeBody
      }),
      env,
      ctx
    );
    expect(hugeRes.status).toBe(413);
    expect(await hugeRes.json()).toMatchObject({
      code: "PAYLOAD_TOO_LARGE"
    });
  });

  it("returns 400 on invalid tail numbers, stations, tile layers/coords, FAA shards, and unlock schemas", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();

    const badFlight = await workerEntry.fetch(
      new Request("https://wngman.app/api/flight?tail=INVALID999999"),
      env,
      ctx
    );
    expect(badFlight.status).toBe(400);

    const badWeather = await workerEntry.fetch(
      new Request("https://wngman.app/api/weather?station=X1"),
      env,
      ctx
    );
    expect(badWeather.status).toBe(400);

    const badRadarLayer = await workerEntry.fetch(
      new Request("https://wngman.app/api/tiles/nexrad/untrusted-layer/5/4/4.png"),
      env,
      ctx
    );
    expect(badRadarLayer.status).toBe(400);

    const outOfBoundsTile = await workerEntry.fetch(
      new Request("https://wngman.app/api/tiles/base/2/99/99.png"),
      env,
      ctx
    );
    expect(outOfBoundsTile.status).toBe(400);

    const badShard = await workerEntry.fetch(
      new Request("https://wngman.app/api/faa-shard/TOOLONG"),
      env,
      ctx
    );
    expect(badShard.status).toBe(400);

    const emptyUnlock = await workerEntry.fetch(
      new Request("https://wngman.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      }),
      env,
      ctx
    );
    expect(emptyUnlock.status).toBe(400);
  });

  it("enforces fail-closed Crew auth, zero-lockout DEFAULT GROUP migration, glove-friendly codes, and per-IP 5-fail 429 lockout", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();

    const missingTok = await workerEntry.fetch(
      new Request("https://wngman.app/api/room/status?station=KDAL"),
      env,
      ctx
    );
    expect(missingTok.status).toBe(401);

    // Legacy pilot token without a `g` claim maps seamlessly to DEFAULT GROUP
    const legacyPilotToken = await signWngmanToken(
      { role: "crew", v: 1, deviceId: "legacy_ipad", iat: Date.now() },
      TEST_JWT_SECRET
    );
    const legacyStatus = await workerEntry.fetch(
      new Request("https://wngman.app/api/room/status?station=KDAL", {
        headers: { "X-Wngman-Crew-Token": legacyPilotToken }
      }),
      env,
      ctx
    );
    expect(legacyStatus.status).toBe(200);

    // Glove-friendly normalized backupCode ("rampcrew737" == "RAMP-CREW-737") unlocks cleanly
    const unlockRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/crew/unlock", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.25"
        },
        body: JSON.stringify({ inviteCode: "  ramp crew 737 ", deviceId: "dev_ipad_1" })
      }),
      env,
      ctx
    );
    expect(unlockRes.status).toBe(200);
    const unlockJson = (await unlockRes.json()) as {
      crewToken: string;
      groupId: string;
      isGrace: boolean;
    };
    expect(unlockJson.crewToken.startsWith("wng_")).toBe(true);
    expect(unlockJson.groupId).toMatch(/^[A-Z0-9]{8}$/);
    expect(unlockJson.isGrace).toBe(false);

    // Cross-station aircraft sync spoofing (KDAL station vs KDEN roomId) blocked with 403
    const spoofRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/aircraft/update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Wngman-Crew-Token": unlockJson.crewToken
        },
        body: JSON.stringify({
          station: "KDAL",
          tail: "N8712L",
          roomId: "ac:KDEN:N8712L",
          patch: { gate: "C12" }
        })
      }),
      env,
      ctx
    );
    expect(spoofRes.status).toBe(403);
    expect(await spoofRes.json()).toMatchObject({
      code: "CROSS_STATION_FORBIDDEN"
    });

    // 5 failed /api/crew/unlock guesses from one IP trigger 15-minute 429 RATE_LIMITED
    for (let i = 0; i < 5; i++) {
      const failRes = await workerEntry.fetch(
        new Request("https://wngman.app/api/crew/unlock", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "203.0.113.99"
          },
          body: JSON.stringify({ inviteCode: `WRONG-GUESS-${i}` })
        }),
        env,
        ctx
      );
      expect(failRes.status).toBe(403);
    }
    const lockedOutRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/crew/unlock", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.99"
        },
        body: JSON.stringify({ inviteCode: TEST_CREW_CODE })
      }),
      env,
      ctx
    );
    expect(lockedOutRes.status).toBe(429);
    expect(await lockedOutRes.json()).toMatchObject({ code: "RATE_LIMITED" });
  });

  it("verifies 3FA Owner Admin login, instant legacy rotate-crew, and admin login brute-force 429", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();

    const v1CrewRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteCode: TEST_CREW_CODE })
      }),
      env,
      ctx
    );
    const { crewToken: v1CrewToken } = (await v1CrewRes.json()) as {
      crewToken: string;
    };

    const validTotp = await computeTotpCode(
      TEST_TOTP_BASE32,
      Math.floor(Date.now() / 30_000)
    );

    const intrudeRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "someone@airline.com",
          password: "StrongLastPass!2026",
          totpCode: validTotp
        })
      }),
      env,
      ctx
    );
    expect(intrudeRes.status).toBe(403);

    const ownerRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "SWAMECHWN@GMAIL.COM",
          password: "StrongLastPass!2026",
          totpCode: validTotp
        })
      }),
      env,
      ctx
    );
    expect(ownerRes.status).toBe(200);
    const { adminToken } = (await ownerRes.json()) as { adminToken: string };

    // Instant 0-grace legacy rotate bumps DEFAULT GROUP to v2 and invalidates policy cache
    const rotateRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/admin/rotate-crew", {
        method: "POST",
        headers: { "X-Wngman-Admin-Token": adminToken }
      }),
      env,
      ctx
    );
    expect(rotateRes.status).toBe(200);
    const rotated = (await rotateRes.json()) as {
      inviteVersion: number;
      crewToken: string;
    };
    expect(rotated.inviteVersion).toBe(2);

    const oldCrewAttempt = await workerEntry.fetch(
      new Request("https://wngman.app/api/room/status?station=KDAL", {
        headers: { "X-Wngman-Crew-Token": v1CrewToken }
      }),
      env,
      ctx
    );
    expect(oldCrewAttempt.status).toBe(403);
    expect(await oldCrewAttempt.json()).toMatchObject({
      code: "CREW_TOKEN_REVOKED"
    });

    const newCrewAttempt = await workerEntry.fetch(
      new Request("https://wngman.app/api/room/status?station=KDAL", {
        headers: { "X-Wngman-Crew-Token": rotated.crewToken }
      }),
      env,
      ctx
    );
    expect(newCrewAttempt.status).toBe(200);

    for (let i = 0; i < 3; i++) {
      await workerEntry.fetch(
        new Request("https://wngman.app/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "a@b.com", password: "x", totpCode: "000000" })
        }),
        env,
        ctx
      );
    }
    const rateLimitedRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "a@b.com", password: "x", totpCode: "000000" })
      }),
      env,
      ctx
    );
    expect(rateLimitedRes.status).toBe(429);
  });
});
