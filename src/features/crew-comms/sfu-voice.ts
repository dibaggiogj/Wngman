import {
  getSfuAudioHelpersHooks, resolvePeerMuteKey,
  type RemoteMuteContext, type RemoteVoicePeer
} from "@features/crew-comms/pocket-lock-bridge";
import type { SfuTracksResponse, VoiceRoomBindingContext } from "@features/crew-comms/sfu-media";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { onAppEvent } from "@shared/lib/events";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { showToast } from "@shared/ui/toast-modal";

export { resolvePeerMuteKey, type RemoteVoicePeer, type VoiceRoomBindingContext };

interface SfuMediaRuntime {
  readonly acquireWakeAndKeepAlive: (roomTitle: string) => Promise<void>;
  readonly captureRampMicrophone: () => Promise<MediaStream>;
  readonly fetchTurnIceServers: (roomCtx?: VoiceRoomBindingContext) => Promise<RTCIceServer[]>;
  readonly formatVoiceJoinFailure: (err: unknown) => string;
  readonly isWakeLockActive: () => boolean;
  readonly publishLocalMicTrackToSfu: (
    pc: RTCPeerConnection, track: MediaStreamTrack, stream: MediaStream,
    sessionId: string, sessionProof: string, trackName: string
  ) => Promise<RTCRtpSender>;
  readonly releaseWakeAndKeepAlive: () => Promise<void>;
  readonly resumeVoiceAudioContextOnGesture: () => Promise<void>;
  readonly setAudioSessionMode: (mode: "auto" | "play-and-record") => void;
  readonly teardownVoiceAudioContext: () => Promise<void>;
}
let mediaMod: SfuMediaRuntime | null = null;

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
const ICE_DISCONNECT_SUSTAINED_MS = 4_200;
const MAX_VOICE_HANDOFF_ATTEMPTS = 3;
const VOICE_HANDOFF_BACKOFF_MS = [250, 1_100, 2_400] as const;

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
    talking: joined && talking && !dictationActive && !micPausedByOs && !needsGestureMicRecovery,
    hotMic,
    speakerMuted,
    micPausedByOs,
    needsGestureMicRecovery,
    wakeLockActive: mediaMod?.isWakeLockActive() ?? false,
    sfuSessionId: joined ? sfuSessionId : "",
    audioTrackName: joined ? audioTrackName : ""
  };
}

function getMuteContext(): RemoteMuteContext {
  return { speakerMuted, activePttDuck: !hotMic && pttSpeakerDucked };
}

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

