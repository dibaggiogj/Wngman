import {
  acquireWakeAndKeepAlive,
  captureRampMicrophone,
  fetchTurnIceServers,
  hardenOpusSdp,
  isWakeLockHeld,
  mountRemoteTrackAudio,
  PTT_SPEAKER_TAIL_MS,
  releaseWakeAndKeepAlive,
  setAudioSessionMode,
  setHardenedLocalOfferOrAnswer,
  type RemoteVoicePeer,
  type SfuTrackDescriptor,
  type SfuTracksResponse,
  type SubscribedPeerAudio,
  type VoiceSnapshot
} from "@features/crew-comms/sfu-audio-helpers";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { showToast } from "@shared/ui/toast-modal";

export { hardenOpusSdp, type RemoteVoicePeer, type VoiceSnapshot };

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
  const isEffectivelyTalking = joined && talking && !micPausedByOs && !needsGestureMicRecovery;
  return {
    desiredJoined,
    joined,
    joining,
    reconnecting,
    talking: isEffectivelyTalking,
    hotMic,
    speakerMuted,
    micPausedByOs,
    needsGestureMicRecovery,
    wakeLockActive: isWakeLockHeld(),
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

function enqueueSfuTask(task: () => Promise<void>): Promise<void> {
  sfuQueue = sfuQueue.then(task).catch(() => recordDiagnosticError("VOICE_SFU", "QUEUE_OP_FAILED"));
  return sfuQueue;
}

function applyAudioMuteStates(): void {
  const globalMuted = speakerMuted || pttSpeakerDucked;
  for (const entry of subscribedTracks.values()) {
    if (entry.audioEl) entry.audioEl.muted = globalMuted || mutedPeers.has(entry.clientId);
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
  if (localTrack && localTrack.readyState === "live" && !micPausedByOs && !needsGestureMicRecovery) {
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
    if (localStream) localStream.getTracks().forEach((t) => t.stop());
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
  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }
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
    const [micStream, iceServers] = await Promise.all([captureRampMicrophone(), fetchTurnIceServers()]);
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

    const peerConn = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
    pc = peerConn;

    peerConn.ontrack = (ev: RTCTrackEvent): void => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      const mid = ev.transceiver.mid ?? "";
      let matched: SubscribedPeerAudio | undefined;
      for (const item of subscribedTracks.values()) {
        if (mid && item.mid === mid) {
          matched = item;
          break;
        }
      }
      const peerMuted = matched ? mutedPeers.has(matched.clientId) : false;
      const audio = mountRemoteTrackAudio(stream, speakerMuted || pttSpeakerDucked || peerMuted, ev.track);
      if (matched && audio) {
        if (matched.audioEl) {
          matched.audioEl.srcObject = null;
          matched.audioEl.remove();
        }
        matched.audioEl = audio;
      }
    };

    peerConn.oniceconnectionstatechange = (): void => {
      if (!desiredJoined || pc !== peerConn) return;
      const state = peerConn.iceConnectionState;
      if (state === "failed" || state === "disconnected") {
        if (iceRecoveryTimer) clearTimeout(iceRecoveryTimer);
        iceRecoveryTimer = setTimeout(() => {
          if (desiredJoined && pc === peerConn && state === "failed") {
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

    const transceiver = peerConn.addTransceiver(track, { direction: "sendonly", streams: [micStream] });
    localSender = transceiver.sender;

    const offer = await peerConn.createOffer();
    await setHardenedLocalOfferOrAnswer(peerConn, offer);
    const sessRes = await apiFetchJson<SfuTracksResponse>("/api/voice/sfu/session", {
      method: "POST",
      auth: "crew",
      body: { sessionDescription: { type: "offer", sdp: peerConn.localDescription?.sdp ?? offer.sdp ?? "" } },
      diagnosticScope: "VOICE_SFU"
    });
    if (!sessRes.sessionId) throw new Error("MISSING_SFU_SESSION_ID");
    sfuSessionId = sessRes.sessionId;
    if (sessRes.sessionDescription?.sdp) await peerConn.setRemoteDescription(sessRes.sessionDescription);

    audioTrackName = `mic_${Math.random().toString(36).slice(2, 10)}`;
    const pushOffer = await peerConn.createOffer();
    await setHardenedLocalOfferOrAnswer(peerConn, pushOffer);
    const trackRes = await apiFetchJson<SfuTracksResponse>("/api/voice/sfu/tracks/new", {
      method: "POST",
      auth: "crew",
      body: {
        sessionId: sfuSessionId,
        sessionDescription: { type: "offer", sdp: peerConn.localDescription?.sdp ?? pushOffer.sdp ?? "" },
        tracks: [{ location: "local", mid: transceiver.mid ?? "0", trackName: audioTrackName } satisfies SfuTrackDescriptor]
      },
      diagnosticScope: "VOICE_SFU"
    });
    if (trackRes.sessionDescription?.sdp) await peerConn.setRemoteDescription(trackRes.sessionDescription);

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
    const isPerm =
      err instanceof DOMException &&
      (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
    const isUnconfigured =
      err instanceof ApiError && err.code === "SFU_UNCONFIGURED";
    showToast(
      isPerm
        ? "MICROPHONE BLOCKED — CHECK PROFILE PERMISSIONS GUIDE"
        : isUnconfigured
          ? "VOICE SFU KEYS NOT SET ON WORKER"
          : "VOICE CHANNEL UNAVAILABLE",
      "error"
    );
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

export function syncRemoteVoicePeers(peers: readonly RemoteVoicePeer[], selfClientId: string): void {
  if (!joined || !pc || !sfuSessionId) return;
  void enqueueSfuTask(async () => {
    if (!joined || !pc || !sfuSessionId) return;
    const remoteActive = peers.filter(
      (p) => p.clientId !== selfClientId && p.voiceJoined && Boolean(p.sfuSessionId) && Boolean(p.audioTrackName)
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
    const toPull = remoteActive.filter((p) => !subscribedTracks.has(`${p.sfuSessionId}:${p.audioTrackName}`));
    if (toPull.length === 0) return;

    const pullRes = await apiFetchJson<SfuTracksResponse>("/api/voice/sfu/tracks/new", {
      method: "POST",
      auth: "crew",
      body: {
        sessionId: sfuSessionId,
        tracks: toPull.map((p): SfuTrackDescriptor => ({
          location: "remote",
          sessionId: p.sfuSessionId,
          trackName: p.audioTrackName
        }))
      },
      diagnosticScope: "VOICE_SFU"
    });
    const returnedTracks = pullRes.tracks ?? [];
    toPull.forEach((peer, idx) => {
      subscribedTracks.set(`${peer.sfuSessionId}:${peer.audioTrackName}`, {
        clientId: peer.clientId,
        mid: String(returnedTracks[idx]?.mid ?? ""),
        audioEl: null
      });
    });

    if (pullRes.sessionDescription?.sdp && pc) {
      await pc.setRemoteDescription(pullRes.sessionDescription);
      const answer = await pc.createAnswer();
      await setHardenedLocalOfferOrAnswer(pc, answer);
      await apiFetchJson("/api/voice/sfu/renegotiate", {
        method: "PUT",
        auth: "crew",
        body: {
          sessionId: sfuSessionId,
          sessionDescription: { type: "answer", sdp: pc.localDescription?.sdp ?? answer.sdp ?? "" }
        },
        diagnosticScope: "VOICE_SFU"
      });
    }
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
