import {
  computeLeftRailTabAlertTier,
  type LeftRailAlertTier
} from "@entities/aircraft/model";
import {
  getActiveAircraft,
  getActiveAircraftId,
  getAircraftById,
  getOpenAircraftTabs,
  setActiveAircraft
} from "@entities/aircraft/store";
import { subscribeAircraftTimerTicks } from "@entities/aircraft/timers-attribution";
import {
  getHomeStation3,
  hasCrewAccess,
  isProfileUnlocked
} from "@entities/profile/store";
import {
  getActiveCommsRoom,
  isPagesPreviewHostname,
  isSyncSpinning,
  onSyncUiStateChange,
  shouldShowRailSyncIndicatorDot,
  triggerManualCrewSync
} from "@features/crew-comms/comms-client";
import { isPocketLockActive } from "@features/crew-comms/pocket-lock-bridge";
import {
  hasUnseenWhatsNew,
  openMechanicAppGuidePreview,
  openWhatsNewModal
} from "@features/device-guides/device-guides";
import { isAdminSessionUnlocked } from "@pages/admin/admin-auth";
import {
  recordBreadcrumb,
  setDiagnosticsActivePage
} from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent, type PageId } from "@shared/lib/events";
import {
  formatDualClock,
  isPortalHashRoute,
  isStudioHashRoute
} from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { syncSterileActivePage } from "@shared/lib/sterile-cockpit";
import {
  createStatusSilhouette,
  createUiIcon,
  setButtonIcon
} from "@shared/ui/icons";
import {
  resolveInitialScrollForNavigation,
  syncReturnToTopVisibility
} from "@shared/ui/return-to-top";
import {
  closePageScopedModals,
  requestBackDismissTopModal,
  showToast
} from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

const ALL_PAGES: readonly PageId[] = [
  "home",
  "overview",
  "cowls",
  "loto",
  "routines",
  "quickref",
  "weather",
  "lobbies",
  "comms",
  "library",
  "profile",
  "feedback",
  "admin"
];

const AIRCRAFT_SUBPAGES = new Set<PageId>([
  "overview",
  "cowls",
  "loto",
  "routines",
  "quickref"
]);

let currentActivePage: PageId = "home";
let handlingNavigation = false;
let clockInterval: ReturnType<typeof setInterval> | null = null;

export function getActivePageId(): PageId {
  return currentActivePage;
}

export function computeBackTargetPage(fromPage: PageId): PageId {
  if (!isProfileUnlocked()) return "profile";

  if (
    fromPage === "cowls" ||
    fromPage === "loto" ||
    fromPage === "routines" ||
    fromPage === "quickref"
  ) {
    return getActiveAircraft() ? "overview" : "home";
  }

  if (fromPage === "comms") {
    const room = getActiveCommsRoom();
    if (room.roomType === "ac" && getActiveAircraft()) {
      return "overview";
    }
    return "lobbies";
  }

  if (fromPage === "feedback" || fromPage === "admin") {
    return "profile";
  }

  return "home";
}

function resolveRequestedPage(requested: PageId): PageId {
  if (
    !isProfileUnlocked() &&
    requested !== "profile" &&
    requested !== "feedback" &&
    requested !== "admin"
  ) {
    return "profile";
  }
  if (requested === "admin" && !isAdminSessionUnlocked()) {
    return "profile";
  }
  if (AIRCRAFT_SUBPAGES.has(requested) && !getActiveAircraft()) {
    return isProfileUnlocked() ? "home" : "profile";
  }
  return requested;
}

function updateRailClockAndStation(): void {
  const dateEl = document.getElementById("rail-clock-date");
  const utcEl = document.getElementById("rail-clock-utc");
  const localEl = document.getElementById("rail-clock-local");
  const staEl = document.getElementById("rail-station-badge");

  const sta3 = getHomeStation3();
  const { utcDate, utcTime, localTime, stationDisplay } = formatDualClock(
    Date.now(),
    sta3
  );

  if (dateEl) dateEl.textContent = utcDate;
  if (utcEl) utcEl.textContent = utcTime;
  if (localEl) localEl.textContent = localTime;
  if (staEl) staEl.textContent = stationDisplay;
}

