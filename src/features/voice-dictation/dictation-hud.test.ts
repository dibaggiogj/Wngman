import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindHoldToDictate,
  DICTATION_HUD_ROOT_ID,
  resetVoiceDictationStateForTests,
  SPEECH_SLIDE_CANCEL_PX,
  SPEECH_STAGE1_REVEAL_DELAY_MS,
  type DictationLotoDraft,
  type SpeechRecognitionLike
} from "@features/voice-dictation/hold-to-dictate";
import { onAppEvent } from "@shared/lib/events";
import { closeTopModal } from "@shared/ui/toast-modal";

class HudMockSpeechRecognition
  extends EventTarget
  implements SpeechRecognitionLike
{
  static instances: HudMockSpeechRecognition[] = [];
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
  aborted = false;

  constructor() {
    super();
    HudMockSpeechRecognition.instances.push(this);
  }

  start(): void {
    this.onstart?.();
  }

  stop(): void {}

  abort(): void {
    this.aborted = true;
  }

  emitTranscript(text: string): void {
    this.onresult?.(
      Object.assign(new Event("result"), {
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: false, length: 1, 0: { transcript: text } }
        }
      })
    );
  }

  emitEnd(): void {
    this.onend?.();
  }
}

function dispatchPointer(
  el: HTMLElement,
  type: string,
  init: { clientX?: number; clientY?: number } = {}
): void {
  const ev = new Event(type, {
    bubbles: true,
    cancelable: true
  }) as PointerEvent;
  Object.defineProperty(ev, "pointerId", { value: 1 });
  Object.defineProperty(ev, "button", { value: 0 });
  Object.defineProperty(ev, "clientX", { value: init.clientX ?? 20 });
  Object.defineProperty(ev, "clientY", { value: init.clientY ?? 20 });
  el.dispatchEvent(ev);
}

