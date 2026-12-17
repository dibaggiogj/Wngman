import {
  computeLeftRailTabAlertTier,
  type LeftRailAlertTier
} from "@entities/aircraft/model";
import {
  getActiveAircraftId,
  getAircraftById,
  getOpenAircraftTabs,
  setActiveAircraft
} from "@entities/aircraft/store";
import { isProfileUnlocked } from "@entities/profile/store";
import {
  createStatusSilhouette,
  setDisclosureChevron
} from "@shared/ui/icons";

const ALERT_PRECEDENCE: Readonly<Record<LeftRailAlertTier, number>> = {
  nominal: 0,
  blue: 1,
  amber: 2,
  red: 3
};

let landscapeAcDropdownOpen = false;
let pocketListenersBound = false;

function isShortLandscapeViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(max-height: 500px)").matches;
  }
  return window.innerHeight <= 500;
}

export function applyLeftRailTabAlertTier(
  btn: HTMLButtonElement,
  dot: HTMLElement,
  tier: LeftRailAlertTier
): void {
  btn.dataset.alertTier = tier;
  btn.classList.toggle("has-open-safety", tier === "red");
  btn.classList.toggle("has-overdue-timer", tier === "amber");

  dot.innerHTML = "";
  if (tier === "red") {
    dot.className = "rail-loto-dot open";
    dot.appendChild(createStatusSilhouette("warning"));
  } else if (tier === "amber") {
    dot.className = "rail-loto-dot timer-overdue";
    dot.appendChild(createStatusSilhouette("caution"));
  } else if (tier === "blue") {
    dot.className = "rail-loto-dot has-unread";
    dot.appendChild(createStatusSilhouette("comms"));
  } else {
    dot.className = "rail-loto-dot";
  }
}

function syncDropdownExpansionDom(hasMulti: boolean): void {
  const railEl = document.getElementById("left-rail");
  const dropdownBtn = document.getElementById(
    "btn-rail-ac-dropdown"
  ) as HTMLButtonElement | null;
  const chevEl = document.getElementById("rail-ac-dropdown-chevron");

  if (!hasMulti || !isShortLandscapeViewport()) {
    landscapeAcDropdownOpen = false;
  }
  const expanded = hasMulti && landscapeAcDropdownOpen;
  railEl?.classList.toggle("has-multi-ac", hasMulti);
  railEl?.classList.toggle("is-ac-dropdown-open", expanded);
  if (dropdownBtn) {
    dropdownBtn.classList.toggle("hidden", !hasMulti);
    dropdownBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
  }
  if (chevEl) {
    setDisclosureChevron(chevEl, expanded, "rail-ac-chevron-svg");
  }
}

export function collapseLeftRailAcDropdown(): void {
  if (!landscapeAcDropdownOpen) return;
  landscapeAcDropdownOpen = false;
  syncDropdownExpansionDom(getOpenAircraftTabs().length > 1);
}

export function initLeftRailAcPocket(): void {
  const dropdownBtn = document.getElementById(
    "btn-rail-ac-dropdown"
  ) as HTMLButtonElement | null;
  const chevEl = document.getElementById("rail-ac-dropdown-chevron");
  if (chevEl && chevEl.childElementCount === 0) {
    setDisclosureChevron(chevEl, false, "rail-ac-chevron-svg");
  }

  if (dropdownBtn && dropdownBtn.dataset.boundDropdown !== "true") {
    dropdownBtn.dataset.boundDropdown = "true";
    dropdownBtn.addEventListener("click", () => {
      if (!isProfileUnlocked()) return;
      const hasMulti = getOpenAircraftTabs().length > 1;
      if (!hasMulti || !isShortLandscapeViewport()) return;
      landscapeAcDropdownOpen = !landscapeAcDropdownOpen;
      syncDropdownExpansionDom(hasMulti);
    });
  }

  if (!pocketListenersBound && typeof window !== "undefined") {
    pocketListenersBound = true;
    const handleViewportHeightCheck = (): void => {
      if (!isShortLandscapeViewport() && landscapeAcDropdownOpen) {
        collapseLeftRailAcDropdown();
      }
    };
    window.addEventListener("resize", handleViewportHeightCheck);
    if (typeof window.matchMedia === "function") {
      const mql = window.matchMedia("(max-height: 500px)");
      mql.addEventListener?.("change", handleViewportHeightCheck);
    }
  }
}

