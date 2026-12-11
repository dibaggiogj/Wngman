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
  readonly sessionProof?: string;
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

export interface VoiceRoomBindingContext {
  readonly roomId?: string;
  readonly stationIcao?: string;
}

interface TurnResponse {
  readonly iceServers?: RTCIceServer | readonly RTCIceServer[];
}

interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
}

interface AudioContextLike {
  readonly state: string;
  resume(): Promise<void>;
  close(): Promise<void>;
}

type AudioContextCtor = new () => AudioContextLike;

interface NavigatorMediaExtensions {
  readonly audioSession?: { type: string };
  readonly wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  };
}

interface RampAudioConstraints extends MediaTrackConstraints {
  readonly voiceIsolation?: boolean;
}

export const REMOTE_PLAYBACK_VOLUME = 1.0;
const HANGAR_TLS_TURN_URL = "turns:turn.cloudflare.com:443?transport=tcp";
const FALLBACK_ICE_SERVERS: RTCIceServer[] = [];

let wakeLockSentinel: WakeLockSentinelLike | null = null;
let keepAliveAudio: HTMLAudioElement | null = null;
let keepAliveBlobUrl = "";
let keepAlivePausedForDictation = false;
let voiceAudioCtx: AudioContextLike | null = null;

export function isWakeLockActive(): boolean {
  return Boolean(wakeLockSentinel && !wakeLockSentinel.released);
}

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

export async function resumeVoiceAudioContextOnGesture(): Promise<void> {
  const Ctor = getAudioContextConstructor();
  if (!voiceAudioCtx && Ctor) {
    try {
      voiceAudioCtx = new Ctor();
    } catch {
      voiceAudioCtx = null;
    }
  }
  if (!voiceAudioCtx) return;
  if (voiceAudioCtx.state === "closed") {
    voiceAudioCtx = null;
    if (Ctor) {
      try {
        voiceAudioCtx = new Ctor();
      } catch {
        voiceAudioCtx = null;
      }
    }
  }
  if (voiceAudioCtx && voiceAudioCtx.state !== "running") {
    try {
      await voiceAudioCtx.resume();
    } catch {
      // Browser may block resume outside direct user gesture
    }
  }
}

export async function teardownVoiceAudioContext(): Promise<void> {
  const ctx = voiceAudioCtx;
  voiceAudioCtx = null;
  if (!ctx) return;
  try {
    if (ctx.state !== "closed") {
      await ctx.close();
    }
  } catch {
    // Ignore already-closed AudioContext errors
  }
}

export function getActiveVoiceAudioContextForTests(): AudioContextLike | null {
  return voiceAudioCtx;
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
    keepAlivePausedForDictation = false;
    void audio.play().catch(() => {});
  }
}

export function pauseKeepAliveForDictation(): void {
  if (keepAliveAudio && !keepAliveAudio.paused && !keepAliveAudio.ended) {
    keepAlivePausedForDictation = true;
    keepAliveAudio.pause();
  } else {
    keepAlivePausedForDictation = false;
  }
}

export function resumeKeepAliveAfterDictation(allowPlay: boolean): void {
  const wasPausedByDictation = keepAlivePausedForDictation;
  keepAlivePausedForDictation = false;
  if (wasPausedByDictation && allowPlay && keepAliveAudio && !keepAliveAudio.muted) {
    void keepAliveAudio.play().catch(() => {});
  }
}

export async function releaseWakeAndKeepAlive(): Promise<void> {
  keepAlivePausedForDictation = false;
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
  await resumeVoiceAudioContextOnGesture();

  const primaryAudio: RampAudioConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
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
          autoGainControl: true
        },
        video: false
      });
    }
    throw err;
  }
}

export function normalizeClientTurnIceServers(
  raw: RTCIceServer | readonly RTCIceServer[] | undefined
): RTCIceServer[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const normalized: RTCIceServer[] = [];
  for (const srv of list) {
    if (!srv || typeof srv !== "object") continue;
    const urls = Array.isArray(srv.urls)
      ? srv.urls
      : typeof srv.urls === "string"
        ? [srv.urls]
        : [];
    const tls443 = new Set<string>();
    for (const u of urls) {
      if (typeof u !== "string") continue;
      const trimmed = u.trim();
      const lower = trimmed.toLowerCase();
      if (
        !trimmed ||
        lower.includes(":3478") ||
        lower.includes(":5349") ||
        lower.includes("transport=udp") ||
        lower.startsWith("stun:")
      ) {
        continue;
      }
      if (lower.startsWith("turns:") && lower.includes(":443")) {
        tls443.add(trimmed);
      }
    }
    if (srv.username && srv.credential) {
      tls443.add(HANGAR_TLS_TURN_URL);
      normalized.push({
        urls: Array.from(tls443),
        username: srv.username,
        credential: srv.credential
      });
    } else if (tls443.size > 0) {
      normalized.push({ urls: Array.from(tls443) });
    }
  }
  return normalized;
}

