import {
  base64UrlDecode,
  base64UrlEncode,
  timingSafeEqualStrings,
  toArrayBuffer
} from "./auth-crypto";

export const OIDC_FETCH_TIMEOUT_MS = 5_000;
export const OIDC_MAX_RESPONSE_BYTES = 131_072;
export const OIDC_JWKS_CACHE_TTL_MS = 10 * 60_000;
export const OIDC_DISCOVERY_CACHE_TTL_MS = 5 * 60_000;
export const OIDC_JWKS_FORCE_REFRESH_COOLDOWN_MS = 60_000;
export const OIDC_CLOCK_SKEW_SEC = 60;
export const DOH_CLOUDFLARE_URL = "https://cloudflare-dns.com/dns-query";

export const CONSUMER_FREEMAIL_DOMAINS = new Set<string>([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "aol.com",
  "downlockhud.app",
  "downlockhud.com"
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN_LABEL_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const ENTRA_HOSTS = new Set<string>([
  "login.microsoftonline.com",
  "login.microsoftonline.us",
  "sts.windows.net"
]);

export interface OidcErrorResult {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
  readonly error: string;
}

const failOidc = (status: number, code: string, error: string): OidcErrorResult => ({
  ok: false,
  status,
  code,
  error
});

export interface ValidatedIssuerInfo {
  readonly ok: true;
  readonly issuerUrl: string;
  readonly isEntraId: boolean;
  readonly entraTenantId: string | null;
}

export interface OidcDiscoveryMetadata {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksUri: string;
  readonly supportedAlgs: readonly string[];
}

export interface VerifiedOidcIdentity {
  readonly ok: true;
  readonly email: string;
  readonly domain: string;
  readonly externalSubjectId: string;
  readonly displayName: string;
  readonly groups: readonly string[];
  readonly alg: "RS256" | "ES256";
  readonly kid: string;
}

const discoveryCache = new Map<
  string,
  { readonly value: OidcDiscoveryMetadata; readonly expiresAt: number }
>();
const jwksByOrgCache = new Map<
  string,
  { readonly value: readonly JsonWebKey[]; readonly expiresAt: number }
>();
const jwksRefreshAtByOrg = new Map<string, number>();

export function clearOidcCachesForTests(): void {
  discoveryCache.clear();
  jwksByOrgCache.clear();
  jwksRefreshAtByOrg.clear();
}

export function normalizeAndValidateCorporateDomain(
  rawDomain: string
): { readonly ok: true; readonly domain: string } | OidcErrorResult {
  const clean = rawDomain.trim().toLowerCase();
  if (
    !clean ||
    clean.length > 253 ||
    !DOMAIN_LABEL_RE.test(clean) ||
    /^\d+(?:\.\d+)+$/.test(clean) ||
    clean === "localhost" ||
    clean.endsWith(".localhost") ||
    clean.endsWith(".local") ||
    clean.endsWith(".internal") ||
    clean.endsWith(".home.arpa")
  ) {
    return failOidc(
      400,
      "INVALID_DOMAIN",
      "ENTER A VALID CORPORATE DNS DOMAIN (E.G., AIRLINE.COM)"
    );
  }
  const parts = clean.split(".");
  const registrable =
    parts.length >= 2 ? `${parts[parts.length - 2]}.${parts[parts.length - 1]}` : clean;
  if (CONSUMER_FREEMAIL_DOMAINS.has(clean) || CONSUMER_FREEMAIL_DOMAINS.has(registrable)) {
    return failOidc(
      400,
      "CONSUMER_DOMAIN_FORBIDDEN",
      "CONSUMER EMAIL DOMAINS CANNOT BE CLAIMED FOR ENTERPRISE SSO"
    );
  }
  return { ok: true, domain: clean };
}

function isBlockedSsrfHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!host || host.length > 253) return true;
  if (host.startsWith("[") || host.includes(":")) return true;
  if (/^\d+(?:\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    !host.includes(".") ||
    !DOMAIN_LABEL_RE.test(host)
  );
}

export function validateSafeOidcHttpsUrl(
  rawUrl: string
): { readonly ok: true; readonly url: URL } | OidcErrorResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return failOidc(400, "OIDC_URL_INVALID", "INVALID OIDC HTTPS URL");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    (parsed.port !== "" && parsed.port !== "443") ||
    parsed.hash !== "" ||
    isBlockedSsrfHost(parsed.hostname)
  ) {
    return failOidc(400, "OIDC_SSRF_BLOCKED", "OIDC ENDPOINT MUST USE PUBLIC HTTPS ON PORT 443");
  }
  return { ok: true, url: parsed };
}

