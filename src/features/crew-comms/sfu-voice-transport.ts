import { getSfuAudioHelpersHooks } from "@features/crew-comms/pocket-lock-bridge";
import type {
  SfuTracksResponse,
  VoiceRoomBindingContext
} from "@features/crew-comms/sfu-media";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { ApiError, apiFetchJson } from "@shared/lib/http";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";

export interface SfuMediaRuntime {
  readonly acquireWakeAndKeepAlive: (roomTitle: string) => Promise<void>;
  readonly captureRampMicrophone: () => Promise<MediaStream>;
  readonly fetchTurnIceServers: (
    roomCtx?: VoiceRoomBindingContext
  ) => Promise<RTCIceServer[]>;
  readonly formatVoiceJoinFailure: (err: unknown) => string;
  readonly isWakeLockActive: () => boolean;
  readonly publishLocalMicTrackToSfu: (
    pc: RTCPeerConnection,
    track: MediaStreamTrack,
    stream: MediaStream,
    sessionId: string,
    sessionProof: string,
    trackName: string
  ) => Promise<RTCRtpSender>;
  readonly releaseWakeAndKeepAlive: () => Promise<void>;
  readonly resumeVoiceAudioContextOnGesture: () => Promise<void>;
  readonly setAudioSessionMode: (mode: "auto" | "play-and-record") => void;
  readonly teardownVoiceAudioContext: () => Promise<void>;
}

export const PTT_SPEAKER_TAIL_MS = 250;
const ICE_DISCONNECT_SUSTAINED_MS = 4_200;
export const MAX_VOICE_HANDOFF_ATTEMPTS = 3;
export const VOICE_HANDOFF_BACKOFF_MS = [250, 1_100, 2_400] as const;

export function loadSfuMediaRuntime(): Promise<SfuMediaRuntime> {
  return loadLazyChunk("SFU_AUDIO_HELPERS", () =>
    import("@features/crew-comms/sfu-audio-helpers")
  );
}

export function stopMediaTrackAndStream(
  track: MediaStreamTrack | null,
  stream: MediaStream | null
): void {
  if (track) {
    track.onmute = null;
    track.onunmute = null;
    track.onended = null;
    try {
      track.stop();
    } catch {
      /* ended */
    }
  }
  if (stream) {
    for (const tr of stream.getTracks()) {
      tr.onmute = null;
      tr.onunmute = null;
      tr.onended = null;
      try {
        tr.stop();
      } catch {
        /* ended */
      }
    }
  }
}

export function closePeerConnectionCleanly(pc: RTCPeerConnection | null): void {
  if (!pc) return;
  pc.ontrack = null;
  pc.oniceconnectionstatechange = null;
  if ("onconnectionstatechange" in pc) pc.onconnectionstatechange = null;
  try {
    pc.close();
  } catch {
    /* closed */
  }
}

export async function closeSfuTracksIdempotently(params: {
  readonly sessionId: string;
  readonly sessionProof?: string;
  readonly tracks: readonly { readonly mid: string }[];
}): Promise<void> {
  if (!params.sessionId || params.tracks.length === 0) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  try {
    await apiFetchJson("/api/voice/sfu/tracks/close", {
      method: "PUT",
      auth: "crew",
      body: {
        sessionId: params.sessionId,
        ...(params.sessionProof ? { sessionProof: params.sessionProof } : {}),
        tracks: params.tracks,
        force: true
      },
      diagnosticScope: "VOICE_SFU",
      ignoreErrorStatuses: [410]
    });
  } catch (err: unknown) {
    if (err instanceof ApiError && err.status === 410) return;
  }
}

export interface NegotiateSfuJoinParams {
  readonly media: SfuMediaRuntime;
  readonly isHandoff: boolean;
  readonly isStale: () => boolean;
  readonly initialTrackEnabled: boolean;
  readonly roomBinding: VoiceRoomBindingContext;
  readonly roomTitle: string;
  readonly existingPc: RTCPeerConnection | null;
  readonly onClearExistingPc: () => void;
  readonly onBindTrack: (stream: MediaStream, track: MediaStreamTrack) => void;
  readonly onStopLocalMic: () => void;
  readonly onRemoteTrack: (
    peerConn: RTCPeerConnection,
    ev: RTCTrackEvent
  ) => void;
  readonly onSustainedDisconnectOrFail: (peerConn: RTCPeerConnection) => void;
  readonly setIceTimer: (t: ReturnType<typeof setTimeout> | null) => void;
  readonly getIceTimer: () => ReturnType<typeof setTimeout> | null;
}

