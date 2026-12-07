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
export const SPEECH_SLIDE_CANCEL_PX = 60;
const CANCEL_PROMPT_TEXT = "RELEASE TO CANCEL";
const LISTENING_STRIP_PROMPT = "LISTENING — SPEAK NOW...";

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
  readonly interimStripEl?: HTMLElement;
  readonly onPartialTranscript?: (normalizedText: string) => void;
  readonly onCancelTranscript?: () => void;
  readonly onFinalTranscript: (normalizedText: string) => void;
}

let localSpeechRejectedOnline = false;

export function resetVoiceDictationStateForTests(): void {
  localSpeechRejectedOnline = false;
}

export function createVoiceInterimStrip(): HTMLDivElement {
  const strip = document.createElement("div");
  strip.className = "voice-interim-strip hidden";
  strip.setAttribute("role", "status");
  strip.setAttribute("aria-live", "polite");
  return strip;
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

function armGhostClickShield(): void {
  if (typeof window === "undefined") return;
  const blocker = (ev: MouseEvent): void => {
    window.removeEventListener("click", blocker, true);
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  };
  window.addEventListener("click", blocker, true);
  setTimeout(() => {
    window.removeEventListener("click", blocker, true);
  }, 60);
}

export function bindHoldToDictate(options: HoldToDictateOptions): () => void {
  const { button, idleLabel, context, interimStripEl } = options;
  const recordingLabel =
    options.recordingLabel ?? "LISTENING — RELEASE TO APPLY...";
  const platform = detectDevicePlatform();

  let activeRec: SpeechRecognitionLike | null = null;
  let activePointerId: number | null = null;
  let isHolding = false;
  let isFinalizing = false;
  let isSlideCancelArmed = false;
  let armedWhileOutside = false;
  let audioPausedForSession = false;
  let pressStartedAt = 0;
  let startX = 0;
  let startY = 0;
  let maxDragDist = 0;
  let latestRawTranscript = "";
  let latestPreviewText = "";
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

  const setButtonLabel = (label: string): void => {
    if (options.iconOnly) {
      button.setAttribute("aria-label", label);
      button.title = label;
    } else {
      button.textContent = label;
    }
  };

  const syncLiveStripAndButtonVisual = (): void => {
    if (!isHolding && !isFinalizing) return;
    button.classList.add("recording");
    button.classList.toggle("is-cancel-armed", isSlideCancelArmed);
    setButtonLabel(isSlideCancelArmed ? CANCEL_PROMPT_TEXT : recordingLabel);

    if (interimStripEl) {
      interimStripEl.classList.remove("hidden");
      interimStripEl.classList.toggle("is-cancel-armed", isSlideCancelArmed);
      interimStripEl.textContent = isSlideCancelArmed
        ? CANCEL_PROMPT_TEXT
        : latestPreviewText || LISTENING_STRIP_PROMPT;
    }
  };

  const resetButtonAndStripVisual = (): void => {
    button.classList.remove("recording", "is-cancel-armed");
    setButtonLabel(idleLabel);
    if (interimStripEl) {
      interimStripEl.classList.add("hidden");
      interimStripEl.classList.remove("is-cancel-armed");
      interimStripEl.textContent = "";
    }
  };

  const detachWindowDragListeners = (): void => {
    if (typeof window === "undefined") return;
    window.removeEventListener("pointermove", onPointerMove);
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

  const abortSessionCleanly = (notifyCancel = false): void => {
    clearSessionTimers();
    detachWindowDragListeners();
    isHolding = false;
    isFinalizing = false;
    isSlideCancelArmed = false;
    armedWhileOutside = false;
    activePointerId = null;
    finalizedCommitted = true;
    detachActiveRecognizer(true);
    resetButtonAndStripVisual();
    resumeNonCriticalLocalAudio();
    if (notifyCancel) {
      options.onCancelTranscript?.();
    }
  };

  const completeFinalizingSession = (fromTimeoutFallback: boolean): void => {
    clearSessionTimers();
    detachWindowDragListeners();
    isHolding = false;
    isFinalizing = false;
    isSlideCancelArmed = false;
    armedWhileOutside = false;
    activePointerId = null;
    detachActiveRecognizer(fromTimeoutFallback);
    resetButtonAndStripVisual();
    resumeNonCriticalLocalAudio();
    commitIfAny();
  };

  function onPointerMove(ev: PointerEvent): void {
    if (!isHolding) return;
    if (
      activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== activePointerId
    ) {
      return;
    }

    const dragDist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
    if (dragDist > maxDragDist) {
      maxDragDist = dragDist;
    }

    const rect = button.getBoundingClientRect();
    const hasRect = rect.width > 0 && rect.height > 0;
    const isInsideButton = hasRect
      ? ev.clientX >= rect.left &&
        ev.clientX <= rect.right &&
        ev.clientY >= rect.top &&
        ev.clientY <= rect.bottom
      : dragDist < SPEECH_SLIDE_CANCEL_PX;

    if (!isSlideCancelArmed && dragDist >= SPEECH_SLIDE_CANCEL_PX) {
      isSlideCancelArmed = true;
      armedWhileOutside = hasRect ? !isInsideButton : true;
      syncLiveStripAndButtonVisual();
      return;
    }

    if (isSlideCancelArmed) {
      if (hasRect && !isInsideButton) {
        armedWhileOutside = true;
      }
      const returnedOntoButton = hasRect
        ? armedWhileOutside
          ? isInsideButton || dragDist <= 24
          : dragDist < SPEECH_SLIDE_CANCEL_PX
        : dragDist < SPEECH_SLIDE_CANCEL_PX;

      if (returnedOntoButton) {
        isSlideCancelArmed = false;
        armedWhileOutside = false;
        startX = ev.clientX;
        startY = ev.clientY;
        syncLiveStripAndButtonVisual();
      }
    }
  }

  const startSession = (ev: PointerEvent): void => {
    if (isHolding || isFinalizing) {
      abortSessionCleanly(false);
    }
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      showToast("VOICE DICTATION NOT SUPPORTED IN THIS BROWSER", "error");
      return;
    }

    isHolding = true;
    isFinalizing = false;
    isSlideCancelArmed = false;
    armedWhileOutside = false;
    activePointerId = ev.pointerId ?? null;
    pressStartedAt = Date.now();
    startX = ev.clientX ?? 0;
    startY = ev.clientY ?? 0;
    maxDragDist = 0;
    latestRawTranscript = "";
    latestPreviewText = "";
    finalizedCommitted = false;

    if (ev.pointerId !== undefined && typeof button.setPointerCapture === "function") {
      try {
        button.setPointerCapture(ev.pointerId);
      } catch {
        // Synthetic test or touch fallback without active pointer
      }
    }

    if (typeof window !== "undefined") {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
    }

    const rec = new Ctor();
    rec.lang = "en-US";
    rec.continuous = !platform.isAndroid;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let usedLocalMode = false;
    const isHeadlessNativeSpeech =
      typeof navigator !== "undefined" &&
      navigator.webdriver === true &&
      Function.prototype.toString.call(Ctor).includes("[native code]");
    if (!localSpeechRejectedOnline && !isHeadlessNativeSpeech && "processLocally" in rec) {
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
        latestPreviewText = preview;
        if (!isSlideCancelArmed && interimStripEl) {
          interimStripEl.textContent = preview;
        }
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
      abortSessionCleanly(true);
    };

    rec.onend = (): void => {
      if (activeRec !== rec) return;
      if (isSlideCancelArmed) {
        abortSessionCleanly(true);
        return;
      }
      completeFinalizingSession(false);
    };

    pauseNonCriticalLocalAudio();

    try {
      activeRec = rec;
      syncLiveStripAndButtonVisual();

      startupWatchdogTimer = setTimeout(() => {
        if (activeRec !== rec) return;
        recordDiagnosticError("SPEECH", "STARTUP_TIMEOUT");
        abortSessionCleanly(true);
        showToast(
          "VOICE CAPTURE TIMED OUT — RELEASE AND TRY AGAIN",
          "info"
        );
      }, SPEECH_STARTUP_WATCHDOG_MS);

      rec.start();
    } catch {
      recordDiagnosticError("SPEECH", "START_FAILED");
      abortSessionCleanly(true);
    }
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (button.disabled || ev.button > 0) return;
    ev.preventDefault();
    startSession(ev);
  };

  const onPointerRelease = (ev: PointerEvent): void => {
    if (!isHolding) return;
    if (
      activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== activePointerId
    ) {
      return;
    }

    detachWindowDragListeners();

    if (maxDragDist >= 10 || isSlideCancelArmed) {
      armGhostClickShield();
    }

    if (!button.isConnected) {
      abortSessionCleanly(true);
      return;
    }

    if (isSlideCancelArmed) {
      abortSessionCleanly(true);
      return;
    }

    const heldMs = Date.now() - pressStartedAt;
    if (heldMs < SPEECH_SHORT_TAP_GUARD_MS) {
      abortSessionCleanly(true);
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
    abortSessionCleanly(true);
  };

  const onVisibilityChange = (): void => {
    if (
      document.visibilityState === "hidden" &&
      (isHolding || isFinalizing || activeRec)
    ) {
      abortSessionCleanly(true);
    }
  };

  const unbindNav = onAppEvent("navigate", () => {
    if (isHolding || isFinalizing || activeRec) {
      abortSessionCleanly(true);
    }
  });

  let disconnectObserver: MutationObserver | null = null;
  if (
    typeof MutationObserver !== "undefined" &&
    typeof document !== "undefined" &&
    document.body
  ) {
    disconnectObserver = new MutationObserver(() => {
      if ((isHolding || isFinalizing || activeRec) && !button.isConnected) {
        abortSessionCleanly(true);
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

  resetButtonAndStripVisual();

  return (): void => {
    abortSessionCleanly(false);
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
