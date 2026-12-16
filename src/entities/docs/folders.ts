import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import {
  makeId,
  sanitizeOptionalPackId,
  sanitizeOptionalPackItemId
} from "@shared/lib/format";
import {
  assertNotCompanyPackOwned,
  CompanyPackLockError,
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
      createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
      updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now()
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
  const normalizedLines = rawBody.replace(/\r\n/g, "\n").trim();
  if (!normalizedLines) return "";

  let out = "";
  let cursor = 0;
  CARD_MD_OR_HTTPS_RE.lastIndex = 0;
  let match = CARD_MD_OR_HTTPS_RE.exec(normalizedLines);

  while (match) {
    if (match.index > cursor) {
      out += normalizedLines.slice(cursor, match.index).toUpperCase();
    }
    if (match[1] !== undefined && match[2] !== undefined) {
      out += `[${match[1].toUpperCase()}](${normalizeHttpsUrlTargetCasing(match[2])})`;
    } else if (match[3] !== undefined) {
      out += normalizeHttpsUrlTargetCasing(match[3]);
    } else {
      out += match[0].toUpperCase();
    }
    cursor = match.index + match[0].length;
    match = CARD_MD_OR_HTTPS_RE.exec(normalizedLines);
  }

  if (cursor < normalizedLines.length) {
    out += normalizedLines.slice(cursor).toUpperCase();
  }
  return out.slice(0, maxChars);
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
    if (!target) return fail("DESTINATION FOLDER NOT FOUND");
    if (hasCompanyPackOwnership(target)) return fail("CANNOT MOVE PERSONAL FOLDERS INTO A COMPANY PACK FOLDER");
    if (getFolderDepth(target.id) >= MAX_FOLDER_DEPTH) return fail("MAXIMUM 2 FOLDER LEVELS (ROOT -> FOLDER -> SUBFOLDER)");
    if (hasChildSubfolders(folder.id)) return fail("CANNOT MOVE A FOLDER WITH SUBFOLDERS INTO ANOTHER FOLDER");
  }
  if (findSiblingFolderByName(targetParentId, folder.name, new Set([folder.id]))) {
    return fail("A FOLDER WITH THAT NAME ALREADY EXISTS IN DESTINATION");
  }
  return { ok: true };
}

export function getFolderBreadcrumb(folderId: string | null): LocalDocFolder[] {
  if (!folderId) return [];
  const trail: LocalDocFolder[] = [];
  const visited = new Set<string>();
  let cursor = getDocFolderById(folderId);
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    trail.unshift(cursor);
    cursor = cursor.parentId ? getDocFolderById(cursor.parentId) : undefined;
  }
  return trail;
}

export function formatFolderPathLabel(
  folderId: string | null | undefined,
  separator = " › "
): string {
  const trail = getFolderBreadcrumb(folderId ?? null);
  if (trail.length === 0) return "";
  return trail.map((f) => f.name).join(separator);
}

export async function createDocFolder(input: {
  readonly name: string;
  readonly parentId?: string | null;
}): Promise<LocalDocFolder> {
  const name = normalizeFolderName(input.name);
  if (!name) {
    throw new Error("FOLDER NAME IS REQUIRED");
  }
  const parentId = input.parentId ?? null;
  if (parentId !== null) {
    const parent = getDocFolderById(parentId);
    if (!parent) {
      throw new Error("PARENT FOLDER NOT FOUND");
    }
    if (hasCompanyPackOwnership(parent)) {
      throw new CompanyPackLockError(
        "CANNOT CREATE FOLDERS INSIDE A COMPANY PACK FOLDER"
      );
    }
    if (getFolderDepth(parent.id) >= MAX_FOLDER_DEPTH) {
      throw new Error("MAXIMUM 2 FOLDER LEVELS (ROOT -> FOLDER -> SUBFOLDER)");
    }
  }

  if (findSiblingFolderByName(parentId, name)) {
    throw new Error("A FOLDER WITH THAT NAME ALREADY EXISTS HERE");
  }

  const now = Date.now();
  const record: LocalDocFolder = {
    id: makeId("fld"),
    name,
    parentId,
    createdAt: now,
    updatedAt: now
  };

  foldersCache = sortFoldersByName([...foldersCache, record]);
  await idbPut(IDB_STORES.DOC_FOLDERS, record);
  emitAppEvent("library_changed", { scope: "docs" });
  return record;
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
    throw new Error("A FOLDER WITH THAT NAME ALREADY EXISTS HERE");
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
    if (!item || typeof item.id !== "string" || !item.id.trim()) continue;
    const name = normalizeFolderName(typeof item.name === "string" ? item.name : "");
    if (!name) continue;
    const rawParentId =
      typeof item.parentId === "string" &&
      item.parentId.trim() &&
      item.parentId.trim() !== item.id.trim()
        ? item.parentId.trim()
        : null;
    const packId = sanitizeOptionalPackId(item.packId);
    const packItemId = sanitizeOptionalPackItemId(item.packItemId);
    cleaned.push({
      id: item.id.trim(),
      name,
      rawParentId,
      ...(packId ? { packId } : {}),
      ...(packItemId ? { packItemId } : {})
    });
  }

  const byImpId = new Map<string, CleanedImpFolder>(cleaned.map((f) => [f.id, f]));

  const resolveEffectiveRootOrParent = (f: CleanedImpFolder): string | null => {
    if (!f.rawParentId) return null;
    const parent = byImpId.get(f.rawParentId);
    if (!parent) return null;
    if (!parent.rawParentId) return parent.id;
    let cursor: CleanedImpFolder | undefined = parent;
    const seen = new Set<string>([f.id]);
    while (cursor && cursor.rawParentId && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      const next = byImpId.get(cursor.rawParentId);
      if (!next) break;
      cursor = next;
    }
    return cursor && cursor.id !== f.id ? cursor.id : null;
  };

  const depth1Imports: CleanedImpFolder[] = [];
  const depth2Imports: { readonly folder: CleanedImpFolder; readonly impParentId: string }[] = [];

  for (const f of cleaned) {
    const effParent = resolveEffectiveRootOrParent(f);
    if (effParent === null) {
      depth1Imports.push(f);
    } else {
      depth2Imports.push({ folder: f, impParentId: effParent });
    }
  }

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

  for (const imp of depth1Imports) upsertImp(imp, null);
  for (const { folder: imp, impParentId } of depth2Imports) {
    upsertImp(imp, remap.get(impParentId) ?? null);
  }

  return {
    remap,
    newlyCreated,
    nextFolders: sortFoldersByName(working)
  };
}
