import {
  buildSafeTelHref,
  formatPhoneDisplay,
  isPersonalPhoneOrLinkEntry,
  matchesMechanicProfileStation,
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_CONTACTS,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  MAX_QUICK_LINKS,
  normalizeAndValidateQuickLinkUrl,
  PERSONAL_PHONE_LINK_CATEGORY,
  PHONE_BOOK_IDB_KEY,
  PHONE_LINKS_PACK_META_IDB_KEY,
  QUICK_LINKS_IDB_KEY,
  resolvePhoneOrLinkEntryCategory,
  sanitizeOptionalEntryCategory,
  sanitizeOptionalEntryStations,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId,
  sanitizePhoneBookForRestore,
  sanitizePhoneLinksPackMetaForRestore,
  sanitizeProseDescription,
  sanitizeQuickLinksForRestore,
  sanitizeUpperTitleField,
  sortPhoneContactsAz,
  sortQuickLinksAz,
  type PhoneContactDraft,
  type PhoneContactRecord,
  type PhoneLinksPackCategoryMeta,
  type QuickLinkDraft,
  type QuickLinkRecord,
  type StoredPackReleaseNoteEntry,
  type StoredPhoneBookRecord,
  type StoredPhoneLinksPackMetaRecord,
  type StoredQuickLinksRecord,
  type ValidatedQuickLinkUrlResult
} from "@entities/docs/phone-links-validators";
import { buildDetachedPersonalLabel } from "@entities/docs/pack-detach";
import { markDurableUnsavedChange } from "@entities/profile/storage-health";
import { IDB_STORES } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import {
  assertNotCompanyPackOwned,
  CompanyPackLockError,
  hasCompanyPackOwnership
} from "@shared/lib/pack-ownership";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbGet, idbPut } from "@shared/storage/idb";

export {
  buildSafeTelHref,
  formatPhoneDisplay,
  isPersonalPhoneOrLinkEntry,
  matchesMechanicProfileStation,
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_CONTACTS,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  MAX_QUICK_LINKS,
  normalizeAndValidateQuickLinkUrl,
  PERSONAL_PHONE_LINK_CATEGORY,
  PHONE_BOOK_IDB_KEY,
  PHONE_LINKS_PACK_META_IDB_KEY,
  QUICK_LINKS_IDB_KEY,
  resolvePhoneOrLinkEntryCategory,
  sanitizeOptionalEntryCategory,
  sanitizeOptionalEntryStations,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId,
  sanitizePhoneBookForRestore,
  sanitizePhoneLinksPackMetaForRestore,
  sanitizeProseDescription,
  sanitizeQuickLinksForRestore,
  sanitizeUpperTitleField,
  sortPhoneContactsAz,
  sortQuickLinksAz,
  type PhoneContactDraft,
  type PhoneContactRecord,
  type PhoneLinksPackCategoryMeta,
  type QuickLinkDraft,
  type QuickLinkRecord,
  type StoredPackReleaseNoteEntry,
  type StoredPhoneBookRecord,
  type StoredPhoneLinksPackMetaRecord,
  type StoredQuickLinksRecord,
  type ValidatedQuickLinkUrlResult
};

let phoneCache: PhoneContactRecord[] = [];
let linksCache: QuickLinkRecord[] = [];
let packMetaCache: PhoneLinksPackCategoryMeta[] = [];
let phoneHydrated = false;
let linksHydrated = false;
let packMetaHydrated = false;
let phoneInitPromise: Promise<readonly PhoneContactRecord[]> | null = null;
let linksInitPromise: Promise<readonly QuickLinkRecord[]> | null = null;
let packMetaInitPromise: Promise<readonly PhoneLinksPackCategoryMeta[]> | null = null;
const changeListeners = new Set<() => void>();

function notifyPhoneLinksChanged(): void {
  for (const fn of [...changeListeners]) {
    try {
      fn();
    } catch {
      // Isolate listener exceptions
    }
  }
}

