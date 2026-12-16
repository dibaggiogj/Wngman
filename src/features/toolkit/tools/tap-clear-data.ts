export type ThreadSystem = "imperial" | "metric";

export interface StandardDrillBit {
  readonly label: string;
  readonly decimalIn: number;
  readonly mm: number;
  readonly system: "us" | "metric";
}

export interface ThreadSpecEntry {
  readonly id: string;
  readonly label: string;
  readonly system: ThreadSystem;
  readonly series: "UNC" | "UNF" | "ISO COARSE" | "ISO FINE";
  readonly majorIn: number;
  readonly pitchIn: number;
  readonly tpi?: number;
  readonly majorMm: number;
  readonly pitchMm: number;
  readonly closeClearLabel: string;
  readonly closeClearIn: number;
  readonly freeClearLabel: string;
  readonly freeClearIn: number;
}

export interface TapClearCalculation {
  readonly thread: ThreadSpecEntry;
  readonly targetEngagementPct: number;
  readonly toughMaterial: boolean;
  readonly idealTapDrillIn: number;
  readonly idealTapDrillMm: number;
  readonly recommendedDrill: StandardDrillBit;
  readonly actualEngagementPct: number;
  readonly closeFit: { readonly label: string; readonly decimalIn: number; readonly mm: number };
  readonly freeFit: { readonly label: string; readonly decimalIn: number; readonly mm: number };
}

export const ASME_FULL_THREAD_FACTOR = 1.2990381;
export const STANDARD_TAP_ENGAGEMENT_PCT = 75;
export const TOUGH_MATERIAL_ENGAGEMENT_PCT = 60;

export const NUMBER_DRILLS_IN: readonly number[] = [
  0.228, 0.221, 0.213, 0.209, 0.2055, 0.204, 0.201, 0.199, 0.196, 0.1935,
  0.191, 0.189, 0.185, 0.182, 0.18, 0.177, 0.173, 0.1695, 0.166, 0.161,
  0.159, 0.157, 0.154, 0.152, 0.1495, 0.147, 0.144, 0.1405, 0.136, 0.1285,
  0.12, 0.116, 0.113, 0.111, 0.11, 0.1065, 0.104, 0.1015, 0.0995, 0.098,
  0.096, 0.0935, 0.089, 0.086, 0.082, 0.081, 0.0785, 0.076, 0.073, 0.07,
  0.067, 0.0635, 0.0595, 0.055, 0.052, 0.0465, 0.043, 0.042, 0.041, 0.04
];

export const LETTER_DRILLS_IN: readonly [string, number][] = [
  ["A", 0.234], ["B", 0.238], ["C", 0.242], ["D", 0.246], ["E", 0.25],
  ["F", 0.257], ["G", 0.261], ["H", 0.266], ["I", 0.272], ["J", 0.277],
  ["K", 0.281], ["L", 0.29], ["M", 0.295], ["N", 0.302], ["O", 0.316],
  ["P", 0.323], ["Q", 0.332], ["R", 0.339], ["S", 0.348], ["T", 0.358],
  ["U", 0.368], ["V", 0.377], ["W", 0.386], ["X", 0.397], ["Y", 0.404],
  ["Z", 0.413]
];

export function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function frac64Label(n64: number): string {
  const whole = Math.floor(n64 / 64);
  const rem = n64 % 64;
  if (rem === 0) return `${whole}"`;
  const g = gcd(rem, 64);
  const f = `${rem / g}/${64 / g}"`;
  return whole > 0 ? `${whole}-${f}` : f;
}

function buildUsDrillCatalog(): readonly StandardDrillBit[] {
  const out: StandardDrillBit[] = [];
  NUMBER_DRILLS_IN.forEach((dec, idx) => {
    out.push({ label: `#${idx + 1}`, decimalIn: dec, mm: dec * 25.4, system: "us" });
  });
  for (const [ltr, dec] of LETTER_DRILLS_IN) {
    out.push({ label: `LETTER ${ltr}`, decimalIn: dec, mm: dec * 25.4, system: "us" });
  }
  for (let n = 1; n <= 72; n += 1) {
    const dec = n / 64;
    out.push({ label: frac64Label(n), decimalIn: dec, mm: dec * 25.4, system: "us" });
  }
  return out.sort((a, b) => a.decimalIn - b.decimalIn);
}

function buildMetricDrillCatalog(): readonly StandardDrillBit[] {
  const out: StandardDrillBit[] = [];
  for (let tenths = 10; tenths <= 130; tenths += 1) {
    const mm = Number((tenths / 10).toFixed(2));
    out.push({ label: `${mm.toFixed(1)} MM`, decimalIn: mm / 25.4, mm, system: "metric" });
  }
  for (let q = 53; q <= 70; q += 1) {
    const mm = Number((q * 0.25).toFixed(2));
    const lbl = Number.isInteger(mm * 10) ? `${mm.toFixed(1)} MM` : `${mm.toFixed(2)} MM`;
    out.push({ label: lbl, decimalIn: mm / 25.4, mm, system: "metric" });
  }
  return out.sort((a, b) => a.mm - b.mm);
}

