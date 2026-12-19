import { z } from "zod";
import {
  checkEdgeRateLimit,
  evaluateSpacePolicyAccess,
  getCachedCrewSpacePolicy,
  invalidatePassInspectionCache,
  primeCachedPassInspection,
  resolvePassActiveSpaceBinding,
  signDownLockToken,
  verifyDownLockToken,
  verifyPassBearerRequest
} from "./auth";
import type { PassDto } from "./do-passes";
import {
  PowSolutionSchema,
  extractAndVerifyDevAnchor,
  issuePowChallenge,
  markPowChallengeUsedInIsolate,
  mintDevAnchorCookie,
  mintPassLinkQrPayload,
  verifyPassLinkQrPayload,
  verifyPowSolutionStateless
} from "./pass-pow";
import {
  errorJson,
  getAdminDoStub,
  getCrewSpaceStub,
  jsonResponse,
  normalizeAppEnv,
  type CrewSpaceType,
  type WorkerEnv
} from "./types";

const CREW_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TRIAL_DEVICE_WINDOW_MS = 15 * 60 * 1000;
const TRIAL_DEVICE_MAX = 3;
const TRIAL_HANGAR_NAT_WINDOW_MS = 10 * 60 * 1000;
const TRIAL_HANGAR_NAT_MAX = 25;

const MintTrialBodySchema = z.object({
  deviceId: z.string().trim().min(3).max(64),
  pow: PowSolutionSchema
});

const RehydratePassBodySchema = z.object({
  deviceId: z.string().trim().min(3).max(64)
});

const LinkDeviceBodySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("issue") }),
  z.object({
    mode: z.literal("redeem"),
    linkQrPayload: z.string().trim().min(12).max(2048),
    deviceId: z.string().trim().min(3).max(64)
  })
]);

export function checkHangarSafeTrialMintRateLimit(
  ip: string,
  deviceId: string,
  nowMs = Date.now()
): { readonly ok: true } | { readonly ok: false; readonly code: string; readonly error: string } {
  if (
    !checkEdgeRateLimit(
      `pass-trial-dev:${ip}:${deviceId}`,
      TRIAL_DEVICE_MAX,
      TRIAL_DEVICE_WINDOW_MS,
      nowMs
    )
  ) {
    return {
      ok: false,
      code: "RATE_LIMITED",
      error: "TOO MANY TRIAL ATTEMPTS ON THIS DEVICE — WAIT 15 MINUTES"
    };
  }
  if (
    !checkEdgeRateLimit(
      `pass-trial-nat:${ip}`,
      TRIAL_HANGAR_NAT_MAX,
      TRIAL_HANGAR_NAT_WINDOW_MS,
      nowMs
    )
  ) {
    return {
      ok: false,
      code: "TRIAL_NAT_BURST_LIMIT",
      error: "STATION NETWORK TRIAL BURST LIMIT REACHED — WAIT A FEW MINUTES"
    };
  }
  return { ok: true };
}

export async function mintDecoupledPassSessionToken(params: {
  readonly pass: PassDto;
  readonly deviceId: string;
  readonly spaceId: string;
  readonly spaceType: CrewSpaceType;
  readonly spaceVer: number;
  readonly jwtSecret: string;
  readonly appEnv?: string;
  readonly nowMs?: number;
}): Promise<string> {
  const now = params.nowMs ?? Date.now();
  const exp = Math.min(now + CREW_SESSION_TTL_MS, params.pass.expiresAt);
  return signDownLockToken(
    {
      role: "crew",
      typ: "crew_session",
      env: normalizeAppEnv(params.appEnv),
      passId: params.pass.passId,
      passVer: params.pass.passVer,
      passType: params.pass.passType,
      deviceId: params.deviceId,
      spaceId: params.spaceId,
      spaceVer: params.spaceVer,
      spaceType: params.spaceType,
      iat: now,
      exp
    },
    params.jwtSecret
  );
}

function formatPublicPassDto(
  pass: PassDto,
  activeSpaceId: string,
  spaceType: CrewSpaceType,
  spaceVer: number
) {
  return {
    passId: pass.passId,
    passType: pass.passType,
    expiresAt: pass.expiresAt,
    activeSpaceId,
    spaceType,
    spaceVer
  };
}

