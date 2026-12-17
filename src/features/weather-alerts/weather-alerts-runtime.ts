import {
  getHomeStation3,
  getHomeStationIcao,
  getProfile
} from "@entities/profile/store";
import {
  fetchStationWeather,
  getCachedWeather,
  initWeatherStore
} from "@entities/weather/store";
import {
  createWeatherAlertRuntimeTracker,
  dismissWeatherAlertPhase,
  evaluateStationWeatherAlerts,
  resetWeatherAlertRuntimeTracker,
  type EvaluatedWeatherAlert,
  type StationWeatherAlertEvaluation
} from "@entities/weather-alerts/evaluator";
import {
  getCompanyWeatherAlerts,
  initCompanyWeatherAlertsStore,
  onCompanyWeatherAlertsChange
} from "@entities/weather-alerts/store";
import {
  openWeatherAlertDetailModal,
  resolveWeatherAlertSilhouetteKind,
  type WeatherAlertModalEntry
} from "@features/weather-alerts/weather-alert-modal";
import {
  notifyWeatherPageAlertsBridgeChanged,
  registerWeatherPageAlertsBridge
} from "@features/weather-alerts/weather-page-bridge";
import { onAppEvent, type PageId } from "@shared/lib/events";
import { isStudioHashRoute } from "@shared/lib/format";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { createStatusSilhouette } from "@shared/ui/icons";

export const WEATHER_ALERT_POLL_INTERVAL_MS = 15 * 60_000;
export const WEATHER_ALERT_POLL_JITTER_MAX_MS = 30_000;

const ROOT_BANNER_PAGES = new Set<PageId>([
  "home",
  "lobbies",
  "library",
  "profile"
]);

let initialized = false;
let getActivePageRef: (() => PageId) | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollInFlight = false;
let lastKnownStationIcao = "";
let lastPhoneBreakpoint = false;
const tracker = createWeatherAlertRuntimeTracker("");

let latestEvaluation: StationWeatherAlertEvaluation = {
  stationIcao: "",
  hasWeatherSnapshot: false,
  isStale: false,
  fetchedAt: null,
  railBadge: "none",
  allAlerts: [],
  undismissedRootAlerts: [],
  hourlyMatches: []
};

function resolveCurrentPageId(): PageId {
  if (getActivePageRef) return getActivePageRef();
  for (const id of ["home", "lobbies", "library", "profile", "weather"] as const) {
    const el = document.getElementById(`page-${id}`);
    if (el && !el.classList.contains("hidden")) return id;
  }
  return "home";
}

function ensureRootAlertHostEl(): HTMLElement | null {
  let host = document.getElementById("wx-root-alert-host");
  if (host) return host;
  const mainScroll = document.getElementById("main-scroll");
  if (!mainScroll) return null;
  host = createDomEl(
    "div",
    "wx-root-alert-host hidden",
    undefined,
    "wx-root-alert-host"
  );
  host.setAttribute("role", "region");
  host.setAttribute("aria-label", "COMPANY WEATHER ALERTS");
  const pageHome = document.getElementById("page-home");
  if (pageHome && pageHome.parentElement === mainScroll) {
    mainScroll.insertBefore(host, pageHome);
  } else {
    mainScroll.prepend(host);
  }
  return host;
}

function toModalEntry(alert: EvaluatedWeatherAlert): WeatherAlertModalEntry {
  return {
    rule: alert.rule,
    phase: alert.phase,
    upcomingTime24: alert.upcomingTime24,
    sample: alert.sample
  };
}

function openDetailModalForEntries(
  entries: readonly WeatherAlertModalEntry[]
): void {
  const prof = getProfile();
  openWeatherAlertDetailModal({
    entries,
    tempUnit: prof.tempUnit,
    windUnit: prof.windUnit,
    stationRaw: getHomeStation3() || latestEvaluation.stationIcao,
    fetchedAt: latestEvaluation.fetchedAt,
    isStale: latestEvaluation.isStale
  });
}

