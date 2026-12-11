import {
  applyCowlDoorCardReset,
  getResolvedAircraftCowlCards,
  sortAircraftTimers,
  type AircraftLotoItem,
  type AircraftSyncedSnapshot,
  type AircraftTabRecord,
  type AircraftTimer,
  type CowlDoorState,
  type SyncedItemAttribution
} from "@entities/aircraft/model";
import { recordDurableOutboxDeletedIds } from "@entities/aircraft/outbox-merge";
import {
  buildTaskAppliedTab,
  removeAircraftPhotoBinary
} from "@entities/aircraft/store-helpers";
import {
  clearSuppressedTimersForTail,
  stageSuppressedTimerId,
  unstageSuppressedTimerId
} from "@entities/aircraft/timers-attribution";
import type { LocalPhotoMeta } from "@entities/home-workspace/store";
import { getActorStamp } from "@entities/profile/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import { LIMITS } from "@shared/config/constants";
import { showToast } from "@shared/ui/toast-modal";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

export interface StagedUndoStoreAdapter {
  readonly getById: (aircraftId: string) => AircraftTabRecord | undefined;
  readonly persistTab: (
    updated: AircraftTabRecord,
    reason: string,
    broadcastSync?: boolean
  ) => Promise<AircraftTabRecord>;
}

interface StagedTimerEntry {
  readonly timer: AircraftTimer;
  readonly turnId: string;
  syncedMidWindow: boolean;
}

interface StagedLotoEntry {
  readonly item: AircraftLotoItem;
  readonly index: number;
  readonly turnId: string;
  syncedMidWindow: boolean;
}

interface StagedCowlEntry {
  readonly cardId: string;
  readonly prevState: CowlDoorState;
  readonly prevMeta: SyncedItemAttribution | undefined;
  readonly openedHistoryLabel: string;
  readonly hadOpenedHistory: boolean;
  readonly turnId: string;
  syncedMidWindow: boolean;
}

let storeAdapter: StagedUndoStoreAdapter | null = null;
let timerMutationChain: Promise<void> = Promise.resolve();

const stagedTimersByTail = new Map<string, Map<string, StagedTimerEntry>>();
const stagedLotoByTail = new Map<string, Map<string, StagedLotoEntry>>();
const stagedCowlsByTail = new Map<string, Map<string, StagedCowlEntry>>();

export function bindStagedUndoStoreAdapter(
  adapter: StagedUndoStoreAdapter
): void {
  storeAdapter = adapter;
}

function getAdapter(): StagedUndoStoreAdapter {
  if (!storeAdapter) {
    throw new Error("STAGED_UNDO_ADAPTER_UNBOUND");
  }
  return storeAdapter;
}

function runSerializedTimerOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = timerMutationChain.then(fn, fn);
  timerMutationChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function getOrCreateTailBucket<V>(
  outer: Map<string, Map<string, V>>,
  tailRaw: string
): Map<string, V> {
  const tail = tailRaw.trim().toUpperCase();
  let bucket = outer.get(tail);
  if (!bucket) {
    bucket = new Map<string, V>();
    outer.set(tail, bucket);
  }
  return bucket;
}

function removeFromTailBucket<V>(
  outer: Map<string, Map<string, V>>,
  tailRaw: string,
  key: string
): V | undefined {
  const tail = tailRaw.trim().toUpperCase();
  const bucket = outer.get(tail);
  if (!bucket) return undefined;
  const entry = bucket.get(key);
  bucket.delete(key);
  if (bucket.size === 0) {
    outer.delete(tail);
  }
  return entry;
}

export function clearAllStagedSuppressionsForTail(tailRaw: string): void {
  const tail = tailRaw.trim().toUpperCase();
  clearSuppressedTimersForTail(tail);
  stagedTimersByTail.delete(tail);
  stagedLotoByTail.delete(tail);
  stagedCowlsByTail.delete(tail);
}

/**
 * Retains locally suppressed timer / LOTO / cowl records in outbound sync snapshots
 * until their 5s undo window commits, preventing unrelated mid-window edits from
 * prematurely broadcasting an uncommitted delete/reset to CrewRoomDO.
 */
