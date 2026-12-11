import {
  applyCowlDoorCardReset, applyCowlDoorCardTap, applyVerifyAllCowlsDoorsWithMeta,
  cleanMechanicCallsign, computeAircraftSafetyCounts, getResolvedAircraftCowlCards,
  mergeRemoteAircraftSnapshot, normalizeAircraftArea, normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason, sanitizeAircraftTimers, sanitizeCowlDoorMetaMap,
  sortAircraftTimers, toSyncedAircraftSnapshot, validateAndParseTimerInput,
  type AircraftArea, type AircraftBoardStatus, type AircraftLotoItem,
  type AircraftSyncedSnapshot, type AircraftTabRecord, type AircraftTimer
} from "@entities/aircraft/model";
import { planAircraftTabsRestore, type AircraftConflictResolution } from "@entities/aircraft/aircraft-restore";
import {
  clearDurableOutboxForTailTurn, hasDirtyOutboxForTail, loadDurableAircraftOutbox,
  recordDurableOutboxCloseout, recordDurableOutboxDeletedIds, recordDurableOutboxPatch,
  registerOutboxTailByIdResolver
} from "@entities/aircraft/outbox-merge";
import {
  applyRemotePatchToPendingRailRemove, bindRailRemoveStoreAdapter,
  cancelPendingRailRemoveForReopen, clearRemovedAircraftTabForTail, detachAircraftTab,
  getPendingRailRemoveTab, isAircraftTabRemoved, markRemovedAircraftTab,
  resetRemovedAndPendingRailState, stageAircraftRailRemoveWithUndo
} from "@entities/aircraft/rail-remove";
import {
  applyFieldPatchToTab, buildAddedNoteRecord, buildAddedTimerRecord, buildLotoItemRecord,
  buildTaskAppliedTab, buildTaskUndoneTab, buildToggledLotoList, buildToggledNotesList,
  buildVerifiedAllLotoList, collectCustomDoorsForFleet, createInitialAircraftRecord,
  executeAircraftFlightFetch, inspectTaskCowlLayoutCompatibility, isCrewFlightAuthRejectedError,
  mergeFlightResponseOntoTab, normalizeAircraftLaunchTail, purgeAircraftPhotosFolder,
  shouldAcceptRemoteAircraftCloseout, type RemoteCloseoutMatchOptions
} from "@entities/aircraft/store-helpers";
import {
  addAircraftPhoto, bindAircraftMediaStoreAdapter, clearAircraftNotepadAndPhotos,
  deleteAircraftPhoto, readAircraftPhotoBlob, updateAircraftPhotoBlob
} from "@entities/aircraft/store-media";
import {
  bindStagedUndoStoreAdapter, clearAllStagedSuppressionsForTail, commitStagedAircraftTimerDelete,
  filterRemotePatchAgainstStagedSuppressions, restoreStagedAircraftTimer,
  retainStagedItemsInOutboundSnapshot, stageAircraftCowlResetWithUndo,
  stageAircraftLotoDeleteWithUndo, stageAircraftPhotoDeleteWithUndo,
  stageAircraftTimerDelete, stageDeferredAircraftTaskLoad
} from "@entities/aircraft/staged-undo";
import { registerActiveTimerCountProvider, syncAircraftTimerTickLoop } from "@entities/aircraft/timers-attribution";
import { sortChecklistNotes, type ChecklistNoteItem } from "@entities/home-workspace/store";
import { resolveTailMetadata, saveKnownTailPreferences } from "@entities/known-tails/store";
import { recordAircraftShiftRecap } from "@entities/profile/shift-recaps";
import {
  addWorkHistoryEntry, getActorStamp, getHomeStation3, getHomeStationIcao, isCrewUnlocked, updateProfile
} from "@entities/profile/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { normalizeFleetCode, type DoorCardDefinition } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { normalizeStation3 } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbDelete, idbGetAll, idbPut, idbRunReadwriteTransaction } from "@shared/storage/idb";
import { deleteLocalPrefix } from "@shared/storage/opfs";
import { dismissGlobalUndoWithoutCommit, flushPendingGlobalUndo } from "@shared/ui/undo-toast";

