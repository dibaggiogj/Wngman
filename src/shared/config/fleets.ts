export type FleetCategory = "COMMERCIAL" | "GA";

export interface OemFleetGroup {
  readonly id: string;
  readonly label: string;
  readonly category: FleetCategory;
  readonly fleets: readonly string[];
}

export type CowlEngineMode = "TURBOFAN_PAIR" | "SINGLE_ENGINE_COWL";

export interface FleetEngineSpec {
  readonly engineCount: 1 | 2 | 3 | 4;
  readonly cowlMode: CowlEngineMode;
  readonly engineLabels: readonly string[];
}

export interface DoorCardDefinition {
  readonly id: string;
  readonly label: string;
  readonly allFleets: boolean;
  readonly fleets: readonly string[];
  readonly isBuiltIn?: boolean;
}

interface ModelSortToken {
  readonly prefix: string;
  readonly hasNumber: boolean;
  readonly num: number;
}

function isOtherLabel(value: string): boolean {
  return value.trim().toUpperCase().startsWith("OTHER");
}

function tokenizeFleetModelForSort(raw: string): readonly ModelSortToken[] {
  let upper = raw.trim().toUpperCase();
  // Boeing 747-8 is the post-747-400 (-800 class) series
  if (upper === "747-8") {
    upper = "747-800";
  }

  const parts = upper.split(/[\s/-]+/).filter(Boolean);
  const tokens: ModelSortToken[] = [];

  for (const part of parts) {
    // 737-CLASSIC precedes numeric 737-700/800/900 NG series
    if (part === "CLASSIC") {
      tokens.push({ prefix: "", hasNumber: true, num: -1 });
      continue;
    }

    const match = /^([A-Z]*)(\d+)?(.*)$/.exec(part);
    if (!match) {
      tokens.push({ prefix: part, hasNumber: false, num: 0 });
      continue;
    }

    const prefix = match[1] ?? "";
    const digits = match[2];
    const rest = match[3] ?? "";

    tokens.push({
      prefix,
      hasNumber: digits !== undefined,
      num: digits !== undefined ? Number.parseInt(digits, 10) : 0
    });

    if (rest) {
      const subMatch = /^([A-Z]+)(\d+)?$/.exec(rest);
      if (subMatch) {
        tokens.push({
          prefix: subMatch[1] ?? rest,
          hasNumber: subMatch[2] !== undefined,
          num: subMatch[2] !== undefined ? Number.parseInt(subMatch[2], 10) : 0
        });
      } else {
        tokens.push({ prefix: rest, hasNumber: false, num: 0 });
      }
    }
  }

  return tokens;
}

export function compareFleetModelNames(aRaw: string, bRaw: string): number {
  const a = aRaw.trim().toUpperCase();
  const b = bRaw.trim().toUpperCase();
  if (a === b) return 0;

  const aOther = isOtherLabel(a);
  const bOther = isOtherLabel(b);
  if (aOther !== bOther) return aOther ? 1 : -1;

  const ta = tokenizeFleetModelForSort(a);
  const tb = tokenizeFleetModelForSort(b);
  const len = Math.min(ta.length, tb.length);

  for (let i = 0; i < len; i++) {
    const ka = ta[i]!;
    const kb = tb[i]!;

    if (ka.prefix !== kb.prefix) {
      return ka.prefix.localeCompare(kb.prefix);
    }
    if (ka.hasNumber !== kb.hasNumber) {
      return ka.hasNumber ? -1 : 1;
    }
    if (ka.hasNumber && ka.num !== kb.num) {
      return ka.num - kb.num;
    }
  }

  if (ta.length !== tb.length) {
    return ta.length - tb.length;
  }
  return a.localeCompare(b);
}

export function compareOemGroups(
  a: Pick<OemFleetGroup, "id" | "label">,
  b: Pick<OemFleetGroup, "id" | "label">
): number {
  const aOther = a.id.startsWith("OTHER_") || isOtherLabel(a.label);
  const bOther = b.id.startsWith("OTHER_") || isOtherLabel(b.label);
  if (aOther !== bOther) return aOther ? 1 : -1;
  return a.label.localeCompare(b.label);
}

function buildSortedOemGroups(
  groups: readonly OemFleetGroup[]
): readonly OemFleetGroup[] {
  return [...groups]
    .sort(compareOemGroups)
    .map((group) => ({
      ...group,
      fleets: [...group.fleets].sort(compareFleetModelNames)
    }));
}