export function normalizeAndValidateOidcIssuerUrl(
  rawIssuerUrl: string
): ValidatedIssuerInfo | OidcErrorResult {
  const trimmed = rawIssuerUrl.trim().replace(/\/+$/, "");
  const safe = validateSafeOidcHttpsUrl(trimmed);
  if (!safe.ok) return safe;
  if (safe.url.search !== "") {
    return failOidc(
      400,
      "OIDC_ISSUER_INVALID",
      "OIDC ISSUER URL MUST NOT CONTAIN QUERY PARAMETERS"
    );
  }
  if (ENTRA_HOSTS.has(safe.url.hostname.toLowerCase())) {
    const tenantSeg = (safe.url.pathname.split("/").filter(Boolean)[0] ?? "").toLowerCase();
    if (!UUID_RE.test(tenantSeg)) {
      return failOidc(
        400,
        "ENTRA_TENANT_UUID_REQUIRED",
        "ENTRA ID ISSUER MUST PIN AN EXACT TENANT UUID (NOT /COMMON OR /ORGANIZATIONS)"
      );
    }
    return { ok: true, issuerUrl: trimmed, isEntraId: true, entraTenantId: tenantSeg };
  }
  return { ok: true, issuerUrl: trimmed, isEntraId: false, entraTenantId: null };
}

async function fetchBoundedJson(
  targetUrl: string,
  init: RequestInit,
  expectedContentTypes: readonly string[],
  fetchImpl: typeof fetch = fetch
): Promise<{ readonly ok: true; readonly data: unknown } | OidcErrorResult> {
  const safe = validateSafeOidcHttpsUrl(targetUrl);
  if (!safe.ok) return safe;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OIDC_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(safe.url.toString(), {
      ...init,
      redirect: "error",
      signal: controller.signal
    });
    if (!res.ok)
      return failOidc(502, "OIDC_UPSTREAM_ERROR", "IDENTITY PROVIDER RETURNED AN ERROR RESPONSE");
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!expectedContentTypes.some((allowed) => ct.includes(allowed))) {
      return failOidc(
        502,
        "OIDC_INVALID_CONTENT_TYPE",
        "IDENTITY PROVIDER RETURNED UNEXPECTED CONTENT TYPE"
      );
    }
    const reader = res.body?.getReader();
    if (!reader) return { ok: true, data: await res.json() };

    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > OIDC_MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => {});
          return failOidc(
            502,
            "OIDC_RESPONSE_TOO_LARGE",
            "IDENTITY PROVIDER RESPONSE EXCEEDED 128 KB LIMIT"
          );
        }
        chunks.push(value);
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return { ok: true, data: JSON.parse(new TextDecoder().decode(merged)) as unknown };
  } catch {
    return failOidc(
      502,
      "OIDC_UPSTREAM_UNREACHABLE",
      "UNABLE TO REACH IDENTITY PROVIDER HTTPS ENDPOINT"
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOidcDiscovery(
  rawIssuerUrl: string,
  nowMs = Date.now(),
  bypassCache = false,
  fetchImpl: typeof fetch = fetch
): Promise<{ readonly ok: true; readonly discovery: OidcDiscoveryMetadata } | OidcErrorResult> {
  const validIssuer = normalizeAndValidateOidcIssuerUrl(rawIssuerUrl);
  if (!validIssuer.ok) return validIssuer;
  const cached = !bypassCache ? discoveryCache.get(validIssuer.issuerUrl) : undefined;
  if (cached && nowMs < cached.expiresAt) return { ok: true, discovery: cached.value };

  const fetched = await fetchBoundedJson(
    `${validIssuer.issuerUrl}/.well-known/openid-configuration`,
    { method: "GET", headers: { Accept: "application/json" } },
    ["application/json"],
    fetchImpl
  );
  if (!fetched.ok) return fetched;

  const doc = (fetched.data ?? {}) as Record<string, unknown>;
  const docIssuer = typeof doc.issuer === "string" ? doc.issuer.trim().replace(/\/+$/, "") : "";
  if (!docIssuer || !timingSafeEqualStrings(docIssuer, validIssuer.issuerUrl)) {
    return failOidc(
      400,
      "OIDC_ISSUER_MISMATCH",
      "DISCOVERY DOCUMENT ISSUER DOES NOT MATCH CONFIGURED ISSUER URL"
    );
  }
  const authEp = validateSafeOidcHttpsUrl(String(doc.authorization_endpoint ?? ""));
  const tokEp = validateSafeOidcHttpsUrl(String(doc.token_endpoint ?? ""));
  const jwksEp = validateSafeOidcHttpsUrl(String(doc.jwks_uri ?? ""));
  if (!authEp.ok || !tokEp.ok || !jwksEp.ok) {
    return failOidc(
      400,
      "OIDC_SSRF_BLOCKED",
      "DISCOVERY ENDPOINTS MUST ALL BE VALID PUBLIC HTTPS URLS"
    );
  }
  const rawAlgs = Array.isArray(doc.id_token_signing_alg_values_supported)
    ? doc.id_token_signing_alg_values_supported.filter((x): x is string => typeof x === "string")
    : ["RS256", "ES256"];
  if (!rawAlgs.includes("RS256") && !rawAlgs.includes("ES256")) {
    return failOidc(
      400,
      "OIDC_ALG_UNSUPPORTED",
      "IDENTITY PROVIDER MUST SUPPORT RS256 OR ES256 ASYMMETRIC SIGNING"
    );
  }
  const discovery: OidcDiscoveryMetadata = {
    issuer: validIssuer.issuerUrl,
    authorizationEndpoint: authEp.url.toString(),
    tokenEndpoint: tokEp.url.toString(),
    jwksUri: jwksEp.url.toString(),
    supportedAlgs: rawAlgs
  };
  discoveryCache.set(validIssuer.issuerUrl, {
    value: discovery,
    expiresAt: nowMs + OIDC_DISCOVERY_CACHE_TTL_MS
  });
  return { ok: true, discovery };
}

export async function importValidatedPublicJwk(
  jwk: JsonWebKey,
  expectedAlg: "RS256" | "ES256"
): Promise<CryptoKey | null> {
  if ((jwk.use && jwk.use !== "sig") || (jwk.alg && jwk.alg !== expectedAlg)) return null;
  try {
    if (expectedAlg === "RS256") {
      if (jwk.kty !== "RSA" || typeof jwk.n !== "string" || typeof jwk.e !== "string") return null;
      if (base64UrlDecode(jwk.n).byteLength < 256) return null;
      return await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true, key_ops: ["verify"] },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
    }
    if (
      jwk.kty !== "EC" ||
      jwk.crv !== "P-256" ||
      typeof jwk.x !== "string" ||
      typeof jwk.y !== "string" ||
      base64UrlDecode(jwk.x).byteLength !== 32 ||
      base64UrlDecode(jwk.y).byteLength !== 32
    ) {
      return null;
    }
    return await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, alg: "ES256", ext: true, key_ops: ["verify"] },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
  } catch {
    return null;
  }
}

