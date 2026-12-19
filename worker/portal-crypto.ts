import {
  base64UrlDecode,
  base64UrlEncode,
  encodeBase32,
  sha256HexWebCrypto,
  timingSafeEqualStrings,
  toArrayBuffer
} from "./auth-crypto";
import type { WorkerEnv } from "./types";

const PORTAL_ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generatePortalOpaqueId(prefix: string, len = 10): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = `${prefix}_`;
  for (let i = 0; i < len; i++) {
    out += PORTAL_ID_ALPHABET[bytes[i]! & 31]!;
  }
  return out;
}

export function resolveDedicatedPortalJwtSecret(
  env: WorkerEnv
):
  | { readonly ok: true; readonly secret: string }
  | { readonly ok: false; readonly code: string; readonly error: string } {
  const portalSecret = (env.PORTAL_JWT_SECRET ?? "").trim();
  const crewSecret = (env.JWT_SECRET ?? "").trim();
  const adminSecret = (env.ADMIN_JWT_SECRET ?? "").trim();

  if (portalSecret.length < 16) {
    return {
      ok: false,
      code: "PORTAL_SECRET_UNCONFIGURED",
      error: "DEDICATED PORTAL_JWT_SECRET NOT CONFIGURED"
    };
  }
  if (
    (crewSecret && timingSafeEqualStrings(portalSecret, crewSecret)) ||
    (adminSecret && timingSafeEqualStrings(portalSecret, adminSecret))
  ) {
    return {
      ok: false,
      code: "PORTAL_SECRET_UNCONFIGURED",
      error: "PORTAL_JWT_SECRET MUST BE DISTINCT FROM JWT_SECRET AND ADMIN_JWT_SECRET"
    };
  }
  return { ok: true, secret: portalSecret };
}

export async function resolveSsoEncryptionKey(
  env: WorkerEnv
): Promise<
  | { readonly ok: true; readonly key: CryptoKey }
  | { readonly ok: false; readonly code: string; readonly error: string }
> {
  const raw = (env.SSO_ENCRYPTION_KEY ?? "").trim();
  if (!raw) {
    return {
      ok: false,
      code: "SSO_KEY_UNCONFIGURED",
      error: "SSO_ENCRYPTION_KEY NOT CONFIGURED"
    };
  }
  try {
    const decoded = base64UrlDecode(raw);
    if (decoded.byteLength !== 32) {
      return {
        ok: false,
        code: "SSO_KEY_MISCONFIGURED",
        error: "SSO_ENCRYPTION_KEY MUST DECODE TO EXACTLY 32 BYTES"
      };
    }
    const key = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(decoded),
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"]
    );
    decoded.fill(0);
    return { ok: true, key };
  } catch {
    return {
      ok: false,
      code: "SSO_KEY_MISCONFIGURED",
      error: "SSO_ENCRYPTION_KEY INVALID BASE64"
    };
  }
}

export async function encryptAesGcmAtRest(
  plaintextBytes: Uint8Array,
  aesKey: CryptoKey,
  aadText: string
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(aadText);
  const cipherBuf = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad)
    },
    aesKey,
    toArrayBuffer(plaintextBytes)
  );
  return `v1.${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipherBuf))}`;
}

export async function decryptAesGcmAtRest(
  envelope: string,
  aesKey: CryptoKey,
  aadText: string
): Promise<Uint8Array> {
  const parts = envelope.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("INVALID_AES_ENVELOPE");
  }
  const iv = base64UrlDecode(parts[1]!);
  const cipherBytes = base64UrlDecode(parts[2]!);
  if (iv.byteLength !== 12 || cipherBytes.byteLength < 17) {
    throw new Error("INVALID_AES_ENVELOPE_BYTES");
  }
  const aad = new TextEncoder().encode(aadText);
  const plainBuf = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad)
    },
    aesKey,
    toArrayBuffer(cipherBytes)
  );
  return new Uint8Array(plainBuf);
}

export function buildTotpAad(orgId: string, userId: string): string {
  return `downlock-portal-totp:v1:${orgId.trim().toUpperCase()}:${userId.trim()}`;
}

export function buildOrgSigningKeyAad(orgId: string, keyId: string): string {
  return `downlock-org-ecdsa-p256:v1:${orgId.trim().toUpperCase()}:${keyId.trim().toUpperCase()}`;
}

