import { getOpenAircraftTabs, setAircraftUnreadComms } from "@entities/aircraft/store";
import {
  getHomeStationIcao,
  getProfile,
  getRoomLastReadTs,
  getStarredLobbiesForStation,
  isCrewUnlocked,
  isProfileUnlocked,
  markRoomRead,
  updateProfile
} from "@entities/profile/store";
import {
  flushTailOutboxBeforePull,
  handleRevokedCrewTokenError,
  joinOrSyncAllOpenAircraft,
  makeAircraftRoomId,
  syncPassiveAircraftWatchSocket
} from "@features/crew-comms/ac-sync";
import {
  canPerformOnlineCrewSync,
  handleIncomingAircraftRoomWsEvent
} from "@features/crew-comms/ac-watch-socket";
import { resetReconnectGuardState } from "@features/crew-comms/reconnect-guard";
import { refreshPocketLockUi } from "@features/crew-comms/pocket-lock-bridge";
import {
  getVoiceSnapshot,
  leaveVoiceChannel,
  syncRemoteVoicePeers,
  type RemoteVoicePeer
} from "@features/crew-comms/sfu-voice";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { idbPut } from "@shared/storage/idb";
import { emitAppEvent } from "@shared/lib/events";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { TOAST_NOTICE_MS, openConfirmModal, showToast } from "@shared/ui/toast-modal";

export interface RoomSummaryStatus {
  readonly roomId: string;
  readonly lobbyName?: string;
  readonly lastMsgTs: number;
  readonly lastMsgId: string;
  readonly lastSenderDeviceId: string;
  readonly lastSenderName: string;
  readonly voiceCount: number;
  readonly crewCount: number;
  readonly hotMicCount?: number;
}

export interface CommsRosterMember extends RemoteVoicePeer {
  readonly deviceId?: string;
  readonly memberId?: string;
  readonly hotMic?: boolean;
}

export type CommsQuickPingColor = "neutral" | "green" | "amber" | "red";

export interface CommsChatMessage {
  readonly id: string;
  readonly sender: string;
  readonly deviceId: string;
  readonly text: string;
  readonly ts: number;
  readonly kind?: "chat" | "quick_ping";
  readonly color?: CommsQuickPingColor;
}

export interface ActiveCommsRoomSnapshot {
  readonly roomId: string;
  readonly roomType: "lobby" | "ac" | "";
  readonly stationIcao: string;
  readonly title: string;
  readonly lobbyName: string;
  readonly tail: string;
  readonly clientId: string;
  readonly selfMemberId?: string;
  readonly connected: boolean;
  readonly connecting: boolean;
  readonly roster: readonly CommsRosterMember[];
  readonly messages: readonly CommsChatMessage[];
}

interface RoomStatusApiResponse {
  readonly statuses?: Readonly<Record<string, RoomSummaryStatus>>;
  readonly stationLobbies?: readonly RoomSummaryStatus[];
  readonly isGrace?: boolean;
  readonly graceExpiresAt?: number | null;
}

interface CrewUnlockApiResponse {
  readonly ok: boolean;
  readonly requiresSwitchConfirm?: boolean;
  readonly crewToken?: string;
  readonly inviteToken?: string;
  readonly groupId?: string;
  readonly isGrace?: boolean;
  readonly graceExpiresAt?: number | null;
  readonly orgTrust?: unknown;
}

const CHECKIN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const CHECKIN_STARTUP_JITTER_MAX_MS = 5_000;
let checkinInFlight = false;
let checkinJitterTimer: ReturnType<typeof setTimeout> | null = null;
let initialCheckinJitterUsed = false;

const statusMap = new Map<string, RoomSummaryStatus>();
let stationDirectoryLobbies: RoomSummaryStatus[] = [];

export function normalizeLobbyName(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 -]/g, "")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .slice(0, LIMITS.LOBBY_NAME_MAX_LEN)
    .trim();
}