export {
  addAircraftPhoto, clearAircraftNotepadAndPhotos, commitStagedAircraftTimerDelete,
  deleteAircraftPhoto, detachAircraftTab, getPendingRailRemoveTab,
  inspectTaskCowlLayoutCompatibility, readAircraftPhotoBlob,
  restoreStagedAircraftTimer, stageAircraftCowlResetWithUndo, stageAircraftLotoDeleteWithUndo,
  stageAircraftPhotoDeleteWithUndo, stageAircraftRailRemoveWithUndo, stageAircraftTimerDelete,
  stageDeferredAircraftTaskLoad, updateAircraftPhotoBlob
};
export type { FlightLookupResponse, RemoteCloseoutMatchOptions } from "@entities/aircraft/store-helpers";
export type {
  AircraftArea, AircraftBoardStatus, AircraftLotoItem, AircraftSyncedSnapshot, AircraftTabRecord, AircraftTimer
} from "@entities/aircraft/model";

export interface AircraftSyncHooks {
  readonly onAircraftAdded?: (snapshot: AircraftSyncedSnapshot) => void | Promise<void>;
  readonly onAircraftMutated?: (snapshot: AircraftSyncedSnapshot) => void;
  readonly onAircraftClosedOut?: (tail: string, stationIcao: string, turnId: string) => void;
  readonly onAircraftDetachedTeardown?: (tail: string, stationIcao: string, aircraftId: string) => void | Promise<void>;
  readonly onAircraftLeftTurn?: (tail: string, stationIcao: string, turnId: string) => void;
}

const ACTIVE_AC_STORAGE_KEY = "wngman_active_ac_id_v2";
let tabsCache: AircraftTabRecord[] = [];
let activeAircraftId: string | null = null;
let syncHooks: AircraftSyncHooks = {};

registerActiveTimerCountProvider(() => tabsCache.reduce((sum, tab) => sum + tab.timers.length, 0));

export function registerAircraftSyncHooks(hooks: AircraftSyncHooks): void {
  syncHooks = { ...syncHooks, ...hooks };
}

function readSavedActiveIdFromLocal(): string | null {
  try { return typeof localStorage !== "undefined" ? localStorage.getItem(ACTIVE_AC_STORAGE_KEY) : null; }
  catch { return null; }
}

function saveActiveIdToLocal(id: string | null): void {
  activeAircraftId = id;
  try {
    if (typeof localStorage !== "undefined") {
      if (id) localStorage.setItem(ACTIVE_AC_STORAGE_KEY, id);
      else localStorage.removeItem(ACTIVE_AC_STORAGE_KEY);
    }
  } catch { /* Ignore Web Storage restrictions */ }
}

async function persistTab(updated: AircraftTabRecord, reason: string, broadcastSync = true): Promise<AircraftTabRecord> {
  if (isAircraftTabRemoved(updated.id)) throw new Error("AIRCRAFT_TAB_CLOSED");
  const crewUnlocked = isCrewUnlocked();
  const toSave: AircraftTabRecord =
    broadcastSync && crewUnlocked && !updated.dirtySync ? { ...updated, dirtySync: true } : updated;
  await idbPut(IDB_STORES.AIRCRAFT_TABS, toSave);
  if (isAircraftTabRemoved(toSave.id)) {
    await idbDelete(IDB_STORES.AIRCRAFT_TABS, toSave.id).catch(() => {});
    throw new Error("AIRCRAFT_TAB_CLOSED");
  }
  const idx = tabsCache.findIndex((t) => t.id === toSave.id);
  tabsCache = idx !== -1 ? tabsCache.map((t, i) => (i === idx ? toSave : t)) : [...tabsCache, toSave];
  syncAircraftTimerTickLoop();
  emitAppEvent("aircraft_changed", { activeAircraftId, reason });
  if (reason !== "remote_patch" && reason !== "init" && reason !== "sync_ack") broadcastTabStoreMutation("aircraft");
  if (broadcastSync) {
    const outbound = retainStagedItemsInOutboundSnapshot(toSave, toSyncedAircraftSnapshot(toSave));
    if (crewUnlocked) recordDurableOutboxPatch(outbound);
    syncHooks.onAircraftMutated?.(outbound);
  }
  return toSave;
}

