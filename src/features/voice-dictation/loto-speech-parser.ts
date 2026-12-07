import { getLotoConfig } from "@entities/loto-config/store";
import {
  getFleetManufacturerId,
  normalizeManufacturerId
} from "@shared/config/fleets";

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

/**
 * Known multi-bay Boeing electrical panels permitted to auto-hyphenate without
 * a spoken "DASH" (preserving standalone panels such as P11, P61, P110).
 */
const BOEING_MULTIBAY_SUBPANELS: Readonly<Record<string, ReadonlySet<string>>> = {
  "6": new Set(["1", "2", "3", "4", "5"]),
  "18": new Set(["1", "2", "3"]),
  "91": new Set(["1", "2"]),
  "92": new Set(["1", "2"])
};

/**
 * Scoped strictly to Stage 2 (Post-Panel Grid Window) so ordinary NOTEPAD,
 * SHIFT CHAT, and Stage 3 LOTO descriptions are never mangled.
 */
const GRID_WINDOW_LETTER_MAP: Readonly<Record<string, string>> = {
  A: "A", ALPHA: "A", ALFA: "A",
  B: "B", BRAVO: "B", BE: "B", BEE: "B",
  C: "C", CHARLIE: "C", SEE: "C", SEA: "C",
  D: "D", DELTA: "D", DEE: "D",
  E: "E", ECHO: "E",
  F: "F", FOXTROT: "F",
  G: "G", GOLF: "G", GEE: "G",
  H: "H", HOTEL: "H",
  I: "I", INDIA: "I",
  J: "J", JULIET: "J", JULIETT: "J", JAY: "J",
  K: "K", KILO: "K", KAY: "K",
  L: "L", LIMA: "L",
  M: "M", MIKE: "M",
  N: "N", NOVEMBER: "N",
  O: "O", OSCAR: "O",
  P: "P", PAPA: "P", PEE: "P",
  Q: "Q", QUEBEC: "Q", CUE: "Q",
  R: "R", ROMEO: "R",
  S: "S", SIERRA: "S",
  T: "T", TANGO: "T", TEE: "T",
  U: "U", UNIFORM: "U",
  V: "V", VICTOR: "V", VEE: "V",
  W: "W", WHISKEY: "W",
  X: "X", XRAY: "X", "X-RAY": "X", EX: "X",
  Y: "Y", YANKEE: "Y",
  Z: "Z", ZULU: "Z"
};

const GRID_WINDOW_DIGIT_MAP: Readonly<Record<string, string>> = {
  ZERO: "0", OH: "0", O: "0",
  ONE: "1", WON: "1",
  TWO: "2", TO: "2", TOO: "2",
  THREE: "3", TREE: "3",
  FOUR: "4", FOR: "4", FORE: "4", FOWER: "4",
  FIVE: "5", FIFE: "5",
  SIX: "6",
  SEVEN: "7",
  EIGHT: "8", ATE: "8",
  NINE: "9", NINER: "9",
  TEN: "10", ELEVEN: "11", TWELVE: "12",
  THIRTEEN: "13", FOURTEEN: "14", FIFTEEN: "15",
  SIXTEEN: "16", SEVENTEEN: "17", EIGHTEEN: "18",
  NINETEEN: "19", TWENTY: "20", THIRTY: "30"
};

const HOMOPHONE_PREPOSITIONS = new Set(["TO", "TOO", "FOR", "FORE", "WON"]);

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

function normalizeSpokenPanelCompounds(text: string): string {
  return text
    .replace(/\b(?:ONE|1)\s+(?:HUNDRED\s+)?TWENTY\s+1\b/g, "121")
    .replace(/\b(?:ONE|1)\s+(?:HUNDRED\s+)?TWENTY\s+2\b/g, "122")
    .replace(/\b(?:ONE|1)\s+(?:HUNDRED\s+)?10\b|\bONE\s+TEN\b/g, "110")
    .replace(/\b(?:ONE|1)\s+FIFTEEN\b/g, "115")
    .replace(/\bFORTY\s+9\b/g, "49")
    .replace(/\bSIXTY\s+1\b/g, "61")
    .replace(/\bNINETY\s+1\b/g, "91")
    .replace(/\bNINETY\s+2\b/g, "92")
    .replace(/\bTWENTY\s+8\b/g, "28")
    .replace(/\bTWENTY\s+3\b/g, "23")
    .replace(/\bEIGHTEEN\b/g, "18");
}

