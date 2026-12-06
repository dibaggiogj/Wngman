import { strToU8, zipSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { initAircraftStore } from "@entities/aircraft/store";
import { initDocsStore } from "@entities/docs/store";
import { initHomeWorkspaceStore } from "@entities/home-workspace/store";
import { initKnownTailsStore } from "@entities/known-tails/store";
import {
  getActiveFormatForFleet,
  getAllHomeBoardFormats,
  getLotoConfig,
  initLotoConfigStore,
  resetAllLotoConfigToDefault,
  saveCustomLotoFormat,
  saveHomeBoardFormat
} from "@entities/loto-config/store";
import { initProfileStore } from "@entities/profile/store";
import { initTasksStore } from "@entities/tasks/store";
import {
  importLibraryZipArchive,
  importWorkspaceJsonBackup
} from "@features/backup-io/backup-io";
import { APP_VERSION, IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

describe("Workspace .json & Library .zip Backup Round-Trip (Custom C/B Formats)", () => {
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

  it("preserves customFormats and activeFormatsByMfr across both Workspace .json and Library .zip imports", async () => {
    const fmt = await saveCustomLotoFormat(
      {
        name: "BACKUP DUAL FORMAT",
        layoutMode: "panel_grouped",
        manufacturers: ["BOEING", "AIRBUS"],
        columns: [
          { role: "row", header: "ROW" },
          { role: "col", header: "COL" },
          { role: "id", header: "FIN/ID" },
          { role: "name", header: "BREAKER" }
        ]
      },
      { setActiveForLinkedMfrs: true }
    );
    expect(fmt).not.toBeNull();

    const homeFmt = await saveHomeBoardFormat({
      name: "BACKUP HOME BOARD",
      scope: "home",
      columns: [
        { role: "ac", header: "TAIL", xStart: 0.02, xEnd: 0.16 },
        { role: "gate", header: "GATE", xStart: 0.2, xEnd: 0.32 },
        { role: "mechanics", header: "CREW", xStart: 0.5, xEnd: 0.8 }
      ],
      headerKeywords: ["TAIL", "GATE", "CREW"]
    });
    expect(homeFmt).not.toBeNull();

    const snapshotConfig = getLotoConfig();
    await resetAllLotoConfigToDefault();
    expect(getActiveFormatForFleet("737-800").name).toBe("BOEING DEFAULT");
    expect(getAllHomeBoardFormats()).toHaveLength(0);

    // 1. Workspace .json round-trip
    const jsonBytes = new TextEncoder().encode(
      JSON.stringify({
        schema: "wngman_workspace_v2",
        appVersion: APP_VERSION,
        exportedAt: new Date().toISOString(),
        lotoConfig: snapshotConfig,
        homeBoardFormats: snapshotConfig.homeFormats
      })
    );
    const jsonFile = {
      size: jsonBytes.byteLength,
      text: async () => new TextDecoder().decode(jsonBytes)
    } as unknown as File;
    await importWorkspaceJsonBackup(jsonFile);
    expect(getLotoConfig().customFormats).toHaveLength(1);
    expect(getAllHomeBoardFormats()).toHaveLength(1);
    expect(getAllHomeBoardFormats()[0]?.name).toBe("BACKUP HOME BOARD");
    expect(getActiveFormatForFleet("737-800").name).toBe("BACKUP DUAL FORMAT");
    expect(getActiveFormatForFleet("A320").name).toBe("BACKUP DUAL FORMAT");

    // 2. Library .zip round-trip
    await resetAllLotoConfigToDefault();
    expect(getLotoConfig().customFormats).toHaveLength(0);
    expect(getAllHomeBoardFormats()).toHaveLength(0);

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

    expect(getLotoConfig().customFormats).toHaveLength(1);
    expect(getAllHomeBoardFormats()).toHaveLength(1);
    expect(getActiveFormatForFleet("737-800").name).toBe("BACKUP DUAL FORMAT");
    expect(getActiveFormatForFleet("A320").name).toBe("BACKUP DUAL FORMAT");
  });
});
