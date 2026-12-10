import {
  cleanMechanicCallsign,
  getSuppressedTimerIdsForTail,
  sanitizeAircraftTimers,
  sanitizeCowlDoorMetaMap,
  type AircraftTimer,
  type SyncedItemAttribution
} from "@entities/aircraft/timers-attribution";
import {
  sortChecklistNotes,
  type ChecklistNoteItem
} from "@entities/home-workspace/store";
import {
  normalizeAircraftArea,
  normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason
} from "@entities/live-board/model";
import { IDB_STORES } from "@shared/config/constants";
import {
  normalizeFleetCode,
  type DoorCardDefinition
} from "@shared/config/fleets";
import { onAppEvent } from "@shared/lib/events";
import { idbGet, idbPut } from "@shared/storage/idb";
import type {
  AircraftLotoItem,
  AircraftSyncedSnapshot,
  AircraftTabRecord,
  CowlDoorState
} from "./model";

export const OUTBOX_PREFS_KEY = "ac_sync_outbox_v1";
const MAX_CLIENT_TOMBSTONES = 128;

export interface AircraftDeletedIds {
  readonly loto: readonly string[];
  readonly timers: readonly string[];
  readonly notes: readonly string[];
  readonly cowls: Readonly<Record<string, number>>;
}

export interface AircraftDeletedIdsInput {
  readonly loto?: readonly string[];
  readonly timers?: readonly string[];
  readonly notes?: readonly string[];
  readonly cowls?: Readonly<Record<string, number>>;
}

export interface DurablePendingCloseout {
  readonly tail: string;
  readonly stationIcao: string;
  readonly turnId: string;
  readonly actorName: string;
  readonly closedAt: number;
}

export interface DurableTailOutboxEntry {
  readonly tail: string;
  readonly stationIcao: string;
  readonly turnId: string;
  readonly mutationSeq: number;
  readonly dirtyPatch?: AircraftSyncedSnapshot;
  readonly deletedIds: AircraftDeletedIds;
  readonly pendingCloseout?: DurablePendingCloseout;
  readonly updatedAt: number;
}

interface OutboxIdbRecord {
  readonly key: typeof OUTBOX_PREFS_KEY;
  readonly entries: Readonly<Record<string, DurableTailOutboxEntry>>;
}

const outboxByTail = new Map<string, DurableTailOutboxEntry>();
let outboxLoaded = false;
let outboxLoadPromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();

export function clearAircraftOutboxMemory(): void {
  outboxByTail.clear();
  outboxLoaded = true;
  outboxLoadPromise = null;
}

onAppEvent("storage_reset_pre_teardown", () => {
  clearAircraftOutboxMemory();
});

function emptyDeletedIds(): AircraftDeletedIds {
  return { loto: [], timers: [], notes: [], cowls: {} };
}

