import {
  getAdminDoStub,
  normalizeAppEnv,
  type CompactPolicyMapDto,
  type SignedTokenPayload,
  type WorkerEnv
} from "./types";

interface RateBucket {
  count: number;
  resetAt: number;
}

const MAX_RATE_BUCKETS = 4_096;
const MAX_WORKERS_PBKDF2_ITERATIONS = 100_000;
const rateBuckets = new Map<string, RateBucket>();
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(str: string): Uint8Array {
  const clean = str.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded =
    clean.length % 4 === 0 ? clean : clean + "=".repeat(4 - (clean.length % 4));
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export async function importHmacSigningKey(jwtSecret: string): Promise<CryptoKey> {
  const secret = jwtSecret.trim();
  if (secret.length < 16) {
    throw new Error("JWT_SECRET_NOT_CONFIGURED");
  }
  return crypto.subtle.importKey(
    "raw",
    toArrayBuffer(new TextEncoder().encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

export async function signDownLockTokenWithKey(
  payload: SignedTokenPayload,
  key: CryptoKey
): Promise<string> {
  const payloadB64 = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(payload))
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(new TextEncoder().encode(payloadB64))
  );
  return `dl_${payloadB64}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
}

export async function signDownLockToken(
  payload: SignedTokenPayload,
  jwtSecret: string
): Promise<string> {
  const key = await importHmacSigningKey(jwtSecret);
  return signDownLockTokenWithKey(payload, key);
}

export async function verifyDownLockToken(
  token: string,
  jwtSecret: string,
  nowMs = Date.now()
): Promise<SignedTokenPayload | null> {
  const secret = jwtSecret.trim();
  if (secret.length < 16 || !token.startsWith("dl_")) {
    return null;
  }
  const body = token.slice(3);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0) return null;

  const payloadB64 = body.slice(0, dotIdx);
  const sigB64 = body.slice(dotIdx + 1);

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(new TextEncoder().encode(secret)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const sigBytes = base64UrlDecode(sigB64);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(sigBytes),
      toArrayBuffer(new TextEncoder().encode(payloadB64))
    );
    if (!valid) return null;

    const parsed = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(payloadB64))
    ) as Partial<SignedTokenPayload>;

    if (parsed.role !== "crew" && parsed.role !== "admin") {
      return null;
    }
    if (typeof parsed.exp === "number" && nowMs > parsed.exp) {
      return null;
    }
    const validTyp =
      parsed.typ === "crew_invite" ||
      parsed.typ === "crew_session" ||
      parsed.typ === "admin_session"
        ? parsed.typ
        : undefined;
    return {
      role: parsed.role,
      ...(validTyp ? { typ: validTyp } : {}),
      ...(typeof parsed.env === "string" && parsed.env.trim()
        ? { env: normalizeAppEnv(parsed.env) }
        : {}),
      ...(typeof parsed.sv === "number" ? { sv: parsed.sv } : {}),
      ...(typeof parsed.g === "string" && parsed.g.trim()
        ? { g: parsed.g.trim().toUpperCase() }
        : {}),
      ...(typeof parsed.v === "number" ? { v: parsed.v } : {}),
      ...(typeof parsed.email === "string" ? { email: parsed.email } : {}),
      ...(typeof parsed.deviceId === "string" ? { deviceId: parsed.deviceId } : {}),
      iat: typeof parsed.iat === "number" ? parsed.iat : 0,
      ...(typeof parsed.exp === "number" ? { exp: parsed.exp } : {})
    };
  } catch {
    return null;
  }
}

export function isPbkdf2HashMisconfigured(storedHashSpec: string): boolean {
  const parts = storedHashSpec.trim().split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return true;
  const iterations = Number(parts[1]);
  return (
    !Number.isInteger(iterations) ||
    iterations < 10_000 ||
    iterations > MAX_WORKERS_PBKDF2_ITERATIONS
  );
}

export async function hashAdminPasswordPbkdf2(
  password: string,
  saltBytes?: Uint8Array,
  iterations = MAX_WORKERS_PBKDF2_ITERATIONS
): Promise<string> {
  if (
    !Number.isInteger(iterations) ||
    iterations < 10_000 ||
    iterations > MAX_WORKERS_PBKDF2_ITERATIONS
  ) {
    throw new Error("PBKDF2_ITERATIONS_OUT_OF_RANGE");
  }
  const salt = saltBytes ?? crypto.getRandomValues(new Uint8Array(16));
  const baseKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(new TextEncoder().encode(password)),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      iterations
    },
    baseKey,
    256
  );
  return `pbkdf2$${iterations}$${base64UrlEncode(salt)}$${base64UrlEncode(new Uint8Array(derived))}`;
}

export async function verifyAdminPasswordPbkdf2(
  password: string,
  storedHashSpec: string
): Promise<boolean> {
  if (isPbkdf2HashMisconfigured(storedHashSpec)) return false;
  const parts = storedHashSpec.trim().split("$");
  const iterations = Number(parts[1]);

  try {
    const salt = base64UrlDecode(parts[2]!);
    const expectedHash = base64UrlDecode(parts[3]!);
    const baseKey = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(new TextEncoder().encode(password)),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const actualBits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: toArrayBuffer(salt),
        iterations
      },
      baseKey,
      expectedHash.length * 8
    );
    return timingSafeEqualBytes(new Uint8Array(actualBits), expectedHash);
  } catch {
    return false;
  }
}

function decodeBase32(base32Raw: string): Uint8Array {
  const clean = base32Raw
    .trim()
    .toUpperCase()
    .replace(/[\s=-]+/g, "");
  if (!clean) return new Uint8Array(0);

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]!);
    if (idx === -1) {
      throw new Error("INVALID_BASE32");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

export async function computeTotpCode(
  base32Secret: string,
  counter: number
): Promise<string> {
  const secretBytes = decodeBase32(base32Secret);
  if (secretBytes.length === 0) {
    throw new Error("EMPTY_TOTP_SECRET");
  }

  const counterBuf = new ArrayBuffer(8);
  const view = new DataView(counterBuf);
  view.setUint32(0, Math.floor(counter / 0x100000000), false);
  view.setUint32(4, counter >>> 0, false);

  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(secretBytes),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counterBuf));
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);

  return String(binary % 1_000_000).padStart(6, "0");
}

export async function verifyTotpCodeReturningStep(
  submittedCode: string,
  base32Secret: string,
  nowMs = Date.now()
): Promise<number | null> {
  const code = submittedCode.trim();
  if (!/^\d{6}$/.test(code) || !base32Secret.trim()) {
    return null;
  }
  const currentStep = Math.floor(nowMs / 30_000);
  for (const offset of [-1, 0, 1]) {
    try {
      const step = currentStep + offset;
      const candidate = await computeTotpCode(base32Secret, step);
      if (timingSafeEqualStrings(code, candidate)) {
        return step;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function verifyTotpCode(
  submittedCode: string,
  base32Secret: string,
  nowMs = Date.now()
): Promise<boolean> {
  const step = await verifyTotpCodeReturningStep(
    submittedCode,
    base32Secret,
    nowMs
  );
  return step !== null;
}

export function isAllowedAdminEmail(emailRaw: string, env: WorkerEnv): boolean {
  const candidate = emailRaw.trim().toLowerCase();
  const rawList = (env.ADMIN_EMAILS ?? "").trim();
  if (!candidate || !rawList) return false;

  const allowed = rawList
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  let matched = false;
  for (const entry of allowed) {
    if (timingSafeEqualStrings(candidate, entry)) {
      matched = true;
    }
  }
  return matched;
}

export function resolveDedicatedAdminJwtSecret(env: WorkerEnv):
  | { readonly ok: true; readonly secret: string }
  | { readonly ok: false; readonly code: string; readonly error: string } {
  const adminSecret = (env.ADMIN_JWT_SECRET ?? "").trim();
  const crewSecret = (env.JWT_SECRET ?? "").trim();
  if (adminSecret.length < 16) {
    return {
      ok: false,
      code: "ADMIN_SECRET_UNCONFIGURED",
      error: "DEDICATED ADMIN_JWT_SECRET NOT CONFIGURED"
    };
  }
  if (crewSecret && timingSafeEqualStrings(adminSecret, crewSecret)) {
    return {
      ok: false,
      code: "ADMIN_SECRET_UNCONFIGURED",
      error: "ADMIN_JWT_SECRET MUST BE DISTINCT FROM JWT_SECRET"
    };
  }
  return { ok: true, secret: adminSecret };
}

export function evaluateGroupTokenAccess(
  policyMap: CompactPolicyMapDto,
  tokenGroupId: string | undefined,
  tokenVersion: number | undefined,
  nowMs = Date.now()
):
  | {
      readonly ok: true;
      readonly groupId: string;
      readonly isGrace: boolean;
      readonly graceExpiresAt: number | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    } {
  if (policyMap.unavailable) {
    return { ok: false, status: 503, code: "AUTH_UNAVAILABLE", error: "CREW POLICY TEMPORARILY UNAVAILABLE" };
  }
  const resolvedGroupId = tokenGroupId?.trim().toUpperCase() || policyMap.defaultGroupId;
  const policy = resolvedGroupId ? policyMap.groups[resolvedGroupId] : undefined;
  if (!policy) {
    return { ok: false, status: 403, code: "CREW_TOKEN_INVALID", error: "INVALID CREW ACCESS TOKEN" };
  }
  if (policy.status === "SUSPENDED") {
    return { ok: false, status: 403, code: "CREW_GROUP_SUSPENDED", error: "CREW ACCESS SUSPENDED" };
  }
  if (policy.status !== "ACTIVE") {
    return { ok: false, status: 403, code: "CREW_TOKEN_REVOKED", error: "CREW ACCESS REVOKED" };
  }
  const ver = tokenVersion ?? 1;
  if (ver === policy.activeVersion) {
    return { ok: true, groupId: policy.groupId, isGrace: false, graceExpiresAt: null };
  }
  if (policy.graceVersion !== null && ver === policy.graceVersion && policy.graceExpiresAt !== null && nowMs < policy.graceExpiresAt) {
    return { ok: true, groupId: policy.groupId, isGrace: true, graceExpiresAt: policy.graceExpiresAt };
  }
  return { ok: false, status: 403, code: "CREW_TOKEN_REVOKED", error: "CREW QR ROTATED — SCAN UPDATED CREW QR" };
}

export async function verifyCrewRequest(
  request: Request,
  url: URL,
  env: WorkerEnv,
  policyMap: CompactPolicyMapDto,
  nowMs = Date.now()
): Promise<
  | {
      readonly ok: true;
      readonly payload: SignedTokenPayload;
      readonly groupId: string;
      readonly isGrace: boolean;
      readonly graceExpiresAt: number | null;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    }
> {
  const secret = (env.JWT_SECRET ?? "").trim();
  if (secret.length < 16) {
    return {
      ok: false,
      status: 503,
      code: "AUTH_UNCONFIGURED",
      error: "CREW AUTHENTICATION NOT CONFIGURED"
    };
  }

  if (url.searchParams.has("token")) {
    return {
      ok: false,
      status: 401,
      code: "CREW_QUERY_TOKEN_FORBIDDEN",
      error: "QUERY TOKEN FORBIDDEN — USE HEADER AUTH"
    };
  }

  const rawToken = request.headers.get("X-DownLock-Crew-Token")?.trim() ?? "";

  if (!rawToken) {
    return {
      ok: false,
      status: 401,
      code: "CREW_TOKEN_MISSING",
      error: "CREW INVITE QR REQUIRED"
    };
  }

  const verified = await verifyDownLockToken(rawToken, secret, nowMs);
  if (!verified || verified.role !== "crew") {
    return {
      ok: false,
      status: 403,
      code: "CREW_TOKEN_INVALID",
      error: "INVALID CREW ACCESS TOKEN"
    };
  }

  const expectedEnv = normalizeAppEnv(env.APP_ENV);
  if (verified.env && verified.env !== expectedEnv) {
    return {
      ok: false,
      status: 403,
      code: "CREW_TOKEN_INVALID",
      error: "CROSS-ENVIRONMENT CREW TOKEN REJECTED"
    };
  }

  if (verified.typ !== "crew_session") {
    return {
      ok: false,
      status: 403,
      code: "CREW_INVITE_NOT_SESSION",
      error: "CREW SESSION UPGRADE REQUIRED — RE-SCAN CREW QR"
    };
  }

  const pinnedDeviceId =
    typeof verified.deviceId === "string" ? verified.deviceId.trim() : "";
  if (
    pinnedDeviceId.length < 3 ||
    typeof verified.exp !== "number" ||
    nowMs > verified.exp
  ) {
    return {
      ok: false,
      status: 403,
      code: "CREW_TOKEN_INVALID",
      error: "INVALID OR EXPIRED CREW SESSION"
    };
  }

  const groupCheck = evaluateGroupTokenAccess(
    policyMap,
    verified.g,
    verified.v,
    nowMs
  );
  if (!groupCheck.ok) {
    return groupCheck;
  }

  return {
    ok: true,
    payload: verified,
    groupId: groupCheck.groupId,
    isGrace: groupCheck.isGrace,
    graceExpiresAt: groupCheck.graceExpiresAt
  };
}

export async function verifyAdminRequest(
  request: Request,
  env: WorkerEnv,
  nowMs = Date.now()
): Promise<
  | { readonly ok: true; readonly email: string }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const secretCheck = resolveDedicatedAdminJwtSecret(env);
  if (!secretCheck.ok) {
    return {
      ok: false,
      status: 503,
      code: secretCheck.code,
      error: secretCheck.error
    };
  }

  const token = request.headers.get("X-DownLock-Admin-Token")?.trim() ?? "";
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: "ADMIN_TOKEN_MISSING",
      error: "ADMIN SESSION REQUIRED"
    };
  }

  const payload = await verifyDownLockToken(token, secretCheck.secret, nowMs);
  const expectedEnv = normalizeAppEnv(env.APP_ENV);
  if (
    !payload ||
    payload.role !== "admin" ||
    typeof payload.exp !== "number" ||
    nowMs > payload.exp ||
    (payload.env && payload.env !== expectedEnv) ||
    !payload.email ||
    !isAllowedAdminEmail(payload.email, env)
  ) {
    return {
      ok: false,
      status: 403,
      code: "ADMIN_TOKEN_INVALID",
      error: "UNAUTHORIZED ADMIN SESSION"
    };
  }

  try {
    const adminStub = getAdminDoStub(env);
    const stateRes = await adminStub.fetch("https://internal/admin-auth/state");
    if (!stateRes.ok) {
      return {
        ok: false,
        status: 503,
        code: "ADMIN_AUTH_UNAVAILABLE",
        error: "ADMIN SESSION STORE UNAVAILABLE"
      };
    }
    const stateJson = (await stateRes.json()) as { sessionVersion?: number };
    const activeSv = Math.max(1, Number(stateJson.sessionVersion) || 1);
    if ((payload.sv ?? 1) !== activeSv) {
      return {
        ok: false,
        status: 403,
        code: "ADMIN_TOKEN_REVOKED",
        error: "ADMIN SESSION LOCKED OR EXPIRED"
      };
    }
  } catch {
    return {
      ok: false,
      status: 503,
      code: "ADMIN_AUTH_UNAVAILABLE",
      error: "ADMIN SESSION STORE UNAVAILABLE"
    };
  }

  return { ok: true, email: payload.email };
}

function enforceRateBucketsBound(nowMs: number): void {
  if (rateBuckets.size < MAX_RATE_BUCKETS) return;
  for (const [k, v] of rateBuckets.entries()) {
    if (nowMs >= v.resetAt) rateBuckets.delete(k);
  }
  while (rateBuckets.size >= MAX_RATE_BUCKETS) {
    const oldestKey = rateBuckets.keys().next().value;
    if (!oldestKey) break;
    rateBuckets.delete(oldestKey);
  }
}

export function checkEdgeRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs = 60_000,
  nowMs = Date.now()
): boolean {
  const existing = rateBuckets.get(bucketKey);
  if (!existing || nowMs >= existing.resetAt) {
    rateBuckets.delete(bucketKey);
    enforceRateBucketsBound(nowMs);
    rateBuckets.set(bucketKey, { count: 1, resetAt: nowMs + windowMs });
    return true;
  }
  if (existing.count >= maxRequests) {
    return false;
  }
  existing.count += 1;
  rateBuckets.delete(bucketKey);
  rateBuckets.set(bucketKey, existing);
  return true;
}

export function isRateBucketExhausted(
  bucketKey: string,
  maxFailures: number,
  nowMs = Date.now()
): boolean {
  const existing = rateBuckets.get(bucketKey);
  if (!existing || nowMs >= existing.resetAt) return false;
  return existing.count >= maxFailures;
}

export function recordRateBucketFailure(
  bucketKey: string,
  windowMs: number,
  nowMs = Date.now()
): void {
  const existing = rateBuckets.get(bucketKey);
  if (!existing || nowMs >= existing.resetAt) {
    rateBuckets.delete(bucketKey);
    enforceRateBucketsBound(nowMs);
    rateBuckets.set(bucketKey, { count: 1, resetAt: nowMs + windowMs });
    return;
  }
  existing.count += 1;
  rateBuckets.delete(bucketKey);
  rateBuckets.set(bucketKey, existing);
}

export function clearEdgeRateLimitsForTests(): void {
  rateBuckets.clear();
}