bindStagedUndoStoreAdapter({ getById: getAircraftById, persistTab });
bindAircraftMediaStoreAdapter({ getById: getAircraftById, persistTab });
registerOutboxTailByIdResolver((id) => getAircraftById(id)?.tail ?? getPendingRailRemoveTab(id)?.tail);
bindRailRemoveStoreAdapter({
  getTabs: () => tabsCache,
  setTabs: (next) => { tabsCache = next; },
  getActiveId: () => activeAircraftId,
  setActiveId: saveActiveIdToLocal,
  onTearDownComms: (tail, sta, acId) => syncHooks.onAircraftDetachedTeardown?.(tail, sta, acId),
  onNotifyLeaveTurn: (tail, sta, turnId) => syncHooks.onAircraftLeftTurn?.(tail, sta, turnId)
});

export async function markAircraftTabSyncedClean(tailRaw: string, turnId: string): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const target = tabsCache.find(
    (t) => t.tail === tail && (!turnId || !t.turnId || t.turnId === turnId)
  );
  if (target?.dirtySync && !hasDirtyOutboxForTail(tail)) {
    await persistTab({ ...target, dirtySync: false }, "sync_ack", false).catch(() => {});
  }
}

export async function initAircraftStore(): Promise<readonly AircraftTabRecord[]> {
  resetRemovedAndPendingRailState();
  await loadDurableAircraftOutbox();
  const stored = await idbGetAll<AircraftTabRecord>(IDB_STORES.AIRCRAFT_TABS);
  tabsCache = stored
    .filter((t) => Boolean(t?.id && t?.tail))
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((t) => {
      const boardStatus = normalizeAircraftBoardStatus(t.boardStatus);
      return {
        ...t,
        area: normalizeAircraftArea(t.area),
        boardStatus,
        statusReason: sanitizeAircraftStatusReason(t.statusReason, boardStatus),
        timers: sanitizeAircraftTimers(t.timers),
        cowlDoorMeta: sanitizeCowlDoorMetaMap(t.cowlDoorMeta),
        lastActionAt: Number(t.lastActionAt) || Number(t.updatedAt) || t.createdAt,
        lookingUp: false
      };
    });
  const savedActive = readSavedActiveIdFromLocal();
  if (savedActive && tabsCache.some((t) => t.id === savedActive)) activeAircraftId = savedActive;
  else saveActiveIdToLocal(tabsCache[0]?.id ?? null);
  syncAircraftTimerTickLoop();
  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "init" });
  return tabsCache;
}

export function getOpenAircraftTabs(): readonly AircraftTabRecord[] {
  return [...tabsCache];
}

export function getActiveAircraftId(): string | null {
  return activeAircraftId;
}

export function getActiveAircraft(): AircraftTabRecord | null {
  return activeAircraftId ? tabsCache.find((t) => t.id === activeAircraftId) ?? null : null;
}

export function getAircraftById(aircraftId: string): AircraftTabRecord | undefined {
  return tabsCache.find((t) => t.id === aircraftId);
}

export function setActiveAircraft(aircraftId: string | null): void {
  if (aircraftId && !tabsCache.some((t) => t.id === aircraftId)) return;
  saveActiveIdToLocal(aircraftId);
  if (aircraftId) {
    const found = tabsCache.find((t) => t.id === aircraftId);
    if (found?.hasUnreadComms) {
      void persistTab({ ...found, hasUnreadComms: false }, "clear_unread", false).catch(() => {});
      return;
    }
  }
  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "focus" });
}

