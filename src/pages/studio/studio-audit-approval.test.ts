import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PackAuditApprovalSchema,
  validateAndBuildMasterPackPayload
} from "@features/backup-io/pack-schemas";
import {
  canonicalizeJsonValue,
  computeMasterPackCanonicalContentHash,
  embedAuditApprovalIntoPackZip,
  verifyApprovedMasterPackZipBytes
} from "@pages/studio/studio-audit-approval";
import {
  extractPass1ComparableBaselineFromZipBytes,
  snapshotFromStudioPack
} from "@pages/studio/studio-changelog";
import { computeStudioReviewDiff } from "@pages/studio/studio-diff-engine";
import { compileMasterPackZipWithChangelog } from "@pages/studio/studio-fs";
import {
  cleanupStudioReviewQaPrintSheet,
  formatStudioReviewQaSummaryText,
  printStudioReviewQaReport
} from "@pages/studio/studio-review-print";
import {
  PACK_CHANGELOG_FILENAME,
  PackAuditApprovalSchema as StudioPackAuditApprovalSchema
} from "@pages/studio/studio-schemas";
import {
  clearActiveStudioPackSource,
  commitStudioPackMutation,
  createBlankStudioPack,
  getStudioState,
  isStudioRoleLocked,
  openStudioPackInMemory,
  recordStudioAuditApprovalPass,
  recordStudioAuditRejection,
  recordStudioCompiledCandidate,
  resetStudioVolatileState,
  setStudioActiveRole,
  setStudioReleaseNotesDraft,
  updateStudioPackName
} from "@pages/studio/studio-state";
import { sha256Hex } from "@shared/lib/format";

const MIN_PDF = strToU8("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");

async function buildRichCandidateZip(): Promise<Uint8Array> {
  const pack = createBlankStudioPack("METRO TECH OPS");
  pack.packId = "metro-tech-ops";
  pack.version = "2026.12.15";
  pack.packDownloadUrl = "https://packs.example.com/metro-tech-ops.zip";
  pack.companyProfile = { companyFleets: ["737-800"], carrierFilter: "AA" };
  pack.stations = ["KDFW"];
  pack.fleetRoster = [
    { tail: "N801DL", nose: "801", fleet: "737-800", etops: false }
  ];
  pack.folders = [
    { id: "fld_hyd", packItemId: "fld_hyd", name: "HYDRAULICS", parentId: null }
  ];
  const pdfSha = await sha256Hex(MIN_PDF);
  pack.documents = [
    {
      packItemId: "doc_pdf_1",
      kind: "pdf",
      title: "B737 HYD SCHEMATIC",
      ata: "29 HYD",
      fleets: ["737-800"],
      allFleets: false,
      folderId: "fld_hyd",
      pinned: true,
      notes: "",
      cardBody: "",
      fileName: "hyd-schematic.pdf",
      mimeType: "application/pdf",
      fileSize: MIN_PDF.byteLength,
      sha256: pdfSha,
      binaryBytes: MIN_PDF
    },
    {
      packItemId: "doc_card_1",
      kind: "card",
      title: "ZERO PSI CHECK",
      ata: "29 HYD",
      fleets: ["737-800"],
      allFleets: false,
      folderId: "fld_hyd",
      pinned: false,
      notes: "",
      cardBody: "VERIFY RESERVOIR PRESSURE ZERO PSI",
      fileName: "",
      mimeType: "text/plain",
      fileSize: 34,
      sha256: "",
      binaryBytes: null
    }
  ];
  pack.lotoConfig = {
    cbFormatMode: "oem",
    customTypes: [{ id: "lt_collar", label: "HYD COLLAR", category: "device" }],
    customFields: [],
    customDoors: []
  };
  pack.tasks = [
    {
      packItemId: "tsk_hyd_1",
      title: "HYD PUMP ISOLATION",
      ata: "29 HYD",
      fleets: ["737-800"],
      allFleets: false,
      lotoSteps: [
        { id: "s1", type: "cb", location: "P6-2 C4", description: "HYD A", custom: {} }
      ],
      cowlSteps: [],
      noteSteps: [{ id: "n1", text: "VERIFY ZERO PSI" }]
    }
  ];
  pack.phoneBook = [
    {
      packItemId: "phn_1",
      name: "DFW LINE DESK",
      number: "(972) 555-0110",
      description: "24/7 ramp",
      category: "STATION",
      stations: ["KDFW"]
    }
  ];
  pack.links = [
    {
      packItemId: "lnk_1",
      title: "FAA DRS",
      url: "https://drs.faa.gov/",
      description: "Regulatory",
      category: "COMPANY",
      stations: ["ALL"]
    }
  ];

  const compiled = await compileMasterPackZipWithChangelog(pack, {
    releaseNotes: "Initial QA candidate."
  });
  return compiled.zipBytes;
}

