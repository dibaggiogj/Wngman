import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addAircraftPhoto,
  getOpenAircraftTabs,
  initAircraftStore,
  openOrFocusAircraftTab
} from "@entities/aircraft/store";
import {
  initDocsStore,
  saveBinaryDocument
} from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import { initLotoConfigStore } from "@entities/loto-config/store";
import {
  getStorageHealthRecord,
  initStorageHealthStore,
  markDurableUnsavedChange
} from "@entities/profile/storage-health";
import {
  addCustomCertificationCard,
  addWorkHistoryEntry,
  BUILT_IN_RUN_TAXI_CARD_ID,
  exportFavoritesAndHistorySnapshot,
  getCertificationCards,
  getProfile,
  getWalletCardOpfsPath,
  initProfileStore,
  readCertificationWalletImage,
  saveCertificationWalletImage,
  toggleFavoriteLobby,
  updateProfile
} from "@entities/profile/store";
import {
  getAllTaskTemplates,
  initTasksStore,
  saveTaskTemplate
} from "@entities/tasks/store";
import { initToolLayoutStore } from "@entities/toolkit/store";
import {
  applyInspectedBackup,
  buildUnifiedFullBackupZipBytes,
  exportUnifiedFullBackupZip,
  importWorkspaceJsonBackup,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import { APP_VERSION, IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import {
  deleteLocalPrefix,
  readLocalBinary,
  resetOpfsClientForTests
} from "@shared/storage/opfs";
import { closeAllModals } from "@shared/ui/toast-modal";

function wrapZipBytesAsFile(bytes: Uint8Array, name = "downlock-backup.zip"): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], name, { type: "application/zip" });
}

