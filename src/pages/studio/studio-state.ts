import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import type {
  PackChangelogReleaseEntry,
  StudioComparablePackSnapshot
} from "@pages/studio/studio-changelog";
import { releaseStudioSnapshotBinaries } from "@pages/studio/studio-diff-snapshot";
import {
  DEFAULT_STUDIO_CATEGORIES,
  type ValidatedFleetRosterEntry,
  type ValidatedPackCompanyProfile,
  type ValidatedPackEtopsConfig,
  type ValidatedPackLinkEntry,
  type ValidatedPackLotoConfig,
  type ValidatedPackPhoneEntry,
  type ValidatedPackTaskEntry
} from "@pages/studio/studio-schemas";
import type { EtopsScopeValue } from "@shared/lib/etops-rules";

export type StudioThemeMode = "dark" | "light";
export type StudioSourceMode = "folder_rw" | "folder_ro" | "zip_memory";
export type StudioTabId =
  | "company_profile"
  | "fleet"
  | "documents"
  | "tasks"
  | "loto"
  | "phone_links"
  | "review"
  | "publish";
export type StudioDirectorySubTab = "phone" | "links" | "config";
export type StudioFleetSubTab = "roster" | "etops";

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
  removeEntry?(
    name: string,
    options?: { readonly recursive?: boolean }
  ): Promise<void>;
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
  readonly etopsScope?: EtopsScopeValue;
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
  readDirHandle?: FileSystemDirectoryHandleLike | null;
  archiveFileBlob?: Blob | File | null;
  knownArchiveCount?: number;
  packId: string;
  packName: string;
  version: string;
  categories: string[];
  stations: string[];
  packDownloadUrl?: string;
  companyProfile: ValidatedPackCompanyProfile;
  etopsConfig: ValidatedPackEtopsConfig;
  fleetRoster: ValidatedFleetRosterEntry[];
  folders: StudioFolderItem[];
  documents: StudioDocumentItem[];
  tasks: ValidatedPackTaskEntry[];
  lotoConfig: ValidatedPackLotoConfig;
  phoneBook: ValidatedPackPhoneEntry[];
  links: ValidatedPackLinkEntry[];
  changelogEntries?: PackChangelogReleaseEntry[];
  autoBaseline?: StudioComparablePackSnapshot | null;
  folderSessionBaseline?: StudioComparablePackSnapshot | null;
  previousBaseline?: StudioComparablePackSnapshot | null;
}

export interface StudioCompareBaselineOverride {
  readonly fileName: string;
  readonly snapshot: StudioComparablePackSnapshot;
}

export interface StudioAuditZipSlot {
  readonly fileName: string;
  readonly snapshot: StudioComparablePackSnapshot;
}

export interface StudioStandaloneAuditState {
  readonly active: boolean;
  readonly baseSlot: StudioAuditZipSlot | null;
  readonly proposedSlot: StudioAuditZipSlot | null;
}

export interface StudioSelectionSnapshot {
  readonly selectedFolderId: string | null;
  readonly selectedDocId: string | null;
  readonly selectedTaskId: string | null;
  readonly directorySubTab: StudioDirectorySubTab;
  readonly directoryStationFilter: string;
  readonly directoryCategoryFilter: string;
  readonly fleetSubTab: StudioFleetSubTab;
  readonly fleetRosterSearch: string;
  readonly fleetRosterFleetFilter: string;
  readonly fleetRosterEtopsOnly: boolean;
}

export interface StudioVolatileFlyerState {
  readonly crewQrPayload: string;
  readonly stationHeader: string;
}

export interface StudioVolatileStateSnapshot {
  readonly theme: StudioThemeMode;
  readonly activeTab: StudioTabId;
  readonly isDirty: boolean;
  readonly isSyncingDisk: boolean;
  readonly compactNoticeDismissed: boolean;
  readonly pack: StudioWorkspacePack | null;
  readonly selection: StudioSelectionSnapshot;
  readonly audit: StudioStandaloneAuditState;
}

let studioTheme: StudioThemeMode = "dark";
let preStudioDomTheme: string | null = null;
let activeTab: StudioTabId = "documents";
let isDirty = false;
let isSyncingDisk = false;
let compactNoticeDismissed = false;
let activePack: StudioWorkspacePack | null = null;

let selectedFolderId: string | null = null;
let selectedDocId: string | null = null;
let selectedTaskId: string | null = null;
let directorySubTab: StudioDirectorySubTab = "phone";
let directoryStationFilter = "ALL";
let directoryCategoryFilter = "ALL";
let fleetSubTab: StudioFleetSubTab = "roster";
let fleetRosterSearch = "";
let fleetRosterFleetFilter = "ALL";
let fleetRosterEtopsOnly = false;

