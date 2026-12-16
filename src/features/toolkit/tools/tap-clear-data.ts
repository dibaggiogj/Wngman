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

const NUMBER_DRILLS_IN: readonly number[] = [
  0.228, 0.221, 0.213, 0.209, 0.2055, 0.204, 0.201, 0.199, 0.196, 0.1935,
  0.191, 0.189, 0.185, 0.182, 0.18, 0.177, 0.173, 0.1695, 0.166, 0.161,
  0.159, 0.157, 0.154, 0.152, 0.1495, 0.147, 0.144, 0.1405, 0.136, 0.1285,
  0.12, 0.116, 0.113, 0.111, 0.11, 0.1065, 0.104, 0.1015, 0.0995, 0.098,
  0.096, 0.0935, 0.089, 0.086, 0.082, 0.081, 0.0785, 0.076, 0.073, 0.07,
  0.067, 0.0635, 0.0595, 0.055, 0.052, 0.0465, 0.043, 0.042, 0.041, 0.04
];

const LETTER_DRILLS_DEC: readonly number[] = [
  0.234, 0.238, 0.242, 0.246, 0.25, 0.257, 0.261, 0.266, 0.272, 0.277, 0.281, 0.29, 0.295,
  0.302, 0.316, 0.323, 0.332, 0.339, 0.348, 0.358, 0.368, 0.377, 0.386, 0.397, 0.404, 0.413
];

export function gcd(a: number, b: number): number {
  let x = Math.abs(a), y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x || 1;
}

function frac64Label(n64: number): string {
  const whole = Math.floor(n64 / 64), rem = n64 % 64;
  if (rem === 0) return `${whole}"`;
  const g = gcd(rem, 64), f = `${rem / g}/${64 / g}"`;
  return whole > 0 ? `${whole}-${f}` : f;
}

const mkDrill = (label: string, decimalIn: number, system: "us" | "metric", mm = decimalIn * 25.4): StandardDrillBit => ({
  label, decimalIn, mm, system
});

export const US_STANDARD_DRILLS: readonly StandardDrillBit[] = [
  ...NUMBER_DRILLS_IN.map((dec, idx) => mkDrill(`#${idx + 1}`, dec, "us")),
  ...LETTER_DRILLS_DEC.map((dec, idx) => mkDrill(`LETTER ${String.fromCharCode(65 + idx)}`, dec, "us")),
  ...Array.from({ length: 72 }, (_, i) => mkDrill(frac64Label(i + 1), (i + 1) / 64, "us"))
].sort((a, b) => a.decimalIn - b.decimalIn);

export const METRIC_STANDARD_DRILLS: readonly StandardDrillBit[] = [
  ...Array.from({ length: 121 }, (_, i) => {
    const mm = Number(((i + 10) / 10).toFixed(2));
    return mkDrill(`${mm.toFixed(1)} MM`, mm / 25.4, "metric", mm);
  }),
  ...Array.from({ length: 18 }, (_, i) => {
    const mm = Number(((i + 53) * 0.25).toFixed(2));
    return mkDrill(`${mm.toFixed(Number.isInteger(mm * 10) ? 1 : 2)} MM`, mm / 25.4, "metric", mm);
  })
].sort((a, b) => a.mm - b.mm);

const IMP_GROUPS = [
  "4|0.112|40,48|#32|0.116|#30|0.1285",
  "6|0.138|32,40|#27|0.144|#25|0.1495",
  "8|0.164|32,36|#18|0.1695|#16|0.177",
  "10|0.19|24,32|#9|0.196|#7|0.201",
  "1/4|0.25|20,28|LETTER F|0.257|LETTER H|0.266",
  "5/16|0.3125|18,24|LETTER P|0.323|LETTER Q|0.332",
  "3/8|0.375|16,24|LETTER W|0.386|LETTER X|0.397",
  "7/16|0.4375|14,20|29/64\"|0.4531|15/32\"|0.4688",
  "1/2|0.5|13,20|33/64\"|0.5156|17/32\"|0.5312",
  "9/16|0.5625|12,18|37/64\"|0.5781|19/32\"|0.5938",
  "5/8|0.625|11,18|41/64\"|0.6406|21/32\"|0.6562",
  "3/4|0.75|10,16|49/64\"|0.7656|25/32\"|0.7812",
  "7/8|0.875|9,14|57/64\"|0.8906|29/32\"|0.9062",
  "1|1|8,12,14|1-1/64\"|1.0156|1-1/32\"|1.0312"
];

const MET_GROUPS = [
  "3|0.5|3.2|3.4",
  "4|0.7|4.3|4.5",
  "5|0.8|5.3|5.5",
  "6|1.0|6.4|6.6",
  "8|1.25,1.0|8.4|9",
  "10|1.5,1.25|10.5|11",
  "12|1.75,1.5|13|13.5",
  "14|2.0|15|15.5",
  "16|2.0,1.5|17|17.5"
];

export const THREAD_CATALOG: readonly ThreadSpecEntry[] = [
  ...IMP_GROUPS.flatMap((g): ThreadSpecEntry[] => {
    const [sz = "", maj = "0", tpis = "", cLbl = "", cIn = "0", fLbl = "", fIn = "0"] = g.split("|");
    const majorIn = Number(maj);
    const dispSz = sz.includes("/") || sz === "1" ? `${sz}"` : `#${sz}`;
    return tpis.split(",").map((tpiS, idx) => {
      const tpi = Number(tpiS);
      const pitchIn = 1 / tpi;
      const series = idx === 0 ? "UNC" : "UNF";
      return {
        id: `${sz}-${tpiS}`,
        label: `${dispSz}-${tpiS} ${series}`,
        system: "imperial",
        series,
        majorIn,
        pitchIn,
        tpi,
        majorMm: majorIn * 25.4,
        pitchMm: pitchIn * 25.4,
        closeClearLabel: cLbl,
        closeClearIn: Number(cIn),
        freeClearLabel: fLbl,
        freeClearIn: Number(fIn)
      };
    });
  }),
  ...MET_GROUPS.flatMap((g): ThreadSpecEntry[] => {
    const [maj = "0", pits = "", cMmS = "0", fMmS = "0"] = g.split("|");
    const majorMm = Number(maj);
    const closeMm = Number(cMmS);
    const freeMm = Number(fMmS);
    return pits.split(",").map((pitS, idx) => {
      const pitchMm = Number(pitS);
      const fine = idx > 0;
      return {
        id: `M${maj}x${pitS}`,
        label: `M${maj} \u00d7 ${pitS}${fine ? " FINE" : ""}`,
        system: "metric",
        series: fine ? "ISO FINE" : "ISO COARSE",
        majorIn: majorMm / 25.4,
        pitchIn: pitchMm / 25.4,
        majorMm,
        pitchMm,
        closeClearLabel: `${closeMm.toFixed(1)} MM`,
        closeClearIn: closeMm / 25.4,
        freeClearLabel: `${freeMm.toFixed(1)} MM`,
        freeClearIn: freeMm / 25.4
      };
    });
  })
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