export const US_STANDARD_DRILLS = buildUsDrillCatalog();
export const METRIC_STANDARD_DRILLS = buildMetricDrillCatalog();

function imp(
  id: string,
  label: string,
  series: "UNC" | "UNF",
  majorIn: number,
  tpi: number,
  closeClearLabel: string,
  closeClearIn: number,
  freeClearLabel: string,
  freeClearIn: number
): ThreadSpecEntry {
  const pitchIn = 1 / tpi;
  return {
    id,
    label,
    system: "imperial",
    series,
    majorIn,
    pitchIn,
    tpi,
    majorMm: majorIn * 25.4,
    pitchMm: pitchIn * 25.4,
    closeClearLabel,
    closeClearIn,
    freeClearLabel,
    freeClearIn
  };
}

function met(
  id: string,
  label: string,
  series: "ISO COARSE" | "ISO FINE",
  majorMm: number,
  pitchMm: number,
  closeMm: number,
  freeMm: number
): ThreadSpecEntry {
  return {
    id,
    label,
    system: "metric",
    series,
    majorIn: majorMm / 25.4,
    pitchIn: pitchMm / 25.4,
    majorMm,
    pitchMm,
    closeClearLabel: `${closeMm.toFixed(1)} MM`,
    closeClearIn: closeMm / 25.4,
    freeClearLabel: `${freeMm.toFixed(1)} MM`,
    freeClearIn: freeMm / 25.4
  };
}

// Universal ASME B1.1 / B18.2.8 (#4-40 through 1"-14) & ISO 68-1 / ISO 273 (M3 through M16)
export const THREAD_CATALOG: readonly ThreadSpecEntry[] = [
  imp("4-40", "#4-40 UNC", "UNC", 0.112, 40, "#32", 0.116, "#30", 0.1285),
  imp("4-48", "#4-48 UNF", "UNF", 0.112, 48, "#32", 0.116, "#30", 0.1285),
  imp("6-32", "#6-32 UNC", "UNC", 0.138, 32, "#27", 0.144, "#25", 0.1495),
  imp("6-40", "#6-40 UNF", "UNF", 0.138, 40, "#27", 0.144, "#25", 0.1495),
  imp("8-32", "#8-32 UNC", "UNC", 0.164, 32, "#18", 0.1695, "#16", 0.177),
  imp("8-36", "#8-36 UNF", "UNF", 0.164, 36, "#18", 0.1695, "#16", 0.177),
  imp("10-24", "#10-24 UNC", "UNC", 0.19, 24, "#9", 0.196, "#7", 0.201),
  imp("10-32", "#10-32 UNF", "UNF", 0.19, 32, "#9", 0.196, "#7", 0.201),
  imp("1/4-20", "1/4\"-20 UNC", "UNC", 0.25, 20, "LETTER F", 0.257, "LETTER H", 0.266),
  imp("1/4-28", "1/4\"-28 UNF", "UNF", 0.25, 28, "LETTER F", 0.257, "LETTER H", 0.266),
  imp("5/16-18", "5/16\"-18 UNC", "UNC", 0.3125, 18, "LETTER P", 0.323, "LETTER Q", 0.332),
  imp("5/16-24", "5/16\"-24 UNF", "UNF", 0.3125, 24, "LETTER P", 0.323, "LETTER Q", 0.332),
  imp("3/8-16", "3/8\"-16 UNC", "UNC", 0.375, 16, "LETTER W", 0.386, "LETTER X", 0.397),
  imp("3/8-24", "3/8\"-24 UNF", "UNF", 0.375, 24, "LETTER W", 0.386, "LETTER X", 0.397),
  imp("7/16-14", "7/16\"-14 UNC", "UNC", 0.4375, 14, "29/64\"", 0.4531, "15/32\"", 0.4688),
  imp("7/16-20", "7/16\"-20 UNF", "UNF", 0.4375, 20, "29/64\"", 0.4531, "15/32\"", 0.4688),
  imp("1/2-13", "1/2\"-13 UNC", "UNC", 0.5, 13, "33/64\"", 0.5156, "17/32\"", 0.5312),
  imp("1/2-20", "1/2\"-20 UNF", "UNF", 0.5, 20, "33/64\"", 0.5156, "17/32\"", 0.5312),
  imp("9/16-12", "9/16\"-12 UNC", "UNC", 0.5625, 12, "37/64\"", 0.5781, "19/32\"", 0.5938),
  imp("9/16-18", "9/16\"-18 UNF", "UNF", 0.5625, 18, "37/64\"", 0.5781, "19/32\"", 0.5938),
  imp("5/8-11", "5/8\"-11 UNC", "UNC", 0.625, 11, "41/64\"", 0.6406, "21/32\"", 0.6562),
  imp("5/8-18", "5/8\"-18 UNF", "UNF", 0.625, 18, "41/64\"", 0.6406, "21/32\"", 0.6562),
  imp("3/4-10", "3/4\"-10 UNC", "UNC", 0.75, 10, "49/64\"", 0.7656, "25/32\"", 0.7812),
  imp("3/4-16", "3/4\"-16 UNF", "UNF", 0.75, 16, "49/64\"", 0.7656, "25/32\"", 0.7812),
  imp("7/8-9", "7/8\"-9 UNC", "UNC", 0.875, 9, "57/64\"", 0.8906, "29/32\"", 0.9062),
  imp("7/8-14", "7/8\"-14 UNF", "UNF", 0.875, 14, "57/64\"", 0.8906, "29/32\"", 0.9062),
  imp("1-8", "1\"-8 UNC", "UNC", 1.0, 8, "1-1/64\"", 1.0156, "1-1/32\"", 1.0312),
  imp("1-12", "1\"-12 UNF", "UNF", 1.0, 12, "1-1/64\"", 1.0156, "1-1/32\"", 1.0312),
  imp("1-14", "1\"-14 UNF", "UNF", 1.0, 14, "1-1/64\"", 1.0156, "1-1/32\"", 1.0312),

  met("M3x0.5", "M3 \u00d7 0.5", "ISO COARSE", 3, 0.5, 3.2, 3.4),
  met("M4x0.7", "M4 \u00d7 0.7", "ISO COARSE", 4, 0.7, 4.3, 4.5),
  met("M5x0.8", "M5 \u00d7 0.8", "ISO COARSE", 5, 0.8, 5.3, 5.5),
  met("M6x1.0", "M6 \u00d7 1.0", "ISO COARSE", 6, 1.0, 6.4, 6.6),
  met("M8x1.25", "M8 \u00d7 1.25", "ISO COARSE", 8, 1.25, 8.4, 9.0),
  met("M8x1.0", "M8 \u00d7 1.0 FINE", "ISO FINE", 8, 1.0, 8.4, 9.0),
  met("M10x1.5", "M10 \u00d7 1.5", "ISO COARSE", 10, 1.5, 10.5, 11.0),
  met("M10x1.25", "M10 \u00d7 1.25 FINE", "ISO FINE", 10, 1.25, 10.5, 11.0),
  met("M12x1.75", "M12 \u00d7 1.75", "ISO COARSE", 12, 1.75, 13.0, 13.5),
  met("M12x1.5", "M12 \u00d7 1.5 FINE", "ISO FINE", 12, 1.5, 13.0, 13.5),
  met("M14x2.0", "M14 \u00d7 2.0", "ISO COARSE", 14, 2.0, 15.0, 15.5),
  met("M16x2.0", "M16 \u00d7 2.0", "ISO COARSE", 16, 2.0, 17.0, 17.5),
  met("M16x1.5", "M16 \u00d7 1.5 FINE", "ISO FINE", 16, 1.5, 17.0, 17.5)
];