describe("Queue #16F — Canonical SHA-256 Audit Digest, Tamper-Evident PUBLISH Gate, Mechanic Schema Round-Trip & 3-Role Pipeline Locking", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetStudioVolatileState();
    cleanupStudioReviewQaPrintSheet();
  });

  afterEach(() => {
    cleanupStudioReviewQaPrintSheet();
    resetStudioVolatileState();
  });

  it("computes deterministic canonical SHA-256 digests before/after embedding auditApproval, re-syncs manifest.changelogSha256 (populated, empty & absent changelog), and round-trips cleanly through mechanic import", async () => {
    expect(canonicalizeJsonValue({ b: 2, a: [1, { z: true, y: undefined, x: "ok" }] })).toEqual({
      a: [1, { x: "ok", z: true }],
      b: 2
    });

    const draftZip = await buildRichCandidateZip();

    // 1. Unsigned draft is hard-blocked by PUBLISH verification
    const draftVer = await verifyApprovedMasterPackZipBytes(draftZip, "draft.zip");
    expect(draftVer.gateStatus).toBe("unsigned_draft");
    expect(draftVer.gateDetail).toContain("UNSIGNED DRAFT");

    // 2. Compute pre-sign canonical hash
    const draftEntries = unzipSync(draftZip);
    const draftManifest = JSON.parse(strFromU8(draftEntries["manifest.json"]!)) as Record<
      string,
      unknown
    >;
    const preSignHash = await computeMasterPackCanonicalContentHash(draftZip);
    expect(preSignHash).toMatch(/^[a-f0-9]{64}$/);

    // 3. Embed auditApproval (including reserved Phase 3 #22 slots)
    const signed = await embedAuditApprovalIntoPackZip(draftZip, {
      auditedBy: "J. CARTER • EMP #48210",
      auditedAt: "2026-12-15T12:00:00.000Z",
      findings: "Verified all hydraulic schematics, LOTO steps, and KDFW contacts.",
      signature: "sig_reserved_v1",
      keyId: "key_metro_2026",
      orgId: "org_metro_ops"
    });
    expect(signed.auditApproval.contentHash).toBe(preSignHash);
    expect(signed.auditApproval.signature).toBe("sig_reserved_v1");

    // 4. PUBLISH verifies approved .ZIP cleanly with identical canonical hash
    const pubVer = await verifyApprovedMasterPackZipBytes(
      signed.zipBytes,
      "approved.zip"
    );
    expect(pubVer.gateStatus).toBe("approved");
    expect(pubVer.auditApproval?.auditedBy).toBe("J. CARTER • EMP #48210");
    expect(pubVer.releaseNotes).toBe("Initial QA candidate.");

    // 5. Mechanic import schema (validateAndBuildMasterPackPayload) validates updated changelogSha256 & manifest cleanly!
    const signedEntries = unzipSync(signed.zipBytes);
    const signedManifestObj = JSON.parse(
      strFromU8(signedEntries["manifest.json"]!)
    ) as unknown;
    const mechanicPayload = await validateAndBuildMasterPackPayload(
      signedManifestObj,
      signedEntries
    );
    expect(mechanicPayload.manifest.auditApproval?.status).toBe("passed");
    expect(mechanicPayload.manifest.auditApproval?.contentHash).toBe(preSignHash);
    expect(mechanicPayload.changelog?.[0]?.auditApproval?.auditedBy).toBe(
      "J. CARTER • EMP #48210"
    );

    // 6. Empty changelog.json (entries: []) and absent changelog.json both sign, verify & import cleanly
    const emptyClBytes = strToU8(
      JSON.stringify({
        schema: "downlock_pack_changelog_v1",
        packId: "metro-tech-ops",
        entries: []
      })
    );
    const emptyClManifest = {
      ...draftManifest,
      changelogFile: PACK_CHANGELOG_FILENAME,
      changelogSha256: await sha256Hex(emptyClBytes)
    };
    const emptyClZip = zipSync({
      ...draftEntries,
      [PACK_CHANGELOG_FILENAME]: emptyClBytes,
      "manifest.json": strToU8(JSON.stringify(emptyClManifest))
    });
    const signedEmptyCl = await embedAuditApprovalIntoPackZip(emptyClZip, {
      auditedBy: "R. MORGAN"
    });
    expect(
      (await verifyApprovedMasterPackZipBytes(signedEmptyCl.zipBytes, "empty-cl.zip")).gateStatus
    ).toBe("approved");
    const signedEmptyEntries = unzipSync(signedEmptyCl.zipBytes);
    await expect(
      validateAndBuildMasterPackPayload(
        JSON.parse(strFromU8(signedEmptyEntries["manifest.json"]!)),
        signedEmptyEntries
      )
    ).resolves.toBeDefined();

    const noClEntries = { ...draftEntries };
    delete noClEntries[PACK_CHANGELOG_FILENAME];
    const noClManifest = { ...draftManifest };
    delete noClManifest.changelogFile;
    delete noClManifest.changelogSha256;
    const noClZip = zipSync({
      ...noClEntries,
      "manifest.json": strToU8(JSON.stringify(noClManifest))
    });
    const signedNoCl = await embedAuditApprovalIntoPackZip(noClZip, {
      auditedBy: "R. MORGAN"
    });
    expect(
      (await verifyApprovedMasterPackZipBytes(signedNoCl.zipBytes, "no-cl.zip")).gateStatus
    ).toBe("approved");
  });

  it("detects post-audit tampering across PDF binaries, cards, tasks, fleet roster, phone/links, changelog, manifest fields, and unlisted .ZIP entries, and blocks auth tokens in auditApproval", async () => {
    const draftZip = await buildRichCandidateZip();
    const { zipBytes: approvedZipBytes } = await embedAuditApprovalIntoPackZip(draftZip, {
      auditedBy: "QA LEAD #104"
    });
    const baseEntries = unzipSync(approvedZipBytes);
    const baseManifest = JSON.parse(strFromU8(baseEntries["manifest.json"]!));

    const assertTampered = async (
      label: string,
      mutatedEntries: Record<string, Uint8Array>
    ): Promise<void> => {
      const tamperedZip = zipSync(mutatedEntries);
      const res = await verifyApprovedMasterPackZipBytes(tamperedZip, `${label}.zip`);
      expect(res.gateStatus, label).toBe("tampered");
      expect(res.gateDetail, label).toContain("MODIFIED AFTER AUDIT");
    };

    // (a) Flip 1 byte in PDF binary (even if someone also recomputes doc.sha256 in manifest!)
    const pdfPath = "files/doc_pdf_1.pdf";
    const modPdf = new Uint8Array(baseEntries[pdfPath]!);
    modPdf[modPdf.length - 2] = 0x21;
    const modPdfSha = await sha256Hex(modPdf);
    const manifestWithForgedPdfSha = structuredClone(baseManifest);
    manifestWithForgedPdfSha.documents[0].sha256 = modPdfSha;
    await assertTampered("forged-pdf-binary", {
      ...baseEntries,
      [pdfPath]: modPdf,
      "manifest.json": strToU8(JSON.stringify(manifestWithForgedPdfSha))
    });

    // (b) Tamper Quick Ref card body + card sha256
    const cardBodyTampered = "BYPASS ZERO PSI CHECK";
    const manifestCardTampered = structuredClone(baseManifest);
    manifestCardTampered.documents[1].meta.cardBody = cardBodyTampered;
    manifestCardTampered.documents[1].sha256 = await sha256Hex(strToU8(cardBodyTampered));
    await assertTampered("tampered-card", {
      ...baseEntries,
      "manifest.json": strToU8(JSON.stringify(manifestCardTampered))
    });

    // (c) Tamper Task step
    const manifestTaskTampered = structuredClone(baseManifest);
    manifestTaskTampered.tasks[0].lotoSteps[0].location = "P18-1 A1";
    await assertTampered("tampered-task", {
      ...baseEntries,
      "manifest.json": strToU8(JSON.stringify(manifestTaskTampered))
    });

    // (d) Tamper Fleet Roster tail + recompute fleetRosterSha256
    const rosterObj = JSON.parse(strFromU8(baseEntries["fleet-roster.json"]!));
    rosterObj.entries[0].etops = true;
    const tamperedRosterBytes = strToU8(JSON.stringify(rosterObj));
    const manifestRosterTampered = structuredClone(baseManifest);
    manifestRosterTampered.fleetRosterSha256 = await sha256Hex(tamperedRosterBytes);
    await assertTampered("tampered-roster", {
      ...baseEntries,
      "fleet-roster.json": tamperedRosterBytes,
      "manifest.json": strToU8(JSON.stringify(manifestRosterTampered))
    });

    // (e) Tamper Phone contact
    const manifestPhoneTampered = structuredClone(baseManifest);
    manifestPhoneTampered.phoneBook[0].number = "(972) 555-9999";
    await assertTampered("tampered-phone", {
      ...baseEntries,
      "manifest.json": strToU8(JSON.stringify(manifestPhoneTampered))
    });

    // (f) Tamper Manifest packName
    const manifestNameTampered = structuredClone(baseManifest);
    manifestNameTampered.packName = "HIJACKED PACK";
    await assertTampered("tampered-pack-name", {
      ...baseEntries,
      "manifest.json": strToU8(JSON.stringify(manifestNameTampered))
    });

    // (g) Inject unlisted extra file into .ZIP
    await assertTampered("unlisted-extra-file", {
      ...baseEntries,
      "files/extra-unlisted.txt": strToU8("sneaky payload")
    });

    // Auth-token rejection inside auditApproval across Studio & Mechanic schemas
    for (const schema of [PackAuditApprovalSchema, StudioPackAuditApprovalSchema]) {
      expect(
        schema.safeParse({
          status: "passed",
          contentHash: "a".repeat(64),
          auditedBy: "QA LEAD",
          auditedAt: "2026-12-15T12:00:00.000Z",
          signature: "sig_ok",
          keyId: "key_1",
          orgId: "org_1"
        }).success
      ).toBe(true);
    }

    await expect(
      embedAuditApprovalIntoPackZip(draftZip, {
        auditedBy: "DLCREW1:J:SECRET_INVITE"
      })
    ).rejects.toThrow();
    await expect(
      embedAuditApprovalIntoPackZip(draftZip, {
        auditedBy: "QA LEAD",
        findings: "BEARER dl_eyJhbGciOiJFUzI1NiJ9.eyJ1IjoxfQ"
      })
    ).rejects.toThrow();
  });

  it("enforces CREATE -> AUDIT -> PUBLISH pipeline locking, immediate edit invalidation, FAIL rejection report formatting, and RAM buffer cleanup", async () => {
    // Fresh landing: all 3 roles unlocked
    expect(isStudioRoleLocked("create")).toBe(false);
    expect(isStudioRoleLocked("audit")).toBe(false);
    expect(isStudioRoleLocked("publish")).toBe(false);

    // Start/load pack in CREATE -> immediately locks AUDIT & PUBLISH
    const pack = createBlankStudioPack("PIPELINE TEST PACK");
    pack.packId = "pipeline-test";
    openStudioPackInMemory(pack, "company_profile");
    expect(isStudioRoleLocked("audit")).toBe(true);
    expect(isStudioRoleLocked("publish")).toBe(true);
    expect(setStudioActiveRole("audit")).toBe(false);
    expect(setStudioActiveRole("publish")).toBe(false);

    // Compile candidate in PACKAGE -> unlocks AUDIT, keeps PUBLISH locked
    const draftZip = (await compileMasterPackZipWithChangelog(pack)).zipBytes;
    const propSnap = extractPass1ComparableBaselineFromZipBytes(draftZip).snapshot;
    recordStudioCompiledCandidate({
      fileName: "downlock-pack-pipeline-test-v1.0.zip",
      zipBytes: draftZip,
      proposedSnapshot: propSnap,
      baselineSnapshot: null
    });
    expect(isStudioRoleLocked("audit")).toBe(false);
    expect(isStudioRoleLocked("publish")).toBe(true);
    expect(setStudioActiveRole("audit")).toBe(true);

    // Record FAIL — REJECT -> PUBLISH stays locked; rejection report formats & prints cleanly
    recordStudioAuditRejection({
      status: "failed",
      auditedBy: "M. REEVES",
      auditedAt: "2026-12-15T13:00:00.000Z",
      findings: "Missing KDFW emergency number.",
      packName: pack.packName,
      packId: pack.packId,
      proposedVersion: pack.version,
      baselineLabel: "INITIAL V1.0 RELEASE"
    });
    expect(isStudioRoleLocked("publish")).toBe(true);
    const diff = computeStudioReviewDiff(snapshotFromStudioPack(pack), null);
    const rejText = formatStudioReviewQaSummaryText({
      packName: pack.packName,
      packId: pack.packId,
      baselineLabel: "INITIAL V1.0 RELEASE",
      proposedVersion: pack.version,
      modeLabel: "AUDIT — READ ONLY",
      auditOutcome: {
        status: "failed",
        auditedBy: "M. REEVES",
        auditedAt: "2026-12-15T13:00:00.000Z",
        findings: "Missing KDFW emergency number."
      },
      diff,
      isReviewedFn: () => false
    });
    expect(rejText).toContain("DOWNLOCK STUDIO — AUDIT REJECTION REPORT");
    expect(rejText).toContain("AUDIT RESULT: FAIL — REJECTED");
    expect(rejText).toContain("Missing KDFW emergency number.");

    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    printStudioReviewQaReport({
      packName: pack.packName,
      packId: pack.packId,
      baselineLabel: "INITIAL V1.0 RELEASE",
      proposedVersion: pack.version,
      modeLabel: "AUDIT — READ ONLY",
      auditOutcome: {
        status: "failed",
        auditedBy: "M. REEVES",
        auditedAt: "2026-12-15T13:00:00.000Z",
        findings: "Missing KDFW emergency number."
      },
      diff,
      isReviewedFn: () => false
    });
    expect(document.getElementById("studio-qa-print-sheet")?.querySelectorAll("script")).toHaveLength(0);
    window.dispatchEvent(new Event("afterprint"));
    printSpy.mockRestore();

    // Record PASS — APPROVE -> unlocks PUBLISH
    const signed = await embedAuditApprovalIntoPackZip(draftZip, { auditedBy: "M. REEVES" });
    recordStudioAuditApprovalPass(
      {
        fileName: "downlock-pack-pipeline-test-v1.0.zip",
        zipBytes: signed.zipBytes,
        gateStatus: "approved",
        gateDetail: "APPROVED",
        packName: pack.packName,
        packId: pack.packId,
        version: pack.version,
        releaseNotes: "",
        packDownloadUrl: "",
        auditApproval: signed.auditApproval
      },
      propSnap
    );
    expect(isStudioRoleLocked("publish")).toBe(false);
    expect(setStudioActiveRole("publish")).toBe(true);

    // Any return edit in CREATE immediately invalidates candidate & approval, relocking AUDIT & PUBLISH!
    setStudioActiveRole("create");
    updateStudioPackName("PIPELINE EDITED");
    expect(getStudioState().pipelineStage).toBe("editing");
    expect(getStudioState().publishRecord).toBeNull();
    expect(getStudioState().audit.proposedSlot).toBeNull();
    expect(isStudioRoleLocked("audit")).toBe(true);
    expect(isStudioRoleLocked("publish")).toBe(true);

    // Re-compile -> test release-notes draft & commitStudioPackMutation invalidation + SWITCH SOURCE RAM cleanup
    const reSnap = extractPass1ComparableBaselineFromZipBytes(draftZip).snapshot;
    recordStudioCompiledCandidate({
      fileName: "v2.zip",
      zipBytes: draftZip,
      proposedSnapshot: reSnap,
      baselineSnapshot: null
    });
    expect(isStudioRoleLocked("audit")).toBe(false);
    setStudioReleaseNotesDraft("Changed release notes.");
    expect(isStudioRoleLocked("audit")).toBe(true);

    recordStudioCompiledCandidate({
      fileName: "v2b.zip",
      zipBytes: draftZip,
      proposedSnapshot: extractPass1ComparableBaselineFromZipBytes(draftZip).snapshot,
      baselineSnapshot: null
    });
    expect(isStudioRoleLocked("audit")).toBe(false);
    commitStudioPackMutation();
    expect(isStudioRoleLocked("audit")).toBe(true);

    clearActiveStudioPackSource();
    expect(getStudioState().pack).toBeNull();
    expect(isStudioRoleLocked("audit")).toBe(false);
    expect(isStudioRoleLocked("publish")).toBe(false);
    expect(Object.keys(localStorage)).toEqual([]);
    expect(Object.keys(sessionStorage)).toEqual([]);
  });
});
