import { beforeEach, describe, expect, it, vi } from "vitest";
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
  parseSignedDecimal,
  tokenizeShopCalc
} from "@features/toolkit/tools/calc-math";
import { lookupDrillOrFraction } from "@features/toolkit/tools/drill-frac";
import {
  parseElectricalValue,
  solveOhmsLaw
} from "@features/toolkit/tools/electrical";
import { computeLeakRate } from "@features/toolkit/tools/leak-rate";
import { computeMixRatioWeights } from "@features/toolkit/tools/mix-ratio";
import { computeTorqueExtension } from "@features/toolkit/tools/torque";
import { convertAviationUnits } from "@features/toolkit/tools/units";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear, idbPut } from "@shared/storage/idb";
import { closeAllModals } from "@shared/ui/toast-modal";

describe("Q11.2 — Extensible TOOL_REGISTRY, Layout/Overflow Store & 9 Self-Explanatory Aviation Tools", () => {
  beforeEach(async () => {
    closeAllModals();
    await idbClear(IDB_STORES.PROFILE_PREFS);
    await initToolLayoutStore();
  });

  it("registers the 13 pruned offline tools, defaults CALC to scratchpad, lazy-loads CUSTOM tab on tap, and mounts each modal cleanly", async () => {
    expect(TOOL_REGISTRY.map((t) => t.id)).toEqual([...BUILT_IN_TOOL_IDS]);
    expect(TOOL_REGISTRY).toHaveLength(13);
    expect(TOOL_REGISTRY.map((t) => t.label)).toEqual([
      "CALC",
      "TORQUE",
      "UNITS",
      "DRILL / FRAC",
      "TAP & CLEAR",
      "LEAK RATE",
      "MIX RATIO",
      "INTERPOLATOR",
      "SPREAD / AVG",
      "OHM'S LAW",
      "STOPWATCH",
      "MAGNIFIER",
      "RULER"
    ]);

    for (const entry of TOOL_REGISTRY) {
      await openToolModal(entry.id);
      const modal = document.querySelector(`[data-modal-id="modal_tool_${entry.id}"]`);
      expect(modal, `${entry.id} modal mounted`).not.toBeNull();
      if (entry.id !== "timer-stopwatch" && entry.id !== "magnifier" && entry.id !== "ruler") {
        expect(modal!.querySelector(".tool-purpose-banner")).toBeNull();
      }
      if (entry.id === "calc") {
        expect(modal!.querySelector("#btn-calc-tab-std")!.classList.contains("active")).toBe(true);
        expect(modal!.querySelector("#calc-custom-pane")!.classList.contains("hidden")).toBe(true);
        expect(modal!.querySelector(".calc-keypad-4")).not.toBeNull();
        expect(modal!.querySelector(".tool-drawer")).toBeNull();
        expect(modal!.querySelector("#btn-cc-new")).toBeNull();

        // Tap CUSTOM -> dynamically mounts + NEW, SCAN QR & empty state
        (modal!.querySelector("#btn-calc-tab-custom") as HTMLButtonElement).click();
        await vi.waitFor(
          () => {
            expect(modal!.querySelector("#btn-cc-new")).not.toBeNull();
          },
          { timeout: 4_000 }
        );
        expect(modal!.querySelector("#btn-cc-scan-qr")).not.toBeNull();
        expect(modal!.querySelector("#cc-empty-state")).not.toBeNull();
      } else if (entry.id === "timer-stopwatch") {
        expect(modal!.querySelector("#tmr-clock-readout")).toBeNull();
        expect(modal!.querySelector("#sw-clock-readout")).not.toBeNull();
      } else if (entry.id === "magnifier") {
        expect(modal!.querySelector("#mag-viewport")).not.toBeNull();
      } else if (entry.id === "ruler") {
        expect(modal!.querySelector("#ruler-canvas")).not.toBeNull();
      } else if (entry.id === "spread-avg" || entry.id === "units" || entry.id === "drill-frac" || entry.id === "tap-clear") {
        expect(modal!.querySelector(".tool-inputs-section")).not.toBeNull();
        expect(modal!.querySelector(".tool-output-card")).not.toBeNull();
        expect(modal!.querySelector(".tool-output-card.is-warning")).toBeNull();
        expect(modal!.querySelector(".tool-drawer")).toBeNull();
      } else {
        // 5 built-in engineering tools with collapsed FORMULA & MATH drawer
        expect(modal!.querySelector(".tool-inputs-section")).not.toBeNull();
        expect(modal!.querySelector(".tool-output-card.is-idle")).not.toBeNull();
        expect(modal!.querySelector(".tool-output-card.is-warning")).toBeNull();
        expect(modal!.querySelector(".tool-drawer-btn")?.getAttribute("aria-expanded")).toBe("false");
        if (entry.id === "mix-ratio") {
          const notice = modal!.querySelector(".tool-notice-banner") as HTMLElement | null;
          expect(notice?.textContent).toContain("BY WEIGHT ONLY");
          expect(notice?.dataset.workTip).toBeUndefined();
        }
      }
      closeAllModals();
    }
  });

  it("defaults blank, enforces mutual exclusivity across BAR | BAG | BOX | HIDE, silently migrates retired tool IDs, and auto-promotes custom-calc -> calc within 3-pin BAR cap", async () => {
    expect(getToolLayout()).toEqual({ barIds: [], bagIds: [], hiddenIds: [] });
    expect(getToolPlacement("torque")).toBe("box");

    await setToolPlacement("torque", "bar");
    await setToolPlacement("units", "bar");
    await setToolPlacement("mix-ratio", "bar");
    await setToolPlacement("leak-rate", "bar");
    await setToolPlacement("electrical", "bag");
    await setToolPlacement("ruler", "hide");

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
      hiddenIds: ["ruler"]
    });

    // Moving a BAR tool to BAG removes it from BAR cleanly
    await setToolPlacement("units", "bag");
    await setToolPlacement("drill-frac", "bar");
    await setToolPlacement("tap-clear", "bar");
    expect(getToolLayout().barIds).toEqual([
      "torque",
      "mix-ratio",
      "leak-rate",
      "drill-frac",
      "tap-clear"
    ]);

    // Mobile Portrait (<= 480px): strictly capped to #1–#3; #4 and #5 overflow ahead of BAG tools
    const portrait = computeToolbarPartition(getToolLayout(), {
      isMobilePortrait: true,
      availableMiddleWidthPx: 220
    });
    expect(portrait.visibleBarIds).toEqual(["torque", "mix-ratio", "leak-rate"]);
    expect(portrait.overflowBarIds).toEqual(["drill-frac", "tap-clear"]);
    expect(portrait.bagModalEntries).toEqual([
      { id: "drill-frac", source: "bar-overflow", barRank: 4 },
      { id: "tap-clear", source: "bar-overflow", barRank: 5 },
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

    // Sanitizer silently filters retired IDs (hardware, sheet-metal, density-alt, custom-calc) & promotes custom-calc -> calc in BAR
    expect(
      sanitizeToolLayout({
        barIds: ["torque", "hardware", "custom-calc", "bogus"],
        bagIds: ["sheet-metal", "units", "calc"],
        hiddenIds: ["density-alt", "ruler", 99]
      })
    ).toEqual({
      barIds: ["torque", "calc"],
      bagIds: ["units"],
      hiddenIds: ["ruler"]
    });

    // Respects 3-pin BAR cap: when 3 surviving tools already occupy BAR, custom-calc does not push BAR past 3
    expect(
      sanitizeToolLayout({
        barIds: ["torque", "units", "drill-frac", "custom-calc"],
        bagIds: ["custom-calc"],
        hiddenIds: []
      })
    ).toEqual({
      barIds: ["torque", "units", "drill-frac"],
      bagIds: [],
      hiddenIds: []
    });

    // Persisted IDB layout with retired IDs & custom-calc migrates silently on initToolLayoutStore
    await idbPut(IDB_STORES.PROFILE_PREFS, {
      key: "tool_layout_v1",
      barIds: ["custom-calc", "hardware", "torque"],
      bagIds: ["density-alt", "sheet-metal"],
      hiddenIds: ["custom-calc"],
      updatedAt: 1
    });
    expect(await initToolLayoutStore()).toEqual({
      barIds: ["calc", "torque"],
      bagIds: [],
      hiddenIds: []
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
    expect(convertAviationUnits("length", 2, "M", "MM").value).toBeCloseTo(2000, 4);
    expect(convertAviationUnits("weight", 100, "KG", "LBS").value).toBeCloseTo(220.4623, 3);
    expect(convertAviationUnits("weight", 16, "OZ", "LBS").value).toBeCloseTo(1, 4);
    expect(convertAviationUnits("weight", 1000, "G", "KG").value).toBeCloseTo(1, 4);
    expect(convertAviationUnits("volume", 5, "US GAL", "QTS").value).toBeCloseTo(20, 4);
    expect(convertAviationUnits("volume", 128, "FL OZ", "US GAL").value).toBeCloseTo(1, 4);
    expect(convertAviationUnits("volume", 500, "ML", "L").value).toBeCloseTo(0.5, 4);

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
      unit: "G"
    });
    expect(targetMode.ok).toBe(true);
    expect(targetMode.partAWeight).toBeCloseTo(50, 4);
    expect(targetMode.partBWeight).toBeCloseTo(5, 4);
    expect(targetMode.actionReadout).toBe("50.0 G PART A + 5.00 G PART B");

    const givenAMode = computeMixRatioWeights({
      mode: "given_part_a",
      ratioA: 100,
      ratioB: 12,
      inputWeight: 50,
      unit: "G"
    });
    expect(givenAMode.ok).toBe(true);
    expect(givenAMode.partBWeight).toBeCloseTo(6, 4);
    expect(givenAMode.totalWeight).toBeCloseTo(56, 4);
    expect(givenAMode.actionReadout).toBe("ADD 6.00 G PART B");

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

  it("6. OHM'S LAW: verifies V/I/R/P equations, leading zeros, smart-punctuation parsing, and sentence-case Greek Δ preservation", () => {
    const ohms = solveOhmsLaw({ v: 28, i: 7 });
    expect(ohms.ok).toBe(true);
    expect(ohms.r).toBeCloseTo(4, 4);
    expect(ohms.p).toBeCloseTo(196, 4);
    expect(solveOhmsLaw({ v: 28, i: 7, r: 4 }).ok).toBe(false);

    const fractionalOhms = solveOhmsLaw({ v: 0.5, i: 0.25 });
    expect(fractionalOhms.ok).toBe(true);
    expect(fractionalOhms.substituted).toContain("0.5 / 0.25");
    expect(parseElectricalValue("“0.25k”")).toEqual({ state: "ok", value: 250 });

    expect(
      toAviationSentenceCase(
        "COMPUTES AVERAGE, MIN, MAX, SPREAD (MAX − MIN) & SIGNED Δ FROM AVG ACROSS 2–12 READINGS."
      )
    ).toContain("signed Δ from avg");
  });

  it("Q34.2 / Q35.1: retires all type='number' and type='search' inputs across all 13 Tool Box modals and normalizes iPadOS Unicode dashes & curly quotes", async () => {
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

    const curlyDrill = lookupDrillOrFraction("3/16”");
    expect(curlyDrill?.exactMatch?.label).toBe('3/16"');
    const curlyIn = lookupDrillOrFraction("1.25”");
    expect(curlyIn?.targetIn).toBeCloseTo(1.25, 4);
  });
});
