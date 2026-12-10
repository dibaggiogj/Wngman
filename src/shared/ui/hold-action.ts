import { HOLD_CONFIRM_MS } from "@shared/config/constants";

export const HOLD_MOVE_CANCEL_PX = 12;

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
let globalPointerTrackerBound = false;

function ensureGlobalPointerTracker(): void {
  if (globalPointerTrackerBound || typeof window === "undefined") return;
  globalPointerTrackerBound = true;

  window.addEventListener(
    "pointerdown",
    (ev: PointerEvent) => {
      activeWindowPointers.add(ev.pointerId ?? 0);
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
}

function armHoldGhostClickShield(): void {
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
  let startX = 0;
  let startY = 0;

  const resetVisualAndTimer = (): void => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    holding = false;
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

  function cancelActiveHold(reason: "short" | "drag" | "cancel"): void {
    if (!holding) return;
    const prevPtr = activePointerId;
    detachWindowListeners();
    resetVisualAndTimer();
    if (reason === "drag" && prevPtr !== null) {
      activeWindowPointers.delete(prevPtr);
    }
    if (reason === "drag") {
      armHoldGhostClickShield();
      options.onDragCancel?.();
    } else if (reason === "short") {
      options.onShortRelease?.();
    } else {
      armHoldGhostClickShield();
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
      cancelActiveHold("cancel");
    }
  }

  function onWindowMove(ev: PointerEvent): void {
    if (!holding) return;
    if (activeWindowPointers.size > 1) {
      cancelActiveHold("cancel");
      return;
    }
    if (
      activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== activePointerId
    ) {
      return;
    }
    const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
    if (dist > moveCancelPx) {
      cancelActiveHold("drag");
    }
  }

  function onWindowUp(ev: PointerEvent): void {
    activeWindowPointers.delete(ev.pointerId ?? 0);
    if (!holding) return;
    if (
      activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== activePointerId
    ) {
      return;
    }
    cancelActiveHold("short");
  }

  function onWindowCancel(ev: PointerEvent): void {
    activeWindowPointers.delete(ev.pointerId ?? 0);
    if (!holding) return;
    if (
      activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== activePointerId
    ) {
      return;
    }
    cancelActiveHold("cancel");
  }

  const onContextMenu = (ev: Event): void => {
    ev.preventDefault();
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (button.disabled || ev.button > 0) return;
    const ptrId = ev.pointerId ?? 0;
    activeWindowPointers.add(ptrId);

    // Multi-touch / resting-palm guard (`activePointers > 1`)
    if (activeWindowPointers.size > 1) {
      ev.preventDefault();
      cancelActiveHold("cancel");
      options.onCancel?.();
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

    button.classList.add("is-holding");
    if (fillEl) {
      fillEl.style.transition = "none";
      fillEl.style.width = "0%";
      void fillEl.offsetWidth;
      fillEl.style.transition = `width ${holdMs}ms linear`;
      fillEl.style.width = "100%";
    }

    options.onHoldStart?.();

    if (typeof window !== "undefined") {
      window.addEventListener("pointerdown", onWindowPointerDown, true);
      window.addEventListener("pointermove", onWindowMove, { passive: true });
      window.addEventListener("pointerup", onWindowUp);
      window.addEventListener("pointercancel", onWindowCancel);
    }

    holdTimer = setTimeout(() => {
      if (!holding) return;
      if (activeWindowPointers.size > 1) {
        cancelActiveHold("cancel");
        return;
      }
      const finishedPtr = activePointerId;
      detachWindowListeners();
      resetVisualAndTimer();
      if (finishedPtr !== null) {
        activeWindowPointers.delete(finishedPtr);
      }
      armHoldGhostClickShield();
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

  const onLostPointerCapture = (ev: PointerEvent): void => {
    if (!holding) return;
    if (
      activePointerId !== null &&
      ev.pointerId !== undefined &&
      ev.pointerId !== activePointerId
    ) {
      return;
    }
    if (!button.isConnected) {
      cancelActiveHold("cancel");
    }
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden" && holding) {
      cancelActiveHold("cancel");
    }
  };

  button.addEventListener("contextmenu", onContextMenu);
  button.addEventListener("pointerdown", onPointerDown);
  button.addEventListener("lostpointercapture", onLostPointerCapture);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  return (): void => {
    if (activePointerId !== null) {
      activeWindowPointers.delete(activePointerId);
    }
    detachWindowListeners();
    resetVisualAndTimer();
    button.removeEventListener("contextmenu", onContextMenu);
    button.removeEventListener("pointerdown", onPointerDown);
    button.removeEventListener("lostpointercapture", onLostPointerCapture);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  };
}
