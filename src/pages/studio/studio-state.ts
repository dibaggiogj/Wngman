import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import type { StudioComparablePackSnapshot } from "@pages/studio/studio-changelog";
import { releaseStudioSnapshotBinaries } from "@pages/studio/studio-diff-snapshot";
import {
  formatStudioSourceModeLabel,
  type StudioAuditRejectionRecord,
  type StudioAuditZipSlot,
  type StudioDirectorySubTab,
  type StudioFleetSubTab,
  type StudioPipelineStage,
  type StudioPublishLoadedRecord,
  type StudioRoleId,
  type StudioSelectionSnapshot,
  type StudioTabId,
  type StudioThemeMode,
  type StudioVolatileFlyerState,
  type StudioVolatileStateSnapshot,
  type StudioWorkspacePack
} from "@pages/studio/studio-state-types";

export * from "@pages/studio/studio-state-types";

let studioTheme: StudioThemeMode = "dark";
let preStudioDomTheme: string | null = null;
let activeRole: StudioRoleId = "create";
let pipelineStage: StudioPipelineStage = "editing";
let compiledCandidateFileName: string | null = null;
let activeTab: StudioTabId = "documents";
let isDirty = false;
let isSyncingDisk = false;
let compactNoticeDismissed = false;
let activePack: StudioWorkspacePack | null = null;
let initialSessionBaseline: StudioComparablePackSnapshot | null = null;
let lastApprovedBaseline: StudioComparablePackSnapshot | null = null;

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

let volatileFlyerPackUrl = "";
let volatileFlyerCrewQr = "";
let volatileFlyerStationHeader = "";
let volatileReleaseNotesDraft = "";

let auditBaseSlot: StudioAuditZipSlot | null = null;
let auditProposedSlot: StudioAuditZipSlot | null = null;
let auditRejectionRecord: StudioAuditRejectionRecord | null = null;
let publishLoadedRecord: StudioPublishLoadedRecord | null = null;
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

export function syncStudioHeaderModeReadoutDom(): void {
  if (typeof document === "undefined" || !activePack) return;
  const nameEl = document.getElementById("studio-pack-name-readout");
  if (nameEl) nameEl.textContent = activePack.packName || "UNTITLED PACK";
  const readoutEl = document.getElementById("studio-source-mode");
  if (!readoutEl) return;
  const base = formatStudioSourceModeLabel(activePack.sourceMode);
  const suffix = isSyncingDisk ? " • SAVING TO FOLDER..." : isDirty ? " • UNSAVED EDITS" : "";
  readoutEl.textContent = `${base}${suffix}`;
  readoutEl.classList.toggle("is-dirty", isDirty);
}

function normalizeStudioTheme(raw: string | null | undefined): StudioThemeMode {
  if (raw === "light") return "light";
  if (raw === "stealth") return "stealth";
  return "dark";
}

function syncDomThemeAttributesVolatile(theme: string): void {
  if (typeof document === "undefined") return;
  const scheme = theme === "light" ? "only light" : "only dark";
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.style.colorScheme = scheme;
  document.body?.setAttribute("data-theme", theme);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", scheme);
  const metaEl = document.querySelector('meta[name="theme-color"]');
  if (metaEl) {
    metaEl.setAttribute(
      "content",
      theme === "light" ? "#eef2f7" : theme === "stealth" ? "#000000" : "#0b111a"
    );
  }
}

export function enterStudioVolatileTheme(): StudioThemeMode {
  if (typeof document !== "undefined" && preStudioDomTheme === null) {
    preStudioDomTheme = document.documentElement.getAttribute("data-theme") || "dark";
  }
  studioTheme = normalizeStudioTheme(preStudioDomTheme);
  syncDomThemeAttributesVolatile(studioTheme);
  return studioTheme;
}

