import {
  getActiveAircraft,
  type AircraftTabRecord
} from "@entities/aircraft/store";
import { purgeCachedLiveBoards } from "@entities/live-board/model";
import {
  getHomeStation3,
  getHomeStationIcao,
  getProfile,
  isCrewUnlocked,
  isProfileUnlocked,
  markRoomRead
} from "@entities/profile/store";
import {
  bindAircraftSyncLifecycle,
  flushPendingAircraftPatches,
  handleRevokedCrewTokenError,
  hasPendingAircraftPatches,
  joinOrSyncAllOpenAircraft,
  makeAircraftRoomId,
  registerCommsRoomBridge,
  registerDetachedAircraftRoomTeardown,
  registerRevokedCommsHook,
  syncPassiveAircraftWatchSocket
} from "@features/crew-comms/ac-sync";
import { getWatchSocketSnapshot } from "@features/crew-comms/ac-watch-socket";
import {
  broadcastHubRailBadges,
  getRoomSummaryStatus,
  getStationActiveLobbies,
  makeLobbyRoomId,
  normalizeLobbyName,
  pollHubRoomStatuses,
  recordHubChatSummary,
  redeemCrewInviteCodeOnHub,
  type ActiveCommsRoomSnapshot,
  type CommsChatMessage,
  type CommsQuickPingColor,
  type CommsRosterMember,
  type RoomSummaryStatus
} from "@features/crew-comms/comms-hub";
import {
  connectActiveCommsRoom,
  getActiveCommsRoom,
  getActiveVoiceRoomId,
  getCurrentCommsPage,
  getPocketLockContext,
  isRoomUnread,
  leaveActiveCommsRoom,
  notifyCommsUiListeners,
  onCommsUiUpdate,
  sendCommsChatMessage,
  sendCommsQuickPing,
  sendRoomViewStateIfConnected,
  sendVoiceStateToRoom,
  setCurrentCommsPage,
  teardownAllLiveCommsForRevokeOrSwitch,
  viewedRoomId
} from "@features/crew-comms/comms-room-socket";
import { isPocketLockActive } from "@features/crew-comms/pocket-lock-bridge";
import {
  isPagesPreviewHostname,
  isSyncSpinning,
  notifySyncUiStateChanged,
  onSyncUiStateChange,
  registerManualSyncCallbacks,
  resetReconnectGuardState,
  shouldShowRailSyncIndicatorDot,
  triggerManualCrewSync
} from "@features/crew-comms/reconnect-guard";
import {
  getVoiceSnapshot,
  onVoiceStateChange
} from "@features/crew-comms/sfu-voice";
import { LIMITS } from "@shared/config/constants";
import { registerCommsDiagnosticsProvider } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { apiFetchJson } from "@shared/lib/http";
import { showToast } from "@shared/ui/toast-modal";

export {
  getActiveCommsRoom,
  getActiveVoiceRoomId,
  getPocketLockContext,
  getRoomSummaryStatus,
  getStationActiveLobbies,
  isPagesPreviewHostname,
  isRoomUnread,
  isSyncSpinning,
  leaveActiveCommsRoom,
  makeLobbyRoomId,
  normalizeLobbyName,
  onCommsUiUpdate,
  onSyncUiStateChange,
  sendCommsChatMessage,
  sendCommsQuickPing,
  shouldShowRailSyncIndicatorDot,
  triggerManualCrewSync,
  type ActiveCommsRoomSnapshot,
  type CommsChatMessage,
  type CommsQuickPingColor,
  type CommsRosterMember,
  type RoomSummaryStatus
};

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollingEnabled = false;

export async function redeemCrewInviteCode(rawInviteCode: string): Promise<{
  readonly ok: boolean;
  readonly cancelled?: boolean;
  readonly switched?: boolean;
  readonly error?: string;
}> {
  const res = await redeemCrewInviteCodeOnHub(
    rawInviteCode,
    viewedRoomId(),
    getActiveCommsRoom().roomId
  );
  notifyCommsUiListeners();
  return res;
}

export async function pollStationRoomStatuses(force = false): Promise<void> {
  await pollHubRoomStatuses(viewedRoomId(), getActiveCommsRoom().roomId, force);
  if (force) {
    emitAppEvent("live_board_changed", { reason: "manual_sync" });
  }
  notifyCommsUiListeners();
}

function scheduleNextPoll(): void {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (
    !pollingEnabled ||
    isPagesPreviewHostname() ||
    (typeof document !== "undefined" && document.hidden)
  ) {
    return;
  }
  const delay =
    getCurrentCommsPage() === "lobbies"
      ? LIMITS.LOBBY_POLL_ACTIVE_MS + Math.floor(Math.random() * 2_000)
      : LIMITS.LOBBY_POLL_IDLE_MS +
        Math.floor(Math.random() * LIMITS.LOBBY_POLL_JITTER_MS);

  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollStationRoomStatuses(false).finally(() => scheduleNextPoll());
  }, delay);
}

