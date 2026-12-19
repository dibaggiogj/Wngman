import { checkEdgeRateLimit, signDownLockToken, verifyDownLockToken } from "./auth";
import type { PortalOrgDto, PortalUserDto } from "./do-portal";
import {
  PortalInviteAcceptSchema,
  PortalInviteInspectSchema,
  PortalLoginSchema
} from "./do-portal-keys";
import { resolveDedicatedPortalJwtSecret } from "./portal-crypto";
import { errorJson, getAdminDoStub, jsonResponse, normalizeAppEnv, type WorkerEnv } from "./types";

const DEFAULT_PORTAL_TTL_HOURS = 4;

export async function mintPortalSessionToken(params: {
  readonly user: PortalUserDto;
  readonly secret: string;
  readonly appEnv?: string;
  readonly ttlHours?: number;
  readonly nowMs?: number;
}): Promise<{ readonly portalToken: string; readonly expiresAt: number }> {
  const now = params.nowMs ?? Date.now();
  const hours = Math.max(1, Math.min(8, Math.floor(params.ttlHours ?? DEFAULT_PORTAL_TTL_HOURS)));
  const expiresAt = now + hours * 3_600_000;
  const portalToken = await signDownLockToken(
    {
      role: "portal",
      typ: "portal_session",
      env: normalizeAppEnv(params.appEnv),
      uid: params.user.userId,
      orgId: params.user.orgId,
      pRole: params.user.role,
      sv: params.user.sessionVersion,
      email: params.user.email,
      iat: now,
      exp: expiresAt
    },
    params.secret
  );
  return { portalToken, expiresAt };
}

export async function verifyPortalRequest(
  request: Request,
  url: URL,
  env: WorkerEnv,
  nowMs = Date.now()
): Promise<
  | { readonly ok: true; readonly user: PortalUserDto; readonly org: PortalOrgDto }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  if (url.searchParams.has("token")) {
    return {
      ok: false,
      status: 401,
      code: "PORTAL_QUERY_TOKEN_FORBIDDEN",
      error: "QUERY TOKEN FORBIDDEN — USE HEADER AUTH"
    };
  }

  const secretCheck = resolveDedicatedPortalJwtSecret(env);
  if (!secretCheck.ok) {
    return {
      ok: false,
      status: 503,
      code: secretCheck.code,
      error: secretCheck.error
    };
  }

  const rawToken = request.headers.get("X-DownLock-Portal-Token")?.trim() ?? "";
  if (!rawToken) {
    return {
      ok: false,
      status: 401,
      code: "PORTAL_TOKEN_MISSING",
      error: "PORTAL SESSION REQUIRED"
    };
  }

  const payload = await verifyDownLockToken(rawToken, secretCheck.secret, nowMs);
  const expectedEnv = normalizeAppEnv(env.APP_ENV);
  if (
    !payload ||
    payload.role !== "portal" ||
    payload.typ !== "portal_session" ||
    !payload.uid ||
    !payload.orgId ||
    typeof payload.exp !== "number" ||
    nowMs > payload.exp ||
    (payload.env && payload.env !== expectedEnv)
  ) {
    return {
      ok: false,
      status: 403,
      code: "PORTAL_TOKEN_INVALID",
      error: "UNAUTHORIZED PORTAL SESSION"
    };
  }

  try {
    const stub = getAdminDoStub(env);
    const checkRes = await stub.fetch("https://internal/portal/session-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: payload.uid })
    });
    if (!checkRes.ok) {
      return {
        ok: false,
        status: 403,
        code: "PORTAL_TOKEN_REVOKED",
        error: "PORTAL SESSION REVOKED OR SUSPENDED"
      };
    }
    const checkJson = (await checkRes.json()) as {
      ok?: boolean;
      user?: PortalUserDto;
      org?: PortalOrgDto;
    };
    if (
      !checkJson.ok ||
      !checkJson.user ||
      !checkJson.org ||
      checkJson.user.orgId !== payload.orgId ||
      checkJson.user.sessionVersion !== (payload.sv ?? 1)
    ) {
      return {
        ok: false,
        status: 403,
        code: "PORTAL_TOKEN_REVOKED",
        error: "PORTAL SESSION REVOKED OR EXPIRED"
      };
    }
    return { ok: true, user: checkJson.user, org: checkJson.org };
  } catch {
    return {
      ok: false,
      status: 503,
      code: "PORTAL_AUTH_UNAVAILABLE",
      error: "PORTAL SESSION STORE UNAVAILABLE"
    };
  }
}