function updateWhatsNewHeaderState(): void {
  const brandBar = document.querySelector<HTMLElement>(".app-brand-bar");
  const whatsNewBtn = document.getElementById("btn-whats-new");
  const profileTipEl = document.getElementById("profile-app-guide-tip");
  const brandGuideBtn = document.getElementById("btn-brand-guide");
  const dot = document.getElementById("whats-new-dot");
  const isHome = currentActivePage === "home";
  const isProfile = currentActivePage === "profile";
  if (brandBar) {
    brandBar.classList.toggle("hidden", !isHome && !isProfile);
  }
  whatsNewBtn?.classList.toggle("hidden", !isHome);
  profileTipEl?.classList.toggle("hidden", !isProfile);
  if (brandGuideBtn) {
    const label = isProfile ? "PROFILE GUIDE" : "HOME GUIDE";
    brandGuideBtn.setAttribute("aria-label", label);
    brandGuideBtn.title = label;
  }
  if (dot) {
    dot.classList.toggle("hidden", !hasUnseenWhatsNew());
  }
}

function updateLeftRailSyncAndPreviewBanner(): void {
  const syncBtn = document.getElementById(
    "btn-rail-sync"
  ) as HTMLButtonElement | null;
  const syncDot = document.getElementById("rail-sync-dot");
  const previewBanner = document.getElementById("preview-host-banner");

  const showSync = isProfileUnlocked() && hasCrewAccess();
  if (syncBtn) {
    syncBtn.classList.remove("hidden");
    syncBtn.classList.toggle("is-sync-slot-reserved", !showSync);
    syncBtn.classList.toggle("is-syncing", showSync && isSyncSpinning());
    if (showSync) {
      syncBtn.removeAttribute("aria-hidden");
      syncBtn.removeAttribute("tabindex");
    } else {
      syncBtn.setAttribute("aria-hidden", "true");
      syncBtn.tabIndex = -1;
    }
  }
  if (syncDot) {
    syncDot.classList.toggle(
      "hidden",
      !showSync || !shouldShowRailSyncIndicatorDot()
    );
  }
  if (previewBanner) {
    previewBanner.classList.toggle("hidden", !isPagesPreviewHostname());
  }
}

