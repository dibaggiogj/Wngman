import {
  bindPointerDrag,
  createCautionBanner,
  mkBtn,
  mkEl,
  mkRow,
  pairEls,
  setBtnActive,
  setHidden
} from "../tool-shell";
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
import { gcd } from "./tap-clear-data";
import { createStatusSilhouette } from "@shared/ui/icons";
import { showToast, type ModalHandle, type ModalSize } from "@shared/ui/toast-modal";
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

function formatSnappedInchFraction(inches: number, subdiv: RulerInchSubdiv): string {
  const totalSteps = Math.max(0, Math.round(inches * subdiv));
  if (totalSteps === 0) return "";
  const whole = Math.floor(totalSteps / subdiv);
  const rem = totalSteps % subdiv;
  if (rem === 0) return `${whole}"`;
  const g = gcd(rem, subdiv);
  const frac = `${rem / g}/${subdiv / g}"`;
  return whole > 0 ? `${whole}-${frac}` : frac;
}

function readCssToken(name: string): string {
  return typeof window !== "undefined" && typeof document !== "undefined"
    ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    : "";
}

export function renderTool(bodyEl: HTMLElement, handle?: ModalHandle): () => void {
  let inchSubdiv: RulerInchSubdiv = 16;
  let calOpen = false;
  let caliperMm: number | null = null;
  let draftPxPerMm = readRulerCalibration()?.pxPerMm ?? DEFAULT_CSS_PX_PER_MM;

  const root = mkEl("div", "tool-modal-stack");
  const refNotice = mkEl("div", "ruler-status-row", undefined, "ruler-ref-notice");
  const driftBanner = createCautionBanner("DISPLAY CHANGED \u2014 RECALIBRATE", "ruler-drift-banner");

  const sub16Btn = mkBtn("q19-tab-btn active", "1/16\" + MM", undefined, "btn-ruler-sub-16");
  const sub32Btn = mkBtn("q19-tab-btn", "1/32\" + MM", undefined, "btn-ruler-sub-32");
  const subTabs = mkRow("q19-tabs-2", sub16Btn, sub32Btn);
  const bodyTabsAnchor = mkEl("div");

  const canvas = mkEl("canvas", "ruler-canvas", undefined, "ruler-canvas");
  canvas.setAttribute("aria-label", "ON-SCREEN INCH AND MILLIMETER RULER");
  const canvasShell = pairEls("ruler-canvas-shell", canvas);
  canvasShell.id = "ruler-canvas-shell";

  const caliperText = mkEl("span", undefined, "TAP OR DRAG RULER FOR CALIPER READOUT");
  const caliperClearBtn = mkBtn("btn-secondary btn-xs tool-min44 hidden", "CLEAR", () => {
    caliperMm = null;
    syncCaliperBar();
    drawRuler();
  }, "btn-ruler-caliper-clear");
  const caliperBar = pairEls("ruler-caliper-bar is-idle", caliperText, caliperClearBtn);
  caliperBar.id = "ruler-caliper-bar";

  const calOpenBtn = mkBtn("btn-secondary btn-full", "CALIBRATE WITH ID CARD", undefined, "btn-ruler-calibrate");
  const calToggleRow = pairEls("interp-add-row", calOpenBtn);
  const headControls = mkEl("div", "ruler-head-controls");

  // In-place ISO/IEC 7810 ID-1 calibration swap (2-col in landscape, stacked in portrait)
  const cardGuide = mkEl("div", "ruler-id-card-guide", undefined, "ruler-id-card-guide");
  const calStage = pairEls("ruler-cal-stage", cardGuide);
  const calHint = mkEl("div", "q19-neutral-banner", undefined, "ruler-cal-hint");

  const minusBtn = mkBtn("btn-secondary btn-icon-sq", "\u2212", undefined, "btn-ruler-cal-minus", "SHRINK CARD GUIDE");
  const calSlider = mkEl("input", undefined, undefined, "inp-ruler-cal-slider");
  calSlider.type = "range";
  calSlider.min = "2.4";
  calSlider.max = "8.5";
  calSlider.step = "0.01";
  calSlider.setAttribute("aria-label", "ID CARD CALIBRATION SLIDER");
  const plusBtn = mkBtn("btn-secondary btn-icon-sq", "+", undefined, "btn-ruler-cal-plus", "EXPAND CARD GUIDE");
  const nudgeRow = pairEls("ruler-nudge-row", minusBtn, calSlider, plusBtn);

  const calReadout = mkEl("div", "q19-neutral-banner", undefined, "ruler-cal-readout");
  const cancelCalBtn = mkBtn("btn-secondary", "CANCEL", undefined, "btn-ruler-cal-cancel");
  const saveCalBtn = mkBtn("btn-primary", "SAVE CALIBRATION", undefined, "btn-ruler-cal-save");
  const calActions = mkRow("tsw-actions-2", cancelCalBtn, saveCalBtn);
  const resetCalBtn = mkBtn("btn-secondary btn-full hidden", "RESET CALIBRATION", undefined, "btn-ruler-cal-reset");

  const calControls = pairEls("ruler-cal-controls", calHint, nudgeRow, calReadout, calActions, resetCalBtn);
  const calPanel = pairEls("ruler-cal-panel hidden", calStage, calControls);
  calPanel.id = "ruler-cal-panel";

  root.append(driftBanner, bodyTabsAnchor, canvasShell, caliperBar, calPanel, refNotice, calToggleRow);
  bodyEl.appendChild(root);

  const getActivePxPerMm = (): number =>
    calOpen ? clampPxPerMm(draftPxPerMm) : (readRulerCalibration()?.pxPerMm ?? DEFAULT_CSS_PX_PER_MM);

  const syncLayoutPlacement = (): boolean => {
    const isLandscape = typeof window !== "undefined" && window.innerWidth > window.innerHeight && window.innerWidth >= 560;
    const modalHead = handle?.boxEl?.querySelector(".modal-head");
    const closeX = modalHead?.querySelector(".modal-close-x");
    if (isLandscape && modalHead && closeX) {
      calOpenBtn.textContent = "CALIBRATE";
      calOpenBtn.className = "btn-secondary btn-xs tool-min44";
      headControls.append(subTabs, calOpenBtn);
      if (headControls.parentElement !== modalHead) modalHead.insertBefore(headControls, closeX);
      setHidden(bodyTabsAnchor, true);
      setHidden(calToggleRow, true);
      setHidden(headControls, calOpen);
      return true;
    }
    if (headControls.parentElement) headControls.remove();
    calOpenBtn.textContent = "CALIBRATE WITH ID CARD";
    calOpenBtn.className = "btn-secondary btn-full";
    bodyTabsAnchor.appendChild(subTabs);
    calToggleRow.appendChild(calOpenBtn);
    setHidden(bodyTabsAnchor, calOpen);
    setHidden(calToggleRow, calOpen);
    return false;
  };

  const syncCaliperBar = (): void => {
    if (caliperMm === null) {
      caliperBar.classList.add("is-idle");
      caliperText.textContent = "TAP OR DRAG RULER FOR CALIPER READOUT";
      setHidden(caliperClearBtn, true);
      return;
    }
    caliperBar.classList.remove("is-idle");
    const inVal = caliperMm / 25.4;
    const frac = formatSnappedInchFraction(inVal, inchSubdiv);
    caliperText.textContent = `${formatFixedLeadingZero(inVal, 3)}"${frac ? ` (${frac})` : ""} \u2022 ${formatFixedLeadingZero(caliperMm, 1)} MM`;
    setHidden(caliperClearBtn, false);
  };

  const drawRuler = (): void => {
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(240, Math.round(rect.width || 320));
    const dpr = typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
    const geom = computeRulerTickGeometry(cssW, getActivePxPerMm(), inchSubdiv, dpr);

    canvas.width = Math.round(geom.cssWidthPx * geom.dpr);
    canvas.height = Math.round(geom.cssHeightPx * geom.dpr);
    canvas.dataset.inchStepPx = geom.inchSubdivStepPx.toFixed(4);
    canvas.dataset.mmStepPx = geom.mmStepPx.toFixed(4);
    canvas.dataset.caliperMm = caliperMm !== null ? caliperMm.toFixed(2) : "";

    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = canvas.getContext("2d"); } catch { ctx = null; }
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

    const strokeSeg = (x1: number, y1: number, x2: number, y2: number, col: string, w: number): void => {
      ctx.strokeStyle = col;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    const majorW = Math.max(1, Math.round(1.5 * geom.dpr));
    const usableCssPx = Math.max(40, geom.cssWidthPx - ORIGIN_OFFSET_CSS_PX - 10);
    const midY = Math.round((geom.cssHeightPx / 2) * geom.dpr) + 0.5;
    strokeSeg(0, midY, canvas.width, midY, borderCol || mutedCol, 1);

    const maxInchSteps = Math.floor(usableCssPx / geom.inchSubdivStepPx);
    const fontFam = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textBaseline = "top";
    ctx.font = `900 ${Math.round(11 * geom.dpr)}px ${fontFam}`;

    for (let step = 0; step <= maxInchSteps; step += 1) {
      const xDev = Math.round((ORIGIN_OFFSET_CSS_PX + step * geom.inchSubdivStepPx) * geom.dpr) + 0.5;
      const isWhole = step % inchSubdiv === 0;
      const isQuarter = step % (inchSubdiv / 4) === 0;
      const tickCssH = isWhole ? 30 : step % (inchSubdiv / 2) === 0 ? 22 : isQuarter ? 17 : step % (inchSubdiv / 8) === 0 ? 13 : (inchSubdiv === 32 ? step % 2 === 0 : true) ? 9 : 6;
      strokeSeg(xDev, 0, xDev, Math.round(tickCssH * geom.dpr), isWhole ? accentCol : isQuarter ? textCol : mutedCol, isWhole ? majorW : 1);
      if (isWhole) {
        ctx.fillStyle = accentCol || textCol;
        ctx.textAlign = "center";
        ctx.fillText(`${step / inchSubdiv}"`, xDev, Math.round(33 * geom.dpr));
      }
    }

    ctx.fillStyle = mutedCol || textCol;
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(`1/${inchSubdiv}"`, canvas.width - Math.round(8 * geom.dpr), midY - Math.round(5 * geom.dpr));

    const maxMmSteps = Math.floor(usableCssPx / geom.mmStepPx);
    const botDev = canvas.height;
    ctx.font = `900 ${Math.round(10 * geom.dpr)}px ${fontFam}`;
    ctx.textBaseline = "top";
    ctx.fillText("MM", canvas.width - Math.round(8 * geom.dpr), midY + Math.round(5 * geom.dpr));
    ctx.textBaseline = "bottom";

    for (let mm = 0; mm <= maxMmSteps; mm += 1) {
      const xDev = Math.round((ORIGIN_OFFSET_CSS_PX + mm * geom.mmStepPx) * geom.dpr) + 0.5;
      const isCm = mm % 10 === 0;
      const is5Mm = mm % 5 === 0;
      strokeSeg(xDev, botDev, xDev, botDev - Math.round((isCm ? 28 : is5Mm ? 18 : 10) * geom.dpr), isCm ? accentCol : is5Mm ? textCol : mutedCol, isCm ? majorW : 1);
      if (isCm) {
        ctx.fillStyle = accentCol || textCol;
        ctx.textAlign = "center";
        ctx.fillText(`${mm}`, xDev, botDev - Math.round(31 * geom.dpr));
      }
    }

    if (caliperMm !== null) {
      const cxDev = Math.round((ORIGIN_OFFSET_CSS_PX + caliperMm * geom.mmStepPx) * geom.dpr) + 0.5;
      strokeSeg(cxDev, 0, cxDev, botDev, accentCol || textCol, Math.max(1.5, Math.round(1.6 * geom.dpr)));
    }
  };

  const syncCalibrationGuide = (): void => {
    const stored = readRulerCalibration();
    const drifted = stored !== null && hasDisplayMetricsDrifted(stored);
    setHidden(driftBanner, !drifted);

    setBtnActive(sub16Btn, inchSubdiv === 16);
    setBtnActive(sub32Btn, inchSubdiv === 32);

    syncLayoutPlacement();
    setHidden(canvasShell, calOpen);
    setHidden(caliperBar, calOpen);
    setHidden(calPanel, !calOpen);
    setHidden(resetCalBtn, stored === null);

    refNotice.replaceChildren();
    refNotice.classList.toggle("is-uncal", stored === null);
    if (stored === null) {
      refNotice.append(
        createStatusSilhouette("caution"),
        mkEl("span", undefined, "UNCALIBRATED \u2014 CALIBRATE WITH ID CARD")
      );
    } else {
      refNotice.appendChild(mkEl("span", undefined, "REFERENCE ONLY \u2022 CALIBRATED"));
    }

    if (calOpen) {
      calSlider.value = draftPxPerMm.toFixed(2);
      const longCssPx = computeCardCssPxFromPxPerMm(draftPxPerMm);
      const shortCssPx = clampPxPerMm(draftPxPerMm) * ISO_ID1_SHORT_MM;
      const isVert = typeof window !== "undefined" && window.innerWidth <= 480;
      const axis = isVert ? "HEIGHT" : "WIDTH";
      cardGuide.style.width = isVert ? `${Math.min(240, Math.round(shortCssPx))}px` : `${longCssPx.toFixed(2)}px`;
      cardGuide.style.height = isVert ? `${longCssPx.toFixed(2)}px` : `${Math.min(180, Math.round(shortCssPx))}px`;
      cardGuide.dataset.orientation = isVert ? "vertical" : "horizontal";
      cardGuide.textContent = `ID-1 ${axis}: 3.370" / 85.60 MM (${formatFixedLeadingZero(longCssPx, 1)} PX)`;
      setNonDanglingText(calHint, `MATCH ID BADGE ${axis} (3.370" / 85.60 MM).`);
      calReadout.textContent = `${formatFixedLeadingZero(ISO_ID1_LONG_MM, 2)} MM = ${formatFixedLeadingZero(longCssPx, 1)} PX (${formatFixedLeadingZero(draftPxPerMm, 3)} PX/MM)`;
    }

    syncCaliperBar();
    drawRuler();
  };

  const setCaliperFromClientX = (clientX: number): void => {
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(240, rect.width || 320);
    const usablePx = Math.max(40, cssW - ORIGIN_OFFSET_CSS_PX - 10);
    const localX = Math.max(0, Math.min(usablePx, clientX - rect.left - ORIGIN_OFFSET_CSS_PX));
    caliperMm = localX / getActivePxPerMm();
    syncCaliperBar();
    drawRuler();
  };

  const dragCtrl = bindPointerDrag(
    canvasShell,
    () => !calOpen,
    (ev) => setCaliperFromClientX(ev.clientX),
    (ev) => setCaliperFromClientX(ev.clientX)
  );

  sub16Btn.addEventListener("click", () => { inchSubdiv = 16; syncCalibrationGuide(); });
  sub32Btn.addEventListener("click", () => { inchSubdiv = 32; syncCalibrationGuide(); });
  calOpenBtn.addEventListener("click", () => {
    draftPxPerMm = readRulerCalibration()?.pxPerMm ?? DEFAULT_CSS_PX_PER_MM;
    calOpen = true;
    syncCalibrationGuide();
  });
  cancelCalBtn.addEventListener("click", () => { calOpen = false; syncCalibrationGuide(); });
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

  const onResize = (): void => syncCalibrationGuide();
  window.addEventListener("resize", onResize);

  let resizeObs: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    resizeObs = new ResizeObserver(() => { if (!calOpen) drawRuler(); });
    resizeObs.observe(canvasShell);
  }

  syncCalibrationGuide();

  return () => {
    dragCtrl.dispose();
    if (headControls.parentElement) headControls.remove();
    window.removeEventListener("resize", onResize);
    resizeObs?.disconnect();
    resizeObs = null;
    canvas.width = 0;
    canvas.height = 0;
  };
}
