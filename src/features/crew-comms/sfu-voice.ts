import {
  acquireWakeAndKeepAlive,
  captureRampMicrophone,
  fetchTurnIceServers,
  formatVoiceJoinFailure,
  hardenOpusSdp,
  isWakeLockActive,
  mountRemoteStreamAudioElement,
  publishLocalMicTrackToSfu,
  pullRemoteTracksAndRenegotiate,
  releaseWakeAndKeepAlive,
  setAudioSessionMode,
  type SfuTracksResponse
} from "@features/crew-comms/sfu-media";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { showToast } from "@shared/ui/toast-modal";

export { hardenOpusSdp };

export interface RemoteVoicePeer {
  readonly clientId: string;
  readonly name: string;
  readonly voiceJoined: boolean;
  readonly talking: boolean;
  readonly sfuSessionId: string;
  readonly audioTrackName: string;
}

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

interface SubscribedPeerAudio {
  readonly clientId: string;
  readonly mid: string;
  audioEl: HTMLAudioElement | null;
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

const subscribedTracks = new Map<string, SubscribedPeerAudio>();
const mutedPeers = new Set<string>();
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

function applyAudioMuteStates(): void {
  const globalMuted = speakerMuted || pttSpeakerDucked;
  for (const entry of subscribedTracks.values()) {
    if (entry.audioEl) {
      entry.audioEl.muted = globalMuted || mutedPeers.has(entry.clientId);
    }
  }
}

function setPttSpeakerDuck(shouldDuck: boolean): void {
  if (pttTailTimer) {
    clearTimeout(pttTailTimer);
    pttTailTimer = null;
  }
  if (shouldDuck) {
    if (!pttSpeakerDucked) {
      pttSpeakerDucked = true;
      applyAudioMuteStates();
    }
    return;
  }
  if (pttSpeakerDucked) {
    pttTailTimer = setTimeout(() => {
      pttTailTimer = null;
      pttSpeakerDucked = false;
      applyAudioMuteStates();
    }, PTT_SPEAKER_TAIL_MS);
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
        if (desiredJoined && !document.hidden) void recoverMicIfNeeded();
      }, 400);
    }
  };
}

