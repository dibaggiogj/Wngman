import type { AircraftSyncedSnapshot } from "@entities/aircraft/model";
import { hasDirtyOutboxForTail } from "@entities/aircraft/outbox-merge";
import {
  applyRemoteAircraftPatch,
  getActiveAircraft,
  getOpenAircraftTabs,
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
import {
  clearOutgoingTabAircraftOpsForTests,
  hasInFlightAircraftOps,
  shouldSuppressOwnTabAircraftEcho
} from "@shared/lib/tab-sync";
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

export function clearRevokedCrewProfile(): Promise<unknown> {
  return updateProfile({
    crewToken: "",
    crewGroupId: "",
    crewSharePayload: "",
    crewGraceExpiresAt: null
  });
}
export const syncedTails = new Set<string>();
const norm = (s: string): string => s.trim().toUpperCase();

export const hasUnsyncedLocalAircraftState = (tailRaw: string): boolean => {
  const tail = norm(tailRaw);
  return (
    hasDirtyOutboxForTail(tail) ||
    hasInFlightAircraftOps(tail) ||
    getOpenAircraftTabs().some((t) => t.tail === tail && Boolean(t.dirtySync))
  );
};

export function handleIncomingAircraftRoomWsEvent(
  msg: Readonly<Record<string, unknown>>,
  tail: string,
  stationIcao: string,
  hooks: {
    readonly onNeedResync: () => void;
    readonly onUnsyncedInit: () => void;
    readonly onMissingInit?: () => void;
  }
): void {
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const isSuppressed = (kind: "update" | "close"): boolean =>
    shouldSuppressOwnTabAircraftEcho({
      senderDeviceId: str(msg.senderDeviceId),
      myDeviceId: getProfile().deviceId,
      ...(str(msg.senderClientId) ? { senderClientId: str(msg.senderClientId) } : {}),
      ...(str(msg.opId) ? { opId: str(msg.opId) } : {}),
      tail,
      stationIcao,
      kind
    });
  const forwardClose = (
    turnId: unknown,
    closedAt: unknown,
    closedBy: unknown,
    isLiveEvent: boolean
  ): Promise<boolean> =>
    handleRemoteAircraftCloseout(tail, stationIcao, {
      ...(str(turnId) ? { closedTurnId: str(turnId) } : {}),
      ...(typeof closedAt === "number" ? { closedAt } : {}),
      ...(str(closedBy) ? { closedBy: str(closedBy) } : {}),
      ...(isLiveEvent ? { isLiveEvent: true } : {}),
      wasSyncedToRoom: syncedTails.has(tail)
    });

  if (msg.type === "init") {
    const acObj =
      msg.aircraft && typeof msg.aircraft === "object"
        ? (msg.aircraft as Record<string, unknown>)
        : null;
    if (acObj?.closed) {
      void forwardClose(acObj.turnId, acObj.closedAt, acObj.closedBy, false).then((didClose) => {
        if (!didClose && !hasUnsyncedLocalAircraftState(tail)) hooks.onNeedResync();
      });
    } else if (acObj) {
      syncedTails.add(tail);
      if (hasUnsyncedLocalAircraftState(tail)) hooks.onUnsyncedInit();
      else
        void applyRemoteAircraftPatch(
          tail,
          stationIcao,
          acObj as Partial<AircraftSyncedSnapshot>,
          false
        );
    } else {
      hooks.onMissingInit?.();
    }
    return;
  }

  if (msg.type === "ac_update" && msg.aircraft && typeof msg.aircraft === "object") {
    syncedTails.add(tail);
    if (!isSuppressed("update")) {
      void applyRemoteAircraftPatch(
        tail,
        stationIcao,
        msg.aircraft as Partial<AircraftSyncedSnapshot>,
        false
      );
    }
    return;
  }

  if (msg.type === "ac_closed" && !isSuppressed("close")) {
    void forwardClose(msg.turnId, msg.closedAt, msg.closedBy, true);
  }
}

let activeRoomChecker: ((roomId: string) => ActiveRoomInspection) | null = null;
let onIncomingChatMeta:
  | ((
      roomId: string,
      meta: {
        readonly ts: number;
        readonly id: string;
        readonly senderDeviceId: string;
        readonly senderName: string;
      }
    ) => void)
  | null = null;
let onMissingRemoteAircraftCallback: (() => void) | null = null;

let watchWs: WebSocket | null = null;
let watchRoomId = "";
let watchTail = "";
let watchClientId = "";
let watchState: "offline" | "connecting" | "live" = "offline";
let watchPingTimer: ReturnType<typeof setInterval> | null = null;
let watchReconnectTimer: ReturnType<typeof setTimeout> | null = null;

const resetWatchMeta = (): void => {
  watchRoomId = watchTail = watchClientId = "";
  watchState = "offline";
};

export function makeAircraftRoomId(stationIcao: string, tailRaw: string): string {
  return `ac:${norm(stationIcao)}:${norm(tailRaw)}`;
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

export function canPerformOnlineCrewSync(): boolean {
  return (
    typeof navigator !== "undefined" &&
    navigator.onLine &&
    !isPagesPreviewHostname() &&
    isProfileUnlocked() &&
    isCrewUnlocked()
  );
}

const clearWatchTimers = (clearReconnect: boolean): void => {
  if (clearReconnect && watchReconnectTimer) {
    clearTimeout(watchReconnectTimer);
    watchReconnectTimer = null;
  }
  if (watchPingTimer) {
    clearInterval(watchPingTimer);
    watchPingTimer = null;
  }
};

export function closeAircraftWatchSocket(): void {
  clearWatchTimers(true);
  if (watchWs) {
    try {
      watchWs.onopen = watchWs.onmessage = watchWs.onerror = watchWs.onclose = null;
      watchWs.close(1000, "switch");
    } catch {
      // Ignore socket close race
    }
    watchWs = null;
  }
  resetWatchMeta();
}

export function resetAircraftWatchGroupState(): void {
  closeAircraftWatchSocket();
  syncedTails.clear();
  liveCrewCounts.clear();
  clearOutgoingTabAircraftOpsForTests();
}

export function syncPassiveAircraftWatchSocket(): void {
  const ac = getActiveAircraft();
  if (
    !ac ||
    typeof window === "undefined" ||
    typeof WebSocket === "undefined" ||
    !canPerformOnlineCrewSync() ||
    isReconnectHaltedByProbe()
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
    ((watchWs &&
      (watchWs.readyState === WebSocket.OPEN || watchWs.readyState === WebSocket.CONNECTING)) ||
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
      resetWatchMeta();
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
    const countRoster = (r?: WatchSocketMessage["roster"]): number =>
      Math.max(1, new Set((r ?? []).map((x) => x.memberId || x.deviceId || x.clientId || "")).size);
    const emitChat = (m?: WatchSocketMessage["message"]): void => {
      if (m?.ts) {
        onIncomingChatMeta?.(roomId, {
          ts: m.ts,
          id: m.id ?? "",
          senderDeviceId: m.deviceId ?? "",
          senderName: m.sender ?? ""
        });
      }
    };
    const triggerMissingSync = (): void => onMissingRemoteAircraftCallback?.();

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

      if (msg.type === "init") {
        liveCrewCounts.set(ac.tail, countRoster(msg.roster));
        emitChat(msg.messages?.[msg.messages.length - 1]);
        handleIncomingAircraftRoomWsEvent(
          msg as unknown as Record<string, unknown>,
          ac.tail,
          station,
          {
            onNeedResync: triggerMissingSync,
            onUnsyncedInit: triggerMissingSync,
            onMissingInit: triggerMissingSync
          }
        );
        return;
      }

      if (msg.type === "roster" || msg.type === "peer_left_turn") {
        liveCrewCounts.set(
          ac.tail,
          msg.type === "roster"
            ? countRoster(msg.roster)
            : Math.max(1, (liveCrewCounts.get(ac.tail) ?? 1) - 1)
        );
        emitAppEvent("aircraft_changed", { activeAircraftId: ac.id, reason: "watch_roster" });
        return;
      }

      if (msg.type === "chat") {
        emitChat(msg.message);
        return;
      }

      if (msg.type === "ac_update" || msg.type === "ac_closed") {
        handleIncomingAircraftRoomWsEvent(
          msg as unknown as Record<string, unknown>,
          ac.tail,
          station,
          {
            onNeedResync: triggerMissingSync,
            onUnsyncedInit: triggerMissingSync
          }
        );
      }
    };

    ws.onerror = (): void => {
      if (watchWs === ws) watchState = "offline";
    };

    ws.onclose = (ev: CloseEvent): void => {
      clearWatchTimers(false);
      if (watchWs !== ws) return;
      watchWs = null;
      resetWatchMeta();
      notifySyncUiStateChanged();
      emitAppEvent("aircraft_changed", { activeAircraftId: ac.id, reason: "watch_closed" });

      if (ev.code === 4401 || ev.code === 4403) {
        clearWatchTimers(true);
        syncedTails.clear();
        liveCrewCounts.clear();
        void clearRevokedCrewProfile();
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
