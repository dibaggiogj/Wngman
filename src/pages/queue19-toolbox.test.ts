import { unzipSync, strFromU8 } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initToolLayoutStore } from "@entities/toolkit/store";
import {
  buildUnifiedFullBackupZipBytes,
  buildWorkspaceBackupPayload
} from "@features/backup-io/backup-io";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import { openToolModal } from "@features/toolkit/registry";
import { evaluateShopCalcExpression, formatLeadingZero } from "@features/toolkit/tools/calc-math";
import { computeLinearInterpolation } from "@features/toolkit/tools/interpolator";
import { splitHardwareAndDigitalZoom } from "@features/toolkit/tools/magnifier";
import { computeRulerTickGeometry } from "@features/toolkit/tools/ruler";
import {
  clearRulerCalibration,
  computePxPerMmFromCardCssPx,
  hasDisplayMetricsDrifted,
  ISO_ID1_LONG_MM,
  readRulerCalibration,
  RULER_CAL_STORAGE_KEY,
  saveRulerCalibration
} from "@features/toolkit/tools/ruler-calibration";
import { computeSpreadStats } from "@features/toolkit/tools/spread-avg";
import { calculateTapAndClearance, THREAD_CATALOG } from "@features/toolkit/tools/tap-clear-data";
import {
  computeUtcElapsedMs,
  formatStopwatchHhMmSsTenths,
  formatStopwatchSplitsClipboard
} from "@features/toolkit/tools/timer-stopwatch-math";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { idbClear } from "@shared/storage/idb";
import { closeAllModals } from "@shared/ui/toast-modal";

