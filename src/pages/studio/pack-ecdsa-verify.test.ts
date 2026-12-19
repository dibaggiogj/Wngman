import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { inspectBackupFile } from "@features/backup-io/backup-inspect";
import {
  buildCanonicalOrgAuditSigningPayloadBytes,
  syncTrustedOrgSigningPolicy,
  type TrustedOrgPublicSigningKey
} from "@features/backup-io/pack-ecdsa-verify";
import {
  computeMasterPackCanonicalContentHash,
  embedAuditApprovalIntoPackZip
} from "@pages/studio/studio-audit-approval";
import { compileMasterPackZipWithChangelog } from "@pages/studio/studio-fs";
import { createBlankStudioPack } from "@pages/studio/studio-state";
import { sha256Hex } from "@shared/lib/format";

const MIN_PDF = strToU8("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");

function encodeBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function generateTestOrgEcdsaKey(keyId: string): Promise<{
  readonly pub: TrustedOrgPublicSigningKey;
  readonly privateKey: CryptoKey;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify"
  ])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return {
    pub: {
      keyId,
      publicKeySpkiB64: encodeBase64Url(spki),
      createdAt: Date.now()
    },
    privateKey: pair.privateKey
  };
}

async function signTestPackDigest(params: {
  readonly privateKey: CryptoKey;
  readonly orgId: string;
  readonly keyId: string;
  readonly packId: string;
  readonly version: string;
  readonly canonicalSha256: string;
}): Promise<string> {
  const msg = buildCanonicalOrgAuditSigningPayloadBytes(params);
  const msgBuf = msg.buffer.slice(msg.byteOffset, msg.byteOffset + msg.byteLength) as ArrayBuffer;
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, params.privateKey, msgBuf)
  );
  return encodeBase64Url(sig);
}

async function buildCompiledCandidateZip(): Promise<Uint8Array> {
  const pack = createBlankStudioPack("SOUTHWEST TECHOPS");
  pack.packId = "swa-techops-b737";
  pack.version = "2026.12.17";
  pack.companyProfile = { companyFleets: ["737-800"], carrierFilter: "WN" };
  pack.stations = ["KDAL"];
  pack.fleetRoster = [{ tail: "N8918Q", nose: "8918", fleet: "737-800", etops: true }];
  pack.folders = [{ id: "fld_29", packItemId: "fld_29", name: "ATA 29 HYD", parentId: null }];
  pack.documents = [
    {
      packItemId: "doc_hyd_pdf",
      kind: "pdf",
      title: "B737 HYD ISOLATION",
      ata: "29 HYD",
      fleets: ["737-800"],
      allFleets: false,
      folderId: "fld_29",
      pinned: true,
      notes: "",
      cardBody: "",
      fileName: "hyd-iso.pdf",
      mimeType: "application/pdf",
      fileSize: MIN_PDF.byteLength,
      sha256: await sha256Hex(MIN_PDF),
      binaryBytes: MIN_PDF
    }
  ];
  const compiled = await compileMasterPackZipWithChangelog(pack, {
    releaseNotes: "Initial Q22A signed release"
  });
  return compiled.zipBytes;
}

function toZipFile(bytes: Uint8Array, name = "swa-techops-b737-v2026.12.17.zip"): File {
  const buf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
  return new File([buf], name, { type: "application/zip" });
}

