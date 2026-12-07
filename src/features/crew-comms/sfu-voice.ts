import {
  applyRemotePeerMuteStates,
  attachIncomingRemoteTrack,
  handleDictationAudioCoordination,
  isRemotePeerMuted,
  pruneDroppedPeerMutes,
  reconcileRemotePeerSubscriptions,
  resetRemotePeerAudioStateForTests,
  teardownAllRemotePeerAudio,
  toggleRemotePeerMuteChip,
  type RemoteMuteContext,
  type RemoteVoicePeer
} from "@features/crew-comms/sfu-audio-helpers";
import {
  acquireWakeAndKeepAlive,
  captureRampMicrophone,
  fetchTurnIceServers,
  formatVoiceJoinFailure,
  hardenOpusSdp,
  isWakeLockActive,
  publishLocalMicTrackToSfu,
  releaseWakeAndKeepAlive,
  resumeVoiceAudioContextOnGesture,
  setAudioSessionMode,
  teardownVoiceAudioContext,
  type SfuTracksResponse
} from "@features/crew-comms/sfu-media";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { onAppEvent } from "@shared/lib/events";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { showToast } from "@shared/ui/toast-modal";

export { hardenOpusSdp, type RemoteVoicePeer };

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

const PTT_SPEAKER_TAIL_MS = 250;

let desiredJoined = false;
let joined = false;
let joining = false;
let reconnecting = false;
let talking = false;
let hotMic = false;
let speakerMuted = false;
let pttSpeakerDucked = false;
let recoveringMic = false;
let micPausedByOs = false;
let needsGestureMicRecovery = false;
let micBackgroundedWhileJoined = false;
let activeRoomTitle = "CREW COMMS";

let pc: RTCPeerConnection | null = null;
let localStream: MediaStream | null = null;
let localTrack: MediaStreamTrack | null = null;
let localSender: RTCRtpSender | null = null;
let sfuSessionId = "";
let audioTrackName = "";
let sfuQueue: Promise<void> = Promise.resolve();

let pttTailTimer: ReturnType<typeof setTimeout> | null = null;
let iceRecoveryTimer: ReturnType<typeof setTimeout> | null = null;

const stateListeners = new Set<(snap: VoiceSnapshot) => void>();

export function getVoiceSnapshot(): VoiceSnapshot {
  return {
    desiredJoined,
    joined,
    joining,
    reconnecting,
    talking: joined && talking && !micPausedByOs && !needsGestureMicRecovery,
    hotMic,
    speakerMuted,
    micPausedByOs,
    needsGestureMicRecovery,
    wakeLockActive: isWakeLockActive(),
    sfuSessionId: joined ? sfuSessionId : "",
    audioTrackName: joined ? audioTrackName : ""
  };
}

function getMuteContext(): RemoteMuteContext {
  return {
    speakerMuted,
    activePttDuck: !hotMic && pttSpeakerDucked
  };
}

function clearStalePttDuckingIfIdle(): void {
  if (!talking || hotMic) {
    if (pttTailTimer && hotMic) {
      clearTimeout(pttTailTimer);
      pttTailTimer = null;
    }
    if (!pttTailTimer) {
      pttSpeakerDucked = false;
    }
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
      applyRemotePeerMuteStates(getMuteContext());
    }
    return;
  }
  if (pttSpeakerDucked) {
    pttTailTimer = setTimeout(() => {
      pttTailTimer = null;
      pttSpeakerDucked = false;
      applyRemotePeerMuteStates(getMuteContext());
    }, PTT_SPEAKER_TAIL_MS);
  }
}

function stopLocalMicrophoneTracksOnly(): void {
  if (localTrack) {
    localTrack.onmute = null;
    localTrack.onunmute = null;
    localTrack.onended = null;
    try {
      localTrack.stop();
    } catch {
      // Ignore already-stopped track
    }
    localTrack = null;
  }
  if (localStream) {
    for (const tr of localStream.getTracks()) {
      tr.onmute = null;
      tr.onunmute = null;
      tr.onended = null;
      try {
        tr.stop();
      } catch {
        // Ignore already-stopped stream track
      }
    }
    localStream = null;
  }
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
    if (hotMic) {
      track.enabled = true;
      talking = true;
    }
    notifyVoiceListeners();
  };
  track.onended = (): void => {
    if (localTrack !== track || !desiredJoined) return;
    micPausedByOs = true;
    notifyVoiceListeners();
    if (typeof document !== "undefined" && !document.hidden && !recoveringMic) {
      setTimeout(() => {
        if (desiredJoined && !document.hidden) void recoverMicIfNeeded(true);
      }, 400);
    }
  };
}