describe("Q12.8 — Zero-Shift Two-Stage Floating Dictation HUD (Stage 1 Live Readout & Stage 2 Review / Edit / Confirm)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    HudMockSpeechRecognition.instances = [];
    resetVoiceDictationStateForTests();
    document.body.innerHTML = "";
    (
      window as Window & { webkitSpeechRecognition?: unknown }
    ).webkitSpeechRecognition = HudMockSpeechRecognition;
  });

  afterEach(() => {
    resetVoiceDictationStateForTests();
    vi.useRealTimers();
    delete (window as Window & { webkitSpeechRecognition?: unknown })
      .webkitSpeechRecognition;
  });

  it("mounts fixed Stage 1 HUD, flips to red RELEASE TO CANCEL at >= 60px drag, closes immediately on release, and blocks ghost clicks", () => {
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

    document.body.append(btn, adjacentSendBtn);
    const events: boolean[] = [];
    const unsubEvt = onAppEvent("voice_dictation_active", ({ active }) =>
      events.push(active)
    );
    const sentChats: string[] = [];
    let cancelled = 0;

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → CHAT",
      iconOnly: true,
      context: "chat",
      reviewConfig: {
        mode: "chat",
        onSendChat: (t) => {
          sentChats.push(t);
          return true;
        }
      },
      onCancelTranscript: () => {
        cancelled += 1;
      }
    });

    dispatchPointer(btn, "pointerdown", { clientX: 222, clientY: 122 });
    const hud = document.getElementById(DICTATION_HUD_ROOT_ID)!;
    expect(hud.classList.contains("is-stage1")).toBe(true);
    expect(hud.classList.contains("is-reveal-pending")).toBe(true);

    vi.advanceTimersByTime(SPEECH_STAGE1_REVEAL_DELAY_MS + 10);
    expect(hud.classList.contains("is-reveal-pending")).toBe(false);

    const rec = HudMockSpeechRecognition.instances[0]!;
    rec.emitTranscript("ready for pushback");
    expect(hud.querySelector(".dictation-hud-status")?.textContent).toBe(
      "LISTENING..."
    );
    expect(hud.querySelector(".dictation-hud-live-text")?.textContent).toBe(
      "READY FOR PUSHBACK"
    );

    dispatchPointer(btn, "pointermove", { clientX: 182, clientY: 122 });
    expect(hud.classList.contains("is-cancel-armed")).toBe(false);

    dispatchPointer(btn, "pointermove", {
      clientX: 222 - SPEECH_SLIDE_CANCEL_PX - 6,
      clientY: 122
    });
    expect(hud.classList.contains("is-cancel-armed")).toBe(true);
    expect(hud.querySelector(".dictation-hud-status")?.textContent).toBe(
      "RELEASE TO CANCEL"
    );
    expect(btn.getAttribute("aria-label")).toBe("RELEASE TO CANCEL");

    vi.advanceTimersByTime(300);
    dispatchPointer(btn, "pointerup", {
      clientX: 222 - SPEECH_SLIDE_CANCEL_PX - 6,
      clientY: 122
    });

    adjacentSendBtn.click();
    expect(adjacentClicks).toBe(0);
    expect(rec.aborted).toBe(true);
    expect(cancelled).toBe(1);
    expect(sentChats).toEqual([]);
    expect(events).toEqual([true, false]);
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();

    unsubEvt();
    unbind();
  });

  it("reverses slide-to-cancel cleanly, resumes audio before Stage 2 confirm, opens Stage 2 unfocused, ignores stray backdrop taps, and commits edited NOTE", async () => {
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
    document.body.appendChild(btn);

    const events: boolean[] = [];
    const unsubEvt = onAppEvent("voice_dictation_active", ({ active }) =>
      events.push(active)
    );
    const addedNotes: string[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad",
      reviewConfig: {
        mode: "notepad",
        onConfirmNote: (edited) => {
          addedNotes.push(edited);
        }
      }
    });

    dispatchPointer(btn, "pointerdown", { clientX: 240, clientY: 122 });
    const rec = HudMockSpeechRecognition.instances[0]!;
    rec.emitTranscript("inspect radome latch");

    dispatchPointer(btn, "pointermove", { clientX: 60, clientY: 122 });
    const hud = document.getElementById(DICTATION_HUD_ROOT_ID)!;
    expect(hud.classList.contains("is-cancel-armed")).toBe(true);

    dispatchPointer(btn, "pointermove", { clientX: 130, clientY: 122 });
    expect(hud.classList.contains("is-cancel-armed")).toBe(false);
    expect(hud.querySelector(".dictation-hud-status")?.textContent).toBe(
      "LISTENING..."
    );

    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup", { clientX: 130, clientY: 122 });
    expect(hud.classList.contains("is-stage2")).toBe(true);
    expect(hud.classList.contains("is-finalizing")).toBe(true);

    rec.emitEnd();
    expect(events).toEqual([true, false]);

    await vi.dynamicImportSettled();

    const textarea = document.getElementById(
      "dictation-hud-textarea"
    ) as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    expect(textarea.value).toBe("INSPECT RADOME LATCH");
    expect(document.activeElement).not.toBe(textarea);

    hud.click();
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).not.toBeNull();

    textarea.value = "inspect radome latches #1 & #2";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("btn-dictation-hud-confirm")!.click();

    expect(addedNotes).toEqual(["INSPECT RADOME LATCHES #1 & #2"]);
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();

    unsubEvt();
    unbind();
  });

  it("auto-closes Stage 2 with calm 'NO SPEECH DETECTED' toast when finalized transcript is empty/whitespace", async () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → NOTE",
      context: "notepad",
      reviewConfig: { mode: "notepad", onConfirmNote: () => {} }
    });

    dispatchPointer(btn, "pointerdown");
    const rec = HudMockSpeechRecognition.instances[0]!;
    rec.emitTranscript("   ");
    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup");
    rec.emitEnd();
    await vi.dynamicImportSettled();

    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();
    expect(document.getElementById("downlock-toast")?.textContent).toBe(
      "NO SPEECH DETECTED"
    );
    unbind();
  });

  it("pre-fills LOTO PANEL / GRID / DESCRIPTION (zero 'FLT DECK' false default) and submits edited PANEL 'P8-2' -> 'P18-2' on ADD LOTO", async () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);
    const confirmedLoto: DictationLotoDraft[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → LOTO",
      context: "loto",
      reviewConfig: {
        mode: "loto",
        getFleet: () => "737-800",
        onConfirmLoto: (draft) => {
          confirmedLoto.push(draft);
        }
      }
    });

    dispatchPointer(btn, "pointerdown");
    const rec1 = HudMockSpeechRecognition.instances[0]!;
    rec1.emitTranscript("P8 dash 2 bravo 5 weather radar");
    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup");
    rec1.emitEnd();
    await vi.dynamicImportSettled();

    const panelInput = document.getElementById(
      "dictation-hud-loto-panel"
    ) as HTMLInputElement;
    const gridInput = document.getElementById(
      "dictation-hud-loto-grid"
    ) as HTMLInputElement;
    const descInput = document.getElementById(
      "dictation-hud-loto-desc"
    ) as HTMLInputElement;

    expect(panelInput.value).toBe("P8-2");
    expect(gridInput.value).toBe("B5");
    expect(descInput.value).toBe("WEATHER RADAR");
    expect(document.activeElement).not.toBe(panelInput);
    expect(document.activeElement).not.toBe(gridInput);
    expect(document.activeElement).not.toBe(descInput);

    panelInput.value = "p18-2";
    panelInput.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("btn-dictation-hud-confirm")!.click();

    expect(confirmedLoto).toEqual([
      {
        type: "cb",
        panel: "P18-2",
        gridLoc: "B5",
        description: "WEATHER RADAR"
      }
    ]);

    dispatchPointer(btn, "pointerdown");
    const rec2 = HudMockSpeechRecognition.instances[1]!;
    rec2.emitTranscript("gear downlock pin installed");
    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup");
    rec2.emitEnd();
    await vi.dynamicImportSettled();

    expect(
      (document.getElementById("dictation-hud-loto-panel") as HTMLInputElement)
        .value
    ).toBe("");
    expect(
      (document.getElementById("dictation-hud-loto-grid") as HTMLInputElement)
        .value
    ).toBe("");
    expect(
      (document.getElementById("dictation-hud-loto-desc") as HTMLInputElement)
        .value
    ).toBe("GEAR DOWNLOCK PIN");
    document.getElementById("btn-dictation-hud-cancel")!.click();
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();
    expect(confirmedLoto).toHaveLength(1);

    unbind();
  });

  it("guards Stage 2 CREW COMMS SEND CHAT when room WebSocket disconnects and supports Escape / Device Back dismissal", async () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);
    let wsOnline = true;
    const onlineListeners = new Set<() => void>();
    const sentChats: string[] = [];

    const unbind = bindHoldToDictate({
      button: btn,
      idleLabel: "HOLD: VOICE → CHAT",
      context: "chat",
      reviewConfig: {
        mode: "chat",
        isOnline: () => wsOnline,
        subscribeOnlineChange: (fn) => {
          onlineListeners.add(fn);
          return () => onlineListeners.delete(fn);
        },
        onSendChat: (txt) => {
          if (!wsOnline) return false;
          sentChats.push(txt);
          return true;
        }
      }
    });

    dispatchPointer(btn, "pointerdown");
    const rec1 = HudMockSpeechRecognition.instances[0]!;
    rec1.emitTranscript("hydraulics pressurized");
    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup");
    rec1.emitEnd();
    await vi.dynamicImportSettled();

    const confirmBtn = document.getElementById(
      "btn-dictation-hud-confirm"
    ) as HTMLButtonElement;
    const banner = document.getElementById("dictation-hud-offline-banner")!;
    expect(confirmBtn.textContent).toBe("SEND CHAT");
    expect(confirmBtn.disabled).toBe(false);
    expect(banner.classList.contains("hidden")).toBe(true);

    wsOnline = false;
    onlineListeners.forEach((fn) => fn());
    expect(confirmBtn.disabled).toBe(true);
    expect(banner.classList.contains("hidden")).toBe(false);
    expect(banner.textContent).not.toContain("—");
    expect(
      banner.querySelector(".dictation-hud-offline-primary")?.textContent
    ).toBe("ROOM OFFLINE");
    expect(
      banner.querySelector(".dictation-hud-offline-sub")?.textContent
    ).toBe("RECONNECT TO SEND CHAT");

    wsOnline = true;
    onlineListeners.forEach((fn) => fn());
    expect(confirmBtn.disabled).toBe(false);
    expect(banner.classList.contains("hidden")).toBe(true);
    confirmBtn.click();
    expect(sentChats).toEqual(["HYDRAULICS PRESSURIZED"]);
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();

    dispatchPointer(btn, "pointerdown");
    const rec2 = HudMockSpeechRecognition.instances[1]!;
    rec2.emitTranscript("discard via back");
    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup");
    rec2.emitEnd();
    await vi.dynamicImportSettled();
    expect(closeTopModal()).toBe(true);
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();

    dispatchPointer(btn, "pointerdown");
    const rec3 = HudMockSpeechRecognition.instances[2]!;
    rec3.emitTranscript("discard via escape");
    vi.advanceTimersByTime(450);
    dispatchPointer(btn, "pointerup");
    rec3.emitEnd();
    await vi.dynamicImportSettled();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    expect(document.getElementById(DICTATION_HUD_ROOT_ID)).toBeNull();
    expect(sentChats).toEqual(["HYDRAULICS PRESSURIZED"]);

    unbind();
  });
});
