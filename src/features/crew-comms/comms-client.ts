import { getActiveAircraft, type AircraftTabRecord } from "@entities/aircraft/store";
import { purgeCachedLiveBoards } from "@entities/live-board/model";
import {
  getActorStamp, getHomeStation3, getHomeStationIcao, getProfile,
  isCrewUnlocked, isProfileUnlocked, markRoomRead, updateProfile
} from "@entities/profile/store";
import {
  bindAircraftSyncLifecycle, closeAircraftWatchSocket, flushPendingAircraftPatches,
  handleRevokedCrewTokenError, hasPendingAircraftPatches, joinOrSyncAllOpenAircraft,
  makeAircraftRoomId, registerCommsRoomBridge, registerDetachedAircraftRoomTeardown,
  registerRevokedCommsHook, resetAircraftSyncLiveBindings, syncPassiveAircraftWatchSocket
} from "@features/crew-comms/ac-sync";
import { getWatchSocketSnapshot } from "@features/crew-comms/ac-watch-socket";
import {
  applyIncomingRoomSocketMessage, broadcastHubRailBadges, clearCachedHubGroupState,
  getRoomSummaryStatus, getStationActiveLobbies, isHubRoomUnread, makeLobbyRoomId,
  normalizeLobbyName, pollHubRoomStatuses, recordHubChatSummary, redeemCrewInviteCodeOnHub,
  type ActiveCommsRoomSnapshot, type CommsChatMessage, type CommsQuickPingColor,
  type CommsRosterMember, type RoomSummaryStatus
} from "@features/crew-comms/comms-hub";
import {
  exitPocketLock, isPocketLockActive, refreshPocketLockUi, type PocketLockRoomContext
} from "@features/crew-comms/pocket-lock-bridge";
import {
  evaluateWebSocketCloseRetry, isPagesPreviewHostname, isReconnectHaltedByProbe,
  isSyncSpinning, notifySyncUiStateChanged, onSyncUiStateChange, recordWebSocketOpened,
  registerManualSyncCallbacks, resetReconnectGuardState, shouldShowRailSyncIndicatorDot,
  triggerManualCrewSync
} from "@features/crew-comms/reconnect-guard";
import {
  getVoiceSnapshot, isPeerLocallyMuted, leaveVoiceChannel, onVoiceStateChange,
  resolvePeerMuteKey, setVoiceRoomContext
} from "@features/crew-comms/sfu-voice";
import { requestSingleUseRoomWsUrl } from "@features/crew-comms/ws-ticket";
import { LIMITS } from "@shared/config/constants";
import { recordBreadcrumb, registerCommsDiagnosticsProvider } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent, type PageId } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { apiFetchJson } from "@shared/lib/http";
import { TOAST_NOTICE_MS, showToast } from "@shared/ui/toast-modal";

export {
  getRoomSummaryStatus, getStationActiveLobbies, isPagesPreviewHostname, isSyncSpinning,
  makeLobbyRoomId, normalizeLobbyName, onSyncUiStateChange, shouldShowRailSyncIndicatorDot,
  triggerManualCrewSync, type ActiveCommsRoomSnapshot, type CommsChatMessage,
  type CommsQuickPingColor, type CommsRosterMember, type RoomSummaryStatus
};

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollingEnabled = false;
let currentPage: PageId = "home";
let activeWs: WebSocket | null = null;
let activePingTimer: ReturnType<typeof setInterval> | null = null;
let activeReconnectTimer: ReturnType<typeof setTimeout> | null = null;

function createEmptyRoomState(): ActiveCommsRoomSnapshot {
  return {
    roomId: "",
    roomType: "",
    stationIcao: "",
    title: "",
    lobbyName: "",
    tail: "",
    clientId: "",
    connected: false,
    connecting: false,
    roster: [],
    messages: []
  };
}

let roomState: ActiveCommsRoomSnapshot = createEmptyRoomState();

const roomUiListeners = new Set<() => void>();

export function onCommsUiUpdate(listener: () => void): () => void {
  roomUiListeners.add(listener);
  return (): void => {
    roomUiListeners.delete(listener);
  };
}

function notifyCommsUiListeners(): void {
  for (const fn of Array.from(roomUiListeners)) {
    try {
      fn();
    } catch {
      // Isolate subscriber errors
    }
  }
}

function viewedRoomId(): string {
  return currentPage === "comms" ? roomState.roomId : "";
}

export function getActiveCommsRoom(): ActiveCommsRoomSnapshot {
  return roomState;
}

export function getActiveVoiceRoomId(): string {
  const v = getVoiceSnapshot();
  return v.joined || v.desiredJoined || v.joining ? roomState.roomId : "";
}

