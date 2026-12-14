import {
  canCreateSubfolder, canMoveFolderToParent, createDocFolder, findSiblingFolderByName,
  formatFolderPathLabel, getAllDocFolders, getChildDocFolders, getDocFolderById,
  getFolderBreadcrumb, getFolderDepth, hasChildSubfolders, initFoldersCache,
  MAX_FOLDER_DEPTH, mergeImportedFolders, moveDocFolder, normalizeFolderKey,
  normalizeFolderName, normalizeQuickRefCardBody, planImportedFoldersMerge,
  removeFolderRecordRaw, renameDocFolder, reparentFolderRecordRaw, type LocalDocFolder
} from "@entities/docs/folders";
import { ATA_CHAPTERS, IDB_STORES, LIMITS } from "@shared/config/constants";
import { normalizeFleetCode } from "@shared/config/fleets";
import {
  doesEtopsScopeMatchAircraft, formatEtopsScopeG2Label, isDefaultAllEtopsScope,
  normalizeItemEtopsScope, type EtopsScopeValue
} from "@shared/lib/etops-rules";
import { emitAppEvent } from "@shared/lib/events";
import { makeId, sha256Hex } from "@shared/lib/format";
import { sniffBinaryMediaFormat, truncateFileNamePreservingExt } from "@shared/lib/media-file";
import { idbDelete, idbGetAll, idbPut, idbPutMany } from "@shared/storage/idb";
import { deleteLocalBinary, readLocalBinary, readLocalBlob, writeLocalBinary } from "@shared/storage/opfs";

export {
  canCreateSubfolder, canMoveFolderToParent, createDocFolder, findSiblingFolderByName,
  formatFolderPathLabel, getAllDocFolders, getChildDocFolders, getDocFolderById,
  getFolderBreadcrumb, getFolderDepth, hasChildSubfolders, MAX_FOLDER_DEPTH,
  mergeImportedFolders, moveDocFolder, normalizeFolderKey, normalizeFolderName,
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

function matchesFleetPill(doc: LocalDocumentMeta, pillUpper: string): boolean {
  if (pillUpper === "GENERAL") return doc.isGeneral;
  if (pillUpper !== "ALL") {
    const targetFleet = normalizeFleetCode(pillUpper);
    return !doc.isGeneral && doc.effectivity.includes(targetFleet);
  }
  return true;
}

async function toArrayBuffer(
  data: ArrayBuffer | Uint8Array | Blob
): Promise<ArrayBuffer> {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  const blobLike = data as Blob;
  if (typeof blobLike.arrayBuffer === "function") {
    return blobLike.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      resolve(
        reader.result instanceof ArrayBuffer
          ? reader.result
          : new ArrayBuffer(0)
      );
    };
    reader.onerror = (): void => {
      reject(reader.error ?? new Error("DOCUMENT_READ_FAILED"));
    };
    reader.readAsArrayBuffer(blobLike);
  });
}