const RAW_COMMERCIAL_OEM_GROUPS: readonly OemFleetGroup[] = [
  {
    id: "AIRBUS",
    label: "AIRBUS",
    category: "COMMERCIAL",
    fleets: [
      "A220-100",
      "A220-300",
      "A300",
      "A319",
      "A320",
      "A321",
      "A330-200",
      "A330-300",
      "A330-900",
      "A350-900",
      "A350-1000"
    ]
  },
  {
    id: "TURBOPROP_COMM",
    label: "ATR / DE HAVILLAND / SAAB",
    category: "COMMERCIAL",
    fleets: ["ATR 42", "ATR 72", "DASH 8", "DASH 8-Q400", "SAAB 340"]
  },
  {
    id: "BOEING",
    label: "BOEING",
    category: "COMMERCIAL",
    fleets: [
      "717-200",
      "737-CLASSIC",
      "737-700",
      "737-800",
      "737-900",
      "737-MAX 7",
      "737-MAX 8",
      "737-MAX 9",
      "737-MAX 10",
      "747-400",
      "747-8",
      "757-200",
      "757-300",
      "767-200",
      "767-300",
      "767-400",
      "777-200",
      "777-300",
      "787-8",
      "787-9",
      "787-10"
    ]
  },
  {
    id: "CRJ",
    label: "CRJ / BOMBARDIER REGIONAL",
    category: "COMMERCIAL",
    fleets: ["CRJ-200", "CRJ-700", "CRJ-900"]
  },
  {
    id: "EMBRAER",
    label: "EMBRAER",
    category: "COMMERCIAL",
    fleets: ["E145", "E170", "E175", "E190"]
  },
  {
    id: "MD",
    label: "MD / DOUGLAS",
    category: "COMMERCIAL",
    fleets: ["DC-10", "MD-11", "MD-80"]
  },
  {
    id: "OTHER_COMMERCIAL",
    label: "OTHER COMMERCIAL",
    category: "COMMERCIAL",
    fleets: ["OTHER COMMERCIAL"]
  }
];

const RAW_GA_OEM_GROUPS: readonly OemFleetGroup[] = [
  {
    id: "AIRBUS_HELI",
    label: "AIRBUS HELICOPTERS",
    category: "GA",
    fleets: ["AIRBUS H125", "AIRBUS H130", "AIRBUS H135/H145"]
  },
  {
    id: "BEECHCRAFT",
    label: "BEECHCRAFT / HAWKER",
    category: "GA",
    fleets: ["BARON", "BEECHJET / HAWKER", "BONANZA", "KING AIR"]
  },
  {
    id: "BELL",
    label: "BELL HELICOPTER",
    category: "GA",
    fleets: ["BELL 206", "BELL 407", "BELL 412/429", "BELL 505"]
  },
  {
    id: "BOMBARDIER_GA",
    label: "BOMBARDIER / LEARJET",
    category: "GA",
    fleets: ["CHALLENGER", "GLOBAL", "LEARJET"]
  },
  {
    id: "CESSNA",
    label: "CESSNA / TEXTRON",
    category: "GA",
    fleets: [
      "CARAVAN 208",
      "CESSNA 150/152",
      "CESSNA 172",
      "CESSNA 182",
      "CESSNA 206",
      "CESSNA SINGLE",
      "CESSNA TWIN",
      "CITATION"
    ]
  },
  {
    id: "CIRRUS",
    label: "CIRRUS",
    category: "GA",
    fleets: ["CIRRUS SR20", "CIRRUS SR22", "VISION SF50"]
  },
  {
    id: "DAHER",
    label: "DAHER / QUEST",
    category: "GA",
    fleets: ["DAHER TBM", "KODIAK 100"]
  },
  {
    id: "DASSAULT",
    label: "DASSAULT FALCON",
    category: "GA",
    fleets: ["FALCON", "FALCON 7X/8X", "FALCON 900", "FALCON 2000"]
  },
  {
    id: "DIAMOND",
    label: "DIAMOND",
    category: "GA",
    fleets: ["DIAMOND DA20/DA40", "DIAMOND DA42/DA62"]
  },
  {
    id: "EMBRAER_GA",
    label: "EMBRAER EXECUTIVE",
    category: "GA",
    fleets: ["PHENOM 100", "PHENOM 300", "PRAETOR"]
  },
  {
    id: "GULFSTREAM",
    label: "GULFSTREAM",
    category: "GA",
    fleets: ["GULFSTREAM", "GULFSTREAM G280", "GULFSTREAM G550", "GULFSTREAM G650"]
  },
  {
    id: "MOONEY",
    label: "MOONEY",
    category: "GA",
    fleets: ["MOONEY M20"]
  },
  {
    id: "PILATUS",
    label: "PILATUS",
    category: "GA",
    fleets: ["PC-12", "PC-24"]
  },
  {
    id: "PIPER",
    label: "PIPER",
    category: "GA",
    fleets: ["PIPER M-CLASS", "PIPER PA-28", "PIPER PA-44", "PIPER SINGLE", "PIPER TWIN"]
  },
  {
    id: "ROBINSON",
    label: "ROBINSON HELICOPTER",
    category: "GA",
    fleets: ["ROBINSON R22", "ROBINSON R44", "ROBINSON R66"]
  },
  {
    id: "VANS",
    label: "VAN'S",
    category: "GA",
    fleets: ["VANS RV"]
  },
  {
    id: "OTHER_GA",
    label: "OTHER GENERAL AVIATION",
    category: "GA",
    fleets: ["OTHER GA", "OTHER ROTORCRAFT"]
  }
];