export function getPocketLockContext(): PocketLockRoomContext {
  const myDeviceId = getProfile().deviceId;
  return {
    roomId: roomState.roomId,
    roomTitle: roomState.title || "CREW COMMS",
    roomConnected: roomState.connected,
    roomConnecting: roomState.connecting,
    activeTalkers: roomState.roster
      .filter(
        (m) =>
          m.clientId !== roomState.clientId &&
          (!roomState.selfMemberId || m.memberId !== roomState.selfMemberId) &&
          (!myDeviceId || m.deviceId !== myDeviceId) &&
          m.voiceJoined &&
          m.talking &&
          !isPeerLocallyMuted(resolvePeerMuteKey(m))
      )
      .map((m) => m.name)
  };
}

export function isRoomUnread(roomId: string): boolean {
  return isHubRoomUnread(roomId, viewedRoomId());
}

export async function redeemCrewInviteCode(rawInviteCode: string): Promise<{
  readonly ok: boolean;
  readonly cancelled?: boolean;
  readonly switched?: boolean;
  readonly error?: string;
}> {
  const res = await redeemCrewInviteCodeOnHub(rawInviteCode, viewedRoomId(), roomState.roomId);
  notifyCommsUiListeners();
  return res;
}

export async function pollStationRoomStatuses(force = false): Promise<void> {
  await pollHubRoomStatuses(viewedRoomId(), roomState.roomId, force);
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
    currentPage === "lobbies"
      ? LIMITS.LOBBY_POLL_ACTIVE_MS + Math.floor(Math.random() * 2_000)
      : LIMITS.LOBBY_POLL_IDLE_MS + Math.floor(Math.random() * LIMITS.LOBBY_POLL_JITTER_MS);

  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollStationRoomStatuses(false).finally(() => scheduleNextPoll());
  }, delay);
}

function sendVoiceStateToRoom(): void {
  if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
  const v = getVoiceSnapshot();
  activeWs.send(
    JSON.stringify({
      type: "voice_state",
      voiceJoined: v.joined || v.desiredJoined,
      talking: v.talking,
      hotMic: v.hotMic && v.joined,
      sfuSessionId: v.sfuSessionId,
      audioTrackName: v.audioTrackName
    })
  );
}

function closeActiveRoomSocketOnly(): void {
  if (activeReconnectTimer) clearTimeout(activeReconnectTimer);
  if (activePingTimer) clearInterval(activePingTimer);
  activeReconnectTimer = null;
  activePingTimer = null;
  if (activeWs) {
    try {
      activeWs.onopen = null;
      activeWs.onmessage = null;
      activeWs.onerror = null;
      activeWs.onclose = null;
      activeWs.close(1000, "leave");
    } catch {
      // Ignore socket close error
    }
    activeWs = null;
  }
}

function teardownAllLiveCommsForRevokeOrSwitch(): void {
  closeActiveRoomSocketOnly();
  closeAircraftWatchSocket();
  exitPocketLock(true);
  void leaveVoiceChannel(true);
  setVoiceRoomContext({ roomId: "", stationIcao: "" });
  roomState = createEmptyRoomState();
  resetAircraftSyncLiveBindings();
  clearCachedHubGroupState("", "");
  emitAppEvent("comms_room_changed", { roomId: null, connected: false });
  notifyCommsUiListeners();
}

