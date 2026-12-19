import {
  base64UrlDecode,
  base64UrlEncode,
  checkEdgeRateLimit,
  timingSafeEqualStrings,
  toArrayBuffer
} from "./auth";
import type { PortalOrgDto, PortalUserDto } from "./do-portal";
import {
  PortalHrdDiscoverSchema,
  PortalSsoConfigUpdateSchema,
  PortalSsoDomainSchema,
  PortalSsoStartQuerySchema,
  PortalSsoTestConnectionSchema,
  type OrgSsoPendingDomainDto
} from "./do-portal-sso";
import { tagObservedErrorResponse } from "./observability";
import {
  createOidcPkceTransaction,
  exchangeAuthorizationCodePkce,
  fetchOidcDiscovery,
  fetchOrgJwksKeys,
  importValidatedPublicJwk,
  verifyDnsTxtChallengeViaDoh,
  verifyOidcIdTokenAndExtractIdentity
} from "./oidc-client";
import {
  buildSsoTxnCookieAad,
  decryptAesGcmAtRest,
  encryptAesGcmAtRest,
  resolveDedicatedPortalJwtSecret,
  resolveSsoEncryptionKey
} from "./portal-crypto";
import { mintPortalSessionToken } from "./routes-portal-auth";
import { buildCorsHeaders, errorJson, getAdminDoStub, jsonResponse, type WorkerEnv } from "./types";

export const SSO_TXN_COOKIE_NAME = "dl_sso_txn";
export const SSO_HANDOFF_COOKIE_NAME = "dl_sso_handoff";
const OIDC_TXN_TTL_MS = 5 * 60_000;

interface SsoTxnCookiePayload {
  readonly typ: "portal_sso_txn";
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly orgId: string;
  readonly ttlHours: number;
  readonly exp: number;
}

interface SsoHandoffCookiePayload {
  readonly typ: "portal_sso_handoff";
  readonly ticketId: string;
  readonly orgId: string;
  readonly exp: number;
}

export function resolveCanonicalPortalOrigin(request: Request, appEnv?: string): string {
  if ((appEnv ?? "production").trim().toLowerCase() === "production")
    return "https://downlockhud.app";
  try {
    const reqUrl = new URL(request.url);
    const host = reqUrl.hostname.toLowerCase();
    if (host === "downlockhud.app") return "https://downlockhud.app";
    if (host === "staging.downlockhud.app") return "https://staging.downlockhud.app";
    if (host === "localhost" || host === "127.0.0.1") return `${reqUrl.protocol}//${reqUrl.host}`;
  } catch {
    // Fallback below
  }
  return "https://staging.downlockhud.app";
}

export const resolveCanonicalSsoCallbackUri = (request: Request, appEnv?: string): string =>
  `${resolveCanonicalPortalOrigin(request, appEnv)}/api/portal/auth/sso/callback`;

