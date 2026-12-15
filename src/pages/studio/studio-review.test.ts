import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  alignOrderedItemsLcs,
  computeStudioReviewDiff,
  extractPass1ComparableBaselineFromZipBytes,
  snapshotFromStudioPack
} from "@pages/studio/studio-diff-engine";
import {
  compileMasterPackZipWithChangelog,
  loadStudioPackFromWebkitDirectoryFiles,
  loadStudioPackFromZipBytes
} from "@pages/studio/studio-fs";
import { extractSingleSnapshotDocBinary } from "@pages/studio/studio-review-binary";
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
  getEffectiveStudioReviewBaseline,
  getStudioState,
  isStudioReviewItemReviewed,
  markStudioDirty,
  openStudioPackInMemory,
  resetStudioVolatileState,
  setStudioAuditZipSlot,
  swapStudioAuditZipSlots,
  toggleStudioReviewItemReviewed
} from "@pages/studio/studio-state";
import { LIMITS } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";

const MIN_PDF_V1 = strToU8("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");
const MIN_PDF_V2 = strToU8(
  "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n%%EOF\n"
);
const VALID_PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82
]);

describe("Queue #16E — Studio REVIEW Split-Pane QA Workbench, Diff Engine & Standalone Audit Mode", () => {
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

  it("diffs all 6 entity families accurately (added, modified, retired, unchanged) and keeps version-only bumps quiet", async () => {
    const basePack = createBlankStudioPack("METRO OPS");
    basePack.packId = "metro-ops";
    basePack.version = "2026.12.01";
    basePack.companyProfile = { companyFleets: ["737-800"], carrierFilter: "AA" };
    basePack.stations = ["DFW"];
    basePack.fleetRoster = [
      { tail: "N101DL", nose: "101", fleet: "737-800", etops: false },
      { tail: "N102DL", nose: "102", fleet: "737-800", etops: false }
    ];
    basePack.folders = [
      { id: "fld_hyd", packItemId: "fld_hyd", name: "HYDRAULICS", parentId: null }
    ];
    const shaPdf1 = await sha256Hex(MIN_PDF_V1);
    basePack.documents = [
      {
        packItemId: "doc_card_1",
        kind: "card",
        title: "A-SYS ISOLATION",
        ata: "29 HYD",
        fleets: ["737-800"],
        allFleets: false,
        folderId: "fld_hyd",
        pinned: false,
        notes: "",
        cardBody: "STEP 1 CHECK QTY\nCALL MCC 214-555-2400",
        fileName: "doc_card_1.card.json",
        mimeType: "text/plain",
        fileSize: 38,
        sha256: "",
        binaryBytes: null
      },
      {
        packItemId: "doc_pdf_retire",
        kind: "pdf",
        title: "LEGACY HYD CHART",
        ata: "29 HYD",
        fleets: [],
        allFleets: true,
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "",
        fileName: "legacy.pdf",
        mimeType: "application/pdf",
        fileSize: MIN_PDF_V1.byteLength,
        sha256: shaPdf1,
        binaryBytes: MIN_PDF_V1
      }
    ];
    basePack.tasks = [
      {
        packItemId: "task_1",
        title: "HYD PUMP SWAP",
        ata: "29 HYD",
        fleets: ["737-800"],
        allFleets: false,
        lotoSteps: [
          { type: "cb", location: "P6-2 A1", description: "EDP 1", custom: {} }
        ],
        cowlSteps: [{ cardId: "lh_eng_cowl", label: "LH FAN COWL" }],
        noteSteps: [{ text: "VERIFY ZERO PSI" }]
      }
    ];
    basePack.lotoConfig = {
      cbFormatMode: "oem",
      customTypes: [{ id: "lt_1", label: "FUEL SHUTOFF", category: "device" }],
      customFields: [
        {
          id: "lf_1",
          label: "TAG SERIAL",
          placeholder: "TAG-001",
          appliesToTypes: ["cb"]
        }
      ],
      customDoors: [{ id: "ld_1", label: "TAIL SKID PANEL", allFleets: true, fleets: [] }]
    };
    basePack.phoneBook = [
      {
        packItemId: "ph_1",
        name: "DFW MCC",
        number: "214-555-2400",
        description: "24/7 DESK",
        category: "COMPANY",
        stations: ["DFW"]
      }
    ];
    basePack.links = [
      {
        packItemId: "lnk_1",
        title: "TECH PUBS",
        url: "https://downlockhud.app/docs",
        description: "PORTAL",
        category: "COMPANY",
        stations: ["DFW"]
      }
    ];

    const baseSnap = snapshotFromStudioPack(basePack);

    // Version-only bump stays 100% quiet in REVIEW queue
    const versionBumpPack = structuredClone(basePack);
    versionBumpPack.version = "2026.12.02";
    const quietDiff = computeStudioReviewDiff(
      snapshotFromStudioPack(versionBumpPack),
      baseSnap
    );
    expect(quietDiff.items).toHaveLength(0);

    // Mutate across all 6 entity families
    const revPack = structuredClone(basePack);
    revPack.version = "2026.12.02";
    revPack.companyProfile = {
      companyFleets: ["737-800", "737-MAX8"],
      carrierFilter: "AA"
    };
    revPack.stations = ["DFW", "ORD"];
    revPack.fleetRoster = [
      { tail: "N101DL", nose: "101A", fleet: "737-800", etops: false }, // modified
      { tail: "N103DL", nose: "103", fleet: "737-MAX8", etops: false } // added (N102DL retired)
    ];
    revPack.documents = [
      {
        ...revPack.documents[0]!,
        pinned: true,
        cardBody: "STEP 1 CHECK RESERVOIR QTY\nCALL MCC 214-555-2400\nPORTAL https://downlockhud.app/hyd"
      }
      // doc_pdf_retire removed -> retired
    ];
    revPack.tasks[0]!.noteSteps = [
      { text: "CHOCK WHEELS" },
      { text: "VERIFY ZERO PSI" }
    ];
    revPack.lotoConfig.cbFormatMode = "generic";
    revPack.phoneBook[0]!.number = "214-555-2499";
    revPack.links.push({
      packItemId: "lnk_2",
      title: "MEL PORTAL",
      url: "https://downlockhud.app/mel",
      description: "",
      category: "COMPANY",
      stations: ["ORD"]
    });

    const revSnap = snapshotFromStudioPack(revPack);
    const diff = computeStudioReviewDiff(revSnap, baseSnap);

    expect(diff.addedCount).toBe(2); // tail:N103DL, link:lnk_2
    expect(diff.retiredCount).toBe(2); // tail:N102DL, doc:doc_pdf_retire
    expect(diff.modifiedCount).toBe(7); // profile, tail:N101DL, doc:doc_card_1, task:task_1, loto:cb_fmt, dir:config, phone:ph_1
    expect(diff.items.map((it) => it.section)).toEqual(
      expect.arrayContaining(["profile", "fleet", "docs", "tasks", "loto", "phone_links"])
    );
  });

  it("aligns ordered steps & lines with LCS spacers so downstream unchanged rows stay horizontally locked", () => {
    const baselineSteps = ["ISOLATE CB A1", "OPEN LH COWL", "TORQUE FILTER", "CLOSE LH COWL"];
    const proposedSteps = [
      "ISOLATE CB A1",
      "INSTALL SAFETY LOCK",
      "OPEN LH COWL",
      "TORQUE NEW FILTER 120 IN-LBS",
      "CLOSE LH COWL"
    ];

    const aligned = alignOrderedItemsLcs(
      baselineSteps,
      proposedSteps,
      (s) => s,
      () => true
    );

    expect(aligned).toEqual([
      { status: "unchanged", left: "ISOLATE CB A1", right: "ISOLATE CB A1", leftIndex: 0, rightIndex: 0 },
      { status: "added", left: null, right: "INSTALL SAFETY LOCK", leftIndex: null, rightIndex: 1 },
      { status: "unchanged", left: "OPEN LH COWL", right: "OPEN LH COWL", leftIndex: 1, rightIndex: 2 },
      {
        status: "modified",
        left: "TORQUE FILTER",
        right: "TORQUE NEW FILTER 120 IN-LBS",
        leftIndex: 2,
        rightIndex: 3
      },
      { status: "unchanged", left: "CLOSE LH COWL", right: "CLOSE LH COWL", leftIndex: 3, rightIndex: 4 }
    ]);
  });

  it("detects Pass-1 SHA-256 FILE REPLACED vs FILE UNCHANGED without decompressing binaries and lazily extracts single pairs across all 3 source modes", async () => {
    const sha1 = await sha256Hex(MIN_PDF_V1);
    const sha2 = await sha256Hex(MIN_PDF_V2);
    const shaPng = await sha256Hex(VALID_PNG_1X1);

    const p1 = createBlankStudioPack("BINARY PACK");
    p1.packId = "bin-pack";
    p1.version = "1.0";
    p1.documents = [
      {
        packItemId: "pdf_main",
        kind: "pdf",
        title: "MAIN SCHEMATIC",
        ata: "29 HYD",
        fleets: [],
        allFleets: true,
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "",
        fileName: "main.pdf",
        mimeType: "application/pdf",
        fileSize: MIN_PDF_V1.byteLength,
        sha256: sha1,
        binaryBytes: MIN_PDF_V1
      },
      {
        packItemId: "img_unrequested",
        kind: "image",
        title: "PLACARD PNG",
        ata: "11 PLACARDS",
        fleets: [],
        allFleets: true,
        folderId: null,
        pinned: false,
        notes: "",
        cardBody: "",
        fileName: "placard.png",
        mimeType: "image/png",
        fileSize: VALID_PNG_1X1.byteLength,
        sha256: shaPng,
        binaryBytes: VALID_PNG_1X1
      }
    ];
    const v1Compiled = await compileMasterPackZipWithChangelog(p1);

    const p2 = structuredClone(p1);
    p2.version = "2.0";
    p2.documents[0] = {
      ...p2.documents[0]!,
      fileSize: MIN_PDF_V2.byteLength,
      sha256: sha2,
      binaryBytes: MIN_PDF_V2
    };
    p2.documents[1] = {
      ...p2.documents[1]!,
      title: "PLACARD PNG RENAMED" // metadata-only edit, SHA-256 unchanged!
    };
    const v2Compiled = await compileMasterPackZipWithChangelog(p2);

    // Poison unrequested placard.png bytes inside v1.zip to prove Pass-1 diff + single-entry pdf_main extract never touch placard.png!
    const v1Entries = unzipSync(v1Compiled.zipBytes);
    const placardKey = Object.keys(v1Entries).find((k) => k.includes("img_unrequested"));
    expect(placardKey).toBeDefined();
    v1Entries[placardKey!] = strToU8("CORRUPTED_UNREQUESTED_BINARY");
    const v1WithCorruptOtherEntry = zipSync(v1Entries);

    // Mode C: Standalone Audit BASE .ZIP vs PROPOSED .ZIP
    const basePass1 = extractPass1ComparableBaselineFromZipBytes(v1WithCorruptOtherEntry);
    const propPass1 = extractPass1ComparableBaselineFromZipBytes(v2Compiled.zipBytes);
    const auditDiff = computeStudioReviewDiff(propPass1.snapshot, basePass1.snapshot);
    expect(auditDiff.modifiedCount).toBe(2);
    expect(basePass1.snapshot.docsMap.get("pdf_main")?.contentKey).not.toBe(
      propPass1.snapshot.docsMap.get("pdf_main")?.contentKey
    );
    expect(basePass1.snapshot.docsMap.get("img_unrequested")?.contentKey).toBe(
      propPass1.snapshot.docsMap.get("img_unrequested")?.contentKey
    );

    // Single-pair lazy extraction succeeds for pdf_main without touching img_unrequested
    const extractedBasePdf = await extractSingleSnapshotDocBinary(basePass1.snapshot, "pdf_main");
    const extractedPropPdf = await extractSingleSnapshotDocBinary(propPass1.snapshot, "pdf_main");
    expect(extractedBasePdf.kind).toBe("pdf");
    expect(Array.from(extractedBasePdf.bytes)).toEqual(Array.from(MIN_PDF_V1));
    expect(Array.from(extractedPropPdf.bytes)).toEqual(Array.from(MIN_PDF_V2));

    // Requesting the poisoned img_unrequested fails strict magic-byte/checksum verification on demand
    await expect(
      extractSingleSnapshotDocBinary(basePass1.snapshot, "img_unrequested")
    ).rejects.toThrow();

    // Mode A: ZIP IN MEMORY baseline vs live RAM edit
    const openedZipPack = await loadStudioPackFromZipBytes(v1Compiled.zipBytes);
    openedZipPack.documents[0] = {
      ...openedZipPack.documents[0]!,
      fileSize: MIN_PDF_V2.byteLength,
      sha256: sha2,
      binaryBytes: MIN_PDF_V2
    };
    const zipMemBase = await extractSingleSnapshotDocBinary(
      getEffectiveStudioReviewBaseline(openedZipPack),
      "pdf_main"
    );
    const zipMemProp = await extractSingleSnapshotDocBinary(
      snapshotFromStudioPack(openedZipPack),
      "pdf_main"
    );
    expect(Array.from(zipMemBase.bytes)).toEqual(Array.from(MIN_PDF_V1));
    expect(Array.from(zipMemProp.bytes)).toEqual(Array.from(MIN_PDF_V2));

    // Mode B: FOLDER (both RELEASES/*.zip baseline AND initial folder snapshot without RELEASES/*.zip) vs live RAM edit
    p2.sourceMode = "folder_rw";
    p2.autoBaseline = basePass1.snapshot;
    const liveFolderRamSnap = snapshotFromStudioPack(p2);
    const extractedLiveRam = await extractSingleSnapshotDocBinary(liveFolderRamSnap, "pdf_main");
    expect(Array.from(extractedLiveRam.bytes)).toEqual(Array.from(MIN_PDF_V2));

    const folderFile = new File([MIN_PDF_V1.slice()], "main.pdf", {
      type: "application/pdf"
    });
    Object.defineProperty(folderFile, "webkitRelativePath", {
      value: "company-folder/DOCUMENTS/main.pdf"
    });
    const folderNoReleasePack = await loadStudioPackFromWebkitDirectoryFiles([folderFile]);
    expect(folderNoReleasePack.autoBaseline).toBeNull();
    expect(folderNoReleasePack.folderSessionBaseline).not.toBeNull();
    const folderDocId = folderNoReleasePack.documents[0]!.packItemId;
    folderNoReleasePack.documents[0] = {
      ...folderNoReleasePack.documents[0]!,
      fileSize: MIN_PDF_V2.byteLength,
      sha256: sha2,
      binaryBytes: MIN_PDF_V2
    };
    const folderSnapBase = await extractSingleSnapshotDocBinary(
      getEffectiveStudioReviewBaseline(folderNoReleasePack),
      folderDocId
    );
    const folderSnapProp = await extractSingleSnapshotDocBinary(
      snapshotFromStudioPack(folderNoReleasePack),
      folderDocId
    );
    expect(Array.from(folderSnapBase.bytes)).toEqual(Array.from(MIN_PDF_V1));
    expect(Array.from(folderSnapProp.bytes)).toEqual(Array.from(MIN_PDF_V2));

    // Enforce MAX_DOC_BYTES safety cap on lazy extraction
    const oversizedPack = createBlankStudioPack("OVERSIZED");
    oversizedPack.documents = [
      {
        ...p1.documents[0]!,
        binaryBytes: new Uint8Array(LIMITS.MAX_DOC_BYTES + 16)
      }
    ];
    await expect(
      extractSingleSnapshotDocBinary(snapshotFromStudioPack(oversizedPack), "pdf_main")
    ).rejects.toThrow(/15 MB PER-FILE SAFETY LIMIT/i);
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
    openStudioPackInMemory(livePack, "review");
    markStudioDirty();

    const diff1 = computeStudioReviewDiff(snapshotFromStudioPack(livePack), baseSnap);
    expect(diff1.items).toHaveLength(1);
    const tailItem1 = diff1.items[0]!;
    toggleStudioReviewItemReviewed(tailItem1.id, tailItem1.reviewFingerprint, false);
    expect(isStudioReviewItemReviewed(tailItem1.id, tailItem1.reviewFingerprint, false)).toBe(true);
    expect(countStudioReviewedDiffItems(diff1.items, false)).toBe(1);

    // Enter Standalone Audit Mode over active dirty authoring session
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

    // Exit Audit Mode: releases raw Uint8Array buffers and leaves authoring pack + dirty + reviewed intact
    exitStudioStandaloneAuditMode();
    expect(getStudioState().audit.active).toBe(false);
    expect(auditBaseSlot.snapshot.binaryHolder.archiveBytes).toBeNull();
    expect(auditPropSlot.snapshot.binaryHolder.archiveBytes).toBeNull();
    expect(getStudioState().isDirty).toBe(true);
    expect(getStudioState().pack?.fleetRoster[0]?.nose).toBe("501B");
    expect(isStudioReviewItemReviewed(tailItem1.id, tailItem1.reviewFingerprint, false)).toBe(true);

    // Re-editing N501DL changes content fingerprint -> automatically resets to unreviewed!
    livePack.fleetRoster[0]!.nose = "501C";
    const diff2 = computeStudioReviewDiff(snapshotFromStudioPack(livePack), baseSnap);
    const tailItem2 = diff2.items[0]!;
    expect(tailItem2.reviewFingerprint).not.toBe(tailItem1.reviewFingerprint);
    expect(isStudioReviewItemReviewed(tailItem2.id, tailItem2.reviewFingerprint, false)).toBe(false);
    expect(countStudioReviewedDiffItems(diff2.items, false)).toBe(0);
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
