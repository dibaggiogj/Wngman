import {
  checkEdgeRateLimit,
  importHmacSigningKey,
  isAllowedAdminEmail,
  isPbkdf2HashMisconfigured,
  resolveDedicatedAdminJwtSecret,
  signDownLockToken,
  signDownLockTokenWithKey,
  verifyAdminPasswordPbkdf2,
  verifyAdminRequest,
  verifyTotpCodeReturningStep
} from "./auth";
import {
  AdminApiSettingsUpdateSchema,
  AdminCreateGroupSchema,
  AdminRotateGroupSchema,
  AdminSendTemplateSchema,
  AdminUpdateGroupSchema,
  invalidateGroupPolicyCache
} from "./crew-groups";
import {
  AdminCostEntryBodySchema,
  AdminFeedbackStatusUpdateSchema,
  PublicFeedbackBodySchema,
  RATING_KEYS
} from "./do-admin-helpers";
import { invalidateApiSettingsCache } from "./flight-settings-cache";
import {
  errorJson,
  getAdminDoStub,
  jsonResponse,
  normalizeAppEnv,
  type AdminCrewGroupRecord,
  type WorkerEnv
} from "./types";

const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

interface InviteMetaDto {
  readonly groupId?: string;
  readonly version: number;
  readonly rotatedAt: string;
}

async function attachSignedGroupCrewToken(
  group: AdminCrewGroupRecord,
  jwtSecret: string,
  appEnv?: string
): Promise<AdminCrewGroupRecord & { readonly crewToken: string }> {
  const crewToken = await signDownLockToken(
    {
      role: "crew",
      typ: "crew_invite",
      env: normalizeAppEnv(appEnv),
      g: group.groupId,
      v: group.activeVersion,
      iat: Date.now()
    },
    jwtSecret
  );
  return { ...group, crewToken };
}

export async function handlePublicFeedbackRoute(
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  if (request.method !== "POST") {
    return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
  }
  const rawBody = await request.json().catch(() => null);
  const parsed = PublicFeedbackBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    const issueMsg = parsed.error.issues[0]?.message ?? "";
    const isCatErr = issueMsg.includes("CATEGORY");
    return errorJson(
      isCatErr ? "INVALID FEEDBACK CATEGORY" : "INVALID FEEDBACK PAYLOAD",
      isCatErr ? "INVALID_CATEGORY" : "BAD_REQUEST",
      400,
      request,
      env.APP_ENV
    );
  }

  const body = parsed.data;
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const cleanDevice =
    (body.deviceId || request.headers.get("X-DownLock-Device-Id") || "").trim().slice(0, 48) ||
    "anon";
  if (
    !checkEdgeRateLimit(`feedback:${ip}:${cleanDevice}`, 10, 60_000) ||
    !checkEdgeRateLimit(`feedback-ip:${ip}`, 60, 60_000)
  ) {
    return errorJson("FEEDBACK RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
  }

  const rawCat = body.category ?? "FEEDBACK";
  const title = (body.title ?? "").trim().slice(0, 120);
  const message = (body.message ?? "").trim().slice(0, 2_500);
  const diagnostics = (body.diagnostics ?? "").trim().slice(0, 4_000);
  const station = (body.station ?? "---").trim().toUpperCase().replace(/[^A-Z-]/g, "").slice(0, 4);
  const appVersion = (body.appVersion ?? "2.0.0").trim().slice(0, 16);
  const severity = (body.severity ?? "").trim().toUpperCase().slice(0, 12);

  const cleanRatings: Record<string, number> = {};
  let hasRating = false;
  if (body.ratings) {
    for (const k of RATING_KEYS) {
      const n = body.ratings[k];
      if (typeof n === "number" && n >= 1 && n <= 5) {
        cleanRatings[k] = n;
        hasRating = true;
      }
    }
  }
  if (!message && !title && !hasRating) {
    return errorJson("SUBMISSION CANNOT BE EMPTY", "EMPTY_FEEDBACK", 400, request, env.APP_ENV);
  }

  const adminStub = getAdminDoStub(env);
  const doRes = await adminStub.fetch("https://internal/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      category: rawCat,
      station: station || "---",
      appVersion,
      title,
      message,
      ...(severity ? { severity } : {}),
      ...(diagnostics ? { diagnostics } : {}),
      ...(hasRating ? { ratings: cleanRatings } : {})
    })
  });
  return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
}

