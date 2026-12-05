import { computeAircraftSafetyCounts } from "@entities/aircraft/model";
import {
  getActiveAircraft,
  getActiveAircraftId,
  getOpenAircraftTabs,
  setActiveAircraft
} from "@entities/aircraft/store";
import {
  getHomeStation3,
  getHomeStationIcao,
  isProfileUnlocked
} from "@entities/profile/store";
import { getCachedWeather } from "@entities/weather/store";
import { getActiveCommsRoom } from "@features/crew-comms/comms-client";
import { isPocketLockActive } from "@features/crew-comms/pocket-lock";
import {
  hasUnseenWhatsNew,
  openWhatsNewModal
} from "@features/device-guides/device-guides";
import { isAdminSessionUnlocked } from "@pages/admin/admin-auth";
import { setDiagnosticsActivePage } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent, type PageId } from "@shared/lib/events";
import { formatDualClock } from "@shared/lib/format";
import { closeTopModal, hasOpenModal, showToast } from "@shared/ui/toast-modal";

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
  "board-qr",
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
  if (fromPage === "board-qr") {
    return isProfileUnlocked() ? "library" : "profile";
  }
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
    requested !== "admin" &&
    requested !== "board-qr"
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
  const utcEl = document.getElementById("rail-clock-utc");
  const localEl = document.getElementById("rail-clock-local");
  const staEl = document.getElementById("rail-station-badge");

  const sta3 = getHomeStation3();
  const { utcTime, localTime, stationDisplay } = formatDualClock(
    Date.now(),
    sta3
  );

  if (utcEl) utcEl.textContent = utcTime;
  if (localEl) localEl.textContent = localTime;
  if (staEl) staEl.textContent = stationDisplay;
}

function updateWeatherRailBadge(): void {
  const wxAlertEl = document.getElementById("rail-wx-alert");
  if (!wxAlertEl) return;
  const cached = getCachedWeather(getHomeStationIcao());
  const hasAlert = Boolean(cached && cached.alerts.length > 0);
  wxAlertEl.classList.toggle("hidden", !hasAlert);
}

function updateWhatsNewHeaderState(): void {
  const wrap = document.getElementById("brand-whats-new-wrap");
  const dot = document.getElementById("whats-new-dot");
  if (wrap) {
    wrap.style.display = currentActivePage === "home" ? "flex" : "none";
  }
  if (dot) {
    dot.classList.toggle("hidden", !hasUnseenWhatsNew());
  }
}