export function makeLobbyRoomId(stationIcao: string, lobbyName: string): string {
  return `lobby:${stationIcao.trim().toUpperCase()}:${normalizeLobbyName(lobbyName)}`;
}

export function getRoomSummaryStatus(roomId: string): RoomSummaryStatus {
  return (
    statusMap.get(roomId) ?? {
      roomId,
      lastMsgTs: 0,
      lastMsgId: "",
      lastSenderDeviceId: "",
      lastSenderName: "",
      voiceCount: 0,
      crewCount: 0,
      hotMicCount: 0
    }
  );
}

export function getStationActiveLobbies(): readonly RoomSummaryStatus[] {
  return stationDirectoryLobbies;
}

export function resetCommsHubTimersForTests(): void {
  if (checkinJitterTimer !== null) {
    clearTimeout(checkinJitterTimer);
    checkinJitterTimer = null;
  }
  checkinInFlight = false;
  initialCheckinJitterUsed = false;
}

const saveOrgTrust = (orgTrust: unknown = null): Promise<void> =>
  idbPut(IDB_STORES.PROFILE_PREFS, {
    key: "company_org_trust_v1",
    orgTrust,
    updatedAt: Date.now()
  });

export function clearCachedHubGroupState(viewedRoomId: string, activeRoomId: string): void {
  if (checkinJitterTimer !== null) {
    clearTimeout(checkinJitterTimer);
    checkinJitterTimer = null;
  }
  statusMap.clear();
  stationDirectoryLobbies = [];
  void saveOrgTrust(null);
  for (const ac of getOpenAircraftTabs()) {
    if (ac.hasUnreadComms) void setAircraftUnreadComms(ac.tail, false);
  }
  broadcastHubRailBadges(viewedRoomId, activeRoomId);
}

const MAX_FUTURE_READ_SKEW_MS = 120_000;

export function isHubRoomUnread(roomId: string, viewedRoomId: string): boolean {
  if (!roomId || viewedRoomId === roomId) return false;
  const st = statusMap.get(roomId);
  if (!st || !st.lastMsgTs || st.lastMsgTs < Date.now() - LIMITS.CHAT_RETENTION_MS) return false;
  const prof = getProfile();
  if (st.lastSenderDeviceId && st.lastSenderDeviceId === prof.deviceId) return false;
  const rawLastRead = getRoomLastReadTs(roomId);
  const ceiling = Math.max(Date.now(), st.lastMsgTs) + MAX_FUTURE_READ_SKEW_MS;
  const effectiveLastRead = rawLastRead > ceiling ? 0 : rawLastRead;
  return st.lastMsgTs > effectiveLastRead;
}

export function broadcastHubRailBadges(viewedRoomId: string, activeRoomId: string): void {
  const station = getHomeStationIcao();
  const starred = station ? getStarredLobbiesForStation(station) : [];
  let hasLobbyUnread = false;
  let totalVoiceCount = 0;

  for (const fav of starred) {
    if (isHubRoomUnread(fav.roomId, viewedRoomId)) hasLobbyUnread = true;
    const st = getRoomSummaryStatus(fav.roomId);
    totalVoiceCount += st.voiceCount;
  }

  for (const ac of getOpenAircraftTabs()) {
    const acRoomId = makeAircraftRoomId(ac.stationIcao || station, ac.tail);
    void setAircraftUnreadComms(ac.tail, isHubRoomUnread(acRoomId, viewedRoomId));
    totalVoiceCount += getRoomSummaryStatus(acRoomId).voiceCount;
  }

  const voice = getVoiceSnapshot();
  const localVoiceActive = Boolean((voice.joined || voice.desiredJoined) && activeRoomId);
  const localHotMic = Boolean(voice.hotMic && localVoiceActive);
  emitAppEvent("lobbies_status_changed", {
    hasUnread: hasLobbyUnread,
    totalVoiceCount,
    localVoiceActive,
    hotMicActive: localHotMic
  });
}

