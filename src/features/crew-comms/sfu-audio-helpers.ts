import { APP_NAME } from "@shared/config/constants";
import { apiFetchJson } from "@shared/lib/http";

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

export interface SfuTrackDescriptor {
  readonly location: "local" | "remote";
  readonly mid?: string;
  readonly sessionId?: string;
  readonly trackName: string;
}

export interface SfuTracksResponse {
  readonly sessionId?: string;
  readonly sessionDescription?: {
    readonly type: RTCSdpType;
    readonly sdp: string;
  };
  readonly tracks?: readonly {
    readonly mid?: string;
    readonly trackName?: string;
    readonly errorCode?: string;
  }[];
}

export interface SubscribedPeerAudio {
  readonly clientId: string;
  readonly mid: string;
  audioEl: HTMLAudioElement | null;
}

interface TurnResponse {
  readonly iceServers?: RTCIceServer | readonly RTCIceServer[];
}

interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
}

interface NavigatorMediaExtensions {
  readonly audioSession?: { type: string };
  readonly wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> };
}

interface RampAudioConstraints extends MediaTrackConstraints {
  readonly voiceIsolation?: boolean;
}

export const PTT_SPEAKER_TAIL_MS = 250;
const PLAYBACK_HEADROOM_VOL = 0.85;
const FALLBACK_ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];

let wakeLockSentinel: WakeLockSentinelLike | null = null;
let keepAliveAudio: HTMLAudioElement | null = null;
let keepAliveBlobUrl = "";

export function isWakeLockHeld(): boolean {
  return Boolean(wakeLockSentinel && !wakeLockSentinel.released);
}

export function hardenOpusSdp(sdp: string): string {
  if (!sdp) return sdp;
  const match = sdp.match(/a=rtpmap:(\d+)\s+opus\/48000(?:\/2)?/i);
  const pt = match?.[1];
  if (!pt) return sdp;

  const fmtpRegex = new RegExp(`(a=fmtp:${pt}\\s+[^\\r\\n]+)`, "i");
  if (fmtpRegex.test(sdp)) {
    return sdp.replace(fmtpRegex, (line) => {
      let next = line;
      if (!/minptime=/i.test(next)) next += ";minptime=10";
      if (!/useinbandfec=/i.test(next)) next += ";useinbandfec=1";
      else next = next.replace(/useinbandfec=\d+/i, "useinbandfec=1");
      if (!/usedtx=/i.test(next)) next += ";usedtx=1";
      else next = next.replace(/usedtx=\d+/i, "usedtx=1");
      return next;
    });
  }
  const rtpmapRegex = new RegExp(`(a=rtpmap:${pt}\\s+[^\\r\\n]+\\r?\\n)`, "i");
  return sdp.replace(rtpmapRegex, `$1a=fmtp:${pt} minptime=10;useinbandfec=1;usedtx=1\r\n`);
}

export async function setHardenedLocalOfferOrAnswer(
  peerConn: RTCPeerConnection,
  desc: RTCSessionDescriptionInit
): Promise<void> {
  const hardenedSdp = hardenOpusSdp(desc.sdp ?? "");
  if (hardenedSdp && hardenedSdp !== desc.sdp && desc.type) {
    try {
      await peerConn.setLocalDescription({ type: desc.type, sdp: hardenedSdp });
      return;
    } catch {
      // Fallback to unmodified SDP
    }
  }
  await peerConn.setLocalDescription(desc);
}

export function setAudioSessionMode(mode: "auto" | "play-and-record"): void {
  if (typeof navigator === "undefined") return;
  const nav = navigator as unknown as NavigatorMediaExtensions;
  if (nav.audioSession) {
    try {
      nav.audioSession.type = mode;
    } catch {
      // Unsupported audioSession state
    }
  }
}

function buildSilentWavBlobUrl(): string {
  const sampleRate = 8000;
  const numSamples = 800;
  const byteLength = 44 + numSamples * 2;
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);
  const writeAscii = (offset: number, str: string): void => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, byteLength - 8, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, numSamples * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

export async function acquireWakeAndKeepAlive(roomTitle: string): Promise<void> {
  if (typeof navigator !== "undefined") {
    const nav = navigator as unknown as NavigatorMediaExtensions;
    if (nav.wakeLock && (!wakeLockSentinel || wakeLockSentinel.released)) {
      try {
        wakeLockSentinel = await nav.wakeLock.request("screen");
      } catch {
        wakeLockSentinel = null;
      }
    }
    if ("mediaSession" in navigator && navigator.mediaSession) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: roomTitle || "CREW VOICE",
          artist: APP_NAME
        });
      } catch {
        // Ignore MediaMetadata absence
      }
    }
  }
  if (typeof document !== "undefined" && !keepAliveAudio) {
    keepAliveBlobUrl = buildSilentWavBlobUrl();
    const audio = document.createElement("audio");
    audio.src = keepAliveBlobUrl;
    audio.loop = true;
    audio.volume = 0.01;
    audio.setAttribute("playsinline", "true");
    keepAliveAudio = audio;
    void audio.play().catch(() => {});
  }
}

export async function releaseWakeAndKeepAlive(): Promise<void> {
  if (wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch {
      // Ignore already-released sentinel
    }
    wakeLockSentinel = null;
  }
  if (keepAliveAudio) {
    keepAliveAudio.pause();
    keepAliveAudio.src = "";
    keepAliveAudio = null;
  }
  if (keepAliveBlobUrl) {
    URL.revokeObjectURL(keepAliveBlobUrl);
    keepAliveBlobUrl = "";
  }
}

export async function captureRampMicrophone(): Promise<MediaStream> {
  setAudioSessionMode("auto");
  setAudioSessionMode("play-and-record");
  const primaryAudio: RampAudioConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: false,
    channelCount: 1,
    voiceIsolation: true
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: primaryAudio, video: false });
  } catch (err: unknown) {
    if (err instanceof DOMException && (err.name === "OverconstrainedError" || err.name === "TypeError")) {
      return navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
        video: false
      });
    }
    throw err;
  }
}

export async function fetchTurnIceServers(): Promise<RTCIceServer[]> {
  try {
    const res = await apiFetchJson<TurnResponse>("/api/voice/turn", {
      method: "POST",
      auth: "crew",
      diagnosticScope: "VOICE_TURN"
    });
    if (Array.isArray(res.iceServers) && res.iceServers.length > 0) return [...res.iceServers];
    if (res.iceServers && typeof res.iceServers === "object") return [res.iceServers as RTCIceServer];
  } catch {
    // Fallback to public Cloudflare STUN
  }
  return FALLBACK_ICE_SERVERS;
}

export function mountRemoteTrackAudio(
  stream: MediaStream,
  muted: boolean,
  track: MediaStreamTrack
): HTMLAudioElement | null {
  if (typeof document === "undefined") return null;
  let sink = document.getElementById("comms-audio-sink");
  if (!sink) {
    sink = document.createElement("div");
    sink.id = "comms-audio-sink";
    sink.className = "hidden";
    document.body.appendChild(sink);
  }
  const audio = document.createElement("audio");
  audio.autoplay = true;
  audio.setAttribute("playsinline", "true");
  audio.volume = PLAYBACK_HEADROOM_VOL;
  audio.srcObject = stream;
  audio.muted = muted;
  sink.appendChild(audio);
  void audio.play().catch(() => {});
  track.onended = (): void => {
    audio.srcObject = null;
    audio.remove();
  };
  return audio;
}
