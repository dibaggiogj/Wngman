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

export const COMMERCIAL_OEM_GROUPS: readonly OemFleetGroup[] = [
  {
    id: "BOEING",
    label: "BOEING",
    category: "COMMERCIAL",
    fleets: [
      "737-700",
      "737-800",
      "737-900",
      "737-MAX 7",
      "737-MAX 8",
      "737-MAX 9",
      "737-MAX 10",
      "717-200",
      "757-200",
      "757-300",
      "767-300",
      "767-400",
      "777-200",
      "777-300",
      "787-8",
      "787-9",
      "787-10",
      "747-400",
      "747-8"
    ]
  },
  {
    id: "AIRBUS",
    label: "AIRBUS",
    category: "COMMERCIAL",
    fleets: [
      "A220-100",
      "A220-300",
      "A319",
      "A320",
      "A321",
      "A300",
      "A330-200",
      "A330-300",
      "A330-900",
      "A350-900",
      "A350-1000"
    ]
  },
  {
    id: "EMBRAER",
    label: "EMBRAER",
    category: "COMMERCIAL",
    fleets: ["E145", "E170", "E175", "E190"]
  },
  {
    id: "CRJ",
    label: "CRJ / BOMBARDIER REGIONAL",
    category: "COMMERCIAL",
    fleets: ["CRJ-200", "CRJ-700", "CRJ-900"]
  },
  {
    id: "MD",
    label: "MD / DOUGLAS",
    category: "COMMERCIAL",
    fleets: ["MD-80", "MD-11", "DC-10"]
  },
  {
    id: "TURBOPROP_COMM",
    label: "ATR / DE HAVILLAND",
    category: "COMMERCIAL",
    fleets: ["ATR 42", "ATR 72", "DASH 8-Q400"]
  },
  {
    id: "OTHER_COMMERCIAL",
    label: "OTHER COMMERCIAL",
    category: "COMMERCIAL",
    fleets: ["OTHER COMMERCIAL"]
  }
];

export const GA_OEM_GROUPS: readonly OemFleetGroup[] = [
  {
    id: "CESSNA",
    label: "CESSNA / TEXTRON",
    category: "GA",
    fleets: ["CESSNA 172", "CESSNA 182", "CESSNA 206", "CARAVAN 208", "CITATION"]
  },
  {
    id: "PIPER",
    label: "PIPER",
    category: "GA",
    fleets: ["PIPER PA-28", "PIPER PA-44", "PIPER M-CLASS"]
  },
  {
    id: "BEECHCRAFT",
    label: "BEECHCRAFT",
    category: "GA",
    fleets: ["BONANZA", "BARON", "KING AIR"]
  },
  {
    id: "CIRRUS",
    label: "CIRRUS",
    category: "GA",
    fleets: ["CIRRUS SR20", "CIRRUS SR22", "VISION SF50"]
  },
  {
    id: "PILATUS",
    label: "PILATUS",
    category: "GA",
    fleets: ["PC-12", "PC-24"]
  },
  {
    id: "GULFSTREAM",
    label: "GULFSTREAM",
    category: "GA",
    fleets: ["GULFSTREAM G280", "GULFSTREAM G550", "GULFSTREAM G650"]
  },
  {
    id: "BOMBARDIER_GA",
    label: "BOMBARDIER BUSINESS",
    category: "GA",
    fleets: ["LEARJET", "CHALLENGER", "GLOBAL"]
  },
  {
    id: "DASSAULT",
    label: "DASSAULT FALCON",
    category: "GA",
    fleets: ["FALCON 900", "FALCON 2000", "FALCON 7X/8X"]
  },
  {
    id: "EMBRAER_GA",
    label: "EMBRAER EXECUTIVE",
    category: "GA",
    fleets: ["PHENOM 100", "PHENOM 300", "PRAETOR"]
  },
  {
    id: "OTHER_GA",
    label: "OTHER GENERAL AVIATION",
    category: "GA",
    fleets: ["OTHER GA"]
  }
];