export async function handlePortalAuthSubroutes(
  path: string,
  request: Request,
  url: URL,
  env: WorkerEnv
): Promise<Response | null> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";

  if (path === "/api/portal/login" && request.method === "POST") {
    if (url.searchParams.has("token")) {
      return errorJson(
        "QUERY TOKEN FORBIDDEN",
        "PORTAL_QUERY_TOKEN_FORBIDDEN",
        401,
        request,
        env.APP_ENV
      );
    }
    if (!checkEdgeRateLimit(`portal-login:${ip}`, 10, 60_000)) {
      return errorJson(
        "TOO MANY PORTAL LOGIN ATTEMPTS — WAIT 1 MINUTE",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const secretCheck = resolveDedicatedPortalJwtSecret(env);
    if (!secretCheck.ok) {
      return errorJson(secretCheck.error, secretCheck.code, 503, request, env.APP_ENV);
    }
    const raw = await request.json().catch(() => null);
    const parsed = PortalLoginSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID PORTAL LOGIN PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const stub = getAdminDoStub(env);
    const doRes = await stub.fetch("https://internal/portal/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed.data)
    });
    const doJson = (await doRes.json()) as {
      ok?: boolean;
      user?: PortalUserDto;
      org?: PortalOrgDto;
      error?: string;
      code?: string;
    };
    if (!doRes.ok || !doJson.ok || !doJson.user || !doJson.org) {
      return errorJson(
        doJson.error ?? "PORTAL LOGIN FAILED",
        doJson.code ?? "PORTAL_AUTH_FAILED",
        doRes.status,
        request,
        env.APP_ENV
      );
    }
    const minted = await mintPortalSessionToken({
      user: doJson.user,
      secret: secretCheck.secret,
      appEnv: env.APP_ENV,
      ...(parsed.data.ttlHours ? { ttlHours: parsed.data.ttlHours } : {})
    });
    return jsonResponse(
      {
        ok: true,
        portalToken: minted.portalToken,
        expiresAt: minted.expiresAt,
        user: doJson.user,
        org: doJson.org
      },
      200,
      request,
      env.APP_ENV
    );
  }

  if (path === "/api/portal/invite/inspect" && request.method === "POST") {
    if (!checkEdgeRateLimit(`portal-invite-inspect:${ip}`, 15, 60_000)) {
      return errorJson("INVITE RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const raw = await request.json().catch(() => null);
    const parsed = PortalInviteInspectSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson("INVALID INVITE PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const stub = getAdminDoStub(env);
    const doRes = await stub.fetch("https://internal/portal/invite/inspect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed.data)
    });
    const doJson = (await doRes.json()) as { error?: string; code?: string };
    if (!doRes.ok) {
      return errorJson(
        doJson.error ?? "INVALID PORTAL INVITE",
        doJson.code ?? "INVITE_INVALID",
        doRes.status,
        request,
        env.APP_ENV
      );
    }
    return jsonResponse(doJson, 200, request, env.APP_ENV);
  }

  if (path === "/api/portal/invite/accept" && request.method === "POST") {
    if (!checkEdgeRateLimit(`portal-invite-accept:${ip}`, 10, 60_000)) {
      return errorJson("INVITE RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const secretCheck = resolveDedicatedPortalJwtSecret(env);
    if (!secretCheck.ok) {
      return errorJson(secretCheck.error, secretCheck.code, 503, request, env.APP_ENV);
    }
    const raw = await request.json().catch(() => null);
    const parsed = PortalInviteAcceptSchema.safeParse(raw);
    if (!parsed.success) {
      return errorJson(
        "INVALID INVITE ACCEPTANCE PAYLOAD",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }
    const stub = getAdminDoStub(env);
    const doRes = await stub.fetch("https://internal/portal/invite/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed.data)
    });
    const doJson = (await doRes.json()) as {
      ok?: boolean;
      user?: PortalUserDto;
      org?: PortalOrgDto;
      error?: string;
      code?: string;
    };
    if (!doRes.ok || !doJson.ok || !doJson.user || !doJson.org) {
      return errorJson(
        doJson.error ?? "INVITE ACCEPTANCE FAILED",
        doJson.code ?? "INVITE_INVALID",
        doRes.status,
        request,
        env.APP_ENV
      );
    }
    const minted = await mintPortalSessionToken({
      user: doJson.user,
      secret: secretCheck.secret,
      appEnv: env.APP_ENV
    });
    return jsonResponse(
      {
        ok: true,
        portalToken: minted.portalToken,
        expiresAt: minted.expiresAt,
        user: doJson.user,
        org: doJson.org
      },
      200,
      request,
      env.APP_ENV
    );
  }

  if (path === "/api/portal/logout" && request.method === "POST") {
    const auth = await verifyPortalRequest(request, url, env);
    if (!auth.ok) {
      return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
    }
    const stub = getAdminDoStub(env);
    await stub.fetch("https://internal/portal/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: auth.user.userId })
    });
    return jsonResponse({ ok: true }, 200, request, env.APP_ENV);
  }

  return null;
}
