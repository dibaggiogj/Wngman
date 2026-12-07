import { createFourPartToolShell } from "../tool-shell";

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

export function lookupDrillOrFraction(rawQuery: string): DrillLookupResult | null {
  const q = rawQuery.trim().toUpperCase();
  if (!q) return null;

  // 1. Wire gauge #1..#60 (e.g., "#30", "#40", "NO 30", "DRILL 30")
  const numDrillMatch = /^(?:#|NO\.?\s*|DRILL\s*)(\d{1,2})$/.exec(q);
  if (numDrillMatch) {
    const n = Number.parseInt(numDrillMatch[1]!, 10);
    if (n >= 1 && n <= 60) {
      const exact = DRILL_FRAC_CHART.find(
        (e) => e.kind === "number" && e.label === `#${n}`
      )!;
      const frac = findNearest(
        DRILL_FRAC_CHART.filter((e) => e.kind === "fraction"),
        exact.decimalIn
      );
      return {
        queryNormalized: `#${n}`,
        targetIn: exact.decimalIn,
        exactMatch: exact,
        nearestOverall: exact,
        nearestFraction: frac,
        nearestDrill: exact,
        deltaIn: 0,
        deltaMm: 0
      };
    }
  }

  // 2. Letter drill A..Z (e.g., "F", "LETTER F")
  const letterMatch = /^(?:LETTER\s+)?([A-Z])$/.exec(q);
  if (letterMatch) {
    const letter = letterMatch[1]!;
    const exact = DRILL_FRAC_CHART.find(
      (e) => e.kind === "letter" && e.label === `LETTER ${letter}`
    )!;
    const frac = findNearest(
      DRILL_FRAC_CHART.filter((e) => e.kind === "fraction"),
      exact.decimalIn
    );
    return {
      queryNormalized: `LETTER ${letter}`,
      targetIn: exact.decimalIn,
      exactMatch: exact,
      nearestOverall: exact,
      nearestFraction: frac,
      nearestDrill: exact,
      deltaIn: 0,
      deltaMm: 0
    };
  }

  // 3. Fraction (e.g. "3/16", "3/16\"")
  const fracMatch = /^(\d+)\s*\/\s*(\d+)\s*"?$/.exec(q);
  let targetIn = Number.NaN;
  let queryNorm = q;

  if (fracMatch) {
    const num = Number.parseInt(fracMatch[1]!, 10);
    const den = Number.parseInt(fracMatch[2]!, 10);
    if (den > 0 && num > 0) {
      targetIn = num / den;
      queryNorm = `${num}/${den}"`;
    }
  } else if (q.endsWith("MM")) {
    const mmVal = Number.parseFloat(q.slice(0, -2).trim());
    if (Number.isFinite(mmVal) && mmVal > 0) {
      targetIn = mmVal / 25.4;
      queryNorm = `${mmVal} MM`;
    }
  } else {
    const cleaned = q.replace(/(?:IN|")$/i, "").trim();
    const dec = Number.parseFloat(cleaned);
    if (Number.isFinite(dec) && dec > 0) {
      // Treat values > 1.5 without unit suffix as millimeters for mechanic convenience
      if (dec > 1.5 && !q.includes("IN") && !q.includes('"')) {
        targetIn = dec / 25.4;
        queryNorm = `${dec} MM`;
      } else {
        targetIn = dec;
        queryNorm = `${dec}"`;
      }
    }
  }

  if (!Number.isFinite(targetIn) || targetIn <= 0) {
    return null;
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
  const exactMatch =
    Math.abs(deltaIn) < 0.00005 ? nearestOverall : null;

  return {
    queryNormalized: queryNorm,
    targetIn,
    exactMatch,
    nearestOverall,
    nearestFraction,
    nearestDrill,
    deltaIn,
    deltaMm: deltaIn * 25.4
  };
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
    "ENTER FRACTION (3/16), DECIMAL (.1285), MM (4.8MM), # DRILL (#30) OR LETTER (F)";
  const input = document.createElement("input");
  input.type = "text";
  input.id = "inp-tool-drill-query";
  input.value = "#30";
  input.placeholder = "E.G., #30, #40, 3/16, 0.125, 3.2MM, F";
  input.autocomplete = "off";
  searchGroup.append(lbl, input);

  const chips = document.createElement("div");
  chips.className = "tool-chip-row";
  for (const preset of ["#40", "#30", "#21", "#10", "1/8", "3/16", "1/4"]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tool-chip-btn";
    btn.textContent = preset;
    btn.addEventListener("click", () => {
      input.value = preset;
      recalc();
    });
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
    const res = lookupDrillOrFraction(input.value);
    if (!res) {
      shell.setOutput({
        label: "DRILL / FRACTION MATCH",
        primary: "ENTER FRACTION, DECIMAL, MM, #1–#60 OR A–Z",
        warning: true
      });
      shell.setFormula(
        "MM = IN × 25.4   |   64TH = ROUND(IN × 64) / 64",
        "AWAITING VALID DRILL OR SIZE QUERY"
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