export interface NegotiatedSfuConnection {
  readonly peerConn: RTCPeerConnection;
  readonly sender: RTCRtpSender;
  readonly sessionId: string;
  readonly sessionProof: string;
  readonly trackName: string;
}

export async function negotiateSfuVoiceConnection(
  params: NegotiateSfuJoinParams
): Promise<NegotiatedSfuConnection | null> {
  const { media, isStale } = params;
  const audioHelpers = getSfuAudioHelpersHooks()!;

  params.onStopLocalMic();
  if (!params.isHandoff) {
    await media.teardownVoiceAudioContext();
    if (isStale()) return null;
  }

  const micStream = await media.captureRampMicrophone();
  if (isStale()) {
    micStream.getTracks().forEach((t) => t.stop());
    return null;
  }
  const track = micStream.getAudioTracks()[0];
  if (!track) {
    micStream.getTracks().forEach((t) => t.stop());
    throw new Error("NO_AUDIO_TRACK");
  }

  track.enabled = params.initialTrackEnabled;
  params.onBindTrack(micStream, track);

  const [iceServers, sessRes] = await Promise.all([
    media.fetchTurnIceServers(params.roomBinding),
    apiFetchJson<SfuTracksResponse>("/api/voice/sfu/session", {
      method: "POST",
      auth: "crew",
      diagnosticScope: "VOICE_SFU"
    })
  ]);

  if (isStale()) {
    if (sessRes.sessionId) {
      audioHelpers.closeUpstreamSfuSessionBestEffort(
        sessRes.sessionId,
        sessRes.sessionProof ?? "",
        "0"
      );
    }
    params.onStopLocalMic();
    return null;
  }
  if (!sessRes.sessionId) {
    throw new ApiError("MISSING SFU SESSION", "MISSING_SESSION_ID", 502);
  }

  const sessionId = sessRes.sessionId;
  const sessionProof = sessRes.sessionProof ?? "";
  const trackName = `mic_${Math.random().toString(36).slice(2, 10)}`;

  if (params.existingPc) {
    audioHelpers.detachAndClosePeerConnection(params.existingPc);
    params.onClearExistingPc();
  }

  const peerConn = new RTCPeerConnection({
    iceServers,
    bundlePolicy: "max-bundle"
  });

  peerConn.ontrack = (ev: RTCTrackEvent): void => {
    params.onRemoteTrack(peerConn, ev);
  };

  const clearIceTimer = (): void => {
    const cur = params.getIceTimer();
    if (cur) {
      clearTimeout(cur);
      params.setIceTimer(null);
    }
  };

  const evaluateTransportHealth = (): void => {
    if (isStale()) return;
    const iceState = peerConn.iceConnectionState;
    const connState = (peerConn as { connectionState?: string }).connectionState;
    if (
      (iceState === "connected" || iceState === "completed") &&
      connState !== "failed"
    ) {
      clearIceTimer();
      return;
    }
    if (connState === "failed" || iceState === "failed") {
      clearIceTimer();
      params.onSustainedDisconnectOrFail(peerConn);
      return;
    }
    if (iceState === "disconnected" && !params.getIceTimer()) {
      params.setIceTimer(
        setTimeout(() => {
          params.setIceTimer(null);
          if (isStale()) return;
          const latestIce = peerConn.iceConnectionState;
          const latestConn = (peerConn as { connectionState?: string })
            .connectionState;
          if (
            latestIce === "disconnected" ||
            latestIce === "failed" ||
            latestConn === "failed"
          ) {
            params.onSustainedDisconnectOrFail(peerConn);
          }
        }, ICE_DISCONNECT_SUSTAINED_MS)
      );
    }
  };

  peerConn.oniceconnectionstatechange = evaluateTransportHealth;
  if ("onconnectionstatechange" in peerConn) {
    peerConn.onconnectionstatechange = evaluateTransportHealth;
  }

  const sender = await media.publishLocalMicTrackToSfu(
    peerConn,
    track,
    micStream,
    sessionId,
    sessionProof,
    trackName
  );
  if (isStale()) {
    audioHelpers.detachAndClosePeerConnection(peerConn);
    audioHelpers.closeUpstreamSfuSessionBestEffort(
      sessionId,
      sessionProof,
      "0"
    );
    return null;
  }

  await media.acquireWakeAndKeepAlive(params.roomTitle);
  if (isStale()) {
    audioHelpers.detachAndClosePeerConnection(peerConn);
    audioHelpers.closeUpstreamSfuSessionBestEffort(
      sessionId,
      sessionProof,
      "0"
    );
    return null;
  }

  return { peerConn, sender, sessionId, sessionProof, trackName };
}

