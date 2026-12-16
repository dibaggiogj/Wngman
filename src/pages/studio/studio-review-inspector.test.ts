import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeStudioReviewDiff,
  extractPass1ComparableBaselineFromZipBytes,
  snapshotFromStudioPack
} from "@pages/studio/studio-diff-engine";
import { compileMasterPackZipWithChangelog } from "@pages/studio/studio-fs";
import {
  renderStudioReviewEntityInspector,
  resetStudioReviewInspectorFieldsMode
} from "@pages/studio/studio-review-diff-view";
import {
  cleanupStudioReviewQaPrintSheet,
  formatStudioReviewQaSummaryText,
  printStudioReviewQaReport
} from "@pages/studio/studio-review-print";
import { DEFAULT_ETOPS_ATA_PRESET } from "@pages/studio/studio-schemas";
import {
  countStudioReviewedDiffItems,
  createBlankStudioPack,
  enterStudioStandaloneAuditMode,
  exitStudioStandaloneAuditMode,
  getStudioState,
  isStudioReviewItemReviewed,
  markStudioDirty,
  openStudioPackInMemory,
  resetStudioVolatileState,
  setStudioAuditZipSlot,
  swapStudioAuditZipSlots,
  toggleStudioReviewItemReviewed
} from "@pages/studio/studio-state";
import { sha256Hex } from "@shared/lib/format";

const MIN_PDF_V1 = strToU8("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");
const MIN_PDF_V2 = strToU8(
  "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n%%EOF\n"
);

