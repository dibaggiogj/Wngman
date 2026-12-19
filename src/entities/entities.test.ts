import { beforeEach, describe, expect, it } from "vitest";
import {
  buildCloseoutCowlWarning,
  getCowlsButtonVisual,
  getLotoButtonVisual,
  getResolvedAircraftCowlCards
} from "@entities/aircraft/model";
import {
  addAircraftNote,
  addAircraftPhoto,
  applyTaskTemplateToAircraft,
  closeOutAircraftTab,
  getAircraftById,
  initAircraftStore,
  openOrFocusAircraftTab,
  readAircraftPhotoBlob,
  registerAircraftSyncHooks,
  resetAircraftCowlDoorCard,
  tapAircraftCowlDoorCard,
  toggleAircraftEtops,
  undoLastAircraftTask,
  verifyAllAircraftCowlsDoors,
  verifyAllAircraftLoto,
  type AircraftSyncedSnapshot
} from "@entities/aircraft/store";
import {
  getLibraryDocsFiltered,
  getQuickRefDocsForFleet,
  initDocsStore,
  saveTextCardDocument
} from "@entities/docs/store";
import {
  addHomeNote,
  addHomePhoto,
  addShiftBoardPhoto,
  clearHomeWorkspace,
  clearShiftBoardPhotos,
  deleteShiftBoardPhoto,
  getHomeWorkspace,
  initHomeWorkspaceStore,
  readHomePhotoBlob,
  readShiftBoardPhotoBlob,
  setShiftBoardActivePhoto,
  setShiftBoardExpanded
} from "@entities/home-workspace/store";
import {
  initKnownTailsStore,
  saveKnownTailPreferences,
  searchTailsByNosePrefix,
  seedCommercialPackForTests
} from "@entities/known-tails/store";
import {
  BUILT_IN_LOTO_FORMATS,
  resolveStructuredCbFields
} from "@entities/loto-config/oem-formats";
import {
  addCustomDoorDefinition,
  getActiveFormatForFleet,
  getLotoConfig,
  initLotoConfigStore,
  mergeImportedLotoConfig,
  resetLotoItemsConfigToDefault,
  setCbDisplayFormat
} from "@entities/loto-config/store";
import {
  addWorkHistoryEntry,
  computeRunTaxiStatus,
  getWorkHistoryGroupedByDate,
  initProfileStore,
  isProfileUnlocked,
  toggleFavoriteLobby,
  updateProfile
} from "@entities/profile/store";
import { initTasksStore, saveTaskTemplate } from "@entities/tasks/store";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear, idbPut } from "@shared/storage/idb";
import { resetOpfsClientForTests } from "@shared/storage/opfs";

