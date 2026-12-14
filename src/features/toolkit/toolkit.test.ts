import { beforeEach, describe, expect, it } from "vitest";
import {
  BUILT_IN_TOOL_IDS,
  computeToolbarPartition,
  getToolLayout,
  getToolPlacement,
  initToolLayoutStore,
  moveToolInBarOrder,
  resetToolLayoutToDefaults,
  sanitizeToolLayout,
  setToolPlacement
} from "@entities/toolkit/store";
import { openToolModal, TOOL_REGISTRY } from "@features/toolkit/registry";
import {
  parseStrictToolDecimal,
  toAviationSentenceCase
} from "@features/toolkit/tool-shell";
import {
  parseFractionInchInput,
  parseSignedDecimal,
  tokenizeShopCalc
} from "@features/toolkit/tools/calc-math";
import { computeDensityAltitude } from "@features/toolkit/tools/density-alt";
import { lookupDrillOrFraction } from "@features/toolkit/tools/drill-frac";
import {
  computeParallelResistance,
  computeTwoWayDcWireDrop,
  solveOhmsLaw
} from "@features/toolkit/tools/electrical";
import {
  decodeAnLengthDash,
  getAnBoltSpec,
  parseAnLengthDashInput
} from "@features/toolkit/tools/hardware";
import { computeLeakRate } from "@features/toolkit/tools/leak-rate";
import { computeMixRatioWeights } from "@features/toolkit/tools/mix-ratio";
import {
  computeRivetShopProportions,
  computeSheetMetalBend,
  DEFAULT_AC4313_K_FACTOR
} from "@features/toolkit/tools/sheet-metal";
import { computeTorqueExtension } from "@features/toolkit/tools/torque";
import { convertAviationUnits } from "@features/toolkit/tools/units";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { closeAllModals } from "@shared/ui/toast-modal";

