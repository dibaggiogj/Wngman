import { toSyncedAircraftSnapshot, type AircraftSyncedSnapshot, type AircraftTabRecord } from "@entities/aircraft/model";
import {
  acknowledgeDurableOutboxCloseoutSent, acknowledgeDurableOutboxPatchSent,
  clearDurableOutboxForTailTurn, getAllDirtyDurableOutboxPatches, getAllPendingDurableCloseouts,
  getDurableOutboxEntry, hasAnyDurableOutboxPending, hasDirtyOutboxForTail,
  loadDurableAircraftOutbox, type DurablePendingCloseout
} from "@entities/aircraft/outbox-merge";
import {
  applyRemoteAircraftPatch, getOpenAircraftTabs, handleRemoteAircraftCloseout,
  markAircraftTabSyncedClean, registerAircraftSyncHooks, setAircraftUnreadComms
} from "@entities/aircraft/store";
import { purgeCachedLiveBoards } from "@entities/live-board/model";
import {
  getActorStamp, getHomeStation3, getHomeStationIcao, getProfile,
  isCrewUnlocked, isProfileUnlocked, updateProfile
} from "@entities/profile/store";
import {
  closeAircraftWatchSocket, getWatchSocketSnapshot, inspectActiveCommsRoom, liveCrewCounts,
  makeAircraftRoomId, registerCommsRoomBridge, registerWatchMissingAircraftHook,
  resetAircraftWatchGroupState, syncedTails, syncPassiveAircraftWatchSocket
} from "@features/crew-comms/ac-watch-socket";
import {
  REVOKED_CREW_ERROR_CODES, isPagesPreviewHostname, isReconnectHaltedByProbe, notifySyncUiStateChanged
} from "@features/crew-comms/reconnect-guard";
import { LIMITS } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { normalizeStation3 } from "@shared/lib/format";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { recordOutgoingTabAircraftOp } from "@shared/lib/tab-sync";
import { showToast } from "@shared/ui/toast-modal";

export { closeAircraftWatchSocket, makeAircraftRoomId, registerCommsRoomBridge, syncPassiveAircraftWatchSocket };

export type AircraftCommsTone = "sync-offline" | "sync-connecting" | "sync-live" | "sync-dropped";

export interface AircraftCommsVisual {
  readonly tone: AircraftCommsTone;
  readonly label: string;
}

