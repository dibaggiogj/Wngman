import { normalizeCbPanelHyphens, padAirbusGridColumn } from "@entities/loto-config/oem-formats";
import { getLotoConfig } from "@entities/loto-config/store";
import { getFleetManufacturerId, normalizeManufacturerId } from "@shared/config/fleets";

export interface SmartLotoOptions {
  readonly fleet?: string;
  readonly manufacturerId?: string;
}

export interface SmartLotoExtraction {
  readonly type: string;
  readonly location: string;
  readonly description: string;
  readonly panel?: string;
  readonly gridLoc?: string;
  readonly normalizedTranscript: string;
}

const BOEING_MULTIBAY_SUBPANELS: Readonly<Record<string, ReadonlySet<string>>> = {
  "6": new Set(["1", "2", "3", "4", "5"]),
  "18": new Set(["1", "2", "3"]),
  "91": new Set(["1", "2"]),
  "92": new Set(["1", "2"])
};

const GRID_WINDOW_LETTER_MAP: Readonly<Record<string, string>> = {
  A: "A",
  ALPHA: "A",
  ALFA: "A",
  B: "B",
  BRAVO: "B",
  BE: "B",
  BEE: "B",
  C: "C",
  CHARLIE: "C",
  SEE: "C",
  SEA: "C",
  D: "D",
  DELTA: "D",
  DEE: "D",
  E: "E",
  ECHO: "E",
  F: "F",
  FOXTROT: "F",
  G: "G",
  GOLF: "G",
  GEE: "G",
  H: "H",
  HOTEL: "H",
  I: "I",
  INDIA: "I",
  J: "J",
  JULIET: "J",
  JULIETT: "J",
  JAY: "J",
  K: "K",
  KILO: "K",
  KAY: "K",
  L: "L",
  LIMA: "L",
  M: "M",
  MIKE: "M",
  N: "N",
  NOVEMBER: "N",
  O: "O",
  OSCAR: "O",
  P: "P",
  PAPA: "P",
  PEE: "P",
  Q: "Q",
  QUEBEC: "Q",
  CUE: "Q",
  R: "R",
  ROMEO: "R",
  S: "S",
  SIERRA: "S",
  T: "T",
  TANGO: "T",
  TEE: "T",
  U: "U",
  UNIFORM: "U",
  V: "V",
  VICTOR: "V",
  VEE: "V",
  W: "W",
  WHISKEY: "W",
  X: "X",
  XRAY: "X",
  "X-RAY": "X",
  EX: "X",
  Y: "Y",
  YANKEE: "Y",
  Z: "Z",
  ZULU: "Z"
};

const GRID_WINDOW_DIGIT_MAP: Readonly<Record<string, string>> = {
  ZERO: "0",
  OH: "0",
  O: "0",
  ONE: "1",
  WON: "1",
  TWO: "2",
  TO: "2",
  TOO: "2",
  THREE: "3",
  TREE: "3",
  FOUR: "4",
  FOR: "4",
  FORE: "4",
  FOWER: "4",
  FIVE: "5",
  FIFE: "5",
  SIX: "6",
  SEVEN: "7",
  EIGHT: "8",
  ATE: "8",
  NINE: "9",
  NINER: "9",
  TEN: "10",
  ELEVEN: "11",
  TWELVE: "12",
  THIRTEEN: "13",
  FOURTEEN: "14",
  FIFTEEN: "15",
  SIXTEEN: "16",
  SEVENTEEN: "17",
  EIGHTEEN: "18",
  NINETEEN: "19",
  TWENTY: "20",
  THIRTY: "30",
  FORTY: "40",
  FIFTY: "50",
  SIXTY: "60",
  SEVENTY: "70",
  EIGHTY: "80",
  NINETY: "90"
};

const SPOKEN_TENS_VALUES: Readonly<Record<string, number>> = {
  TWENTY: 20,
  THIRTY: 30,
  FORTY: 40,
  FIFTY: 50,
  SIXTY: 60,
  SEVENTY: 70,
  EIGHTY: 80,
  NINETY: 90
};

