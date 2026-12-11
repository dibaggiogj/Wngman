import { toAviationSentenceCase } from "../tool-shell";
import { formatFixedLeadingZero } from "./calc-math";
import {
  clampPxPerMm,
  clearRulerCalibration,
  computeCardCssPxFromPxPerMm,
  DEFAULT_CSS_PX_PER_MM,
  hasDisplayMetricsDrifted,
  ISO_ID1_LONG_MM,
  ISO_ID1_SHORT_MM,
  readRulerCalibration,
  saveRulerCalibration
} from "./ruler-calibration";
import type { ModalSize } from "@shared/ui/toast-modal";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export const modalSize: ModalSize = "lg";

export type RulerInchSubdiv = 16 | 32;

const ORIGIN_OFFSET_CSS_PX = 16;
const RULER_HEIGHT_CSS_PX = 136;

export interface RulerTickGeometry {
  readonly cssWidthPx: number;
  readonly cssHeightPx: number;
  readonly dpr: number;
  readonly pxPerMm: number;
  readonly pxPerInch: number;
  readonly inchSubdivStepPx: number;
  readonly mmStepPx: number;
}

export function computeRulerTickGeometry(
  cssWidthPx: number,
  pxPerMm: number,
  inchSubdiv: RulerInchSubdiv,
  dpr = 1
): RulerTickGeometry {
  const cleanPxPerMm = clampPxPerMm(pxPerMm);
  const pxPerInch = cleanPxPerMm * 25.4;
  return {
    cssWidthPx: Math.max(200, Math.round(cssWidthPx)),
    cssHeightPx: RULER_HEIGHT_CSS_PX,
    dpr: Math.max(1, dpr),
    pxPerMm: cleanPxPerMm,
    pxPerInch,
    inchSubdivStepPx: pxPerInch / inchSubdiv,
    mmStepPx: cleanPxPerMm
  };
}

