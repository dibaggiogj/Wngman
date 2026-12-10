import { strToU8, zipSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { initAircraftStore } from "@entities/aircraft/store";
import {
  createDocFolder,
  formatFolderPathLabel,
  getAllDocFolders,
  getAllDocuments,
  initDocsStore,
  saveBinaryDocument,
  saveTextCardDocument
} from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import {
  addCustomDoorDefinition,
  addCustomLotoType,
  getActiveFormatForFleet,
  getLotoConfig,
  initLotoConfigStore,
  resetAllLotoConfigToDefault,
  setCbDisplayFormat
} from "@entities/loto-config/store";
import {
  addCustomCertificationCard,
  BUILT_IN_RUN_TAXI_CARD_ID,
  getCertificationCards,
  getProfile,
  initProfileStore,
  saveCertificationWalletImage,
  updateCertificationCardMeta,
  updateProfile
} from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import {
  getToolLayout,
  initToolLayoutStore,
  resetToolLayoutToDefaults,
  setToolPlacement
} from "@entities/toolkit/store";
import {
  buildLibraryZipBytes,
  buildWorkspaceBackupPayload,
  importLibraryZipArchive,
  importWorkspaceJsonBackup
} from "@features/backup-io/backup-io";
import { APP_VERSION, IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { deleteLocalPrefix } from "@shared/storage/opfs";

describe("Workspace .json & Library .zip Backup Round-Trip (C/B Display Format, LOTO Config & 2-Level Folders)", () => {
  beforeEach(async () => {
    await deleteLocalPrefix("wngman");
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await initKnownTailsStore();
    await initLotoConfigStore();
    await initHomeWorkspaceStore();
    await initTasksStore();
    await initToolLayoutStore();
    await initDocsStore();
    await initAircraftStore();
  });

  it("preserves cbDisplayFormat, custom LOTO types, and custom doors across Workspace .json and Library .zip imports", async () => {
    await setCbDisplayFormat("generic");
    await addCustomLotoType("BLEED LOCKOUT", "device");
    await addCustomDoorDefinition({
      label: "APU ACCESS DOOR",
      allFleets: false,
      fleets: ["737-800"]
    });
    expect(getActiveFormatForFleet("737-800").name).toBe("GENERIC DEFAULT");

    const snapshotConfig = getLotoConfig();
    await resetAllLotoConfigToDefault();
    expect(getLotoConfig().cbDisplayFormat).toBe("oem");
    expect(getActiveFormatForFleet("737-800").name).toBe("BOEING DEFAULT");

    // 1. Workspace .json round-trip
    const jsonBytes = new TextEncoder().encode(
      JSON.stringify({
        schema: "wngman_workspace_v2",
        appVersion: APP_VERSION,
        exportedAt: new Date().toISOString(),
        lotoConfig: snapshotConfig
      })
    );
    const jsonFile = {
      size: jsonBytes.byteLength,
      text: async () => new TextDecoder().decode(jsonBytes)
    } as unknown as File;
    await importWorkspaceJsonBackup(jsonFile);
    expect(getLotoConfig().cbDisplayFormat).toBe("generic");
    expect(getActiveFormatForFleet("737-800").name).toBe("GENERIC DEFAULT");
    expect(
      getLotoConfig().lotoTypes.some((t) => t.label === "BLEED LOCKOUT")
    ).toBe(true);
    expect(
      getLotoConfig().doorDefinitions.some((d) => d.label === "APU ACCESS DOOR")
    ).toBe(true);

    // 2. Library .zip round-trip
    await resetAllLotoConfigToDefault();
    expect(getLotoConfig().cbDisplayFormat).toBe("oem");

    const zipped = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          schema: "wngman_library_zip_v2",
          appVersion: APP_VERSION,
          exportedAt: new Date().toISOString(),
          documents: [],
          tasks: [],
          lotoConfig: snapshotConfig
        })
      )
    });
    const zipBuf = new Uint8Array(zipped.byteLength);
    zipBuf.set(zipped);
    const zipFile = {
      size: zipBuf.byteLength,
      arrayBuffer: async () => zipBuf.buffer
    } as unknown as File;
    await importLibraryZipArchive(zipFile);

    expect(getLotoConfig().cbDisplayFormat).toBe("generic");
    expect(getActiveFormatForFleet("737-800").name).toBe("GENERIC DEFAULT");
    expect(
      getLotoConfig().lotoTypes.some((t) => t.label === "BLEED LOCKOUT")
    ).toBe(true);
    expect(
      getLotoConfig().doorDefinitions.some((d) => d.label === "APU ACCESS DOOR")
    ).toBe(true);
  });

  it("round-trips a 2-level folder hierarchy via .zip, merges folders idempotently on re-import, and imports legacy v1 .zip docs to ROOT", async () => {
    const f1 = await createDocFolder({ name: "737NG STATION PACK" });
    const f2 = await createDocFolder({ name: "24 ELEC", parentId: f1.id });

    await saveBinaryDocument({
      title: "IDG PINOUT PDF",
      ataChapter: "24 ELEC",
      isGeneral: false,
      effectivity: ["737-800"],
      folderId: f2.id,
      pinned: true,
      fileName: "idg.pdf",
      mimeType: "application/pdf",
      data: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x31, 0x32, 0x33])
    });
    await saveTextCardDocument({
      title: "APU BAT START CARD",
      ataChapter: "49 APU",
      isGeneral: true,
      effectivity: [],
      folderId: f1.id,
      cardBody: "MIN BAT 24V"
    });

    const zipBytes = await buildLibraryZipBytes();
    const makeZipFile = (bytes: Uint8Array): File => {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return {
        size: copy.byteLength,
        arrayBuffer: async () => copy.buffer
      } as unknown as File;
    };

    // Wipe device and simulate a pre-existing local folder with mixed casing/whitespace
    await deleteLocalPrefix("wngman");
    await idbClear(IDB_STORES.DOCS_META);
    await idbClear(IDB_STORES.DOC_FOLDERS);
    await initDocsStore();

    const preExistingRoot = await createDocFolder({
      name: "  737ng station pack  "
    });

    // First import merges into preExistingRoot and creates subfolder 24 ELEC underneath it
    // (+ 2 pre-seeded standard root folders BOOKMARKS & PHONE BOOK = 4 folders total)
    const firstImport = await importLibraryZipArchive(makeZipFile(zipBytes));
    expect(firstImport.docsImported).toBe(2);
    expect(getAllDocFolders()).toHaveLength(4);
    const restoredDocs = getAllDocuments();
    const idgDoc = restoredDocs.find((d) => d.title === "IDG PINOUT PDF")!;
    const apuDoc = restoredDocs.find((d) => d.title === "APU BAT START CARD")!;
    expect(apuDoc.folderId).toBe(preExistingRoot.id);
    expect(idgDoc.pinned).toBe(true);
    expect(formatFolderPathLabel(idgDoc.folderId)).toBe(
      "737NG STATION PACK › 24 ELEC"
    );

    // Re-importing the exact same .zip pack creates ZERO duplicate folders and ZERO duplicate docs
    const secondImport = await importLibraryZipArchive(makeZipFile(zipBytes));
    expect(secondImport.docsImported).toBe(0);
    expect(getAllDocFolders()).toHaveLength(4);
    expect(getAllDocuments()).toHaveLength(2);

    // Importing a legacy v1 .zip lacking folders[] imports its document cleanly to ROOT (folderId: null)
    const legacyZip = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          schema: "wngman_library_zip_v1",
          appVersion: "1.9.0",
          exportedAt: new Date().toISOString(),
          documents: [
            {
              meta: {
                id: "legacy_card_9",
                kind: "card",
                title: "LEGACY V1 ROOT CARD",
                ataChapter: "GENERAL",
                isGeneral: true,
                effectivity: [],
                notes: "",
                cardBody: "LEGACY BODY",
                fileName: "",
                mimeType: "text/plain",
                fileSize: 11,
                sha256: "legacy_unique_sha_999",
                opfsPath: "",
                createdAt: 1,
                updatedAt: 1
              },
              zipEntryPath: ""
            }
          ],
          tasks: [],
          lotoConfig: getLotoConfig()
        })
      )
    });
    const legacyRes = await importLibraryZipArchive(makeZipFile(legacyZip));
    expect(legacyRes.docsImported).toBe(1);
    const legacyImported = getAllDocuments().find(
      (d) => d.title === "LEGACY V1 ROOT CARD"
    );
    expect(legacyImported?.folderId).toBeNull();
  });

  it("Q11.2: round-trips toolLayout across Workspace .json backup/restore, strips unknown tool IDs, and keeps backward compatibility with older .json backups", async () => {
    expect(getToolLayout()).toEqual({ barIds: [], bagIds: [], hiddenIds: [] });

    await setToolPlacement("torque", "bar");
    await setToolPlacement("mix-ratio", "bar");
    await setToolPlacement("units", "bag");
    await setToolPlacement("density-alt", "hide");

    const exported = buildWorkspaceBackupPayload();
    expect(exported.schema).toBe("downlock_workspace_v2");
    expect(exported.toolLayout).toEqual({
      barIds: ["torque", "mix-ratio"],
      bagIds: ["units"],
      hiddenIds: ["density-alt"]
    });

    await resetToolLayoutToDefaults();
    expect(getToolLayout()).toEqual({ barIds: [], bagIds: [], hiddenIds: [] });

    const jsonText = JSON.stringify({
      ...exported,
      toolLayout: {
        barIds: ["torque", "unknown-future-tool", "mix-ratio"],
        bagIds: ["units", "torque"],
        hiddenIds: ["density-alt", "retired-tool"]
      }
    });
    const jsonBytes = new TextEncoder().encode(jsonText);
    await importWorkspaceJsonBackup({
      size: jsonBytes.byteLength,
      text: async () => jsonText
    } as unknown as File);

    expect(getToolLayout()).toEqual({
      barIds: ["torque", "mix-ratio"],
      bagIds: ["units"],
      hiddenIds: ["density-alt"]
    });

    // Importing an older Workspace .json without toolLayout succeeds without wiping current layout
    const olderJsonText = JSON.stringify({
      schema: "wngman_workspace_v2",
      appVersion: "2.0.0",
      exportedAt: new Date().toISOString()
    });
    await importWorkspaceJsonBackup({
      size: olderJsonText.length,
      text: async () => olderJsonText
    } as unknown as File);

    expect(getToolLayout()).toEqual({
      barIds: ["torque", "mix-ratio"],
      bagIds: ["units"],
      hiddenIds: ["density-alt"]
    });
  });

  it("Q13.2 & Q13.3: round-trips RED theme and CERTIFICATIONS labels/dates via Workspace .json with zero badge photos serialized", async () => {
    await updateProfile({ theme: "red" });
    await updateCertificationCardMeta(BUILT_IN_RUN_TAXI_CARD_ID, {
      expDate: "2027-09-30"
    });
    const etops = await addCustomCertificationCard({
      label: "ETOPS",
      expDate: "2027-05-15"
    });
    const ap = await addCustomCertificationCard({
      label: "A&P LICENSE",
      expDate: ""
    });
    await saveCertificationWalletImage(
      BUILT_IN_RUN_TAXI_CARD_ID,
      "front",
      new Blob([new Uint8Array([9, 9, 9])], { type: "image/webp" })
    );

    const exported = buildWorkspaceBackupPayload();
    const rawJson = JSON.stringify(exported);
    expect(exported.profile.theme).toBe("red");
    expect(rawJson).not.toContain("hasFront");
    expect(rawJson).not.toContain("hasBack");

    await deleteLocalPrefix("wngman");
    await idbClear(IDB_STORES.PROFILE_PREFS);
    await initProfileStore();
    expect(getProfile().theme).toBe("dark");
    expect(getCertificationCards()).toHaveLength(1);

    await importWorkspaceJsonBackup({
      size: rawJson.length,
      text: async () => rawJson
    } as unknown as File);

    expect(getProfile().theme).toBe("red");
    expect(getCertificationCards()).toEqual([
      {
        id: BUILT_IN_RUN_TAXI_CARD_ID,
        label: "RUN / TAXI",
        expDate: "2027-09-30",
        isBuiltIn: true,
        hasFront: false,
        hasBack: false
      },
      {
        id: etops.card!.id,
        label: "ETOPS",
        expDate: "2027-05-15",
        isBuiltIn: false,
        hasFront: false,
        hasBack: false
      },
      {
        id: ap.card!.id,
        label: "A&P LICENSE",
        expDate: "",
        isBuiltIn: false,
        hasFront: false,
        hasBack: false
      }
    ]);
  });

  it("Q26.1: exports new downlock_* schemas and accepts both legacy wngman_* and new downlock_* Workspace .json and Library .zip backups cleanly", async () => {
    const zipBytes = await buildLibraryZipBytes();
    const makeZipFile = (bytes: Uint8Array): File => {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return {
        size: copy.byteLength,
        arrayBuffer: async () => copy.buffer
      } as unknown as File;
    };

    // New DownLock Library .zip v2 & v1 imports cleanly
    const resNewV2 = await importLibraryZipArchive(makeZipFile(zipBytes));
    expect(resNewV2.docsImported).toBe(0);

    const downlockV1Zip = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          schema: "downlock_library_zip_v1",
          appVersion: APP_VERSION,
          exportedAt: new Date().toISOString(),
          documents: [
            {
              meta: {
                id: "dl_v1_card",
                kind: "card",
                title: "DOWNLOCK V1 CARD",
                ataChapter: "GENERAL",
                isGeneral: true,
                effectivity: [],
                notes: "",
                cardBody: "CHECK PIN",
                fileName: "",
                mimeType: "text/plain",
                fileSize: 9,
                sha256: "dl_v1_unique_sha",
                opfsPath: "",
                createdAt: 1,
                updatedAt: 1
              },
              zipEntryPath: ""
            }
          ],
          tasks: [],
          lotoConfig: getLotoConfig()
        })
      )
    });
    const resNewV1 = await importLibraryZipArchive(makeZipFile(downlockV1Zip));
    expect(resNewV1.docsImported).toBe(1);

    // Legacy wngman_workspace_v2 and new downlock_workspace_v2 both restore cleanly
    for (const [schema, station] of [
      ["wngman_workspace_v2", "DEN"],
      ["downlock_workspace_v2", "DAL"]
    ] as const) {
      const raw = JSON.stringify({
        schema,
        appVersion: APP_VERSION,
        exportedAt: new Date().toISOString(),
        profile: { station }
      });
      await importWorkspaceJsonBackup({
        size: raw.length,
        text: async () => raw
      } as unknown as File);
      expect(getProfile().station).toBe(station);
    }

    // Unknown schema still fails closed with DownLock HUD validation message
    const badRaw = JSON.stringify({ schema: "unknown_schema_v99" });
    await expect(
      importWorkspaceJsonBackup({
        size: badRaw.length,
        text: async () => badRaw
      } as unknown as File)
    ).rejects.toThrow("INVALID DOWNLOCK HUD WORKSPACE .JSON FILE");
  });
});
