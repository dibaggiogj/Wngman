import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindHoldToDictate,
  createVoiceInterimStrip,
  resetVoiceDictationStateForTests,
  SPEECH_FINALIZE_FALLBACK_MS,
  SPEECH_SHORT_TAP_GUARD_MS,
  SPEECH_SLIDE_CANCEL_PX,
  SPEECH_STARTUP_WATCHDOG_MS,
  type SpeechRecognitionLike
} from "@features/voice-dictation/hold-to-dictate";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";

class MockSpeechRecognition extends EventTarget implements SpeechRecognitionLike {
  static instances: MockSpeechRecognition[] = [];
  static exposeProcessLocally = true;
  static hangOnStart = false;

  lang = "en-US";
  continuous = true;
  interimResults = true;
  maxAlternatives = 1;
  processLocally?: boolean;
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
    if (MockSpeechRecognition.exposeProcessLocally) {
      this.processLocally = false;
    } else {
      delete (this as Partial<MockSpeechRecognition>).processLocally;
    }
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
  init: { pointerId?: number; button?: number; clientX?: number; clientY?: number } = {}
): void {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "button", { value: init.button ?? 0 });
  Object.defineProperty(ev, "clientX", { value: init.clientX ?? 20 });
  Object.defineProperty(ev, "clientY", { value: init.clientY ?? 20 });
  el.dispatchEvent(ev);
}