describe("Build Queue #19 — 7 Lazy-Loaded Offline Ramp & Everyday iPad Utilities", () => {
  beforeEach(async () => {
    closeAllModals();
    clearRulerCalibration();
    await idbClear(IDB_STORES.PROFILE_PREFS);
    await initToolLayoutStore();
  });

  afterEach(() => {
    closeAllModals();
    vi.restoreAllMocks();
  });

  it("Q19.1 / Q35.1 CALC | CUSTOM: evaluates shop expressions + % rules with leading zeros, guards divide-by-zero, and lazy-loads CUSTOM tab", async () => {
    expect(formatLeadingZero(0.25)).toBe("0.25");
    expect(formatLeadingZero(-0.25)).toBe("-0.25");
    expect(formatLeadingZero(-0)).toBe("0");

    const qtr = evaluateShopCalcExpression("1 \u00f7 4");
    expect(qtr.ok).toBe(true);
    if (qtr.ok) expect(qtr.formatted).toBe("0.25");

    const order = evaluateShopCalcExpression("2 + 3 \u00d7 4");
    expect(order.ok && order.formatted).toBe("14");

    const addPct = evaluateShopCalcExpression("100 + 10%");
    expect(addPct.ok).toBe(true);
    if (addPct.ok) {
      expect(addPct.value).toBeCloseTo(110, 8);
      expect(addPct.expandedFormula).toContain("(100 \u00d7 10 / 100)");
    }

    const subPct = evaluateShopCalcExpression("200 \u2212 15%");
    expect(subPct.ok && subPct.value).toBeCloseTo(170, 8);

    const mulPct = evaluateShopCalcExpression("80 \u00d7 25%");
    expect(mulPct.ok && mulPct.value).toBeCloseTo(20, 8);

    const standalonePct = evaluateShopCalcExpression("25%");
    expect(standalonePct.ok && standalonePct.formatted).toBe("0.25");

    const divZero = evaluateShopCalcExpression("12 \u00f7 0");
    expect(divZero).toEqual({ ok: false, error: "DIVISION BY ZERO" });

    // Mount CALC modal, verify leading zero on "." key, history tape reuse, and lazy CUSTOM tab
    await openToolModal("calc");
    const modal = document.querySelector('[data-modal-id="modal_tool_calc"]')!;
    (modal.querySelector('[data-calc-key="."]') as HTMLButtonElement).click();
    (modal.querySelector('[data-calc-key="2"]') as HTMLButtonElement).click();
    (modal.querySelector('[data-calc-key="5"]') as HTMLButtonElement).click();
    expect(modal.querySelector("#calc-primary-readout")!.textContent).toBe("0.25");

    (modal.querySelector('[data-calc-key="+"]') as HTMLButtonElement).click();
    (modal.querySelector('[data-calc-key="0"]') as HTMLButtonElement).click();
    (modal.querySelector('[data-calc-key="."]') as HTMLButtonElement).click();
    (modal.querySelector('[data-calc-key="5"]') as HTMLButtonElement).click();
    (modal.querySelector('[data-calc-key="="]') as HTMLButtonElement).click();
    expect(modal.querySelector("#calc-primary-readout")!.textContent).toBe("0.75");

    const tapeRow = modal.querySelector('[data-tape-index="0"]') as HTMLButtonElement;
    expect(tapeRow).not.toBeNull();
    (modal.querySelector('[data-calc-key="C"]') as HTMLButtonElement).click();
    tapeRow.click();
    expect(modal.querySelector("#calc-primary-readout")!.textContent).toBe("0.75");

    expect(modal.querySelector("#btn-calc-tab-frac")).toBeNull();
    (modal.querySelector("#btn-calc-tab-custom") as HTMLButtonElement).click();
    await vi.waitFor(
      () => {
        expect(modal.querySelector("#btn-cc-new")).not.toBeNull();
      },
      { timeout: 4_000 }
    );
    expect(modal.querySelector("#btn-cc-scan-qr")).not.toBeNull();
  });

  it("Q19.1 INTERPOLATOR: computes X->Y, Y->X swap, extrapolation flag, equal-endpoint guard, and 25%/50%/75%/custom span table", async () => {
    const mid = computeLinearInterpolation({
      x1: 4,
      y1: 0,
      x2: 20,
      y2: 100,
      lookup: 12,
      direction: "x_to_y",
      customPcts: [10]
    });
    expect(mid.ok).toBe(true);
    if (mid.ok) {
      expect(mid.outputValue).toBeCloseTo(50, 6);
      expect(mid.extrapolating).toBe(false);
      expect(mid.spanTable.map((r) => r.pct)).toEqual([10, 25, 50, 75]);
      expect(mid.spanTable.find((r) => r.pct === 25)?.x).toBeCloseTo(8, 6);
      expect(mid.spanTable.find((r) => r.pct === 75)?.x).toBeCloseTo(16, 6);
    }

    const extrap = computeLinearInterpolation({
      x1: 4,
      y1: 0,
      x2: 20,
      y2: 100,
      lookup: 22,
      direction: "x_to_y"
    });
    expect(extrap.ok && extrap.extrapolating).toBe(true);

    const inv = computeLinearInterpolation({
      x1: 4,
      y1: 0,
      x2: 20,
      y2: 100,
      lookup: 25,
      direction: "y_to_x"
    });
    expect(inv.ok && inv.outputValue).toBeCloseTo(8, 6);

    expect(
      computeLinearInterpolation({ x1: 5, y1: 0, x2: 5, y2: 10, lookup: 5, direction: "x_to_y" }).ok
    ).toBe(false);
    expect(
      computeLinearInterpolation({ x1: 0, y1: 10, x2: 5, y2: 10, lookup: 10, direction: "y_to_x" })
        .ok
    ).toBe(false);

    await openToolModal("interpolator");
    const modal = document.querySelector('[data-modal-id="modal_tool_interpolator"]')!;
    const x1Inp = modal.querySelector("#inp-interp-x1") as HTMLInputElement;
    expect(x1Inp.inputMode).toBe("text");
    expect(x1Inp.value).toBe("");
    expect(modal.querySelector(".tool-output-card.is-idle")).not.toBeNull();
    expect(modal.querySelector(".tool-output-primary")!.textContent).toBe("---");

    for (const [sel, val] of [
      ["#inp-interp-x1", "4"],
      ["#inp-interp-y1", "0"],
      ["#inp-interp-x2", "20"],
      ["#inp-interp-y2", "100"],
      ["#inp-interp-lookup", "12"]
    ] as const) {
      const inp = modal.querySelector(sel) as HTMLInputElement;
      inp.value = val;
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    }
    expect(modal.querySelector(".tool-output-primary")!.textContent).toContain("Y = 50");
    expect(modal.querySelector(".tool-output-primary")!.textContent).toContain("50% SPAN");
    expect(modal.querySelector("#interp-svg-plot circle")).not.toBeNull();
  });

  it("Q19.2 SPREAD / AVG, TAP & CLEAR & TIMER / STOPWATCH: verifies stats, ASME B1.1 / ISO 68-1 engagement math, and Dark Cockpit timer disclosure", async () => {
    const stats = computeSpreadStats([10.2, 10.05, 10.35]);
    expect(stats.ok).toBe(true);
    if (stats.ok) {
      expect(stats.average).toBeCloseTo(10.2, 6);
      expect(stats.min).toBeCloseTo(10.05, 6);
      expect(stats.max).toBeCloseTo(10.35, 6);
      expect(stats.spread).toBeCloseTo(0.3, 6);
      expect(stats.deltas[1]).toBeCloseTo(-0.15, 6);
      expect(stats.deltas[2]).toBeCloseTo(0.15, 6);
    }
    expect(computeSpreadStats([1]).ok).toBe(false);

    // Guardrail #4 exact ASME B1.1 & ISO 68-1 tap-drill benchmarks
    const qtr20 = calculateTapAndClearance("1/4-20", false)!;
    expect(qtr20.recommendedDrill.label).toBe("#7");
    expect(qtr20.recommendedDrill.decimalIn).toBeCloseTo(0.201, 4);
    expect(qtr20.actualEngagementPct).toBeCloseTo(75.4, 1);
    expect(qtr20.closeFit.label).toBe("LETTER F");
    expect(qtr20.freeFit.label).toBe("LETTER H");

    const qtr20Tough = calculateTapAndClearance("1/4-20", true)!;
    expect(qtr20Tough.recommendedDrill.decimalIn).toBeGreaterThan(qtr20.recommendedDrill.decimalIn);
    expect(qtr20Tough.actualEngagementPct).toBeGreaterThanOrEqual(55);
    expect(qtr20Tough.actualEngagementPct).toBeLessThanOrEqual(65);

    const m6 = calculateTapAndClearance("M6x1.0", false)!;
    expect(m6.recommendedDrill.label).toBe("5.0 MM");
    expect(m6.recommendedDrill.mm).toBeCloseTo(5.0, 2);
    expect(m6.actualEngagementPct).toBeCloseTo(77.0, 1);

    const m6Tough = calculateTapAndClearance("M6x1.0", true)!;
    expect(m6Tough.recommendedDrill.label).toBe("5.2 MM");
    expect(m6Tough.actualEngagementPct).toBeCloseTo(61.6, 1);

    // Full catalog coverage (#4-40 through 1"-14 & M3 through M16)
    expect(THREAD_CATALOG.some((t) => t.id === "4-40")).toBe(true);
    expect(THREAD_CATALOG.some((t) => t.id === "1-14")).toBe(true);
    expect(THREAD_CATALOG.some((t) => t.id === "M3x0.5")).toBe(true);
    expect(THREAD_CATALOG.some((t) => t.id === "M16x2.0")).toBe(true);
    for (const entry of THREAD_CATALOG) {
      const std = calculateTapAndClearance(entry.id, false)!;
      expect(std.actualEngagementPct).toBeGreaterThan(50);
      expect(std.closeFit.decimalIn).toBeGreaterThan(entry.majorIn);
      expect(std.freeFit.decimalIn).toBeGreaterThanOrEqual(std.closeFit.decimalIn);
    }

    // STOPWATCH UTC elapsed + progressive adaptive formatting + drift-free lap splits
    expect(computeUtcElapsedMs(1500, 10_000, 12_350)).toBe(3850);
    expect(formatStopwatchHhMmSsTenths(0)).toBe("00.0");
    expect(formatStopwatchHhMmSsTenths(3850)).toBe("03.8");
    expect(formatStopwatchHhMmSsTenths(65_200)).toBe("1:05.2");
    expect(formatStopwatchHhMmSsTenths(754_500)).toBe("12:34.5");
    expect(formatStopwatchHhMmSsTenths(3_723_400)).toBe("1:02:03.4");
    expect(
      formatStopwatchSplitsClipboard([{ lapNumber: 1, lapMs: 1200, totalMs: 1200 }])
    ).toContain("01.2");

    await openToolModal("timer-stopwatch");
    const tswModal = document.querySelector('[data-modal-id="modal_tool_timer-stopwatch"]')!;
    expect(tswModal.querySelector("#inp-tmr-hh")).toBeNull();
    expect(tswModal.querySelector("#sw-clock-readout")!.textContent).toBe("00.0");
    expect((tswModal.querySelector("#btn-sw-reset") as HTMLButtonElement).disabled).toBe(true);
    expect((tswModal.querySelector("#btn-sw-lap") as HTMLButtonElement).disabled).toBe(true);
    expect(tswModal.querySelector("#sw-splits-wrap")!.classList.contains("hidden")).toBe(true);
    (tswModal.querySelector("#btn-sw-start-pause") as HTMLButtonElement).click();
    expect((tswModal.querySelector("#btn-sw-reset") as HTMLButtonElement).disabled).toBe(true);
    (tswModal.querySelector("#btn-sw-lap") as HTMLButtonElement).click();
    expect(tswModal.querySelectorAll("#sw-splits-list .tsw-split-row")).toHaveLength(1);
    expect(tswModal.querySelector("#sw-split-sub")!.classList.contains("hidden")).toBe(false);
    (tswModal.querySelector("#btn-sw-start-pause") as HTMLButtonElement).click();
    expect((tswModal.querySelector("#btn-sw-start-pause") as HTMLButtonElement).textContent).toBe(
      "RESUME"
    );
    expect((tswModal.querySelector("#btn-sw-reset") as HTMLButtonElement).disabled).toBe(false);
    expect(tswModal.querySelector("#sw-state-kicker")!.classList.contains("hidden")).toBe(false);
    (tswModal.querySelector("#btn-sw-reset") as HTMLButtonElement).click();
    expect(tswModal.querySelectorAll("#sw-splits-list .tsw-split-row")).toHaveLength(0);
    expect(tswModal.querySelector("#sw-splits-wrap")!.classList.contains("hidden")).toBe(true);
    closeAllModals();
  });

  it("Q19.3 MAGNIFIER: settles rear LED torch off BEFORE track.stop() across FREEZE, close, navigate & hidden, zeroes canvas, and emits sterile_cockpit_changed", async () => {
    expect(splitHardwareAndDigitalZoom(6, 3)).toEqual({ hardwareZoom: 3, digitalZoom: 2 });
    expect(splitHardwareAndDigitalZoom(4, null)).toEqual({ hardwareZoom: 1, digitalZoom: 4 });

    const events: string[] = [];
    const makeMockStream = () => {
      const track = {
        readyState: "live",
        getCapabilities: () => ({ torch: true, zoom: { min: 1, max: 4 } }),
        applyConstraints: vi.fn(async (c: MediaTrackConstraints) => {
          const adv = (c.advanced?.[0] ?? c) as { torch?: boolean };
          if (adv.torch === true) events.push("torch_on");
          if (adv.torch === false) events.push("torch_off");
        }),
        stop: vi.fn(() => {
          events.push("track_stop");
          track.readyState = "ended";
        })
      };
      return {
        stream: {
          getVideoTracks: () => [track],
          getTracks: () => [track]
        } as unknown as MediaStream,
        track
      };
    };

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => makeMockStream().stream)
      }
    });

    const sterileStates: boolean[] = [];
    const unsubSterile = onAppEvent("sterile_cockpit_changed", ({ active }) => {
      sterileStates.push(active);
    });

    // 1. Open -> Torch ON -> FREEZE settles torch OFF before track.stop()
    await openToolModal("magnifier");
    await new Promise((r) => setTimeout(r, 10));
    expect(sterileStates).toContain(true);

    const modal1 = document.querySelector('[data-modal-id="modal_tool_magnifier"]')!;
    const torchBtn = modal1.querySelector(".mag-torch-btn") as HTMLButtonElement;
    expect(torchBtn.classList.contains("hidden")).toBe(false);
    torchBtn.click();
    await new Promise((r) => setTimeout(r, 5));
    expect(torchBtn.getAttribute("aria-pressed")).toBe("true");
    expect(events).toContain("torch_on");

    events.length = 0;
    (modal1.querySelector("#btn-mag-freeze") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(["torch_off", "track_stop"]);

    const freezeCanvas = modal1.querySelector("#mag-freeze-canvas") as HTMLCanvasElement;
    expect(freezeCanvas.width).toBeGreaterThan(0);

    // Backgrounding while FROZEN preserves freeze frame; closing zeroes canvas
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(freezeCanvas.classList.contains("hidden")).toBe(false);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });

    closeAllModals();
    expect(freezeCanvas.width).toBe(0);
    expect(freezeCanvas.height).toBe(0);
    expect(sterileStates[sterileStates.length - 1]).toBe(false);

    // 2. visibilitychange -> hidden while LIVE settles torch OFF before track.stop() and shows RESUME CAMERA
    await openToolModal("magnifier");
    await new Promise((r) => setTimeout(r, 10));
    const modal2 = document.querySelector('[data-modal-id="modal_tool_magnifier"]')!;
    (modal2.querySelector(".mag-torch-btn") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 5));

    events.length = 0;
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(["torch_off", "track_stop"]);
    expect((modal2.querySelector("#btn-mag-retry") as HTMLButtonElement).textContent).toBe(
      "RESUME CAMERA"
    );
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    closeAllModals();

    // 3. SPA navigate while LIVE settles torch OFF before track.stop() and closes modal
    await openToolModal("magnifier");
    await new Promise((r) => setTimeout(r, 10));
    const modal3 = document.querySelector('[data-modal-id="modal_tool_magnifier"]')!;
    (modal3.querySelector(".mag-torch-btn") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 5));

    events.length = 0;
    emitAppEvent("navigate", { page: "home" });
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(["torch_off", "track_stop"]);
    expect(document.querySelector('[data-modal-id="modal_tool_magnifier"]')).toBeNull();

    // 4. Direct modal close while LIVE settles torch OFF before track.stop()
    await openToolModal("magnifier");
    await new Promise((r) => setTimeout(r, 10));
    const modal4 = document.querySelector('[data-modal-id="modal_tool_magnifier"]')!;
    (modal4.querySelector(".mag-torch-btn") as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 5));

    events.length = 0;
    closeAllModals();
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(["torch_off", "track_stop"]);

    unsubSterile();
  });

  it("Q19.3 RULER: calibrates against ISO/IEC 7810 ID-1 (85.60mm), stays immune to UI SCALE, detects rotation-safe DPR drift, excludes calibration from .json/.zip backups, and wipes on CLEAR LOCAL STORAGE", async () => {
    const pxPerMm = computePxPerMmFromCardCssPx(428);
    expect(pxPerMm).toBeCloseTo(428 / ISO_ID1_LONG_MM, 5);

    const saved = saveRulerCalibration(
      pxPerMm,
      { dpr: 2, screenW: 834, screenH: 1194 },
      1_700_000_000_000
    );
    expect(localStorage.getItem(RULER_CAL_STORAGE_KEY)).toContain("834");
    expect(readRulerCalibration()?.pxPerMm).toBeCloseTo(5.0, 4);

    // Rotation 834x1194 <-> 1194x834 must NOT false-trigger drift
    expect(hasDisplayMetricsDrifted(saved, { dpr: 2, screenW: 1194, screenH: 834 })).toBe(false);
    // DPR or true display bounds change MUST trigger drift
    expect(hasDisplayMetricsDrifted(saved, { dpr: 3, screenW: 834, screenH: 1194 })).toBe(true);
    expect(hasDisplayMetricsDrifted(saved, { dpr: 2, screenW: 1024, screenH: 1366 })).toBe(true);

    // UI SCALE immunity: changing --ui-scale from 0.8 to 1.2 causes 0.0px change in tick pitch
    document.documentElement.style.setProperty("--ui-scale", "0.8");
    const geom80 = computeRulerTickGeometry(500, saved.pxPerMm, 16, 2);
    document.documentElement.style.setProperty("--ui-scale", "1.2");
    const geom120 = computeRulerTickGeometry(500, saved.pxPerMm, 16, 2);
    expect(geom120.inchSubdivStepPx).toBe(geom80.inchSubdivStepPx);
    expect(geom120.mmStepPx).toBe(geom80.mmStepPx);
    document.documentElement.style.setProperty("--ui-scale", "1");

    // Mount RULER modal, verify calibrated neutral notice + uncalibrated caution + canvas teardown on close
    await openToolModal("ruler");
    const rulerModal = document.querySelector('[data-modal-id="modal_tool_ruler"]')!;
    expect(rulerModal.querySelector("#ruler-ref-notice")!.textContent).toBe(
      "REFERENCE ONLY \u2022 CALIBRATED"
    );
    const canvas = rulerModal.querySelector("#ruler-canvas") as HTMLCanvasElement;
    expect(canvas.width).toBeGreaterThan(0);
    closeAllModals();
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);

    clearRulerCalibration();
    await openToolModal("ruler");
    expect(document.querySelector("#ruler-ref-notice")!.textContent).toContain(
      "UNCALIBRATED \u2014 CALIBRATE WITH ID CARD"
    );
    closeAllModals();
    saveRulerCalibration(pxPerMm, { dpr: 2, screenW: 834, screenH: 1194 }, 1_700_000_000_000);

    // Strict exclusion from Workspace .json AND unified downlock-backup.zip
    const wsJsonStr = JSON.stringify(buildWorkspaceBackupPayload());
    expect(wsJsonStr).not.toContain(RULER_CAL_STORAGE_KEY);
    expect(wsJsonStr).not.toContain("pxPerMm");

    const fullZipBytes = await buildUnifiedFullBackupZipBytes();
    const unzipped = unzipSync(fullZipBytes);
    for (const [entryName, bytes] of Object.entries(unzipped)) {
      if (entryName.endsWith(".json")) {
        const text = strFromU8(bytes);
        expect(text).not.toContain(RULER_CAL_STORAGE_KEY);
        expect(text).not.toContain("pxPerMm");
      }
    }

    // CLEAR LOCAL STORAGE wipes both localStorage and cached in-memory calibration
    await purgeAllLocalDeviceStorage();
    expect(localStorage.getItem(RULER_CAL_STORAGE_KEY)).toBeNull();
    expect(readRulerCalibration()).toBeNull();
  });
});