export function updateLeftRailTimerAlertsInPlace(nowMs = Date.now()): void {
  const acListEl = document.getElementById("rail-ac-list");
  if (!acListEl) return;
  const buttons = acListEl.querySelectorAll<HTMLButtonElement>(
    ".rail-ac-btn[data-ac-id]"
  );
  let highestTier: LeftRailAlertTier = "nominal";

  buttons.forEach((btn) => {
    const acId = btn.dataset.acId;
    if (!acId) return;
    const ac = getAircraftById(acId);
    if (!ac) return;
    const nextTier = computeLeftRailTabAlertTier(ac, nowMs);
    if (ALERT_PRECEDENCE[nextTier] > ALERT_PRECEDENCE[highestTier]) {
      highestTier = nextTier;
    }
    if (btn.dataset.alertTier === nextTier) return;
    const dot = btn.querySelector<HTMLElement>(".rail-loto-dot");
    if (dot) {
      applyLeftRailTabAlertTier(btn, dot, nextTier);
    }
  });

  const dropdownBtn = document.getElementById(
    "btn-rail-ac-dropdown"
  ) as HTMLButtonElement | null;
  const dropdownDot = document.getElementById("rail-ac-dropdown-dot");
  if (
    dropdownBtn &&
    dropdownDot &&
    buttons.length > 1 &&
    dropdownBtn.dataset.alertTier !== highestTier
  ) {
    applyLeftRailTabAlertTier(dropdownBtn, dropdownDot, highestTier);
  }
}

export function renderLeftRailAircraftPocket(params: {
  readonly isAcContext: boolean;
  readonly onSelectAircraft: () => void;
}): void {
  const acListEl = document.getElementById("rail-ac-list");
  if (!acListEl) return;
  acListEl.innerHTML = "";

  const tabs = getOpenAircraftTabs();
  const activeAcId = getActiveAircraftId();
  const nowMs = Date.now();
  let highestTier: LeftRailAlertTier = "nominal";

  for (const ac of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rail-ac-btn lockable";
    btn.dataset.acId = ac.id;
    if (params.isAcContext && ac.id === activeAcId) {
      btn.classList.add("active");
    }

    const dot = document.createElement("span");
    const tier = computeLeftRailTabAlertTier(ac, nowMs);
    if (ALERT_PRECEDENCE[tier] > ALERT_PRECEDENCE[highestTier]) {
      highestTier = tier;
    }
    applyLeftRailTabAlertTier(btn, dot, tier);

    const tailSpan = document.createElement("span");
    tailSpan.className = "rail-ac-tail";
    tailSpan.textContent = ac.tail;

    btn.append(dot, tailSpan);
    btn.addEventListener("click", () => {
      if (!isProfileUnlocked()) return;
      landscapeAcDropdownOpen = false;
      setActiveAircraft(ac.id);
      params.onSelectAircraft();
    });

    acListEl.appendChild(btn);
  }

  const hasMulti = tabs.length > 1;
  const dropdownBtn = document.getElementById(
    "btn-rail-ac-dropdown"
  ) as HTMLButtonElement | null;
  const dropdownDot = document.getElementById("rail-ac-dropdown-dot");
  if (dropdownBtn && dropdownDot) {
    dropdownBtn.classList.toggle("active", hasMulti && params.isAcContext);
    applyLeftRailTabAlertTier(
      dropdownBtn,
      dropdownDot,
      hasMulti ? highestTier : "nominal"
    );
  }
  syncDropdownExpansionDom(hasMulti);
}
