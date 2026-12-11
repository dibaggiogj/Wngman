import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  DEFAULT_STUDIO_CATEGORIES,
  type ValidatedPackLinkEntry,
  type ValidatedPackLotoConfig,
  type ValidatedPackPhoneEntry,
  type ValidatedPackTaskEntry
} from "@pages/studio/studio-schemas";

export type StudioThemeMode = "dark" | "light";
export type StudioSourceMode = "folder_rw" | "folder_ro" | "zip_memory";
export type StudioTabId =
  | "documents"
  | "tasks"
  | "loto"
  | "phone_links"
  | "publish";

export interface FileSystemWritableLike {
  write(data: Uint8Array | string | Blob): Promise<void>;
  close(): Promise<void>;
}

export interface FileSystemFileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
  createWritable?(): Promise<FileSystemWritableLike>;
}

export interface FileSystemDirectoryHandleLike {
  readonly kind: "directory";
  readonly name: string;
  entries(): AsyncIterableIterator<
    [string, FileSystemFileHandleLike | FileSystemDirectoryHandleLike]
  >;
  getDirectoryHandle(
    name: string,
    options?: { readonly create?: boolean }
  ): Promise<FileSystemDirectoryHandleLike>;
  getFileHandle(
    name: string,
    options?: { readonly create?: boolean }
  ): Promise<FileSystemFileHandleLike>;
}

export interface StudioFolderItem {
  readonly id: string;
  readonly packItemId: string;
  readonly name: string;
  readonly parentId: string | null;
}

export interface StudioDocumentItem {
  readonly packItemId: string;
  readonly kind: "pdf" | "image" | "card";
  readonly title: string;
  readonly ata: string;
  readonly fleets: readonly string[];
  readonly allFleets: boolean;
  readonly folderId: string | null;
  readonly pinned: boolean;
  readonly notes: string;
  readonly cardBody: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly sha256: string;
  readonly binaryBytes: Uint8Array | null;
}

export interface StudioWorkspacePack {
  sourceMode: StudioSourceMode;
  dirHandle: FileSystemDirectoryHandleLike | null;
  packId: string;
  packName: string;
  version: string;
  categories: string[];
  stations: string[];
  packDownloadUrl?: string;
  folders: StudioFolderItem[];
  documents: StudioDocumentItem[];
  tasks: ValidatedPackTaskEntry[];
  lotoConfig: ValidatedPackLotoConfig;
  phoneBook: ValidatedPackPhoneEntry[];
  links: ValidatedPackLinkEntry[];
}

export interface StudioVolatileStateSnapshot {
  readonly theme: StudioThemeMode;
  readonly activeTab: StudioTabId;
  readonly isDirty: boolean;
  readonly compactNoticeDismissed: boolean;
  readonly pack: StudioWorkspacePack | null;
}

let studioTheme: StudioThemeMode = "dark";
let preStudioDomTheme: string | null = null;
let activeTab: StudioTabId = "documents";
let isDirty = false;
let compactNoticeDismissed = false;
let activePack: StudioWorkspacePack | null = null;
const stateListeners = new Set<() => void>();