export async function recoverMicIfNeeded(): Promise<void> {
  if (!desiredJoined || !pc || !localSender || recoveringMic) return;
  if (localTrack?.readyState === "live" && !micPausedByOs && !needsGestureMicRecovery) {
    return;
  }
  recoveringMic = true;
  try {
    const freshStream = await captureRampMicrophone();
    const freshTrack = freshStream.getAudioTracks()[0];
    if (!freshTrack) {
      freshStream.getTracks().forEach((t) => t.stop());
      return;
    }
    freshTrack.enabled = hotMic || talking;
    await localSender.replaceTrack(freshTrack);
    localStream?.getTracks().forEach((t) => t.stop());
    localStream = freshStream;
    localTrack = freshTrack;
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

function attachRemoteTrackAudio(mid: string, stream: MediaStream, track: MediaStreamTrack): void {
  let matched: SubscribedPeerAudio | undefined;
  for (const item of subscribedTracks.values()) {
    if (mid && item.mid === mid) {
      matched = item;
      break;
    }
  }
  const peerMuted = matched ? mutedPeers.has(matched.clientId) : false;
  const audio = mountRemoteStreamAudioElement(
    stream,
    track,
    speakerMuted || pttSpeakerDucked || peerMuted
  );
  if (matched && audio) {
    if (matched.audioEl) {
      matched.audioEl.srcObject = null;
      matched.audioEl.remove();
    }
    matched.audioEl = audio;
  }
}

function teardownTransportOnly(): void {
  if (iceRecoveryTimer) clearTimeout(iceRecoveryTimer);
  if (pttTailTimer) clearTimeout(pttTailTimer);
  iceRecoveryTimer = null;
  pttTailTimer = null;
  pttSpeakerDucked = false;
  localSender = null;

  if (localTrack) {
    localTrack.onmute = null;
    localTrack.onunmute = null;
    localTrack.onended = null;
    localTrack.stop();
    localTrack = null;
  }
  localStream?.getTracks().forEach((t) => t.stop());
  localStream = null;
  if (pc) {
    pc.ontrack = null;
    pc.oniceconnectionstatechange = null;
    pc.close();
    pc = null;
  }
  for (const entry of subscribedTracks.values()) {
    if (entry.audioEl) {
      entry.audioEl.srcObject = null;
      entry.audioEl.remove();
    }
  }
  subscribedTracks.clear();
  sfuSessionId = "";
  audioTrackName = "";
}

export async function joinVoiceChannel(roomTitle: string): Promise<boolean> {
  if (joined || joining) return joined;
  activeRoomTitle = roomTitle || "CREW COMMS";
  desiredJoined = true;
  joining = true;
  notifyVoiceListeners();

  try {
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

    const peerConn = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
    pc = peerConn;

    peerConn.ontrack = (ev: RTCTrackEvent): void => {
      attachRemoteTrackAudio(
        ev.transceiver.mid ?? "",
        ev.streams[0] ?? new MediaStream([ev.track]),
        ev.track
      );
    };

    peerConn.oniceconnectionstatechange = (): void => {
      if (!desiredJoined || pc !== peerConn) return;
      const state = peerConn.iceConnectionState;
      if (state === "failed" || state === "disconnected") {
        if (iceRecoveryTimer) clearTimeout(iceRecoveryTimer);
        iceRecoveryTimer = setTimeout(() => {
          if (desiredJoined && pc === peerConn && peerConn.iceConnectionState === "failed") {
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

  teardownTransportOnly();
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
  if (active && (micPausedByOs || needsGestureMicRecovery)) void recoverMicIfNeeded();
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
  notifyVoiceListeners();
  return hotMic;
}

export function toggleSpeakerMute(): boolean {
  speakerMuted = !speakerMuted;
  applyAudioMuteStates();
  notifyVoiceListeners();
  return speakerMuted;
}

export function togglePeerLocalMute(clientId: string): boolean {
  if (!clientId) return false;
  if (mutedPeers.has(clientId)) mutedPeers.delete(clientId);
  else mutedPeers.add(clientId);
  applyAudioMuteStates();
  notifyVoiceListeners();
  return mutedPeers.has(clientId);
}

export function isPeerLocallyMuted(clientId: string): boolean {
  return mutedPeers.has(clientId);
}

export function syncRemoteVoicePeers(
  peers: readonly RemoteVoicePeer[],
  selfClientId: string
): void {
  if (!joined || !pc || !sfuSessionId) return;
  sfuQueue = sfuQueue
    .then(async () => {
      if (!joined || !pc || !sfuSessionId) return;
      const remoteActive = peers.filter(
        (p) => p.clientId !== selfClientId && p.voiceJoined && p.sfuSessionId && p.audioTrackName
      );
      const activeKeySet = new Set(remoteActive.map((p) => `${p.sfuSessionId}:${p.audioTrackName}`));
      for (const [key, sub] of Array.from(subscribedTracks.entries())) {
        if (!activeKeySet.has(key)) {
          if (sub.audioEl) {
            sub.audioEl.srcObject = null;
            sub.audioEl.remove();
          }
          subscribedTracks.delete(key);
        }
      }
      const toPull = remoteActive.filter(
        (p) => !subscribedTracks.has(`${p.sfuSessionId}:${p.audioTrackName}`)
      );
      if (toPull.length === 0) return;
      await pullRemoteTracksAndRenegotiate(pc, sfuSessionId, toPull, (peer, mid) => {
        subscribedTracks.set(`${peer.sfuSessionId}:${peer.audioTrackName}`, {
          clientId: peer.clientId,
          mid,
          audioEl: null
        });
      });
    })
    .catch(() => {
      recordDiagnosticError("VOICE_SFU", "QUEUE_OP_FAILED");
    });
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && desiredJoined) {
      void acquireWakeAndKeepAlive(activeRoomTitle);
      void recoverMicIfNeeded();
    }
  });
}