export function buildOrgSsoSecretAad(orgId: string): string {
  return `downlock-org-sso-secret:v1:${orgId.trim().toUpperCase()}`;
}

export function buildSsoTxnCookieAad(): string {
  return "downlock-sso-txn-cookie:v1";
}

export function generatePortalTotpSecretBase32(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return encodeBase32(bytes);
}

export function generatePortalInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `dlinv_${base64UrlEncode(bytes)}`;
}

export async function hashPortalInviteToken(rawToken: string): Promise<string> {
  return sha256HexWebCrypto(`downlock-portal-invite:v1:${rawToken.trim()}`);
}

export function buildCanonicalOrgAuditSigningMessage(params: {
  readonly orgId: string;
  readonly keyId: string;
  readonly packId: string;
  readonly version: string;
  readonly canonicalSha256: string;
}): Uint8Array {
  const payload = JSON.stringify({
    domain: "downlock_pack_org_sig_v1",
    orgId: params.orgId.trim().toUpperCase(),
    keyId: params.keyId.trim().toUpperCase(),
    packId: params.packId.trim(),
    version: params.version.trim(),
    canonicalSha256: params.canonicalSha256.trim().toLowerCase()
  });
  return new TextEncoder().encode(payload);
}

export async function generateWrappedOrgEcdsaKeypair(
  aesKey: CryptoKey,
  orgId: string,
  keyId = generatePortalOpaqueId("KEY", 8)
): Promise<{
  readonly keyId: string;
  readonly publicKeySpkiB64: string;
  readonly encryptedPrivateKeyPkcs8: string;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify"
  ])) as CryptoKeyPair;
  const [spkiBuf, pkcs8Buf] = await Promise.all([
    crypto.subtle.exportKey("spki", pair.publicKey) as Promise<ArrayBuffer>,
    crypto.subtle.exportKey("pkcs8", pair.privateKey) as Promise<ArrayBuffer>
  ]);
  const pkcs8Bytes = new Uint8Array(pkcs8Buf);
  try {
    const encryptedPrivateKeyPkcs8 = await encryptAesGcmAtRest(
      pkcs8Bytes,
      aesKey,
      buildOrgSigningKeyAad(orgId, keyId)
    );
    return {
      keyId,
      publicKeySpkiB64: base64UrlEncode(new Uint8Array(spkiBuf)),
      encryptedPrivateKeyPkcs8
    };
  } finally {
    pkcs8Bytes.fill(0);
  }
}

export async function signCanonicalPackAuditEcdsa(params: {
  readonly encryptedPkcs8: string;
  readonly aesKey: CryptoKey;
  readonly orgId: string;
  readonly keyId: string;
  readonly packId: string;
  readonly version: string;
  readonly canonicalSha256: string;
}): Promise<string> {
  const pkcs8Bytes = await decryptAesGcmAtRest(
    params.encryptedPkcs8,
    params.aesKey,
    buildOrgSigningKeyAad(params.orgId, params.keyId)
  );
  let privateKey: CryptoKey;
  try {
    privateKey = await crypto.subtle.importKey(
      "pkcs8",
      toArrayBuffer(pkcs8Bytes),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
  } finally {
    pkcs8Bytes.fill(0);
  }
  const msgBytes = buildCanonicalOrgAuditSigningMessage(params);
  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    toArrayBuffer(msgBytes)
  );
  return base64UrlEncode(new Uint8Array(sigBuf));
}

export async function verifyCanonicalPackAuditEcdsa(params: {
  readonly publicKeySpkiB64: string;
  readonly signatureB64: string;
  readonly orgId: string;
  readonly keyId: string;
  readonly packId: string;
  readonly version: string;
  readonly canonicalSha256: string;
}): Promise<boolean> {
  try {
    const spkiBytes = base64UrlDecode(params.publicKeySpkiB64);
    const sigBytes = base64UrlDecode(params.signatureB64);
    if (sigBytes.byteLength !== 64) return false;
    const pubKey = await crypto.subtle.importKey(
      "spki",
      toArrayBuffer(spkiBytes),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const msgBytes = buildCanonicalOrgAuditSigningMessage(params);
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pubKey,
      toArrayBuffer(sigBytes),
      toArrayBuffer(msgBytes)
    );
  } catch {
    return false;
  }
}
