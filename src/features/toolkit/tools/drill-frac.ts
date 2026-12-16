import { normalizeSmartInputText } from "@shared/lib/format";
import {
  createClearableInputField,
  createFourPartToolShell,
  ensureLeadingZeroText,
  mkBtn,
  mkEl,
  setBtnActive
} from "../tool-shell";
import { US_STANDARD_DRILLS } from "./tap-clear-data";

export interface DrillChartEntry {
  readonly label: string;
  readonly kind: "fraction" | "number" | "letter";
  readonly decimalIn: number;
  readonly mm: number;
}

export interface DrillLookupResult {
  readonly queryNormalized: string;
  readonly targetIn: number;
  readonly exactMatch: DrillChartEntry | null;
  readonly nearestOverall: DrillChartEntry;
  readonly nearestFraction: DrillChartEntry;
  readonly nearestDrill: DrillChartEntry;
  readonly deltaIn: number;
  readonly deltaMm: number;
}

export interface DrillQueryInspection {
  readonly result: DrillLookupResult | null;
  readonly error?: string;
}

export const DRILL_FRAC_CHART: readonly DrillChartEntry[] = US_STANDARD_DRILLS
  .filter((d) => d.decimalIn <= 1.0001)
  .map((d): DrillChartEntry => ({
    label: d.label,
    kind: d.label.startsWith("#") ? "number" : d.label.startsWith("LETTER") ? "letter" : "fraction",
    decimalIn: d.decimalIn,
    mm: d.mm
  }));

const FRAC_ONLY_CHART = DRILL_FRAC_CHART.filter((e) => e.kind === "fraction");
const DRILL_ONLY_CHART = DRILL_FRAC_CHART.filter((e) => e.kind !== "fraction");

function findNearest(list: readonly DrillChartEntry[], targetIn: number): DrillChartEntry {
  let best = list[0]!;
  let bestDiff = Math.abs(best.decimalIn - targetIn);
  for (const item of list) {
    const diff = Math.abs(item.decimalIn - targetIn);
    if (diff < bestDiff) {
      best = item;
      bestDiff = diff;
    }
  }
  return best;
}

function buildDrillResult(queryNormalized: string, targetIn: number, forcedExact?: DrillChartEntry): DrillQueryInspection {
  const nearestOverall = forcedExact ?? findNearest(DRILL_FRAC_CHART, targetIn);
  const deltaIn = forcedExact ? 0 : nearestOverall.decimalIn - targetIn;
  return {
    result: {
      queryNormalized,
      targetIn,
      exactMatch: forcedExact ?? (Math.abs(deltaIn) < 0.00005 ? nearestOverall : null),
      nearestOverall,
      nearestFraction: findNearest(FRAC_ONLY_CHART, targetIn),
      nearestDrill: forcedExact ?? findNearest(DRILL_ONLY_CHART, targetIn),
      deltaIn,
      deltaMm: deltaIn * 25.4
    }
  };
}

