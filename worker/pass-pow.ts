import { z } from "zod";
import {
  base64UrlDecode,
  base64UrlEncode,
  sha256HexWebCrypto,
  toArrayBuffer
} from "./auth-crypto";
import {
  DEV_ANCHOR_MAX_AGE_SEC,
  PASS_LINK_TTL_MS,
  normalizeAppEnv
} from "./types";

export const DEFAULT_POW_DIFFICULTY = 14;
export const POW_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const DEV_ANCHOR_COOKIE_NAME = "dl_dev_anchor";

export const PowSolutionSchema = z.object({
  challengeId: z.string().regex(/^ch_[0-9a-f]{32}$/i),
  salt: z.string().min(16).max(64),
  difficulty: z.number().int().min(8).max(24),
  expiresAt: z.number().int().positive(),
  sig: z.string().min(20).max(128),
  nonce: z.string().min(1).max(128)
});

export type PowSolutionInput = z.infer<typeof PowSolutionSchema>;

export interface PowChallengeDto {
  readonly challengeId: string;
  readonly salt: string;
  readonly difficulty: number;
  readonly expiresAt: number;
  readonly sig: string;
}

const usedPowIsolateMap = new Map<string, number>();

export function clearPowIsolateCacheForTests(): void {
  usedPowIsolateMap.clear();
}

function prunePowIsolateMap(nowMs: number): void {
  if (usedPowIsolateMap.size < 2_048) return;
  for (const [id, exp] of usedPowIsolateMap.entries()) {
    if (nowMs > exp) usedPowIsolateMap.delete(id);
  }
}

export function markPowChallengeUsedInIsolate(
  challengeId: string,
  expiresAt: number,
  nowMs = Date.now()
): void {
  prunePowIsolateMap(nowMs);
  usedPowIsolateMap.set(challengeId, expiresAt);
}

async function importHmacKey(
  secret: string,
  usage: "sign" | "verify"
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    toArrayBuffer(new TextEncoder().encode(secret.trim())),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage]
  );
}

function randomHex(byteLen: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLen));
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

export function hasLeadingZeroBits(digest: Uint8Array, bits: number): boolean {
  const fullBytes = Math.floor(bits / 8);
  const remBits = bits % 8;
  for (let i = 0; i < fullBytes; i++) {
    if (digest[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = (0xff << (8 - remBits)) & 0xff;
    if (((digest[fullBytes] ?? 0xff) & mask) !== 0) return false;
  }
  return true;
}

export async function issuePowChallenge(
  jwtSecret: string,
  appEnv?: string,
  difficulty = DEFAULT_POW_DIFFICULTY,
  nowMs = Date.now()
): Promise<PowChallengeDto> {
  const challengeId = `ch_${randomHex(16)}`;
  const salt = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const expiresAt = nowMs + POW_CHALLENGE_TTL_MS;
  const envSlug = normalizeAppEnv(appEnv);
  const canonical = `downlock-pow:v1:${envSlug}:${challengeId}:${salt}:${difficulty}:${expiresAt}`;
  const key = await importHmacKey(jwtSecret, "sign");
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(new TextEncoder().encode(canonical))
  );
  return {
    challengeId,
    salt,
    difficulty,
    expiresAt,
    sig: base64UrlEncode(new Uint8Array(sigBuf))
  };
}

export async function verifyPowSolutionStateless(
  input: PowSolutionInput,
  jwtSecret: string,
  appEnv?: string,
  nowMs = Date.now()
): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  if (nowMs > input.expiresAt) {
    return {
      ok: false,
      status: 400,
      code: "POW_CHALLENGE_EXPIRED",
      error: "VERIFICATION CHALLENGE EXPIRED — RETRY"
    };
  }
  const usedExp = usedPowIsolateMap.get(input.challengeId);
  if (usedExp !== undefined && nowMs <= usedExp) {
    return {
      ok: false,
      status: 409,
      code: "POW_CHALLENGE_REPLAYED",
      error: "VERIFICATION CHALLENGE ALREADY USED"
    };
  }

  try {
    const envSlug = normalizeAppEnv(appEnv);
    const canonical = `downlock-pow:v1:${envSlug}:${input.challengeId}:${input.salt}:${input.difficulty}:${input.expiresAt}`;
    const key = await importHmacKey(jwtSecret, "verify");
    const sigBytes = base64UrlDecode(input.sig);
    const validSig = await crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(sigBytes),
      toArrayBuffer(new TextEncoder().encode(canonical))
    );
    if (!validSig) {
      return {
        ok: false,
        status: 403,
        code: "POW_CHALLENGE_INVALID",
        error: "INVALID VERIFICATION CHALLENGE"
      };
    }

    const attempt = `${input.challengeId}:${input.salt}:${input.nonce}`;
    const digestBuf = await crypto.subtle.digest(
      "SHA-256",
      toArrayBuffer(new TextEncoder().encode(attempt))
    );
    if (!hasLeadingZeroBits(new Uint8Array(digestBuf), input.difficulty)) {
      return {
        ok: false,
        status: 403,
        code: "POW_SOLUTION_INVALID",
        error: "INVALID PROOF OF WORK SOLUTION"
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 403,
      code: "POW_CHALLENGE_INVALID",
      error: "INVALID VERIFICATION CHALLENGE"
    };
  }
}

