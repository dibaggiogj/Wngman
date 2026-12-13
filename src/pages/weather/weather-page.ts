import {
  getHomeStation3,
  getHomeStationIcao,
  getProfile,
  updateProfile
} from "@entities/profile/store";
import {
  convertKnotsToUnit,
  fetchStationWeather,
  formatAltimeterValue,
  formatSustainedWindValue,
  formatTempValue,
  formatWeatherLastUpdated,
  formatWindGustValue,
  getCachedWeather,
  type WeatherStationSnapshot
} from "@entities/weather/store";
import { openMechanicAppGuidePreview } from "@features/device-guides/device-guides";
import {
  computeWindArrowRotation,
  mountOrUpdateWeatherRadar,
  pauseWeatherRadarLoop,
  recenterWeatherRadar,
  resumeWeatherRadarLoop,
  toggleWeatherRadarPlayback
} from "@features/weather-radar/radar-controller";
import { onAppEvent } from "@shared/lib/events";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

const WEATHER_STALE_MS = 60 * 60_000;

function createWindArrowElement(deg: number | null): HTMLSpanElement | null {
  const rot = computeWindArrowRotation(deg);
  if (rot === null) return null;
  const arrow = document.createElement("span");
  arrow.className = "wx-wind-arrow";
  arrow.style.transform = `rotate(${rot}deg)`;
  arrow.title = `WIND FROM ${Math.round(deg ?? 0)}°`;
  arrow.textContent = "↑";
  return arrow;
}

function makeMetricCard(
  labelText: string,
  extraClass = ""
): {
  readonly card: HTMLElement;
  readonly valEl: HTMLElement;
} {
  const card = document.createElement("div");
  card.className = extraClass
    ? `wx-metric-card ${extraClass}`
    : "wx-metric-card";
  const lbl = document.createElement("div");
  lbl.className = "wx-metric-label";
  lbl.textContent = labelText;
  const valEl = document.createElement("div");
  valEl.className = "wx-metric-val";
  valEl.textContent = "--";
  card.append(lbl, valEl);
  return { card, valEl };
}

