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

export interface RemoteVoicePeer {
  readonly clientId: string;
  readonly name: string;
  readonly voiceJoined: boolean;
  readonly talking: boolean;
  readonly sfuSessionId: string;
  readonly audioTrackName: string;
}

interface SubscribedPeerAudio {
  readonly clientId: string;
  readonly mid: string;
  audioEl: HTMLAudioElement | null;
  track: MediaStreamTrack | null;
}

interface PendingRemoteTrack {
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
}

const subscribedTracks = new Map<string, SubscribedPeerAudio>();
const pendingTracksByMid = new Map<string, PendingRemoteTrack>();
const mutedPeers = new Set<string>();
const dictationPausedPeerEls = new Set<HTMLAudioElement>();
let dictationPauseActive = false;

export interface RemoteMuteContext {
  readonly speakerMuted: boolean;
  readonly activePttDuck: boolean;
}

function shouldMuteClient(clientId: string, ctx: RemoteMuteContext): boolean {
  return ctx.speakerMuted || ctx.activePttDuck || mutedPeers.has(clientId);
}

export function applyRemotePeerMuteStates(ctx: RemoteMuteContext): void {
  const activeEls = new Set<HTMLAudioElement>();
  for (const entry of subscribedTracks.values()) {
    if (entry.audioEl) {
      entry.audioEl.volume = REMOTE_PLAYBACK_VOLUME;
      entry.audioEl.muted = shouldMuteClient(entry.clientId, ctx);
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

  const shouldMute = shouldMuteClient(target.clientId, ctx);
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
  clientId: string,
  ctx: RemoteMuteContext
): boolean {
  if (!clientId) return false;
  if (mutedPeers.has(clientId)) mutedPeers.delete(clientId);
  else mutedPeers.add(clientId);
  applyRemotePeerMuteStates(ctx);
  return mutedPeers.has(clientId);
}

export function isRemotePeerMuted(clientId: string): boolean {
  return mutedPeers.has(clientId);
}

export function pruneDroppedPeerMutes(peers: readonly RemoteVoicePeer[]): void {
  const inRoomClientIds = new Set(peers.map((p) => p.clientId));
  for (const mutedId of Array.from(mutedPeers)) {
    if (!inRoomClientIds.has(mutedId)) {
      mutedPeers.delete(mutedId);
    }
  }
}

export async function reconcileRemotePeerSubscriptions(params: {
  readonly pc: RTCPeerConnection;
  readonly currentSessionId: string;
  readonly peers: readonly RemoteVoicePeer[];
  readonly selfClientId: string;
  readonly getMuteContext: () => RemoteMuteContext;
}): Promise<void> {
  const { pc, currentSessionId, peers, selfClientId, getMuteContext } = params;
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
    void apiFetchJson("/api/voice/sfu/tracks/close", {
      method: "PUT",
      auth: "crew",
      body: { sessionId: currentSessionId, tracks: closedMids, force: true },
      diagnosticScope: "VOICE_SFU"
    }).catch(() => {});
  }

  applyRemotePeerMuteStates(getMuteContext());

  const toPull = remoteActive.filter(
    (p) => !subscribedTracks.has(`${p.sfuSessionId}:${p.audioTrackName}`)
  );
  if (toPull.length === 0) return;

  await pullRemoteTracksAndRenegotiate(pc, currentSessionId, toPull, (peer, mid) => {
    const entry: SubscribedPeerAudio = {
      clientId: peer.clientId,
      mid,
      audioEl: null,
      track: null
    };
    subscribedTracks.set(`${peer.sfuSessionId}:${peer.audioTrackName}`, entry);

    const pending = mid ? pendingTracksByMid.get(mid) : undefined;
    if (pending) {
      pendingTracksByMid.delete(mid);
      mountSubscribedPeerElement(entry, pending.stream, pending.track, getMuteContext());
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