function notifyStudioStateChanged(): void {
  for (const listener of [...stateListeners]) {
    try {
      listener();
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function onStudioStateChange(fn: () => void): () => void {
  stateListeners.add(fn);
  return () => {
    stateListeners.delete(fn);
  };
}

export function formatTodayStudioVersion(now = new Date()): string {
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  return `${yyyy}.${mm}.${dd}`;
}

export function slugifyStudioPackId(rawName: string): string {
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "company-pack";
}

export function formatStudioSourceModeLabel(mode: StudioSourceMode): string {
  if (mode === "folder_rw") return "FOLDER: READ-WRITE";
  if (mode === "folder_ro") return "FOLDER: READ-ONLY";
  return "ZIP IN MEMORY";
}

function syncDomThemeAttributesVolatile(theme: string): void {
  if (typeof document === "undefined") return;
  const scheme = theme === "light" ? "only light" : "only dark";
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.style.colorScheme = scheme;
  document.body?.setAttribute("data-theme", theme);

  const schemeMeta = document.querySelector('meta[name="color-scheme"]');
  schemeMeta?.setAttribute("content", scheme);

  const metaEl = document.querySelector('meta[name="theme-color"]');
  if (metaEl) {
    const color =
      theme === "light" ? "#eef2f7" : theme === "red" ? "#000000" : "#0b111a";
    metaEl.setAttribute("content", color);
  }
}

/**
 * Captures pre-studio DOM theme and enforces strictly DARK or LIGHT inside `#studio`
 * (clamping Night Flight-Deck RED to DARK) with ZERO localStorage/sessionStorage writes.
 */
export function enterStudioVolatileTheme(): StudioThemeMode {
  if (typeof document !== "undefined" && preStudioDomTheme === null) {
    preStudioDomTheme =
      document.documentElement.getAttribute("data-theme") || "dark";
  }
  const initial: StudioThemeMode =
    preStudioDomTheme === "light" ? "light" : "dark";
  studioTheme = initial;
  syncDomThemeAttributesVolatile(studioTheme);
  return studioTheme;
}

export function setStudioVolatileTheme(next: StudioThemeMode): void {
  const safe: StudioThemeMode = next === "light" ? "light" : "dark";
  if (studioTheme === safe) {
    syncDomThemeAttributesVolatile(safe);
    return;
  }
  studioTheme = safe;
  syncDomThemeAttributesVolatile(safe);
  notifyStudioStateChanged();
}

export function restorePreStudioDomTheme(): void {
  if (preStudioDomTheme !== null) {
    syncDomThemeAttributesVolatile(preStudioDomTheme);
    preStudioDomTheme = null;
  }
}

export function createBlankStudioPack(
  packNameRaw = "COMPANY MASTER PACK"
): StudioWorkspacePack {
  const packName =
    sanitizeUpperTitleField(packNameRaw, 80) || "COMPANY MASTER PACK";
  return {
    sourceMode: "zip_memory",
    dirHandle: null,
    packId: slugifyStudioPackId(packName),
    packName,
    version: formatTodayStudioVersion(),
    categories: [...DEFAULT_STUDIO_CATEGORIES],
    stations: [],
    folders: [],
    documents: [],
    tasks: [],
    lotoConfig: {
      cbFormatMode: "oem",
      customTypes: [],
      customFields: [],
      customDoors: []
    },
    phoneBook: [],
    links: []
  };
}

export function getStudioState(): StudioVolatileStateSnapshot {
  return {
    theme: studioTheme,
    activeTab,
    isDirty,
    compactNoticeDismissed,
    pack: activePack
  };
}

export function openStudioPackInMemory(
  pack: StudioWorkspacePack,
  initialTab: StudioTabId = "documents"
): void {
  activePack = pack;
  activeTab = initialTab;
  isDirty = false;
  notifyStudioStateChanged();
}

export function setStudioActiveTab(tab: StudioTabId): void {
  if (activeTab === tab) return;
  activeTab = tab;
  notifyStudioStateChanged();
}

export function updateStudioPackName(nextNameRaw: string): void {
  if (!activePack) return;
  const cleaned = sanitizeUpperTitleField(nextNameRaw, 80);
  if (!cleaned || cleaned === activePack.packName) return;
  activePack.packName = cleaned;
  isDirty = true;
  notifyStudioStateChanged();
}

export function markStudioDirty(dirty = true): void {
  if (isDirty === dirty) return;
  isDirty = dirty;
  notifyStudioStateChanged();
}

export function dismissStudioCompactNotice(): void {
  if (compactNoticeDismissed) return;
  compactNoticeDismissed = true;
  notifyStudioStateChanged();
}

export function clearActiveStudioPackSource(): void {
  activePack = null;
  activeTab = "documents";
  isDirty = false;
  notifyStudioStateChanged();
}

export function resetStudioVolatileState(): void {
  activePack = null;
  activeTab = "documents";
  isDirty = false;
  compactNoticeDismissed = false;
  studioTheme = "dark";
  restorePreStudioDomTheme();
  stateListeners.clear();
}