export function mountWeatherPage(container: HTMLElement): void {
  container.innerHTML = "";
  let isOfflineView = false;
  let fetchingNow = false;
  let fetchRequestSeq = 0;
  let activeFetchStation = "";

  // 1. Compact Header (3-letter STATION, LAST UPDATED badge, subdued °F / MPH toggles & refresh)
  const header = document.createElement("div");
  header.className = "wx-header";

  const titleCol = document.createElement("div");
  titleCol.className = "wx-header-left";

  const titleEl = document.createElement("h1");
  titleEl.textContent = "WEATHER";

  const updatedBadge = document.createElement("span");
  updatedBadge.className = "wx-offline-badge hidden";

  titleCol.append(titleEl, updatedBadge);

  const controlsRow = document.createElement("div");
  controlsRow.className = "wx-controls-row";
  controlsRow.dataset.singleRow = "true";

  const tempBtn = document.createElement("button");
  tempBtn.type = "button";
  tempBtn.className = "btn-unit-amber";
  tempBtn.id = "btn-wx-temp-unit";

  const windBtn = document.createElement("button");
  windBtn.type = "button";
  windBtn.className = "btn-unit-amber";
  windBtn.id = "btn-wx-wind-unit";

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn-icon-refresh";
  refreshBtn.id = "btn-wx-refresh";
  setButtonIcon(refreshBtn, "refresh", "REFRESH WEATHER");

  const wxGuideBtn = document.createElement("button");
  wxGuideBtn.type = "button";
  wxGuideBtn.className = "btn-help-q wx-guide-btn";
  wxGuideBtn.id = "btn-wx-guide";
  setButtonIcon(wxGuideBtn, "helpQuestion", "WEATHER GUIDE");
  wxGuideBtn.addEventListener("click", () => {
    openMechanicAppGuidePreview("weather");
  });

  controlsRow.append(tempBtn, windBtn, refreshBtn);
  header.append(titleCol, controlsRow, wxGuideBtn);

  // 2. Severe / Aviation WX Alert Banner
  const alertBanner = document.createElement("div");
  alertBanner.className = "wx-alert-banner hidden";

  // 3. 5 Compact Read-Only Telemetry Cards (TEMPERATURE | HUMIDITY | WIND | GUST | ALTIMETER)
  const metricsGrid = document.createElement("div");
  metricsGrid.className = "wx-metrics-grid";
  const tempMetric = makeMetricCard("TEMPERATURE", "wx-metric-temp");
  const humMetric = makeMetricCard("HUMIDITY", "wx-metric-hum");
  const windMetric = makeMetricCard("WIND", "wx-metric-wind");
  const gustMetric = makeMetricCard("GUST", "wx-metric-gust");
  const altimMetric = makeMetricCard("ALTIMETER", "wx-metric-altim");
  metricsGrid.append(
    tempMetric.card,
    humMetric.card,
    windMetric.card,
    gustMetric.card,
    altimMetric.card
  );

  // 4. 12-Hour Forecast Strip Section (Flattened, Zero Box-in-Box Nesting — W-3 / G-5)
  const forecastCard = document.createElement("div");
  forecastCard.className = "wx-forecast-section";
  const forecastTitle = document.createElement("h2");
  forecastTitle.className = "wx-section-title";
  forecastTitle.textContent = "12-HOUR FORECAST";
  const hourlyStrip = document.createElement("div");
  hourlyStrip.className = "wx-hourly-strip";
  forecastCard.append(forecastTitle, hourlyStrip);

  // 5. Interactive NEXRAD Radar Section (Unboxed G-5 Canvas + Icon-Only RE-CENTER + PAUSE/PLAY)
  const radarCard = document.createElement("div");
  radarCard.className = "wx-radar-section";

  const radarControls = document.createElement("div");
  radarControls.className = "radar-controls";
  radarControls.dataset.singleRow = "true";

  const radarTimeLabel = document.createElement("div");
  radarTimeLabel.className = "radar-time-label";
  radarTimeLabel.textContent = "LIVE NEXRAD • LIVE";

  const radarBtnGroup = document.createElement("div");
  radarBtnGroup.className = "radar-btn-group";

  const recenterBtn = document.createElement("button");
  recenterBtn.type = "button";
  recenterBtn.className = "btn-secondary btn-icon-sq";
  recenterBtn.id = "btn-radar-recenter";
  setButtonIcon(recenterBtn, "recenter", "RE-CENTER RADAR ON STATION");
  recenterBtn.addEventListener("click", () => recenterWeatherRadar());

  const playPauseBtn = document.createElement("button");
  playPauseBtn.type = "button";
  playPauseBtn.className = "btn-secondary btn-icon-sq";
  playPauseBtn.id = "btn-radar-play-pause";
  setButtonIcon(playPauseBtn, "pause", "PAUSE RADAR LOOP");
  playPauseBtn.addEventListener("click", () => {
    toggleWeatherRadarPlayback();
  });

  radarBtnGroup.append(recenterBtn, playPauseBtn);
  radarControls.append(radarTimeLabel, radarBtnGroup);

  const radarMapEl = document.createElement("div");
  radarMapEl.id = "radar-map";

  radarCard.append(radarControls, radarMapEl);

  container.append(header, alertBanner, metricsGrid, forecastCard, radarCard);

  const renderSnapshot = (snap: WeatherStationSnapshot | null): void => {
    const prof = getProfile();
    const sta3 = getHomeStation3() || "---";
    titleEl.textContent = `WEATHER • ${sta3}`;

    const activeTemp = `°${prof.tempUnit}`;
    const nextTemp = prof.tempUnit === "F" ? "°C" : "°F";
    tempBtn.textContent = activeTemp;
    const tempAria = `TEMPERATURE UNIT: ${activeTemp} (TAP FOR ${nextTemp})`;
    tempBtn.setAttribute("aria-label", tempAria);
    tempBtn.title = tempAria;

    const activeWind = prof.windUnit;
    const nextWind = prof.windUnit === "MPH" ? "KT" : "MPH";
    windBtn.textContent = activeWind;
    const windAria = `WIND SPEED UNIT: ${activeWind} (TAP FOR ${nextWind})`;
    windBtn.setAttribute("aria-label", windAria);
    windBtn.title = windAria;

    refreshBtn.classList.toggle("spinning", fetchingNow);

    if (snap?.fetchedAt) {
      const isStale = Date.now() - snap.fetchedAt > WEATHER_STALE_MS;
      setNonDanglingText(
        updatedBadge,
        formatWeatherLastUpdated(snap.fetchedAt, sta3)
      );
      updatedBadge.classList.toggle("is-stale", isStale);
      updatedBadge.classList.toggle("is-offline", isOfflineView);
      updatedBadge.classList.remove("hidden");
    } else {
      updatedBadge.classList.remove("is-stale", "is-offline");
      updatedBadge.classList.add("hidden");
    }

    alertBanner.innerHTML = "";
    if (snap && snap.alerts.length > 0) {
      alertBanner.classList.remove("hidden");
      for (const a of snap.alerts) {
        const line = document.createElement("div");
        line.className = "wx-alert-line";
        line.append(
          createUiIcon("warningOutline"),
          document.createTextNode(a.event || a.headline)
        );
        alertBanner.appendChild(line);
      }
    } else {
      alertBanner.classList.add("hidden");
    }

    // 5 Telemetry Cards (Crisp white nominal values; amber strictly on real advisories/freezing/high gusts — W-2 / G-9)
    tempMetric.valEl.textContent = formatTempValue(
      snap?.tempC ?? null,
      prof.tempUnit
    );
    tempMetric.valEl.classList.toggle(
      "is-advisory",
      snap?.tempC !== null && snap?.tempC !== undefined && snap.tempC <= 0
    );
    humMetric.valEl.textContent =
      snap?.humidityPct !== null && snap?.humidityPct !== undefined
        ? `${Math.round(snap.humidityPct)}%`
        : "--%";

    windMetric.valEl.innerHTML = "";
    const isVar = Boolean(snap?.windVariable);
    const hasPosWind = (snap?.windSpeedKt ?? 0) > 0;
    const arrowEl =
      !isVar && hasPosWind
        ? createWindArrowElement(snap?.windDirDeg ?? null)
        : null;
    if (arrowEl) windMetric.valEl.appendChild(arrowEl);
    const windSpan = document.createElement("span");
    windSpan.textContent = formatSustainedWindValue(
      snap?.windSpeedKt ?? null,
      prof.windUnit,
      isVar
    );
    windMetric.valEl.appendChild(windSpan);
    windMetric.valEl.classList.toggle(
      "is-advisory",
      (snap?.windSpeedKt ?? 0) >= 25
    );

    gustMetric.valEl.textContent = formatWindGustValue(
      snap?.windGustKt ?? null,
      snap?.windSpeedKt ?? null,
      prof.windUnit,
      snap !== null &&
        (snap.windSpeedKt !== null || snap.windGustKt !== null)
    );
    gustMetric.valEl.classList.toggle(
      "is-advisory",
      (snap?.windGustKt ?? 0) >= 25
    );

    altimMetric.valEl.textContent = formatAltimeterValue(
      snap?.altimeterInHg ?? null
    );

    // 12-Hour Strip
    hourlyStrip.innerHTML = "";
    const hourly = snap?.hourly ?? [];
    if (hourly.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = isOfflineView
        ? "NO CACHED FORECAST ON THIS DEVICE YET"
        : fetchingNow
          ? "LOADING 12-HOUR FORECAST..."
          : "NO HOURLY FORECAST AVAILABLE";
      hourlyStrip.appendChild(empty);
    } else {
      const tz = getStationTimezone(sta3);
      for (const h of hourly.slice(0, 12)) {
        const chip = document.createElement("div");
        chip.className = "wx-hour-chip";

        const timeDiv = document.createElement("div");
        timeDiv.className = "wx-hour-time";
        const parsedMs = Date.parse(h.timeIso);
        timeDiv.textContent = Number.isFinite(parsedMs)
          ? formatTime24(parsedMs, tz)
          : h.timeIso.slice(11, 16);

        const tempDiv = document.createElement("div");
        tempDiv.className =
          h.tempC <= 0 ? "wx-hour-temp is-advisory" : "wx-hour-temp";
        tempDiv.textContent = formatTempValue(h.tempC, prof.tempUnit);

        const windDiv = document.createElement("div");
        windDiv.className = "wx-hour-meta";
        const hArrow = createWindArrowElement(h.windDirDeg);
        if (hArrow) {
          hArrow.style.marginRight = "3px";
          windDiv.appendChild(hArrow);
        }
        const hSpd = convertKnotsToUnit(h.windSpeedKt, prof.windUnit);
        const wTxt = document.createElement("span");
        wTxt.textContent = `${hSpd} ${prof.windUnit}`;
        windDiv.appendChild(wTxt);

        const popDiv = document.createElement("div");
        popDiv.className = "wx-hour-meta wx-hour-pop";
        popDiv.append(
          createUiIcon("waterDrop"),
          document.createTextNode(`${Math.round(h.popPct)}%`)
        );

        const condDiv = document.createElement("div");
        condDiv.className = "wx-hour-meta";
        condDiv.style.color = "var(--text-muted)";
        condDiv.textContent = h.shortForecast.toUpperCase();

        chip.append(timeDiv, tempDiv, windDiv, popDiv, condDiv);
        hourlyStrip.appendChild(chip);
      }
    }
  };

  const syncRadarIfVisible = (snap: WeatherStationSnapshot | null): void => {
    if (container.classList.contains("hidden")) return;
    const icao = getHomeStationIcao();
    if (!icao) return;
    mountOrUpdateWeatherRadar({
      container: radarMapEl,
      timeLabelEl: radarTimeLabel,
      playButtonEl: playPauseBtn,
      stationRaw: icao,
      lat: snap?.lat,
      lon: snap?.lon,
      isOffline: isOfflineView
    });
  };

  const triggerFetch = async (force: boolean): Promise<void> => {
    const icao = getHomeStationIcao();
    if (!icao) return;
    if (fetchingNow && activeFetchStation === icao && !force) return;
    fetchRequestSeq += 1;
    const seq = fetchRequestSeq;
    activeFetchStation = icao;
    fetchingNow = true;
    refreshBtn.disabled = true;
    renderSnapshot(getCachedWeather(icao));

    const res = await fetchStationWeather(icao, force);
    if (seq !== fetchRequestSeq || getHomeStationIcao() !== icao) {
      return;
    }
    fetchingNow = false;
    refreshBtn.disabled = false;
    isOfflineView = res.fromOfflineCache;
    renderSnapshot(res.snapshot);
    syncRadarIfVisible(res.snapshot);

    if (force) {
      if (!res.fromOfflineCache && res.snapshot) {
        showToast("WEATHER REFRESHED", "success");
      } else {
        showToast("OFFLINE — SHOWING LAST CACHED STATION WEATHER", "info");
      }
    }
  };

  tempBtn.addEventListener("click", () => {
    const next = getProfile().tempUnit === "F" ? "C" : "F";
    void updateProfile({ tempUnit: next }).then(() => {
      renderSnapshot(getCachedWeather(getHomeStationIcao()));
    });
  });

  windBtn.addEventListener("click", () => {
    const next = getProfile().windUnit === "MPH" ? "KT" : "MPH";
    void updateProfile({ windUnit: next }).then(() => {
      renderSnapshot(getCachedWeather(getHomeStationIcao()));
    });
  });

  refreshBtn.addEventListener("click", () => {
    void triggerFetch(true);
  });

  onAppEvent("navigate", ({ page }) => {
    if (page === "weather") {
      const cached = getCachedWeather(getHomeStationIcao());
      renderSnapshot(cached);
      syncRadarIfVisible(cached);
      resumeWeatherRadarLoop();
      void triggerFetch(false);
    } else {
      pauseWeatherRadarLoop();
    }
  });

  onAppEvent("profile_changed", () => {
    const cached = getCachedWeather(getHomeStationIcao());
    renderSnapshot(cached);
    if (!container.classList.contains("hidden")) {
      void triggerFetch(false);
    }
  });

  const initialCached = getCachedWeather(getHomeStationIcao());
  renderSnapshot(initialCached);
  if (!container.classList.contains("hidden")) {
    syncRadarIfVisible(initialCached);
    resumeWeatherRadarLoop();
    void triggerFetch(false);
  }
}