function applyLeftRailTabAlertTier(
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

function updateLeftRailTimerAlertsInPlace(nowMs = Date.now()): void {
  const acListEl = document.getElementById("rail-ac-list");
  if (!acListEl) return;
  const buttons = acListEl.querySelectorAll<HTMLButtonElement>(
    ".rail-ac-btn[data-ac-id]"
  );
  buttons.forEach((btn) => {
    const acId = btn.dataset.acId;
    if (!acId) return;
    const ac = getAircraftById(acId);
    if (!ac) return;
    const nextTier = computeLeftRailTabAlertTier(ac, nowMs);
    if (btn.dataset.alertTier === nextTier) return;
    const dot = btn.querySelector<HTMLElement>(".rail-loto-dot");
    if (dot) {
      applyLeftRailTabAlertTier(btn, dot, nextTier);
    }
  });
}
function renderLeftRailActiveStatesAndAircraft(): void {
  const unlocked = isProfileUnlocked();
  document.body.classList.toggle("profile-locked", !unlocked);
  updateLeftRailSyncAndPreviewBanner();

  const navHighlightTarget: PageId | "" = AIRCRAFT_SUBPAGES.has(
    currentActivePage
  )
    ? ""
    : currentActivePage === "comms"
      ? getActiveCommsRoom().roomType === "ac"
        ? ""
        : "lobbies"
      : currentActivePage === "feedback" || currentActivePage === "admin"
        ? "profile"
        : currentActivePage;

  const railButtons = document.querySelectorAll<HTMLButtonElement>(
    ".left-rail .rail-btn[data-nav]"
  );
  railButtons.forEach((btn) => {
    const navPage = btn.dataset.nav as PageId | undefined;
    btn.classList.toggle("active", navPage === navHighlightTarget);
  });

  const acListEl = document.getElementById("rail-ac-list");
  if (!acListEl) return;
  acListEl.innerHTML = "";

  const tabs = getOpenAircraftTabs();
  const activeAcId = getActiveAircraftId();
  const isAcContext =
    AIRCRAFT_SUBPAGES.has(currentActivePage) ||
    (currentActivePage === "comms" && getActiveCommsRoom().roomType === "ac");

  const nowMs = Date.now();
  for (const ac of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rail-ac-btn lockable";
    btn.dataset.acId = ac.id;
    if (isAcContext && ac.id === activeAcId) {
      btn.classList.add("active");
    }

    const dot = document.createElement("span");
    const tier = computeLeftRailTabAlertTier(ac, nowMs);
    applyLeftRailTabAlertTier(btn, dot, tier);

    const tailSpan = document.createElement("span");
    tailSpan.className = "rail-ac-tail";
    tailSpan.textContent = ac.tail;

    btn.append(dot, tailSpan);
    btn.addEventListener("click", () => {
      if (!isProfileUnlocked()) return;
      setActiveAircraft(ac.id);
      navigateToPage("overview", true);
      const mainScroll = document.getElementById("main-scroll");
      if (mainScroll) mainScroll.scrollTop = 0;
      syncReturnToTopVisibility("overview");
    });

    acListEl.appendChild(btn);
  }
}

export function navigateToPage(
  requestedPage: PageId,
  pushHistory = true
): void {
  if (handlingNavigation) return;
  handlingNavigation = true;

  try {
    const prevPage = currentActivePage;
    const target = resolveRequestedPage(requestedPage);
    currentActivePage = target;
    setDiagnosticsActivePage(`page-${target}`);
    if (prevPage !== target) {
      recordBreadcrumb(`NAV:${prevPage}->${target}`);
    }
    syncSterileActivePage(target);

    const mainScroll = document.getElementById("main-scroll");
    const nextScrollTop = mainScroll
      ? resolveInitialScrollForNavigation(prevPage, target, mainScroll.scrollTop)
      : 0;

    for (const pageId of ALL_PAGES) {
      const el = document.getElementById(`page-${pageId}`);
      if (el) {
        el.classList.toggle("hidden", pageId !== target);
      }
    }

    if (mainScroll) {
      mainScroll.scrollTop = nextScrollTop;
    }
    syncReturnToTopVisibility(target);

    renderLeftRailActiveStatesAndAircraft();
    updateWhatsNewHeaderState();

    if (typeof window !== "undefined" && window.history?.pushState) {
      if (pushHistory && !isStudioHashRoute(window.location.hash)) {
        window.history.pushState(
          { downlockPage: target },
          "",
          window.location.pathname
        );
      }
    }

    emitAppEvent("navigate", { page: target, pushHistory: false });
  } finally {
    handlingNavigation = false;
  }
}

export function initRouterAndShell(): void {
  // Bind static Left Rail buttons
  const railButtons = document.querySelectorAll<HTMLButtonElement>(
    ".left-rail .rail-btn[data-nav]"
  );
  railButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.nav as PageId | undefined;
      if (!target) return;
      if (!isProfileUnlocked() && target !== "profile") {
        showToast("COMPLETE REQUIRED PROFILE SETUP FIRST", "info");
        navigateToPage("profile", true);
        return;
      }
      navigateToPage(target, true);
    });
  });

  // Bind Brand Bar WHAT'S NEW & uniform [ ? ] root guide buttons
  const wordmarkEl = document.getElementById("app-brand-wordmark");
  if (wordmarkEl) {
    wordmarkEl.textContent = "DOWNLOCK";
  }
  const whatsNewBtn = document.getElementById("btn-whats-new");
  whatsNewBtn?.addEventListener("click", () => {
    openWhatsNewModal();
    updateWhatsNewHeaderState();
  });

  const profileTipEl = document.getElementById("profile-app-guide-tip");
  if (profileTipEl) {
    setNonDanglingText(
      profileTipEl,
      "Tap ? on any main screen for quick help or the full App Guide."
    );
  }

  const brandGuideBtn = document.getElementById(
    "btn-brand-guide"
  ) as HTMLButtonElement | null;
  if (brandGuideBtn) {
    setButtonIcon(brandGuideBtn, "helpQuestion", "HOME GUIDE");
    brandGuideBtn.addEventListener("click", () => {
      openMechanicAppGuidePreview(
        currentActivePage === "profile" ? "profile" : "home"
      );
    });
  }

  // Bind Contextual Left Rail SYNC button
  const railSyncBtn = document.getElementById("btn-rail-sync");
  railSyncBtn?.addEventListener("click", () => {
    if (!isProfileUnlocked() || !hasCrewAccess()) return;
    void triggerManualCrewSync();
  });

  onSyncUiStateChange(updateLeftRailSyncAndPreviewBanner);
  onAppEvent("crew_group_switched", updateLeftRailSyncAndPreviewBanner);
  onAppEvent("comms_room_changed", updateLeftRailSyncAndPreviewBanner);
  subscribeAircraftTimerTicks((nowMs) => {
    updateLeftRailTimerAlertsInPlace(nowMs);
  });

  // Subscribe to cross-slice events
  onAppEvent("navigate", ({ page, pushHistory }) => {
    if (!handlingNavigation) {
      navigateToPage(page, pushHistory !== false);
    }
  });

  onAppEvent("profile_changed", () => {
    updateRailClockAndStation();
    updateWhatsNewHeaderState();
    if (!isProfileUnlocked() && currentActivePage !== "profile") {
      closePageScopedModals();
      navigateToPage("profile", false);
    } else {
      renderLeftRailActiveStatesAndAircraft();
    }
  });

  onAppEvent("aircraft_changed", ({ reason }) => {
    if (reason === "remote_closeout") {
      closePageScopedModals();
    }
    if (AIRCRAFT_SUBPAGES.has(currentActivePage) && !getActiveAircraft()) {
      closePageScopedModals();
      navigateToPage(isProfileUnlocked() ? "home" : "profile", false);
      return;
    }
    renderLeftRailActiveStatesAndAircraft();
  });

  onAppEvent(
    "lobbies_status_changed",
    ({ hasUnread, totalVoiceCount, localVoiceActive, hotMicActive }) => {
      const dotEl = document.getElementById("rail-lobbies-dot");
      const voiceEl = document.getElementById("rail-lobbies-voice");
      const lobbiesBtn = document.getElementById("rail-btn-lobbies");
      const selfVoiceOn = Boolean(localVoiceActive);

      dotEl?.classList.toggle("hidden", !hasUnread);
      if (voiceEl) {
        voiceEl.textContent = "";
        const displayVoiceCount = selfVoiceOn ? Math.max(1, totalVoiceCount) : 0;
        if (displayVoiceCount > 0) {
          voiceEl.append(
            createUiIcon("speakerOn"),
            document.createTextNode(String(displayVoiceCount))
          );
        }
        voiceEl.classList.toggle("hidden", displayVoiceCount <= 0);
      }
      lobbiesBtn?.classList.toggle("has-live-voice", selfVoiceOn);
      lobbiesBtn?.classList.toggle("hotmic-flash", selfVoiceOn && hotMicActive);
    }
  );

  // Seed 2-level history sentinel so Back never exits standalone PWA mode
  const bootPage: PageId = isProfileUnlocked() ? "home" : "profile";
  if (typeof window !== "undefined" && window.history?.replaceState) {
    const bootUrl = window.location.pathname;
    window.history.replaceState({ downlockRoot: true }, "", bootUrl);
    window.history.pushState({ downlockPage: bootPage }, "", bootUrl);

    window.addEventListener("popstate", () => {
      if (isStudioHashRoute(window.location.hash) || isPortalHashRoute(window.location.hash)) {
        return;
      }
      if (isPocketLockActive()) {
        window.history.pushState(
          { downlockPage: currentActivePage },
          "",
          window.location.pathname
        );
        return;
      }
      if (requestBackDismissTopModal()) {
        window.history.pushState(
          { downlockPage: currentActivePage },
          "",
          window.location.pathname
        );
        return;
      }

      const backTarget = computeBackTargetPage(currentActivePage);
      if (backTarget !== currentActivePage) {
        navigateToPage(backTarget, false);
      }
      // Replenish sentinel entry with resolved active page so repeated Back taps stay inside PWA
      window.history.pushState(
        { downlockPage: currentActivePage },
        "",
        window.location.pathname
      );
    });
  }

  // Dual UTC + Local Station Clock tick
  updateRailClockAndStation();
  if (clockInterval) clearInterval(clockInterval);
  clockInterval = setInterval(updateRailClockAndStation, 10_000);

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        updateRailClockAndStation();
      }
    });
  }

  navigateToPage(bootPage, false);
}

