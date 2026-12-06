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
  notifySyncUiStateChanged
} from "@features/crew-comms/reconnect-guard";
import { LIMITS } from "@shared/config/constants";
import { normalizeStation3 } from "@shared/lib/format";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { showToast } from "@shared/ui/toast-modal";

export {
  closeAircraftWatchSocket,
  makeAircraftRoomId,
  registerCommsRoomBridge,
  syncPassiveAircraftWatchSocket
};

export type AircraftCommsTone = "sync-offline" | "sync-connecting" | "sync-live";

export interface AircraftCommsVisual {
  readonly tone: AircraftCommsTone;
  readonly label: string;
}

interface AircraftSyncResponse {
  readonly aircraft?: (AircraftSyncedSnapshot & {
    readonly closed?: boolean;
    readonly closedBy?: string;
  }) | null;
  readonly crewCount?: number;
  readonly closed?: boolean;
}

interface PendingPatchEntry {
  readonly snapshot: AircraftSyncedSnapshot;
  readonly timer: ReturnType<typeof setTimeout>;
}

const pendingWrites = new Map<string, PendingPatchEntry>();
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

async function sendAircraftPatchImmediate(snapshot: AircraftSyncedSnapshot): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    !navigator.onLine ||
    isPagesPreviewHostname() ||
    !isProfileUnlocked() ||
    !isCrewUnlocked()
  ) {
    return;
  }
  const station = getHomeStationIcao() || snapshot.stationIcao;
  const roomId = makeAircraftRoomId(station, snapshot.tail);
  const prof = getProfile();

  try {
    const res = await apiFetchJson<AircraftSyncResponse>("/api/aircraft/update", {
      method: "POST",
      auth: "crew",
      body: {
        roomId,
        station,
        tail: snapshot.tail,
        actorName: getActorStamp(prof),
        deviceId: prof.deviceId,
        patch: { ...snapshot, stationIcao: station }
      },
      diagnosticScope: "AC_SYNC"
    });
    if (res.closed || res.aircraft?.closed) {
      await handleRemoteAircraftCloseout(snapshot.tail, station);
      return;
    }
    syncedTails.add(snapshot.tail);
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

async function notifyServerAircraftClosed(tail: string, stationIcao: string): Promise<void> {
  const pending = pendingWrites.get(tail);
  if (pending) {
    clearTimeout(pending.timer);
    pendingWrites.delete(tail);
  }
  syncedTails.delete(tail);
  liveCrewCounts.delete(tail);
  if (getWatchSocketSnapshot().tail === tail) closeAircraftWatchSocket();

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
    await apiFetchJson("/api/aircraft/close", {
      method: "POST",
      auth: "crew",
      body: {
        roomId: makeAircraftRoomId(station, tail),
        station,
        tail,
        actorName: getActorStamp(prof),
        deviceId: prof.deviceId
      },
      diagnosticScope: "AC_CLOSE"
    });
  } catch (err: unknown) {
    await handleRevokedCrewTokenError(err);
  }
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
      const roomId = makeAircraftRoomId(station, ac.tail);
      try {
        const res = await apiFetchJson<AircraftSyncResponse>(
          `/api/aircraft/sync?station=${encodeURIComponent(station)}&tail=${encodeURIComponent(ac.tail)}`,
          { auth: "crew", diagnosticScope: "AC_SYNC" }
        );
        if (res.aircraft?.closed) {
          await handleRemoteAircraftCloseout(ac.tail, station);
          return;
        }
        if (res.aircraft) {
          syncedTails.add(ac.tail);
          liveCrewCounts.set(ac.tail, Math.max(1, res.crewCount ?? 1));
          await applyRemoteAircraftPatch(ac.tail, station, res.aircraft, false);
        } else {
          const joinRes = await apiFetchJson<AircraftSyncResponse>("/api/aircraft/join", {
            method: "POST",
            auth: "crew",
            body: {
              roomId,
              station,
              tail: ac.tail,
              actorName: getActorStamp(prof),
              deviceId: prof.deviceId,
              aircraft: { ...toSyncedAircraftSnapshot(ac), stationIcao: station }
            },
            diagnosticScope: "AC_JOIN"
          });
          syncedTails.add(ac.tail);
          liveCrewCounts.set(ac.tail, Math.max(1, joinRes.crewCount ?? 1));
          if (joinRes.aircraft && !joinRes.aircraft.closed) {
            await applyRemoteAircraftPatch(ac.tail, station, joinRes.aircraft, false);
          }
        }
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
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { tone: "sync-offline", label: `CREW COMMS • ${sta3} • OFFLINE` };
  }

  const station = getHomeStationIcao() || ac.stationIcao;
  const roomId = makeAircraftRoomId(station, ac.tail);
  const activeInspect = inspectActiveCommsRoom(roomId);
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
    onAircraftMutated: (snapshot) => queueDebouncedAircraftPatch(snapshot),
    onAircraftClosedOut: (tail, stationIcao) => void notifyServerAircraftClosed(tail, stationIcao)
  });
}