export async function handleAdminRoutes(
  request: Request,
  url: URL,
  env: WorkerEnv
): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "");

  // 1. 3-Factor Owner Login (Email Allowlist + PBKDF2 <= 100k + Single-Use TOTP + Dedicated ADMIN_JWT_SECRET)
  if (path === "/api/admin/login" && request.method === "POST") {
    const ip = request.headers.get("CF-Connecting-IP") ?? "local";
    if (!checkEdgeRateLimit(`admin-login:${ip}`, 5, 60_000)) {
      return errorJson(
        "TOO MANY ADMIN LOGIN ATTEMPTS — WAIT 1 MINUTE",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }

    const adminSecretCheck = resolveDedicatedAdminJwtSecret(env);
    if (!adminSecretCheck.ok) {
      return errorJson(adminSecretCheck.error, adminSecretCheck.code, 503, request, env.APP_ENV);
    }
    const passHash = (env.ADMIN_PASSWORD_HASH ?? "").trim();
    const totpSecret = (env.ADMIN_TOTP_SECRET ?? "").trim();
    if (!env.ADMIN_EMAILS?.trim() || !passHash || !totpSecret) {
      return errorJson("OWNER ADMIN SECRETS NOT CONFIGURED", "ADMIN_UNCONFIGURED", 503, request, env.APP_ENV);
    }
    if (isPbkdf2HashMisconfigured(passHash)) {
      return errorJson("ADMIN_PASSWORD_HASH MUST USE PBKDF2 WITH 10000..100000 ITERATIONS", "ADMIN_HASH_MISCONFIGURED", 503, request, env.APP_ENV);
    }

    const adminStub = getAdminDoStub(env);
    const preStateRes = await adminStub.fetch("https://internal/admin-auth/state");
    const preState = (await preStateRes.json().catch(() => ({}))) as { lockedUntil?: number };
    if (typeof preState.lockedUntil === "number" && preState.lockedUntil > Date.now()) {
      return errorJson("TOO MANY ADMIN LOGIN FAILURES — WAIT 15 MINUTES", "RATE_LIMITED", 429, request, env.APP_ENV);
    }

    const body = (await request.json().catch(() => ({}))) as {
      email?: unknown;
      password?: unknown;
      totpCode?: unknown;
    };

    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const totpCode = String(body.totpCode ?? "").trim();

    const [emailOk, passwordOk, totpStep] = await Promise.all([
      Promise.resolve(isAllowedAdminEmail(email, env)),
      verifyAdminPasswordPbkdf2(password, passHash),
      verifyTotpCodeReturningStep(totpCode, totpSecret)
    ]);

    if (!emailOk || !passwordOk || totpStep === null) {
      const failDoRes = await adminStub.fetch(
        "https://internal/admin-auth/record-failure",
        { method: "POST" }
      );
      if (failDoRes.status === 429) {
        return errorJson(
          "TOO MANY ADMIN LOGIN FAILURES — WAIT 15 MINUTES",
          "RATE_LIMITED",
          429,
          request,
          env.APP_ENV
        );
      }
      return errorJson(
        "INVALID OWNER CREDENTIALS OR AUTHENTICATOR CODE",
        "ADMIN_AUTH_FAILED",
        403,
        request,
        env.APP_ENV
      );
    }

    const completeRes = await adminStub.fetch(
      "https://internal/admin-auth/complete-login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ totpStep })
      }
    );
    if (!completeRes.ok) {
      const errJson = (await completeRes.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
      };
      return errorJson(
        errJson.error ?? "AUTHENTICATOR CODE ALREADY USED",
        errJson.code ?? "ADMIN_TOTP_REPLAYED",
        completeRes.status,
        request,
        env.APP_ENV
      );
    }
    const completeJson = (await completeRes.json()) as {
      sessionVersion?: number;
    };
    const sessionVersion = Math.max(1, Number(completeJson.sessionVersion) || 1);

    const now = Date.now();
    const adminToken = await signDownLockToken(
      {
        role: "admin",
        typ: "admin_session",
        env: normalizeAppEnv(env.APP_ENV),
        sv: sessionVersion,
        email,
        iat: now,
        exp: now + ADMIN_SESSION_TTL_MS
      },
      adminSecretCheck.secret
    );

    return jsonResponse(
      { ok: true, adminToken, email },
      200,
      request,
      env.APP_ENV
    );
  }

  // All remaining /api/admin/* endpoints require a verified Owner Admin session
  const adminCheck = await verifyAdminRequest(request, env);
  if (!adminCheck.ok) {
    return errorJson(
      adminCheck.error,
      adminCheck.code,
      adminCheck.status,
      request,
      env.APP_ENV
    );
  }

  const stub = getAdminDoStub(env);

  if (path === "/api/admin/logout" && request.method === "POST") {
    const r = await stub.fetch("https://internal/admin-auth/logout", {
      method: "POST"
    });
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  const jwtSecret = (env.JWT_SECRET ?? "").trim();
  if (jwtSecret.length < 16) {
    return errorJson(
      "CREW JWT_SECRET NOT CONFIGURED",
      "AUTH_UNCONFIGURED",
      503,
      request,
      env.APP_ENV
    );
  }

  if (path === "/api/admin/summary" && request.method === "GET") {
    const r = await stub.fetch("https://internal/summary");
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/feedback") {
    if (request.method !== "GET" && request.method !== "PUT" && request.method !== "DELETE") {
      return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
    }
    if (request.method === "PUT") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminFeedbackStatusUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID FEEDBACK UPDATE PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const r = await stub.fetch("https://internal/feedback", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    if (request.method === "DELETE") {
      const id = (url.searchParams.get("id") ?? "").trim();
      if (!/^[A-Za-z0-9_-]{3,96}$/.test(id)) {
        return errorJson("INVALID FEEDBACK ID", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
    }
    const r = await stub.fetch(`https://internal/feedback${url.search}`, { method: request.method });
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/api-settings") {
    if (request.method === "GET") {
      const r = await stub.fetch("https://internal/api-settings");
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    if (request.method === "PUT" || request.method === "POST") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminApiSettingsUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson(
          "INVALID API SETTINGS",
          "BAD_REQUEST",
          400,
          request,
          env.APP_ENV
        );
      }
      const r = await stub.fetch("https://internal/api-settings", {
        method: request.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      if (r.ok) {
        await invalidateApiSettingsCache(env.APP_ENV);
      }
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
  }

  if (path === "/api/admin/costs" && request.method === "GET") {
    const r = await stub.fetch("https://internal/costs");
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/costs/entry") {
    if (request.method !== "POST" && request.method !== "DELETE") {
      return errorJson(
        "METHOD NOT ALLOWED",
        "METHOD_NOT_ALLOWED",
        405,
        request,
        env.APP_ENV
      );
    }
    if (request.method === "POST") {
      const rawBody = await request.json().catch(() => null);
      const parsed = AdminCostEntryBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        return errorJson(
          "INVALID COST ENTRY PAYLOAD",
          "BAD_REQUEST",
          400,
          request,
          env.APP_ENV
        );
      }
      const r = await stub.fetch("https://internal/costs/entry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...parsed.data, created_by: adminCheck.email })
      });
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    const id = (url.searchParams.get("id") ?? "").trim();
    if (!/^[A-Za-z0-9_-]{3,96}$/.test(id)) {
      return errorJson("INVALID COST ID", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const r = await stub.fetch(
      `https://internal/costs/entry?id=${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  // Multi-Group Crew QR & Security Management (3FA Admin Only)
  if (path === "/api/admin/crew-groups" && request.method === "GET") {
    const r = await stub.fetch("https://internal/groups");
    const data = (await r.json()) as { groups?: readonly AdminCrewGroupRecord[] };
    const signingKey = await importHmacSigningKey(jwtSecret);
    const safeEnv = normalizeAppEnv(env.APP_ENV);
    const now = Date.now();
    const withTokens = await Promise.all(
      (data.groups ?? []).map(async (g) => ({
        ...g,
        crewToken: await signDownLockTokenWithKey(
          {
            role: "crew",
            typ: "crew_invite",
            env: safeEnv,
            g: g.groupId,
            v: g.activeVersion,
            iat: now
          },
          signingKey
        )
      }))
    );
    return jsonResponse({ groups: withTokens }, 200, request, env.APP_ENV);
  }

  if (path === "/api/admin/crew-groups" && request.method === "POST") {
    const raw = await request.json().catch(() => null);
    const parsed = AdminCreateGroupSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID GROUP PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const r = await stub.fetch("https://internal/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed.data)
    });
    const resData = (await r.json()) as {
      ok?: boolean;
      group?: AdminCrewGroupRecord;
      error?: string;
      code?: string;
    };
    if (!r.ok || !resData.group) {
      return errorJson(
        resData.error ?? "CREATE GROUP FAILED",
        resData.code ?? "BAD_REQUEST",
        r.status,
        request,
        env.APP_ENV
      );
    }
    await invalidateGroupPolicyCache(env.APP_ENV);
    return jsonResponse(
      {
        ok: true,
        group: await attachSignedGroupCrewToken(resData.group, jwtSecret, env.APP_ENV)
      },
      200,
      request,
      env.APP_ENV
    );
  }

  const groupRouteMatch =
    /^\/api\/admin\/crew-groups\/([A-Za-z0-9_-]{2,24})(?:\/(rotate|end-grace))?$/.exec(
      path
    );
  if (groupRouteMatch) {
    const groupId = groupRouteMatch[1]!.toUpperCase();
    const subAction = groupRouteMatch[2];

    if (!subAction && request.method === "PUT") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminUpdateGroupSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID GROUP SETTINGS", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const r = await stub.fetch(`https://internal/groups/${groupId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      const resData = (await r.json()) as {
        group?: AdminCrewGroupRecord;
        error?: string;
        code?: string;
      };
      if (!r.ok || !resData.group) {
        return errorJson(
          resData.error ?? "UPDATE GROUP FAILED",
          resData.code ?? "BAD_REQUEST",
          r.status,
          request,
          env.APP_ENV
        );
      }
      await invalidateGroupPolicyCache(env.APP_ENV);
      return jsonResponse(
        {
          ok: true,
          group: await attachSignedGroupCrewToken(resData.group, jwtSecret, env.APP_ENV)
        },
        200,
        request,
        env.APP_ENV
      );
    }

    if (subAction === "rotate" && request.method === "POST") {
      const raw = await request.json().catch(() => ({}));
      const parsed = AdminRotateGroupSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID ROTATE OPTIONS", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const r = await stub.fetch(`https://internal/groups/${groupId}/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      const resData = (await r.json()) as {
        group?: AdminCrewGroupRecord;
        error?: string;
        code?: string;
      };
      if (!r.ok || !resData.group) {
        return errorJson(
          resData.error ?? "ROTATE FAILED",
          resData.code ?? "GROUP_NOT_FOUND",
          r.status,
          request,
          env.APP_ENV
        );
      }
      await invalidateGroupPolicyCache(env.APP_ENV);
      return jsonResponse(
        {
          ok: true,
          group: await attachSignedGroupCrewToken(resData.group, jwtSecret, env.APP_ENV)
        },
        200,
        request,
        env.APP_ENV
      );
    }

    if (subAction === "end-grace" && request.method === "POST") {
      const r = await stub.fetch(`https://internal/groups/${groupId}/end-grace`, {
        method: "POST"
      });
      const resData = (await r.json()) as {
        group?: AdminCrewGroupRecord;
        error?: string;
        code?: string;
      };
      if (!r.ok || !resData.group) {
        return errorJson(
          resData.error ?? "END GRACE FAILED",
          resData.code ?? "GROUP_NOT_FOUND",
          r.status,
          request,
          env.APP_ENV
        );
      }
      await invalidateGroupPolicyCache(env.APP_ENV);
      return jsonResponse(
        {
          ok: true,
          group: await attachSignedGroupCrewToken(resData.group, jwtSecret, env.APP_ENV)
        },
        200,
        request,
        env.APP_ENV
      );
    }
  }

  if (path === "/api/admin/send-template") {
    if (request.method === "GET") {
      const r = await stub.fetch("https://internal/send-template");
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    if (request.method === "PUT" || request.method === "POST") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminSendTemplateSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson("INVALID SEND TEMPLATE", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
      const r = await stub.fetch("https://internal/send-template", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
  }

  if (path === "/api/admin/crew-qr" && request.method === "GET") {
    const r = await stub.fetch("https://internal/invite-version");
    const meta = (await r.json()) as InviteMetaDto;
    const crewToken = await signDownLockToken(
      {
        role: "crew",
        typ: "crew_invite",
        env: normalizeAppEnv(env.APP_ENV),
        ...(meta.groupId ? { g: meta.groupId } : {}),
        v: meta.version,
        iat: Date.now()
      },
      jwtSecret
    );
    return jsonResponse(
      {
        inviteVersion: meta.version,
        rotatedAt: meta.rotatedAt,
        crewToken
      },
      200,
      request,
      env.APP_ENV
    );
  }

  if (path === "/api/admin/rotate-crew" && request.method === "POST") {
    const r = await stub.fetch("https://internal/rotate-invite", {
      method: "POST"
    });
    const meta = (await r.json()) as InviteMetaDto;
    await invalidateGroupPolicyCache(env.APP_ENV);
    const crewToken = await signDownLockToken(
      {
        role: "crew",
        typ: "crew_invite",
        env: normalizeAppEnv(env.APP_ENV),
        ...(meta.groupId ? { g: meta.groupId } : {}),
        v: meta.version,
        iat: Date.now()
      },
      jwtSecret
    );
    return jsonResponse(
      {
        inviteVersion: meta.version,
        rotatedAt: meta.rotatedAt,
        crewToken
      },
      200,
      request,
      env.APP_ENV
    );
  }

  return errorJson("ADMIN ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
