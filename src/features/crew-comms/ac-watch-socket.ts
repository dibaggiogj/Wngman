import type { AircraftSyncedSnapshot } from "@entities/aircraft/model";
import { hasDirtyOutboxForTail } from "@entities/aircraft/outbox-merge";
import {
  applyRemoteAircraftPatch,
  getActiveAircraft,
  handleRemoteAircraftCloseout
} from "@entities/aircraft/store";
import {
  getActorStamp,
  getHomeStationIcao,
  getProfile,
  isCrewUnlocked,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import {
  evaluateWebSocketCloseRetry,
  isPagesPreviewHostname,
  isReconnectHaltedByProbe,
  notifySyncUiStateChanged,
  recordWebSocketOpened
} from "@features/crew-comms/reconnect-guard";
import { requestSingleUseRoomWsUrl } from "@features/crew-comms/ws-ticket";
import { emitAppEvent } from "@shared/lib/events";
import { makeId } from "@shared/lib/format";
import { shouldSuppressOwnTabAircraftEcho } from "@shared/lib/tab-sync";
import { showToast } from "@shared/ui/toast-modal";

export interface ActiveRoomInspection {
  readonly active: boolean;
  readonly connected: boolean;
  readonly connecting: boolean;
  readonly crewCount: number;
}

interface WatchSocketMessage {
  readonly type?: string;
  readonly roster?: readonly {
    readonly memberId?: string;
    readonly deviceId?: string;
    readonly clientId?: string;
  }[];
  readonly message?: {
    readonly id?: string;
    readonly sender?: string;
    readonly deviceId?: string;
    readonly ts?: number;
  };
  readonly messages?: readonly {
    readonly id?: string;
    readonly sender?: string;
    readonly deviceId?: string;
    readonly ts?: number;
  }[];
  readonly aircraft?: AircraftSyncedSnapshot & {
    readonly closed?: boolean;
    readonly closedBy?: string;
    readonly closedAt?: number;
  };
  readonly turnId?: string;
  readonly memberId?: string;
  readonly closedAt?: number;
  readonly closedBy?: string;
  readonly senderDeviceId?: string;
  readonly senderClientId?: string;
  readonly opId?: string;
}

export const liveCrewCounts = new Map<string, number>();
export const syncedTails = new Set<string>();

let activeRoomChecker: ((roomId: string) => ActiveRoomInspection) | null = null;
let onIncomingChatMeta: ((
  roomId: string,
  meta: {
    readonly ts: number;
    readonly id: string;
    readonly senderDeviceId: string;
    readonly senderName: string;
  }
) => void) | null = null;
let onMissingRemoteAircraftCallback: (() => void) | null = null;

let watchWs: WebSocket | null = null;
let watchRoomId = "";
let watchTail = "";
let watchClientId = "";
let watchState: "offline" | "connecting" | "live" = "offline";
let watchPingTimer: ReturnType<typeof setInterval> | null = null;
let watchReconnectTimer: ReturnType<typeof setTimeout> | null = null;

export function makeAircraftRoomId(stationIcao: string, tailRaw: string): string {
  return `ac:${stationIcao.trim().toUpperCase()}:${tailRaw.trim().toUpperCase()}`;
}

export function registerCommsRoomBridge(bridge: {
  readonly inspectActiveRoom: (roomId: string) => ActiveRoomInspection;
  readonly recordChatSummary: (
    roomId: string,
    meta: {
      readonly ts: number;
      readonly id: string;
      readonly senderDeviceId: string;
      readonly senderName: string;
    }
  ) => void;
}): void {
  activeRoomChecker = bridge.inspectActiveRoom;
  onIncomingChatMeta = bridge.recordChatSummary;
}

export function registerWatchMissingAircraftHook(cb: () => void): void {
  onMissingRemoteAircraftCallback = cb;
}

export function inspectActiveCommsRoom(roomId: string): ActiveRoomInspection | undefined {
  return activeRoomChecker?.(roomId);
}

export function getWatchSocketSnapshot(): {
  readonly roomId: string;
  readonly tail: string;
  readonly state: "offline" | "connecting" | "live";
} {
  return { roomId: watchRoomId, tail: watchTail, state: watchState };
}

export function closeAircraftWatchSocket(): void {
  if (watchReconnectTimer) {
    clearTimeout(watchReconnectTimer);
    watchReconnectTimer = null;
  }
  if (watchPingTimer) {
    clearInterval(watchPingTimer);
    watchPingTimer = null;
  }
  if (watchWs) {
    try {
      watchWs.onopen = null;
      watchWs.onmessage = null;
      watchWs.onerror = null;
      watchWs.onclose = null;
      watchWs.close(1000, "switch");
    } catch {
      // Ignore socket close race
    }
    watchWs = null;
  }
  watchRoomId = "";
  watchTail = "";
  watchClientId = "";
  watchState = "offline";
}

export function resetAircraftWatchGroupState(): void {
  closeAircraftWatchSocket();
  syncedTails.clear();
  liveCrewCounts.clear();
}

export function syncPassiveAircraftWatchSocket(): void {
  const ac = getActiveAircraft();
  if (
    !ac ||
    typeof window === "undefined" ||
    typeof WebSocket === "undefined" ||
    !navigator.onLine ||
    isPagesPreviewHostname() ||
    isReconnectHaltedByProbe() ||
    !isProfileUnlocked() ||
    !isCrewUnlocked()
  ) {
    closeAircraftWatchSocket();
    notifySyncUiStateChanged();
    return;
  }

  const station = ac.stationIcao || getHomeStationIcao();
  if (!station) {
    closeAircraftWatchSocket();
    return;
  }

  const roomId = makeAircraftRoomId(station, ac.tail);
  if (activeRoomChecker?.(roomId).active) {
    closeAircraftWatchSocket();
    return;
  }

  if (
    watchRoomId === roomId &&
    ((watchWs && (watchWs.readyState === WebSocket.OPEN || watchWs.readyState === WebSocket.CONNECTING)) ||
      watchState === "connecting")
  ) {
    return;
  }

  closeAircraftWatchSocket();
  const clientId = makeId("wcli");
  watchRoomId = roomId;
  watchTail = ac.tail;
  watchClientId = clientId;
  watchState = "connecting";
  emitAppEvent("aircraft_changed", { activeAircraftId: ac.id, reason: "watch_connecting" });

  const prof = getProfile();
  void requestSingleUseRoomWsUrl({
    roomId,
    stationIcao: station,
    clientId,
    name: getActorStamp(prof),
    inView: false
  }).then((ticketRes) => {
    if (watchClientId !== clientId || watchRoomId !== roomId || !isCrewUnlocked()) {
      return;
    }
    if (!ticketRes.ok) {
      watchRoomId = "";
      watchTail = "";
      watchClientId = "";
      watchState = "offline";
      notifySyncUiStateChanged();
      emitAppEvent("aircraft_changed", { activeAircraftId: ac.id, reason: "watch_closed" });
      if (ticketRes.shouldScheduleRetry) {
        watchReconnectTimer = setTimeout(
          () => syncPassiveAircraftWatchSocket(),
          ticketRes.retryDelayMs
        );
      }
      return;
    }

    const ws = new WebSocket(ticketRes.wsUrl);
    watchWs = ws;
    let openedOnce = false;

    ws.onopen = (): void => {
      if (watchWs !== ws) return;
      openedOnce = true;
      watchState = "live";
      recordWebSocketOpened();
      notifySyncUiStateChanged();
      emitAppEvent("aircraft_changed", { activeAircraftId: ac.id, reason: "watch_live" });
      watchPingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send("ping");
      }, 25_000);
    };

    ws.onmessage = (ev: MessageEvent): void => {
      if (typeof ev.data !== "string" || ev.data === "pong") return;
      let msg: WatchSocketMessage;
      try {
        msg = JSON.parse(ev.data) as WatchSocketMessage;
      } catch {
        return;
      }
      const myDeviceId = getProfile().deviceId;

      if (msg.type === "init") {
        const count = new Set(
          (msg.roster ?? []).map((r) => r.memberId || r.deviceId || r.clientId || "")
        ).size;
        liveCrewCounts.set(ac.tail, Math.max(1, count));
        const lastMsg = msg.messages?.[msg.messages.length - 1];
        if (lastMsg?.ts) {
          onIncomingChatMeta?.(roomId, {
            ts: lastMsg.ts,
            id: lastMsg.id ?? "",
            senderDeviceId: lastMsg.deviceId ?? "",
            senderName: lastMsg.sender ?? ""
          });
        }
        if (msg.aircraft?.closed) {
          const wasSynced = syncedTails.has(ac.tail);
          void handleRemoteAircraftCloseout(ac.tail, station, {
            ...(msg.aircraft.turnId ? { closedTurnId: msg.aircraft.turnId } : {}),
            ...(typeof msg.aircraft.closedAt === "number"
              ? { closedAt: msg.aircraft.closedAt }
              : {}),
            ...(msg.aircraft.closedBy ? { closedBy: msg.aircraft.closedBy } : {}),
            wasSyncedToRoom: wasSynced
          }).then((didClose) => {
            if (!didClose && !hasDirtyOutboxForTail(ac.tail)) {
              onMissingRemoteAircraftCallback?.();
            }
          });
        } else if (msg.aircraft) {
          syncedTails.add(ac.tail);
          if (hasDirtyOutboxForTail(ac.tail)) {
            onMissingRemoteAircraftCallback?.();
          } else {
            void applyRemoteAircraftPatch(ac.tail, station, msg.aircraft, false);
          }
        } else {
          onMissingRemoteAircraftCallback?.();
        }
        return;
      }

      if (msg.type === "roster") {
        const count = new Set(
          (msg.roster ?? []).map((r) => r.memberId || r.deviceId || r.clientId || "")
        ).size;
        liveCrewCounts.set(ac.tail, Math.max(1, count));
        emitAppEvent("aircraft_changed", { activeAircraftId: ac.id, reason: "watch_roster" });
        return;
      }

      if (msg.type === "peer_left_turn") {
        const prev = liveCrewCounts.get(ac.tail) ?? 1;
        liveCrewCounts.set(ac.tail, Math.max(1, prev - 1));
        emitAppEvent("aircraft_changed", { activeAircraftId: ac.id, reason: "watch_roster" });
        return;
      }

      if (msg.type === "chat" && msg.message?.ts) {
        onIncomingChatMeta?.(roomId, {
          ts: msg.message.ts,
          id: msg.message.id ?? "",
          senderDeviceId: msg.message.deviceId ?? "",
          senderName: msg.message.sender ?? ""
        });
        return;
      }

      if (msg.type === "ac_update" && msg.aircraft) {
        syncedTails.add(ac.tail);
        const suppressed = shouldSuppressOwnTabAircraftEcho({
          senderDeviceId: msg.senderDeviceId ?? "",
          myDeviceId,
          ...(msg.senderClientId ? { senderClientId: msg.senderClientId } : {}),
          ...(msg.opId ? { opId: msg.opId } : {}),
          tail: ac.tail,
          stationIcao: station,
          kind: "update"
        });
        if (!suppressed) {
          void applyRemoteAircraftPatch(ac.tail, station, msg.aircraft, false);
        }
        return;
      }

      if (msg.type === "ac_closed") {
        const suppressed = shouldSuppressOwnTabAircraftEcho({
          senderDeviceId: msg.senderDeviceId ?? "",
          myDeviceId,
          ...(msg.senderClientId ? { senderClientId: msg.senderClientId } : {}),
          ...(msg.opId ? { opId: msg.opId } : {}),
          tail: ac.tail,
          stationIcao: station,
          kind: "close"
        });
        if (!suppressed) {
          const wasSynced = syncedTails.has(ac.tail);
          void handleRemoteAircraftCloseout(ac.tail, station, {
            ...(msg.turnId ? { closedTurnId: msg.turnId } : {}),
            ...(typeof msg.closedAt === "number" ? { closedAt: msg.closedAt } : {}),
            ...(msg.closedBy ? { closedBy: msg.closedBy } : {}),
            isLiveEvent: true,
            wasSyncedToRoom: wasSynced
          });
        }
      }
    };

    ws.onerror = (): void => {
      if (watchWs === ws) watchState = "offline";
    };

    ws.onclose = (ev: CloseEvent): void => {
      if (watchPingTimer) {
        clearInterval(watchPingTimer);
        watchPingTimer = null;
      }
      if (watchWs !== ws) return;
      watchWs = null;
      watchRoomId = "";
      watchTail = "";
      watchClientId = "";
      watchState = "offline";
      notifySyncUiStateChanged();
      emitAppEvent("aircraft_changed", { activeAircraftId: ac.id, reason: "watch_closed" });

      if (ev.code === 4401 || ev.code === 4403) {
        if (watchReconnectTimer) {
          clearTimeout(watchReconnectTimer);
          watchReconnectTimer = null;
        }
        syncedTails.clear();
        liveCrewCounts.clear();
        void updateProfile({
          crewToken: "",
          crewGroupId: "",
          crewSharePayload: "",
          crewGraceExpiresAt: null
        });
        showToast("CREW ACCESS ROTATED — SCAN UPDATED CREW QR", "error");
        return;
      }
      if (ev.code === 1000 || ev.code === 4000 || ev.code === 4429 || !isCrewUnlocked()) return;
      void evaluateWebSocketCloseRetry(ev.code, openedOnce).then((decision) => {
        if (!decision.shouldScheduleRetry || !isCrewUnlocked()) return;
        watchReconnectTimer = setTimeout(
          () => syncPassiveAircraftWatchSocket(),
          decision.retryDelayMs
        );
      });
    };
  });
}
