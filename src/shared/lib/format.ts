import {
  COMMON_STATIONS_3,
  NON_K_US_ICAO_MAP,
  STATION_TIMEZONES
} from "@shared/config/constants";

export type OsPlatformKind = "ipados" | "ios" | "android" | "desktop";

export type DetectedBrowserFamily =
  | "samsung"
  | "firefox"
  | "edge"
  | "brave"
  | "chrome"
  | "safari"
  | "generic";

export interface DevicePlatformInfo {
  readonly os: OsPlatformKind;
  readonly isIpad: boolean;
  readonly isIos: boolean;
  readonly isAndroid: boolean;
  readonly isStandalone: boolean;
}

export type ParsedTailInput =
  | { readonly kind: "tail"; readonly normalized: string }
  | { readonly kind: "nose"; readonly normalized: string }
  | { readonly kind: "invalid"; readonly normalized: string };

const ICAO_TO_IATA3_MAP: Readonly<Record<string, string>> = Object.entries(
  NON_K_US_ICAO_MAP
).reduce<Record<string, string>>((acc, [iata3, icao4]) => {
  acc[icao4] = iata3;
  return acc;
}, {});

const US_K_STATION_SET = new Set<string>(COMMON_STATIONS_3);
const US_Y_STATIONS = new Set<string>(["YKM", "YUM", "YNG", "YIP", "YKN"]);
const learnedNonKIcaoBySta3 = new Map<string, string>();

function rememberLearnedNonKIcao(sta3: string, icao4: string): void {
  if (
    sta3.length !== 3 ||
    icao4.length !== 4 ||
    icao4.startsWith("K") ||
    US_K_STATION_SET.has(sta3) ||
    NON_K_US_ICAO_MAP[sta3]
  ) {
    return;
  }
  if (learnedNonKIcaoBySta3.size >= 64 && !learnedNonKIcaoBySta3.has(sta3)) {
    const oldest = learnedNonKIcaoBySta3.keys().next().value;
    if (oldest) learnedNonKIcaoBySta3.delete(oldest);
  }
  learnedNonKIcaoBySta3.set(sta3, icao4);
}

export const isStudioHashRoute = (rawHash: string): boolean =>
  /^#\/?studio$/i.test(rawHash.trim());

export const isPortalHashRoute = (rawHash: string): boolean =>
  /^#\/?portal(?:\?|$)/i.test(rawHash.trim());

export function escHtml(value: unknown): string {
  const str = value === null || value === undefined ? "" : String(value);
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function makeId(prefix = "id"): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "") || "id";
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${cleanPrefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  }
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${cleanPrefix}_${hex}`;
}

/**
 * Converts a 3- or 4-letter station code into its 3-letter display form
 * (e.g., KDAL -> DAL, PANC -> ANC, PHNL -> HNL, TJSJ -> SJU).
 */
export function normalizeStation3(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (clean.length < 3) return "";
  if (clean.length === 3) return clean;

  const trimmed4 = clean.slice(0, 4);
  const mappedNonK = ICAO_TO_IATA3_MAP[trimmed4];
  if (mappedNonK) return mappedNonK;

  if (trimmed4.startsWith("K") && trimmed4.length === 4) {
    return trimmed4.slice(1);
  }
  if (trimmed4.startsWith("C") && trimmed4.length === 4) {
    const sta3 = trimmed4.slice(1);
    rememberLearnedNonKIcao(sta3, trimmed4);
    return sta3;
  }
  const fallback3 = trimmed4.slice(-3);
  rememberLearnedNonKIcao(fallback3, trimmed4);
  return fallback3;
}

/**
 * Converts a 3- or 4-letter station input into a 4-letter ICAO code for
 * flight/weather/room routing (e.g., DAL -> KDAL, ANC -> PANC, CYYZ -> CYYZ, EGLL -> EGLL).
 */
export function toIcaoStation(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (clean.length < 3) return "";
  if (clean.length >= 4) return clean.slice(0, 4);

  const nonK = NON_K_US_ICAO_MAP[clean];
  if (nonK) return nonK;

  const learned = learnedNonKIcaoBySta3.get(clean);
  if (learned) return learned;

  if (clean.startsWith("Y") && !US_Y_STATIONS.has(clean)) {
    return `C${clean}`;
  }
  return `K${clean}`;
}

export function getStationTimezone(stationRaw: string): string | undefined {
  const sta3 = normalizeStation3(stationRaw);
  if (!sta3) return undefined;
  return STATION_TIMEZONES[sta3];
}

export function formatTime24(tsMs: number, timeZone?: string): string {
  const date = new Date(Number.isFinite(tsMs) ? tsMs : Date.now());
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...(timeZone ? { timeZone } : {})
    })
      .format(date)
      .replace(/^24:/, "00:");
  } catch {
    const h = timeZone === "UTC" ? date.getUTCHours() : date.getHours();
    const m = timeZone === "UTC" ? date.getUTCMinutes() : date.getMinutes();
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }
}

export function formatTime24Seconds(tsMs: number, timeZone?: string): string {
  const date = new Date(Number.isFinite(tsMs) ? tsMs : Date.now());
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      ...(timeZone ? { timeZone } : {})
    })
      .format(date)
      .replace(/^24:/, "00:");
  } catch {
    const h = timeZone === "UTC" ? date.getUTCHours() : date.getHours();
    const m = timeZone === "UTC" ? date.getUTCMinutes() : date.getMinutes();
    const s = timeZone === "UTC" ? date.getUTCSeconds() : date.getSeconds();
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
}

export function formatIsoDateTime24(tsMs: number, timeZone?: string): string {
  const date = new Date(Number.isFinite(tsMs) ? tsMs : Date.now());
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...(timeZone ? { timeZone } : {})
    }).formatToParts(date);
    const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "00";
    const hh = get("hour") === "24" ? "00" : get("hour");
    return `${get("year")}-${get("month")}-${get("day")} ${hh}:${get("minute")}`;
  } catch {
    const yyyy = String(timeZone === "UTC" ? date.getUTCFullYear() : date.getFullYear()).padStart(4, "0");
    const mm = String((timeZone === "UTC" ? date.getUTCMonth() : date.getMonth()) + 1).padStart(2, "0");
    const dd = String(timeZone === "UTC" ? date.getUTCDate() : date.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${formatTime24(tsMs, timeZone)}`;
  }
}