export async function openOrFocusAircraftTab(
  tailRaw: string,
  options: { readonly autoFetchFlight?: boolean } = {}
): Promise<{ readonly ok: boolean; readonly aircraft?: AircraftTabRecord; readonly error?: string }> {
  const normalizedTail = normalizeAircraftLaunchTail(tailRaw);
  if (!normalizedTail) return { ok: false, error: "ENTER A VALID TAIL NUMBER" };

  const restoredStaged = cancelPendingRailRemoveForReopen(normalizedTail);
  if (restoredStaged) {
    return { ok: true, aircraft: restoredStaged };
  }
  if (getPendingRailRemoveTab()) {
    await flushPendingGlobalUndo();
  }

  const existing = tabsCache.find((t) => t.tail === normalizedTail);
  if (existing) {
    setActiveAircraft(existing.id);
    return { ok: true, aircraft: existing };
  }
  if (tabsCache.length >= LIMITS.MAX_OPEN_AIRCRAFT) {
    return { ok: false, error: `MAXIMUM ${LIMITS.MAX_OPEN_AIRCRAFT} OPEN AIRCRAFT TABS REACHED` };
  }

  const meta = await resolveTailMetadata(normalizedTail);
  const stationIcao = getHomeStationIcao() || "KDAL";
  const created = createInitialAircraftRecord({
    tail: meta.tail,
    fleet: meta.fleet,
    etops: meta.etops,
    stationIcao,
    arrivalStation: getHomeStation3() || normalizeStation3(stationIcao),
    now: Date.now()
  });

  clearRemovedAircraftTabForTail(created.tail, created.id);
  saveActiveIdToLocal(created.id);
  await persistTab(created, "added", false);
  const addedTask = Promise.resolve(
    syncHooks.onAircraftAdded?.(toSyncedAircraftSnapshot(created))
  ).catch(() => {});
  if (options.autoFetchFlight !== false && isCrewUnlocked()) {
    void addedTask.then(() => refreshAircraftFlightData(created.id, false));
  }
  return { ok: true, aircraft: created };
}

export async function refreshAircraftFlightData(
  aircraftId: string,
  force = true
): Promise<{ readonly ok: boolean; readonly crewLocked?: boolean; readonly revoked?: boolean; readonly error?: string }> {
  if (!isCrewUnlocked()) return { ok: false, crewLocked: true, error: "CREW QR REQUIRED FOR LIVE FLIGHT DATA" };
  const target = getAircraftById(aircraftId);
  if (!target) return { ok: false, error: "AIRCRAFT NOT FOUND" };
  await persistTab({ ...target, lookingUp: true }, "flight_lookup_start", false).catch(() => {});

  try {
    const data = await executeAircraftFlightFetch(target, getHomeStationIcao(), force);
    const latest = getAircraftById(aircraftId);
    if (!latest) return { ok: false };
    await persistTab(mergeFlightResponseOntoTab(latest, data, Date.now(), force), "flight_lookup_ok", true);
    return { ok: true };
  } catch (err: unknown) {
    const rejected = isCrewFlightAuthRejectedError(err);
    if (rejected) {
      await updateProfile({ crewToken: "", crewGroupId: "", crewSharePayload: "", crewGraceExpiresAt: null });
    }
    const latest = getAircraftById(aircraftId);
    if (latest) {
      await persistTab(
        { ...latest, lookingUp: false, status: latest.status || (rejected ? "MANUAL" : "OFFLINE / MANUAL") },
        "flight_lookup_offline",
        false
      ).catch(() => {});
    }
    if (rejected) return { ok: false, revoked: true, error: "CREW ACCESS ROTATED — USING MANUAL FLIGHT ENTRY" };
    return { ok: false, error: err instanceof Error ? err.message : "FLIGHT DATA UNAVAILABLE" };
  }
}

export async function toggleAircraftEtops(aircraftId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const nextEtops = !ac.etops;
  await saveKnownTailPreferences(ac.tail, { etops: nextEtops });
  const latest = getAircraftById(aircraftId);
  if (!latest) return;
  const now = Date.now();
  await persistTab({ ...latest, etops: nextEtops, lastActionAt: now, updatedAt: now }, "etops_toggled", true);
}

export async function toggleAircraftArea(aircraftId: string): Promise<AircraftArea | null> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return null;
  const now = Date.now();
  const nextArea: AircraftArea = normalizeAircraftArea(ac.area) === "HGR" ? "LINE" : "HGR";
  await persistTab({ ...ac, area: nextArea, lastActionAt: now, updatedAt: now }, "area_toggled", true);
  return nextArea;
}

