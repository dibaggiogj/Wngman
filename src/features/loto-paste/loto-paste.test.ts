import { beforeEach, describe, expect, it } from "vitest";
import {
  addCustomDoorDefinition,
  initLotoConfigStore,
  resetAllLotoConfigToDefault,
  saveCustomLotoFormat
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

  it("parses stacked Boeing/Airbus CB panels, wrapped breaker names, structured coordinates, and (C00276) componentId metadata", () => {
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
    expect(res.matchedFormatName).toBe("BOEING DEFAULT");

    const cbs = res.lotoItems.filter((i) => i.category === "cb");
    expect(cbs).toEqual([
      {
        type: "cb",
        category: "cb",
        location: "P18-2 • B5",
        panel: "P18-2",
        gridRow: "B",
        gridCol: "5",
        gridLoc: "B5",
        description: "ENGINE 1 THRUST REVERSER CONT",
        componentId: "C00276"
      },
      {
        type: "cb",
        category: "cb",
        location: "P6-2 • A7",
        panel: "P6-2",
        gridRow: "A",
        gridCol: "7",
        gridLoc: "A7",
        description: "ENG 1 FIRE EXT BOTTLE SQUIB",
        componentId: "C01044"
      },
      {
        type: "cb",
        category: "cb",
        location: "P6-4 • A14",
        panel: "P6-4",
        gridRow: "A",
        gridCol: "14",
        gridLoc: "A14",
        description: "HYD ENG 1 ELEC PUMP CONT"
      },
      {
        type: "cb",
        category: "cb",
        location: "49VU • D04",
        panel: "49VU",
        gridRow: "D",
        gridCol: "04",
        gridLoc: "D04",
        description: "FWC 1 SPLY",
        componentId: "3WW"
      }
    ]);

    const devices = res.lotoItems.filter((i) => i.category === "device");
    expect(devices).toContainEqual({
      type: "collar",
      category: "device",
      location: "CB PANEL",
      description: "DO NOT OPERATE TAG (STD-858)"
    });
  });

  it("parses Airbus inline 4-column VU tables, Embraer ID/ECB tables, and custom multi-manufacturer formats in AUTO mode", async () => {
    const airbusSnippet = `
      PANEL  DESIGNATION                   FIN     LOC
      49VU   FWC 1 SPLY                    3WW     D04
      121VU  HYD GREEN ELEC PUMP CTL       2885GJ  M22
      2000VU CABIN LIGHTS FWD                      A08
    `;
    const airbusRes = parseSmartLotoPaste(airbusSnippet, {
      mode: "task_builder",
      fleets: ["A320"]
    });
    expect(airbusRes.matchedFormatName).toBe("AIRBUS DEFAULT");
    expect(airbusRes.lotoItems).toEqual([
      {
        type: "cb",
        category: "cb",
        location: "49VU • D04",
        panel: "49VU",
        gridRow: "D",
        gridCol: "04",
        gridLoc: "D04",
        description: "FWC 1 SPLY",
        componentId: "3WW"
      },
      {
        type: "cb",
        category: "cb",
        location: "121VU • M22",
        panel: "121VU",
        gridRow: "M",
        gridCol: "22",
        gridLoc: "M22",
        description: "HYD GREEN ELEC PUMP CTL",
        componentId: "2885GJ"
      },
      {
        type: "cb",
        category: "cb",
        location: "2000VU • A08",
        panel: "2000VU",
        gridRow: "A",
        gridCol: "08",
        gridLoc: "A08",
        description: "CABIN LIGHTS FWD"
      }
    ]);

    const embraerSnippet = `
      ICC-1
      CB102   ECB-14   AVIONICS MASTER
    `;
    const embRes = parseSmartLotoPaste(embraerSnippet, {
      mode: "task_builder",
      fleets: ["E175"]
    });
    expect(embRes.matchedFormatName).toBe("EMBRAER DEFAULT");
    expect(embRes.lotoItems[0]).toMatchObject({
      location: "ICC-1 • ECB-14",
      panel: "ICC-1",
      gridLoc: "ECB-14",
      componentId: "CB102",
      description: "AVIONICS MASTER"
    });

    // Save a custom format with NAME | PANEL | LOC column order linked to BOEING & AIRBUS
    await saveCustomLotoFormat(
      {
        name: "CUSTOM CARRIER ORDER",
        layoutMode: "inline_table",
        manufacturers: ["BOEING", "AIRBUS"],
        columns: [
          { role: "name", header: "BREAKER" },
          { role: "panel", header: "PANEL" },
          { role: "grid", header: "POS" }
        ]
      },
      { setActiveForLinkedMfrs: false }
    );

    const customPaste = "BREAKER\tPANEL\tPOS\nFUEL BOOST PUMP 1\tP6-2\tC11";
    const customRes = parseSmartLotoPaste(customPaste, {
      mode: "task_builder",
      fleets: ["737-800"]
    });
    expect(customRes.matchedFormatName).toBe("CUSTOM CARRIER ORDER");
    expect(customRes.lotoItems).toEqual([
      {
        type: "cb",
        category: "cb",
        location: "P6-2 • C11",
        panel: "P6-2",
        gridRow: "C",
        gridCol: "11",
        gridLoc: "C11",
        description: "FUEL BOOST PUMP 1"
      }
    ]);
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

  it("supports learned custom LOTO formats with SKIP and SWITCH / PIN / TAG (action) columns", async () => {
    const learned = await saveCustomLotoFormat(
      {
        name: "LEARNED SKIP + ACTION CARD",
        layoutMode: "panel_grouped",
        manufacturers: ["BOEING", "AIRBUS"],
        columns: [
          { role: "action", header: "ACTION" },
          { role: "row", header: "ROW" },
          { role: "col", header: "COL" },
          { role: "skip", header: "ZONE" },
          { role: "id", header: "NUMBER" },
          { role: "name", header: "NAME" }
        ]
      },
      { setActiveForLinkedMfrs: true }
    );
    expect(learned).not.toBeNull();

    const raw = [
      "P18-2",
      "CB\tB\t5\tZ100\tC00276\tENGINE 1 THRUST REVERSER",
      "PIN\tA\t1\tZ400\tSPL1676\tT/R DEACTIVATION LOCK PIN",
      "SWITCH\tC\t2\tZ100\tS00412\tHYD SOV ISOLATION SWITCH"
    ].join("\n");

    const parsed = parseSmartLotoPaste(raw, {
      fleet: "737-800",
      formatId: learned!.id
    });

    expect(parsed.lotoItems).toHaveLength(3);
    expect(parsed.lotoItems[0]).toMatchObject({
      type: "cb",
      category: "cb",
      location: "P18-2 • B5",
      componentId: "C00276",
      description: "ENGINE 1 THRUST REVERSER"
    });
    expect(parsed.lotoItems[1]).toMatchObject({
      type: "pin",
      category: "device",
      description: "T/R DEACTIVATION LOCK PIN"
    });
    expect(parsed.lotoItems[2]).toMatchObject({
      type: "switch",
      category: "device",
      description: "HYD SOV ISOLATION SWITCH"
    });
  });
});
