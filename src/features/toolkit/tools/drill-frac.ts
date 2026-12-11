import {
  createFourPartToolShell,
  ensureLeadingZeroText
} from "../tool-shell";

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

// ASME B94.11M Wire Gauge Number Drills #1 (0.2280") through #60 (0.0400")
const NUMBER_DRILLS_IN: readonly number[] = [
  0.228, 0.221, 0.213, 0.209, 0.2055, 0.204, 0.201, 0.199, 0.196, 0.1935,
  0.191, 0.189, 0.185, 0.182, 0.18, 0.177, 0.173, 0.1695, 0.166, 0.161,
  0.159, 0.157, 0.154, 0.152, 0.1495, 0.147, 0.144, 0.1405, 0.136, 0.1285,
  0.12, 0.116, 0.113, 0.111, 0.11, 0.1065, 0.104, 0.1015, 0.0995, 0.098,
  0.096, 0.0935, 0.089, 0.086, 0.082, 0.081, 0.0785, 0.076, 0.073, 0.07,
  0.067, 0.0635, 0.0595, 0.055, 0.052, 0.0465, 0.043, 0.042, 0.041, 0.04
];

// ASME B94.11M Letter Drills A (0.2340") through Z (0.4130")
const LETTER_DRILLS_IN: readonly [string, number][] = [
  ["A", 0.234], ["B", 0.238], ["C", 0.242], ["D", 0.246], ["E", 0.25],
  ["F", 0.257], ["G", 0.261], ["H", 0.266], ["I", 0.272], ["J", 0.277],
  ["K", 0.281], ["L", 0.29], ["M", 0.295], ["N", 0.302], ["O", 0.316],
  ["P", 0.323], ["Q", 0.332], ["R", 0.339], ["S", 0.348], ["T", 0.358],
  ["U", 0.368], ["V", 0.377], ["W", 0.386], ["X", 0.397], ["Y", 0.404],
  ["Z", 0.413]
];

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function buildDrillFractionChart(): readonly DrillChartEntry[] {
  const entries: DrillChartEntry[] = [];

  for (let n = 1; n <= 64; n += 1) {
    const d = gcd(n, 64);
    const num = n / d;
    const den = 64 / d;
    const label = den === 1 ? `1"` : `${num}/${den}"`;
    const decimalIn = n / 64;
    entries.push({
      label,
      kind: "fraction",
      decimalIn,
      mm: decimalIn * 25.4
    });
  }

  NUMBER_DRILLS_IN.forEach((dec, idx) => {
    entries.push({
      label: `#${idx + 1}`,
      kind: "number",
      decimalIn: dec,
      mm: dec * 25.4
    });
  });

  for (const [letter, dec] of LETTER_DRILLS_IN) {
    entries.push({
      label: `LETTER ${letter}`,
      kind: "letter",
      decimalIn: dec,
      mm: dec * 25.4
    });
  }

  return entries.sort((a, b) => a.decimalIn - b.decimalIn);
}

export const DRILL_FRAC_CHART: readonly DrillChartEntry[] =
  buildDrillFractionChart();

