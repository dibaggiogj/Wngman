import { version as PACKAGE_VERSION } from "../package.json";

export const WORKER_VERSION: string = PACKAGE_VERSION;

export const WORKER_NON_K_ICAO_BY_IATA3: Readonly<Record<string, string>> = {
  ANC: "PANC",
  FAI: "PAFA",
  JNU: "PAJN",
  HNL: "PHNL",
  OGG: "PHOG",
  KOA: "PHKO",
  LIH: "PHLI",
  ITO: "PHTO",
  SJU: "TJSJ",
  STT: "TIST",
  STX: "TISX",
  GUM: "PGUM",
  YYZ: "CYYZ",
  YVR: "CYVR",
  YUL: "CYUL",
  YYC: "CYYC",
  YEG: "CYEG",
  YOW: "CYOW",
  YWG: "CYWG",
  YHZ: "CYHZ",
  YQB: "CYQB",
  YYJ: "CYYJ",
  LHR: "EGLL",
  LGW: "EGKK",
  MAN: "EGCC",
  EDI: "EGPH",
  DUB: "EIDW",
  CDG: "LFPG",
  ORY: "LFPO",
  FRA: "EDDF",
  MUC: "EDDM",
  AMS: "EHAM",
  MAD: "LEMD",
  BCN: "LEBL",
  FCO: "LIRF",
  ZRH: "LSZH",
  MEX: "MMMX",
  CUN: "MMUN",
  GDL: "MMGL",
  SJD: "MMSD",
  PVR: "MMPR",
  MTY: "MMMY",
  PTY: "MPTO",
  SJO: "MROC",
  SAL: "MSLP",
  GUA: "MGGT",
  BZE: "MZBZ",
  LIR: "MRLB",
  NAS: "MYNN",
  MBJ: "MKJS",
  PUJ: "MDPC",
  AUA: "TNCA",
  CUR: "TNCC",
  SXM: "TNCM",
  PLS: "MBPV",
  GCM: "MWCR",
  BOG: "SKBO",
  LIM: "SPJC",
  GRU: "SBGR",
  GIG: "SBGL",
  EZE: "SAEZ",
  SCL: "SCEL",
  NRT: "RJAA",
  HND: "RJTT",
  KIX: "RJBB",
  ICN: "RKSI",
  HKG: "VHHH",
  TPE: "RCTP",
  SIN: "WSSS",
  SYD: "YSSY",
  MEL: "YMML",
  AKL: "NZAA",
  DXB: "OMDB",
  DOH: "OTHH",
  TLV: "LLBG"
};

export const WORKER_IATA3_BY_NON_K_ICAO: Readonly<Record<string, string>> = Object.entries(
  WORKER_NON_K_ICAO_BY_IATA3
).reduce<Record<string, string>>((acc, [iata, icao]) => {
  acc[icao] = iata;
  return acc;
}, {});

export const WORKER_STATION_TIMEZONES: Readonly<Record<string, string>> = {
  ANC: "America/Anchorage",
  FAI: "America/Anchorage",
  JNU: "America/Juneau",
  HNL: "Pacific/Honolulu",
  OGG: "Pacific/Honolulu",
  KOA: "Pacific/Honolulu",
  LIH: "Pacific/Honolulu",
  ITO: "Pacific/Honolulu",
  SJU: "America/Puerto_Rico",
  STT: "America/St_Thomas",
  STX: "America/St_Thomas",
  GUM: "Pacific/Guam",
  PHX: "America/Phoenix",
  TUS: "America/Phoenix",
  SEA: "America/Los_Angeles",
  PDX: "America/Los_Angeles",
  GEG: "America/Los_Angeles",
  SFO: "America/Los_Angeles",
  OAK: "America/Los_Angeles",
  SJC: "America/Los_Angeles",
  SMF: "America/Los_Angeles",
  RNO: "America/Los_Angeles",
  LAX: "America/Los_Angeles",
  BUR: "America/Los_Angeles",
  LGB: "America/Los_Angeles",
  ONT: "America/Los_Angeles",
  SNA: "America/Los_Angeles",
  PSP: "America/Los_Angeles",
  SAN: "America/Los_Angeles",
  LAS: "America/Los_Angeles",
  DEN: "America/Denver",
  COS: "America/Denver",
  SLC: "America/Denver",
  BOI: "America/Boise",
  ABQ: "America/Denver",
  ELP: "America/Denver",
  DAL: "America/Chicago",
  DFW: "America/Chicago",
  HOU: "America/Chicago",
  IAH: "America/Chicago",
  AUS: "America/Chicago",
  SAT: "America/Chicago",
  MAF: "America/Chicago",
  LBB: "America/Chicago",
  OKC: "America/Chicago",
  TUL: "America/Chicago",
  ICT: "America/Chicago",
  LIT: "America/Chicago",
  MCI: "America/Chicago",
  STL: "America/Chicago",
  OMA: "America/Chicago",
  DSM: "America/Chicago",
  MSP: "America/Chicago",
  MKE: "America/Chicago",
  ORD: "America/Chicago",
  MDW: "America/Chicago",
  BNA: "America/Chicago",
  MEM: "America/Chicago",
  BHM: "America/Chicago",
  MSY: "America/Chicago",
  PNS: "America/Chicago",
  ATL: "America/New_York",
  CLT: "America/New_York",
  RDU: "America/New_York",
  CHS: "America/New_York",
  MYR: "America/New_York",
  GSP: "America/New_York",
  SAV: "America/New_York",
  JAX: "America/New_York",
  MCO: "America/New_York",
  TPA: "America/New_York",
  SRQ: "America/New_York",
  RSW: "America/New_York",
  PBI: "America/New_York",
  FLL: "America/New_York",
  MIA: "America/New_York",
  IND: "America/Indiana/Indianapolis",
  SDF: "America/Kentucky/Louisville",
  CVG: "America/New_York",
  CMH: "America/New_York",
  CLE: "America/New_York",
  DTW: "America/Detroit",
  GRR: "America/Detroit",
  PIT: "America/New_York",
  PHL: "America/New_York",
  BWI: "America/New_York",
  DCA: "America/New_York",
  IAD: "America/New_York",
  RIC: "America/New_York",
  ORF: "America/New_York",
  EWR: "America/New_York",
  JFK: "America/New_York",
  LGA: "America/New_York",
  ISP: "America/New_York",
  BUF: "America/New_York",
  ROC: "America/New_York",
  ALB: "America/New_York",
  BDL: "America/New_York",
  PVD: "America/New_York",
  BOS: "America/New_York",
  MHT: "America/New_York",
  PWM: "America/New_York"
};