function parseStage2PostPanelGrid(
  tokens: readonly string[],
  startIdx: number,
  family: Stage1PanelMatch["family"],
  mfrId: string
): { readonly gridLoc: string; readonly consumedCount: number } {
  const w0 = tokens[startIdx] ?? "";
  const w1 = tokens[startIdx + 1] ?? "";
  const w2 = tokens[startIdx + 2] ?? "";
  if (!w0) return { gridLoc: "", consumedCount: 0 };

  const padAirbusCol = (col: string): string => {
    const isAirbus = family === "AIRBUS" || mfrId === "AIRBUS";
    return isAirbus && /^\d$/.test(col) ? `0${col}` : col;
  };

  // A. Embraer ECB / SSPC module coordinate ("ECB-12", "ECB 12", "SSPC 4")
  const preEcb = /^(ECB|SSPC)-?(\d{1,3}[A-Z]?)$/.exec(w0);
  if (preEcb) {
    return { gridLoc: `${preEcb[1]!}-${preEcb[2]!}`, consumedCount: 1 };
  }
  if (w0 === "ECB" || w0 === "SSPC") {
    const hasDash = w1 === "DASH" || w1 === "HYPHEN" || w1 === "-";
    const num = resolveWindowDigit(hasDash ? w2 : w1);
    if (num) {
      return { gridLoc: `${w0}-${num}`, consumedCount: hasDash ? 3 : 2 };
    }
  }

  // B. Pre-joined 3-part CRJ / Dash 8 grid ("5E5", "3A2")
  if (/^\d{1,2}[A-Z]{1,2}\d{1,3}[A-Z]?$/.test(w0)) {
    return { gridLoc: w0, consumedCount: 1 };
  }

  // C. Spoken 3-part CRJ / Dash 8 grid ("5 echo 5", "3 alpha 2")
  const d0 = resolveWindowDigit(w0);
  const l1 = resolveWindowLetter(w1);
  const d2 = resolveWindowDigit(w2);
  if (d0 && /^\d$/.test(d0) && l1 && d2 && /^\d{1,2}$/.test(d2)) {
    if (
      family === "CRJ" ||
      family === "NAMED_BUS" ||
      mfrId === "CRJ" ||
      mfrId === "BOMBARDIER_GA" ||
      mfrId === "TURBOPROP_COMM"
    ) {
      return { gridLoc: `${d0}${l1}${d2}`, consumedCount: 3 };
    }
  }

  // D. Pre-joined 2-part letter-first grid ("B5", "D7" -> "D07" on Airbus, "A03")
  const preAlphaNum = /^([A-Z]{1,2})-?(\d{1,3}[A-Z]?)$/.exec(w0);
  if (preAlphaNum && w0 !== "115V" && w0 !== "28V") {
    return {
      gridLoc: `${preAlphaNum[1]!}${padAirbusCol(preAlphaNum[2]!)}`,
      consumedCount: 1
    };
  }

  // E. Spoken letter-first grid ("bravo 5" -> "B5", "D 7" -> "D07", "alpha oh 3" -> "A03")
  const l0 = resolveWindowLetter(w0);
  if (l0) {
    if ((w1 === "OH" || w1 === "ZERO" || w1 === "0") && w2) {
      const trailingDigit = resolveWindowDigit(w2);
      if (trailingDigit && /^\d$/.test(trailingDigit)) {
        return { gridLoc: `${l0}0${trailingDigit}`, consumedCount: 3 };
      }
    }
    const d1 = resolveWindowDigit(w1);
    if (d1) {
      return { gridLoc: `${l0}${padAirbusCol(d1)}`, consumedCount: 2 };
    }
  }

  // F. Pre-joined or spoken numeric-first 2-part grid ("5B", "5 bravo")
  if (/^\d{1,2}[A-Z]$/.test(w0) && w0 !== "28V") {
    return { gridLoc: w0, consumedCount: 1 };
  }
  if (d0 && /^\d{1,2}$/.test(d0) && l1) {
    return { gridLoc: `${d0}${l1}`, consumedCount: 2 };
  }

  return { gridLoc: "", consumedCount: 0 };
}

