import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests, computeTotpCode, verifyDownLockToken } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import type { PassDto } from "./do-passes";
import { clearApiSettingsCacheForTests } from "./flight-settings-cache";
import workerEntry from "./index";
import {
  clearPowIsolateCacheForTests,
  mintDevAnchorCookie,
  solvePowChallengeForClient,
  type PowChallengeDto
} from "./pass-pow";
import { clearFlightRouteCachesForTests } from "./routes-flight";
import { mintDecoupledPassSessionToken } from "./routes-passes";
import {
  TEST_JWT_SECRET,
  TEST_OWNER_EMAIL,
  TEST_TOTP_BASE32,
  createMockExecutionContext,
  createStatefulWorkerEnv,
  installMockCloudflareEdgeCache,
  type MockEdgeCacheHandle
} from "./__tests__/helpers/test-do-harness";
import type { PassType, WorkerEnv } from "./types";

const ORIGIN = "https://staging.downlockhud.app";

function extractCookiePair(res: Response): string {
  return (res.headers.get("Set-Cookie") ?? "").split(";")[0]?.trim() ?? "";
}

async function reqJson(
  env: WorkerEnv,
  path: string,
  init: {
    readonly method?: string;
    readonly body?: unknown;
    readonly crewToken?: string;
    readonly adminToken?: string;
    readonly cookie?: string;
    readonly ip?: string;
    readonly origin?: string | null;
  } = {}
): Promise<Response> {
  const ctx = createMockExecutionContext();
  const headers: Record<string, string> = {
    ...(init.origin === null ? {} : { Origin: init.origin ?? ORIGIN }),
    "CF-Connecting-IP": init.ip ?? "198.51.100.10",
    ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(init.crewToken ? { "X-DownLock-Crew-Token": init.crewToken } : {}),
    ...(init.adminToken ? { "X-DownLock-Admin-Token": init.adminToken } : {}),
    ...(init.cookie ? { Cookie: init.cookie } : {})
  };
  const res = await workerEntry.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
    }),
    env,
    ctx
  );
  await ctx.flushWaitUntil();
  return res;
}

async function mintSolvedTrial(
  env: WorkerEnv,
  deviceId: string,
  opts: { readonly cookie?: string; readonly ip?: string } = {}
): Promise<{
  readonly res: Response;
  readonly challenge: PowChallengeDto;
  readonly nonce: string;
}> {
  const ip = opts.ip ?? "198.51.100.10";
  const chRes = await reqJson(env, "/api/pass/challenge", { ip });
  expect(chRes.status).toBe(200);
  const { challenge } = (await chRes.json()) as { challenge: PowChallengeDto };
  const nonce = await solvePowChallengeForClient(challenge);
  const res = await reqJson(env, "/api/pass/trial", {
    method: "POST",
    ip,
    ...(opts.cookie ? { cookie: opts.cookie } : {}),
    body: { deviceId, pow: { ...challenge, nonce } }
  });
  return { res, challenge, nonce };
}

async function loginOwnerAdmin(env: WorkerEnv): Promise<string> {
  const totpCode = await computeTotpCode(TEST_TOTP_BASE32, Math.floor(Date.now() / 30_000));
  const res = await reqJson(env, "/api/admin/login", {
    method: "POST",
    body: { email: TEST_OWNER_EMAIL, password: "StrongLastPass!2026", totpCode }
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { adminToken: string }).adminToken;
}

async function seedPaidOrSponsoredPass(
  env: WorkerEnv,
  passType: PassType,
  deviceId: string,
  sponsoredGroupId?: string
): Promise<{ readonly pass: PassDto; readonly crewToken: string }> {
  const anchor = await mintDevAnchorCookie(TEST_JWT_SECRET, env.APP_ENV);
  const adminStub = env.GLOBAL_ADMIN.get(env.GLOBAL_ADMIN.idFromName("global:admin"));
  const seedRes = await adminStub.fetch("https://internal/passes/seed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      passType,
      deviceId,
      anchorHash: anchor.anchorHash,
      expiresAt: Date.now() + 365 * 86_400_000,
      sponsoredGroupId: sponsoredGroupId ?? null
    })
  });
  const { pass } = (await seedRes.json()) as { pass: PassDto };
  const spaceType = passType === "SPONSORED" ? "SPONSORED" : "PERSONAL";
  const spaceId =
    passType === "SPONSORED" && sponsoredGroupId ? sponsoredGroupId : `personal:${pass.passId}`;
  const crewToken = await mintDecoupledPassSessionToken({
    pass,
    deviceId,
    spaceId,
    spaceType,
    spaceVer: 1,
    jwtSecret: TEST_JWT_SECRET,
    appEnv: env.APP_ENV
  });
  return { pass, crewToken };
}