// Volatile-RAM-only Step 2 Crew Access QR, flyer header, release notes, compare override & QA review state
let volatileFlyerCrewQr = "";
let volatileFlyerStationHeader = "";
let volatileReleaseNotesDraft = "";
let volatileCompareOverride: StudioCompareBaselineOverride | null = null;
const authoringReviewedFingerprints = new Map<string, string>();

let isAuditModeActive = false;
let auditBaseSlot: StudioAuditZipSlot | null = null;
let auditProposedSlot: StudioAuditZipSlot | null = null;
const auditReviewedFingerprints = new Map<string, string>();

let diskSyncHandler: ((pack: StudioWorkspacePack) => Promise<void>) | null = null;
let diskSyncErrorHandler: ((errMsg: string) => void) | null = null;
let diskSyncRevision = 0;
let diskSyncTimer: ReturnType<typeof setTimeout> | null = null;
let diskSyncChain: Promise<void> = Promise.resolve();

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

export function registerStudioDiskSyncHandler(
  handler: ((pack: StudioWorkspacePack) => Promise<void>) | null,
  onError?: ((errMsg: string) => void) | null
): void {
  diskSyncHandler = handler;
  diskSyncErrorHandler = onError ?? null;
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

export function syncStudioHeaderModeReadoutDom(): void {
  if (typeof document === "undefined" || !activePack) return;
  const nameEl = document.getElementById("studio-pack-name-readout");
  if (nameEl) {
    nameEl.textContent = activePack.packName || "UNTITLED PACK";
  }
  const readoutEl = document.getElementById("studio-source-mode");
  if (!readoutEl) return;
  const base = formatStudioSourceModeLabel(activePack.sourceMode);
  const suffix = isSyncingDisk
    ? " • SAVING TO FOLDER..."
    : isDirty
      ? " • UNSAVED EDITS"
      : "";
  readoutEl.textContent = `${base}${suffix}`;
  readoutEl.classList.toggle("is-dirty", isDirty);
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
      theme === "light" ? "#eef2f7" : theme === "stealth" ? "#000000" : "#0b111a";
    metaEl.setAttribute("content", color);
  }
}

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

export function reassertStudioVolatileDomTheme(): void {
  syncDomThemeAttributesVolatile(studioTheme);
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
    packNameRaw === ""
      ? ""
      : sanitizeUpperTitleField(packNameRaw, 80) || "COMPANY MASTER PACK";
  return {
    sourceMode: "zip_memory",
    dirHandle: null,
    packId: slugifyStudioPackId(packName || "company-pack"),
    packName,
    version: formatTodayStudioVersion(),
    categories: [...DEFAULT_STUDIO_CATEGORIES],
    stations: [],
    companyProfile: { companyFleets: [], carrierFilter: null },
    etopsConfig: { mode: "none", etopsAtaChapters: [] },
    fleetRoster: [],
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
    links: [],
    changelogEntries: [],
    autoBaseline: null
  };
}

function resetVolatileSelectionsAndFlyer(pack: StudioWorkspacePack | null): void {
  selectedFolderId = null;
  selectedDocId = pack?.documents[0]?.packItemId ?? null;
  selectedTaskId = pack?.tasks[0]?.packItemId ?? null;
  directorySubTab = "phone";
  directoryStationFilter = "ALL";
  directoryCategoryFilter = "ALL";
  fleetSubTab = "roster";
  fleetRosterSearch = "";
  fleetRosterFleetFilter = "ALL";
  fleetRosterEtopsOnly = false;
  volatileFlyerCrewQr = "";
  volatileFlyerStationHeader = "";
  volatileReleaseNotesDraft = "";
  releaseStudioSnapshotBinaries(volatileCompareOverride?.snapshot);
  volatileCompareOverride = null;
  authoringReviewedFingerprints.clear();
  if (diskSyncTimer) {
    clearTimeout(diskSyncTimer);
    diskSyncTimer = null;
  }
  isSyncingDisk = false;
}

export function getStudioState(): StudioVolatileStateSnapshot {
  return {
    theme: studioTheme,
    activeTab,
    isDirty,
    isSyncingDisk,
    compactNoticeDismissed,
    pack: activePack,
    selection: {
      selectedFolderId,
      selectedDocId,
      selectedTaskId,
      directorySubTab,
      directoryStationFilter,
      directoryCategoryFilter,
      fleetSubTab,
      fleetRosterSearch,
      fleetRosterFleetFilter,
      fleetRosterEtopsOnly
    },
    audit: {
      active: isAuditModeActive,
      baseSlot: auditBaseSlot,
      proposedSlot: auditProposedSlot
    }
  };
}

