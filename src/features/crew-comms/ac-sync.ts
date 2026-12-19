import {
  toSyncedAircraftSnapshot,
  type AircraftSyncedSnapshot,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import {
  acknowledgeDurableOutboxCloseoutSent,
  acknowledgeDurableOutboxPatchSent,
  clearDurableOutboxForTailTurn,
  getAllDirtyDurableOutboxPatches,
  getAllPendingDurableCloseouts,
  getDurableOutboxEntry,
  getLocalTailMutationSeq,
  hasAnyDurableOutboxPending,
  hasDirtyOutboxForTail,
  loadDurableAircraftOutbox,
  type DurablePendingCloseout
} from "@entities/aircraft/outbox-merge";
import {
  applyRemoteAircraftPatch,
  getOpenAircraftTabs,
  handleRemoteAircraftCloseout,
  markAircraftTabSyncedClean,
  registerAircraftSyncHooks,
  setAircraftUnreadComms
} from "@entities/aircraft/store";
import { purgeCachedLiveBoards } from "@entities/live-board/model";
import {
  getActorStamp,
  getHomeStation3,
  getHomeStationIcao,
  getProfile,
  isCrewUnlocked,
  isProfileUnlocked
} from "@entities/profile/store";
import {
  canPerformOnlineCrewSync,
  clearRevokedCrewProfile,
  closeAircraftWatchSocket,
  getWatchSocketSnapshot,
  inspectActiveCommsRoom,
  liveCrewCounts,
  makeAircraftRoomId,
  registerCommsRoomBridge,
  registerWatchMissingAircraftHook,
  resetAircraftWatchGroupState,
  syncedTails,
  syncPassiveAircraftWatchSocket
} from "@features/crew-comms/ac-watch-socket";
import {
  REVOKED_CREW_ERROR_CODES,
  isReconnectHaltedByProbe,
  notifySyncUiStateChanged
} from "@features/crew-comms/reconnect-guard";
import { LIMITS } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { normalizeStation3 } from "@shared/lib/format";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import {
  hasInFlightAircraftOps,
  recordOutgoingTabAircraftOp,
  settleOutgoingTabAircraftOp
} from "@shared/lib/tab-sync";
import { showToast } from "@shared/ui/toast-modal";

export {
  closeAircraftWatchSocket,
  makeAircraftRoomId,
  registerCommsRoomBridge,
  syncPassiveAircraftWatchSocket
};

export type AircraftCommsTone = "sync-offline" | "sync-connecting" | "sync-live" | "sync-dropped";

export interface AircraftCommsVisual {
  readonly tone: AircraftCommsTone;
  readonly label: string;
}

interface AircraftSyncResponse {
  readonly aircraft?:
    | (AircraftSyncedSnapshot & {
        readonly closed?: boolean;
        readonly closedBy?: string;
        readonly closedAt?: number;
      })
    | null;
  readonly crewCount?: number;
  readonly closed?: boolean;
}

interface PendingPatchEntry {
  readonly snapshot: AircraftSyncedSnapshot;
  readonly timer: ReturnType<typeof setTimeout>;
}

const pendingWrites = new Map<string, PendingPatchEntry>();
const inFlightCloseByTail = new Map<string, Promise<void>>();
const inFlightLeaveByTail = new Map<string, Promise<void>>();
const inFlightJoinByTail = new Map<string, Promise<void>>();
const inFlightPatchByTail = new Map<string, Promise<void>>();
let onRevokedCommsHook: (() => void) | null = null;
let onDetachedRoomTeardownHook:
  ((tail: string, stationIcao: string) => void | Promise<void>) | null = null;

const norm = (s: string): string => s.trim().toUpperCase();
const clearPending = (tail: string): void => {
  const p = pendingWrites.get(tail);
  if (p) {
    clearTimeout(p.timer);
    pendingWrites.delete(tail);
  }
};
const awaitInFlight = async (...ps: (Promise<void> | undefined)[]): Promise<void> => {
  for (const p of ps) if (p) await p.catch(() => {});
};
const runTracked = (
  map: Map<string, Promise<void>>,
  tail: string,
  fn: () => Promise<void>
): Promise<void> => {
  const task = fn().finally(() => {
    if (map.get(tail) === task) map.delete(tail);
  });
  map.set(tail, task);
  return task;
};
const forwardRemoteClose = (
  tail: string,
  station: string,
  ac?: AircraftSyncResponse["aircraft"]
): Promise<boolean> =>
  handleRemoteAircraftCloseout(tail, station, {
    ...(ac?.turnId ? { closedTurnId: ac.turnId } : {}),
    ...(typeof ac?.closedAt === "number" ? { closedAt: ac.closedAt } : {}),
    ...(ac?.closedBy ? { closedBy: ac.closedBy } : {}),
    wasSyncedToRoom: syncedTails.has(tail)
  });

export function registerRevokedCommsHook(cb: () => void): void {
  onRevokedCommsHook = cb;
}

export function registerDetachedAircraftRoomTeardown(
  cb: (tail: string, stationIcao: string) => void | Promise<void>
): void {
  onDetachedRoomTeardownHook = cb;
}

export function isAircraftTailSyncedToServer(tailRaw: string): boolean {
  const tail = norm(tailRaw);
  if (!tail) return false;
  if (syncedTails.has(tail)) return true;
  return Boolean(
    inspectActiveCommsRoom(makeAircraftRoomId(resolveAircraftStationIcao(undefined), tail))
      ?.connected
  );
}

export function hasPendingAircraftPatches(): boolean {
  return pendingWrites.size > 0 || hasAnyDurableOutboxPending();
}

function resolveAircraftStationIcao(acStationIcao: string | undefined): string {
  return norm(acStationIcao || getHomeStationIcao() || "KDAL");
}

export function resetAircraftSyncLiveBindings(): void {
  for (const entry of pendingWrites.values()) clearTimeout(entry.timer);
  pendingWrites.clear();
  resetAircraftWatchGroupState();
  for (const ac of getOpenAircraftTabs()) {
    if (ac.hasUnreadComms) void setAircraftUnreadComms(ac.tail, false);
  }
  notifySyncUiStateChanged();
}

export async function handleRevokedCrewTokenError(err: unknown): Promise<boolean> {
  if (
    err instanceof ApiError &&
    (err.status === 401 || err.status === 403) &&
    REVOKED_CREW_ERROR_CODES.has(err.code)
  ) {
    onRevokedCommsHook?.();
    resetAircraftSyncLiveBindings();
    void purgeCachedLiveBoards();
    await clearRevokedCrewProfile();
    showToast(
      err.code === "CREW_GROUP_SUSPENDED"
        ? "CREW ACCESS SUSPENDED — SCAN ACTIVE CREW QR"
        : "CREW ACCESS ROTATED — SCAN UPDATED CREW QR",
      "error"
    );
    return true;
  }
  return false;
}

const canPerformOnlineAircraftSync = canPerformOnlineCrewSync;

async function joinSingleAircraftTurn(snapshot: AircraftSyncedSnapshot): Promise<void> {
  const tail = norm(snapshot.tail);
  await runTracked(inFlightJoinByTail, tail, async () => {
    await awaitInFlight(inFlightCloseByTail.get(tail), inFlightLeaveByTail.get(tail));
    if (!canPerformOnlineAircraftSync()) return;

    const currentLocal = getOpenAircraftTabs().find((t) => t.tail === tail);
    if (
      !currentLocal ||
      (snapshot.turnId && currentLocal.turnId && currentLocal.turnId !== snapshot.turnId)
    )
      return;

    const station = resolveAircraftStationIcao(currentLocal.stationIcao);
    const prof = getProfile();
    const joinStartLocalSeq = getLocalTailMutationSeq(tail);
    const opId = recordOutgoingTabAircraftOp({
      tail,
      stationIcao: station,
      kind: "update",
      inFlight: true
    });

    try {
      const joinRes = await apiFetchJson<AircraftSyncResponse & { readonly reopened?: boolean }>(
        "/api/aircraft/join",
        {
          method: "POST",
          auth: "crew",
          body: {
            roomId: makeAircraftRoomId(station, tail),
            station,
            tail,
            opId,
            actorName: getActorStamp(prof),
            deviceId: prof.deviceId,
            aircraft: {
              ...toSyncedAircraftSnapshot(currentLocal),
              stationIcao: station,
              clientNowMs: Date.now(),
              deletedIds: getDurableOutboxEntry(tail)?.deletedIds ?? {
                loto: [],
                timers: [],
                notes: [],
                cowls: {}
              }
            }
          },
          diagnosticScope: "AC_JOIN"
        }
      );
      settleOutgoingTabAircraftOp(opId, Boolean(joinRes.reopened));
      syncedTails.add(tail);
      liveCrewCounts.set(tail, Math.max(1, joinRes.crewCount ?? 1));
      if (joinRes.aircraft && !joinRes.aircraft.closed) {
        if (
          hasDirtyOutboxForTail(tail) ||
          getLocalTailMutationSeq(tail) !== joinStartLocalSeq ||
          pendingWrites.has(tail)
        ) {
          await flushTailOutboxBeforePull(tail);
        } else {
          await applyRemoteAircraftPatch(tail, station, joinRes.aircraft, false);
        }
      }
      emitAppEvent("live_board_changed", { reason: "ac_joined" });
    } catch (err: unknown) {
      settleOutgoingTabAircraftOp(opId, false);
      await handleRevokedCrewTokenError(err);
    }
  });
}

async function sendAircraftPatchImmediate(snapshot: AircraftSyncedSnapshot): Promise<void> {
  const tail = norm(snapshot.tail);
  await awaitInFlight(inFlightPatchByTail.get(tail));

  await runTracked(inFlightPatchByTail, tail, async () => {
    await awaitInFlight(inFlightCloseByTail.get(tail), inFlightJoinByTail.get(tail));
    await loadDurableAircraftOutbox();
    if (!canPerformOnlineAircraftSync()) {
      notifySyncUiStateChanged();
      return;
    }

    const currentLocal = getOpenAircraftTabs().find((t) => t.tail === tail);
    const outboxEntry = getDurableOutboxEntry(tail);
    const workingSnap = currentLocal
      ? toSyncedAircraftSnapshot(currentLocal)
      : outboxEntry?.dirtyPatch;
    if (
      !workingSnap ||
      (snapshot.turnId && workingSnap.turnId && workingSnap.turnId !== snapshot.turnId)
    )
      return;

    const sentSeq = outboxEntry?.mutationSeq ?? 0;
    const sentLocalSeq = getLocalTailMutationSeq(tail);
    const sentTurnId = workingSnap.turnId ?? "";
    const station = resolveAircraftStationIcao(workingSnap.stationIcao);
    const prof = getProfile();
    const opId = recordOutgoingTabAircraftOp({
      tail,
      stationIcao: station,
      kind: "update",
      inFlight: true
    });

    try {
      const res = await apiFetchJson<AircraftSyncResponse>("/api/aircraft/update", {
        method: "POST",
        auth: "crew",
        body: {
          roomId: makeAircraftRoomId(station, tail),
          station,
          tail,
          opId,
          actorName: getActorStamp(prof),
          deviceId: prof.deviceId,
          bumpAction: true,
          patch: {
            ...workingSnap,
            stationIcao: station,
            clientNowMs: Date.now(),
            deletedIds: outboxEntry?.deletedIds ?? { loto: [], timers: [], notes: [], cowls: {} }
          }
        },
        diagnosticScope: "AC_SYNC"
      });
      settleOutgoingTabAircraftOp(opId, true);

      if (res.closed || res.aircraft?.closed) {
        const didClose = await forwardRemoteClose(tail, station, res.aircraft);
        if (!didClose && !currentLocal?.dirtySync) await joinSingleAircraftTurn(workingSnap);
        notifySyncUiStateChanged();
        return;
      }

      syncedTails.add(tail);
      const settledClean =
        acknowledgeDurableOutboxPatchSent(tail, sentSeq, sentTurnId) &&
        getLocalTailMutationSeq(tail) === sentLocalSeq &&
        !pendingWrites.has(tail) &&
        !hasInFlightAircraftOps(tail);
      notifySyncUiStateChanged();

      if (settledClean) {
        await markAircraftTabSyncedClean(tail, sentTurnId, sentLocalSeq);
        if (res.aircraft) await applyRemoteAircraftPatch(tail, station, res.aircraft, false);
      } else {
        const newestLocal = getOpenAircraftTabs().find((t) => t.tail === tail);
        if (newestLocal && !pendingWrites.has(tail))
          queueDebouncedAircraftPatch(toSyncedAircraftSnapshot(newestLocal));
      }
      emitAppEvent("live_board_changed", { reason: "ac_updated" });
    } catch (err: unknown) {
      settleOutgoingTabAircraftOp(opId, false);
      if (await handleRevokedCrewTokenError(err)) return;
      if (
        err instanceof ApiError &&
        (err.status === 409 || err.status === 400 || err.status === 413)
      ) {
        acknowledgeDurableOutboxPatchSent(tail, sentSeq, sentTurnId);
        notifySyncUiStateChanged();
        if (err.status === 409)
          showToast("TURN CHANGED ON SERVER — REVIEW LOCAL OPEN ITEMS", "info");
      }
    }
  });
}

function queueDebouncedAircraftPatch(snapshot: AircraftSyncedSnapshot): void {
  const key = snapshot.tail.trim().toUpperCase();
  const existing = pendingWrites.get(key);
  if (existing) clearTimeout(existing.timer);
  if (!isProfileUnlocked() || !isCrewUnlocked()) {
    notifySyncUiStateChanged();
    return;
  }
  const timer = setTimeout(() => {
    const entry = pendingWrites.get(key);
    pendingWrites.delete(key);
    notifySyncUiStateChanged();
    if (entry) void sendAircraftPatchImmediate(entry.snapshot);
  }, LIMITS.AC_SYNC_DEBOUNCE_MS);
  pendingWrites.set(key, { snapshot, timer });
  notifySyncUiStateChanged();
}

async function sendDurableCloseoutEntry(closeout: DurablePendingCloseout): Promise<void> {
  const tail = norm(closeout.tail);
  await runTracked(inFlightCloseByTail, tail, async () => {
    await awaitInFlight(inFlightJoinByTail.get(tail));
    if (!canPerformOnlineAircraftSync()) return;

    const station = resolveAircraftStationIcao(closeout.stationIcao);
    const prof = getProfile();
    try {
      recordOutgoingTabAircraftOp({ tail, stationIcao: station, kind: "close" });
      await apiFetchJson("/api/aircraft/close", {
        method: "POST",
        auth: "crew",
        body: {
          roomId: makeAircraftRoomId(station, tail),
          station,
          tail,
          ...(closeout.turnId ? { turnId: closeout.turnId } : {}),
          actorName: closeout.actorName || getActorStamp(prof),
          deviceId: prof.deviceId
        },
        diagnosticScope: "AC_CLOSE"
      });
      acknowledgeDurableOutboxCloseoutSent(tail, closeout.turnId);
      notifySyncUiStateChanged();
      emitAppEvent("live_board_changed", { reason: "ac_closed" });
    } catch (err: unknown) {
      if (await handleRevokedCrewTokenError(err)) return;
      if (err instanceof ApiError && (err.status === 400 || err.status === 409)) {
        acknowledgeDurableOutboxCloseoutSent(tail, closeout.turnId);
        notifySyncUiStateChanged();
      }
    }
  });
}

export async function flushTailOutboxBeforePull(tailRaw: string): Promise<void> {
  const tail = norm(tailRaw);
  await loadDurableAircraftOutbox();
  clearPending(tail);
  const entry = getDurableOutboxEntry(tail);
  if (!entry || !canPerformOnlineAircraftSync()) return;
  if (entry.pendingCloseout) await sendDurableCloseoutEntry(entry.pendingCloseout);
  if (entry.dirtyPatch) await sendAircraftPatchImmediate(entry.dirtyPatch);
}

export async function flushPendingAircraftPatches(): Promise<void> {
  await loadDurableAircraftOutbox();
  if (!canPerformOnlineAircraftSync()) {
    notifySyncUiStateChanged();
    return;
  }
  const entries = Array.from(pendingWrites.values());
  pendingWrites.clear();
  for (const entry of entries) clearTimeout(entry.timer);

  await Promise.allSettled(getAllPendingDurableCloseouts().map((c) => sendDurableCloseoutEntry(c)));

  const dirtyPatches = getAllDirtyDurableOutboxPatches();
  const dispatchedTails = new Set<string>();
  const tasks: Promise<void>[] = [];

  for (const outbox of dirtyPatches) {
    if (outbox.dirtyPatch) {
      dispatchedTails.add(outbox.tail);
      tasks.push(sendAircraftPatchImmediate(outbox.dirtyPatch));
    }
  }
  for (const ephem of entries) {
    const t = ephem.snapshot.tail.trim().toUpperCase();
    if (!dispatchedTails.has(t)) {
      tasks.push(sendAircraftPatchImmediate(ephem.snapshot));
    }
  }
  notifySyncUiStateChanged();
  await Promise.allSettled(tasks);
}

function dropLocalTailRoomState(tail: string): void {
  clearPending(tail);
  syncedTails.delete(tail);
  liveCrewCounts.delete(tail);
  if (getWatchSocketSnapshot().tail === tail) closeAircraftWatchSocket();
}

async function notifyServerAircraftClosed(
  tailRaw: string,
  stationIcao: string,
  turnId: string
): Promise<void> {
  const tail = norm(tailRaw);
  dropLocalTailRoomState(tail);
  await loadDurableAircraftOutbox();
  await sendDurableCloseoutEntry(
    getDurableOutboxEntry(tail)?.pendingCloseout ?? {
      tail,
      stationIcao: resolveAircraftStationIcao(stationIcao),
      turnId,
      actorName: getActorStamp(),
      closedAt: Date.now()
    }
  );
}

export async function joinOrSyncAllOpenAircraft(): Promise<void> {
  if (!canPerformOnlineAircraftSync()) return;
  await flushPendingAircraftPatches();

  await Promise.allSettled(
    getOpenAircraftTabs().map(async (ac) => {
      await awaitInFlight(inFlightCloseByTail.get(ac.tail), inFlightLeaveByTail.get(ac.tail));
      const joining = inFlightJoinByTail.get(ac.tail);
      if (joining) {
        await joining.catch(() => {});
        return;
      }

      const station = resolveAircraftStationIcao(ac.stationIcao);
      try {
        if (hasDirtyOutboxForTail(ac.tail)) await flushTailOutboxBeforePull(ac.tail);
        const syncStartSeq = getLocalTailMutationSeq(ac.tail);
        const res = await apiFetchJson<AircraftSyncResponse>(
          `/api/aircraft/sync?station=${encodeURIComponent(station)}&tail=${encodeURIComponent(ac.tail)}`,
          { auth: "crew", diagnosticScope: "AC_SYNC" }
        );
        if (res.aircraft?.closed) {
          if (await forwardRemoteClose(ac.tail, station, res.aircraft)) {
            clearDurableOutboxForTailTurn(ac.tail, res.aircraft.turnId);
            return;
          }
        } else if (res.aircraft) {
          syncedTails.add(ac.tail);
          liveCrewCounts.set(ac.tail, Math.max(1, res.crewCount ?? 1));
          if (
            hasDirtyOutboxForTail(ac.tail) ||
            getLocalTailMutationSeq(ac.tail) !== syncStartSeq ||
            pendingWrites.has(ac.tail) ||
            hasInFlightAircraftOps(ac.tail)
          ) {
            await flushTailOutboxBeforePull(ac.tail);
          } else {
            await applyRemoteAircraftPatch(ac.tail, station, res.aircraft, false);
          }
          return;
        }

        const latest = getOpenAircraftTabs().find((t) => t.id === ac.id);
        if (latest)
          await joinSingleAircraftTurn({
            ...toSyncedAircraftSnapshot(latest),
            stationIcao: station
          });
      } catch (err: unknown) {
        await handleRevokedCrewTokenError(err);
      }
    })
  );
}

export function getAircraftCommsVisualState(ac: AircraftTabRecord): AircraftCommsVisual {
  const station = resolveAircraftStationIcao(ac.stationIcao);
  const sta3 = normalizeStation3(station) || getHomeStation3() || "---";
  if (!isCrewUnlocked())
    return { tone: "sync-offline", label: "CREW COMMS — SCAN CREW QR TO UNLOCK" };
  const roomId = makeAircraftRoomId(station, ac.tail);
  const active = inspectActiveCommsRoom(roomId);
  const hadLive = syncedTails.has(ac.tail) || Boolean(active?.active);
  const watchSnap = getWatchSocketSnapshot();
  let tone: AircraftCommsTone = "sync-offline";
  let suffix = "STANDBY";
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    tone = hadLive ? "sync-dropped" : "sync-offline";
    suffix = "OFFLINE";
  } else if (active?.active) {
    if (active.connected) {
      tone = "sync-live";
      suffix = `LIVE • ${Math.max(1, active.crewCount)} ACTIVE`;
    } else if (active.connecting) {
      tone = "sync-connecting";
      suffix = "CONNECTING...";
    } else {
      tone = "sync-dropped";
      suffix = "DISCONNECTED";
    }
  } else if (watchSnap.roomId === roomId && watchSnap.state === "connecting") {
    tone = "sync-connecting";
    suffix = "CONNECTING...";
  } else if (
    watchSnap.roomId === roomId &&
    watchSnap.state !== "live" &&
    hadLive &&
    isReconnectHaltedByProbe()
  ) {
    tone = "sync-dropped";
    suffix = "DISCONNECTED";
  } else if (
    (watchSnap.roomId === roomId && watchSnap.state === "live") ||
    syncedTails.has(ac.tail)
  ) {
    tone = "sync-live";
    suffix = `LIVE • ${Math.max(1, liveCrewCounts.get(ac.tail) ?? 1)} ACTIVE`;
  }
  return { tone, label: `CREW COMMS • ${sta3} • ${suffix}` };
}