export async function recoverMicIfNeeded(forceFreshTrack = false): Promise<void> {
  if (!desiredJoined || !pc || !localSender || recoveringMic) return;
  const mustReacquire =
    forceFreshTrack ||
    micBackgroundedWhileJoined ||
    micPausedByOs ||
    needsGestureMicRecovery ||
    !localTrack ||
    localTrack.readyState !== "live";
  if (!mustReacquire) {
    return;
  }

  recoveringMic = true;
  try {
    stopLocalMicrophoneTracksOnly();
    await teardownVoiceAudioContext();

    const freshStream = await captureRampMicrophone();
    const freshTrack = freshStream.getAudioTracks()[0];
    if (!freshTrack || !desiredJoined || !localSender) {
      freshStream.getTracks().forEach((t) => t.stop());
      return;
    }
    freshTrack.enabled = hotMic || talking;
    await localSender.replaceTrack(freshTrack);
    localStream = freshStream;
    localTrack = freshTrack;
    micBackgroundedWhileJoined = false;
    micPausedByOs = false;
    needsGestureMicRecovery = false;
    bindMicTrackLifecycle(freshTrack);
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

  if (pc) {
    pc.ontrack = null;
    pc.oniceconnectionstatechange = null;
    pc.close();
    pc = null;
  }
  teardownAllRemotePeerAudio();
  sfuSessionId = "";
  audioTrackName = "";
}

export async function joinVoiceChannel(roomTitle: string): Promise<boolean> {
  if (joined || joining) return joined;
  activeRoomTitle = roomTitle || "CREW COMMS";
  desiredJoined = true;
  joining = true;
  micBackgroundedWhileJoined = false;
  notifyVoiceListeners();

  try {
    stopLocalMicrophoneTracksOnly();
    await teardownVoiceAudioContext();

    const micStream = await captureRampMicrophone();
    const track = micStream.getAudioTracks()[0];
    if (!track) {
      micStream.getTracks().forEach((t) => t.stop());
      throw new Error("NO_AUDIO_TRACK");
    }

    track.enabled = hotMic;
    talking = hotMic;
    localStream = micStream;
    localTrack = track;
    bindMicTrackLifecycle(track);

    const [iceServers, sessRes] = await Promise.all([
      fetchTurnIceServers(),
      apiFetchJson<SfuTracksResponse>("/api/voice/sfu/session", {
        method: "POST",
        auth: "crew",
        diagnosticScope: "VOICE_SFU"
      })
    ]);

    if (!desiredJoined) {
      teardownTransportOnly();
      return false;
    }
    if (!sessRes.sessionId) {
      throw new ApiError("MISSING SFU SESSION", "MISSING_SESSION_ID", 502);
    }

    sfuSessionId = sessRes.sessionId;
    audioTrackName = `mic_${Math.random().toString(36).slice(2, 10)}`;

    const peerConn = new RTCPeerConnection({
      iceServers,
      bundlePolicy: "max-bundle"
    });
    pc = peerConn;

    peerConn.ontrack = (ev: RTCTrackEvent): void => {
      clearStalePttDuckingIfIdle();
      attachIncomingRemoteTrack(
        ev.transceiver.mid ?? "",
        ev.streams[0] ?? new MediaStream([ev.track]),
        ev.track,
        getMuteContext()
      );
    };

    peerConn.oniceconnectionstatechange = (): void => {
      if (!desiredJoined || pc !== peerConn) return;
      const state = peerConn.iceConnectionState;
      if (state === "failed" || state === "disconnected") {
        if (iceRecoveryTimer) clearTimeout(iceRecoveryTimer);
        iceRecoveryTimer = setTimeout(() => {
          if (
            desiredJoined &&
            pc === peerConn &&
            peerConn.iceConnectionState === "failed"
          ) {
            reconnecting = true;
            notifyVoiceListeners();
            teardownTransportOnly();
            joined = false;
            reconnecting = false;
            void joinVoiceChannel(activeRoomTitle);
          }
        }, 3_500);
      }
    };

    localSender = await publishLocalMicTrackToSfu(
      peerConn,
      track,
      micStream,
      sfuSessionId,
      audioTrackName
    );

    await acquireWakeAndKeepAlive(activeRoomTitle);
    joined = true;
    joining = false;
    reconnecting = false;
    notifyVoiceListeners();
    return true;
  } catch (err: unknown) {
    teardownTransportOnly();
    await teardownVoiceAudioContext();
    await releaseWakeAndKeepAlive();
    desiredJoined = false;
    joined = false;
    joining = false;
    talking = false;
    hotMic = false;
    notifyVoiceListeners();
    showToast(formatVoiceJoinFailure(err), "error");
    return false;
  }
}

export async function leaveVoiceChannel(silent = false): Promise<void> {
  const prevSession = sfuSessionId;
  const prevMid = localSender ? "0" : "";
  desiredJoined = false;
  joined = false;
  joining = false;
  reconnecting = false;
  talking = false;
  hotMic = false;
  micPausedByOs = false;
  needsGestureMicRecovery = false;
  micBackgroundedWhileJoined = false;

  teardownTransportOnly();
  await teardownVoiceAudioContext();
  await releaseWakeAndKeepAlive();
  setAudioSessionMode("auto");
  notifyVoiceListeners();

  if (prevSession && prevMid) {
    void apiFetchJson("/api/voice/sfu/tracks/close", {
      method: "PUT",
      auth: "crew",
      body: { sessionId: prevSession, tracks: [{ mid: prevMid }], force: true },
      diagnosticScope: "VOICE_SFU"
    }).catch(() => {});
  }
  if (!silent) showToast("LEFT VOICE CHANNEL", "info");
}

export function setPttTransmit(active: boolean): void {
  if (!joined || hotMic) return;
  talking = active;
  if (localTrack) localTrack.enabled = active;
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
  if (localTrack) localTrack.enabled = hotMic;
  setPttSpeakerDuck(false);

  if (hotMic) {
    void resumeVoiceAudioContextOnGesture();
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
  applyRemotePeerMuteStates(getMuteContext());
  notifyVoiceListeners();
  return speakerMuted;
}

export function togglePeerLocalMute(clientId: string): boolean {
  const res = toggleRemotePeerMuteChip(clientId, getMuteContext());
  notifyVoiceListeners();
  return res;
}

export function isPeerLocallyMuted(clientId: string): boolean {
  return isRemotePeerMuted(clientId);
}

export function resetSfuVoiceStateForTests(): void {
  desiredJoined = false;
  joined = false;
  joining = false;
  reconnecting = false;
  talking = false;
  hotMic = false;
  speakerMuted = false;
  pttSpeakerDucked = false;
  recoveringMic = false;
  micPausedByOs = false;
  needsGestureMicRecovery = false;
  micBackgroundedWhileJoined = false;
  resetRemotePeerAudioStateForTests();
  teardownTransportOnly();
  void teardownVoiceAudioContext();
  void releaseWakeAndKeepAlive();
}

export function syncRemoteVoicePeers(
  peers: readonly RemoteVoicePeer[],
  selfClientId: string
): void {
  pruneDroppedPeerMutes(peers);
  if (!joined || !pc || !sfuSessionId) return;
  sfuQueue = sfuQueue
    .then(async () => {
      if (!joined || !pc || !sfuSessionId) return;
      clearStalePttDuckingIfIdle();
      await reconcileRemotePeerSubscriptions({
        pc,
        currentSessionId: sfuSessionId,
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
  handleDictationAudioCoordination({
    active,
    voiceJoined: joined,
    muteContext: getMuteContext()
  });
  if (
    !active &&
    joined &&
    (micPausedByOs || !localTrack || localTrack.readyState !== "live")
  ) {
    void recoverMicIfNeeded(false);
  }
});

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (desiredJoined) {
        micBackgroundedWhileJoined = true;
      }
      return;
    }
    if (document.visibilityState === "visible" && desiredJoined) {
      void acquireWakeAndKeepAlive(activeRoomTitle);
      void recoverMicIfNeeded(micBackgroundedWhileJoined);
    }
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (desiredJoined) {
      micBackgroundedWhileJoined = true;
    }
  });
  window.addEventListener("offline", () => {
    if (desiredJoined || joined) {
      void leaveVoiceChannel(true);
    }
  });
}
