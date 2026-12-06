import { getLotoConfig } from "@entities/loto-config/store";

export type VoiceDictationContext = "notepad" | "loto" | "chat";

export interface SmartLotoExtraction {
  readonly type: string;
  readonly location: string;
  readonly description: string;
  readonly normalizedTranscript: string;
}

const WORD_TO_DIGIT: Readonly<Record<string, string>> = {
  ZERO: "0",
  OH: "0",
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
  NINETEEN: "19"
};

const MULTI_WORD_PHRASES: readonly [RegExp, string][] = [
  [/\bLOCK\s*OUT\s+TAG\s*OUT\b/g, "LOTO"],
  [/\bLOCKOUT\s+TAGOUT\b/g, "LOTO"],
  [/\bE\s+TOPS\b|\bEXTENDED\s+OPS\b/g, "ETOPS"],
  [/\bTHRUST\s+REVERSERS?\b/g, "T/R"],
  [/\bCIRCUIT\s+BREAKERS?\b|\bCHARLIE\s+BRAVO\b/g, "C/B"],
  [/\bPART\s+NUMBERS?\b/g, "P/N"],
  [/\bSERIAL\s+NUMBERS?\b/g, "S/N"],
  [/\bWHEEL\s+WELLS?\b/g, "W/W"],
  [/\bLEFT\s+HAND\b/g, "LH"],
  [/\bRIGHT\s+HAND\b/g, "RH"],
  [/\bIN\s+BOARD\b|\bINBOARD\b/g, "IB"],
  [/\bOUT\s+BOARD\b|\bOUTBOARD\b/g, "OB"],
  [/\bFORWARD\b/g, "FWD"],
  [/\bRAY\s+DOME\b/g, "RADOME"],
  [/\b(?:KRUGER|CREW\s*GER)\s+FLAPS?\b/g, "KRUEGER FLAP"],
  [/\b(?:BORO|BORROW)\s*SCOPE\b/g, "BORESCOPE"],
  [/\bNUMBER\s+(ONE|WON|1)\b/g, "#1"],
  [/\bNUMBER\s+(TWO|TO|TOO|2)\b/g, "#2"],
  [/\bNUMBER\s+(THREE|TREE|3)\b/g, "#3"],
  [/\bNUMBER\s+(FOUR|FOR|FORE|4)\b/g, "#4"]
];

