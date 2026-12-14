import {
  normalizeMxTranscript,
  type VoiceDictationContext
} from "@features/voice-dictation/dictionary";
import {
  closeActiveDictationHud,
  DICTATION_HUD_ROOT_ID,
  openStage1FloatingHud,
  SPEECH_STAGE1_REVEAL_DELAY_MS,
  type DictationHudReviewConfig,
  type DictationLotoDraft,
  type Stage1HudSessionHandle
} from "@features/voice-dictation/dictation-hud-stage1";
import { mergeSpeechSegments } from "@features/voice-dictation/speech-segments";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { detectDevicePlatform } from "@shared/lib/format";
import {
  armHoldGhostClickShield,
  bindDomListeners
} from "@shared/ui/hold-action";
import { showToast } from "@shared/ui/toast-modal";

export {
  closeActiveDictationHud,
  DICTATION_HUD_ROOT_ID,
  mergeSpeechSegments,
  SPEECH_STAGE1_REVEAL_DELAY_MS,
  type DictationHudReviewConfig,
  type DictationLotoDraft
};

export const SPEECH_SHORT_TAP_GUARD_MS = 350;
export const SPEECH_FINALIZE_FALLBACK_MS = 900;
export const SPEECH_STARTUP_WATCHDOG_MS = 2_500;
export const SPEECH_SLIDE_CANCEL_PX = 60;

const CANCEL_PROMPT_TEXT = "RELEASE TO CANCEL";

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
  readonly reviewConfig?: DictationHudReviewConfig;
  readonly onPartialTranscript?: (normalizedText: string) => void;
  readonly onCancelTranscript?: () => void;
  readonly onFinalTranscript?: (normalizedText: string) => void;
}

export function resetVoiceDictationStateForTests(): void {
  closeActiveDictationHud();
}

