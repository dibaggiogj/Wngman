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
import { markDurableUnsavedChange } from "@entities/profile/storage-health";
import { IDB_STORES } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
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
  const stored = await idbGet<Partial<StoredPhoneBookRecord>>(
    IDB_STORES.PROFILE_PREFS,
    PHONE_BOOK_IDB_KEY
  );
  phoneCache = stored?.items ? sanitizePhoneBookForRestore(stored.items) : [];
  phoneHydrated = true;
  notifyPhoneLinksChanged();
  return phoneCache;
}

export async function initQuickLinksStore(): Promise<readonly QuickLinkRecord[]> {
  const stored = await idbGet<Partial<StoredQuickLinksRecord>>(
    IDB_STORES.PROFILE_PREFS,
    QUICK_LINKS_IDB_KEY
  );
  linksCache = stored?.items ? sanitizeQuickLinksForRestore(stored.items) : [];
  linksHydrated = true;
  notifyPhoneLinksChanged();
  return linksCache;
}

export async function ensurePhoneBookLoaded(): Promise<readonly PhoneContactRecord[]> {
  if (phoneHydrated) return phoneCache;
  if (!phoneInitPromise) {
    phoneInitPromise = initPhoneBookStore().finally(() => {
      phoneInitPromise = null;
    });
  }
  return phoneInitPromise;
}

export async function ensureQuickLinksLoaded(): Promise<readonly QuickLinkRecord[]> {
  if (linksHydrated) return linksCache;
  if (!linksInitPromise) {
    linksInitPromise = initQuickLinksStore().finally(() => {
      linksInitPromise = null;
    });
  }
  return linksInitPromise;
}

export function getPhoneContacts(): readonly PhoneContactRecord[] {
  return phoneCache;
}

export function getQuickLinks(): readonly QuickLinkRecord[] {
  return linksCache;
}

export function exportPhoneBookSnapshot(): PhoneContactRecord[] {
  return [...phoneCache];
}

export function exportQuickLinksSnapshot(): QuickLinkRecord[] {
  return [...linksCache];
}

export async function initPhoneLinksPackMetaStore(): Promise<
  readonly PhoneLinksPackCategoryMeta[]
> {
  const stored = await idbGet<Partial<StoredPhoneLinksPackMetaRecord>>(
    IDB_STORES.PROFILE_PREFS,
    PHONE_LINKS_PACK_META_IDB_KEY
  );
  packMetaCache = stored?.packs ? sanitizePhoneLinksPackMetaForRestore(stored.packs) : [];
  packMetaHydrated = true;
  notifyPhoneLinksChanged();
  return packMetaCache;
}

export async function ensurePhoneLinksPackMetaLoaded(): Promise<
  readonly PhoneLinksPackCategoryMeta[]
> {
  if (packMetaHydrated) return packMetaCache;
  if (!packMetaInitPromise) {
    packMetaInitPromise = initPhoneLinksPackMetaStore().finally(() => {
      packMetaInitPromise = null;
    });
  }
  return packMetaInitPromise;
}

export function getPhoneLinksPackMeta(): readonly PhoneLinksPackCategoryMeta[] {
  return packMetaCache;
}

export function exportPhoneLinksPackMetaSnapshot(): PhoneLinksPackCategoryMeta[] {
  return [...packMetaCache];
}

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

async function persistPhoneBook(next: PhoneContactRecord[]): Promise<void> {
  const sorted = sortPhoneContactsAz(next);
  await idbPut(IDB_STORES.PROFILE_PREFS, {
    key: PHONE_BOOK_IDB_KEY,
    items: sorted,
    updatedAt: Date.now()
  } satisfies StoredPhoneBookRecord);
  phoneCache = sorted;
  phoneHydrated = true;
  await markDurableUnsavedChange(1);
  notifyPhoneLinksChanged();
  broadcastTabStoreMutation("docs");
}