const KNOWN_CATALOG_ICAOS: ReadonlySet<string> = new Set<string>([
  ...Object.values(WORKER_NON_K_ICAO_BY_IATA3),
  ...Object.keys(WORKER_STATION_TIMEZONES).map(
    (iata3) => WORKER_NON_K_ICAO_BY_IATA3[iata3] ?? `K${iata3}`
  )
]);

const VALID_CIVIL_ICAO_REGION_RE =
  /^(?:K[A-Z]{3}|P[A-Z]{3}|C[YZ][A-Z]{2}|T[IJN][A-Z]{2}|M[A-Z]{3}|E[DGHI][A-Z]{2}|L[EFIRSZ][A-Z]{2}|S[ABCP][A-Z]{2}|R[JKT][A-Z]{2}|Y[SM][A-Z]{2}|O[MT][A-Z]{2}|VHHH|WSSS|NZAA)$/;

export function isAllowedFlightLookupStationIcao(icao: string): boolean {
  const clean = icao.trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(clean)) return false;
  if (clean === "ZZZZ" || clean === "XXXX" || clean === "KKKK") return false;
  return KNOWN_CATALOG_ICAOS.has(clean) || VALID_CIVIL_ICAO_REGION_RE.test(clean);
}

export function formatEtaInStationTz(
  isoRaw: string,
  stationIcao: string,
  toStation3: (raw: string) => string
): string {
  if (!isoRaw) return "";
  const date = new Date(isoRaw);
  if (Number.isNaN(date.getTime())) return "";
  const sta3 = toStation3(stationIcao);
  const tz = WORKER_STATION_TIMEZONES[sta3];
  if (!tz) {
    const hh = String(date.getUTCHours()).padStart(2, "0");
    const mm = String(date.getUTCMinutes()).padStart(2, "0");
    return `${hh}:${mm}Z`;
  }
  try {
    const formatted = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: tz
    }).format(date);
    return formatted.startsWith("24:") ? `00:${formatted.slice(3)}` : formatted;
  } catch {
    const hh = String(date.getUTCHours()).padStart(2, "0");
    const mm = String(date.getUTCMinutes()).padStart(2, "0");
    return `${hh}:${mm}Z`;
  }
}

