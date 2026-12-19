import { onAppEvent } from "@shared/lib/events";
import type { ModalHandle } from "@shared/ui/toast-modal";
import {
  attachArchetypeCHeaderAction,
  createFourPartToolShell,
  mkBtn,
  mkEl,
  numFld,
  pairEls,
  setHidden
} from "../tool-shell";
import { formatLeadingZero, normalizeZero, parseSignedDecimal } from "./calc-math";

export const MIN_SPREAD_READINGS = 2;
export const MAX_SPREAD_READINGS = 12;

export interface SpreadStatsResult {
  readonly ok: true;
  readonly count: number;
  readonly sum: number;
  readonly average: number;
  readonly min: number;
  readonly max: number;
  readonly spread: number;
  readonly deltas: readonly number[];
}

export type SpreadStatsOutcome = SpreadStatsResult | { readonly ok: false; readonly error: string };

export function computeSpreadStats(values: readonly number[]): SpreadStatsOutcome {
  if (values.length < MIN_SPREAD_READINGS)
    return { ok: false, error: "ENTER AT LEAST 2 NUMERIC READINGS" };
  if (values.length > MAX_SPREAD_READINGS)
    return { ok: false, error: `MAXIMUM ${MAX_SPREAD_READINGS} READINGS` };
  for (const v of values) {
    if (!Number.isFinite(v)) return { ok: false, error: "ENTER VALID NUMERIC READINGS" };
  }

  let sum = 0;
  let min = values[0]!;
  let max = values[0]!;
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }

  const count = values.length;
  const average = normalizeZero(sum / count);
  const cleanMin = normalizeZero(min);
  const cleanMax = normalizeZero(max);
  return {
    ok: true,
    count,
    sum: normalizeZero(sum),
    average,
    min: cleanMin,
    max: cleanMax,
    spread: normalizeZero(cleanMax - cleanMin),
    deltas: values.map((v) => normalizeZero(v - average))
  };
}

let sessionReadings: string[] = ["", ""];
onAppEvent("storage_reset_pre_teardown", () => {
  sessionReadings = ["", ""];
});

export function renderTool(bodyEl: HTMLElement, handle?: ModalHandle): void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "none" });
  let readings: string[] =
    sessionReadings.length >= MIN_SPREAD_READINGS ? [...sessionReadings] : ["", ""];

  const addBtn = mkBtn("btn-secondary btn-full tool-min44", "", undefined, "btn-spread-add");
  const resetBtn = mkBtn("btn-secondary btn-xs tool-min44", "RESET", undefined, "btn-spread-reset");
  const headSlot = attachArchetypeCHeaderAction(handle, resetBtn);
  const rowsStack = mkEl("div", "spread-rows-stack", undefined, "spread-readings-list");
  shell.inputsEl.append(headSlot ? addBtn : pairEls("tsw-actions-2", addBtn, resetBtn), rowsStack);

  let inputEls: HTMLInputElement[] = [];
  let minMaxBadgeEls: HTMLSpanElement[] = [];

  const recalc = (): void => {
    sessionReadings = [...readings];
    addBtn.disabled = readings.length >= MAX_SPREAD_READINGS;
    addBtn.textContent = `+ ADD READING (${readings.length}/${MAX_SPREAD_READINGS})`;

    const populatedIndices: number[] = [];
    const populatedValues: number[] = [];
    let hasInvalid = false;

    readings.forEach((raw, idx) => {
      const bEl = minMaxBadgeEls[idx];
      if (bEl) {
        bEl.textContent = "";
        setHidden(bEl, true);
      }
      if (!raw.trim()) return;
      const num = parseSignedDecimal(raw);
      if (num === null) hasInvalid = true;
      else {
        populatedIndices.push(idx);
        populatedValues.push(num);
      }
    });

    if (hasInvalid) {
      return shell.setOutput({ label: "CHECK NUMERIC READINGS", primary: "---", state: "caution" });
    }
    if (populatedValues.length < MIN_SPREAD_READINGS) {
      return shell.setOutput({ label: "ENTER 2+ READINGS", primary: "---", state: "idle" });
    }

    const res = computeSpreadStats(populatedValues);
    if (!res.ok) {
      return shell.setOutput({ label: res.error, primary: "---", state: "caution" });
    }

    const hasDistinctMinMax = res.spread > 1e-12;
    populatedIndices.forEach((rowIdx, pIdx) => {
      const badge = minMaxBadgeEls[rowIdx];
      const val = populatedValues[pIdx]!;
      if (badge && hasDistinctMinMax) {
        const isMin = Math.abs(val - res.min) < 1e-12;
        const isMax = Math.abs(val - res.max) < 1e-12;
        if (isMin || isMax) {
          badge.textContent = isMin ? "MIN" : "MAX";
          setHidden(badge, false);
        }
      }
    });

    const avgStr = formatLeadingZero(res.average, 4);
    const spreadStr = formatLeadingZero(res.spread, 4);
    shell.setOutput({
      label: `SUMMARY ACROSS ${res.count} READINGS`,
      primary: `AVG ${avgStr} \u2022 SPREAD ${spreadStr}`,
      copyText: `AVG ${avgStr} | SPREAD ${spreadStr}`,
      secondary: [
        { label: "MIN", value: formatLeadingZero(res.min, 4) },
        { label: "MAX", value: formatLeadingZero(res.max, 4) }
      ]
    });
  };

  const renderRows = (): void => {
    rowsStack.replaceChildren();
    inputEls = [];
    minMaxBadgeEls = [];

    readings.forEach((val, idx) => {
      const mmBadge = mkEl("span", "spread-minmax-tag hidden");
      mmBadge.dataset.minmaxIndex = String(idx);

      const inp = numFld(`inp-spread-r-${idx + 1}`, "", "E.G. 10.2", val, true).inputEl;
      inp.setAttribute("aria-label", `READING ${idx + 1}`);
      inp.addEventListener("input", () => {
        readings[idx] = inp.value;
        recalc();
      });

      const delBtn = mkBtn(
        "btn-secondary btn-icon-sq",
        "\u2715",
        () => {
          if (readings.length <= MIN_SPREAD_READINGS) return;
          readings.splice(idx, 1);
          renderRows();
          recalc();
        },
        undefined,
        `REMOVE READING ${idx + 1}`
      );
      delBtn.disabled = readings.length <= MIN_SPREAD_READINGS;

      inputEls.push(inp);
      minMaxBadgeEls.push(mmBadge);
      const row = pairEls(
        "spread-reading-row",
        mkEl("span", "spread-idx-pill", `#${idx + 1}`),
        pairEls("spread-input-shell", inp, mmBadge),
        delBtn
      );
      row.dataset.readingIndex = String(idx);
      rowsStack.appendChild(row);
    });
  };

  addBtn.addEventListener("click", () => {
    if (readings.length >= MAX_SPREAD_READINGS) return;
    readings.push("");
    renderRows();
    recalc();
    inputEls[inputEls.length - 1]?.focus();
  });

  resetBtn.addEventListener("click", () => {
    readings = ["", ""];
    renderRows();
    recalc();
    inputEls[0]?.focus();
  });

  renderRows();
  recalc();
}
