import {
  cleanMechanicCallsign,
  getSuppressedTimerIdsForTail,
  sanitizeAircraftTimers,
  sanitizeCowlDoorMetaMap,
  type SyncedItemAttribution
} from "@entities/aircraft/timers-attribution";
import { sortChecklistNotes, type ChecklistNoteItem } from "@entities/home-workspace/store";
import {
  normalizeAircraftArea,
  normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason
} from "@entities/live-board/model";
import { IDB_STORES } from "@shared/config/constants";
import { normalizeFleetCode, type DoorCardDefinition } from "@shared/config/fleets";
import { onAppEvent } from "@shared/lib/events";
import { idbGet, idbPut } from "@shared/storage/idb";
import type {
  AircraftLotoItem,
  AircraftSyncedSnapshot,
  AircraftTabRecord,
  CowlDoorState
} from "./model";

export const OUTBOX_PREFS_KEY = "ac_sync_outbox_v1";
const MAX_TOMBSTONES = 128;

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
const tailSeqMap = new Map<string, number>();
let outboxTailByIdResolver: ((aircraftId: string) => string | undefined) | null = null;

export function registerOutboxTailByIdResolver(
  resolver: (aircraftId: string) => string | undefined
): void {
  outboxTailByIdResolver = resolver;
}
let outboxLoaded = false;
let outboxLoadPromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();

const emptyDeleted = (): AircraftDeletedIds => ({ loto: [], timers: [], notes: [], cowls: {} });
const isProto = (k: string): boolean =>
  k === "__proto__" || k === "constructor" || k === "prototype";
const normTail = (t: string): string => t.trim().toUpperCase();

export function clearAircraftOutboxMemory(): void {
  outboxByTail.clear();
  tailSeqMap.clear();
  outboxLoaded = true;
  outboxLoadPromise = null;
}

export const getLocalTailMutationSeq = (tailRaw: string): number => {
  const t = normTail(tailRaw);
  return Math.max(tailSeqMap.get(t) ?? 0, outboxByTail.get(t)?.mutationSeq ?? 0);
};

export function bumpLocalTailMutationSeq(tailRaw: string): number {
  const t = normTail(tailRaw);
  if (!t || isProto(t)) return 0;
  const next = getLocalTailMutationSeq(t) + 1;
  tailSeqMap.set(t, next);
  return next;
}

export function setLocalTailMutationSeq(tailRaw: string, seq: number): void {
  const t = normTail(tailRaw);
  if (!t || isProto(t)) return;
  if (seq > 0) tailSeqMap.set(t, seq);
  else tailSeqMap.delete(t);
}

export function nextMonotonicCowlKeyTs(
  ac: Pick<AircraftTabRecord, "tail" | "cowlDoorMeta">,
  cardIds: readonly string[],
  nowMs = Date.now()
): number {
  const cowls = outboxByTail.get(normTail(ac.tail))?.deletedIds.cowls;
  let floor = 0;
  for (const id of cardIds) {
    if (id) floor = Math.max(floor, Number(ac.cowlDoorMeta[id]?.updatedAt) || 0, cowls?.[id] ?? 0);
  }
  return floor > 0 ? Math.max(nowMs, floor + 1) : nowMs;
}

onAppEvent("storage_reset_pre_teardown", clearAircraftOutboxMemory);