export async function solvePowChallengeForClient(challenge: {
  readonly challengeId: string;
  readonly salt: string;
  readonly difficulty: number;
}): Promise<string> {
  const enc = new TextEncoder();
  const prefix = `${challenge.challengeId}:${challenge.salt}:`;
  for (let n = 0; n < 5_000_000; n++) {
    const nonce = n.toString(36);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      toArrayBuffer(enc.encode(prefix + nonce))
    );
    if (hasLeadingZeroBits(new Uint8Array(digest), challenge.difficulty)) {
      return nonce;
    }
  }
  throw new Error("POW_SOLVE_EXHAUSTED");
}

export function formatDevAnchorSetCookie(token: string): string {
  return `${DEV_ANCHOR_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=${DEV_ANCHOR_MAX_AGE_SEC}`;
}

export async function mintDevAnchorCookie(
  jwtSecret: string,
  appEnv?: string,
  nowMs = Date.now()
): Promise<{
  readonly token: string;
  readonly anchorHash: string;
  readonly setCookie: string;
}> {
  const aid = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const envSlug = normalizeAppEnv(appEnv);
  const payloadB64 = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({ typ: "dev_anchor", env: envSlug, aid, iat: nowMs })
    )
  );
  const key = await importHmacKey(jwtSecret, "sign");
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(new TextEncoder().encode(payloadB64))
  );
  const token = `dla_${payloadB64}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
  const anchorHash = await sha256HexWebCrypto(`downlock-dev-anchor:v1:${aid}`);
  return {
    token,
    anchorHash,
    setCookie: formatDevAnchorSetCookie(token)
  };
}

export async function extractAndVerifyDevAnchor(
  request: Request,
  jwtSecret: string,
  appEnv?: string
): Promise<
  | {
      readonly ok: true;
      readonly token: string;
      readonly anchorHash: string;
      readonly setCookie: string;
    }
  | { readonly ok: false }
> {
  const cookieHeader = request.headers.get("Cookie") ?? "";
  if (!cookieHeader) return { ok: false };

  let rawToken = "";
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim();
    if (k === DEV_ANCHOR_COOKIE_NAME) {
      rawToken = part.slice(eqIdx + 1).trim();
      break;
    }
  }
  if (!rawToken.startsWith("dla_")) return { ok: false };

  const body = rawToken.slice(4);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0) return { ok: false };
  const payloadB64 = body.slice(0, dotIdx);
  const sigB64 = body.slice(dotIdx + 1);

  try {
    const key = await importHmacKey(jwtSecret, "verify");
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(base64UrlDecode(sigB64)),
      toArrayBuffer(new TextEncoder().encode(payloadB64))
    );
    if (!valid) return { ok: false };

    const parsed = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(payloadB64))
    ) as { typ?: string; env?: string; aid?: string };
    const expectedEnv = normalizeAppEnv(appEnv);
    if (
      parsed.typ !== "dev_anchor" ||
      !parsed.aid ||
      parsed.aid.length < 16 ||
      (parsed.env && normalizeAppEnv(parsed.env) !== expectedEnv)
    ) {
      return { ok: false };
    }
    const anchorHash = await sha256HexWebCrypto(
      `downlock-dev-anchor:v1:${parsed.aid}`
    );
    return {
      ok: true,
      token: rawToken,
      anchorHash,
      setCookie: formatDevAnchorSetCookie(rawToken)
    };
  } catch {
    return { ok: false };
  }
}

export async function mintPassLinkQrPayload(
  passId: string,
  jwtSecret: string,
  appEnv?: string,
  nowMs = Date.now()
): Promise<{
  readonly qrPayload: string;
  readonly tokenHash: string;
  readonly expiresAt: number;
}> {
  const t = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const exp = nowMs + PASS_LINK_TTL_MS;
  const envSlug = normalizeAppEnv(appEnv);
  const canonical = `downlock-pass-link:v1:${envSlug}:${passId}:${t}:${exp}`;
  const key = await importHmacKey(jwtSecret, "sign");
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(new TextEncoder().encode(canonical))
  );
  const sig = base64UrlEncode(new Uint8Array(sigBuf));
  const encoded = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify({ p: passId, t, exp, sig }))
  );
  const tokenHash = await sha256HexWebCrypto(`downlock-pass-link-hash:v1:${t}`);
  return {
    qrPayload: `DLPASS1:${encoded}`,
    tokenHash,
    expiresAt: exp
  };
}

export async function verifyPassLinkQrPayload(
  rawQr: string,
  jwtSecret: string,
  appEnv?: string,
  nowMs = Date.now()
): Promise<
  | {
      readonly ok: true;
      readonly passId: string;
      readonly tokenHash: string;
      readonly expiresAt: number;
    }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> {
  const trimmed = rawQr.trim();
  if (!trimmed.startsWith("DLPASS1:")) {
    return {
      ok: false,
      status: 400,
      code: "PASS_LINK_INVALID",
      error: "INVALID DLPASS1 LINK QR"
    };
  }
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(trimmed.slice("DLPASS1:".length)))
    ) as { p?: string; t?: string; exp?: number; sig?: string };
    if (
      typeof parsed.p !== "string" ||
      typeof parsed.t !== "string" ||
      typeof parsed.exp !== "number" ||
      typeof parsed.sig !== "string"
    ) {
      return {
        ok: false,
        status: 400,
        code: "PASS_LINK_INVALID",
        error: "INVALID DLPASS1 LINK QR"
      };
    }
    const envSlug = normalizeAppEnv(appEnv);
    const canonical = `downlock-pass-link:v1:${envSlug}:${parsed.p}:${parsed.t}:${parsed.exp}`;
    const key = await importHmacKey(jwtSecret, "verify");
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      toArrayBuffer(base64UrlDecode(parsed.sig)),
      toArrayBuffer(new TextEncoder().encode(canonical))
    );
    if (!valid) {
      return {
        ok: false,
        status: 403,
        code: "PASS_LINK_INVALID",
        error: "INVALID DLPASS1 SIGNATURE"
      };
    }
    if (nowMs > parsed.exp) {
      return {
        ok: false,
        status: 403,
        code: "PASS_LINK_EXPIRED",
        error: "DEVICE LINK QR EXPIRED — GENERATE A NEW QR"
      };
    }
    const tokenHash = await sha256HexWebCrypto(
      `downlock-pass-link-hash:v1:${parsed.t}`
    );
    return {
      ok: true,
      passId: parsed.p.trim().toUpperCase(),
      tokenHash,
      expiresAt: parsed.exp
    };
  } catch {
    return {
      ok: false,
      status: 400,
      code: "PASS_LINK_INVALID",
      error: "INVALID DLPASS1 LINK QR"
    };
  }
}

export async function mintSpaceInviteSecretAndQr(
  spaceId: string,
  spaceVer: number
): Promise<{ readonly qrPayload: string; readonly inviteHash: string }> {
  const k = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const inviteHash = await sha256HexWebCrypto(
    `downlock-space-invite:v1:${spaceId}:${k}`
  );
  const encoded = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify({ s: spaceId, v: spaceVer, k }))
  );
  return {
    qrPayload: `DLSPACE1:${encoded}`,
    inviteHash
  };
}

export async function unpackSpaceInviteQrPayload(rawQr: string): Promise<
  | {
      readonly ok: true;
      readonly spaceId: string;
      readonly spaceVer: number;
      readonly inviteHash: string;
    }
  | { readonly ok: false }
> {
  const trimmed = rawQr.trim();
  if (!trimmed.startsWith("DLSPACE1:")) return { ok: false };
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(trimmed.slice("DLSPACE1:".length)))
    ) as { s?: unknown; v?: unknown; k?: unknown };
    const spaceId =
      typeof parsed.s === "string" ? parsed.s.trim().toUpperCase() : "";
    const spaceVer = Number(parsed.v);
    const k = typeof parsed.k === "string" ? parsed.k.trim() : "";
    if (
      !/^SPC_[A-Z0-9]{6,16}$/.test(spaceId) ||
      !Number.isInteger(spaceVer) ||
      spaceVer < 1 ||
      k.length < 12
    ) {
      return { ok: false };
    }
    const inviteHash = await sha256HexWebCrypto(
      `downlock-space-invite:v1:${spaceId}:${k}`
    );
    return { ok: true, spaceId, spaceVer, inviteHash };
  } catch {
    return { ok: false };
  }
}
