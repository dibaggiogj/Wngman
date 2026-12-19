import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAA_OUT_DIR = join(ROOT, "public", "faa");
const SHARDS_DIR = join(FAA_OUT_DIR, "shards");
const FAA_ZIP_URL = "https://registry.faa.gov/database/ReleasableAircraft.zip";

const SEED_COMMERCIAL_TAILS = {
  N737SW: {
    mfr: "BOEING",
    model: "737-7H4",
    fleet: "737-700",
    cat: "COMMERCIAL",
    hex: "A9E624",
    reg: "WN"
  },
  N8712L: {
    mfr: "BOEING",
    model: "737-8H4",
    fleet: "737-800",
    cat: "COMMERCIAL",
    hex: "AC0089",
    reg: "WN"
  },
  N8805Q: {
    mfr: "BOEING",
    model: "737-8",
    fleet: "737-MAX 8",
    cat: "COMMERCIAL",
    hex: "AC2110",
    reg: "WN"
  },
  N963WN: {
    mfr: "BOEING",
    model: "737-7H4",
    fleet: "737-700",
    cat: "COMMERCIAL",
    hex: "AD6711",
    reg: "WN"
  },
  N963AN: {
    mfr: "BOEING",
    model: "737-823",
    fleet: "737-800",
    cat: "COMMERCIAL",
    hex: "AD6619",
    reg: "AA"
  },
  N320AB: {
    mfr: "AIRBUS",
    model: "A320-214",
    fleet: "A320",
    cat: "COMMERCIAL",
    hex: "A36E01",
    reg: "TRUST"
  },
  N321DN: {
    mfr: "AIRBUS",
    model: "A321-211",
    fleet: "A321",
    cat: "COMMERCIAL",
    hex: "A372B4",
    reg: "DL"
  },
  N175HQ: {
    mfr: "EMBRAER",
    model: "ERJ 170-200 LR",
    fleet: "E175",
    cat: "COMMERCIAL",
    hex: "A12D4F",
    reg: "YX"
  }
};

const SEED_GA_SHARDS = {
  17: {
    N172SP: { mfr: "CESSNA", model: "172S", fleet: "CESSNA 172", cat: "GA", hex: "A1229B" }
  },
  85: {
    N850TB: { mfr: "PILATUS", model: "PC-12/47E", fleet: "PC-12", cat: "GA", hex: "AB9812" }
  }
};

