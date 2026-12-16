import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import {
  makeId,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId
} from "@shared/lib/format";
import {
  assertNotCompanyPackOwned,
  hasCompanyPackOwnership
} from "@shared/lib/pack-ownership";
import { idbDelete, idbGetAll, idbPut } from "@shared/storage/idb";

export const MAX_FOLDER_DEPTH = 2;

export interface LocalDocFolder {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly packId?: string;
  readonly packItemId?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

let foldersCache: LocalDocFolder[] = [];

export function normalizeFolderName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toUpperCase().slice(0, 48);
}

export const normalizeFolderKey = normalizeFolderName;

function sortFoldersByName(list: readonly LocalDocFolder[]): LocalDocFolder[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
}

function sanitizeStoredFolders(rawList: readonly LocalDocFolder[]): LocalDocFolder[] {
  const preliminary: LocalDocFolder[] = [];
  const now = Date.now();
  for (const item of rawList) {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    const name = normalizeFolderName(typeof item?.name === "string" ? item.name : "");
    if (!id || !name) continue;
    const rawParent = typeof item.parentId === "string" && item.parentId.trim() ? item.parentId.trim() : null;
    const packId = sanitizeOptionalPackId(item.packId);
    const packItemId = sanitizeOptionalPackItemId(item.packItemId);
    preliminary.push({
      id,
      name,
      parentId: rawParent === id ? null : rawParent,
      ...(packId ? { packId } : {}),
      ...(packItemId ? { packItemId } : {}),
      createdAt: typeof item.createdAt === "number" ? item.createdAt : now,
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : now
    });
  }

  const byId = new Map<string, LocalDocFolder>(preliminary.map((f) => [f.id, f]));
  return sortFoldersByName(
    preliminary.map((folder) => {
      const parent = folder.parentId ? byId.get(folder.parentId) : undefined;
      if (!parent) return { ...folder, parentId: null };
      if (parent.parentId !== null) {
        const root = byId.get(parent.parentId);
        return { ...folder, parentId: root && root.parentId === null ? root.id : null };
      }
      return folder;
    })
  );
}

export async function initFoldersCache(): Promise<readonly LocalDocFolder[]> {
  const stored = await idbGetAll<LocalDocFolder>(IDB_STORES.DOC_FOLDERS);
  foldersCache = sanitizeStoredFolders(stored);
  return foldersCache;
}