export async function setAircraftBoardStatus(
  aircraftId: string,
  statusRaw: AircraftBoardStatus,
  reasonRaw = ""
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  const boardStatus = normalizeAircraftBoardStatus(statusRaw);
  const statusReason = sanitizeAircraftStatusReason(reasonRaw, boardStatus);
  const actor = cleanMechanicCallsign(getActorStamp());
  await persistTab(
    {
      ...ac,
      boardStatus,
      statusReason,
      statusUpdatedBy: actor,
      statusUpdatedAt: now,
      lastActionAt: now,
      updatedAt: now
    },
    "board_status_updated",
    true
  );
}

export async function setAircraftFleet(
  aircraftId: string,
  fleetRaw: string
): Promise<{ readonly ok: boolean; readonly blockedByOpenCowls?: boolean; readonly error?: string }> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return { ok: false, error: "AIRCRAFT NOT FOUND" };
  const fleet = normalizeFleetCode(fleetRaw);
  const blockedErr = { ok: false, blockedByOpenCowls: true, error: "LATCH OR RESET OPEN COWLS / DOORS BEFORE CHANGING FLEET" } as const;
  if (ac.fleet !== fleet && computeAircraftSafetyCounts(ac).openCowlCount > 0) return blockedErr;
  await saveKnownTailPreferences(ac.tail, { fleetOverride: fleet });
  const latest = getAircraftById(aircraftId);
  if (!latest) return { ok: false, error: "AIRCRAFT NOT FOUND" };
  if (latest.fleet !== fleet && computeAircraftSafetyCounts(latest).openCowlCount > 0) return blockedErr;
  const now = Date.now();
  const mergedDoors = new Map<string, DoorCardDefinition>();
  for (const d of latest.syncedDoors) mergedDoors.set(d.id, d);
  for (const d of collectCustomDoorsForFleet(fleet)) mergedDoors.set(d.id, d);
  await persistTab({ ...latest, fleet, syncedDoors: Array.from(mergedDoors.values()), lastActionAt: now, updatedAt: now }, "fleet_changed", true);
  return { ok: true };
}

export async function updateAircraftFields(
  aircraftId: string,
  patch: Partial<Pick<AircraftTabRecord, "flight" | "gate" | "ron" | "eta">>
): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (ac) await persistTab(applyFieldPatchToTab(ac, patch, Date.now()), "fields_updated", true);
}

let timerAddChain: Promise<void> = Promise.resolve();
export async function addAircraftTimer(
  aircraftId: string,
  input: { readonly hhRaw: string; readonly mmRaw: string; readonly descRaw: string }
): Promise<{ readonly ok: true; readonly timer: AircraftTimer } | { readonly ok: false; readonly error: string }> {
  const run = async (): Promise<{ readonly ok: true; readonly timer: AircraftTimer } | { readonly ok: false; readonly error: string }> => {
    const ac = getAircraftById(aircraftId);
    if (!ac) return { ok: false, error: "AIRCRAFT NOT FOUND" };
    const parsed = validateAndParseTimerInput(input.hhRaw, input.mmRaw, input.descRaw, ac.timers);
    if (!parsed.ok) return parsed;
    const now = Date.now();
    const timer = buildAddedTimerRecord(parsed.label, parsed.durationSec, getActorStamp(), now);
    await persistTab({ ...ac, timers: sortAircraftTimers([...ac.timers, timer]), lastActionAt: now, updatedAt: now }, "timer_added", true);
    return { ok: true, timer };
  };
  const next = timerAddChain.then(run, run);
  timerAddChain = next.then(() => undefined, () => undefined);
  return next;
}

export async function addAircraftLotoItem(
  aircraftId: string,
  input: {
    readonly type: string;
    readonly location: string;
    readonly description: string;
    readonly componentId?: string;
    readonly panel?: string;
    readonly gridRow?: string;
    readonly gridCol?: string;
    readonly gridLoc?: string;
    readonly custom?: Readonly<Record<string, string>>;
  }
): Promise<AircraftLotoItem | null> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return null;
  const now = Date.now();
  const item = buildLotoItemRecord(input, getActorStamp(), now);
  if (!item) return null;
  await persistTab({ ...ac, loto: [...ac.loto, item], lastActionAt: now, updatedAt: now }, "loto_added", true);
  return item;
}

