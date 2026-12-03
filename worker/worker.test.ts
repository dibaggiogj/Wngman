import { beforeEach, describe, expect, it } from "vitest";
import {
  clearEdgeRateLimitsForTests,
  computeTotpCode,
  hashAdminPasswordPbkdf2
} from "./auth";
import workerEntry from "./index";
import type { WorkerEnv } from "./types";

const TEST_JWT_SECRET = "wngman_unit_test_hmac_secret_key_2026_v2";
const TEST_TOTP_BASE32 = "JBSWY3DPEHPK3PXP";
const TEST_CREW_CODE = "RAMP-CREW-737";

function createMockExecutionContext(): ExecutionContext {
  return {
    waitUntil: (_p: Promise<unknown>): void => {},
    passThroughOnException: (): void => {},
    props: {}
  } as unknown as ExecutionContext;
}

async function createMockWorkerEnv(): Promise<WorkerEnv> {
  let inviteVersion = 1;
  let rotatedAt = "INITIAL";
  const passwordHash = await hashAdminPasswordPbkdf2(
    "StrongLastPass!2026",
    new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
    15_000
  );

  const adminStub = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const u = new URL(typeof input === "string" ? input : input.toString());
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");

      if (u.pathname === "/invite-version" && method === "GET") {
        return Response.json({ version: inviteVersion, rotatedAt });
      }
      if (u.pathname === "/rotate-invite" && method === "POST") {
        inviteVersion += 1;
        rotatedAt = "2026-12-03 12:00Z";
        return Response.json({ version: inviteVersion, rotatedAt });
      }
      if (u.pathname === "/feedback" && method === "POST") {
        return Response.json({ ok: true, id: "fb_test_1" });
      }
      if (u.pathname === "/summary" && method === "GET") {
        return Response.json({ openFeedback: 2, unsubmittedCosts: 1 });
      }
      return Response.json({ ok: true });
    }
  };

  const hubStub = {
    fetch: async (input: RequestInfo | URL): Promise<Response> => {
      const u = new URL(typeof input === "string" ? input : input.toString());
      if (u.pathname === "/status") {
        return Response.json({ statuses: {}, stationLobbies: [] });
      }
      return Response.json({ ok: true, roomId: "lobby:KDAL:LINE MX", lobbyName: "LINE MX" });
    }
  };

  const roomStub = {
    fetch: async (): Promise<Response> => {
      return Response.json({
        aircraft: { tail: "N8712L", stationIcao: "KDAL", closed: false },
        crewCount: 2
      });
    }
  };

  const makeNs = (stub: { fetch: typeof adminStub.fetch }): DurableObjectNamespace =>
    ({
      idFromName: (name: string) => ({ toString: () => name }),
      get: () => stub
    }) as unknown as DurableObjectNamespace;

  return {
    CREW_ROOMS: makeNs(roomStub),
    STATION_HUBS: makeNs(hubStub),
    GLOBAL_ADMIN: makeNs(adminStub),
    APP_ENV: "production",
    JWT_SECRET: TEST_JWT_SECRET,
    CREW_INVITE_CODE: TEST_CREW_CODE,
    ADMIN_EMAILS: "swamechwn@gmail.com,dibaggiogj@gmail.com",
    ADMIN_PASSWORD_HASH: passwordHash,
    ADMIN_TOTP_SECRET: TEST_TOTP_BASE32
  };
}

describe("Cloudflare Worker Edge Security, Validation, 3FA Admin & Crew QR Rotation", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
  });

  it("blocks unauthorized Origin headers (403) and oversized POST bodies (413)", async () => {
    const env = await createMockWorkerEnv();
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

  it("returns 400 on invalid tail numbers, stations, tile layers/coords, and FAA shards", async () => {
    const env = await createMockWorkerEnv();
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
  });

  it("enforces fail-closed Crew auth (401/403) and blocks cross-station room spoofing", async () => {
    const env = await createMockWorkerEnv();
    const ctx = createMockExecutionContext();

    const missingTok = await workerEntry.fetch(
      new Request("https://wngman.app/api/room/status?station=KDAL"),
      env,
      ctx
    );
    expect(missingTok.status).toBe(401);

    const wrongCode = await workerEntry.fetch(
      new Request("https://wngman.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteCode: "WRONG-CODE" })
      }),
      env,
      ctx
    );
    expect(wrongCode.status).toBe(403);

    const unlockRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteCode: TEST_CREW_CODE, deviceId: "dev_ipad_1" })
      }),
      env,
      ctx
    );
    expect(unlockRes.status).toBe(200);
    const { crewToken } = (await unlockRes.json()) as { crewToken: string };
    expect(crewToken.startsWith("wng_")).toBe(true);

    const okStatus = await workerEntry.fetch(
      new Request("https://wngman.app/api/room/status?station=DAL", {
        headers: { "X-Wngman-Crew-Token": crewToken }
      }),
      env,
      ctx
    );
    expect(okStatus.status).toBe(200);

    // Attempt cross-station aircraft sync spoofing (KDAL station vs KDEN roomId)
    const spoofRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/aircraft/update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Wngman-Crew-Token": crewToken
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
  });

  it("verifies 3FA Owner Admin login, rotates Crew QR version, and rate-limits brute force (429)", async () => {
    const env = await createMockWorkerEnv();
    const ctx = createMockExecutionContext();

    // Issue a v1 Crew token first
    const v1CrewRes = await workerEntry.fetch(
      new Request("https://wngman.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteCode: TEST_CREW_CODE })
      }),
      env,
      ctx
    );
    const { crewToken: v1CrewToken } = (await v1CrewRes.json()) as { crewToken: string };

    const validTotp = await computeTotpCode(
      TEST_TOTP_BASE32,
      Math.floor(Date.now() / 30_000)
    );

    // Non-owner email fails 3FA even with right password + TOTP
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

    // Allowlisted Owner email + PBKDF2 password + 6-digit TOTP succeeds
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

    // Rotate Crew Invite QR -> bumps version to v2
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

    // Old v1 Crew token is immediately rejected at the edge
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

    // Rotated v2 Crew token works immediately
    const newCrewAttempt = await workerEntry.fetch(
      new Request("https://wngman.app/api/room/status?station=KDAL", {
        headers: { "X-Wngman-Crew-Token": rotated.crewToken }
      }),
      env,
      ctx
    );
    expect(newCrewAttempt.status).toBe(200);

    // Exhaust remaining admin login bucket (5/min) -> 6th call returns 429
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