export function getStudioVolatileFlyerState(): StudioVolatileFlyerState {
  return {
    crewQrPayload: volatileFlyerCrewQr,
    stationHeader: volatileFlyerStationHeader
  };
}

export function setStudioVolatileFlyerCrewQr(raw: string): void {
  volatileFlyerCrewQr = raw.trim();
}

export function setStudioVolatileFlyerStationHeader(raw: string): void {
  volatileFlyerStationHeader = sanitizeUpperTitleField(raw, 64);
}

export function getStudioReleaseNotesDraft(): string {
  return volatileReleaseNotesDraft;
}

export function setStudioReleaseNotesDraft(raw: string): void {
  volatileReleaseNotesDraft = raw;
}

export function getStudioCompareOverride(): StudioCompareBaselineOverride | null {
  return volatileCompareOverride;
}

export function setStudioCompareOverride(next: StudioCompareBaselineOverride | null): void {
  if (volatileCompareOverride && volatileCompareOverride.snapshot !== next?.snapshot) {
    releaseStudioSnapshotBinaries(volatileCompareOverride.snapshot);
  }
  volatileCompareOverride = next;
  authoringReviewedFingerprints.clear();
  notifyStudioStateChanged();
}

export function getEffectiveStudioReviewBaseline(
  pack: StudioWorkspacePack
): StudioComparablePackSnapshot | null {
  return volatileCompareOverride
    ? volatileCompareOverride.snapshot
    : (pack.autoBaseline ?? pack.folderSessionBaseline ?? null);
}

export function clearStudioAuthoringReviewedState(): void {
  authoringReviewedFingerprints.clear();
}

export function isStudioReviewItemReviewed(
  itemId: string,
  reviewFingerprint: string,
  forAudit = isAuditModeActive
): boolean {
  const map = forAudit ? auditReviewedFingerprints : authoringReviewedFingerprints;
  return map.get(itemId) === reviewFingerprint;
}

export function toggleStudioReviewItemReviewed(
  itemId: string,
  reviewFingerprint: string,
  forAudit = isAuditModeActive
): boolean {
  const map = forAudit ? auditReviewedFingerprints : authoringReviewedFingerprints;
  const wasReviewed = map.get(itemId) === reviewFingerprint;
  if (wasReviewed) map.delete(itemId);
  else map.set(itemId, reviewFingerprint);
  notifyStudioStateChanged();
  return !wasReviewed;
}

export function countStudioReviewedDiffItems(
  items: readonly { readonly id: string; readonly reviewFingerprint: string }[],
  forAudit = isAuditModeActive
): number {
  const map = forAudit ? auditReviewedFingerprints : authoringReviewedFingerprints;
  return items.reduce((n, it) => (map.get(it.id) === it.reviewFingerprint ? n + 1 : n), 0);
}

function releaseAuditSlotsVolatile(): void {
  releaseStudioSnapshotBinaries(auditBaseSlot?.snapshot);
  releaseStudioSnapshotBinaries(auditProposedSlot?.snapshot);
  auditBaseSlot = null;
  auditProposedSlot = null;
  auditReviewedFingerprints.clear();
}

export function enterStudioStandaloneAuditMode(): void {
  releaseAuditSlotsVolatile();
  isAuditModeActive = true;
  notifyStudioStateChanged();
}

export function setStudioAuditZipSlot(which: "base" | "proposed", next: StudioAuditZipSlot | null): void {
  const cur = which === "base" ? auditBaseSlot : auditProposedSlot;
  if (cur && cur.snapshot !== next?.snapshot) releaseStudioSnapshotBinaries(cur.snapshot);
  if (which === "base") auditBaseSlot = next;
  else auditProposedSlot = next;
  auditReviewedFingerprints.clear();
  notifyStudioStateChanged();
}

export function swapStudioAuditZipSlots(): void {
  [auditBaseSlot, auditProposedSlot] = [auditProposedSlot, auditBaseSlot];
  auditReviewedFingerprints.clear();
  notifyStudioStateChanged();
}

export function exitStudioStandaloneAuditMode(): void {
  releaseAuditSlotsVolatile();
  if (!isAuditModeActive) return;
  isAuditModeActive = false;
  notifyStudioStateChanged();
}