export function recordHubChatSummary(
  roomId: string,
  viewedRoomId: string,
  activeRoomId: string,
  meta: {
    readonly ts: number;
    readonly id: string;
    readonly senderDeviceId: string;
    readonly senderName: string;
  }
): void {
  const prev = getRoomSummaryStatus(roomId);
  if (meta.ts >= prev.lastMsgTs) {
    statusMap.set(roomId, {
      ...prev,
      lastMsgTs: meta.ts,
      lastMsgId: meta.id || prev.lastMsgId,
      lastSenderDeviceId: meta.senderDeviceId,
      lastSenderName: meta.senderName
    });
  }
  if (viewedRoomId === roomId) void markRoomRead(roomId, meta.ts);
  broadcastHubRailBadges(viewedRoomId, activeRoomId);
}

function maybeSendDailyDeviceCheckin(): void {
  if (checkinInFlight || checkinJitterTimer !== null) return;
  const prof = getProfile();
  if (
    !prof.crewToken ||
    !prof.deviceId ||
    Date.now() - prof.lastDeviceCheckinAt < CHECKIN_INTERVAL_MS
  )
    return;

  const send = (): void => {
    checkinJitterTimer = null;
    const p = getProfile();
    if (
      checkinInFlight ||
      !p.crewToken ||
      !p.deviceId ||
      Date.now() - p.lastDeviceCheckinAt < CHECKIN_INTERVAL_MS
    )
      return;
    checkinInFlight = true;
    void apiFetchJson<{ readonly orgTrust?: unknown }>("/api/crew/checkin", {
      method: "POST",
      auth: "crew",
      body: { deviceId: p.deviceId },
      diagnosticScope: "CREW_CHECKIN"
    })
      .then(async (res) => {
        await updateProfile({ lastDeviceCheckinAt: Date.now() });
        await saveOrgTrust(res?.orgTrust ?? null);
      })
      .catch(() => {})
      .finally(() => {
        checkinInFlight = false;
      });
  };

  if (!initialCheckinJitterUsed) {
    initialCheckinJitterUsed = true;
    checkinJitterTimer = setTimeout(
      send,
      Math.floor(Math.random() * CHECKIN_STARTUP_JITTER_MAX_MS)
    );
    return;
  }
  send();
}

export async function pollHubRoomStatuses(
  viewedRoomId: string,
  activeRoomId: string,
  force = false
): Promise<void> {
  if (!isProfileUnlocked() || !isCrewUnlocked()) {
    statusMap.clear();
    stationDirectoryLobbies = [];
    broadcastHubRailBadges(viewedRoomId, activeRoomId);
    return;
  }
  if (
    !canPerformOnlineCrewSync() ||
    (typeof document !== "undefined" && document.hidden && !force)
  ) {
    return;
  }

  const station = getHomeStationIcao();
  if (!station) return;

  const monitoredIds = new Set(getStarredLobbiesForStation(station).map((f) => f.roomId));
  for (const ac of getOpenAircraftTabs()) {
    if ((ac.stationIcao || station) === station) {
      monitoredIds.add(makeAircraftRoomId(station, ac.tail));
    }
  }
  if (activeRoomId) monitoredIds.add(activeRoomId);

  const roomsCsv = Array.from(monitoredIds).slice(0, 25).join(",");
  try {
    const qs = new URLSearchParams({ station, ...(roomsCsv ? { rooms: roomsCsv } : {}) });
    const res = await apiFetchJson<RoomStatusApiResponse>(`/api/room/status?${qs.toString()}`, {
      auth: "crew",
      diagnosticScope: "HUB_STATUS"
    });

    const prof = getProfile();
    const nextGraceExp =
      res.isGrace && typeof res.graceExpiresAt === "number" ? res.graceExpiresAt : null;
    if (prof.crewGraceExpiresAt !== nextGraceExp) {
      await updateProfile({
        crewGraceExpiresAt: nextGraceExp,
        ...(nextGraceExp ? { crewSharePayload: "" } : {})
      });
    }

    const cutoff = Date.now() - LIMITS.CHAT_RETENTION_MS;
    const putStatus = (roomId: string, info: RoomSummaryStatus): RoomSummaryStatus => {
      const clean = { ...info, roomId, lastMsgTs: info.lastMsgTs >= cutoff ? info.lastMsgTs : 0 };
      statusMap.set(roomId, clean);
      return clean;
    };
    if (res.statuses && typeof res.statuses === "object") {
      for (const [roomId, info] of Object.entries(res.statuses)) putStatus(roomId, info);
    }
    if (Array.isArray(res.stationLobbies)) {
      stationDirectoryLobbies = res.stationLobbies.map((item) => putStatus(item.roomId, item));
    }
    broadcastHubRailBadges(viewedRoomId, activeRoomId);
    maybeSendDailyDeviceCheckin();
  } catch (err: unknown) {
    await handleRevokedCrewTokenError(err);
  }
}

