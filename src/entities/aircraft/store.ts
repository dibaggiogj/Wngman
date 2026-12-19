import {
  applyCowlDoorCardReset,
  applyCowlDoorCardTap,
  applyVerifyAllCowlsDoorsWithMeta,
  cleanMechanicCallsign,
  computeAircraftSafetyCounts,
  getResolvedAircraftCowlCards,
  mergeRemoteAircraftSnapshot,
  normalizeAircraftArea,
  normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason,
  sanitizeAircraftTimers,
  sanitizeCowlDoorMetaMap,
  sortAircraftTimers,
  toSyncedAircraftSnapshot,
  validateAndParseTimerInput,
  type AircraftArea,
  type AircraftBoardStatus,
  type AircraftLotoItem,
  type AircraftSyncedSnapshot,
  type AircraftTabRecord,
  type AircraftTimer
} from "@entities/aircraft/model";
import {
  bumpLocalTailMutationSeq,
  clearDurableOutboxForTailTurn,
  getLocalTailMutationSeq,
  hasDirtyOutboxForTail,
  loadDurableAircraftOutbox,
  nextMonotonicCowlKeyTs,
  recordDurableOutboxCloseout,
  recordDurableOutboxPatch,
  registerOutboxTailByIdResolver,
  setLocalTailMutationSeq
} from "@entities/aircraft/outbox-merge";
import {
  applyRemotePatchToPendingRailRemove,
  bindRailRemoveStoreAdapter,
  cancelPendingRailRemoveForReopen,
  clearRemovedAircraftTabForTail,
  detachAircraftTab,
  getPendingRailRemoveTab,
  isAircraftTabRemoved,
  markRemovedAircraftTab,
  resetRemovedAndPendingRailState,
  stageAircraftRailRemoveWithUndo
} from "@entities/aircraft/rail-remove";
import {
  applyFieldPatchToTab,
  buildAddedNoteRecord,
  buildAddedTimerRecord,
  buildLotoItemRecord,
  buildTaskUndoneTab,
  buildToggledLotoList,
  buildToggledNotesList,
  buildVerifiedAllLotoList,
  collectCustomDoorsForFleet,
  createInitialAircraftRecord,
  executeAircraftFlightFetch,
  isCrewFlightAuthRejectedError,
  mergeFlightResponseOntoTab,
  normalizeAircraftLaunchTail,
  purgeAircraftPhotosFolder,
  shouldAcceptRemoteAircraftCloseout,
  type RemoteCloseoutMatchOptions
} from "@entities/aircraft/store-helpers";
import {
  addAircraftPhoto,
  bindAircraftMediaStoreAdapter,
  clearAircraftNotepadAndPhotos,
  deleteAircraftPhoto,
  readAircraftPhotoBlob,
  updateAircraftPhotoBlob
} from "@entities/aircraft/store-media";
import {
  bindStagedUndoStoreAdapter,
  cancelStagedAircraftCowlReset,
  clearAllStagedSuppressionsForTail,
  commitStagedAircraftTimerDelete,
  filterRemotePatchAgainstStagedSuppressions,
  restoreStagedAircraftTimer,
  retainStagedItemsInOutboundSnapshot,
  stageAircraftCowlResetWithUndo,
  stageAircraftLotoDeleteWithUndo,
  stageAircraftPhotoDeleteWithUndo,
  stageAircraftTimerDelete,
  type AircraftTabMutationResult
} from "@entities/aircraft/staged-undo";
import {
  registerActiveTimerCountProvider,
  syncAircraftTimerTickLoop
} from "@entities/aircraft/timers-attribution";
import { sortChecklistNotes, type ChecklistNoteItem } from "@entities/home-workspace/store";
import { resolveTailMetadata, saveKnownTailPreferences } from "@entities/known-tails/store";
import { recordAircraftShiftRecap } from "@entities/profile/shift-recaps";
import {
  addWorkHistoryEntry,
  getActorStamp,
  getHomeStation3,
  getHomeStationIcao,
  isCrewUnlocked,
  updateProfile
} from "@entities/profile/store";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { normalizeFleetCode, type DoorCardDefinition } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { normalizeStation3 } from "@shared/lib/format";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbDelete, idbGetAll, idbPut } from "@shared/storage/idb";
import { dismissGlobalUndoWithoutCommit, flushPendingGlobalUndo } from "@shared/ui/undo-toast";

