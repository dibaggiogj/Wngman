import { IDB_STORES } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbGet, idbPut } from "@shared/storage/idb";

export const LOCAL_DOC_PREFS_IDB_KEY = "local_doc_prefs_v1" as const;

export interface StoredLocalDocLastPage {
  readonly page: number;
  readonly sha256: string;
}

export interface LocalDocPrefsSnapshot {
  readonly pinnedByKey: Readonly<Record<string, boolean>>;
  readonly lastPageByKey: Readonly<Record<string, StoredLocalDocLastPage>>;
}

export interface StoredLocalDocPrefsRecord extends LocalDocPrefsSnapshot {
  readonly key: typeof LOCAL_DOC_PREFS_IDB_KEY;
  readonly updatedAt: number;
}

interface CompanyDocLike {
  readonly id: string;
  readonly kind: string;
  readonly sha256: string;
  readonly pinned?: boolean;
  readonly lastPage?: number;
  readonly packId?: string;
  readonly packItemId?: string;
}

let cachedPinnedByKey: Record<string, boolean> = {};
let cachedLastPageByKey: Record<string, StoredLocalDocLastPage> = {};
const rawPackPinnedBaselineById = new Map<string, boolean>();

onAppEvent("storage_reset_pre_teardown", () => {
  cachedPinnedByKey = {};
  cachedLastPageByKey = {};
  rawPackPinnedBaselineById.clear();
});

export function getCompanyDocLocalPrefKey(doc: {
  readonly id: string;
  readonly packId?: string;
  readonly packItemId?: string;
}): string | null {
  if (!hasCompanyPackOwnership(doc)) return null;
  const packId = String(doc.packId ?? "").trim();
  const itemKey = String(doc.packItemId ?? doc.id ?? "").trim();
  return packId && itemKey ? `${packId}:${itemKey}`.slice(0, 180) : null;
}

export function sanitizeLocalDocPrefsSnapshot(raw: unknown): LocalDocPrefsSnapshot {
  const pinnedByKey: Record<string, boolean> = {};
  const lastPageByKey: Record<string, StoredLocalDocLastPage> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { pinnedByKey, lastPageByKey };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.pinnedByKey && typeof obj.pinnedByKey === "object" && !Array.isArray(obj.pinnedByKey)) {
    for (const [k, v] of Object.entries(obj.pinnedByKey as Record<string, unknown>).slice(0, 1_000)) {
      const ck = k.trim();
      if (ck && ck.length <= 180 && typeof v === "boolean") pinnedByKey[ck] = v;
    }
  }
  if (obj.lastPageByKey && typeof obj.lastPageByKey === "object" && !Array.isArray(obj.lastPageByKey)) {
    for (const [k, v] of Object.entries(obj.lastPageByKey as Record<string, unknown>).slice(0, 1_000)) {
      const ck = k.trim();
      const e = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
      const p = typeof e?.page === "number" && Number.isFinite(e.page) && e.page >= 1 ? Math.min(10_000, Math.floor(e.page)) : 0;
      const s = typeof e?.sha256 === "string" ? e.sha256.trim().slice(0, 128) : "";
      if (ck && ck.length <= 180 && p >= 1 && s) lastPageByKey[ck] = { page: p, sha256: s };
    }
  }
  return { pinnedByKey, lastPageByKey };
}

export async function initLocalDocPrefsStore(): Promise<LocalDocPrefsSnapshot> {
  const stored = await idbGet<Partial<StoredLocalDocPrefsRecord>>(
    IDB_STORES.PROFILE_PREFS,
    LOCAL_DOC_PREFS_IDB_KEY
  );
  const clean = sanitizeLocalDocPrefsSnapshot(stored);
  cachedPinnedByKey = { ...clean.pinnedByKey };
  cachedLastPageByKey = { ...clean.lastPageByKey };
  return clean;
}

export function getRawLocalDocPrefsMaps(): LocalDocPrefsSnapshot {
  return { pinnedByKey: cachedPinnedByKey, lastPageByKey: cachedLastPageByKey };
}

export function recordRawCompanyDocPackPinned(docId: string, packPinned: boolean): void {
  rawPackPinnedBaselineById.set(docId, packPinned);
}

export function getRawCompanyDocPackPinned(doc: { readonly id: string; readonly pinned?: boolean }): boolean {
  return rawPackPinnedBaselineById.get(doc.id) ?? Boolean(doc.pinned);
}

export function overlayCompanyDocLocalPrefs<T extends CompanyDocLike>(doc: T): T {
  const prefKey = getCompanyDocLocalPrefKey(doc);
  if (!prefKey) return doc;
  const lp = cachedLastPageByKey[prefKey];
  const resolvedPinned = cachedPinnedByKey[prefKey] ?? Boolean(doc.pinned);
  const resolvedLastPage =
    doc.kind === "pdf" && lp && lp.sha256 === doc.sha256 && lp.page >= 1
      ? lp.page
      : doc.lastPage;
  const copy = { ...doc, pinned: resolvedPinned };
  if (resolvedLastPage !== undefined) {
    (copy as { lastPage?: number }).lastPage = resolvedLastPage;
  } else {
    delete (copy as { lastPage?: number }).lastPage;
  }
  return copy;
}

async function persistPrefs(): Promise<void> {
  await idbPut(IDB_STORES.PROFILE_PREFS, {
    key: LOCAL_DOC_PREFS_IDB_KEY,
    pinnedByKey: { ...cachedPinnedByKey },
    lastPageByKey: { ...cachedLastPageByKey },
    updatedAt: Date.now()
  } satisfies StoredLocalDocPrefsRecord);
}

export async function setLocalCompanyDocPinned(doc: CompanyDocLike, nextPinned: boolean): Promise<void> {
  const prefKey = getCompanyDocLocalPrefKey(doc);
  if (!prefKey) return;
  cachedPinnedByKey = { ...cachedPinnedByKey, [prefKey]: Boolean(nextPinned) };
  await persistPrefs();
  broadcastTabStoreMutation("docs");
}

export async function setLocalCompanyDocLastPage(doc: CompanyDocLike, pageNum: number): Promise<void> {
  const prefKey = getCompanyDocLocalPrefKey(doc);
  if (!prefKey || doc.kind !== "pdf" || !doc.sha256) return;
  cachedLastPageByKey = { ...cachedLastPageByKey, [prefKey]: { page: pageNum, sha256: doc.sha256 } };
  await persistPrefs().catch(() => {});
}