export const COMMERCIAL_OEM_GROUPS: readonly OemFleetGroup[] = buildSortedOemGroups(
  RAW_COMMERCIAL_OEM_GROUPS
);

export const GA_OEM_GROUPS: readonly OemFleetGroup[] = buildSortedOemGroups(
  RAW_GA_OEM_GROUPS
);

export const ALL_OEM_GROUPS: readonly OemFleetGroup[] = [
  ...COMMERCIAL_OEM_GROUPS,
  ...GA_OEM_GROUPS
];

export const ALL_KNOWN_FLEETS: readonly string[] = ALL_OEM_GROUPS.flatMap(
  (g) => g.fleets
);

const FLEET_TO_MFR_ID: ReadonlyMap<string, string> = new Map(
  ALL_OEM_GROUPS.flatMap((group) => group.fleets.map((fl) => [fl, group.id] as const))
);

const MFR_BY_ID: ReadonlyMap<string, OemFleetGroup> = new Map(
  ALL_OEM_GROUPS.map((group) => [group.id, group])
);

export function normalizeManufacturerId(rawInput: string): string {
  const clean = rawInput.trim().toUpperCase();
  if (!clean) return "";
  if (MFR_BY_ID.has(clean)) return clean;

  const byLabel = ALL_OEM_GROUPS.find((g) => g.label.toUpperCase() === clean);
  if (byLabel) return byLabel.id;

  if (clean.includes("BOEING")) return "BOEING";
  if (clean.includes("AIRBUS") && clean.includes("HELI")) return "AIRBUS_HELI";
  if (clean.includes("AIRBUS")) return "AIRBUS";
  if (clean.includes("EMBRAER") && clean.includes("EXEC")) return "EMBRAER_GA";
  if (clean.includes("EMBRAER")) return "EMBRAER";
  if (clean.includes("CRJ") || clean.includes("MHIRJ")) return "CRJ";
  if (clean.includes("LEARJET") || clean.includes("BOMBARDIER")) return "BOMBARDIER_GA";
  if (clean === "MD" || clean.includes("DOUGLAS") || clean.includes("MCDONNELL")) return "MD";
  if (clean.includes("ATR") || clean.includes("HAVILLAND") || clean.includes("DASH") || clean.includes("SAAB")) {
    return "TURBOPROP_COMM";
  }
  return "";
}

export function getManufacturerLabel(mfrIdRaw: string): string {
  const id = normalizeManufacturerId(mfrIdRaw);
  return MFR_BY_ID.get(id)?.label ?? (mfrIdRaw.trim().toUpperCase() || "GENERIC");
}

export function getFleetManufacturerId(fleetRaw: string): string {
  const normFleet = normalizeFleetCode(fleetRaw);
  if (!normFleet) return "";
  return FLEET_TO_MFR_ID.get(normFleet) ?? "";
}

const CANONICAL_FLEET_RANK: ReadonlyMap<string, number> = new Map(
  ALL_KNOWN_FLEETS.map((fleet, idx) => [fleet, idx])
);