function connectActiveCommsRoom(target: {
  readonly roomId: string;
  readonly roomType: "lobby" | "ac";
  readonly stationIcao: string;
  readonly title: string;
  readonly lobbyName: string;
  readonly tail: string;
}): void {
  if (
    roomState.roomId === target.roomId &&
    ((activeWs && (activeWs.readyState === WebSocket.OPEN || activeWs.readyState === WebSocket.CONNECTING)) ||
      roomState.connecting)
  ) {
    void markRoomRead(target.roomId, getRoomSummaryStatus(target.roomId).lastMsgTs || undefined);
    broadcastHubRailBadges(viewedRoomId(), roomState.roomId);
    notifyCommsUiListeners();
    return;
  }

  if (roomState.roomId && roomState.roomId !== target.roomId) {
    const v = getVoiceSnapshot();
    if (v.joined || v.desiredJoined) void leaveVoiceChannel(true);
    exitPocketLock(true);
  }

  closeActiveRoomSocketOnly();
  if (target.roomType === "ac") closeAircraftWatchSocket();

  const clientId = makeId("ccli");
  setVoiceRoomContext({ roomId: target.roomId, stationIcao: target.stationIcao });
  roomState = { ...target, clientId, connected: false, connecting: true, roster: [], messages: [] };
  emitAppEvent("comms_room_changed", { roomId: target.roomId, connected: false });
  notifyCommsUiListeners();

  if (
    typeof window === "undefined" ||
    typeof WebSocket === "undefined" ||
    isPagesPreviewHostname() ||
    isReconnectHaltedByProbe() ||
    (typeof navigator !== "undefined" && !navigator.onLine)
  ) {
    roomState = { ...roomState, connected: false, connecting: false };
    notifySyncUiStateChanged();
    notifyCommsUiListeners();
    return;
  }
  const prof = getProfile();
  void requestSingleUseRoomWsUrl({
    roomId: target.roomId,
    stationIcao: target.stationIcao,
    clientId,
    name: getActorStamp(prof),
    inView: true
  }).then((ticketRes) => {
    if (roomState.clientId !== clientId || roomState.roomId !== target.roomId || !isCrewUnlocked()) {
      return;
    }
    if (!ticketRes.ok) {
      roomState = { ...roomState, connected: false, connecting: false };
      notifySyncUiStateChanged();
      notifyCommsUiListeners();
      if (ticketRes.shouldScheduleRetry) {
        activeReconnectTimer = setTimeout(() => {
          if (roomState.roomId === target.roomId && isCrewUnlocked()) {
            connectActiveCommsRoom(target);
          }
        }, ticketRes.retryDelayMs);
      }
      return;
    }

    const ws = new WebSocket(ticketRes.wsUrl);
    activeWs = ws;
    let openedOnce = false;

    ws.onopen = (): void => {
      if (activeWs !== ws) return;
      openedOnce = true;
      roomState = { ...roomState, connected: true, connecting: false };
      recordWebSocketOpened();
      notifySyncUiStateChanged();
      void markRoomRead(target.roomId, getRoomSummaryStatus(target.roomId).lastMsgTs || undefined);
      sendVoiceStateToRoom();
      emitAppEvent("comms_room_changed", { roomId: target.roomId, connected: true });
      refreshPocketLockUi();
      notifyCommsUiListeners();
      activePingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send("ping");
      }, 25_000);
    };

    ws.onmessage = (ev: MessageEvent): void => {
      const updated = applyIncomingRoomSocketMessage({
        rawData: ev.data,
        roomState,
        target,
        clientId,
        viewedRoomId: viewedRoomId()
      });
      if (updated) {
        roomState = updated;
        refreshPocketLockUi();
        notifyCommsUiListeners();
      }
    };

    ws.onclose = (ev: CloseEvent): void => {
      recordBreadcrumb(`WS:close:${ev.code}`);
      if (activePingTimer) clearInterval(activePingTimer);
      activePingTimer = null;
      if (activeWs !== ws) return;
      activeWs = null;

      if (ev.code === 4401 || ev.code === 4403) {
        teardownAllLiveCommsForRevokeOrSwitch();
        void updateProfile({
          crewToken: "",
          crewGroupId: "",
          crewSharePayload: "",
          crewGraceExpiresAt: null
        });
        showToast("CREW ACCESS ROTATED — SCAN UPDATED CREW QR", "error");
        return;
      }

      const markRoomDisconnected = (): void => {
        roomState = { ...roomState, connected: false, connecting: false };
        emitAppEvent("comms_room_changed", { roomId: target.roomId, connected: false });
        refreshPocketLockUi();
        notifySyncUiStateChanged();
        notifyCommsUiListeners();
      };

      if (ev.code === 4429) {
        exitPocketLock(true);
        void leaveVoiceChannel(true);
        markRoomDisconnected();
        showToast("ROOM AT CAPACITY (120 MAX) — TRY AGAIN SHORTLY", "info", TOAST_NOTICE_MS);
        return;
      }

      markRoomDisconnected();

      if (ev.code === 1000 || ev.code === 4000 || !roomState.roomId || !isCrewUnlocked()) return;
      void evaluateWebSocketCloseRetry(ev.code, openedOnce).then((decision) => {
        if (!decision.shouldScheduleRetry || roomState.roomId !== target.roomId || !isCrewUnlocked()) return;
        activeReconnectTimer = setTimeout(() => {
          if (roomState.roomId === target.roomId && isCrewUnlocked()) connectActiveCommsRoom(target);
        }, decision.retryDelayMs);
      });
    };
  });
}