async function signHmacEnvelope(body: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(new TextEncoder().encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, toArrayBuffer(new TextEncoder().encode(body)));
  return `${body}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function verifyHmacEnvelope(token: string, secret: string): Promise<string | null> {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(new TextEncoder().encode(secret)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const ok = await crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(base64UrlDecode(token.slice(dot + 1))),
      toArrayBuffer(new TextEncoder().encode(body))
    );
    return ok ? body : null;
  } catch {
    return null;
  }
}

function readNamedCookie(cookieHeader: string | null, name: string): string {
  if (!cookieHeader) return "";
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return "";
}

async function sealSsoTxnCookie(
  payload: SsoTxnCookiePayload,
  portalJwtSecret: string,
  aesKey: CryptoKey
): Promise<string> {
  const cipher = await encryptAesGcmAtRest(
    new TextEncoder().encode(JSON.stringify(payload)),
    aesKey,
    buildSsoTxnCookieAad()
  );
  const signed = await signHmacEnvelope(`tx1~${cipher}`, portalJwtSecret);
  return `${SSO_TXN_COOKIE_NAME}=${signed}; HttpOnly; Secure; SameSite=Lax; Path=/api/portal/auth/sso; Max-Age=300`;
}

async function unsealSsoTxnCookie(
  cookieHeader: string | null,
  portalJwtSecret: string,
  aesKey: CryptoKey,
  nowMs = Date.now()
): Promise<SsoTxnCookiePayload | null> {
  const raw = readNamedCookie(cookieHeader, SSO_TXN_COOKIE_NAME);
  if (!raw) return null;
  const verified = await verifyHmacEnvelope(raw, portalJwtSecret);
  if (!verified || !verified.startsWith("tx1~")) return null;
  try {
    const plain = await decryptAesGcmAtRest(verified.slice(4), aesKey, buildSsoTxnCookieAad());
    const p = JSON.parse(new TextDecoder().decode(plain)) as SsoTxnCookiePayload;
    plain.fill(0);
    if (
      p.typ !== "portal_sso_txn" ||
      typeof p.exp !== "number" ||
      nowMs > p.exp ||
      !p.state ||
      !p.nonce ||
      !p.codeVerifier ||
      !p.orgId
    )
      return null;
    return p;
  } catch {
    return null;
  }
}

async function sealSsoHandoffCookie(
  payload: SsoHandoffCookiePayload,
  portalJwtSecret: string
): Promise<string> {
  const encoded = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const signed = await signHmacEnvelope(`ho1~${encoded}`, portalJwtSecret);
  return `${SSO_HANDOFF_COOKIE_NAME}=${signed}; HttpOnly; Secure; SameSite=Lax; Path=/api/portal/auth/sso; Max-Age=60`;
}

async function unsealSsoHandoffCookie(
  cookieHeader: string | null,
  portalJwtSecret: string,
  nowMs = Date.now()
): Promise<SsoHandoffCookiePayload | null> {
  const raw = readNamedCookie(cookieHeader, SSO_HANDOFF_COOKIE_NAME);
  if (!raw) return null;
  const verified = await verifyHmacEnvelope(raw, portalJwtSecret);
  if (!verified || !verified.startsWith("ho1~")) return null;
  try {
    const p = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(verified.slice(4)))
    ) as SsoHandoffCookiePayload;
    if (
      p.typ !== "portal_sso_handoff" ||
      typeof p.exp !== "number" ||
      nowMs > p.exp ||
      !p.ticketId ||
      !p.orgId
    )
      return null;
    return p;
  } catch {
    return null;
  }
}

const clearSsoTxnCookie = (): string =>
  `${SSO_TXN_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/api/portal/auth/sso; Max-Age=0`;
const clearSsoHandoffCookie = (): string =>
  `${SSO_HANDOFF_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/api/portal/auth/sso; Max-Age=0`;

const errorJsonWithCookie = (
  error: string,
  code: string,
  status: number,
  cookie: string,
  request: Request,
  appEnv?: string
): Response =>
  tagObservedErrorResponse(
    jsonResponse({ error, code }, status, request, appEnv, { "Set-Cookie": cookie }),
    code
  );

export async function handlePortalPublicSsoRoutes(
  path: string,
  request: Request,
  url: URL,
  env: WorkerEnv
): Promise<Response | null> {
  if (!path.startsWith("/api/portal/auth/")) return null;
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";

  if (path === "/api/portal/auth/discover" && request.method === "POST") {
    if (!checkEdgeRateLimit(`portal-hrd:${ip}`, 20, 60_000)) {
      return errorJson(
        "TOO MANY DISCOVERY REQUESTS — WAIT 1 MINUTE",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const parsed = PortalHrdDiscoverSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return errorJson(
        "ENTER A VALID CORPORATE EMAIL ADDRESS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    const stub = getAdminDoStub(env);
    const doRes = await stub.fetch("https://internal/portal/sso-public/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: parsed.data.email })
    });
    const doJson = (await doRes.json()) as {
      ok: boolean;
      mode: "password_totp" | "sso_optional" | "sso_required";
      ssoRequired: boolean;
      orgId?: string;
    };
    const ssoLoginPath = doJson.orgId
      ? `/api/portal/auth/sso/login?orgId=${encodeURIComponent(doJson.orgId)}&loginHint=${encodeURIComponent(parsed.data.email)}`
      : undefined;
    return jsonResponse(
      { ...doJson, ...(ssoLoginPath ? { ssoLoginPath } : {}) },
      200,
      request,
      env.APP_ENV
    );
  }

  if (
    (path === "/api/portal/auth/sso/login" || path === "/api/portal/auth/sso/start") &&
    request.method === "GET"
  ) {
    if (!checkEdgeRateLimit(`portal-sso-start:${ip}`, 20, 60_000)) {
      return errorJson(
        "TOO MANY SSO LOGIN ATTEMPTS — WAIT 1 MINUTE",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const secretCheck = resolveDedicatedPortalJwtSecret(env);
    if (!secretCheck.ok)
      return errorJson(secretCheck.error, secretCheck.code, 503, request, env.APP_ENV);
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return errorJson(keyRes.error, keyRes.code, 503, request, env.APP_ENV);

    const parsed = PortalSsoStartQuerySchema.safeParse({
      orgId: url.searchParams.get("orgId") ?? "",
      ...(url.searchParams.get("loginHint")
        ? { loginHint: url.searchParams.get("loginHint") }
        : {}),
      ...(url.searchParams.get("ttlHours") ? { ttlHours: url.searchParams.get("ttlHours") } : {})
    });
    if (!parsed.success)
      return errorJson(
        "INVALID SSO ORGANIZATION PARAMETERS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );

    const stub = getAdminDoStub(env);
    const rtRes = await stub.fetch("https://internal/portal/sso-public/runtime", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgId: parsed.data.orgId })
    });
    const rtJson = (await rtRes.json()) as {
      ok?: boolean;
      issuerUrl?: string;
      clientId?: string;
      error?: string;
      code?: string;
    };
    if (!rtRes.ok || !rtJson.ok || !rtJson.issuerUrl || !rtJson.clientId) {
      return errorJson(
        rtJson.error ?? "ENTERPRISE SSO NOT ENABLED",
        rtJson.code ?? "SSO_NOT_ENABLED",
        rtRes.status,
        request,
        env.APP_ENV
      );
    }

    const discRes = await fetchOidcDiscovery(rtJson.issuerUrl);
    if (!discRes.ok)
      return errorJson(discRes.error, discRes.code, discRes.status, request, env.APP_ENV);

    const pkce = await createOidcPkceTransaction();
    const redirectUri = resolveCanonicalSsoCallbackUri(request, env.APP_ENV);
    const txnCookie = await sealSsoTxnCookie(
      {
        typ: "portal_sso_txn",
        state: pkce.state,
        nonce: pkce.nonce,
        codeVerifier: pkce.codeVerifier,
        orgId: parsed.data.orgId,
        ttlHours: parsed.data.ttlHours ?? 4,
        exp: Date.now() + OIDC_TXN_TTL_MS
      },
      secretCheck.secret,
      keyRes.key
    );

    const authUrl = new URL(discRes.discovery.authorizationEndpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("response_mode", "query");
    authUrl.searchParams.set("client_id", rtJson.clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", pkce.state);
    authUrl.searchParams.set("nonce", pkce.nonce);
    authUrl.searchParams.set("code_challenge", pkce.codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    if (parsed.data.loginHint) authUrl.searchParams.set("login_hint", parsed.data.loginHint);

    return new Response(null, {
      status: 302,
      headers: {
        Location: authUrl.toString(),
        "Set-Cookie": txnCookie,
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  if (path === "/api/portal/auth/sso/callback" && request.method === "GET") {
    const portalOrigin = resolveCanonicalPortalOrigin(request, env.APP_ENV);
    const isBrowserNavigate = request.headers.get("Sec-Fetch-Mode") === "navigate";
    const failCallback = (error: string, code: string, status: number): Response => {
      if (isBrowserNavigate) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: `${portalOrigin}/#portal?sso_error=${encodeURIComponent(code)}`,
            "Set-Cookie": clearSsoTxnCookie(),
            "Cache-Control": "private, no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }
      return errorJsonWithCookie(error, code, status, clearSsoTxnCookie(), request, env.APP_ENV);
    };

    if (!checkEdgeRateLimit(`portal-sso-cb:${ip}`, 20, 60_000))
      return failCallback("TOO MANY SSO CALLBACK ATTEMPTS", "RATE_LIMITED", 429);
    const secretCheck = resolveDedicatedPortalJwtSecret(env);
    if (!secretCheck.ok) return failCallback(secretCheck.error, secretCheck.code, 503);
    const keyRes = await resolveSsoEncryptionKey(env);
    if (!keyRes.ok) return failCallback(keyRes.error, keyRes.code, 503);

    if (url.searchParams.get("error"))
      return failCallback("IDENTITY PROVIDER DENIED SIGN-IN", "OIDC_IDP_DENIED", 403);
    const code = (url.searchParams.get("code") ?? "").trim();
    const state = (url.searchParams.get("state") ?? "").trim();
    if (!code || code.length > 2048 || state.length < 16 || state.length > 256) {
      return failCallback(
        "MISSING OR INVALID OIDC AUTHORIZATION PARAMETERS",
        "OIDC_CALLBACK_INVALID",
        400
      );
    }

    const txn = await unsealSsoTxnCookie(
      request.headers.get("Cookie"),
      secretCheck.secret,
      keyRes.key
    );
    if (!txn || !timingSafeEqualStrings(state, txn.state)) {
      return failCallback(
        "SSO STATE EXPIRED OR TAMPERED — START SIGN-IN AGAIN",
        "OIDC_STATE_INVALID",
        403
      );
    }

    const stub = getAdminDoStub(env);
    const rtRes = await stub.fetch("https://internal/portal/sso-public/runtime", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgId: txn.orgId })
    });
    const rtJson = (await rtRes.json()) as {
      ok?: boolean;
      issuerUrl?: string;
      clientId?: string;
      clientSecret?: string;
      verifiedDomains?: readonly string[];
      error?: string;
      code?: string;
    };
    if (
      !rtRes.ok ||
      !rtJson.ok ||
      !rtJson.issuerUrl ||
      !rtJson.clientId ||
      !rtJson.clientSecret ||
      !rtJson.verifiedDomains
    ) {
      return failCallback(rtJson.error ?? "SSO NOT ENABLED", rtJson.code ?? "SSO_NOT_ENABLED", 403);
    }

    const discRes = await fetchOidcDiscovery(rtJson.issuerUrl);
    if (!discRes.ok) return failCallback(discRes.error, discRes.code, discRes.status);

    const tokRes = await exchangeAuthorizationCodePkce({
      tokenEndpoint: discRes.discovery.tokenEndpoint,
      clientId: rtJson.clientId,
      clientSecret: rtJson.clientSecret,
      code,
      codeVerifier: txn.codeVerifier,
      redirectUri: resolveCanonicalSsoCallbackUri(request, env.APP_ENV)
    });
    if (!tokRes.ok) return failCallback(tokRes.error, tokRes.code, tokRes.status);

    const verified = await verifyOidcIdTokenAndExtractIdentity({
      idToken: tokRes.idToken,
      orgId: txn.orgId,
      issuerUrl: discRes.discovery.issuer,
      jwksUri: discRes.discovery.jwksUri,
      clientId: rtJson.clientId,
      expectedNonce: txn.nonce,
      verifiedDomains: rtJson.verifiedDomains
    });
    if (!verified.ok) return failCallback(verified.error, verified.code, verified.status);

    const doneRes = await stub.fetch("https://internal/portal/sso-public/complete-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgId: txn.orgId, ttlHours: txn.ttlHours, identity: verified })
    });
    const doneJson = (await doneRes.json()) as {
      ok?: boolean;
      ticketId?: string;
      exp?: number;
      error?: string;
      code?: string;
    };
    if (!doneRes.ok || !doneJson.ok || !doneJson.ticketId || !doneJson.exp) {
      return failCallback(
        doneJson.error ?? "SSO SIGN-IN REJECTED",
        doneJson.code ?? "PORTAL_USER_NOT_INVITED",
        doneRes.status
      );
    }

    const handoffCookie = await sealSsoHandoffCookie(
      {
        typ: "portal_sso_handoff",
        ticketId: doneJson.ticketId,
        orgId: txn.orgId,
        exp: doneJson.exp
      },
      secretCheck.secret
    );
    const headers = new Headers({
      Location: `${portalOrigin}/#portal?sso=complete`,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff"
    });
    headers.append("Set-Cookie", clearSsoTxnCookie());
    headers.append("Set-Cookie", handoffCookie);
    return new Response(null, { status: 302, headers });
  }

  if (path === "/api/portal/auth/sso/exchange" && request.method === "POST") {
    if (!checkEdgeRateLimit(`portal-sso-ex:${ip}`, 20, 60_000)) {
      return errorJson("TOO MANY SSO EXCHANGE REQUESTS", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const secretCheck = resolveDedicatedPortalJwtSecret(env);
    if (!secretCheck.ok)
      return errorJson(secretCheck.error, secretCheck.code, 503, request, env.APP_ENV);

    const handoff = await unsealSsoHandoffCookie(request.headers.get("Cookie"), secretCheck.secret);
    if (!handoff) {
      return errorJsonWithCookie(
        "SSO HANDOFF EXPIRED OR INVALID",
        "OIDC_HANDOFF_EXPIRED",
        403,
        clearSsoHandoffCookie(),
        request,
        env.APP_ENV
      );
    }
    const stub = getAdminDoStub(env);
    const exRes = await stub.fetch("https://internal/portal/sso-public/exchange-handoff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticketId: handoff.ticketId, orgId: handoff.orgId })
    });
    const exJson = (await exRes.json()) as {
      ok?: boolean;
      user?: PortalUserDto;
      org?: PortalOrgDto;
      ttlHours?: number;
      error?: string;
      code?: string;
    };
    if (!exRes.ok || !exJson.ok || !exJson.user || !exJson.org) {
      return errorJsonWithCookie(
        exJson.error ?? "SSO HANDOFF EXPIRED",
        exJson.code ?? "OIDC_HANDOFF_EXPIRED",
        exRes.status,
        clearSsoHandoffCookie(),
        request,
        env.APP_ENV
      );
    }
    const minted = await mintPortalSessionToken({
      user: exJson.user,
      secret: secretCheck.secret,
      appEnv: env.APP_ENV,
      ...(exJson.ttlHours ? { ttlHours: exJson.ttlHours } : {})
    });
    const headers = new Headers({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      ...buildCorsHeaders(request, env.APP_ENV)
    });
    headers.append("Set-Cookie", clearSsoHandoffCookie());
    return new Response(
      JSON.stringify({
        ok: true,
        portalToken: minted.portalToken,
        expiresAt: minted.expiresAt,
        user: exJson.user,
        org: exJson.org
      }),
      { status: 200, headers }
    );
  }

  return errorJson("PORTAL AUTH ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}

export async function handlePortalAdminSsoRoutes(params: {
  readonly path: string;
  readonly request: Request;
  readonly env: WorkerEnv;
  readonly stub: DurableObjectStub;
  readonly user: PortalUserDto;
}): Promise<Response | null> {
  const { path, request, env, stub, user } = params;
  if (!path.startsWith("/api/portal/sso/")) return null;
  if (user.role !== "ORG_ADMIN") {
    return errorJson(
      "ORG_ADMIN ROLE REQUIRED FOR ENTERPRISE SSO",
      "PORTAL_ROLE_FORBIDDEN",
      403,
      request,
      env.APP_ENV
    );
  }

  const relayDo = async (
    doPath: string,
    method: string,
    payload: Record<string, unknown>
  ): Promise<Response> => {
    const r = await stub.fetch(`https://internal${doPath}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, ...payload })
    });
    const data = (await r.json().catch(() => ({}))) as { error?: string; code?: string };
    if (!r.ok)
      return errorJson(
        data.error ?? "SSO OPERATION FAILED",
        data.code ?? "BAD_REQUEST",
        r.status,
        request,
        env.APP_ENV
      );
    return jsonResponse(data, 200, request, env.APP_ENV);
  };

  if (path === "/api/portal/sso/config" && request.method === "GET")
    return relayDo("/portal/sso/config", "POST", {});

  if (path === "/api/portal/sso/config" && request.method === "PUT") {
    const parsed = PortalSsoConfigUpdateSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return errorJson(
        "INVALID SSO CONFIGURATION PAYLOAD",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    return relayDo("/portal/sso/config", "PUT", parsed.data);
  }

  if (path === "/api/portal/sso/domains/challenge" && request.method === "POST") {
    const parsed = PortalSsoDomainSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return errorJson("INVALID CORPORATE DOMAIN", "BAD_REQUEST", 400, request, env.APP_ENV);
    return relayDo("/portal/sso/domains/challenge", "POST", parsed.data);
  }

  if (path === "/api/portal/sso/domains/verify" && request.method === "POST") {
    if (!checkEdgeRateLimit(`portal-sso-dns:${user.orgId}`, 15, 60_000)) {
      return errorJson(
        "DNS VERIFICATION RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const parsed = PortalSsoDomainSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return errorJson("INVALID CORPORATE DOMAIN", "BAD_REQUEST", 400, request, env.APP_ENV);

    const lookupRes = await stub.fetch("https://internal/portal/sso/domains/pending-lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, domain: parsed.data.domain })
    });
    const lookupJson = (await lookupRes.json()) as {
      ok?: boolean;
      challenge?: OrgSsoPendingDomainDto;
      error?: string;
      code?: string;
    };
    if (!lookupRes.ok || !lookupJson.ok || !lookupJson.challenge) {
      return errorJson(
        lookupJson.error ?? "DOMAIN CHALLENGE NOT FOUND",
        lookupJson.code ?? "CHALLENGE_NOT_FOUND",
        lookupRes.status,
        request,
        env.APP_ENV
      );
    }
    const doh = await verifyDnsTxtChallengeViaDoh(
      lookupJson.challenge.domain,
      lookupJson.challenge.txtValue
    );
    if (!doh.ok) return errorJson(doh.error, doh.code, doh.status, request, env.APP_ENV);
    return relayDo("/portal/sso/domains/mark-verified", "POST", {
      domain: lookupJson.challenge.domain
    });
  }

  if (path === "/api/portal/sso/domains/remove" && request.method === "POST") {
    const parsed = PortalSsoDomainSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return errorJson("INVALID CORPORATE DOMAIN", "BAD_REQUEST", 400, request, env.APP_ENV);
    return relayDo("/portal/sso/domains/remove", "POST", parsed.data);
  }

  if (path === "/api/portal/sso/test-connection" && request.method === "POST") {
    if (!checkEdgeRateLimit(`portal-sso-test:${user.orgId}`, 10, 60_000)) {
      return errorJson(
        "SSO CONNECTION TEST RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const parsed = PortalSsoTestConnectionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return errorJson(
        "ENTER VALID HTTPS ISSUER URL AND CLIENT ID",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );

    const disc = await fetchOidcDiscovery(parsed.data.issuerUrl, Date.now(), true);
    if (!disc.ok) return errorJson(disc.error, disc.code, disc.status, request, env.APP_ENV);
    const jwks = await fetchOrgJwksKeys(user.orgId, disc.discovery.jwksUri, Date.now(), false);
    if (!jwks.ok) return errorJson(jwks.error, jwks.code, jwks.status, request, env.APP_ENV);

    let usableKeyCount = 0;
    for (const k of jwks.keys) {
      const rsa = await importValidatedPublicJwk(k, "RS256");
      const ec = rsa ? null : await importValidatedPublicJwk(k, "ES256");
      if (rsa || ec) usableKeyCount += 1;
    }
    if (usableKeyCount === 0) {
      return errorJson(
        "JWKS CONTAINS NO VALID RS256 (>= 2048-BIT) OR ES256 (P-256) PUBLIC SIGNING KEYS",
        "OIDC_JWK_INVALID",
        400,
        request,
        env.APP_ENV
      );
    }
    const recRes = await stub.fetch("https://internal/portal/sso/record-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: user.userId, ...parsed.data })
    });
    const recJson = (await recRes.json()) as {
      ok?: boolean;
      sso?: unknown;
      error?: string;
      code?: string;
    };
    if (!recRes.ok || !recJson.ok) {
      return errorJson(
        recJson.error ?? "TEST RECORD FAILED",
        recJson.code ?? "BAD_REQUEST",
        recRes.status,
        request,
        env.APP_ENV
      );
    }
    return jsonResponse(
      {
        ok: true,
        issuer: disc.discovery.issuer,
        jwksKeyCount: usableKeyCount,
        supportedAlgs: disc.discovery.supportedAlgs,
        sso: recJson.sso
      },
      200,
      request,
      env.APP_ENV
    );
  }

  return errorJson("PORTAL SSO ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