export function inspectDrillOrFractionQuery(rawQuery: string): DrillQueryInspection {
  const q = normalizeSmartInputText(rawQuery, true).trim().toUpperCase().replace(/\s+/g, " ");
  if (!q) return { result: null };

  const numDrillMatch = /^(?:#|NO\.?\s*|DRILL\s*)(\d{1,2})$/.exec(q);
  if (numDrillMatch) {
    const n = Number(numDrillMatch[1]!);
    if (n >= 1 && n <= 60) {
      const exact = DRILL_FRAC_CHART.find((e) => e.kind === "number" && e.label === `#${n}`)!;
      return buildDrillResult(`#${n}`, exact.decimalIn, exact);
    }
    return { result: null, error: "DRILL # MUST BE #1\u2013#60" };
  }

  const letterMatch = /^(?:LETTER\s+)?([A-Z])$/.exec(q);
  if (letterMatch) {
    const label = `LETTER ${letterMatch[1]!}`;
    const exact = DRILL_FRAC_CHART.find((e) => e.kind === "letter" && e.label === label)!;
    return buildDrillResult(label, exact.decimalIn, exact);
  }

  if (/^(\d+)(?:\s+|-)(\d+)\s*\/\s*(\d+)\s*(?:IN|")?$/.test(q)) {
    return { result: null, error: "MIXED FRACTIONS EXCEED 1\" CHART RANGE" };
  }

  const fracMatch = /^(\d+)\s*\/\s*(\d+)\s*(?:IN|")?$/.exec(q);
  let targetIn = Number.NaN;
  let queryNorm = q;

  if (fracMatch) {
    const num = Number(fracMatch[1]!);
    const den = Number(fracMatch[2]!);
    if (den <= 0 || num <= 0) return { result: null, error: "FRACTION MUST BE > 0" };
    if (num / den > 1.0001) return { result: null, error: "FRACTION EXCEEDS 1\" CHART RANGE" };
    targetIn = num / den;
    queryNorm = `${num}/${den}"`;
  } else {
    const mmMatch = /^(\d+(?:\.\d+)?|\.\d+)\s*MM$/.exec(q);
    const inMatch = /^(\d+(?:\.\d+)?|\.\d+)\s*(?:IN|")$/.exec(q);
    const bareDecMatch = /^(\d+(?:\.\d+)?|\.\d+)$/.exec(q);

    if (mmMatch) {
      const mmVal = Number(mmMatch[1]!);
      if (Number.isFinite(mmVal) && mmVal > 0) {
        targetIn = mmVal / 25.4;
        queryNorm = `${ensureLeadingZeroText(mmMatch[1]!)} MM`;
      }
    } else if (inMatch) {
      const dec = Number(inMatch[1]!);
      if (Number.isFinite(dec) && dec > 0) {
        targetIn = dec;
        queryNorm = `${ensureLeadingZeroText(inMatch[1]!)}"`;
      }
    } else if (bareDecMatch) {
      const dec = Number(bareDecMatch[1]!);
      if (Number.isFinite(dec) && dec > 0) {
        const cleanTxt = ensureLeadingZeroText(bareDecMatch[1]!);
        if ((dec > 1.0 && dec <= 1.5) || (dec === 1.0 && bareDecMatch[1]!.includes("."))) {
          return { result: null, error: "AMBIGUOUS 1.0\u20131.5 \u2014 APPEND IN OR MM" };
        }
        if (dec > 1.5) {
          targetIn = dec / 25.4;
          queryNorm = `${cleanTxt} MM`;
        } else {
          targetIn = dec;
          queryNorm = `${cleanTxt}"`;
        }
      }
    } else {
      return { result: null, error: "ENTER FRACTION, DECIMAL, MM, #1\u2013#60 OR A\u2013Z" };
    }
  }

  if (!Number.isFinite(targetIn) || targetIn <= 0) return { result: null };
  return buildDrillResult(queryNorm, targetIn);
}

export function lookupDrillOrFraction(rawQuery: string): DrillLookupResult | null {
  return inspectDrillOrFractionQuery(rawQuery).result;
}

function findNeighbors(refIn: number): { readonly smaller: string; readonly larger: string } {
  let smaller: DrillChartEntry | null = null;
  let larger: DrillChartEntry | null = null;
  for (const e of DRILL_FRAC_CHART) {
    if (e.decimalIn < refIn - 0.00005) smaller = e;
    else if (e.decimalIn > refIn + 0.00005 && !larger) {
      larger = e;
      break;
    }
  }
  return {
    smaller: smaller ? `${smaller.label} (${smaller.decimalIn.toFixed(4)}")` : "NONE (< 1/64\")",
    larger: larger ? `${larger.label} (${larger.decimalIn.toFixed(4)}")` : "NONE (> 1\")"
  };
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "none" });

  const searchField = createClearableInputField({
    id: "inp-tool-drill-query",
    label: "DRILL OR SIZE",
    placeholder: "E.G. 3/16, 0.1285, 4.8MM, #30, F",
    clearId: "btn-drill-clear",
    onClear: () => recalc(),
    textInputMode: true
  });
  const input = searchField.inputEl;

  const chips = mkEl("div", "tool-grid-4x2");
  const presetBtns: [string, HTMLButtonElement][] = [];
  for (const preset of ["#40", "#30", "#21", "#10", "3/32", "1/8", "3/16", "1/4"]) {
    const btn = mkBtn("tool-chip-btn", preset, () => { input.value = preset; recalc(); });
    presetBtns.push([preset.includes("/") ? `${preset}"` : preset, btn]);
    chips.appendChild(btn);
  }

  const tableWrap = mkEl("div", "tool-ref-table-wrap");
  const stickyHead = mkEl("div", "tool-ref-row is-head");
  for (const col of ["SIZE", "IN", "MM"]) stickyHead.appendChild(mkEl("span", undefined, col));
  tableWrap.appendChild(stickyHead);

  const rowButtons = new Map<string, HTMLButtonElement>();
  for (const row of DRILL_FRAC_CHART) {
    const rowBtn = mkBtn("tool-ref-row", "", () => { input.value = row.label; recalc(); });
    rowBtn.dataset.drillLabel = row.label;
    for (const txt of [row.label, `${row.decimalIn.toFixed(4)}"`, `${row.mm.toFixed(3)} MM`]) {
      rowBtn.appendChild(mkEl("span", undefined, txt));
    }
    rowButtons.set(row.label, rowBtn);
    tableWrap.appendChild(rowBtn);
  }

  shell.inputsEl.append(searchField.wrapEl, chips);
  shell.rootEl.appendChild(tableWrap);

  const syncTableHighlight = (highlightLabel: string | null): void => {
    for (const [lbl, btn] of rowButtons.entries()) {
      const on = lbl === highlightLabel;
      btn.classList.toggle("is-match", on);
      if (on && typeof btn.scrollIntoView === "function") {
        btn.scrollIntoView({ block: "nearest" });
      }
    }
  };

  const recalc = (): void => {
    const raw = input.value.trim();
    const inspected = inspectDrillOrFractionQuery(raw);
    const res = inspected.result;
    const exactLbl = res?.exactMatch?.label ?? null;
    for (const [targetLbl, btn] of presetBtns) setBtnActive(btn, exactLbl === targetLbl);

    if (!raw) {
      shell.setOutput({ label: "DRILL / FRACTION MATCH", primary: "---", state: "idle" });
      syncTableHighlight(null);
      return;
    }
    if (!res) {
      shell.setOutput({
        label: "CHECK DRILL OR SIZE",
        primary: inspected.error ?? "ENTER FRACTION, DECIMAL, MM, #1\u2013#60 OR A\u2013Z",
        state: "caution"
      });
      syncTableHighlight(null);
      return;
    }

    const match = res.nearestOverall;
    const primaryStr = `${match.label} \u2014 ${match.decimalIn.toFixed(4)}" (${match.mm.toFixed(3)} MM)`;
    if (res.exactMatch) {
      const nb = findNeighbors(match.decimalIn);
      shell.setOutput({
        label: "EXACT CHART MATCH",
        primary: primaryStr,
        copyText: match.decimalIn.toFixed(4),
        secondary: [
          { label: "NEXT SMALLER", value: nb.smaller },
          { label: "NEXT LARGER", value: nb.larger }
        ]
      });
    } else {
      const nb = findNeighbors(res.targetIn);
      const isMmQuery = res.queryNormalized.endsWith("MM");
      const convStr = isMmQuery ? `${res.targetIn.toFixed(4)}"` : `${(res.targetIn * 25.4).toFixed(3)} MM`;
      const sign = res.deltaIn >= 0 ? "+" : "\u2212";
      shell.setOutput({
        label: `CLOSEST TO ${res.queryNormalized} (${convStr})`,
        primary: primaryStr,
        copyText: match.decimalIn.toFixed(4),
        secondary: [
          {
            label: "DELTA OVER/UNDER",
            value: `${sign}${Math.abs(res.deltaIn).toFixed(4)}" (${sign}${Math.abs(res.deltaMm).toFixed(3)} MM)`
          },
          {
            label: "NEAREST 64TH",
            value: `${res.nearestFraction.label} (${res.nearestFraction.decimalIn.toFixed(4)}")`
          },
          { label: "NEXT SMALLER", value: nb.smaller },
          { label: "NEXT LARGER", value: nb.larger }
        ]
      });
    }
    syncTableHighlight(match.label);
  };

  input.addEventListener("input", recalc);
  recalc();
}