export function setStudioVolatileTheme(next: StudioThemeMode): void {
  const safe = normalizeStudioTheme(next);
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

function releasePublishRecordBytesVolatile(): void {
  if (publishLoadedRecord?.zipBytes) {
    publishLoadedRecord = { ...publishLoadedRecord, zipBytes: null };
  }
  publishLoadedRecord = null;
}

function isActivePackBaselineSnapshot(
  snap: StudioComparablePackSnapshot | null | undefined
): boolean {
  if (!snap) return false;
  return (
    snap === initialSessionBaseline ||
    snap === lastApprovedBaseline ||
    snap === activePack?.autoBaseline ||
    snap === activePack?.previousBaseline ||
    snap === activePack?.folderSessionBaseline
  );
}

function releaseAuditSlotsVolatile(preserveInitialBase = false): void {
  if (
    auditBaseSlot &&
    (!preserveInitialBase || !isActivePackBaselineSnapshot(auditBaseSlot.snapshot))
  ) {
    releaseStudioSnapshotBinaries(auditBaseSlot.snapshot);
  }
  if (
    auditProposedSlot &&
    (!preserveInitialBase || !isActivePackBaselineSnapshot(auditProposedSlot.snapshot))
  ) {
    releaseStudioSnapshotBinaries(auditProposedSlot.snapshot);
  }
  auditBaseSlot = null;
  auditProposedSlot = null;
  auditRejectionRecord = null;
  auditReviewedFingerprints.clear();
}

function invalidateStudioCompiledPipelineInternal(): void {
  pipelineStage = "editing";
  compiledCandidateFileName = null;
  releasePublishRecordBytesVolatile();
  releaseAuditSlotsVolatile(true);
}

function syncRoleTabDomDisabledState(): void {
  if (typeof document === "undefined") return;
  for (const [id, role] of [
    ["btn-studio-role-audit", "audit"],
    ["btn-studio-role-publish", "publish"]
  ] as const) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (isStudioRoleLocked(role)) {
      el.setAttribute("aria-disabled", "true");
      el.title = getStudioRoleLockReason(role);
    } else {
      el.removeAttribute("aria-disabled");
      el.removeAttribute("title");
    }
  }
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
  volatileFlyerPackUrl = pack?.packDownloadUrl ?? "";
  volatileFlyerCrewQr = "";
  volatileFlyerStationHeader = "";
  volatileReleaseNotesDraft = "";
  if (diskSyncTimer) {
    clearTimeout(diskSyncTimer);
    diskSyncTimer = null;
  }
  isSyncingDisk = false;
}

export function isStudioRoleLocked(role: StudioRoleId): boolean {
  if (role === "create") return false;
  if (!activePack) {
    return role === "publish" && auditRejectionRecord !== null && !publishLoadedRecord;
  }
  return role === "audit" ? pipelineStage === "editing" : pipelineStage !== "approved";
}

export function getStudioRoleLockReason(role: StudioRoleId): string {
  if (role === "audit") return "COMPILE THE CANDIDATE PACK IN PACKAGE BEFORE AUDITING";
  if (role === "publish") return "COMPLETE AUDIT APPROVAL BEFORE PUBLISHING";
  return "";
}

export function setStudioActiveRole(nextRole: StudioRoleId): boolean {
  if (isStudioRoleLocked(nextRole)) return false;
  if (activeRole === nextRole) return true;
  activeRole = nextRole;
  notifyStudioStateChanged();
  return true;
}

export function getStudioState(): StudioVolatileStateSnapshot {
  return {
    theme: studioTheme,
    activeRole,
    pipelineStage,
    compiledCandidateFileName,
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
      active: activeRole === "audit",
      baseSlot: auditBaseSlot,
      proposedSlot: auditProposedSlot,
      rejection: auditRejectionRecord,
      approvedFileName:
        publishLoadedRecord?.gateStatus === "approved" ? publishLoadedRecord.fileName : null
    },
    publishRecord: publishLoadedRecord
  };
}

export function getStudioVolatileFlyerState(): StudioVolatileFlyerState {
  return {
    packUrlDraft: volatileFlyerPackUrl,
    crewQrPayload: volatileFlyerCrewQr,
    stationHeader: volatileFlyerStationHeader
  };
}

export function setStudioVolatileFlyerPackUrl(raw: string): void {
  volatileFlyerPackUrl = raw.trim();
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
  if (volatileReleaseNotesDraft === raw) return;
  volatileReleaseNotesDraft = raw;
  if (activePack && pipelineStage !== "editing") {
    invalidateStudioCompiledPipelineInternal();
    syncRoleTabDomDisabledState();
  }
}

export function getEffectiveStudioReviewBaseline(
  pack: StudioWorkspacePack
): StudioComparablePackSnapshot | null {
  if (lastApprovedBaseline) {
    return lastApprovedBaseline.version === pack.version
      ? (pack.previousBaseline ?? initialSessionBaseline ?? null)
      : lastApprovedBaseline;
  }
  if (pack.autoBaseline) {
    return pack.autoBaseline.version === pack.version &&
      pack.previousBaseline !== undefined
      ? (pack.previousBaseline ?? initialSessionBaseline ?? pack.folderSessionBaseline ?? null)
      : pack.autoBaseline;
  }
  return initialSessionBaseline ?? pack.folderSessionBaseline ?? null;
}