onAppEvent("storage_reset_pre_teardown", () => {
  phoneCache = [];
  linksCache = [];
  packMetaCache = [];
  phoneHydrated = false;
  linksHydrated = false;
  packMetaHydrated = false;
  phoneInitPromise = null;
  linksInitPromise = null;
  packMetaInitPromise = null;
  notifyPhoneLinksChanged();
});

onAppEvent("library_changed", ({ scope }) => {
  if (scope !== "docs" && scope !== "all") return;
  if (phoneHydrated) {
    void initPhoneBookStore();
  }
  if (linksHydrated) {
    void initQuickLinksStore();
  }
  if (packMetaHydrated) {
    void initPhoneLinksPackMetaStore();
  }
});

export function onPhoneLinksChange(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => {
    changeListeners.delete(fn);
  };
}

export async function initPhoneBookStore(): Promise<readonly PhoneContactRecord[]> {
  const stored = await idbGet<Partial<StoredPhoneBookRecord>>(IDB_STORES.PROFILE_PREFS, PHONE_BOOK_IDB_KEY);
  phoneCache = stored?.items ? sanitizePhoneBookForRestore(stored.items) : [];
  phoneHydrated = true;
  notifyPhoneLinksChanged();
  return phoneCache;
}

export async function initQuickLinksStore(): Promise<readonly QuickLinkRecord[]> {
  const stored = await idbGet<Partial<StoredQuickLinksRecord>>(IDB_STORES.PROFILE_PREFS, QUICK_LINKS_IDB_KEY);
  linksCache = stored?.items ? sanitizeQuickLinksForRestore(stored.items) : [];
  linksHydrated = true;
  notifyPhoneLinksChanged();
  return linksCache;
}

export async function initPhoneLinksPackMetaStore(): Promise<readonly PhoneLinksPackCategoryMeta[]> {
  const stored = await idbGet<Partial<StoredPhoneLinksPackMetaRecord>>(IDB_STORES.PROFILE_PREFS, PHONE_LINKS_PACK_META_IDB_KEY);
  packMetaCache = stored?.packs ? sanitizePhoneLinksPackMetaForRestore(stored.packs) : [];
  packMetaHydrated = true;
  notifyPhoneLinksChanged();
  return packMetaCache;
}

export async function ensurePhoneBookLoaded(): Promise<readonly PhoneContactRecord[]> {
  if (phoneHydrated) return phoneCache;
  return (phoneInitPromise ??= initPhoneBookStore().finally(() => { phoneInitPromise = null; }));
}

export async function ensureQuickLinksLoaded(): Promise<readonly QuickLinkRecord[]> {
  if (linksHydrated) return linksCache;
  return (linksInitPromise ??= initQuickLinksStore().finally(() => { linksInitPromise = null; }));
}

export async function ensurePhoneLinksPackMetaLoaded(): Promise<readonly PhoneLinksPackCategoryMeta[]> {
  if (packMetaHydrated) return packMetaCache;
  return (packMetaInitPromise ??= initPhoneLinksPackMetaStore().finally(() => { packMetaInitPromise = null; }));
}

export const getPhoneContacts = (): readonly PhoneContactRecord[] => phoneCache;
export const getQuickLinks = (): readonly QuickLinkRecord[] => linksCache;
export const exportPhoneBookSnapshot = (): PhoneContactRecord[] => [...phoneCache];
export const exportQuickLinksSnapshot = (): QuickLinkRecord[] => [...linksCache];
export const getPhoneLinksPackMeta = (): readonly PhoneLinksPackCategoryMeta[] => packMetaCache;
export const exportPhoneLinksPackMetaSnapshot = (): PhoneLinksPackCategoryMeta[] => [...packMetaCache];

