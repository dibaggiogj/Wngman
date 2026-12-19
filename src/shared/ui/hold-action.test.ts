import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import {
  bindHoldAction,
  HOLD_MOVE_CANCEL_PX,
  resetHoldPointerTracking
} from "@shared/ui/hold-action";

function firePointer(
  target: EventTarget,
  type: string,
  init: { pointerId?: number; button?: number; clientX?: number; clientY?: number } = {}
): void {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "button", { value: init.button ?? 0 });
  Object.defineProperty(ev, "clientX", { value: init.clientX ?? 50 });
  Object.defineProperty(ev, "clientY", { value: init.clientY ?? 50 });
  target.dispatchEvent(ev);
}

describe("Q12.6 Shared bindHoldAction() & HOLD_CONFIRM_MS = 700 Helper", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetHoldPointerTracking();
    document.body.innerHTML = "";
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exposes HOLD_CONFIRM_MS = 700 and fires short-tap cue (< 700ms) without confirming", () => {
    expect(HOLD_CONFIRM_MS).toBe(700);
    const btn = document.createElement("button");
    const fill = document.createElement("span");
    btn.appendChild(fill);
    document.body.appendChild(btn);

    let completed = 0;
    let shortCues = 0;

    const unbind = bindHoldAction({
      button: btn,
      fillEl: fill,
      onShortRelease: () => {
        shortCues += 1;
      },
      onComplete: () => {
        completed += 1;
      }
    });

    firePointer(btn, "pointerdown", { clientX: 40, clientY: 40 });
    expect(btn.classList.contains("is-holding")).toBe(true);
    expect(fill.style.width).toBe("100%");

    vi.advanceTimersByTime(HOLD_CONFIRM_MS - 120);
    firePointer(btn, "pointerup", { clientX: 42, clientY: 41 });

    expect(shortCues).toBe(1);
    expect(completed).toBe(0);
    expect(btn.classList.contains("is-holding")).toBe(false);
    expect(fill.style.width).toBe("0%");

    // Advance past 700ms to prove timer was cleared on early release
    vi.advanceTimersByTime(300);
    expect(completed).toBe(0);
    unbind();
  });

  it("cancels cleanly when dragged/brushed > 12px without confirming", () => {
    const btn = document.createElement("button");
    const fill = document.createElement("span");
    document.body.append(btn, fill);

    let completed = 0;
    let dragCancels = 0;
    let shortCues = 0;

    const unbind = bindHoldAction({
      button: btn,
      fillEl: fill,
      onShortRelease: () => {
        shortCues += 1;
      },
      onDragCancel: () => {
        dragCancels += 1;
      },
      onComplete: () => {
        completed += 1;
      }
    });

    firePointer(btn, "pointerdown", { clientX: 100, clientY: 100 });
    // Small 8px micro-wobble stays active
    firePointer(btn, "pointermove", { clientX: 108, clientY: 100 });
    expect(btn.classList.contains("is-holding")).toBe(true);

    // > 12px brush/drag cancels immediately
    firePointer(btn, "pointermove", {
      clientX: 100 + HOLD_MOVE_CANCEL_PX + 3,
      clientY: 100
    });
    expect(dragCancels).toBe(1);
    expect(btn.classList.contains("is-holding")).toBe(false);
    expect(fill.style.width).toBe("0%");

    vi.advanceTimersByTime(HOLD_CONFIRM_MS + 100);
    firePointer(btn, "pointerup", { clientX: 120, clientY: 100 });
    expect(completed).toBe(0);
    expect(shortCues).toBe(0);
    unbind();
  });

  it("tears down active timers cleanly on pointercancel and visibilitychange -> hidden", () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);

    let completed = 0;
    let cancels = 0;

    const unbind = bindHoldAction({
      button: btn,
      onCancel: () => {
        cancels += 1;
      },
      onComplete: () => {
        completed += 1;
      }
    });

    // 1. pointercancel
    firePointer(btn, "pointerdown");
    vi.advanceTimersByTime(300);
    firePointer(btn, "pointercancel");
    vi.advanceTimersByTime(600);
    expect(cancels).toBe(1);
    expect(completed).toBe(0);

    // 2. visibilitychange -> hidden
    firePointer(btn, "pointerdown");
    vi.advanceTimersByTime(300);
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true
    });
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(600);
    expect(cancels).toBe(2);
    expect(completed).toBe(0);

    unbind();
  });

  it("confirms cleanly after a steady 700ms hold", () => {
    const btn = document.createElement("button");
    const fill = document.createElement("span");
    document.body.append(btn, fill);

    let completed = 0;
    let shortCues = 0;

    const unbind = bindHoldAction({
      button: btn,
      fillEl: fill,
      onShortRelease: () => {
        shortCues += 1;
      },
      onComplete: () => {
        completed += 1;
      }
    });

    firePointer(btn, "pointerdown", { clientX: 50, clientY: 50 });
    vi.advanceTimersByTime(HOLD_CONFIRM_MS - 5);
    expect(completed).toBe(0);

    vi.advanceTimersByTime(5);
    expect(completed).toBe(1);
    expect(btn.classList.contains("is-holding")).toBe(false);
    expect(fill.style.width).toBe("0%");

    // Releasing finger after completion does NOT trigger onShortRelease or double-confirm
    firePointer(btn, "pointerup", { clientX: 50, clientY: 50 });
    expect(shortCues).toBe(0);
    expect(completed).toBe(1);

    unbind();
  });

  it("cancels immediately on multi-touch / palm contact (activePointers > 1) both mid-hold and pre-hold", () => {
    const btn = document.createElement("button");
    const fill = document.createElement("span");
    document.body.append(btn, fill);

    let completed = 0;
    let cancels = 0;

    const unbind = bindHoldAction({
      button: btn,
      fillEl: fill,
      onCancel: () => {
        cancels += 1;
      },
      onComplete: () => {
        completed += 1;
      }
    });

    // 1. Mid-hold palm touch (second pointerId touches down while holding)
    firePointer(btn, "pointerdown", { pointerId: 1, clientX: 50, clientY: 50 });
    expect(btn.classList.contains("is-holding")).toBe(true);
    vi.advanceTimersByTime(300);

    firePointer(document.body, "pointerdown", { pointerId: 2, clientX: 200, clientY: 200 });
    expect(btn.classList.contains("is-holding")).toBe(false);
    expect(fill.style.width).toBe("0%");
    expect(cancels).toBe(1);

    vi.advanceTimersByTime(500);
    expect(completed).toBe(0);
    firePointer(btn, "pointerup", { pointerId: 1 });
    firePointer(document.body, "pointerup", { pointerId: 2 });

    // 2. Resting palm already touching screen before finger touches hold button
    firePointer(document.body, "pointerdown", { pointerId: 10, clientX: 10, clientY: 10 });
    firePointer(btn, "pointerdown", { pointerId: 11, clientX: 50, clientY: 50 });
    expect(btn.classList.contains("is-holding")).toBe(false);
    expect(cancels).toBe(2);

    vi.advanceTimersByTime(HOLD_CONFIRM_MS + 100);
    expect(completed).toBe(0);
    firePointer(document.body, "pointerup", { pointerId: 10 });
    firePointer(btn, "pointerup", { pointerId: 11 });

    unbind();
  });

  it("Q34.2: scopes contextmenu suppression strictly to button (+ teardown), blocks ev.button !== 0, cancels on connected lostpointercapture & window blur, and supports non-repeating Space/Enter hold", () => {
    const btn = document.createElement("button");
    document.body.appendChild(btn);

    let completed = 0;
    let shortCues = 0;
    let cancels = 0;

    const unbind = bindHoldAction({
      button: btn,
      onShortRelease: () => {
        shortCues += 1;
      },
      onCancel: () => {
        cancels += 1;
      },
      onComplete: () => {
        completed += 1;
      }
    });

    // Scoped contextmenu suppression on trigger only (never document.body)
    const btnCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    btn.dispatchEvent(btnCtx);
    expect(btnCtx.defaultPrevented).toBe(true);
    const bodyCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(bodyCtx);
    expect(bodyCtx.defaultPrevented).toBe(false);

    // Non-primary pointer buttons (-1, 1, 2) rejected
    for (const badButton of [-1, 1, 2]) {
      firePointer(btn, "pointerdown", { button: badButton });
      expect(btn.classList.contains("is-holding")).toBe(false);
    }

    // Connected lostpointercapture cancels active hold unconditionally
    firePointer(btn, "pointerdown", { pointerId: 31 });
    expect(btn.classList.contains("is-holding")).toBe(true);
    firePointer(btn, "lostpointercapture", { pointerId: 31 });
    expect(btn.classList.contains("is-holding")).toBe(false);
    expect(cancels).toBe(1);
    vi.advanceTimersByTime(HOLD_CONFIRM_MS + 50);
    expect(completed).toBe(0);

    // window blur cancels active hold unconditionally
    firePointer(btn, "pointerdown", { pointerId: 32 });
    expect(btn.classList.contains("is-holding")).toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect(btn.classList.contains("is-holding")).toBe(false);
    expect(cancels).toBe(2);
    vi.advanceTimersByTime(HOLD_CONFIRM_MS + 50);
    expect(completed).toBe(0);

    // Keyboard Space/Enter: ignores ev.repeat, short release cues, full hold completes once
    btn.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", repeat: true, bubbles: true, cancelable: true })
    );
    expect(btn.classList.contains("is-holding")).toBe(false);

    btn.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", repeat: false, bubbles: true, cancelable: true })
    );
    expect(btn.classList.contains("is-holding")).toBe(true);
    vi.advanceTimersByTime(250);
    btn.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true }));
    expect(shortCues).toBe(1);
    expect(completed).toBe(0);

    btn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", repeat: false, bubbles: true, cancelable: true })
    );
    btn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true })
    );
    vi.advanceTimersByTime(HOLD_CONFIRM_MS + 10);
    expect(completed).toBe(1);

    // Teardown removes scoped contextmenu listener cleanly
    unbind();
    const afterCtx = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    btn.dispatchEvent(afterCtx);
    expect(afterCtx.defaultPrevented).toBe(false);
  });
});
