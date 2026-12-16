import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent } from "@shared/lib/events";
import { showToast } from "@shared/ui/toast-modal";

export const SPEECH_SHORT_TAP_GUARD_MS = 350;
export const SPEECH_FINALIZE_FALLBACK_MS = 900;
export const SPEECH_STARTUP_WATCHDOG_MS = 2_500;
export const SPEECH_SLIDE_CANCEL_PX = 60;

export const CANCEL_PROMPT_TEXT = "RELEASE TO CANCEL";

export interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

export interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike | undefined;
}

export interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike extends Event {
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

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionConstructor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function createLocalAudioPauseGuard(): {
  readonly pauseNonCriticalLocalAudio: () => void;
  readonly resumeNonCriticalLocalAudio: () => void;
} {
  let audioPausedForSession = false;
  let pausedDomAudioEls: HTMLAudioElement[] = [];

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

  return { pauseNonCriticalLocalAudio, resumeNonCriticalLocalAudio };
}

export interface SlideCancelDragState {
  startX: number;
  startY: number;
  maxDragDist: number;
  isSlideCancelArmed: boolean;
  armedWhileOutside: boolean;
}

export function evaluateSlideToCancelMove(
  button: HTMLButtonElement,
  ev: PointerEvent,
  state: SlideCancelDragState
): boolean {
  const dragDist = Math.hypot(
    ev.clientX - state.startX,
    ev.clientY - state.startY
  );
  if (dragDist > state.maxDragDist) {
    state.maxDragDist = dragDist;
  }

  const rect = button.getBoundingClientRect();
  const hasRect = rect.width > 0 && rect.height > 0;
  const isInsideButton = hasRect
    ? ev.clientX >= rect.left &&
      ev.clientX <= rect.right &&
      ev.clientY >= rect.top &&
      ev.clientY <= rect.bottom
    : dragDist < SPEECH_SLIDE_CANCEL_PX;

  if (!state.isSlideCancelArmed && dragDist >= SPEECH_SLIDE_CANCEL_PX) {
    state.isSlideCancelArmed = true;
    state.armedWhileOutside = hasRect ? !isInsideButton : true;
    return true;
  }

  if (state.isSlideCancelArmed) {
    if (hasRect && !isInsideButton) {
      state.armedWhileOutside = true;
    }
    const returnedOntoButton = hasRect
      ? state.armedWhileOutside
        ? isInsideButton || dragDist <= 24
        : dragDist < SPEECH_SLIDE_CANCEL_PX
      : dragDist < SPEECH_SLIDE_CANCEL_PX;

    if (returnedOntoButton) {
      state.isSlideCancelArmed = false;
      state.armedWhileOutside = false;
      state.startX = ev.clientX;
      state.startY = ev.clientY;
      return true;
    }
  }
  return false;
}

export function reportSpeechRecognitionError(
  errCode: string,
  params: {
    readonly hasReviewConfig: boolean;
    readonly isFinalizing: boolean;
    readonly heldMs: number;
  }
): void {
  if (errCode === "NOT-ALLOWED" || errCode === "SERVICE-NOT-ALLOWED") {
    recordDiagnosticError("SPEECH", "PERMISSION_DENIED");
    showToast(
      "MICROPHONE / DICTATION BLOCKED — CHECK PROFILE PERMISSIONS GUIDE",
      "error"
    );
    return;
  }
  if (
    errCode === "NETWORK" ||
    errCode === "SERVICE-NOT-AVAILABLE" ||
    errCode === "LANGUAGE-NOT-SUPPORTED"
  ) {
    recordDiagnosticError("SPEECH", errCode);
    showToast(
      "VOICE DICTATION OFFLINE — USE KEYBOARD OR RETRY WITH SIGNAL",
      "info"
    );
    return;
  }
  if (errCode === "NO-SPEECH") {
    if (
      params.hasReviewConfig &&
      (params.isFinalizing || params.heldMs >= SPEECH_SHORT_TAP_GUARD_MS)
    ) {
      showToast("NO SPEECH DETECTED", "info");
    }
    return;
  }
  if (errCode !== "ABORTED") {
    recordDiagnosticError("SPEECH", errCode);
  }
}