export function computeThreadEngagementPct(
  majorDia: number,
  drillDia: number,
  pitch: number
): number {
  if (pitch <= 0) return 0;
  return ((majorDia - drillDia) / (ASME_FULL_THREAD_FACTOR * pitch)) * 100;
}

export function calculateTapAndClearance(
  threadId: string,
  toughMaterial = false
): TapClearCalculation | null {
  const thread = THREAD_CATALOG.find((t) => t.id === threadId);
  if (!thread) return null;

  const targetEngagementPct = toughMaterial
    ? TOUGH_MATERIAL_ENGAGEMENT_PCT
    : STANDARD_TAP_ENGAGEMENT_PCT;

  const idealTapDrillIn =
    thread.majorIn - (targetEngagementPct / 100) * ASME_FULL_THREAD_FACTOR * thread.pitchIn;
  const idealTapDrillMm = idealTapDrillIn * 25.4;

  const pool = thread.system === "imperial" ? US_STANDARD_DRILLS : METRIC_STANDARD_DRILLS;
  let best = pool[0]!;
  let bestDiff = Math.abs(best.decimalIn - idealTapDrillIn);
  for (const candidate of pool) {
    if (candidate.decimalIn >= thread.majorIn) continue;
    const diff = Math.abs(candidate.decimalIn - idealTapDrillIn);
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }

  const actualEngagementPct =
    thread.system === "imperial"
      ? computeThreadEngagementPct(thread.majorIn, best.decimalIn, thread.pitchIn)
      : computeThreadEngagementPct(thread.majorMm, best.mm, thread.pitchMm);

  return {
    thread,
    targetEngagementPct,
    toughMaterial,
    idealTapDrillIn,
    idealTapDrillMm,
    recommendedDrill: best,
    actualEngagementPct,
    closeFit: {
      label: thread.closeClearLabel,
      decimalIn: thread.closeClearIn,
      mm: thread.closeClearIn * 25.4
    },
    freeFit: {
      label: thread.freeClearLabel,
      decimalIn: thread.freeClearIn,
      mm: thread.freeClearIn * 25.4
    }
  };
}
