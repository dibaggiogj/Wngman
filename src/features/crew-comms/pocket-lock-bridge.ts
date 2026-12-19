export interface PocketLockRoomContext {
  readonly roomId?: string;
  readonly roomTitle: string;
  readonly roomConnected: boolean;
  readonly roomConnecting?: boolean;
  readonly activeTalkers: readonly string[];
}

export interface RemoteVoicePeer {
  readonly clientId: string;
  readonly deviceId?: string;
  readonly memberId?: string;
  readonly name: string;
  readonly voiceJoined: boolean;
  readonly talking: boolean;
  readonly sfuSessionId: string;
  readonly audioTrackName: string;
}

export interface RemoteMuteContext {
  readonly speakerMuted: boolean;
  readonly activePttDuck: boolean;
}

export interface SfuAudioHelpersHooks {
  readonly applyRemotePeerMuteStates: (ctx: RemoteMuteContext) => void;
  readonly attachIncomingRemoteTrack: (
    mid: string,
    stream: MediaStream,
    track: MediaStreamTrack,
    ctx: RemoteMuteContext
  ) => void;
  readonly clearRetainedPeerMutes: () => void;
  readonly closeUpstreamSfuSessionBestEffort: (
    sessionId: string,
    sessionProof: string,
    mid: string
  ) => void;
  readonly detachAndClosePeerConnection: (pc: RTCPeerConnection | null) => void;
  readonly handleDictationAudioCoordination: (params: {
    readonly active: boolean;
    readonly voiceJoined: boolean;
    readonly muteContext: RemoteMuteContext;
  }) => void;
  readonly isRemotePeerMuted: (peerKey: string) => boolean;
  readonly reconcileRemotePeerSubscriptions: (params: {
    readonly pc: RTCPeerConnection;
    readonly currentSessionId: string;
    readonly sessionProof: string;
    readonly roomId?: string;
    readonly stationIcao?: string;
    readonly peers: readonly RemoteVoicePeer[];
    readonly selfClientId: string;
    readonly getMuteContext: () => RemoteMuteContext;
  }) => Promise<void>;
  readonly resetRemotePeerAudioStateForTests: () => void;
  readonly teardownAllRemotePeerAudio: () => void;
  readonly toggleRemotePeerMuteChip: (peerKey: string, ctx: RemoteMuteContext) => boolean;
}

interface PocketLockHooks {
  readonly isActive: () => boolean;
  readonly refresh: () => void;
  readonly exit: (silent?: boolean) => void;
}

let pocketHooks: PocketLockHooks | null = null;
let sfuAudioHooks: SfuAudioHelpersHooks | null = null;

export function registerPocketLockHooks(next: PocketLockHooks): void {
  pocketHooks = next;
}

export function registerSfuAudioHelpersHooks(next: SfuAudioHelpersHooks): void {
  sfuAudioHooks = next;
}

export function getSfuAudioHelpersHooks(): SfuAudioHelpersHooks | null {
  return sfuAudioHooks;
}

export function resolvePeerMuteKey(peer: {
  readonly memberId?: string;
  readonly deviceId?: string;
  readonly clientId: string;
}): string {
  return (peer.memberId || peer.deviceId || peer.clientId).trim();
}

export function isPocketLockActive(): boolean {
  return pocketHooks?.isActive() ?? false;
}

export function refreshPocketLockUi(): void {
  pocketHooks?.refresh();
}

export function exitPocketLock(silent = false): void {
  pocketHooks?.exit(silent);
}