async function teardownDetachedAircraftCommsAndWatch(
  tailRaw: string,
  stationIcao: string
): Promise<void> {
  const tail = norm(tailRaw);
  dropLocalTailRoomState(tail);
  await onDetachedRoomTeardownHook?.(tail, resolveAircraftStationIcao(stationIcao));
  notifySyncUiStateChanged();
}

async function postAircraftLeave(
  tailRaw: string,
  stationIcao: string,
  turnIdRaw: string
): Promise<void> {
  const tail = norm(tailRaw);
  const turnId = turnIdRaw.trim();
  if (!tail || !turnId || !canPerformOnlineAircraftSync()) return;
  const station = resolveAircraftStationIcao(stationIcao);
  await runTracked(inFlightLeaveByTail, tail, async () => {
    try {
      await apiFetchJson("/api/aircraft/leave", {
        method: "POST",
        auth: "crew",
        body: { tail, station, turnId, callsign: getActorStamp() },
        diagnosticScope: "AC_LEAVE"
      });
      emitAppEvent("live_board_changed", { reason: "ac_left" });
    } catch (err: unknown) {
      await handleRevokedCrewTokenError(err);
    }
  });
}

export function bindAircraftSyncLifecycle(): void {
  void loadDurableAircraftOutbox();
  registerWatchMissingAircraftHook(() => {
    void joinOrSyncAllOpenAircraft();
  });
  registerAircraftSyncHooks({
    onAircraftAdded: (snapshot) => joinSingleAircraftTurn(snapshot),
    onAircraftMutated: (snapshot) => queueDebouncedAircraftPatch(snapshot),
    onAircraftClosedOut: (tail, stationIcao, turnId) =>
      void notifyServerAircraftClosed(tail, stationIcao, turnId),
    onAircraftDetachedTeardown: (tail, stationIcao) =>
      teardownDetachedAircraftCommsAndWatch(tail, stationIcao),
    onAircraftLeftTurn: (tail, stationIcao, turnId) => {
      void postAircraftLeave(tail, stationIcao, turnId);
    }
  });
}