function renderLeftRailWeatherBadge(): void {
  const badgeEl = document.getElementById("rail-wx-alert");
  if (!badgeEl) return;
  badgeEl.textContent = "";
  const state = latestEvaluation.railBadge;
  badgeEl.dataset.wxBadge = state;

  if (state === "none" || getCompanyWeatherAlerts().length === 0) {
    badgeEl.className = "rail-wx-alert hidden";
    return;
  }

  if (state === "active_safety") {
    badgeEl.className = "rail-wx-alert is-safety is-active";
    badgeEl.appendChild(createStatusSilhouette("warning"));
  } else if (state === "active_ops") {
    badgeEl.className = "rail-wx-alert is-ops is-active";
    badgeEl.appendChild(createStatusSilhouette("caution"));
  } else if (state === "upcoming_safety") {
    badgeEl.className = "rail-wx-alert is-safety is-upcoming";
    badgeEl.appendChild(createStatusSilhouette("warningHollow"));
  } else {
    badgeEl.className = "rail-wx-alert is-ops is-upcoming";
    badgeEl.appendChild(createStatusSilhouette("cautionHollow"));
  }
}

function renderRootPageAlertBanners(): void {
  const rules = getCompanyWeatherAlerts();
  const existingHost = document.getElementById("wx-root-alert-host");
  if (rules.length === 0) {
    existingHost?.remove();
    return;
  }

  const activePage = resolveCurrentPageId();
  const undismissed = latestEvaluation.undismissedRootAlerts;
  if (!ROOT_BANNER_PAGES.has(activePage) || undismissed.length === 0) {
    if (existingHost) {
      existingHost.textContent = "";
      existingHost.classList.add("hidden");
    }
    return;
  }

  const host = ensureRootAlertHostEl();
  if (!host) return;
  host.textContent = "";
  host.classList.remove("hidden");

  const isPhonePortrait =
    typeof window !== "undefined" && window.innerWidth <= 480;
  const maxVisible = isPhonePortrait ? 1 : 2;
  const visible = undismissed.slice(0, maxVisible);
  const overflowCount = Math.max(0, undismissed.length - visible.length);

  visible.forEach((alert, idx) => {
    const row = createDomEl(
      "div",
      `wx-root-banner-row is-${alert.rule.alertType.toLowerCase()} is-${alert.phase}`
    );
    row.dataset.alertId = alert.rule.packItemId;
    row.dataset.alertType = alert.rule.alertType;
    row.dataset.alertPhase = alert.phase;

    const mainBtn = createDomBtn("wx-root-banner-main", undefined, () => {
      openDetailModalForEntries([toModalEntry(alert)]);
    });
    const iconSpan = createDomEl("span", "wx-root-banner-icon");
    iconSpan.appendChild(
      createStatusSilhouette(
        resolveWeatherAlertSilhouetteKind(alert.rule.alertType, alert.phase)
      )
    );
    const titleSpan = createDomEl(
      "span",
      "wx-root-banner-text slashed-nums",
      alert.bannerHeadline
    );
    mainBtn.append(iconSpan, titleSpan);
    row.appendChild(mainBtn);

    if (overflowCount > 0 && idx === visible.length - 1) {
      const moreLabel = isPhonePortrait
        ? `+${overflowCount}`
        : `+${overflowCount} MORE`;
      const moreBtn = createDomBtn(
        "wx-root-more-btn slashed-nums",
        moreLabel,
        () => {
          openDetailModalForEntries(undismissed.map(toModalEntry));
        },
        "btn-wx-root-more"
      );
      row.appendChild(moreBtn);
    }

    const dismissBtn = createDomBtn(
      "wx-root-dismiss-btn",
      "✕",
      () => {
        dismissWeatherAlertPhase(tracker, alert.rule.id, alert.phase);
        evaluateAndRenderAllSurfaces();
      }
    );
    dismissBtn.setAttribute(
      "aria-label",
      `DISMISS WEATHER ALERT: ${alert.rule.title}`
    );
    dismissBtn.title = "DISMISS ALERT BANNER";
    row.appendChild(dismissBtn);

    host.appendChild(row);
  });
}