function splitCsvLine(line) {
  if (!line.includes('"')) return line.split(",");
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export function normalizeFaaModel(rawMfr, rawModel, meta = {}) {
  const mfrUpper = String(rawMfr || "")
    .trim()
    .toUpperCase();
  const model = String(rawModel || "")
    .trim()
    .toUpperCase();
  const typeAcft = String(meta.typeAcft || "")
    .trim()
    .toUpperCase();
  const acWeight = String(meta.acWeight || "")
    .trim()
    .toUpperCase();
  const seats = Number.parseInt(String(meta.seats || "0").trim(), 10) || 0;

  if (!model) return null;
  if (
    acWeight === "CLASS 4" ||
    typeAcft === "H" ||
    typeAcft === "2" ||
    typeAcft === "7" ||
    typeAcft === "8"
  ) {
    return null;
  }

  // 1. Rotorcraft & Helicopters (evaluated before commercial AIRBUS / BOEING checks)
  if (
    typeAcft === "6" ||
    mfrUpper.includes("HELICOPTER") ||
    mfrUpper.includes("EUROCOPTER") ||
    mfrUpper.includes("ROBINSON") ||
    mfrUpper.startsWith("BELL ") ||
    mfrUpper === "BELL"
  ) {
    if (mfrUpper.includes("ROBINSON") || /^R22|^R44|^R66/.test(model)) {
      if (model.startsWith("R22")) return { mfr: "ROBINSON", fleet: "ROBINSON R22", cat: "GA" };
      if (model.startsWith("R66")) return { mfr: "ROBINSON", fleet: "ROBINSON R66", cat: "GA" };
      return { mfr: "ROBINSON", fleet: "ROBINSON R44", cat: "GA" };
    }
    if (mfrUpper.includes("BELL")) {
      if (/^407/.test(model)) return { mfr: "BELL", fleet: "BELL 407", cat: "GA" };
      if (/^412|^429|^212|^430/.test(model))
        return { mfr: "BELL", fleet: "BELL 412/429", cat: "GA" };
      if (/^505/.test(model)) return { mfr: "BELL", fleet: "BELL 505", cat: "GA" };
      return { mfr: "BELL", fleet: "BELL 206", cat: "GA" };
    }
    if (
      mfrUpper.includes("AIRBUS") ||
      mfrUpper.includes("EUROCOPTER") ||
      mfrUpper.includes("AEROSPATIALE") ||
      mfrUpper.includes("MBB")
    ) {
      if (/EC\s*130|H130|AS\s*350.*B4/.test(model))
        return { mfr: "AIRBUS HELI", fleet: "AIRBUS H130", cat: "GA" };
      if (/EC\s*135|EC\s*145|H135|H145|BK\s*117|AS\s*355/.test(model)) {
        return { mfr: "AIRBUS HELI", fleet: "AIRBUS H135/H145", cat: "GA" };
      }
      return { mfr: "AIRBUS HELI", fleet: "AIRBUS H125", cat: "GA" };
    }
    return { mfr: mfrUpper.slice(0, 18) || "ROTORCRAFT", fleet: "OTHER ROTORCRAFT", cat: "GA" };
  }

  // 2. Commercial Airliners, Regional Jets, Freighters & Commercial Turboprops
  if (model.startsWith("717-2")) return { mfr: "BOEING", fleet: "717-200", cat: "COMMERCIAL" };

  if (
    (mfrUpper.includes("BOEING") &&
      !mfrUpper.includes("CANADA") &&
      !mfrUpper.includes("STEARMAN")) ||
    /^(737|747|757|767|777|787)-/.test(model)
  ) {
    if (/^737-8$|^737-8200$|MAX\s*8/.test(model))
      return { mfr: "BOEING", fleet: "737-MAX 8", cat: "COMMERCIAL" };
    if (/^737-9$|MAX\s*9/.test(model))
      return { mfr: "BOEING", fleet: "737-MAX 9", cat: "COMMERCIAL" };
    if (/^737-7$|MAX\s*7/.test(model))
      return { mfr: "BOEING", fleet: "737-MAX 7", cat: "COMMERCIAL" };
    if (/^737-10$|MAX\s*10/.test(model))
      return { mfr: "BOEING", fleet: "737-MAX 10", cat: "COMMERCIAL" };
    if (/^737-[67][A-Z0-9]/.test(model))
      return { mfr: "BOEING", fleet: "737-700", cat: "COMMERCIAL" };
    if (/^737-8[A-Z0-9]/.test(model)) return { mfr: "BOEING", fleet: "737-800", cat: "COMMERCIAL" };
    if (/^737-9[A-Z0-9]/.test(model)) return { mfr: "BOEING", fleet: "737-900", cat: "COMMERCIAL" };
    if (/^737-[1-5]/.test(model)) return { mfr: "BOEING", fleet: "737-CLASSIC", cat: "COMMERCIAL" };
    if (/^757-2/.test(model)) return { mfr: "BOEING", fleet: "757-200", cat: "COMMERCIAL" };
    if (/^757-3/.test(model)) return { mfr: "BOEING", fleet: "757-300", cat: "COMMERCIAL" };
    if (/^767-2/.test(model)) return { mfr: "BOEING", fleet: "767-200", cat: "COMMERCIAL" };
    if (/^767-3/.test(model)) return { mfr: "BOEING", fleet: "767-300", cat: "COMMERCIAL" };
    if (/^767-4/.test(model)) return { mfr: "BOEING", fleet: "767-400", cat: "COMMERCIAL" };
    if (/^777-2|^777F/.test(model)) return { mfr: "BOEING", fleet: "777-200", cat: "COMMERCIAL" };
    if (/^777-[389]/.test(model)) return { mfr: "BOEING", fleet: "777-300", cat: "COMMERCIAL" };
    if (/^787-8/.test(model)) return { mfr: "BOEING", fleet: "787-8", cat: "COMMERCIAL" };
    if (/^787-9/.test(model)) return { mfr: "BOEING", fleet: "787-9", cat: "COMMERCIAL" };
    if (/^787-10/.test(model)) return { mfr: "BOEING", fleet: "787-10", cat: "COMMERCIAL" };
    if (/^747-[1-4]|^747SP/.test(model))
      return { mfr: "BOEING", fleet: "747-400", cat: "COMMERCIAL" };
    if (/^747-8/.test(model)) return { mfr: "BOEING", fleet: "747-8", cat: "COMMERCIAL" };
    if (/^707|^720|^727/.test(model))
      return { mfr: "BOEING", fleet: "OTHER COMMERCIAL", cat: "COMMERCIAL" };
  }

  if (model.includes("BD-500-1A10") || model.includes("A220-100"))
    return { mfr: "AIRBUS", fleet: "A220-100", cat: "COMMERCIAL" };
  if (model.includes("BD-500-1A11") || model.includes("A220-300"))
    return { mfr: "AIRBUS", fleet: "A220-300", cat: "COMMERCIAL" };

  if (mfrUpper.includes("AIRBUS") || mfrUpper.includes("C SERIES")) {
    if (model.startsWith("A318") || model.startsWith("A319"))
      return { mfr: "AIRBUS", fleet: "A319", cat: "COMMERCIAL" };
    if (model.startsWith("A320")) return { mfr: "AIRBUS", fleet: "A320", cat: "COMMERCIAL" };
    if (model.startsWith("A321")) return { mfr: "AIRBUS", fleet: "A321", cat: "COMMERCIAL" };
    if (model.startsWith("A330-2")) return { mfr: "AIRBUS", fleet: "A330-200", cat: "COMMERCIAL" };
    if (model.startsWith("A330-3") || model.startsWith("A330-8"))
      return { mfr: "AIRBUS", fleet: "A330-300", cat: "COMMERCIAL" };
    if (model.startsWith("A330-9")) return { mfr: "AIRBUS", fleet: "A330-900", cat: "COMMERCIAL" };
    if (model.startsWith("A350-9")) return { mfr: "AIRBUS", fleet: "A350-900", cat: "COMMERCIAL" };
    if (model.startsWith("A350-10"))
      return { mfr: "AIRBUS", fleet: "A350-1000", cat: "COMMERCIAL" };
    if (model.startsWith("A300") || model.startsWith("A310"))
      return { mfr: "AIRBUS", fleet: "A300", cat: "COMMERCIAL" };
    if (model.startsWith("A340"))
      return { mfr: "AIRBUS", fleet: "OTHER COMMERCIAL", cat: "COMMERCIAL" };
  }

  if (/^ATR[\s-]*42/.test(model)) return { mfr: "ATR", fleet: "ATR 42", cat: "COMMERCIAL" };
  if (/^ATR[\s-]*72/.test(model)) return { mfr: "ATR", fleet: "ATR 72", cat: "COMMERCIAL" };
  if (/^DHC-8-4/.test(model))
    return { mfr: "DE HAVILLAND", fleet: "DASH 8-Q400", cat: "COMMERCIAL" };
  if (/^DHC-8-[1-3]/.test(model))
    return { mfr: "DE HAVILLAND", fleet: "DASH 8", cat: "COMMERCIAL" };
  if (mfrUpper.includes("SAAB") && /340|2000/.test(model))
    return { mfr: "SAAB", fleet: "SAAB 340", cat: "COMMERCIAL" };

  if (mfrUpper.includes("EMBRAER")) {
    if (model.includes("EMB-500") || model.includes("PHENOM 100"))
      return { mfr: "EMBRAER", fleet: "PHENOM 100", cat: "GA" };
    if (model.includes("EMB-505") || model.includes("PHENOM 300"))
      return { mfr: "EMBRAER", fleet: "PHENOM 300", cat: "GA" };
    if (/EMB-545|EMB-550|PRAETOR|LEGACY|EMB-135BJ/.test(model))
      return { mfr: "EMBRAER", fleet: "PRAETOR", cat: "GA" };
    if (model.includes("170-200") || model.startsWith("ERJ 175") || model === "E175")
      return { mfr: "EMBRAER", fleet: "E175", cat: "COMMERCIAL" };
    if (model.includes("170-100") || model.startsWith("ERJ 170") || model === "E170")
      return { mfr: "EMBRAER", fleet: "E170", cat: "COMMERCIAL" };
    if (model.includes("190")) return { mfr: "EMBRAER", fleet: "E190", cat: "COMMERCIAL" };
    if (/EMB-135|EMB-140|EMB-145/.test(model))
      return { mfr: "EMBRAER", fleet: "E145", cat: "COMMERCIAL" };
    if (model.includes("EMB-120"))
      return { mfr: "EMBRAER", fleet: "OTHER COMMERCIAL", cat: "COMMERCIAL" };
  }

  if (mfrUpper.includes("LEARJET") || /^LEAR/.test(model))
    return { mfr: "LEARJET", fleet: "LEARJET", cat: "GA" };

  if (
    mfrUpper.includes("BOMBARDIER") ||
    mfrUpper.includes("CANADAIR") ||
    mfrUpper.includes("MHIRJ")
  ) {
    if (model.includes("CL-600-2B19")) return { mfr: "CRJ", fleet: "CRJ-200", cat: "COMMERCIAL" };
    if (model.includes("CL-600-2C1")) return { mfr: "CRJ", fleet: "CRJ-700", cat: "COMMERCIAL" };
    if (model.includes("CL-600-2D") || model.includes("CL-600-2E"))
      return { mfr: "CRJ", fleet: "CRJ-900", cat: "COMMERCIAL" };
    if (model.startsWith("BD-700") || model.includes("GLOBAL"))
      return { mfr: "BOMBARDIER", fleet: "GLOBAL", cat: "GA" };
    if (model.startsWith("BD-100") || model.startsWith("CL-600") || model.includes("CHALLENGER")) {
      return { mfr: "BOMBARDIER", fleet: "CHALLENGER", cat: "GA" };
    }
  }

  if (mfrUpper.includes("MCDONNELL") || mfrUpper.includes("DOUGLAS")) {
    if (model.startsWith("MD-11") || model.startsWith("MD-10"))
      return { mfr: "MD", fleet: "MD-11", cat: "COMMERCIAL" };
    if (model.startsWith("DC-10")) return { mfr: "MD", fleet: "DC-10", cat: "COMMERCIAL" };
    if (model.startsWith("MD-8") || model.startsWith("MD-90") || model.startsWith("DC-9")) {
      return { mfr: "MD", fleet: "MD-80", cat: "COMMERCIAL" };
    }
    if (/^DC-[34678]/.test(model))
      return { mfr: "DOUGLAS", fleet: "OTHER COMMERCIAL", cat: "COMMERCIAL" };
  }

  // 3. Corporate Jets, Turboprops & General Aviation OEMs
  if (mfrUpper.includes("GULFSTREAM") || mfrUpper.includes("ISRAEL AIRCRAFT")) {
    if (/G280|G200|G150|1125|ASTRA|GALAXY/.test(model))
      return { mfr: "GULFSTREAM", fleet: "GULFSTREAM G280", cat: "GA" };
    if (/GVI|G650|G600|G700|G800/.test(model))
      return { mfr: "GULFSTREAM", fleet: "GULFSTREAM G650", cat: "GA" };
    if (/GV|G550|G500/.test(model))
      return { mfr: "GULFSTREAM", fleet: "GULFSTREAM G550", cat: "GA" };
    return { mfr: "GULFSTREAM", fleet: "GULFSTREAM", cat: "GA" };
  }

  if (mfrUpper.includes("DASSAULT") || model.includes("FALCON")) {
    if (/900/.test(model)) return { mfr: "DASSAULT", fleet: "FALCON 900", cat: "GA" };
    if (/2000/.test(model)) return { mfr: "DASSAULT", fleet: "FALCON 2000", cat: "GA" };
    if (/7X|8X|6X|10X/.test(model)) return { mfr: "DASSAULT", fleet: "FALCON 7X/8X", cat: "GA" };
    return { mfr: "DASSAULT", fleet: "FALCON", cat: "GA" };
  }

  if (mfrUpper.includes("CESSNA") || mfrUpper.includes("TEXTRON AVIATION")) {
    if (/^5[0-9]{2}|^6[58][0-9]|^700|^750|CITATION/.test(model))
      return { mfr: "CESSNA", fleet: "CITATION", cat: "GA" };
    if (/^208/.test(model)) return { mfr: "CESSNA", fleet: "CARAVAN 208", cat: "GA" };
    if (/^150|^152|^A150|^A152/.test(model))
      return { mfr: "CESSNA", fleet: "CESSNA 150/152", cat: "GA" };
    if (/^172|^R172|^F172|^P172/.test(model))
      return { mfr: "CESSNA", fleet: "CESSNA 172", cat: "GA" };
    if (/^182|^R182|^T182|^F182/.test(model))
      return { mfr: "CESSNA", fleet: "CESSNA 182", cat: "GA" };
    if (/^206|^U206|^T206|^P206/.test(model))
      return { mfr: "CESSNA", fleet: "CESSNA 206", cat: "GA" };
    if (/^3[1-4][0-9]|^4[0-4][0-9]|^T303/.test(model) || typeAcft === "5") {
      return { mfr: "CESSNA", fleet: "CESSNA TWIN", cat: "GA" };
    }
    return { mfr: "CESSNA", fleet: "CESSNA SINGLE", cat: "GA" };
  }

  if (mfrUpper.includes("PILATUS")) {
    if (model.includes("PC-24")) return { mfr: "PILATUS", fleet: "PC-24", cat: "GA" };
    return { mfr: "PILATUS", fleet: "PC-12", cat: "GA" };
  }

  if (mfrUpper.includes("CIRRUS")) {
    if (model.startsWith("SF50")) return { mfr: "CIRRUS", fleet: "VISION SF50", cat: "GA" };
    if (model.startsWith("SR20")) return { mfr: "CIRRUS", fleet: "CIRRUS SR20", cat: "GA" };
    return { mfr: "CIRRUS", fleet: "CIRRUS SR22", cat: "GA" };
  }

  if (mfrUpper.includes("PIPER")) {
    if (/^PA-28/.test(model)) return { mfr: "PIPER", fleet: "PIPER PA-28", cat: "GA" };
    if (/^PA-44/.test(model)) return { mfr: "PIPER", fleet: "PIPER PA-44", cat: "GA" };
    if (/^PA-46|M350|M500|M600|M700/.test(model))
      return { mfr: "PIPER", fleet: "PIPER M-CLASS", cat: "GA" };
    if (/^PA-(23|30|31|34|39|42)|AEROSTAR/.test(model) || typeAcft === "5") {
      return { mfr: "PIPER", fleet: "PIPER TWIN", cat: "GA" };
    }
    return { mfr: "PIPER", fleet: "PIPER SINGLE", cat: "GA" };
  }

  if (mfrUpper.includes("BEECH") || mfrUpper.includes("HAWKER") || mfrUpper.includes("RAYTHEON")) {
    if (/400|HAWKER|HS\.125|BH\.125|390|PREMIER|MU-300/.test(model)) {
      return { mfr: "BEECHCRAFT", fleet: "BEECHJET / HAWKER", cat: "GA" };
    }
    if (/90|100|200|300|350|1900|KING\s*AIR/.test(model))
      return { mfr: "BEECHCRAFT", fleet: "KING AIR", cat: "GA" };
    if (/55|56|58|60|76|95|BARON|DUKE|DUCHESS/.test(model) || typeAcft === "5") {
      return { mfr: "BEECHCRAFT", fleet: "BARON", cat: "GA" };
    }
    return { mfr: "BEECHCRAFT", fleet: "BONANZA", cat: "GA" };
  }

  if ((mfrUpper.includes("SOCATA") || mfrUpper.includes("DAHER")) && model.includes("TBM")) {
    return { mfr: "DAHER", fleet: "DAHER TBM", cat: "GA" };
  }
  if ((mfrUpper.includes("QUEST") || mfrUpper.includes("DAHER")) && model.includes("KODIAK")) {
    return { mfr: "DAHER", fleet: "KODIAK 100", cat: "GA" };
  }
  if (mfrUpper.includes("DIAMOND")) {
    if (/DA\s*42|DA\s*62/.test(model))
      return { mfr: "DIAMOND", fleet: "DIAMOND DA42/DA62", cat: "GA" };
    return { mfr: "DIAMOND", fleet: "DIAMOND DA20/DA40", cat: "GA" };
  }
  if (mfrUpper.includes("MOONEY") || /^M20/.test(model))
    return { mfr: "MOONEY", fleet: "MOONEY M20", cat: "GA" };
  if (mfrUpper.includes("VANS") || mfrUpper.includes("VAN'S") || /^RV-[0-9]/.test(model)) {
    return { mfr: "VANS", fleet: "VANS RV", cat: "GA" };
  }

  // 4. Catch-All Transport vs. General Aviation
  if (
    (acWeight === "CLASS 3" && seats >= 20) ||
    /BAE[\s-]*146|AVRO|DORNIER\s*328|FOKKER|CONVAIR|SD3-60|SA227|382G/.test(model)
  ) {
    return {
      mfr: mfrUpper.slice(0, 18) || "COMMERCIAL",
      fleet: "OTHER COMMERCIAL",
      cat: "COMMERCIAL"
    };
  }

  return { mfr: mfrUpper.slice(0, 18) || "GA", fleet: "OTHER GA", cat: "GA" };
}

const REGISTRANT_CARRIER_RULES = [
  { code: "AA", re: /\bAMERICAN AIRLINES\b/ },
  { code: "DL", re: /\bDELTA AIR LINES\b|\bDELTA AIRLINES\b/ },
  { code: "UA", re: /\bUNITED AIR LINES\b|\bUNITED AIRLINES\b/ },
  { code: "WN", re: /\bSOUTHWEST AIRLINES\b/ },
  { code: "AS", re: /\bALASKA AIRLINES\b/ },
  { code: "B6", re: /\bJETBLUE AIRWAYS\b|\bJETBLUE\b/ },
  { code: "NK", re: /\bSPIRIT AIRLINES\b/ },
  { code: "F9", re: /\bFRONTIER AIRLINES\b/ },
  { code: "G4", re: /\bALLEGIANT AIR\b/ },
  { code: "HA", re: /\bHAWAIIAN AIRLINES\b|\bHAWAIIAN HAL\b/ },
  { code: "SY", re: /\bSUN COUNTRY\b|\bMN AIRLINES\b/ },
  { code: "FX", re: /\bFEDERAL EXPRESS\b|\bFEDEX\b/ },
  { code: "5X", re: /\bUNITED PARCEL SERVICE\b|\bUPS CO\b/ },
  { code: "OO", re: /\bSKYWEST AIRLINES\b|\bSKYWEST LEASING\b/ },
  { code: "YX", re: /\bREPUBLIC AIRWAYS\b|\bREPUBLIC AIRLINE\b/ },
  { code: "9E", re: /\bENDEAVOR AIR\b/ },
  { code: "MQ", re: /\bENVOY AIR\b|\bAMERICAN EAGLE AIRLINES\b/ },
  { code: "OH", re: /\bPSA AIRLINES\b/ },
  { code: "QX", re: /\bHORIZON AIR\b/ },
  { code: "YV", re: /\bMESA AIRLINES\b/ },
  { code: "G7", re: /\bGOJET AIRLINES\b/ },
  { code: "C5", re: /\bCOMMUTEAIR\b|\bCHAMPLAIN ENTERPRISES\b/ },
  { code: "ZW", re: /\bAIR WISCONSIN\b/ },
  { code: "5Y", re: /\bATLAS AIR\b/ },
  { code: "K4", re: /\bKALITTA AIR\b/ },
  { code: "ABX", re: /\bABX AIR\b/ },
  { code: "8C", re: /\bAIR TRANSPORT INTERNATIONAL\b/ },
  { code: "PO", re: /\bPOLAR AIR CARGO\b/ },
  { code: "M6", re: /\bAMERIJET\b/ },
  { code: "MX", re: /\bBREEZE AVIATION\b|\bBREEZE AIRWAYS\b/ },
  { code: "XP", re: /\bAVELO AIRLINES\b|\bTEMPO AVIATION\b/ }
];

const REGISTRANT_TRUST_RE =
  /\bBANK OF UTAH\b|\bWILMINGTON TRUST\b|\bUMB BANK\b|\bWELLS FARGO\b|\bTVPX\b|\bU\s*S\s*BANK\b|\bCITIBANK\b|\bDEUTSCHE BANK\b|\bBOKF\b|\bOWNER TRUST\b|\bAIRCRAFT TRUST\b|\bTRUSTEE\b/;

export function normalizeFaaRegistrant(rawName) {
  const upper = String(rawName || "")
    .trim()
    .toUpperCase()
    .replace(/[.,/&-]+/g, " ")
    .replace(/\s+/g, " ");
  if (!upper) return "";

  for (const rule of REGISTRANT_CARRIER_RULES) {
    if (rule.re.test(upper)) return rule.code;
  }
  if (REGISTRANT_TRUST_RE.test(upper)) return "TRUST";
  return "";
}

function getShardPrefix(tail) {
  const body = tail.replace(/^N/i, "").toUpperCase();
  return body.slice(0, 2).padEnd(2, "_");
}

export function parseFaaTables(acftRefText, masterText) {
  const refMap = new Map();
  for (const line of acftRefText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = splitCsvLine(line);
    const code = (cols[0] ?? "").replace(/^\uFEFF/, "").trim();
    const mfr = (cols[1] ?? "").trim();
    const model = (cols[2] ?? "").trim();
    if (!code || code === "CODE") continue;
    const norm = normalizeFaaModel(mfr, model, {
      typeAcft: cols[3] ?? "",
      seats: cols[8] ?? "",
      acWeight: cols[9] ?? ""
    });
    if (norm) {
      refMap.set(code, { ...norm, model });
    }
  }

  const commercialTails = {};
  const gaShards = {};
  let nameColIdx = 6;

  for (const line of masterText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = splitCsvLine(line);
    const nRaw = (cols[0] ?? "")
      .replace(/^\uFEFF/, "")
      .trim()
      .toUpperCase();
    if (!nRaw) continue;
    if (nRaw === "N-NUMBER") {
      const detectedIdx = cols.findIndex((c) => c.trim().toUpperCase() === "NAME");
      if (detectedIdx !== -1) nameColIdx = detectedIdx;
      continue;
    }

    const mfrMdlCode = (cols[2] ?? "").trim();
    const statusCode = (cols[20] ?? "").trim().toUpperCase();
    const hex = (cols[33] ?? "").trim().toUpperCase();
    if (statusCode === "D") continue;

    const ref = refMap.get(mfrMdlCode);
    if (!ref) continue;

    const tail = nRaw.startsWith("N") ? nRaw : `N${nRaw}`;
    const baseEntry = {
      mfr: ref.mfr,
      model: ref.model,
      fleet: ref.fleet,
      cat: ref.cat,
      ...(/^[0-9A-F]{6}$/.test(hex) ? { hex } : {})
    };

    if (ref.cat === "COMMERCIAL") {
      const reg = normalizeFaaRegistrant(cols[nameColIdx] ?? "");
      commercialTails[tail] = reg ? { ...baseEntry, reg } : baseEntry;
    } else {
      const shardKey = getShardPrefix(tail);
      if (!gaShards[shardKey]) gaShards[shardKey] = {};
      gaShards[shardKey][tail] = baseEntry;
    }
  }

  return { commercialTails, gaShards };
}

async function fetchZipOnce() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const res = await fetch(FAA_ZIP_URL, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/zip,application/octet-stream,*/*",
        "Accept-Language": "en-US,en;q=0.9"
      }
    });
    if (!res.ok) throw new Error(`FAA download failed with HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function loadZipBuffer(args) {
  const inputIdx = args.indexOf("--input");
  if (inputIdx !== -1 && args[inputIdx + 1]) {
    const localPath = args[inputIdx + 1];
    if (!existsSync(localPath)) throw new Error(`FAA ZIP not found at ${localPath}`);
    return new Uint8Array(readFileSync(localPath));
  }
  if (args.includes("--fetch")) {
    try {
      return await fetchZipOnce();
    } catch {
      return await fetchZipOnce();
    }
  }
  return null;
}

function sortObjectKeys(record) {
  const sorted = {};
  for (const key of Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    sorted[key] = record[key];
  }
  return sorted;
}

function resolveReusableGeneratedAt(existingPackPath, nextCommercialTails, nextGaShards) {
  if (!existsSync(existingPackPath)) return null;
  try {
    const existingPack = JSON.parse(readFileSync(existingPackPath, "utf8"));
    if (
      typeof existingPack?.generatedAt !== "string" ||
      !existingPack.generatedAt ||
      JSON.stringify(existingPack.tails ?? {}) !== JSON.stringify(nextCommercialTails)
    ) {
      return null;
    }
    const existingShardFiles = existsSync(SHARDS_DIR)
      ? readdirSync(SHARDS_DIR)
          .filter((f) => f.endsWith(".json"))
          .sort()
      : [];
    const expectedShardFiles = Object.keys(nextGaShards)
      .map((prefix) => `${prefix}.json`)
      .sort();
    if (JSON.stringify(existingShardFiles) !== JSON.stringify(expectedShardFiles)) {
      return null;
    }
    for (const [prefix, shardMap] of Object.entries(nextGaShards)) {
      const shardPath = join(SHARDS_DIR, `${prefix}.json`);
      if (!existsSync(shardPath)) return null;
      const diskShardRaw = readFileSync(shardPath, "utf8");
      if (diskShardRaw !== JSON.stringify(shardMap)) return null;
    }
    return existingPack.generatedAt;
  } catch {
    return null;
  }
}

async function main() {
  mkdirSync(FAA_OUT_DIR, { recursive: true });
  mkdirSync(SHARDS_DIR, { recursive: true });

  const args = process.argv.slice(2);
  const zipBytes = await loadZipBuffer(args);
  const existingPack = join(FAA_OUT_DIR, "commercial-pack.json");

  if (!zipBytes && !args.includes("--seed") && existsSync(existingPack)) {
    console.log("DownLock HUD FAA pack already present — skipping seed overwrite.");
    return;
  }

  const decoder = new TextDecoder("utf-8");
  let commercialTails = SEED_COMMERCIAL_TAILS;
  let gaShards = SEED_GA_SHARDS;

  if (zipBytes) {
    const unzipped = unzipSync(zipBytes);
    const findKey = (target) => Object.keys(unzipped).find((k) => k.toUpperCase().endsWith(target));
    const refKey = findKey("ACFTREF.TXT");
    const masterKey = findKey("MASTER.TXT");
    if (!refKey || !masterKey) throw new Error("FAA ZIP missing ACFTREF.txt or MASTER.txt");

    const parsed = parseFaaTables(
      decoder.decode(unzipped[refKey]),
      decoder.decode(unzipped[masterKey])
    );
    commercialTails = { ...SEED_COMMERCIAL_TAILS, ...parsed.commercialTails };
    gaShards = parsed.gaShards;
  }

  const sortedCommercialTails = sortObjectKeys(commercialTails);
  const sortedGaShards = {};
  for (const prefix of Object.keys(gaShards).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    sortedGaShards[prefix] = sortObjectKeys(gaShards[prefix]);
  }

  const preservedGeneratedAt = resolveReusableGeneratedAt(
    existingPack,
    sortedCommercialTails,
    sortedGaShards
  );
  const generatedAt = preservedGeneratedAt ?? new Date().toISOString();

  if (zipBytes) {
    const nextShardFiles = new Set(Object.keys(sortedGaShards).map((prefix) => `${prefix}.json`));
    for (const oldFile of readdirSync(SHARDS_DIR)) {
      if (oldFile.endsWith(".json") && !nextShardFiles.has(oldFile)) {
        rmSync(join(SHARDS_DIR, oldFile), { force: true });
      }
    }
  }

  writeFileSync(
    existingPack,
    JSON.stringify({ version: 2, generatedAt, tails: sortedCommercialTails }),
    "utf8"
  );

  for (const [prefix, map] of Object.entries(sortedGaShards)) {
    writeFileSync(join(SHARDS_DIR, `${prefix}.json`), JSON.stringify(map), "utf8");
  }

  console.log(
    `DownLock HUD FAA pack written: ${Object.keys(sortedCommercialTails).length} commercial tails, ${Object.keys(sortedGaShards).length} GA shards.`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("DownLock HUD FAA build failed:", err);
    process.exit(1);
  });
}
