import { strToU8, zipSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { initAircraftStore } from "@entities/aircraft/store";
import { initDocsStore } from "@entities/docs/store";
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
import { initProfileStore } from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import {
  importLibraryZipArchive,
  importWorkspaceJsonBackup
} from "@features/backup-io/backup-io";
import { APP_VERSION, IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

describe("Workspace .json & Library .zip Backup Round-Trip (C/B Display Format & LOTO Config)", () => {
  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initProfileStore();
    await initKnownTailsStore();
    await initLotoConfigStore();
    await initHomeWorkspaceStore();
    await initTasksStore();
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
});
