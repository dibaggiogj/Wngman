import {
  makeId,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId,
  toIcaoStation
} from "@shared/lib/format";

export { sanitizeOptionalPackId, sanitizeOptionalPackItemId };

export const PHONE_BOOK_IDB_KEY = "phone_book_v1" as const;
export const QUICK_LINKS_IDB_KEY = "quick_links_v1" as const;
export const PHONE_LINKS_PACK_META_IDB_KEY = "phone_links_pack_meta_v1" as const;
export const PERSONAL_PHONE_LINK_CATEGORY = "PERSONAL" as const;

export const MAX_PHONE_CONTACTS = 500;
export const MAX_QUICK_LINKS = 500;
export const MAX_PHONE_NAME_LEN = 80;
export const MAX_PHONE_NUMBER_LEN = 40;
export const MAX_LINK_TITLE_LEN = 80;
export const MAX_LINK_URL_LEN = 2_000;
export const MAX_QUICK_ITEM_DESC_LEN = 280;

export interface PhoneContactDraft {
  readonly name: string;
  readonly number: string;
  readonly description?: string;
  readonly category?: string;
  readonly stations?: readonly string[];
  readonly packId?: string;
  readonly packItemId?: string;
}

export interface PhoneContactRecord {
  readonly id: string;
  readonly name: string;
  readonly number: string;
  readonly description: string;
  readonly category?: string;
  readonly stations?: readonly string[];
  readonly packId?: string;
  readonly packItemId?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface QuickLinkDraft {
  readonly title: string;
  readonly url: string;
  readonly description?: string;
  readonly category?: string;
  readonly stations?: readonly string[];
  readonly packId?: string;
  readonly packItemId?: string;
}

export interface QuickLinkRecord {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly description: string;
  readonly category?: string;
  readonly stations?: readonly string[];
  readonly packId?: string;
  readonly packItemId?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface StoredPackReleaseNoteEntry {
  readonly version: string;
  readonly compiledAt: string;
  readonly previousVersion: string | null;
  readonly releaseNotes?: string;
  readonly counts: {
    readonly added: number;
    readonly updated: number;
    readonly retired: number;
  };
}

export interface PhoneLinksPackCategoryMeta {
  readonly packId: string;
  readonly packName: string;
  readonly categories: readonly string[];
  readonly version?: string;
  readonly releaseHistory?: readonly StoredPackReleaseNoteEntry[];
  readonly updatedAt: number;
}

export interface StoredPhoneLinksPackMetaRecord {
  readonly key: typeof PHONE_LINKS_PACK_META_IDB_KEY;
  readonly packs: readonly PhoneLinksPackCategoryMeta[];
  readonly updatedAt: number;
}

export interface StoredPhoneBookRecord {
  readonly key: typeof PHONE_BOOK_IDB_KEY;
  readonly items: readonly PhoneContactRecord[];
  readonly updatedAt: number;
}

export interface StoredQuickLinksRecord {
  readonly key: typeof QUICK_LINKS_IDB_KEY;
  readonly items: readonly QuickLinkRecord[];
  readonly updatedAt: number;
}

export type ValidatedQuickLinkUrlResult =
  | { readonly ok: true; readonly url: string; readonly host: string }
  | { readonly ok: false; readonly error: string; readonly reason: string };

const BIDI_AND_INLINE_CTRL_RE = /[\p{Cc}\p{Cf}]/gu;
const MULTILINE_CTRL_OR_BIDI_EXCEPT_LF_RE = /(?!\n)[\p{Cc}\p{Cf}]/gu;
const SAFE_TEL_URI_RE = /^tel:\+?[0-9]+(?:;ext=[0-9]+)?$/;

export function sanitizeUpperTitleField(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(BIDI_AND_INLINE_CTRL_RE, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase()
    .slice(0, maxLen)
    .trim();
}

export function sanitizeProseDescription(
  raw: unknown,
  maxLen = MAX_QUICK_ITEM_DESC_LEN
): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(MULTILINE_CTRL_OR_BIDI_EXCEPT_LF_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxLen)
    .trim();
}

function splitPhoneBaseAndExtension(cleaned: string): {
  readonly base: string;
  readonly extDigits: string;
} {
  const m = /^(.*\d.*)(?:\s*(?:;ext=|ext\.?|extension|x)\s*(\d{1,8}))$/i.exec(
    cleaned
  );
  if (!m) return { base: cleaned, extDigits: "" };
  const baseCandidate = (m[1] ?? "").replace(/[,;\s-]+$/, "").trim();
  if (baseCandidate.replace(/\D/g, "").length < 7) {
    return { base: cleaned, extDigits: "" };
  }
  return { base: baseCandidate, extDigits: m[2] ?? "" };
}

export function formatPhoneDisplay(raw: string): string {
  const cleaned = raw.replace(BIDI_AND_INLINE_CTRL_RE, "").replace(/\s+/g, " ").trim();
  if (!cleaned || !/\d/.test(cleaned)) return "";

  const { base, extDigits } = splitPhoneBaseAndExtension(cleaned);
  const extSuffix = extDigits ? ` EXT ${extDigits}` : "";

  if (base.startsWith("+")) {
    const plusNanp = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(base);
    const intl = plusNanp
      ? `+1 (${plusNanp[1]}) ${plusNanp[2]}-${plusNanp[3]}`
      : base.toUpperCase();
    return `${intl}${extSuffix}`.slice(0, MAX_PHONE_NUMBER_LEN).trim();
  }

  const digits = base.replace(/\D/g, "");
  if (/^[0-9()\s.-]+$/.test(base)) {
    if (digits.length === 10) {
      return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}${extSuffix}`
        .slice(0, MAX_PHONE_NUMBER_LEN)
        .trim();
    }
    if (digits.length === 11 && digits.startsWith("1")) {
      return `1 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}${extSuffix}`
        .slice(0, MAX_PHONE_NUMBER_LEN)
        .trim();
    }
    if (digits.length === 7) {
      return `${digits.slice(0, 3)}-${digits.slice(3)}${extSuffix}`
        .slice(0, MAX_PHONE_NUMBER_LEN)
        .trim();
    }
  }
  return `${base.toUpperCase()}${extSuffix}`.slice(0, MAX_PHONE_NUMBER_LEN).trim();
}

export function buildSafeTelHref(rawPhone: string): string {
  const cleaned = rawPhone.replace(BIDI_AND_INLINE_CTRL_RE, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";

  const { base, extDigits } = splitPhoneBaseAndExtension(cleaned);
  const digits = base.replace(/\D/g, "");
  if (!digits) return "";

  const core =
    base.startsWith("+") || (digits.length === 11 && digits.startsWith("1"))
      ? `tel:+${digits}`
      : digits.length === 10
        ? `tel:+1${digits}`
        : `tel:${digits}`;
  const candidate = extDigits ? `${core};ext=${extDigits}` : core;
  return SAFE_TEL_URI_RE.test(candidate) ? candidate : "";
}

function isDisallowedLinkHost(hostnameLower: string): boolean {
  const raw = hostnameLower.trim();
  if (!raw || raw.startsWith("[") || raw.endsWith("]") || raw.includes(":")) return true;
  if (
    raw === "localhost" ||
    raw.endsWith(".localhost") ||
    raw.endsWith(".local") ||
    raw.endsWith(".localdomain") ||
    raw.endsWith(".internal") ||
    raw.endsWith(".intranet") ||
    raw.endsWith(".corp") ||
    raw.endsWith(".home") ||
    raw.endsWith(".home.arpa") ||
    raw.endsWith(".lan")
  ) {
    return true;
  }
  if (!raw.includes(".") || raw.startsWith(".") || raw.endsWith(".") || raw.includes("..")) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (ipv4Match) {
    const octets = [
      Number(ipv4Match[1]),
      Number(ipv4Match[2]),
      Number(ipv4Match[3]),
      Number(ipv4Match[4])
    ];
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = [octets[0]!, octets[1]!];
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  const labels = raw.split(".");
  const tld = labels[labels.length - 1] ?? "";
  return /^\d+$/.test(tld) && !ipv4Match;
}

const urlFail = (error: string, reason: string): ValidatedQuickLinkUrlResult => ({
  ok: false,
  error,
  reason
});

export function normalizeAndValidateQuickLinkUrl(
  rawCandidate: unknown
): ValidatedQuickLinkUrlResult {
  if (typeof rawCandidate !== "string") return urlFail("ENTER AN HTTPS URL", "EMPTY_URL");
  const cleaned = rawCandidate.replace(BIDI_AND_INLINE_CTRL_RE, "").trim();
  if (!cleaned) return urlFail("ENTER AN HTTPS URL", "EMPTY_URL");
  if (cleaned.length > MAX_LINK_URL_LEN) {
    return urlFail("URL EXCEEDS 2,000 CHARACTER LIMIT", "TOO_LONG");
  }
  if (/\s/.test(cleaned)) return urlFail("URL CANNOT CONTAIN SPACES", "WHITESPACE");
  if (cleaned.startsWith("//")) {
    return urlFail("ONLY HTTPS:// LINKS ARE ALLOWED", "NON_HTTPS_SCHEME");
  }

  let candidate: string;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(cleaned);
  if (schemeMatch) {
    if ((schemeMatch[1] ?? "").toLowerCase() !== "https") {
      return urlFail("ONLY HTTPS:// LINKS ARE ALLOWED", "NON_HTTPS_SCHEME");
    }
    candidate = cleaned;
  } else {
    const head = cleaned.split(/[/?#]/, 1)[0] ?? "";
    if (head.includes("@")) {
      return urlFail("URLS WITH CREDENTIALS ARE NOT ALLOWED", "URL_CREDENTIALS_FORBIDDEN");
    }
    if (head.includes("[") || head.includes("]")) {
      return urlFail("PRIVATE, INTRANET, AND IPV6 HOSTS ARE BLOCKED", "DISALLOWED_HOST");
    }
    if (head.includes(":")) {
      const barePort = /^[A-Za-z0-9.-]+\.[A-Za-z0-9-]+:(\d+)$/.exec(head);
      if (!barePort) return urlFail("ONLY HTTPS:// LINKS ARE ALLOWED", "NON_HTTPS_SCHEME");
      if (barePort[1] !== "443") {
        return urlFail("ONLY STANDARD HTTPS PORT 443 IS ALLOWED", "NON_443_PORT");
      }
    }
    candidate = `https://${cleaned}`;
  }