function mergeIds(base: readonly string[], delta?: readonly string[]): readonly string[] {
  if (!delta?.length) return base;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...base, ...delta]) {
    const c = id.trim().slice(0, 64);
    if (c && !isProto(c) && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out.slice(-MAX_TOMBSTONES);
}

function mergeDeleted(
  base: AircraftDeletedIds,
  delta?: AircraftDeletedIdsInput
): AircraftDeletedIds {
  if (!delta) return base;
  const cowls: Record<string, number> = { ...base.cowls };
  for (const [k, ts] of Object.entries(delta.cowls ?? {})) {
    const c = k.trim().slice(0, 48);
    if (c && !isProto(c) && Number.isFinite(ts) && ts > 0)
      cowls[c] = Math.max(cowls[c] ?? 0, Math.floor(ts));
  }
  return {
    loto: mergeIds(base.loto, delta.loto),
    timers: mergeIds(base.timers, delta.timers),
    notes: mergeIds(base.notes, delta.notes),
    cowls
  };
}

function persistOutbox(): void {
  const entries: Record<string, DurableTailOutboxEntry> = {};
  for (const [tail, entry] of outboxByTail.entries()) if (!isProto(tail)) entries[tail] = entry;
  const run = async (): Promise<void> => {
    try {
      await idbPut(IDB_STORES.PROFILE_PREFS, { key: OUTBOX_PREFS_KEY, entries });
    } catch {
      /* ignore teardown race */
    }
  };
  persistChain = persistChain.then(run, run);
}

export async function loadDurableAircraftOutbox(): Promise<void> {
  if (outboxLoaded) return;
  outboxLoadPromise ??= idbGet<OutboxIdbRecord>(IDB_STORES.PROFILE_PREFS, OUTBOX_PREFS_KEY)
    .then((stored) => {
      for (const [k, entry] of Object.entries(stored?.entries ?? {})) {
        const tail = normTail(k);
        if (tail && !isProto(tail) && entry && !outboxByTail.has(tail)) {
          outboxByTail.set(tail, {
            ...entry,
            tail,
            deletedIds: entry.deletedIds ?? emptyDeleted()
          });
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      outboxLoaded = true;
      outboxLoadPromise = null;
    });
  return outboxLoadPromise;
}

const isDirtyEntry = (e?: DurableTailOutboxEntry): boolean =>
  Boolean(e?.dirtyPatch || e?.pendingCloseout);
const resolveTail = (s: string): string => normTail(outboxTailByIdResolver?.(s) || s);

export const getDurableOutboxEntry = (tailRaw: string): DurableTailOutboxEntry | undefined =>
  outboxByTail.get(normTail(tailRaw));

export const hasDirtyOutboxForTail = (tailRaw: string): boolean =>
  isDirtyEntry(getDurableOutboxEntry(tailRaw));

export const hasPendingOutboxForTail = (tailOrAircraftId: string): boolean =>
  hasDirtyOutboxForTail(tailOrAircraftId) || hasDirtyOutboxForTail(resolveTail(tailOrAircraftId));

export function hasAnyDurableOutboxPending(): boolean {
  for (const e of outboxByTail.values()) if (isDirtyEntry(e)) return true;
  return false;
}

export const getAllDirtyDurableOutboxPatches = (): readonly DurableTailOutboxEntry[] =>
  Array.from(outboxByTail.values()).filter((e) => Boolean(e.dirtyPatch));

export const getAllPendingDurableCloseouts = (): readonly DurablePendingCloseout[] =>
  Array.from(outboxByTail.values())
    .map((e) => e.pendingCloseout)
    .filter((c): c is DurablePendingCloseout => Boolean(c));

export function recordDurableOutboxPatch(
  snapshot: AircraftSyncedSnapshot,
  delta?: AircraftDeletedIdsInput,
  seqOverride?: number
): DurableTailOutboxEntry {
  const tail = normTail(snapshot.tail);
  const mutationSeq = seqOverride && seqOverride > 0 ? seqOverride : bumpLocalTailMutationSeq(tail);
  tailSeqMap.set(tail, Math.max(tailSeqMap.get(tail) ?? 0, mutationSeq));
  const turnId = (snapshot.turnId ?? "").trim();
  const prev = outboxByTail.get(tail);
  const sameTurn = !prev || !prev.turnId || !turnId || prev.turnId === turnId;
  const next: DurableTailOutboxEntry = {
    tail,
    stationIcao: snapshot.stationIcao || prev?.stationIcao || "KDAL",
    turnId,
    mutationSeq,
    dirtyPatch: snapshot,
    deletedIds: mergeDeleted(sameTurn && prev ? prev.deletedIds : emptyDeleted(), delta),
    ...(sameTurn && prev?.pendingCloseout ? { pendingCloseout: prev.pendingCloseout } : {}),
    updatedAt: Date.now()
  };
  outboxByTail.set(tail, next);
  persistOutbox();
  return next;
}

export function acknowledgeDurableOutboxPatchSent(
  tailRaw: string,
  sentMutationSeq: number,
  sentTurnId: string
): boolean {
  const tail = normTail(tailRaw);
  const cur = outboxByTail.get(tail);
  if (!cur) return true;
  if (
    (sentTurnId && cur.turnId && cur.turnId !== sentTurnId) ||
    cur.mutationSeq !== sentMutationSeq ||
    getLocalTailMutationSeq(tail) !== sentMutationSeq
  ) {
    return false;
  }
  const next: { -readonly [K in keyof DurableTailOutboxEntry]?: DurableTailOutboxEntry[K] } = {
    ...cur,
    updatedAt: Date.now()
  };
  delete next.dirtyPatch;
  outboxByTail.set(tail, next as DurableTailOutboxEntry);
  persistOutbox();
  return true;
}

export function recordDurableOutboxCloseout(closeout: DurablePendingCloseout): void {
  const tail = normTail(closeout.tail);
  if (!tail || isProto(tail)) return;
  outboxByTail.set(tail, {
    tail,
    stationIcao: closeout.stationIcao,
    turnId: closeout.turnId,
    mutationSeq: bumpLocalTailMutationSeq(tail),
    deletedIds: emptyDeleted(),
    pendingCloseout: closeout,
    updatedAt: Date.now()
  });
  persistOutbox();
}

export function acknowledgeDurableOutboxCloseoutSent(tailRaw: string, turnId: string): void {
  const tail = normTail(tailRaw);
  const cur = outboxByTail.get(tail);
  if (
    !cur?.pendingCloseout ||
    (turnId && cur.pendingCloseout.turnId && cur.pendingCloseout.turnId !== turnId)
  )
    return;
  if (!cur.dirtyPatch) outboxByTail.delete(tail);
  else {
    const next: { -readonly [K in keyof DurableTailOutboxEntry]?: DurableTailOutboxEntry[K] } = {
      ...cur
    };
    delete next.pendingCloseout;
    outboxByTail.set(tail, next as DurableTailOutboxEntry);
  }
  persistOutbox();
}

export function clearDurableOutboxForTailTurn(tailRaw: string, turnId?: string): void {
  const tail = normTail(tailRaw);
  const cur = outboxByTail.get(tail);
  if (!cur || (turnId && cur.turnId && cur.turnId !== turnId)) return;
  outboxByTail.delete(tail);
  tailSeqMap.delete(tail);
  persistOutbox();
}

export function clearDurableOutboxForTail(tailOrAircraftId: string): void {
  let changed = false;
  for (const k of new Set([normTail(tailOrAircraftId), resolveTail(tailOrAircraftId)])) {
    changed = outboxByTail.delete(k) || changed;
    tailSeqMap.delete(k);
  }
  if (changed) persistOutbox();
}

export function synthesizeOrphanedCowlTitle(
  cardId: string,
  syncedDoors: readonly DoorCardDefinition[]
): string {
  const matched = syncedDoors.find((d) => d.id === cardId)?.label;
  if (matched) return matched.trim().toUpperCase();
  const eng = /^eng_?(\d+)_(fan_core|core|fan|single)$/i.exec(cardId);
  if (eng) {
    const r = eng[2]!.toLowerCase();
    return `ENG #${eng[1]} ${r === "fan" ? "FAN COWLS" : r === "single" ? "COWLS" : "FAN / CORE COWLS"}`;
  }
  return (
    cardId
      .replace(/^door_(?:custom_)?/i, "")
      .replace(/[_-]+/g, " ")
      .trim()
      .toUpperCase() || cardId.toUpperCase()
  );
}

const num = (v: unknown): number => Number(v) || 0;
const asCowlState = (v: unknown): CowlDoorState =>
  v === "open" || v === "latched" ? v : "untouched";

function pickCautionItem<
  T extends {
    readonly id: string;
    readonly done: boolean;
    readonly updatedAt?: number;
    readonly openedBy?: string;
  }
>(l: T, r: T): T {
  let win = num(r.updatedAt) >= num(l.updatedAt) ? r : l;
  let lose = win === r ? l : r;
  if (l.done !== r.done) {
    const open = !l.done ? l : r;
    const closed = l.done ? l : r;
    const closedNewer = num(closed.updatedAt) > 0 && num(closed.updatedAt) > num(open.updatedAt);
    win = closedNewer ? closed : open;
    lose = closedNewer ? open : closed;
  }
  const openedBy = cleanMechanicCallsign(win.openedBy) || cleanMechanicCallsign(lose.openedBy);
  return openedBy && !win.openedBy ? { ...win, openedBy } : win;
}

function mergeList<
  T extends {
    readonly id: string;
    readonly done: boolean;
    readonly updatedAt?: number;
    readonly openedBy?: string;
  }
>(
  localList: readonly T[],
  remoteList: readonly T[] | undefined,
  deleted: ReadonlySet<string>,
  preferUnion: boolean
): T[] {
  if (!Array.isArray(remoteList)) return localList.filter((i) => !deleted.has(i.id));
  const lMap = new Map(localList.map((i) => [i.id, i] as const));
  const out: T[] = [];
  const seen = new Set<string>();
  for (const r of remoteList) {
    if (!r?.id || deleted.has(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    const l = lMap.get(r.id);
    out.push(l ? pickCautionItem(l, r) : r);
  }
  if (preferUnion) {
    for (const l of localList) {
      if (l?.id && !deleted.has(l.id) && !seen.has(l.id)) {
        seen.add(l.id);
        out.push(l);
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
  const sameTurn = Boolean(
    outbox && (!outbox.turnId || !local.turnId || outbox.turnId === local.turnId)
  );
  const remoteTurnStr = typeof remote.turnId === "string" ? remote.turnId.trim() : "";
  const remoteSameTurn = !remoteTurnStr || !local.turnId || remoteTurnStr === local.turnId;
  const localTomb = sameTurn && outbox ? outbox.deletedIds : emptyDeleted();
  const tomb =
    remoteSameTurn && remote.deletedIds ? mergeDeleted(localTomb, remote.deletedIds) : localTomb;
  const dirty = Boolean(local.dirtySync || (sameTurn && outbox?.dirtyPatch));
  const doorMap = new Map<string, DoorCardDefinition>();
  for (const d of local.syncedDoors) doorMap.set(d.id, d);
  for (const d of remote.syncedDoors ?? []) if (d?.id && d?.label) doorMap.set(d.id, d);

  const boardStatus = normalizeAircraftBoardStatus(remote.boardStatus ?? local.boardStatus);
  const supTimers = new Set<string>([
    ...(getSuppressedTimerIdsForTail(local.tail) ?? []),
    ...tomb.timers
  ]);
  let timers = sanitizeAircraftTimers(local.timers, supTimers);
  if (Array.isArray(remote.timers)) {
    const rTimers = sanitizeAircraftTimers(remote.timers, supTimers);
    if (dirty) {
      const tMap = new Map(rTimers.map((t) => [t.id, t] as const));
      for (const t of timers) if (!tMap.has(t.id)) tMap.set(t.id, t);
      timers = sanitizeAircraftTimers(Array.from(tMap.values()), supTimers);
    } else timers = rTimers;
  }

  const lMetaMap = sanitizeCowlDoorMetaMap(local.cowlDoorMeta);
  const rMetaMap =
    remote.cowlDoorMeta && typeof remote.cowlDoorMeta === "object"
      ? sanitizeCowlDoorMetaMap(remote.cowlDoorMeta)
      : {};
  const cowlDoorStates: Record<string, CowlDoorState> = {};
  const cowlDoorMeta: Record<string, SyncedItemAttribution> = {};

  const rCowls =
    remote.cowlDoorStates && typeof remote.cowlDoorStates === "object" ? remote.cowlDoorStates : {};
  for (const k of new Set([...Object.keys(local.cowlDoorStates), ...Object.keys(rCowls)])) {
    if (!k || isProto(k)) continue;
    const lS = asCowlState(local.cowlDoorStates[k]);
    const hasRemoteKey = Object.prototype.hasOwnProperty.call(rCowls, k);
    const rRaw = hasRemoteKey ? rCowls[k] : undefined;
    const rS = asCowlState(rRaw);
    const lM = lMetaMap[k];
    const rM = rMetaMap[k];
    const tsL = num(lM?.updatedAt);
    const tsR = num(rM?.updatedAt);
    let state: CowlDoorState = rS;
    let meta = rM ?? lM;
    if (lS !== "untouched" && rS !== "untouched") {
      if (lS !== rS) {
        const lOpen = lS === "open";
        const latchedWins = (lOpen ? tsR : tsL) > 0 && (lOpen ? tsR : tsL) > (lOpen ? tsL : tsR);
        state = latchedWins ? "latched" : "open";
        meta = (latchedWins ? !lOpen : lOpen) ? (lM ?? rM) : (rM ?? lM);
      } else meta = tsR >= tsL ? (rM ?? lM) : (lM ?? rM);
    } else if (lS !== "untouched" && rS === "untouched") {
      if (!(
        hasRemoteKey &&
        rRaw === "untouched" &&
        tsR > 0 &&
        (lS === "open" ? tsR > tsL : tsR >= tsL)
      )) {
        state = lS;
        meta = lM;
      } else meta = undefined;
    }
    const resetAt = tomb.cowls[k] ?? 0;
    if (resetAt > 0 && num(meta?.updatedAt) <= resetAt) continue;
    if (state !== "untouched") {
      cowlDoorStates[k] = state;
      const openedBy = meta?.openedBy || lM?.openedBy || rM?.openedBy;
      const etopsSignificant =
        state === "open" &&
        Boolean(meta?.etopsSignificant || lM?.etopsSignificant || rM?.etopsSignificant);
      const attr: { -readonly [K in keyof SyncedItemAttribution]?: SyncedItemAttribution[K] } = {
        ...meta
      };
      delete attr.etopsSignificant;
      if (openedBy) attr.openedBy = openedBy;
      if (etopsSignificant) attr.etopsSignificant = true;
      if (
        attr.openedBy ||
        attr.updatedBy ||
        attr.updatedAt !== undefined ||
        attr.etopsSignificant
      ) {
        cowlDoorMeta[k] = attr;
      }
    }
  }

  const localLotoById = new Map(local.loto.map((i) => [i.id, i] as const));
  const mergedLoto = mergeList<AircraftLotoItem>(
    local.loto,
    remote.loto,
    new Set(tomb.loto),
    dirty
  ).map((item) =>
    !item.etopsSignificant &&
    (item.custom?._ETOPS_SIG === "1" || localLotoById.get(item.id)?.etopsSignificant)
      ? { ...item, etopsSignificant: true }
      : item
  );

  const up = (v: string | undefined, fb: string): string =>
    v !== undefined ? String(v).toUpperCase() : fb;
  const turnId =
    typeof remote.turnId === "string" && remote.turnId.trim() ? remote.turnId.trim() : local.turnId;
  return {
    ...local,
    ...(turnId ? { turnId } : {}),
    fleet: remote.fleet !== undefined ? normalizeFleetCode(remote.fleet) : local.fleet,
    etops: remote.etops !== undefined ? Boolean(remote.etops) : local.etops,
    area: normalizeAircraftArea(remote.area ?? local.area),
    boardStatus,
    statusReason: sanitizeAircraftStatusReason(
      remote.statusReason ?? local.statusReason,
      boardStatus
    ),
    statusUpdatedBy: up(remote.statusUpdatedBy, local.statusUpdatedBy ?? ""),
    statusUpdatedAt:
      remote.statusUpdatedAt !== undefined
        ? num(remote.statusUpdatedAt)
        : num(local.statusUpdatedAt),
    flight: up(remote.flight, local.flight),
    arrivalStation: up(remote.arrivalStation, local.arrivalStation),
    gate: up(remote.gate, local.gate),
    ron: up(remote.ron, local.ron),
    eta: up(remote.eta, local.eta),
    status: up(remote.status, local.status),
    timers,
    loto: mergedLoto,
    cowlDoorStates,
    cowlDoorMeta,
    openedHistory: Array.from(new Set([...local.openedHistory, ...(remote.openedHistory ?? [])])),
    syncedDoors: Array.from(doorMap.values()),
    notes: sortChecklistNotes(
      mergeList<ChecklistNoteItem>(local.notes, remote.notes, new Set(tomb.notes), dirty)
    ),
    lastActionAt: Math.max(num(local.lastActionAt), num(remote.lastActionAt)) || local.updatedAt,
    updatedAt: Math.max(local.updatedAt, num(remote.updatedAt) || Date.now())
  };
}