function isProtoKey(k: string): boolean {
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

function mergeIdArrays(
  base: readonly string[],
  delta: readonly string[] | undefined
): readonly string[] {
  if (!delta || delta.length === 0) return base;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...base, ...delta]) {
    const clean = id.trim().slice(0, 64);
    if (clean && !isProtoKey(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(-MAX_CLIENT_TOMBSTONES);
}

function mergeClientDeletedIds(
  base: AircraftDeletedIds,
  delta?: AircraftDeletedIdsInput
): AircraftDeletedIds {
  if (!delta) return base;
  const cowls: Record<string, number> = {};
  for (const [k, ts] of Object.entries(base.cowls)) {
    if (!isProtoKey(k) && ts > 0) cowls[k] = ts;
  }
  for (const [k, ts] of Object.entries(delta.cowls ?? {})) {
    const clean = k.trim().slice(0, 48);
    if (clean && !isProtoKey(clean) && Number.isFinite(ts) && ts > 0) {
      cowls[clean] = Math.max(cowls[clean] ?? 0, Math.floor(ts));
    }
  }
  return {
    loto: mergeIdArrays(base.loto, delta.loto),
    timers: mergeIdArrays(base.timers, delta.timers),
    notes: mergeIdArrays(base.notes, delta.notes),
    cowls
  };
}

function scheduleOutboxPersist(): void {
  const snapshotEntries: Record<string, DurableTailOutboxEntry> = {};
  for (const [tail, entry] of outboxByTail.entries()) {
    if (!isProtoKey(tail)) snapshotEntries[tail] = entry;
  }
  const run = async (): Promise<void> => {
    try {
      const record: OutboxIdbRecord = {
        key: OUTBOX_PREFS_KEY,
        entries: snapshotEntries
      };
      await idbPut(IDB_STORES.PROFILE_PREFS, record);
    } catch {
      // Ignore IDB transient write failures during teardown
    }
  };
  persistChain = persistChain.then(run, run);
}

export async function loadDurableAircraftOutbox(): Promise<void> {
  if (outboxLoaded) return;
  if (outboxLoadPromise) return outboxLoadPromise;
  outboxLoadPromise = (async () => {
    try {
      const stored = await idbGet<OutboxIdbRecord>(
        IDB_STORES.PROFILE_PREFS,
        OUTBOX_PREFS_KEY
      );
      if (stored?.entries && typeof stored.entries === "object") {
        for (const [rawTail, entry] of Object.entries(stored.entries)) {
          const tail = rawTail.trim().toUpperCase();
          if (!tail || isProtoKey(tail) || !entry || outboxByTail.has(tail)) {
            continue;
          }
          outboxByTail.set(tail, {
            ...entry,
            tail,
            deletedIds: entry.deletedIds ?? emptyDeletedIds()
          });
        }
      }
    } catch {
      // Fall back to clean memory map if IDB unavailable
    } finally {
      outboxLoaded = true;
      outboxLoadPromise = null;
    }
  })();
  return outboxLoadPromise;
}

export function getDurableOutboxEntry(
  tailRaw: string
): DurableTailOutboxEntry | undefined {
  return outboxByTail.get(tailRaw.trim().toUpperCase());
}

export function hasDirtyOutboxForTail(tailRaw: string): boolean {
  const entry = outboxByTail.get(tailRaw.trim().toUpperCase());
  return Boolean(entry?.dirtyPatch || entry?.pendingCloseout);
}

export function hasAnyDurableOutboxPending(): boolean {
  for (const entry of outboxByTail.values()) {
    if (entry.dirtyPatch || entry.pendingCloseout) return true;
  }
  return false;
}

export function getAllDirtyDurableOutboxPatches(): readonly DurableTailOutboxEntry[] {
  return Array.from(outboxByTail.values()).filter((e) =>
    Boolean(e.dirtyPatch)
  );
}

export function getAllPendingDurableCloseouts(): readonly DurablePendingCloseout[] {
  return Array.from(outboxByTail.values())
    .map((e) => e.pendingCloseout)
    .filter((c): c is DurablePendingCloseout => Boolean(c));
}

export function recordDurableOutboxDeletedIds(
  tailRaw: string,
  stationIcao: string,
  turnId: string,
  delta: AircraftDeletedIdsInput
): void {
  const tail = tailRaw.trim().toUpperCase();
  if (!tail || isProtoKey(tail)) return;
  const prev = outboxByTail.get(tail);
  const sameTurn = !prev || !prev.turnId || !turnId || prev.turnId === turnId;
  const baseDeleted = sameTurn && prev ? prev.deletedIds : emptyDeletedIds();
  const next: DurableTailOutboxEntry = {
    tail,
    stationIcao: stationIcao || prev?.stationIcao || "KDAL",
    turnId: turnId || prev?.turnId || "",
    mutationSeq: (prev?.mutationSeq ?? 0) + 1,
    ...(sameTurn && prev?.dirtyPatch ? { dirtyPatch: prev.dirtyPatch } : {}),
    deletedIds: mergeClientDeletedIds(baseDeleted, delta),
    ...(prev?.pendingCloseout ? { pendingCloseout: prev.pendingCloseout } : {}),
    updatedAt: Date.now()
  };
  outboxByTail.set(tail, next);
  scheduleOutboxPersist();
}

export function recordDurableOutboxPatch(
  snapshot: AircraftSyncedSnapshot,
  delta?: AircraftDeletedIdsInput
): DurableTailOutboxEntry {
  const tail = snapshot.tail.trim().toUpperCase();
  const turnId = (snapshot.turnId ?? "").trim();
  const prev = outboxByTail.get(tail);
  const sameTurn = !prev || !prev.turnId || !turnId || prev.turnId === turnId;
  const baseDeleted = sameTurn && prev ? prev.deletedIds : emptyDeletedIds();
  const next: DurableTailOutboxEntry = {
    tail,
    stationIcao: snapshot.stationIcao || prev?.stationIcao || "KDAL",
    turnId,
    mutationSeq: (prev?.mutationSeq ?? 0) + 1,
    dirtyPatch: snapshot,
    deletedIds: mergeClientDeletedIds(baseDeleted, delta),
    ...(sameTurn && prev?.pendingCloseout
      ? { pendingCloseout: prev.pendingCloseout }
      : {}),
    updatedAt: Date.now()
  };
  outboxByTail.set(tail, next);
  scheduleOutboxPersist();
  return next;
}

export function acknowledgeDurableOutboxPatchSent(
  tailRaw: string,
  sentMutationSeq: number,
  sentTurnId: string
): boolean {
  const tail = tailRaw.trim().toUpperCase();
  const cur = outboxByTail.get(tail);
  if (!cur) return true;
  if (sentTurnId && cur.turnId && cur.turnId !== sentTurnId) {
    return false;
  }
  if (cur.mutationSeq !== sentMutationSeq) {
    // A newer rapid sequential tap occurred while this HTTP update was in flight!
    return false;
  }
  const { dirtyPatch: _cleared, ...rest } = cur;
  void _cleared;
  outboxByTail.set(tail, { ...rest, updatedAt: Date.now() });
  scheduleOutboxPersist();
  return true;
}

export function recordDurableOutboxCloseout(
  closeout: DurablePendingCloseout
): void {
  const tail = closeout.tail.trim().toUpperCase();
  if (!tail || isProtoKey(tail)) return;
  const prev = outboxByTail.get(tail);
  outboxByTail.set(tail, {
    tail,
    stationIcao: closeout.stationIcao,
    turnId: closeout.turnId,
    mutationSeq: (prev?.mutationSeq ?? 0) + 1,
    deletedIds: emptyDeletedIds(),
    pendingCloseout: closeout,
    updatedAt: Date.now()
  });
  scheduleOutboxPersist();
}

export function acknowledgeDurableOutboxCloseoutSent(
  tailRaw: string,
  turnId: string
): void {
  const tail = tailRaw.trim().toUpperCase();
  const cur = outboxByTail.get(tail);
  if (!cur?.pendingCloseout) return;
  if (turnId && cur.pendingCloseout.turnId && cur.pendingCloseout.turnId !== turnId) {
    return;
  }
  if (!cur.dirtyPatch) {
    outboxByTail.delete(tail);
  } else {
    const { pendingCloseout: _cleared, ...rest } = cur;
    void _cleared;
    outboxByTail.set(tail, rest);
  }
  scheduleOutboxPersist();
}

export function clearDurableOutboxForTailTurn(
  tailRaw: string,
  turnId?: string
): void {
  const tail = tailRaw.trim().toUpperCase();
  const cur = outboxByTail.get(tail);
  if (!cur) return;
  if (turnId && cur.turnId && cur.turnId !== turnId) return;
  outboxByTail.delete(tail);
  scheduleOutboxPersist();
}

export function synthesizeOrphanedCowlTitle(
  cardId: string,
  syncedDoors: readonly DoorCardDefinition[]
): string {
  const matchedDoor = syncedDoors.find((d) => d.id === cardId);
  if (matchedDoor?.label) {
    return matchedDoor.label.trim().toUpperCase();
  }
  const engMatch = /^eng_?(\d+)_(fan_core|core|fan|single)$/i.exec(cardId);
  if (engMatch) {
    const num = engMatch[1]!;
    const role = engMatch[2]!.toLowerCase();
    if (role === "fan") return `ENG #${num} FAN COWLS`;
    if (role === "core" || role === "fan_core") {
      return `ENG #${num} FAN / CORE COWLS`;
    }
    return `ENG #${num} COWLS`;
  }
  const cleaned = cardId
    .replace(/^door_(?:custom_)?/i, "")
    .replace(/[_-]+/g, " ")
    .trim()
    .toUpperCase();
  return cleaned || cardId.toUpperCase();
}

function pickCautionBiasedItem<
  T extends {
    readonly id: string;
    readonly done: boolean;
    readonly updatedAt?: number;
    readonly openedBy?: string;
  }
>(localItem: T, remoteItem: T): T {
  const tsLocal = Number(localItem.updatedAt) || 0;
  const tsRemote = Number(remoteItem.updatedAt) || 0;
  let winner: T;
  let loser: T;

  if (localItem.done !== remoteItem.done) {
    const openItem = !localItem.done ? localItem : remoteItem;
    const closedItem = localItem.done ? localItem : remoteItem;
    const tsOpen = Number(openItem.updatedAt) || 0;
    const tsClosed = Number(closedItem.updatedAt) || 0;
    if (tsClosed > 0 && tsClosed > tsOpen) {
      winner = closedItem;
      loser = openItem;
    } else {
      winner = openItem;
      loser = closedItem;
    }
  } else if (tsRemote >= tsLocal) {
    winner = remoteItem;
    loser = localItem;
  } else {
    winner = localItem;
    loser = remoteItem;
  }

  const openedBy =
    cleanMechanicCallsign(winner.openedBy) ||
    cleanMechanicCallsign(loser.openedBy);
  return openedBy && !winner.openedBy ? { ...winner, openedBy } : winner;
}

function mergeClientItemList<
  T extends {
    readonly id: string;
    readonly done: boolean;
    readonly updatedAt?: number;
    readonly openedBy?: string;
  }
>(
  localList: readonly T[],
  remoteList: readonly T[] | undefined,
  deletedIds: ReadonlySet<string>,
  preferLocalUnion: boolean
): T[] {
  if (!Array.isArray(remoteList)) {
    return localList.filter((i) => !deletedIds.has(i.id));
  }
  const localById = new Map(localList.map((i) => [i.id, i] as const));
  const remoteById = new Map(remoteList.map((i) => [i.id, i] as const));
  const out: T[] = [];
  const seen = new Set<string>();

  for (const rItem of remoteList) {
    if (!rItem?.id || deletedIds.has(rItem.id) || seen.has(rItem.id)) continue;
    seen.add(rItem.id);
    const lItem = localById.get(rItem.id);
    out.push(lItem ? pickCautionBiasedItem(lItem, rItem) : rItem);
  }

  if (preferLocalUnion) {
    for (const lItem of localList) {
      if (!lItem?.id || deletedIds.has(lItem.id) || seen.has(lItem.id)) continue;
      if (!remoteById.has(lItem.id)) {
        seen.add(lItem.id);
        out.push(lItem);
      }
    }
  }
  return out;
}

export function mergeClientSnapshotWithCautionBias(
  local: AircraftTabRecord,
  remote: Partial<AircraftSyncedSnapshot>
): AircraftTabRecord {
  const outbox = getDurableOutboxEntry(local.tail);
  const sameOutboxTurn = Boolean(
    outbox &&
      (!outbox.turnId || !local.turnId || outbox.turnId === local.turnId)
  );
  const tombstones =
    sameOutboxTurn && outbox ? outbox.deletedIds : emptyDeletedIds();
  const hasUnsyncedLocal = Boolean(
    local.dirtySync || (sameOutboxTurn && outbox?.dirtyPatch)
  );

  const mergedOpened = Array.from(
    new Set([...local.openedHistory, ...(remote.openedHistory ?? [])])
  );
  const doorMap = new Map<string, DoorCardDefinition>();
  for (const d of local.syncedDoors) doorMap.set(d.id, d);
  for (const d of remote.syncedDoors ?? []) {
    if (d?.id && d?.label) doorMap.set(d.id, d);
  }

  const resolvedTurnId =
    typeof remote.turnId === "string" && remote.turnId.trim().length > 0
      ? remote.turnId.trim()
      : local.turnId;
  const resolvedArea =
    remote.area !== undefined
      ? normalizeAircraftArea(remote.area)
      : normalizeAircraftArea(local.area);
  const resolvedBoardStatus =
    remote.boardStatus !== undefined
      ? normalizeAircraftBoardStatus(remote.boardStatus)
      : normalizeAircraftBoardStatus(local.boardStatus);
  const resolvedStatusReason = sanitizeAircraftStatusReason(
    remote.statusReason !== undefined ? remote.statusReason : local.statusReason,
    resolvedBoardStatus
  );
  const resolvedLastActionAt =
    Math.max(
      Number(local.lastActionAt) || 0,
      Number(remote.lastActionAt) || 0
    ) || local.updatedAt;

  const rawSuppressed = getSuppressedTimerIdsForTail(local.tail);
  const suppressedTimers = new Set<string>([
    ...(rawSuppressed ? Array.from(rawSuppressed) : []),
    ...tombstones.timers
  ]);
  let nextTimers: readonly AircraftTimer[];
  if (Array.isArray(remote.timers)) {
    const cleanRemote = sanitizeAircraftTimers(remote.timers, suppressedTimers);
    if (hasUnsyncedLocal) {
      const tMap = new Map<string, AircraftTimer>();
      for (const t of cleanRemote) tMap.set(t.id, t);
      for (const t of sanitizeAircraftTimers(local.timers, suppressedTimers)) {
        if (!tMap.has(t.id)) tMap.set(t.id, t);
      }
      nextTimers = sanitizeAircraftTimers(Array.from(tMap.values()), suppressedTimers);
    } else {
      nextTimers = cleanRemote;
    }
  } else {
    nextTimers = sanitizeAircraftTimers(local.timers, suppressedTimers);
  }

  const nextLoto = mergeClientItemList<AircraftLotoItem>(
    local.loto,
    remote.loto,
    new Set(tombstones.loto),
    hasUnsyncedLocal
  );
  const nextNotes = sortChecklistNotes(
    mergeClientItemList<ChecklistNoteItem>(
      local.notes,
      remote.notes,
      new Set(tombstones.notes),
      hasUnsyncedLocal
    )
  );

  const localMeta = sanitizeCowlDoorMetaMap(local.cowlDoorMeta);
  const remoteMeta =
    remote.cowlDoorMeta && typeof remote.cowlDoorMeta === "object"
      ? sanitizeCowlDoorMetaMap(remote.cowlDoorMeta)
      : {};
  const nextCowlStates: Record<string, CowlDoorState> = {};
  const nextCowlMeta: Record<string, SyncedItemAttribution> = {};

  if (remote.cowlDoorStates && typeof remote.cowlDoorStates === "object") {
    const allKeys = new Set<string>([
      ...Object.keys(remote.cowlDoorStates),
      ...(hasUnsyncedLocal ? Object.keys(local.cowlDoorStates) : [])
    ]);
    for (const key of allKeys) {
      if (!key || isProtoKey(key)) continue;
      const lState = local.cowlDoorStates[key] ?? "untouched";
      const rRaw = remote.cowlDoorStates[key];
      const rState: CowlDoorState =
        rRaw === "open" || rRaw === "latched" ? rRaw : "untouched";
      const lMeta = localMeta[key];
      const rMeta = remoteMeta[key];
      const tsL = Number(lMeta?.updatedAt) || 0;
      const tsR = Number(rMeta?.updatedAt) || 0;

      let chosenState: CowlDoorState = rState;
      let chosenMeta: SyncedItemAttribution | undefined = rMeta ?? lMeta;

      if (lState !== "untouched" && rState !== "untouched") {
        if (lState !== rState) {
          const lIsOpen = lState === "open";
          const tsOpen = lIsOpen ? tsL : tsR;
          const tsLatched = lIsOpen ? tsR : tsL;
          if (tsLatched > 0 && tsLatched > tsOpen) {
            chosenState = "latched";
            chosenMeta = lIsOpen ? (rMeta ?? lMeta) : (lMeta ?? rMeta);
          } else {
            chosenState = "open";
            chosenMeta = lIsOpen ? (lMeta ?? rMeta) : (rMeta ?? lMeta);
          }
        } else {
          chosenState = rState;
          chosenMeta = tsR >= tsL ? (rMeta ?? lMeta) : (lMeta ?? rMeta);
        }
      } else if (rState === "untouched" && hasUnsyncedLocal && lState !== "untouched") {
        chosenState = lState;
        chosenMeta = lMeta;
      }

      const resetAt = tombstones.cowls[key] ?? 0;
      const chosenTs = Number(chosenMeta?.updatedAt) || 0;
      if (resetAt > 0 && chosenTs <= resetAt) {
        continue;
      }
      if (chosenState === "open" || chosenState === "latched") {
        nextCowlStates[key] = chosenState;
        const openedBy =
          chosenMeta?.openedBy || lMeta?.openedBy || rMeta?.openedBy;
        const mergedAttr: SyncedItemAttribution = {
          ...(chosenMeta ?? {}),
          ...(openedBy ? { openedBy } : {})
        };
        if (
          mergedAttr.openedBy ||
          mergedAttr.updatedBy ||
          mergedAttr.updatedAt !== undefined
        ) {
          nextCowlMeta[key] = mergedAttr;
        }
      }
    }
  } else {
    Object.assign(nextCowlStates, local.cowlDoorStates);
    Object.assign(nextCowlMeta, localMeta);
  }

  return {
    ...local,
    ...(resolvedTurnId ? { turnId: resolvedTurnId } : {}),
    fleet:
      remote.fleet !== undefined
        ? normalizeFleetCode(remote.fleet)
        : local.fleet,
    etops: remote.etops !== undefined ? Boolean(remote.etops) : local.etops,
    area: resolvedArea,
    boardStatus: resolvedBoardStatus,
    statusReason: resolvedStatusReason,
    statusUpdatedBy:
      remote.statusUpdatedBy !== undefined
        ? String(remote.statusUpdatedBy).toUpperCase()
        : (local.statusUpdatedBy ?? ""),
    statusUpdatedAt:
      remote.statusUpdatedAt !== undefined
        ? Number(remote.statusUpdatedAt) || 0
        : (local.statusUpdatedAt ?? 0),
    flight:
      remote.flight !== undefined
        ? String(remote.flight).toUpperCase()
        : local.flight,
    arrivalStation:
      remote.arrivalStation !== undefined
        ? String(remote.arrivalStation).toUpperCase()
        : local.arrivalStation,
    gate:
      remote.gate !== undefined
        ? String(remote.gate).toUpperCase()
        : local.gate,
    ron:
      remote.ron !== undefined ? String(remote.ron).toUpperCase() : local.ron,
    eta:
      remote.eta !== undefined ? String(remote.eta).toUpperCase() : local.eta,
    status:
      remote.status !== undefined
        ? String(remote.status).toUpperCase()
        : local.status,
    timers: nextTimers,
    loto: nextLoto,
    cowlDoorStates: nextCowlStates,
    cowlDoorMeta: nextCowlMeta,
    openedHistory: mergedOpened,
    syncedDoors: Array.from(doorMap.values()),
    notes: nextNotes,
    lastActionAt: resolvedLastActionAt,
    updatedAt: Math.max(local.updatedAt, Number(remote.updatedAt) || Date.now())
  };
}
