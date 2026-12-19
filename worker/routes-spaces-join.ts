import { z } from "zod";
import {
  checkEdgeRateLimit,
  primeCachedPassInspection,
  resolvePassActiveSpaceBinding,
  verifyPassBearerRequest
} from "./auth";
import type { PassDto } from "./do-passes";
import { getCachedTrialSettings } from "./flight-settings-cache";
import {
  PowSolutionSchema,
  extractAndVerifyDevAnchor,
  markPowChallengeUsedInIsolate,
  mintDevAnchorCookie,
  unpackSpaceInviteQrPayload,
  verifyPowSolutionStateless
} from "./pass-pow";
import { checkHangarSafeTrialMintRateLimit, mintDecoupledPassSessionToken } from "./routes-passes";
import {
  errorJson,
  getAdminDoStub,
  getCrewSpaceStub,
  jsonResponse,
  type CrewSpaceType,
  type WorkerEnv
} from "./types";

const JoinSpaceBodySchema = z.object({
  qrPayload: z.string().trim().min(12).max(2048),
  deviceId: z.string().trim().min(3).max(64).optional(),
  pow: PowSolutionSchema.optional()
});

export async function bindPassPersonalSpacePointer(
  env: WorkerEnv,
  passId: string,
  activeSpaceId: string,
  spaceType: CrewSpaceType,
  spaceVer: number,
  nowMs: number
): Promise<boolean> {
  const personalStub = getCrewSpaceStub(env, `space:personal:${passId}`);
  if (!personalStub) return false;
  const res = await personalStub.fetch("https://internal/bind-active-space", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passId, activeSpaceId, spaceType, spaceVer, nowMs })
  });
  return res.ok;
}