export function isStudioReviewItemReviewed(itemId: string, reviewFingerprint: string): boolean {
  return auditReviewedFingerprints.get(itemId) === reviewFingerprint;
}

export function toggleStudioReviewItemReviewed(itemId: string, reviewFingerprint: string): boolean {
  const wasReviewed = auditReviewedFingerprints.get(itemId) === reviewFingerprint;
  if (wasReviewed) auditReviewedFingerprints.delete(itemId);
  else auditReviewedFingerprints.set(itemId, reviewFingerprint);
  notifyStudioStateChanged();
  return !wasReviewed;
}

export function countStudioReviewedDiffItems(
  items: readonly { readonly id: string; readonly reviewFingerprint: string }[]
): number {
  return items.reduce(
    (n, it) => (auditReviewedFingerprints.get(it.id) === it.reviewFingerprint ? n + 1 : n),
    0
  );
}

export function recordStudioCompiledCandidate(params: {
  readonly fileName: string;
  readonly zipBytes: Uint8Array;
  readonly proposedSnapshot: StudioComparablePackSnapshot;
  readonly baselineSnapshot: StudioComparablePackSnapshot | null;
}): void {
  releaseAuditSlotsVolatile(true);
  compiledCandidateFileName = params.fileName;
  releasePublishRecordBytesVolatile();
  auditRejectionRecord = null;
  auditBaseSlot = params.baselineSnapshot
    ? {
        fileName: `BASELINE V${params.baselineSnapshot.version.toUpperCase()}`,
        snapshot: params.baselineSnapshot,
        archiveBytes: params.baselineSnapshot.binaryHolder.archiveBytes
      }
    : null;
  auditProposedSlot = {
    fileName: params.fileName,
    snapshot: params.proposedSnapshot,
    archiveBytes: params.zipBytes,
    isCompiledCandidate: true
  };
  pipelineStage = "compiled";
  notifyStudioStateChanged();
}

export function recordStudioAuditRejection(rejection: StudioAuditRejectionRecord): void {
  auditRejectionRecord = rejection;
  releasePublishRecordBytesVolatile();
  if (activePack) pipelineStage = "compiled";
  notifyStudioStateChanged();
}

export function recordStudioAuditApprovalPass(
  approvedRecord: StudioPublishLoadedRecord,
  approvedBaselineSnap?: StudioComparablePackSnapshot | null
): void {
  auditRejectionRecord = null;
  releasePublishRecordBytesVolatile();
  publishLoadedRecord = approvedRecord;
  if (approvedRecord.packDownloadUrl && !volatileFlyerPackUrl) {
    volatileFlyerPackUrl = approvedRecord.packDownloadUrl;
  }
  if (approvedBaselineSnap) lastApprovedBaseline = approvedBaselineSnap;
  if (activePack) pipelineStage = "approved";
  notifyStudioStateChanged();
}

export function setStudioPublishLoadedRecord(next: StudioPublishLoadedRecord | null): void {
  releasePublishRecordBytesVolatile();
  publishLoadedRecord = next;
  if (next?.gateStatus === "approved") volatileFlyerPackUrl = next.packDownloadUrl;
  notifyStudioStateChanged();
}

export function enterStudioStandaloneAuditMode(): void {
  releaseAuditSlotsVolatile();
  activeRole = "audit";
  notifyStudioStateChanged();
}

export function setStudioAuditZipSlot(
  which: "base" | "proposed",
  next: StudioAuditZipSlot | null
): void {
  const cur = which === "base" ? auditBaseSlot : auditProposedSlot;
  if (
    cur &&
    cur.snapshot !== next?.snapshot &&
    !isActivePackBaselineSnapshot(cur.snapshot)
  ) {
    releaseStudioSnapshotBinaries(cur.snapshot);
  }
  if (which === "base") auditBaseSlot = next;
  else auditProposedSlot = next;
  auditRejectionRecord = null;
  if (which === "proposed" && activePack && pipelineStage === "approved") {
    pipelineStage = "compiled";
    releasePublishRecordBytesVolatile();
  }
  auditReviewedFingerprints.clear();
  notifyStudioStateChanged();
}

export function swapStudioAuditZipSlots(): void {
  [auditBaseSlot, auditProposedSlot] = [auditProposedSlot, auditBaseSlot];
  auditRejectionRecord = null;
  auditReviewedFingerprints.clear();
  notifyStudioStateChanged();
}

