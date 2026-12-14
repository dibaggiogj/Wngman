import { createFourPartToolShell } from "../tool-shell";
import {
  formatLeadingZero,
  formatSignedDelta,
  normalizeZero,
  parseSignedDecimal
} from "./calc-math";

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

export type SpreadStatsOutcome =
  | SpreadStatsResult
  | {
      readonly ok: false;
      readonly error: string;
    };

export function computeSpreadStats(values: readonly number[]): SpreadStatsOutcome {
  if (values.length < MIN_SPREAD_READINGS) {
    return { ok: false, error: "ENTER AT LEAST 2 NUMERIC READINGS" };
  }
  if (values.length > MAX_SPREAD_READINGS) {
    return { ok: false, error: `MAXIMUM ${MAX_SPREAD_READINGS} READINGS` };
  }
  for (const v of values) {
    if (!Number.isFinite(v)) {
      return { ok: false, error: "ENTER VALID NUMERIC READINGS" };
    }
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
  const spread = normalizeZero(cleanMax - cleanMin);
  const deltas = values.map((v) => normalizeZero(v - average));

  return {
    ok: true,
    count,
    sum: normalizeZero(sum),
    average,
    min: cleanMin,
    max: cleanMax,
    spread,
    deltas
  };
}

const DEFAULT_READINGS = ["10.20", "10.05", "10.35"] as const;

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "COMPUTES AVERAGE, MIN, MAX, SPREAD (MAX \u2212 MIN) & SIGNED \u0394 FROM AVG ACROSS 2\u201312 READINGS."
  );

  let readings: string[] = [...DEFAULT_READINGS];

  const ctrlRow = document.createElement("div");
  ctrlRow.className = "spread-ctrl-row";

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.id = "btn-spread-add";
  addBtn.className = "btn-primary";
  addBtn.textContent = "+ ADD READING";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.id = "btn-spread-reset";
  resetBtn.className = "btn-secondary";
  resetBtn.textContent = "RESET";
  ctrlRow.append(addBtn, resetBtn);

  const rowsStack = document.createElement("div");
  rowsStack.id = "spread-readings-list";
  rowsStack.className = "spread-rows-stack";
  shell.inputsEl.append(ctrlRow, rowsStack);

  let inputEls: HTMLInputElement[] = [];
  let deltaEls: HTMLSpanElement[] = [];

  const recalc = (): void => {
    addBtn.disabled = readings.length >= MAX_SPREAD_READINGS;
    const parsed = readings.map(parseSignedDecimal);

    if (parsed.some((v) => v === null)) {
      for (const dEl of deltaEls) dEl.textContent = "\u0394 ---";
      shell.setOutput({
        label: "ENTER NUMERIC VALUES FOR ALL ACTIVE READINGS",
        primary: "---",
        warning: true
      });
      shell.setFormula(
        "AVG = (\u03a3 X) / N   |   SPREAD = MAX \u2212 MIN   |   \u0394 = X \u2212 AVG",
        "AWAITING VALID NUMERIC READINGS"
      );
      return;
    }

    const res = computeSpreadStats(parsed as number[]);
    if (!res.ok) {
      for (const dEl of deltaEls) dEl.textContent = "\u0394 ---";
      shell.setOutput({ label: res.error, primary: "---", warning: true });
      shell.setFormula(
        "AVG = (\u03a3 X) / N   |   SPREAD = MAX \u2212 MIN   |   \u0394 = X \u2212 AVG",
        res.error
      );
      return;
    }

    res.deltas.forEach((d, idx) => {
      const tag = deltaEls[idx];
      if (tag) tag.textContent = `\u0394 ${formatSignedDelta(d, 4)}`;
    });

    shell.setOutput({
      label: `SUMMARY ACROSS ${res.count} READINGS`,
      primary: `AVG ${formatLeadingZero(res.average, 4)}   |   SPREAD ${formatLeadingZero(res.spread, 4)}`,
      secondary: [
        { label: "AVERAGE", value: formatLeadingZero(res.average, 4) },
        { label: "SPREAD (MAX \u2212 MIN)", value: formatLeadingZero(res.spread, 4) },
        { label: "MIN", value: formatLeadingZero(res.min, 4) },
        { label: "MAX", value: formatLeadingZero(res.max, 4) }
      ]
    });

    shell.setFormula(
      "AVG = (\u03a3 X) / N   |   SPREAD = MAX \u2212 MIN   |   \u0394 = X \u2212 AVG",
      `AVG = ${formatLeadingZero(res.sum, 4)} / ${res.count} = ${formatLeadingZero(res.average, 4)}   |   SPREAD = ${formatLeadingZero(res.max, 4)} \u2212 ${formatLeadingZero(res.min, 4)} = ${formatLeadingZero(res.spread, 4)}`
    );
  };

  const renderRows = (): void => {
    rowsStack.replaceChildren();
    inputEls = [];
    deltaEls = [];

    readings.forEach((val, idx) => {
      const row = document.createElement("div");
      row.className = "spread-reading-row";
      row.dataset.readingIndex = String(idx);

      const idxPill = document.createElement("span");
      idxPill.className = "spread-idx-pill";
      idxPill.textContent = `#${idx + 1}`;

      const inp = document.createElement("input");
      inp.type = "text";
      inp.inputMode = "text";
      inp.autocomplete = "off";
      inp.setAttribute("autocorrect", "off");
      inp.spellcheck = false;
      inp.id = `inp-spread-r-${idx + 1}`;
      inp.setAttribute("aria-label", `READING ${idx + 1}`);
      inp.placeholder = `READING #${idx + 1}`;
      inp.value = val;
      inp.addEventListener("input", () => {
        readings[idx] = inp.value;
        recalc();
      });

      const deltaTag = document.createElement("span");
      deltaTag.className = "spread-delta-tag";
      deltaTag.dataset.deltaIndex = String(idx);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-secondary btn-icon-sq";
      delBtn.setAttribute("aria-label", `REMOVE READING ${idx + 1}`);
      delBtn.textContent = "\u2715";
      delBtn.disabled = readings.length <= MIN_SPREAD_READINGS;
      delBtn.addEventListener("click", () => {
        if (readings.length <= MIN_SPREAD_READINGS) return;
        readings.splice(idx, 1);
        renderRows();
        recalc();
      });

      inputEls.push(inp);
      deltaEls.push(deltaTag);
      row.append(idxPill, inp, deltaTag, delBtn);
      rowsStack.appendChild(row);
    });
  };

  addBtn.addEventListener("click", () => {
    if (readings.length >= MAX_SPREAD_READINGS) return;
    readings.push("0");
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
