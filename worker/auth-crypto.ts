import {
  normalizeAppEnv,
  type CrewSpaceType,
  type PassType,
  type PortalRole,
  type SignedTokenPayload
} from "./types";

export const MAX_WORKERS_PBKDF2_ITERATIONS = 100_000;
export const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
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

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export async function sha256HexWebCrypto(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    toArrayBuffer(new TextEncoder().encode(input))
  );
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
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

    if (
      parsed.role !== "crew" &&
      parsed.role !== "admin" &&
      parsed.role !== "portal"
    ) {
      return null;
    }
    if (typeof parsed.exp === "number" && nowMs > parsed.exp) {
      return null;
    }
    const validTyp =
      parsed.typ === "crew_invite" ||
      parsed.typ === "crew_session" ||
      parsed.typ === "admin_session" ||
      parsed.typ === "portal_session"
        ? parsed.typ
        : undefined;
    const validPortalRole: PortalRole | undefined =
      parsed.pRole === "ORG_ADMIN" ||
      parsed.pRole === "STATION_ADMIN" ||
      parsed.pRole === "PACK_AUDITOR"
        ? parsed.pRole
        : undefined;
    const validPassType: PassType | undefined =
      parsed.passType === "AUTO_TRIAL" ||
      parsed.passType === "INDIVIDUAL" ||
      parsed.passType === "SPONSORED"
        ? parsed.passType
        : undefined;
    const validSpaceType: CrewSpaceType | undefined =
      parsed.spaceType === "PERSONAL" ||
      parsed.spaceType === "BYOP" ||
      parsed.spaceType === "SPONSORED"
        ? parsed.spaceType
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
      ...(typeof parsed.passId === "string" && parsed.passId.trim()
        ? { passId: parsed.passId.trim().toUpperCase() }
        : {}),
      ...(typeof parsed.passVer === "number" ? { passVer: parsed.passVer } : {}),
      ...(validPassType ? { passType: validPassType } : {}),
      ...(typeof parsed.spaceId === "string" && parsed.spaceId.trim()
        ? { spaceId: parsed.spaceId.trim() }
        : {}),
      ...(typeof parsed.spaceVer === "number" ? { spaceVer: parsed.spaceVer } : {}),
      ...(validSpaceType ? { spaceType: validSpaceType } : {}),
      ...(typeof parsed.uid === "string" && parsed.uid.trim()
        ? { uid: parsed.uid.trim() }
        : {}),
      ...(typeof parsed.orgId === "string" && parsed.orgId.trim()
        ? { orgId: parsed.orgId.trim().toUpperCase() }
        : {}),
      ...(validPortalRole ? { pRole: validPortalRole } : {}),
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

export function encodeBase32(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 31]!;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return out;
}

export function decodeBase32(base32Raw: string): Uint8Array {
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