export function compareFleetCodes(aRaw: string, bRaw: string): number {
  const a = aRaw.trim().toUpperCase();
  const b = bRaw.trim().toUpperCase();
  if (a === b) return 0;

  const rankA = CANONICAL_FLEET_RANK.get(a);
  const rankB = CANONICAL_FLEET_RANK.get(b);
  if (rankA !== undefined && rankB !== undefined) {
    return rankA - rankB;
  }
  if (rankA !== undefined) return -1;
  if (rankB !== undefined) return 1;

  return compareFleetModelNames(a, b);
}

export function sortFleetCodes(fleets: Iterable<string>): string[] {
  const deduped = new Set<string>();
  for (const raw of fleets) {
    const norm = normalizeFleetCode(raw);
    if (norm) deduped.add(norm);
  }
  return Array.from(deduped).sort(compareFleetCodes);
}

export const BOEING_737_FLEETS: readonly string[] = [
  "737-CLASSIC",
  "737-700",
  "737-800",
  "737-900",
  "737-MAX 7",
  "737-MAX 8",
  "737-MAX 9",
  "737-MAX 10"
];

export const DEFAULT_DOOR_DEFINITIONS: readonly DoorCardDefinition[] = [
  {
    id: "door_737_fwd_ee",
    label: "FWD E/E DOOR",
    allFleets: false,
    fleets: BOEING_737_FLEETS,
    isBuiltIn: true
  },
  {
    id: "door_737_main_ee",
    label: "MAIN E/E DOOR",
    allFleets: false,
    fleets: BOEING_737_FLEETS,
    isBuiltIn: true
  }
];

const SINGLE_ENGINE_PISTON_TURBOPROP = new Set<string>([
  "CESSNA 150/152",
  "CESSNA 172",
  "CESSNA 182",
  "CESSNA 206",
  "CESSNA SINGLE",
  "CARAVAN 208",
  "PIPER PA-28",
  "PIPER M-CLASS",
  "PIPER SINGLE",
  "BONANZA",
  "CIRRUS SR20",
  "CIRRUS SR22",
  "PC-12",
  "DAHER TBM",
  "KODIAK 100",
  "DIAMOND DA20/DA40",
  "MOONEY M20",
  "VANS RV",
  "BELL 206",
  "BELL 407",
  "BELL 505",
  "ROBINSON R22",
  "ROBINSON R44",
  "ROBINSON R66",
  "AIRBUS H125",
  "AIRBUS H130",
  "OTHER ROTORCRAFT",
  "OTHER GA"
]);

const TWIN_PISTON_TURBOPROP = new Set<string>([
  "CESSNA TWIN",
  "PIPER PA-44",
  "PIPER TWIN",
  "BARON",
  "KING AIR",
  "DIAMOND DA42/DA62",
  "ATR 42",
  "ATR 72",
  "DASH 8",
  "DASH 8-Q400",
  "SAAB 340",
  "BELL 412/429",
  "AIRBUS H135/H145"
]);

const TRI_JET_FLEETS = new Set<string>(["MD-11", "DC-10", "FALCON 900", "FALCON 7X/8X"]);
const QUAD_JET_FLEETS = new Set<string>(["747-400", "747-8"]);

export function getFleetEngineSpec(fleetRaw: string): FleetEngineSpec {
  const fleet = fleetRaw.trim().toUpperCase();

  if (QUAD_JET_FLEETS.has(fleet) || fleet.startsWith("747")) {
    return {
      engineCount: 4,
      cowlMode: "TURBOFAN_PAIR",
      engineLabels: ["#1 ENG", "#2 ENG", "#3 ENG", "#4 ENG"]
    };
  }

  if (TRI_JET_FLEETS.has(fleet)) {
    return {
      engineCount: 3,
      cowlMode: "TURBOFAN_PAIR",
      engineLabels: ["#1 ENG", "#2 ENG", "#3 ENG"]
    };
  }

  if (fleet === "VISION SF50") {
    return {
      engineCount: 1,
      cowlMode: "TURBOFAN_PAIR",
      engineLabels: ["#1 ENG"]
    };
  }

  if (SINGLE_ENGINE_PISTON_TURBOPROP.has(fleet) || fleet.startsWith("CESSNA 1") || fleet.startsWith("PC-12")) {
    return {
      engineCount: 1,
      cowlMode: "SINGLE_ENGINE_COWL",
      engineLabels: ["ENGINE"]
    };
  }

  if (TWIN_PISTON_TURBOPROP.has(fleet)) {
    return {
      engineCount: 2,
      cowlMode: "SINGLE_ENGINE_COWL",
      engineLabels: ["#1 ENG", "#2 ENG"]
    };
  }

  return {
    engineCount: 2,
    cowlMode: "TURBOFAN_PAIR",
    engineLabels: ["#1 ENG", "#2 ENG"]
  };
}