interface AircraftSyncResponse {
  readonly aircraft?: (AircraftSyncedSnapshot & {
    readonly closed?: boolean;
    readonly closedBy?: string;
    readonly closedAt?: number;
  }) | null;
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
let onDetachedRoomTeardownHook: ((tail: string, stationIcao: string) => void | Promise<void>) | null = null;

export function registerRevokedCommsHook(cb: () => void): void {
  onRevokedCommsHook = cb;
}

export function registerDetachedAircraftRoomTeardown(
  cb: (tail: string, stationIcao: string) => void | Promise<void>
): void {
  onDetachedRoomTeardownHook = cb;
}

export function isAircraftTailSyncedToServer(tailRaw: string): boolean {
  const tail = tailRaw.trim().toUpperCase();
  if (!tail) return false;
  if (syncedTails.has(tail)) return true;
  const roomId = makeAircraftRoomId(resolveAircraftStationIcao(undefined), tail);
  return Boolean(inspectActiveCommsRoom(roomId)?.connected);
}

export function hasPendingAircraftPatches(): boolean {
  return pendingWrites.size > 0 || hasAnyDurableOutboxPending();
}

export function resolveAircraftStationIcao(
  acStationIcao: string | undefined
): string {
  return (acStationIcao || getHomeStationIcao() || "KDAL").trim().toUpperCase();
}

export function resetAircraftSyncLiveBindings(): void {
  for (const entry of pendingWrites.values()) {
    clearTimeout(entry.timer);
  }
  pendingWrites.clear();
  resetAircraftWatchGroupState();
  for (const ac of getOpenAircraftTabs()) {
    if (ac.hasUnreadComms) {
      void setAircraftUnreadComms(ac.tail, false);
    }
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
    await updateProfile({
      crewToken: "",
      crewGroupId: "",
      crewSharePayload: "",
      crewGraceExpiresAt: null
    });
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

function canPerformOnlineAircraftSync(): boolean {
  return !(
    typeof navigator === "undefined" ||
    !navigator.onLine ||
    isPagesPreviewHostname() ||
    !isProfileUnlocked() ||
    !isCrewUnlocked()
  );
}

async function joinSingleAircraftTurn(
  snapshot: AircraftSyncedSnapshot
): Promise<void> {
  const tail = snapshot.tail.trim().toUpperCase();
  const runJoin = async (): Promise<void> => {
    const closing = inFlightCloseByTail.get(tail);
    if (closing) await closing.catch(() => {});
    const leaving = inFlightLeaveByTail.get(tail);
    if (leaving) await leaving.catch(() => {});
    if (!canPerformOnlineAircraftSync()) return;

    const currentLocal = getOpenAircraftTabs().find((t) => t.tail === tail);
    if (!currentLocal) return;
    if (
      snapshot.turnId &&
      currentLocal.turnId &&
      currentLocal.turnId !== snapshot.turnId
    ) {
      return;
    }

    const station = resolveAircraftStationIcao(currentLocal.stationIcao);
    const roomId = makeAircraftRoomId(station, tail);
    const prof = getProfile();
    const latestSnap = toSyncedAircraftSnapshot(currentLocal);
    const outbox = getDurableOutboxEntry(tail);

    try {
      recordOutgoingTabAircraftOp({ tail, stationIcao: station, kind: "update" });
      const joinRes = await apiFetchJson<AircraftSyncResponse>("/api/aircraft/join", {
        method: "POST",
        auth: "crew",
        body: {
          roomId, station, tail, actorName: getActorStamp(prof), deviceId: prof.deviceId,
          aircraft: {
            ...latestSnap, stationIcao: station, clientNowMs: Date.now(),
            deletedIds: outbox?.deletedIds ?? { loto: [], timers: [], notes: [], cowls: {} }
          }
        },
        diagnosticScope: "AC_JOIN"
      });
      syncedTails.add(tail);
      liveCrewCounts.set(tail, Math.max(1, joinRes.crewCount ?? 1));
      if (joinRes.aircraft && !joinRes.aircraft.closed) {
        if (hasDirtyOutboxForTail(tail)) {
          await flushTailOutboxBeforePull(tail);
        } else {
          await applyRemoteAircraftPatch(tail, station, joinRes.aircraft, false);
        }
      }
      emitAppEvent("live_board_changed", { reason: "ac_joined" });
    } catch (err: unknown) {
      await handleRevokedCrewTokenError(err);
    }
  };

  const task = runJoin().finally(() => {
    if (inFlightJoinByTail.get(tail) === task) {
      inFlightJoinByTail.delete(tail);
    }
  });
  inFlightJoinByTail.set(tail, task);
  await task;
}

async function sendAircraftPatchImmediate(
  snapshot: AircraftSyncedSnapshot
): Promise<void> {
  const tail = snapshot.tail.trim().toUpperCase();
  const prevInFlight = inFlightPatchByTail.get(tail);
  if (prevInFlight) await prevInFlight.catch(() => {});

  const runPatch = async (): Promise<void> => {
    const closing = inFlightCloseByTail.get(tail);
    if (closing) await closing.catch(() => {});
    const joining = inFlightJoinByTail.get(tail);
    if (joining) await joining.catch(() => {});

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
    if (!workingSnap) return;

    if (
      snapshot.turnId &&
      workingSnap.turnId &&
      workingSnap.turnId !== snapshot.turnId
    ) {
      return;
    }

    const sentSeq = outboxEntry?.mutationSeq ?? 0;
    const sentTurnId = workingSnap.turnId ?? "";
    const station = resolveAircraftStationIcao(workingSnap.stationIcao);
    const roomId = makeAircraftRoomId(station, tail);
    const prof = getProfile();

    try {
      recordOutgoingTabAircraftOp({ tail, stationIcao: station, kind: "update" });
      const res = await apiFetchJson<AircraftSyncResponse>("/api/aircraft/update", {
        method: "POST",
        auth: "crew",
        body: {
          roomId, station, tail, actorName: getActorStamp(prof), deviceId: prof.deviceId, bumpAction: true,
          patch: {
            ...workingSnap, stationIcao: station, clientNowMs: Date.now(),
            deletedIds: outboxEntry?.deletedIds ?? { loto: [], timers: [], notes: [], cowls: {} }
          }
        },
        diagnosticScope: "AC_SYNC"
      });

      if (res.closed || res.aircraft?.closed) {
        const didClose = await handleRemoteAircraftCloseout(tail, station, {
          ...(res.aircraft?.turnId ? { closedTurnId: res.aircraft.turnId } : {}),
          ...(typeof res.aircraft?.closedAt === "number"
            ? { closedAt: res.aircraft.closedAt }
            : {}),
          ...(res.aircraft?.closedBy ? { closedBy: res.aircraft.closedBy } : {}),
          wasSyncedToRoom: syncedTails.has(tail)
        });
        if (!didClose && !currentLocal?.dirtySync) {
          await joinSingleAircraftTurn(workingSnap);
        }
        notifySyncUiStateChanged();
        return;
      }

      syncedTails.add(tail);
      const isLatestSeq = acknowledgeDurableOutboxPatchSent(
        tail,
        sentSeq,
        sentTurnId
      );
      notifySyncUiStateChanged();

      if (isLatestSeq) {
        await markAircraftTabSyncedClean(tail, sentTurnId);
        if (res.aircraft) {
          await applyRemoteAircraftPatch(tail, station, res.aircraft, false);
        }
      } else {
        // Newer sequential tap arrived while this update was in flight — do NOT revert local state!
        const newestLocal = getOpenAircraftTabs().find((t) => t.tail === tail);
        if (newestLocal) {
          queueDebouncedAircraftPatch(toSyncedAircraftSnapshot(newestLocal));
        }
      }
      emitAppEvent("live_board_changed", { reason: "ac_updated" });
    } catch (err: unknown) {
      if (await handleRevokedCrewTokenError(err)) return;
      if (err instanceof ApiError && err.status === 409) {
        // Stale turn conflict: halt infinite outbox retry while preserving local safety items intact
        acknowledgeDurableOutboxPatchSent(tail, sentSeq, sentTurnId);
        notifySyncUiStateChanged();
        showToast(
          "TURN CHANGED ON SERVER — REVIEW LOCAL OPEN ITEMS",
          "info"
        );
        return;
      }
      if (err instanceof ApiError && (err.status === 400 || err.status === 413)) {
        acknowledgeDurableOutboxPatchSent(tail, sentSeq, sentTurnId);
        notifySyncUiStateChanged();
      }
    }
  };

  const task = runPatch().finally(() => {
    if (inFlightPatchByTail.get(tail) === task) {
      inFlightPatchByTail.delete(tail);
    }
  });
  inFlightPatchByTail.set(tail, task);
  await task;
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

async function sendDurableCloseoutEntry(
  closeout: DurablePendingCloseout
): Promise<void> {
  const tail = closeout.tail.trim().toUpperCase();
  const runClose = async (): Promise<void> => {
    const joining = inFlightJoinByTail.get(tail);
    if (joining) await joining.catch(() => {});
    if (!canPerformOnlineAircraftSync()) return;

    const station = resolveAircraftStationIcao(closeout.stationIcao);
    const prof = getProfile();
    try {
      recordOutgoingTabAircraftOp({
        tail,
        stationIcao: station,
        kind: "close"
      });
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
  };

  const task = runClose().finally(() => {
    if (inFlightCloseByTail.get(tail) === task) {
      inFlightCloseByTail.delete(tail);
    }
  });
  inFlightCloseByTail.set(tail, task);
  await task;
}

export async function flushTailOutboxBeforePull(tailRaw: string): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  await loadDurableAircraftOutbox();
  const pendingTimer = pendingWrites.get(tail);
  if (pendingTimer) {
    clearTimeout(pendingTimer.timer);
    pendingWrites.delete(tail);
  }
  const entry = getDurableOutboxEntry(tail);
  if (!entry || !canPerformOnlineAircraftSync()) return;
  if (entry.pendingCloseout) {
    await sendDurableCloseoutEntry(entry.pendingCloseout);
  }
  if (entry.dirtyPatch) {
    await sendAircraftPatchImmediate(entry.dirtyPatch);
  }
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

  const pendingCloseouts = getAllPendingDurableCloseouts();
  await Promise.allSettled(
    pendingCloseouts.map((c) => sendDurableCloseoutEntry(c))
  );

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

async function notifyServerAircraftClosed(
  tailRaw: string,
  stationIcao: string,
  turnId: string
): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const pending = pendingWrites.get(tail);
  if (pending) {
    clearTimeout(pending.timer);
    pendingWrites.delete(tail);
  }
  syncedTails.delete(tail);
  liveCrewCounts.delete(tail);
  if (getWatchSocketSnapshot().tail === tail) closeAircraftWatchSocket();

  await loadDurableAircraftOutbox();
  const outboxClose = getDurableOutboxEntry(tail)?.pendingCloseout ?? {
    tail,
    stationIcao: resolveAircraftStationIcao(stationIcao),
    turnId,
    actorName: getActorStamp(),
    closedAt: Date.now()
  };
  await sendDurableCloseoutEntry(outboxClose);
}

export async function joinOrSyncAllOpenAircraft(): Promise<void> {
  if (!canPerformOnlineAircraftSync()) return;
  await flushPendingAircraftPatches();

  await Promise.allSettled(
    getOpenAircraftTabs().map(async (ac) => {
      const closing = inFlightCloseByTail.get(ac.tail);
      if (closing) await closing.catch(() => {});
      const leaving = inFlightLeaveByTail.get(ac.tail);
      if (leaving) await leaving.catch(() => {});
      const joining = inFlightJoinByTail.get(ac.tail);
      if (joining) {
        await joining.catch(() => {});
        return;
      }

      const station = resolveAircraftStationIcao(ac.stationIcao);
      try {
        if (hasDirtyOutboxForTail(ac.tail)) {
          await flushTailOutboxBeforePull(ac.tail);
        }
        const res = await apiFetchJson<AircraftSyncResponse>(
          `/api/aircraft/sync?station=${encodeURIComponent(station)}&tail=${encodeURIComponent(ac.tail)}`,
          { auth: "crew", diagnosticScope: "AC_SYNC" }
        );
        if (res.aircraft?.closed) {
          const didClose = await handleRemoteAircraftCloseout(ac.tail, station, {
            ...(res.aircraft.turnId ? { closedTurnId: res.aircraft.turnId } : {}),
            ...(typeof res.aircraft.closedAt === "number"
              ? { closedAt: res.aircraft.closedAt }
              : {}),
            ...(res.aircraft.closedBy ? { closedBy: res.aircraft.closedBy } : {}),
            wasSyncedToRoom: syncedTails.has(ac.tail)
          });
          if (didClose) {
            clearDurableOutboxForTailTurn(ac.tail, res.aircraft.turnId);
            return;
          }
        } else if (res.aircraft) {
          syncedTails.add(ac.tail);
          liveCrewCounts.set(ac.tail, Math.max(1, res.crewCount ?? 1));
          if (hasDirtyOutboxForTail(ac.tail)) {
            await flushTailOutboxBeforePull(ac.tail);
          } else {
            await applyRemoteAircraftPatch(ac.tail, station, res.aircraft, false);
          }
          return;
        }

        const latest = getOpenAircraftTabs().find((t) => t.id === ac.id);
        if (latest) {
          await joinSingleAircraftTurn({
            ...toSyncedAircraftSnapshot(latest),
            stationIcao: station
          });
        }
      } catch (err: unknown) {
        await handleRevokedCrewTokenError(err);
      }
    })
  );
}

export function getAircraftCommsVisualState(ac: AircraftTabRecord): AircraftCommsVisual {
  const station = resolveAircraftStationIcao(ac.stationIcao);
  const sta3 = normalizeStation3(station) || getHomeStation3() || "---";
  if (!isCrewUnlocked()) {
    return { tone: "sync-offline", label: "CREW COMMS — SCAN CREW QR TO UNLOCK" };
  }
  const roomId = makeAircraftRoomId(station, ac.tail);
  const activeInspect = inspectActiveCommsRoom(roomId);
  const hadLiveSession = syncedTails.has(ac.tail) || Boolean(activeInspect?.active);

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return {
      tone: hadLiveSession ? "sync-dropped" : "sync-offline",
      label: `CREW COMMS • ${sta3} • OFFLINE`
    };
  }

  if (activeInspect?.active) {
    if (activeInspect.connected) {
      return {
        tone: "sync-live",
        label: `CREW COMMS • ${sta3} • LIVE • ${Math.max(1, activeInspect.crewCount)} ACTIVE`
      };
    }
    if (activeInspect.connecting) {
      return { tone: "sync-connecting", label: `CREW COMMS • ${sta3} • CONNECTING...` };
    }
    return { tone: "sync-dropped", label: `CREW COMMS • ${sta3} • DISCONNECTED` };
  }

  const watchSnap = getWatchSocketSnapshot();
  if (watchSnap.roomId === roomId) {
    if (watchSnap.state === "live") {
      return {
        tone: "sync-live",
        label: `CREW COMMS • ${sta3} • LIVE • ${liveCrewCounts.get(ac.tail) ?? 1} ACTIVE`
      };
    }
    if (watchSnap.state === "connecting") {
      return { tone: "sync-connecting", label: `CREW COMMS • ${sta3} • CONNECTING...` };
    }
    if (hadLiveSession && isReconnectHaltedByProbe()) {
      return { tone: "sync-dropped", label: `CREW COMMS • ${sta3} • DISCONNECTED` };
    }
  }

  if (syncedTails.has(ac.tail)) {
    return {
      tone: "sync-live",
      label: `CREW COMMS • ${sta3} • LIVE • ${liveCrewCounts.get(ac.tail) ?? 1} ACTIVE`
    };
  }
  return { tone: "sync-offline", label: `CREW COMMS • ${sta3} • STANDBY` };
}

async function teardownDetachedAircraftCommsAndWatch(
  tailRaw: string,
  stationIcao: string
): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const pending = pendingWrites.get(tail);
  if (pending) {
    clearTimeout(pending.timer);
    pendingWrites.delete(tail);
  }
  syncedTails.delete(tail);
  liveCrewCounts.delete(tail);
  if (getWatchSocketSnapshot().tail === tail) closeAircraftWatchSocket();
  await onDetachedRoomTeardownHook?.(tail, resolveAircraftStationIcao(stationIcao));
  notifySyncUiStateChanged();
}

export async function postAircraftLeave(
  tailRaw: string,
  stationIcao: string,
  turnIdRaw: string
): Promise<void> {
  const tail = tailRaw.trim().toUpperCase();
  const turnId = turnIdRaw.trim();
  if (!tail || !turnId || !canPerformOnlineAircraftSync()) return;
  const station = resolveAircraftStationIcao(stationIcao);
  const runLeave = async (): Promise<void> => {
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
  };
  const task = runLeave().finally(() => {
    if (inFlightLeaveByTail.get(tail) === task) inFlightLeaveByTail.delete(tail);
  });
  inFlightLeaveByTail.set(tail, task);
  await task;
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