function findNearest(
  list: readonly DrillChartEntry[],
  targetIn: number
): DrillChartEntry {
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

export function inspectDrillOrFractionQuery(
  rawQuery: string
): DrillQueryInspection {
  const q = rawQuery.trim().toUpperCase().replace(/\s+/g, " ");
  if (!q) return { result: null };

  // 1. Wire gauge #1..#60 & 2. Letter drill A..Z
  const exactResult = (queryNormalized: string, exact: DrillChartEntry): DrillQueryInspection => ({
    result: {
      queryNormalized,
      targetIn: exact.decimalIn,
      exactMatch: exact,
      nearestOverall: exact,
      nearestFraction: findNearest(
        DRILL_FRAC_CHART.filter((e) => e.kind === "fraction"),
        exact.decimalIn
      ),
      nearestDrill: exact,
      deltaIn: 0,
      deltaMm: 0
    }
  });

  const numDrillMatch = /^(?:#|NO\.?\s*|DRILL\s*)(\d{1,2})$/.exec(q);
  if (numDrillMatch) {
    const n = Number(numDrillMatch[1]!);
    if (n >= 1 && n <= 60) {
      return exactResult(
        `#${n}`,
        DRILL_FRAC_CHART.find((e) => e.kind === "number" && e.label === `#${n}`)!
      );
    }
    return { result: null, error: "WIRE GAUGE DRILL NUMBER MUST BE #1 THROUGH #60" };
  }

  const letterMatch = /^(?:LETTER\s+)?([A-Z])$/.exec(q);
  if (letterMatch) {
    const label = `LETTER ${letterMatch[1]!}`;
    return exactResult(
      label,
      DRILL_FRAC_CHART.find((e) => e.kind === "letter" && e.label === label)!
    );
  }

  // 3. Mixed fraction check ("1 1/4", "1-1/4", "1 1/4 IN")
  const mixedFracMatch = /^(\d+)(?:\s+|-)(\d+)\s*\/\s*(\d+)\s*(?:IN|")?$/.exec(q);
  if (mixedFracMatch) {
    return {
      result: null,
      error:
        "MIXED FRACTIONS (> 1\") EXCEED DRILL CHART RANGE (1/64\"–1\") — ENTER SIZE ≤ 1\""
    };
  }

  // 4. Proper fraction with optional IN / " suffix ("3/16", "3/16\"", "3/16 IN")
  const fracMatch = /^(\d+)\s*\/\s*(\d+)\s*(?:IN|")?$/.exec(q);
  let targetIn = Number.NaN;
  let queryNorm = q;

  if (fracMatch) {
    const num = Number(fracMatch[1]!);
    const den = Number(fracMatch[2]!);
    if (den <= 0 || num <= 0) {
      return { result: null, error: "FRACTION NUMERATOR & DENOMINATOR MUST BE > 0" };
    }
    if (num / den > 1.0001) {
      return {
        result: null,
        error: "FRACTION EXCEEDS 1\" DRILL CHART CEILING (1/64\"–1\")"
      };
    }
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
        const isAmbiguousZone =
          (dec > 1.0 && dec <= 1.5) ||
          (dec === 1.0 && bareDecMatch[1]!.includes("."));
        if (isAmbiguousZone) {
          return {
            result: null,
            error: `AMBIGUOUS 1.0–1.5 VALUE — APPEND IN (${ensureLeadingZeroText(bareDecMatch[1]!)} IN) OR MM (${ensureLeadingZeroText(bareDecMatch[1]!)} MM)`
          };
        }
        if (dec > 1.5) {
          targetIn = dec / 25.4;
          queryNorm = `${ensureLeadingZeroText(bareDecMatch[1]!)} MM`;
        } else {
          targetIn = dec;
          queryNorm = `${ensureLeadingZeroText(bareDecMatch[1]!)}"`;
        }
      }
    } else {
      return {
        result: null,
        error: "ENTER FRACTION (3/16), DECIMAL (0.1285), MM (4.8MM), #1–#60 OR A–Z"
      };
    }
  }

  if (!Number.isFinite(targetIn) || targetIn <= 0) {
    return { result: null };
  }

  const nearestOverall = findNearest(DRILL_FRAC_CHART, targetIn);
  const nearestFraction = findNearest(
    DRILL_FRAC_CHART.filter((e) => e.kind === "fraction"),
    targetIn
  );
  const nearestDrill = findNearest(
    DRILL_FRAC_CHART.filter((e) => e.kind !== "fraction"),
    targetIn
  );
  const deltaIn = nearestOverall.decimalIn - targetIn;
  const exactMatch = Math.abs(deltaIn) < 0.00005 ? nearestOverall : null;

  return {
    result: {
      queryNormalized: queryNorm,
      targetIn,
      exactMatch,
      nearestOverall,
      nearestFraction,
      nearestDrill,
      deltaIn,
      deltaMm: deltaIn * 25.4
    }
  };
}

export function lookupDrillOrFraction(rawQuery: string): DrillLookupResult | null {
  return inspectDrillOrFractionQuery(rawQuery).result;
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "CONVERTS & MATCHES US FRACTIONS (1/64\"–1\"), DECIMAL INCHES, MILLIMETERS, NUMBER (#1–#60) & LETTER (A–Z) DRILLS."
  );

  const searchGroup = document.createElement("div");
  searchGroup.className = "field-group";
  const lbl = document.createElement("label");
  lbl.htmlFor = "inp-tool-drill-query";
  lbl.textContent =
    "ENTER FRACTION (3/16), DECIMAL (0.1285), MM (4.8MM), # DRILL (#30) OR LETTER (F)";
  const input = document.createElement("input");
  input.type = "text";
  input.inputMode = "text";
  input.id = "inp-tool-drill-query";
  input.value = "#30";
  input.placeholder = "E.G., #30, #40, 3/16, 0.125, 3.2MM, F";
  input.autocomplete = "off";
  input.autocapitalize = "characters";
  input.setAttribute("autocorrect", "off");
  input.spellcheck = false;
  searchGroup.append(lbl, input);

  const chips = document.createElement("div");
  chips.className = "tool-chip-row";
  const presetBtns: [string, HTMLButtonElement][] = [];
  for (const preset of ["#40", "#30", "#21", "#10", "1/8", "3/16", "1/4"]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tool-chip-btn";
    btn.textContent = preset;
    btn.addEventListener("click", () => {
      input.value = preset;
      recalc();
    });
    presetBtns.push([preset.includes("/") ? `${preset}"` : preset, btn]);
    chips.appendChild(btn);
  }

  const tableWrap = document.createElement("div");
  tableWrap.className = "tool-ref-table-wrap";

  shell.inputsEl.append(searchGroup, chips);
  shell.rootEl.appendChild(tableWrap);

  const renderTable = (highlightLabel: string | null): void => {
    tableWrap.innerHTML = "";
    for (const row of DRILL_FRAC_CHART) {
      const div = document.createElement("div");
      const isMatch = highlightLabel === row.label;
      div.className = isMatch ? "tool-ref-row is-match" : "tool-ref-row";
      const c1 = document.createElement("span");
      c1.textContent = row.label;
      const c2 = document.createElement("span");
      c2.textContent = `${row.decimalIn.toFixed(4)}"`;
      const c3 = document.createElement("span");
      c3.textContent = `${row.mm.toFixed(3)} MM`;
      div.append(c1, c2, c3);
      tableWrap.appendChild(div);
    }
  };

  const recalc = (): void => {
    const inspected = inspectDrillOrFractionQuery(input.value);
    const res = inspected.result;
    const exactLbl = res?.exactMatch?.label ?? null;
    for (const [targetLbl, btn] of presetBtns) {
      btn.classList.toggle("active", exactLbl === targetLbl);
    }
    if (!res) {
      shell.setOutput({
        label: "DRILL / FRACTION MATCH",
        primary:
          inspected.error ??
          "ENTER FRACTION, DECIMAL, MM, #1–#60 OR A–Z",
        warning: true
      });
      shell.setFormula(
        "MM = IN × 25.4   |   64TH = ROUND(IN × 64) / 64",
        inspected.error ?? "AWAITING VALID DRILL OR SIZE QUERY"
      );
      renderTable(null);
      return;
    }

    const sign = res.deltaIn >= 0 ? "+" : "";
    shell.setOutput({
      label: res.exactMatch ? "EXACT CHART MATCH" : "NEAREST CHART MATCH",
      primary: `${res.nearestOverall.label} — ${res.nearestOverall.decimalIn.toFixed(4)}" (${res.nearestOverall.mm.toFixed(3)} MM)`,
      secondary: [
        {
          label: "QUERY SIZE",
          value: `${res.targetIn.toFixed(4)}" (${(res.targetIn * 25.4).toFixed(3)} MM)`
        },
        {
          label: "NEAREST 64TH",
          value: `${res.nearestFraction.label} (${res.nearestFraction.decimalIn.toFixed(4)}")`
        },
        {
          label: "NEAREST # / LETTER",
          value: `${res.nearestDrill.label} (${res.nearestDrill.decimalIn.toFixed(4)}")`
        },
        {
          label: "DELTA (CHART − INPUT)",
          value: `${sign}${res.deltaIn.toFixed(4)}" (${sign}${res.deltaMm.toFixed(3)} MM)`
        }
      ]
    });

    shell.setFormula(
      "1 IN = 25.4 MM   |   Δ = D_chart − D_query",
      `${res.targetIn.toFixed(4)}" × 25.4 = ${(res.targetIn * 25.4).toFixed(3)} MM   |   Δ = ${res.nearestOverall.decimalIn.toFixed(4)}" − ${res.targetIn.toFixed(4)}" = ${sign}${res.deltaIn.toFixed(4)}"`
    );

    renderTable(res.nearestOverall.label);
  };

  input.addEventListener("input", recalc);
  recalc();
}