describe("Queue #16E — Studio REVIEW Split-Pane Inspector, ETOPS Suppression & Standalone Audit Guards", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetStudioVolatileState();
    resetStudioReviewInspectorFieldsMode();
    cleanupStudioReviewQaPrintSheet();
  });

  afterEach(() => {
    cleanupStudioReviewQaPrintSheet();
    resetStudioVolatileState();
  });

  it("enforces strict #16D ETOPS DISABLED suppression and emits ETOPS diffs strictly when enabled or toggled", () => {
    const base = createBlankStudioPack("ETOPS SUPPRESS");
    base.packId = "etops-suppress";
    base.version = "1.0";
    base.companyProfile = { companyFleets: ["737-800"], carrierFilter: null };
    base.etopsConfig = { mode: "none", etopsAtaChapters: [...DEFAULT_ETOPS_ATA_PRESET] };
    base.fleetRoster = [{ tail: "N800ET", nose: "800", fleet: "737-800", etops: true }];
    base.tasks = [
      {
        packItemId: "t_etops",
        title: "IDG FILTER",
        ata: "24 ELEC",
        fleets: ["737-800"],
        allFleets: false,
        etopsScope: { etops: true, nonEtops: false },
        etopsSignificantOverride: "on",
        lotoSteps: [],
        cowlSteps: [],
        noteSteps: []
      }
    ];

    const baseSnap = snapshotFromStudioPack(base);
    const editedHiddenEtops = structuredClone(base);
    editedHiddenEtops.fleetRoster[0]!.etops = false;
    editedHiddenEtops.etopsConfig.etopsAtaChapters = ["24"];
    editedHiddenEtops.tasks[0]!.etopsScope = { etops: false, nonEtops: true };
    editedHiddenEtops.tasks[0]!.etopsSignificantOverride = "off";

    const suppressedDiff = computeStudioReviewDiff(
      snapshotFromStudioPack(editedHiddenEtops),
      baseSnap
    );
    expect(suppressedDiff.etopsEnabledAnywhere).toBe(false);
    expect(suppressedDiff.items).toHaveLength(0);

    // Flipping ETOPS DISABLED -> ETOPS ENABLED emits strictly 1 COMPANY PROFILE diff
    const flipped = structuredClone(base);
    flipped.etopsConfig.mode = "by_tail";
    const flipDiff = computeStudioReviewDiff(snapshotFromStudioPack(flipped), baseSnap);
    expect(flipDiff.etopsEnabledAnywhere).toBe(true);
    expect(flipDiff.items).toHaveLength(1);
    expect(flipDiff.items[0]?.id).toBe("profile:company_profile");
    expect(flipDiff.items[0]?.etopsChanged).toBe(true);
  });

  it("auto-invalidates REVIEWED status on re-edit and isolates Standalone Audit Mode from active authoring RAM", async () => {
    const basePack = createBlankStudioPack("AUTHORING PACK");
    basePack.packId = "auth-pack";
    basePack.version = "1.0";
    basePack.fleetRoster = [{ tail: "N501DL", nose: "501", fleet: "737-800", etops: false }];
    const v1Zip = (await compileMasterPackZipWithChangelog(basePack)).zipBytes;
    const baseSnap = extractPass1ComparableBaselineFromZipBytes(v1Zip).snapshot;

    const livePack = structuredClone(basePack);
    livePack.version = "1.1";
    livePack.autoBaseline = baseSnap;
    livePack.fleetRoster[0]!.nose = "501B";
    openStudioPackInMemory(livePack, "package");
    markStudioDirty();

    const diff1 = computeStudioReviewDiff(snapshotFromStudioPack(livePack), baseSnap);
    expect(diff1.items).toHaveLength(1);
    const tailItem1 = diff1.items[0]!;
    toggleStudioReviewItemReviewed(tailItem1.id, tailItem1.reviewFingerprint);
    expect(isStudioReviewItemReviewed(tailItem1.id, tailItem1.reviewFingerprint)).toBe(true);
    expect(countStudioReviewedDiffItems(diff1.items)).toBe(1);

    // Re-editing N501DL changes content fingerprint -> automatically resets to unreviewed!
    livePack.fleetRoster[0]!.nose = "501C";
    const diff2 = computeStudioReviewDiff(snapshotFromStudioPack(livePack), baseSnap);
    const tailItem2 = diff2.items[0]!;
    expect(tailItem2.reviewFingerprint).not.toBe(tailItem1.reviewFingerprint);
    expect(isStudioReviewItemReviewed(tailItem2.id, tailItem2.reviewFingerprint)).toBe(false);
    expect(countStudioReviewedDiffItems(diff2.items)).toBe(0);

    // Standalone Audit Mode slots release raw Uint8Array buffers on exit while preserving activePack + dirty state
    const v2Zip = (await compileMasterPackZipWithChangelog(livePack)).zipBytes;
    enterStudioStandaloneAuditMode();
    expect(getStudioState().audit.active).toBe(true);
    const auditBaseSlot = {
      fileName: "v1.zip",
      snapshot: extractPass1ComparableBaselineFromZipBytes(v1Zip).snapshot
    };
    const auditPropSlot = {
      fileName: "v2.zip",
      snapshot: extractPass1ComparableBaselineFromZipBytes(v2Zip).snapshot
    };
    setStudioAuditZipSlot("base", auditBaseSlot);
    setStudioAuditZipSlot("proposed", auditPropSlot);
    swapStudioAuditZipSlots();
    expect(getStudioState().audit.baseSlot?.fileName).toBe("v2.zip");

    exitStudioStandaloneAuditMode();
    expect(getStudioState().audit.active).toBe(false);
    expect(auditBaseSlot.snapshot.binaryHolder.archiveBytes).toBeNull();
    expect(auditPropSlot.snapshot.binaryHolder.archiveBytes).toBeNull();
    expect(getStudioState().isDirty).toBe(true);
    expect(getStudioState().pack?.fleetRoster[0]?.nose).toBe("501C");
  });

  it("renders 50/50 split-pane inspector (ALL FIELDS | CHANGED ONLY, RETIRED banner, metadata-first PDF) and formats/cleans up QA summary & print sheet", async () => {
    const sha1 = await sha256Hex(MIN_PDF_V1);
    const sha2 = await sha256Hex(MIN_PDF_V2);
    const base = createBlankStudioPack("INSPECT PACK");
    base.packId = "inspect-pack";
    base.version = "1.0";
    base.documents = [
      {
        packItemId: "pdf_1",
        kind: "pdf",
        title: "FUEL SCHEMATIC",
        ata: "28 FUEL",
        fleets: [],
        allFleets: true,
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "",
        fileName: "fuel-v1.pdf",
        mimeType: "application/pdf",
        fileSize: MIN_PDF_V1.byteLength,
        sha256: sha1,
        binaryBytes: MIN_PDF_V1
      },
      {
        packItemId: "pdf_old",
        kind: "pdf",
        title: "RETIRED DIAGRAM",
        ata: "28 FUEL",
        fleets: [],
        allFleets: true,
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "",
        fileName: "old.pdf",
        mimeType: "application/pdf",
        fileSize: MIN_PDF_V1.byteLength,
        sha256: sha1,
        binaryBytes: MIN_PDF_V1
      }
    ];
    const prop = structuredClone(base);
    prop.version = "2.0";
    prop.documents = [
      {
        ...base.documents[0]!,
        fileName: "fuel-v2.pdf",
        fileSize: MIN_PDF_V2.byteLength,
        sha256: sha2,
        binaryBytes: MIN_PDF_V2
      }
    ];

    const baseSnap = snapshotFromStudioPack(base);
    const propSnap = snapshotFromStudioPack(prop);
    const diff = computeStudioReviewDiff(propSnap, baseSnap);
    const modPdfItem = diff.items.find((i) => i.id === "doc:pdf_1")!;
    const retiredItem = diff.items.find((i) => i.id === "doc:pdf_old")!;

    const host = document.createElement("div");
    document.body.appendChild(host);

    // Metadata-first PDF view renders FILE REPLACED + COMPARE PDF PAGES with 0 canvases
    renderStudioReviewEntityInspector({
      hostEl: host,
      item: modPdfItem,
      diff,
      baselineSnap: baseSnap,
      proposedSnap: propSnap,
      auditMode: false,
      pack: prop,
      onBeforeNavigateOut: () => {},
      registerBinaryTeardown: () => {}
    });
    expect(host.textContent).toContain("ORIGINAL — BASELINE (V1.0)");
    expect(host.textContent).toContain("PROPOSED — REVISED (V2.0)");
    expect(host.textContent).toContain("FILE REPLACED");
    expect(host.querySelector("#btn-studio-review-compare-pdf")).not.toBeNull();
    expect(host.querySelectorAll("canvas")).toHaveLength(0);

    // Toggle CHANGED ONLY hides unchanged TITLE / ATA rows while keeping changed FILE NAME / BINARY PAYLOAD
    const allRowCount = host.querySelectorAll(".studio-review-split-row").length;
    (host.querySelector("#btn-studio-review-fields-changed") as HTMLButtonElement).click();
    const changedRowCount = host.querySelectorAll(".studio-review-split-row").length;
    expect(changedRowCount).toBeLessThan(allRowCount);
    expect(changedRowCount).toBeGreaterThanOrEqual(2);

    // Retired item renders Set #1 RETIRED warning banner and omits OPEN IN TAB
    resetStudioReviewInspectorFieldsMode();
    renderStudioReviewEntityInspector({
      hostEl: host,
      item: retiredItem,
      diff,
      baselineSnap: baseSnap,
      proposedSnap: propSnap,
      auditMode: false,
      pack: prop,
      onBeforeNavigateOut: () => {},
      registerBinaryTeardown: () => {}
    });
    expect(host.querySelector("#studio-review-retired-callout")?.textContent).toContain(
      "PERSONAL ITEMS REMAIN UNTOUCHED"
    );
    expect(host.querySelector("#btn-studio-review-open-in-tab")).toBeNull();

    // QA plain-text summary & CSP-safe @media print sheet cleanup (0 <script> tags)
    const qaModel = {
      packName: "INSPECT PACK",
      packId: "inspect-pack",
      baselineLabel: "VS V1.0",
      proposedVersion: "2.0",
      modeLabel: "AUTHORING WORKSPACE",
      releaseNotes: "Updated fuel schematic.",
      diff,
      isReviewedFn: (it: { readonly id: string }) => it.id === "doc:pdf_1"
    };
    const summaryText = formatStudioReviewQaSummaryText(qaModel);
    expect(summaryText).toContain("SUMMARY: +0 ADDED • ~1 MODIFIED • -1 RETIRED");
    expect(summaryText).toContain("QA SIGN-OFF: REVIEWED 1 / 2");
    expect(summaryText).toContain("[X] ~ FUEL SCHEMATIC");
    expect(summaryText).toContain("[ ] - RETIRED DIAGRAM");

    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    printStudioReviewQaReport(qaModel);
    const printSheet = document.getElementById("studio-qa-print-sheet");
    expect(printSheet).not.toBeNull();
    expect(printSheet?.querySelectorAll("script")).toHaveLength(0);
    expect(printSpy).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("afterprint"));
    expect(document.getElementById("studio-qa-print-sheet")).toBeNull();
    expect(document.body.classList.contains("studio-printing-qa")).toBe(false);

    printSpy.mockRestore();
    host.remove();
  });

  it("blocks auth/session credentials and zip-bomb bounds on Standalone Audit .ZIP inputs", async () => {
    const cleanPack = createBlankStudioPack("CLEAN AUDIT");
    cleanPack.packId = "clean-audit";
    const cleanZip = (await compileMasterPackZipWithChangelog(cleanPack)).zipBytes;
    const baseEntries = unzipSync(cleanZip);
    const baseManifest = JSON.parse(strFromU8(baseEntries["manifest.json"]!)) as Record<
      string,
      unknown
    >;

    for (const poisonedManifest of [
      { ...baseManifest, crewToken: "secret" },
      { ...baseManifest, crew_invite: "DLCREW1:J:ABC" },
      { ...baseManifest, crew_session: "active" },
      { ...baseManifest, packName: "JOIN DLCREW1:J:SECRET" },
      { ...baseManifest, packName: "SPACE DLSPACE1:STATION" },
      { ...baseManifest, packName: "BEARER dl_eyJhbGciOiJFUzI1NiJ9.eyJ1IjoxfQ" }
    ]) {
      const poisonedZip = zipSync({
        ...baseEntries,
        "manifest.json": strToU8(JSON.stringify(poisonedManifest))
      });
      expect(() => extractPass1ComparableBaselineFromZipBytes(poisonedZip)).toThrow();
    }

    // Reject manifest.json > 1 MB in Pass-1
    const hugeManifestBytes = strToU8(
      JSON.stringify({ ...baseManifest, pad: "A".repeat(1_100_000) })
    );
    const hugeManifestZip = zipSync({
      "manifest.json": hugeManifestBytes
    });
    expect(() => extractPass1ComparableBaselineFromZipBytes(hugeManifestZip)).toThrow();
  });
});