async function persistQuickLinks(next: QuickLinkRecord[]): Promise<void> {
  const sorted = sortQuickLinksAz(next);
  await idbPut(IDB_STORES.PROFILE_PREFS, {
    key: QUICK_LINKS_IDB_KEY,
    items: sorted,
    updatedAt: Date.now()
  } satisfies StoredQuickLinksRecord);
  linksCache = sorted;
  linksHydrated = true;
  await markDurableUnsavedChange(1);
  notifyPhoneLinksChanged();
  broadcastTabStoreMutation("docs");
}

export async function savePhoneContact(
  draft: PhoneContactDraft,
  existingId?: string
): Promise<
  | { readonly ok: true; readonly record: PhoneContactRecord }
  | { readonly ok: false; readonly error: string }
> {
  await ensurePhoneBookLoaded();
  const name = sanitizeUpperTitleField(draft.name, MAX_PHONE_NAME_LEN);
  if (!name) return { ok: false, error: "CONTACT NAME IS REQUIRED" };
  const number = formatPhoneDisplay(draft.number ?? "");
  if (!number || !buildSafeTelHref(number)) {
    return { ok: false, error: "ENTER A VALID PHONE NUMBER" };
  }
  const description = sanitizeProseDescription(draft.description);
  const now = Date.now();

  if (existingId) {
    const idx = phoneCache.findIndex((c) => c.id === existingId);
    if (idx === -1) return { ok: false, error: "CONTACT NOT FOUND" };
    const record: PhoneContactRecord = {
      ...phoneCache[idx]!,
      name,
      number,
      description,
      updatedAt: now
    };
    await persistPhoneBook(phoneCache.map((c, i) => (i === idx ? record : c)));
    return { ok: true, record };
  }

  if (phoneCache.length >= MAX_PHONE_CONTACTS) {
    return { ok: false, error: `MAXIMUM ${MAX_PHONE_CONTACTS} CONTACTS REACHED` };
  }
  const record: PhoneContactRecord = {
    id: makeId("phn"),
    name,
    number,
    description,
    createdAt: now,
    updatedAt: now
  };
  await persistPhoneBook([...phoneCache, record]);
  return { ok: true, record };
}

export async function deletePhoneContact(contactId: string): Promise<boolean> {
  await ensurePhoneBookLoaded();
  const next = phoneCache.filter((c) => c.id !== contactId);
  if (next.length === phoneCache.length) return false;
  await persistPhoneBook(next);
  return true;
}

export async function saveQuickLink(
  draft: QuickLinkDraft,
  existingId?: string
): Promise<
  | { readonly ok: true; readonly record: QuickLinkRecord }
  | { readonly ok: false; readonly error: string }
> {
  await ensureQuickLinksLoaded();
  const title = sanitizeUpperTitleField(draft.title, MAX_LINK_TITLE_LEN);
  if (!title) return { ok: false, error: "LINK TITLE IS REQUIRED" };
  const checkedUrl = normalizeAndValidateQuickLinkUrl(draft.url);
  if (!checkedUrl.ok) return { ok: false, error: checkedUrl.error };
  const description = sanitizeProseDescription(draft.description);
  const now = Date.now();

  if (existingId) {
    const idx = linksCache.findIndex((l) => l.id === existingId);
    if (idx === -1) return { ok: false, error: "LINK NOT FOUND" };
    const record: QuickLinkRecord = {
      ...linksCache[idx]!,
      title,
      url: checkedUrl.url,
      description,
      updatedAt: now
    };
    await persistQuickLinks(linksCache.map((l, i) => (i === idx ? record : l)));
    return { ok: true, record };
  }

  if (linksCache.length >= MAX_QUICK_LINKS) {
    return { ok: false, error: `MAXIMUM ${MAX_QUICK_LINKS} LINKS REACHED` };
  }
  const record: QuickLinkRecord = {
    id: makeId("lnk"),
    title,
    url: checkedUrl.url,
    description,
    createdAt: now,
    updatedAt: now
  };
  await persistQuickLinks([...linksCache, record]);
  return { ok: true, record };
}