export async function createOrOpenStationLobby(
  rawLobbyName: string
): Promise<boolean> {
  if (!isProfileUnlocked()) {
    showToast("COMPLETE PROFILE UNLOCK FIRST", "error");
    return false;
  }
  if (!isCrewUnlocked()) {
    showToast("SCAN CREW QR TO UNLOCK CREW LOBBIES", "error");
    return false;
  }
  const cleanName = normalizeLobbyName(rawLobbyName);
  if (cleanName.length < LIMITS.LOBBY_NAME_MIN_LEN) {
    showToast("LOBBY NAME MUST BE 2–24 CHARACTERS", "error");
    return false;
  }
  const stationIcao = getHomeStationIcao();
  const roomId = makeLobbyRoomId(stationIcao, cleanName);

  try {
    await apiFetchJson("/api/lobbies/create", {
      method: "POST",
      auth: "crew",
      body: {
        station: stationIcao,
        lobbyName: cleanName,
        deviceId: getProfile().deviceId
      },
      diagnosticScope: "LOBBY_CREATE"
    });
  } catch (err: unknown) {
    if (await handleRevokedCrewTokenError(err)) return false;
  }

  connectActiveCommsRoom({
    roomId,
    roomType: "lobby",
    stationIcao,
    title: `${getHomeStation3()} — ${cleanName}`,
    lobbyName: cleanName,
    tail: ""
  });
  emitAppEvent("navigate", { page: "comms" });
  return true;
}

export function openAircraftCommsRoom(ac: AircraftTabRecord): boolean {
  if (!isProfileUnlocked()) {
    showToast("COMPLETE PROFILE UNLOCK FIRST", "error");
    return false;
  }
  if (!isCrewUnlocked()) {
    emitAppEvent("navigate", { page: "lobbies" });
    showToast("SCAN CREW QR ON LOBBIES TO UNLOCK CREW COMMS", "info");
    return false;
  }
  const stationIcao = ac.stationIcao || getHomeStationIcao();
  connectActiveCommsRoom({
    roomId: makeAircraftRoomId(stationIcao, ac.tail),
    roomType: "ac",
    stationIcao,
    title: `${ac.tail} — CREW COMMS`,
    lobbyName: "",
    tail: ac.tail
  });
  emitAppEvent("navigate", { page: "comms" });
  return true;
}