describe("Queue #21A — Decoupled Passes & Sharded CrewSpaceDO, 5-Layer Trial Shield & Paid-First Guard", () => {
  let edgeCache: MockEdgeCacheHandle;

  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
    clearApiSettingsCacheForTests();
    clearFlightRouteCachesForTests();
    clearPowIsolateCacheForTests();
    edgeCache = installMockCloudflareEdgeCache();
  });

  afterEach(() => {
    edgeCache.restore();
    vi.restoreAllMocks();
  });

  it("enforces 90D default trial, Web Crypto micro-PoW + replay block, Path=/api dl_dev_anchor repeat-trial block on BOTH /api/pass/trial and unauthenticated /api/spaces/join, and silent ITP rehydration", async () => {
    const { env } = await createStatefulWorkerEnv({ appEnv: "staging" });
    const startedAt = Date.now();

    const first = await mintSolvedTrial(env, "dev_ipad_001");
    expect(first.res.status).toBe(200);
    const setCookieHeader = first.res.headers.get("Set-Cookie") ?? "";
    for (const part of [
      "dl_dev_anchor=dla_",
      "HttpOnly",
      "Secure",
      "SameSite=Lax",
      "Path=/api;",
      "Max-Age=34560000"
    ]) {
      expect(setCookieHeader).toContain(part);
    }

    const firstJson = (await first.res.json()) as {
      crewToken: string;
      pass: { passId: string; passType: string; expiresAt: number; activeSpaceId: string };
    };
    expect(firstJson.pass.passType).toBe("AUTO_TRIAL");
    expect(firstJson.pass.activeSpaceId).toBe(`personal:${firstJson.pass.passId}`);
    expect(Math.abs(firstJson.pass.expiresAt - (startedAt + 90 * 86_400_000))).toBeLessThan(15_000);

    // Single-use PoW challenge replay rejected in-isolate AND cross-isolate (SQLite pow_nonces)
    const replaySame = await reqJson(env, "/api/pass/trial", {
      method: "POST",
      ip: "198.51.100.11",
      body: { deviceId: "dev_other_002", pow: { ...first.challenge, nonce: first.nonce } }
    });
    expect(replaySame.status).toBe(409);
    expect(((await replaySame.json()) as { code: string }).code).toBe("POW_CHALLENGE_REPLAYED");

    clearPowIsolateCacheForTests();
    const replaySql = await reqJson(env, "/api/pass/trial", {
      method: "POST",
      ip: "198.51.100.12",
      body: { deviceId: "dev_other_003", pow: { ...first.challenge, nonce: first.nonce } }
    });
    expect(replaySql.status).toBe(409);
    expect(((await replaySql.json()) as { code: string }).code).toBe("POW_CHALLENGE_REPLAYED");

    // Invalid PoW rejected with 403
    const freshCh = (
      (await (await reqJson(env, "/api/pass/challenge")).json()) as { challenge: PowChallengeDto }
    ).challenge;
    const badPow = await reqJson(env, "/api/pass/trial", {
      method: "POST",
      body: { deviceId: "dev_bad_pow", pow: { ...freshCh, difficulty: 24, nonce: "wrong" } }
    });
    expect(badPow.status).toBe(403);

    // Repeat trial blocked via dl_dev_anchor cookie on BOTH /api/pass/trial AND unauthenticated /api/spaces/join
    const anchorCookie = extractCookiePair(first.res);
    const repeatTrial = await mintSolvedTrial(env, "dev_wiped_idb_999", {
      cookie: anchorCookie,
      ip: "198.51.100.20"
    });
    expect(repeatTrial.res.status).toBe(409);
    expect(((await repeatTrial.res.json()) as { code: string }).code).toBe("TRIAL_ALREADY_CLAIMED");

    const creator = await mintSolvedTrial(env, "dev_creator_100", { ip: "198.51.100.30" });
    const creatorToken = ((await creator.res.json()) as { crewToken: string }).crewToken;
    const spaceCreateRes = await reqJson(env, "/api/spaces/create", {
      method: "POST",
      crewToken: creatorToken,
      body: { name: "HANGAR 4 NIGHTS" }
    });
    const { spaceQrPayload } = (await spaceCreateRes.json()) as { spaceQrPayload: string };

    const joinCh = (
      (await (await reqJson(env, "/api/pass/challenge", { ip: "198.51.100.21" })).json()) as {
        challenge: PowChallengeDto;
      }
    ).challenge;
    const joinNonce = await solvePowChallengeForClient(joinCh);
    const bypassJoinAttempt = await reqJson(env, "/api/spaces/join", {
      method: "POST",
      ip: "198.51.100.21",
      cookie: anchorCookie,
      body: {
        qrPayload: spaceQrPayload,
        deviceId: "dev_bypass_attempt_777",
        pow: { ...joinCh, nonce: joinNonce }
      }
    });
    expect(bypassJoinAttempt.status).toBe(409);
    expect(((await bypassJoinAttempt.json()) as { code: string }).code).toBe(
      "TRIAL_ALREADY_CLAIMED"
    );

    // Silent Safari 7-day ITP wipe restoration via /api/pass/rehydrate
    const rehydrateRes = await reqJson(env, "/api/pass/rehydrate", {
      method: "POST",
      cookie: anchorCookie,
      body: { deviceId: "dev_post_itp_fresh_id" }
    });
    expect(rehydrateRes.status).toBe(200);
    const rehydrated = (await rehydrateRes.json()) as {
      crewToken: string;
      pass: { passId: string };
    };
    expect(rehydrated.pass.passId).toBe(firstJson.pass.passId);
    expect((await verifyDownLockToken(rehydrated.crewToken, TEST_JWT_SECRET))?.deviceId).toBe(
      "dev_post_itp_fresh_id"
    );
  }, 45_000);

  it("proves 0 GlobalAdminDO writes on authenticated BYOP create/join/rotate/leave, enforces creator-only 7d/0d QR rotation & 30D velocity cap, and mints 0 orphan passes on capped unauthenticated joins", async () => {
    const { env, stats } = await createStatefulWorkerEnv({ appEnv: "staging" });
    const adminToken = await loginOwnerAdmin(env);

    await reqJson(env, "/api/admin/trial-settings", {
      method: "POST",
      adminToken,
      body: { spaceJoinVelocityCap30d: 2 }
    });

    const p1 = (await (
      await mintSolvedTrial(env, "dev_p1", { ip: "198.51.100.41" })
    ).res.json()) as {
      crewToken: string;
      pass: { passId: string };
    };
    const p2 = (await (
      await mintSolvedTrial(env, "dev_p2", { ip: "198.51.100.42" })
    ).res.json()) as {
      crewToken: string;
      pass: { passId: string };
    };
    const p3 = (await (
      await mintSolvedTrial(env, "dev_p3", { ip: "198.51.100.43" })
    ).res.json()) as {
      crewToken: string;
      pass: { passId: string };
    };

    await reqJson(env, "/api/admin/trial-settings", { adminToken });
    const writesBeforeByop = stats.adminDoWrites;

    // 1. Create BYOP space
    const createRes = await reqJson(env, "/api/spaces/create", {
      method: "POST",
      crewToken: p1.crewToken,
      body: { name: "DAL LINE CREW" }
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { crewToken: string; spaceQrPayload: string };
    expect(created.spaceQrPayload.startsWith("DLSPACE1:")).toBe(true);

    // 2. Authenticated join by p2
    const join2Res = await reqJson(env, "/api/spaces/join", {
      method: "POST",
      crewToken: p2.crewToken,
      body: { qrPayload: created.spaceQrPayload }
    });
    expect(join2Res.status).toBe(200);
    const joined2 = (await join2Res.json()) as { crewToken: string };
    expect(
      (await reqJson(env, "/api/room/status?station=KDAL", { crewToken: joined2.crewToken })).status
    ).toBe(200);

    // 3. Non-creator p2 rejected on rotate (403 SPACE_CREATOR_REQUIRED)
    const nonCreatorRot = await reqJson(env, "/api/spaces/rotate", {
      method: "POST",
      crewToken: joined2.crewToken,
      body: { graceDays: 7 }
    });
    expect(nonCreatorRot.status).toBe(403);
    expect(((await nonCreatorRot.json()) as { code: string }).code).toBe("SPACE_CREATOR_REQUIRED");

    // 4. Creator rotates with 7-day grace -> p2 v1 continues working with isGrace: true
    const graceRot = (await (
      await reqJson(env, "/api/spaces/rotate", {
        method: "POST",
        crewToken: created.crewToken,
        body: { graceDays: 7 }
      })
    ).json()) as { crewToken: string };
    const p2Grace = await reqJson(env, "/api/room/status?station=KDAL", {
      crewToken: joined2.crewToken
    });
    expect(p2Grace.status).toBe(200);
    expect(((await p2Grace.json()) as { isGrace: boolean }).isGrace).toBe(true);

    // 5. Creator rotates with 0-day immediate kill -> p2 v1 rejected with 403 SPACE_QR_ROTATED
    const killRot = (await (
      await reqJson(env, "/api/spaces/rotate", {
        method: "POST",
        crewToken: graceRot.crewToken,
        body: { graceDays: 0 }
      })
    ).json()) as { spaceQrPayload: string };
    const p2Killed = await reqJson(env, "/api/room/status?station=KDAL", {
      crewToken: joined2.crewToken
    });
    expect(p2Killed.status).toBe(403);
    expect(((await p2Killed.json()) as { code: string }).code).toBe("SPACE_QR_ROTATED");

    // 6. p2 leaves -> returns to personal:<passId>
    const leaveRes = await reqJson(env, "/api/spaces/leave", {
      method: "POST",
      crewToken: joined2.crewToken
    });
    expect(leaveRes.status).toBe(200);
    expect(((await leaveRes.json()) as { activeSpaceId: string }).activeSpaceId).toBe(
      `personal:${p2.pass.passId}`
    );

    // 7. 3rd distinct pass p3 hits rolling 30D velocity cap (429 SPACE_VELOCITY_CAP_REACHED)
    const join3 = await reqJson(env, "/api/spaces/join", {
      method: "POST",
      crewToken: p3.crewToken,
      body: { qrPayload: killRot.spaceQrPayload }
    });
    expect(join3.status).toBe(429);
    expect(((await join3.json()) as { code: string }).code).toBe("SPACE_VELOCITY_CAP_REACHED");

    // STRICT ZERO-WRITE ASSERTION on GlobalAdminDO
    expect(stats.adminDoWrites - writesBeforeByop).toBe(0);

    // 8. Unauthenticated join against velocity-capped space preflights CrewSpaceDO FIRST and mints 0 orphan passes
    const countsBefore = (
      (await (await reqJson(env, "/api/admin/trial-settings", { adminToken })).json()) as {
        passCounts: { AUTO_TRIAL: number };
      }
    ).passCounts.AUTO_TRIAL;

    const ch = (
      (await (await reqJson(env, "/api/pass/challenge", { ip: "198.51.100.49" })).json()) as {
        challenge: PowChallengeDto;
      }
    ).challenge;
    const nonce = await solvePowChallengeForClient(ch);
    const unauthCapped = await reqJson(env, "/api/spaces/join", {
      method: "POST",
      ip: "198.51.100.49",
      body: {
        qrPayload: killRot.spaceQrPayload,
        deviceId: "dev_unauth_capped",
        pow: { ...ch, nonce }
      }
    });
    expect(unauthCapped.status).toBe(429);

    const countsAfter = (
      (await (await reqJson(env, "/api/admin/trial-settings", { adminToken })).json()) as {
        passCounts: { AUTO_TRIAL: number };
      }
    ).passCounts.AUTO_TRIAL;
    expect(countsAfter).toBe(countsBefore);
  }, 45_000);

  it("enforces DLPASS1: single-use 2-device cap, Math.min(expiresAtA, expiresAtB) Trial+Trial merge clamp, and ~30s 2nd-device active_space_id propagation on /api/pass/refresh", async () => {
    const { env } = await createStatefulWorkerEnv({ appEnv: "staging" });
    const adminToken = await loginOwnerAdmin(env);

    const trialA = (await (
      await mintSolvedTrial(env, "dev_ipad_A", { ip: "198.51.100.61" })
    ).res.json()) as {
      crewToken: string;
      pass: { passId: string; expiresAt: number };
    };
    await reqJson(env, "/api/admin/trial-settings", {
      method: "POST",
      adminToken,
      body: { durationDays: 14 }
    });

    const trialBRes = await mintSolvedTrial(env, "dev_iphone_B", { ip: "198.51.100.62" });
    const cookieB = extractCookiePair(trialBRes.res);
    const trialB = (await trialBRes.res.json()) as {
      crewToken: string;
      pass: { passId: string; expiresAt: number };
    };
    expect(trialB.pass.expiresAt).toBeLessThan(trialA.pass.expiresAt - 60 * 86_400_000);

    const issueRes = await reqJson(env, "/api/pass/link-device", {
      method: "POST",
      crewToken: trialA.crewToken,
      body: { mode: "issue" }
    });
    expect(issueRes.status).toBe(200);
    const { linkQrPayload } = (await issueRes.json()) as { linkQrPayload: string };
    expect(linkQrPayload.startsWith("DLPASS1:")).toBe(true);

    const redeemRes = await reqJson(env, "/api/pass/link-device", {
      method: "POST",
      crewToken: trialB.crewToken,
      cookie: cookieB,
      body: { mode: "redeem", linkQrPayload, deviceId: "dev_iphone_B" }
    });
    expect(redeemRes.status).toBe(200);
    const redeemed = (await redeemRes.json()) as {
      crewToken: string;
      clampedTrialMerge: boolean;
      pass: { passId: string; expiresAt: number };
    };
    expect(redeemed.clampedTrialMerge).toBe(true);
    expect(redeemed.pass.passId).toBe(trialA.pass.passId);
    expect(redeemed.pass.expiresAt).toBe(trialB.pass.expiresAt);

    // Single-use replay rejected with 409; 3rd device slot rejected with 403 PASS_DEVICE_CAP_REACHED
    const replayLink = await reqJson(env, "/api/pass/link-device", {
      method: "POST",
      body: { mode: "redeem", linkQrPayload, deviceId: "dev_third_C" }
    });
    expect(replayLink.status).toBe(409);

    const thirdIssue = await reqJson(env, "/api/pass/link-device", {
      method: "POST",
      crewToken: trialA.crewToken,
      body: { mode: "issue" }
    });
    expect(thirdIssue.status).toBe(403);
    expect(((await thirdIssue.json()) as { code: string }).code).toBe("PASS_DEVICE_CAP_REACHED");

    // Device A creates BYOP space -> Device B refreshes and propagates activeSpaceId; Device A leaves -> Device B returns to personal:<passId>
    const createdSpace = (await (
      await reqJson(env, "/api/spaces/create", {
        method: "POST",
        crewToken: trialA.crewToken,
        body: { name: "AOG TEAM" }
      })
    ).json()) as { crewToken: string; space: { spaceId: string } };

    const refreshB1 = (await (
      await reqJson(env, "/api/pass/refresh", { method: "POST", crewToken: redeemed.crewToken })
    ).json()) as {
      crewToken: string;
      changed: boolean;
      pass: { activeSpaceId: string; spaceType: string };
    };
    expect(refreshB1.changed).toBe(true);
    expect(refreshB1.pass.activeSpaceId).toBe(createdSpace.space.spaceId);
    expect(refreshB1.pass.spaceType).toBe("BYOP");

    await reqJson(env, "/api/spaces/leave", { method: "POST", crewToken: createdSpace.crewToken });
    const refreshB2 = (await (
      await reqJson(env, "/api/pass/refresh", { method: "POST", crewToken: refreshB1.crewToken })
    ).json()) as { changed: boolean; pass: { activeSpaceId: string; spaceType: string } };
    expect(refreshB2.changed).toBe(true);
    expect(refreshB2.pass.activeSpaceId).toBe(`personal:${trialA.pass.passId}`);
    expect(refreshB2.pass.spaceType).toBe("PERSONAL");
  }, 45_000);

  it("degrades AUTO_TRIAL /api/flight to 402 TRIAL_FLIGHT_QUOTA_DEGRADED above Paid-First threshold while INDIVIDUAL, SPONSORED & Queue #8 crew_groups stay live", async () => {
    const { env } = await createStatefulWorkerEnv({
      appEnv: "staging",
      aeroDataBoxApiKey: "adb_live_unit_test_secret_key",
      crewInviteCode: "DL-4829K-9921X"
    });
    const adminToken = await loginOwnerAdmin(env);

    let upstreamCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const u =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (u.includes("aerodatabox")) {
        upstreamCalls += 1;
        return new Response(
          JSON.stringify({
            arrivals: [
              {
                number: "WN 1422",
                status: "EnRoute",
                departure: { airport: { icao: "KHOU" } },
                arrival: {
                  airport: { icao: "KDAL" },
                  gate: "14",
                  revisedTime: { utc: "2026-12-17T08:45:00Z" }
                },
                aircraft: { reg: "N8918Q", model: "Boeing 737-800" }
              }
            ],
            departures: []
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not mocked", { status: 500 });
    });

    await reqJson(env, "/api/admin/api-settings", {
      method: "PUT",
      adminToken,
      body: { monthlyUnitCap: 100 }
    });
    await reqJson(env, "/api/admin/trial-settings", {
      method: "POST",
      adminToken,
      body: { paidFirstThresholdPct: 80 }
    });

    const adminStub = env.GLOBAL_ADMIN.get(env.GLOBAL_ADMIN.idFromName("global:admin"));
    await adminStub.fetch("https://internal/api-usage/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ units: 80, kind: "board", groupId: "DEFAULT" })
    });

    const trialRes = await mintSolvedTrial(env, "dev_trial_flight", { ip: "198.51.100.71" });
    const trialCookie = extractCookiePair(trialRes.res);
    const trialToken = ((await trialRes.res.json()) as { crewToken: string }).crewToken;

    const defaultGroup = (
      (await (await reqJson(env, "/api/admin/crew-groups", { adminToken })).json()) as {
        groups: Array<{ groupId: string; backupCode: string }>;
      }
    ).groups[0]!;

    const individual = await seedPaidOrSponsoredPass(env, "INDIVIDUAL", "dev_paid_indiv");
    const sponsored = await seedPaidOrSponsoredPass(
      env,
      "SPONSORED",
      "dev_paid_spon",
      defaultGroup.groupId
    );
    const q8UnlockRes = await reqJson(env, "/api/crew/unlock", {
      method: "POST",
      body: { inviteCode: defaultGroup.backupCode, deviceId: "dev_q8_legacy" }
    });
    expect(q8UnlockRes.status).toBe(200);
    const q8Token = ((await q8UnlockRes.json()) as { crewToken: string }).crewToken;

    // 1. AUTO_TRIAL degraded with 402 TRIAL_FLIGHT_QUOTA_DEGRADED and 0 upstream calls
    const trialFlightRes = await reqJson(env, "/api/flight?tail=N8918Q&station=KDAL", {
      crewToken: trialToken,
      cookie: trialCookie
    });
    expect(trialFlightRes.status).toBe(402);
    expect(upstreamCalls).toBe(0);
    expect(((await trialFlightRes.json()) as { code: string }).code).toBe(
      "TRIAL_FLIGHT_QUOTA_DEGRADED"
    );

    // 2. INDIVIDUAL, SPONSORED, and Queue #8 stay 100% live (200 OK)
    for (const liveToken of [individual.crewToken, sponsored.crewToken, q8Token]) {
      const liveRes = await reqJson(env, "/api/flight?tail=N8918Q&station=KDAL", {
        crewToken: liveToken
      });
      expect(liveRes.status).toBe(200);
      expect(((await liveRes.json()) as { flight: string }).flight).toBe("WN1422");
    }
    expect(upstreamCalls).toBe(1);
    expect(
      (
        await reqJson(env, "/api/crew/checkin", {
          method: "POST",
          crewToken: q8Token,
          body: { deviceId: "dev_q8_legacy" }
        })
      ).status
    ).toBe(200);
  }, 45_000);

  it("enforces PAUSED trials (durationDays: 0), non-PII passCounts, negative 400/401/403/429 paths, and leaks 0 secrets/cookies/PII in worker_error logs", async () => {
    const errorLogs: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errorLogs.push(args.map(String).join(" "));
    });

    const { env } = await createStatefulWorkerEnv({
      appEnv: "staging",
      aeroDataBoxApiKey: "adb_live_unit_test_secret_key",
      crewInviteCode: "DL-4829K-9921X"
    });
    const adminToken = await loginOwnerAdmin(env);
    const defaultGroup = (
      (await (await reqJson(env, "/api/admin/crew-groups", { adminToken })).json()) as {
        groups: Array<{ groupId: string; backupCode: string }>;
      }
    ).groups[0]!;

    const trialRes = await mintSolvedTrial(env, "dev_trial_pause_audit", { ip: "198.51.100.71" });
    const trialCookie = extractCookiePair(trialRes.res);
    const trialToken = ((await trialRes.res.json()) as { crewToken: string }).crewToken;
    await seedPaidOrSponsoredPass(env, "INDIVIDUAL", "dev_paid_indiv");
    await seedPaidOrSponsoredPass(env, "SPONSORED", "dev_paid_spon", defaultGroup.groupId);

    // Pause trials (durationDays: 0) via Owner /api/admin/trial-settings + verify non-PII passCounts
    const pauseRes = await reqJson(env, "/api/admin/trial-settings", {
      method: "POST",
      adminToken,
      body: { durationDays: 0 }
    });
    expect(pauseRes.status).toBe(200);
    expect(((await pauseRes.json()) as { passCounts: Record<string, number> }).passCounts).toEqual({
      AUTO_TRIAL: 1,
      INDIVIDUAL: 1,
      SPONSORED: 1
    });

    const pausedMint = await mintSolvedTrial(env, "dev_while_paused", { ip: "198.51.100.79" });
    expect(pausedMint.res.status).toBe(503);
    expect(((await pausedMint.res.json()) as { code: string }).code).toBe("TRIALS_PAUSED");

    // Negative 400 / 401 / 403 / 429 security checks & Zero-PII structured log verification
    expect(
      (
        await reqJson(env, "/api/pass/trial", {
          method: "POST",
          origin: "https://evil.pages.dev",
          cookie: trialCookie,
          body: { mechanic: "KOWALSKI" }
        })
      ).status
    ).toBe(403);
    expect(
      (
        await reqJson(env, `/api/spaces/create?token=${encodeURIComponent(trialToken)}`, {
          method: "POST",
          body: { name: "LEAK" }
        })
      ).status
    ).toBe(401);
    expect(
      (
        await reqJson(env, "/api/admin/trial-settings", {
          method: "POST",
          adminToken,
          body: { durationDays: 45 }
        })
      ).status
    ).toBe(400);
    expect(
      (await reqJson(env, "/api/admin/trial-settings", { crewToken: trialToken })).status
    ).toBe(401);

    let hit429 = false;
    for (let i = 0; i < 25; i++) {
      const r = await reqJson(env, "/api/pass/rehydrate", {
        method: "POST",
        ip: "198.51.100.99",
        cookie: trialCookie,
        body: { deviceId: "dev_flood" }
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    expect(errorLogs.length).toBeGreaterThan(0);
    const combinedLogs = errorLogs.join("\n");
    for (const secretOrPii of [
      "dla_",
      trialCookie,
      trialToken,
      adminToken,
      "DLPASS1:",
      "DLSPACE1:",
      "adb_live_unit_test_secret_key",
      "KOWALSKI",
      "N8918Q",
      "198.51.100"
    ]) {
      expect(combinedLogs).not.toContain(secretOrPii);
    }
  }, 45_000);
});