function syncCompanyAlertsBlockOnWeatherPage(blockEl: HTMLElement): void {
  blockEl.textContent = "";
  const alerts = latestEvaluation.allAlerts;
  if (getCompanyWeatherAlerts().length === 0 || alerts.length === 0) {
    blockEl.classList.add("hidden");
    return;
  }

  blockEl.classList.remove("hidden");
  for (const alert of alerts) {
    const rowBtn = createDomBtn(
      `wx-company-alert-row is-${alert.rule.alertType.toLowerCase()} is-${alert.phase}`,
      undefined,
      () => {
        openDetailModalForEntries([toModalEntry(alert)]);
      }
    );
    rowBtn.dataset.alertId = alert.rule.packItemId;
    rowBtn.dataset.alertType = alert.rule.alertType;
    rowBtn.dataset.alertPhase = alert.phase;

    const iconWrap = createDomEl("span", "wx-company-alert-icon");
    iconWrap.appendChild(
      createStatusSilhouette(
        resolveWeatherAlertSilhouetteKind(alert.rule.alertType, alert.phase)
      )
    );
    const headlineEl = createDomEl(
      "span",
      "wx-company-alert-headline slashed-nums",
      alert.bannerHeadline
    );
    const companyPill = createDomEl("span", "wx-company-pill", "COMPANY");
    rowBtn.append(iconWrap, headlineEl, companyPill);
    blockEl.appendChild(rowBtn);
  }
}

function decorateWeatherPageForecastChip(
  chipEl: HTMLElement,
  timeEl: HTMLElement,
  hourIndex: number
): void {
  if (getCompanyWeatherAlerts().length === 0) return;
  const match = latestEvaluation.hourlyMatches[hourIndex];
  if (!match || match.matchingRules.length === 0 || !match.topSeverity) return;

  const isSafety = match.topSeverity === "SAFETY";
  chipEl.classList.add("has-wx-alert", isSafety ? "is-safety" : "is-ops");
  chipEl.dataset.wxHourSeverity = match.topSeverity;
  chipEl.dataset.wxHourMatchCount = String(match.matchingRules.length);
  chipEl.setAttribute("role", "button");
  chipEl.tabIndex = 0;
  chipEl.setAttribute(
    "aria-label",
    `${match.time24} FORECAST — ${match.matchingRules.length} ${match.topSeverity} WEATHER ALERT${match.matchingRules.length > 1 ? "S" : ""}`
  );

  const badgeIcon = createDomEl("span", "wx-hour-badge-icon");
  badgeIcon.appendChild(
    createStatusSilhouette(isSafety ? "warning" : "caution")
  );
  timeEl.prepend(badgeIcon);

  const openForHour = (): void => {
    openDetailModalForEntries(
      match.matchingRules.map((rule) => ({
        rule,
        phase: "upcoming",
        upcomingTime24: match.time24,
        sample: match.sample
      }))
    );
  };
  chipEl.addEventListener("click", openForHour);
  chipEl.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      openForHour();
    }
  });
}

function evaluateAndRenderAllSurfaces(): void {
  const rules = getCompanyWeatherAlerts();
  const stationIcao = getHomeStationIcao();

  if (stationIcao !== lastKnownStationIcao) {
    lastKnownStationIcao = stationIcao;
    resetWeatherAlertRuntimeTracker(tracker, stationIcao);
  }

  latestEvaluation = evaluateStationWeatherAlerts({
    rules,
    snapshot: stationIcao ? getCachedWeather(stationIcao) : null,
    stationRaw: stationIcao,
    tracker
  });

  renderLeftRailWeatherBadge();
  renderRootPageAlertBanners();
  notifyWeatherPageAlertsBridgeChanged();
}

