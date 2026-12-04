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
      "737-CLASSIC",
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
      "767-200",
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
    label: "ATR / DE HAVILLAND / SAAB",
    category: "COMMERCIAL",
    fleets: ["ATR 42", "ATR 72", "DASH 8", "DASH 8-Q400", "SAAB 340"]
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
    fleets: [
      "CESSNA 150/152",
      "CESSNA 172",
      "CESSNA 182",
      "CESSNA 206",
      "CESSNA SINGLE",
      "CARAVAN 208",
      "CESSNA TWIN",
      "CITATION"
    ]
  },
  {
    id: "PIPER",
    label: "PIPER",
    category: "GA",
    fleets: ["PIPER PA-28", "PIPER PA-44", "PIPER M-CLASS", "PIPER SINGLE", "PIPER TWIN"]
  },
  {
    id: "BEECHCRAFT",
    label: "BEECHCRAFT / HAWKER",
    category: "GA",
    fleets: ["BONANZA", "BARON", "KING AIR", "BEECHJET / HAWKER"]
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
    fleets: ["GULFSTREAM G280", "GULFSTREAM G550", "GULFSTREAM G650", "GULFSTREAM"]
  },
  {
    id: "BOMBARDIER_GA",
    label: "BOMBARDIER / LEARJET",
    category: "GA",
    fleets: ["LEARJET", "CHALLENGER", "GLOBAL"]
  },
  {
    id: "DASSAULT",
    label: "DASSAULT FALCON",
    category: "GA",
    fleets: ["FALCON 900", "FALCON 2000", "FALCON 7X/8X", "FALCON"]
  },
  {
    id: "EMBRAER_GA",
    label: "EMBRAER EXECUTIVE",
    category: "GA",
    fleets: ["PHENOM 100", "PHENOM 300", "PRAETOR"]
  },
  {
    id: "DAHER",
    label: "DAHER / QUEST",
    category: "GA",
    fleets: ["DAHER TBM", "KODIAK 100"]
  },
  {
    id: "DIAMOND",
    label: "DIAMOND",
    category: "GA",
    fleets: ["DIAMOND DA20/DA40", "DIAMOND DA42/DA62"]
  },
  {
    id: "MOONEY",
    label: "MOONEY",
    category: "GA",
    fleets: ["MOONEY M20"]
  },
  {
    id: "VANS",
    label: "VAN'S",
    category: "GA",
    fleets: ["VANS RV"]
  },
  {
    id: "BELL",
    label: "BELL HELICOPTER",
    category: "GA",
    fleets: ["BELL 206", "BELL 407", "BELL 412/429", "BELL 505"]
  },
  {
    id: "ROBINSON",
    label: "ROBINSON HELICOPTER",
    category: "GA",
    fleets: ["ROBINSON R22", "ROBINSON R44", "ROBINSON R66"]
  },
  {
    id: "AIRBUS_HELI",
    label: "AIRBUS HELICOPTERS",
    category: "GA",
    fleets: ["AIRBUS H125", "AIRBUS H130", "AIRBUS H135/H145"]
  },
  {
    id: "OTHER_GA",
    label: "OTHER GENERAL AVIATION",
    category: "GA",
    fleets: ["OTHER ROTORCRAFT", "OTHER GA"]
  }
];

export const ALL_OEM_GROUPS: readonly OemFleetGroup[] = [
  ...COMMERCIAL_OEM_GROUPS,
  ...GA_OEM_GROUPS
];

export const ALL_KNOWN_FLEETS: readonly string[] = ALL_OEM_GROUPS.flatMap((g) => g.fleets);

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