export function retainStagedItemsInOutboundSnapshot(
  ac: AircraftTabRecord,
  snapshot: AircraftSyncedSnapshot
): AircraftSyncedSnapshot {
  const tail = ac.tail.trim().toUpperCase();
  const turnId = ac.turnId ?? "";

  const timerBucket = stagedTimersByTail.get(tail);
  const lotoBucket = stagedLotoByTail.get(tail);
  const cowlBucket = stagedCowlsByTail.get(tail);

  if (!timerBucket?.size && !lotoBucket?.size && !cowlBucket?.size) {
    return snapshot;
  }

  let timers = snapshot.timers ? [...snapshot.timers] : [];
  if (timerBucket && timerBucket.size > 0) {
    for (const entry of timerBucket.values()) {
      if (entry.turnId && turnId && entry.turnId !== turnId) continue;
      entry.syncedMidWindow = true;
      if (
        !timers.some((t) => t.id === entry.timer.id) &&
        timers.length < LIMITS.MAX_AIRCRAFT_TIMERS
      ) {
        timers.push(entry.timer);
      }
    }
    timers = sortAircraftTimers(timers);
  }

  const loto = [...snapshot.loto];
  if (lotoBucket && lotoBucket.size > 0) {
    for (const entry of lotoBucket.values()) {
      if (entry.turnId && turnId && entry.turnId !== turnId) continue;
      entry.syncedMidWindow = true;
      if (!loto.some((i) => i.id === entry.item.id)) {
        const insertAt = Math.min(Math.max(0, entry.index), loto.length);
        loto.splice(insertAt, 0, entry.item);
      }
    }
  }

  const cowlDoorStates: Record<string, CowlDoorState> = {
    ...snapshot.cowlDoorStates
  };
  const cowlDoorMeta: Record<string, SyncedItemAttribution> = {
    ...(snapshot.cowlDoorMeta ?? {})
  };
  const openedHistory = [...snapshot.openedHistory];
  if (cowlBucket && cowlBucket.size > 0) {
    for (const entry of cowlBucket.values()) {
      if (entry.turnId && turnId && entry.turnId !== turnId) continue;
      entry.syncedMidWindow = true;
      if (
        !cowlDoorStates[entry.cardId] ||
        cowlDoorStates[entry.cardId] === "untouched"
      ) {
        cowlDoorStates[entry.cardId] = entry.prevState;
        if (entry.prevMeta) {
          cowlDoorMeta[entry.cardId] = entry.prevMeta;
        }
        if (
          entry.hadOpenedHistory &&
          entry.openedHistoryLabel &&
          !openedHistory.includes(entry.openedHistoryLabel)
        ) {
          openedHistory.push(entry.openedHistoryLabel);
        }
      }
    }
  }

  return {
    ...snapshot,
    timers,
    loto,
    cowlDoorStates,
    cowlDoorMeta,
    openedHistory
  };
}

/**
 * Prevents unrelated inbound peer patches from resurrecting locally staged
 * LOTO deletes or cowl resets mid-countdown while tracking if a remote patch
 * independently omitted a staged item.
 */