describe("Q12.1 Voice-to-Text Capture Reliability, iPadOS Watchdog & Local Mode", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockSpeechRecognition.instances = [];
    MockSpeechRecognition.exposeProcessLocally = true;
    MockSpeechRecognition.hangOnStart = false;
    resetVoiceDictationStateForTests();
    document.body.innerHTML = "";
    (window as Window & { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition =
      MockSpeechRecognition;
  });

  afterEach(() => {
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
    // Not prematurely committed at 220ms before onend
    vi.advanceTimersByTime(550);
    expect(finals).toEqual([]);

    // Tail words arrive right before onend (>550ms after thumb release)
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

  it("blocks < 350ms short taps with 'HOLD BUTTON DOWN WHILE SPEAKING' toast and discards empty/junk speech", () => {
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
    rec.emitTranscript("uh");
    vi.advanceTimersByTime(SPEECH_SHORT_TAP_GUARD_MS - 50);
    dispatchPointer(btn, "pointerup");

    expect(rec.aborted).toBe(true);
    expect(finals).toEqual([]);
    expect(document.getElementById("wngman-toast")?.textContent).toBe(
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
      context: "notepad",
      onFinalTranscript: () => {}
    });

    dispatchPointer(btn, "pointerdown");
    const rec = MockSpeechRecognition.instances[0]!;
    expect(btn.classList.contains("recording")).toBe(true);
    expect(events).toEqual([true]);

    vi.advanceTimersByTime(SPEECH_STARTUP_WATCHDOG_MS);
    expect(rec.aborted).toBe(true);
    expect(btn.classList.contains("recording")).toBe(false);
    expect(events).toEqual([true, false]);
    expect(document.getElementById("wngman-toast")?.textContent).toContain(
      "VOICE CAPTURE TIMED OUT"
    );

    unsubEvt();
    unbind();
  });

  it("surfaces calm hangar offline toast on network error, pauses only active unmuted audio, and aborts on pointercancel/navigate/modal-close", () => {
    MockSpeechRecognition.exposeProcessLocally = false;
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
    const playSpy = vi.spyOn(playingAudio, "play").mockImplementation(async () => {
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

    // 1. Network error -> calm offline toast + safe audio resume without touching muted audio
    dispatchPointer(btn, "pointerdown");
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(mutedPauseSpy).not.toHaveBeenCalled();

    MockSpeechRecognition.instances[0]!.emitError("network");
    expect(document.getElementById("wngman-toast")?.textContent).toBe(
      "VOICE DICTATION OFFLINE — USE KEYBOARD OR RETRY WITH SIGNAL"
    );
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(mutedPlaySpy).not.toHaveBeenCalled();
    expect(mutedAudio.muted).toBe(true);

    // 2. pointercancel -> aborts without committing
    dispatchPointer(btn, "pointerdown");
    MockSpeechRecognition.instances[1]!.emitTranscript("partial note");
    vi.advanceTimersByTime(500);
    dispatchPointer(btn, "pointercancel");
    expect(MockSpeechRecognition.instances[1]!.aborted).toBe(true);
    expect(finals).toEqual([]);

    // 3. SPA navigate -> aborts active session
    dispatchPointer(btn, "pointerdown");
    MockSpeechRecognition.instances[2]!.emitTranscript("navigated away");
    emitAppEvent("navigate", { page: "library" });
    expect(MockSpeechRecognition.instances[2]!.aborted).toBe(true);
    expect(finals).toEqual([]);

    // 4. Button removed from DOM (modal close) -> aborts without committing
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

      // Simulate cumulative Android chunks
      rec.onresult?.(
        Object.assign(new Event("result"), {
          resultIndex: 0,
          results: {
            length: 3,
            0: { isFinal: true, length: 1, 0: { transcript: "check" } },
            1: { isFinal: true, length: 1, 0: { transcript: "check nose" } },
            2: { isFinal: true, length: 1, 0: { transcript: "check nose tire" } }
          }
        })
      );

      vi.advanceTimersByTime(450);
      dispatchPointer(btn, "pointerup");

      expect(processLocallyMutated).toBe(false);
      expect(finals).toEqual(["CHECK NOSE TIRE"]);
      unbind();
    } finally {
      delete (window as Window & { SpeechRecognition?: unknown }).SpeechRecognition;
      Object.defineProperty(navigator, "userAgent", {
        value: origUa,
        configurable: true
      });
    }
  });
});

describe("Q12.2 Live Interim Amber Strip & Reversible >= 60px Slide-to-Cancel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockSpeechRecognition.instances = [];
    MockSpeechRecognition.exposeProcessLocally = true;
    MockSpeechRecognition.hangOnStart = false;
    resetVoiceDictationStateForTests();
    document.body.innerHTML = "";
    (window as Window & { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition =
      MockSpeechRecognition;
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as Window & { webkitSpeechRecognition?: unknown })
      .webkitSpeechRecognition;
  });

  it("updates full-width interim strip live, flips to red 'RELEASE TO CANCEL' at >= 60px drag, discards on release, and blocks adjacent ghost clicks", () => {
    const strip = createVoiceInterimStrip();
    const btn = document.createElement("button");
    const adjacentSendBtn = document.createElement("button");
    let adjacentClicks = 0;
    adjacentSendBtn.addEventListener("click", () => {
      adjacentClicks += 1;
    });

    vi.spyOn(btn, "getBoundingClientRect").mockReturnValue({
      x: 200,
      y: 100,
      left: 200,
      right: 244,
      top: 100,
      bottom: 144,
      width: 44,
      height: 44,
      toJSON: () => ({})
    });

    document.body.append(strip, btn, adjacentSendBtn);
    const finals: string[] = [];
    let cancelled = 0;

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → CHAT",
      iconOnly: true,
      context: "chat",
      interimStripEl: strip,
      onCancelTranscript: () => {
        cancelled += 1;
      },
      onFinalTranscript: (f) => finals.push(f)
    });

    expect(strip.classList.contains("hidden")).toBe(true);

    dispatchPointer(btn, "pointerdown", { clientX: 222, clientY: 122 });
    expect(strip.classList.contains("hidden")).toBe(false);
    expect(strip.classList.contains("is-cancel-armed")).toBe(false);

    const rec = MockSpeechRecognition.instances[0]!;
    rec.emitTranscript("ready for pushback");
    expect(strip.textContent).toBe("READY FOR PUSHBACK");

    // Drag 40px (< 60px dead zone) -> stays in normal amber dictation
    dispatchPointer(btn, "pointermove", { clientX: 182, clientY: 122 });
    expect(strip.classList.contains("is-cancel-armed")).toBe(false);
    expect(strip.textContent).toBe("READY FOR PUSHBACK");

    // Drag >= 60px away -> flips to high-contrast red RELEASE TO CANCEL
    dispatchPointer(btn, "pointermove", {
      clientX: 222 - SPEECH_SLIDE_CANCEL_PX - 5,
      clientY: 122
    });
    expect(strip.classList.contains("is-cancel-armed")).toBe(true);
    expect(btn.classList.contains("is-cancel-armed")).toBe(true);
    expect(strip.textContent).toBe("RELEASE TO CANCEL");
    expect(btn.getAttribute("aria-label")).toBe("RELEASE TO CANCEL");

    vi.advanceTimersByTime(500);
    dispatchPointer(btn, "pointerup", {
      clientX: 222 - SPEECH_SLIDE_CANCEL_PX - 5,
      clientY: 122
    });

    // Trailing ghost click over adjacent SEND/+ button is suppressed
    adjacentSendBtn.click();
    expect(adjacentClicks).toBe(0);

    expect(rec.aborted).toBe(true);
    expect(cancelled).toBe(1);
    expect(finals).toEqual([]);
    expect(strip.classList.contains("hidden")).toBe(true);

    vi.advanceTimersByTime(400);
    unbind();
  });

  it("reverses 'RELEASE TO CANCEL' cleanly when thumb slides back onto the button before release", () => {
    const strip = createVoiceInterimStrip();
    const btn = document.createElement("button");
    vi.spyOn(btn, "getBoundingClientRect").mockReturnValue({
      x: 100,
      y: 100,
      left: 100,
      right: 260,
      top: 100,
      bottom: 144,
      width: 160,
      height: 44,
      toJSON: () => ({})
    });
    document.body.append(strip, btn);
    const finals: string[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad",
      interimStripEl: strip,
      onFinalTranscript: (f) => finals.push(f)
    });

    dispatchPointer(btn, "pointerdown", { clientX: 240, clientY: 122 });
    const rec = MockSpeechRecognition.instances[0]!;
    rec.emitTranscript("inspect radome latches");
    expect(strip.textContent).toBe("INSPECT RADOME LATCHES");

    // Drag outside >= 60px -> cancel armed
    dispatchPointer(btn, "pointermove", { clientX: 60, clientY: 122 });
    expect(strip.classList.contains("is-cancel-armed")).toBe(true);
    expect(strip.textContent).toBe("RELEASE TO CANCEL");
    expect(btn.textContent).toBe("RELEASE TO CANCEL");

    // Slide back onto the left side of the button (x=120 inside [100..260]) -> reverses cleanly
    dispatchPointer(btn, "pointermove", { clientX: 120, clientY: 122 });
    expect(strip.classList.contains("is-cancel-armed")).toBe(false);
    expect(btn.classList.contains("is-cancel-armed")).toBe(false);
    expect(strip.textContent).toBe("INSPECT RADOME LATCHES");

    vi.advanceTimersByTime(500);
    dispatchPointer(btn, "pointerup", { clientX: 120, clientY: 122 });
    rec.emitEnd();

    expect(finals).toEqual(["INSPECT RADOME LATCHES"]);
    expect(strip.classList.contains("hidden")).toBe(true);
    unbind();
  });
});