  const rawAuthority = /^https:\/\/([^/?#]+)/i.exec(candidate)?.[1] ?? "";
  if (!rawAuthority || rawAuthority.includes("\\")) {
    return urlFail("ENTER A VALID HTTPS URL", "INVALID_URL");
  }
  if (rawAuthority.includes("@")) {
    return urlFail("URLS WITH CREDENTIALS ARE NOT ALLOWED", "URL_CREDENTIALS_FORBIDDEN");
  }
  if (rawAuthority.includes("[") || rawAuthority.includes("]")) {
    return urlFail("PRIVATE, INTRANET, AND IPV6 HOSTS ARE BLOCKED", "DISALLOWED_HOST");
  }
  const portMatch = /:(\d*)$/.exec(rawAuthority);
  if (portMatch && portMatch[1] !== "443") {
    return urlFail("ONLY STANDARD HTTPS PORT 443 IS ALLOWED", "NON_443_PORT");
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return urlFail("ENTER A VALID HTTPS URL", "INVALID_URL");
  }

  if (parsed.protocol !== "https:" || !parsed.hostname) {
    return urlFail("ONLY HTTPS:// LINKS ARE ALLOWED", "NON_HTTPS_SCHEME");
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return urlFail("ONLY STANDARD HTTPS PORT 443 IS ALLOWED", "NON_443_PORT");
  }
  if (parsed.username || parsed.password) {
    return urlFail("URLS WITH CREDENTIALS ARE NOT ALLOWED", "URL_CREDENTIALS_FORBIDDEN");
  }
  if (isDisallowedLinkHost(parsed.hostname.toLowerCase())) {
    return urlFail("PRIVATE, INTRANET, AND IPV6 HOSTS ARE BLOCKED", "DISALLOWED_HOST");
  }

  return { ok: true, url: parsed.toString(), host: parsed.hostname.toLowerCase() };
}

const cmpCi = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });

export function sortPhoneContactsAz(
  list: readonly PhoneContactRecord[]
): PhoneContactRecord[] {
  return [...list].sort(
    (a, b) => cmpCi(a.name, b.name) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id)
  );
}

