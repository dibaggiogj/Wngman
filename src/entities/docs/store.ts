import {
  canCreateSubfolder, canMoveFolderToParent, createDocFolder, findSiblingFolderByName,
  formatFolderPathLabel, getAllDocFolders, getChildDocFolders, getDocFolderById,
  getFolderBreadcrumb, getFolderDepth, hasChildSubfolders, initFoldersCache,
  MAX_FOLDER_DEPTH, moveDocFolder, normalizeFolderKey,
  normalizeFolderName, normalizeQuickRefCardBody, planImportedFoldersMerge,
  removeFolderRecordRaw, renameDocFolder, reparentFolderRecordRaw, type LocalDocFolder
} from "@entities/docs/folders";
import {
  initLocalDocPrefsStore, overlayCompanyDocLocalPrefs, recordRawCompanyDocPackPinned,
  setLocalCompanyDocLastPage, setLocalCompanyDocPinned
} from "@entities/docs/local-doc-prefs";
import { ATA_CHAPTERS, IDB_STORES, LIMITS } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import {
  doesEtopsScopeMatchAircraft, formatEtopsScopeG2Label, isDefaultAllEtopsScope,
  normalizeItemEtopsScope, type EtopsScopeValue
} from "@shared/lib/etops-rules";
import { emitAppEvent } from "@shared/lib/events";
import { makeId, sha256Hex } from "@shared/lib/format";
import {
  sniffBinaryMediaFormat, toBinaryArrayBuffer, truncateFileNamePreservingExt
} from "@shared/lib/media-file";
import {
  assertNotCompanyPackOwned, CompanyPackLockError, hasCompanyPackOwnership
} from "@shared/lib/pack-ownership";
import { idbDelete, idbGetAll, idbPut, idbPutMany } from "@shared/storage/idb";
import { deleteLocalBinary, readLocalBinary, readLocalBlob, writeLocalBinary } from "@shared/storage/opfs";

export {
  canCreateSubfolder, canMoveFolderToParent, createDocFolder, findSiblingFolderByName,
  formatFolderPathLabel, getAllDocFolders, getChildDocFolders, getDocFolderById,
  getFolderBreadcrumb, getFolderDepth, hasChildSubfolders, MAX_FOLDER_DEPTH,
  moveDocFolder, normalizeFolderKey, normalizeFolderName,
  normalizeQuickRefCardBody, planImportedFoldersMerge, renameDocFolder, type LocalDocFolder
};

export type LocalDocKind = "pdf" | "image" | "card";