describe("Q20.2 — Unified downlock-backup.zip, Allowlist, 2-Pass Zip, Conflict Guards & Safari Share", () => {
  beforeEach(async () => {
    closeAllModals();
    resetOpfsClientForTests();
    await deleteLocalPrefix("wngman");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await initStorageHealthStore();
    await initKnownTailsStore();
    await initLotoConfigStore();
    await initHomeWorkspaceStore();
    await initTasksStore();
    await initToolLayoutStore();
    await initDocsStore();
    await initAircraftStore();
  });

  afterEach(() => {
    closeAllModals();
    vi.restoreAllMocks();
  });

  it("blocks crafted Workspace .json backups from injecting crewToken, crewGroupId, crewSharePayload, crewGraceExpiresAt, or rulerCalibration*, while preserving omitted favorites/workHistory and round-tripping customCalcs", async () => {
    await toggleFavoriteLobby("KDAL", "LINE OPS");
    await addWorkHistoryEntry("N8712L", "DAL");

    const craftedJson = JSON.stringify({
      schema: "downlock_workspace_v2",
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      profile: {
        lastName: "SMITH",
        firstInitial: "J",
        station: "DFW",
        myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] },
        crewToken: "FORGED_TOKEN_ATTACK_1234567890",
        crewGroupId: "HACKGRP",
        crewSharePayload: "WNGCREW2:FORGED",
        crewGraceExpiresAt: Date.now() + 999_999,
        deviceId: "FORGED_DEVICE_ID",
        rulerCalibrationDpi: 326,
        rulerCalibrationPxPerInch: 160
      },
      customCalcs: [
        {
          id: "calc_fuel_uplift",
          name: "FUEL UPLIFT KG",
          purpose: "",
          icon: "fx",
          mode: "formula",
          angleUnit: "deg",
          expression: "GAL * 3.04",
          vars: [{ name: "GAL", label: "UPLIFT", unit: "GAL" }],
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000
        }
      ]
    });

    const originalDeviceId = getProfile().deviceId;
    await importWorkspaceJsonBackup(
      new File([craftedJson], "crafted.json", { type: "application/json" })
    );

    const prof = getProfile();
    expect(prof.lastName).toBe("SMITH");
    expect(prof.station).toBe("DFW");
    expect(prof.deviceId).toBe(originalDeviceId);
    expect(prof.crewToken).toBe("");
    expect(prof.crewGroupId).toBe("");
    expect(prof.crewSharePayload).toBe("");
    expect(prof.crewGraceExpiresAt).toBeNull();
    expect((prof as unknown as Record<string, unknown>).rulerCalibrationDpi).toBeUndefined();

    // Omitted favorites and workHistory MUST be preserved
    const { favorites, history } = exportFavoritesAndHistorySnapshot();
    expect(favorites).toHaveLength(1);
    expect(history).toHaveLength(1);

    // customCalcs round-trips into unified backup
    const fullZip = await buildUnifiedFullBackupZipBytes({ includeCertPhotos: false });
    const inspected = await inspectBackupFile(wrapZipBytesAsFile(fullZip));
    expect(inspected.workspace?.customCalcs).toEqual([
      {
        id: "calc_fuel_uplift",
        name: "FUEL UPLIFT KG",
        purpose: "",
        icon: "fx",
        mode: "formula",
        angleUnit: "deg",
        expression: "GAL * 3.04",
        vars: [{ name: "GAL", label: "UPLIFT", unit: "GAL" }],
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      }
    ]);
  });

  it("exports & restores downlock-backup.zip (and legacy wngman-backup.zip), excludes walkaround photos/workHistory/tokens, preserves surviving wallet photos when OFF, and purges dropped custom card OPFS folders", async () => {
    await updateProfile({
      lastName: "CARTER",
      firstInitial: "R",
      station: "DEN",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] },
      crewToken: "LIVE_SECRET_CREW_TOKEN_DO_NOT_EXPORT",
      crewGroupId: "GRP1"
    });
    await addWorkHistoryEntry("N901WN", "DEN");

    const sida = await addCustomCertificationCard({
      label: "SIDA BADGE",
      expDate: "2027-06-01"
    });
    await saveCertificationWalletImage(
      BUILT_IN_RUN_TAXI_CARD_ID,
      "front",
      new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/webp" })
    );
    await saveCertificationWalletImage(
      sida.card!.id,
      "front",
      new Blob([new Uint8Array([5, 6, 7, 8])], { type: "image/webp" })
    );

    await saveBinaryDocument({
      title: "B737 HYD SCHEMATIC",
      ataChapter: "29 HYD",
      isGeneral: false,
      effectivity: ["737-800"],
      fileName: "hyd.pdf",
      mimeType: "application/pdf",
      data: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
    });

    // Export with INCLUDE CERT WALLET PHOTOS = OFF (default)
    const zipOff = await buildUnifiedFullBackupZipBytes({ includeCertPhotos: false });
    const rawArchiveText = new TextDecoder().decode(zipOff);
    expect(rawArchiveText).not.toContain("LIVE_SECRET_CREW_TOKEN_DO_NOT_EXPORT");
    expect(rawArchiveText).not.toContain("N901WN"); // 30-day workHistory excluded

    // Simulate device already having a surviving Run/Taxi front photo + an extra custom card to be dropped
    const extraDropped = await addCustomCertificationCard({
      label: "TEMP PASS",
      expDate: ""
    });
    await saveCertificationWalletImage(
      extraDropped.card!.id,
      "front",
      new Blob([new Uint8Array([99, 98, 97])], { type: "image/webp" })
    );
    expect(
      await readLocalBinary(getWalletCardOpfsPath(extraDropped.card!.id, "front"))
    ).not.toBeNull();

    const inspectedOff = await inspectBackupFile(
      wrapZipBytesAsFile(zipOff, "wngman-backup.zip")
    );
    expect(inspectedOff.profileSummary).toBe("CARTER R (KDEN)");
    expect(inspectedOff.docsCount).toBe(1);
    expect(inspectedOff.walletPhotosCount).toBe(0);

    await applyInspectedBackup(inspectedOff);

    // Surviving Run/Taxi wallet photo is preserved, while dropped TEMP PASS folder is purged!
    expect(
      await readCertificationWalletImage(BUILT_IN_RUN_TAXI_CARD_ID, "front")
    ).not.toBeNull();
    expect(
      await readLocalBinary(getWalletCardOpfsPath(extraDropped.card!.id, "front"))
    ).toBeNull();
    expect(getCertificationCards().map((c) => c.label)).toEqual([
      "RUN / TAXI",
      "SIDA BADGE"
    ]);
  });

  it("auto-merges byte-identical Tasks & matching tail+turnId tabs silently, and non-destructively keeps modified Tasks & live open aircraft by default", async () => {
    const taskA = await saveTaskTemplate({
      title: "IDG OIL SERVICING",
      ataChapter: "24 ELEC",
      allFleets: true,
      effectivity: [],
      lotoSteps: [{ id: "l1", type: "cb", location: "P6", description: "GEN 1", custom: {} }],
      cowlSteps: [],
      noteSteps: [{ id: "n1", text: "ORIGINAL STEP" }]
    });

    const opened = await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });
    const liveAc = opened.aircraft!;
    await addAircraftPhoto(
      liveAc.id,
      new Blob([new Uint8Array([11, 22, 33])], { type: "image/webp" }),
      100,
      100
    );

    const incomingJson = JSON.stringify({
      schema: "downlock_workspace_v2",
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      tasks: [
        // 1. Modified version of taskA (same ID, different note text)
        {
          ...taskA!,
          noteSteps: [{ id: "n1", text: "MODIFIED IN BACKUP" }]
        }
      ],
      openAircraft: [
        // Different turnId on N8712L + new N955WN
        {
          tail: "N8712L",
          turnId: "turn_different_999",
          stationIcao: "KDAL",
          fleet: "737-800",
          etops: false,
          flight: "404",
          arrivalStation: "DAL",
          gate: "12",
          ron: "",
          eta: "",
          status: "",
          loto: [],
          cowlDoorStates: {},
          openedHistory: [],
          syncedDoors: [],
          notes: [],
          updatedAt: Date.now()
        },
        {
          tail: "N955WN",
          turnId: "turn_new_2",
          stationIcao: "KDAL",
          fleet: "737-800",
          etops: true,
          flight: "101",
          arrivalStation: "DAL",
          gate: "4",
          ron: "",
          eta: "",
          status: "",
          loto: [],
          cowlDoorStates: {},
          openedHistory: [],
          syncedDoors: [],
          notes: [],
          updatedAt: Date.now()
        }
      ]
    });

    const pkg = await inspectBackupFile(
      new File([incomingJson], "conflict.json", { type: "application/json" })
    );
    await applyInspectedBackup(pkg);

    // Both original & modified task exist (non-destructive keep_both default)
    const allTasks = getAllTaskTemplates();
    expect(allTasks).toHaveLength(2);
    expect(allTasks.map((t) => t.noteSteps[0]?.text).sort()).toEqual([
      "MODIFIED IN BACKUP",
      "ORIGINAL STEP"
    ]);

    // Live N8712L turn + its local walkaround photo preserved, and N955WN appended!
    const openTabs = getOpenAircraftTabs();
    expect(openTabs.map((t) => t.tail)).toEqual(["N8712L", "N955WN"]);
    expect(openTabs[0]?.turnId).toBe(liveAc.turnId);
    expect(openTabs[0]?.photos).toHaveLength(1);
    expect(await readLocalBinary(openTabs[0]!.photos[0]!.opfsPath)).not.toBeNull();
  });

  it("enforces 2-pass fflate unzip safety caps (manifest > 1 MB rejected, unsafe paths blocked)", async () => {
    const hugeManifest = " ".repeat(1_050_000);
    const badManifestZip = zipSync({
      "manifest.json": [strToU8(`{"schema":"downlock_library_zip_v2","pad":"${hugeManifest}"}`), { level: 9 }]
    });
    await expect(
      inspectBackupFile(wrapZipBytesAsFile(badManifestZip))
    ).rejects.toThrow(/1 MB/);

    const traversalZip = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          schema: "downlock_library_zip_v2",
          documents: [
            {
              meta: {
                id: "d1",
                kind: "pdf",
                title: "TRAVERSAL",
                fileName: "a.pdf",
                mimeType: "application/pdf",
                fileSize: 10
              },
              zipEntryPath: "../outside/evil.pdf"
            }
          ],
          tasks: []
        })
      ),
      "../outside/evil.pdf": new Uint8Array([1, 2, 3])
    });
    await expect(
      inspectBackupFile(wrapZipBytesAsFile(traversalZip))
    ).rejects.toThrow(/UNSAFE FILE PATH/);
  });

  it("does NOT stamp lastBackupAt or clear unsavedChanges when iOS Share Sheet is cancelled (AbortError), and surfaces synchronous SHARE NOW modal on >= 800ms prep", async () => {
    await updateProfile({
      lastName: "DAVIS",
      firstInitial: "K",
      station: "HOU",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    await markDurableUnsavedChange(2);
    const beforeUnsaved = getStorageHealthRecord().unsavedChanges;
    expect(beforeUnsaved).toBeGreaterThan(0);
    expect(getStorageHealthRecord().lastBackupAt).toBe(0);

    const uaSpy = vi
      .spyOn(navigator, "userAgent", "get")
      .mockReturnValue(
        "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1"
      );
    const shareMock = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("Share cancelled", "AbortError"))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: () => true
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: shareMock
    });

    try {
      // 1. Fresh activation (< 800ms), user cancels iOS Share Sheet -> outcome: "cancelled"
      const cancelRes = await exportUnifiedFullBackupZip({
        includeCertPhotos: false,
        gestureStartedAtMs: Date.now()
      });
      expect(cancelRes).toEqual({ outcome: "cancelled" });
      expect(getStorageHealthRecord().lastBackupAt).toBe(0);
      expect(getStorageHealthRecord().unsavedChanges).toBe(beforeUnsaved);

      // 2. Async prep >= 800ms -> opens synchronous 2nd-tap SHARE NOW modal
      const pendingSharePromise = exportUnifiedFullBackupZip({
        includeCertPhotos: false,
        gestureStartedAtMs: Date.now() - 1_500
      });
      await vi.waitFor(() => {
        expect(document.getElementById("btn-share-now-confirm")).not.toBeNull();
      });
      (document.getElementById("btn-share-now-confirm") as HTMLButtonElement).click();
      const sharedRes = await pendingSharePromise;
      expect(sharedRes).toEqual({ outcome: "shared" });
      expect(getStorageHealthRecord().unsavedChanges).toBe(0);
      expect(getStorageHealthRecord().lastBackupAt).toBeGreaterThan(0);
    } finally {
      uaSpy.mockRestore();
    }
  });
});
