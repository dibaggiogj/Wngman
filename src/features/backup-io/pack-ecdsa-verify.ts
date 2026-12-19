import { sanitizeOptionalPackName } from "@entities/profile/company-pack-prefs";
import type {
  ValidatedFleetRosterEntry,
  ValidatedPackAuditApproval
} from "@features/backup-io/pack-etops-roster";
import { IDB_STORES } from "@shared/config/constants";
import { sortFleetCodes } from "@shared/config/fleets";
import { sha256Hex } from "@shared/lib/format";
import { idbGet, idbPut } from "@shared/storage/idb";

export const COMPANY_ORG_TRUST_IDB_KEY = "company_org_trust_v1" as const;

export interface TrustedOrgPublicSigningKey {
  readonly keyId: string;
  readonly publicKeySpkiB64: string;
  readonly createdAt: number;
  readonly retiredAt?: number | null;
}

export interface TrustedOrgSigningPolicy {
  readonly orgId: string;
  readonly orgName: string;
  readonly packReleasePolicy: "STRICT_QA_AUDIT" | "STREAMLINED";
  readonly activeKey: TrustedOrgPublicSigningKey | null;
  readonly retiredKeys: readonly TrustedOrgPublicSigningKey[];
}

function sanitizeKey(raw: unknown): TrustedOrgPublicSigningKey | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const keyId = String(o.keyId ?? "")
    .trim()
    .toUpperCase();
  const spki = String(o.publicKeySpkiB64 ?? "").trim();
  if (!/^KEY_[A-Z0-9]{4,24}$/.test(keyId) || spki.length < 40 || spki.length > 512) return null;
  return {
    keyId,
    publicKeySpkiB64: spki,
    createdAt:
      typeof o.createdAt === "number" && Number.isFinite(o.createdAt) ? Math.floor(o.createdAt) : 0,
    ...(typeof o.retiredAt === "number" && Number.isFinite(o.retiredAt)
      ? { retiredAt: Math.floor(o.retiredAt) }
      : {})
  };
}

export function sanitizeTrustedOrgSigningPolicy(raw: unknown): TrustedOrgSigningPolicy | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const orgId = String(o.orgId ?? "")
    .trim()
    .toUpperCase();
  const orgName = sanitizeOptionalPackName(o.orgName) ?? "";
  if (!/^ORG_[A-Z0-9]{4,24}$/.test(orgId) || !orgName) return null;
  const activeKey = sanitizeKey(o.activeKey);
  const retiredKeys: TrustedOrgPublicSigningKey[] = [];
  if (Array.isArray(o.retiredKeys)) {
    for (const item of o.retiredKeys) {
      const k = sanitizeKey(item);
      if (k && k.keyId !== activeKey?.keyId) retiredKeys.push(k);
      if (retiredKeys.length >= 16) break;
    }
  }
  return {
    orgId,
    orgName,
    packReleasePolicy: o.packReleasePolicy === "STREAMLINED" ? "STREAMLINED" : "STRICT_QA_AUDIT",
    activeKey,
    retiredKeys
  };
}

export async function loadTrustedOrgSigningPolicy(): Promise<TrustedOrgSigningPolicy | null> {
  const rec = await idbGet<{ readonly orgTrust?: unknown }>(
    IDB_STORES.PROFILE_PREFS,
    COMPANY_ORG_TRUST_IDB_KEY
  );
  return sanitizeTrustedOrgSigningPolicy(rec?.orgTrust);
}

export async function syncTrustedOrgSigningPolicy(
  rawOrgTrust: unknown
): Promise<TrustedOrgSigningPolicy | null> {
  const orgTrust = sanitizeTrustedOrgSigningPolicy(rawOrgTrust);
  await idbPut(IDB_STORES.PROFILE_PREFS, {
    key: COMPANY_ORG_TRUST_IDB_KEY,
    orgTrust,
    updatedAt: Date.now()
  });
  return orgTrust;
}

