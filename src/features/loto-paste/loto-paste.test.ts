import { beforeEach, describe, expect, it } from "vitest";
import {
  addCustomDoorDefinition,
  initLotoConfigStore,
  resetAllLotoConfigToDefault
} from "@entities/loto-config/store";
import {
  normalizeLotoDuplicateKey,
  parseSmartLotoPaste
} from "@features/loto-paste/loto-paste-parser";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

describe("Smart Paste-to-LOTO Parser (100% Offline, Carrier/OEM-Agnostic)", () => {
  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initLotoConfigStore();
    await resetAllLotoConfigToDefault();
  });

  it("parses stacked Boeing/Airbus CB panels, wrapped breaker names, and (C00276) componentId metadata", () => {
    const sampleCard = `
      WARNING: MAKE SURE HYDRAULIC PRESSURE IS REMOVED BEFORE WORK.
               HIGH PRESSURE FLUID CAN CAUSE SERIOUS INJURY.
      NOTE: Obey all local safety procedures.

      (1) Open these circuit breakers and attach DO NOT OPERATE tags, STD-858:
      PANEL   ROW  COL   NAME
      P18-2
      B5      ENGINE 1 THRUST REVERSER (C00276)
      CONT
      P6-2 LOAD CONTROL CENTER - RIGHT
      A7      ENG 1 FIRE EXT BOTTLE SQUIB (C01044)
      P6-4
      A   14  HYD ENG 1 ELEC PUMP CONT
      49VU OVERHEAD PANEL
      D04     FWC 1 SPLY (3WW)
    `;

    const res = parseSmartLotoPaste(sampleCard, { mode: "loto_status", fleet: "737-800" });
    expect(res.hasRestoreWarning).toBe(false);

    const cbs = res.lotoItems.filter((i) => i.category === "cb");
    expect(cbs).toEqual([
      {
        type: "cb",
        category: "cb",
        location: "P18-2 • B5",
        description: "ENGINE 1 THRUST REVERSER CONT",
        componentId: "C00276"
      },
      {
        type: "cb",
        category: "cb",
        location: "P6-2 • A7",
        description: "ENG 1 FIRE EXT BOTTLE SQUIB",
        componentId: "C01044"
      },
      {
        type: "cb",
        category: "cb",
        location: "P6-4 • A14",
        description: "HYD ENG 1 ELEC PUMP CONT"
      },
      {
        type: "cb",
        category: "cb",
        location: "49VU • D04",
        description: "FWC 1 SPLY",
        componentId: "3WW"
      }
    ]);

    // Also extracts the STD-858 DO NOT OPERATE tag reminder from step (1)
    const devices = res.lotoItems.filter((i) => i.category === "device");
    expect(devices).toContainEqual({
      type: "collar",
      category: "device",
      location: "CB PANEL",
      description: "DO NOT OPERATE TAG (STD-858)"
    });
  });

  it("extracts switches, safety/downlock pins, strips CAUTION/WARNING blocks, and flags closeout/restore steps", () => {
    const stepBlock = `
      CAUTION: DO NOT CYCLE THRUST REVERSER WITHOUT HYDRAULIC ISOLATION.
      (1) Put the ENG 1 HYD PUMP switch to OFF on P5.
      (2) Install the thrust reverser deactivation pin, SPL-1676, on engine 1.
      (3) Install main gear downlock pins.
    `;

    const prepRes = parseSmartLotoPaste(stepBlock, { mode: "loto_status" });
    expect(prepRes.hasRestoreWarning).toBe(false);
    expect(prepRes.lotoItems).toEqual([
      {
        type: "switch",
        category: "device",
        location: "P5",
        description: "ENG 1 HYD PUMP SWITCH — OFF"
      },
      {
        type: "pin",
        category: "device",
        location: "THRUST REVERSER",
        description: "DEACTIVATION PIN (SPL-1676)"
      },
      {
        type: "pin",
        category: "device",
        location: "LANDING GEAR",
        description: "INSTALL DOWNLOCK PIN"
      }
    ]);

    const restoreSnippet = `
      SUBTASK 78-31-00-410-001
      (1) Remove the safety tags and close these circuit breakers on P18-2:
      P18-2
      B5  ENGINE 1 THRUST REVERSER CONT (C00276)
    `;
    const restoreRes = parseSmartLotoPaste(restoreSnippet, { mode: "loto_status" });
    expect(restoreRes.hasRestoreWarning).toBe(true);
    expect(
      normalizeLotoDuplicateKey("p18-2 • b5", "engine 1 thrust reverser cont")
    ).toBe("P18-2 • B5||ENGINE 1 THRUST REVERSER CONT");
  });

  it("maps coupled Fan + Thrust Reverser cowls to #1 ENG FAN/CORE COWLS in TASK BUILDER and offers unconfigured doors as NOTE", async () => {
    const taskCardAccess = `
      ACCESS PANELS:
      711AL  ENGINE 1 FAN COWL PANELS
      781AL  ENGINE 1 THRUST REVERSER HALVES
      712AR  ENGINE 2 FAN COWL PANELS
      315A   APU COWL DOOR
      119AL  FWD E/E ACCESS DOOR
    `;

    // Before adding APU COWL DOOR to LOTO CONFIG: 315A APU COWL DOOR is offered as NOTE
    const initial = parseSmartLotoPaste(taskCardAccess, {
      mode: "task_builder",
      fleet: "737-800"
    });
    expect(initial.cowlItems).toEqual([
      { cardId: "door_737_fwd_ee", label: "FWD E/E DOOR" },
      {
        cardId: "eng_1_core",
        label: "#1 ENG FAN/CORE COWLS",
        engineIndex: 1,
        cowlRole: "fan_core"
      },
      {
        cardId: "eng_2_fan",
        label: "#2 ENG FAN COWLS",
        engineIndex: 2,
        cowlRole: "fan"
      }
    ]);
    expect(initial.cowlItems.some((c) => c.cardId === "eng_1_fan")).toBe(false);
    expect(initial.noteItems).toEqual(["ACCESS PANEL: 315A APU COWL DOOR"]);

    // Once mechanic adds APU COWL DOOR in LOTO CONFIG -> maps directly to COWLS / DOORS!
    const createdDoor = await addCustomDoorDefinition({
      label: "APU COWL DOOR",
      allFleets: false,
      fleets: ["737-800"]
    });
    expect(createdDoor).not.toBeNull();

    const withCustomDoor = parseSmartLotoPaste(taskCardAccess, {
      mode: "task_builder",
      fleet: "737-800"
    });
    expect(withCustomDoor.cowlItems.some((c) => c.label === "APU COWL DOOR")).toBe(
      true
    );
    expect(withCustomDoor.noteItems).toEqual([]);
  });
});
