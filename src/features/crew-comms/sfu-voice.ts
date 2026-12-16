import {
  getSfuAudioHelpersHooks,
  resolvePeerMuteKey,
  type RemoteMuteContext,
  type RemoteVoicePeer
} from "@features/crew-comms/pocket-lock-bridge";
import type { VoiceRoomBindingContext } from "@features/crew-comms/sfu-media";
import {
  bindVoiceEnvironmentLifecycle,
  closePeerConnectionCleanly,
  loadSfuMediaRuntime,
  negotiateSfuVoiceConnection,
  PTT_SPEAKER_TAIL_MS,
  reacquireSenderMicTrack,
  runVoiceHandoffBackoffLoop,
  stopMediaTrackAndStream,
  type SfuMediaRuntime
} from "@features/crew-comms/sfu-voice-transport";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { onAppEvent } from "@shared/lib/events";
import { showToast } from "@shared/ui/toast-modal";

export { resolvePeerMuteKey, type RemoteVoicePeer, type VoiceRoomBindingContext };

export interface VoiceSnapshot {
  readonly desiredJoined: boolean;
  readonly joined: boolean;
  readonly joining: boolean;
  readonly reconnecting: boolean;
  readonly talking: boolean;
  readonly hotMic: boolean;
  readonly speakerMuted: boolean;
  readonly micPausedByOs: boolean;
  readonly needsGestureMicRecovery: boolean;
  readonly wakeLockActive: boolean;
  readonly sfuSessionId: string;
  readonly audioTrackName: string;
}

let mediaMod: SfuMediaRuntime | null = null;
let desiredJoined = false;
let joined = false;
let joining = false;
let reconnecting = false;
let handoffInFlight = false;
let talking = false;
let hotMic = false;
let speakerMuted = false;
let pttSpeakerDucked = false;
let recoveringMic = false;
let micPausedByOs = false;
let needsGestureMicRecovery = false;
let micBackgroundedWhileJoined = false;
let dictationActive = false;
let activeRoomTitle = "CREW COMMS";
let activeVoiceRoomId = "";
let activeVoiceStation = "";
let joinAttemptSeq = 0;

let pc: RTCPeerConnection | null = null;
let localStream: MediaStream | null = null;
let localTrack: MediaStreamTrack | null = null;
let localSender: RTCRtpSender | null = null;
let sfuSessionId = "";
let sfuSessionProof = "";
let audioTrackName = "";
let sfuQueue: Promise<void> = Promise.resolve();
let latestSyncedPeers: readonly RemoteVoicePeer[] = [];
let latestSelfClientId = "";

let pttTailTimer: ReturnType<typeof setTimeout> | null = null;
let iceRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let handoffBackoffTimer: ReturnType<typeof setTimeout> | null = null;

const stateListeners = new Set<(snap: VoiceSnapshot) => void>();

export function setVoiceRoomContext(ctx: VoiceRoomBindingContext): void {
  const nextRoom = (ctx.roomId ?? "").trim();
  const nextStation = (ctx.stationIcao ?? "").trim().toUpperCase();
  if (activeVoiceRoomId && nextRoom !== activeVoiceRoomId) {
    getSfuAudioHelpersHooks()?.clearRetainedPeerMutes();
    latestSyncedPeers = [];
    latestSelfClientId = "";
  }
  activeVoiceRoomId = nextRoom;
  activeVoiceStation = nextStation;
}

export function getVoiceSnapshot(): VoiceSnapshot {
  return {
    desiredJoined,
    joined,
    joining,
    reconnecting,
    talking:
      joined &&
      talking &&
      !dictationActive &&
      !micPausedByOs &&
      !needsGestureMicRecovery,
    hotMic,
    speakerMuted,
    micPausedByOs,
    needsGestureMicRecovery,
    wakeLockActive: mediaMod?.isWakeLockActive() ?? false,
    sfuSessionId: joined ? sfuSessionId : "",
    audioTrackName: joined ? audioTrackName : ""
  };
}

const getMuteContext = (): RemoteMuteContext => ({
  speakerMuted,
  activePttDuck: !hotMic && pttSpeakerDucked
});