export async function fetchOrgJwksKeys(
  orgId: string,
  jwksUri: string,
  nowMs = Date.now(),
  forceRefresh = false,
  fetchImpl: typeof fetch = fetch
): Promise<{ readonly ok: true; readonly keys: readonly JsonWebKey[] } | OidcErrorResult> {
  const cleanOrg = orgId.trim().toUpperCase();
  if (!forceRefresh) {
    const hit = jwksByOrgCache.get(cleanOrg);
    if (hit && nowMs < hit.expiresAt) return { ok: true, keys: hit.value };
  } else {
    const lastForce = jwksRefreshAtByOrg.get(cleanOrg) ?? 0;
    if (nowMs - lastForce < OIDC_JWKS_FORCE_REFRESH_COOLDOWN_MS) {
      return failOidc(
        403,
        "OIDC_JWKS_KID_UNKNOWN",
        "UNKNOWN SIGNING KEY ID (JWKS REFRESH RATE-LIMITED)"
      );
    }
    jwksRefreshAtByOrg.set(cleanOrg, nowMs);
  }
  const fetched = await fetchBoundedJson(
    jwksUri,
    { method: "GET", headers: { Accept: "application/jwk-set+json, application/json" } },
    ["application/json", "application/jwk-set+json"],
    fetchImpl
  );
  if (!fetched.ok) return fetched;
  const rawKeys = (fetched.data as { keys?: unknown })?.keys;
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
    return failOidc(502, "OIDC_JWKS_EMPTY", "IDENTITY PROVIDER JWKS CONTAINS NO SIGNING KEYS");
  }
  const keys = rawKeys
    .slice(0, 24)
    .filter((k): k is JsonWebKey => Boolean(k && typeof k === "object"));
  jwksByOrgCache.set(cleanOrg, { value: keys, expiresAt: nowMs + OIDC_JWKS_CACHE_TTL_MS });
  return { ok: true, keys };
}