export async function handleJoinCrewSpaceRoute(params: {
  readonly request: Request;
  readonly url: URL;
  readonly env: WorkerEnv;
  readonly jwtSecret: string;
  readonly ip: string;
  readonly now: number;
}): Promise<Response> {
  const { request, url, env, jwtSecret, ip, now } = params;
  const parsed = JoinSpaceBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return errorJson("INVALID SPACE JOIN PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
  }

  const unpacked = await unpackSpaceInviteQrPayload(parsed.data.qrPayload);
  if (!unpacked.ok) {
    return errorJson("INVALID DLSPACE1 INVITE QR", "SPACE_QR_INVALID", 400, request, env.APP_ENV);
  }

  const hasBearerHeader = Boolean(request.headers.get("X-DownLock-Crew-Token")?.trim());
  const trialSettings = await getCachedTrialSettings(env, now);
  const spaceStub = getCrewSpaceStub(env, `space:${unpacked.spaceId}`)!;

  if (hasBearerHeader) {
    const auth = await verifyPassBearerRequest(request, url, env, now);
    if (!auth.ok) {
      return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
    }
    if (!checkEdgeRateLimit(`spaces-join:${auth.pass.passId}`, 15, 60_000, now)) {
      return errorJson("SPACE JOIN RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }

    const prevBinding = await resolvePassActiveSpaceBinding(env, auth.pass);
    const joinRes = await spaceStub.fetch("https://internal/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        passId: auth.pass.passId,
        inviteHash: unpacked.inviteHash,
        velocityCap30d: trialSettings.spaceJoinVelocityCap30d,
        nowMs: now
      })
    });
    const joinJson = (await joinRes.json()) as {
      ok?: boolean;
      name?: string;
      spaceVer?: number;
      isGrace?: boolean;
      graceExpiresAt?: number | null;
      code?: string;
      error?: string;
    };
    if (!joinRes.ok || !joinJson.ok) {
      return errorJson(
        joinJson.error ?? "UNABLE TO JOIN CREW SPACE",
        joinJson.code ?? "SPACE_JOIN_DENIED",
        joinRes.status,
        request,
        env.APP_ENV
      );
    }

    if (prevBinding.spaceType === "BYOP" && prevBinding.activeSpaceId !== unpacked.spaceId) {
      const oldStub = getCrewSpaceStub(env, `space:${prevBinding.activeSpaceId}`);
      await oldStub
        ?.fetch("https://internal/leave", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ passId: auth.pass.passId })
        })
        .catch(() => {});
    }

    const issuedSpaceVer = Math.max(1, Number(joinJson.spaceVer) || 1);
    await bindPassPersonalSpacePointer(
      env,
      auth.pass.passId,
      unpacked.spaceId,
      "BYOP",
      issuedSpaceVer,
      now
    );

    const crewToken = await mintDecoupledPassSessionToken({
      pass: auth.pass,
      deviceId: auth.deviceId,
      spaceId: unpacked.spaceId,
      spaceType: "BYOP",
      spaceVer: issuedSpaceVer,
      jwtSecret,
      appEnv: env.APP_ENV,
      nowMs: now
    });

    return jsonResponse(
      {
        ok: true,
        autoMintedTrial: false,
        crewToken,
        space: {
          spaceId: unpacked.spaceId,
          spaceType: "BYOP",
          name: joinJson.name ?? "CREW SPACE",
          spaceVer: issuedSpaceVer,
          isGrace: Boolean(joinJson.isGrace),
          graceExpiresAt: joinJson.graceExpiresAt ?? null
        }
      },
      200,
      request,
      env.APP_ENV
    );
  }

  // Unauthenticated join -> requires deviceId + valid PoW + unclaimed dl_dev_anchor (Path=/api)
  const cleanDeviceId = (parsed.data.deviceId ?? "").trim().slice(0, 48);
  if (cleanDeviceId.length < 3 || !parsed.data.pow) {
    return errorJson(
      "PASS TOKEN OR PROOF-OF-WORK CHALLENGE REQUIRED TO JOIN SPACE",
      "POW_REQUIRED",
      401,
      request,
      env.APP_ENV
    );
  }

  const rateCheck = checkHangarSafeTrialMintRateLimit(ip, cleanDeviceId, now);
  if (!rateCheck.ok) {
    return errorJson(rateCheck.error, rateCheck.code, 429, request, env.APP_ENV);
  }

  const existingAnchor = await extractAndVerifyDevAnchor(request, jwtSecret, env.APP_ENV);
  const adminStub = getAdminDoStub(env);
  if (existingAnchor.ok) {
    const anchorCheckRes = await adminStub.fetch(
      `https://internal/passes/check-anchor?anchorHash=${encodeURIComponent(existingAnchor.anchorHash)}`
    );
    const anchorCheckJson = (await anchorCheckRes.json().catch(() => ({}))) as {
      claimed?: boolean;
    };
    if (anchorCheckJson.claimed) {
      return errorJson(
        "FREE TRIAL ALREADY USED ON THIS DEVICE",
        "TRIAL_ALREADY_CLAIMED",
        409,
        request,
        env.APP_ENV
      );
    }
  }

  const powCheck = await verifyPowSolutionStateless(parsed.data.pow, jwtSecret, env.APP_ENV, now);
  if (!powCheck.ok) {
    return errorJson(powCheck.error, powCheck.code, powCheck.status, request, env.APP_ENV);
  }

  if (trialSettings.durationDays === 0) {
    return errorJson(
      "FREE TRIAL ENROLLMENT TEMPORARILY PAUSED",
      "TRIALS_PAUSED",
      503,
      request,
      env.APP_ENV
    );
  }

  const preflightRes = await spaceStub.fetch("https://internal/preflight-join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      inviteHash: unpacked.inviteHash,
      velocityCap30d: trialSettings.spaceJoinVelocityCap30d,
      nowMs: now
    })
  });
  const preflightJson = (await preflightRes.json()) as {
    ok?: boolean;
    code?: string;
    error?: string;
  };
  if (!preflightRes.ok || !preflightJson.ok) {
    return errorJson(
      preflightJson.error ?? "UNABLE TO JOIN CREW SPACE",
      preflightJson.code ?? "SPACE_JOIN_DENIED",
      preflightRes.status,
      request,
      env.APP_ENV
    );
  }

  const anchor = existingAnchor.ok
    ? existingAnchor
    : await mintDevAnchorCookie(jwtSecret, env.APP_ENV, now);

  const mintRes = await adminStub.fetch("https://internal/passes/mint-trial", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      challengeId: parsed.data.pow.challengeId,
      challengeExpiresAt: parsed.data.pow.expiresAt,
      deviceId: cleanDeviceId,
      anchorHash: anchor.anchorHash,
      initialSpaceId: unpacked.spaceId,
      nowMs: now
    })
  });
  const mintJson = (await mintRes.json()) as
    | { readonly ok: true; readonly pass: PassDto }
    | { readonly ok: false; readonly code?: string; readonly error?: string };
  if (!mintRes.ok || !mintJson.ok) {
    const fail = mintJson as { code?: string; error?: string };
    return errorJson(
      fail.error ?? "TRIAL ENROLLMENT REJECTED",
      fail.code ?? "TRIAL_REJECTED",
      mintRes.status,
      request,
      env.APP_ENV
    );
  }

  markPowChallengeUsedInIsolate(parsed.data.pow.challengeId, parsed.data.pow.expiresAt, now);
  primeCachedPassInspection(env.APP_ENV, mintJson.pass, cleanDeviceId, now);

  const joinRes = await spaceStub.fetch("https://internal/join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      passId: mintJson.pass.passId,
      inviteHash: unpacked.inviteHash,
      velocityCap30d: trialSettings.spaceJoinVelocityCap30d,
      nowMs: now
    })
  });
  const joinJson = (await joinRes.json()) as {
    ok?: boolean;
    name?: string;
    spaceVer?: number;
    isGrace?: boolean;
    graceExpiresAt?: number | null;
    code?: string;
    error?: string;
  };
  if (!joinRes.ok || !joinJson.ok) {
    return errorJson(
      joinJson.error ?? "UNABLE TO JOIN CREW SPACE",
      joinJson.code ?? "SPACE_JOIN_DENIED",
      joinRes.status,
      request,
      env.APP_ENV
    );
  }

  const issuedSpaceVer = Math.max(1, Number(joinJson.spaceVer) || 1);
  await bindPassPersonalSpacePointer(
    env,
    mintJson.pass.passId,
    unpacked.spaceId,
    "BYOP",
    issuedSpaceVer,
    now
  );

  const crewToken = await mintDecoupledPassSessionToken({
    pass: mintJson.pass,
    deviceId: cleanDeviceId,
    spaceId: unpacked.spaceId,
    spaceType: "BYOP",
    spaceVer: issuedSpaceVer,
    jwtSecret,
    appEnv: env.APP_ENV,
    nowMs: now
  });

  return jsonResponse(
    {
      ok: true,
      autoMintedTrial: true,
      crewToken,
      pass: {
        passId: mintJson.pass.passId,
        passType: mintJson.pass.passType,
        expiresAt: mintJson.pass.expiresAt,
        activeSpaceId: unpacked.spaceId,
        spaceType: "BYOP",
        spaceVer: issuedSpaceVer
      },
      space: {
        spaceId: unpacked.spaceId,
        spaceType: "BYOP",
        name: joinJson.name ?? "CREW SPACE",
        spaceVer: issuedSpaceVer,
        isGrace: Boolean(joinJson.isGrace),
        graceExpiresAt: joinJson.graceExpiresAt ?? null
      }
    },
    200,
    request,
    env.APP_ENV,
    { "Set-Cookie": anchor.setCookie }
  );
}