export {
  addAircraftPhoto,
  clearAircraftNotepadAndPhotos,
  commitStagedAircraftTimerDelete,
  deleteAircraftPhoto,
  detachAircraftTab,
  getPendingRailRemoveTab,
  readAircraftPhotoBlob,
  restoreStagedAircraftTimer,
  stageAircraftCowlResetWithUndo,
  stageAircraftLotoDeleteWithUndo,
  stageAircraftPhotoDeleteWithUndo,
  stageAircraftRailRemoveWithUndo,
  stageAircraftTimerDelete,
  updateAircraftPhotoBlob
};
export {
  applyTaskTemplateToAircraft,
  inspectTaskCowlLayoutCompatibility,
  stageDeferredAircraftTaskLoad
} from "@entities/aircraft/task-load";
export type {
  FlightLookupResponse,
  RemoteCloseoutMatchOptions
} from "@entities/aircraft/store-helpers";
export type {
  AircraftArea,
  AircraftBoardStatus,
  AircraftLotoItem,
  AircraftSyncedSnapshot,
  AircraftTabRecord,
  AircraftTimer
} from "@entities/aircraft/model";

export interface AircraftSyncHooks {
  readonly onAircraftAdded?: (snapshot: AircraftSyncedSnapshot) => void | Promise<void>;
  readonly onAircraftMutated?: (snapshot: AircraftSyncedSnapshot) => void;
  readonly onAircraftClosedOut?: (tail: string, stationIcao: string, turnId: string) => void;
  readonly onAircraftDetachedTeardown?: (
    tail: string,
    stationIcao: string,
    aircraftId: string
  ) => void | Promise<void>;
  readonly onAircraftLeftTurn?: (tail: string, stationIcao: string, turnId: string) => void;
}
const ACTIVE_AC_STORAGE_KEY = "downlock_active_ac_id_v1";
let tabsCache: AircraftTabRecord[] = [];
let activeAircraftId: string | null = null;
let syncHooks: AircraftSyncHooks = {};
const tabChains = new Map<string, Promise<void>>();
registerActiveTimerCountProvider(() => tabsCache.reduce((sum, tab) => sum + tab.timers.length, 0));
export const registerAircraftSyncHooks = (hooks: AircraftSyncHooks): void => {
  syncHooks = { ...syncHooks, ...hooks };
};

function enqueueTabOp<T>(aircraftId: string, fn: () => Promise<T>): Promise<T> {
  const next = (tabChains.get(aircraftId) ?? Promise.resolve()).then(fn, fn);
  const cleanup = (): void => {
    if (tabChains.get(aircraftId) === done) tabChains.delete(aircraftId);
  };
  const done = next.then(cleanup, cleanup);
  tabChains.set(aircraftId, done);
  return next;
}