let standaloneHashBound = false;
let activeStandaloneSurface: "studio" | "portal" | null = null;
let activeStandaloneCtrl: { readonly unmount: () => void } | null = null;

function ensureStandaloneHost(id: string, cls: string): HTMLElement {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    el.className = `${cls} hidden`;
    document.body.appendChild(el);
  }
  return el;
}

export async function syncStandaloneHashRouteOrMechanicBoot(
  bootMechanicFn: () => Promise<void>
): Promise<void> {
  const resolveTarget = (): "studio" | "portal" | null =>
    isStudioHashRoute(location.hash) ? "studio" : isPortalHashRoute(location.hash) ? "portal" : null;

  const applyVisibility = (surface: "studio" | "portal" | null): void => {
    document.querySelector<HTMLElement>(".app-shell")?.classList.toggle("hidden", surface !== null);
    ensureStandaloneHost("studio-root", "studio-root").classList.toggle("hidden", surface !== "studio");
    ensureStandaloneHost("portal-host", "portal-host").classList.toggle("hidden", surface !== "portal");
  };

  const unmountCurrent = (): void => {
    const ctrl = activeStandaloneCtrl;
    activeStandaloneCtrl = null;
    activeStandaloneSurface = null;
    ctrl?.unmount();
  };

  const exitToMechanicApp = async (): Promise<void> => {
    unmountCurrent();
    applyVisibility(null);
    if (resolveTarget() !== null) {
      history.replaceState(history.state, "", `${location.pathname}${location.search}`);
    }
    await bootMechanicFn();
  };

  const syncRoute = async (): Promise<void> => {
    const target = resolveTarget();
    if (!target) {
      if (activeStandaloneCtrl) await exitToMechanicApp();
      return;
    }
    if (activeStandaloneSurface === target && activeStandaloneCtrl) return;
    unmountCurrent();
    applyVisibility(target);
    if (target === "studio") {
      const { mountStudioPage } = await loadLazyChunk("STUDIO_CHUNK_ERR", () =>
        import("@pages/studio/desktop-studio-page")
      );
      if (resolveTarget() !== "studio") return;
      activeStandaloneSurface = "studio";
      activeStandaloneCtrl = mountStudioPage({
        hostEl: ensureStandaloneHost("studio-root", "studio-root"),
        onExitToMechanicApp: () => void exitToMechanicApp()
      });
      return;
    }
    const { mountPortalPage } = await loadLazyChunk("PORTAL_CHUNK_ERR", () =>
      import("@pages/portal/portal-page")
    );
    if (resolveTarget() !== "portal") return;
    activeStandaloneSurface = "portal";
    activeStandaloneCtrl = mountPortalPage({
      hostEl: ensureStandaloneHost("portal-host", "portal-host"),
      onExitToMechanicApp: () => void exitToMechanicApp()
    });
  };

  if (!standaloneHashBound) {
    standaloneHashBound = true;
    window.addEventListener("hashchange", () => {
      void syncRoute().catch(() => {});
    });
  }

  if (resolveTarget() !== null) {
    await syncRoute();
    return;
  }
  await bootMechanicFn();
}