function clearForegroundPollTimer(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function shouldRunWeatherAlertPolling(): boolean {
  if (typeof document === "undefined") return false;
  if (isStudioHashRoute(location.hash)) return false;
  return (
    getCompanyWeatherAlerts().length > 0 && Boolean(getHomeStationIcao())
  );
}

async function pollStationWeatherIfDue(onlyIfOlderThan15Min: boolean): Promise<void> {
  if (!shouldRunWeatherAlertPolling() || pollInFlight) return;
  if (document.visibilityState !== "visible") return;
  if (typeof navigator !== "undefined" && !navigator.onLine) return;

  const icao = getHomeStationIcao();
  if (!icao) return;

  if (onlyIfOlderThan15Min) {
    const cached = getCachedWeather(icao);
    if (cached && Date.now() - cached.fetchedAt <= WEATHER_ALERT_POLL_INTERVAL_MS) {
      return;
    }
  }

  pollInFlight = true;
  try {
    await fetchStationWeather(icao, false);
  } finally {
    pollInFlight = false;
    evaluateAndRenderAllSurfaces();
  }
}

function scheduleNextForegroundPoll(): void {
  clearForegroundPollTimer();
  if (!shouldRunWeatherAlertPolling()) return;
  if (document.visibilityState !== "visible") return;

  const jitterMs = Math.floor(Math.random() * WEATHER_ALERT_POLL_JITTER_MAX_MS);
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollStationWeatherIfDue(false).finally(() => {
      scheduleNextForegroundPoll();
    });
  }, WEATHER_ALERT_POLL_INTERVAL_MS + jitterMs);
}

function syncHydrationAndPollingForCurrentState(): void {
  const rules = getCompanyWeatherAlerts();
  const icao = getHomeStationIcao();

  if (rules.length === 0) {
    clearForegroundPollTimer();
    registerWeatherPageAlertsBridge(null);
    evaluateAndRenderAllSurfaces();
    return;
  }

  registerWeatherPageAlertsBridge({
    syncCompanyAlertsBlock: syncCompanyAlertsBlockOnWeatherPage,
    decorateForecastHourChip: decorateWeatherPageForecastChip
  });

  if (icao && !getCachedWeather(icao)) {
    void initWeatherStore(icao).then(() => {
      evaluateAndRenderAllSurfaces();
      void pollStationWeatherIfDue(true);
    });
  } else {
    void pollStationWeatherIfDue(true);
  }

  evaluateAndRenderAllSurfaces();
  scheduleNextForegroundPoll();
}

export function syncWeatherAlertsRuntimeNow(): void {
  void initCompanyWeatherAlertsStore().then(() => {
    syncHydrationAndPollingForCurrentState();
  });
}

export function initWeatherAlertsRuntime(
  getActivePageFn?: () => PageId
): void {
  if (getActivePageFn) getActivePageRef = getActivePageFn;
  if (initialized) {
    syncWeatherAlertsRuntimeNow();
    return;
  }
  initialized = true;
  lastPhoneBreakpoint =
    typeof window !== "undefined" && window.innerWidth <= 480;

  onCompanyWeatherAlertsChange(() => {
    syncHydrationAndPollingForCurrentState();
  });

  onAppEvent("weather_changed", () => {
    evaluateAndRenderAllSurfaces();
  });

  onAppEvent("navigate", () => {
    renderRootPageAlertBanners();
  });

  onAppEvent("profile_changed", () => {
    const nextIcao = getHomeStationIcao();
    const stationChanged = nextIcao !== lastKnownStationIcao;
    if (stationChanged) {
      lastKnownStationIcao = nextIcao;
      resetWeatherAlertRuntimeTracker(tracker, nextIcao);
    }
    syncHydrationAndPollingForCurrentState();
  });

  onAppEvent("storage_reset_pre_teardown", () => {
    clearForegroundPollTimer();
    lastKnownStationIcao = "";
    resetWeatherAlertRuntimeTracker(tracker, "");
    registerWeatherPageAlertsBridge(null);
    evaluateAndRenderAllSurfaces();
  });

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        void pollStationWeatherIfDue(true);
        scheduleNextForegroundPoll();
      } else {
        clearForegroundPollTimer();
      }
    });
  }

  if (typeof window !== "undefined") {
    window.addEventListener("online", () => {
      if (document.visibilityState === "visible") {
        void pollStationWeatherIfDue(true);
        scheduleNextForegroundPoll();
      }
    });
    window.addEventListener("resize", () => {
      const nowPhone = window.innerWidth <= 480;
      if (nowPhone !== lastPhoneBreakpoint) {
        lastPhoneBreakpoint = nowPhone;
        renderRootPageAlertBanners();
      }
    });
  }

  syncWeatherAlertsRuntimeNow();
}