export async function toggleAircraftLotoItem(aircraftId: string, lotoId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  const nextLoto = buildToggledLotoList(ac.loto, lotoId, getActorStamp(), now);
  await persistTab({ ...ac, loto: nextLoto, lastActionAt: now, updatedAt: now }, "loto_toggled", true);
}

export async function deleteAircraftLotoItem(aircraftId: string, lotoId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  recordDurableOutboxDeletedIds(ac.tail, ac.stationIcao, ac.turnId ?? "", { loto: [lotoId] });
  await persistTab({ ...ac, loto: ac.loto.filter((i) => i.id !== lotoId), lastActionAt: now, updatedAt: now }, "loto_deleted", true);
}

export async function verifyAllAircraftLoto(aircraftId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  const nextLoto = buildVerifiedAllLotoList(ac.loto, getActorStamp(), now);
  await persistTab({ ...ac, loto: nextLoto, lastActionAt: now, updatedAt: now }, "loto_verified_all", true);
}

export async function tapAircraftCowlDoorCard(
  aircraftId: string,
  cardId: string
): Promise<{ readonly lockedMessage?: string }> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return {};
  const now = Date.now();
  const targetView = getResolvedAircraftCowlCards(ac).find((v) => v.card.id === cardId);
  const res = applyCowlDoorCardTap(ac, cardId, getActorStamp(), now);
  if (!res.changed) return res.lockedMessage ? { lockedMessage: res.lockedMessage } : {};
  const doorDef = targetView?.card.doorDef;
  const nextSyncedDoors =
    doorDef && !doorDef.isBuiltIn && !ac.syncedDoors.some((d) => d.id === doorDef.id)
      ? [...ac.syncedDoors, doorDef]
      : ac.syncedDoors;
  await persistTab(
    {
      ...ac,
      cowlDoorStates: res.nextStates,
      cowlDoorMeta: res.nextMeta,
      openedHistory: res.nextOpenedHistory,
      syncedDoors: nextSyncedDoors,
      lastActionAt: now,
      updatedAt: now
    },
    "cowl_tapped",
    true
  );
  return {};
}

export async function resetAircraftCowlDoorCard(aircraftId: string, cardId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  recordDurableOutboxDeletedIds(ac.tail, ac.stationIcao, ac.turnId ?? "", { cowls: { [cardId]: now } });
  const { nextStates, nextMeta, nextOpenedHistory } = applyCowlDoorCardReset(ac, cardId);
  await persistTab({ ...ac, cowlDoorStates: nextStates, cowlDoorMeta: nextMeta, openedHistory: nextOpenedHistory, lastActionAt: now, updatedAt: now }, "cowl_reset", true);
}

export async function verifyAllAircraftCowlsDoors(aircraftId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  const { nextStates, nextMeta } = applyVerifyAllCowlsDoorsWithMeta(ac, getActorStamp(), now);
  await persistTab(
    { ...ac, cowlDoorStates: nextStates, cowlDoorMeta: nextMeta, lastActionAt: now, updatedAt: now },
    "cowl_verified_all",
    true
  );
}

export async function applyTaskTemplateToAircraft(aircraftId: string, template: TaskTemplateRecord): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (ac) await persistTab(buildTaskAppliedTab(ac, template, getActorStamp(), Date.now()), "task_applied", true);
}

export async function undoLastAircraftTask(aircraftId: string): Promise<string | null> {
  const ac = getAircraftById(aircraftId);
  const now = Date.now();
  const undone = ac ? buildTaskUndoneTab(ac, now) : null;
  if (!ac || !undone) return null;
  const top = ac.undoStack[ac.undoStack.length - 1]!;
  const cowlTombstones: Record<string, number> = {};
  for (const cardId of undone.revertedCowlIds) cowlTombstones[cardId] = now;
  recordDurableOutboxDeletedIds(ac.tail, ac.stationIcao, ac.turnId ?? "", {
    loto: top.addedLotoIds,
    notes: top.addedNoteIds,
    cowls: cowlTombstones
  });
  await persistTab(undone.nextTab, "task_undone", true);
  return undone.taskTitle;
}