export function normalizeFleetCode(rawInput: string): string {
  const s = rawInput.trim().toUpperCase();
  if (!s) return "";
  if (ALL_KNOWN_FLEETS.includes(s)) return s;

  if (/B38M|MAX[\s-]*8|^737-8$|^737-8200$/.test(s)) return "737-MAX 8";
  if (/B39M|MAX[\s-]*9|^737-9$/.test(s)) return "737-MAX 9";
  if (/B37M|MAX[\s-]*7|^737-7$/.test(s)) return "737-MAX 7";
  if (/B3XM|MAX[\s-]*10|^737-10$/.test(s)) return "737-MAX 10";
  if (/B737|B73G|^737-7|^737-6/.test(s)) return "737-700";
  if (/B738|^737-8[A-Z0-9]/.test(s)) return "737-800";
  if (/B739|^737-9[A-Z0-9]/.test(s)) return "737-900";
  if (/B732|B733|B734|B735|^737-[1-5]/.test(s)) return "737-CLASSIC";
  if (/B712|^717-2/.test(s)) return "717-200";
  if (/B752|^757-2/.test(s)) return "757-200";
  if (/B753|^757-3/.test(s)) return "757-300";
  if (/B762|^767-2/.test(s)) return "767-200";
  if (/B763|^767-3/.test(s)) return "767-300";
  if (/B764|^767-4/.test(s)) return "767-400";
  if (/B772|B77L|^777-2|^777F/.test(s)) return "777-200";
  if (/B77W|B773|^777-3/.test(s)) return "777-300";
  if (/B788|^787-8/.test(s)) return "787-8";
  if (/B789|^787-9/.test(s)) return "787-9";
  if (/B78X|^787-10/.test(s)) return "787-10";
  if (/B744|B742|B743|^747-[1-4]/.test(s)) return "747-400";
  if (/B748|^747-8/.test(s)) return "747-8";
  if (/BCS1|A220-100|BD-500-1A10/.test(s)) return "A220-100";
  if (/BCS3|A220-300|BD-500-1A11/.test(s)) return "A220-300";
  if (/A318|A319|A19N/.test(s)) return "A319";
  if (/A320|A20N/.test(s)) return "A320";
  if (/A321|A21N/.test(s)) return "A321";
  if (/A306|A30B|A310|^A300/.test(s)) return "A300";
  if (/A332|^A330-2/.test(s)) return "A330-200";
  if (/A333|^A330-3/.test(s)) return "A330-300";
  if (/A339|^A330-9/.test(s)) return "A330-900";
  if (/A359|^A350-9/.test(s)) return "A350-900";
  if (/A35K|^A350-10/.test(s)) return "A350-1000";
  if (/E75L|E75S|E175|170-200/.test(s)) return "E175";
  if (/E170|170-100/.test(s)) return "E170";
  if (/E190|E195|190-/.test(s)) return "E190";
  if (/E135|E145|EMB-145|EMB-135/.test(s)) return "E145";
  if (/CRJ2|CL-600-2B19/.test(s)) return "CRJ-200";
  if (/CRJ7|CRJ5|CL-600-2C1/.test(s)) return "CRJ-700";
  if (/CRJ9|CRJX|CL-600-2D|CL-600-2E/.test(s)) return "CRJ-900";
  if (/AT43|AT45|AT46|ATR[\s-]*42/.test(s)) return "ATR 42";
  if (/AT72|AT75|AT76|ATR[\s-]*72/.test(s)) return "ATR 72";
  if (/DH8D|DHC-8-4|Q400/.test(s)) return "DASH 8-Q400";
  if (/DH8A|DH8B|DH8C|DHC-8-[1-3]/.test(s)) return "DASH 8";
  if (/SF34|SB20|SAAB[\s-]*(340|2000)/.test(s)) return "SAAB 340";

  return s.slice(0, 24);
}