export async function initDocsStore(): Promise<readonly LocalDocumentMeta[]> {
  await initFoldersCache();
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
      return {
        ...rest,
        ...(cleanScope ? { etopsScope: cleanScope } : {}),
        folderId: resolveValidFolderId(d.folderId),
        pinned: Boolean(d.pinned),
        ...(validLastPage !== undefined ? { lastPage: validLastPage } : {})
      };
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
    .filter((doc) => {
      if (doc.isGeneral) return false;
      if (!doc.effectivity.includes(normFleet)) return false;
      if (
        isAircraftEtops !== undefined &&
        !doesEtopsScopeMatchAircraft(doc.etopsScope, isAircraftEtops)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        doc.title.includes(q) ||
        doc.ataChapter.includes(q) ||
        doc.notes.includes(q) ||
        doc.cardBody.includes(q)
      );
    })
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
      // Global SEARCH flattens across all folders; otherwise scope to folderId when specified
      if (!q && folderId !== undefined) {
        if ((doc.folderId ?? null) !== folderId) return false;
      }
      if (!q) return true;
      const folderPath = formatFolderPathLabel(doc.folderId, " ");
      const etopsLabel = doc.isGeneral ? "" : formatEtopsScopeG2Label(doc.etopsScope);
      return (
        doc.title.includes(q) ||
        doc.ataChapter.includes(q) ||
        doc.notes.includes(q) ||
        doc.cardBody.includes(q) ||
        folderPath.includes(q) ||
        etopsLabel.includes(q)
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

export async function saveBinaryDocument(
  input: SaveBinaryDocInput
): Promise<LocalDocumentMeta> {
  const title = input.title.trim().toUpperCase().slice(0, 80);
  if (!title) {
    throw new Error("DOCUMENT TITLE IS REQUIRED");
  }

  const effectivity = normalizeEffectivity(input.isGeneral, input.effectivity);
  if (!input.isGeneral && effectivity.length === 0) {
    throw new Error("SELECT GENERAL OR AT LEAST ONE FLEET");
  }

  const buffer = await toArrayBuffer(input.data);
  if (buffer.byteLength === 0) {
    throw new Error("EMPTY DOCUMENT FILE");
  }
  if (buffer.byteLength > LIMITS.MAX_DOC_BYTES) {
    throw new Error("FILE EXCEEDS 15 MB LOCAL LIMIT");
  }

  const digest = await sha256Hex(buffer);
  const { kind, ext, mimeType } = sniffBinaryMediaFormat(
    buffer,
    input.fileName,
    input.mimeType
  );
  const id = input.id || makeId("doc");
  const existing = docsCache.find((d) => d.id === id);
  const opfsPath = `${LIB_DOCS_DIR}/${id}.${ext}`;

  await writeLocalBinary(opfsPath, buffer);

  const now = Date.now();
  const safeFileName = truncateFileNamePreservingExt(
    input.fileName.trim() || `${id}.${ext}`,
    ext,
    64
  );

  const resolvedFolderId =
    input.folderId !== undefined
      ? resolveValidFolderId(input.folderId)
      : resolveValidFolderId(existing?.folderId);
  const resolvedPinned =
    input.pinned !== undefined ? Boolean(input.pinned) : Boolean(existing?.pinned);

  const preservedLastPage =
    kind === "pdf" &&
    existing?.kind === "pdf" &&
    existing.sha256 === digest &&
    typeof existing.lastPage === "number" &&
    existing.lastPage >= 1
      ? existing.lastPage
      : undefined;

  const rawBinScope = input.etopsScope ?? existing?.etopsScope;
  const binScope =
    !input.isGeneral && rawBinScope && !isDefaultAllEtopsScope(rawBinScope)
      ? normalizeItemEtopsScope(rawBinScope)
      : undefined;

  const record: LocalDocumentMeta = {
    id,
    kind,
    title,
    ataChapter: normalizeAta(input.ataChapter),
    isGeneral: input.isGeneral,
    effectivity,
    ...(binScope ? { etopsScope: binScope } : {}),
    folderId: resolvedFolderId,
    pinned: resolvedPinned,
    ...(preservedLastPage !== undefined ? { lastPage: preservedLastPage } : {}),
    ...(existing?.packId ? { packId: existing.packId } : {}),
    ...(existing?.packItemId ? { packItemId: existing.packItemId } : {}),
    notes: (input.notes ?? "").trim().toUpperCase().slice(0, 240),
    cardBody: "",
    fileName: safeFileName,
    mimeType,
    fileSize: buffer.byteLength,
    sha256: digest,
    opfsPath,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };

  try {
    await idbPut(IDB_STORES.DOCS_META, record);
  } catch (err: unknown) {
    if (existing?.opfsPath !== opfsPath) {
      await deleteLocalBinary(opfsPath).catch(() => {});
    }
    throw err;
  }
  if (existing?.opfsPath && existing.opfsPath !== opfsPath) {
    await deleteLocalBinary(existing.opfsPath).catch(() => {});
  }
  docsCache = [...docsCache.filter((d) => d.id !== id), record].sort(
    compareLibraryDocs
  );
  emitAppEvent("library_changed", { scope: "docs" });
  return record;
}

export async function saveTextCardDocument(
  input: SaveTextCardInput
): Promise<LocalDocumentMeta> {
  const title = input.title.trim().toUpperCase().slice(0, 80);
  const cardBody = normalizeQuickRefCardBody(input.cardBody, 4_000);
  if (!title || !cardBody) {
    throw new Error("TITLE AND QUICK REF CARD TEXT ARE REQUIRED");
  }

  const effectivity = normalizeEffectivity(input.isGeneral, input.effectivity);
  if (!input.isGeneral && effectivity.length === 0) {
    throw new Error("SELECT GENERAL OR AT LEAST ONE FLEET");
  }

  const id = input.id || makeId("doc");
  const existing = docsCache.find((d) => d.id === id);

  const bodyBytes = new TextEncoder().encode(cardBody);
  const digest = await sha256Hex(bodyBytes);
  const now = Date.now();

  const resolvedFolderId =
    input.folderId !== undefined
      ? resolveValidFolderId(input.folderId)
      : resolveValidFolderId(existing?.folderId);
  const resolvedPinned =
    input.pinned !== undefined ? Boolean(input.pinned) : Boolean(existing?.pinned);

  const rawCardScope = input.etopsScope ?? existing?.etopsScope;
  const cardScope =
    !input.isGeneral && rawCardScope && !isDefaultAllEtopsScope(rawCardScope)
      ? normalizeItemEtopsScope(rawCardScope)
      : undefined;

  const record: LocalDocumentMeta = {
    id,
    kind: "card",
    title,
    ataChapter: normalizeAta(input.ataChapter),
    isGeneral: input.isGeneral,
    effectivity,
    ...(cardScope ? { etopsScope: cardScope } : {}),
    folderId: resolvedFolderId,
    pinned: resolvedPinned,
    ...(existing?.packId ? { packId: existing.packId } : {}),
    ...(existing?.packItemId ? { packItemId: existing.packItemId } : {}),
    notes: (input.notes ?? "").trim().toUpperCase().slice(0, 240),
    cardBody,
    fileName: "",
    mimeType: "text/plain",
    fileSize: bodyBytes.byteLength,
    sha256: digest,
    opfsPath: "",
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };

  await idbPut(IDB_STORES.DOCS_META, record);
  if (existing?.opfsPath) {
    await deleteLocalBinary(existing.opfsPath).catch(() => {});
  }
  docsCache = [...docsCache.filter((d) => d.id !== id), record].sort(
    compareLibraryDocs
  );
  emitAppEvent("library_changed", { scope: "docs" });
  return record;
}

export async function moveDocumentToFolder(
  docId: string,
  targetFolderId: string | null
): Promise<LocalDocumentMeta | null> {
  const existing = docsCache.find((d) => d.id === docId);
  if (!existing) return null;
  if (targetFolderId !== null && !getDocFolderById(targetFolderId)) {
    throw new Error("DESTINATION FOLDER NOT FOUND");
  }
  if ((existing.folderId ?? null) === targetFolderId) {
    return existing;
  }

  const updated: LocalDocumentMeta = {
    ...existing,
    folderId: targetFolderId,
    updatedAt: Date.now()
  };
  docsCache = [...docsCache.filter((d) => d.id !== docId), updated].sort(
    compareLibraryDocs
  );
  await idbPut(IDB_STORES.DOCS_META, updated);
  emitAppEvent("library_changed", { scope: "docs" });
  return updated;
}

export async function toggleDocumentPinned(
  docId: string
): Promise<LocalDocumentMeta | null> {
  const existing = docsCache.find((d) => d.id === docId);
  if (!existing) return null;

  const updated: LocalDocumentMeta = {
    ...existing,
    pinned: !existing.pinned,
    updatedAt: Date.now()
  };
  docsCache = [...docsCache.filter((d) => d.id !== docId), updated].sort(
    compareLibraryDocs
  );
  await idbPut(IDB_STORES.DOCS_META, updated);
  emitAppEvent("library_changed", { scope: "docs" });
  return updated;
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

  const subtreeIds = new Set<string>([target.id]);
  for (const sub of getChildDocFolders(target.id)) {
    subtreeIds.add(sub.id);
  }

  const docsToPurge = docsCache.filter(
    (d) => Boolean(d.folderId) && subtreeIds.has(d.folderId!)
  );
  for (const doc of docsToPurge) {
    if (doc.opfsPath) {
      await deleteLocalBinary(doc.opfsPath);
    }
    await idbDelete(IDB_STORES.DOCS_META, doc.id);
  }

  docsCache = docsCache.filter(
    (d) => !d.folderId || !subtreeIds.has(d.folderId)
  );
  for (const fid of subtreeIds) {
    await removeFolderRecordRaw(fid);
  }
  emitAppEvent("library_changed", { scope: "docs" });
}

export async function readDocumentBinary(docId: string): Promise<ArrayBuffer | null> {
  const doc = docsCache.find((d) => d.id === docId);
  if (!doc || !doc.opfsPath) return null;
  return readLocalBinary(doc.opfsPath);
}

export async function readDocumentBlob(docId: string): Promise<Blob | null> {
  const doc = docsCache.find((d) => d.id === docId);
  if (!doc) return null;
  if (doc.kind === "card") {
    return new Blob([doc.cardBody], { type: "text/plain;charset=utf-8" });
  }
  if (!doc.opfsPath) return null;
  return readLocalBlob(doc.opfsPath, doc.mimeType);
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

  const updated: LocalDocumentMeta = {
    ...existing,
    lastPage: normalized
  };
  try {
    await idbPut(IDB_STORES.DOCS_META, updated);
  } catch {
    return existing;
  }
  docsCache = [...docsCache.filter((d) => d.id !== docId), updated].sort(
    compareLibraryDocs
  );
  return updated;
}

export async function deleteDocument(docId: string): Promise<void> {
  const target = docsCache.find((d) => d.id === docId);
  if (!target) return;
  if (target.opfsPath) {
    await deleteLocalBinary(target.opfsPath);
  }
  docsCache = docsCache.filter((d) => d.id !== docId);
  await idbDelete(IDB_STORES.DOCS_META, docId);
  emitAppEvent("library_changed", { scope: "docs" });
}