export async function redeemCrewInviteCodeOnHub(
  rawInviteCode: string,
  viewedRoomId: string,
  activeRoomId: string
): Promise<{
  readonly ok: boolean;
  readonly cancelled?: boolean;
  readonly switched?: boolean;
  readonly error?: string;
}> {
  const code = rawInviteCode.trim();
  if (!code) return { ok: false, error: "ENTER A CREW INVITE CODE" };
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { ok: false, error: "CONNECT TO INTERNET TO UNLOCK CREW COMMS" };
  }

  const prof = getProfile();
  const alreadyUnlocked = isCrewUnlocked(prof);
  const currentGroupId = alreadyUnlocked ? prof.crewGroupId : "";

  const requestCodeUnlock = async (confirmSwitch: boolean): Promise<CrewUnlockApiResponse> =>
    apiFetchJson<CrewUnlockApiResponse>("/api/crew/unlock", {
      method: "POST",
      auth: "public",
      body: {
        inviteCode: code,
        deviceId: prof.deviceId,
        ...(currentGroupId ? { currentGroupId } : {}),
        ...(confirmSwitch ? { confirmSwitch: true } : {})
      },
      diagnosticScope: "CREW_UNLOCK"
    });

  try {
    let res = await requestCodeUnlock(false);
    let switched = false;

    if (res.requiresSwitchConfirm) {
      const confirmed = await openConfirmModal({
        message: "SWITCH CREW ACCESS GROUP?",
        confirmLabel: "SWITCH",
        cancelLabel: "CANCEL",
        tone: "primary"
      });
      if (!confirmed) {
        return { ok: false, cancelled: true };
      }
      switched = true;
      res = await requestCodeUnlock(true);
    }

    if (!res.ok || !res.crewToken) {
      return { ok: false, error: "INVALID CREW INVITE CODE" };
    }

    const nextGroupId = (res.groupId ?? "").toUpperCase();
    if (alreadyUnlocked && currentGroupId && nextGroupId && currentGroupId !== nextGroupId) {
      switched = true;
      emitAppEvent("crew_group_switched", {
        previousGroupId: currentGroupId,
        nextGroupId
      });
    }

    await updateProfile({
      crewToken: res.crewToken,
      crewGroupId: nextGroupId,
      crewSharePayload: res.isGrace ? "" : (res.inviteToken ?? ""),
      crewGraceExpiresAt: res.isGrace ? (res.graceExpiresAt ?? null) : null,
      lastDeviceCheckinAt: Date.now()
    });
    await saveOrgTrust(res.orgTrust ?? null);
    resetReconnectGuardState();
    await pollHubRoomStatuses(viewedRoomId, switched ? "" : activeRoomId, true);
    void joinOrSyncAllOpenAircraft();
    syncPassiveAircraftWatchSocket();
    return { ok: true, switched };
  } catch (err: unknown) {
    if (
      err instanceof ApiError &&
      (err.code === "NETWORK_OFFLINE" || err.code === "FETCH_TIMEOUT")
    ) {
      return { ok: false, error: "CONNECT TO INTERNET TO UNLOCK CREW COMMS" };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : "CREW UNLOCK FAILED"
    };
  }
}

