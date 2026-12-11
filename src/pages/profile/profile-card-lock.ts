import {
  isProfileCardLocked,
  setProfileCardLocked,
  type ProfileCardId
} from "@entities/profile/store";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export const PROFILE_PADLOCK_HOLD_MS = HOLD_CONFIRM_MS;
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
  readonly disclosureMode?: "padlock" | "chevron";
  readonly canLock?: () => { readonly ok: boolean; readonly error?: string };
}): CollapsibleProfileCardHandle {
  const mode = options.disclosureMode ?? "padlock";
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
  lockBtn.className =
    mode === "chevron"
      ? "profile-card-chevron-btn"
      : "profile-card-lock-btn unlocked";

  const holdFill = document.createElement("span");
  holdFill.className = "profile-lock-hold-fill";

  const iconHost = document.createElement("span");
  iconHost.className = "profile-lock-icon";

  if (mode === "chevron") {
    lockBtn.appendChild(iconHost);
  } else {
    lockBtn.append(holdFill, iconHost);
  }
  headRow.append(titleEl, lockBtn);

  const bodyEl = document.createElement("div");
  bodyEl.className = "profile-card-body";

  cardEl.append(headRow, bodyEl);

  let renderedLocked: boolean | null = null;

  const syncState = (forceIncompleteRed = false): void => {
    const locked = forceIncompleteRed
      ? false
      : isProfileCardLocked(options.cardId);

    cardEl.classList.toggle("card-req-missing", forceIncompleteRed);
    if (mode === "chevron") {
      cardEl.classList.remove("is-padlocked");
      cardEl.classList.toggle("is-collapsed", locked);
      bodyEl.classList.toggle("hidden", locked);
      bodyEl.inert = false;
    } else {
      cardEl.classList.remove("is-collapsed");
      cardEl.classList.toggle("is-padlocked", locked);
      bodyEl.classList.remove("hidden");
      bodyEl.inert = locked;
    }

    if (renderedLocked !== locked) {
      renderedLocked = locked;
      lockBtn.setAttribute("aria-expanded", String(mode === "chevron" ? !locked : true));
      iconHost.innerHTML = "";
      if (mode === "chevron") {
        const actionLabel = locked
          ? `EXPAND ${options.title}`
          : `COLLAPSE ${options.title}`;
        lockBtn.title = actionLabel;
        lockBtn.setAttribute("aria-label", actionLabel);
        iconHost.appendChild(
          createUiIcon(locked ? "chevronDown" : "chevronUp")
        );
      } else {
        lockBtn.classList.toggle("locked", locked);
        lockBtn.classList.toggle("unlocked", !locked);
        const actionLabel = locked
          ? `LOCKED — HOLD TO UNLOCK ${options.title}`
          : `UNLOCKED — HOLD TO LOCK ${options.title}`;
        lockBtn.title = actionLabel;
        lockBtn.setAttribute("aria-label", actionLabel);
        iconHost.appendChild(createPadlockSvgIcon(locked));
      }
    }
  };

  if (mode === "padlock") {
    cardEl.addEventListener("click", (ev: MouseEvent) => {
      if (!isProfileCardLocked(options.cardId)) return;
      if (ev.target instanceof Node && lockBtn.contains(ev.target)) return;
      const bodyRect = bodyEl.getBoundingClientRect();
      if (
        (bodyRect.height > 0 &&
          ev.clientY >= bodyRect.top &&
          ev.clientY <= bodyRect.bottom) ||
        ev.target === cardEl
      ) {
        if (Date.now() - lastHoldHintToastAt > 1200) {
          lastHoldHintToastAt = Date.now();
          showToast("PRESS & HOLD TO UNLOCK", "info");
        }
      }
    });
  }

  if (mode === "chevron") {
    lockBtn.addEventListener("click", () => {
      const nextLocked = !isProfileCardLocked(options.cardId);
      void setProfileCardLocked(options.cardId, nextLocked);
    });
  } else {
    bindHoldAction({
      button: lockBtn,
      holdMs: PROFILE_PADLOCK_HOLD_MS,
      fillEl: holdFill,
      canStart: () => {
        const currentlyLocked = isProfileCardLocked(options.cardId);
        if (!currentlyLocked && options.canLock) {
          const check = options.canLock();
          if (!check.ok) {
            showToast(check.error ?? "COMPLETE REQUIRED FIELDS FIRST", "error");
            return false;
          }
        }
        return true;
      },
      onShortRelease: () => {
        if (Date.now() - lastHoldHintToastAt > 1800) {
          lastHoldHintToastAt = Date.now();
          showToast(
            isProfileCardLocked(options.cardId)
              ? "PRESS & HOLD TO UNLOCK"
              : "PRESS & HOLD TO LOCK",
            "info"
          );
        }
      },
      onComplete: () => {
        const nextLocked = !isProfileCardLocked(options.cardId);
        void setProfileCardLocked(options.cardId, nextLocked).then(() => {
          showToast(
            nextLocked ? `${options.title} LOCKED` : `${options.title} UNLOCKED`,
            nextLocked ? "info" : "success"
          );
        });
      }
    });
  }

  syncState(false);
  return { cardEl, bodyEl, syncState };
}