export function initCrewCommsFeature(): void {
  bindAircraftSyncLifecycle();
  registerRevokedCommsHook(() => {
    teardownAllLiveCommsForRevokeOrSwitch();
  });
  registerDetachedAircraftRoomTeardown(async (tail, stationIcao) => {
    const roomState = getActiveCommsRoom();
    const targetRoomId = makeAircraftRoomId(stationIcao, tail);
    if (
      roomState.roomType === "ac" &&
      (roomState.roomId === targetRoomId ||
        roomState.tail.toUpperCase() === tail)
    ) {
      await leaveActiveCommsRoom();
    }
  });
  registerManualSyncCallbacks({
    flushPatches: flushPendingAircraftPatches,
    syncOpenAircraft: joinOrSyncAllOpenAircraft,
    pollRoomStatuses: () => pollStationRoomStatuses(true),
    reconnectSockets: () => {
      const roomState = getActiveCommsRoom();
      if (
        roomState.roomId &&
        roomState.roomType &&
        !roomState.connected &&
        !roomState.connecting
      ) {
        connectActiveCommsRoom({
          roomId: roomState.roomId,
          roomType: roomState.roomType,
          stationIcao: roomState.stationIcao,
          title: roomState.title,
          lobbyName: roomState.lobbyName,
          tail: roomState.tail
        });
      }
      syncPassiveAircraftWatchSocket();
    },
    onRevokedTeardown: teardownAllLiveCommsForRevokeOrSwitch,
    hasPendingIndicator: () => {
      if (hasPendingAircraftPatches()) return true;
      const roomState = getActiveCommsRoom();
      if (roomState.roomId && !roomState.connected && !roomState.connecting) {
        return true;
      }
      const ac = getActiveAircraft();
      if (ac && (!roomState.roomId || roomState.roomType !== "ac")) {
        const snap = getWatchSocketSnapshot();
        if (snap.state === "offline") return true;
      }
      return false;
    }
  });
  registerCommsDiagnosticsProvider(() => {
    const roomState = getActiveCommsRoom();
    const v = getVoiceSnapshot();
    const voiceMode = isPocketLockActive()
      ? "pocket-lock"
      : v.joined && v.hotMic
        ? "hotmic"
        : v.joined
          ? "ptt"
          : "idle";
    const offline =
      (typeof navigator !== "undefined" && !navigator.onLine) ||
      (!roomState.connected && getWatchSocketSnapshot().state === "offline");
    const commsState = !isCrewUnlocked()
      ? "locked"
      : offline
        ? "offline"
        : "live";
    return { commsState, voiceMode };
  });
  registerCommsRoomBridge({
    inspectActiveRoom: (roomId) => {
      const roomState = getActiveCommsRoom();
      return {
        active: roomState.roomId === roomId,
        connected: roomState.roomId === roomId && roomState.connected,
        connecting: roomState.roomId === roomId && roomState.connecting,
        crewCount: new Set(
          roomState.roster.map((r) => r.deviceId || r.clientId)
        ).size
      };
    },
    recordChatSummary: (roomId, meta) => {
      recordHubChatSummary(
        roomId,
        viewedRoomId(),
        getActiveCommsRoom().roomId,
        meta
      );
      notifyCommsUiListeners();
    }
  });

  onVoiceStateChange(() => {
    sendVoiceStateToRoom();
    broadcastHubRailBadges(viewedRoomId(), getActiveCommsRoom().roomId);
    notifyCommsUiListeners();
  });

  onAppEvent("crew_group_switched", ({ nextGroupId }) => {
    void purgeCachedLiveBoards(nextGroupId);
    teardownAllLiveCommsForRevokeOrSwitch();
  });

  onAppEvent("storage_reset_pre_teardown", () => {
    void purgeCachedLiveBoards();
    teardownAllLiveCommsForRevokeOrSwitch();
  });

  onAppEvent("navigate", ({ page }) => {
    const roomState = getActiveCommsRoom();
    setCurrentCommsPage(page);
    void flushPendingAircraftPatches();
    if (page === "comms" && roomState.roomId) {
      const serverTs =
        roomState.messages[roomState.messages.length - 1]?.ts ||
        getRoomSummaryStatus(roomState.roomId).lastMsgTs ||
        undefined;
      void markRoomRead(roomState.roomId, serverTs);
      broadcastHubRailBadges(viewedRoomId(), roomState.roomId);
    }
    sendRoomViewStateIfConnected(page === "comms");
    scheduleNextPoll();
  });

  onAppEvent("aircraft_changed", ({ reason }) => {
    if (
      reason === "focus" ||
      reason === "added" ||
      reason === "closed_out" ||
      reason === "removed_from_rail" ||
      reason === "rail_remove_undone"
    ) {
      syncPassiveAircraftWatchSocket();
      broadcastHubRailBadges(viewedRoomId(), getActiveCommsRoom().roomId);
    }
  });

  const snapshotCommsProfileState = () => {
    const p = getProfile();
    return {
      stationIcao: getHomeStationIcao(p),
      crewToken: p.crewToken,
      crewGroupId: p.crewGroupId
    };
  };
  let lastCommsProfile = snapshotCommsProfileState();

  onAppEvent("profile_changed", () => {
    const next = snapshotCommsProfileState();
    const changed =
      next.stationIcao !== lastCommsProfile.stationIcao ||
      next.crewToken !== lastCommsProfile.crewToken ||
      next.crewGroupId !== lastCommsProfile.crewGroupId;
    if (!changed) return;
    lastCommsProfile = next;
    const roomState = getActiveCommsRoom();
    if (
      roomState.roomType === "lobby" &&
      roomState.stationIcao &&
      next.stationIcao &&
      roomState.stationIcao !== next.stationIcao
    ) {
      void leaveActiveCommsRoom();
    }
    if (!isCrewUnlocked()) {
      void purgeCachedLiveBoards();
      if (roomState.roomId) teardownAllLiveCommsForRevokeOrSwitch();
      notifySyncUiStateChanged();
      return;
    }
    resetReconnectGuardState();
    void pollStationRoomStatuses(true);
    void joinOrSyncAllOpenAircraft();
    syncPassiveAircraftWatchSocket();
  });

  pollingEnabled = true;
  scheduleNextPoll();
  void pollStationRoomStatuses(true);
  void joinOrSyncAllOpenAircraft();
  syncPassiveAircraftWatchSocket();

  if (typeof window !== "undefined") {
    window.addEventListener("online", () => {
      resetReconnectGuardState();
      void pollStationRoomStatuses(true);
      void joinOrSyncAllOpenAircraft();
      syncPassiveAircraftWatchSocket();
      notifySyncUiStateChanged();
    });
    window.addEventListener("offline", () => {
      notifySyncUiStateChanged();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        void pollStationRoomStatuses(true);
        scheduleNextPoll();
      }
    });
  }
}