export async function addAircraftNote(aircraftId: string, rawText: string): Promise<ChecklistNoteItem | null> {
  const ac = getAircraftById(aircraftId);
  const text = rawText.trim().toUpperCase();
  if (!ac || !text) return null;
  const now = Date.now();
  const note = buildAddedNoteRecord(text, getActorStamp(), now);
  await persistTab({ ...ac, notes: sortChecklistNotes([...ac.notes, note]), lastActionAt: now, updatedAt: now }, "ac_note_added", true);
  return note;
}

export async function toggleAircraftNote(aircraftId: string, noteId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const now = Date.now();
  const nextNotes = buildToggledNotesList(ac.notes, noteId, getActorStamp(), now);
  await persistTab({ ...ac, notes: nextNotes, lastActionAt: now, updatedAt: now }, "ac_note_toggled", true);
}

async function archiveAndRemoveTab(
  target: AircraftTabRecord,
  reason: string,
  closedAtOverride?: number
): Promise<void> {
  markRemovedAircraftTab(target.id, target.tail);
  clearAllStagedSuppressionsForTail(target.tail);
  dismissGlobalUndoWithoutCommit(target.id);
  tabsCache = tabsCache.filter((t) => t.id !== target.id);
  if (activeAircraftId === target.id) saveActiveIdToLocal(tabsCache[0]?.id ?? null);
  syncAircraftTimerTickLoop();
  emitAppEvent("aircraft_changed", { activeAircraftId, reason });

  const closedAt =
    typeof closedAtOverride === "number" && Number.isFinite(closedAtOverride) && closedAtOverride > 0
      ? Math.floor(closedAtOverride)
      : Date.now();
  await idbDelete(IDB_STORES.AIRCRAFT_TABS, target.id);
  const hist = await addWorkHistoryEntry(
    target.tail,
    target.arrivalStation || getHomeStation3() || target.stationIcao,
    closedAt
  );
  await recordAircraftShiftRecap(hist.id, target, hist.closedAt);
  await purgeAircraftPhotosFolder(target.id);
  broadcastTabStoreMutation("aircraft");
}

export async function closeOutAircraftTab(
  aircraftId: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return { ok: false, error: "AIRCRAFT NOT FOUND" };
  if (computeAircraftSafetyCounts(ac).hasOpenSafetyItem) {
    return { ok: false, error: "CLOSE OUT BLOCKED — RESOLVE OPEN LOTO OR COWLS / DOORS FIRST" };
  }
  const closedAt = Date.now();
  if (isCrewUnlocked()) {
    recordDurableOutboxCloseout({
      tail: ac.tail,
      stationIcao: ac.stationIcao,
      turnId: ac.turnId ?? "",
      actorName: getActorStamp(),
      closedAt
    });
  }
  await archiveAndRemoveTab(ac, "closed_out", closedAt);
  syncHooks.onAircraftClosedOut?.(ac.tail, ac.stationIcao, ac.turnId ?? "");
  return { ok: true };
}

export async function handleRemoteAircraftCloseout(
  tailRaw: string,
  stationIcao: string,
  options: RemoteCloseoutMatchOptions = {}
): Promise<boolean> {
  const tail = tailRaw.trim().toUpperCase();
  const staged = getPendingRailRemoveTab(tail);
  if (staged && (!stationIcao || staged.stationIcao === stationIcao) && shouldAcceptRemoteAircraftCloseout(staged, options)) {
    await flushPendingGlobalUndo(staged.id);
    return true;
  }
  const target = tabsCache.find((t) => t.tail === tail && (!stationIcao || t.stationIcao === stationIcao));
  if (!target || !shouldAcceptRemoteAircraftCloseout(target, options)) return false;
  if (
    computeAircraftSafetyCounts(target).hasOpenSafetyItem ||
    Boolean(target.dirtySync) ||
    hasDirtyOutboxForTail(tail)
  ) {
    const actor = cleanMechanicCallsign(options.closedBy) || "CREW";
    await persistTab({ ...target, remoteClosedBy: actor }, "remote_closeout_blocked", false).catch(() => {});
    return false;
  }
  clearDurableOutboxForTailTurn(target.tail, target.turnId);
  await archiveAndRemoveTab(target, "remote_closeout", options.closedAt);
  return true;
}