export function filterRemotePatchAgainstStagedSuppressions(
  tailRaw: string,
  remotePatch: Partial<AircraftSyncedSnapshot>
): Partial<AircraftSyncedSnapshot> {
  const tail = tailRaw.trim().toUpperCase();
  const timerBucket = stagedTimersByTail.get(tail);
  const lotoBucket = stagedLotoByTail.get(tail);
  const cowlBucket = stagedCowlsByTail.get(tail);

  if (timerBucket && Array.isArray(remotePatch.timers)) {
    const remoteTimerIds = new Set(remotePatch.timers.map((t) => t?.id));
    for (const entry of timerBucket.values()) {
      if (!remoteTimerIds.has(entry.timer.id)) {
        entry.syncedMidWindow = true;
      }
    }
  }

  if (!lotoBucket?.size && !cowlBucket?.size) {
    return remotePatch;
  }

  let nextLoto = remotePatch.loto;
  if (lotoBucket && lotoBucket.size > 0 && Array.isArray(remotePatch.loto)) {
    const remoteIds = new Set(remotePatch.loto.map((i) => i?.id));
    for (const entry of lotoBucket.values()) {
      if (!remoteIds.has(entry.item.id)) {
        entry.syncedMidWindow = true;
      }
    }
    nextLoto = remotePatch.loto.filter((i) => !lotoBucket.has(i.id));
  }

  let nextCowlStates = remotePatch.cowlDoorStates;
  let nextCowlMeta = remotePatch.cowlDoorMeta;
  let nextOpenedHistory = remotePatch.openedHistory;
  if (cowlBucket && cowlBucket.size > 0) {
    if (remotePatch.cowlDoorStates) {
      const copyStates: Record<string, CowlDoorState> = {
        ...remotePatch.cowlDoorStates
      };
      for (const entry of cowlBucket.values()) {
        if (!copyStates[entry.cardId] || copyStates[entry.cardId] === "untouched") {
          entry.syncedMidWindow = true;
        }
        delete copyStates[entry.cardId];
      }
      nextCowlStates = copyStates;
    }
    if (remotePatch.cowlDoorMeta) {
      const copyMeta: Record<string, SyncedItemAttribution> = {
        ...remotePatch.cowlDoorMeta
      };
      for (const cardId of cowlBucket.keys()) {
        delete copyMeta[cardId];
      }
      nextCowlMeta = copyMeta;
    }
    if (Array.isArray(remotePatch.openedHistory)) {
      const suppressedLabels = new Set(
        Array.from(cowlBucket.values())
          .map((e) => e.openedHistoryLabel)
          .filter(Boolean)
      );
      if (suppressedLabels.size > 0) {
        nextOpenedHistory = remotePatch.openedHistory.filter(
          (lbl) => !suppressedLabels.has(lbl)
        );
      }
    }
  }

  return {
    ...remotePatch,
    ...(nextLoto !== undefined ? { loto: nextLoto } : {}),
    ...(nextCowlStates !== undefined ? { cowlDoorStates: nextCowlStates } : {}),
    ...(nextCowlMeta !== undefined ? { cowlDoorMeta: nextCowlMeta } : {}),
    ...(nextOpenedHistory !== undefined
      ? { openedHistory: nextOpenedHistory }
      : {})
  };
}

export async function stageAircraftTimerDelete(
  aircraftId: string,
  timerId: string
): Promise<{
  readonly timer: AircraftTimer;
  readonly tail: string;
  readonly turnId: string;
} | null> {
  return runSerializedTimerOp(async () => {
    const { getById, persistTab } = getAdapter();
    const ac = getById(aircraftId);
    const target = ac?.timers.find((t) => t.id === timerId);
    if (!ac || !target) return null;
    const turnId = ac.turnId ?? "";
    stageSuppressedTimerId(ac.tail, timerId);
    getOrCreateTailBucket(stagedTimersByTail, ac.tail).set(timerId, {
      timer: target,
      turnId,
      syncedMidWindow: false
    });
    await persistTab(
      { ...ac, timers: ac.timers.filter((t) => t.id !== timerId) },
      "timer_delete_staged",
      false
    );
    return { timer: target, tail: ac.tail, turnId };
  });
}

function getSameTurnTab(
  aircraftId: string,
  expectedTurnId: string
): AircraftTabRecord | null {
  const latest = getAdapter().getById(aircraftId);
  if (
    !latest ||
    (expectedTurnId && latest.turnId && latest.turnId !== expectedTurnId)
  ) {
    return null;
  }
  return latest;
}

function stampTab(ac: AircraftTabRecord): AircraftTabRecord {
  const now = Date.now();
  return { ...ac, lastActionAt: now, updatedAt: now };
}

export async function restoreStagedAircraftTimer(
  aircraftId: string,
  expectedTurnId: string,
  tailRaw: string,
  timer: AircraftTimer
): Promise<boolean> {
  return runSerializedTimerOp(async () => {
    const { persistTab } = getAdapter();
    unstageSuppressedTimerId(tailRaw, timer.id);
    const staged = removeFromTailBucket(stagedTimersByTail, tailRaw, timer.id);
    const ac = getSameTurnTab(aircraftId, expectedTurnId);
    if (!ac) return false;
    if (ac.timers.some((t) => t.id === timer.id)) return true;
    if (ac.timers.length >= LIMITS.MAX_AIRCRAFT_TIMERS) {
      showToast("MAXIMUM 5 TIMERS PER AIRCRAFT — COULD NOT RESTORE", "info");
      return false;
    }
    await persistTab(
      { ...ac, timers: sortAircraftTimers([...ac.timers, timer]) },
      "timer_delete_undone",
      Boolean(staged?.syncedMidWindow)
    );
    return true;
  });
}