export async function createOidcPkceTransaction(): Promise<{
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}> {
  const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(24)));
  const nonce = base64UrlEncode(crypto.getRandomValues(new Uint8Array(24)));
  const codeVerifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const challengeBuf = await crypto.subtle.digest(
    "SHA-256",
    toArrayBuffer(new TextEncoder().encode(codeVerifier))
  );
  return {
    state,
    nonce,
    codeVerifier,
    codeChallenge: base64UrlEncode(new Uint8Array(challengeBuf))
  };
}

export async function exchangeAuthorizationCodePkce(params: {
  readonly tokenEndpoint: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<{ readonly ok: true; readonly idToken: string } | OidcErrorResult> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code: params.code,
    code_verifier: params.codeVerifier,
    redirect_uri: params.redirectUri
  });
  const res = await fetchBoundedJson(
    params.tokenEndpoint,
    {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString()
    },
    ["application/json"],
    params.fetchImpl
  );
  if (!res.ok) {
    return failOidc(
      res.status === 400 ? 400 : 403,
      res.code === "OIDC_SSRF_BLOCKED" ? "OIDC_SSRF_BLOCKED" : "OIDC_TOKEN_EXCHANGE_FAILED",
      "OIDC AUTHORIZATION CODE EXCHANGE REJECTED"
    );
  }
  const idToken = (res.data as { id_token?: unknown })?.id_token;
  if (typeof idToken !== "string" || idToken.split(".").length !== 3) {
    return failOidc(
      403,
      "OIDC_ID_TOKEN_MISSING",
      "IDENTITY PROVIDER RESPONSE DID NOT INCLUDE A VALID ID TOKEN"
    );
  }
  return { ok: true, idToken };
}