export function isTerminalVoiceAuthError(err: unknown): boolean {
  recordDiagnosticError("VOICE_SFU", "HANDOFF_RETRY_FAILED");
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

export async function reacquireSenderMicTrack(params: {
  readonly media: SfuMediaRuntime | null;
  readonly sender: RTCRtpSender;
  readonly isStale: () => boolean;
  readonly initialEnabled: boolean;
  readonly onStopLocalMic: () => void;
}): Promise<{
  readonly stream: MediaStream;
  readonly track: MediaStreamTrack;
} | null> {
  params.onStopLocalMic();
  await params.media?.teardownVoiceAudioContext();
  if (!params.media) return null;
  const freshStream = await params.media.captureRampMicrophone();
  const freshTrack = freshStream.getAudioTracks()[0];
  if (!freshTrack || params.isStale()) {
    freshStream.getTracks().forEach((t) => t.stop());
    return null;
  }
  freshTrack.enabled = params.initialEnabled;
  await params.sender.replaceTrack(freshTrack);
  if (params.isStale()) {
    freshStream.getTracks().forEach((t) => t.stop());
    return null;
  }
  return { stream: freshStream, track: freshTrack };
}

export async function runVoiceHandoffBackoffLoop(params: {
  readonly isStillDesired: () => boolean;
  readonly setBackoffTimer: (t: ReturnType<typeof setTimeout> | null) => void;
  readonly getBackoffTimer: () => ReturnType<typeof setTimeout> | null;
  readonly matchesCurrentSeq: () => boolean;
  readonly attemptJoin: () => Promise<boolean>;
  readonly onAttemptErrorTeardown: () => void;
}): Promise<"recovered" | "aborted" | "exhausted"> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "aborted";
  }
  for (let attempt = 0; attempt < MAX_VOICE_HANDOFF_ATTEMPTS; attempt++) {
    if (
      !params.isStillDesired() ||
      (typeof navigator !== "undefined" && navigator.onLine === false)
    ) {
      return "aborted";
    }
    const delay = VOICE_HANDOFF_BACKOFF_MS[attempt] ?? 1_500;
    const stillActive = await new Promise<boolean>((resolve) => {
      const prev = params.getBackoffTimer();
      if (prev) clearTimeout(prev);
      params.setBackoffTimer(
        setTimeout(() => {
          params.setBackoffTimer(null);
          resolve(params.isStillDesired() && params.matchesCurrentSeq());
        }, delay)
      );
    });
    if (!stillActive) return "aborted";

    try {
      if (await params.attemptJoin()) return "recovered";
    } catch (err: unknown) {
      params.onAttemptErrorTeardown();
      if (isTerminalVoiceAuthError(err)) break;
    }
  }
  return "exhausted";
}

export function bindVoiceEnvironmentLifecycle(hooks: {
  readonly onHidden: () => void;
  readonly onVisible: () => void;
  readonly onBlur: () => void;
  readonly onPageHide: () => void;
  readonly onOffline: () => void;
  readonly onOnline: () => void;
}): void {
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") hooks.onHidden();
      else if (document.visibilityState === "visible") hooks.onVisible();
    });
  }
  if (typeof window !== "undefined") {
    window.addEventListener("blur", hooks.onBlur);
    window.addEventListener("pagehide", hooks.onPageHide);
    window.addEventListener("offline", hooks.onOffline);
    window.addEventListener("online", hooks.onOnline);
  }
}