export function getOrderedCompanyCategories(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const pack of packMetaCache) {
    for (const cat of pack.categories) {
      const clean = sanitizeOptionalEntryCategory(cat);
      if (!clean || clean === PERSONAL_PHONE_LINK_CATEGORY || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export async function upsertPhoneLinksPackMeta(entry: {
  readonly packId: string;
  readonly packName: string;
  readonly categories: readonly string[];
  readonly version?: string;
  readonly releaseHistory?: readonly StoredPackReleaseNoteEntry[];
}): Promise<void> {
  await ensurePhoneLinksPackMetaLoaded();
  const prev = packMetaCache.find((p) => p.packId === entry.packId);
  const nextRaw = [
    ...packMetaCache.filter((p) => p.packId !== entry.packId),
    {
      packId: entry.packId,
      packName: entry.packName,
      categories: [...(prev?.categories ?? []), ...entry.categories],
      ...((entry.version ?? prev?.version)
        ? { version: entry.version ?? prev?.version }
        : {}),
      ...((entry.releaseHistory ?? prev?.releaseHistory)
        ? { releaseHistory: entry.releaseHistory ?? prev?.releaseHistory }
        : {}),
      updatedAt: Date.now()
    }
  ];
  const sanitized = sanitizePhoneLinksPackMetaForRestore(nextRaw);
  await idbPut(IDB_STORES.PROFILE_PREFS, {
    key: PHONE_LINKS_PACK_META_IDB_KEY,
    packs: sanitized,
    updatedAt: Date.now()
  } satisfies StoredPhoneLinksPackMetaRecord);
  packMetaCache = sanitized;
  packMetaHydrated = true;
  notifyPhoneLinksChanged();
  broadcastTabStoreMutation("docs");
}

async function persistDirItems<T>(
  key: typeof PHONE_BOOK_IDB_KEY | typeof QUICK_LINKS_IDB_KEY,
  sorted: T[],
  assign: (items: T[]) => void
): Promise<void> {
  await idbPut(IDB_STORES.PROFILE_PREFS, { key, items: sorted, updatedAt: Date.now() });
  assign(sorted);
  await markDurableUnsavedChange(1);
  notifyPhoneLinksChanged();
  broadcastTabStoreMutation("docs");
}

async function persistPhoneBook(next: PhoneContactRecord[]): Promise<void> {
  return persistDirItems(PHONE_BOOK_IDB_KEY, sortPhoneContactsAz(next), (s) => {
    phoneCache = s;
    phoneHydrated = true;
  });
}

async function persistQuickLinks(next: QuickLinkRecord[]): Promise<void> {
  return persistDirItems(QUICK_LINKS_IDB_KEY, sortQuickLinksAz(next), (s) => {
    linksCache = s;
    linksHydrated = true;
  });
}

async function savePersonalDirEntry<TRec extends { readonly id: string; readonly packId?: string }>(
  ensure: () => Promise<readonly TRec[]>,
  getCache: () => readonly TRec[],
  persist: (next: TRec[]) => Promise<void>,
  noun: string,
  maxCap: number,
  idPrefix: string,
  core: Record<string, string>,
  rawDesc: string | undefined,
  existingId?: string
): Promise<{ readonly ok: true; readonly record: TRec } | { readonly ok: false; readonly error: string }> {
  await ensure();
  const cache = getCache();
  const description = sanitizeProseDescription(rawDesc);
  const now = Date.now();
  if (existingId) {
    const idx = cache.findIndex((x) => x.id === existingId);
    if (idx === -1) return { ok: false, error: `${noun} NOT FOUND` };
    assertNotCompanyPackOwned(cache[idx], noun);
    const record = { ...cache[idx]!, ...core, description, updatedAt: now } as TRec;
    await persist(cache.map((x, i) => (i === idx ? record : x)));
    return { ok: true, record };
  }
  if (cache.length >= maxCap) {
    return { ok: false, error: `MAXIMUM ${maxCap} ${noun}S REACHED` };
  }
  const record = { id: makeId(idPrefix), ...core, description, createdAt: now, updatedAt: now } as unknown as TRec;
  await persist([...cache, record]);
  return { ok: true, record };
}

export async function savePhoneContact(
  draft: PhoneContactDraft,
  existingId?: string
): Promise<
  | { readonly ok: true; readonly record: PhoneContactRecord }
  | { readonly ok: false; readonly error: string }
> {
  const name = sanitizeUpperTitleField(draft.name, MAX_PHONE_NAME_LEN);
  if (!name) return { ok: false, error: "CONTACT NAME IS REQUIRED" };
  const number = formatPhoneDisplay(draft.number ?? "");
  if (!number || !buildSafeTelHref(number)) return { ok: false, error: "ENTER A VALID PHONE NUMBER" };
  return savePersonalDirEntry(
    ensurePhoneBookLoaded, () => phoneCache, persistPhoneBook,
    "CONTACT", MAX_PHONE_CONTACTS, "phn", { name, number }, draft.description, existingId
  );
}

export async function deletePhoneContact(contactId: string): Promise<boolean> {
  await ensurePhoneBookLoaded();
  const target = phoneCache.find((c) => c.id === contactId);
  if (!target) return false;
  assertNotCompanyPackOwned(target, "CONTACT");
  await persistPhoneBook(phoneCache.filter((c) => c.id !== contactId));
  return true;
}

export async function saveQuickLink(
  draft: QuickLinkDraft,
  existingId?: string
): Promise<
  | { readonly ok: true; readonly record: QuickLinkRecord }
  | { readonly ok: false; readonly error: string }
> {
  const title = sanitizeUpperTitleField(draft.title, MAX_LINK_TITLE_LEN);
  if (!title) return { ok: false, error: "LINK TITLE IS REQUIRED" };
  const checkedUrl = normalizeAndValidateQuickLinkUrl(draft.url);
  if (!checkedUrl.ok) return { ok: false, error: checkedUrl.error };
  return savePersonalDirEntry(
    ensureQuickLinksLoaded, () => linksCache, persistQuickLinks,
    "LINK", MAX_QUICK_LINKS, "lnk", { title, url: checkedUrl.url }, draft.description, existingId
  );
}

export async function deleteQuickLink(linkId: string): Promise<boolean> {
  await ensureQuickLinksLoaded();
  const target = linksCache.find((l) => l.id === linkId);
  if (!target) return false;
  assertNotCompanyPackOwned(target, "LINK");
  await persistQuickLinks(linksCache.filter((l) => l.id !== linkId));
  return true;
}

function findCollidingDir<TDraft, TRec extends { readonly id: string; readonly packItemId?: string; readonly packId?: string }>(
  drafts: readonly TDraft[],
  cache: readonly TRec[],
  matches: (d: TDraft, ex: TRec) => boolean
): TRec[] {
  const hits = new Map<string, TRec>();
  for (const d of drafts) {
    const pid = sanitizeOptionalPackItemId((d as { readonly packItemId?: unknown }).packItemId);
    for (const ex of cache) {
      if (hasCompanyPackOwnership(ex) && ((pid && ex.packItemId === pid) || matches(d, ex))) {
        hits.set(ex.id, ex);
      }
    }
  }
  return Array.from(hits.values());
}

export function findCollidingCompanyPhoneContacts(
  drafts: readonly PhoneContactDraft[]
): PhoneContactRecord[] {
  return findCollidingDir(drafts, phoneCache, (d, ex) => {
    const n = sanitizeUpperTitleField(d.name, MAX_PHONE_NAME_LEN);
    return Boolean(n) && ex.name === n;
  });
}

export function findCollidingCompanyQuickLinks(
  drafts: readonly QuickLinkDraft[]
): QuickLinkRecord[] {
  return findCollidingDir(drafts, linksCache, (d, ex) => {
    const t = sanitizeUpperTitleField(d.title, MAX_LINK_TITLE_LEN);
    const u = normalizeAndValidateQuickLinkUrl(d.url);
    return (Boolean(t) && ex.title === t) || (u.ok && ex.url === u.url);
  });
}

async function mergeQrDirPositional<
  TDraft extends { readonly description?: string; readonly category?: string; readonly stations?: readonly string[] },
  TRec extends { readonly id: string; readonly category?: string; readonly packId?: string }
>(
  ensure: () => Promise<readonly TRec[]>,
  getCache: () => readonly TRec[],
  persist: (next: TRec[]) => Promise<void>,
  collisions: (d: readonly TDraft[]) => readonly TRec[],
  lockMsg: string,
  maxCap: number,
  maxLabelLen: number,
  idPrefix: string,
  labelKey: "name" | "title",
  parseCore: (d: TDraft) => Record<string, string> | null,
  sameEntry: (r: TRec, core: Record<string, string>, cat: string) => boolean,
  drafts: readonly TDraft[],
  asPersonal: boolean
): Promise<number> {
  await ensure();
  if (!asPersonal && collisions(drafts).length > 0) throw new CompanyPackLockError(lockMsg);
  const working = [...getCache()];
  const taken = new Set(working.map((r) => (r as unknown as Record<string, string>)[labelKey]!));
  const now = Date.now();
  let applied = 0;
  for (const d of drafts) {
    const core = parseCore(d);
    if (!core) continue;
    const description = sanitizeProseDescription(d.description);
    if (asPersonal) {
      if (working.length >= maxCap) break;
      const rawLbl = core[labelKey]!;
      const lbl = taken.has(rawLbl) ? buildDetachedPersonalLabel(rawLbl, taken, maxLabelLen) : rawLbl;
      taken.add(lbl);
      working.push({ id: makeId(idPrefix), ...core, [labelKey]: lbl, description, createdAt: now, updatedAt: now } as unknown as TRec);
      applied += 1;
      continue;
    }
    const category = sanitizeOptionalEntryCategory(d.category) ?? "STATION";
    const stations = sanitizeOptionalEntryStations(d.stations) ?? ["ALL"];
    const idx = working.findIndex((r) => !hasCompanyPackOwnership(r) && !isPersonalPhoneOrLinkEntry(r) && sameEntry(r, core, category));
    const patch = { ...core, description, category, stations, updatedAt: now };
    if (idx !== -1) {
      working[idx] = { ...working[idx]!, ...patch };
      applied += 1;
    } else if (working.length < maxCap) {
      working.push({ id: makeId(idPrefix), createdAt: now, ...patch } as unknown as TRec);
      applied += 1;
    }
  }
  if (applied > 0) await persist(working);
  return applied;
}

export async function mergeQrPhoneContacts(
  drafts: readonly PhoneContactDraft[],
  asPersonalCopy = false
): Promise<number> {
  return mergeQrDirPositional(
    ensurePhoneBookLoaded, () => phoneCache, persistPhoneBook,
    findCollidingCompanyPhoneContacts, "COMPANY PACK CONTACT IS READ-ONLY",
    MAX_PHONE_CONTACTS, MAX_PHONE_NAME_LEN, "phn", "name",
    (d) => {
      const name = sanitizeUpperTitleField(d.name, MAX_PHONE_NAME_LEN);
      const number = formatPhoneDisplay(d.number ?? "");
      return name && number && buildSafeTelHref(number) ? { name, number } : null;
    },
    (c, core, cat) => c.name === core.name && c.number === core.number && resolvePhoneOrLinkEntryCategory(c) === cat,
    drafts, asPersonalCopy
  );
}

export async function mergeQrQuickLinks(
  drafts: readonly QuickLinkDraft[],
  asPersonalCopy = false
): Promise<number> {
  return mergeQrDirPositional(
    ensureQuickLinksLoaded, () => linksCache, persistQuickLinks,
    findCollidingCompanyQuickLinks, "COMPANY PACK LINK IS READ-ONLY",
    MAX_QUICK_LINKS, MAX_LINK_TITLE_LEN, "lnk", "title",
    (d) => {
      const title = sanitizeUpperTitleField(d.title, MAX_LINK_TITLE_LEN);
      const checked = normalizeAndValidateQuickLinkUrl(d.url);
      return title && checked.ok ? { title, url: checked.url } : null;
    },
    (l, core, cat) => l.url === core.url && resolvePhoneOrLinkEntryCategory(l) === cat,
    drafts, asPersonalCopy
  );
}