export async function handlePassRoutes(
  request: Request,
  url: URL,
  env: WorkerEnv
): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "");
  const jwtSecret = (env.JWT_SECRET ?? "").trim();
  if (jwtSecret.length < 16) {
    return errorJson(
      "PASS AUTHENTICATION NOT CONFIGURED",
      "AUTH_UNCONFIGURED",
      503,
      request,
      env.APP_ENV
    );
  }
  if (url.searchParams.has("token")) {
    return errorJson(
      "QUERY TOKEN FORBIDDEN — USE HEADER AUTH",
      "CREW_QUERY_TOKEN_FORBIDDEN",
      401,
      request,
      env.APP_ENV
    );
  }

  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const now = Date.now();

  // 1. Issue Stateless HMAC-Signed SHA-256 Micro-PoW Challenge
  if (path === "/api/pass/challenge" && request.method === "GET") {
    if (!checkEdgeRateLimit(`pass-challenge:${ip}`, 30, 60_000, now)) {
      return errorJson("CHALLENGE RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const challenge = await issuePowChallenge(jwtSecret, env.APP_ENV, undefined, now);
    return jsonResponse({ ok: true, challenge }, 200, request, env.APP_ENV);
  }

  // 2. Mint Auto-Trial Pass (5-Layer Shield + 400d dl_dev_anchor Cookie at Path=/api)
  if (path === "/api/pass/trial" && request.method === "POST") {
    const parsed = MintTrialBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return errorJson("INVALID TRIAL REQUEST PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const cleanDeviceId = parsed.data.deviceId.trim().slice(0, 48);

    const rateCheck = checkHangarSafeTrialMintRateLimit(ip, cleanDeviceId, now);
    if (!rateCheck.ok) {
      return errorJson(rateCheck.error, rateCheck.code, 429, request, env.APP_ENV);
    }

    const powCheck = await verifyPowSolutionStateless(parsed.data.pow, jwtSecret, env.APP_ENV, now);
    if (!powCheck.ok) {
      return errorJson(powCheck.error, powCheck.code, powCheck.status, request, env.APP_ENV);
    }

    const existingAnchor = await extractAndVerifyDevAnchor(request, jwtSecret, env.APP_ENV);
    const anchor = existingAnchor.ok
      ? existingAnchor
      : await mintDevAnchorCookie(jwtSecret, env.APP_ENV, now);

    const adminStub = getAdminDoStub(env);
    const doRes = await adminStub.fetch("https://internal/passes/mint-trial", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: parsed.data.pow.challengeId,
        challengeExpiresAt: parsed.data.pow.expiresAt,
        deviceId: cleanDeviceId,
        anchorHash: anchor.anchorHash,
        nowMs: now
      })
    });
    const doJson = (await doRes.json()) as
      | { readonly ok: true; readonly pass: PassDto }
      | { readonly ok: false; readonly code?: string; readonly error?: string };
    if (!doRes.ok || !doJson.ok) {
      const fail = doJson as { code?: string; error?: string };
      return errorJson(
        fail.error ?? "TRIAL ENROLLMENT REJECTED",
        fail.code ?? "TRIAL_REJECTED",
        doRes.status,
        request,
        env.APP_ENV
      );
    }

    markPowChallengeUsedInIsolate(parsed.data.pow.challengeId, parsed.data.pow.expiresAt, now);
    primeCachedPassInspection(env.APP_ENV, doJson.pass, cleanDeviceId, now);

    const personalSpaceId = `personal:${doJson.pass.passId}`;
    const crewToken = await mintDecoupledPassSessionToken({
      pass: doJson.pass,
      deviceId: cleanDeviceId,
      spaceId: personalSpaceId,
      spaceType: "PERSONAL",
      spaceVer: 1,
      jwtSecret,
      appEnv: env.APP_ENV,
      nowMs: now
    });

    return jsonResponse(
      {
        ok: true,
        crewToken,
        pass: formatPublicPassDto(doJson.pass, personalSpaceId, "PERSONAL", 1)
      },
      200,
      request,
      env.APP_ENV,
      { "Set-Cookie": anchor.setCookie }
    );
  }

  // 3. Silent Safari 7-Day ITP Wipe Rehydration via dl_dev_anchor Cookie
  if (path === "/api/pass/rehydrate" && request.method === "POST") {
    if (!checkEdgeRateLimit(`pass-rehydrate:${ip}`, 20, 60_000, now)) {
      return errorJson("REHYDRATE RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const parsed = RehydratePassBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return errorJson("INVALID REHYDRATE PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const anchor = await extractAndVerifyDevAnchor(request, jwtSecret, env.APP_ENV);
    if (!anchor.ok) {
      return errorJson(
        "VALID DEVICE ANCHOR COOKIE REQUIRED",
        "PASS_ANCHOR_MISSING",
        401,
        request,
        env.APP_ENV
      );
    }

    const cleanDeviceId = parsed.data.deviceId.trim().slice(0, 48);
    const adminStub = getAdminDoStub(env);
    const doRes = await adminStub.fetch("https://internal/passes/rehydrate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ anchorHash: anchor.anchorHash, deviceId: cleanDeviceId, nowMs: now })
    });
    const doJson = (await doRes.json()) as
      | { readonly ok: true; readonly pass: PassDto }
      | { readonly ok: false; readonly code?: string; readonly error?: string };
    if (!doRes.ok || !doJson.ok) {
      const fail = doJson as { code?: string; error?: string };
      return errorJson(
        fail.error ?? "PASS REHYDRATION FAILED",
        fail.code ?? "PASS_NOT_FOUND",
        doRes.status,
        request,
        env.APP_ENV
      );
    }

    invalidatePassInspectionCache(doJson.pass.passId);
    primeCachedPassInspection(env.APP_ENV, doJson.pass, cleanDeviceId, now);

    const binding = await resolvePassActiveSpaceBinding(env, doJson.pass);
    const crewToken = await mintDecoupledPassSessionToken({
      pass: doJson.pass,
      deviceId: cleanDeviceId,
      spaceId: binding.activeSpaceId,
      spaceType: binding.spaceType,
      spaceVer: binding.spaceVer,
      jwtSecret,
      appEnv: env.APP_ENV,
      nowMs: now
    });

    return jsonResponse(
      {
        ok: true,
        crewToken,
        pass: formatPublicPassDto(
          doJson.pass,
          binding.activeSpaceId,
          binding.spaceType,
          binding.spaceVer
        )
      },
      200,
      request,
      env.APP_ENV,
      { "Set-Cookie": anchor.setCookie }
    );
  }

  // 4. 10-Min Single-Use DLPASS1: Device Link Issue & Redeem (2-Device Cap + min(expiresAt) Clamp)
  if (path === "/api/pass/link-device" && request.method === "POST") {
    if (!checkEdgeRateLimit(`pass-link:${ip}`, 20, 60_000, now)) {
      return errorJson(
        "DEVICE LINK RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const parsed = LinkDeviceBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return errorJson("INVALID DEVICE LINK PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }

    if (parsed.data.mode === "issue") {
      const auth = await verifyPassBearerRequest(request, url, env, now);
      if (!auth.ok) {
        return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
      }
      const mintedLink = await mintPassLinkQrPayload(auth.pass.passId, jwtSecret, env.APP_ENV, now);
      const adminStub = getAdminDoStub(env);
      const doRes = await adminStub.fetch("https://internal/passes/link-issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          passId: auth.pass.passId,
          deviceId: auth.deviceId,
          tokenHash: mintedLink.tokenHash,
          expiresAt: mintedLink.expiresAt,
          nowMs: now
        })
      });
      const doJson = (await doRes.json()) as { ok?: boolean; code?: string; error?: string };
      if (!doRes.ok || !doJson.ok) {
        return errorJson(
          doJson.error ?? "UNABLE TO ISSUE DEVICE LINK QR",
          doJson.code ?? "PASS_DEVICE_CAP_REACHED",
          doRes.status,
          request,
          env.APP_ENV
        );
      }
      return jsonResponse(
        { ok: true, linkQrPayload: mintedLink.qrPayload, expiresAt: mintedLink.expiresAt },
        200,
        request,
        env.APP_ENV
      );
    }

    const verifiedLink = await verifyPassLinkQrPayload(
      parsed.data.linkQrPayload,
      jwtSecret,
      env.APP_ENV,
      now
    );
    if (!verifiedLink.ok) {
      return errorJson(
        verifiedLink.error,
        verifiedLink.code,
        verifiedLink.status,
        request,
        env.APP_ENV
      );
    }

    const cleanDeviceId = parsed.data.deviceId.trim().slice(0, 48);
    const existingHeaderToken = request.headers.get("X-DownLock-Crew-Token")?.trim() ?? "";
    const existingBearer = existingHeaderToken
      ? await verifyDownLockToken(existingHeaderToken, jwtSecret, now)
      : null;

    const existingAnchor = await extractAndVerifyDevAnchor(request, jwtSecret, env.APP_ENV);
    const anchor = existingAnchor.ok
      ? existingAnchor
      : await mintDevAnchorCookie(jwtSecret, env.APP_ENV, now);

    const adminStub = getAdminDoStub(env);
    const doRes = await adminStub.fetch("https://internal/passes/link-redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tokenHash: verifiedLink.tokenHash,
        deviceId: cleanDeviceId,
        anchorHash: anchor.anchorHash,
        ...(existingBearer?.passId ? { existingPassId: existingBearer.passId } : {}),
        nowMs: now
      })
    });
    const doJson = (await doRes.json()) as
      | { readonly ok: true; readonly pass: PassDto; readonly clampedTrialMerge: boolean }
      | { readonly ok: false; readonly code?: string; readonly error?: string };
    if (!doRes.ok || !doJson.ok) {
      const fail = doJson as { code?: string; error?: string };
      return errorJson(
        fail.error ?? "DEVICE LINK REDEMPTION FAILED",
        fail.code ?? "PASS_LINK_INVALID",
        doRes.status,
        request,
        env.APP_ENV
      );
    }

    if (existingBearer?.passId) invalidatePassInspectionCache(existingBearer.passId);
    invalidatePassInspectionCache(doJson.pass.passId);
    primeCachedPassInspection(env.APP_ENV, doJson.pass, cleanDeviceId, now);

    const binding = await resolvePassActiveSpaceBinding(env, doJson.pass);
    const crewToken = await mintDecoupledPassSessionToken({
      pass: doJson.pass,
      deviceId: cleanDeviceId,
      spaceId: binding.activeSpaceId,
      spaceType: binding.spaceType,
      spaceVer: binding.spaceVer,
      jwtSecret,
      appEnv: env.APP_ENV,
      nowMs: now
    });

    return jsonResponse(
      {
        ok: true,
        crewToken,
        clampedTrialMerge: doJson.clampedTrialMerge,
        pass: formatPublicPassDto(
          doJson.pass,
          binding.activeSpaceId,
          binding.spaceType,
          binding.spaceVer
        )
      },
      200,
      request,
      env.APP_ENV,
      { "Set-Cookie": anchor.setCookie }
    );
  }

  // 5. Session Refresh & ~30s 2nd-Device active_space_id Propagation
  if (path === "/api/pass/refresh" && request.method === "POST") {
    const auth = await verifyPassBearerRequest(request, url, env, now);
    if (!auth.ok) {
      return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
    }
    if (!checkEdgeRateLimit(`pass-refresh:${auth.pass.passId}:${auth.deviceId}`, 30, 60_000, now)) {
      return errorJson("REFRESH RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }

    const binding = await resolvePassActiveSpaceBinding(env, auth.pass);
    let targetSpaceId = binding.activeSpaceId;
    let targetSpaceType: CrewSpaceType = binding.spaceType;
    let targetSpaceVer = binding.spaceVer;

    if (targetSpaceType === "BYOP") {
      const policy = await getCachedCrewSpacePolicy(env, targetSpaceId, now);
      const access = evaluateSpacePolicyAccess(policy, targetSpaceVer, now);
      const spaceStub = getCrewSpaceStub(env, `space:${targetSpaceId}`);
      const memberRes = spaceStub
        ? await spaceStub
            .fetch(`https://internal/member-check?passId=${encodeURIComponent(auth.pass.passId)}`)
            .then((r) => (r.ok ? (r.json() as Promise<{ member?: boolean }>) : null))
            .catch(() => null)
        : null;
      if (!access.ok || memberRes?.member === false) {
        targetSpaceId = `personal:${auth.pass.passId}`;
        targetSpaceType = "PERSONAL";
        targetSpaceVer = 1;
      }
    }

    const crewToken = await mintDecoupledPassSessionToken({
      pass: auth.pass,
      deviceId: auth.deviceId,
      spaceId: targetSpaceId,
      spaceType: targetSpaceType,
      spaceVer: targetSpaceVer,
      jwtSecret,
      appEnv: env.APP_ENV,
      nowMs: now
    });

    const changed =
      targetSpaceId !== auth.payload.spaceId || targetSpaceVer !== (auth.payload.spaceVer ?? 1);

    return jsonResponse(
      {
        ok: true,
        crewToken,
        changed,
        pass: formatPublicPassDto(auth.pass, targetSpaceId, targetSpaceType, targetSpaceVer)
      },
      200,
      request,
      env.APP_ENV
    );
  }

  return errorJson("PASS ROUTE NOT FOUND", "ROUTE_NOT_FOUND", 404, request, env.APP_ENV);
}
