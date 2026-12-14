import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindHoldToDictate,
  DICTATION_HUD_ROOT_ID,
  mergeSpeechSegments,
  resetVoiceDictationStateForTests,
  SPEECH_FINALIZE_FALLBACK_MS,
  SPEECH_STARTUP_WATCHDOG_MS,
  type SpeechRecognitionLike
} from "@features/voice-dictation/hold-to-dictate";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";

class MockSpeechRecognition
  extends EventTarget
  implements SpeechRecognitionLike
{
  static instances: MockSpeechRecognition[] = [];
  static hangOnStart = false;

  lang = "en-US";
  continuous = true;
  interimResults = true;
  maxAlternatives = 1;
  processLocally = false;
  onstart: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: (() => void) | null = null;

  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    super();
    MockSpeechRecognition.instances.push(this);
  }

  start(): void {
    this.started = true;
    if (!MockSpeechRecognition.hangOnStart) {
      this.onstart?.();
    }
  }

  stop(): void {
    this.stopped = true;
  }

  abort(): void {
    this.aborted = true;
  }

  emitTranscript(text: string, isFinal = false): void {
    const ev = Object.assign(new Event("result"), {
      resultIndex: 0,
      results: {
        length: 1,
        0: {
          isFinal,
          length: 1,
          0: { transcript: text }
        }
      }
    });
    this.onresult?.(ev);
  }

  emitError(code: string): void {
    const ev = Object.assign(new Event("error"), { error: code });
    this.onerror?.(ev);
  }

  emitEnd(): void {
    this.onend?.();
  }
}

function dispatchPointer(
  el: HTMLElement,
  type: string,
  init: {
    pointerId?: number;
    button?: number;
    clientX?: number;
    clientY?: number;
  } = {}
): void {
  const ev = new Event(type, {
    bubbles: true,
    cancelable: true
  }) as PointerEvent;
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "button", { value: init.button ?? 0 });
  Object.defineProperty(ev, "clientX", { value: init.clientX ?? 20 });
  Object.defineProperty(ev, "clientY", { value: init.clientY ?? 20 });
  el.dispatchEvent(ev);
}