export async function fetchTurnIceServers(
  roomCtx?: VoiceRoomBindingContext
): Promise<RTCIceServer[]> {
  try {
    const res = await apiFetchJson<TurnResponse>("/api/voice/turn", {
      method: "POST",
      auth: "crew",
      body: {
        ...(roomCtx?.roomId ? { roomId: roomCtx.roomId } : {}),
        ...(roomCtx?.stationIcao ? { station: roomCtx.stationIcao } : {})
      },
      diagnosticScope: "VOICE_TURN"
    });
    return normalizeClientTurnIceServers(res.iceServers);
  } catch {
    return FALLBACK_ICE_SERVERS;
  }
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
  sessionProof: string,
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
        ...(sessionProof ? { sessionProof } : {}),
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
>(params: {
  readonly peerConn: RTCPeerConnection;
  readonly localSessionId: string;
  readonly sessionProof: string;
  readonly roomId?: string;
  readonly stationIcao?: string;
  readonly toPull: readonly TPeer[];
  readonly onCommitted: (
    assigned: readonly { readonly peer: TPeer; readonly mid: string }[]
  ) => void;
}): Promise<void> {
  const {
    peerConn,
    localSessionId,
    sessionProof,
    roomId,
    stationIcao,
    toPull,
    onCommitted
  } = params;

  const pullRes = await apiFetchJson<SfuTracksResponse>(
    "/api/voice/sfu/tracks/new",
    {
      method: "POST",
      auth: "crew",
      body: {
        sessionId: localSessionId,
        ...(sessionProof ? { sessionProof } : {}),
        ...(roomId ? { roomId } : {}),
        ...(stationIcao ? { station: stationIcao } : {}),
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
  const assigned = toPull.map((peer, idx) => ({
    peer,
    mid: String(returnedTracks[idx]?.mid ?? "")
  }));

  if (pullRes.sessionDescription?.sdp) {
    await setHardenedRemoteDescription(peerConn, pullRes.sessionDescription);
    const answer = await peerConn.createAnswer();
    await setHardenedLocalOfferOrAnswer(peerConn, answer);
    await apiFetchJson("/api/voice/sfu/renegotiate", {
      method: "PUT",
      auth: "crew",
      body: {
        sessionId: localSessionId,
        ...(sessionProof ? { sessionProof } : {}),
        sessionDescription: {
          type: "answer",
          sdp: peerConn.localDescription?.sdp ?? answer.sdp ?? ""
        }
      },
      diagnosticScope: "VOICE_SFU"
    });
  }

  onCommitted(assigned);
}

export function teardownRemoteAudioElement(
  audioEl: HTMLAudioElement | null,
  track?: MediaStreamTrack | null
): void {
  if (track) {
    track.onended = null;
    try {
      track.stop();
    } catch {
      // Ignore already-stopped remote track
    }
  }
  if (!audioEl) return;
  try {
    const src = audioEl.srcObject;
    if (src && "getTracks" in src && typeof src.getTracks === "function") {
      for (const tr of src.getTracks()) {
        tr.onended = null;
        try {
          tr.stop();
        } catch {
          // Ignore track stop failure
        }
      }
    }
    audioEl.pause();
    audioEl.srcObject = null;
    audioEl.remove();
  } catch {
    // Ignore detached DOM audio teardown errors
  }
}

export function sweepOrphanRemoteAudioElements(
  activeElements: ReadonlySet<HTMLAudioElement>
): void {
  if (typeof document === "undefined") return;
  const sink = document.getElementById("comms-audio-sink");
  if (!sink) return;
  for (const child of Array.from(sink.querySelectorAll("audio"))) {
    if (!activeElements.has(child)) {
      teardownRemoteAudioElement(child, null);
    }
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
  audio.volume = REMOTE_PLAYBACK_VOLUME;
  audio.muted = muted;
  audio.srcObject = stream;
  sink.appendChild(audio);
  void audio.play().catch(() => {});

  track.onended = (): void => {
    teardownRemoteAudioElement(audio, track);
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
      return "VOICE SERVICE TEMPORARILY UNAVAILABLE";
    }
    if (err.status === 401 || err.status === 403) {
      return "VOICE CHANNEL ACCESS DENIED";
    }
    if (err.status === 404) {
      return "VOICE SESSION EXPIRED — TAP JOIN VOICE";
    }
    if (err.status === 429) {
      return "VOICE CHANNEL BUSY — TRY AGAIN SHORTLY";
    }
    return "VOICE CHANNEL UNAVAILABLE";
  }
  return "VOICE CHANNEL UNAVAILABLE";
}
