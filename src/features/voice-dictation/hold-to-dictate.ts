import {
  normalizeMxTranscript,
  type VoiceDictationContext
} from "@features/voice-dictation/dictionary";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { detectDevicePlatform } from "@shared/lib/format";
import { showToast } from "@shared/ui/toast-modal";

export const SPEECH_SHORT_TAP_GUARD_MS = 350;
export const SPEECH_FINALIZE_FALLBACK_MS = 900;
export const SPEECH_STARTUP_WATCHDOG_MS = 2_500;

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike | undefined;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}

export interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  onstart?: (() => void) | null;
  onaudiostart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export interface HoldToDictateOptions {
  readonly button: HTMLButtonElement;
  readonly idleLabel: string;
  readonly recordingLabel?: string;
  readonly iconOnly?: boolean;
  readonly context: VoiceDictationContext;
  readonly onPartialTranscript?: (normalizedText: string) => void;
  readonly onFinalTranscript: (normalizedText: string) => void;
}

let localSpeechRejectedOnline = false;

export function resetVoiceDictationStateForTests(): void {
  localSpeechRejectedOnline = false;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

/**
 * Deduplicates cumulative single-shot chunks emitted by Android OEM keyboards
 * (e.g., ["CHECK", "CHECK LEFT", "CHECK LEFT TIRE"] -> "CHECK LEFT TIRE").
 */
export function mergeSpeechSegments(
  segments: readonly string[],
  isAndroid: boolean
): string {
  const cleaned = segments.map((s) => s.trim()).filter(Boolean);
  if (cleaned.length === 0) return "";
  if (!isAndroid) {
    return cleaned.join(" ");
  }

  const deduped: string[] = [];
  for (const current of cleaned) {
    const prev = deduped[deduped.length - 1];
    if (!prev) {
      deduped.push(current);
      continue;
    }
    const curUp = current.toUpperCase();
    const prevUp = prev.toUpperCase();
    if (curUp === prevUp || prevUp.startsWith(curUp)) {
      continue;
    }
    if (curUp.startsWith(prevUp)) {
      deduped[deduped.length - 1] = current;
      continue;
    }
    deduped.push(current);
  }
  return deduped.join(" ");
}

export function bindHoldToDictate(options: HoldToDictateOptions): () => void {
  const { button, idleLabel, context } = options;
  const recordingLabel =
    options.recordingLabel ?? "LISTENING — RELEASE TO APPLY...";
  const platform = detectDevicePlatform();

  let activeRec: SpeechRecognitionLike | null = null;
  let activePointerId: number | null = null;
  let isHolding = false;
  let isFinalizing = false;
  let audioPausedForSession = false;
  let pressStartedAt = 0;
  let latestRawTranscript = "";
  let finalizedCommitted = false;
  let startupWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let finalizeFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let pausedDomAudioEls: HTMLAudioElement[] = [];

  const clearSessionTimers = (): void => {
    if (startupWatchdogTimer !== null) {
      clearTimeout(startupWatchdogTimer);
      startupWatchdogTimer = null;
    }
    if (finalizeFallbackTimer !== null) {
      clearTimeout(finalizeFallbackTimer);
      finalizeFallbackTimer = null;
    }
  };

  const pauseNonCriticalLocalAudio = (): void => {
    if (audioPausedForSession) return;
    audioPausedForSession = true;
    pausedDomAudioEls = [];

    if (typeof document !== "undefined") {
      const allAudio = document.querySelectorAll("audio");
      allAudio.forEach((el) => {
        // CREW COMMS sink audio is managed directly by sfu-voice via voice_dictation_active
        if (el.closest("#comms-audio-sink")) return;
        if (!el.paused && !el.ended && !el.muted) {
          el.pause();
          pausedDomAudioEls.push(el);
        }
      });
    }
    emitAppEvent("voice_dictation_active", { active: true });
  };

  const resumeNonCriticalLocalAudio = (): void => {
    if (!audioPausedForSession) return;
    audioPausedForSession = false;

    const toResume = pausedDomAudioEls;
    pausedDomAudioEls = [];
    for (const el of toResume) {
      if (el.isConnected && !el.muted) {
        void el.play().catch(() => {});
      }
    }
    emitAppEvent("voice_dictation_active", { active: false });
  };

  const resetButtonVisual = (): void => {
    button.classList.remove("recording");
    if (options.iconOnly) {
      button.setAttribute("aria-label", idleLabel);
      button.title = idleLabel;
    } else {
      button.textContent = idleLabel;
    }
  };

  const detachActiveRecognizer = (abortHard: boolean): void => {
    const rec = activeRec;
    activeRec = null;
    if (!rec) return;
    rec.onstart = null;
    rec.onaudiostart = null;
    rec.onspeechstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      if (abortHard) {
        rec.abort();
      } else {
        rec.stop();
      }
    } catch {
      // Ignore already-stopped recognizer errors
    }
  };

  const commitIfAny = (): void => {
    if (finalizedCommitted) return;
    finalizedCommitted = true;
    if (!button.isConnected) return;
    const normalized = normalizeMxTranscript(latestRawTranscript, context);
    if (normalized) {
      options.onFinalTranscript(normalized);
    }
  };

  const abortSessionCleanly = (): void => {
    clearSessionTimers();
    isHolding = false;
    isFinalizing = false;
    activePointerId = null;
    finalizedCommitted = true;
    detachActiveRecognizer(true);
    resetButtonVisual();
    resumeNonCriticalLocalAudio();
  };

  const completeFinalizingSession = (fromTimeoutFallback: boolean): void => {
    clearSessionTimers();
    isHolding = false;
    isFinalizing = false;
    activePointerId = null;
    if (fromTimeoutFallback) {
      detachActiveRecognizer(true);
    } else {
      detachActiveRecognizer(false);
    }
    resetButtonVisual();
    resumeNonCriticalLocalAudio();
    commitIfAny();
  };

  const startSession = (pointerId?: number): void => {
    if (isHolding || isFinalizing) {
      abortSessionCleanly();
    }
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      showToast("VOICE DICTATION NOT SUPPORTED IN THIS BROWSER", "error");
      return;
    }

    isHolding = true;
    isFinalizing = false;
    activePointerId = pointerId ?? null;
    pressStartedAt = Date.now();
    latestRawTranscript = "";
    finalizedCommitted = false;

    if (pointerId !== undefined && typeof button.setPointerCapture === "function") {
      try {
        button.setPointerCapture(pointerId);
      } catch {
        // Synthetic test or touch fallback without active pointer
      }
    }

    const rec = new Ctor();
    rec.lang = "en-US";
    rec.continuous = !platform.isAndroid;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let usedLocalMode = false;
    if (!localSpeechRejectedOnline && "processLocally" in rec) {
      try {
        rec.processLocally = true;
        usedLocalMode = rec.processLocally === true;
      } catch {
        usedLocalMode = false;
      }
    }

    const clearStartupWatchdog = (): void => {
      if (startupWatchdogTimer !== null) {
        clearTimeout(startupWatchdogTimer);
        startupWatchdogTimer = null;
      }
    };

    rec.onstart = clearStartupWatchdog;
    rec.onaudiostart = clearStartupWatchdog;
    rec.onspeechstart = clearStartupWatchdog;

    rec.onresult = (event: SpeechRecognitionEventLike): void => {
      if (activeRec !== rec) return;
      clearStartupWatchdog();
      const parts: string[] = [];
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const alt = res?.[0];
        if (alt?.transcript) {
          parts.push(alt.transcript);
        }
      }
      latestRawTranscript = mergeSpeechSegments(parts, platform.isAndroid);
      const preview = normalizeMxTranscript(latestRawTranscript, context);
      if (preview) {
        options.onPartialTranscript?.(preview);
      }
    };

    rec.onerror = (event: SpeechRecognitionErrorEventLike): void => {
      if (activeRec !== rec) return;
      const errCode = String(event.error || "UNKNOWN").toUpperCase();

      if (errCode === "NOT-ALLOWED" || errCode === "SERVICE-NOT-ALLOWED") {
        recordDiagnosticError("SPEECH", "PERMISSION_DENIED");
        showToast(
          "MICROPHONE / DICTATION BLOCKED — CHECK PROFILE PERMISSIONS GUIDE",
          "error"
        );
      } else if (
        usedLocalMode &&
        (errCode === "LANGUAGE-NOT-SUPPORTED" || errCode === "SERVICE-NOT-AVAILABLE") &&
        (typeof navigator === "undefined" || navigator.onLine !== false)
      ) {
        localSpeechRejectedOnline = true;
        recordDiagnosticError("SPEECH", "LOCAL_PACK_FALLBACK");
        showToast(
          "ON-DEVICE VOICE PACK UNAVAILABLE — HOLD AGAIN TO DICTATE",
          "info"
        );
      } else if (
        errCode === "NETWORK" ||
        errCode === "SERVICE-NOT-AVAILABLE" ||
        errCode === "LANGUAGE-NOT-SUPPORTED"
      ) {
        recordDiagnosticError("SPEECH", errCode);
        showToast(
          "VOICE DICTATION OFFLINE — USE KEYBOARD OR RETRY WITH SIGNAL",
          "info"
        );
      } else if (errCode !== "NO-SPEECH" && errCode !== "ABORTED") {
        recordDiagnosticError("SPEECH", errCode);
      }
      abortSessionCleanly();
    };

    rec.onend = (): void => {
      if (activeRec !== rec) return;
      if (!isHolding) {
        completeFinalizingSession(false);
      } else {
        // Recognizer ended while thumb is still held (e.g. Android single-utterance end)
        completeFinalizingSession(false);
      }
    };

    pauseNonCriticalLocalAudio();

    try {
      activeRec = rec;
      button.classList.add("recording");
      if (options.iconOnly) {
        button.setAttribute("aria-label", recordingLabel);
        button.title = recordingLabel;
      } else {
        button.textContent = recordingLabel;
      }

      startupWatchdogTimer = setTimeout(() => {
        if (activeRec !== rec) return;
        recordDiagnosticError("SPEECH", "STARTUP_TIMEOUT");
        abortSessionCleanly();
        showToast(
          "VOICE CAPTURE TIMED OUT — RELEASE AND TRY AGAIN",
          "info"
        );
      }, SPEECH_STARTUP_WATCHDOG_MS);

      rec.start();
    } catch {
      recordDiagnosticError("SPEECH", "START_FAILED");
      abortSessionCleanly();
    }
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (button.disabled || ev.button > 0) return;
    ev.preventDefault();
    startSession(ev.pointerId);
  };

  const onPointerRelease = (ev: PointerEvent): void => {
    if (!isHolding) return;
    if (activePointerId !== null && ev.pointerId !== activePointerId) return;

    if (!button.isConnected) {
      abortSessionCleanly();
      return;
    }

    const heldMs = Date.now() - pressStartedAt;
    if (heldMs < SPEECH_SHORT_TAP_GUARD_MS) {
      abortSessionCleanly();
      showToast("HOLD BUTTON DOWN WHILE SPEAKING", "info");
      return;
    }

    isHolding = false;
    isFinalizing = true;
    activePointerId = null;

    if (startupWatchdogTimer !== null) {
      clearTimeout(startupWatchdogTimer);
      startupWatchdogTimer = null;
    }

    if (!activeRec) {
      completeFinalizingSession(false);
      return;
    }

    finalizeFallbackTimer = setTimeout(() => {
      if (isFinalizing) {
        completeFinalizingSession(true);
      }
    }, SPEECH_FINALIZE_FALLBACK_MS);

    try {
      activeRec.stop();
    } catch {
      completeFinalizingSession(true);
    }
  };

  const onPointerCancel = (ev: PointerEvent): void => {
    if (!isHolding && !isFinalizing) return;
    if (
      activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== activePointerId
    ) {
      return;
    }
    abortSessionCleanly();
  };

  const onVisibilityChange = (): void => {
    if (
      document.visibilityState === "hidden" &&
      (isHolding || isFinalizing || activeRec)
    ) {
      abortSessionCleanly();
    }
  };

  const unbindNav = onAppEvent("navigate", () => {
    if (isHolding || isFinalizing || activeRec) {
      abortSessionCleanly();
    }
  });

  let disconnectObserver: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.body) {
    disconnectObserver = new MutationObserver(() => {
      if ((isHolding || isFinalizing || activeRec) && !button.isConnected) {
        abortSessionCleanly();
      }
    });
    disconnectObserver.observe(document.body, { childList: true, subtree: true });
  }

  button.addEventListener("contextmenu", (ev: Event) => {
    ev.preventDefault();
  });
  button.addEventListener("pointerdown", onPointerDown);
  button.addEventListener("pointerup", onPointerRelease);
  button.addEventListener("pointercancel", onPointerCancel);
  button.addEventListener("lostpointercapture", onPointerRelease);
  document.addEventListener("visibilitychange", onVisibilityChange);

  resetButtonVisual();

  return (): void => {
    abortSessionCleanly();
    unbindNav();
    disconnectObserver?.disconnect();
    disconnectObserver = null;
    button.removeEventListener("pointerdown", onPointerDown);
    button.removeEventListener("pointerup", onPointerRelease);
    button.removeEventListener("pointercancel", onPointerCancel);
    button.removeEventListener("lostpointercapture", onPointerRelease);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