export function mapApiModelToFleet(rawModel: string): string {
  const s = rawModel.trim().toUpperCase();
  if (!s) return "";

  // Boeing 737 MAX / NG / Classic & 717
  if (/\bB3XM\b|MAX[\s-]*10|\b737[\s-]*10\b/.test(s)) return "737-MAX 10";
  if (/\bB39M\b|MAX[\s-]*9|\b737-9\b/.test(s)) return "737-MAX 9";
  if (/\bB38M\b|MAX[\s-]*8|\b737-8\b/.test(s)) return "737-MAX 8";
  if (/\bB37M\b|MAX[\s-]*7|\b737-7\b/.test(s)) return "737-MAX 7";
  if (/\bB738\b|737-800|737-8[A-Z0-9]{2}/.test(s)) return "737-800";
  if (/\bB737\b|737-700|737-7[A-Z0-9]{2}/.test(s)) return "737-700";
  if (/\bB739\b|\bB739ER\b|737-900/.test(s)) return "737-900";
  if (/\bB73[2345]\b|737-[2345]00|737[\s-]*CLASSIC/.test(s)) return "737-CLASSIC";
  if (/\bB712\b|717-200|\b717\b/.test(s)) return "717-200";

  // Boeing Widebodies & 757
  if (/\bB748\b|747-8/.test(s)) return "747-8";
  if (/\bB744\b|747-400/.test(s)) return "747-400";
  if (/\bB753\b|757-3/.test(s)) return "757-300";
  if (/\bB752\b|757-2|\b757\b/.test(s)) return "757-200";
  if (/\bB764\b|767-4/.test(s)) return "767-400";
  if (/\bB763\b|767-3/.test(s)) return "767-300";
  if (/\bB762\b|767-2/.test(s)) return "767-200";
  if (/\bB77W\b|\bB773\b|777-3/.test(s)) return "777-300";
  if (/\bB772\b|\bB77L\b|777-2|\b777\b/.test(s)) return "777-200";
  if (/\bB78X\b|787-10/.test(s)) return "787-10";
  if (/\bB789\b|787-9/.test(s)) return "787-9";
  if (/\bB788\b|787-8/.test(s)) return "787-8";

  // Airbus Narrowbody & Widebody (canonical fleets.ts names: A319, A320, A321)
  if (/\bBCS1\b|A220-100|BD-500-1A10|CS100/.test(s)) return "A220-100";
  if (/\bBCS3\b|A220-300|BD-500-1A11|CS300/.test(s)) return "A220-300";
  if (/\bA306\b|\bA30B\b|A300/.test(s)) return "A300";
  if (/\bA19N\b|\bA319\b|A319[\s-]*NEO/.test(s)) return "A319";
  if (/\bA20N\b|\bA320\b|A320[\s-]*NEO/.test(s)) return "A320";
  if (/\bA21N\b|\bA321\b|A321[\s-]*NEO/.test(s)) return "A321";
  if (/\bA339\b|A330-900|A330[\s-]*900NEO/.test(s)) return "A330-900";
  if (/\bA333\b|A330-300/.test(s)) return "A330-300";
  if (/\bA332\b|A330-200/.test(s)) return "A330-200";
  if (/\bA35K\b|A350-1000/.test(s)) return "A350-1000";
  if (/\bA359\b|A350-900|\bA350\b/.test(s)) return "A350-900";

  // Embraer, CRJ, MD/Douglas & Commercial Turboprops
  if (/\bE145\b|\bE135\b|ERJ[\s-]*145/.test(s)) return "E145";
  if (/\bE75[LS]\b|\bE175\b|170-200/.test(s)) return "E175";
  if (/\bE170\b|170-100/.test(s)) return "E170";
  if (/\bE190\b|\bE195\b|\bE290\b|190-/.test(s)) return "E190";
  if (/\bCRJ9\b|CRJ[\s-]*900|CL-600-2D24/.test(s)) return "CRJ-900";
  if (/\bCRJ7\b|CRJ[\s-]*700|CL-600-2C10/.test(s)) return "CRJ-700";
  if (/\bCRJ2\b|\bCRJ1\b|CRJ[\s-]*200|CL-600-2B19/.test(s)) return "CRJ-200";
  if (/\bMD11\b|MD-11/.test(s)) return "MD-11";
  if (/\bDC10\b|DC-10/.test(s)) return "DC-10";
  if (/\bMD8[012378]\b|MD-8[0-9]/.test(s)) return "MD-80";
  if (/\bAT7[256]\b|ATR[\s-]*72/.test(s)) return "ATR 72";
  if (/\bAT4[356]\b|ATR[\s-]*42/.test(s)) return "ATR 42";
  if (/\bDH8D\b|Q400|DASH[\s-]*8[\s-]*Q?400/.test(s)) return "DASH 8-Q400";
  if (/\bDH8[ABC]\b|DHC-8|DASH[\s-]*8/.test(s)) return "DASH 8";
  if (/\bSF34\b|SAAB[\s-]*340/.test(s)) return "SAAB 340";

  return "";
}

export function normalizeWorkerAircraftTail(raw: string): string {
  const clean = raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/[^A-Z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!clean) return "";

  if (/^[A-Z0-9]{1,3}-[A-Z0-9]{1,5}$/.test(clean) && !clean.startsWith("N-")) {
    return clean;
  }
  const noHyphen = clean.replace(/-/g, "");
  if (/^N[1-9][0-9A-Z]{0,7}$/.test(noHyphen) && noHyphen.length >= 2) {
    return noHyphen;
  }
  if (/^[1-9]\d{0,3}[A-Z]{1,2}$/.test(noHyphen) && noHyphen.length <= 6) {
    return `N${noHyphen}`;
  }
  if (/^[1-9]\d{1,3}$/.test(noHyphen)) {
    return `N${noHyphen}`;
  }
  if (/^[A-MO-Z][A-Z0-9]{2,6}$/.test(clean)) {
    return clean;
  }
  return "";
}