export async function deleteQuickLink(linkId: string): Promise<boolean> {
  await ensureQuickLinksLoaded();
  const next = linksCache.filter((l) => l.id !== linkId);
  if (next.length === linksCache.length) return false;
  await persistQuickLinks(next);
  return true;
}

export async function mergeQrPhoneContacts(
  drafts: readonly PhoneContactDraft[]
): Promise<number> {
  await ensurePhoneBookLoaded();
  const working = [...phoneCache];
  const now = Date.now();
  let applied = 0;
  for (const d of drafts) {
    const name = sanitizeUpperTitleField(d.name, MAX_PHONE_NAME_LEN);
    const number = formatPhoneDisplay(d.number ?? "");
    if (!name || !number || !buildSafeTelHref(number)) continue;
    const category = sanitizeOptionalEntryCategory(d.category) ?? "STATION";
    const stations = sanitizeOptionalEntryStations(d.stations) ?? ["ALL"];
    const packId = sanitizeOptionalPackId(d.packId);
    const packItemId = sanitizeOptionalPackItemId(d.packItemId);
    const idx = working.findIndex(
      (c) =>
        !isPersonalPhoneOrLinkEntry(c) &&
        ((packId && packItemId && c.packId === packId && c.packItemId === packItemId) ||
          (c.name === name && c.number === number && resolvePhoneOrLinkEntryCategory(c) === category))
    );
    const patch = {
      name,
      number,
      description: sanitizeProseDescription(d.description),
      category,
      stations,
      ...(packId ? { packId } : {}),
      ...(packItemId ? { packItemId } : {}),
      updatedAt: now
    };
    if (idx !== -1) {
      working[idx] = { ...working[idx]!, ...patch };
      applied += 1;
    } else if (working.length < MAX_PHONE_CONTACTS) {
      working.push({ id: makeId("phn"), createdAt: now, ...patch });
      applied += 1;
    }
  }
  if (applied > 0) await persistPhoneBook(working);
  return applied;
}

export async function mergeQrQuickLinks(
  drafts: readonly QuickLinkDraft[]
): Promise<number> {
  await ensureQuickLinksLoaded();
  const working = [...linksCache];
  const now = Date.now();
  let applied = 0;
  for (const d of drafts) {
    const title = sanitizeUpperTitleField(d.title, MAX_LINK_TITLE_LEN);
    const checked = normalizeAndValidateQuickLinkUrl(d.url);
    if (!title || !checked.ok) continue;
    const category = sanitizeOptionalEntryCategory(d.category) ?? "STATION";
    const stations = sanitizeOptionalEntryStations(d.stations) ?? ["ALL"];
    const packId = sanitizeOptionalPackId(d.packId);
    const packItemId = sanitizeOptionalPackItemId(d.packItemId);
    const idx = working.findIndex(
      (l) =>
        !isPersonalPhoneOrLinkEntry(l) &&
        ((packId && packItemId && l.packId === packId && l.packItemId === packItemId) ||
          (l.url === checked.url && resolvePhoneOrLinkEntryCategory(l) === category))
    );
    const patch = {
      title,
      url: checked.url,
      description: sanitizeProseDescription(d.description),
      category,
      stations,
      ...(packId ? { packId } : {}),
      ...(packItemId ? { packItemId } : {}),
      updatedAt: now
    };
    if (idx !== -1) {
      working[idx] = { ...working[idx]!, ...patch };
      applied += 1;
    } else if (working.length < MAX_QUICK_LINKS) {
      working.push({ id: makeId("lnk"), createdAt: now, ...patch });
      applied += 1;
    }
  }
  if (applied > 0) await persistQuickLinks(working);
  return applied;
}