export function sortQuickLinksAz(list: readonly QuickLinkRecord[]): QuickLinkRecord[] {
  return [...list].sort(
    (a, b) => cmpCi(a.title, b.title) || a.url.localeCompare(b.url) || a.id.localeCompare(b.id)
  );
}

function cleanRecordId(rawId: unknown, prefix: string, seen: Set<string>): string {
  const cleaned =
    typeof rawId === "string"
      ? rawId.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64)
      : "";
  const id = !cleaned || seen.has(cleaned) ? makeId(prefix) : cleaned;
  seen.add(id);
  return id;
}

export function sanitizeOptionalEntryCategory(raw: unknown): string | undefined {
  const clean = sanitizeUpperTitleField(raw, 32);
  if (!clean || clean === "ALL") return undefined;
  return clean;
}

export function sanitizeOptionalEntryStations(
  raw: unknown
): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().toUpperCase();
    if (!trimmed) continue;
    if (trimmed === "ALL") return ["ALL"];
    const icao = toIcaoStation(trimmed);
    if (icao.length === 4 && !seen.has(icao)) {
      seen.add(icao);
      out.push(icao);
    }
  }
  return out.length > 0 ? out : undefined;
}

function pickOptionalPackEntryMeta(obj: Record<string, unknown>): {
  readonly category?: string;
  readonly stations?: readonly string[];
  readonly packId?: string;
  readonly packItemId?: string;
} {
  const packId = sanitizeOptionalPackId(obj.packId);
  const packItemId = sanitizeOptionalPackItemId(obj.packItemId);
  const category = sanitizeOptionalEntryCategory(obj.category);
  const stations = sanitizeOptionalEntryStations(obj.stations);
  return {
    ...(category !== undefined ? { category } : {}),
    ...(stations !== undefined ? { stations } : {}),
    ...(packId !== undefined ? { packId } : {}),
    ...(packItemId !== undefined ? { packItemId } : {})
  };
}

