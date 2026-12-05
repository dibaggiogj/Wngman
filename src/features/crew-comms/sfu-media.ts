import { APP_NAME } from "@shared/config/constants";
import { ApiError, apiFetchJson } from "@shared/lib/http";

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
    readonly errorDescription?: string;
  }[];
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
  readonly wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  };
}

interface RampAudioConstraints extends MediaTrackConstraints {
  readonly voiceIsolation?: boolean;
}

const PLAYBACK_HEADROOM_VOL = 0.85;
const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.cloudflare.com:3478" }
];

let wakeLockSentinel: WakeLockSentinelLike | null = null;
let keepAliveAudio: HTMLAudioElement | null = null;
let keepAliveBlobUrl = "";

export function isWakeLockActive(): boolean {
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
  return sdp.replace(
    rtpmapRegex,
    `$1a=fmtp:${pt} minptime=10;useinbandfec=1;usedtx=1\r\n`
  );
}

export function setAudioSessionMode(mode: "auto" | "play-and-record"): void {
  if (typeof navigator === "undefined") return;
  const nav = navigator as unknown as NavigatorMediaExtensions;
  if (nav.audioSession) {
    try {
      nav.audioSession.type = mode;
    } catch {
      // Unsupported browser audioSession state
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
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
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
        // Ignore MediaMetadata absence in test envs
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
    return await navigator.mediaDevices.getUserMedia({
      audio: primaryAudio,
      video: false
    });
  } catch (err: unknown) {
    if (
      err instanceof DOMException &&
      (err.name === "OverconstrainedError" || err.name === "TypeError")
    ) {
      return navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false
        },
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
    if (Array.isArray(res.iceServers) && res.iceServers.length > 0) {
      return [...res.iceServers];
    }
    if (res.iceServers && typeof res.iceServers === "object") {
      return [res.iceServers as RTCIceServer];
    }
  } catch {
    // Fallback to public Cloudflare STUN if TURN issuance is unavailable
  }
  return FALLBACK_ICE_SERVERS;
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
      // Fallback to unmodified browser SDP
    }
  }
  await peerConn.setLocalDescription(desc);
}

export async function setHardenedRemoteDescription(
  peerConn: RTCPeerConnection,
  desc: { readonly type: RTCSdpType; readonly sdp: string }
): Promise<void> {
  const hardenedSdp = hardenOpusSdp(desc.sdp);
  if (hardenedSdp && hardenedSdp !== desc.sdp) {
    try {
      await peerConn.setRemoteDescription({ type: desc.type, sdp: hardenedSdp });
      return;
    } catch {
      // Fallback to unmodified remote SDP
    }
  }
  await peerConn.setRemoteDescription(desc);
}

export async function publishLocalMicTrackToSfu(
  peerConn: RTCPeerConnection,
  track: MediaStreamTrack,
  stream: MediaStream,
  sessionId: string,
  trackName: string
): Promise<RTCRtpSender> {
  const transceiver = peerConn.addTransceiver(track, {
    direction: "sendonly",
    streams: [stream]
  });
  const offer = await peerConn.createOffer();
  await setHardenedLocalOfferOrAnswer(peerConn, offer);

  const trackRes = await apiFetchJson<SfuTracksResponse>(
    "/api/voice/sfu/tracks/new",
    {
      method: "POST",
      auth: "crew",
      body: {
        sessionId,
        sessionDescription: {
          type: "offer",
          sdp: peerConn.localDescription?.sdp ?? offer.sdp ?? ""
        },
        tracks: [
          {
            location: "local",
            mid: transceiver.mid ?? "0",
            trackName
          } satisfies SfuTrackDescriptor
        ]
      },
      diagnosticScope: "VOICE_SFU"
    }
  );

  const trackErr = trackRes.tracks?.find((t) => Boolean(t.errorCode));
  if (trackErr?.errorCode) {
    throw new ApiError(
      trackErr.errorDescription ?? trackErr.errorCode,
      trackErr.errorCode,
      400
    );
  }
  if (trackRes.sessionDescription?.sdp) {
    await setHardenedRemoteDescription(peerConn, trackRes.sessionDescription);
  }
  return transceiver.sender;
}

export async function pullRemoteTracksAndRenegotiate<
  TPeer extends { readonly sfuSessionId: string; readonly audioTrackName: string }
>(
  peerConn: RTCPeerConnection,
  localSessionId: string,
  toPull: readonly TPeer[],
  onMidAssigned: (peer: TPeer, mid: string) => void
): Promise<void> {
  const pullRes = await apiFetchJson<SfuTracksResponse>(
    "/api/voice/sfu/tracks/new",
    {
      method: "POST",
      auth: "crew",
      body: {
        sessionId: localSessionId,
        tracks: toPull.map(
          (p): SfuTrackDescriptor => ({
            location: "remote",
            sessionId: p.sfuSessionId,
            trackName: p.audioTrackName
          })
        )
      },
      diagnosticScope: "VOICE_SFU"
    }
  );

  const returnedTracks = pullRes.tracks ?? [];
  toPull.forEach((peer, idx) => {
    onMidAssigned(peer, String(returnedTracks[idx]?.mid ?? ""));
  });

  if (pullRes.sessionDescription?.sdp) {
    await setHardenedRemoteDescription(peerConn, pullRes.sessionDescription);
    const answer = await peerConn.createAnswer();
    await setHardenedLocalOfferOrAnswer(peerConn, answer);
    await apiFetchJson("/api/voice/sfu/renegotiate", {
      method: "PUT",
      auth: "crew",
      body: {
        sessionId: localSessionId,
        sessionDescription: {
          type: "answer",
          sdp: peerConn.localDescription?.sdp ?? answer.sdp ?? ""
        }
      },
      diagnosticScope: "VOICE_SFU"
    });
  }
}

export function mountRemoteStreamAudioElement(
  stream: MediaStream,
  track: MediaStreamTrack,
  muted: boolean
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

export function formatVoiceJoinFailure(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
      return "MICROPHONE BLOCKED — CHECK PROFILE PERMISSIONS GUIDE";
    }
    if (err.name === "NotFoundError") {
      return "NO MICROPHONE DETECTED ON THIS DEVICE";
    }
  }
  if (err instanceof ApiError) {
    if (err.code === "SFU_UNCONFIGURED") {
      return "VOICE SFU KEYS NOT SET ON WNGMAN-API-STAGING";
    }
    if (err.status === 401 || err.status === 403) {
      return `VOICE AUTH REJECTED (${err.code}) — CHECK REALTIME_APP_TOKEN`;
    }
    if (err.status === 404) {
      return "VOICE APP NOT FOUND (404) — CHECK REALTIME_APP_ID";
    }
    return `VOICE CHANNEL UNAVAILABLE (${err.code})`;
  }
  return "VOICE CHANNEL UNAVAILABLE";
}