export function formatDateTime24(tsMs: number, timeZone?: string): string {
  const date = new Date(Number.isFinite(tsMs) ? tsMs : Date.now());
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...(timeZone ? { timeZone } : {})
    }).formatToParts(date);
    const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "00";
    const hh = get("hour") === "24" ? "00" : get("hour");
    return `${get("month")}/${get("day")} ${hh}:${get("minute")}`;
  } catch {
    return formatTime24(tsMs, timeZone);
  }
}

export function formatDateKeyMmDdYy(tsMs: number, timeZone?: string): string {
  const date = new Date(Number.isFinite(tsMs) ? tsMs : Date.now());
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      month: "2-digit",
      day: "2-digit",
      year: "2-digit",
      ...(timeZone ? { timeZone } : {})
    }).formatToParts(date);
    const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "00";
    return `${get("month")}/${get("day")}/${get("year")}`;
  } catch {
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");
    const yy = String(date.getFullYear()).slice(-2);
    return `${mm}/${dd}/${yy}`;
  }
}

export function formatUtcDateMmDd(tsMs: number): string {
  const date = new Date(Number.isFinite(tsMs) ? tsMs : Date.now());
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${mm}/${dd}`;
}

export function formatDualClock(
  nowMs = Date.now(),
  stationRaw = ""
): {
  readonly utcDate: string;
  readonly utcTime: string;
  readonly localTime: string;
  readonly stationDisplay: string;
} {
  const utcDate = formatUtcDateMmDd(nowMs);
  const utcTime = `${formatTime24(nowMs, "UTC")}Z`;
  const stationDisplay = normalizeStation3(stationRaw) || "---";
  const tz = getStationTimezone(stationRaw);
  const localTime = formatTime24(nowMs, tz);
  return { utcDate, utcTime, localTime, stationDisplay };
}

const SMART_DASH_RE = /[\u2013\u2014\u2212]/g;
const SMART_DOUBLE_QUOTE_RE = /[\u201c\u201d\u2033]/g;
const SMART_SINGLE_QUOTE_RE = /[\u2018\u2019]/g;
const ALL_SMART_QUOTE_RE = /[\u2018\u2019\u201c\u201d\u2033]/g;

export function normalizeSmartInputText(
  raw: string,
  preserveInchDoubleQuote = false
): string {
  const dashed = raw.replace(SMART_DASH_RE, "-");
  return preserveInchDoubleQuote
    ? dashed.replace(SMART_DOUBLE_QUOTE_RE, '"').replace(SMART_SINGLE_QUOTE_RE, "")
    : dashed.replace(ALL_SMART_QUOTE_RE, "");
}

/**
 * Parses HOME tail input into either:
 * - "nose": 3-4 digit fleet nose prefix (e.g., "963" -> searches N963* FAA registry)
 * - "tail": Direct US N-number (e.g., "N8712L" or "8712L" -> "N8712L")
 * - "invalid": Unrecognized input
 */
export function parseTailOrNoseInput(raw: string): ParsedTailInput {
  const clean = normalizeSmartInputText(raw)
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!clean) return { kind: "invalid", normalized: "" };

  if (/^\d{3,4}$/.test(clean)) {
    return { kind: "nose", normalized: clean };
  }

  const noHyphen = clean.replace(/-/g, "");
  if (/^N[1-9][0-9A-Z]{0,7}$/.test(noHyphen) && noHyphen.length >= 2) {
    return { kind: "tail", normalized: noHyphen };
  }

  if (/^[1-9]\d{0,3}[A-Z]{1,2}$/.test(noHyphen) && noHyphen.length <= 6) {
    return { kind: "tail", normalized: `N${noHyphen}` };
  }

  // Foreign / international registrations (e.g., C-FGDT, G-XWBA, JA808A, 9V-SMA)
  if (/^[A-Z0-9]{1,3}-[A-Z0-9]{1,5}$/.test(clean) && !clean.startsWith("N-")) {
    return { kind: "tail", normalized: clean };
  }
  if (/^[A-MO-Z][A-Z0-9]{2,6}$/.test(clean)) {
    return { kind: "tail", normalized: clean };
  }

  return { kind: "invalid", normalized: noHyphen };
}

export function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const buffer = data instanceof ArrayBuffer ? data : new Uint8Array(data).buffer;
  return crypto.subtle
    .digest("SHA-256", buffer)
    .then((digest) =>
      Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
    );
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function detectDevicePlatform(): DevicePlatformInfo {
  if (typeof navigator === "undefined") {
    return {
      os: "desktop",
      isIpad: false,
      isIos: false,
      isAndroid: false,
      isStandalone: false
    };
  }

  const ua = navigator.userAgent || "";
  const navPlatform =
    typeof navigator.platform === "string" ? navigator.platform : "";
  const maxTouch = navigator.maxTouchPoints || 0;
  const isIpad =
    /iPad/i.test(ua) ||
    ((/Macintosh/i.test(ua) || navPlatform === "MacIntel") && maxTouch > 1);
  const isIphoneOrIpod = /iPhone|iPod/i.test(ua);
  const isIos = isIpad || isIphoneOrIpod;
  const isAndroid = !isIos && /Android/i.test(ua);

  const navStandalone =
    "standalone" in navigator &&
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  const mediaStandalone =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;

  const os: OsPlatformKind = isIpad
    ? "ipados"
    : isIos
      ? "ios"
      : isAndroid
        ? "android"
        : "desktop";

  return {
    os,
    isIpad,
    isIos,
    isAndroid,
    isStandalone: navStandalone || mediaStandalone
  };
}

export function detectBrowserFamily(): DetectedBrowserFamily {
  if (typeof navigator === "undefined") return "generic";
  const ua = navigator.userAgent || "";
  const navWithBrave = navigator as Navigator & { brave?: unknown };

  if (/SamsungBrowser/i.test(ua)) return "samsung";
  if (/Firefox|FxiOS/i.test(ua)) return "firefox";
  if (/EdgA|EdgiOS|Edg\//i.test(ua)) return "edge";
  if (Boolean(navWithBrave.brave) || /Brave/i.test(ua)) return "brave";
  if (/Chrome|Chromium|CriOS/i.test(ua)) return "chrome";
  if (/Safari/i.test(ua)) return "safari";
  return "generic";
}

const PACK_ID_SAFE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PACK_ITEM_ID_SAFE_RE = /^[A-Za-z0-9][A-Za-z0-9.:/_-]{0,95}$/;

function matchTrimmedId(raw: unknown, re: RegExp): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return re.test(trimmed) ? trimmed : undefined;
}

export function sanitizeOptionalPackId(raw: unknown): string | undefined {
  return matchTrimmedId(raw, PACK_ID_SAFE_RE);
}

export function sanitizeOptionalPackItemId(raw: unknown): string | undefined {
  return matchTrimmedId(raw, PACK_ITEM_ID_SAFE_RE);
}

export async function readBlobBytesCompat(blob: Blob | File): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      resolve(
        reader.result instanceof ArrayBuffer
          ? new Uint8Array(reader.result)
          : new Uint8Array(0)
      );
    };
    reader.onerror = (): void => {
      reject(reader.error ?? new Error("UNABLE TO READ FILE BYTES"));
    };
    reader.readAsArrayBuffer(blob);
  });
}

export async function readBlobTextCompat(blob: Blob | File): Promise<string> {
  if (typeof blob.text === "function") {
    return blob.text();
  }
  return new TextDecoder().decode(await readBlobBytesCompat(blob));
}