describe("Queue #22A — 100% Offline Web Crypto ECDSA P-256 Master Pack Verification", () => {
  afterEach(async () => {
    await syncTrustedOrgSigningPolicy(null);
  });

  it("verifies active & rotated/retired Org ECDSA P-256 keys 100% offline with bit-identical Studio/Mechanic canonical digests and zero personal-name clutter", async () => {
    const candidateZip = await buildCompiledCandidateZip();
    const canonicalSha256 = await computeMasterPackCanonicalContentHash(candidateZip);

    const key1 = await generateTestOrgEcdsaKey("KEY_ACTIVE01");
    const sig1 = await signTestPackDigest({
      privateKey: key1.privateKey,
      orgId: "ORG_SWATECH1",
      keyId: key1.pub.keyId,
      packId: "swa-techops-b737",
      version: "2026.12.17",
      canonicalSha256
    });

    const approved = await embedAuditApprovalIntoPackZip(candidateZip, {
      auditedBy: "M. VANCE • EMP #88412",
      findings: "Verified all ATA 29 cards",
      signature: sig1,
      keyId: key1.pub.keyId,
      orgId: "ORG_SWATECH1"
    });

    // 1. Air-gapped / solo mechanic with NO cached DLCREW1: Org trust anchor NEVER claims "ORG QA SIGNATURE VERIFIED"
    await syncTrustedOrgSigningPolicy(null);
    const soloInspected = await inspectBackupFile(toZipFile(approved.zipBytes));
    expect(soloInspected.companyPack?.canonicalContentHash).toBe(canonicalSha256);
    expect(soloInspected.companyPack?.orgVerification?.verified).toBe(false);
    expect(soloInspected.companyPack?.orgVerification?.trustBannerText).toBeNull();

    // 2. Mechanic caches Org trust anchor via DLCREW1: -> verifies 100% offline with active key!
    await syncTrustedOrgSigningPolicy({
      orgId: "ORG_SWATECH1",
      orgName: "SOUTHWEST TECHOPS",
      packReleasePolicy: "STRICT_QA_AUDIT",
      activeKey: key1.pub,
      retiredKeys: []
    });

    const verifiedActive = await inspectBackupFile(toZipFile(approved.zipBytes));
    expect(verifiedActive.companyPack?.orgVerification).toEqual({
      verified: true,
      orgId: "ORG_SWATECH1",
      orgName: "SOUTHWEST TECHOPS",
      keyId: "KEY_ACTIVE01",
      trustBannerText: "ORG QA SIGNATURE VERIFIED • SOUTHWEST TECHOPS (KEY_ACTIVE01)"
    });
    expect(verifiedActive.companyPack?.orgVerification?.trustBannerText).not.toContain("VANCE");

    // 3. Org rotates signing key (KEY_ACTIVE01 -> retiredKeys, KEY_ROTATED2 -> activeKey) -> existing pack STILL verifies offline!
    const key2 = await generateTestOrgEcdsaKey("KEY_ROTATED2");
    await syncTrustedOrgSigningPolicy({
      orgId: "ORG_SWATECH1",
      orgName: "SOUTHWEST TECHOPS",
      packReleasePolicy: "STRICT_QA_AUDIT",
      activeKey: key2.pub,
      retiredKeys: [{ ...key1.pub, retiredAt: Date.now() }]
    });

    const verifiedRetired = await inspectBackupFile(toZipFile(approved.zipBytes));
    expect(verifiedRetired.companyPack?.orgVerification?.verified).toBe(true);
    expect(verifiedRetired.companyPack?.orgVerification?.keyId).toBe("KEY_ACTIVE01");
  });

  it("hard-blocks tampered post-audit .ZIPs, forged/untrusted keys, cross-org packs, and unsigned packs under STRICT_QA_AUDIT while allowing STREAMLINED unsigned packs", async () => {
    const candidateZip = await buildCompiledCandidateZip();
    const canonicalSha256 = await computeMasterPackCanonicalContentHash(candidateZip);
    const trustedKey = await generateTestOrgEcdsaKey("KEY_TRUSTED1");
    const rogueKey = await generateTestOrgEcdsaKey("KEY_TRUSTED1"); // Same keyId, forged private key!

    await syncTrustedOrgSigningPolicy({
      orgId: "ORG_SWATECH1",
      orgName: "SOUTHWEST TECHOPS",
      packReleasePolicy: "STRICT_QA_AUDIT",
      activeKey: trustedKey.pub,
      retiredKeys: []
    });

    // 1. Unsigned pack (or local-only SHA-256 without Org ECDSA signature) is BLOCKED under STRICT_QA_AUDIT
    const localOnlyApproved = await embedAuditApprovalIntoPackZip(candidateZip, {
      auditedBy: "LOCAL AUDITOR"
    });
    await expect(inspectBackupFile(toZipFile(localOnlyApproved.zipBytes))).rejects.toThrow(
      /STRICT|REQUIRES SIGNED QA AUDIT/i
    );

    // 2. Under STREAMLINED org policy, unsigned/local-only pack is allowed (verified: false)
    await syncTrustedOrgSigningPolicy({
      orgId: "ORG_SWATECH1",
      orgName: "SOUTHWEST TECHOPS",
      packReleasePolicy: "STREAMLINED",
      activeKey: trustedKey.pub,
      retiredKeys: []
    });
    const streamlinedRes = await inspectBackupFile(toZipFile(localOnlyApproved.zipBytes));
    expect(streamlinedRes.companyPack?.orgVerification?.verified).toBe(false);

    // Switch back to STRICT_QA_AUDIT
    await syncTrustedOrgSigningPolicy({
      orgId: "ORG_SWATECH1",
      orgName: "SOUTHWEST TECHOPS",
      packReleasePolicy: "STRICT_QA_AUDIT",
      activeKey: trustedKey.pub,
      retiredKeys: []
    });

    // 3. Forged signature signed by rogue private key (not matching cached DLCREW1: SPKI) is HARD-BLOCKED
    const forgedSig = await signTestPackDigest({
      privateKey: rogueKey.privateKey,
      orgId: "ORG_SWATECH1",
      keyId: "KEY_TRUSTED1",
      packId: "swa-techops-b737",
      version: "2026.12.17",
      canonicalSha256
    });
    const forgedPack = await embedAuditApprovalIntoPackZip(candidateZip, {
      auditedBy: "ATTACKER",
      signature: forgedSig,
      keyId: "KEY_TRUSTED1",
      orgId: "ORG_SWATECH1"
    });
    await expect(inspectBackupFile(toZipFile(forgedPack.zipBytes))).rejects.toThrow(
      /TAMPERED OR INVALID ORG ECDSA SIGNATURE/i
    );

    // 4. Cross-org pack signed by a different Org ID is HARD-BLOCKED
    const crossOrgSig = await signTestPackDigest({
      privateKey: trustedKey.privateKey,
      orgId: "ORG_OTHER999",
      keyId: "KEY_TRUSTED1",
      packId: "swa-techops-b737",
      version: "2026.12.17",
      canonicalSha256
    });
    const crossOrgPack = await embedAuditApprovalIntoPackZip(candidateZip, {
      auditedBy: "OTHER ORG",
      signature: crossOrgSig,
      keyId: "KEY_TRUSTED1",
      orgId: "ORG_OTHER999"
    });
    await expect(inspectBackupFile(toZipFile(crossOrgPack.zipBytes))).rejects.toThrow(
      /UNTRUSTED ORGANIZATION/i
    );

    // 5. Post-audit manifest mutation (even if attacker recalculates manifest contentHash!) fails ECDSA signature
    const validSig = await signTestPackDigest({
      privateKey: trustedKey.privateKey,
      orgId: "ORG_SWATECH1",
      keyId: "KEY_TRUSTED1",
      packId: "swa-techops-b737",
      version: "2026.12.17",
      canonicalSha256
    });
    const validPack = await embedAuditApprovalIntoPackZip(candidateZip, {
      auditedBy: "M. VANCE • EMP #88412",
      signature: validSig,
      keyId: "KEY_TRUSTED1",
      orgId: "ORG_SWATECH1"
    });
    const entries = unzipSync(validPack.zipBytes);
    const manifestJson = JSON.parse(strFromU8(entries["manifest.json"]!)) as Record<
      string,
      unknown
    >;
    manifestJson.packName = "TAMPERED AIRLINE PACK";
    entries["manifest.json"] = strToU8(JSON.stringify(manifestJson, null, 2));
    const tamperedZip = zipSync(entries);

    await expect(inspectBackupFile(toZipFile(tamperedZip))).rejects.toThrow(
      /MODIFIED AFTER QA AUDIT|TAMPERED/i
    );
  });
});