export interface LocalDocumentMeta {
  readonly id: string;
  readonly kind: LocalDocKind;
  readonly title: string;
  readonly ataChapter: string;
  readonly isGeneral: boolean;
  readonly effectivity: readonly string[];
  readonly etopsScope?: EtopsScopeValue;
  readonly folderId?: string | null;
  readonly pinned?: boolean;
  readonly lastPage?: number;
  readonly packId?: string;
  readonly packItemId?: string;
  readonly notes: string;
  readonly cardBody: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly sha256: string;
  readonly opfsPath: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SaveBinaryDocInput {
  readonly id?: string;
  readonly title: string;
  readonly ataChapter: string;
  readonly isGeneral: boolean;
  readonly effectivity: readonly string[];
  readonly etopsScope?: EtopsScopeValue;
  readonly folderId?: string | null;
  readonly pinned?: boolean;
  readonly notes?: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly data: ArrayBuffer | Uint8Array | Blob;
}

export interface SaveTextCardInput {
  readonly id?: string;
  readonly title: string;
  readonly ataChapter: string;
  readonly isGeneral: boolean;
  readonly effectivity: readonly string[];
  readonly etopsScope?: EtopsScopeValue;
  readonly folderId?: string | null;
  readonly pinned?: boolean;
  readonly notes?: string;
  readonly cardBody: string;
}

export const LIB_DOCS_DIR = "downlock/library-docs" as const;

let docsCache: LocalDocumentMeta[] = [];

export function compareLibraryDocs(
  a: LocalDocumentMeta,
  b: LocalDocumentMeta
): number {
  const pinA = Boolean(a.pinned);
  const pinB = Boolean(b.pinned);
  if (pinA !== pinB) {
    return pinA ? -1 : 1;
  }
  return a.title.localeCompare(b.title);
}

function normalizeAta(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (ATA_CHAPTERS.includes(upper)) return upper;
  return upper.slice(0, 36) || "GENERAL";
}

function normalizeEffectivity(
  isGeneral: boolean,
  fleets: readonly string[]
): readonly string[] {
  if (isGeneral) return [];
  return Array.from(
    new Set(fleets.map((f) => normalizeFleetCode(f)).filter(Boolean))
  );
}

function resolveValidFolderId(rawFolderId: string | null | undefined): string | null {
  if (!rawFolderId || typeof rawFolderId !== "string") return null;
  return getDocFolderById(rawFolderId) ? rawFolderId : null;
}

function assertPersonalDestinationFolder(folderId: string | null): void {
  if (!folderId) return;
  const folder = getDocFolderById(folderId);
  if (hasCompanyPackOwnership(folder)) {
    throw new CompanyPackLockError(
      "CANNOT PLACE PERSONAL ITEMS INSIDE A COMPANY PACK FOLDER"
    );
  }
}

function matchesFleetPill(doc: LocalDocumentMeta, pillUpper: string): boolean {
  if (pillUpper === "GENERAL") return doc.isGeneral;
  if (pillUpper !== "ALL") {
    const targetFleet = normalizeFleetCode(pillUpper);
    return !doc.isGeneral && doc.effectivity.includes(targetFleet);
  }
  return true;
}

export async function initDocsStore(): Promise<readonly LocalDocumentMeta[]> {
  await Promise.all([initFoldersCache(), initLocalDocPrefsStore()]);
  const stored = await idbGetAll<Partial<LocalDocumentMeta>>(IDB_STORES.DOCS_META);
  docsCache = stored
    .filter((d): d is LocalDocumentMeta => Boolean(d?.id && d?.title))
    .map((d) => {
      const validLastPage =
        d.kind === "pdf" &&
        typeof d.lastPage === "number" &&
        Number.isFinite(d.lastPage) &&
        d.lastPage >= 1
          ? Math.floor(d.lastPage)
          : undefined;
      const { lastPage: _rawLastPage, etopsScope: rawScope, ...rest } = d;
      const cleanScope =
        !d.isGeneral && rawScope && !isDefaultAllEtopsScope(rawScope)
          ? normalizeItemEtopsScope(rawScope)
          : undefined;
      const base: LocalDocumentMeta = {
        ...rest,
        ...(cleanScope ? { etopsScope: cleanScope } : {}),
        folderId: resolveValidFolderId(d.folderId),
        pinned: Boolean(d.pinned),
        ...(validLastPage !== undefined ? { lastPage: validLastPage } : {})
      };
      if (hasCompanyPackOwnership(base)) {
        recordRawCompanyDocPackPinned(base.id, Boolean(d.pinned));
      }
      return overlayCompanyDocLocalPrefs(base);
    })
    .sort(compareLibraryDocs);
  return docsCache;
}

export function getAllDocuments(): readonly LocalDocumentMeta[] {
  return [...docsCache].sort((a, b) => a.title.localeCompare(b.title));
}

export function getDocumentById(docId: string): LocalDocumentMeta | undefined {
  return docsCache.find((d) => d.id === docId);
}

export function findDocumentBySha256(sha256: string): LocalDocumentMeta | undefined {
  if (!sha256) return undefined;
  return docsCache.find((d) => d.sha256 === sha256);
}

export function hasAnyEtopsScopedDocuments(): boolean {
  return docsCache.some((d) => !d.isGeneral && !isDefaultAllEtopsScope(d.etopsScope));
}

function matchesDocCoreText(doc: LocalDocumentMeta, q: string): boolean {
  return (
    doc.title.includes(q) ||
    doc.ataChapter.includes(q) ||
    doc.notes.includes(q) ||
    doc.cardBody.includes(q)
  );
}

/**
 * QUICK REF strictly returns fleet-matched documents (ignoring folders) and excludes GENERAL docs.
 */
export function getQuickRefDocsForFleet(
  fleetRaw: string,
  searchQuery = "",
  isAircraftEtops?: boolean
): LocalDocumentMeta[] {
  const normFleet = normalizeFleetCode(fleetRaw);
  if (!normFleet) return [];

  const q = searchQuery.trim().toUpperCase();
  return docsCache
    .filter(
      (doc) =>
        !doc.isGeneral &&
        doc.effectivity.includes(normFleet) &&
        (isAircraftEtops === undefined ||
          doesEtopsScopeMatchAircraft(doc.etopsScope, isAircraftEtops)) &&
        (!q || matchesDocCoreText(doc, q))
    )
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function getLibraryDocsFiltered(
  filterPill = "ALL",
  searchQuery = "",
  folderId?: string | null
): LocalDocumentMeta[] {
  const pill = filterPill.trim().toUpperCase();
  const q = searchQuery.trim().toUpperCase();

  return docsCache
    .filter((doc) => {
      if (!matchesFleetPill(doc, pill)) return false;
      if (!q && folderId !== undefined && (doc.folderId ?? null) !== folderId) {
        return false;
      }
      return (
        !q ||
        matchesDocCoreText(doc, q) ||
        formatFolderPathLabel(doc.folderId, " ").includes(q) ||
        (!doc.isGeneral && formatEtopsScopeG2Label(doc.etopsScope).includes(q))
      );
    })
    .sort(compareLibraryDocs);
}

export function isDocFolderEmpty(folderId: string): boolean {
  if (hasChildSubfolders(folderId)) return false;
  return !docsCache.some((d) => d.folderId === folderId);
}

export function getFolderSubtreeCounts(
  folderId: string,
  filterPill = "ALL"
): {
  readonly directDocs: number;
  readonly totalDocs: number;
  readonly subfolderCount: number;
} {
  const pill = filterPill.trim().toUpperCase();
  const children = getChildDocFolders(folderId);
  const childIdSet = new Set<string>(children.map((c) => c.id));

  let directDocs = 0;
  let totalDocs = 0;
  for (const doc of docsCache) {
    if (!matchesFleetPill(doc, pill)) continue;
    if (doc.folderId === folderId) {
      directDocs += 1;
      totalDocs += 1;
    } else if (doc.folderId && childIdSet.has(doc.folderId)) {
      totalDocs += 1;
    }
  }

  return {
    directDocs,
    totalDocs,
    subfolderCount: children.length
  };
}

function upsertCachedDoc(record: LocalDocumentMeta, emit = true): LocalDocumentMeta {
  docsCache = [...docsCache.filter((d) => d.id !== record.id), record].sort(compareLibraryDocs);
  if (emit) emitAppEvent("library_changed", { scope: "docs" });
  return record;
}

function preparePersonalDocWrite(input: {
  readonly id?: string;
  readonly isGeneral: boolean;
  readonly effectivity: readonly string[];
  readonly etopsScope?: EtopsScopeValue;
  readonly folderId?: string | null;
  readonly pinned?: boolean;
}) {
  const effectivity = normalizeEffectivity(input.isGeneral, input.effectivity);
  if (!input.isGeneral && effectivity.length === 0) {
    throw new Error("SELECT GENERAL OR AT LEAST ONE FLEET");
  }
  const id = input.id || makeId("doc");
  const existing = docsCache.find((d) => d.id === id);
  assertNotCompanyPackOwned(existing, "DOCUMENT");
  const folderId =
    input.folderId !== undefined
      ? resolveValidFolderId(input.folderId)
      : resolveValidFolderId(existing?.folderId);
  assertPersonalDestinationFolder(folderId);
  const rawScope = input.etopsScope ?? existing?.etopsScope;
  const etopsScope =
    !input.isGeneral && rawScope && !isDefaultAllEtopsScope(rawScope)
      ? normalizeItemEtopsScope(rawScope)
      : undefined;
  return {
    id,
    existing,
    effectivity,
    folderId,
    etopsScope,
    pinned: input.pinned !== undefined ? Boolean(input.pinned) : Boolean(existing?.pinned)
  };
}

export async function saveBinaryDocument(
  input: SaveBinaryDocInput
): Promise<LocalDocumentMeta> {
  const title = input.title.trim().toUpperCase().slice(0, 80);
  if (!title) throw new Error("DOCUMENT TITLE IS REQUIRED");
  const prep = preparePersonalDocWrite(input);

  const buffer = await toBinaryArrayBuffer(input.data);
  if (buffer.byteLength === 0) throw new Error("EMPTY DOCUMENT FILE");
  if (buffer.byteLength > LIMITS.MAX_DOC_BYTES) throw new Error("FILE EXCEEDS 15 MB LOCAL LIMIT");

  const digest = await sha256Hex(buffer);
  const { kind, ext, mimeType } = sniffBinaryMediaFormat(buffer, input.fileName, input.mimeType);
  const opfsPath = `${LIB_DOCS_DIR}/${prep.id}.${ext}`;
  await writeLocalBinary(opfsPath, buffer);

  const now = Date.now();
  const safeFileName = truncateFileNamePreservingExt(
    input.fileName.trim() || `${prep.id}.${ext}`,
    ext,
    64
  );
  const preservedLastPage =
    kind === "pdf" &&
    prep.existing?.kind === "pdf" &&
    prep.existing.sha256 === digest &&
    typeof prep.existing.lastPage === "number" &&
    prep.existing.lastPage >= 1
      ? prep.existing.lastPage
      : undefined;

  const record: LocalDocumentMeta = {
    id: prep.id,
    kind,
    title,
    ataChapter: normalizeAta(input.ataChapter),
    isGeneral: input.isGeneral,
    effectivity: prep.effectivity,
    ...(prep.etopsScope ? { etopsScope: prep.etopsScope } : {}),
    folderId: prep.folderId,
    pinned: prep.pinned,
    ...(preservedLastPage !== undefined ? { lastPage: preservedLastPage } : {}),
    notes: (input.notes ?? "").trim().toUpperCase().slice(0, 240),
    cardBody: "",
    fileName: safeFileName,
    mimeType,
    fileSize: buffer.byteLength,
    sha256: digest,
    opfsPath,
    createdAt: prep.existing?.createdAt ?? now,
    updatedAt: now
  };

  try {
    await idbPut(IDB_STORES.DOCS_META, record);
  } catch (err: unknown) {
    if (prep.existing?.opfsPath !== opfsPath) await deleteLocalBinary(opfsPath).catch(() => {});
    throw err;
  }
  if (prep.existing?.opfsPath && prep.existing.opfsPath !== opfsPath) {
    await deleteLocalBinary(prep.existing.opfsPath).catch(() => {});
  }
  return upsertCachedDoc(record);
}

export async function saveTextCardDocument(
  input: SaveTextCardInput
): Promise<LocalDocumentMeta> {
  const title = input.title.trim().toUpperCase().slice(0, 80);
  const cardBody = normalizeQuickRefCardBody(input.cardBody, 4_000);
  if (!title || !cardBody) throw new Error("TITLE AND QUICK REF CARD TEXT ARE REQUIRED");
  const prep = preparePersonalDocWrite(input);

  const bodyBytes = new TextEncoder().encode(cardBody);
  const digest = await sha256Hex(bodyBytes);
  const now = Date.now();

  const record: LocalDocumentMeta = {
    id: prep.id,
    kind: "card",
    title,
    ataChapter: normalizeAta(input.ataChapter),
    isGeneral: input.isGeneral,
    effectivity: prep.effectivity,
    ...(prep.etopsScope ? { etopsScope: prep.etopsScope } : {}),
    folderId: prep.folderId,
    pinned: prep.pinned,
    notes: (input.notes ?? "").trim().toUpperCase().slice(0, 240),
    cardBody,
    fileName: "",
    mimeType: "text/plain",
    fileSize: bodyBytes.byteLength,
    sha256: digest,
    opfsPath: "",
    createdAt: prep.existing?.createdAt ?? now,
    updatedAt: now
  };

  await idbPut(IDB_STORES.DOCS_META, record);
  if (prep.existing?.opfsPath) await deleteLocalBinary(prep.existing.opfsPath).catch(() => {});
  return upsertCachedDoc(record);
}

export async function moveDocumentToFolder(
  docId: string,
  targetFolderId: string | null
): Promise<LocalDocumentMeta | null> {
  const existing = docsCache.find((d) => d.id === docId);
  if (!existing) return null;
  assertNotCompanyPackOwned(existing, "DOCUMENT");
  if (targetFolderId !== null && !getDocFolderById(targetFolderId)) {
    throw new Error("DESTINATION FOLDER NOT FOUND");
  }
  assertPersonalDestinationFolder(targetFolderId);
  if ((existing.folderId ?? null) === targetFolderId) return existing;

  const updated: LocalDocumentMeta = {
    ...existing,
    folderId: targetFolderId,
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.DOCS_META, updated);
  return upsertCachedDoc(updated);
}

export async function toggleDocumentPinned(
  docId: string
): Promise<LocalDocumentMeta | null> {
  const existing = docsCache.find((d) => d.id === docId);
  if (!existing) return null;
  const nextPinned = !existing.pinned;

  if (hasCompanyPackOwnership(existing)) {
    await setLocalCompanyDocPinned(existing, nextPinned);
    return upsertCachedDoc({ ...existing, pinned: nextPinned });
  }

  const updated: LocalDocumentMeta = {
    ...existing,
    pinned: nextPinned,
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.DOCS_META, updated);
  return upsertCachedDoc(updated);
}

/**
 * Deletes ONLY the target folder, moving direct documents and any child
 * subfolders up one level to `target.parentId` (preserving 100% of OPFS files).
 * If a promoted depth-2 subfolder collides by normalized name with an existing
 * depth-1 folder at `target.parentId`, its documents merge cleanly into that
 * surviving folder rather than throwing or creating duplicate siblings.
 */
export async function deleteDocFolderOnly(folderId: string): Promise<void> {
  const target = getDocFolderById(folderId);
  if (!target) return;
  assertNotCompanyPackOwned(target, "FOLDER");

  const destParentId = target.parentId;
  const now = Date.now();
  const folderRemap = new Map<string, string | null>([[target.id, destParentId]]);

  const childSubfolders = getChildDocFolders(target.id);
  for (const sub of childSubfolders) {
    const collision = findSiblingFolderByName(
      destParentId,
      sub.name,
      new Set([target.id, sub.id])
    );
    if (collision) {
      folderRemap.set(sub.id, collision.id);
      await removeFolderRecordRaw(sub.id);
    } else {
      await reparentFolderRecordRaw(sub.id, destParentId);
    }
  }

  const modifiedDocs: LocalDocumentMeta[] = [];
  docsCache = docsCache
    .map((doc) => {
      if (!doc.folderId || !folderRemap.has(doc.folderId)) {
        return doc;
      }
      const nextDoc: LocalDocumentMeta = {
        ...doc,
        folderId: folderRemap.get(doc.folderId) ?? null,
        updatedAt: now
      };
      modifiedDocs.push(nextDoc);
      return nextDoc;
    })
    .sort(compareLibraryDocs);

  if (modifiedDocs.length > 0) {
    await idbPutMany(IDB_STORES.DOCS_META, modifiedDocs);
  }
  await removeFolderRecordRaw(target.id);
  emitAppEvent("library_changed", { scope: "docs" });
}

/**
 * Deletes the target folder, all nested subfolders, all document metadata in
 * that subtree, AND every linked OPFS binary blob with zero orphan files.
 */
export async function deleteDocFolderAndDocs(folderId: string): Promise<void> {
  const target = getDocFolderById(folderId);
  if (!target) return;
  assertNotCompanyPackOwned(target, "FOLDER");

  const subtreeIds = new Set<string>([target.id, ...getChildDocFolders(target.id).map((s) => s.id)]);
  for (const doc of docsCache) {
    if (doc.folderId && subtreeIds.has(doc.folderId)) {
      if (doc.opfsPath) await deleteLocalBinary(doc.opfsPath);
      await idbDelete(IDB_STORES.DOCS_META, doc.id);
    }
  }
  docsCache = docsCache.filter((d) => !d.folderId || !subtreeIds.has(d.folderId));
  for (const fid of subtreeIds) await removeFolderRecordRaw(fid);
  emitAppEvent("library_changed", { scope: "docs" });
}

export async function readDocumentBinary(docId: string): Promise<ArrayBuffer | null> {
  const p = docsCache.find((d) => d.id === docId)?.opfsPath;
  return p ? readLocalBinary(p) : null;
}

export async function readDocumentBlob(docId: string): Promise<Blob | null> {
  const doc = docsCache.find((d) => d.id === docId);
  if (!doc) return null;
  if (doc.kind === "card") return new Blob([doc.cardBody], { type: "text/plain;charset=utf-8" });
  return doc.opfsPath ? readLocalBlob(doc.opfsPath, doc.mimeType) : null;
}

export async function saveDocumentLastPage(
  docId: string,
  pageNum: number
): Promise<LocalDocumentMeta | null> {
  const existing = docsCache.find((d) => d.id === docId);
  if (!existing || existing.kind !== "pdf") return null;

  const normalized =
    Number.isFinite(pageNum) && pageNum >= 1 ? Math.floor(pageNum) : 1;
  if ((existing.lastPage ?? 1) === normalized) {
    return existing;
  }

  if (hasCompanyPackOwnership(existing)) {
    await setLocalCompanyDocLastPage(existing, normalized);
    return upsertCachedDoc({ ...existing, lastPage: normalized }, false);
  }

  const updated: LocalDocumentMeta = {
    ...existing,
    lastPage: normalized
  };
  try {
    await idbPut(IDB_STORES.DOCS_META, updated);
  } catch {
    return existing;
  }
  return upsertCachedDoc(updated, false);
}

export async function deleteDocument(docId: string): Promise<void> {
  const target = docsCache.find((d) => d.id === docId);
  if (!target) return;
  assertNotCompanyPackOwned(target, "DOCUMENT");
  if (target.opfsPath) {
    await deleteLocalBinary(target.opfsPath);
  }
  docsCache = docsCache.filter((d) => d.id !== docId);
  await idbDelete(IDB_STORES.DOCS_META, docId);
  emitAppEvent("library_changed", { scope: "docs" });
}
