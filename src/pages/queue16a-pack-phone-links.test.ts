import { beforeEach, describe, expect, it } from "vitest";
import {
  getOrderedCompanyCategories,
  getPhoneContacts,
  getPhoneLinksPackMeta,
  getQuickLinks,
  initPhoneBookStore,
  initPhoneLinksPackMetaStore,
  initQuickLinksStore,
  savePhoneContact,
  saveQuickLink
} from "@entities/docs/phone-links";
import {
  createDocFolder,
  getAllDocFolders,
  getAllDocuments,
  initDocsStore,
  readDocumentBinary,
  saveBinaryDocument,
  saveTextCardDocument
} from "@entities/docs/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import { initStorageHealthStore } from "@entities/profile/storage-health";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import { duplicateTaskToPersonal } from "@entities/docs/pack-detach";
import {
  getAllTaskTemplates,
  initTasksStore,
  saveTaskTemplate,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  applyCompanyPackRestore,
  applyInspectedBackup,
  buildUnifiedFullBackupZipBytes,
  computeCompanyPackDiffPreview,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import {
  decodePhoneOrLinksQrPayload,
  encodeLinksQrPayload,
  encodePhoneQrPayload,
  openPhoneOrLinksQrPreviewModal
} from "@features/qr-sync/qr-phone-links";
import { parseSafeLibraryZipUrl } from "@features/qr-sync/qr-zip-url";
import {
  createLibraryPhoneLinksController,
  derivePhoneLinksCategoryView
} from "@pages/library/library-phone-links-view";
import { compileMasterPackZipBytes } from "@pages/studio/studio-zip";
import type { StudioWorkspacePack } from "@pages/studio/studio-state";
import { IDB_STORES } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";
import { CompanyPackLockError } from "@shared/lib/pack-ownership";
import { idbClear, idbPut } from "@shared/storage/idb";
import { deleteLocalPrefix, readLocalBinary } from "@shared/storage/opfs";

function makeMinimalPdfBytes(tag: string): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.4\n% ${tag}\n1 0 obj <<>> endobj\n%%EOF\n`);
}

async function buildPackFixture(params: {
  readonly version: string;
  readonly includeSecondDoc: boolean;
  readonly includeSecondFolder: boolean;
  readonly includeSecondTask: boolean;
  readonly includeOrdContacts: boolean;
  readonly taskNoteText?: string;
}): Promise<File> {
  const pdf1 = makeMinimalPdfBytes(`DOC1_${params.version}`);
  const pdf2 = makeMinimalPdfBytes(`DOC2_${params.version}`);
  const [sha1, sha2] = await Promise.all([sha256Hex(pdf1), sha256Hex(pdf2)]);

  const folders: StudioWorkspacePack["folders"] = [
    { id: "fld_ops", packItemId: "fld_ops", name: "LINE OPS", parentId: null },
    ...(params.includeSecondFolder
      ? [
          {
            id: "fld_temp",
            packItemId: "fld_temp",
            name: "WINTER OPS",
            parentId: null
          }
        ]
      : [])
  ];

  const documents: StudioWorkspacePack["documents"] = [
    {
      packItemId: "doc_mel_guide",
      kind: "pdf",
      title: "LINE MEL QUICK GUIDE",
      ata: "GENERAL",
      fleets: [],
      allFleets: true,
      folderId: "fld_ops",
      pinned: true,
      notes: "",
      cardBody: "",
      fileName: "mel-guide.pdf",
      mimeType: "application/pdf",
      fileSize: pdf1.byteLength,
      sha256: sha1,
      binaryBytes: pdf1
    },
    ...(params.includeSecondDoc
      ? [
          {
            packItemId: "doc_deice_bulletin",
            kind: "pdf" as const,
            title: "SEASONAL DEICE BULLETIN",
            ata: "30 ICE / RAIN",
            fleets: ["737-800"],
            allFleets: false,
            folderId: params.includeSecondFolder ? "fld_temp" : null,
            pinned: false,
            notes: "",
            cardBody: "",
            fileName: "deice.pdf",
            mimeType: "application/pdf",
            fileSize: pdf2.byteLength,
            sha256: sha2,
            binaryBytes: pdf2
          }
        ]
      : [])
  ];

  const tasks: StudioWorkspacePack["tasks"] = [
    {
      packItemId: "tsk_hyd_depress",
      title: "B737 HYD DEPRESSURIZE",
      ata: "29 HYD",
      fleets: ["737-800"],
      allFleets: false,
      lotoSteps: [
        {
          id: "s1",
          type: "cb",
          location: "P6-2 C4",
          description: "HYD PUMP A",
          custom: {}
        }
      ],
      cowlSteps: [],
      noteSteps: [{ id: "n1", text: params.taskNoteText ?? "VERIFY RESERVOIR ZERO PSI" }]
    },
    ...(params.includeSecondTask
      ? [
          {
            packItemId: "tsk_apu_oil",
            title: "APU OIL SERVICE CHECK",
            ata: "49 APU",
            fleets: [],
            allFleets: true,
            lotoSteps: [],
            cowlSteps: [],
            noteSteps: [{ id: "n2", text: "CHECK SIGHT GLASS" }]
          }
        ]
      : [])
  ];

  const phoneBook: StudioWorkspacePack["phoneBook"] = [
    {
      packItemId: "phn_dfw_mcc",
      name: "DFW LINE DESK",
      number: "(972) 555-0110",
      description: "Primary line desk",
      category: "STATION",
      stations: ["KDFW"]
    },
    {
      packItemId: "phn_central_moc",
      name: "CENTRAL MOC",
      number: "(800) 555-0199",
      description: "24/7 dispatch",
      category: "COMPANY",
      stations: ["ALL"]
    },
    ...(params.includeOrdContacts
      ? [
          {
            packItemId: "phn_ord_ramp",
            name: "ORD RAMP CONTROL",
            number: "(773) 555-0144",
            description: "Chicago ramp",
            category: "STATION",
            stations: ["KORD"]
          }
        ]
      : [])
  ];

  const links: StudioWorkspacePack["links"] = [
    {
      packItemId: "lnk_faa_drs",
      title: "FAA DRS PORTAL",
      url: "https://drs.faa.gov/",
      description: "Regulatory portal",
      category: "COMPANY",
      stations: ["ALL"]
    },
    ...(params.includeOrdContacts
      ? [
          {
            packItemId: "lnk_ord_deice",
            title: "ORD DEICE PAD STATUS",
            url: "https://ops.example.com/kord",
            description: "KORD pad board",
            category: "STATION",
            stations: ["KORD"]
          }
        ]
      : [])
  ];

  const pack: StudioWorkspacePack = {
    sourceMode: "zip_memory",
    dirHandle: null,
    packId: "fleet-ops-std",
    packName: "FLEET OPS STANDARD",
    version: params.version,
    categories: ["STATION", "COMPANY", "VENDOR", "EMERGENCY"],
    stations: ["KDFW", "KORD"],
    companyProfile: { companyFleets: [], carrierFilter: null },
    etopsConfig: { mode: "none", etopsAtaChapters: [] },
    fleetRoster: [],
    folders,
    documents,
    tasks,
    lotoConfig: {
      cbFormatMode: "oem",
      customTypes: [],
      customFields: [],
      customDoors: []
    },
    phoneBook,
    links,
    weatherAlerts: []
  };

  const zipBytes = await compileMasterPackZipBytes(pack);
  return new File([zipBytes as BlobPart], `downlock-pack-${params.version}.zip`, {
    type: "application/zip"
  });
}

describe("Build Queue #16A (Q16A.2) — Master Pack Importer, packId Retirement, Station-Aware PHONE/LINKS Tabs & DLPHONE1/DLLINKS1 QR", () => {
  beforeEach(async () => {
    document.body.innerHTML = "";
    await deleteLocalPrefix("downlock");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await updateProfile({
      lastName: "CARTER",
      firstInitial: "R",
      station: "DFW",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    await Promise.all([
      initStorageHealthStore(),
      initLotoConfigStore(),
      initDocsStore(),
      initTasksStore(),
      initPhoneBookStore(),
      initQuickLinksStore(),
      initPhoneLinksPackMetaStore()
    ]);
  });

  it("computes accurate COMPANY PACK PREVIEW diffs, retires v2-removed company items + OPFS binaries, and preserves personal docs/folders/tasks/phone/links", async () => {
    // Seed personal mechanic items across all 5 categories
    const personalFolder = await createDocFolder({ name: "MY PERSONAL NOTES" });
    await saveTextCardDocument({
      title: "MY TORQUE NOTES",
      ataChapter: "GENERAL",
      isGeneral: true,
      effectivity: [],
      folderId: personalFolder.id,
      cardBody: "PERSONAL CARD"
    });
    await saveTaskTemplate({
      title: "MY PERSONAL WALKAROUND",
      ataChapter: "GENERAL",
      allFleets: true,
      effectivity: [],
      lotoSteps: [],
      cowlSteps: [],
      noteSteps: [{ id: "p1", text: "CHECK TIRES" }]
    });
    await savePhoneContact({ name: "MY TOOL TRUCK", number: "2145550177" });
    await saveQuickLink({ title: "MY WEATHER BOOKMARK", url: "https://aviationweather.gov" });

    // Install Company Pack v1
    const v1File = await buildPackFixture({
      version: "2026.12.01",
      includeSecondDoc: true,
      includeSecondFolder: true,
      includeSecondTask: true,
      includeOrdContacts: true
    });
    const inspectedV1 = await inspectBackupFile(v1File);
    expect(inspectedV1.kind).toBe("company_pack_zip");
    const previewV1 = await computeCompanyPackDiffPreview(inspectedV1.companyPack!);
    expect(previewV1.newCount).toBe(11); // 2 folders + 2 docs + 2 tasks + 3 phones + 2 links
    expect(previewV1.updatedCount).toBe(0);
    expect(previewV1.retiredCount).toBe(0);
    expect(previewV1.personalUntouchedCount).toBe(5);

    const installV1 = await applyCompanyPackRestore(inspectedV1.companyPack!);
    expect(installV1.cancelled).toBe(false);
    expect(getAllDocuments()).toHaveLength(3); // 1 personal + 2 pack

    // Verify retireddoc OPFS binary exists on disk after v1
    const deiceDocV1 = getAllDocuments().find((d) => d.packItemId === "doc_deice_bulletin")!;
    expect(deiceDocV1.opfsPath).toBeTruthy();
    expect(await readDocumentBinary(deiceDocV1.id)).not.toBeNull();

    // Strict Folder Containment (Q16G.1): personal files cannot be saved inside company folders; save at root instead
    const winterFolder = getAllDocFolders().find((f) => f.packItemId === "fld_temp")!;
    await expect(
      saveBinaryDocument({
        title: "BLOCKED WINTER CHART",
        ataChapter: "30 ICE / RAIN",
        isGeneral: true,
        effectivity: [],
        folderId: winterFolder.id,
        fileName: "blocked-winter.pdf",
        mimeType: "application/pdf",
        data: makeMinimalPdfBytes("BLOCKED_WINTER")
      })
    ).rejects.toThrow(CompanyPackLockError);

    const personalPdfAtRoot = await saveBinaryDocument({
      title: "PERSONAL WINTER CHART",
      ataChapter: "30 ICE / RAIN",
      isGeneral: true,
      effectivity: [],
      folderId: null,
      fileName: "personal-winter.pdf",
      mimeType: "application/pdf",
      data: makeMinimalPdfBytes("PERSONAL_WINTER")
    });

    // Build Company Pack v2 retiring doc_deice_bulletin, fld_temp, tsk_apu_oil, phn_ord_ramp, lnk_ord_deice
    const v2File = await buildPackFixture({
      version: "2026.12.10",
      includeSecondDoc: false,
      includeSecondFolder: false,
      includeSecondTask: false,
      includeOrdContacts: false
    });
    const inspectedV2 = await inspectBackupFile(v2File);
    const previewV2 = await computeCompanyPackDiffPreview(inspectedV2.companyPack!);
    expect(previewV2.newCount).toBe(0);
    expect(previewV2.retiredCount).toBe(5);
    expect(previewV2.personalUntouchedCount).toBe(6); // 5 initial + personalPdfAtRoot

    await applyCompanyPackRestore(inspectedV2.companyPack!);

    // Retired doc metadata, retired empty company folder, AND retired OPFS binary are gone; personal PDF & active pack PDF remain intact
    expect(getAllDocuments().some((d) => d.packItemId === "doc_deice_bulletin")).toBe(false);
    expect(await readLocalBinary(deiceDocV1.opfsPath)).toBeNull();
    expect(await readDocumentBinary(personalPdfAtRoot.id)).not.toBeNull();
    expect(getAllDocuments().some((d) => d.title === "MY TORQUE NOTES")).toBe(true);
    expect(getAllDocFolders().find((f) => f.id === winterFolder.id)).toBeUndefined();

    // Retired task/phone/link removed while personal items remain untouched
    expect(getAllTaskTemplates().map((t) => t.title)).toEqual([
      "B737 HYD DEPRESSURIZE",
      "MY PERSONAL WALKAROUND"
    ]);
    expect(getPhoneContacts().map((p) => p.name)).toEqual([
      "CENTRAL MOC",
      "DFW LINE DESK",
      "MY TOOL TRUCK"
    ]);
    expect(getQuickLinks().map((l) => l.title)).toEqual([
      "FAA DRS PORTAL",
      "MY WEATHER BOOKMARK"
    ]);
  });

  it("prompts KEEP MINE vs REPLACE WITH PACK only when a pack task was locally edited by the mechanic", async () => {
    const v1File = await buildPackFixture({
      version: "1.0",
      includeSecondDoc: false,
      includeSecondFolder: false,
      includeSecondTask: false,
      includeOrdContacts: false,
      taskNoteText: "ORIGINAL PACK STEP"
    });
    const pkgV1 = await inspectBackupFile(v1File);
    await applyCompanyPackRestore(pkgV1.companyPack!);

    // Direct saveTaskTemplate mutation on a packId task is blocked (Q16G.1); DUPLICATE TO PERSONAL detaches cleanly
    const importedTask = getAllTaskTemplates().find(
      (t) => t.packItemId === "tsk_hyd_depress"
    )!;
    await expect(
      saveTaskTemplate({
        id: importedTask.id,
        title: importedTask.title,
        ataChapter: importedTask.ataChapter,
        allFleets: importedTask.allFleets,
        effectivity: importedTask.effectivity,
        lotoSteps: importedTask.lotoSteps,
        cowlSteps: importedTask.cowlSteps,
        noteSteps: [{ id: "local_edit", text: "MECHANIC CUSTOM LOCAL NOTE" }]
      })
    ).rejects.toThrow(CompanyPackLockError);

    const detachedPersonal = await duplicateTaskToPersonal(importedTask.id);
    expect(detachedPersonal.packId).toBeUndefined();

    // Seed a legacy pre-Q16G locally-edited pack task in IDB to verify v2 KEEP MINE vs REPLACE WITH PACK migration safety
    const legacyModified: TaskTemplateRecord = {
      ...importedTask,
      noteSteps: [{ id: "local_edit", text: "MECHANIC CUSTOM LOCAL NOTE" }]
    };
    await idbPut(IDB_STORES.TASK_TEMPLATES, legacyModified);
    await initTasksStore();

    const v2File = await buildPackFixture({
      version: "2.0",
      includeSecondDoc: false,
      includeSecondFolder: false,
      includeSecondTask: false,
      includeOrdContacts: false,
      taskNoteText: "UPDATED COMPANY V2 STEP"
    });
    const pkgV2 = await inspectBackupFile(v2File);
    const diff = await computeCompanyPackDiffPreview(pkgV2.companyPack!);
    expect(diff.modifiedTaskTitles).toEqual(["B737 HYD DEPRESSURIZE"]);

    // 1. KEEP MINE preserves mechanic's custom note
    await applyCompanyPackRestore(pkgV2.companyPack!, {
      resolveCompanyPackTaskConflict: async () => "keep_mine"
    });
    expect(
      getAllTaskTemplates().find((t) => t.id === importedTask.id)?.noteSteps[0]?.text
    ).toBe("MECHANIC CUSTOM LOCAL NOTE");

    // 2. REPLACE WITH PACK overwrites with v2 company task
    await applyCompanyPackRestore(pkgV2.companyPack!, {
      resolveCompanyPackTaskConflict: async () => "replace_with_pack"
    });
    expect(
      getAllTaskTemplates().find((t) => t.id === importedTask.id)?.noteSteps[0]?.text
    ).toBe("UPDATED COMPANY V2 STEP");
  });

  it("auto-filters PHONE & LINKS by PROFILE STATION, derives Option 2 G-1 category tabs (no ALL tab, hidden for solo users, PERSONAL last), and round-trips through downlock-backup.zip", async () => {
    // 1. Solo mechanic with only personal contacts -> category tabs completely hidden
    await savePhoneContact({ name: "SOLO HANGAR", number: "2145550101" });
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const ctrl = createLibraryPhoneLinksController({
      hostEl,
      onExitToMainLibrary: () => {}
    });
    ctrl.open("phone");
    expect(hostEl.querySelector("#lib-phone-cat-tabs")).toBeNull();
    expect(hostEl.textContent).toContain("SOLO HANGAR");

    // 2. Import Company Pack with KDFW + KORD + ALL contacts
    const packFile = await buildPackFixture({
      version: "1.0",
      includeSecondDoc: false,
      includeSecondFolder: false,
      includeSecondTask: false,
      includeOrdContacts: true
    });
    const pkg = await inspectBackupFile(packFile);
    await applyCompanyPackRestore(pkg.companyPack!);

    // At station DFW (KDFW): populated tabs are STATION | COMPANY | PERSONAL (no VENDOR/EMERGENCY, no ALL)
    ctrl.open("phone");
    const dfwTabs = Array.from(
      hostEl.querySelectorAll<HTMLButtonElement>("#lib-phone-cat-tabs .lib-quick-cat-tab")
    ).map((b) => b.textContent);
    expect(dfwTabs).toEqual(["STATION", "COMPANY", "PERSONAL"]);
    expect(dfwTabs).not.toContain("ALL");
    // Opens directly on first populated company category ("STATION") showing DFW LINE DESK, NOT ORD RAMP CONTROL
    expect(
      hostEl.querySelector("#lib-phone-cat-tabs .lib-quick-cat-tab.active")?.textContent
    ).toBe("STATION");
    expect(hostEl.textContent).toContain("DFW LINE DESK");
    expect(hostEl.textContent).not.toContain("ORD RAMP CONTROL");

    // Switch PROFILE STATION to ORD (KORD) -> auto-updates without any station switcher button!
    await updateProfile({ station: "ORD" });
    expect(hostEl.textContent).toContain("ORD RAMP CONTROL");
    expect(hostEl.textContent).not.toContain("DFW LINE DESK");

    // Switch PROFILE STATION to MIA (KMIA) -> STATION tab has 0 KMIA contacts so STATION tab disappears; opens on COMPANY ("ALL" station entry) | PERSONAL!
    const derivedMia = derivePhoneLinksCategoryView({
      entries: getPhoneContacts(),
      profileStationRaw: "MIA",
      orderedCompanyCategories: getOrderedCompanyCategories()
    });
    expect(derivedMia.showCategoryTabs).toBe(true);
    expect(derivedMia.categoryTabs).toEqual(["COMPANY", "PERSONAL"]);
    expect(derivedMia.activeCategory).toBe("COMPANY");

    // Round-trip through downlock-backup.zip
    const fullZipBytes = await buildUnifiedFullBackupZipBytes();
    await purgeAllLocalDeviceStorage();
    expect(getPhoneContacts()).toHaveLength(0);
    expect(getPhoneLinksPackMeta()).toHaveLength(0);

    const restoredPkg = await inspectBackupFile(
      new File([fullZipBytes as BlobPart], "downlock-backup.zip", {
        type: "application/zip"
      })
    );
    await applyInspectedBackup(restoredPkg);
    expect(getOrderedCompanyCategories()).toEqual([
      "STATION",
      "COMPANY",
      "VENDOR",
      "EMERGENCY"
    ]);
    expect(getPhoneContacts().some((c) => c.packItemId === "phn_dfw_mcc")).toBe(true);
  });

  it("parses DLPHONE1: and DLLINKS1: QRs, blocks expectedKind === crew_unlock, blocks non-https/auth keys, and merges idempotently via Class 1 preview modal", async () => {
    await savePhoneContact({ name: "PERSONAL BUDDY", number: "2145559999" });
    await saveQuickLink({ title: "PERSONAL DOCS", url: "https://faa.gov" });

    const phoneQr = encodePhoneQrPayload({
      category: "VENDOR",
      stations: ["KDFW"],
      packId: "fleet-ops-std",
      entries: [
        {
          name: "AOG TIRE VENDOR",
          number: "972-555-0188",
          description: "24/7 wheel & brake",
          packItemId: "phn_aog_tire"
        }
      ]
    });
    expect(phoneQr.startsWith("DLPHONE1:")).toBe(true);
    // Must not collide with external .zip URL parser
    expect(parseSafeLibraryZipUrl(phoneQr).kind).toBe("not_url");

    // Strictly rejected inside expectedKind === "crew_unlock"
    const crewReject = decodePhoneOrLinksQrPayload(phoneQr, "crew_unlock");
    expect(crewReject.ok).toBe(false);

    // Accepted inside LIBRARY SCAN QR ("any")
    const decodedPhone = decodePhoneOrLinksQrPayload(phoneQr, "any");
    expect(decodedPhone.ok).toBe(true);
    if (decodedPhone.ok) {
      openPhoneOrLinksQrPreviewModal(decodedPhone.payload);
      const importBtn = document.querySelector<HTMLButtonElement>(
        "#btn-qr-phone-links-import"
      );
      expect(importBtn).not.toBeNull();
      importBtn!.click();
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(getPhoneContacts().map((c) => c.name)).toEqual([
      "AOG TIRE VENDOR",
      "PERSONAL BUDDY"
    ]);

    // DLLINKS1: rejects non-https, non-443, and embedded Crew tokens
    expect(() =>
      encodeLinksQrPayload({
        category: "COMPANY",
        stations: ["ALL"],
        entries: [{ title: "BAD HTTP", url: "http://example.com" }]
      })
    ).toThrow();

    const forgedHttpLinksQr = `DLLINKS1:${JSON.stringify({
      v: 1,
      c: "COMPANY",
      s: ["ALL"],
      e: [["BAD PORT", "https://example.com:8443/ops"]]
    })}`;
    expect(decodePhoneOrLinksQrPayload(forgedHttpLinksQr, "any").ok).toBe(false);

    const forgedTokenQr = `DLPHONE1:${JSON.stringify({
      v: 1,
      c: "STATION",
      s: ["ALL"],
      crewToken: "dl_eyJhbGciOiJIUzI1NiJ9.secret",
      e: [["DESK", "2145550122"]]
    })}`;
    expect(decodePhoneOrLinksQrPayload(forgedTokenQr, "any").ok).toBe(false);

    const validLinksQr = encodeLinksQrPayload({
      category: "EMERGENCY",
      stations: ["ALL"],
      entries: [{ title: "SDS HAZMAT LOOKUP", url: "https://hazmat.example.com/sds" }]
    });
    expect(parseSafeLibraryZipUrl(validLinksQr).kind).toBe("not_url");
    const decodedLinks = decodePhoneOrLinksQrPayload(validLinksQr, "any");
    expect(decodedLinks.ok).toBe(true);
    if (decodedLinks.ok) {
      openPhoneOrLinksQrPreviewModal(decodedLinks.payload);
      document.querySelector<HTMLButtonElement>("#btn-qr-phone-links-import")!.click();
      await new Promise((r) => setTimeout(r, 30));
    }
    // Re-importing same QR is idempotent and preserves personal link
    if (decodedLinks.ok) {
      openPhoneOrLinksQrPreviewModal(decodedLinks.payload);
      document.querySelector<HTMLButtonElement>("#btn-qr-phone-links-import")!.click();
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(getQuickLinks().map((l) => l.title)).toEqual([
      "PERSONAL DOCS",
      "SDS HAZMAT LOOKUP"
    ]);
  });
});
