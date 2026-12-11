import {
  parseSmartLotoNormalizedSpeech,
  type SmartLotoExtraction,
  type SmartLotoOptions
} from "@features/voice-dictation/loto-speech-parser";

export type { SmartLotoExtraction, SmartLotoOptions };
export type VoiceDictationContext = "notepad" | "loto" | "chat";

const NUMBER_PREFIX_DIGITS: Readonly<Record<string, string>> = {
  ONE: "1", WON: "1", "1": "1",
  TWO: "2", TO: "2", TOO: "2", "2": "2",
  THREE: "3", TREE: "3", "3": "3",
  FOUR: "4", FOR: "4", FORE: "4", FOWER: "4", "4": "4",
  FIVE: "5", FIFE: "5", "5": "5",
  SIX: "6", "6": "6",
  SEVEN: "7", "7": "7",
  EIGHT: "8", ATE: "8", "8": "8",
  NINE: "9", NINER: "9", "9": "9",
  TEN: "10", "10": "10",
  ELEVEN: "11", "11": "11",
  TWELVE: "12", "12": "12"
};

const SAFE_STANDALONE_NUMBERS: Readonly<Record<string, string>> = {
  ZERO: "0",
  ONE: "1",
  TWO: "2",
  THREE: "3",
  TREE: "3",
  FOUR: "4",
  FOWER: "4",
  FIVE: "5",
  FIFE: "5",
  SIX: "6",
  SEVEN: "7",
  EIGHT: "8",
  NINE: "9",
  NINER: "9",
  TEN: "10",
  ELEVEN: "11",
  TWELVE: "12"
};

