import {
  toSyncedAircraftSnapshot,
  type AircraftSyncedSnapshot,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import {
  applyRemoteAircraftPatch,
  getOpenAircraftTabs,
  handleRemoteAircraftCloseout,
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
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import {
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
  isPagesPreviewHostname,
  isReconnectHaltedByProbe,
  notifySyncUiStateChanged
} from "@features/crew-comms/reconnect-guard";
import { LIMITS } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { normalizeStation3 } from "@shared/lib/format";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { recordOutgoingTabAircraftOp } from "@shared/lib/tab-sync";
import { showToast } from "@shared/ui/toast-modal";

export {
  closeAircraftWatchSocket,
  makeAircraftRoomId,
  registerCommsRoomBridge,
  syncPassiveAircraftWatchSocket
};

export type AircraftCommsTone =
  | "sync-offline"
  | "sync-connecting"
  | "sync-live"
  | "sync-dropped";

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
const inFlightJoinByTail = new Map<string, Promise<void>>();
let onRevokedCommsHook: (() => void) | null = null;

export function registerRevokedCommsHook(cb: () => void): void {
  onRevokedCommsHook = cb;
}

export function hasPendingAircraftPatches(): boolean {
  return pendingWrites.size > 0;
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
    (err.code === "CREW_TOKEN_INVALID" ||
      err.code === "CREW_TOKEN_REVOKED" ||
      err.code === "CREW_ACCESS_DENIED" ||
      err.code === "CREW_GROUP_SUSPENDED")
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

async function joinSingleAircraftTurn(
  snapshot: AircraftSyncedSnapshot
): Promise<void> {
  const tail = snapshot.tail.trim().toUpperCase();
  const runJoin = async (): Promise<void> => {
    const closing = inFlightCloseByTail.get(tail);
    if (closing) {
      await closing.catch(() => {});
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.onLine ||
      isPagesPreviewHostname() ||
      !isProfileUnlocked() ||
      !isCrewUnlocked()
    ) {
      return;
    }
    const currentLocal = getOpenAircraftTabs().find((t) => t.tail === tail);
    if (!currentLocal) return;
    if (
      snapshot.turnId &&
      currentLocal.turnId &&
      currentLocal.turnId !== snapshot.turnId
    ) {
      return;
    }

    const station = getHomeStationIcao() || currentLocal.stationIcao;
    const roomId = makeAircraftRoomId(station, tail);
    const prof = getProfile();
    const latestSnap = toSyncedAircraftSnapshot(currentLocal);

    try {
      recordOutgoingTabAircraftOp({
        tail,
        stationIcao: station,
        kind: "update"
      });
      const joinRes = await apiFetchJson<AircraftSyncResponse>(
        "/api/aircraft/join",
        {
          method: "POST",
          auth: "crew",
          body: {
            roomId,
            station,
            tail,
            actorName: getActorStamp(prof),
            deviceId: prof.deviceId,
            aircraft: { ...latestSnap, stationIcao: station }
          },
          diagnosticScope: "AC_JOIN"
        }
      );
      syncedTails.add(tail);
      liveCrewCounts.set(tail, Math.max(1, joinRes.crewCount ?? 1));
      if (joinRes.aircraft && !joinRes.aircraft.closed) {
        await applyRemoteAircraftPatch(tail, station, joinRes.aircraft, false);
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

async function sendAircraftPatchImmediate(snapshot: AircraftSyncedSnapshot): Promise<void> {
  const tail = snapshot.tail.trim().toUpperCase();
  const closing = inFlightCloseByTail.get(tail);
  if (closing) await closing.catch(() => {});
  const joining = inFlightJoinByTail.get(tail);
  if (joining) await joining.catch(() => {});

  if (
    typeof navigator === "undefined" ||
    !navigator.onLine ||
    isPagesPreviewHostname() ||
    !isProfileUnlocked() ||
    !isCrewUnlocked()
  ) {
    return;
  }
  const currentLocal = getOpenAircraftTabs().find((t) => t.tail === tail);
  if (!currentLocal) return;
  if (
    snapshot.turnId &&
    currentLocal.turnId &&
    currentLocal.turnId !== snapshot.turnId
  ) {
    return;
  }

  const station = getHomeStationIcao() || snapshot.stationIcao;
  const roomId = makeAircraftRoomId(station, tail);
  const prof = getProfile();
  const latestSnap = toSyncedAircraftSnapshot(currentLocal);

  try {
    recordOutgoingTabAircraftOp({
      tail,
      stationIcao: station,
      kind: "update"
    });
    const res = await apiFetchJson<AircraftSyncResponse>("/api/aircraft/update", {
      method: "POST",
      auth: "crew",
      body: {
        roomId,
        station,
        tail,
        actorName: getActorStamp(prof),
        deviceId: prof.deviceId,
        bumpAction: true,
        patch: { ...latestSnap, stationIcao: station }
      },
      diagnosticScope: "AC_SYNC"
    });
    if (res.closed || res.aircraft?.closed) {
      const didClose = await handleRemoteAircraftCloseout(tail, station, {
        ...(res.aircraft?.turnId ? { closedTurnId: res.aircraft.turnId } : {}),
        ...(typeof res.aircraft?.closedAt === "number"
          ? { closedAt: res.aircraft.closedAt }
          : {}),
        wasSyncedToRoom: syncedTails.has(tail)
      });
      if (!didClose) {
        await joinSingleAircraftTurn(latestSnap);
      }
      return;
    }
    syncedTails.add(tail);
    if (res.aircraft) {
      await applyRemoteAircraftPatch(tail, station, res.aircraft, false);
    }
    emitAppEvent("live_board_changed", { reason: "ac_updated" });
  } catch (err: unknown) {
    await handleRevokedCrewTokenError(err);
  }
}

function queueDebouncedAircraftPatch(snapshot: AircraftSyncedSnapshot): void {
  if (!isProfileUnlocked() || !isCrewUnlocked()) return;
  const key = snapshot.tail;
  const existing = pendingWrites.get(key);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    const entry = pendingWrites.get(key);
    pendingWrites.delete(key);
    notifySyncUiStateChanged();
    if (entry) void sendAircraftPatchImmediate(entry.snapshot);
  }, LIMITS.AC_SYNC_DEBOUNCE_MS);
  pendingWrites.set(key, { snapshot, timer });
  notifySyncUiStateChanged();
}

export async function flushPendingAircraftPatches(): Promise<void> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    notifySyncUiStateChanged();
    return;
  }
  const entries = Array.from(pendingWrites.values());
  pendingWrites.clear();
  for (const entry of entries) clearTimeout(entry.timer);
  notifySyncUiStateChanged();
  await Promise.allSettled(entries.map((entry) => sendAircraftPatchImmediate(entry.snapshot)));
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

  const runClose = async (): Promise<void> => {
    const joining = inFlightJoinByTail.get(tail);
    if (joining) await joining.catch(() => {});

    if (
      typeof navigator === "undefined" ||
      !navigator.onLine ||
      isPagesPreviewHostname() ||
      !isProfileUnlocked() ||
      !isCrewUnlocked()
    ) {
      return;
    }
    const station = getHomeStationIcao() || stationIcao;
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
          ...(turnId ? { turnId } : {}),
          actorName: getActorStamp(prof),
          deviceId: prof.deviceId
        },
        diagnosticScope: "AC_CLOSE"
      });
      emitAppEvent("live_board_changed", { reason: "ac_closed" });
    } catch (err: unknown) {
      await handleRevokedCrewTokenError(err);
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

export async function joinOrSyncAllOpenAircraft(): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    !navigator.onLine ||
    isPagesPreviewHostname() ||
    !isProfileUnlocked() ||
    !isCrewUnlocked()
  ) {
    return;
  }
  await flushPendingAircraftPatches();
  const station = getHomeStationIcao();
  if (!station) return;
  const prof = getProfile();

  await Promise.allSettled(
    getOpenAircraftTabs().map(async (ac) => {
      const closing = inFlightCloseByTail.get(ac.tail);
      if (closing) await closing.catch(() => {});
      const joining = inFlightJoinByTail.get(ac.tail);
      if (joining) {
        await joining.catch(() => {});
        return;
      }

      try {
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
            wasSyncedToRoom: syncedTails.has(ac.tail)
          });
          if (didClose) {
            return;
          }
        } else if (res.aircraft) {
          syncedTails.add(ac.tail);
          liveCrewCounts.set(ac.tail, Math.max(1, res.crewCount ?? 1));
          await applyRemoteAircraftPatch(ac.tail, station, res.aircraft, false);
          return;
        }

        const latest = getOpenAircraftTabs().find((t) => t.id === ac.id);
        if (latest) {
          await joinSingleAircraftTurn({
            ...toSyncedAircraftSnapshot(latest),
            stationIcao: station
          });
        }
        void prof;
      } catch (err: unknown) {
        await handleRevokedCrewTokenError(err);
      }
    })
  );
}

export function getAircraftCommsVisualState(ac: AircraftTabRecord): AircraftCommsVisual {
  const sta3 = getHomeStation3() || normalizeStation3(ac.stationIcao) || "---";
  if (!isCrewUnlocked()) {
    return { tone: "sync-offline", label: "CREW COMMS — SCAN CREW QR TO UNLOCK" };
  }
  const station = getHomeStationIcao() || ac.stationIcao;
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

export function bindAircraftSyncLifecycle(): void {
  registerWatchMissingAircraftHook(() => {
    void joinOrSyncAllOpenAircraft();
  });
  registerAircraftSyncHooks({
    onAircraftAdded: (snapshot) => void joinSingleAircraftTurn(snapshot),
    onAircraftMutated: (snapshot) => queueDebouncedAircraftPatch(snapshot),
    onAircraftClosedOut: (tail, stationIcao, turnId) =>
      void notifyServerAircraftClosed(tail, stationIcao, turnId)
  });
}
