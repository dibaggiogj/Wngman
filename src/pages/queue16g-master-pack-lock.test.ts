import { beforeEach, describe, expect, it } from "vitest";
import {
  applyTaskTemplateToAircraft,
  getActiveAircraft,
  initAircraftStore,
  openOrFocusAircraftTab
} from "@entities/aircraft/store";
import {
  duplicateCardDocToPersonal,
  duplicateTaskToPersonal
} from "@entities/docs/pack-detach";
import {
  deletePhoneContact,
  deleteQuickLink,
  getPhoneContacts,
  getPhoneLinksPackMeta,
  getQuickLinks,
  initPhoneBookStore,
  initPhoneLinksPackMetaStore,
  initQuickLinksStore,
  mergeQrPhoneContacts,
  mergeQrQuickLinks,
  savePhoneContact,
  saveQuickLink
} from "@entities/docs/phone-links";
import {
  canCreateSubfolder,
  canMoveFolderToParent,
  createDocFolder,
  deleteDocFolderAndDocs,
  deleteDocFolderOnly,
  deleteDocument,
  getAllDocFolders,
  getAllDocuments,
  getDocumentById,
  initDocsStore,
  moveDocFolder,
  moveDocumentToFolder,
  renameDocFolder,
  saveBinaryDocument,
  saveDocumentLastPage,
  saveTextCardDocument,
  toggleDocumentPinned,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  addCustomDoorDefinition,
  addCustomLotoType,
  addLotoCustomField,
  getLotoConfig,
  getLotoTypeById,
  initLotoConfigStore,
  removeDoorDefinition,
  removeLotoCustomField,
  removeLotoType,
  resetAllLotoConfigToDefault,
  setCbDisplayFormat
} from "@entities/loto-config/store";
import {
  getCompanyFleetRoster,
  getEtopsControlVisibility,
  getInstalledCompanyPackSummary,
  initCompanyPackPrefsStore,
  isCompanyPackEtopsLocked,
  setEtopsControlVisibility
} from "@entities/profile/company-pack-prefs";
import { initStorageHealthStore } from "@entities/profile/storage-health";
import {
  addWorkHistoryEntry,
  exportFavoritesAndHistorySnapshot,
  getProfile,
  initProfileStore,
  updateProfile
} from "@entities/profile/store";
import {
  deleteTaskTemplate,
  getAllTaskTemplates,
  initTasksStore,
  saveTaskTemplate
} from "@entities/tasks/store";
import {
  getCustomCalcs,
  initCustomCalcsStore,
  saveCustomCalc
} from "@entities/toolkit/custom-calcs";
import {
  exportToolPresetsForBackup,
  initToolPresetsStore,
  upsertToolPreset
} from "@entities/toolkit/presets";
import {
  applyCompanyPackRestore,
  applyInspectedBackup,
  buildUnifiedFullBackupZipBytes,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import { openRemoveMasterPackConfirmModal } from "@features/backup-io/backup-modals";
import {
  getInstalledCompanyPackCounts,
  removeInstalledMasterPack
} from "@features/backup-io/pack-remove";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import { createEtopsControlExperienceBox } from "@pages/profile/profile-pack-onboarding";
import { createHardenedClearStorageButton } from "@pages/profile/profile-storage-ui";
import {
  decodeAndApplyQrPayload,
  encodeDocCardQrPayload,
  encodeLotoConfigQrPayload,
  encodeTaskQrPayload,
  packCompressedJson
} from "@features/qr-sync/qr-payloads";
import {
  decodePhoneOrLinksQrPayload,
  encodeLinksQrPayload,
  encodePhoneQrPayload,
  openPhoneOrLinksQrPreviewModal
} from "@features/qr-sync/qr-phone-links";
import { compileMasterPackZipBytes } from "@pages/studio/studio-zip";
import type { StudioWorkspacePack } from "@pages/studio/studio-state";
import { IDB_STORES } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";
import {
  CompanyPackLockError,
  hasCompanyPackOwnership
} from "@shared/lib/pack-ownership";
import { idbClear, idbGet } from "@shared/storage/idb";
import { deleteLocalPrefix, readLocalBinary } from "@shared/storage/opfs";
import { closeAllModals } from "@shared/ui/toast-modal";

function makePdfBytes(tag: string): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.4\n% ${tag}\n1 0 obj <<>> endobj\n%%EOF\n`);
}

async function buildQ16gPackFile(params?: {
  readonly version?: string;
  readonly etopsMode?: "by_tail" | "none";
}): Promise<File> {
  const pdf = makePdfBytes(`Q16G_PDF_${params?.version ?? "1.0"}`);
  const sha = await sha256Hex(pdf);
  const pack: StudioWorkspacePack = {
    sourceMode: "zip_memory",
    dirHandle: null,
    packId: "apex-maint-std",
    packName: "APEX MAINT STANDARD",
    version: params?.version ?? "2026.12.15",
    categories: ["STATION", "COMPANY"],
    stations: ["KDFW", "ALL"],
    companyProfile: { companyFleets: ["737-800", "737-MAX 8"], carrierFilter: "AA" },
    etopsConfig: {
      mode: params?.etopsMode ?? "by_tail",
      etopsAtaChapters: params?.etopsMode === "none" ? [] : ["24", "29", "49"]
    },
    fleetRoster: [
      { tail: "N8918Q", nose: "891", fleet: "737-800", etops: true },
      { tail: "C-FGDT", nose: "3501", fleet: "737-MAX 8", etops: true }
    ],
    folders: [
      { id: "fld_company_ops", packItemId: "fld_company_ops", name: "COMPANY OPS", parentId: null }
    ],
    documents: [
      {
        packItemId: "doc_company_pdf",
        kind: "pdf",
        title: "COMPANY MEL DISPATCH PDF",
        ata: "GENERAL",
        fleets: [],
        allFleets: true,
        folderId: "fld_company_ops",
        pinned: false,
        notes: "",
        cardBody: "",
        fileName: "company-mel.pdf",
        mimeType: "application/pdf",
        fileSize: pdf.byteLength,
        sha256: sha,
        binaryBytes: pdf
      },
      {
        packItemId: "doc_company_card",
        kind: "card",
        title: "COMPANY HYD ISOLATION CARD",
        ata: "29 HYD",
        fleets: ["737-800"],
        allFleets: false,
        folderId: "fld_company_ops",
        pinned: false,
        notes: "REF AMM 29-11",
        cardBody: "VERIFY RESERVOIR PRESSURE ZERO PSI",
        fileName: "",
        mimeType: "text/plain",
        fileSize: 34,
        sha256: await sha256Hex(new TextEncoder().encode("VERIFY RESERVOIR PRESSURE ZERO PSI")),
        binaryBytes: null
      }
    ],
    tasks: [
      {
        packItemId: "tsk_company_hyd",
        title: "COMPANY B737 HYD LOTO",
        ata: "29 HYD",
        fleets: ["737-800"],
        allFleets: false,
        lotoSteps: [
          { id: "ls1", type: "ltype_co_sleeve", location: "FLT DECK", description: "HYD SLEEVE", custom: {} }
        ],
        cowlSteps: [{ id: "cs1", cardId: "door_co_fwd_ee", label: "COMPANY FWD E&E ACCESS" }],
        noteSteps: [{ id: "ns1", text: "INSTALL WARNING TAG" }]
      }
    ],
    lotoConfig: {
      cbFormatMode: "oem",
      customTypes: [
        { id: "ltype_co_sleeve", label: "COMPANY SLEEVE", category: "device", isBuiltIn: false }
      ],
      customFields: [
        { id: "lfield_co_seal", label: "SEAL #", placeholder: "SEAL #", appliesToTypes: [] }
      ],
      customDoors: [
        { id: "door_co_fwd_ee", label: "COMPANY FWD E&E ACCESS", allFleets: false, fleets: ["737-800"], isBuiltIn: false }
      ]
    },
    phoneBook: [
      {
        packItemId: "phn_co_mcc",
        name: "APEX MCC DESK",
        number: "800-555-0190",
        description: "24/7 MCC",
        category: "COMPANY",
        stations: ["ALL"]
      }
    ],
    links: [
      {
        packItemId: "lnk_co_portal",
        title: "APEX TECH PORTAL",
        url: "https://tech.example.com/manuals",
        description: "Manuals",
        category: "COMPANY",
        stations: ["ALL"]
      }
    ]
  };
  const zipBytes = await compileMasterPackZipBytes(pack);
  return new File([zipBytes as BlobPart], "apex-pack.zip", { type: "application/zip" });
}

describe("Build Queue #16G (Q16G.1) — packId Ownership Guards, Folder Containment, QR Collisions, Detach, Remove Master Pack & Backup Round-Trip", () => {
  beforeEach(async () => {
    closeAllModals();
    document.body.innerHTML = "";
    await deleteLocalPrefix("downlock");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await updateProfile({
      lastName: "MORGAN",
      firstInitial: "K",
      station: "DFW",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] },
      carrierFilter: ["WN"],
      crewToken: "dl_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjF9.sig",
      crewGroupId: "KR9X2P4M"
    });
    await Promise.all([
      initStorageHealthStore(),
      initCompanyPackPrefsStore(),
      initLotoConfigStore(),
      initDocsStore(),
      initTasksStore(),
      initPhoneBookStore(),
      initQuickLinksStore(),
      initPhoneLinksPackMetaStore(),
      initCustomCalcsStore(),
      initToolPresetsStore(),
      initAircraftStore()
    ]);
  });

  it("enforces store-level write guards, strict folder containment, separate local PIN/lastPage prefs, and DUPLICATE TO PERSONAL", async () => {
    const pkg = await inspectBackupFile(await buildQ16gPackFile());
    await applyCompanyPackRestore(pkg.companyPack!);

    const companyFolder = getAllDocFolders().find((f) => hasCompanyPackOwnership(f))!;
    const companyPdf = getAllDocuments().find((d) => d.kind === "pdf" && hasCompanyPackOwnership(d))!;
    const companyCard = getAllDocuments().find((d) => d.kind === "card" && hasCompanyPackOwnership(d))!;
    const companyTask = getAllTaskTemplates().find(hasCompanyPackOwnership)!;
    const companyPhone = getPhoneContacts().find(hasCompanyPackOwnership)!;
    const companyLink = getQuickLinks().find(hasCompanyPackOwnership)!;

    // 1. Direct edit/rename/move/delete rejected across all 6 mutable stores
    await expect(renameDocFolder(companyFolder.id, "HACKED")).rejects.toThrow(CompanyPackLockError);
    await expect(deleteDocFolderOnly(companyFolder.id)).rejects.toThrow(CompanyPackLockError);
    await expect(deleteDocFolderAndDocs(companyFolder.id)).rejects.toThrow(CompanyPackLockError);
    await expect(
      saveTextCardDocument({
        id: companyCard.id,
        title: "HACKED",
        ataChapter: "29 HYD",
        isGeneral: true,
        effectivity: [],
        cardBody: "X"
      })
    ).rejects.toThrow(CompanyPackLockError);
    await expect(moveDocumentToFolder(companyCard.id, null)).rejects.toThrow(CompanyPackLockError);
    await expect(deleteDocument(companyPdf.id)).rejects.toThrow(CompanyPackLockError);
    await expect(
      saveTaskTemplate({ ...companyTask, id: companyTask.id, title: "HACKED" })
    ).rejects.toThrow(CompanyPackLockError);
    await expect(deleteTaskTemplate(companyTask.id)).rejects.toThrow(CompanyPackLockError);
    await expect(removeLotoType("ltype_co_sleeve")).rejects.toThrow(CompanyPackLockError);
    await expect(removeLotoCustomField("lfield_co_seal")).rejects.toThrow(CompanyPackLockError);
    await expect(removeDoorDefinition("door_co_fwd_ee")).rejects.toThrow(CompanyPackLockError);
    await expect(addCustomLotoType("COMPANY SLEEVE", "device")).rejects.toThrow(CompanyPackLockError);
    await expect(addLotoCustomField({ label: "SEAL #" })).rejects.toThrow(CompanyPackLockError);
    await expect(
      addCustomDoorDefinition({ label: "COMPANY FWD E&E ACCESS", allFleets: true, fleets: [] })
    ).rejects.toThrow(CompanyPackLockError);
    await expect(savePhoneContact({ name: "X", number: "2145550100" }, companyPhone.id)).rejects.toThrow(
      CompanyPackLockError
    );
    await expect(deletePhoneContact(companyPhone.id)).rejects.toThrow(CompanyPackLockError);
    await expect(
      saveQuickLink({ title: "X", url: "https://example.com" }, companyLink.id)
    ).rejects.toThrow(CompanyPackLockError);
    await expect(deleteQuickLink(companyLink.id)).rejects.toThrow(CompanyPackLockError);

    // 2. Strict folder containment: personal folders/files cannot nest inside company folders, but same-named personal folder at root is allowed
    expect(canCreateSubfolder(companyFolder.id)).toBe(false);
    await expect(createDocFolder({ name: "SUB", parentId: companyFolder.id })).rejects.toThrow(
      CompanyPackLockError
    );
    const personalSameNameFolder = await createDocFolder({ name: "COMPANY OPS", parentId: null });
    expect(hasCompanyPackOwnership(personalSameNameFolder)).toBe(false);
    expect(canMoveFolderToParent(personalSameNameFolder.id, companyFolder.id).ok).toBe(false);
    await expect(moveDocFolder(personalSameNameFolder.id, companyFolder.id)).rejects.toThrow();

    const personalCard = await saveTextCardDocument({
      title: "MY PERSONAL CARD",
      ataChapter: "GENERAL",
      isGeneral: true,
      effectivity: [],
      folderId: personalSameNameFolder.id,
      cardBody: "PERSONAL BODY"
    });
    await expect(moveDocumentToFolder(personalCard.id, companyFolder.id)).rejects.toThrow(
      CompanyPackLockError
    );

    // 3. Separate local PIN ★ and PDF lastPage never mutate raw DOCS_META in IndexedDB
    const rawBefore = await idbGet<LocalDocumentMeta>(IDB_STORES.DOCS_META, companyPdf.id);
    await toggleDocumentPinned(companyPdf.id);
    await saveDocumentLastPage(companyPdf.id, 4);
    const rawAfter = await idbGet<LocalDocumentMeta>(IDB_STORES.DOCS_META, companyPdf.id);
    expect(rawAfter).toEqual(rawBefore);
    expect(getDocumentById(companyPdf.id)?.pinned).toBe(true);
    expect(getDocumentById(companyPdf.id)?.lastPage).toBe(4);

    // 4. DUPLICATE TO PERSONAL works on Tasks & Quick Ref Cards (root, zero packId), blocked on PDFs
    await expect(duplicateCardDocToPersonal(companyPdf.id)).rejects.toThrow(CompanyPackLockError);
    const dupCard = await duplicateCardDocToPersonal(companyCard.id);
    expect(hasCompanyPackOwnership(dupCard)).toBe(false);
    expect(dupCard.folderId).toBeNull();
    expect(dupCard.title).toBe("COMPANY HYD ISOLATION CARD (PERSONAL)");

    const dupTask = await duplicateTaskToPersonal(companyTask.id);
    expect(hasCompanyPackOwnership(dupTask)).toBe(false);
    expect(dupTask.title).toBe("COMPANY B737 HYD LOTO (PERSONAL)");

    // 5. Personal LOTO + cbDisplayFormat remain writable & resetAllLotoConfigToDefault preserves company LOTO items
    await setCbDisplayFormat("generic");
    await addCustomLotoType("PERSONAL PIN", "device");
    await resetAllLotoConfigToDefault();
    expect(getLotoConfig().lotoTypes.some((t) => t.id === "ltype_co_sleeve")).toBe(true);
    expect(getLotoConfig().lotoTypes.some((t) => t.label === "PERSONAL PIN")).toBe(false);
  });

  it("blocks 5-prefix DL* QR overwrites on company items, offers strictly SAVE AS PERSONAL COPY, and round-trips locks via downlock-backup.zip", async () => {
    const pkg = await inspectBackupFile(await buildQ16gPackFile());
    await applyCompanyPackRestore(pkg.companyPack!);

    const companyCard = getAllDocuments().find((d) => d.kind === "card" && hasCompanyPackOwnership(d))!;
    const companyTask = getAllTaskTemplates().find(hasCompanyPackOwnership)!;

    // 1. DLTASK1:, DLDOC1:, DLLOTO1: reject overwrite by default and save detached personal copy when requested
    const taskQr = encodeTaskQrPayload(companyTask);
    const taskBlocked = await decodeAndApplyQrPayload(taskQr);
    expect(taskBlocked.ok).toBe(false);
    if (!taskBlocked.ok) expect(taskBlocked.packCollision).toBe(true);
    const taskSavedCopy = await decodeAndApplyQrPayload(taskQr, {
      onPackCollision: "save_personal_copy"
    });
    expect(taskSavedCopy).toEqual({
      ok: true,
      kind: "task",
      title: "COMPANY B737 HYD LOTO (PERSONAL)"
    });

    const docQr = encodeDocCardQrPayload(companyCard);
    const docBlocked = await decodeAndApplyQrPayload(docQr);
    expect(docBlocked.ok).toBe(false);
    const docSavedCopy = await decodeAndApplyQrPayload(docQr, {
      onPackCollision: "save_personal_copy"
    });
    expect(docSavedCopy).toEqual({
      ok: true,
      kind: "doc",
      title: "COMPANY HYD ISOLATION CARD (PERSONAL)"
    });

    // encodeLotoConfigQrPayload strips company LOTO entries; forged DLLOTO1 colliding with company label is blocked
    const exportedLotoQr = encodeLotoConfigQrPayload(getLotoConfig());
    expect(exportedLotoQr.startsWith("DLLOTO1:")).toBe(true);
    const forgedCollidingLotoQr = packCompressedJson("DLLOTO1:", {
      lotoTypes: [{ id: "ltype_co_sleeve", label: "COMPANY SLEEVE", category: "device" }]
    });
    const lotoBlocked = await decodeAndApplyQrPayload(forgedCollidingLotoQr);
    expect(lotoBlocked.ok).toBe(false);
    const lotoPersonal = await decodeAndApplyQrPayload(forgedCollidingLotoQr, {
      onPackCollision: "save_personal_copy"
    });
    expect(lotoPersonal.ok).toBe(true);
    expect(
      getLotoConfig().lotoTypes.some(
        (t) => t.label === "COMPANY SLEEVE (PERSONAL)" && !hasCompanyPackOwnership(t)
      )
    ).toBe(true);

    // 2. DLPHONE1: & DLLINKS1: direct store overwrite blocked; modal renders strictly CANCEL + SAVE AS PERSONAL COPY
    await expect(
      mergeQrPhoneContacts([{ name: "APEX MCC DESK", number: "800-555-9999", category: "COMPANY", stations: ["ALL"] }])
    ).rejects.toThrow(CompanyPackLockError);
    await expect(
      mergeQrQuickLinks([{ title: "APEX TECH PORTAL", url: "https://tech.example.com/manuals", category: "COMPANY", stations: ["ALL"] }])
    ).rejects.toThrow(CompanyPackLockError);

    const collidingPhoneQr = encodePhoneQrPayload({
      category: "COMPANY",
      stations: ["ALL"],
      entries: [{ name: "APEX MCC DESK", number: "800-555-9999", description: "Updated" }]
    });
    const parsedPhoneQr = decodePhoneOrLinksQrPayload(collidingPhoneQr, "any");
    expect(parsedPhoneQr.ok).toBe(true);
    if (parsedPhoneQr.ok) {
      openPhoneOrLinksQrPreviewModal(parsedPhoneQr.payload);
      expect(document.getElementById("btn-qr-phone-links-import")).toBeNull();
      const savePersonalBtn = document.getElementById(
        "btn-qr-collision-save-personal"
      ) as HTMLButtonElement | null;
      expect(savePersonalBtn).not.toBeNull();
      savePersonalBtn!.click();
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(getPhoneContacts().some((c) => c.name === "APEX MCC DESK" && hasCompanyPackOwnership(c))).toBe(true);
    expect(
      getPhoneContacts().some((c) => c.name === "APEX MCC DESK (PERSONAL)" && !hasCompanyPackOwnership(c))
    ).toBe(true);

    const collidingLinksQr = encodeLinksQrPayload({
      category: "COMPANY",
      stations: ["ALL"],
      entries: [{ title: "APEX TECH PORTAL", url: "https://tech.example.com/manuals" }]
    });
    const parsedLinksQr = decodePhoneOrLinksQrPayload(collidingLinksQr, "any");
    expect(parsedLinksQr.ok).toBe(true);
    if (parsedLinksQr.ok) {
      openPhoneOrLinksQrPreviewModal(parsedLinksQr.payload);
      document.querySelector<HTMLButtonElement>("#btn-qr-collision-save-personal")!.click();
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(
      getQuickLinks().some((l) => l.title === "APEX TECH PORTAL (PERSONAL)" && !hasCompanyPackOwnership(l))
    ).toBe(true);

    // 3. Pin + lastPage + ETOPS lock + packId round-trip intact through downlock-backup.zip
    const companyPdf = getAllDocuments().find((d) => d.kind === "pdf" && hasCompanyPackOwnership(d))!;
    await toggleDocumentPinned(companyPdf.id);
    await saveDocumentLastPage(companyPdf.id, 7);
    expect(isCompanyPackEtopsLocked()).toBe(true);
    await expect(setEtopsControlVisibility("hide")).rejects.toThrow(CompanyPackLockError);

    const fullBackupBytes = await buildUnifiedFullBackupZipBytes();
    await purgeAllLocalDeviceStorage();
    expect(getInstalledCompanyPackSummary()).toBeNull();

    const restored = await inspectBackupFile(
      new File([fullBackupBytes as BlobPart], "downlock-backup.zip", { type: "application/zip" })
    );
    await applyInspectedBackup(restored);

    expect(getInstalledCompanyPackSummary()).toEqual({
      packId: "apex-maint-std",
      packName: "APEX MAINT STANDARD",
      version: "2026.12.15",
      etopsEnabled: true
    });
    expect(isCompanyPackEtopsLocked()).toBe(true);
    const restoredPdf = getAllDocuments().find((d) => d.packItemId === "doc_company_pdf")!;
    expect(hasCompanyPackOwnership(restoredPdf)).toBe(true);
    expect(restoredPdf.pinned).toBe(true);
    expect(restoredPdf.lastPage).toBe(7);
    expect(getLotoConfig().lotoTypes.find((t) => t.id === "ltype_co_sleeve")?.packId).toBe(
      "apex-maint-std"
    );
  });

  it("releases ETOPS lock while keeping SHOW on v2 NO ETOPS or REMOVE MASTER PACK, and preserves all personal/profile/aircraft state", async () => {
    const pkgV1 = await inspectBackupFile(await buildQ16gPackFile({ version: "1.0", etopsMode: "by_tail" }));
    await applyCompanyPackRestore(pkgV1.companyPack!);
    expect(isCompanyPackEtopsLocked()).toBe(true);

    // Seed personal items, custom calc, tool preset, work history, and open aircraft using company LOTO & door
    const personalPdf = await saveBinaryDocument({
      title: "PERSONAL TORQUE SPEC",
      ataChapter: "20 STANDARD PRACTICES",
      isGeneral: true,
      effectivity: [],
      fileName: "personal-torque.pdf",
      mimeType: "application/pdf",
      data: makePdfBytes("PERSONAL_PDF")
    });
    await saveCustomCalc({
      name: "FUEL UPLIFT",
      purpose: "Uplift weight",
      icon: "gauge",
      mode: "formula",
      angleUnit: "deg",
      expression: "GAL * 6.7",
      outputUnit: "LBS",
      vars: [{ name: "GAL", label: "GALLONS", unit: "GAL", defaultValue: "100" }]
    });
    await upsertToolPreset("torque", {
      name: "3 IN ADAPTER",
      lengthL: 3,
      lengthUnit: "IN",
      torqueUnit: "IN-LBS"
    });
    await addWorkHistoryEntry("N777PS", "KDFW");
    const opened = await openOrFocusAircraftTab("N8918Q", { autoFetchFlight: false });
    const companyTask = getAllTaskTemplates().find(hasCompanyPackOwnership)!;
    await applyTaskTemplateToAircraft(opened.aircraft!.id, companyTask);

    const companyPdf = getAllDocuments().find((d) => d.packItemId === "doc_company_pdf")!;
    const counts = await getInstalledCompanyPackCounts();
    expect(counts).toEqual({
      docs: 2,
      folders: 1,
      tasks: 1,
      lotoItems: 3,
      contactsAndLinks: 2,
      tails: 2
    });

    await removeInstalledMasterPack();

    // All company records + company OPFS blob + roster + release notes + pack summary cleared
    expect(getInstalledCompanyPackSummary()).toBeNull();
    expect(isCompanyPackEtopsLocked()).toBe(false);
    expect(getEtopsControlVisibility()).toBe("show");
    expect(await setEtopsControlVisibility("hide")).toBe("hide");
    expect(await setEtopsControlVisibility("show")).toBe("show");
    expect(getAllDocuments().filter(hasCompanyPackOwnership)).toHaveLength(0);
    expect(getAllDocFolders().filter(hasCompanyPackOwnership)).toHaveLength(0);
    expect(getAllTaskTemplates().filter(hasCompanyPackOwnership)).toHaveLength(0);
    expect(getPhoneContacts().filter(hasCompanyPackOwnership)).toHaveLength(0);
    expect(getQuickLinks().filter(hasCompanyPackOwnership)).toHaveLength(0);
    expect(getPhoneLinksPackMeta()).toHaveLength(0);
    expect(getCompanyFleetRoster()).toHaveLength(0);
    expect(await readLocalBinary(companyPdf.opfsPath)).toBeNull();

    // Personal items, OPFS, profile, crew access, work history, presets, custom calc, and open aircraft stay 100% intact
    expect(await readLocalBinary(personalPdf.opfsPath)).not.toBeNull();
    expect(getCustomCalcs()).toHaveLength(1);
    expect(exportToolPresetsForBackup()?.torque).toHaveLength(1);
    expect(exportFavoritesAndHistorySnapshot().history).toHaveLength(1);
    expect(getProfile().myFleets.fleets).toEqual(["737-800"]);
    expect(getProfile().carrierFilter).toEqual(["WN"]);
    expect(getProfile().crewGroupId).toBe("KR9X2P4M");
    const openAc = getActiveAircraft()!;
    expect(openAc.tail).toBe("N8918Q");
    expect(openAc.loto).toHaveLength(1);
    expect(getLotoTypeById("ltype_co_sleeve").category).toBe("device");
    expect(openAc.cowlDoorStates["door_co_fwd_ee"]).toBe("open");
  });

  it("wires locked ETOPS CONTROL UI, v2 NO ETOPS unlock keeping SHOW, and PROFILE -> BACKUP & STORAGE -> REMOVE MASTER PACK modal", async () => {
    const etopsUi = createEtopsControlExperienceBox();
    const storageFrag = createHardenedClearStorageButton({ onExportBackupFirst: () => {} });
    document.body.append(etopsUi.boxEl, storageFrag);

    const showBtn = document.getElementById("btn-etops-control-show") as HTMLButtonElement;
    const hideBtn = document.getElementById("btn-etops-control-hide") as HTMLButtonElement;
    const lockNote = document.getElementById("profile-etops-pack-lock-note")!;
    const removeBlock = document.getElementById("profile-remove-pack-block")!;
    const summaryEl = document.getElementById("profile-installed-pack-summary")!;

    // 1. Pre-install: ETOPS CONTROL unlocked & REMOVE MASTER PACK block state-inapplicable hidden
    expect(removeBlock.classList.contains("hidden")).toBe(true);
    expect(hideBtn.getAttribute("aria-disabled")).toBeNull();
    expect(lockNote.classList.contains("hidden")).toBe(true);
    await setEtopsControlVisibility("hide");
    expect(getEtopsControlVisibility()).toBe("hide");

    // 2. Install ETOPS-enabled pack: forces SHOW, recesses HIDE (aria-disabled="true", not .disabled), reveals REMOVE MASTER PACK
    const pkgV1 = await inspectBackupFile(await buildQ16gPackFile({ version: "1.4", etopsMode: "by_tail" }));
    await applyCompanyPackRestore(pkgV1.companyPack!);

    expect(showBtn.classList.contains("active")).toBe(true);
    expect(hideBtn.classList.contains("is-locked")).toBe(true);
    expect(hideBtn.disabled).toBe(false);
    expect(hideBtn.getAttribute("aria-disabled")).toBe("true");
    expect(lockNote.classList.contains("hidden")).toBe(false);
    expect(lockNote.textContent).toBe("MANAGED BY COMPANY PACK");
    expect(removeBlock.classList.contains("hidden")).toBe(false);
    expect(summaryEl.textContent).toBe("INSTALLED PACK: APEX MAINT STANDARD • v1.4");

    // Tapping recessed HIDE keeps SHOW and renders calm neutral toast
    hideBtn.click();
    expect(getEtopsControlVisibility()).toBe("show");
    expect(document.body.textContent).toContain("ETOPS REQUIRED BY COMPANY PACK");

    // 3. v2 pack switching to ETOPS DISABLED releases lock while keeping SHOW active
    const pkgV2 = await inspectBackupFile(await buildQ16gPackFile({ version: "2.0", etopsMode: "none" }));
    await applyCompanyPackRestore(pkgV2.companyPack!);
    expect(isCompanyPackEtopsLocked()).toBe(false);
    expect(getEtopsControlVisibility()).toBe("show");
    expect(showBtn.classList.contains("active")).toBe(true);
    expect(hideBtn.getAttribute("aria-disabled")).toBeNull();
    expect(lockNote.classList.contains("hidden")).toBe(true);
    expect(summaryEl.textContent).toBe("INSTALLED PACK: APEX MAINT STANDARD • v2.0");

    // 4. Class 1 REMOVE MASTER PACK? modal renders exact counts + Blind-Reach buttons and removes pack
    await openRemoveMasterPackConfirmModal();
    expect(document.getElementById("remove-pack-counts-summary")?.textContent).toBe(
      "2 DOCS, 1 TASKS, 3 LOTO ITEMS, 2 CONTACTS/LINKS, 2 TAILS"
    );
    expect(document.getElementById("remove-pack-reassurance-copy")?.textContent).toContain(
      "PERSONAL ITEMS, WORK HISTORY & OPEN AIRCRAFT STAY UNTOUCHED"
    );
    const cancelBtn = document.getElementById("btn-remove-pack-cancel") as HTMLButtonElement;
    const confirmBtn = document.getElementById("btn-remove-pack-confirm") as HTMLButtonElement;
    expect(cancelBtn.nextElementSibling).toBe(confirmBtn);
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(getInstalledCompanyPackSummary()).toBeNull();
    expect(removeBlock.classList.contains("hidden")).toBe(true);
    expect(getEtopsControlVisibility()).toBe("show");
  });
});