function clearStalePttDuckingIfIdle(): void {
  if (!talking || hotMic) {
    if (pttTailTimer && hotMic) {
      clearTimeout(pttTailTimer);
      pttTailTimer = null;
    }
    if (!pttTailTimer) pttSpeakerDucked = false;
  }
}

function notifyVoiceListeners(): void {
  const snap = getVoiceSnapshot();
  for (const fn of Array.from(stateListeners)) {
    try {
      fn(snap);
    } catch {
      // Isolate listener errors
    }
  }
}

export function onVoiceStateChange(
  listener: (snap: VoiceSnapshot) => void
): () => void {
  stateListeners.add(listener);
  return (): void => {
    stateListeners.delete(listener);
  };
}

function setPttSpeakerDuck(shouldDuck: boolean): void {
  if (pttTailTimer) {
    clearTimeout(pttTailTimer);
    pttTailTimer = null;
  }
  if (shouldDuck) {
    if (!pttSpeakerDucked) {
      pttSpeakerDucked = true;
      getSfuAudioHelpersHooks()?.applyRemotePeerMuteStates(getMuteContext());
    }
    return;
  }
  if (pttSpeakerDucked) {
    pttTailTimer = setTimeout(() => {
      pttTailTimer = null;
      pttSpeakerDucked = false;
      getSfuAudioHelpersHooks()?.applyRemotePeerMuteStates(getMuteContext());
    }, PTT_SPEAKER_TAIL_MS);
  }
}

function stopLocalMicrophoneTracksOnly(): void {
  stopMediaTrackAndStream(localTrack, localStream);
  localTrack = null;
  localStream = null;
}

function bindMicTrackLifecycle(track: MediaStreamTrack): void {
  track.onmute = (): void => {
    if (localTrack !== track || !desiredJoined) return;
    micPausedByOs = true;
    notifyVoiceListeners();
  };
  track.onunmute = (): void => {
    if (localTrack !== track || !desiredJoined) return;
    micPausedByOs = false;
    needsGestureMicRecovery = false;
    if (hotMic && !dictationActive) {
      track.enabled = true;
      talking = true;
    }
    notifyVoiceListeners();
  };
  track.onended = (): void => {
    if (localTrack !== track || !desiredJoined) return;
    micPausedByOs = true;
    notifyVoiceListeners();
    if (
      typeof document !== "undefined" &&
      !document.hidden &&
      !recoveringMic
    ) {
      setTimeout(() => {
        if (desiredJoined && !document.hidden) void recoverMicIfNeeded(true);
      }, 400);
    }
  };
}

export async function recoverMicIfNeeded(
  forceFreshTrack = false
): Promise<void> {
  if (!desiredJoined || !pc || !localSender || recoveringMic) return;
  if (
    !forceFreshTrack &&
    !micBackgroundedWhileJoined &&
    !micPausedByOs &&
    !needsGestureMicRecovery &&
    localTrack?.readyState === "live"
  ) {
    return;
  }

  const attemptGuard = joinAttemptSeq;
  recoveringMic = true;
  try {
    const res = await reacquireSenderMicTrack({
      media: mediaMod,
      sender: localSender,
      isStale: () =>
        !desiredJoined || !localSender || attemptGuard !== joinAttemptSeq,
      initialEnabled: !dictationActive && (hotMic || talking),
      onStopLocalMic: stopLocalMicrophoneTracksOnly
    });
    if (!res) return;
    localStream = res.stream;
    localTrack = res.track;
    micBackgroundedWhileJoined = micPausedByOs = needsGestureMicRecovery = false;
    bindMicTrackLifecycle(res.track);
    notifyVoiceListeners();
  } catch {
    needsGestureMicRecovery = true;
    recordDiagnosticError("VOICE_MIC", "WAKE_RECOVERY_BLOCKED");
    notifyVoiceListeners();
  } finally {
    recoveringMic = false;
  }
}

