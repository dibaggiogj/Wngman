import {
  getActorStamp,
  getProfile,
  isCrewUnlocked,
  markRoomRead,
  updateProfile
} from "@entities/profile/store";
import {
  closeAircraftWatchSocket,
  resetAircraftSyncLiveBindings,
  syncPassiveAircraftWatchSocket
} from "@features/crew-comms/ac-sync";
import {
  applyIncomingRoomSocketMessage,
  broadcastHubRailBadges,
  clearCachedHubGroupState,
  getRoomSummaryStatus,
  isHubRoomUnread,
  type ActiveCommsRoomSnapshot,
  type CommsQuickPingColor
} from "@features/crew-comms/comms-hub";
import {
  exitPocketLock,
  refreshPocketLockUi,
  type PocketLockRoomContext
} from "@features/crew-comms/pocket-lock-bridge";
import {
  evaluateWebSocketCloseRetry,
  isPagesPreviewHostname,
  isReconnectHaltedByProbe,
  notifySyncUiStateChanged,
  recordWebSocketOpened
} from "@features/crew-comms/reconnect-guard";
import {
  getVoiceSnapshot,
  isPeerLocallyMuted,
  leaveVoiceChannel,
  resolvePeerMuteKey,
  setVoiceRoomContext
} from "@features/crew-comms/sfu-voice";
import { requestSingleUseRoomWsUrl } from "@features/crew-comms/ws-ticket";
import { LIMITS } from "@shared/config/constants";
import { recordBreadcrumb } from "@shared/lib/diagnostics";
import { emitAppEvent, type PageId } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { TOAST_NOTICE_MS, showToast } from "@shared/ui/toast-modal";

export interface CommsRoomTarget {
  readonly roomId: string;
  readonly roomType: "lobby" | "ac";
  readonly stationIcao: string;
  readonly title: string;
  readonly lobbyName: string;
  readonly tail: string;
}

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

export function notifyCommsUiListeners(): void {
  for (const fn of Array.from(roomUiListeners)) {
    try {
      fn();
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function getCurrentCommsPage(): PageId {
  return currentPage;
}

export function setCurrentCommsPage(page: PageId): void {
  currentPage = page;
}

export function viewedRoomId(): string {
  return currentPage === "comms" ? roomState.roomId : "";
}

export function getActiveCommsRoom(): ActiveCommsRoomSnapshot {
  return roomState;
}

export function sendRoomViewStateIfConnected(inView: boolean): void {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    activeWs.send(JSON.stringify({ type: "view_state", inView }));
  }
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

export function sendVoiceStateToRoom(): void {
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

export function teardownAllLiveCommsForRevokeOrSwitch(): void {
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

export function connectActiveCommsRoom(target: CommsRoomTarget): void {
  if (
    roomState.roomId === target.roomId &&
    ((activeWs &&
      (activeWs.readyState === WebSocket.OPEN ||
        activeWs.readyState === WebSocket.CONNECTING)) ||
      roomState.connecting)
  ) {
    void markRoomRead(
      target.roomId,
      getRoomSummaryStatus(target.roomId).lastMsgTs || undefined
    );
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
  setVoiceRoomContext({
    roomId: target.roomId,
    stationIcao: target.stationIcao
  });
  roomState = {
    ...target,
    clientId,
    connected: false,
    connecting: true,
    roster: [],
    messages: []
  };
  emitAppEvent("comms_room_changed", {
    roomId: target.roomId,
    connected: false
  });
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
    if (
      roomState.clientId !== clientId ||
      roomState.roomId !== target.roomId ||
      !isCrewUnlocked()
    ) {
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
      void markRoomRead(
        target.roomId,
        getRoomSummaryStatus(target.roomId).lastMsgTs || undefined
      );
      sendVoiceStateToRoom();
      emitAppEvent("comms_room_changed", {
        roomId: target.roomId,
        connected: true
      });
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
        emitAppEvent("comms_room_changed", {
          roomId: target.roomId,
          connected: false
        });
        refreshPocketLockUi();
        notifySyncUiStateChanged();
        notifyCommsUiListeners();
      };

      if (ev.code === 4429) {
        exitPocketLock(true);
        void leaveVoiceChannel(true);
        markRoomDisconnected();
        showToast(
          "ROOM AT CAPACITY (120 MAX) — TRY AGAIN SHORTLY",
          "info",
          TOAST_NOTICE_MS
        );
        return;
      }

      markRoomDisconnected();

      if (
        ev.code === 1000 ||
        ev.code === 4000 ||
        !roomState.roomId ||
        !isCrewUnlocked()
      ) {
        return;
      }
      void evaluateWebSocketCloseRetry(ev.code, openedOnce).then((decision) => {
        if (
          !decision.shouldScheduleRetry ||
          roomState.roomId !== target.roomId ||
          !isCrewUnlocked()
        ) {
          return;
        }
        activeReconnectTimer = setTimeout(() => {
          if (roomState.roomId === target.roomId && isCrewUnlocked()) {
            connectActiveCommsRoom(target);
          }
        }, decision.retryDelayMs);
      });
    };
  });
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
  if (
    !roomState.connected ||
    !activeWs ||
    activeWs.readyState !== WebSocket.OPEN
  ) {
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