function sanitizeDirectoryRecords<T>(
  raw: unknown,
  maxCap: number,
  idPrefix: string,
  extractCore: (obj: Record<string, unknown>) => Record<string, string> | null
): T[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  const now = Date.now();
  for (const item of raw) {
    if (out.length >= maxCap) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const core = extractCore(obj);
    if (!core) continue;
    const createdAt =
      typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) && obj.createdAt > 0
        ? Math.floor(obj.createdAt)
        : now;
    const updatedAt =
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
        ? Math.floor(obj.updatedAt)
        : createdAt;
    out.push({
      id: cleanRecordId(obj.id, idPrefix, seen),
      ...core,
      description: sanitizeProseDescription(obj.description),
      ...pickOptionalPackEntryMeta(obj),
      createdAt,
      updatedAt
    } as unknown as T);
  }
  return out;
}

export function sanitizePhoneBookForRestore(raw: unknown): PhoneContactRecord[] {
  return sortPhoneContactsAz(
    sanitizeDirectoryRecords<PhoneContactRecord>(raw, MAX_PHONE_CONTACTS, "phn", (obj) => {
      const name = sanitizeUpperTitleField(obj.name, MAX_PHONE_NAME_LEN);
      const number = typeof obj.number === "string" ? formatPhoneDisplay(obj.number) : "";
      return name && number && buildSafeTelHref(number) ? { name, number } : null;
    })
  );
}

export function sanitizeQuickLinksForRestore(raw: unknown): QuickLinkRecord[] {
  return sortQuickLinksAz(
    sanitizeDirectoryRecords<QuickLinkRecord>(raw, MAX_QUICK_LINKS, "lnk", (obj) => {
      const title = sanitizeUpperTitleField(obj.title, MAX_LINK_TITLE_LEN);
      const checkedUrl = normalizeAndValidateQuickLinkUrl(obj.url);
      return title && checkedUrl.ok ? { title, url: checkedUrl.url } : null;
    })
  );
}

const FORBIDDEN_META_AUTH_RE =
  /(?:WNGCREW2:|DLSPACE1:|\bwng_(?:eyJ[A-Za-z0-9_.-]+|[A-Za-z0-9_-]{12,}))/i;