function detectStage1Panel(
  tokens: readonly string[],
  mfrId: string
): Stage1PanelMatch | null {
  for (let i = 0; i < tokens.length; i++) {
    const startIdx = i > 0 && tokens[i - 1] === "PANEL" ? i - 1 : i;
    const t0 = tokens[i]!;
    const t1 = tokens[i + 1] ?? "";
    const t2 = tokens[i + 2] ?? "";

    // 1. Airbus / ATR VU panels ("49VU", "49 VU", "49 V U", "121 VIEW")
    const vuFamily = mfrId === "TURBOPROP_COMM" ? "NAMED_BUS" : "AIRBUS";
    const preJoinedVu = /^(\d{2,4})VU$/.exec(t0);
    if (preJoinedVu) {
      return { panel: `${preJoinedVu[1]!}VU`, family: vuFamily, startTokenIdx: startIdx, nextTokenIdx: i + 1 };
    }
    if (/^\d{2,4}$/.test(t0)) {
      if (t1 === "VU" || t1 === "VIEW" || t1 === "V.U.") {
        return { panel: `${t0}VU`, family: vuFamily, startTokenIdx: startIdx, nextTokenIdx: i + 2 };
      }
      if (t1 === "V" && t2 === "U") {
        return { panel: `${t0}VU`, family: vuFamily, startTokenIdx: startIdx, nextTokenIdx: i + 3 };
      }
    }

    // 2. CRJ / Bombardier / Dash 8 CBP panels ("CBP-2", "CBP 2", "C B P 2")
    const preJoinedCbp = /^CBP-?([1-6])$/.exec(t0);
    if (preJoinedCbp) {
      return { panel: `CBP-${preJoinedCbp[1]!}`, family: "CRJ", startTokenIdx: startIdx, nextTokenIdx: i + 1 };
    }
    if (t0 === "CBP") {
      const hasDash = t1 === "DASH" || t1 === "HYPHEN" || t1 === "-";
      const bay = resolveWindowDigit(hasDash ? t2 : t1);
      if (bay && /^[1-6]$/.test(bay)) {
        return { panel: `CBP-${bay}`, family: "CRJ", startTokenIdx: startIdx, nextTokenIdx: i + (hasDash ? 3 : 2) };
      }
    }
    if (t0 === "C" && t1 === "B" && t2 === "P") {
      const bay = resolveWindowDigit(tokens[i + 3] ?? "");
      if (bay && /^[1-6]$/.test(bay)) {
        return { panel: `CBP-${bay}`, family: "CRJ", startTokenIdx: startIdx, nextTokenIdx: i + 4 };
      }
    }

    // 3. Embraer SPDA panels ("SPDA1", "SPDA 1")
    const spdaJoined = /^SPDA-?([1-4])$/.exec(t0);
    if (spdaJoined) {
      return { panel: `SPDA${spdaJoined[1]!}`, family: "EMBRAER", startTokenIdx: startIdx, nextTokenIdx: i + 1 };
    }
    if (t0 === "SPDA") {
      const bay = resolveWindowDigit(t1);
      if (bay && /^[1-4]$/.test(bay)) {
        return { panel: `SPDA${bay}`, family: "EMBRAER", startTokenIdx: startIdx, nextTokenIdx: i + 2 };
      }
    }

    // 4. Named Bus Panels (Embraer / Dash 8 / ATR: LEFT DC, RIGHT DC, 115V AC, 28V DC, AVIONICS)
    if ((t0 === "LEFT" || t0 === "RIGHT" || t0 === "LH" || t0 === "RH") && (t1 === "DC" || t1 === "AC")) {
      const side = t0 === "LH" ? "LEFT" : t0 === "RH" ? "RIGHT" : t0;
      const hasBus = t2 === "BUS";
      return { panel: hasBus ? `${side} ${t1} BUS` : `${side} ${t1}`, family: "NAMED_BUS", startTokenIdx: startIdx, nextTokenIdx: i + (hasBus ? 3 : 2) };
    }
    if ((t0 === "115V" || t0 === "28V") && (t1 === "AC" || t1 === "DC")) {
      const hasBus = t2 === "BUS";
      return { panel: hasBus ? `${t0} ${t1} BUS` : `${t0} ${t1}`, family: "NAMED_BUS", startTokenIdx: startIdx, nextTokenIdx: i + (hasBus ? 3 : 2) };
    }
    if ((t0 === "115" || t0 === "28") && (t1 === "V" || t1 === "VOLT" || t1 === "VOLTS") && (t2 === "AC" || t2 === "DC")) {
      const hasBus = tokens[i + 3] === "BUS";
      return { panel: hasBus ? `${t0}V ${t2} BUS` : `${t0}V ${t2}`, family: "NAMED_BUS", startTokenIdx: startIdx, nextTokenIdx: i + (hasBus ? 4 : 3) };
    }
    if ((t0 === "DC" || t0 === "AC") && t1 === "BUS") {
      const busNum = resolveWindowDigit(t2);
      if (busNum && /^[1-4]$/.test(busNum)) {
        return { panel: `${t0} BUS ${busNum}`, family: "NAMED_BUS", startTokenIdx: startIdx, nextTokenIdx: i + 3 };
      }
      return { panel: `${t0} BUS`, family: "NAMED_BUS", startTokenIdx: startIdx, nextTokenIdx: i + 2 };
    }
    if (t0 === "ESSENTIAL" && t1 === "BUS") {
      return { panel: "ESSENTIAL BUS", family: "NAMED_BUS", startTokenIdx: startIdx, nextTokenIdx: i + 2 };
    }
    if (t0 === "AVIONICS") {
      const hasBus = t1 === "BUS";
      return { panel: hasBus ? "AVIONICS BUS" : "AVIONICS", family: "NAMED_BUS", startTokenIdx: startIdx, nextTokenIdx: i + (hasBus ? 2 : 1) };
    }

    // 5. Boeing / MD P-, E-, J-panels (safe multi-bay hyphenation for P6 1–5, P18 1–3, P91/P92 1–2)
    const preHyphenated = /^([PEJ])(\d{1,3})-(\d{1,2}[A-Z]?)$/.exec(t0);
    if (preHyphenated) {
      return { panel: `${preHyphenated[1]!}${preHyphenated[2]!}-${preHyphenated[3]!}`, family: "BOEING", startTokenIdx: startIdx, nextTokenIdx: i + 1 };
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
          return { panel: `${pPrefix}${pNum}-${explicitBay}`, family: "BOEING", startTokenIdx: startIdx, nextTokenIdx: afterPanelIdx + 2 };
        }
      }

      if (pPrefix === "P") {
        const allowedBays = BOEING_MULTIBAY_SUBPANELS[pNum];
        const candidateBay = resolveWindowDigit(nextA);
        if (allowedBays && candidateBay && allowedBays.has(candidateBay)) {
          const isPrepositionHomophone = HOMOPHONE_PREPOSITIONS.has(nextA);
          const gridAfterBay = isPrepositionHomophone
            ? parseStage2PostPanelGrid(tokens, afterPanelIdx + 1, "BOEING", mfrId)
            : null;
          if (!isPrepositionHomophone || (gridAfterBay && gridAfterBay.consumedCount > 0) || !nextB) {
            return { panel: `P${pNum}-${candidateBay}`, family: "BOEING", startTokenIdx: startIdx, nextTokenIdx: afterPanelIdx + 1 };
          }
        }
      }

      return { panel: `${pPrefix}${pNum}`, family: "BOEING", startTokenIdx: startIdx, nextTokenIdx: afterPanelIdx };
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

  const stage1 = detectStage1Panel(tokens, mfrId);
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
  } else if (/\b(?:COLLAR|TAG|SLEEVE|COVER|GUARD|RED\s+TAG)\b/.test(normalized)) {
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