function teardownTransportOnly(): void {
  if (iceRecoveryTimer) clearTimeout(iceRecoveryTimer);
  if (pttTailTimer) clearTimeout(pttTailTimer);
  iceRecoveryTimer = null;
  pttTailTimer = null;
  pttSpeakerDucked = false;
  localSender = null;

  stopLocalMicrophoneTracksOnly();
  closePeerConnectionCleanly(pc);
  pc = null;
  getSfuAudioHelpersHooks()?.teardownAllRemotePeerAudio();
  sfuSessionId = "";
  sfuSessionProof = "";
  audioTrackName = "";
}

async function executeSingleVoiceJoinAttempt(
  isHandoff: boolean
): Promise<boolean> {
  const attemptId = ++joinAttemptSeq;
  const isStale = (): boolean => !desiredJoined || attemptId !== joinAttemptSeq;

  if (!mediaMod || !getSfuAudioHelpersHooks()) {
    mediaMod = await loadSfuMediaRuntime();
    if (isStale()) return false;
  }

  talking = hotMic;
  const res = await negotiateSfuVoiceConnection({
    media: mediaMod,
    isHandoff,
    isStale,
    initialTrackEnabled: !dictationActive && hotMic,
    roomBinding: {
      ...(activeVoiceRoomId ? { roomId: activeVoiceRoomId } : {}),
      ...(activeVoiceStation ? { stationIcao: activeVoiceStation } : {})
    },
    roomTitle: activeRoomTitle,
    existingPc: pc,
    onClearExistingPc: () => {
      pc = null;
    },
    onBindTrack: (stream, track) => {
      localStream = stream;
      localTrack = track;
      bindMicTrackLifecycle(track);
    },
    onStopLocalMic: stopLocalMicrophoneTracksOnly,
    onRemoteTrack: (peerConn, ev) => {
      if (pc !== peerConn) return;
      clearStalePttDuckingIfIdle();
      getSfuAudioHelpersHooks()?.attachIncomingRemoteTrack(
        ev.transceiver.mid ?? "",
        ev.streams[0] ?? new MediaStream([ev.track]),
        ev.track,
        getMuteContext()
      );
    },
    onSustainedDisconnectOrFail: (peerConn) => {
      if (desiredJoined && pc === peerConn) void triggerVoiceHandoffRebuild();
    },
    setIceTimer: (t) => {
      iceRecoveryTimer = t;
    },
    getIceTimer: () => iceRecoveryTimer
  });

  if (!res) {
    teardownTransportOnly();
    return false;
  }

  pc = res.peerConn;
  localSender = res.sender;
  sfuSessionId = res.sessionId;
  sfuSessionProof = res.sessionProof;
  audioTrackName = res.trackName;
  joined = true;
  joining = false;
  reconnecting = false;
  notifyVoiceListeners();
  if (latestSyncedPeers.length > 0 && latestSelfClientId) {
    syncRemoteVoicePeers(latestSyncedPeers, latestSelfClientId);
  }
  return true;
}

async function triggerVoiceHandoffRebuild(): Promise<void> {
  if (!desiredJoined || handoffInFlight) return;
  handoffInFlight = true;

  const prevSession = sfuSessionId;
  const prevProof = sfuSessionProof;
  const prevMid = localSender ? "0" : "";

  reconnecting = true;
  joined = false;
  joining = false;
  teardownTransportOnly();
  notifyVoiceListeners();
  getSfuAudioHelpersHooks()?.closeUpstreamSfuSessionBestEffort(
    prevSession,
    prevProof,
    prevMid
  );

  try {
    const guardSeq = joinAttemptSeq;
    const outcome = await runVoiceHandoffBackoffLoop({
      isStillDesired: () => desiredJoined,
      setBackoffTimer: (t) => {
        handoffBackoffTimer = t;
      },
      getBackoffTimer: () => handoffBackoffTimer,
      matchesCurrentSeq: () => guardSeq === joinAttemptSeq,
      attemptJoin: () => executeSingleVoiceJoinAttempt(true),
      onAttemptErrorTeardown: teardownTransportOnly
    });
    if (
      outcome === "exhausted" &&
      desiredJoined &&
      (typeof navigator === "undefined" || navigator.onLine !== false)
    ) {
      await leaveVoiceChannel(true);
      showToast("VOICE CONNECTION LOST — TAP JOIN VOICE TO RECONNECT", "error");
    }
  } finally {
    handoffInFlight = false;
  }
}