const MULTI_WORD_PHRASES: readonly [RegExp, string][] = [
  [/\bLOCK\s*-?\s*OUT\s+TAG\s*-?\s*OUT\b/g, "LOTO"],
  [/\b(?:LOW\s+TOE|LOTTO|L\s+O\s+T\s+O)\b/g, "LOTO"],
  [/\bE\s+TOPS\b|\bEXTENDED\s+OPS\b/g, "ETOPS"],
  [/\bTHRUST\s+REVERSERS?\b/g, "T/R"],
  [/\bT\s*\/\s*R\b/g, "T/R"],
  [
    /(?<=(?:^|\s)(?:#[1-4]|LH|RH|LEFT|RIGHT|ENG|ENGINE)\s+)(?:T[\s-]+R|TEE\s+AR)\b/g,
    "T/R"
  ],
  [
    /\b(?:T[\s-]+R|TEE\s+AR)\b(?=\s+(?:COWLS?|SLEEVES?|LATCH(?:ES)?|ACTUATORS?|BLOCKERS?|STOW(?:ED)?|DEPLOY(?:ED)?|LOCKS?|PINS?|VALVES?|DEACTIVATION)\b)/g,
    "T/R"
  ],
  [/\bCHARLIE\s+BRAVO\s+PAPA\b/g, "CBP"],
  [/\bCIRCUIT\s+BREAKERS?\b|\bCHARLIE\s+BRAVO\b/g, "C/B"],
  [/\bPART\s+NUMBERS?\b/g, "P/N"],
  [/\bSERIAL\s+NUMBERS?\b/g, "S/N"],
  [/\bWHEEL\s+WELLS?\b/g, "W/W"],
  [/\bE\s+(?:AND|&)\s+E\b/g, "E/E"],
  [/\bNOSE\s+LANDING\s+GEAR\b/g, "NLG"],
  [/\bMAIN\s+LANDING\s+GEAR\b/g, "MLG"],
  [/\bLEFT\s+HAND\b/g, "LH"],
  [/\bRIGHT\s+HAND\b/g, "RH"],
  [/\bIN\s+BOARD\b|\bINBOARD\b/g, "IB"],
  [/\bOUT\s+BOARD\b|\bOUTBOARD\b/g, "OB"],
  [/\bFORWARD\b/g, "FWD"],
  [
    /\b(?:RAY\s*DOME|RAID\s+DOME|RAD\s+DOME|RADIO\s+DOME|REY\s+DOME|R\s+A\s+DOME)(S)?\b/g,
    "RADOME$1"
  ],
  [
    /\b(?:RED|GRAY|GREY)\s+DOME(S)?\b(?=\s+(?:LATCH(?:ES)?|HINGES?|NOSE|OPEN|CLOSED|DAMAGE|EROSION|BOOT|SEAL|STRIPS?|LIGHTNING|SCANNER|RADAR)\b)/g,
    "RADOME$1"
  ],
  [/\b(?:KRUGER|CREW\s*GER)\s+FLAPS?\b/g, "KRUEGER FLAP"],
  [
    /\b(?:BORE\s+SCOPE|BOAR\s*SCOPE|BOARD\s*SCOPE|BORO\s*SCOPE|BORROW\s*SCOPE|POUR\s*SCOPE)(S|D|ED|ING)?\b/g,
    "BORESCOPE$1"
  ]
];

const AFT_AIRCRAFT_NOUN_RE =
  /\b(?:AFTER|HALF|ASKED|ACT)\b(?=\s+(?:CARGO|GALLEY|LAV(?:ATORY)?|BULKHEAD|PRESSURE\s+BULKHEAD|CABIN|DOORS?|ENTRY|SERVICE|AIRSTAIRS?|STAIRS|E\/E|BAY|BAGGAGE|HOLD|BILGE|EQUIP(?:MENT)?|ATTENDANT|JUMPSEAT|OVERWING|FAIRINGS?|FLAPS?|MOUNT|TRUNNION|BEARING|SUMP|DRAIN)\b)/g;

const CONTEXTUAL_HOMOPHONES: readonly [RegExp, string][] = [
  [AFT_AIRCRAFT_NOUN_RE, "AFT"],
  [
    /(?<=\b(?:FWD|MID|CARGO|GALLEY|LAV|BULKHEAD|DOOR)\s+)(?:AFTER|ADD|HALF)\b/g,
    "AFT"
  ],
  [
    /\b(?:COW|CAL)S?\b(?=\s+(?:OPEN|CLOSED|LATCH|LATCHED|DOOR|FAN|CORE|ENG|ENGINE))/g,
    "COWL"
  ],
  [/(?<=(?:^|\s)(?:FAN|CORE|ENGINE|ENG|LH|RH|#[1-4])\s+)(?:COW|CAL)\b/g, "COWL"],
  [/(?<=(?:^|\s)(?:FAN|CORE|ENGINE|ENG|LH|RH|#[1-4])\s+)(?:COWS|CALS)\b/g, "COWLS"],
  [
    /\bBREAK(S|ING)?\b(?=\s+(?:WEAR|PIN|PINS|TEMP|PRESS|PRESSURE|ACCUM|PEDAL|PACK|UNIT|ASSY))/g,
    "BRAKE$1"
  ],
  [
    /(?<=\b(?:PARKING|SPEED|LANDING|AUTO|CARBON|ROTOR|WHEEL)\s+)BREAK(S)?\b/g,
    "BRAKE$1"
  ],
  [
    /\b(?:FLAT|FLOP)(S)?\b(?=\s+(?:TRACK|FAIRING|ASYM|LOAD|LEVER|POS|POSITION|HANDLE))/g,
    "FLAP$1"
  ],
  [
    /(?<=\b(?:TRAILING\s+EDGE|TE|INBOARD|IB|OUTBOARD|OB|WING)\s+)(?:FLAT|FLOP)(S)?\b/g,
    "FLAP$1"
  ],
  [
    /\b(?:SLOT|SLAB|SLAP)(S)?\b(?=\s+(?:ACTUATOR|TRACK|CAN|SEAL|VALVE|EDGE))/g,
    "SLAT$1"
  ],
  [
    /(?<=(?:^|\s)(?:LEADING\s+EDGE|LE|#[1-9]|#1[0-2])\s+)(?:SLOT|SLAB|SLAP)(S)?\b/g,
    "SLAT$1"
  ]
];

const WORN_PROTECTED_AFTER = new Set([
  "UP", "AIR", "PACK", "CABIN", "DUCT", "BLEED", "OIL", "FUEL",
  "ENGINE", "ENG", "APU", "ENOUGH", "WEATHER", "SOAK",
  "LIGHT", "LIGHTS", "HORN", "BELL", "CHIME", "FLAG", "MSG",
  "MESSAGE", "ANNUNCIATOR", "CREW", "PILOT", "SYSTEM", "SYS",
  "PROX", "STALL", "FIRE", "GPWS", "TCAS"
]);

const WORN_PROTECTED_BEFORE = new Set([
  "TEMP", "TEMPERATURE", "FEELS", "FELT", "RUNNING", "RAN",
  "GETTING", "STILL", "MASTER"
]);

const WORN_WEAR_CONTEXT = new Set([
  "TIRE", "TIRES", "TREAD", "CHORD", "CORD", "BRAKE", "BRAKES",
  "PAD", "PADS", "LINING", "LININGS", "SEAL", "SEALS",
  "BUSHING", "BUSHINGS", "BEARING", "BEARINGS", "SPLINE", "SPLINES",
  "PIN", "PINS", "TRACK", "TRACKS", "BRUSH", "BRUSHES",
  "CARBON", "ROTOR", "STATOR", "CABLE", "LIMIT", "LIMITS",
  "BEYOND", "THROUGH"
]);

function applyWornWithProtection(text: string): string {
  const tokens = text.split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok !== "WARM" && tok !== "WARN") continue;

    const prev = tokens[i - 1] ?? "";
    const next = tokens[i + 1] ?? "";
    const next2 = tokens[i + 2] ?? "";

    if (WORN_PROTECTED_BEFORE.has(prev) || WORN_PROTECTED_AFTER.has(next)) {
      continue;
    }
    if (next === "TO" && (next2 === "TOUCH" || next2 === "THE")) {
      continue;
    }

    const wearBefore = WORN_WEAR_CONTEXT.has(prev);
    const wearAfter =
      WORN_WEAR_CONTEXT.has(next) ||
      ((next === "TO" || next === "PAST" || next === "OUT" || next === "DOWN") &&
        (wearBefore || WORN_WEAR_CONTEXT.has(next2)));

    if (wearBefore || wearAfter) {
      tokens[i] = "WORN";
    }
  }
  return tokens.join(" ");
}

function replaceNumberOneThroughTwelve(text: string): string {
  const keys = Object.keys(NUMBER_PREFIX_DIGITS).join("|");
  const re = new RegExp(`\\bNUMBER\\s+(${keys})\\b`, "g");
  return text.replace(re, (_m, word: string) => `#${NUMBER_PREFIX_DIGITS[word]!}`);
}

export function normalizeMxTranscript(
  rawInput: string,
  _mode: VoiceDictationContext = "notepad"
): string {
  let text = rawInput
    .replace(/\r\n/g, " ")
    .toUpperCase()
    .replace(/[^\w\s/#.&-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) return "";

  for (const [pattern, replacement] of MULTI_WORD_PHRASES) {
    text = text.replace(pattern, replacement);
  }

  text = replaceNumberOneThroughTwelve(text);
  text = text
    .split(/\s+/)
    .map((tok) => SAFE_STANDALONE_NUMBERS[tok] ?? tok)
    .join(" ");

  for (const [pattern, replacement] of CONTEXTUAL_HOMOPHONES) {
    text = text.replace(pattern, replacement);
  }

  text = applyWornWithProtection(text);
  return text.replace(/\s+/g, " ").trim();
}

export function extractSmartLotoFromSpeech(
  rawInput: string,
  options?: SmartLotoOptions
): SmartLotoExtraction {
  const normalized = normalizeMxTranscript(rawInput, "loto");
  return parseSmartLotoNormalizedSpeech(normalized, options);
}
