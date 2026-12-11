import {
  registerSfuAudioHelpersHooks,
  resolvePeerMuteKey,
  type RemoteMuteContext,
  type RemoteVoicePeer
} from "@features/crew-comms/pocket-lock-bridge";
import {
  mountRemoteStreamAudioElement,
  pauseKeepAliveForDictation,
  pullRemoteTracksAndRenegotiate,
  REMOTE_PLAYBACK_VOLUME,
  resumeKeepAliveAfterDictation,
  setAudioSessionMode,
  sweepOrphanRemoteAudioElements,
  teardownRemoteAudioElement
} from "@features/crew-comms/sfu-media";
import { apiFetchJson } from "@shared/lib/http";

export { resolvePeerMuteKey, type RemoteMuteContext, type RemoteVoicePeer };
export {
  acquireWakeAndKeepAlive, captureRampMicrophone, fetchTurnIceServers,
  formatVoiceJoinFailure, isWakeLockActive, publishLocalMicTrackToSfu,
  releaseWakeAndKeepAlive, resumeVoiceAudioContextOnGesture,
  setAudioSessionMode, teardownVoiceAudioContext,
  type SfuTracksResponse, type VoiceRoomBindingContext
} from "@features/crew-comms/sfu-media";

interface SubscribedPeerAudio {
  readonly clientId: string;
  readonly muteKey: string;
  readonly mid: string;
  audioEl: HTMLAudioElement | null;
  track: MediaStreamTrack | null;
}

interface PendingRemoteTrack {
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
}

const MAX_MUTED_PEERS_RETAINED = 64;

const subscribedTracks = new Map<string, SubscribedPeerAudio>();
const pendingTracksByMid = new Map<string, PendingRemoteTrack>();
const mutedPeers = new Set<string>();
const dictationPausedPeerEls = new Set<HTMLAudioElement>();
let dictationPauseActive = false;

function shouldMuteEntry(
  entry: { readonly muteKey: string; readonly clientId: string },
  ctx: RemoteMuteContext
): boolean {
  return (
    ctx.speakerMuted ||
    ctx.activePttDuck ||
    mutedPeers.has(entry.muteKey) ||
    mutedPeers.has(entry.clientId)
  );
}

export function applyRemotePeerMuteStates(ctx: RemoteMuteContext): void {
  const activeEls = new Set<HTMLAudioElement>();
  for (const entry of subscribedTracks.values()) {
    if (entry.audioEl) {
      entry.audioEl.volume = REMOTE_PLAYBACK_VOLUME;
      entry.audioEl.muted = shouldMuteEntry(entry, ctx);
      activeEls.add(entry.audioEl);
    }
  }
  sweepOrphanRemoteAudioElements(activeEls);
}

function mountSubscribedPeerElement(
  target: SubscribedPeerAudio,
  stream: MediaStream,
  track: MediaStreamTrack,
  ctx: RemoteMuteContext
): void {
  if (target.audioEl || target.track) {
    teardownRemoteAudioElement(target.audioEl, target.track);
    target.audioEl = null;
    target.track = null;
  }

  const shouldMute = shouldMuteEntry(target, ctx);
  const audio = mountRemoteStreamAudioElement(stream, track, shouldMute);
  if (audio) {
    audio.volume = REMOTE_PLAYBACK_VOLUME;
    audio.muted = shouldMute;
    if (dictationPauseActive && !audio.paused) {
      audio.pause();
      if (!shouldMute) {
        dictationPausedPeerEls.add(audio);
      }
    }
  }
  target.audioEl = audio;
  target.track = track;
}

export function attachIncomingRemoteTrack(
  mid: string,
  stream: MediaStream,
  track: MediaStreamTrack,
  ctx: RemoteMuteContext
): void {
  if (!mid) {
    teardownRemoteAudioElement(null, track);
    return;
  }

  let matched: SubscribedPeerAudio | undefined;
  for (const item of subscribedTracks.values()) {
    if (item.mid === mid) {
      matched = item;
      break;
    }
  }

  if (!matched) {
    const prevPending = pendingTracksByMid.get(mid);
    if (prevPending && prevPending.track !== track) {
      teardownRemoteAudioElement(null, prevPending.track);
    }
    pendingTracksByMid.set(mid, { stream, track });
    return;
  }

  pendingTracksByMid.delete(mid);
  mountSubscribedPeerElement(matched, stream, track, ctx);
  applyRemotePeerMuteStates(ctx);
}

export function teardownAllRemotePeerAudio(): void {
  for (const pending of pendingTracksByMid.values()) {
    teardownRemoteAudioElement(null, pending.track);
  }
  pendingTracksByMid.clear();

  for (const entry of subscribedTracks.values()) {
    teardownRemoteAudioElement(entry.audioEl, entry.track);
  }
  subscribedTracks.clear();
  dictationPausedPeerEls.clear();
  sweepOrphanRemoteAudioElements(new Set());
}

export function toggleRemotePeerMuteChip(
  peerKey: string,
  ctx: RemoteMuteContext
): boolean {
  const cleanKey = peerKey.trim();
  if (!cleanKey) return false;
  if (mutedPeers.has(cleanKey)) {
    mutedPeers.delete(cleanKey);
  } else {
    if (mutedPeers.size >= MAX_MUTED_PEERS_RETAINED) {
      const oldest = mutedPeers.values().next().value;
      if (oldest) mutedPeers.delete(oldest);
    }
    mutedPeers.add(cleanKey);
  }
  applyRemotePeerMuteStates(ctx);
  return mutedPeers.has(cleanKey);
}

export function isRemotePeerMuted(peerKey: string): boolean {
  return mutedPeers.has(peerKey.trim());
}

export function clearRetainedPeerMutes(): void {
  mutedPeers.clear();
}

