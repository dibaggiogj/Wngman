import {
  normalizeMxTranscript,
  type VoiceDictationContext
} from "@features/voice-dictation/dictionary";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { detectDevicePlatform } from "@shared/lib/format";
import { showToast } from "@shared/ui/toast-modal";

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

interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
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
  const recordingLabel = options.recordingLabel ?? "LISTENING — RELEASE TO APPLY...";
  const platform = detectDevicePlatform();

  let activeRec: SpeechRecognitionLike | null = null;
  let isHolding = false;
  let latestRawTranscript = "";
  let finalizedCommitted = false;

  const resetButtonVisual = (): void => {
    button.classList.remove("recording");
    if (options.iconOnly) {
      button.setAttribute("aria-label", idleLabel);
      button.title = idleLabel;
    } else {
      button.textContent = idleLabel;
    }
  };

  const commitIfAny = (): void => {
    if (finalizedCommitted) return;
    finalizedCommitted = true;
    const normalized = normalizeMxTranscript(latestRawTranscript, context);
    if (normalized) {
      options.onFinalTranscript(normalized);
    }
  };

  const stopSession = (abortHard: boolean): void => {
    isHolding = false;
    resetButtonVisual();
    const rec = activeRec;
    activeRec = null;
    if (!rec) return;
    try {
      if (abortHard) {
        rec.abort();
      } else {
        rec.stop();
      }
    } catch {
      // Ignore already-stopped state errors
    }
  };

  const startSession = (pointerId?: number): void => {
    if (isHolding) return;
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      showToast("VOICE DICTATION NOT SUPPORTED IN THIS BROWSER", "error");
      return;
    }

    isHolding = true;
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

    rec.onresult = (event: SpeechRecognitionEventLike): void => {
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
      const errCode = String(event.error || "UNKNOWN").toUpperCase();
      if (errCode === "NOT-ALLOWED" || errCode === "SERVICE-NOT-ALLOWED") {
        recordDiagnosticError("SPEECH", "PERMISSION_DENIED");
        showToast(
          "MICROPHONE / DICTATION BLOCKED — CHECK PROFILE PERMISSIONS GUIDE",
          "error"
        );
      } else if (errCode !== "NO-SPEECH" && errCode !== "ABORTED") {
        recordDiagnosticError("SPEECH", errCode);
      }
      stopSession(true);
    };

    rec.onend = (): void => {
      resetButtonVisual();
      activeRec = null;
      if (!isHolding) {
        commitIfAny();
      }
    };

    try {
      activeRec = rec;
      button.classList.add("recording");
      if (options.iconOnly) {
        button.setAttribute("aria-label", recordingLabel);
        button.title = recordingLabel;
      } else {
        button.textContent = recordingLabel;
      }
      rec.start();
    } catch {
      recordDiagnosticError("SPEECH", "START_FAILED");
      stopSession(true);
    }
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (button.disabled || ev.button > 0) return;
    ev.preventDefault();
    startSession(ev.pointerId);
  };

  const onPointerRelease = (): void => {
    if (!isHolding) return;
    stopSession(false);
    setTimeout(() => commitIfAny(), 220);
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden" && (isHolding || activeRec)) {
      stopSession(true);
    }
  };

  button.addEventListener("pointerdown", onPointerDown);
  button.addEventListener("pointerup", onPointerRelease);
  button.addEventListener("pointercancel", onPointerRelease);
  button.addEventListener("lostpointercapture", onPointerRelease);
  document.addEventListener("visibilitychange", onVisibilityChange);

  resetButtonVisual();

  return (): void => {
    stopSession(true);
    button.removeEventListener("pointerdown", onPointerDown);
    button.removeEventListener("pointerup", onPointerRelease);
    button.removeEventListener("pointercancel", onPointerRelease);
    button.removeEventListener("lostpointercapture", onPointerRelease);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