const cleanInlineTok = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(BIDI_AND_INLINE_CTRL_RE, "").trim().slice(0, max) : "";

function sanitizeStoredReleaseHistory(
  raw: unknown
): StoredPackReleaseNoteEntry[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: StoredPackReleaseNoteEntry[] = [];
  const clamp = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(50_000, Math.floor(v)) : 0;
  for (const item of raw) {
    if (out.length >= 12) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const version = cleanInlineTok(obj.version, 32);
    const notesRaw = sanitizeProseDescription(obj.releaseNotes, 600);
    if (!version || FORBIDDEN_META_AUTH_RE.test(version) || FORBIDDEN_META_AUTH_RE.test(notesRaw)) {
      continue;
    }
    const prev = cleanInlineTok(obj.previousVersion, 32);
    const c =
      obj.counts && typeof obj.counts === "object" && !Array.isArray(obj.counts)
        ? (obj.counts as Record<string, unknown>)
        : {};
    out.push({
      version,
      compiledAt: cleanInlineTok(obj.compiledAt, 64),
      previousVersion: prev || null,
      ...(notesRaw ? { releaseNotes: notesRaw } : {}),
      counts: { added: clamp(c.added), updated: clamp(c.updated), retired: clamp(c.retired) }
    });
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizePhoneLinksPackMetaForRestore(
  raw: unknown
): PhoneLinksPackCategoryMeta[] {
  if (!Array.isArray(raw)) return [];
  const byPackId = new Map<string, PhoneLinksPackCategoryMeta>();
  const now = Date.now();
  for (const item of raw) {
    if (byPackId.size >= 32) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const packId = sanitizeOptionalPackId(obj.packId);
    if (!packId) continue;
    const packName = sanitizeUpperTitleField(obj.packName, 80) || packId.toUpperCase();
    const cats: string[] = [];
    const seenCats = new Set<string>();
    if (Array.isArray(obj.categories)) {
      for (const rawCat of obj.categories) {
        const cat = sanitizeOptionalEntryCategory(rawCat);
        if (!cat || cat === PERSONAL_PHONE_LINK_CATEGORY || seenCats.has(cat)) continue;
        seenCats.add(cat);
        cats.push(cat);
        if (cats.length >= 24) break;
      }
    }
    const version = cleanInlineTok(obj.version, 32);
    const releaseHistory = sanitizeStoredReleaseHistory(obj.releaseHistory);
    const updatedAt =
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
        ? Math.floor(obj.updatedAt)
        : now;
    byPackId.set(packId, {
      packId,
      packName,
      categories: cats,
      ...(version && !FORBIDDEN_META_AUTH_RE.test(version) ? { version } : {}),
      ...(releaseHistory ? { releaseHistory } : {}),
      updatedAt
    });
  }
  return Array.from(byPackId.values());
}

export function isPersonalPhoneOrLinkEntry(entry: {
  readonly category?: string;
  readonly packId?: string;
}): boolean {
  const cat = sanitizeOptionalEntryCategory(entry.category);
  return !entry.packId && (!cat || cat === PERSONAL_PHONE_LINK_CATEGORY);
}

export function resolvePhoneOrLinkEntryCategory(entry: {
  readonly category?: string;
  readonly packId?: string;
}): string {
  if (isPersonalPhoneOrLinkEntry(entry)) return PERSONAL_PHONE_LINK_CATEGORY;
  const cat = sanitizeOptionalEntryCategory(entry.category);
  return cat && cat !== PERSONAL_PHONE_LINK_CATEGORY ? cat : "COMPANY";
}

export function matchesMechanicProfileStation(
  entry: {
    readonly category?: string;
    readonly stations?: readonly string[];
    readonly packId?: string;
  },
  profileStationRaw: string
): boolean {
  if (isPersonalPhoneOrLinkEntry(entry)) return true;
  const stations = sanitizeOptionalEntryStations(entry.stations);
  if (!stations || stations.length === 0 || stations.includes("ALL")) {
    return true;
  }
  const currentIcao = toIcaoStation(profileStationRaw);
  if (currentIcao.length !== 4) return false;
  return stations.some((s) => toIcaoStation(s) === currentIcao);
}
