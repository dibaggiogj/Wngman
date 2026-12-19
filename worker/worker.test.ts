import { beforeEach, describe, expect, it } from "vitest";
import { clearEdgeRateLimitsForTests, computeTotpCode, signDownLockToken } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  TEST_CREW_CODE,
  TEST_JWT_SECRET,
  TEST_OWNER_EMAIL,
  TEST_TOTP_BASE32,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./__tests__/helpers/test-do-harness";

describe("Cloudflare Worker Edge Security, Validation, 3FA Admin & Zero-Lockout Migration", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  it("blocks unauthorized Origin headers (403), accepts strictly downlockhud.app origins, and blocks oversized POST bodies (413)", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const retiredDomain = "wng" + "man.app";

    for (const forbiddenOrigin of [
      "https://evil.example.com",
      "http://downlockhud.app",
      "https://downlockhud.com",
      "https://preview.downlock-hud.pages.dev",
      "https://downlock-api.workers.dev",
      `https://${retiredDomain}`,
      `https://staging.${retiredDomain}`
    ]) {
      const badOriginRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/health", {
          headers: { Origin: forbiddenOrigin }
        }),
        env,
        ctx
      );
      expect(badOriginRes.status).toBe(403);
      expect(await badOriginRes.json()).toMatchObject({
        code: "FORBIDDEN_ORIGIN"
      });
    }

    for (const allowedOrigin of [
      "https://downlockhud.app",
      "https://www.downlockhud.app",
      "https://staging.downlockhud.app"
    ]) {
      const allowedOriginRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/health", {
          headers: { Origin: allowedOrigin }
        }),
        env,
        ctx
      );
      expect(allowedOriginRes.status).toBe(200);
      expect(allowedOriginRes.headers.get("Access-Control-Allow-Origin")).toBe(allowedOrigin);

      const preflightRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/health", {
          method: "OPTIONS",
          headers: { Origin: allowedOrigin }
        }),
        env,
        ctx
      );
      expect(preflightRes.status).toBe(204);
      expect(preflightRes.headers.get("Access-Control-Allow-Origin")).toBe(allowedOrigin);
    }

    const hugeBody = JSON.stringify({ message: "A".repeat(70_000) });
    const hugeRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/feedback", {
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

    const unauthFlight = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/flight?tail=INVALID999999"),
      env,
      ctx
    );
    expect(unauthFlight.status).toBe(401);
    expect(await unauthFlight.json()).toMatchObject({
      code: "CREW_ACCESS_REQUIRED"
    });

    const crewTokForValidation = await signDownLockToken(
      {
        role: "crew",
        typ: "crew_session",
        v: 1,
        deviceId: "dev_val_1",
        iat: Date.now(),
        exp: Date.now() + 86_400_000
      },
      TEST_JWT_SECRET
    );
    const badFlight = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/flight?tail=INVALID999999", {
        headers: { "X-DownLock-Crew-Token": crewTokForValidation }
      }),
      env,
      ctx
    );
    expect(badFlight.status).toBe(400);

    const badWeather = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/weather?station=X1"),
      env,
      ctx
    );
    expect(badWeather.status).toBe(400);

    const badRadarLayer = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/tiles/nexrad/untrusted-layer/5/4/4.png"),
      env,
      ctx
    );
    expect(badRadarLayer.status).toBe(400);

    const outOfBoundsTile = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/tiles/base/2/99/99.png"),
      env,
      ctx
    );
    expect(outOfBoundsTile.status).toBe(400);

    const badShard = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/faa-shard/TOOLONG"),
      env,
      ctx
    );
    expect(badShard.status).toBe(400);

    const emptyUnlock = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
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
      new Request("https://downlockhud.app/api/room/status?station=KDAL"),
      env,
      ctx
    );
    expect(missingTok.status).toBe(401);

    // Pre-Q25 token without typ: "crew_session" -> 403 CREW_INVITE_NOT_SESSION; session token without g -> DEFAULT
    const preQ25Tok = await signDownLockToken(
      { role: "crew", v: 1, deviceId: "legacy_ipad", iat: Date.now() },
      TEST_JWT_SECRET
    );
    const preQ25Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: { "X-DownLock-Crew-Token": preQ25Tok }
      }),
      env,
      ctx
    );
    expect(preQ25Res.status).toBe(403);
    const legacyPilotToken = await signDownLockToken(
      {
        role: "crew",
        typ: "crew_session",
        v: 1,
        deviceId: "legacy_ipad",
        iat: Date.now(),
        exp: Date.now() + 86_400_000
      },
      TEST_JWT_SECRET
    );
    const legacyStatus = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: { "X-DownLock-Crew-Token": legacyPilotToken }
      }),
      env,
      ctx
    );
    expect(legacyStatus.status).toBe(200);

    // Glove-friendly normalized backupCode ("rampcrew737" == "RAMP-CREW-737") unlocks cleanly
    const unlockRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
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
    expect(unlockJson.crewToken.startsWith("dl_")).toBe(true);
    expect(unlockJson.groupId).toMatch(/^[A-Z0-9]{8}$/);
    expect(unlockJson.isGrace).toBe(false);

    // Cross-station aircraft sync spoofing (KDAL station vs KDEN roomId) blocked with 403
    const spoofRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": unlockJson.crewToken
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
        new Request("https://downlockhud.app/api/crew/unlock", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "203.0.113.99"
          },
          body: JSON.stringify({ inviteCode: `WRONG-GUESS-${i}`, deviceId: "dev_brute_1" })
        }),
        env,
        ctx
      );
      expect(failRes.status).toBe(403);
    }
    const lockedOutRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.99"
        },
        body: JSON.stringify({ inviteCode: TEST_CREW_CODE, deviceId: "dev_brute_1" })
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
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteCode: TEST_CREW_CODE, deviceId: "dev_v1_mech" })
      }),
      env,
      ctx
    );
    const { crewToken: v1CrewToken } = (await v1CrewRes.json()) as {
      crewToken: string;
    };

    const validTotp = await computeTotpCode(TEST_TOTP_BASE32, Math.floor(Date.now() / 30_000));

    const intrudeRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/login", {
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
      new Request("https://downlockhud.app/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: TEST_OWNER_EMAIL.toUpperCase(),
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
      new Request("https://downlockhud.app/api/admin/rotate-crew", {
        method: "POST",
        headers: { "X-DownLock-Admin-Token": adminToken }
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
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: { "X-DownLock-Crew-Token": v1CrewToken }
      }),
      env,
      ctx
    );
    expect(oldCrewAttempt.status).toBe(403);
    expect(await oldCrewAttempt.json()).toMatchObject({
      code: "CREW_TOKEN_REVOKED"
    });

    const v2UnlockRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ qrPayload: rotated.crewToken, deviceId: "dev_v2_mech" })
      }),
      env,
      ctx
    );
    const { crewToken: v2SessionToken } = (await v2UnlockRes.json()) as { crewToken: string };
    const newCrewAttempt = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: { "X-DownLock-Crew-Token": v2SessionToken }
      }),
      env,
      ctx
    );
    expect(newCrewAttempt.status).toBe(200);

    for (let i = 0; i < 3; i++) {
      await workerEntry.fetch(
        new Request("https://downlockhud.app/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "a@b.com", password: "x", totpCode: "000000" })
        }),
        env,
        ctx
      );
    }
    const rateLimitedRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/login", {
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
