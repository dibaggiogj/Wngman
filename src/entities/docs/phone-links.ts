import {
  buildSafeTelHref,
  formatPhoneDisplay,
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_CONTACTS,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  MAX_QUICK_LINKS,
  normalizeAndValidateQuickLinkUrl,
  PHONE_BOOK_IDB_KEY,
  QUICK_LINKS_IDB_KEY,
  sanitizePhoneBookForRestore,
  sanitizeProseDescription,
  sanitizeQuickLinksForRestore,
  sanitizeUpperTitleField,
  sortPhoneContactsAz,
  sortQuickLinksAz,
  type PhoneContactDraft,
  type PhoneContactRecord,
  type QuickLinkDraft,
  type QuickLinkRecord,
  type StoredPhoneBookRecord,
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
  MAX_LINK_TITLE_LEN,
  MAX_LINK_URL_LEN,
  MAX_PHONE_CONTACTS,
  MAX_PHONE_NAME_LEN,
  MAX_PHONE_NUMBER_LEN,
  MAX_QUICK_ITEM_DESC_LEN,
  MAX_QUICK_LINKS,
  normalizeAndValidateQuickLinkUrl,
  PHONE_BOOK_IDB_KEY,
  QUICK_LINKS_IDB_KEY,
  sanitizePhoneBookForRestore,
  sanitizeProseDescription,
  sanitizeQuickLinksForRestore,
  sanitizeUpperTitleField,
  sortPhoneContactsAz,
  sortQuickLinksAz,
  type PhoneContactDraft,
  type PhoneContactRecord,
  type QuickLinkDraft,
  type QuickLinkRecord,
  type StoredPhoneBookRecord,
  type StoredQuickLinksRecord,
  type ValidatedQuickLinkUrlResult
};

let phoneCache: PhoneContactRecord[] = [];
let linksCache: QuickLinkRecord[] = [];
let phoneHydrated = false;
let linksHydrated = false;
let phoneInitPromise: Promise<readonly PhoneContactRecord[]> | null = null;
let linksInitPromise: Promise<readonly QuickLinkRecord[]> | null = null;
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
  phoneHydrated = false;
  linksHydrated = false;
  phoneInitPromise = null;
  linksInitPromise = null;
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
