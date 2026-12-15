import { beforeEach, describe, expect, it } from "vitest";
import type { AircraftLotoItem } from "@entities/aircraft/model";
import { resolveStructuredCbFields } from "@entities/loto-config/oem-formats";
import {
  initLotoConfigStore,
  setCbDisplayFormat
} from "@entities/loto-config/store";
import { extractSmartLotoFromSpeech } from "@features/voice-dictation/dictionary";
import {
  buildCbGridTemplate,
  renderTaskCardCbSection
} from "@pages/aircraft/loto-cb-table";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

function makeCbItem(location: string, description: string): AircraftLotoItem {
  const coords = resolveStructuredCbFields({ location });
  return {
    id: `cb_${location.replace(/\W+/g, "_")}`,
    type: "cb",
    location: coords.canonicalLocation,
    description,
    ...(coords.panel ? { panel: coords.panel } : {}),
    ...(coords.gridRow ? { gridRow: coords.gridRow } : {}),
    ...(coords.gridCol ? { gridCol: coords.gridCol } : {}),
    ...(coords.gridLoc ? { gridLoc: coords.gridLoc } : {}),
    custom: {},
    done: false,
    pulledBy: "SMITH J.",
    verifiedBy: "",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  };
}

describe("Q9.5 All-OEM C/B Coordinate Parser & Task-Card Table Rendering", () => {
  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initLotoConfigStore();
  });

  it("splits CRJ/Bombardier, Boeing/MD, Airbus, Embraer, and ATR/Dash 8 C/B coordinates without false-splitting panel names", () => {
    // CRJ / Bombardier 3-part sub-panel/row/col & standard grids
    expect(resolveStructuredCbFields({ location: "CBP-2 5E5" })).toEqual({
      panel: "CBP-2",
      gridRow: "",
      gridCol: "",
      gridLoc: "5E5",
      canonicalLocation: "CBP-2 • 5E5"
    });
    expect(resolveStructuredCbFields({ location: "CBP-1 3A2" })).toEqual({
      panel: "CBP-1",
      gridRow: "",
      gridCol: "",
      gridLoc: "3A2",
      canonicalLocation: "CBP-1 • 3A2"
    });
    expect(resolveStructuredCbFields({ location: "CBP1 5E5" })).toEqual({
      panel: "CBP1",
      gridRow: "",
      gridCol: "",
      gridLoc: "5E5",
      canonicalLocation: "CBP1 • 5E5"
    });
    expect(resolveStructuredCbFields({ location: "CBP-3 A4" })).toEqual({
      panel: "CBP-3",
      gridRow: "A",
      gridCol: "4",
      gridLoc: "A4",
      canonicalLocation: "CBP-3 • A4"
    });
    expect(resolveStructuredCbFields({ location: "CBP-2/5E5" })).toEqual({
      panel: "CBP-2",
      gridRow: "",
      gridCol: "",
      gridLoc: "5E5",
      canonicalLocation: "CBP-2 • 5E5"
    });

    // Boeing / MD letter-first and numeric-first 2-part grids
    expect(resolveStructuredCbFields({ location: "P18-2 B5" })).toEqual({
      panel: "P18-2",
      gridRow: "B",
      gridCol: "5",
      gridLoc: "B5",
      canonicalLocation: "P18-2 • B5"
    });
    expect(resolveStructuredCbFields({ location: "P6-1 5B" })).toEqual({
      panel: "P6-1",
      gridRow: "5",
      gridCol: "B",
      gridLoc: "5B",
      canonicalLocation: "P6-1 • 5B"
    });

    // Airbus VU panels (including non-coordinate OVHD 49VU guard)
    expect(resolveStructuredCbFields({ location: "49VU D07" })).toEqual({
      panel: "49VU",
      gridRow: "D",
      gridCol: "07",
      gridLoc: "D07",
      canonicalLocation: "49VU • D07"
    });
    expect(resolveStructuredCbFields({ location: "121VU A03" })).toEqual({
      panel: "121VU",
      gridRow: "A",
      gridCol: "03",
      gridLoc: "A03",
      canonicalLocation: "121VU • A03"
    });
    expect(resolveStructuredCbFields({ location: "OVHD 49VU" })).toEqual({
      panel: "OVHD 49VU",
      gridRow: "",
      gridCol: "",
      gridLoc: "",
      canonicalLocation: "OVHD 49VU"
    });

    // Embraer ECB/SSPC & bus non-coordinate guard
    expect(resolveStructuredCbFields({ location: "SPDA1 ECB-12" })).toEqual({
      panel: "SPDA1",
      gridRow: "",
      gridCol: "",
      gridLoc: "ECB-12",
      canonicalLocation: "SPDA1 • ECB-12"
    });
    expect(resolveStructuredCbFields({ location: "DC BUS 1" })).toEqual({
      panel: "DC BUS 1",
      gridRow: "",
      gridCol: "",
      gridLoc: "",
      canonicalLocation: "DC BUS 1"
    });

    // ATR / De Havilland Dash 8
    expect(resolveStructuredCbFields({ location: "CBP-2 3B5" })).toEqual({
      panel: "CBP-2",
      gridRow: "",
      gridCol: "",
      gridLoc: "3B5",
      canonicalLocation: "CBP-2 • 3B5"
    });
    expect(resolveStructuredCbFields({ location: "23VU C2" })).toEqual({
      panel: "23VU",
      gridRow: "C",
      gridCol: "2",
      gridLoc: "C2",
      canonicalLocation: "23VU • C2"
    });
  });

  it("renders CRJ CBP-2 5E5 into CBP-2 panel header + 5E5 GRID cell (OEM) and CBP-2 • 5E5 LOCATION cell (GENERIC)", async () => {
    const crjCb = makeCbItem("CBP-2 5E5", "L FUEL BOOST PUMP");

    const oemDom = renderTaskCardCbSection(
      { id: "ac_crj", fleet: "CRJ-700" },
      [crjCb]
    );
    expect(oemDom.querySelector(".cb-panel-title")?.textContent).toBe("CBP-2");
    const oemCells = Array.from(oemDom.querySelectorAll(".cb-cell")).map((c) =>
      c.textContent?.trim()
    );
    expect(oemCells).toEqual(["5E5", "L FUEL BOOST PUMP"]);
    expect(oemCells).not.toContain("—");

    await setCbDisplayFormat("generic");
    const genDom = renderTaskCardCbSection(
      { id: "ac_crj", fleet: "CRJ-700" },
      [crjCb]
    );
    const genCells = Array.from(genDom.querySelectorAll(".cb-cell")).map((c) =>
      c.textContent?.trim()
    );
    expect(genCells).toEqual(["CBP-2 • 5E5", "L FUEL BOOST PUMP"]);
  });

  it("hands off Q12.3 dash-less Boeing, Airbus, and CRJ spoken breakers cleanly into OEM C/B table DOM", () => {
    const boeingSpeech = extractSmartLotoFromSpeech(
      "P18 2 bravo 5 weather radar",
      { fleet: "737-800" }
    );
    const boeingDom = renderTaskCardCbSection(
      { id: "ac_b738", fleet: "737-800" },
      [makeCbItem(boeingSpeech.location, boeingSpeech.description)]
    );
    expect(boeingDom.querySelector(".cb-panel-title")?.textContent).toBe("P18-2");
    expect(
      Array.from(boeingDom.querySelectorAll(".cb-cell")).map((c) => c.textContent?.trim())
    ).toEqual(["B", "5", "WEATHER RADAR"]);

    const airbusSpeech = extractSmartLotoFromSpeech(
      "121 view alpha oh 3 flap sys 1",
      { fleet: "A321" }
    );
    const airbusDom = renderTaskCardCbSection(
      { id: "ac_a321", fleet: "A321" },
      [makeCbItem(airbusSpeech.location, airbusSpeech.description)]
    );
    expect(
      Array.from(airbusDom.querySelectorAll(".cb-cell")).map((c) => c.textContent?.trim())
    ).toEqual(["121VU", "FLAP SYS 1", "A03"]);

    const crjSpeech = extractSmartLotoFromSpeech(
      "CBP 2 5 echo 5 left fuel boost pump",
      { fleet: "CRJ-700" }
    );
    const crjDom = renderTaskCardCbSection(
      { id: "ac_crj7", fleet: "CRJ-700" },
      [makeCbItem(crjSpeech.location, crjSpeech.description)]
    );
    expect(crjDom.querySelector(".cb-panel-title")?.textContent).toBe("CBP-2");
    expect(
      Array.from(crjDom.querySelectorAll(".cb-cell")).map((c) => c.textContent?.trim())
    ).toEqual(["5E5", "LEFT FUEL BOOST PUMP"]);

    // Q34.2: iPadOS smart en-dash, em-dash, minus, and curly quotes parse cleanly in OEM C/B coordinates
    const smartBoeing = resolveStructuredCbFields({
      location: "P18\u20132 B5",
      manufacturerId: "BOEING"
    });
    expect(smartBoeing).toMatchObject({
      panel: "P18-2",
      gridRow: "B",
      gridCol: "5",
      canonicalLocation: "P18-2 • B5"
    });

    const smartCrj = resolveStructuredCbFields({
      location: "CBP\u20142 5E5",
      manufacturerId: "CRJ"
    });
    expect(smartCrj).toMatchObject({
      panel: "CBP-2",
      gridLoc: "5E5",
      canonicalLocation: "CBP-2 • 5E5"
    });

    const smartEmb = resolveStructuredCbFields({
      location: "\u201cSPDA1 ECB\u221212\u201d",
      manufacturerId: "EMBRAER"
    });
    expect(smartEmb).toMatchObject({
      panel: "SPDA1",
      gridLoc: "ECB-12",
      canonicalLocation: "SPDA1 • ECB-12"
    });
  });

  it("Q38.2: locks ROW | COL | NAME onto one shared fixed-track --cb-grid-cols CSS Grid inside bounded C/B cards across B 6 and A 16", () => {
    expect(
      buildCbGridTemplate([
        { role: "row", header: "ROW" },
        { role: "col", header: "COL" },
        { role: "name", header: "NAME" }
      ])
    ).toBe("2.65rem 2.85rem minmax(0, 1fr)");

    const cbB6 = makeCbItem("P18-2 B6", "WEATHER RADAR");
    const cbA16 = {
      ...makeCbItem("P18-2 A16", "STBY HYDRAULIC PUMP"),
      done: true
    };
    const dom = renderTaskCardCbSection(
      { id: "ac_b738_q38", fleet: "737-800" },
      [cbB6, cbA16]
    );
    const panelGroup = dom.querySelector<HTMLElement>(".cb-panel-group");
    expect(panelGroup).not.toBeNull();
    expect(panelGroup!.style.getPropertyValue("--cb-grid-cols")).toBe(
      "2.65rem 2.85rem minmax(0, 1fr)"
    );

    const cards = Array.from(dom.querySelectorAll(".loto-card.cb-row-btn"));
    expect(cards).toHaveLength(2);
    expect(dom.querySelectorAll(".loto-del-x")).toHaveLength(2);
    expect(
      Array.from(cards[0]!.querySelectorAll(".cb-cell")).map((c) =>
        c.textContent?.trim()
      )
    ).toEqual(["B", "6", "WEATHER RADAR"]);
    expect(
      Array.from(cards[1]!.querySelectorAll(".cb-cell")).map((c) =>
        c.textContent?.trim()
      )
    ).toEqual(["A", "16", "STBY HYDRAULIC PUMP"]);
    expect(dom.querySelector(".cb-row-meta")?.textContent).toMatch(
      /^\d{2}:\d{2}Z$/
    );
  });
});