export async function verifyOidcIdTokenAndExtractIdentity(params: {
  readonly idToken: string;
  readonly orgId: string;
  readonly issuerUrl: string;
  readonly jwksUri: string;
  readonly clientId: string;
  readonly expectedNonce: string;
  readonly verifiedDomains: readonly string[];
  readonly nowMs?: number;
  readonly fetchImpl?: typeof fetch;
}): Promise<VerifiedOidcIdentity | OidcErrorResult> {
  const nowMs = params.nowMs ?? Date.now();
  const validIssuer = normalizeAndValidateOidcIssuerUrl(params.issuerUrl);
  if (!validIssuer.ok) return validIssuer;

  const segments = params.idToken.split(".");
  if (segments.length !== 3) return failOidc(403, "OIDC_JWS_MALFORMED", "MALFORMED OIDC ID TOKEN");
  const [headerB64, payloadB64, sigB64] = segments as [string, string, string];

  let header: { alg?: unknown; kid?: unknown };
  let claims: Record<string, unknown>;
  let sigBytes: Uint8Array;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64))) as {
      alg?: unknown;
      kid?: unknown;
    };
    claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64))) as Record<
      string,
      unknown
    >;
    sigBytes = base64UrlDecode(sigB64);
  } catch {
    return failOidc(403, "OIDC_JWS_MALFORMED", "INVALID OIDC ID TOKEN ENCODING");
  }

  if (header.alg !== "RS256" && header.alg !== "ES256") {
    return failOidc(
      403,
      "OIDC_ALG_FORBIDDEN",
      "ONLY ASYMMETRIC RS256 AND ES256 ID TOKENS ARE PERMITTED"
    );
  }
  const alg = header.alg;
  const kid = typeof header.kid === "string" ? header.kid.trim() : "";
  if (!kid || kid.length > 128)
    return failOidc(403, "OIDC_KID_MISSING", "ID TOKEN MISSING SIGNING KEY ID");
  if (
    (alg === "ES256" && sigBytes.byteLength !== 64) ||
    (alg === "RS256" && sigBytes.byteLength < 256)
  ) {
    return failOidc(403, "OIDC_SIGNATURE_INVALID", "INVALID ID TOKEN SIGNATURE LENGTH");
  }

  let jwksRes = await fetchOrgJwksKeys(
    params.orgId,
    params.jwksUri,
    nowMs,
    false,
    params.fetchImpl
  );
  if (!jwksRes.ok) return jwksRes;
  let matchedJwk = jwksRes.keys.find((k) => (k as { kid?: unknown }).kid === kid);
  if (!matchedJwk) {
    jwksRes = await fetchOrgJwksKeys(params.orgId, params.jwksUri, nowMs, true, params.fetchImpl);
    if (!jwksRes.ok) return jwksRes;
    matchedJwk = jwksRes.keys.find((k) => (k as { kid?: unknown }).kid === kid);
  }
  if (!matchedJwk) return failOidc(403, "OIDC_JWKS_KID_UNKNOWN", "UNKNOWN ID TOKEN SIGNING KEY");

  const pubKey = await importValidatedPublicJwk(matchedJwk, alg);
  if (!pubKey) return failOidc(403, "OIDC_JWK_INVALID", "INVALID SIGNING JWK PARAMETERS");

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const verifyAlg =
    alg === "RS256" ? "RSASSA-PKCS1-v1_5" : ({ name: "ECDSA", hash: "SHA-256" } as const);
  const sigValid = await crypto.subtle.verify(
    verifyAlg,
    pubKey,
    toArrayBuffer(sigBytes),
    toArrayBuffer(signingInput)
  );
  if (!sigValid)
    return failOidc(403, "OIDC_SIGNATURE_INVALID", "ID TOKEN SIGNATURE VERIFICATION FAILED");

  const nowSec = Math.floor(nowMs / 1_000);
  const claimIss = typeof claims.iss === "string" ? claims.iss.trim().replace(/\/+$/, "") : "";
  if (!claimIss || !timingSafeEqualStrings(claimIss, validIssuer.issuerUrl)) {
    return failOidc(403, "OIDC_ISSUER_MISMATCH", "ID TOKEN ISSUER MISMATCH");
  }
  const aud = claims.aud;
  const audMatches =
    (typeof aud === "string" && timingSafeEqualStrings(aud, params.clientId)) ||
    (Array.isArray(aud) &&
      aud.some((a) => typeof a === "string" && timingSafeEqualStrings(a, params.clientId)));
  if (!audMatches) return failOidc(403, "OIDC_AUDIENCE_MISMATCH", "ID TOKEN AUDIENCE MISMATCH");
  if ((Array.isArray(aud) && aud.length > 1) || claims.azp !== undefined) {
    if (typeof claims.azp !== "string" || !timingSafeEqualStrings(claims.azp, params.clientId)) {
      return failOidc(403, "OIDC_AZP_MISMATCH", "ID TOKEN AUTHORIZED PARTY MISMATCH");
    }
  }
  if (
    typeof claims.exp !== "number" ||
    !Number.isFinite(claims.exp) ||
    nowSec > claims.exp + OIDC_CLOCK_SKEW_SEC
  ) {
    return failOidc(403, "OIDC_TOKEN_EXPIRED", "ID TOKEN HAS EXPIRED");
  }
  if (
    claims.nbf !== undefined &&
    (typeof claims.nbf !== "number" || nowSec + OIDC_CLOCK_SKEW_SEC < claims.nbf)
  ) {
    return failOidc(403, "OIDC_TOKEN_NOT_YET_VALID", "ID TOKEN NOT YET VALID");
  }
  if (typeof claims.iat === "number" && claims.iat > nowSec + OIDC_CLOCK_SKEW_SEC) {
    return failOidc(403, "OIDC_IAT_INVALID", "ID TOKEN ISSUED IN THE FUTURE");
  }
  if (
    typeof claims.nonce !== "string" ||
    !timingSafeEqualStrings(claims.nonce, params.expectedNonce)
  ) {
    return failOidc(403, "OIDC_NONCE_MISMATCH", "ID TOKEN NONCE MISMATCH");
  }

  const verifiedSet = new Set(params.verifiedDomains.map((d) => d.trim().toLowerCase()));
  let resolvedEmail = "";
  let externalSubjectId = "";

  if (validIssuer.isEntraId && validIssuer.entraTenantId) {
    const tid = typeof claims.tid === "string" ? claims.tid.trim().toLowerCase() : "";
    const oid = typeof claims.oid === "string" ? claims.oid.trim().toLowerCase() : "";
    if (
      !UUID_RE.test(tid) ||
      !UUID_RE.test(oid) ||
      !timingSafeEqualStrings(tid, validIssuer.entraTenantId)
    ) {
      return failOidc(403, "OIDC_TENANT_MISMATCH", "ENTRA TENANT OR OBJECT ID MISMATCH");
    }
    if (typeof claims.idp === "string" && claims.idp !== claims.iss) {
      return failOidc(
        403,
        "OIDC_EXTERNAL_GUEST_FORBIDDEN",
        "EXTERNAL GUEST IDENTITY PASS-THROUGH TOKENS ARE FORBIDDEN"
      );
    }
    if (claims.xms_edov === false || claims.email_verified === false) {
      return failOidc(403, "OIDC_EMAIL_UNVERIFIED", "ENTRA DIRECTORY EMAIL IS NOT VERIFIED");
    }
    const rawEmail = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    const rawUpn =
      typeof claims.preferred_username === "string"
        ? claims.preferred_username.trim().toLowerCase()
        : "";
    const emailExplicitlyVerified = claims.xms_edov === true || claims.email_verified === true;
    if (rawEmail && emailExplicitlyVerified) {
      resolvedEmail = rawEmail;
    } else if (rawEmail && rawUpn && rawEmail !== rawUpn) {
      return failOidc(403, "OIDC_EMAIL_UNVERIFIED", "UNVERIFIED ENTRA EMAIL DIFFERS FROM UPN");
    } else {
      resolvedEmail = rawUpn || rawEmail;
    }
    externalSubjectId = `entra:${tid}:${oid}`;
  } else {
    const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
    if (!sub || sub.length > 255)
      return failOidc(403, "OIDC_SUB_MISSING", "ID TOKEN MISSING SUBJECT CLAIM");
    if (claims.email_verified !== true || typeof claims.email !== "string") {
      return failOidc(403, "OIDC_EMAIL_UNVERIFIED", "OIDC EMAIL_VERIFIED=TRUE REQUIRED");
    }
    resolvedEmail = claims.email.trim().toLowerCase();
    externalSubjectId = `oidc:${validIssuer.issuerUrl}|${sub}`;
  }

  const atIdx = resolvedEmail.lastIndexOf("@");
  const emailDomain = atIdx > 0 ? resolvedEmail.slice(atIdx + 1) : "";
  if (
    !emailDomain ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolvedEmail) ||
    !verifiedSet.has(emailDomain)
  ) {
    return failOidc(
      403,
      "OIDC_DOMAIN_UNVERIFIED",
      "IDENTITY EMAIL DOMAIN IS NOT DNS-VERIFIED FOR THIS ORGANIZATION"
    );
  }

  const groups = Array.isArray(claims.groups)
    ? claims.groups
        .filter((g): g is string => typeof g === "string" && /^[A-Za-z0-9._:-]{2,128}$/.test(g))
        .slice(0, 100)
    : [];
  const displayName =
    typeof claims.name === "string" ? claims.name.trim().toUpperCase().slice(0, 80) : "";
  return {
    ok: true,
    email: resolvedEmail,
    domain: emailDomain,
    externalSubjectId,
    displayName,
    groups,
    alg,
    kid
  };
}