function readCssToken(name: string): string {
  if (typeof window === "undefined" || typeof document === "undefined") return "";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function makeBtn(id: string, cls: string, label: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.id = id;
  b.className = cls;
  b.textContent = label;
  return b;
}

export function renderTool(bodyEl: HTMLElement): () => void {
  let inchSubdiv: RulerInchSubdiv = 16;
  let calOpen = false;
  let draftPxPerMm = readRulerCalibration()?.pxPerMm ?? DEFAULT_CSS_PX_PER_MM;

  const root = document.createElement("div");
  root.className = "tool-modal-stack";

  const purposeEl = document.createElement("div");
  purposeEl.className = "tool-purpose-banner";
  setNonDanglingText(
    purposeEl,
    toAviationSentenceCase(
      "ON-SCREEN INCH (1/16\" / 1/32\") & MILLIMETER REFERENCE SCALE IMMUNE TO UI SCALE (80%\u2013120%)."
    )
  );

  // Permanent quiet muted neutral disclosure (never amber)
  const refNotice = document.createElement("div");
  refNotice.id = "ruler-ref-notice";
  refNotice.className = "q19-neutral-banner";
  refNotice.textContent = "REFERENCE ONLY — CALIBRATE WITH ID CARD";

  // Conditional amber DPR / screen drift alert
  const driftBanner = document.createElement("div");
  driftBanner.id = "ruler-drift-banner";
  driftBanner.className = "q19-amber-banner hidden";
  driftBanner.textContent = "DISPLAY CHANGED — RECALIBRATE";

  const subTabs = document.createElement("div");
  subTabs.className = "q19-tabs-2";
  subTabs.dataset.singleRow = "true";
  const sub16Btn = makeBtn("btn-ruler-sub-16", "q19-tab-btn active", "IN (1/16\") + MM");
  const sub32Btn = makeBtn("btn-ruler-sub-32", "q19-tab-btn", "IN (1/32\") + MM");
  subTabs.append(sub16Btn, sub32Btn);

  const canvasShell = document.createElement("div");
  canvasShell.id = "ruler-canvas-shell";
  canvasShell.className = "ruler-canvas-shell";

  const canvas = document.createElement("canvas");
  canvas.id = "ruler-canvas";
  canvas.className = "ruler-canvas";
  canvas.setAttribute("aria-label", "ON-SCREEN INCH AND MILLIMETER RULER");
  canvasShell.appendChild(canvas);

  const calToggleRow = document.createElement("div");
  calToggleRow.className = "interp-add-row";
  const calOpenBtn = makeBtn("btn-ruler-calibrate", "btn-secondary btn-full", "CALIBRATE WITH ID CARD");
  calToggleRow.appendChild(calOpenBtn);

  // Interactive 5-second ISO/IEC 7810 ID-1 card calibration panel
  const calPanel = document.createElement("div");
  calPanel.id = "ruler-cal-panel";
  calPanel.className = "ruler-cal-panel hidden";

  const calHint = document.createElement("div");
  calHint.id = "ruler-cal-hint";
  calHint.className = "q19-neutral-banner";

  const calStage = document.createElement("div");
  calStage.className = "ruler-cal-stage";
  const cardGuide = document.createElement("div");
  cardGuide.id = "ruler-id-card-guide";
  cardGuide.className = "ruler-id-card-guide";
  calStage.appendChild(cardGuide);

  const nudgeRow = document.createElement("div");
  nudgeRow.className = "ruler-nudge-row";
  const minusBtn = makeBtn("btn-ruler-cal-minus", "btn-secondary btn-icon-sq", "\u2212");
  minusBtn.setAttribute("aria-label", "SHRINK CARD GUIDE");
  const calSlider = document.createElement("input");
  calSlider.type = "range";
  calSlider.id = "inp-ruler-cal-slider";
  calSlider.min = "2.4";
  calSlider.max = "8.5";
  calSlider.step = "0.01";
  calSlider.setAttribute("aria-label", "ID CARD CALIBRATION SLIDER");
  const plusBtn = makeBtn("btn-ruler-cal-plus", "btn-secondary btn-icon-sq", "+");
  plusBtn.setAttribute("aria-label", "EXPAND CARD GUIDE");
  nudgeRow.append(minusBtn, calSlider, plusBtn);

  const calReadout = document.createElement("div");
  calReadout.id = "ruler-cal-readout";
  calReadout.className = "q19-neutral-banner";

  // Blind-Reach modal polarity: CANCEL left | SAVE CALIBRATION right
  const calActions = document.createElement("div");
  calActions.className = "tsw-actions-2";
  calActions.dataset.singleRow = "true";
  const cancelCalBtn = makeBtn("btn-ruler-cal-cancel", "btn-secondary", "CANCEL");
  const saveCalBtn = makeBtn("btn-ruler-cal-save", "btn-primary", "SAVE CALIBRATION");
  calActions.append(cancelCalBtn, saveCalBtn);

  const resetCalBtn = makeBtn("btn-ruler-cal-reset", "btn-secondary btn-full hidden", "RESET CALIBRATION");

  calPanel.append(calHint, calStage, nudgeRow, calReadout, calActions, resetCalBtn);

  const statusMeta = document.createElement("div");
  statusMeta.id = "ruler-status-meta";
  statusMeta.className = "q19-neutral-banner";

  root.append(purposeEl, refNotice, driftBanner, subTabs, canvasShell, calToggleRow, calPanel, statusMeta);
  bodyEl.appendChild(root);

  const getActivePxPerMm = (): number => {
    if (calOpen) return clampPxPerMm(draftPxPerMm);
    return readRulerCalibration()?.pxPerMm ?? DEFAULT_CSS_PX_PER_MM;
  };

  const drawRuler = (): void => {
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(240, Math.round(rect.width || 320));
    const dpr = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const pxPerMm = getActivePxPerMm();
    const geom = computeRulerTickGeometry(cssW, pxPerMm, inchSubdiv, dpr);

    canvas.width = Math.round(geom.cssWidthPx * geom.dpr);
    canvas.height = Math.round(geom.cssHeightPx * geom.dpr);
    canvas.dataset.pxPerMm = geom.pxPerMm.toFixed(6);
    canvas.dataset.pxPerInch = geom.pxPerInch.toFixed(4);
    canvas.dataset.inchStepPx = geom.inchSubdivStepPx.toFixed(4);
    canvas.dataset.mmStepPx = geom.mmStepPx.toFixed(4);

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    const bgElev = readCssToken("--bg-elev");
    const textCol = readCssToken("--text");
    const mutedCol = readCssToken("--text-muted");
    const accentCol = readCssToken("--accent");
    const borderCol = readCssToken("--border-strong");

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (bgElev) {
      ctx.fillStyle = bgElev;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    const usableCssPx = Math.max(40, geom.cssWidthPx - ORIGIN_OFFSET_CSS_PX - 10);

    // Center divider spine (raw physical px)
    const midY = Math.round((geom.cssHeightPx / 2) * geom.dpr) + 0.5;
    ctx.strokeStyle = borderCol || mutedCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(canvas.width, midY);
    ctx.stroke();

    // Top Edge: INCHES (1/16" or 1/32" ticks, raw CSS-px geometry * dpr)
    const maxInchSteps = Math.floor(usableCssPx / geom.inchSubdivStepPx);
    ctx.textBaseline = "top";
    ctx.font = `900 ${Math.round(11 * geom.dpr)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

    for (let step = 0; step <= maxInchSteps; step += 1) {
      const xCss = ORIGIN_OFFSET_CSS_PX + step * geom.inchSubdivStepPx;
      const xDev = Math.round(xCss * geom.dpr) + 0.5;
      const isWhole = step % inchSubdiv === 0;
      const isHalf = step % (inchSubdiv / 2) === 0;
      const isQuarter = step % (inchSubdiv / 4) === 0;
      const isEighth = step % (inchSubdiv / 8) === 0;
      const isSixteenth = inchSubdiv === 32 ? step % 2 === 0 : true;

      const tickCssH = isWhole
        ? 30
        : isHalf
          ? 22
          : isQuarter
            ? 17
            : isEighth
              ? 13
              : isSixteenth
                ? 9
                : 6;

      ctx.strokeStyle = isWhole ? accentCol : isQuarter ? textCol : mutedCol;
      ctx.lineWidth = isWhole ? Math.max(1, Math.round(1.5 * geom.dpr)) : 1;
      ctx.beginPath();
      ctx.moveTo(xDev, 0);
      ctx.lineTo(xDev, Math.round(tickCssH * geom.dpr));
      ctx.stroke();

      if (isWhole) {
        const wholeIn = step / inchSubdiv;
        ctx.fillStyle = accentCol || textCol;
        ctx.textAlign = "center";
        ctx.fillText(`${wholeIn}"`, xDev, Math.round(33 * geom.dpr));
      }
    }

    ctx.fillStyle = mutedCol || textCol;
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      `IN (1/${inchSubdiv}")`,
      canvas.width - Math.round(8 * geom.dpr),
      midY - Math.round(5 * geom.dpr)
    );

    // Bottom Edge: MILLIMETERS (1 mm / 5 mm / 10 mm ticks, raw CSS-px geometry * dpr)
    const maxMmSteps = Math.floor(usableCssPx / geom.mmStepPx);
    const botDev = canvas.height;
    ctx.font = `900 ${Math.round(10 * geom.dpr)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = "top";
    ctx.fillText("MM", canvas.width - Math.round(8 * geom.dpr), midY + Math.round(5 * geom.dpr));
    ctx.textBaseline = "bottom";

    for (let mm = 0; mm <= maxMmSteps; mm += 1) {
      const xCss = ORIGIN_OFFSET_CSS_PX + mm * geom.mmStepPx;
      const xDev = Math.round(xCss * geom.dpr) + 0.5;
      const isCm = mm % 10 === 0;
      const is5Mm = mm % 5 === 0;
      const tickCssH = isCm ? 28 : is5Mm ? 18 : 10;

      ctx.strokeStyle = isCm ? accentCol : is5Mm ? textCol : mutedCol;
      ctx.lineWidth = isCm ? Math.max(1, Math.round(1.5 * geom.dpr)) : 1;
      ctx.beginPath();
      ctx.moveTo(xDev, botDev);
      ctx.lineTo(xDev, botDev - Math.round(tickCssH * geom.dpr));
      ctx.stroke();

      if (isCm) {
        ctx.fillStyle = accentCol || textCol;
        ctx.textAlign = "center";
        ctx.fillText(`${mm}`, xDev, botDev - Math.round(31 * geom.dpr));
      }
    }
  };

  const syncCalibrationGuide = (): void => {
    const stored = readRulerCalibration();
    const drifted = stored !== null && hasDisplayMetricsDrifted(stored);
    driftBanner.classList.toggle("hidden", !drifted);

    sub16Btn.classList.toggle("active", inchSubdiv === 16);
    sub32Btn.classList.toggle("active", inchSubdiv === 32);

    calPanel.classList.toggle("hidden", !calOpen);
    calToggleRow.classList.toggle("hidden", calOpen);
    resetCalBtn.classList.toggle("hidden", stored === null);

    const activePxPerMm = getActivePxPerMm();
    const dpi = activePxPerMm * 25.4;
    statusMeta.textContent = stored
      ? `CALIBRATED ON THIS DEVICE \u2022 ${formatFixedLeadingZero(activePxPerMm, 3)} PX/MM (${formatFixedLeadingZero(dpi, 1)} PX/IN)`
      : `UNCALIBRATED DEFAULT \u2022 ${formatFixedLeadingZero(activePxPerMm, 3)} PX/MM (${formatFixedLeadingZero(dpi, 1)} PX/IN)`;

    if (calOpen) {
      calSlider.value = draftPxPerMm.toFixed(2);
      const longCssPx = computeCardCssPxFromPxPerMm(draftPxPerMm);
      const shortCssPx = clampPxPerMm(draftPxPerMm) * ISO_ID1_SHORT_MM;
      const isNarrowPortrait = typeof window !== "undefined" && window.innerWidth <= 480;

      if (isNarrowPortrait) {
        // Vertical ID-1 card orientation on <= 480px mobile portrait: 0px horizontal overflow
        cardGuide.style.width = `${Math.min(240, Math.round(shortCssPx))}px`;
        cardGuide.style.height = `${longCssPx.toFixed(2)}px`;
        cardGuide.dataset.orientation = "vertical";
        cardGuide.textContent = `ID-1 BADGE HEIGHT: 3.370" / 85.60 MM (${formatFixedLeadingZero(longCssPx, 1)} PX)`;
        setNonDanglingText(
          calHint,
          "HOLD PHYSICAL ID / SIDA BADGE UPRIGHT & MATCH TOP-TO-BOTTOM HEIGHT (3.370\" / 85.60 MM)."
        );
      } else {
        cardGuide.style.width = `${longCssPx.toFixed(2)}px`;
        cardGuide.style.height = `${Math.min(180, Math.round(shortCssPx))}px`;
        cardGuide.dataset.orientation = "horizontal";
        cardGuide.textContent = `ID-1 BADGE WIDTH: 3.370" / 85.60 MM (${formatFixedLeadingZero(longCssPx, 1)} PX)`;
        setNonDanglingText(
          calHint,
          "HOLD PHYSICAL ID / SIDA BADGE AGAINST SCREEN & MATCH LEFT-TO-RIGHT WIDTH (3.370\" / 85.60 MM)."
        );
      }
      calReadout.textContent = `GUIDE SPAN: ${formatFixedLeadingZero(ISO_ID1_LONG_MM, 2)} MM (3.370") = ${formatFixedLeadingZero(longCssPx, 1)} CSS PX (${formatFixedLeadingZero(draftPxPerMm, 3)} PX/MM)`;
    }

    drawRuler();
  };

  sub16Btn.addEventListener("click", () => { inchSubdiv = 16; syncCalibrationGuide(); });
  sub32Btn.addEventListener("click", () => { inchSubdiv = 32; syncCalibrationGuide(); });

  calOpenBtn.addEventListener("click", () => {
    draftPxPerMm = readRulerCalibration()?.pxPerMm ?? DEFAULT_CSS_PX_PER_MM;
    calOpen = true;
    syncCalibrationGuide();
  });

  cancelCalBtn.addEventListener("click", () => {
    calOpen = false;
    syncCalibrationGuide();
  });

  saveCalBtn.addEventListener("click", () => {
    saveRulerCalibration(draftPxPerMm);
    calOpen = false;
    showToast("RULER CALIBRATED FOR THIS DEVICE", "success");
    syncCalibrationGuide();
  });

  resetCalBtn.addEventListener("click", () => {
    clearRulerCalibration();
    draftPxPerMm = DEFAULT_CSS_PX_PER_MM;
    calOpen = false;
    showToast("RULER CALIBRATION RESET", "info");
    syncCalibrationGuide();
  });

  calSlider.addEventListener("input", () => {
    draftPxPerMm = clampPxPerMm(Number.parseFloat(calSlider.value));
    syncCalibrationGuide();
  });

  minusBtn.addEventListener("click", () => {
    draftPxPerMm = clampPxPerMm(Number((draftPxPerMm - 0.02).toFixed(4)));
    syncCalibrationGuide();
  });

  plusBtn.addEventListener("click", () => {
    draftPxPerMm = clampPxPerMm(Number((draftPxPerMm + 0.02).toFixed(4)));
    syncCalibrationGuide();
  });

  const onResize = (): void => {
    syncCalibrationGuide();
  };
  window.addEventListener("resize", onResize);

  let resizeObs: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    resizeObs = new ResizeObserver(() => {
      drawRuler();
    });
    resizeObs.observe(canvasShell);
  }

  syncCalibrationGuide();

  return () => {
    window.removeEventListener("resize", onResize);
    resizeObs?.disconnect();
    resizeObs = null;
    canvas.width = 0;
    canvas.height = 0;
  };
}