const SPOKEN_ONES_VALUES: Readonly<Record<string, number>> = {
  "0": 0,
  ZERO: 0,
  OH: 0,
  "1": 1,
  ONE: 1,
  "2": 2,
  TWO: 2,
  "3": 3,
  THREE: 3,
  TREE: 3,
  "4": 4,
  FOUR: 4,
  FOWER: 4,
  "5": 5,
  FIVE: 5,
  FIFE: 5,
  "6": 6,
  SIX: 6,
  "7": 7,
  SEVEN: 7,
  "8": 8,
  EIGHT: 8,
  "9": 9,
  NINE: 9,
  NINER: 9
};

const HOMOPHONE_PREPOSITIONS = new Set(["TO", "TOO", "FOR", "FORE", "WON"]);
const GRID_FILLER_WORDS = new Set(["ROW", "COL", "COLUMN", "GRID"]);
const AIR_COND_NON_BUS_FOLLOWERS = new Set(["PACK", "PACKS", "BLEED", "DUCT"]);
const PHYSICAL_LOTO_DEVICE_TOKENS = new Set([
  "PIN",
  "PINS",
  "DOWNLOCK",
  "TAG",
  "TAGS",
  "TAGGED",
  "COLLAR",
  "COLLARS",
  "SLEEVE",
  "COVER",
  "GUARD",
  "SWITCH",
  "HANDLE",
  "LEVER",
  "VALVE",
  "SOV",
  "SHUTOFF"
]);

interface Stage1PanelMatch {
  readonly panel: string;
  readonly family: "BOEING" | "AIRBUS" | "CRJ" | "EMBRAER" | "NAMED_BUS";
  readonly startTokenIdx: number;
  readonly nextTokenIdx: number;
}

function resolveWindowDigit(tok: string): string | null {
  if (/^\d{1,3}$/.test(tok)) return tok;
  return GRID_WINDOW_DIGIT_MAP[tok] ?? null;
}

function resolveWindowLetter(tok: string): string | null {
  return GRID_WINDOW_LETTER_MAP[tok] ?? null;
}

function parseSmallSpokenInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d{1,3}$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  if (SPOKEN_ONES_VALUES[trimmed] !== undefined) return SPOKEN_ONES_VALUES[trimmed]!;
  const mapped = GRID_WINDOW_DIGIT_MAP[trimmed];
  return mapped ? Number.parseInt(mapped, 10) : null;
}

