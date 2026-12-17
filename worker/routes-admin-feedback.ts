import {
  checkEdgeRateLimit,
  isAllowedAdminEmail,
  isPbkdf2HashMisconfigured,
  resolveDedicatedAdminJwtSecret,
  signDownLockToken,
  verifyAdminPasswordPbkdf2,
  verifyAdminRequest,
  verifyTotpCodeReturningStep
} from "./auth";
import { AdminApiSettingsUpdateSchema } from "./crew-groups";
import {
  AdminCostEntryBodySchema,
  AdminFeedbackStatusUpdateSchema
} from "./do-admin-helpers";
import { AdminTrialSettingsUpdateSchema } from "./do-passes";
import {
  MAX_FEEDBACK_BODY_BYTES,
  parseAndNormalizePublicFeedback
} from "./feedback-diagnostics";
import {
  invalidateApiSettingsCache,
  invalidateTrialSettingsCache
} from "./flight-settings-cache";
import { handleAdminCrewGroupSubroutes } from "./routes-admin-groups";
import { handleAdminOrgSubroutes } from "./routes-admin-orgs";
import {
  errorJson,
  getAdminDoStub,
  jsonResponse,
  normalizeAppEnv,
  type WorkerEnv
} from "./types";

const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export async function handlePublicFeedbackRoute(
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  if (request.method !== "POST") {
    return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
  }
  const declaredLen = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > MAX_FEEDBACK_BODY_BYTES) {
    return errorJson(
      "FEEDBACK PAYLOAD EXCEEDS 12 KB LIMIT",
      "PAYLOAD_TOO_LARGE",
      413,
      request,
      env.APP_ENV
    );
  }
  const rawText = await request.text().catch(() => "");
  if (new TextEncoder().encode(rawText).byteLength > MAX_FEEDBACK_BODY_BYTES) {
    return errorJson(
      "FEEDBACK PAYLOAD EXCEEDS 12 KB LIMIT",
      "PAYLOAD_TOO_LARGE",
      413,
      request,
      env.APP_ENV
    );
  }
  let rawBody: unknown = null;
  try {
    rawBody = rawText ? (JSON.parse(rawText) as unknown) : null;
  } catch {
    return errorJson("INVALID FEEDBACK PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
  }

  const validated = parseAndNormalizePublicFeedback(rawBody);
  if (!validated.ok) {
    return errorJson(validated.error, validated.code, validated.status, request, env.APP_ENV);
  }

  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const cleanDevice =
    (validated.deviceId || (request.headers.get("X-DownLock-Device-Id") ?? "").trim().slice(0, 48)) ||
    "anon";
  if (
    !checkEdgeRateLimit(`feedback:${ip}:${cleanDevice}`, 10, 60_000) ||
    !checkEdgeRateLimit(`feedback-ip:${ip}`, 60, 60_000)
  ) {
    return errorJson("FEEDBACK RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
  }

  const adminStub = getAdminDoStub(env);
  const doRes = await adminStub.fetch("https://internal/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(validated.record)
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

  if (path === "/api/admin/trial-settings") {
    if (request.method === "GET") {
      const r = await stub.fetch("https://internal/trial-settings");
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    if (request.method === "POST" || request.method === "PUT") {
      const raw = await request.json().catch(() => null);
      const parsed = AdminTrialSettingsUpdateSchema.safeParse(raw);
      if (!parsed.success) {
        return errorJson(
          "INVALID TRIAL SETTINGS",
          "BAD_REQUEST",
          400,
          request,
          env.APP_ENV
        );
      }
      const r = await stub.fetch("https://internal/trial-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data)
      });
      if (r.ok) {
        await invalidateTrialSettingsCache(env.APP_ENV);
      }
      return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
    }
    return errorJson(
      "METHOD NOT ALLOWED",
      "METHOD_NOT_ALLOWED",
      405,
      request,
      env.APP_ENV
    );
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

  // Multi-Group Crew QR, Send Template & Legacy Crew QR Subroutes
  const groupRes = await handleAdminCrewGroupSubroutes({
    path,
    request,
    env,
    stub,
    jwtSecret
  });
  if (groupRes) {
    return groupRes;
  }

  // Delegated Airline Organization Provisioning & Break-Glass Subroutes
  const orgRes = await handleAdminOrgSubroutes({
    path,
    request,
    env,
    stub,
    ownerEmail: adminCheck.email
  });
  if (orgRes) {
    return orgRes;
  }

  return errorJson("ADMIN ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