const CONTEXTUAL_HOMOPHONES: readonly [RegExp, string][] = [
  [/\b(?:COW|CAL)S?\b(?=\s+(?:OPEN|CLOSED|LATCH|LATCHED|DOOR|FAN|CORE|ENG|ENGINE))/g, "COWL"],
  [/(?<=\b(?:FAN|CORE|ENGINE|ENG|LH|RH|#1|#2)\s+)(?:COW|CAL)\b/g, "COWL"],
  [/(?<=\b(?:FAN|CORE|ENGINE|ENG|LH|RH|#1|#2)\s+)(?:COWS|CALS)\b/g, "COWLS"],
  [/\bBREAK(S|ING)?\b(?=\s+(?:WEAR|PIN|PINS|TEMP|PRESS|PRESSURE|ACCUM|PEDAL|PACK|UNIT|ASSY))/g, "BRAKE$1"],
  [/(?<=\b(?:PARKING|SPEED|LANDING|AUTO|CARBON|ROTOR|WHEEL)\s+)BREAK(S)?\b/g, "BRAKE$1"],
  [/\b(?:FLAT|FLOP)(S)?\b(?=\s+(?:TRACK|FAIRING|ASYM|LOAD|LEVER|POS|POSITION|HANDLE))/g, "FLAP$1"],
  [/(?<=\b(?:TRAILING\s+EDGE|TE|INBOARD|IB|OUTBOARD|OB|WING)\s+)(?:FLAT|FLOP)(S)?\b/g, "FLAP$1"],
  [/\b(?:SLOT|SLAB|SLAP)(S)?\b(?=\s+(?:ACTUATOR|TRACK|CAN|SEAL|VALVE|EDGE))/g, "SLAT$1"],
  [/(?<=\b(?:LEADING\s+EDGE|LE|#1|#2|#3|#4)\s+)(?:SLOT|SLAB|SLAP)(S)?\b/g, "SLAT$1"],
  [/\bWARM\b(?=\s+(?:TIRE|BRAKE|PAD|LINING|SEAL|BUSHING|LIMIT|LIMITS|BEYOND))/g, "WORN"],
  [/(?<=\b(?:TIRE|BRAKE|SEAL|BUSHING)\s+)WARM\b/g, "WORN"],
  [/(?<=\b(?:FWD|MID|CARGO|GALLEY|LAV|BULKHEAD|DOOR)\s+)(?:AFTER|ADD)\b/g, "AFT"]
];

function replacePanelSpokenNumbers(text: string): string {
  const tokenPattern = Object.keys(WORD_TO_DIGIT).join("|");
  const panelSpokenRe = new RegExp(
    `\\b(P|E|J)\\s*(${tokenPattern}|\\d{1,3})(?:\\s*(?:DASH|HYPHEN|-)?\\s*(${tokenPattern}|\\d{1,2}))?\\b`,
    "g"
  );

  return text.replace(
    panelSpokenRe,
    (_full, prefix: string, firstRaw: string, secondRaw?: string) => {
      const first = WORD_TO_DIGIT[firstRaw] ?? firstRaw;
      if (!secondRaw) {
        return `${prefix}${first}`;
      }
      const second = WORD_TO_DIGIT[secondRaw] ?? secondRaw;
      return `${prefix}${first}-${second}`;
    }
  );
}

function convertStandaloneNumberWords(
  text: string,
  mode: VoiceDictationContext
): string {
  const safeWords: Readonly<Record<string, string>> = {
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

  return text
    .split(/\s+/)
    .map((tok) => {
      if (safeWords[tok]) return safeWords[tok];
      if (mode === "loto" && WORD_TO_DIGIT[tok] && tok !== "TO" && tok !== "FOR") {
        return WORD_TO_DIGIT[tok];
      }
      return tok;
    })
    .join(" ");
}

export function normalizeMxTranscript(
  rawInput: string,
  mode: VoiceDictationContext = "notepad"
): string {
  let text = rawInput
    .replace(/\r\n/g, " ")
    .toUpperCase()
    .replace(/[^\w\s/#.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) return "";

  for (const [pattern, replacement] of MULTI_WORD_PHRASES) {
    text = text.replace(pattern, replacement);
  }

  text = replacePanelSpokenNumbers(text);
  text = convertStandaloneNumberWords(text, mode);

  // Hyphenate Boeing/regional electrical panels (e.g., "P6 2" -> "P6-2", "P18 3" -> "P18-3")
  text = text.replace(/\b(P(?:5|6|7|8|9|18|61|91|92))\s+(\d{1,2})\b/g, "$1-$2");
  if (mode === "loto") {
    text = text.replace(/\b([PE]\d{1,2})\s+(\d{1,2}[A-Z]?)\b/g, "$1-$2");
  }

  // Collapse Airbus VU panel spacing ("49 V U" / "121 VU" -> "49VU" / "121VU")
  text = text.replace(/\b(\d{2,3})\s*V\s*U\b/g, "$1VU");

  for (const [pattern, replacement] of CONTEXTUAL_HOMOPHONES) {
    text = text.replace(pattern, replacement);
  }

  return text.replace(/\s+/g, " ").trim();
}

function resolveConfiguredTypeId(preferredId: string): string {
  const types = getLotoConfig().lotoTypes;
  const exact = types.find((t) => t.id === preferredId);
  if (exact) return exact.id;
  if (preferredId === "cb") {
    return types.find((t) => t.category === "cb")?.id ?? types[0]?.id ?? "cb";
  }
  return types.find((t) => t.category === "device")?.id ?? types[0]?.id ?? "cb";
}

export function extractSmartLotoFromSpeech(rawInput: string): SmartLotoExtraction {
  const normalized = normalizeMxTranscript(rawInput, "loto");
  if (!normalized) {
    return {
      type: resolveConfiguredTypeId("cb"),
      location: "",
      description: "",
      normalizedTranscript: ""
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
  } else if (/\b(?:C\/B|BREAKER|PANEL|P\d|VU\b)/.test(normalized)) {
    preferredType = "cb";
  }

  const panelMatch =
    normalized.match(/\b([PE]\d{1,3}(?:-\d{1,2}[A-Z]?)?|\d{2,3}VU)\b/) ??
    normalized.match(
      /\b(FLT\s+DECK|COCKPIT|FWD\s+E\/E|MAIN\s+E\/E|MAIN\s+W\/W|NOSE\s+W\/W|#[1-4]\s+ENG|LH\s+ENG|RH\s+ENG|APU)\b/
    );

  const location = panelMatch?.[1]?.trim() ?? "FLT DECK";
  let description = normalized;

  if (panelMatch?.[0]) {
    description = description
      .replace(new RegExp(`\\bPANEL\\s+${panelMatch[0]}\\b`), "")
      .replace(panelMatch[0], "")
      .replace(/^\s*[-:,]+\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  description = description
    .replace(/\b(?:PULL|PULLED|OPEN|OPENED|INSTALL|INSTALLED)\s*$/g, "")
    .trim();

  return {
    type: resolveConfiguredTypeId(preferredType),
    location,
    description: description || normalized,
    normalizedTranscript: normalized
  };
}