describe("Q11.2 — Extensible TOOL_REGISTRY, Layout/Overflow Store & 9 Self-Explanatory Aviation Tools", () => {
  beforeEach(async () => {
    closeAllModals();
    await idbClear(IDB_STORES.PROFILE_PREFS);
    await initToolLayoutStore();
  });

  it("registers the 17 approved offline tools and mounts each modal cleanly", async () => {
    expect(TOOL_REGISTRY.map((t) => t.id)).toEqual([...BUILT_IN_TOOL_IDS]);
    expect(TOOL_REGISTRY).toHaveLength(17);

    for (const entry of TOOL_REGISTRY) {
      await openToolModal(entry.id);
      const modal = document.querySelector(`[data-modal-id="modal_tool_${entry.id}"]`);
      expect(modal, `${entry.id} modal mounted`).not.toBeNull();
      if (entry.id === "custom-calc") {
        expect(modal!.querySelector("#btn-cc-new")).not.toBeNull();
        expect(modal!.querySelector("#btn-cc-scan-qr")).not.toBeNull();
        expect(modal!.querySelector("#cc-empty-state")).not.toBeNull();
      } else if (entry.id === "calc") {
        expect(modal!.querySelector(".tool-purpose-banner")).not.toBeNull();
        expect(modal!.querySelector(".calc-keypad-4")).not.toBeNull();
        expect(modal!.querySelector(".tool-formula-box")).not.toBeNull();
      } else if (entry.id === "timer-stopwatch") {
        expect(modal!.querySelector(".tool-purpose-banner")).not.toBeNull();
        expect(modal!.querySelector("#tmr-clock-readout")).not.toBeNull();
        expect(modal!.querySelector("#sw-clock-readout")).not.toBeNull();
      } else if (entry.id === "magnifier") {
        expect(modal!.querySelector(".tool-purpose-banner")).not.toBeNull();
        expect(modal!.querySelector("#mag-viewport")).not.toBeNull();
      } else if (entry.id === "ruler") {
        expect(modal!.querySelector(".tool-purpose-banner")).not.toBeNull();
        expect(modal!.querySelector("#ruler-canvas")).not.toBeNull();
      } else {
        expect(modal!.querySelector(".tool-purpose-banner")).not.toBeNull();
        expect(modal!.querySelector(".tool-inputs-section")).not.toBeNull();
        expect(modal!.querySelector(".tool-output-card")).not.toBeNull();
        expect(modal!.querySelector(".tool-formula-box")).not.toBeNull();
      }
      closeAllModals();
    }
  });

  it("defaults blank, enforces mutual exclusivity across BAR | BAG | BOX | HIDE, reorders BAR rank, and overflows #4+ into TOOL BAG on narrow viewports", async () => {
    expect(getToolLayout()).toEqual({ barIds: [], bagIds: [], hiddenIds: [] });
    expect(getToolPlacement("torque")).toBe("box");

    await setToolPlacement("torque", "bar");
    await setToolPlacement("units", "bar");
    await setToolPlacement("mix-ratio", "bar");
    await setToolPlacement("leak-rate", "bar");
    await setToolPlacement("electrical", "bag");
    await setToolPlacement("density-alt", "hide");

    // Reorder mix-ratio (#3) -> (#2)
    await moveToolInBarOrder("mix-ratio", -1);
    expect(getToolLayout().barIds).toEqual([
      "torque",
      "mix-ratio",
      "units",
      "leak-rate"
    ]);

    // Persist & reload from IndexedDB
    await initToolLayoutStore();
    expect(getToolLayout()).toEqual({
      barIds: ["torque", "mix-ratio", "units", "leak-rate"],
      bagIds: ["electrical"],
      hiddenIds: ["density-alt"]
    });

    // Moving a BAR tool to BAG removes it from BAR cleanly
    await setToolPlacement("units", "bag");
    await setToolPlacement("drill-frac", "bar");
    await setToolPlacement("hardware", "bar");
    expect(getToolLayout().barIds).toEqual([
      "torque",
      "mix-ratio",
      "leak-rate",
      "drill-frac",
      "hardware"
    ]);

    // Mobile Portrait (<= 480px): strictly capped to #1–#3; #4 and #5 overflow ahead of BAG tools
    const portrait = computeToolbarPartition(getToolLayout(), {
      isMobilePortrait: true,
      availableMiddleWidthPx: 220
    });
    expect(portrait.visibleBarIds).toEqual(["torque", "mix-ratio", "leak-rate"]);
    expect(portrait.overflowBarIds).toEqual(["drill-frac", "hardware"]);
    expect(portrait.bagModalEntries).toEqual([
      { id: "drill-frac", source: "bar-overflow", barRank: 4 },
      { id: "hardware", source: "bar-overflow", barRank: 5 },
      { id: "electrical", source: "bag" },
      { id: "units", source: "bag" }
    ]);

    // Wide Display iPad (600px middle width): fits all 5 BAR tools with zero overflow
    const ipad = computeToolbarPartition(getToolLayout(), {
      isMobilePortrait: false,
      availableMiddleWidthPx: 600
    });
    expect(ipad.visibleBarIds).toHaveLength(5);
    expect(ipad.overflowBarIds).toEqual([]);
    expect(ipad.bagModalEntries.map((e) => e.id)).toEqual(["electrical", "units"]);

    // Sanitizer strips unknown/duplicate IDs
    expect(
      sanitizeToolLayout({
        barIds: ["torque", "bogus", "torque"],
        bagIds: ["torque", "units"],
        hiddenIds: ["units", "hardware", 99]
      })
    ).toEqual({
      barIds: ["torque"],
      bagIds: ["units"],
      hiddenIds: ["hardware"]
    });

    await resetToolLayoutToDefaults();
    expect(getToolLayout()).toEqual({ barIds: [], bagIds: [], hiddenIds: [] });
  });

  it("1. TORQUE: computes AC 43.13-1B forward Tw, reverse Ta, 90° invariant, and blocks unsafe L <= E at 180°", () => {
    const straight = computeTorqueExtension({
      mode: "set_wrench",
      torqueValue: 120,
      torqueUnit: "IN-LBS",
      wrenchLengthL: 10,
      extensionLengthE: 2,
      lengthUnit: "IN",
      angleDeg: 0
    });
    expect(straight.ok).toBe(true);
    expect(straight.outputTorque).toBeCloseTo(100, 3);

    const deg90 = computeTorqueExtension({
      mode: "set_wrench",
      torqueValue: 85,
      torqueUnit: "FT-LBS",
      wrenchLengthL: 12,
      extensionLengthE: 3,
      lengthUnit: "IN",
      angleDeg: 90
    });
    expect(deg90.ok).toBe(true);
    expect(deg90.outputTorque).toBeCloseTo(85, 5);

    const reverseCheck = computeTorqueExtension({
      mode: "check_applied",
      torqueValue: 100,
      torqueUnit: "IN-LBS",
      wrenchLengthL: 10,
      extensionLengthE: 2,
      lengthUnit: "IN",
      angleDeg: 0
    });
    expect(reverseCheck.ok).toBe(true);
    expect(reverseCheck.outputTorque).toBeCloseTo(120, 3);

    // Explicit 180° L <= E safety guard (divide-by-zero & negative lever blocked)
    const unsafeEqual = computeTorqueExtension({
      mode: "set_wrench",
      torqueValue: 100,
      torqueUnit: "IN-LBS",
      wrenchLengthL: 6,
      extensionLengthE: 6,
      lengthUnit: "IN",
      angleDeg: 180
    });
    expect(unsafeEqual.ok).toBe(false);
    expect(unsafeEqual.error).toContain("L MUST EXCEED EXTENSION E");

    const unsafeShorter = computeTorqueExtension({
      mode: "set_wrench",
      torqueValue: 100,
      torqueUnit: "IN-LBS",
      wrenchLengthL: 5,
      extensionLengthE: 7,
      lengthUnit: "IN",
      angleDeg: 180
    });
    expect(unsafeShorter.ok).toBe(false);
  });

  it("2. UNITS & 3. DRILL / FRAC: converts all 6 aviation unit categories and resolves #/Letter/Fraction/MM drill sizes", () => {
    expect(convertAviationUnits("torque", 10, "FT-LBS", "IN-LBS").value).toBeCloseTo(120, 4);
    expect(convertAviationUnits("pressure", 1, "BAR", "PSI").value).toBeCloseTo(14.5038, 3);
    expect(convertAviationUnits("temp", 212, "°F", "°C").value).toBeCloseTo(100, 4);
    expect(convertAviationUnits("temp", -40, "°C", "°F").value).toBeCloseTo(-40, 4);
    expect(convertAviationUnits("length", 1, "IN", "MM").value).toBeCloseTo(25.4, 4);
    expect(convertAviationUnits("weight", 100, "KG", "LBS").value).toBeCloseTo(220.4623, 3);
    expect(convertAviationUnits("volume", 5, "US GAL", "QTS").value).toBeCloseTo(20, 4);

    const d30 = lookupDrillOrFraction("#30");
    expect(d30?.exactMatch?.label).toBe("#30");
    expect(d30?.targetIn).toBeCloseTo(0.1285, 4);

    const letterF = lookupDrillOrFraction("F");
    expect(letterF?.exactMatch?.label).toBe("LETTER F");
    expect(letterF?.targetIn).toBeCloseTo(0.257, 4);

    const frac = lookupDrillOrFraction("3/16");
    expect(frac?.exactMatch?.label).toBe("3/16\"");
    expect(frac?.targetIn).toBeCloseTo(0.1875, 4);

    const mmQuery = lookupDrillOrFraction("3.2MM");
    expect(mmQuery?.nearestDrill.label).toBe("#30");
  });

  it("4. MIX RATIO & 5. LEAK RATE: computes both sealant weight modes and guards 00:00 / pressure rise on leak checks", () => {
    const targetMode = computeMixRatioWeights({
      mode: "target_total",
      ratioA: 100,
      ratioB: 10,
      inputWeight: 55,
      unit: "g"
    });
    expect(targetMode.ok).toBe(true);
    expect(targetMode.partAWeight).toBeCloseTo(50, 4);
    expect(targetMode.partBWeight).toBeCloseTo(5, 4);
    expect(targetMode.actionReadout).toBe("WEIGH 50.0g PART A + 5.00g PART B");

    const givenAMode = computeMixRatioWeights({
      mode: "given_part_a",
      ratioA: 100,
      ratioB: 12,
      inputWeight: 50,
      unit: "g"
    });
    expect(givenAMode.ok).toBe(true);
    expect(givenAMode.partBWeight).toBeCloseTo(6, 4);
    expect(givenAMode.totalWeight).toBeCloseTo(56, 4);

    const leak = computeLeakRate({
      startPsi: 45,
      endPsi: 42,
      minutes: 2,
      seconds: 30
    });
    expect(leak.ok).toBe(true);
    expect(leak.isPressureRise).toBe(false);
    expect(leak.deltaPsi).toBeCloseTo(3, 4);
    expect(leak.psiPerMin).toBeCloseTo(1.2, 4);
    expect(leak.psiPerHr).toBeCloseTo(72, 4);

    expect(
      computeLeakRate({ startPsi: 45, endPsi: 42, minutes: 0, seconds: 0 }).ok
    ).toBe(false);

    const rise = computeLeakRate({
      startPsi: 40,
      endPsi: 41.5,
      minutes: 3,
      seconds: 0
    });
    expect(rise.ok).toBe(true);
    expect(rise.isPressureRise).toBe(true);
    expect(rise.deltaPsi).toBeCloseTo(-1.5, 4);
  });

  it("6. ELECTRICAL, 7. HARDWARE, 8. SHEET METAL & 9. DENSITY ALT: verifies all equations and edge guards", () => {
    // Electrical
    const ohms = solveOhmsLaw({ v: 28, i: 7 });
    expect(ohms.ok).toBe(true);
    expect(ohms.r).toBeCloseTo(4, 4);
    expect(ohms.p).toBeCloseTo(196, 4);
    expect(solveOhmsLaw({ v: 28, i: 7, r: 4 }).ok).toBe(false);

    const par = computeParallelResistance([100, 100, 50]);
    expect(par.ok).toBe(true);
    expect(par.equivalentOhms).toBeCloseTo(25, 4);

    const drop = computeTwoWayDcWireDrop({
      systemVolts: 28,
      oneWayFeet: 25,
      currentAmps: 5,
      awg: "20"
    });
    expect(drop.ok).toBe(true);
    expect(drop.voltageDrop).toBeCloseTo((2 * 25 * 10.371 * 5) / 1022, 4);

    // Hardware
    expect(getAnBoltSpec(4)?.hexWrenchFraction).toBe("7/16\"");
    expect(decodeAnLengthDash(12).decimalIn).toBeCloseTo(1.25, 4);
    expect(decodeAnLengthDash(8).valid).toBe(false);

    // Sheet Metal
    const bend = computeSheetMetalBend({
      angleDeg: 90,
      radiusIn: 0.125,
      thicknessIn: 0.04,
      kFactor: DEFAULT_AC4313_K_FACTOR,
      leg1In: 2,
      leg2In: 1.5
    });
    expect(bend.ok).toBe(true);
    expect(bend.setbackIn).toBeCloseTo(0.165, 4);
    expect(bend.bendAllowanceIn).toBeCloseTo(
      (Math.PI / 2) * (0.125 + 0.446 * 0.04),
      5
    );
    expect(bend.flatLengthIn).toBeCloseTo(
      3.5 - 2 * bend.setbackIn + bend.bendAllowanceIn,
      5
    );
    expect(bend.bendTangentLine1In).toBeCloseTo(2 - bend.setbackIn, 5);
    expect(bend.bendTangentLine2In).toBeCloseTo(1.5 - bend.setbackIn, 5);

    const singleLegBend = computeSheetMetalBend({
      angleDeg: 90,
      radiusIn: 0.125,
      thicknessIn: 0.04,
      kFactor: DEFAULT_AC4313_K_FACTOR,
      leg1In: 2
    });
    expect(singleLegBend.bendTangentLine1In).toBeCloseTo(2 - singleLegBend.setbackIn, 5);
    expect(singleLegBend.bendTangentLine2In).toBeNull();
    expect(singleLegBend.flatLengthIn).toBeNull();

    // Q29.4: uppercase Greek Δ preserved in tool sentence-case banner & CLR label in FRAC MATH
    expect(
      toAviationSentenceCase(
        "COMPUTES AVERAGE, MIN, MAX, SPREAD (MAX − MIN) & SIGNED Δ FROM AVG ACROSS 2–12 READINGS."
      )
    ).toContain("signed Δ from avg");

    const rivet = computeRivetShopProportions(0.125, 0.08);
    expect(rivet.shopHeadDiaIn).toBeCloseTo(0.1875, 5);
    expect(rivet.shopHeadHeightIn).toBeCloseTo(0.0625, 5);
    expect(rivet.minEdgeDistIn).toBeCloseTo(0.25, 5);

    // Density Altitude
    const da = computeDensityAltitude({
      fieldElevationFt: 5000,
      altimeter: 29.42,
      altimeterUnit: "INHG",
      oat: 30,
      oatUnit: "C"
    });
    expect(da.ok).toBe(true);
    expect(da.pressureAltitudeFt).toBeCloseTo(5500, 2);
    expect(da.isaTempC).toBeCloseTo(15 - 1.98 * 5.5, 3);
    expect(da.densityAltitudeFt).toBeCloseTo(
      5500 + 118.8 * (30 - da.isaTempC),
      1
    );
  });

  it("Q34.2: retires all type='number' and type='search' inputs across all 17 Tool Box modals and normalizes iPadOS Unicode dashes & curly quotes", async () => {
    for (const entry of TOOL_REGISTRY) {
      await openToolModal(entry.id);
      const modal = document.querySelector(`[data-modal-id="modal_tool_${entry.id}"]`)!;
      expect(modal.querySelectorAll('input[type="number"], input[type="search"]')).toHaveLength(0);
      closeAllModals();
    }

    // Unicode en-dash (\u2013), em-dash (\u2014), minus (\u2212), and curly quotes (\u201c\u201d\u2033)
    expect(parseStrictToolDecimal("–12.5")).toBeCloseTo(-12.5, 4);
    expect(parseStrictToolDecimal("“—0.25”")).toBeCloseTo(-0.25, 4);
    expect(Number.isNaN(parseStrictToolDecimal("100abc"))).toBe(true);

    expect(parseSignedDecimal("“–10.5”")).toBeCloseTo(-10.5, 4);
    const tokRes = tokenizeShopCalc("10 – 4 + −2");
    expect(tokRes.ok).toBe(true);
    if (tokRes.ok) {
      expect(tokRes.tokens).toHaveLength(5);
    }

    const curlyFrac = parseFractionInchInput("1 3/16”");
    expect(curlyFrac.ok ? curlyFrac.value.num / curlyFrac.value.den : NaN).toBeCloseTo(1.1875, 4);

    const curlyDrill = lookupDrillOrFraction("3/16”");
    expect(curlyDrill?.exactMatch?.label).toBe('3/16"');
    const curlyIn = lookupDrillOrFraction("1.25”");
    expect(curlyIn?.targetIn).toBeCloseTo(1.25, 4);

    expect(parseAnLengthDashInput("–12")).toBe(12);
    expect(parseAnLengthDashInput("“—10”")).toBe(10);
    expect(Number.isNaN(parseAnLengthDashInput("AN4—10A"))).toBe(true);
  });
});