function getSpeechRecognitionConstructor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function bindHoldToDictate(options: HoldToDictateOptions): () => void {
  const { button, idleLabel, context } = options;
  const recordingLabel =
    options.recordingLabel ?? "LISTENING — RELEASE TO REVIEW...";
  const platform = detectDevicePlatform();

  let activeRec: SpeechRecognitionLike | null = null;
  let activePointerId: number | null = null;
  let hudHandle: Stage1HudSessionHandle | null = null;
  let isHolding = false;
  let keyboardHolding = false;
  let isFinalizing = false;
  let isSlideCancelArmed = false;
  let armedWhileOutside = false;
  let audioPausedForSession = false;
  let pressStartedAt = 0;
  let startX = 0;
  let startY = 0;
  let maxDragDist = 0;
  let latestRawTranscript = "";
  let currentPassRawTranscript = "";
  let committedHoldChunks: string[] = [];
  let latestPreviewText = "";
  let finalizedCommitted = false;
  let startupWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let finalizeFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let pausedDomAudioEls: HTMLAudioElement[] = [];

  const clearStartupWatchdog = (): void => {
    if (startupWatchdogTimer !== null) {
      clearTimeout(startupWatchdogTimer);
      startupWatchdogTimer = null;
    }
  };

  const clearSessionTimers = (): void => {
    clearStartupWatchdog();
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

  const resetButtonVisual = (): void => {
    button.classList.remove("recording", "is-cancel-armed");
    setButtonLabel(idleLabel);
  };

  const syncStage1AndButtonVisual = (): void => {
    if (!isHolding && !isFinalizing) return;
    button.classList.add("recording");
    button.classList.toggle("is-cancel-armed", isSlideCancelArmed);
    setButtonLabel(isSlideCancelArmed ? CANCEL_PROMPT_TEXT : recordingLabel);
    if (isHolding) {
      hudHandle?.updateLiveState(latestPreviewText, isSlideCancelArmed);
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

  const resetSessionCore = (abortHard: boolean): void => {
    clearSessionTimers();
    detachWindowDragListeners();
    isHolding = false;
    keyboardHolding = false;
    isFinalizing = false;
    isSlideCancelArmed = false;
    armedWhileOutside = false;
    activePointerId = null;
    detachActiveRecognizer(abortHard);
    resetButtonVisual();
    resumeNonCriticalLocalAudio();
  };

  const abortSessionCleanly = (notifyCancel = false): void => {
    finalizedCommitted = true;
    resetSessionCore(true);
    hudHandle?.teardownIfOwned();
    hudHandle = null;
    if (notifyCancel) {
      options.onCancelTranscript?.();
    }
  };

  const completeFinalizingSession = (fromTimeoutFallback: boolean): void => {
    resetSessionCore(fromTimeoutFallback);

    if (finalizedCommitted) return;
    finalizedCommitted = true;

    const currentHud = hudHandle;
    if (!button.isConnected) {
      currentHud?.teardownIfOwned();
      hudHandle = null;
      return;
    }

    const normalized = normalizeMxTranscript(latestRawTranscript, context);
    if (!options.reviewConfig) {
      currentHud?.teardownIfOwned();
      hudHandle = null;
      if (normalized) {
        options.onFinalTranscript?.(normalized);
      }
      return;
    }

    if (normalized) {
      options.onFinalTranscript?.(normalized);
    }
    currentHud?.transitionToStage2(normalized, options.onCancelTranscript);
  };

  function onPointerMove(ev: PointerEvent): void {
    if (!isHolding || !matchesActivePtr(ev)) return;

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
      syncStage1AndButtonVisual();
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
        syncStage1AndButtonVisual();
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
    currentPassRawTranscript = "";
    committedHoldChunks = [];
    latestPreviewText = "";
    finalizedCommitted = false;

    if (
      ev.pointerId !== undefined &&
      typeof button.setPointerCapture === "function"
    ) {
      try {
        button.setPointerCapture(ev.pointerId);
      } catch {
        // Synthetic test or touch fallback without active pointer
      }
    }

    if (typeof window !== "undefined") {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
    }

    const spawnRecognizerPass = (isInitialPass: boolean): boolean => {
      // Never touch or set rec.processLocally (Q12.7 Bug #14 Samsung Blink SODA crash fix)
      const rec = new Ctor();
      rec.lang = "en-US";
      rec.continuous = !platform.isAndroid;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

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
        currentPassRawTranscript = mergeSpeechSegments(parts, platform.isAndroid);
        latestRawTranscript = [...committedHoldChunks, currentPassRawTranscript]
          .filter(Boolean)
          .join(" ");
        const preview = normalizeMxTranscript(latestRawTranscript, context);
        if (preview) {
          latestPreviewText = preview;
          hudHandle?.updateLiveState(latestPreviewText, isSlideCancelArmed);
          options.onPartialTranscript?.(preview);
        }
      };

      rec.onerror = (event: SpeechRecognitionErrorEventLike): void => {
        if (activeRec !== rec) return;
        const errCode = String(event.error || "UNKNOWN").toUpperCase();

        // On Android mid-hold pause ("NO-SPEECH"), keep holding session alive until thumb release
        if (errCode === "NO-SPEECH" && isHolding && !isFinalizing) {
          return;
        }

        if (errCode === "NOT-ALLOWED" || errCode === "SERVICE-NOT-ALLOWED") {
          recordDiagnosticError("SPEECH", "PERMISSION_DENIED");
          showToast(
            "MICROPHONE / DICTATION BLOCKED — CHECK PROFILE PERMISSIONS GUIDE",
            "error"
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
        } else if (errCode === "NO-SPEECH") {
          if (
            options.reviewConfig &&
            (isFinalizing ||
              Date.now() - pressStartedAt >= SPEECH_SHORT_TAP_GUARD_MS)
          ) {
            showToast("NO SPEECH DETECTED", "info");
          }
        } else if (errCode !== "ABORTED") {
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
        // Guard Android non-continuous onend while user is still holding button down:
        // carry committed transcript and restart (or wait for thumb release) instead of opening Stage 2 mid-hold.
        if (isHolding && !isFinalizing) {
          if (currentPassRawTranscript.trim()) {
            committedHoldChunks.push(currentPassRawTranscript.trim());
            currentPassRawTranscript = "";
            latestRawTranscript = committedHoldChunks.join(" ");
          }
          activeRec = null;
          if (button.isConnected) {
            spawnRecognizerPass(false);
          }
          return;
        }
        completeFinalizingSession(false);
      };

      try {
        activeRec = rec;
        if (isInitialPass) {
          hudHandle = openStage1FloatingHud(options.reviewConfig);
          syncStage1AndButtonVisual();
          startupWatchdogTimer = setTimeout(() => {
            if (activeRec !== rec) return;
            recordDiagnosticError("SPEECH", "STARTUP_TIMEOUT");
            abortSessionCleanly(true);
            showToast(
              "VOICE CAPTURE TIMED OUT — RELEASE AND TRY AGAIN",
              "info"
            );
          }, SPEECH_STARTUP_WATCHDOG_MS);
        }
        rec.start();
        return true;
      } catch {
        if (activeRec === rec) {
          activeRec = null;
        }
        return false;
      }
    };

    pauseNonCriticalLocalAudio();

    if (!spawnRecognizerPass(true)) {
      recordDiagnosticError("SPEECH", "START_FAILED");
      abortSessionCleanly(true);
    }
  };

  const onContextMenu = (ev: Event): void => {
    ev.preventDefault();
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (button.disabled || ev.button !== 0) return;
    ev.preventDefault();
    keyboardHolding = false;
    startSession(ev);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== " " && ev.key !== "Enter") return;
    if (button.disabled) return;
    ev.preventDefault();
    if (ev.repeat || isHolding || isFinalizing) return;
    keyboardHolding = true;
    startSession(new Event("pointerdown") as PointerEvent);
  };

  const onKeyUp = (ev: KeyboardEvent): void => {
    if ((ev.key === " " || ev.key === "Enter") && keyboardHolding) {
      ev.preventDefault();
      keyboardHolding = false;
      onPointerRelease(new Event("pointerup") as PointerEvent);
    }
  };

  const matchesActivePtr = (ev: PointerEvent): boolean =>
    activePointerId === null ||
    ev.pointerId === undefined ||
    ev.pointerId === activePointerId;

  const onPointerRelease = (ev: PointerEvent): void => {
    if (!isHolding || !matchesActivePtr(ev)) return;

    detachWindowDragListeners();

    if (maxDragDist >= 10 || isSlideCancelArmed) {
      armHoldGhostClickShield();
    }

    if (!button.isConnected || isSlideCancelArmed) {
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
    clearStartupWatchdog();

    hudHandle?.enterFinalizing(latestPreviewText, () => {
      abortSessionCleanly(true);
    });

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
    if ((isHolding || isFinalizing) && matchesActivePtr(ev)) {
      abortSessionCleanly(true);
    }
  };

  const onLostPointerCapture = (ev: PointerEvent): void => {
    if (isHolding && !keyboardHolding && matchesActivePtr(ev)) {
      abortSessionCleanly(true);
    }
  };

  const onWindowBlur = (): void => {
    if (isHolding || isFinalizing || activeRec) {
      abortSessionCleanly(true);
    }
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
    disconnectObserver.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  const unbindDom = bindDomListeners([
    [button, "contextmenu", onContextMenu],
    [button, "pointerdown", onPointerDown as EventListener],
    [button, "pointerup", onPointerRelease as EventListener],
    [button, "pointercancel", onPointerCancel as EventListener],
    [button, "lostpointercapture", onLostPointerCapture as EventListener],
    [button, "keydown", onKeyDown as EventListener],
    [button, "keyup", onKeyUp as EventListener],
    [typeof window !== "undefined" ? window : null, "blur", onWindowBlur],
    [document, "visibilitychange", onVisibilityChange]
  ]);

  resetButtonVisual();

  return (): void => {
    abortSessionCleanly(false);
    hudHandle?.teardownIfOwned();
    hudHandle = null;
    unbindNav();
    disconnectObserver?.disconnect();
    disconnectObserver = null;
    unbindDom();
  };
}