export async function applyRemoteAircraftPatch(
  tailRaw: string,
  stationIcao: string,
  remotePatch: Partial<AircraftSyncedSnapshot>,
  markUnread = false
): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const target = tabsCache.find((t) => t.tail === tail && (!stationIcao || t.stationIcao === stationIcao));
  if (!target) {
    applyRemotePatchToPendingRailRemove(tail, stationIcao, filterRemotePatchAgainstStagedSuppressions(tail, remotePatch));
    return;
  }

  const remoteTurn = typeof remotePatch.turnId === "string" ? remotePatch.turnId.trim() : "";
  const localTurn = (target.turnId ?? "").trim();
  const isTurnSwitch = Boolean(remoteTurn && localTurn && remoteTurn !== localTurn);

  if (isTurnSwitch) {
    const hasUnsyncedLocal =
      Boolean(target.dirtySync) ||
      hasDirtyOutboxForTail(tail) ||
      computeAircraftSafetyCounts(target).hasOpenSafetyItem;
    if (hasUnsyncedLocal) {
      if (!target.remoteClosedBy) {
        await persistTab({ ...target, remoteClosedBy: "CREW (NEW TURN ACTIVE)" }, "remote_patch", false).catch(() => {});
      }
      return;
    }
    if (target.photos.length > 0) {
      await purgeAircraftPhotosFolder(target.id).catch(() => {});
    }
  }

  const latestTarget = tabsCache.find((t) => t.id === target.id);
  if (!latestTarget) return;
  const baseTarget = isTurnSwitch
    ? { ...latestTarget, openedHistory: [], photos: [], remoteClosedBy: "" }
    : latestTarget;
  const filteredRemote = filterRemotePatchAgainstStagedSuppressions(tail, remotePatch);
  const merged = mergeRemoteAircraftSnapshot(baseTarget, filteredRemote);
  const hasUnreadComms = markUnread && activeAircraftId !== baseTarget.id ? true : baseTarget.hasUnreadComms;
  await persistTab({ ...merged, hasUnreadComms }, "remote_patch", false).catch(() => {});
}

export async function setAircraftUnreadComms(tailRaw: string, hasUnread: boolean): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const target = tabsCache.find((t) => t.tail === tail);
  if (target && target.hasUnreadComms !== hasUnread) {
    await persistTab({ ...target, hasUnreadComms: hasUnread }, "unread_comms", false).catch(() => {});
  }
}

export function exportOpenAircraftSnapshot(): readonly AircraftSyncedSnapshot[] {
  return tabsCache.map((ac) =>
    retainStagedItemsInOutboundSnapshot(ac, toSyncedAircraftSnapshot(ac))
  );
}

export async function importOpenAircraftSnapshot(
  snapshots: readonly AircraftSyncedSnapshot[],
  resolution: AircraftConflictResolution = "replace_tabs"
): Promise<void> {
  resetRemovedAndPendingRailState();
  const planned = planAircraftTabsRestore(snapshots, tabsCache, resolution, Date.now());
  await idbRunReadwriteTransaction([IDB_STORES.AIRCRAFT_TABS], (tx) => {
    const store = tx.objectStore(IDB_STORES.AIRCRAFT_TABS);
    store.clear();
    for (const tab of planned.nextTabs) store.put(tab);
  });
  if (planned.shouldPurgeAcPhotos) await deleteLocalPrefix("wngman/ac-photos");
  tabsCache = [...planned.nextTabs];
  if (!activeAircraftId || !tabsCache.some((t) => t.id === activeAircraftId)) {
    saveActiveIdToLocal(tabsCache[0]?.id ?? null);
  }
  syncAircraftTimerTickLoop();
  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "imported" });
  broadcastTabStoreMutation("aircraft");
}
