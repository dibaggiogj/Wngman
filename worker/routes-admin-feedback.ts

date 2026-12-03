import {
  checkEdgeRateLimit,
  isAllowedAdminEmail,
  signWngmanToken,
  verifyAdminPasswordPbkdf2,
  verifyAdminRequest,
  verifyTotpCode
} from "./auth";
import {
  errorJson,
  getAdminDoStub,
  jsonResponse,
  type WorkerEnv
} from "./types";

const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

interface InviteMetaDto {
  readonly version: number;
  readonly rotatedAt: string;
}

export async function handlePublicFeedbackRoute(
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  if (request.method !== "POST") {
    return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405, request, env.APP_ENV);
  }

  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (!checkEdgeRateLimit(`feedback:${ip}`, 10, 60_000)) {
    return errorJson("FEEDBACK RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return errorJson("INVALID JSON PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
  }

  const rawCat = String(body.category ?? "FEEDBACK").trim().toUpperCase();
  if (rawCat !== "FEEDBACK" && rawCat !== "BUG" && rawCat !== "FEATURE") {
    return errorJson("INVALID FEEDBACK CATEGORY", "INVALID_CATEGORY", 400, request, env.APP_ENV);
  }

  const title = String(body.title ?? "").trim().slice(0, 120);
  const message = String(body.message ?? "").trim().slice(0, 2_500);
  const diagnostics = String(body.diagnostics ?? "").trim().slice(0, 4_000);
  const station = String(body.station ?? "---")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z-]/g, "")
    .slice(0, 4);
  const appVersion = String(body.appVersion ?? "2.0.0").trim().slice(0, 16);
  const severity = String(body.severity ?? "").trim().toUpperCase().slice(0, 12);

  const ratingsRaw =
    body.ratings && typeof body.ratings === "object"
      ? (body.ratings as Record<string, unknown>)
      : {};
  const cleanRatings: Record<string, number> = {};
  let hasRating = false;
  for (const [k, v] of Object.entries(ratingsRaw)) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 1 && n <= 5) {
      cleanRatings[k.slice(0, 24)] = Math.round(n);
      hasRating = true;
    }
  }

  if (!message && !title && !hasRating) {
    return errorJson(
      "SUBMISSION CANNOT BE EMPTY",
      "EMPTY_FEEDBACK",
      400,
      request,
      env.APP_ENV
    );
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

  // 1. 3-Factor Owner Login (Email Allowlist + PBKDF2 Password + 6-Digit TOTP)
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

    const jwtSecret = (env.JWT_SECRET ?? "").trim();
    const passHash = (env.ADMIN_PASSWORD_HASH ?? "").trim();
    const totpSecret = (env.ADMIN_TOTP_SECRET ?? "").trim();

    if (
      jwtSecret.length < 16 ||
      !env.ADMIN_EMAILS?.trim() ||
      !passHash ||
      !totpSecret
    ) {
      return errorJson(
        "OWNER ADMIN SECRETS NOT CONFIGURED",
        "ADMIN_UNCONFIGURED",
        503,
        request,
        env.APP_ENV
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      email?: unknown;
      password?: unknown;
      totpCode?: unknown;
    };

    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const totpCode = String(body.totpCode ?? "").trim();

    // Evaluate all 3 factors before branching to prevent partial-factor timing leaks
    const [emailOk, passwordOk, totpOk] = await Promise.all([
      Promise.resolve(isAllowedAdminEmail(email, env)),
      verifyAdminPasswordPbkdf2(password, passHash),
      verifyTotpCode(totpCode, totpSecret)
    ]);

    if (!emailOk || !passwordOk || !totpOk) {
      return errorJson(
        "INVALID OWNER CREDENTIALS OR AUTHENTICATOR CODE",
        "ADMIN_AUTH_FAILED",
        403,
        request,
        env.APP_ENV
      );
    }

    const now = Date.now();
    const adminToken = await signWngmanToken(
      {
        role: "admin",
        email,
        iat: now,
        exp: now + ADMIN_SESSION_TTL_MS
      },
      jwtSecret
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
  const jwtSecret = (env.JWT_SECRET ?? "").trim();

  if (path === "/api/admin/summary" && request.method === "GET") {
    const r = await stub.fetch("https://internal/summary");
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/feedback") {
    const targetUrl = `https://internal/feedback${url.search}`;
    const init: RequestInit = { method: request.method };
    if (request.method === "PUT") {
      init.headers = { "Content-Type": "application/json" };
      init.body = await request.text();
    }
    const r = await stub.fetch(targetUrl, init);
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/api-settings") {
    const init: RequestInit = { method: request.method };
    if (request.method === "PUT" || request.method === "POST") {
      init.headers = { "Content-Type": "application/json" };
      init.body = await request.text();
    }
    const r = await stub.fetch("https://internal/api-settings", init);
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/costs" && request.method === "GET") {
    const r = await stub.fetch("https://internal/costs");
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/costs/entry") {
    const targetUrl = `https://internal/costs/entry${url.search}`;
    const init: RequestInit = { method: request.method };
    if (request.method === "POST") {
      const rawBody = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify({ ...rawBody, created_by: adminCheck.email });
    }
    const r = await stub.fetch(targetUrl, init);
    return jsonResponse(await r.json(), r.status, request, env.APP_ENV);
  }

  if (path === "/api/admin/crew-qr" && request.method === "GET") {
    const r = await stub.fetch("https://internal/invite-version");
    const meta = (await r.json()) as InviteMetaDto;
    const crewToken = await signWngmanToken(
      { role: "crew", v: meta.version, iat: Date.now() },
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
    const crewToken = await signWngmanToken(
      { role: "crew", v: meta.version, iat: Date.now() },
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