export function updateStudioSelection(
  patch: Partial<StudioSelectionSnapshot>,
  silentRender = false
): void {
  if ("selectedFolderId" in patch) selectedFolderId = patch.selectedFolderId ?? null;
  if ("selectedDocId" in patch) selectedDocId = patch.selectedDocId ?? null;
  if ("selectedTaskId" in patch) selectedTaskId = patch.selectedTaskId ?? null;
  if (patch.directorySubTab) directorySubTab = patch.directorySubTab;
  if (patch.directoryStationFilter !== undefined) directoryStationFilter = patch.directoryStationFilter;
  if (patch.directoryCategoryFilter !== undefined) directoryCategoryFilter = patch.directoryCategoryFilter;
  if (patch.fleetSubTab) fleetSubTab = patch.fleetSubTab;
  if (patch.fleetRosterSearch !== undefined) fleetRosterSearch = patch.fleetRosterSearch;
  if (patch.fleetRosterFleetFilter !== undefined) fleetRosterFleetFilter = patch.fleetRosterFleetFilter;
  if (patch.fleetRosterEtopsOnly !== undefined) fleetRosterEtopsOnly = patch.fleetRosterEtopsOnly;
  if (!silentRender) notifyStudioStateChanged();
}

function scheduleReadWriteFolderSync(pack: StudioWorkspacePack): void {
  if (pack.sourceMode !== "folder_rw" || !pack.dirHandle || !diskSyncHandler) {
    return;
  }
  diskSyncRevision += 1;
  const rev = diskSyncRevision;
  if (diskSyncTimer) clearTimeout(diskSyncTimer);
  diskSyncTimer = setTimeout(() => {
    diskSyncTimer = null;
    if (activePack !== pack || !diskSyncHandler) return;
    isSyncingDisk = true;
    syncStudioHeaderModeReadoutDom();
    const handler = diskSyncHandler;
    diskSyncChain = diskSyncChain
      .then(async () => {
        if (activePack !== pack) return;
        await handler(pack);
        if (activePack === pack && diskSyncRevision === rev) {
          isDirty = false;
        }
      })
      .catch((err: unknown) => {
        if (activePack === pack) {
          isDirty = true;
          diskSyncErrorHandler?.(
            err instanceof Error ? err.message : "FOLDER SYNC FAILED"
          );
        }
      })
      .finally(() => {
        if (activePack === pack && diskSyncRevision === rev) {
          isSyncingDisk = false;
        }
        syncStudioHeaderModeReadoutDom();
      });
  }, 160);
}

export async function flushStudioReadWriteSyncNow(): Promise<void> {
  if (!activePack || activePack.sourceMode !== "folder_rw" || !activePack.dirHandle) {
    return;
  }
  if (diskSyncTimer) {
    clearTimeout(diskSyncTimer);
    diskSyncTimer = null;
  }
  if (!diskSyncHandler) return;
  diskSyncRevision += 1;
  const rev = diskSyncRevision;
  const pack = activePack;
  isSyncingDisk = true;
  syncStudioHeaderModeReadoutDom();
  try {
    await diskSyncChain;
    await diskSyncHandler(pack);
    if (activePack === pack && diskSyncRevision === rev) {
      isDirty = false;
    }
  } finally {
    isSyncingDisk = false;
    syncStudioHeaderModeReadoutDom();
  }
}

export function commitStudioPackMutation(options?: {
  readonly silentRender?: boolean;
}): void {
  if (!activePack) return;
  isDirty = true;
  scheduleReadWriteFolderSync(activePack);
  if (options?.silentRender) {
    syncStudioHeaderModeReadoutDom();
    return;
  }
  notifyStudioStateChanged();
}

export function openStudioPackInMemory(
  pack: StudioWorkspacePack,
  initialTab: StudioTabId = "documents"
): void {
  activePack = pack;
  activeTab = initialTab;
  isDirty = false;
  resetVolatileSelectionsAndFlyer(pack);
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
  if (cleaned === activePack.packName) return;
  activePack.packName = cleaned;
  isDirty = true;
  scheduleReadWriteFolderSync(activePack);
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
  releaseStudioSnapshotBinaries(activePack?.autoBaseline);
  releaseStudioSnapshotBinaries(activePack?.folderSessionBaseline);
  releaseStudioSnapshotBinaries(activePack?.previousBaseline);
  releaseAuditSlotsVolatile();
  isAuditModeActive = false;
  activePack = null;
  activeTab = "documents";
  isDirty = false;
  resetVolatileSelectionsAndFlyer(null);
  notifyStudioStateChanged();
}

export function resetStudioVolatileState(): void {
  releaseStudioSnapshotBinaries(activePack?.autoBaseline);
  releaseStudioSnapshotBinaries(activePack?.previousBaseline);
  releaseAuditSlotsVolatile();
  isAuditModeActive = false;
  activePack = null;
  activeTab = "documents";
  isDirty = false;
  compactNoticeDismissed = false;
  studioTheme = "dark";
  resetVolatileSelectionsAndFlyer(null);
  diskSyncHandler = null;
  diskSyncErrorHandler = null;
  restorePreStudioDomTheme();
  stateListeners.clear();
}