function readSavedActiveIdFromLocal(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(ACTIVE_AC_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

function saveActiveIdToLocal(id: string | null): void {
  activeAircraftId = id;
  try {
    if (typeof localStorage !== "undefined") {
      if (id) localStorage.setItem(ACTIVE_AC_STORAGE_KEY, id);
      else localStorage.removeItem(ACTIVE_AC_STORAGE_KEY);
    }
  } catch {
    /* Ignore Web Storage restrictions */
  }
}

export function getOpenAircraftTabs(): readonly AircraftTabRecord[] {
  return [...tabsCache];
}
export function getActiveAircraftId(): string | null {
  return activeAircraftId;
}
export function getActiveAircraft(): AircraftTabRecord | null {
  return activeAircraftId ? (tabsCache.find((t) => t.id === activeAircraftId) ?? null) : null;
}
export function getAircraftById(aircraftId: string): AircraftTabRecord | undefined {
  return tabsCache.find((t) => t.id === aircraftId);
}

async function persistTab(
  aircraftId: string,
  updater: (latest: AircraftTabRecord) => AircraftTabMutationResult,
  reason: string,
  broadcastSync = true
): Promise<AircraftTabRecord | null> {
  return enqueueTabOp(aircraftId, async () => {
    const prior = getAircraftById(aircraftId);
    if (!prior || isAircraftTabRemoved(aircraftId)) return null;
    const rawRes = updater(prior);
    if (!rawRes) return null;
    const wrapped = "tab" in rawRes;
    const updated = wrapped ? rawRes.tab : rawRes;
    const crewUnlocked = isCrewUnlocked();
    const toSave: AircraftTabRecord =
      broadcastSync && crewUnlocked && !updated.dirtySync
        ? { ...updated, dirtySync: true }
        : updated;
    const outbound = broadcastSync
      ? retainStagedItemsInOutboundSnapshot(toSave, toSyncedAircraftSnapshot(toSave))
      : null;
    const priorSeq = getLocalTailMutationSeq(prior.tail);
    const nextSeq = outbound ? bumpLocalTailMutationSeq(toSave.tail) : priorSeq;

    tabsCache = tabsCache.map((t) => (t.id === toSave.id ? toSave : t));
    syncAircraftTimerTickLoop();
    emitAppEvent("aircraft_changed", { activeAircraftId, reason });

    try {
      await idbPut(IDB_STORES.AIRCRAFT_TABS, toSave);
    } catch {
      if (!isAircraftTabRemoved(toSave.id)) {
        tabsCache =
          reason === "added"
            ? tabsCache.filter((t) => t.id !== toSave.id)
            : tabsCache.map((t) => (t.id === toSave.id ? prior : t));
      }
      if (outbound) setLocalTailMutationSeq(prior.tail, priorSeq);
      syncAircraftTimerTickLoop();
      emitAppEvent("aircraft_changed", { activeAircraftId, reason: "idb_rollback" });
      return null;
    }
    if (isAircraftTabRemoved(toSave.id) || !getAircraftById(toSave.id)) {
      tabsCache = tabsCache.filter((t) => t.id !== toSave.id);
      if (outbound) setLocalTailMutationSeq(prior.tail, priorSeq);
      await idbDelete(IDB_STORES.AIRCRAFT_TABS, toSave.id).catch(() => {});
      return null;
    }
    if (outbound) {
      if (crewUnlocked)
        recordDurableOutboxPatch(outbound, wrapped ? rawRes.deletedIds : undefined, nextSeq);
      syncHooks.onAircraftMutated?.(outbound);
    }
    if (reason !== "remote_patch" && reason !== "init" && reason !== "sync_ack")
      broadcastTabStoreMutation("aircraft");
    return toSave;
  });
}

bindStagedUndoStoreAdapter({ getById: getAircraftById, persistTab });
bindAircraftMediaStoreAdapter({ getById: getAircraftById, persistTab });
registerOutboxTailByIdResolver(
  (id) => getAircraftById(id)?.tail ?? getPendingRailRemoveTab(id)?.tail
);
bindRailRemoveStoreAdapter({
  getTabs: () => tabsCache,
  setTabs: (next) => {
    tabsCache = next;
  },
  getActiveId: () => activeAircraftId,
  setActiveId: saveActiveIdToLocal,
  onTearDownComms: (tail, sta, acId) => syncHooks.onAircraftDetachedTeardown?.(tail, sta, acId),
  onNotifyLeaveTurn: (tail, sta, turnId) => syncHooks.onAircraftLeftTurn?.(tail, sta, turnId)
});

export async function markAircraftTabSyncedClean(
  tailRaw: string,
  turnId: string,
  expectedLocalSeq?: number
): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const target = tabsCache.find(
    (t) => t.tail === tail && (!turnId || !t.turnId || t.turnId === turnId)
  );
  if (!target?.dirtySync) return;
  await persistTab(
    target.id,
    (cur) =>
      cur.dirtySync &&
      (!turnId || !cur.turnId || cur.turnId === turnId) &&
      !hasDirtyOutboxForTail(tail) &&
      (expectedLocalSeq === undefined || getLocalTailMutationSeq(tail) === expectedLocalSeq)
        ? { ...cur, dirtySync: false }
        : null,
    "sync_ack",
    false
  );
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

export function setActiveAircraft(aircraftId: string | null): void {
  if (aircraftId && !tabsCache.some((t) => t.id === aircraftId)) return;
  saveActiveIdToLocal(aircraftId);
  const found = aircraftId ? getAircraftById(aircraftId) : undefined;
  if (found?.hasUnreadComms) {
    void persistTab(
      found.id,
      (cur) => (cur.hasUnreadComms ? { ...cur, hasUnreadComms: false } : null),
      "clear_unread",
      false
    );
    return;
  }
  emitAppEvent("aircraft_changed", { activeAircraftId, reason: "focus" });
}

export async function openOrFocusAircraftTab(
  tailRaw: string,
  options: { readonly autoFetchFlight?: boolean } = {}
): Promise<{
  readonly ok: boolean;
  readonly aircraft?: AircraftTabRecord;
  readonly error?: string;
}> {
  const normalizedTail = normalizeAircraftLaunchTail(tailRaw);
  if (!normalizedTail) return { ok: false, error: "ENTER A VALID TAIL NUMBER" };
  const restoredStaged = cancelPendingRailRemoveForReopen(normalizedTail);
  if (restoredStaged) return { ok: true, aircraft: restoredStaged };
  if (getPendingRailRemoveTab()) await flushPendingGlobalUndo();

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
  const prevActive = activeAircraftId;
  saveActiveIdToLocal(created.id);
  tabsCache = [...tabsCache, created];
  if (!(await persistTab(created.id, (c) => c, "added", false))) {
    saveActiveIdToLocal(prevActive);
    return { ok: false, error: "AIRCRAFT NOT FOUND" };
  }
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
): Promise<{
  readonly ok: boolean;
  readonly crewLocked?: boolean;
  readonly revoked?: boolean;
  readonly error?: string;
}> {
  if (!isCrewUnlocked())
    return { ok: false, crewLocked: true, error: "CREW QR REQUIRED FOR LIVE FLIGHT DATA" };
  const target = getAircraftById(aircraftId);
  if (!target) return { ok: false, error: "AIRCRAFT NOT FOUND" };
  await persistTab(
    aircraftId,
    (cur) => ({ ...cur, lookingUp: true }),
    "flight_lookup_start",
    false
  );

  try {
    const data = await executeAircraftFlightFetch(target, getHomeStationIcao(), force);
    const saved = await persistTab(
      aircraftId,
      (cur) => mergeFlightResponseOntoTab(cur, data, Date.now(), force),
      "flight_lookup_ok",
      true
    );
    return saved ? { ok: true } : { ok: false };
  } catch (err: unknown) {
    const rejected = isCrewFlightAuthRejectedError(err);
    if (rejected)
      await updateProfile({
        crewToken: "",
        crewGroupId: "",
        crewSharePayload: "",
        crewGraceExpiresAt: null
      });
    await persistTab(
      aircraftId,
      (cur) => ({
        ...cur,
        lookingUp: false,
        status: cur.status || (rejected ? "MANUAL" : "OFFLINE / MANUAL")
      }),
      "flight_lookup_offline",
      false
    );
    if (rejected)
      return { ok: false, revoked: true, error: "CREW ACCESS ROTATED — USING MANUAL FLIGHT ENTRY" };
    return { ok: false, error: err instanceof Error ? err.message : "FLIGHT DATA UNAVAILABLE" };
  }
}

export async function toggleAircraftEtops(aircraftId: string): Promise<void> {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;
  const nextEtops = !ac.etops;
  await saveKnownTailPreferences(ac.tail, { etops: nextEtops });
  await persistTab(
    aircraftId,
    (cur) => {
      const now = Date.now();
      return { ...cur, etops: nextEtops, lastActionAt: now, updatedAt: now };
    },
    "etops_toggled",
    true
  );
}

export async function toggleAircraftArea(aircraftId: string): Promise<AircraftArea | null> {
  let resolved: AircraftArea | null = null;
  await persistTab(
    aircraftId,
    (ac) => {
      const now = Date.now();
      resolved = normalizeAircraftArea(ac.area) === "HGR" ? "LINE" : "HGR";
      return { ...ac, area: resolved, lastActionAt: now, updatedAt: now };
    },
    "area_toggled",
    true
  );
  return resolved;
}

export async function setAircraftBoardStatus(
  aircraftId: string,
  statusRaw: AircraftBoardStatus,
  reasonRaw = ""
): Promise<void> {
  const boardStatus = normalizeAircraftBoardStatus(statusRaw);
  const statusReason = sanitizeAircraftStatusReason(reasonRaw, boardStatus);
  const actor = cleanMechanicCallsign(getActorStamp());
  await persistTab(
    aircraftId,
    (ac) => {
      const now = Date.now();
      return {
        ...ac,
        boardStatus,
        statusReason,
        statusUpdatedBy: actor,
        statusUpdatedAt: now,
        lastActionAt: now,
        updatedAt: now
      };
    },
    "board_status_updated",
    true
  );
}

export async function setAircraftFleet(
  aircraftId: string,
  fleetRaw: string
): Promise<{
  readonly ok: boolean;
  readonly blockedByOpenCowls?: boolean;
  readonly error?: string;
}> {
  const fleet = normalizeFleetCode(fleetRaw);
  let blocked = false;
  const saved = await persistTab(
    aircraftId,
    (latest) => {
      if (latest.fleet !== fleet && computeAircraftSafetyCounts(latest).openCowlCount > 0) {
        blocked = true;
        return null;
      }
      const now = Date.now();
      const mergedDoors = new Map<string, DoorCardDefinition>();
      for (const d of latest.syncedDoors) mergedDoors.set(d.id, d);
      for (const d of collectCustomDoorsForFleet(fleet)) mergedDoors.set(d.id, d);
      return {
        ...latest,
        fleet,
        syncedDoors: Array.from(mergedDoors.values()),
        lastActionAt: now,
        updatedAt: now
      };
    },
    "fleet_changed",
    true
  );
  if (blocked)
    return {
      ok: false,
      blockedByOpenCowls: true,
      error: "LATCH OR RESET OPEN COWLS / DOORS BEFORE CHANGING FLEET"
    };
  if (!saved) return { ok: false, error: "AIRCRAFT NOT FOUND" };
  await saveKnownTailPreferences(saved.tail, { fleetOverride: fleet });
  return { ok: true };
}

export async function updateAircraftFields(
  aircraftId: string,
  patch: Partial<Pick<AircraftTabRecord, "flight" | "gate" | "ron" | "eta">>
): Promise<void> {
  await persistTab(
    aircraftId,
    (ac) => applyFieldPatchToTab(ac, patch, Date.now()),
    "fields_updated",
    true
  );
}

export async function addAircraftTimer(
  aircraftId: string,
  input: { readonly hhRaw: string; readonly mmRaw: string; readonly descRaw: string }
): Promise<
  | { readonly ok: true; readonly timer: AircraftTimer }
  | { readonly ok: false; readonly error: string }
> {
  let result:
    | { readonly ok: true; readonly timer: AircraftTimer }
    | { readonly ok: false; readonly error: string } = {
    ok: false,
    error: "AIRCRAFT NOT FOUND"
  };
  await persistTab(
    aircraftId,
    (ac) => {
      const parsed = validateAndParseTimerInput(input.hhRaw, input.mmRaw, input.descRaw, ac.timers);
      if (!parsed.ok) {
        result = parsed;
        return null;
      }
      const now = Date.now();
      const timer = buildAddedTimerRecord(parsed.label, parsed.durationSec, getActorStamp(), now);
      result = { ok: true, timer };
      return {
        ...ac,
        timers: sortAircraftTimers([...ac.timers, timer]),
        lastActionAt: now,
        updatedAt: now
      };
    },
    "timer_added",
    true
  );
  return result;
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
  let added: AircraftLotoItem | null = null;
  await persistTab(
    aircraftId,
    (ac) => {
      const now = Date.now();
      const item = buildLotoItemRecord(input, getActorStamp(), now);
      if (!item) return null;
      added = item;
      return { ...ac, loto: [...ac.loto, item], lastActionAt: now, updatedAt: now };
    },
    "loto_added",
    true
  );
  return added;
}

export async function toggleAircraftLotoItem(aircraftId: string, lotoId: string): Promise<void> {
  await persistTab(
    aircraftId,
    (ac) => {
      const now = Date.now();
      return {
        ...ac,
        loto: buildToggledLotoList(ac.loto, lotoId, getActorStamp(), now),
        lastActionAt: now,
        updatedAt: now
      };
    },
    "loto_toggled",
    true
  );
}

export async function verifyAllAircraftLoto(aircraftId: string): Promise<void> {
  await persistTab(
    aircraftId,
    (ac) => {
      const now = Date.now();
      return {
        ...ac,
        loto: buildVerifiedAllLotoList(ac.loto, getActorStamp(), now),
        lastActionAt: now,
        updatedAt: now
      };
    },
    "loto_verified_all",
    true
  );
}

export async function tapAircraftCowlDoorCard(
  aircraftId: string,
  cardId: string
): Promise<{ readonly lockedMessage?: string }> {
  let lockedMessage: string | undefined;
  await persistTab(
    aircraftId,
    (ac) => {
      const targetView = getResolvedAircraftCowlCards(ac).find((v) => v.card.id === cardId);
      const checkIds = targetView?.card.coupledPeerId
        ? [cardId, targetView.card.coupledPeerId]
        : [cardId];
      const now = nextMonotonicCowlKeyTs(ac, checkIds);
      const res = applyCowlDoorCardTap(ac, cardId, getActorStamp(), now);
      if (!res.changed) {
        lockedMessage = res.lockedMessage;
        return null;
      }
      cancelStagedAircraftCowlReset(ac.tail, aircraftId, checkIds);
      const doorDef = targetView?.card.doorDef;
      const syncedDoors =
        doorDef && !doorDef.isBuiltIn && !ac.syncedDoors.some((d) => d.id === doorDef.id)
          ? [...ac.syncedDoors, doorDef]
          : ac.syncedDoors;
      const nextTab: AircraftTabRecord = {
        ...ac,
        cowlDoorStates: res.nextStates,
        cowlDoorMeta: res.nextMeta,
        openedHistory: res.nextOpenedHistory,
        syncedDoors,
        lastActionAt: now,
        updatedAt: now
      };
      return res.clearedCoupledCardId
        ? { tab: nextTab, deletedIds: { cowls: { [res.clearedCoupledCardId]: now } } }
        : nextTab;
    },
    "cowl_tapped",
    true
  );
  return lockedMessage ? { lockedMessage } : {};
}

export async function resetAircraftCowlDoorCard(aircraftId: string, cardId: string): Promise<void> {
  await persistTab(
    aircraftId,
    (ac) => {
      cancelStagedAircraftCowlReset(ac.tail, aircraftId, [cardId]);
      const now = nextMonotonicCowlKeyTs(ac, [cardId]);
      const { nextStates, nextMeta, nextOpenedHistory } = applyCowlDoorCardReset(ac, cardId);
      return {
        tab: {
          ...ac,
          cowlDoorStates: nextStates,
          cowlDoorMeta: nextMeta,
          openedHistory: nextOpenedHistory,
          lastActionAt: now,
          updatedAt: now
        },
        deletedIds: { cowls: { [cardId]: now } }
      };
    },
    "cowl_reset",
    true
  );
}

export async function verifyAllAircraftCowlsDoors(aircraftId: string): Promise<void> {
  await persistTab(
    aircraftId,
    (ac) => {
      const openIds = getResolvedAircraftCowlCards(ac)
        .filter((v) => v.state === "open")
        .map((v) => v.card.id);
      if (openIds.length === 0) return null;
      cancelStagedAircraftCowlReset(ac.tail, aircraftId, openIds);
      const now = nextMonotonicCowlKeyTs(ac, openIds);
      const { nextStates, nextMeta } = applyVerifyAllCowlsDoorsWithMeta(ac, getActorStamp(), now);
      return {
        ...ac,
        cowlDoorStates: nextStates,
        cowlDoorMeta: nextMeta,
        lastActionAt: now,
        updatedAt: now
      };
    },
    "cowl_verified_all",
    true
  );
}

export async function undoLastAircraftTask(aircraftId: string): Promise<string | null> {
  let title: string | null = null;
  await persistTab(
    aircraftId,
    (ac) => {
      const now = nextMonotonicCowlKeyTs(ac, Object.keys(ac.cowlDoorStates));
      const undone = buildTaskUndoneTab(ac, now);
      if (!undone) return null;
      title = undone.taskTitle;
      const top = ac.undoStack[ac.undoStack.length - 1]!;
      const cowlTombstones: Record<string, number> = {};
      for (const cardId of undone.revertedCowlIds) cowlTombstones[cardId] = now;
      return {
        tab: undone.nextTab,
        deletedIds: { loto: top.addedLotoIds, notes: top.addedNoteIds, cowls: cowlTombstones }
      };
    },
    "task_undone",
    true
  );
  return title;
}

export async function addAircraftNote(
  aircraftId: string,
  rawText: string
): Promise<ChecklistNoteItem | null> {
  const text = rawText.trim();
  if (!text) return null;
  let createdNote: ChecklistNoteItem | null = null;
  await persistTab(
    aircraftId,
    (ac) => {
      const now = Date.now();
      createdNote = buildAddedNoteRecord(text, getActorStamp(), now);
      return {
        ...ac,
        notes: sortChecklistNotes([...ac.notes, createdNote]),
        lastActionAt: now,
        updatedAt: now
      };
    },
    "ac_note_added",
    true
  );
  return createdNote;
}

export async function toggleAircraftNote(aircraftId: string, noteId: string): Promise<void> {
  await persistTab(
    aircraftId,
    (ac) => {
      const now = Date.now();
      return {
        ...ac,
        notes: buildToggledNotesList(ac.notes, noteId, getActorStamp(), now),
        lastActionAt: now,
        updatedAt: now
      };
    },
    "ac_note_toggled",
    true
  );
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
    typeof closedAtOverride === "number" &&
    Number.isFinite(closedAtOverride) &&
    closedAtOverride > 0
      ? Math.floor(closedAtOverride)
      : Date.now();
  const inFlight = tabChains.get(target.id);
  if (inFlight) await inFlight.catch(() => {});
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

const hasUnsyncedOrOpenSafety = (ac: AircraftTabRecord, tail: string): boolean =>
  Boolean(ac.dirtySync) ||
  hasDirtyOutboxForTail(tail) ||
  computeAircraftSafetyCounts(ac).hasOpenSafetyItem;

export async function handleRemoteAircraftCloseout(
  tailRaw: string,
  stationIcao: string,
  options: RemoteCloseoutMatchOptions = {}
): Promise<boolean> {
  const tail = tailRaw.trim().toUpperCase();
  const staged = getPendingRailRemoveTab(tail);
  if (
    staged &&
    (!stationIcao || staged.stationIcao === stationIcao) &&
    shouldAcceptRemoteAircraftCloseout(staged, options)
  ) {
    await flushPendingGlobalUndo(staged.id);
    return true;
  }
  const target = tabsCache.find(
    (t) => t.tail === tail && (!stationIcao || t.stationIcao === stationIcao)
  );
  if (!target || !shouldAcceptRemoteAircraftCloseout(target, options)) return false;
  if (hasUnsyncedOrOpenSafety(target, tail)) {
    const actor = cleanMechanicCallsign(options.closedBy) || "CREW";
    await persistTab(
      target.id,
      (cur) => ({ ...cur, remoteClosedBy: actor }),
      "remote_closeout_blocked",
      false
    );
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
  const target = tabsCache.find(
    (t) => t.tail === tail && (!stationIcao || t.stationIcao === stationIcao)
  );
  if (!target) {
    applyRemotePatchToPendingRailRemove(
      tail,
      stationIcao,
      filterRemotePatchAgainstStagedSuppressions(tail, remotePatch)
    );
    return;
  }
  let purgeTurnPhotosId = "";
  await persistTab(
    target.id,
    (latestTarget) => {
      const remoteTurn = typeof remotePatch.turnId === "string" ? remotePatch.turnId.trim() : "";
      const localTurn = (latestTarget.turnId ?? "").trim();
      const isTurnSwitch = Boolean(remoteTurn && localTurn && remoteTurn !== localTurn);
      if (isTurnSwitch) {
        if (hasUnsyncedOrOpenSafety(latestTarget, tail)) {
          return latestTarget.remoteClosedBy
            ? null
            : { ...latestTarget, remoteClosedBy: "CREW (NEW TURN ACTIVE)" };
        }
        if (latestTarget.photos.length > 0) purgeTurnPhotosId = latestTarget.id;
      }
      const baseTarget = isTurnSwitch
        ? { ...latestTarget, openedHistory: [], photos: [], remoteClosedBy: "" }
        : latestTarget;
      const merged = mergeRemoteAircraftSnapshot(
        baseTarget,
        filterRemotePatchAgainstStagedSuppressions(tail, remotePatch)
      );
      return {
        ...merged,
        hasUnreadComms:
          markUnread && activeAircraftId !== baseTarget.id ? true : baseTarget.hasUnreadComms
      };
    },
    "remote_patch",
    false
  );
  if (purgeTurnPhotosId) await purgeAircraftPhotosFolder(purgeTurnPhotosId).catch(() => {});
}

export async function setAircraftUnreadComms(tailRaw: string, hasUnread: boolean): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const target = tabsCache.find((t) => t.tail === tail);
  if (target && target.hasUnreadComms !== hasUnread) {
    await persistTab(
      target.id,
      (cur) => (cur.hasUnreadComms !== hasUnread ? { ...cur, hasUnreadComms: hasUnread } : null),
      "unread_comms",
      false
    );
  }
}

export const exportOpenAircraftSnapshot = (): readonly AircraftSyncedSnapshot[] =>
  tabsCache.map((ac) => retainStagedItemsInOutboundSnapshot(ac, toSyncedAircraftSnapshot(ac)));