const CARD_MD_OR_HTTPS_RE =
  /\[([^\]\r\n]{1,160})\]\((https:\/\/[^)\s\r\n]+)\)|(https:\/\/[^\s<>"\r\n]+)/gi;

function normalizeHttpsUrlTargetCasing(rawHttpsUrl: string): string {
  const m = /^(https:\/\/)([^/?#]+)([\s\S]*)$/i.exec(rawHttpsUrl);
  if (!m) return rawHttpsUrl;
  return `https://${(m[2] ?? "").toLowerCase()}${m[3] ?? ""}`;
}

/**
 * Uppercases Quick Ref Card prose and `[LABEL]` text while preserving exact
 * path/query/hash casing inside `https://...` bookmark URLs.
 */
export function normalizeQuickRefCardBody(
  rawBody: string,
  maxChars = 4_000
): string {
  const s = rawBody.replace(/\r\n/g, "\n").trim();
  if (!s) return "";
  let out = "";
  let i = 0;
  for (const m of s.matchAll(CARD_MD_OR_HTTPS_RE)) {
    const idx = m.index ?? 0;
    out += s.slice(i, idx).toUpperCase();
    out +=
      m[1] !== undefined && m[2] !== undefined
        ? `[${m[1].toUpperCase()}](${normalizeHttpsUrlTargetCasing(m[2])})`
        : normalizeHttpsUrlTargetCasing(m[3] ?? m[0]);
    i = idx + m[0].length;
  }
  return (out + s.slice(i).toUpperCase()).slice(0, maxChars);
}

export function getAllDocFolders(): readonly LocalDocFolder[] {
  return sortFoldersByName(foldersCache);
}

export function getDocFolderById(
  folderId: string | null | undefined
): LocalDocFolder | undefined {
  if (!folderId) return undefined;
  return foldersCache.find((f) => f.id === folderId);
}

export function getChildDocFolders(parentId: string | null): LocalDocFolder[] {
  return sortFoldersByName(foldersCache.filter((f) => f.parentId === parentId));
}

export function hasChildSubfolders(folderId: string): boolean {
  return foldersCache.some((f) => f.parentId === folderId);
}

/**
 * Returns 0 for ROOT (`null`), 1 for top-level FOLDER, and 2 for SUBFOLDER.
 */
export function getFolderDepth(folderId: string | null | undefined): number {
  return getFolderBreadcrumb(folderId ?? null).length;
}

export function canCreateSubfolder(parentId: string | null): boolean {
  if (parentId === null) return true;
  const parent = getDocFolderById(parentId);
  if (!parent || hasCompanyPackOwnership(parent)) return false;
  return getFolderDepth(parent.id) < MAX_FOLDER_DEPTH;
}

export function findSiblingFolderByName(
  parentId: string | null,
  nameRaw: string,
  excludeFolderIds: ReadonlySet<string> = new Set()
): LocalDocFolder | undefined {
  const targetKey = normalizeFolderKey(nameRaw);
  if (!targetKey) return undefined;
  return foldersCache.find(
    (f) =>
      !hasCompanyPackOwnership(f) &&
      f.parentId === parentId &&
      !excludeFolderIds.has(f.id) &&
      normalizeFolderKey(f.name) === targetKey
  );
}

const MAX_DEPTH_MSG = "MAXIMUM 2 FOLDER LEVELS (ROOT -> FOLDER -> SUBFOLDER)";
const DUP_FOLDER_MSG = "A FOLDER WITH THAT NAME ALREADY EXISTS HERE";

export function canMoveFolderToParent(
  folderId: string,
  targetParentId: string | null
): { readonly ok: boolean; readonly error?: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  const folder = getDocFolderById(folderId);
  if (!folder) return fail("FOLDER NOT FOUND");
  if (hasCompanyPackOwnership(folder)) return fail("COMPANY PACK FOLDER IS READ-ONLY");
  if (folder.parentId === targetParentId) return { ok: true };
  if (targetParentId !== null) {
    if (targetParentId === folder.id) return fail("CANNOT MOVE A FOLDER INTO ITSELF");
    const target = getDocFolderById(targetParentId);
    if (!target) return fail("FOLDER NOT FOUND");
    if (hasCompanyPackOwnership(target)) return fail("COMPANY PACK FOLDER IS READ-ONLY");
    if (getFolderDepth(target.id) >= MAX_FOLDER_DEPTH) return fail(MAX_DEPTH_MSG);
    if (hasChildSubfolders(folder.id)) return fail("CANNOT MOVE A FOLDER WITH SUBFOLDERS INTO ANOTHER FOLDER");
  }
  return findSiblingFolderByName(targetParentId, folder.name, new Set([folder.id]))
    ? fail(DUP_FOLDER_MSG)
    : { ok: true };
}

export function getFolderBreadcrumb(folderId: string | null): LocalDocFolder[] {
  const trail: LocalDocFolder[] = [];
  const visited = new Set<string>();
  let cursor = getDocFolderById(folderId);
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    trail.unshift(cursor);
    cursor = getDocFolderById(cursor.parentId);
  }
  return trail;
}

export function formatFolderPathLabel(
  folderId: string | null | undefined,
  separator = " › "
): string {
  return getFolderBreadcrumb(folderId ?? null).map((f) => f.name).join(separator);
}

export async function createDocFolder(input: {
  readonly name: string;
  readonly parentId?: string | null;
}): Promise<LocalDocFolder> {
  const name = normalizeFolderName(input.name);
  if (!name) throw new Error("FOLDER NAME IS REQUIRED");
  const parentId = input.parentId ?? null;
  if (parentId !== null) {
    const parent = getDocFolderById(parentId);
    if (!parent) throw new Error("FOLDER NOT FOUND");
    assertNotCompanyPackOwned(parent, "FOLDER");
    if (getFolderDepth(parent.id) >= MAX_FOLDER_DEPTH) throw new Error(MAX_DEPTH_MSG);
  }
  if (findSiblingFolderByName(parentId, name)) throw new Error(DUP_FOLDER_MSG);
  const now = Date.now();
  return replaceCachedFolder({ id: makeId("fld"), name, parentId, createdAt: now, updatedAt: now });
}

async function replaceCachedFolder(
  updated: LocalDocFolder,
  emit = true
): Promise<LocalDocFolder> {
  foldersCache = sortFoldersByName([
    ...foldersCache.filter((f) => f.id !== updated.id),
    updated
  ]);
  await idbPut(IDB_STORES.DOC_FOLDERS, updated);
  if (emit) emitAppEvent("library_changed", { scope: "docs" });
  return updated;
}

export async function renameDocFolder(
  folderId: string,
  nextNameRaw: string
): Promise<LocalDocFolder> {
  const existing = getDocFolderById(folderId);
  if (!existing) throw new Error("FOLDER NOT FOUND");
  assertNotCompanyPackOwned(existing, "FOLDER");
  const name = normalizeFolderName(nextNameRaw);
  if (!name) throw new Error("FOLDER NAME IS REQUIRED");
  if (findSiblingFolderByName(existing.parentId, name, new Set([existing.id]))) {
    throw new Error(DUP_FOLDER_MSG);
  }
  return replaceCachedFolder({ ...existing, name, updatedAt: Date.now() });
}

export async function moveDocFolder(
  folderId: string,
  targetParentId: string | null
): Promise<LocalDocFolder> {
  const existing = getDocFolderById(folderId);
  if (!existing) throw new Error("FOLDER NOT FOUND");
  assertNotCompanyPackOwned(existing, "FOLDER");
  const check = canMoveFolderToParent(folderId, targetParentId);
  if (!check.ok) throw new Error(check.error ?? "CANNOT MOVE FOLDER");
  if (existing.parentId === targetParentId) return existing;
  return replaceCachedFolder({
    ...existing,
    parentId: targetParentId,
    updatedAt: Date.now()
  });
}

export async function reparentFolderRecordRaw(
  folderId: string,
  nextParentId: string | null
): Promise<void> {
  const existing = getDocFolderById(folderId);
  if (!existing) return;
  await replaceCachedFolder(
    { ...existing, parentId: nextParentId, updatedAt: Date.now() },
    false
  );
}

export async function removeFolderRecordRaw(folderId: string): Promise<void> {
  foldersCache = foldersCache.filter((f) => f.id !== folderId);
  await idbDelete(IDB_STORES.DOC_FOLDERS, folderId);
}

/**
 * Merges an imported `.zip` manifest `folders[]` tree into local storage in two
 * passes (depth-1 roots, then depth-2 subfolders), matching folders by
 * case-insensitive trimmed name under the same `parentId` so repeated `.zip`
 * imports never create duplicate folders. Returns `importedFolderId -> localFolderId`.
 */
export function planImportedFoldersMerge(
  existingFolders: readonly LocalDocFolder[],
  importedRaw: readonly Partial<LocalDocFolder>[] | undefined,
  nowMs = Date.now()
): {
  readonly remap: ReadonlyMap<string, string>;
  readonly newlyCreated: readonly LocalDocFolder[];
  readonly nextFolders: readonly LocalDocFolder[];
} {
  const remap = new Map<string, string>();
  if (!Array.isArray(importedRaw) || importedRaw.length === 0) {
    return { remap, newlyCreated: [], nextFolders: sortFoldersByName(existingFolders) };
  }

  interface CleanedImpFolder {
    readonly id: string;
    readonly name: string;
    readonly rawParentId: string | null;
    readonly packId?: string;
    readonly packItemId?: string;
  }

  const cleaned: CleanedImpFolder[] = [];
  for (const item of importedRaw) {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    const name = normalizeFolderName(typeof item?.name === "string" ? item.name : "");
    if (!id || !name) continue;
    const rp = typeof item.parentId === "string" ? item.parentId.trim() : "";
    const packId = sanitizeOptionalPackId(item.packId);
    const packItemId = sanitizeOptionalPackItemId(item.packItemId);
    cleaned.push({
      id,
      name,
      rawParentId: rp && rp !== id ? rp : null,
      ...(packId ? { packId } : {}),
      ...(packItemId ? { packItemId } : {})
    });
  }

  const byImpId = new Map<string, CleanedImpFolder>(cleaned.map((f) => [f.id, f]));
  const effParentOf = (f: CleanedImpFolder): string | null => {
    let cur = f.rawParentId ? byImpId.get(f.rawParentId) : undefined;
    if (!cur) return null;
    const seen = new Set<string>([f.id]);
    while (cur.rawParentId && !seen.has(cur.id)) {
      seen.add(cur.id);
      const next = byImpId.get(cur.rawParentId);
      if (!next) break;
      cur = next;
    }
    return cur.id !== f.id ? cur.id : null;
  };

  const working: LocalDocFolder[] = [...existingFolders];
  const newlyCreated: LocalDocFolder[] = [];
  const upsertImp = (imp: CleanedImpFolder, localParentId: string | null): void => {
    const existing = working.find(
      (f) =>
        f.parentId === localParentId &&
        (f.packId ?? "") === (imp.packId ?? "") &&
        normalizeFolderKey(f.name) === normalizeFolderKey(imp.name)
    );
    if (existing) {
      remap.set(imp.id, existing.id);
      return;
    }
    const created: LocalDocFolder = {
      id: makeId("fld"),
      name: imp.name,
      parentId: localParentId,
      ...(imp.packId ? { packId: imp.packId } : {}),
      ...(imp.packItemId ? { packItemId: imp.packItemId } : {}),
      createdAt: nowMs,
      updatedAt: nowMs
    };
    working.push(created);
    newlyCreated.push(created);
    remap.set(imp.id, created.id);
  };

  const resolved = cleaned.map((f) => ({ f, parent: effParentOf(f) }));
  for (const { f, parent } of resolved) if (parent === null) upsertImp(f, null);
  for (const { f, parent } of resolved) if (parent !== null) upsertImp(f, remap.get(parent) ?? null);

  return { remap, newlyCreated, nextFolders: sortFoldersByName(working) };
}