export function onVoiceStateChange(listener: (snap: VoiceSnapshot) => void): () => void {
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
  if (localTrack) {
    localTrack.onmute = null;
    localTrack.onunmute = null;
    localTrack.onended = null;
    try { localTrack.stop(); } catch { /* ended */ }
    localTrack = null;
  }
  if (localStream) {
    for (const tr of localStream.getTracks()) {
      tr.onmute = null;
      tr.onunmute = null;
      tr.onended = null;
      try { tr.stop(); } catch { /* ended */ }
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
  if (!mustReacquire) return;

  const attemptGuard = joinAttemptSeq;
  recoveringMic = true;
  try {
    stopLocalMicrophoneTracksOnly();
    await mediaMod?.teardownVoiceAudioContext();

    if (!mediaMod) return;
    const freshStream = await mediaMod.captureRampMicrophone();
    const freshTrack = freshStream.getAudioTracks()[0];
    if (!freshTrack || !desiredJoined || !localSender || attemptGuard !== joinAttemptSeq) {
      freshStream.getTracks().forEach((t) => t.stop());
      return;
    }
    freshTrack.enabled = !dictationActive && (hotMic || talking);
    await localSender.replaceTrack(freshTrack);
    if (!desiredJoined || attemptGuard !== joinAttemptSeq) {
      freshStream.getTracks().forEach((t) => t.stop());
      return;
    }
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
    const curPc = pc;
    curPc.ontrack = null;
    curPc.oniceconnectionstatechange = null;
    if ("onconnectionstatechange" in curPc) curPc.onconnectionstatechange = null;
    try { curPc.close(); } catch { /* closed */ }
  }
  pc = null;
  getSfuAudioHelpersHooks()?.teardownAllRemotePeerAudio();
  sfuSessionId = "";
  sfuSessionProof = "";
  audioTrackName = "";
}

async function executeSingleVoiceJoinAttempt(isHandoff: boolean): Promise<boolean> {
  const attemptId = ++joinAttemptSeq;
  const isStale = (): boolean => !desiredJoined || attemptId !== joinAttemptSeq;

  if (!mediaMod || !getSfuAudioHelpersHooks()) {
    mediaMod = await loadLazyChunk("SFU_AUDIO_HELPERS", () => import("@features/crew-comms/sfu-audio-helpers"));
    if (isStale()) return false;
  }
  const media = mediaMod;
  const audioHelpers = getSfuAudioHelpersHooks()!;

  stopLocalMicrophoneTracksOnly();
  if (!isHandoff) {
    await media.teardownVoiceAudioContext();
    if (isStale()) return false;
  }

  const micStream = await media.captureRampMicrophone();
  if (isStale()) {
    micStream.getTracks().forEach((t) => t.stop());
    return false;
  }
  const track = micStream.getAudioTracks()[0];
  if (!track) {
    micStream.getTracks().forEach((t) => t.stop());
    throw new Error("NO_AUDIO_TRACK");
  }

  track.enabled = !dictationActive && hotMic;
  talking = hotMic;
  localStream = micStream;
  localTrack = track;
  bindMicTrackLifecycle(track);

  const roomBinding: VoiceRoomBindingContext = {
    ...(activeVoiceRoomId ? { roomId: activeVoiceRoomId } : {}),
    ...(activeVoiceStation ? { stationIcao: activeVoiceStation } : {})
  };
  const [iceServers, sessRes] = await Promise.all([
    media.fetchTurnIceServers(roomBinding),
    apiFetchJson<SfuTracksResponse>("/api/voice/sfu/session", {
      method: "POST",
      auth: "crew",
      diagnosticScope: "VOICE_SFU"
    })
  ]);

  if (isStale()) {
    if (sessRes.sessionId) {
      audioHelpers.closeUpstreamSfuSessionBestEffort(sessRes.sessionId, sessRes.sessionProof ?? "", "0");
    }
    stopLocalMicrophoneTracksOnly();
    return false;
  }
  if (!sessRes.sessionId) {
    throw new ApiError("MISSING SFU SESSION", "MISSING_SESSION_ID", 502);
  }

  const nextSessionId = sessRes.sessionId;
  const nextSessionProof = sessRes.sessionProof ?? "";
  const nextTrackName = `mic_${Math.random().toString(36).slice(2, 10)}`;

  if (pc) {
    audioHelpers.detachAndClosePeerConnection(pc);
    pc = null;
  }

  const peerConn = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
  pc = peerConn;
  sfuSessionId = nextSessionId;
  sfuSessionProof = nextSessionProof;
  audioTrackName = nextTrackName;

  peerConn.ontrack = (ev: RTCTrackEvent): void => {
    if (pc !== peerConn) return;
    clearStalePttDuckingIfIdle();
    audioHelpers.attachIncomingRemoteTrack(
      ev.transceiver.mid ?? "",
      ev.streams[0] ?? new MediaStream([ev.track]),
      ev.track,
      getMuteContext()
    );
  };

  const evaluateTransportHealth = (): void => {
    if (!desiredJoined || pc !== peerConn) return;
    const iceState = peerConn.iceConnectionState;
    const connState = (peerConn as { connectionState?: string }).connectionState;
    if ((iceState === "connected" || iceState === "completed") && connState !== "failed") {
      if (iceRecoveryTimer) {
        clearTimeout(iceRecoveryTimer);
        iceRecoveryTimer = null;
      }
      return;
    }
    if (connState === "failed" || iceState === "failed") {
      if (iceRecoveryTimer) {
        clearTimeout(iceRecoveryTimer);
        iceRecoveryTimer = null;
      }
      void triggerVoiceHandoffRebuild();
      return;
    }
    if (iceState === "disconnected" && !iceRecoveryTimer) {
      iceRecoveryTimer = setTimeout(() => {
        iceRecoveryTimer = null;
        if (!desiredJoined || pc !== peerConn) return;
        const latestIce = peerConn.iceConnectionState;
        const latestConn = (peerConn as { connectionState?: string }).connectionState;
        if (latestIce === "disconnected" || latestIce === "failed" || latestConn === "failed") {
          void triggerVoiceHandoffRebuild();
        }
      }, ICE_DISCONNECT_SUSTAINED_MS);
    }
  };

  peerConn.oniceconnectionstatechange = evaluateTransportHealth;
  if ("onconnectionstatechange" in peerConn) {
    peerConn.onconnectionstatechange = evaluateTransportHealth;
  }

  const sender = await media.publishLocalMicTrackToSfu(peerConn, track, micStream, nextSessionId, nextSessionProof, nextTrackName);
  if (isStale() || pc !== peerConn) {
    audioHelpers.detachAndClosePeerConnection(peerConn);
    audioHelpers.closeUpstreamSfuSessionBestEffort(nextSessionId, nextSessionProof, "0");
    if (pc === peerConn) teardownTransportOnly();
    return false;
  }
  localSender = sender;

  await media.acquireWakeAndKeepAlive(activeRoomTitle);
  if (isStale() || pc !== peerConn) {
    audioHelpers.detachAndClosePeerConnection(peerConn);
    audioHelpers.closeUpstreamSfuSessionBestEffort(nextSessionId, nextSessionProof, "0");
    if (pc === peerConn) teardownTransportOnly();
    return false;
  }

  joined = true;
  joining = false;
  reconnecting = false;
  notifyVoiceListeners();
  if (latestSyncedPeers.length > 0 && latestSelfClientId) {
    syncRemoteVoicePeers(latestSyncedPeers, latestSelfClientId);
  }
  return true;
}

function waitHandoffDelay(ms: number, guardSeq: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (handoffBackoffTimer) clearTimeout(handoffBackoffTimer);
    handoffBackoffTimer = setTimeout(() => {
      handoffBackoffTimer = null;
      resolve(desiredJoined && guardSeq === joinAttemptSeq);
    }, ms);
  });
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
  getSfuAudioHelpersHooks()?.closeUpstreamSfuSessionBestEffort(prevSession, prevProof, prevMid);

  try {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;

    for (let attempt = 0; attempt < MAX_VOICE_HANDOFF_ATTEMPTS; attempt++) {
      if (!desiredJoined) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const delay = VOICE_HANDOFF_BACKOFF_MS[attempt] ?? 1_500;
      const stillActive = await waitHandoffDelay(delay, joinAttemptSeq);
      if (!stillActive) return;

      try {
        const ok = await executeSingleVoiceJoinAttempt(true);
        if (ok) return;
      } catch (err: unknown) {
        teardownTransportOnly();
        recordDiagnosticError("VOICE_SFU", "HANDOFF_RETRY_FAILED");
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) break;
      }
    }

    if (desiredJoined && (typeof navigator === "undefined" || navigator.onLine !== false)) {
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
    desiredJoined = false;
    joined = false;
    joining = false;
    reconnecting = false;
    talking = false;
    hotMic = false;
    notifyVoiceListeners();
    showToast(mediaMod ? mediaMod.formatVoiceJoinFailure(err) : "VOICE CHANNEL UNAVAILABLE", "error");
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
  desiredJoined = false;
  joined = false;
  joining = false;
  reconnecting = false;
  handoffInFlight = false;
  talking = false;
  hotMic = false;
  micPausedByOs = false;
  needsGestureMicRecovery = false;
  micBackgroundedWhileJoined = false;

  teardownTransportOnly();
  await mediaMod?.teardownVoiceAudioContext();
  await mediaMod?.releaseWakeAndKeepAlive();
  mediaMod?.setAudioSessionMode("auto");
  notifyVoiceListeners();

  getSfuAudioHelpersHooks()?.closeUpstreamSfuSessionBestEffort(prevSession, prevProof, prevMid);
  if (!silent) showToast("LEFT VOICE CHANNEL", "info");
}

export function setPttTransmit(active: boolean): void {
  if (!joined || hotMic) return;
  talking = active;
  if (localTrack) localTrack.enabled = active && !dictationActive;
  setPttSpeakerDuck(active);
  if (active && (micBackgroundedWhileJoined || micPausedByOs || needsGestureMicRecovery || localTrack?.readyState !== "live")) {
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
    if (micBackgroundedWhileJoined || micPausedByOs || needsGestureMicRecovery || !localTrack || localTrack.readyState !== "live") {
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
  const res = getSfuAudioHelpersHooks()?.toggleRemotePeerMuteChip(peerKey, getMuteContext()) ?? false;
  notifyVoiceListeners();
  return res;
}

export function isPeerLocallyMuted(peerKey: string): boolean {
  return getSfuAudioHelpersHooks()?.isRemotePeerMuted(peerKey) ?? false;
}

export function resetSfuVoiceStateForTests(): void {
  joinAttemptSeq += 1;
  if (handoffBackoffTimer) { clearTimeout(handoffBackoffTimer); handoffBackoffTimer = null; }
  desiredJoined = joined = joining = reconnecting = handoffInFlight = talking = hotMic = false;
  speakerMuted = pttSpeakerDucked = recoveringMic = micPausedByOs = false;
  needsGestureMicRecovery = micBackgroundedWhileJoined = dictationActive = false;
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
  if (!active && joined && (micPausedByOs || !localTrack || localTrack.readyState !== "live")) {
    void recoverMicIfNeeded(false);
  }
});

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (talking && !hotMic) setPttTransmit(false);
      if (desiredJoined) micBackgroundedWhileJoined = true;
      return;
    }
    if (document.visibilityState === "visible" && desiredJoined) {
      void mediaMod?.acquireWakeAndKeepAlive(activeRoomTitle);
      if (joined) void recoverMicIfNeeded(micBackgroundedWhileJoined);
      else if (reconnecting && (typeof navigator === "undefined" || navigator.onLine !== false)) {
        void triggerVoiceHandoffRebuild();
      }
    }
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("blur", () => { if (talking && !hotMic) setPttTransmit(false); });
  window.addEventListener("pagehide", () => { if (desiredJoined) micBackgroundedWhileJoined = true; });
  window.addEventListener("offline", () => {
    if (!desiredJoined && !joined) return;
    joinAttemptSeq += 1;
    if (handoffBackoffTimer) {
      clearTimeout(handoffBackoffTimer);
      handoffBackoffTimer = null;
    }
    handoffInFlight = false;
    desiredJoined = true;
    joined = false;
    joining = false;
    reconnecting = true;
    teardownTransportOnly();
    notifyVoiceListeners();
  });
  window.addEventListener("online", () => {
    if (desiredJoined && !joined && !joining) void triggerVoiceHandoffRebuild();
  });
}