export function closeUpstreamSfuSessionBestEffort(
  prevSession: string,
  prevProof: string,
  prevMid: string
): void {
  if (!prevSession || !prevMid) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  void apiFetchJson("/api/voice/sfu/tracks/close", {
    method: "PUT",
    auth: "crew",
    body: {
      sessionId: prevSession,
      ...(prevProof ? { sessionProof: prevProof } : {}),
      tracks: [{ mid: prevMid }],
      force: true
    },
    diagnosticScope: "VOICE_SFU"
  }).catch(() => {});
}

export function detachAndClosePeerConnection(targetPc: RTCPeerConnection | null): void {
  if (!targetPc) return;
  targetPc.ontrack = null;
  targetPc.oniceconnectionstatechange = null;
  if ("onconnectionstatechange" in targetPc) {
    targetPc.onconnectionstatechange = null;
  }
  try {
    targetPc.close();
  } catch {
    // Ignore close error on ended RTCPeerConnection
  }
}

export async function reconcileRemotePeerSubscriptions(params: {
  readonly pc: RTCPeerConnection;
  readonly currentSessionId: string;
  readonly sessionProof: string;
  readonly roomId?: string;
  readonly stationIcao?: string;
  readonly peers: readonly RemoteVoicePeer[];
  readonly selfClientId: string;
  readonly getMuteContext: () => RemoteMuteContext;
}): Promise<void> {
  const {
    pc,
    currentSessionId,
    sessionProof,
    roomId,
    stationIcao,
    peers,
    selfClientId,
    getMuteContext
  } = params;
  const remoteActive = peers.filter(
    (p) =>
      p.clientId !== selfClientId &&
      p.voiceJoined &&
      p.sfuSessionId &&
      p.audioTrackName
  );
  const activeKeySet = new Set(
    remoteActive.map((p) => `${p.sfuSessionId}:${p.audioTrackName}`)
  );

  const closedMids: { readonly mid: string }[] = [];
  for (const [key, sub] of Array.from(subscribedTracks.entries())) {
    if (!activeKeySet.has(key)) {
      teardownRemoteAudioElement(sub.audioEl, sub.track);
      if (sub.mid) {
        pendingTracksByMid.delete(sub.mid);
        closedMids.push({ mid: sub.mid });
      }
      subscribedTracks.delete(key);
    }
  }

  if (closedMids.length > 0 && currentSessionId) {
    await apiFetchJson("/api/voice/sfu/tracks/close", {
      method: "PUT",
      auth: "crew",
      body: {
        sessionId: currentSessionId,
        ...(sessionProof ? { sessionProof } : {}),
        tracks: closedMids,
        force: true
      },
      diagnosticScope: "VOICE_SFU"
    }).catch(() => {});
  }

  applyRemotePeerMuteStates(getMuteContext());

  const toPull = remoteActive.filter(
    (p) => !subscribedTracks.has(`${p.sfuSessionId}:${p.audioTrackName}`)
  );
  if (toPull.length === 0) return;

  await pullRemoteTracksAndRenegotiate({
    peerConn: pc,
    localSessionId: currentSessionId,
    sessionProof,
    ...(roomId ? { roomId } : {}),
    ...(stationIcao ? { stationIcao } : {}),
    toPull,
    onCommitted: (assigned) => {
      for (const { peer, mid } of assigned) {
        const entry: SubscribedPeerAudio = {
          clientId: peer.clientId,
          muteKey: resolvePeerMuteKey(peer),
          mid,
          audioEl: null,
          track: null
        };
        subscribedTracks.set(`${peer.sfuSessionId}:${peer.audioTrackName}`, entry);

        const pending = mid ? pendingTracksByMid.get(mid) : undefined;
        if (pending) {
          pendingTracksByMid.delete(mid);
          mountSubscribedPeerElement(
            entry,
            pending.stream,
            pending.track,
            getMuteContext()
          );
        }
      }
    }
  });

  applyRemotePeerMuteStates(getMuteContext());
}

export function handleDictationAudioCoordination(params: {
  readonly active: boolean;
  readonly voiceJoined: boolean;
  readonly muteContext: RemoteMuteContext;
}): void {
  const { active, voiceJoined, muteContext } = params;
  if (active) {
    dictationPauseActive = true;
    dictationPausedPeerEls.clear();
    pauseKeepAliveForDictation();

    for (const entry of subscribedTracks.values()) {
      const el = entry.audioEl;
      if (el && !el.paused && !el.ended && !el.muted) {
        dictationPausedPeerEls.add(el);
        el.pause();
      }
    }
    return;
  }

  dictationPauseActive = false;
  applyRemotePeerMuteStates(muteContext);

  if (voiceJoined) {
    setAudioSessionMode("play-and-record");
    resumeKeepAliveAfterDictation(!muteContext.speakerMuted);
  } else {
    resumeKeepAliveAfterDictation(false);
  }

  for (const el of Array.from(dictationPausedPeerEls)) {
    if (el.isConnected && !el.muted && !muteContext.speakerMuted) {
      void el.play().catch(() => {});
    }
  }
  dictationPausedPeerEls.clear();
}

export function resetRemotePeerAudioStateForTests(): void {
  dictationPauseActive = false;
  mutedPeers.clear();
  teardownAllRemotePeerAudio();
}

registerSfuAudioHelpersHooks({
  applyRemotePeerMuteStates,
  attachIncomingRemoteTrack,
  clearRetainedPeerMutes,
  closeUpstreamSfuSessionBestEffort,
  detachAndClosePeerConnection,
  handleDictationAudioCoordination,
  isRemotePeerMuted,
  reconcileRemotePeerSubscriptions,
  resetRemotePeerAudioStateForTests,
  teardownAllRemotePeerAudio,
  toggleRemotePeerMuteChip
});
