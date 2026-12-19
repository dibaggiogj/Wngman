import { z } from "zod";
import {
  checkEdgeRateLimit,
  invalidateCrewSpacePolicyCache,
  resolvePassActiveSpaceBinding,
  verifyPassBearerRequest
} from "./auth";
import { generateOpaqueGroupId } from "./crew-group-policy";
import { mintSpaceInviteSecretAndQr } from "./pass-pow";
import { mintDecoupledPassSessionToken } from "./routes-passes";
import { bindPassPersonalSpacePointer, handleJoinCrewSpaceRoute } from "./routes-spaces-join";
import {
  cleanLobbyLabel,
  errorJson,
  getCrewSpaceStub,
  jsonResponse,
  type WorkerEnv
} from "./types";

const CreateSpaceBodySchema = z.object({
  name: z.string().trim().min(2).max(40)
});

const RotateSpaceBodySchema = z.object({
  spaceId: z.string().trim().max(24).optional(),
  graceDays: z.number().int().min(0).max(90).optional()
});

function generateCrewSpaceId(): string {
  return `SPC_${generateOpaqueGroupId()}`;
}

export async function handleCrewSpacesRoutes(
  request: Request,
  url: URL,
  env: WorkerEnv
): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "");
  const jwtSecret = (env.JWT_SECRET ?? "").trim();
  if (jwtSecret.length < 16) {
    return errorJson(
      "CREW SPACE AUTHENTICATION NOT CONFIGURED",
      "AUTH_UNCONFIGURED",
      503,
      request,
      env.APP_ENV
    );
  }
  if (!env.CREW_SPACES) {
    return errorJson(
      "CREW SPACE STORE NOT CONFIGURED",
      "SPACE_STORE_UNCONFIGURED",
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

  // 1. Create BYOP Crew Space (0 GlobalAdminDO writes)
  if (path === "/api/spaces/create" && request.method === "POST") {
    const auth = await verifyPassBearerRequest(request, url, env, now);
    if (!auth.ok) {
      return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
    }
    if (!checkEdgeRateLimit(`spaces-create:${auth.pass.passId}`, 10, 60_000, now)) {
      return errorJson(
        "SPACE CREATION RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }

    const parsed = CreateSpaceBodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return errorJson("INVALID CREW SPACE NAME", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const cleanName = cleanLobbyLabel(parsed.data.name);
    if (cleanName.length < 2) {
      return errorJson(
        "CREW SPACE NAME MUST BE AT LEAST 2 ALPHANUMERIC CHARACTERS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }

    const prevBinding = await resolvePassActiveSpaceBinding(env, auth.pass);
    const spaceId = generateCrewSpaceId();
    const mintedInvite = await mintSpaceInviteSecretAndQr(spaceId, 1);
    const spaceStub = getCrewSpaceStub(env, `space:${spaceId}`)!;

    const createRes = await spaceStub.fetch("https://internal/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        spaceId,
        name: cleanName,
        creatorPassId: auth.pass.passId,
        inviteHash: mintedInvite.inviteHash,
        nowMs: now
      })
    });
    if (!createRes.ok) {
      return errorJson(
        "UNABLE TO INITIALIZE CREW SPACE",
        "CONFLICT",
        createRes.status,
        request,
        env.APP_ENV
      );
    }

    if (prevBinding.spaceType === "BYOP" && prevBinding.activeSpaceId !== spaceId) {
      const oldStub = getCrewSpaceStub(env, `space:${prevBinding.activeSpaceId}`);
      await oldStub
        ?.fetch("https://internal/leave", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ passId: auth.pass.passId })
        })
        .catch(() => {});
    }

    await bindPassPersonalSpacePointer(env, auth.pass.passId, spaceId, "BYOP", 1, now);

    const crewToken = await mintDecoupledPassSessionToken({
      pass: auth.pass,
      deviceId: auth.deviceId,
      spaceId,
      spaceType: "BYOP",
      spaceVer: 1,
      jwtSecret,
      appEnv: env.APP_ENV,
      nowMs: now
    });

    return jsonResponse(
      {
        ok: true,
        crewToken,
        spaceQrPayload: mintedInvite.qrPayload,
        space: { spaceId, spaceType: "BYOP", name: cleanName, spaceVer: 1, isCreator: true }
      },
      200,
      request,
      env.APP_ENV
    );
  }

  // 2. Join BYOP Crew Space via DLSPACE1:
  if (path === "/api/spaces/join" && request.method === "POST") {
    return handleJoinCrewSpaceRoute({ request, url, env, jwtSecret, ip, now });
  }

  // 3. Creator-Only Rotate BYOP Crew Space QR (7-day grace / 0-day immediate kill — 0 GlobalAdminDO writes)
  if (path === "/api/spaces/rotate" && request.method === "POST") {
    const auth = await verifyPassBearerRequest(request, url, env, now);
    if (!auth.ok) {
      return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
    }
    if (!checkEdgeRateLimit(`spaces-rotate:${auth.pass.passId}`, 10, 60_000, now)) {
      return errorJson(
        "SPACE ROTATE RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }

    const parsed = RotateSpaceBodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) {
      return errorJson("INVALID SPACE ROTATE OPTIONS", "BAD_REQUEST", 400, request, env.APP_ENV);
    }

    const targetSpaceId = (parsed.data.spaceId?.trim() || auth.payload.spaceId || "").toUpperCase();
    if (!/^SPC_[A-Z0-9]{6,16}$/.test(targetSpaceId)) {
      return errorJson(
        "ACTIVE BYOP CREW SPACE REQUIRED TO ROTATE",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }

    const spaceStub = getCrewSpaceStub(env, `space:${targetSpaceId}`)!;
    const policyRes = await spaceStub.fetch("https://internal/policy");
    if (!policyRes.ok) {
      return errorJson("CREW SPACE NOT FOUND", "SPACE_NOT_FOUND", 404, request, env.APP_ENV);
    }
    const curPolicy = (await policyRes.json()) as {
      activeVersion?: number;
      creatorPassId?: string;
    };
    if (curPolicy.creatorPassId !== auth.pass.passId) {
      return errorJson(
        "ONLY THE CREW SPACE CREATOR CAN ROTATE THE SPACE QR",
        "SPACE_CREATOR_REQUIRED",
        403,
        request,
        env.APP_ENV
      );
    }

    const nextVer = (Number(curPolicy.activeVersion) || 1) + 1;
    const mintedInvite = await mintSpaceInviteSecretAndQr(targetSpaceId, nextVer);
    const rotRes = await spaceStub.fetch("https://internal/rotate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callerPassId: auth.pass.passId,
        newInviteHash: mintedInvite.inviteHash,
        ...(parsed.data.graceDays !== undefined ? { graceDays: parsed.data.graceDays } : {}),
        nowMs: now
      })
    });
    const rotJson = (await rotRes.json()) as {
      ok?: boolean;
      name?: string;
      spaceVer?: number;
      graceDays?: number;
      graceExpiresAt?: number | null;
      code?: string;
      error?: string;
    };
    if (!rotRes.ok || !rotJson.ok) {
      return errorJson(
        rotJson.error ?? "ROTATE CREW SPACE FAILED",
        rotJson.code ?? "SPACE_ROTATE_FAILED",
        rotRes.status,
        request,
        env.APP_ENV
      );
    }

    const finalVer = Number(rotJson.spaceVer) || nextVer;
    await invalidateCrewSpacePolicyCache(targetSpaceId, env.APP_ENV);
    await bindPassPersonalSpacePointer(env, auth.pass.passId, targetSpaceId, "BYOP", finalVer, now);

    const crewToken = await mintDecoupledPassSessionToken({
      pass: auth.pass,
      deviceId: auth.deviceId,
      spaceId: targetSpaceId,
      spaceType: "BYOP",
      spaceVer: finalVer,
      jwtSecret,
      appEnv: env.APP_ENV,
      nowMs: now
    });

    return jsonResponse(
      {
        ok: true,
        crewToken,
        spaceQrPayload: mintedInvite.qrPayload,
        space: {
          spaceId: targetSpaceId,
          spaceType: "BYOP",
          name: rotJson.name ?? "CREW SPACE",
          spaceVer: finalVer,
          graceDays: rotJson.graceDays ?? 7,
          graceExpiresAt: rotJson.graceExpiresAt ?? null
        }
      },
      200,
      request,
      env.APP_ENV
    );
  }

  // 4. Leave BYOP Crew Space -> Returns Both Bound Devices to personal:<passId> (0 GlobalAdminDO writes)
  if (path === "/api/spaces/leave" && request.method === "POST") {
    const auth = await verifyPassBearerRequest(request, url, env, now);
    if (!auth.ok) {
      return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
    }
    if (!checkEdgeRateLimit(`spaces-leave:${auth.pass.passId}`, 15, 60_000, now)) {
      return errorJson(
        "SPACE LEAVE RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }

    const curBinding = await resolvePassActiveSpaceBinding(env, auth.pass);
    const spaceToLeave =
      curBinding.spaceType === "BYOP"
        ? curBinding.activeSpaceId
        : auth.payload.spaceType === "BYOP"
          ? auth.payload.spaceId
          : "";
    if (spaceToLeave && /^SPC_[A-Z0-9]{6,16}$/i.test(spaceToLeave)) {
      const spaceStub = getCrewSpaceStub(env, `space:${spaceToLeave.toUpperCase()}`);
      await spaceStub
        ?.fetch("https://internal/leave", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ passId: auth.pass.passId })
        })
        .catch(() => {});
    }

    const personalSpaceId = `personal:${auth.pass.passId}`;
    await bindPassPersonalSpacePointer(env, auth.pass.passId, personalSpaceId, "PERSONAL", 1, now);

    const crewToken = await mintDecoupledPassSessionToken({
      pass: auth.pass,
      deviceId: auth.deviceId,
      spaceId: personalSpaceId,
      spaceType: "PERSONAL",
      spaceVer: 1,
      jwtSecret,
      appEnv: env.APP_ENV,
      nowMs: now
    });

    return jsonResponse(
      { ok: true, crewToken, activeSpaceId: personalSpaceId, spaceType: "PERSONAL", spaceVer: 1 },
      200,
      request,
      env.APP_ENV
    );
  }

  return errorJson("CREW SPACE ROUTE NOT FOUND", "ROUTE_NOT_FOUND", 404, request, env.APP_ENV);
}