export async function joinVoiceChannel(
  roomTitle: string,
  roomCtx?: VoiceRoomBindingContext
): Promise<boolean> {
  if (joined || joining) return joined;
  if (roomCtx?.roomId !== undefined || roomCtx?.stationIcao !== undefined) {
    setVoiceRoomContext(roomCtx);
  }
  activeRoomTitle = roomTitle || "CREW COMMS";
  desiredJoined = true;
  joining = true;
  reconnecting = false;
  micBackgroundedWhileJoined = false;
  notifyVoiceListeners();

  try {
    return await executeSingleVoiceJoinAttempt(false);
  } catch (err: unknown) {
    teardownTransportOnly();
    await mediaMod?.teardownVoiceAudioContext();
    await mediaMod?.releaseWakeAndKeepAlive();
    desiredJoined = joined = joining = reconnecting = talking = hotMic = false;
    notifyVoiceListeners();
    showToast(
      mediaMod
        ? mediaMod.formatVoiceJoinFailure(err)
        : "VOICE CHANNEL UNAVAILABLE",
      "error"
    );
    return false;
  }
}

export async function leaveVoiceChannel(silent = false): Promise<void> {
  joinAttemptSeq += 1;
  if (handoffBackoffTimer) {
    clearTimeout(handoffBackoffTimer);
    handoffBackoffTimer = null;
  }
  const prevSession = sfuSessionId;
  const prevProof = sfuSessionProof;
  const prevMid = localSender ? "0" : "";
  desiredJoined = joined = joining = reconnecting = handoffInFlight = false;
  talking = hotMic = micPausedByOs = needsGestureMicRecovery = false;
  micBackgroundedWhileJoined = false;

  teardownTransportOnly();
  notifyVoiceListeners();
  await mediaMod?.teardownVoiceAudioContext();
  await mediaMod?.releaseWakeAndKeepAlive();
  mediaMod?.setAudioSessionMode("auto");
  notifyVoiceListeners();

  getSfuAudioHelpersHooks()?.closeUpstreamSfuSessionBestEffort(
    prevSession,
    prevProof,
    prevMid
  );
  if (!silent) showToast("LEFT VOICE CHANNEL", "info");
}

export function setPttTransmit(active: boolean): void {
  if (!joined || hotMic) return;
  talking = active;
  if (localTrack) localTrack.enabled = active && !dictationActive;
  setPttSpeakerDuck(active);
  if (
    active &&
    (micBackgroundedWhileJoined ||
      micPausedByOs ||
      needsGestureMicRecovery ||
      localTrack?.readyState !== "live")
  ) {
    void recoverMicIfNeeded(true);
  }
  notifyVoiceListeners();
}

export function toggleHotMicMode(): boolean {
  if (!joined) {
    showToast("JOIN VOICE FIRST TO USE HOT MIC", "info");
    return false;
  }
  hotMic = !hotMic;
  talking = hotMic;
  if (localTrack) localTrack.enabled = hotMic && !dictationActive;
  setPttSpeakerDuck(false);
  if (hotMic) {
    void mediaMod?.resumeVoiceAudioContextOnGesture();
    if (
      micBackgroundedWhileJoined ||
      micPausedByOs ||
      needsGestureMicRecovery ||
      !localTrack ||
      localTrack.readyState !== "live"
    ) {
      void recoverMicIfNeeded(true);
    }
  }
  notifyVoiceListeners();
  return hotMic;
}

export function toggleSpeakerMute(): boolean {
  speakerMuted = !speakerMuted;
  getSfuAudioHelpersHooks()?.applyRemotePeerMuteStates(getMuteContext());
  notifyVoiceListeners();
  return speakerMuted;
}

export function togglePeerLocalMute(peerKey: string): boolean {
  const res =
    getSfuAudioHelpersHooks()?.toggleRemotePeerMuteChip(
      peerKey,
      getMuteContext()
    ) ?? false;
  notifyVoiceListeners();
  return res;
}