function renderLeftRailActiveStatesAndAircraft(): void {
  const unlocked = isProfileUnlocked();
  document.body.classList.toggle("profile-locked", !unlocked);

  const navHighlightTarget: PageId | "" = AIRCRAFT_SUBPAGES.has(
    currentActivePage
  )
    ? ""
    : currentActivePage === "comms"
      ? getActiveCommsRoom().roomType === "ac"
        ? ""
        : "lobbies"
      : currentActivePage === "board-qr"
        ? unlocked
          ? "library"
          : "profile"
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

  for (const ac of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rail-ac-btn lockable";
    if (isAcContext && ac.id === activeAcId) {
      btn.classList.add("active");
    }

    const dot = document.createElement("span");
    dot.className = "rail-loto-dot";
    const safety = computeAircraftSafetyCounts(ac);
    if (safety.hasOpenSafetyItem) {
      dot.classList.add("open");
    }
    if (ac.hasUnreadComms) {
      dot.classList.add("has-unread");
    }

    const tailSpan = document.createElement("span");
    tailSpan.className = "rail-ac-tail";
    tailSpan.textContent = ac.tail;

    btn.append(dot, tailSpan);
    btn.addEventListener("click", () => {
      if (!isProfileUnlocked()) return;
      setActiveAircraft(ac.id);
      navigateToPage("overview", true);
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
    const target = resolveRequestedPage(requestedPage);
    currentActivePage = target;
    setDiagnosticsActivePage(`page-${target}`);

    for (const pageId of ALL_PAGES) {
      const el = document.getElementById(`page-${pageId}`);
      if (el) {
        el.classList.toggle("hidden", pageId !== target);
      }
    }

    const mainScroll = document.getElementById("main-scroll");
    if (mainScroll) {
      mainScroll.scrollTop = 0;
    }

    renderLeftRailActiveStatesAndAircraft();
    updateWhatsNewHeaderState();

    if (typeof window !== "undefined" && window.history?.pushState) {
      const targetUrl =
        target === "board-qr"
          ? `${window.location.pathname}#board-qr`
          : window.location.pathname;
      if (pushHistory) {
        window.history.pushState({ wngmanPage: target }, "", targetUrl);
      } else if (
        (target === "board-qr" && window.location.hash.toLowerCase() !== "#board-qr") ||
        (target !== "board-qr" && window.location.hash.toLowerCase() === "#board-qr")
      ) {
        window.history.replaceState({ wngmanPage: target }, "", targetUrl);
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

  // Bind Brand Bar WHAT'S NEW button
  const whatsNewBtn = document.getElementById("btn-whats-new");
  whatsNewBtn?.addEventListener("click", () => {
    openWhatsNewModal();
    updateWhatsNewHeaderState();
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
    if (
      !isProfileUnlocked() &&
      currentActivePage !== "profile" &&
      currentActivePage !== "board-qr"
    ) {
      navigateToPage("profile", false);
    } else {
      renderLeftRailActiveStatesAndAircraft();
    }
  });

  onAppEvent("aircraft_changed", () => {
    if (AIRCRAFT_SUBPAGES.has(currentActivePage) && !getActiveAircraft()) {
      navigateToPage(isProfileUnlocked() ? "home" : "profile", false);
      return;
    }
    renderLeftRailActiveStatesAndAircraft();
  });

  onAppEvent("weather_changed", () => {
    updateWeatherRailBadge();
  });

  onAppEvent("lobbies_status_changed", ({ hasUnread, totalVoiceCount, hotMicActive }) => {
    const dotEl = document.getElementById("rail-lobbies-dot");
    const voiceEl = document.getElementById("rail-lobbies-voice");
    const lobbiesBtn = document.getElementById("rail-btn-lobbies");

    dotEl?.classList.toggle("hidden", !hasUnread);
    if (voiceEl) {
      voiceEl.textContent = totalVoiceCount > 0 ? `🔊 ${totalVoiceCount}` : "";
      voiceEl.classList.toggle("hidden", totalVoiceCount <= 0);
    }
    lobbiesBtn?.classList.toggle("hotmic-flash", hotMicActive);
  });

  const isBoardQrHash = (): boolean =>
    typeof window !== "undefined" &&
    window.location.hash.trim().toLowerCase() === "#board-qr";

  // Seed 2-level history sentinel so Back never exits standalone PWA mode
  const bootPage: PageId = isBoardQrHash()
    ? "board-qr"
    : isProfileUnlocked()
      ? "home"
      : "profile";
  if (typeof window !== "undefined" && window.history?.replaceState) {
    const bootUrl =
      bootPage === "board-qr"
        ? `${window.location.pathname}#board-qr`
        : window.location.pathname;
    window.history.replaceState({ wngmanRoot: true }, "", bootUrl);
    window.history.pushState({ wngmanPage: bootPage }, "", bootUrl);

    window.addEventListener("hashchange", () => {
      if (isBoardQrHash() && currentActivePage !== "board-qr") {
        navigateToPage("board-qr", false);
      }
    });

    window.addEventListener("popstate", () => {
      if (isBoardQrHash() && currentActivePage !== "board-qr") {
        navigateToPage("board-qr", false);
        return;
      }
      // Immediately replenish sentinel entry so repeated Back taps stay inside PWA
      const curUrl =
        currentActivePage === "board-qr"
          ? `${window.location.pathname}#board-qr`
          : window.location.pathname;
      window.history.pushState(
        { wngmanPage: currentActivePage },
        "",
        curUrl
      );

      if (isPocketLockActive()) {
        return;
      }
      if (hasOpenModal()) {
        closeTopModal();
        return;
      }

      const backTarget = computeBackTargetPage(currentActivePage);
      if (backTarget !== currentActivePage) {
        navigateToPage(backTarget, false);
      }
    });
  }

  // Dual UTC + Local Station Clock tick
  updateRailClockAndStation();
  updateWeatherRailBadge();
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
