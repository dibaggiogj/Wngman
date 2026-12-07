import {
  isProfileCardLocked,
  setProfileCardLocked,
  type ProfileCardId
} from "@entities/profile/store";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

const PADLOCK_HOLD_MS = 1500;
let lastHoldHintToastAt = 0;

export interface CollapsibleProfileCardHandle {
  readonly cardEl: HTMLElement;
  readonly bodyEl: HTMLElement;
  readonly syncState: (forceIncompleteRed?: boolean) => void;
}

function createPadlockSvgIcon(locked: boolean): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  const rect = document.createElementNS(ns, "rect");
  rect.setAttribute("x", "5");
  rect.setAttribute("y", "11");
  rect.setAttribute("width", "14");
  rect.setAttribute("height", "10");
  rect.setAttribute("rx", "2");

  const shackle = document.createElementNS(ns, "path");
  shackle.setAttribute(
    "d",
    locked ? "M8 11V7a4 4 0 0 1 8 0v4" : "M8 11V6a4 4 0 0 1 8 0v1"
  );

  const keyhole = document.createElementNS(ns, "circle");
  keyhole.setAttribute("cx", "12");
  keyhole.setAttribute("cy", "16");
  keyhole.setAttribute("r", "1.15");
  keyhole.setAttribute("fill", "currentColor");

  svg.append(rect, shackle, keyhole);
  return svg;
}

export function createCollapsibleProfileCard(options: {
  readonly cardId: ProfileCardId;
  readonly title: string;
  readonly titlePrimary?: string;
  readonly titleSecondary?: string;
  readonly titleConnector?: string;
  readonly canLock?: () => { readonly ok: boolean; readonly error?: string };
}): CollapsibleProfileCardHandle {
  const cardEl = document.createElement("div");
  cardEl.className = "card profile-collapsible-card";

  const headRow = document.createElement("div");
  headRow.className = "profile-card-head";

  const titleEl = document.createElement("h2");
  if (options.titlePrimary && options.titleSecondary) {
    setTwoDisplayHeading(
      titleEl,
      options.titlePrimary,
      options.titleSecondary,
      options.titleConnector ?? " "
    );
  } else {
    setNonDanglingText(titleEl, options.title);
  }

  const lockBtn = document.createElement("button");
  lockBtn.type = "button";
  lockBtn.className = "profile-card-lock-btn unlocked";

  const holdFill = document.createElement("span");
  holdFill.className = "profile-lock-hold-fill";

  const iconHost = document.createElement("span");
  iconHost.className = "profile-lock-icon";

  lockBtn.append(holdFill, iconHost);
  headRow.append(titleEl, lockBtn);

  const bodyEl = document.createElement("div");
  bodyEl.className = "profile-card-body";

  cardEl.append(headRow, bodyEl);

  let renderedLocked: boolean | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let activePointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let holding = false;
  let movedAway = false;

  const resetHoldVisual = (): void => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    holding = false;
    activePointerId = null;
    lockBtn.classList.remove("is-holding");
    holdFill.style.transition = "none";
    holdFill.style.width = "0%";
  };

  const syncState = (forceIncompleteRed = false): void => {
    const locked = forceIncompleteRed
      ? false
      : isProfileCardLocked(options.cardId);

    cardEl.classList.toggle("card-req-missing", forceIncompleteRed);
    cardEl.classList.toggle("is-collapsed", locked);
    bodyEl.classList.toggle("hidden", locked);

    if (renderedLocked !== locked) {
      renderedLocked = locked;
      lockBtn.classList.toggle("locked", locked);
      lockBtn.classList.toggle("unlocked", !locked);
      lockBtn.setAttribute("aria-expanded", String(!locked));
      const actionLabel = locked
        ? `LOCKED — HOLD 1.5S TO UNLOCK & EXPAND ${options.title}`
        : `UNLOCKED — HOLD 1.5S TO LOCK & COLLAPSE ${options.title}`;
      lockBtn.title = actionLabel;
      lockBtn.setAttribute("aria-label", actionLabel);
      iconHost.innerHTML = "";
      iconHost.appendChild(createPadlockSvgIcon(locked));
    }
  };

  function detachWindowListeners(): void {
    if (typeof window === "undefined") return;
    window.removeEventListener("pointermove", onWindowMove);
    window.removeEventListener("pointerup", onWindowEnd);
    window.removeEventListener("pointercancel", onWindowEnd);
  }

  function onWindowMove(ev: PointerEvent): void {
    if (!holding || ev.pointerId !== activePointerId) return;
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 18) {
      movedAway = true;
      detachWindowListeners();
      resetHoldVisual();
    }
  }

  function onWindowEnd(ev: PointerEvent): void {
    if (!holding || ev.pointerId !== activePointerId) return;
    const wasTap = ev.type === "pointerup" && !movedAway;
    detachWindowListeners();
    resetHoldVisual();
    if (wasTap && Date.now() - lastHoldHintToastAt > 2400) {
      lastHoldHintToastAt = Date.now();
      showToast("HOLD PADLOCK 1.5S TO LOCK / UNLOCK", "info");
    }
  }

  lockBtn.addEventListener("contextmenu", (ev: Event) => {
    ev.preventDefault();
  });

  lockBtn.addEventListener("pointerdown", (ev: PointerEvent) => {
    if (ev.button > 0) return;
    ev.preventDefault();
    const currentlyLocked = isProfileCardLocked(options.cardId);

    if (!currentlyLocked && options.canLock) {
      const check = options.canLock();
      if (!check.ok) {
        showToast(check.error ?? "COMPLETE REQUIRED FIELDS FIRST", "error");
        return;
      }
    }

    resetHoldVisual();
    holding = true;
    movedAway = false;
    activePointerId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;

    try {
      lockBtn.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture
    }

    lockBtn.classList.add("is-holding");
    void holdFill.offsetWidth;
    holdFill.style.transition = `width ${PADLOCK_HOLD_MS}ms linear`;
    holdFill.style.width = "100%";

    if (typeof window !== "undefined") {
      window.addEventListener("pointermove", onWindowMove, { passive: true });
      window.addEventListener("pointerup", onWindowEnd);
      window.addEventListener("pointercancel", onWindowEnd);
    }

    holdTimer = setTimeout(() => {
      detachWindowListeners();
      resetHoldVisual();
      const nextLocked = !isProfileCardLocked(options.cardId);
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        try {
          navigator.vibrate(25);
        } catch {
          // Ignore vibration restriction
        }
      }
      void setProfileCardLocked(options.cardId, nextLocked).then(() => {
        showToast(
          nextLocked ? `${options.title} LOCKED` : `${options.title} UNLOCKED`,
          nextLocked ? "info" : "success"
        );
      });
    }, PADLOCK_HOLD_MS);
  });

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && holding) {
        detachWindowListeners();
        resetHoldVisual();
      }
    });
  }

  syncState(false);
  return { cardEl, bodyEl, syncState };
}