describe("Q12.1 & Q12.7 — Capture Reliability, iPadOS Watchdog & Samsung Blink Crash Fix", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockSpeechRecognition.instances = [];
    MockSpeechRecognition.hangOnStart = false;
    resetVoiceDictationStateForTests();
    document.body.innerHTML = "";
    (
      window as Window & { webkitSpeechRecognition?: unknown }
    ).webkitSpeechRecognition = MockSpeechRecognition;
  });

  afterEach(() => {
    resetVoiceDictationStateForTests();
    vi.useRealTimers();
    delete (window as Window & { webkitSpeechRecognition?: unknown })
      .webkitSpeechRecognition;
  });

  it("commits on onend after release without clipping tail words while leaving processLocally untouched", () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);
    const partials: string[] = [];
    const finals: string[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad",
      onPartialTranscript: (p) => partials.push(p),
      onFinalTranscript: (f) => finals.push(f)
    });

    dispatchPointer(btn, "pointerdown");
    const rec = MockSpeechRecognition.instances[0]!;
    expect(rec.started).toBe(true);
    expect(rec.processLocally).toBe(false);

    rec.emitTranscript("check left");
    vi.advanceTimersByTime(500);
    dispatchPointer(btn, "pointerup");
    expect(rec.stopped).toBe(true);
    vi.advanceTimersByTime(550);
    expect(finals).toEqual([]);

    rec.emitTranscript("check left main tire");
    rec.emitEnd();

    expect(partials).toEqual(["CHECK LEFT", "CHECK LEFT MAIN TIRE"]);
    expect(finals).toEqual(["CHECK LEFT MAIN TIRE"]);
    unbind();
  });

  it("commits via ~900ms safety fallback timer if mobile browser never fires onend after stop()", () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);
    const finals: string[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad",
      onFinalTranscript: (f) => finals.push(f)
    });

    dispatchPointer(btn, "pointerdown");
    const rec = MockSpeechRecognition.instances[0]!;
    rec.emitTranscript("service idg oil");
    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup");

    vi.advanceTimersByTime(SPEECH_FINALIZE_FALLBACK_MS - 10);
    expect(finals).toEqual([]);

    vi.advanceTimersByTime(20);
    expect(finals).toEqual(["SERVICE IDG OIL"]);
    expect(rec.aborted).toBe(true);
    unbind();
  });

  it("blocks < 350ms short taps without flashing Stage 1 HUD and shows 'HOLD BUTTON DOWN WHILE SPEAKING'", () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);
    const notes: string[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad",
      reviewConfig: {
        mode: "notepad",
        onConfirmNote: (n) => {
          notes.push(n);
        }
      }
    });

    dispatchPointer(btn, "pointerdown");
    const hudBeforeReveal = document.getElementById(DICTATION_HUD_ROOT_ID);
    expect(hudBeforeReveal).not.toBeNull();
    expect(hudBeforeReveal!.classList.contains("is-reveal-pending")).toBe(true);

    const rec = MockSpeechRecognition.instances[0]!;
    rec.emitTranscript("uh");
    vi.advanceTimersByTime(120);
    expect(hudBeforeReveal!.classList.contains("is-reveal-pending")).toBe(true);
    dispatchPointer(btn, "pointerup");

    expect(rec.aborted).toBe(true);
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();
    expect(notes).toEqual([]);
    expect(document.getElementById("downlock-toast")?.textContent).toBe(
      "HOLD BUTTON DOWN WHILE SPEAKING"
    );
    unbind();
  });

  it("trips ~2.5s iPadOS Safari startup watchdog cleanly when webkitSpeechRecognition.start() hangs silently", () => {
    MockSpeechRecognition.hangOnStart = true;
    const btn = document.createElement("button");
    document.body.appendChild(btn);
    const events: boolean[] = [];
    const unsubEvt = onAppEvent("voice_dictation_active", ({ active }) =>
      events.push(active)
    );

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad"
    });

    dispatchPointer(btn, "pointerdown");
    const rec = MockSpeechRecognition.instances[0]!;
    expect(btn.classList.contains("recording")).toBe(true);
    expect(events).toEqual([true]);

    vi.advanceTimersByTime(SPEECH_STARTUP_WATCHDOG_MS);
    expect(rec.aborted).toBe(true);
    expect(btn.classList.contains("recording")).toBe(false);
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();
    expect(events).toEqual([true, false]);
    expect(document.getElementById("downlock-toast")?.textContent).toContain(
      "VOICE CAPTURE TIMED OUT"
    );

    unsubEvt();
    unbind();
  });

  it("surfaces calm hangar offline toast on network error, pauses only active unmuted audio, and aborts on pointercancel/navigate/remove", () => {
    const btn = document.createElement("button");
    const playingAudio = document.createElement("audio");
    const mutedAudio = document.createElement("audio");
    mutedAudio.muted = true;

    let playingPaused = false;
    Object.defineProperty(playingAudio, "paused", {
      get: () => playingPaused,
      configurable: true
    });
    const pauseSpy = vi.spyOn(playingAudio, "pause").mockImplementation(() => {
      playingPaused = true;
    });
    const playSpy = vi
      .spyOn(playingAudio, "play")
      .mockImplementation(async () => {
        playingPaused = false;
      });

    Object.defineProperty(mutedAudio, "paused", {
      get: () => false,
      configurable: true
    });
    const mutedPauseSpy = vi.spyOn(mutedAudio, "pause");
    const mutedPlaySpy = vi.spyOn(mutedAudio, "play");

    document.body.append(btn, playingAudio, mutedAudio);
    const finals: string[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad",
      onFinalTranscript: (f) => finals.push(f)
    });

    dispatchPointer(btn, "pointerdown");
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(mutedPauseSpy).not.toHaveBeenCalled();

    MockSpeechRecognition.instances[0]!.emitError("network");
    expect(document.getElementById("downlock-toast")?.textContent).toBe(
      "VOICE DICTATION OFFLINE — USE KEYBOARD OR RETRY WITH SIGNAL"
    );
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(mutedPlaySpy).not.toHaveBeenCalled();
    expect(mutedAudio.muted).toBe(true);

    dispatchPointer(btn, "pointerdown");
    MockSpeechRecognition.instances[1]!.emitTranscript("partial note");
    vi.advanceTimersByTime(500);
    dispatchPointer(btn, "pointercancel");
    expect(MockSpeechRecognition.instances[1]!.aborted).toBe(true);
    expect(finals).toEqual([]);

    dispatchPointer(btn, "pointerdown");
    MockSpeechRecognition.instances[2]!.emitTranscript("navigated away");
    emitAppEvent("navigate", { page: "library" });
    expect(MockSpeechRecognition.instances[2]!.aborted).toBe(true);
    expect(finals).toEqual([]);

    dispatchPointer(btn, "pointerdown");
    MockSpeechRecognition.instances[3]!.emitTranscript("modal closed");
    btn.remove();
    dispatchPointer(btn, "pointerup");
    expect(finals).toEqual([]);

    unbind();
  });

  it("Q12.7 Bug #14: never sets or mutates processLocally on Samsung Internet / Android PWA engines without SODA runtime", () => {
    const origUa = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value:
        "Mozilla/5.0 (Linux; Android 15; SM-S948U) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/130.0.0.0 Mobile Safari/537.36",
      configurable: true
    });

    let processLocallyMutated = false;
    class SamsungBlinkSpeechRecognition
      extends EventTarget
      implements SpeechRecognitionLike
    {
      static last: SamsungBlinkSpeechRecognition | null = null;
      lang = "en-US";
      continuous = true;
      interimResults = true;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onaudiostart: (() => void) | null = null;
      onspeechstart: (() => void) | null = null;
      onresult: SpeechRecognitionLike["onresult"] = null;
      onerror: SpeechRecognitionLike["onerror"] = null;
      onend: (() => void) | null = null;

      constructor() {
        super();
        SamsungBlinkSpeechRecognition.last = this;
      }

      get processLocally(): boolean {
        return false;
      }

      set processLocally(_val: boolean) {
        processLocallyMutated = true;
        throw new Error("BLINK_SODA_NATIVE_RENDERER_CRASH");
      }

      start(): void {
        if (processLocallyMutated) {
          throw new Error("TAB_HAS_CRASHED");
        }
        this.onstart?.();
      }

      stop(): void {
        this.onend?.();
      }

      abort(): void {}
    }

    (window as Window & { SpeechRecognition?: unknown }).SpeechRecognition =
      SamsungBlinkSpeechRecognition;

    try {
      const btn = document.createElement("button");
      document.body.appendChild(btn);
      const finals: string[] = [];

      const unbind = bindHoldToDictate({
        button: btn,
        idleLabel: "HOLD: VOICE → NOTE",
        iconOnly: true,
        context: "notepad",
        onFinalTranscript: (f) => finals.push(f)
      });

      dispatchPointer(btn, "pointerdown");
      const rec = SamsungBlinkSpeechRecognition.last!;
      expect(rec).not.toBeNull();
      expect(processLocallyMutated).toBe(false);
      expect("processLocally" in rec).toBe(true);
      expect(rec.processLocally).toBe(false);
      expect(rec.continuous).toBe(false);

      rec.onresult?.(
        Object.assign(new Event("result"), {
          resultIndex: 0,
          results: {
            length: 3,
            0: { isFinal: true, length: 1, 0: { transcript: "check" } },
            1: { isFinal: true, length: 1, 0: { transcript: "check nose" } },
            2: {
              isFinal: true,
              length: 1,
              0: { transcript: "check nose tire" }
            }
          }
        })
      );

      vi.advanceTimersByTime(450);
      dispatchPointer(btn, "pointerup");

      expect(processLocallyMutated).toBe(false);
      expect(finals).toEqual(["CHECK NOSE TIRE"]);
      unbind();
    } finally {
      delete (window as Window & { SpeechRecognition?: unknown })
        .SpeechRecognition;
      Object.defineProperty(navigator, "userAgent", {
        value: origUa,
        configurable: true
      });
    }
  });

  it("Q20.3: replaces revised Android interim prefixes in mergeSpeechSegments and guards Android rec.onend while button is still held", () => {
    expect(
      mergeSpeechSegments(
        ["check", "check left", "check right main tire"],
        true
      )
    ).toBe("check right main tire");
    expect(
      mergeSpeechSegments(["inspect", "inspecting nose gear"], true)
    ).toBe("inspecting nose gear");

    const origUa = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      value:
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      configurable: true
    });

    try {
      const btn = document.createElement("button");
      document.body.appendChild(btn);
      const finals: string[] = [];

      const unbind = bindHoldToDictate({
        button: btn,
        idleLabel: "HOLD: VOICE → NOTE",
        context: "notepad",
        onFinalTranscript: (f) => finals.push(f)
      });

      dispatchPointer(btn, "pointerdown");
      const firstRec = MockSpeechRecognition.instances[0]!;
      expect(firstRec.continuous).toBe(false);

      firstRec.emitTranscript("check left brake", true);
      vi.advanceTimersByTime(450);

      // Android pauses mid-hold and fires onend BEFORE thumb release -> must NOT finalize early!
      firstRec.emitEnd();
      expect(finals).toEqual([]);
      expect(btn.classList.contains("recording")).toBe(true);

      const secondRec = MockSpeechRecognition.instances[1]!;
      expect(secondRec).toBeDefined();
      secondRec.emitTranscript("replace wear pin", true);

      dispatchPointer(btn, "pointerup");
      secondRec.emitEnd();

      expect(finals).toEqual(["CHECK LEFT BRAKE REPLACE WEAR PIN"]);
      unbind();
    } finally {
      Object.defineProperty(navigator, "userAgent", {
        value: origUa,
        configurable: true
      });
    }
  });

  it("Q34.2: scopes contextmenu suppression (+ teardown), rejects ev.button !== 0, aborts on window blur & mid-hold lostpointercapture while preserving post-pointerup finalizing, and ignores ev.repeat", () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);
    const finals: string[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad",
      onFinalTranscript: (f) => finals.push(f)
    });

    const btnCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    btn.dispatchEvent(btnCtx);
    expect(btnCtx.defaultPrevented).toBe(true);
    const bodyCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(bodyCtx);
    expect(bodyCtx.defaultPrevented).toBe(false);

    // Non-primary pointerdown buttons rejected
    for (const badBtn of [-1, 1, 2]) {
      const ev = new Event("pointerdown", { bubbles: true, cancelable: true });
      Object.assign(ev, { pointerId: 1, button: badBtn, clientX: 20, clientY: 20 });
      btn.dispatchEvent(ev);
      expect(btn.classList.contains("recording")).toBe(false);
    }

    // Keyboard ev.repeat ignored
    btn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", repeat: true, bubbles: true, cancelable: true }));
    expect(btn.classList.contains("recording")).toBe(false);

    // window blur aborts active dictation and closes Stage 1 HUD
    dispatchPointer(btn, "pointerdown");
    const recBlur = MockSpeechRecognition.instances[0]!;
    recBlur.emitTranscript("left main tire");
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).not.toBeNull();
    window.dispatchEvent(new Event("blur"));
    expect(recBlur.aborted).toBe(true);
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();
    expect(finals).toEqual([]);

    // Mid-hold lostpointercapture aborts cleanly
    dispatchPointer(btn, "pointerdown");
    const recLost = MockSpeechRecognition.instances[1]!;
    recLost.emitTranscript("right main tire");
    dispatchPointer(btn, "lostpointercapture");
    expect(recLost.aborted).toBe(true);
    expect(finals).toEqual([]);

    // Normal pointerup followed by browser's implicit post-release lostpointercapture MUST NOT abort finalizing!
    dispatchPointer(btn, "pointerdown");
    const recNormal = MockSpeechRecognition.instances[2]!;
    recNormal.emitTranscript("nose gear strut");
    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup");
    dispatchPointer(btn, "lostpointercapture");
    recNormal.emitEnd();
    expect(finals).toEqual(["NOSE GEAR STRUT"]);

    unbind();
    const afterCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    btn.dispatchEvent(afterCtx);
    expect(afterCtx.defaultPrevented).toBe(false);
  });
});