function normalizeSpokenPanelCompounds(text: string): string {
  let out = normalizeCbPanelHyphens(text)
    .replace(/\bCHARLIE\s+BRAVO\s+PAPA\b/g, "CBP")
    .replace(
      /\b(TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)(?:\s+|-)(1|2|3|4|5|6|7|8|9|ONE|TWO|THREE|TREE|FOUR|FOWER|FIVE|FIFE|SIX|SEVEN|EIGHT|NINE|NINER)\b/g,
      (_m, tensWord: string, onesWord: string) =>
        String((SPOKEN_TENS_VALUES[tensWord] ?? 0) + (SPOKEN_ONES_VALUES[onesWord] ?? 0))
    )
    .replace(
      /\b(TEN|ELEVEN|TWELVE|THIRTEEN|FOURTEEN|FIFTEEN|SIXTEEN|SEVENTEEN|EIGHTEEN|NINETEEN|TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)\b/g,
      (word) => GRID_WINDOW_DIGIT_MAP[word] ?? word
    );

  out = out.replace(
    /\b([1-9]|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\s+THOUSAND(?:\s+(?:AND\s+)?(\d{1,3}|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE))?\b/g,
    (_m, thRaw: string, remRaw?: string) => {
      const th = SPOKEN_ONES_VALUES[thRaw] ?? Number.parseInt(thRaw, 10);
      const rem = remRaw ? (parseSmallSpokenInt(remRaw) ?? 0) : 0;
      return String(th * 1000 + rem);
    }
  );

  out = out.replace(
    /\b([1-9]|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\s+HUNDRED(?:\s+(?:AND\s+)?(\d{1,2}|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE))?\b/g,
    (_m, hRaw: string, remRaw?: string) => {
      const h = SPOKEN_ONES_VALUES[hRaw] ?? Number.parseInt(hRaw, 10);
      const rem = remRaw ? (parseSmallSpokenInt(remRaw) ?? 0) : 0;
      return String(h * 100 + rem);
    }
  );

  return out
    .replace(
      /\b([1-9]|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\s+(?:OH|ZERO|0)\s+([0-9]|ZERO|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\b(?=\s+(?:VU|VIEW|V\.U\.|V\s+U)\b)/g,
      (_m, d1: string, d3: string) =>
        `${SPOKEN_ONES_VALUES[d1] ?? d1}0${SPOKEN_ONES_VALUES[d3] ?? d3}`
    )
    .replace(/\b(?:ONE|1)\s+(21|22|10|15)\b/g, "1$1");
}

interface GridWindowToken {
  readonly word: string;
  readonly rawEndOffset: number;
}

function buildGridWindowTokens(
  tokens: readonly string[],
  startIdx: number
): readonly GridWindowToken[] {
  const out: GridWindowToken[] = [];
  let offset = 0;
  while (startIdx + offset < tokens.length && out.length < 4) {
    const word = tokens[startIdx + offset]!;
    offset += 1;
    if (!GRID_FILLER_WORDS.has(word)) out.push({ word, rawEndOffset: offset });
  }
  return out;
}

function parseStage2PostPanelGrid(
  tokens: readonly string[],
  startIdx: number,
  family: Stage1PanelMatch["family"],
  mfrId: string
): { readonly gridLoc: string; readonly consumedCount: number } {
  const win = buildGridWindowTokens(tokens, startIdx);
  const e0 = win[0];
  const e1 = win[1];
  const e2 = win[2];
  if (!e0) return { gridLoc: "", consumedCount: 0 };

  const w0 = e0.word;
  const w1 = e1?.word ?? "";
  const w2 = e2?.word ?? "";
  const isAirbus = family === "AIRBUS" || mfrId === "AIRBUS";
  const padCol = (col: string): string => padAirbusGridColumn(col, isAirbus);

  const preEcb = /^(ECB|SSPC)-?(\d{1,3}[A-Z]?)$/.exec(w0);
  if (preEcb) return { gridLoc: `${preEcb[1]!}-${preEcb[2]!}`, consumedCount: e0.rawEndOffset };
  if (w0 === "ECB" || w0 === "SSPC") {
    const hasDash = w1 === "DASH" || w1 === "HYPHEN" || w1 === "-";
    const targetEntry = hasDash ? e2 : e1;
    const num = targetEntry ? resolveWindowDigit(targetEntry.word) : null;
    if (num && targetEntry)
      return { gridLoc: `${w0}-${num}`, consumedCount: targetEntry.rawEndOffset };
  }

  if (/^\d{1,2}[A-Z]{1,2}\d{1,3}[A-Z]?$/.test(w0)) {
    return { gridLoc: w0, consumedCount: e0.rawEndOffset };
  }

  const d0 = resolveWindowDigit(w0);
  const l1 = resolveWindowLetter(w1);
  const d2 = resolveWindowDigit(w2);
  if (d0 && /^\d$/.test(d0) && l1 && d2 && /^\d{1,2}$/.test(d2) && e2) {
    if (
      family === "CRJ" ||
      family === "NAMED_BUS" ||
      mfrId === "CRJ" ||
      mfrId === "BOMBARDIER_GA" ||
      mfrId === "TURBOPROP_COMM"
    ) {
      return { gridLoc: `${d0}${l1}${d2}`, consumedCount: e2.rawEndOffset };
    }
  }

  const preAlphaNum = /^([A-Z]{1,2})-?(\d{1,3}[A-Z]?)$/.exec(w0);
  if (preAlphaNum && w0 !== "115V" && w0 !== "28V") {
    return {
      gridLoc: `${preAlphaNum[1]!}${padCol(preAlphaNum[2]!)}`,
      consumedCount: e0.rawEndOffset
    };
  }

  const l0 = resolveWindowLetter(w0);
  if (l0) {
    if ((w1 === "OH" || w1 === "ZERO" || w1 === "0") && e2) {
      const trailingDigit = resolveWindowDigit(w2);
      if (trailingDigit && /^\d$/.test(trailingDigit) && !HOMOPHONE_PREPOSITIONS.has(w2)) {
        return { gridLoc: `${l0}0${trailingDigit}`, consumedCount: e2.rawEndOffset };
      }
    }
    const d1 = resolveWindowDigit(w1);
    if (d1 && e1) {
      const digit2 = e2 && !HOMOPHONE_PREPOSITIONS.has(w2) ? resolveWindowDigit(w2) : null;
      if (/^\d$/.test(d1) && e2 && digit2 && /^\d$/.test(digit2)) {
        return { gridLoc: `${l0}${d1}${digit2}`, consumedCount: e2.rawEndOffset };
      }
      return { gridLoc: `${l0}${padCol(d1)}`, consumedCount: e1.rawEndOffset };
    }
  }

  if (/^\d{1,2}[A-Z]$/.test(w0) && w0 !== "28V") {
    return { gridLoc: w0, consumedCount: e0.rawEndOffset };
  }
  if (d0 && /^\d{1,2}$/.test(d0) && l1 && e1) {
    return { gridLoc: `${d0}${l1}`, consumedCount: e1.rawEndOffset };
  }

  return { gridLoc: "", consumedCount: 0 };
}

function hit(
  panel: string,
  family: Stage1PanelMatch["family"],
  startTokenIdx: number,
  nextTokenIdx: number
): Stage1PanelMatch {
  return { panel, family, startTokenIdx, nextTokenIdx };
}

function detectPass1StructuredPanel(
  tokens: readonly string[],
  mfrId: string
): Stage1PanelMatch | null {
  for (let i = 0; i < tokens.length; i++) {
    const startIdx = i > 0 && tokens[i - 1] === "PANEL" ? i - 1 : i;
    const t0 = tokens[i]!;
    const t1 = tokens[i + 1] ?? "";
    const t2 = tokens[i + 2] ?? "";

    const vuFamily = mfrId === "TURBOPROP_COMM" ? "NAMED_BUS" : "AIRBUS";
    const preJoinedVu = /^(\d{2,4})VU$/.exec(t0);
    if (preJoinedVu) return hit(`${preJoinedVu[1]!}VU`, vuFamily, startIdx, i + 1);
    if (/^\d{2,4}$/.test(t0)) {
      if (t1 === "VU" || t1 === "VIEW" || t1 === "V.U.")
        return hit(`${t0}VU`, vuFamily, startIdx, i + 2);
      if (t1 === "V" && t2 === "U") return hit(`${t0}VU`, vuFamily, startIdx, i + 3);
    }

    const preJoinedCbp = /^CBP-?([1-6])$/.exec(t0);
    if (preJoinedCbp) return hit(`CBP-${preJoinedCbp[1]!}`, "CRJ", startIdx, i + 1);
    if (t0 === "CBP") {
      const hasDash = t1 === "DASH" || t1 === "HYPHEN" || t1 === "-";
      const bay = resolveWindowDigit(hasDash ? t2 : t1);
      if (bay && /^[1-6]$/.test(bay))
        return hit(`CBP-${bay}`, "CRJ", startIdx, i + (hasDash ? 3 : 2));
    }
    if (t0 === "C" && t1 === "B" && t2 === "P") {
      const bay = resolveWindowDigit(tokens[i + 3] ?? "");
      if (bay && /^[1-6]$/.test(bay)) return hit(`CBP-${bay}`, "CRJ", startIdx, i + 4);
    }

    const spdaJoined = /^SPDA-?([1-4])$/.exec(t0);
    if (spdaJoined) return hit(`SPDA${spdaJoined[1]!}`, "EMBRAER", startIdx, i + 1);
    if (t0 === "SPDA") {
      const bay = resolveWindowDigit(t1);
      if (bay && /^[1-4]$/.test(bay)) return hit(`SPDA${bay}`, "EMBRAER", startIdx, i + 2);
    }

    const preHyphenated = /^([PEJ])(\d{1,3})-(\d{1,2}[A-Z]?)$/.exec(t0);
    if (preHyphenated) {
      return hit(
        `${preHyphenated[1]!}${preHyphenated[2]!}-${preHyphenated[3]!}`,
        "BOEING",
        startIdx,
        i + 1
      );
    }

    let pPrefix = "";
    let pNum = "";
    let consumed = 0;
    const prePanel = /^([PEJ])(\d{1,3})$/.exec(t0);
    if (prePanel) {
      pPrefix = prePanel[1]!;
      pNum = prePanel[2]!;
      consumed = 1;
    } else if (t0 === "P" || t0 === "PAPA" || t0 === "E" || t0 === "J") {
      const d = resolveWindowDigit(t1);
      if (d && /^\d{1,3}$/.test(d)) {
        pPrefix = t0 === "PAPA" ? "P" : t0;
        pNum = d;
        consumed = 2;
      }
    }

    if (pPrefix && pNum) {
      const afterPanelIdx = i + consumed;
      const nextA = tokens[afterPanelIdx] ?? "";
      const nextB = tokens[afterPanelIdx + 1] ?? "";

      if (nextA === "DASH" || nextA === "HYPHEN" || nextA === "-") {
        const explicitBay = resolveWindowDigit(nextB);
        if (explicitBay && /^\d{1,2}$/.test(explicitBay)) {
          return hit(`${pPrefix}${pNum}-${explicitBay}`, "BOEING", startIdx, afterPanelIdx + 2);
        }
      }

      if (pPrefix === "P") {
        const allowedBays = BOEING_MULTIBAY_SUBPANELS[pNum];
        const candidateBay = resolveWindowDigit(nextA);
        if (allowedBays && candidateBay && allowedBays.has(candidateBay)) {
          const isPrepositionHomophone = HOMOPHONE_PREPOSITIONS.has(nextA);
          if (
            parseStage2PostPanelGrid(tokens, afterPanelIdx + 1, "BOEING", mfrId).consumedCount > 0
          ) {
            return hit(`P${pNum}-${candidateBay}`, "BOEING", startIdx, afterPanelIdx + 1);
          }
          if (parseStage2PostPanelGrid(tokens, afterPanelIdx, "BOEING", mfrId).consumedCount > 0) {
            return hit(`P${pNum}`, "BOEING", startIdx, afterPanelIdx);
          }
          if (!isPrepositionHomophone) {
            return hit(`P${pNum}-${candidateBay}`, "BOEING", startIdx, afterPanelIdx + 1);
          }
        }
      }

      return hit(`${pPrefix}${pNum}`, "BOEING", startIdx, afterPanelIdx);
    }
  }
  return null;
}

function detectPass2NamedBusPanel(
  tokens: readonly string[],
  mfrId: string
): Stage1PanelMatch | null {
  if (tokens.some((tok) => PHYSICAL_LOTO_DEVICE_TOKENS.has(tok))) return null;

  const isNamedBusFleet =
    mfrId === "EMBRAER" || mfrId === "EMBRAER_GA" || mfrId === "TURBOPROP_COMM";

  for (let i = 0; i < tokens.length; i++) {
    const precededByPanel = i > 0 && tokens[i - 1] === "PANEL";
    const startIdx = precededByPanel ? i - 1 : i;
    const t0 = tokens[i]!;
    const t1 = tokens[i + 1] ?? "";
    const t2 = tokens[i + 2] ?? "";

    if (
      (t0 === "LEFT" || t0 === "RIGHT" || t0 === "LH" || t0 === "RH") &&
      (t1 === "DC" || t1 === "AC")
    ) {
      if (AIR_COND_NON_BUS_FOLLOWERS.has(t2)) continue;
      const side = t0 === "LH" ? "LEFT" : t0 === "RH" ? "RIGHT" : t0;
      const hasBusOrPanel = t2 === "BUS" || t2 === "PANEL";
      const nextIdx = i + (hasBusOrPanel ? 3 : 2);
      const hasPostGrid =
        parseStage2PostPanelGrid(tokens, nextIdx, "NAMED_BUS", mfrId).consumedCount > 0;
      if (hasBusOrPanel || precededByPanel || hasPostGrid || isNamedBusFleet) {
        const suffix = t2 === "BUS" ? " BUS" : t2 === "PANEL" ? " PANEL" : "";
        return hit(`${side} ${t1}${suffix}`, "NAMED_BUS", startIdx, nextIdx);
      }
    }

    if ((t0 === "115V" || t0 === "28V") && (t1 === "AC" || t1 === "DC")) {
      const hasBus = t2 === "BUS" || t2 === "PANEL";
      return hit(
        t2 === "BUS" ? `${t0} ${t1} BUS` : `${t0} ${t1}`,
        "NAMED_BUS",
        startIdx,
        i + (hasBus ? 3 : 2)
      );
    }
    if (
      (t0 === "115" || t0 === "28") &&
      (t1 === "V" || t1 === "VOLT" || t1 === "VOLTS") &&
      (t2 === "AC" || t2 === "DC")
    ) {
      const t3 = tokens[i + 3] ?? "";
      const hasBus = t3 === "BUS" || t3 === "PANEL";
      return hit(
        t3 === "BUS" ? `${t0}V ${t2} BUS` : `${t0}V ${t2}`,
        "NAMED_BUS",
        startIdx,
        i + (hasBus ? 4 : 3)
      );
    }
    if ((t0 === "DC" || t0 === "AC") && (t1 === "BUS" || t1 === "PANEL")) {
      const busNum = resolveWindowDigit(t2);
      if (busNum && /^[1-4]$/.test(busNum))
        return hit(`${t0} ${t1} ${busNum}`, "NAMED_BUS", startIdx, i + 3);
      return hit(`${t0} ${t1}`, "NAMED_BUS", startIdx, i + 2);
    }
    if (t0 === "ESSENTIAL" && (t1 === "BUS" || t1 === "PANEL")) {
      return hit(`ESSENTIAL ${t1}`, "NAMED_BUS", startIdx, i + 2);
    }
    if (t0 === "AVIONICS") {
      const hasBusOrPanel = t1 === "BUS" || t1 === "PANEL";
      const nextIdx = i + (hasBusOrPanel ? 2 : 1);
      const hasPostGrid =
        parseStage2PostPanelGrid(tokens, nextIdx, "NAMED_BUS", mfrId).consumedCount > 0;
      if (hasBusOrPanel || precededByPanel || hasPostGrid) {
        const label =
          t1 === "BUS" ? "AVIONICS BUS" : t1 === "PANEL" ? "AVIONICS PANEL" : "AVIONICS";
        return hit(label, "NAMED_BUS", startIdx, nextIdx);
      }
    }
  }
  return null;
}

const SPOKEN_ZONE_PATTERNS: readonly { readonly re: RegExp; readonly zone: string }[] = [
  { re: /\bFWD\s+E\/E(?:\s+BAY)?\b/, zone: "FWD E/E" },
  { re: /\bMAIN\s+E\/E(?:\s+BAY)?\b/, zone: "MAIN E/E" },
  { re: /\bAFT\s+E\/E(?:\s+BAY)?\b/, zone: "AFT E/E" },
  { re: /\b(?:NLG|NOSE\s+GEAR|NOSE\s+W\/W)\b/, zone: "NLG" },
  { re: /\b(?:MLG|MAIN\s+GEAR|MAIN\s+W\/W)\b/, zone: "MLG" },
  { re: /(?:^|(?<=\s))(?:#1\s+ENG(?:INE)?|\b(?:LH|LEFT)\s+ENG(?:INE)?)\b/, zone: "#1 ENG" },
  { re: /(?:^|(?<=\s))(?:#2\s+ENG(?:INE)?|\b(?:RH|RIGHT)\s+ENG(?:INE)?)\b/, zone: "#2 ENG" },
  { re: /(?:^|(?<=\s))#3\s+ENG(?:INE)?\b/, zone: "#3 ENG" },
  { re: /(?:^|(?<=\s))#4\s+ENG(?:INE)?\b/, zone: "#4 ENG" },
  { re: /\b(?:APU|A\s+P\s+U)\b/, zone: "APU" },
  { re: /\b(?:FLT\s+DECK|FLIGHT\s+DECK|COCKPIT)\b/, zone: "FLT DECK" }
];

function resolveConfiguredTypeId(preferredId: string): string {
  const types = getLotoConfig().lotoTypes;
  const exact = types.find((t) => t.id === preferredId);
  if (exact) return exact.id;
  if (preferredId === "cb") {
    return types.find((t) => t.category === "cb")?.id ?? types[0]?.id ?? "cb";
  }
  return types.find((t) => t.category === "device")?.id ?? types[0]?.id ?? "cb";
}

function cleanStage3Description(rawDesc: string, fallback: string): string {
  const cleaned = rawDesc
    .replace(/^\s*(?:C\/B|BREAKER|PANEL)\b\s*/g, "")
    .replace(/^\s*[-:,]+\s*/, "")
    .replace(/\b(?:PULL|PULLED|OPEN|OPENED|INSTALL|INSTALLED)\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

export function parseSmartLotoNormalizedSpeech(
  normalized: string,
  options?: SmartLotoOptions
): SmartLotoExtraction {
  if (!normalized) {
    return {
      type: resolveConfiguredTypeId("cb"),
      location: "",
      description: "",
      normalizedTranscript: ""
    };
  }

  const mfrId =
    normalizeManufacturerId(options?.manufacturerId ?? "") ||
    getFleetManufacturerId(options?.fleet ?? "");

  const panelPrep = normalizeSpokenPanelCompounds(normalized);
  const tokens = panelPrep.split(/\s+/).filter(Boolean);

  const stage1 =
    detectPass1StructuredPanel(tokens, mfrId) ?? detectPass2NamedBusPanel(tokens, mfrId);
  if (stage1) {
    const stage2 = parseStage2PostPanelGrid(tokens, stage1.nextTokenIdx, stage1.family, mfrId);
    const beforeTokens = tokens.slice(0, stage1.startTokenIdx);
    const afterTokens = tokens.slice(stage1.nextTokenIdx + stage2.consumedCount);
    const rawDesc = [...beforeTokens, ...afterTokens].join(" ");
    const location = stage2.gridLoc ? `${stage1.panel} ${stage2.gridLoc}` : stage1.panel;

    return {
      type: resolveConfiguredTypeId("cb"),
      location,
      panel: stage1.panel,
      ...(stage2.gridLoc ? { gridLoc: stage2.gridLoc } : {}),
      description: cleanStage3Description(rawDesc, stage1.panel),
      normalizedTranscript: normalized
    };
  }

  let preferredType = "cb";
  if (/\b(?:PIN|PINS|DOWNLOCK|LOCK\s*PIN|RIG\s*PIN)\b/.test(normalized)) {
    preferredType = "pin";
  } else if (/\b(?:COLLAR|TAG|TAGS|TAGGED|SLEEVE|COVER|GUARD|RED\s+TAG)\b/.test(normalized)) {
    preferredType = "collar";
  } else if (/\b(?:VALVE|SOV|SHUTOFF)\b/.test(normalized)) {
    preferredType = "valve";
  } else if (/\b(?:SWITCH|HANDLE|LEVER|ISOLATION)\b/.test(normalized)) {
    preferredType = "switch";
  }

  let location = "";
  let descWorking = normalized;
  for (const cand of SPOKEN_ZONE_PATTERNS) {
    const match = cand.re.exec(normalized);
    if (match) {
      location = cand.zone;
      descWorking = normalized.replace(match[0], " ").replace(/\s+/g, " ").trim();
      break;
    }
  }

  return {
    type: resolveConfiguredTypeId(preferredType),
    location,
    description: cleanStage3Description(descWorking, normalized),
    normalizedTranscript: normalized
  };
}