export function isPeerLocallyMuted(peerKey: string): boolean {
  return getSfuAudioHelpersHooks()?.isRemotePeerMuted(peerKey) ?? false;
}

export function resetSfuVoiceStateForTests(): void {
  joinAttemptSeq += 1;
  if (handoffBackoffTimer) {
    clearTimeout(handoffBackoffTimer);
    handoffBackoffTimer = null;
  }
  desiredJoined = joined = joining = reconnecting = handoffInFlight = false;
  talking = hotMic = speakerMuted = pttSpeakerDucked = recoveringMic = false;
  micPausedByOs = needsGestureMicRecovery = micBackgroundedWhileJoined = false;
  dictationActive = false;
  activeVoiceRoomId = activeVoiceStation = latestSelfClientId = "";
  latestSyncedPeers = [];
  getSfuAudioHelpersHooks()?.resetRemotePeerAudioStateForTests();
  teardownTransportOnly();
  void mediaMod?.teardownVoiceAudioContext();
  void mediaMod?.releaseWakeAndKeepAlive();
}

export function syncRemoteVoicePeers(
  peers: readonly RemoteVoicePeer[],
  selfClientId: string
): void {
  latestSyncedPeers = peers;
  latestSelfClientId = selfClientId;
  if (!joined || !pc || !sfuSessionId) return;
  const targetSession = sfuSessionId;
  const targetProof = sfuSessionProof;
  const targetRoomId = activeVoiceRoomId;
  const targetStation = activeVoiceStation;
  sfuQueue = sfuQueue
    .then(async () => {
      if (!joined || !pc || sfuSessionId !== targetSession) return;
      clearStalePttDuckingIfIdle();
      await getSfuAudioHelpersHooks()?.reconcileRemotePeerSubscriptions({
        pc,
        currentSessionId: targetSession,
        sessionProof: targetProof,
        ...(targetRoomId ? { roomId: targetRoomId } : {}),
        ...(targetStation ? { stationIcao: targetStation } : {}),
        peers,
        selfClientId,
        getMuteContext
      });
    })
    .catch(() => {
      recordDiagnosticError("VOICE_SFU", "QUEUE_OP_FAILED");
    });
}

onAppEvent("voice_dictation_active", ({ active }) => {
  dictationActive = active;
  if (localTrack) localTrack.enabled = active ? false : hotMic || talking;
  getSfuAudioHelpersHooks()?.handleDictationAudioCoordination({
    active,
    voiceJoined: joined,
    muteContext: getMuteContext()
  });
  notifyVoiceListeners();
  if (
    !active &&
    joined &&
    (micPausedByOs || !localTrack || localTrack.readyState !== "live")
  ) {
    void recoverMicIfNeeded(false);
  }
});

bindVoiceEnvironmentLifecycle({
  onHidden: () => {
    if (talking && !hotMic) setPttTransmit(false);
    if (desiredJoined) micBackgroundedWhileJoined = true;
  },
  onVisible: () => {
    if (!desiredJoined) return;
    void mediaMod?.acquireWakeAndKeepAlive(activeRoomTitle);
    if (joined) void recoverMicIfNeeded(micBackgroundedWhileJoined);
    else if (
      reconnecting &&
      (typeof navigator === "undefined" || navigator.onLine !== false)
    ) {
      void triggerVoiceHandoffRebuild();
    }
  },
  onBlur: () => {
    if (talking && !hotMic) setPttTransmit(false);
  },
  onPageHide: () => {
    if (desiredJoined) micBackgroundedWhileJoined = true;
  },
  onOffline: () => {
    if (!desiredJoined && !joined) return;
    joinAttemptSeq += 1;
    if (handoffBackoffTimer) {
      clearTimeout(handoffBackoffTimer);
      handoffBackoffTimer = null;
    }
    handoffInFlight = false;
    desiredJoined = true;
    joined = joining = false;
    reconnecting = true;
    teardownTransportOnly();
    notifyVoiceListeners();
  },
  onOnline: () => {
    if (desiredJoined && !joined && !joining) void triggerVoiceHandoffRebuild();
  }
});