export async function commitStagedAircraftTimerDelete(
  aircraftId: string,
  expectedTurnId: string,
  tailRaw: string,
  timerId: string
): Promise<void> {
  return runSerializedTimerOp(async () => {
    const { persistTab } = getAdapter();
    unstageSuppressedTimerId(tailRaw, timerId);
    removeFromTailBucket(stagedTimersByTail, tailRaw, timerId);
    const ac = getSameTurnTab(aircraftId, expectedTurnId);
    if (!ac) return;
    recordDurableOutboxDeletedIds(ac.tail, ac.stationIcao, ac.turnId ?? "", {
      timers: [timerId]
    });
    await persistTab(
      stampTab({ ...ac, timers: ac.timers.filter((t) => t.id !== timerId) }),
      "timer_deleted",
      true
    );
  });
}

export async function stageAircraftLotoDeleteWithUndo(
  aircraftId: string,
  lotoId: string
): Promise<boolean> {
  const { getById, persistTab } = getAdapter();
  const ac = getById(aircraftId);
  const idx = ac ? ac.loto.findIndex((i) => i.id === lotoId) : -1;
  if (!ac || idx === -1) return false;

  const item = ac.loto[idx]!;
  const tail = ac.tail;
  const expectedTurnId = ac.turnId ?? "";
  getOrCreateTailBucket(stagedLotoByTail, tail).set(item.id, {
    item,
    index: idx,
    turnId: expectedTurnId,
    syncedMidWindow: false
  });

  await persistTab(
    { ...ac, loto: ac.loto.filter((i) => i.id !== lotoId) },
    "loto_delete_staged",
    false
  );

  showGlobalUndoToast({
    actionLabel: "REMOVING",
    itemTitle: item.location
      ? `${item.location} — ${item.description}`
      : item.description || "LOTO ITEM",
    originTailId: aircraftId,
    onCommit: async () => {
      removeFromTailBucket(stagedLotoByTail, tail, item.id);
      const latest = getSameTurnTab(aircraftId, expectedTurnId);
      if (!latest) return;
      recordDurableOutboxDeletedIds(
        latest.tail,
        latest.stationIcao,
        latest.turnId ?? "",
        { loto: [item.id] }
      );
      await persistTab(
        stampTab({ ...latest, loto: latest.loto.filter((i) => i.id !== item.id) }),
        "loto_deleted",
        true
      );
    },
    onUndo: async () => {
      const staged = removeFromTailBucket(stagedLotoByTail, tail, item.id);
      const latest = getSameTurnTab(aircraftId, expectedTurnId);
      if (!latest || latest.loto.some((i) => i.id === item.id)) return;
      const restoredList = [...latest.loto];
      restoredList.splice(Math.min(Math.max(0, idx), restoredList.length), 0, item);
      await persistTab(
        { ...latest, loto: restoredList },
        "loto_delete_undone",
        Boolean(staged?.syncedMidWindow)
      );
    }
  });
  return true;
}