export async function createOrOpenStationLobby(rawLobbyName: string): Promise<boolean> {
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
      body: { station: stationIcao, lobbyName: cleanName, deviceId: getProfile().deviceId },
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

export async function leaveActiveCommsRoom(): Promise<void> {
  closeActiveRoomSocketOnly();
  exitPocketLock(true);
  await leaveVoiceChannel(true);
  setVoiceRoomContext({ roomId: "", stationIcao: "" });
  roomState = createEmptyRoomState();
  emitAppEvent("comms_room_changed", { roomId: null, connected: false });
  syncPassiveAircraftWatchSocket();
  broadcastHubRailBadges(viewedRoomId(), "");
  notifyCommsUiListeners();
}

export function sendCommsChatMessage(rawText: string): boolean {
  const clean = rawText.trim().toUpperCase().slice(0, LIMITS.CHAT_MAX_CHARS);
  if (!clean) return false;
  if (!activeWs || activeWs.readyState !== WebSocket.OPEN) {
    showToast("COMMS NOT CONNECTED — WAIT FOR LIVE STATUS", "error");
    return false;
  }
  activeWs.send(JSON.stringify({ type: "chat", text: clean }));
  return true;
}

const VALID_CLIENT_PING_COLORS = new Set<CommsQuickPingColor>([
  "neutral",
  "green",
  "amber",
  "red"
]);

/**
 * Strictly `ONLINE-ONLY`: transmits a tactical Quick-Ping immediately over an
 * open `LIVE` room WebSocket and NEVER queues offline so time-critical signals
 * (`CLEAR`, `STOP / ABORT`) cannot fire late on reconnect.
 */
export function sendCommsQuickPing(
  rawLabel: string,
  color: CommsQuickPingColor
): boolean {
  if (!roomState.connected || !activeWs || activeWs.readyState !== WebSocket.OPEN) {
    showToast("OFFLINE — REQUIRES SIGNAL", "info");
    return false;
  }
  if (!VALID_CLIENT_PING_COLORS.has(color)) return false;
  const clean = rawLabel
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 /+&#.-]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 18)
    .trim();
  if (!clean) return false;
  activeWs.send(
    JSON.stringify({
      type: "chat",
      kind: "quick_ping",
      text: clean,
      color
    })
  );
  return true;
}

export function initCrewCommsFeature(): void {
  bindAircraftSyncLifecycle();
  registerRevokedCommsHook(() => {
    teardownAllLiveCommsForRevokeOrSwitch();
  });
  registerDetachedAircraftRoomTeardown(async (tail, stationIcao) => {
    const targetRoomId = makeAircraftRoomId(stationIcao, tail);
    if (
      roomState.roomType === "ac" &&
      (roomState.roomId === targetRoomId || roomState.tail.toUpperCase() === tail)
    ) {
      await leaveActiveCommsRoom();
    }
  });
  registerManualSyncCallbacks({
    flushPatches: flushPendingAircraftPatches,
    syncOpenAircraft: joinOrSyncAllOpenAircraft,
    pollRoomStatuses: () => pollStationRoomStatuses(true),
    reconnectSockets: () => {
      if (roomState.roomId && roomState.roomType && !roomState.connected && !roomState.connecting) {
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
      if (roomState.roomId && !roomState.connected && !roomState.connecting) return true;
      const ac = getActiveAircraft();
      if (ac && (!roomState.roomId || roomState.roomType !== "ac")) {
        const snap = getWatchSocketSnapshot();
        if (snap.state === "offline") return true;
      }
      return false;
    }
  });
  registerCommsDiagnosticsProvider(() => {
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
    const commsState = !isCrewUnlocked() ? "locked" : offline ? "offline" : "live";
    return { commsState, voiceMode };
  });
  registerCommsRoomBridge({
    inspectActiveRoom: (roomId) => ({
      active: roomState.roomId === roomId,
      connected: roomState.roomId === roomId && roomState.connected,
      connecting: roomState.roomId === roomId && roomState.connecting,
      crewCount: new Set(roomState.roster.map((r) => r.deviceId || r.clientId)).size
    }),
    recordChatSummary: (roomId, meta) => {
      recordHubChatSummary(roomId, viewedRoomId(), roomState.roomId, meta);
      notifyCommsUiListeners();
    }
  });

  onVoiceStateChange(() => {
    sendVoiceStateToRoom();
    broadcastHubRailBadges(viewedRoomId(), roomState.roomId);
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
    currentPage = page;
    void flushPendingAircraftPatches();
    if (page === "comms" && roomState.roomId) {
      const serverTs =
        roomState.messages[roomState.messages.length - 1]?.ts ||
        getRoomSummaryStatus(roomState.roomId).lastMsgTs ||
        undefined;
      void markRoomRead(roomState.roomId, serverTs);
      broadcastHubRailBadges(viewedRoomId(), roomState.roomId);
    }
    if (activeWs && activeWs.readyState === WebSocket.OPEN) {
      activeWs.send(JSON.stringify({ type: "view_state", inView: page === "comms" }));
    }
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
      broadcastHubRailBadges(viewedRoomId(), roomState.roomId);
    }
  });

  const snapshotCommsProfileState = (): {
    readonly stationIcao: string;
    readonly crewToken: string;
    readonly crewGroupId: string;
  } => {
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
    if (!changed) {
      return;
    }
    lastCommsProfile = next;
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