export async function verifyDnsTxtChallengeViaDoh(
  domain: string,
  expectedTxtValue: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ readonly ok: true } | OidcErrorResult> {
  const txtHost = `_downlock-verify.${domain}`;
  const dohUrl = `${DOH_CLOUDFLARE_URL}?name=${encodeURIComponent(txtHost)}&type=TXT`;
  const res = await fetchBoundedJson(
    dohUrl,
    { method: "GET", headers: { Accept: "application/dns-json" } },
    ["application/dns-json", "application/json"],
    fetchImpl
  );
  if (!res.ok)
    return failOidc(502, "DNS_DOH_UNAVAILABLE", "UNABLE TO QUERY AUTHORITATIVE DNS TXT RECORDS");
  const answers = (res.data as { Answer?: unknown })?.Answer;
  if (Array.isArray(answers)) {
    for (const ans of answers) {
      const rec = ans as { type?: unknown; data?: unknown };
      if (rec.type !== 16 || typeof rec.data !== "string") continue;
      const normalized = rec.data
        .trim()
        .replace(/^"+|"+$/g, "")
        .replace(/"\s*"/g, "");
      if (timingSafeEqualStrings(normalized, expectedTxtValue)) return { ok: true };
    }
  }
  return failOidc(
    400,
    "DNS_TXT_NOT_FOUND",
    `DNS TXT RECORD NOT FOUND AT ${txtHost.toUpperCase()} — ALLOW DNS TTL PROPAGATION AND RETRY`
  );
}
