export const APP_NAME = "DownLock HUD";
export const APP_SHORT_NAME = "DownLock";
export const APP_VERSION = "2.0.0";
export const APP_BUILD_DATE = "2026-12-03";

export const IDB_NAME = "downlock_db_v1";
export const IDB_VERSION = 1;
export const FAA_SHARDS_CACHE_NAME = "downlock-faa-shards-v1" as const;
export const HOLD_CONFIRM_MS = 700;
export const UNDO_TOAST_MS = 5_000;

export const IDB_STORES = {
  PROFILE_PREFS: "profile_prefs",
  KNOWN_TAILS: "known_tails",
  AIRCRAFT_TABS: "aircraft_tabs",
  HOME_WORKSPACE: "home_workspace",
  DOCS_META: "docs_meta",
  DOC_FOLDERS: "doc_folders",
  TASK_TEMPLATES: "task_templates",
  LOTO_CONFIG: "loto_config",
  WEATHER_CACHE: "weather_cache",
  LOBBY_FAVORITES: "lobby_favorites",
  WORK_HISTORY: "work_history",
  OPFS_FALLBACK: "opfs_fallback_blobs"
} as const;

export type IdbStoreName = (typeof IDB_STORES)[keyof typeof IDB_STORES];

export const LIMITS = {
  MAX_OPEN_AIRCRAFT: 6,
  MAX_AIRCRAFT_TIMERS: 5,
  MAX_FAVORITE_LOBBIES: 15,
  MAX_STATION_LOBBIES: 50,
  LOBBY_NAME_MIN_LEN: 2,
  LOBBY_NAME_MAX_LEN: 24,
  CHAT_MAX_CHARS: 800,
  CHAT_RETENTION_MS: 10 * 60 * 60 * 1000,
  LOBBY_IDLE_PRUNE_MS: 30 * 24 * 60 * 60 * 1000,
  WORK_HISTORY_RETENTION_DAYS: 30,
  WORK_HISTORY_RETENTION_MS: 30 * 24 * 60 * 60 * 1000,
  RUN_TAXI_EXPIRING_DAYS: 30,
  FETCH_TIMEOUT_MS: 8_000,
  AC_SYNC_DEBOUNCE_MS: 400,
  LOBBY_POLL_ACTIVE_MS: 12_000,
  LOBBY_POLL_IDLE_MS: 20_000,
  LOBBY_POLL_JITTER_MS: 5_000,
  MAX_DOC_BYTES: 15 * 1024 * 1024,
  QR_CARD_MAX_BYTES: 850,
  DIAGNOSTICS_RING_MAX: 25,
  UI_SCALE_MIN: 80,
  UI_SCALE_MAX: 120,
  UI_SCALE_STEP: 5,
  UI_SCALE_DEFAULT: 100
} as const;

export const BACKUP_LIMITS = {
  UNIFIED_BACKUP_FILENAME: "downlock-backup.zip",
  MAX_ZIP_ARCHIVE_BYTES: 150 * 1024 * 1024,
  MAX_ZIP_UNCOMPRESSED_BYTES: 250 * 1024 * 1024,
  MAX_ZIP_MANIFEST_BYTES: 1 * 1024 * 1024,
  MAX_JSON_BACKUP_BYTES: 10 * 1024 * 1024,
  DOWNLOAD_BLOB_REVOKE_TTL_MS: 30_000,
  SAFARI_GESTURE_FRESH_MS: 800
} as const;

export const COMMON_STATIONS_3: readonly string[] = [
  "ABQ", "ALB", "ANC", "ATL", "AUS", "BDL", "BHM", "BNA", "BOI", "BOS",
  "BUF", "BUR", "BWI", "CHS", "CLE", "CLT", "CMH", "COS", "CVG", "DAL",
  "DCA", "DEN", "DFW", "DSM", "DTW", "ELP", "EWR", "FLL", "GEG", "GRR",
  "GSP", "HNL", "HOU", "IAD", "IAH", "ICT", "IND", "ISP", "ITO", "JAX",
  "JFK", "KOA", "LAS", "LAX", "LBB", "LGA", "LGB", "LIH", "LIT", "MAF",
  "MCI", "MCO", "MDW", "MEM", "MHT", "MIA", "MKE", "MSP", "MSY", "MYR",
  "OAK", "OGG", "OKC", "OMA", "ONT", "ORD", "ORF", "PBI", "PDX", "PHL",
  "PHX", "PIT", "PSP", "PVD", "PWM", "RDU", "RIC", "RNO", "ROC", "RSW",
  "SAN", "SAT", "SAV", "SDF", "SEA", "SFO", "SJC", "SJU", "SLC", "SMF",
  "SNA", "SRQ", "STL", "TPA", "TUL", "TUS"
];