export interface CanonicalChangelogEntryInput {
  readonly version: string;
  readonly compiledAt: string;
  readonly previousVersion: string | null;
  readonly releaseNotes?: string | undefined;
  readonly auditApproval?: unknown;
  readonly counts: {
    readonly added: number;
    readonly updated: number;
    readonly retired: number;
  };
  readonly items: readonly {
    readonly id: string;
    readonly change: string;
    readonly category: string;
    readonly label: string;
    readonly detail?: string | undefined;
    readonly fleets?: readonly string[] | undefined;
    readonly stations?: readonly string[] | undefined;
  }[];
}

export const CANONICAL_PACK_DIGEST_SCHEMA = "downlock_pack_canonical_digest_v1" as const;

export const ORG_AUDIT_SIGNATURE_DOMAIN = "downlock_pack_org_sig_v1" as const;

export interface CanonicalBinaryEntryDigest {
  readonly packItemId: string;
  readonly kind: "pdf" | "image" | "card";
  readonly zipEntryPath: string;
  readonly sha256: string;
  readonly byteLength: number;
}

export interface OfflineOrgPackVerificationResult {
  readonly verified: boolean;
  readonly orgId: string | null;
  readonly orgName: string | null;
  readonly keyId: string | null;
  readonly trustBannerText: string | null;
}

export const UNVERIFIED_ORG_PACK_RESULT: OfflineOrgPackVerificationResult = {
  verified: false,
  orgId: null,
  orgName: null,
  keyId: null,
  trustBannerText: null
};

export function canonicalizePackJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalizePackJsonValue);
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src).sort()) {
    if (src[k] !== undefined) out[k] = canonicalizePackJsonValue(src[k]);
  }
  return out;
}

function normalizeChangelogForCanonicalDigest(
  entries: readonly CanonicalChangelogEntryInput[]
): unknown[] {
  return entries.map((entry, idx) => ({
    version: entry.version,
    compiledAt: entry.compiledAt,
    previousVersion: entry.previousVersion,
    ...(entry.releaseNotes ? { releaseNotes: entry.releaseNotes } : {}),
    ...(idx !== 0 && entry.auditApproval ? { auditApproval: entry.auditApproval } : {}),
    counts: entry.counts,
    items: entry.items.map((item) => ({
      id: item.id,
      change: item.change,
      category: item.category,
      label: item.label || "ITEM",
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.fleets?.length ? { fleets: sortFleetCodes(item.fleets) } : {}),
      ...(item.stations?.length ? { stations: [...item.stations] } : {})
    }))
  }));
}

export async function computeCanonicalPackContentHashFromParts<
  TManifest extends {
    readonly auditApproval?: unknown;
    readonly changelogSha256?: unknown;
  }
>(params: {
  readonly manifest: TManifest;
  readonly binaryDigests: readonly CanonicalBinaryEntryDigest[];
  readonly fleetRoster: readonly ValidatedFleetRosterEntry[];
  readonly changelogEntries: readonly CanonicalChangelogEntryInput[];
}): Promise<string> {
  const { auditApproval: _a, changelogSha256: _c, ...manifestCore } = params.manifest;
  const canonicalPayload = canonicalizePackJsonValue({
    schema: CANONICAL_PACK_DIGEST_SCHEMA,
    manifest: manifestCore,
    binaries: [...params.binaryDigests].sort((a, b) => a.packItemId.localeCompare(b.packItemId)),
    fleetRoster: params.fleetRoster,
    changelog: normalizeChangelogForCanonicalDigest(params.changelogEntries)
  });
  return sha256Hex(new TextEncoder().encode(JSON.stringify(canonicalPayload)));
}

function decodeB64UrlBuf(b64u: string): ArrayBuffer {
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function buildCanonicalOrgAuditSigningPayloadBytes(params: {
  readonly orgId: string;
  readonly keyId: string;
  readonly packId: string;
  readonly version: string;
  readonly canonicalSha256: string;
}): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      domain: ORG_AUDIT_SIGNATURE_DOMAIN,
      orgId: params.orgId.trim().toUpperCase(),
      keyId: params.keyId.trim().toUpperCase(),
      packId: params.packId.trim(),
      version: params.version.trim(),
      canonicalSha256: params.canonicalSha256.trim().toLowerCase()
    })
  );
}