export function exitStudioStandaloneAuditMode(): void {
  releaseAuditSlotsVolatile(true);
  if (activeRole !== "audit") return;
  activeRole = "create";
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
  if (pack.sourceMode !== "folder_rw" || !pack.dirHandle || !diskSyncHandler) return;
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
        if (activePack === pack && diskSyncRevision === rev) isDirty = false;
      })
      .catch((err: unknown) => {
        if (activePack === pack) {
          isDirty = true;
          diskSyncErrorHandler?.(err instanceof Error ? err.message : "FOLDER SYNC FAILED");
        }
      })
      .finally(() => {
        if (activePack === pack && diskSyncRevision === rev) isSyncingDisk = false;
        syncStudioHeaderModeReadoutDom();
      });
  }, 160);
}

export async function flushStudioReadWriteSyncNow(): Promise<void> {
  if (!activePack || activePack.sourceMode !== "folder_rw" || !activePack.dirHandle) return;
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
    if (activePack === pack && diskSyncRevision === rev) isDirty = false;
  } finally {
    isSyncingDisk = false;
    syncStudioHeaderModeReadoutDom();
  }
}

export function commitStudioPackMutation(options?: { readonly silentRender?: boolean }): void {
  if (!activePack) return;
  isDirty = true;
  if (pipelineStage !== "editing") invalidateStudioCompiledPipelineInternal();
  scheduleReadWriteFolderSync(activePack);
  if (options?.silentRender) {
    syncStudioHeaderModeReadoutDom();
    syncRoleTabDomDisabledState();
    return;
  }
  notifyStudioStateChanged();
}

export function openStudioPackInMemory(
  pack: StudioWorkspacePack,
  initialTab: StudioTabId = "documents"
): void {
  releaseAuditSlotsVolatile();
  releasePublishRecordBytesVolatile();
  activePack = pack;
  activeRole = "create";
  pipelineStage = "editing";
  compiledCandidateFileName = null;
  initialSessionBaseline = pack.autoBaseline ?? pack.folderSessionBaseline ?? null;
  lastApprovedBaseline = null;
  activeTab = initialTab;
  isDirty = false;
  resetVolatileSelectionsAndFlyer(pack);
  notifyStudioStateChanged();
}

export function setStudioActiveTab(tab: StudioTabId): void {
  if (activeTab === tab && activeRole === "create") return;
  activeRole = "create";
  activeTab = tab;
  notifyStudioStateChanged();
}

export function updateStudioPackName(nextNameRaw: string): void {
  if (!activePack) return;
  const cleaned = sanitizeUpperTitleField(nextNameRaw, 80);
  if (cleaned === activePack.packName) return;
  activePack.packName = cleaned;
  isDirty = true;
  invalidateStudioCompiledPipelineInternal();
  scheduleReadWriteFolderSync(activePack);
  notifyStudioStateChanged();
}

export function markStudioDirty(dirty = true): void {
  if (dirty && activePack) invalidateStudioCompiledPipelineInternal();
  if (isDirty === dirty) {
    syncRoleTabDomDisabledState();
    return;
  }
  isDirty = dirty;
  notifyStudioStateChanged();
}

export function dismissStudioCompactNotice(): void {
  if (compactNoticeDismissed) return;
  compactNoticeDismissed = true;
  notifyStudioStateChanged();
}

function clearVolatilePackAndBuffers(): void {
  releaseStudioSnapshotBinaries(activePack?.autoBaseline);
  releaseStudioSnapshotBinaries(activePack?.folderSessionBaseline);
  releaseStudioSnapshotBinaries(activePack?.previousBaseline);
  releaseStudioSnapshotBinaries(initialSessionBaseline);
  releaseStudioSnapshotBinaries(lastApprovedBaseline);
  releaseAuditSlotsVolatile();
  releasePublishRecordBytesVolatile();
  initialSessionBaseline = null;
  lastApprovedBaseline = null;
  compiledCandidateFileName = null;
  pipelineStage = "editing";
  activeRole = "create";
  activePack = null;
  activeTab = "documents";
  isDirty = false;
  resetVolatileSelectionsAndFlyer(null);
}

export function clearActiveStudioPackSource(): void {
  clearVolatilePackAndBuffers();
  notifyStudioStateChanged();
}

export function resetStudioVolatileState(): void {
  clearVolatilePackAndBuffers();
  compactNoticeDismissed = false;
  studioTheme = "dark";
  diskSyncHandler = null;
  diskSyncErrorHandler = null;
  restorePreStudioDomTheme();
  stateListeners.clear();
}
