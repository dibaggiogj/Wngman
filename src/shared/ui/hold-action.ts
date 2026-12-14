import { HOLD_CONFIRM_MS } from "@shared/config/constants";

export const HOLD_MOVE_CANCEL_PX = 12;
const GHOST_CLICK_POST_UP_MS = 120;
const GHOST_CLICK_CEILING_MS = 2_500;

export interface HoldActionOptions {
  readonly button: HTMLButtonElement;
  readonly holdMs?: number;
  readonly moveCancelPx?: number;
  readonly fillEl?: HTMLElement;
  readonly canStart?: () => boolean;
  readonly onHoldStart?: () => void;
  readonly onShortRelease?: () => void;
  readonly onDragCancel?: () => void;
  readonly onCancel?: () => void;
  readonly onComplete: () => void;
}

const activeWindowPointers = new Set<number>();
const activeShieldTeardowns = new Set<() => void>();
let globalPointerTrackerBound = false;

function ensureGlobalPointerTracker(): void {
  if (globalPointerTrackerBound || typeof window === "undefined") return;
  globalPointerTrackerBound = true;

  window.addEventListener(
    "pointerdown",
    (ev: PointerEvent) => {
      if (ev.button === 0) activeWindowPointers.add(ev.pointerId ?? 0);
    },
    true
  );
  const removePtr = (ev: PointerEvent): void => {
    activeWindowPointers.delete(ev.pointerId ?? 0);
  };
  window.addEventListener("pointerup", removePtr, true);
  window.addEventListener("pointercancel", removePtr, true);
  window.addEventListener("blur", () => {
    activeWindowPointers.clear();
  });
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        activeWindowPointers.clear();
      }
    });
  }
}

export function resetHoldPointerTracking(): void {
  activeWindowPointers.clear();
  for (const teardown of Array.from(activeShieldTeardowns)) {
    teardown();
  }
  activeShieldTeardowns.clear();
}

/**
 * Arms a capture-phase ghost-click shield that stays active across `onComplete()`
 * (even when the mechanic holds their finger down > 700ms before lifting) until
 * `matching pointerup + 120ms`, bounded by a `2,500ms` safety ceiling.
 */
export function armHoldGhostClickShield(
  awaitPointerUpId: number | null = null
): void {
  if (typeof window === "undefined") return;

  let postUpTimer: ReturnType<typeof setTimeout> | null = null;
  let ceilingTimer: ReturnType<typeof setTimeout> | null = null;
  let cleaned = false;

  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    activeShieldTeardowns.delete(cleanup);
    if (postUpTimer !== null) {
      clearTimeout(postUpTimer);
      postUpTimer = null;
    }
    if (ceilingTimer !== null) {
      clearTimeout(ceilingTimer);
      ceilingTimer = null;
    }
    window.removeEventListener("click", blocker, true);
    window.removeEventListener("pointerup", onRelease, true);
    window.removeEventListener("pointercancel", onRelease, true);
    window.removeEventListener("pointerdown", cleanup, true);
  };

  const startPostUpCountdown = (): void => {
    if (cleaned || postUpTimer !== null) return;
    window.removeEventListener("pointerup", onRelease, true);
    window.removeEventListener("pointercancel", onRelease, true);
    // Any brand-new pointerdown after release belongs to a fresh tap, not the released hold.
    window.addEventListener("pointerdown", cleanup, true);
    postUpTimer = setTimeout(cleanup, GHOST_CLICK_POST_UP_MS);
  };

  function blocker(ev: MouseEvent): void {
    // Only swallow pointer-synthesized clicks (ev.detail > 0 or untrusted/post-hold click);
    // once swallowed, tear down the shield immediately so subsequent taps work normally.
    cleanup();
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  }

  function onRelease(ev: PointerEvent): void {
    if (
      awaitPointerUpId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== awaitPointerUpId
    ) {
      return;
    }
    startPostUpCountdown();
  }

  activeShieldTeardowns.add(cleanup);
  window.addEventListener("click", blocker, true);

  if (awaitPointerUpId !== null) {
    window.addEventListener("pointerup", onRelease, true);
    window.addEventListener("pointercancel", onRelease, true);
    ceilingTimer = setTimeout(cleanup, GHOST_CLICK_CEILING_MS);
  } else {
    startPostUpCountdown();
  }
}