export const ALL_OEM_GROUPS: readonly OemFleetGroup[] = [
  ...COMMERCIAL_OEM_GROUPS,
  ...GA_OEM_GROUPS
];

export const ALL_KNOWN_FLEETS: readonly string[] = ALL_OEM_GROUPS.flatMap((g) => g.fleets);

export const BOEING_737_FLEETS: readonly string[] = [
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
  "CESSNA 172",
  "CESSNA 182",
  "CESSNA 206",
  "CARAVAN 208",
  "PIPER PA-28",
  "PIPER M-CLASS",
  "BONANZA",
  "CIRRUS SR20",
  "CIRRUS SR22",
  "PC-12",
  "OTHER GA"
]);

const TWIN_PISTON_TURBOPROP = new Set<string>([
  "PIPER PA-44",
  "BARON",
  "KING AIR",
  "ATR 42",
  "ATR 72",
  "DASH 8-Q400"
]);

const TRI_JET_FLEETS = new Set<string>(["MD-11", "DC-10", "FALCON 900", "FALCON 7X/8X"]);
const QUAD_JET_FLEETS = new Set<string>(["747-400", "747-8"]);

export function getFleetEngineSpec(fleetRaw: string): FleetEngineSpec {
  const fleet = fleetRaw.trim().toUpperCase();

  if (QUAD_JET_FLEETS.has(fleet) || fleet.startsWith("747")) {
    return {
      engineCount: 4,
      cowlMode: "TURBOFAN_PAIR",
      engineLabels: ["#1 (OB LH) ENG", "#2 (IB LH) ENG", "#3 (IB RH) ENG", "#4 (OB RH) ENG"]
    };
  }

  if (TRI_JET_FLEETS.has(fleet)) {
    return {
      engineCount: 3,
      cowlMode: "TURBOFAN_PAIR",
      engineLabels: ["#1 (LH) ENG", "#2 (CTR) ENG", "#3 (RH) ENG"]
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
      engineLabels: ["#1 (LH) ENG", "#2 (RH) ENG"]
    };
  }

  return {
    engineCount: 2,
    cowlMode: "TURBOFAN_PAIR",
    engineLabels: ["#1 (LH) ENG", "#2 (RH) ENG"]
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
  if (/B737|^737-7/.test(s)) return "737-700";
  if (/B738|^737-8[A-Z0-9]/.test(s)) return "737-800";
  if (/B739|^737-9[A-Z0-9]/.test(s)) return "737-900";
  if (/B752|^757-2/.test(s)) return "757-200";
  if (/B753|^757-3/.test(s)) return "757-300";
  if (/B763|^767-3/.test(s)) return "767-300";
  if (/B764|^767-4/.test(s)) return "767-400";
  if (/B772|B77L|^777-2|^777F/.test(s)) return "777-200";
  if (/B77W|B773|^777-3/.test(s)) return "777-300";
  if (/B788|^787-8/.test(s)) return "787-8";
  if (/B789|^787-9/.test(s)) return "787-9";
  if (/B78X|^787-10/.test(s)) return "787-10";
  if (/B744|^747-4/.test(s)) return "747-400";
  if (/B748|^747-8/.test(s)) return "747-8";
  if (/BCS1|A220-100|BD-500-1A10/.test(s)) return "A220-100";
  if (/BCS3|A220-300|BD-500-1A11/.test(s)) return "A220-300";
  if (/A319|A19N/.test(s)) return "A319";
  if (/A320|A20N/.test(s)) return "A320";
  if (/A321|A21N/.test(s)) return "A321";
  if (/E75L|E75S|E175|170-200/.test(s)) return "E175";
  if (/E170|170-100/.test(s)) return "E170";
  if (/E190/.test(s)) return "E190";
  if (/CRJ2|CL-600-2B19/.test(s)) return "CRJ-200";
  if (/CRJ7|CL-600-2C10/.test(s)) return "CRJ-700";
  if (/CRJ9|CL-600-2D24/.test(s)) return "CRJ-900";

  return s.slice(0, 24);
}
