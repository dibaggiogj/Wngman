import { beforeEach, describe, expect, it } from "vitest";
import { clearEdgeRateLimitsForTests, computeTotpCode, signDownLockToken } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import { parseNwsWindSpeedKt } from "./routes-weather-tiles";
import {
  TEST_CREW_CODE, TEST_JWT_SECRET, TEST_TOTP_BASE32,
  createMockExecutionContext, createStatefulWorkerEnv
} from "./test-do-harness";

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
      expect(allowedOriginRes.headers.get("Access-Control-Allow-Origin")).toBe(
        allowedOrigin
      );

      const preflightRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/health", {
          method: "OPTIONS",
          headers: { Origin: allowedOrigin }
        }),
        env,
        ctx
      );
      expect(preflightRes.status).toBe(204);
      expect(preflightRes.headers.get("Access-Control-Allow-Origin")).toBe(
        allowedOrigin
      );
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
      { role: "crew", typ: "crew_session", v: 1, deviceId: "dev_val_1", iat: Date.now(), exp: Date.now() + 86_400_000 },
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
    const preQ25Tok = await signDownLockToken({ role: "crew", v: 1, deviceId: "legacy_ipad", iat: Date.now() }, TEST_JWT_SECRET);
    const preQ25Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", { headers: { "X-DownLock-Crew-Token": preQ25Tok } }), env, ctx
    );
    expect(preQ25Res.status).toBe(403);
    const legacyPilotToken = await signDownLockToken(
      { role: "crew", typ: "crew_session", v: 1, deviceId: "legacy_ipad", iat: Date.now(), exp: Date.now() + 86_400_000 },
      TEST_JWT_SECRET
    );
    const legacyStatus = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", { headers: { "X-DownLock-Crew-Token": legacyPilotToken } }),
      env, ctx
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

    const validTotp = await computeTotpCode(
      TEST_TOTP_BASE32,
      Math.floor(Date.now() / 30_000)
    );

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
      env, ctx
    );
    const { crewToken: v2SessionToken } = (await v2UnlockRes.json()) as { crewToken: string };
    const newCrewAttempt = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: { "X-DownLock-Crew-Token": v2SessionToken }
      }),
      env, ctx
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

  it("preserves unrounded NWS hourly wind knots (zero MPH->KT->MPH drift) and METAR VRB direction on /api/weather", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();

    for (let mph = 0; mph <= 60; mph++) {
      const kt = parseNwsWindSpeedKt(`${mph} mph`);
      expect(Math.round(kt * 1.15078)).toBe(mph);
    }

    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.includes("aviationweather.gov/api/data/metar")) {
          return new Response(
            JSON.stringify([
              {
                icaoId: "KDAL",
                lat: 32.8471,
                lon: -96.8518,
                temp: 22,
                dewp: 12,
                wdir: "VRB",
                wspd: 6,
                wgst: 18,
                altim: 29.98,
                rawOb: "KDAL 061853Z VRB06G18KT 10SM CLR 22/12 A2998"
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("api.weather.gov/alerts")) {
          return new Response(JSON.stringify({ features: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (url.includes("api.weather.gov/points/")) {
          return new Response(
            JSON.stringify({
              properties: {
                forecastHourly: "https://api.weather.gov/gridpoints/FWD/85,107/forecast/hourly"
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/forecast/hourly")) {
          return new Response(
            JSON.stringify({
              properties: {
                periods: [
                  {
                    startTime: "2026-12-06T19:00:00-06:00",
                    temperature: 72,
                    temperatureUnit: "F",
                    windSpeed: "11 mph",
                    windDirection: "SSW",
                    probabilityOfPrecipitation: { value: 15 },
                    shortForecast: "Mostly Clear"
                  }
                ]
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("{}", {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      };

      const badSta = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?station=X"),
        env,
        ctx
      );
      expect(badSta.status).toBe(400);

      const badOrigin = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?station=KDAL", {
          headers: { Origin: "https://evil.example.com" }
        }),
        env,
        ctx
      );
      expect(badOrigin.status).toBe(403);

      const wxRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?station=KDAL&force=1"),
        env,
        ctx
      );
      expect(wxRes.status).toBe(200);
      const payload = (await wxRes.json()) as {
        windDirDeg: number | null;
        windVariable: boolean;
        windSpeedKt: number;
        windGustKt: number;
        hourly: { windSpeedKt: number }[];
      };
      expect(payload.windVariable).toBe(true);
      expect(payload.windDirDeg).toBeNull();
      expect(payload.windSpeedKt).toBe(6);
      expect(payload.windGustKt).toBe(18);
      expect(payload.hourly[0]?.windSpeedKt).toBeCloseTo(9.5587, 3);
      expect(Math.round((payload.hourly[0]?.windSpeedKt ?? 0) * 1.15078)).toBe(11);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("Q9.1: enforces /api/aircraft/* 400/403/429 guards, upgrades legacy missing-turnId state, and reopens closed tails cleanly without stale self-close", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const unlockRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inviteCode: TEST_CREW_CODE,
          deviceId: "dev_mech_1"
        })
      }),
      env,
      ctx
    );
    const { crewToken } = (await unlockRes.json()) as { crewToken: string };
    const authHeaders = {
      "Content-Type": "application/json",
      "X-DownLock-Crew-Token": crewToken,
      Origin: "https://downlockhud.app"
    };

    // Negative 403 (unauthenticated / bad origin), 400 (invalid params), and cross-station 403
    const unauthRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/sync?station=KDAL&tail=N737SW"),
      env,
      ctx
    );
    expect(unauthRes.status).toBe(401);

    const badParamsRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ station: "X", tail: "" })
      }),
      env,
      ctx
    );
    expect(badParamsRes.status).toBe(400);

    const crossStaRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDEN:N737SW",
          station: "KDAL",
          tail: "N737SW",
          aircraft: { tail: "N737SW", stationIcao: "KDAL" }
        })
      }),
      env,
      ctx
    );
    expect(crossStaRes.status).toBe(403);

    // 1. Legacy pre-Q9.1 join without turnId auto-populates turnId
    const legacyJoinRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          deviceId: "dev_mech_1",
          aircraft: { tail: "N737SW", stationIcao: "KDAL", fleet: "737-800" }
        })
      }),
      env,
      ctx
    );
    expect(legacyJoinRes.status).toBe(200);
    const legacyJoinJson = (await legacyJoinRes.json()) as {
      aircraft: { turnId?: string; closed?: boolean };
    };
    const turn1Id = legacyJoinJson.aircraft.turnId ?? "";
    expect(turn1Id.length).toBeGreaterThan(4);
    expect(legacyJoinJson.aircraft.closed).toBe(false);

    // 2. Close turn 1 -> marks closed: true with turn1Id
    const close1Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/close", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          turnId: turn1Id,
          actorName: "SMITH J.",
          deviceId: "dev_mech_1"
        })
      }),
      env,
      ctx
    );
    expect(close1Res.status).toBe(200);
    const close1Json = (await close1Res.json()) as {
      aircraft: { closed?: boolean; turnId?: string };
    };
    expect(close1Json.aircraft.closed).toBe(true);
    expect(close1Json.aircraft.turnId).toBe(turn1Id);

    // Stale patch from turn 1 sees closed: true
    const staleUpdateRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          deviceId: "dev_peer_2",
          patch: { tail: "N737SW", turnId: turn1Id, gate: "A12" }
        })
      }),
      env,
      ctx
    );
    const staleUpdateJson = (await staleUpdateRes.json()) as { closed?: boolean };
    expect(staleUpdateJson.closed).toBe(true);

    // 3. Re-add N737SW (turn 2) via /join -> cleanly resets closed: false with turn_2
    const join2Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          deviceId: "dev_mech_1",
          aircraft: {
            tail: "N737SW",
            turnId: "turn_fresh_2",
            stationIcao: "KDAL",
            fleet: "737-800"
          }
        })
      }),
      env,
      ctx
    );
    const join2Json = (await join2Res.json()) as {
      aircraft: { closed?: boolean; turnId?: string };
    };
    expect(join2Json.aircraft.closed).toBe(false);
    expect(join2Json.aircraft.turnId).toBe("turn_fresh_2");

    // Delayed out-of-order /close from turn 1 is ignored and cannot close turn_fresh_2
    const delayedCloseRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/close", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          turnId: turn1Id,
          actorName: "SMITH J.",
          deviceId: "dev_mech_1"
        })
      }),
      env,
      ctx
    );
    const delayedCloseJson = (await delayedCloseRes.json()) as {
      ignoredStaleTurn?: boolean;
      aircraft: { closed?: boolean; turnId?: string };
    };
    expect(delayedCloseJson.ignoredStaleTurn).toBe(true);
    expect(delayedCloseJson.aircraft.closed).toBe(false);
    expect(delayedCloseJson.aircraft.turnId).toBe("turn_fresh_2");

    // Negative 429 rate-limit guard on /api/aircraft/sync (>120/min per actorKey)
    let hit429 = false;
    for (let i = 0; i < 125; i++) {
      const r = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/aircraft/sync?station=KDAL&tail=N737SW", {
          headers: authHeaders
        }),
        env,
        ctx
      );
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });
});
