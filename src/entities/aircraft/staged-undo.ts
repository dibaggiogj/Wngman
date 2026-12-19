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
import {
  nextMonotonicCowlKeyTs,
  type AircraftDeletedIdsInput
} from "@entities/aircraft/outbox-merge";
import { removeAircraftPhotoBinary } from "@entities/aircraft/store-helpers";
import {
  clearSuppressedTimersForTail,
  stageSuppressedTimerId,
  unstageSuppressedTimerId
} from "@entities/aircraft/timers-attribution";
import { LIMITS } from "@shared/config/constants";
import { showToast } from "@shared/ui/toast-modal";
import { dismissGlobalUndoWithoutCommit, showGlobalUndoToast } from "@shared/ui/undo-toast";

export type AircraftTabMutationResult =
  | AircraftTabRecord
  | { readonly tab: AircraftTabRecord; readonly deletedIds?: AircraftDeletedIdsInput }
  | null;

export interface StagedUndoStoreAdapter {
  readonly getById: (aircraftId: string) => AircraftTabRecord | undefined;
  readonly persistTab: (
    aircraftId: string,
    updater: (latest: AircraftTabRecord) => AircraftTabMutationResult,
    reason: string,
    broadcastSync?: boolean
  ) => Promise<AircraftTabRecord | null>;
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
  readonly token: number;
  readonly prevState: CowlDoorState;
  readonly prevMeta: SyncedItemAttribution | undefined;
  readonly openedHistoryLabel: string;
  readonly hadOpenedHistory: boolean;
  readonly turnId: string;
  syncedMidWindow: boolean;
}

let storeAdapter: StagedUndoStoreAdapter | null = null;
let stagedCowlSeq = 0;
let activeToastCowlToken = 0;

const stagedTimersByTail = new Map<string, Map<string, StagedTimerEntry>>();
const stagedLotoByTail = new Map<string, Map<string, StagedLotoEntry>>();
const stagedCowlsByTail = new Map<string, Map<string, StagedCowlEntry>>();

export function bindStagedUndoStoreAdapter(adapter: StagedUndoStoreAdapter): void {
  storeAdapter = adapter;
}

export function getStagedUndoAdapter(): StagedUndoStoreAdapter {
  if (!storeAdapter) throw new Error("STAGED_UNDO_ADAPTER_UNBOUND");
  return storeAdapter;
}

const norm = (s: string): string => s.trim().toUpperCase();

function getOrCreateTailBucket<V>(
  outer: Map<string, Map<string, V>>,
  tailRaw: string
): Map<string, V> {
  const tail = norm(tailRaw);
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
  const tail = norm(tailRaw);
  const bucket = outer.get(tail);
  if (!bucket) return undefined;
  const entry = bucket.get(key);
  bucket.delete(key);
  if (bucket.size === 0) outer.delete(tail);
  return entry;
}

export function clearAllStagedSuppressionsForTail(tailRaw: string): void {
  const tail = norm(tailRaw);
  clearSuppressedTimersForTail(tail);
  stagedTimersByTail.delete(tail);
  stagedLotoByTail.delete(tail);
  stagedCowlsByTail.delete(tail);
}

export function cancelStagedAircraftCowlReset(
  tailRaw: string,
  aircraftId: string,
  cardIds: readonly string[]
): void {
  const tail = norm(tailRaw);
  const bucket = stagedCowlsByTail.get(tail);
  if (!bucket) return;
  for (const id of cardIds) {
    const removed = id ? bucket.get(id) : undefined;
    if (!removed) continue;
    bucket.delete(id);
    if (removed.token === activeToastCowlToken) {
      activeToastCowlToken = 0;
      dismissGlobalUndoWithoutCommit(aircraftId);
    }
  }
  if (bucket.size === 0) stagedCowlsByTail.delete(tail);
}

/**
 * Retains locally suppressed timer / LOTO / cowl records in outbound sync snapshots
 * until their 5s undo window commits, preventing unrelated mid-window edits from
 * prematurely broadcasting an uncommitted delete/reset to CrewRoomDO.
 */
const insertClamped = <T>(arr: readonly T[], idx: number, item: T): T[] => {
  const copy = [...arr];
  copy.splice(Math.min(Math.max(0, idx), copy.length), 0, item);
  return copy;
};