export function applyIncomingRoomSocketMessage(params: {
  readonly rawData: unknown;
  readonly roomState: ActiveCommsRoomSnapshot;
  readonly target: {
    readonly roomId: string;
    readonly roomType: "lobby" | "ac";
    readonly stationIcao: string;
    readonly tail: string;
  };
  readonly clientId: string;
  readonly viewedRoomId: string;
}): ActiveCommsRoomSnapshot | null {
  if (typeof params.rawData !== "string" || params.rawData === "pong") return null;
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(params.rawData) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { target, clientId, viewedRoomId } = params;
  const cutoff = Date.now() - LIMITS.CHAT_RETENTION_MS;

  if (msg.type === "init") {
    const roster = Array.isArray(msg.roster) ? (msg.roster as CommsRosterMember[]) : [];
    const messages = (
      Array.isArray(msg.messages) ? (msg.messages as CommsChatMessage[]) : []
    ).filter((m) => m.ts >= cutoff);
    const selfMemberId =
      typeof msg.selfMemberId === "string" && msg.selfMemberId
        ? msg.selfMemberId
        : params.roomState.selfMemberId;
    const nextState: ActiveCommsRoomSnapshot = {
      ...params.roomState,
      ...(selfMemberId ? { selfMemberId } : {}),
      roster,
      messages
    };
    syncRemoteVoicePeers(roster, clientId);
    const last = messages[messages.length - 1];
    if (last) {
      recordHubChatSummary(target.roomId, viewedRoomId, nextState.roomId, {
        ts: last.ts,
        id: last.id,
        senderDeviceId: last.deviceId,
        senderName: last.sender
      });
    }
    if (target.roomType === "ac") {
      handleIncomingAircraftRoomWsEvent(msg, target.tail, target.stationIcao, {
        onNeedResync: () => void joinOrSyncAllOpenAircraft(),
        onUnsyncedInit: () => void flushTailOutboxBeforePull(target.tail)
      });
    }
    refreshPocketLockUi();
    return nextState;
  }

  if (msg.type === "voice_cap_reached") {
    const maxVoice = Math.max(1, Number(msg.maxVoice) || 25);
    void leaveVoiceChannel(true);
    showToast(
      `VOICE CHANNEL FULL (${maxVoice} MAX) — SHIFT CHAT STILL LIVE`,
      "info",
      TOAST_NOTICE_MS
    );
    return null;
  }

  if (msg.type === "roster" && Array.isArray(msg.roster)) {
    const roster = msg.roster as CommsRosterMember[];
    const nextState: ActiveCommsRoomSnapshot = { ...params.roomState, roster };
    syncRemoteVoicePeers(roster, clientId);
    refreshPocketLockUi();
    broadcastHubRailBadges(viewedRoomId, nextState.roomId);
    return nextState;
  }

  if (msg.type === "chat" && msg.message && typeof msg.message === "object") {
    const chatMsg = msg.message as CommsChatMessage;
    const nextState: ActiveCommsRoomSnapshot = {
      ...params.roomState,
      messages: [
        ...params.roomState.messages.filter((m) => m.ts >= cutoff && m.id !== chatMsg.id),
        chatMsg
      ]
    };
    recordHubChatSummary(target.roomId, viewedRoomId, nextState.roomId, {
      ts: chatMsg.ts,
      id: chatMsg.id,
      senderDeviceId: chatMsg.deviceId,
      senderName: chatMsg.sender
    });
    return nextState;
  }

  if (target.roomType === "ac" && (msg.type === "ac_update" || msg.type === "ac_closed")) {
    handleIncomingAircraftRoomWsEvent(msg, target.tail, target.stationIcao, {
      onNeedResync: () => void joinOrSyncAllOpenAircraft(),
      onUnsyncedInit: () => void flushTailOutboxBeforePull(target.tail)
    });
  }
  return null;
}