export function bindDomListeners(
  bindings: readonly (readonly [
    EventTarget | null | undefined,
    string,
    EventListener
  ])[]
): () => void {
  for (const [el, evt, fn] of bindings) el?.addEventListener(evt, fn);
  return () => {
    for (const [el, evt, fn] of bindings) el?.removeEventListener(evt, fn);
  };
}

/**
 * Reusable press-and-hold confirmation controller (defaulting to global
 * `HOLD_CONFIRM_MS = 700`, `12px` drag/brush-cancel guard, and multi-touch
 * palm-cancel when `activePointers > 1`) with live visual fill feedback and
 * clean pointer/touch/visibility cancellation.
 */
export function bindHoldAction(options: HoldActionOptions): () => void {
  ensureGlobalPointerTracker();
  const { button, fillEl } = options;
  const holdMs = Math.max(100, options.holdMs ?? HOLD_CONFIRM_MS);
  const moveCancelPx = Math.max(4, options.moveCancelPx ?? HOLD_MOVE_CANCEL_PX);

  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let activePointerId: number | null = null;
  let holding = false;
  let keyboardHolding = false;
  let startX = 0;
  let startY = 0;

  const resetVisualAndTimer = (): void => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    holding = false;
    keyboardHolding = false;
    activePointerId = null;
    button.classList.remove("is-holding");
    if (fillEl) {
      fillEl.style.transition = "none";
      fillEl.style.width = "0%";
    }
  };

  function detachWindowListeners(): void {
    if (typeof window === "undefined") return;
    window.removeEventListener("pointerdown", onWindowPointerDown, true);
    window.removeEventListener("pointermove", onWindowMove);
    window.removeEventListener("pointerup", onWindowUp);
    window.removeEventListener("pointercancel", onWindowCancel);
  }

  function cancelActiveHold(
    reason: "short" | "drag" | "cancel",
    pointerAlreadyReleased = false
  ): void {
    if (!holding) return;
    const prevPtr = activePointerId;
    detachWindowListeners();
    resetVisualAndTimer();
    if (prevPtr !== null) {
      activeWindowPointers.delete(prevPtr);
    }
    if (reason === "drag") {
      armHoldGhostClickShield(pointerAlreadyReleased ? null : prevPtr);
      options.onDragCancel?.();
    } else if (reason === "short") {
      options.onShortRelease?.();
    } else {
      armHoldGhostClickShield(pointerAlreadyReleased ? null : prevPtr);
      options.onCancel?.();
    }
  }

  function onWindowPointerDown(ev: PointerEvent): void {
    if (!holding) return;
    const ptrId = ev.pointerId ?? 0;
    activeWindowPointers.add(ptrId);
    if (
      activeWindowPointers.size > 1 ||
      (activePointerId !== null && ptrId !== activePointerId)
    ) {
      cancelActiveHold("cancel", false);
    }
  }

  const matchesActivePtr = (ev: PointerEvent): boolean =>
    activePointerId === null ||
    ev.pointerId === undefined ||
    ev.pointerId === activePointerId;

  function onWindowMove(ev: PointerEvent): void {
    if (!holding) return;
    if (activeWindowPointers.size > 1) {
      cancelActiveHold("cancel", false);
      return;
    }
    if (!matchesActivePtr(ev)) return;
    const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
    if (dist > moveCancelPx) {
      cancelActiveHold("drag", false);
    }
  }

  function onWindowUp(ev: PointerEvent): void {
    activeWindowPointers.delete(ev.pointerId ?? 0);
    if (holding && matchesActivePtr(ev)) {
      cancelActiveHold("short", true);
    }
  }

  function onWindowCancel(ev: PointerEvent): void {
    activeWindowPointers.delete(ev.pointerId ?? 0);
    if (holding && matchesActivePtr(ev)) {
      cancelActiveHold("cancel", true);
    }
  }

  const onContextMenu = (ev: Event): void => {
    ev.preventDefault();
  };

  const armFillAndCompletionTimer = (): void => {
    button.classList.add("is-holding");
    if (fillEl) {
      fillEl.style.transition = "none";
      fillEl.style.width = "0%";
      void fillEl.offsetWidth;
      fillEl.style.transition = `width ${holdMs}ms linear`;
      fillEl.style.width = "100%";
    }
    options.onHoldStart?.();
    holdTimer = setTimeout(() => {
      if (!holding) return;
      if (!keyboardHolding && activeWindowPointers.size > 1) {
        cancelActiveHold("cancel", false);
        return;
      }
      const finishedPtr = activePointerId;
      const wasKeyboard = keyboardHolding;
      detachWindowListeners();
      resetVisualAndTimer();
      if (finishedPtr !== null) {
        activeWindowPointers.delete(finishedPtr);
      }
      armHoldGhostClickShield(wasKeyboard ? null : finishedPtr);
      if (!button.disabled && button.isConnected) {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          try {
            navigator.vibrate(20);
          } catch {
            // Ignore vibration permission blocks
          }
        }
        options.onComplete();
      }
    }, holdMs);
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (button.disabled || ev.button !== 0) return;
    const ptrId = ev.pointerId ?? 0;
    activeWindowPointers.add(ptrId);

    // Multi-touch / resting-palm guard (`activePointers > 1`)
    if (activeWindowPointers.size > 1 || holding) {
      ev.preventDefault();
      if (holding) {
        cancelActiveHold("cancel", false);
      } else {
        options.onCancel?.();
      }
      return;
    }

    if (options.canStart && !options.canStart()) {
      activeWindowPointers.delete(ptrId);
      return;
    }

    ev.preventDefault();
    detachWindowListeners();
    resetVisualAndTimer();

    holding = true;
    activePointerId = ptrId;
    startX = ev.clientX ?? 0;
    startY = ev.clientY ?? 0;

    if (ev.pointerId !== undefined && typeof button.setPointerCapture === "function") {
      try {
        button.setPointerCapture(ev.pointerId);
      } catch {
        // Synthetic test or fallback event without active pointer capture
      }
    }

    if (typeof window !== "undefined") {
      window.addEventListener("pointerdown", onWindowPointerDown, true);
      window.addEventListener("pointermove", onWindowMove, { passive: true });
      window.addEventListener("pointerup", onWindowUp);
      window.addEventListener("pointercancel", onWindowCancel);
    }

    armFillAndCompletionTimer();
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== " " && ev.key !== "Enter") return;
    if (button.disabled) return;
    ev.preventDefault();
    if (ev.repeat || holding) return;
    if (options.canStart && !options.canStart()) return;
    detachWindowListeners();
    resetVisualAndTimer();
    holding = true;
    keyboardHolding = true;
    armFillAndCompletionTimer();
  };

  const onKeyUp = (ev: KeyboardEvent): void => {
    if ((ev.key === " " || ev.key === "Enter") && keyboardHolding) {
      ev.preventDefault();
      cancelActiveHold("short", true);
    }
  };

  const onClick = (ev: MouseEvent): void => {
    if (ev.detail !== 0 || button.disabled || holding) return;
    ev.preventDefault();
    if (options.canStart && !options.canStart()) return;
    options.onShortRelease?.();
  };

  const onLostPointerCapture = (ev: PointerEvent): void => {
    if (holding && !keyboardHolding && matchesActivePtr(ev)) {
      cancelActiveHold("cancel", true);
    }
  };

  const onWindowBlur = (): void => {
    if (holding) {
      cancelActiveHold("cancel", true);
    }
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden" && holding) {
      cancelActiveHold("cancel", true);
    }
  };

  const unbindDom = bindDomListeners([
    [button, "contextmenu", onContextMenu],
    [button, "pointerdown", onPointerDown as EventListener],
    [button, "keydown", onKeyDown as EventListener],
    [button, "keyup", onKeyUp as EventListener],
    [button, "click", onClick as EventListener],
    [button, "lostpointercapture", onLostPointerCapture as EventListener],
    [typeof window !== "undefined" ? window : null, "blur", onWindowBlur],
    [
      typeof document !== "undefined" ? document : null,
      "visibilitychange",
      onVisibilityChange
    ]
  ]);

  return (): void => {
    if (activePointerId !== null) {
      activeWindowPointers.delete(activePointerId);
    }
    detachWindowListeners();
    resetVisualAndTimer();
    unbindDom();
  };
}