export async function stageAircraftCowlResetWithUndo(
  aircraftId: string,
  cardId: string
): Promise<boolean> {
  const { getById, persistTab } = getAdapter();
  const ac = getById(aircraftId);
  if (!ac) return false;
  const target = getResolvedAircraftCowlCards(ac).find((v) => v.card.id === cardId);
  const prevState = ac.cowlDoorStates[cardId] ?? "untouched";
  if (!target || prevState === "untouched") return false;

  const tail = ac.tail;
  const expectedTurnId = ac.turnId ?? "";
  const prevMeta = ac.cowlDoorMeta[cardId];
  const hadOpenedHistory = ac.openedHistory.includes(target.card.fullLabel);

  getOrCreateTailBucket(stagedCowlsByTail, tail).set(cardId, {
    cardId,
    prevState,
    prevMeta,
    openedHistoryLabel: target.card.fullLabel,
    hadOpenedHistory,
    turnId: expectedTurnId,
    syncedMidWindow: false
  });

  const resetNow = applyCowlDoorCardReset(ac, cardId);
  await persistTab(
    {
      ...ac,
      cowlDoorStates: resetNow.nextStates,
      cowlDoorMeta: resetNow.nextMeta,
      openedHistory: resetNow.nextOpenedHistory
    },
    "cowl_reset_staged",
    false
  );

  showGlobalUndoToast({
    actionLabel: "RESETTING",
    itemTitle: target.card.fullLabel,
    originTailId: aircraftId,
    onCommit: async () => {
      removeFromTailBucket(stagedCowlsByTail, tail, cardId);
      const latest = getSameTurnTab(aircraftId, expectedTurnId);
      if (!latest) return;
      const now = Date.now();
      recordDurableOutboxDeletedIds(
        latest.tail,
        latest.stationIcao,
        latest.turnId ?? "",
        { cowls: { [cardId]: now } }
      );
      const r = applyCowlDoorCardReset(latest, cardId);
      await persistTab(
        stampTab({
          ...latest,
          cowlDoorStates: r.nextStates,
          cowlDoorMeta: r.nextMeta,
          openedHistory: r.nextOpenedHistory
        }),
        "cowl_reset",
        true
      );
    },
    onUndo: async () => {
      const staged = removeFromTailBucket(stagedCowlsByTail, tail, cardId);
      const latest = getSameTurnTab(aircraftId, expectedTurnId);
      if (!latest) return;
      await persistTab(
        {
          ...latest,
          cowlDoorStates: { ...latest.cowlDoorStates, [cardId]: prevState },
          cowlDoorMeta: {
            ...latest.cowlDoorMeta,
            ...(prevMeta ? { [cardId]: prevMeta } : {})
          },
          openedHistory:
            hadOpenedHistory && !latest.openedHistory.includes(target.card.fullLabel)
              ? [...latest.openedHistory, target.card.fullLabel]
              : latest.openedHistory
        },
        "cowl_reset_undone",
        Boolean(staged?.syncedMidWindow)
      );
    }
  });
  return true;
}

export async function stageAircraftPhotoDeleteWithUndo(
  aircraftId: string,
  photoId: string
): Promise<boolean> {
  const { getById, persistTab } = getAdapter();
  const ac = getById(aircraftId);
  const idx = ac ? ac.photos.findIndex((p) => p.id === photoId) : -1;
  if (!ac || idx === -1) return false;

  const meta: LocalPhotoMeta = ac.photos[idx]!;
  const expectedTurnId = ac.turnId ?? "";

  await persistTab(
    { ...ac, photos: ac.photos.filter((p) => p.id !== photoId), updatedAt: Date.now() },
    "ac_photo_delete_staged",
    false
  );

  showGlobalUndoToast({
    actionLabel: "REMOVING",
    itemTitle: "RAMP PHOTO",
    originTailId: aircraftId,
    onCommit: async () => {
      await removeAircraftPhotoBinary(meta).catch(() => {});
    },
    onUndo: async () => {
      const latest = getSameTurnTab(aircraftId, expectedTurnId);
      if (!latest) {
        await removeAircraftPhotoBinary(meta).catch(() => {});
        return;
      }
      if (latest.photos.some((p) => p.id === meta.id)) return;
      const restored = [...latest.photos];
      restored.splice(Math.min(Math.max(0, idx), restored.length), 0, meta);
      await persistTab(
        { ...latest, photos: restored, updatedAt: Date.now() },
        "ac_photo_delete_undone",
        false
      );
    }
  });
  return true;
}

export function stageDeferredAircraftTaskLoad(
  aircraftId: string,
  template: TaskTemplateRecord
): boolean {
  const { getById, persistTab } = getAdapter();
  const ac = getById(aircraftId);
  if (!ac) return false;
  const expectedTurnId = ac.turnId ?? "";

  showGlobalUndoToast({
    actionLabel: "LOADING",
    itemTitle: template.title,
    originTailId: aircraftId,
    onCommit: async () => {
      const latest = getSameTurnTab(aircraftId, expectedTurnId);
      if (!latest) return;
      await persistTab(
        buildTaskAppliedTab(latest, template, getActorStamp(), Date.now()),
        "task_applied",
        true
      );
    },
    onUndo: () => {}
  });
  return true;
}