export async function verifyWebCryptoEcdsaP256Signature(params: {
  readonly publicKeySpkiB64: string;
  readonly signatureB64: string;
  readonly orgId: string;
  readonly keyId: string;
  readonly packId: string;
  readonly version: string;
  readonly canonicalSha256: string;
}): Promise<boolean> {
  if (typeof crypto === "undefined" || !crypto.subtle) return false;
  try {
    const spkiBuf = decodeB64UrlBuf(params.publicKeySpkiB64.trim());
    const sigBuf = decodeB64UrlBuf(params.signatureB64.trim());
    if (sigBuf.byteLength !== 64) return false;
    const pubKey = await crypto.subtle.importKey(
      "spki",
      spkiBuf,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const msg = buildCanonicalOrgAuditSigningPayloadBytes(params);
    const msgBuf = msg.buffer.slice(msg.byteOffset, msg.byteOffset + msg.byteLength) as ArrayBuffer;
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pubKey, sigBuf, msgBuf);
  } catch {
    return false;
  }
}

export async function verifyMasterPackOrgTrustOffline(params: {
  readonly packId: string;
  readonly version: string;
  readonly computedCanonicalHash: string;
  readonly auditApproval: ValidatedPackAuditApproval | undefined;
  readonly trustedOrg: TrustedOrgSigningPolicy | null;
}): Promise<OfflineOrgPackVerificationResult> {
  const { packId, version, computedCanonicalHash, auditApproval, trustedOrg } = params;
  if (auditApproval && auditApproval.contentHash !== computedCanonicalHash) {
    throw new Error("MASTER PACK MODIFIED AFTER QA AUDIT");
  }
  if (!trustedOrg) return UNVERIFIED_ORG_PACK_RESULT;

  if (!auditApproval?.signature && !auditApproval?.keyId && !auditApproval?.orgId) {
    if (trustedOrg.packReleasePolicy === "STRICT_QA_AUDIT") {
      throw new Error(`ORG POLICY REQUIRES SIGNED QA AUDIT APPROVAL (${trustedOrg.orgName})`);
    }
    return UNVERIFIED_ORG_PACK_RESULT;
  }
  if (!auditApproval?.signature || !auditApproval.keyId || !auditApproval.orgId) {
    throw new Error("INCOMPLETE ORG QA SIGNATURE METADATA");
  }
  const claimedOrgId = auditApproval.orgId.trim().toUpperCase();
  const claimedKeyId = auditApproval.keyId.trim().toUpperCase();
  if (claimedOrgId !== trustedOrg.orgId.toUpperCase()) {
    throw new Error(`PACK SIGNED BY UNTRUSTED ORGANIZATION (${claimedOrgId})`);
  }
  const matchedKey = [trustedOrg.activeKey, ...trustedOrg.retiredKeys].find(
    (k) => k && k.keyId.toUpperCase() === claimedKeyId
  );
  if (!matchedKey) {
    throw new Error(`SIGNING KEY ${claimedKeyId} IS NOT TRUSTED FOR ${trustedOrg.orgName}`);
  }
  const ok = await verifyWebCryptoEcdsaP256Signature({
    publicKeySpkiB64: matchedKey.publicKeySpkiB64,
    signatureB64: auditApproval.signature,
    orgId: trustedOrg.orgId,
    keyId: matchedKey.keyId,
    packId,
    version,
    canonicalSha256: computedCanonicalHash
  });
  if (!ok) throw new Error("TAMPERED OR INVALID ORG ECDSA SIGNATURE");

  return {
    verified: true,
    orgId: trustedOrg.orgId,
    orgName: trustedOrg.orgName,
    keyId: matchedKey.keyId,
    trustBannerText: `ORG QA SIGNATURE VERIFIED • ${trustedOrg.orgName} (${matchedKey.keyId})`
  };
}
