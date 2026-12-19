import { beforeEach, describe, expect, it } from "vitest";
import {
  applyTaskTemplateToAircraft,
  getActiveAircraft,
  initAircraftStore,
  openOrFocusAircraftTab
} from "@entities/aircraft/store";
import {
  getPhoneContacts,
  getPhoneLinksPackMeta,
  getQuickLinks,
  initPhoneBookStore,
  initPhoneLinksPackMetaStore,
  initQuickLinksStore
} from "@entities/docs/phone-links";
import {
  getAllDocFolders,
  getAllDocuments,
  initDocsStore,
  saveBinaryDocument
} from "@entities/docs/store";
import { getLotoTypeById, initLotoConfigStore } from "@entities/loto-config/store";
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
import { getAllTaskTemplates, initTasksStore } from "@entities/tasks/store";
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
import { applyCompanyPackRestore, inspectBackupFile } from "@features/backup-io/backup-io";
import { openRemoveMasterPackConfirmModal } from "@features/backup-io/backup-modals";
import {
  getInstalledCompanyPackCounts,
  removeInstalledMasterPack
} from "@features/backup-io/pack-remove";
import { createEtopsControlExperienceBox } from "@pages/profile/profile-pack-onboarding";
import { createHardenedClearStorageButton } from "@pages/profile/profile-storage-ui";
import type { StudioWorkspacePack } from "@pages/studio/studio-state";
import { compileMasterPackZipBytes } from "@pages/studio/studio-zip";
import { IDB_STORES } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import { idbClear } from "@shared/storage/idb";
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
          {
            id: "ls1",
            type: "ltype_co_sleeve",
            location: "FLT DECK",
            description: "HYD SLEEVE",
            custom: {}
          }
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
        {
          id: "door_co_fwd_ee",
          label: "COMPANY FWD E&E ACCESS",
          allFleets: false,
          fleets: ["737-800"],
          isBuiltIn: false
        }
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
    ],
    weatherAlerts: []
  };
  const zipBytes = await compileMasterPackZipBytes(pack);
  return new File([zipBytes as BlobPart], "apex-pack.zip", { type: "application/zip" });
}

describe("Build Queue #16G (Q16G.1) — ETOPS Lock Release, REMOVE MASTER PACK Preservation & Profile UI", () => {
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

  it("releases ETOPS lock while keeping SHOW on v2 NO ETOPS or REMOVE MASTER PACK, and preserves all personal/profile/aircraft state", async () => {
    const pkgV1 = await inspectBackupFile(
      await buildQ16gPackFile({ version: "1.0", etopsMode: "by_tail" })
    );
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
      tails: 2,
      weatherAlerts: 0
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
    const pkgV1 = await inspectBackupFile(
      await buildQ16gPackFile({ version: "1.4", etopsMode: "by_tail" })
    );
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
    const pkgV2 = await inspectBackupFile(
      await buildQ16gPackFile({ version: "2.0", etopsMode: "none" })
    );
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
      "2 DOCS, 1 TASKS, 3 LOTO ITEMS, 2 CONTACTS/LINKS, 2 TAILS, 0 WEATHER ALERTS"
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