describe("Milestone 3 entity stores: offline domain & safety rules", () => {
  beforeEach(async () => {
    resetOpfsClientForTests();
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    seedCommercialPackForTests({
      N8712L: {
        mfr: "BOEING",
        model: "737-8H4",
        fleet: "737-800",
        cat: "COMMERCIAL"
      },
      N8805Q: {
        mfr: "BOEING",
        model: "737-8",
        fleet: "737-MAX 8",
        cat: "COMMERCIAL"
      },
      N8719A: {
        mfr: "AIRBUS",
        model: "A320-214",
        fleet: "A320",
        cat: "COMMERCIAL"
      }
    });
    await initProfileStore();
    await initKnownTailsStore();
    await initLotoConfigStore();
    await initHomeWorkspaceStore();
    await initTasksStore();
    await initDocsStore();
    await initAircraftStore();
  });

  it("enforces the 4-item Profile unlock gate, 15-favorite cap, and 30-day history purge", async () => {
    expect(isProfileUnlocked()).toBe(false);

    await updateProfile({
      lastName: "smith",
      firstInitial: "j",
      station: "KDAL"
    });
    // Still locked until at least one fleet is selected in MY FLEETS
    expect(isProfileUnlocked()).toBe(false);

    const unlocked = await updateProfile({
      myFleets: {
        commercialEnabled: true,
        gaEnabled: false,
        fleets: ["737-MAX 8", "A320", "737-CLASSIC", "737-800"]
      },
      uiScale: 120
    });
    expect(unlocked.station).toBe("DAL");
    expect(unlocked.myFleets.fleets).toEqual(["A320", "737-CLASSIC", "737-800", "737-MAX 8"]);
    expect(unlocked.uiScale).toBe(120);
    expect(document.documentElement.style.getPropertyValue("--ui-scale")).toBe("1.20");
    expect((await updateProfile({ uiScale: 135 })).uiScale).toBe(120);
    expect((await updateProfile({ uiScale: 70 })).uiScale).toBe(80);
    await updateProfile({ uiScale: 100 });
    expect(isProfileUnlocked()).toBe(true);

    // Enforce 15 favorite lobbies per device
    for (let i = 1; i <= 15; i++) {
      const res = await toggleFavoriteLobby("KDAL", `BAY ${i}`);
      expect(res.ok).toBe(true);
    }
    const overCap = await toggleFavoriteLobby("KDAL", "BAY 16");
    expect(overCap.ok).toBe(false);
    expect(overCap.error).toContain("15");

    // Verify 30-day work history retention & date grouping
    const now = Date.UTC(2026, 11, 3, 12, 0, 0);
    await addWorkHistoryEntry("N700OLD", "DAL", now - 31 * 24 * 60 * 60 * 1000);
    await addWorkHistoryEntry("N8712L", "DAL", now);
    const groups = getWorkHistoryGroupedByDate();
    expect(groups).toHaveLength(1);
    expect(groups[0]?.entries[0]?.tail).toBe("N8712L");

    // Verify Run/Taxi expiration status
    expect(computeRunTaxiStatus("2026-12-20", now).state).toBe("expiring");
    expect(computeRunTaxiStatus("2026-11-01", now).state).toBe("expired");
    expect(computeRunTaxiStatus("2027-06-01", now).state).toBe("valid");
  });

  it("prioritizes MY FLEETS in 3-digit nose search and remembers ETOPS across closeouts", async () => {
    const matches = await searchTailsByNosePrefix("871", ["737-800"], false);
    expect(matches).toHaveLength(2);
    expect(matches[0]?.tail).toBe("N8712L");
    expect(matches[0]?.isMyFleet).toBe(true);
    expect(matches[1]?.tail).toBe("N8719A");
    expect(matches[1]?.isMyFleet).toBe(false);

    await updateProfile({
      lastName: "SMITH",
      firstInitial: "J",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });

    const opened = await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });
    expect(opened.ok).toBe(true);
    const acId = opened.aircraft!.id;
    expect(opened.aircraft?.fleet).toBe("737-800");
    expect(opened.aircraft?.etops).toBe(false);

    await toggleAircraftEtops(acId);
    expect(getAircraftById(acId)?.etops).toBe(true);

    // Attach a local OPFS photo and confirm closeout deletes photo binary while keeping ETOPS memory
    const photo = await addAircraftPhoto(
      acId,
      new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/webp" }),
      800,
      600
    );
    expect(photo).not.toBeNull();

    const closed = await closeOutAircraftTab(acId);
    expect(closed.ok).toBe(true);
    expect(await readAircraftPhotoBlob(acId, photo!.id)).toBeNull();

    // Re-add same tail: ETOPS must auto-recall from local known_tails!
    const reopened = await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });
    expect(reopened.aircraft?.etops).toBe(true);
  });

  it("enforces coupled FAN vs FAN/CORE cowl rules, custom fleet doors, Task undo, and closeout blocks", async () => {
    // Default doorDefinitions starts empty [] (zero built-in 737 E/E doors)
    expect(getLotoConfig().doorDefinitions).toEqual([]);

    const apuDoor = await addCustomDoorDefinition({
      label: "APU COWL DOOR",
      allFleets: false,
      fleets: ["737-800"]
    });
    expect(apuDoor).not.toBeNull();

    const opened = await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });
    const acId = opened.aircraft!.id;

    // 737-800 must include 4 engine cowl cards + 1 custom 737-800 door = 5 cards
    const initialCards = getResolvedAircraftCowlCards(getAircraftById(acId)!);
    expect(initialCards.map((c) => c.card.title)).toEqual([
      "FAN COWLS",
      "FAN COWLS",
      "FAN / CORE COWLS",
      "FAN / CORE COWLS",
      "APU COWL DOOR"
    ]);
    expect(initialCards.map((c) => c.card.groupLabel)).toEqual([
      "#1 ENG",
      "#2 ENG",
      "#1 ENG",
      "#2 ENG",
      ""
    ]);

    // 1st tap on #1 FAN COWLS -> OPEN; tapping #1 FAN / CORE COWLS upgrades in 1 tap and locks #1 FAN COWLS
    await tapAircraftCowlDoorCard(acId, "eng_1_fan");
    expect(getCowlsButtonVisual(getAircraftById(acId)!)).toEqual({
      state: "open",
      label: "COWLS / DOORS • 1 OPEN"
    });

    await tapAircraftCowlDoorCard(acId, "eng_1_core");
    const lockedRes = await tapAircraftCowlDoorCard(acId, "eng_1_fan");
    expect(lockedRes.lockedMessage).toContain("FAN / CORE COWLS");

    // Closeout must be blocked while #1 FAN / CORE COWLS is open
    const blockedClose = await closeOutAircraftTab(acId);
    expect(blockedClose.ok).toBe(false);

    // Accidental tap on custom APU COWL DOOR reset via X removes it from closeout openedHistory
    await tapAircraftCowlDoorCard(acId, apuDoor!.id);
    await resetAircraftCowlDoorCard(acId, apuDoor!.id);

    // Latch all open cowls -> turns GREEN LATCHED and unlocks closeout with warning text
    await verifyAllAircraftCowlsDoors(acId);
    const afterLatch = getAircraftById(acId)!;
    expect(getCowlsButtonVisual(afterLatch)).toEqual({
      state: "verified",
      label: "COWLS / DOORS • LATCHED ✓"
    });
    expect(buildCloseoutCowlWarning(afterLatch.openedHistory)).toBe(
      "#1 ENG FAN/CORE COWLS WAS OPENED — CONFIRM ALL LATCHES SECURE"
    );

    // Apply a 3-part Task (LOTO + COWLS/DOORS + multi-line NOTE) and verify UNDO restores exact prior state
    const task = await saveTaskTemplate({
      title: "IDG OIL FILTER CHECK",
      ataChapter: "24 ELEC",
      allFleets: false,
      effectivity: ["737-800"],
      lotoSteps: [
        { id: "s1", type: "cb", location: "P6-2", description: "GEN 1 CTRL", custom: {} }
      ],
      cowlSteps: [{ id: "c1", cardId: apuDoor!.id, label: "APU COWL DOOR" }],
      noteSteps: [{ id: "n1", text: "INSPECT IDG FILTER\nCHECK FOR METAL" }]
    });
    expect(task).not.toBeNull();

    await applyTaskTemplateToAircraft(acId, task!);
    const withTask = getAircraftById(acId)!;
    expect(withTask.loto).toHaveLength(1);
    expect(withTask.notes).toHaveLength(1);
    expect(withTask.notes[0]?.text).toContain("\n");
    expect(getLotoButtonVisual(withTask).state).toBe("open");
    expect(getCowlsButtonVisual(withTask).state).toBe("open");

    const undoneTitle = await undoLastAircraftTask(acId);
    expect(undoneTitle).toBe("IDG OIL FILTER CHECK");
    const afterUndo = getAircraftById(acId)!;
    expect(afterUndo.loto).toHaveLength(0);
    expect(afterUndo.notes).toHaveLength(0);
    expect(getCowlsButtonVisual(afterUndo).state).toBe("verified");

    await verifyAllAircraftLoto(acId);
    expect((await closeOutAircraftTab(acId)).ok).toBe(true);
  });

  it("excludes GENERAL documents from QUICK REF while keeping them in LIBRARY", async () => {
    await saveTextCardDocument({
      title: "GENERAL TORQUE TABLE",
      ataChapter: "GENERAL",
      isGeneral: true,
      effectivity: [],
      cardBody: "STANDARD AN BOLT TORQUES"
    });
    await saveTextCardDocument({
      title: "737-800 TIRE PRESSURES",
      ataChapter: "32 LANDING GEAR",
      isGeneral: false,
      effectivity: ["737-800"],
      cardBody: "MAIN 205 PSI / NOSE 180 PSI"
    });

    expect(getLibraryDocsFiltered("ALL")).toHaveLength(2);
    expect(getLibraryDocsFiltered("GENERAL")).toHaveLength(1);

    const quickRef800 = getQuickRefDocsForFleet("737-800");
    expect(quickRef800).toHaveLength(1);
    expect(quickRef800[0]?.title).toBe("737-800 TIRE PRESSURES");
    expect(getQuickRefDocsForFleet("A320")).toHaveLength(0);
  });

  it("enforces 3-tier FAA Carrier Filtering (known_tails + Carrier -> LEASED / TRUST -> SHOW ALL CARRIERS)", async () => {
    seedCommercialPackForTests({
      N963WN: {
        mfr: "BOEING",
        model: "737-7H4",
        fleet: "737-700",
        cat: "COMMERCIAL",
        reg: "WN"
      },
      N963TR: {
        mfr: "BOEING",
        model: "737-800",
        fleet: "737-800",
        cat: "COMMERCIAL",
        reg: "TRUST"
      },
      N963AN: {
        mfr: "BOEING",
        model: "737-823",
        fleet: "737-800",
        cat: "COMMERCIAL",
        reg: "AA"
      },
      N963DL: {
        mfr: "BOEING",
        model: "737-932",
        fleet: "737-900",
        cat: "COMMERCIAL",
        reg: "DL"
      }
    });

    // Save N963DL locally in known_tails -> must promote to Tier 1 even when filtering for WN!
    await saveKnownTailPreferences("N963DL", { etops: true });

    let hiddenCount = 0;
    const filtered = await searchTailsByNosePrefix("963", ["737-700", "737-800"], false, {
      carrierFilter: ["WN"],
      showAllCarriers: false,
      onHiddenCarrierCount: (cnt) => {
        hiddenCount = cnt;
      }
    });

    expect(hiddenCount).toBe(1); // N963AN (AA) is hidden in Tier 3
    expect(filtered.map((m) => [m.tail, m.tier, Boolean(m.isLeasedTrust)])).toEqual([
      ["N963WN", 1, false],
      ["N963DL", 1, false],
      ["N963TR", 2, true]
    ]);

    // Toggling SHOW ALL CARRIERS reveals Tier 3 matches immediately
    const allShown = await searchTailsByNosePrefix("963", ["737-700", "737-800"], false, {
      carrierFilter: ["WN"],
      showAllCarriers: true
    });
    expect(allShown.map((m) => m.tail)).toEqual(["N963WN", "N963DL", "N963TR", "N963AN"]);
  });

  it("persists C/B DISPLAY FORMAT (OEM vs GENERIC), omits ID columns, and broadcasts Crew Sync on notes", async () => {
    expect(getLotoConfig().cbDisplayFormat).toBe("oem");
    for (const fmt of BUILT_IN_LOTO_FORMATS) {
      expect(fmt.columns.map((c) => c.role)).not.toContain("id");
    }

    await setCbDisplayFormat("generic");
    expect(getLotoConfig().cbDisplayFormat).toBe("generic");
    expect(getActiveFormatForFleet("737-800").name).toBe("GENERIC DEFAULT");
    expect(getActiveFormatForFleet("A320").name).toBe("GENERIC DEFAULT");

    await resetLotoItemsConfigToDefault();
    expect(getLotoConfig().cbDisplayFormat).toBe("oem");
    expect(getActiveFormatForFleet("737-800").name).toBe("BOEING DEFAULT");

    await mergeImportedLotoConfig({ cbDisplayFormat: "generic" });
    expect(getLotoConfig().cbDisplayFormat).toBe("generic");
    await setCbDisplayFormat("oem");

    const opened = await openOrFocusAircraftTab("N8712L", { autoFetchFlight: false });
    const acId = opened.aircraft!.id;

    const syncedSnapshots: AircraftSyncedSnapshot[] = [];
    registerAircraftSyncHooks({
      onAircraftMutated: (snap) => {
        syncedSnapshots.push(snap);
      }
    });
    await addAircraftNote(acId, "CHECK: SC");
    expect(syncedSnapshots.length).toBeGreaterThanOrEqual(1);
    expect(syncedSnapshots[syncedSnapshots.length - 1]?.notes[0]?.text).toBe("CHECK: SC");
  });

  it("resolves all 7 built-in OEM C/B formats and splits space-separated or bulleted C/B panel coordinates cleanly", async () => {
    expect(getActiveFormatForFleet("737-800").name).toBe("BOEING DEFAULT");
    expect(getActiveFormatForFleet("737-800").columns.map((c) => c.header)).toEqual([
      "ROW",
      "COL",
      "NAME"
    ]);
    expect(getActiveFormatForFleet("A320").name).toBe("AIRBUS DEFAULT");
    expect(getActiveFormatForFleet("A320").columns.map((c) => c.header)).toEqual([
      "PANEL",
      "DESIGNATION",
      "LOC"
    ]);
    expect(getActiveFormatForFleet("E175").name).toBe("EMBRAER DEFAULT");
    expect(getActiveFormatForFleet("CRJ-900").name).toBe("CRJ / BOMBARDIER DEFAULT");
    expect(getActiveFormatForFleet("MD-11").name).toBe("MD / DOUGLAS DEFAULT");
    expect(getActiveFormatForFleet("ATR 42 / 72").name).toBe("ATR / DE HAVILLAND DEFAULT");
    expect(getActiveFormatForFleet("CE-172").name).toBe("GENERIC DEFAULT");
    expect(getActiveFormatForFleet("").name).toBe("GENERIC DEFAULT");

    expect(resolveStructuredCbFields({ location: "P18-2 B5" })).toEqual({
      panel: "P18-2",
      gridRow: "B",
      gridCol: "5",
      gridLoc: "B5",
      canonicalLocation: "P18-2 • B5"
    });
    expect(resolveStructuredCbFields({ location: "49VU A03" })).toEqual({
      panel: "49VU",
      gridRow: "A",
      gridCol: "03",
      gridLoc: "A03",
      canonicalLocation: "49VU • A03"
    });
    expect(resolveStructuredCbFields({ location: "P18-2 • B5" })).toEqual({
      panel: "P18-2",
      gridRow: "B",
      gridCol: "5",
      gridLoc: "B5",
      canonicalLocation: "P18-2 • B5"
    });
    expect(resolveStructuredCbFields({ location: "FLT DECK" })).toEqual({
      panel: "FLT DECK",
      gridRow: "",
      gridCol: "",
      gridLoc: "",
      canonicalLocation: "FLT DECK"
    });
  });

  it("persists multi-photo SHIFT BOARD under downlock/home-board/*, auto-expands on capture, and clears independently of NOTEPAD / PHOTOS", async () => {
    expect(getHomeWorkspace().boardPhotos).toHaveLength(0);
    expect(getHomeWorkspace().boardExpanded).toBe(false);

    // Seed NOTEPAD / PHOTOS first to prove mutual independence
    await addHomeNote("CHECK RAMP STANDS", "SMITH J.");
    const notePhoto = await addHomePhoto(
      new Blob([new Uint8Array([9, 8, 7])], { type: "image/webp" }),
      640,
      480
    );

    // 1. Capture Board Photo 1 while empty -> auto-expands and writes under downlock/home-board/*
    const b1 = await addShiftBoardPhoto(
      new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/webp" }),
      1280,
      720
    );
    expect(b1.opfsPath.startsWith("downlock/home-board/")).toBe(true);
    expect(getHomeWorkspace().boardExpanded).toBe(true);
    expect(getHomeWorkspace().boardActivePhotoId).toBe(b1.id);

    // 2. Collapse SHIFT BOARD, reload store from IndexedDB -> stays collapsed
    await setShiftBoardExpanded(false);
    await initHomeWorkspaceStore();
    expect(getHomeWorkspace().boardExpanded).toBe(false);
    expect(getHomeWorkspace().boardPhotos).toHaveLength(1);

    // 3. Snap Board Photo 2 while collapsed -> MUST auto-expand and select Board 2
    const b2 = await addShiftBoardPhoto(
      new Blob([new Uint8Array([5, 6, 7, 8])], { type: "image/webp" }),
      1280,
      720
    );
    expect(getHomeWorkspace().boardExpanded).toBe(true);
    expect(getHomeWorkspace().boardActivePhotoId).toBe(b2.id);
    expect(getHomeWorkspace().boardPhotos).toHaveLength(2);

    // 4. Switch active page back to Board 1, then delete Board 1 (simulating PHOTO VIEWER / ✕ delete)
    await setShiftBoardActivePhoto(b1.id);
    expect(getHomeWorkspace().boardActivePhotoId).toBe(b1.id);
    await deleteShiftBoardPhoto(b1.id);
    expect(await readShiftBoardPhotoBlob(b1.id)).toBeNull();
    expect(getHomeWorkspace().boardPhotos).toHaveLength(1);
    expect(getHomeWorkspace().boardActivePhotoId).toBe(b2.id);
    expect(await readShiftBoardPhotoBlob(b2.id)).not.toBeNull();

    // 5. Clearing NOTEPAD / PHOTOS must NOT touch SHIFT BOARD
    await clearHomeWorkspace();
    expect(getHomeWorkspace().notes).toHaveLength(0);
    expect(getHomeWorkspace().photos).toHaveLength(0);
    expect(await readHomePhotoBlob(notePhoto.id)).toBeNull();
    expect(getHomeWorkspace().boardPhotos).toHaveLength(1);
    expect(await readShiftBoardPhotoBlob(b2.id)).not.toBeNull();

    // 6. Add another note/photo and clear SHIFT BOARD -> purges downlock/home-board/* without touching NOTEPAD / PHOTOS
    await addHomeNote("KEEP THIS SHIFT NOTE", "SMITH J.");
    const notePhoto2 = await addHomePhoto(
      new Blob([new Uint8Array([11, 22])], { type: "image/webp" }),
      640,
      480
    );
    await clearShiftBoardPhotos();
    expect(getHomeWorkspace().boardPhotos).toHaveLength(0);
    expect(getHomeWorkspace().boardExpanded).toBe(false);
    expect(await readShiftBoardPhotoBlob(b2.id)).toBeNull();
    expect(getHomeWorkspace().notes).toHaveLength(1);
    expect(getHomeWorkspace().photos).toHaveLength(1);
    expect(await readHomePhotoBlob(notePhoto2.id)).not.toBeNull();
  });

  it("migrates legacy staging LOTO configs to 5 clean built-in types and empty defaults while preserving user custom items", async () => {
    expect(getLotoConfig().lotoTypes.map((t) => [t.id, t.label])).toEqual([
      ["cb", "C/B"],
      ["pin", "PIN"],
      ["switch", "SWITCH"],
      ["valve", "VALVE"],
      ["collar", "TAG"]
    ]);
    expect(getLotoConfig().customFields).toEqual([]);
    expect(getLotoConfig().doorDefinitions).toEqual([]);

    // Seed a legacy pre-Q7.3 record in IndexedDB
    await idbPut(IDB_STORES.LOTO_CONFIG, {
      id: "singleton",
      cbDisplayFormat: "oem",
      lotoTypes: [
        { id: "cb", label: "C/B", category: "cb", isBuiltIn: true },
        { id: "pin", label: "SAFETY / LOCK PIN", category: "device", isBuiltIn: true },
        { id: "switch", label: "SWITCH / VALVE", category: "device", isBuiltIn: true },
        { id: "collar", label: "COLLAR / TAG / COVER", category: "device", isBuiltIn: true },
        { id: "ltype_custom_1", label: "HYD CLAMP", category: "device", isBuiltIn: false }
      ],
      customFields: [
        {
          id: "f_legacy_1",
          label: "GRID / ROW-COL",
          placeholder: "GRID / ROW-COL",
          appliesToTypes: []
        },
        {
          id: "f_legacy_2",
          label: "TAG / LOCK #",
          placeholder: "TAG / LOCK #",
          appliesToTypes: []
        },
        { id: "f_user_1", label: "SERIAL #", placeholder: "SERIAL #", appliesToTypes: [] }
      ],
      doorDefinitions: [
        {
          id: "door_737_fwd_ee",
          label: "FWD E/E DOOR",
          allFleets: false,
          fleets: ["737-800"],
          isBuiltIn: true
        },
        {
          id: "door_737_main_ee",
          label: "MAIN E/E DOOR",
          allFleets: false,
          fleets: ["737-800"],
          isBuiltIn: true
        },
        {
          id: "door_user_radome",
          label: "RADOME",
          allFleets: false,
          fleets: ["737-800"],
          isBuiltIn: false
        }
      ],
      updatedAt: 1_700_000_000_000
    });

    const migrated = await initLotoConfigStore();
    expect(migrated.lotoTypes.map((t) => [t.id, t.label, Boolean(t.isBuiltIn)])).toEqual([
      ["cb", "C/B", true],
      ["pin", "PIN", true],
      ["switch", "SWITCH", true],
      ["valve", "VALVE", true],
      ["collar", "TAG", true],
      ["ltype_custom_1", "HYD CLAMP", false]
    ]);
    expect(migrated.customFields.map((f) => f.label)).toEqual(["SERIAL #"]);
    expect(migrated.doorDefinitions.map((d) => d.label)).toEqual(["RADOME"]);
  });
});