export function retainStagedItemsInOutboundSnapshot(
  ac: AircraftTabRecord,
  snapshot: AircraftSyncedSnapshot
): AircraftSyncedSnapshot {
  const tail = norm(ac.tail);
  const turnId = ac.turnId ?? "";
  const matchTurn = (entryTurn: string): boolean => !entryTurn || !turnId || entryTurn === turnId;

  const timerBucket = stagedTimersByTail.get(tail);
  const lotoBucket = stagedLotoByTail.get(tail);
  const cowlBucket = stagedCowlsByTail.get(tail);

  if (!timerBucket?.size && !lotoBucket?.size && !cowlBucket?.size) return snapshot;

  let timers = snapshot.timers ? [...snapshot.timers] : [];
  if (timerBucket?.size) {
    for (const entry of timerBucket.values()) {
      if (!matchTurn(entry.turnId)) continue;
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

  let loto = [...snapshot.loto];
  if (lotoBucket?.size) {
    for (const entry of lotoBucket.values()) {
      if (!matchTurn(entry.turnId)) continue;
      entry.syncedMidWindow = true;
      if (!loto.some((i) => i.id === entry.item.id))
        loto = insertClamped(loto, entry.index, entry.item);
    }
  }

  const cowlDoorStates: Record<string, CowlDoorState> = { ...snapshot.cowlDoorStates };
  const cowlDoorMeta: Record<string, SyncedItemAttribution> = { ...(snapshot.cowlDoorMeta ?? {}) };
  const openedHistory = [...snapshot.openedHistory];
  if (cowlBucket?.size) {
    for (const [cardId, entry] of cowlBucket.entries()) {
      if (!matchTurn(entry.turnId)) continue;
      entry.syncedMidWindow = true;
      if (!cowlDoorStates[cardId] || cowlDoorStates[cardId] === "untouched") {
        cowlDoorStates[cardId] = entry.prevState;
        if (entry.prevMeta) cowlDoorMeta[cardId] = entry.prevMeta;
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

  return { ...snapshot, timers, loto, cowlDoorStates, cowlDoorMeta, openedHistory };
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
  const tail = norm(tailRaw);
  const timerBucket = stagedTimersByTail.get(tail);
  const lotoBucket = stagedLotoByTail.get(tail);
  const cowlBucket = stagedCowlsByTail.get(tail);

  if (timerBucket && Array.isArray(remotePatch.timers)) {
    const remoteTimerIds = new Set(remotePatch.timers.map((t) => t?.id));
    for (const entry of timerBucket.values()) {
      if (!remoteTimerIds.has(entry.timer.id)) entry.syncedMidWindow = true;
    }
  }

  if (!lotoBucket?.size && !cowlBucket?.size) return remotePatch;

  const out: { -readonly [K in keyof AircraftSyncedSnapshot]?: AircraftSyncedSnapshot[K] } = {
    ...remotePatch
  };
  if (lotoBucket?.size && Array.isArray(remotePatch.loto)) {
    const remoteIds = new Set(remotePatch.loto.map((i) => i?.id));
    for (const entry of lotoBucket.values()) {
      if (!remoteIds.has(entry.item.id)) entry.syncedMidWindow = true;
    }
    out.loto = remotePatch.loto.filter((i) => !lotoBucket.has(i.id));
  }

  if (cowlBucket?.size) {
    if (remotePatch.cowlDoorStates) {
      const copyStates: Record<string, CowlDoorState> = { ...remotePatch.cowlDoorStates };
      for (const [cardId, entry] of cowlBucket.entries()) {
        if (!copyStates[cardId] || copyStates[cardId] === "untouched") {
          entry.syncedMidWindow = true;
        }
        delete copyStates[cardId];
      }
      out.cowlDoorStates = copyStates;
    }
    if (remotePatch.cowlDoorMeta) {
      const copyMeta: Record<string, SyncedItemAttribution> = { ...remotePatch.cowlDoorMeta };
      for (const cardId of cowlBucket.keys()) delete copyMeta[cardId];
      out.cowlDoorMeta = copyMeta;
    }
    if (Array.isArray(remotePatch.openedHistory)) {
      const suppressed = new Set(
        Array.from(cowlBucket.values(), (e) => e.openedHistoryLabel).filter(Boolean)
      );
      if (suppressed.size > 0) {
        out.openedHistory = remotePatch.openedHistory.filter((lbl) => !suppressed.has(lbl));
      }
    }
  }
  return out;
}

const getAdapter = getStagedUndoAdapter;

export async function stageAircraftTimerDelete(
  aircraftId: string,
  timerId: string
): Promise<{
  readonly timer: AircraftTimer;
  readonly tail: string;
  readonly turnId: string;
} | null> {
  const box: {
    v: { readonly timer: AircraftTimer; readonly tail: string; readonly turnId: string } | null;
  } = {
    v: null
  };
  await getAdapter().persistTab(
    aircraftId,
    (ac) => {
      const timer = ac.timers.find((t) => t.id === timerId);
      if (!timer) return null;
      const turnId = ac.turnId ?? "";
      stageSuppressedTimerId(ac.tail, timerId);
      getOrCreateTailBucket(stagedTimersByTail, ac.tail).set(timerId, {
        timer,
        turnId,
        syncedMidWindow: false
      });
      box.v = { timer, tail: ac.tail, turnId };
      return { ...ac, timers: ac.timers.filter((t) => t.id !== timerId) };
    },
    "timer_delete_staged",
    false
  );
  return box.v;
}

const isSameTurn = (ac: AircraftTabRecord, expectedTurnId: string): boolean =>
  !expectedTurnId || !ac.turnId || ac.turnId === expectedTurnId;

export async function restoreStagedAircraftTimer(
  aircraftId: string,
  expectedTurnId: string,
  tailRaw: string,
  timer: AircraftTimer
): Promise<boolean> {
  const { getById, persistTab } = getAdapter();
  unstageSuppressedTimerId(tailRaw, timer.id);
  const staged = removeFromTailBucket(stagedTimersByTail, tailRaw, timer.id);
  let outcome = false;
  await persistTab(
    aircraftId,
    (ac) => {
      if (!isSameTurn(ac, expectedTurnId)) return null;
      if (ac.timers.some((t) => t.id === timer.id)) {
        outcome = true;
        return null;
      }
      if (ac.timers.length >= LIMITS.MAX_AIRCRAFT_TIMERS) {
        showToast("MAXIMUM 5 TIMERS PER AIRCRAFT — COULD NOT RESTORE", "info");
        return null;
      }
      outcome = true;
      return { ...ac, timers: sortAircraftTimers([...ac.timers, timer]) };
    },
    "timer_delete_undone",
    Boolean(staged?.syncedMidWindow)
  );
  return Boolean(outcome || getById(aircraftId)?.timers.some((t) => t.id === timer.id));
}

export async function commitStagedAircraftTimerDelete(
  aircraftId: string,
  expectedTurnId: string,
  tailRaw: string,
  timerId: string
): Promise<void> {
  unstageSuppressedTimerId(tailRaw, timerId);
  removeFromTailBucket(stagedTimersByTail, tailRaw, timerId);
  await getAdapter().persistTab(
    aircraftId,
    (ac) => {
      if (!isSameTurn(ac, expectedTurnId)) return null;
      const now = Date.now();
      return {
        tab: {
          ...ac,
          timers: ac.timers.filter((t) => t.id !== timerId),
          lastActionAt: now,
          updatedAt: now
        },
        deletedIds: { timers: [timerId] }
      };
    },
    "timer_deleted",
    true
  );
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
    aircraftId,
    (cur) => ({ ...cur, loto: cur.loto.filter((i) => i.id !== lotoId) }),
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
      await persistTab(
        aircraftId,
        (latest) => {
          if (!isSameTurn(latest, expectedTurnId)) return null;
          const now = Date.now();
          return {
            tab: {
              ...latest,
              loto: latest.loto.filter((i) => i.id !== item.id),
              lastActionAt: now,
              updatedAt: now
            },
            deletedIds: { loto: [item.id] }
          };
        },
        "loto_deleted",
        true
      );
    },
    onUndo: async () => {
      const staged = removeFromTailBucket(stagedLotoByTail, tail, item.id);
      await persistTab(
        aircraftId,
        (latest) =>
          isSameTurn(latest, expectedTurnId) && !latest.loto.some((i) => i.id === item.id)
            ? { ...latest, loto: insertClamped(latest.loto, idx, item) }
            : null,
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
  const { persistTab } = getAdapter();
  const box: { v: StagedCowlEntry | null } = { v: null };
  await persistTab(
    aircraftId,
    (ac) => {
      const target = getResolvedAircraftCowlCards(ac).find((v) => v.card.id === cardId);
      const prevState = ac.cowlDoorStates[cardId] ?? "untouched";
      if (!target || prevState === "untouched") return null;
      const entry: StagedCowlEntry = {
        token: ++stagedCowlSeq,
        prevState,
        prevMeta: ac.cowlDoorMeta[cardId],
        openedHistoryLabel: target.card.fullLabel,
        hadOpenedHistory: ac.openedHistory.includes(target.card.fullLabel),
        turnId: ac.turnId ?? "",
        syncedMidWindow: false
      };
      getOrCreateTailBucket(stagedCowlsByTail, ac.tail).set(cardId, entry);
      box.v = entry;
      const r = applyCowlDoorCardReset(ac, cardId);
      return {
        ...ac,
        cowlDoorStates: r.nextStates,
        cowlDoorMeta: r.nextMeta,
        openedHistory: r.nextOpenedHistory
      };
    },
    "cowl_reset_staged",
    false
  );
  const staged = box.v;
  if (!staged) return false;
  const tail = getAdapter().getById(aircraftId)?.tail ?? "";
  activeToastCowlToken = staged.token;
  const popStaged = (): StagedCowlEntry | null => {
    if (activeToastCowlToken === staged.token) activeToastCowlToken = 0;
    const cur = stagedCowlsByTail.get(norm(tail))?.get(cardId);
    if (cur?.token !== staged.token) return null;
    removeFromTailBucket(stagedCowlsByTail, tail, cardId);
    return cur;
  };
  const canApply = (latest: AircraftTabRecord): boolean =>
    isSameTurn(latest, staged.turnId) &&
    (latest.cowlDoorStates[cardId] ?? "untouched") === "untouched";

  showGlobalUndoToast({
    actionLabel: "RESETTING",
    itemTitle: staged.openedHistoryLabel,
    originTailId: aircraftId,
    onCommit: async () => {
      if (!popStaged()) return;
      await persistTab(
        aircraftId,
        (latest) => {
          if (!canApply(latest)) return null;
          const now = nextMonotonicCowlKeyTs(
            latest,
            [cardId],
            Math.max(Date.now(), Number(staged.prevMeta?.updatedAt) || 0)
          );
          const r = applyCowlDoorCardReset(latest, cardId);
          return {
            tab: {
              ...latest,
              cowlDoorStates: r.nextStates,
              cowlDoorMeta: r.nextMeta,
              openedHistory: r.nextOpenedHistory,
              lastActionAt: now,
              updatedAt: now
            },
            deletedIds: { cowls: { [cardId]: now } }
          };
        },
        "cowl_reset",
        true
      );
    },
    onUndo: async () => {
      const curStaged = popStaged();
      if (!curStaged) return;
      await persistTab(
        aircraftId,
        (latest) => {
          if (!canApply(latest)) return null;
          const meta =
            curStaged.syncedMidWindow && staged.prevMeta
              ? { ...staged.prevMeta, updatedAt: nextMonotonicCowlKeyTs(latest, [cardId]) }
              : staged.prevMeta;
          return {
            ...latest,
            cowlDoorStates: { ...latest.cowlDoorStates, [cardId]: staged.prevState },
            cowlDoorMeta: { ...latest.cowlDoorMeta, ...(meta ? { [cardId]: meta } : {}) },
            openedHistory:
              staged.hadOpenedHistory && !latest.openedHistory.includes(staged.openedHistoryLabel)
                ? [...latest.openedHistory, staged.openedHistoryLabel]
                : latest.openedHistory
          };
        },
        "cowl_reset_undone",
        curStaged.syncedMidWindow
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
  const meta = ac.photos[idx]!;
  const expectedTurnId = ac.turnId ?? "";
  await persistTab(
    aircraftId,
    (cur) => ({
      ...cur,
      photos: cur.photos.filter((p) => p.id !== photoId),
      updatedAt: Date.now()
    }),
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
      const saved = await persistTab(
        aircraftId,
        (latest) =>
          !isSameTurn(latest, expectedTurnId)
            ? null
            : latest.photos.some((p) => p.id === meta.id)
              ? latest
              : {
                  ...latest,
                  photos: insertClamped(latest.photos, idx, meta),
                  updatedAt: Date.now()
                },
        "ac_photo_delete_undone",
        false
      );
      if (!saved) await removeAircraftPhotoBinary(meta).catch(() => {});
    }
  });
  return true;
}