export const NON_K_US_ICAO_MAP: Readonly<Record<string, string>> = {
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
  // Major Canadian & international line stations (prevents KYYZ / KGLL mangling)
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

export const STATION_TIMEZONES: Readonly<Record<string, string>> = {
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

export const ATA_CHAPTERS: readonly string[] = [
  "GENERAL",
  "05 TIME LIMITS / CHECKS",
  "12 SERVICING",
  "21 AIR CONDITIONING",
  "22 AUTO FLIGHT",
  "23 COMMUNICATIONS",
  "24 ELEC",
  "25 EQUIPMENT / FURNISHINGS",
  "26 FIRE PROTECTION",
  "27 FLIGHT CONTROLS",
  "28 FUEL",
  "29 HYD",
  "30 ICE & RAIN",
  "31 INDICATING / RECORDING",
  "32 LANDING GEAR",
  "33 LIGHTS",
  "34 NAVIGATION",
  "35 OXYGEN",
  "36 PNEUMATIC",
  "38 WATER / WASTE",
  "49 APU",
  "51/57 STRUCTURES / WINGS",
  "52 DOORS",
  "53/56 FUSELAGE / WINDOWS",
  "71/72 POWERPLANT / ENG",
  "73/80 ENGINE FUEL / START",
  "78 EXHAUST / T/R",
  "79 ENGINE OIL"
];

export const FEEDBACK_RATING_CATEGORIES: readonly { id: string; label: string }[] = [
  { id: "overall", label: "OVERALL LINE / HANGAR USEFULNESS" },
  { id: "safety", label: "LOTO & COWLS / DOORS TRACKING" },
  { id: "voice", label: "VOICE → TEXT & CREW COMMS" },
  { id: "library", label: "LOCAL LIBRARY, TASKS & QR SHARING" },
  { id: "speed", label: "OFFLINE SPEED & RELIABILITY" }
];

export interface WhatsNewRelease {
  readonly version: string;
  readonly date: string;
  readonly summary: string;
  readonly highlights: readonly { readonly title: string; readonly detail: string }[];
  readonly bullets: readonly string[];
}

export const WHATS_NEW_RELEASES: readonly WhatsNewRelease[] = [
  {
    version: "2.0.0",
    date: "12/03/26",
    summary:
      "Modular offline-first rebuild with multi-fleet support, local device photos and PDFs, and Cowls / Doors tracking.",
    highlights: [
      {
        title: "MULTI-FLEET FAA REGISTRY & LOCAL ETOPS MEMORY",
        detail:
          "Supports Commercial and General Aviation fleets with 3–4 digit nose lookup and automatic on-device ETOPS recall."
      },
      {
        title: "1-TAP COWLS / DOORS SAFEGUARD + CUSTOM FLEET CARDS",
        detail:
          "Tracks fan and core cowls plus custom fleet doors and access panels with Left Rail safety alerts and closeout warnings."
      },
      {
        title: "UNIFIED NOTEPAD / PHOTOS & CANVAS PDF LIBRARY",
        detail:
          "Local device photos, smooth multi-page PDF viewing, .ZIP library backups, and peer-to-peer Crew QR unlock."
      }
    ],
    bullets: [
      "Added Find Lobby search and up to 15 favorite station lobbies.",
      "Added Run / Taxi wallet-card front and back local scanner on Profile.",
      "Upgraded Weather radar with interactive pan/zoom, re-center, and offline forecast cache.",
      "Single-origin IT-safe offline architecture — all manuals, photos, and notes stay on your device."
    ]
  }
];
