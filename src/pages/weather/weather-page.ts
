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
  formatTempValue,
  formatWeatherLastUpdated,
  formatWindValue,
  getCachedWeather,
  type WeatherStationSnapshot
} from "@entities/weather/store";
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
import { showToast } from "@shared/ui/toast-modal";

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

function makeMetricCard(labelText: string): {
  readonly card: HTMLElement;
  readonly valEl: HTMLElement;
} {
  const card = document.createElement("div");
  card.className = "wx-metric-card";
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

  // 1. Header with 3-letter STATION, LAST UPDATED badge, °F/°C, MPH/KT & ↻ REFRESH
  const header = document.createElement("div");
  header.className = "page-header";

  const titleCol = document.createElement("div");
  titleCol.style.display = "flex";
  titleCol.style.flexDirection = "column";
  titleCol.style.gap = "4px";

  const titleEl = document.createElement("h1");
  titleEl.textContent = "WEATHER";

  const updatedBadge = document.createElement("span");
  updatedBadge.className = "wx-offline-badge hidden";

  titleCol.append(titleEl, updatedBadge);

  const controlsRow = document.createElement("div");
  controlsRow.className = "page-header-actions";

  // Temp toggle (°F | °C)
  const tempBtn = document.createElement("button");
  tempBtn.type = "button";
  tempBtn.className = "wx-unit-flag";
  const segF = document.createElement("span");
  segF.className = "wx-unit-seg";
  segF.textContent = "°F";
  const segC = document.createElement("span");
  segC.className = "wx-unit-seg";
  segC.textContent = "°C";
  tempBtn.append(segF, segC);

  // Wind toggle (MPH | KT)
  const windBtn = document.createElement("button");
  windBtn.type = "button";
  windBtn.className = "wx-unit-flag";
  const segMph = document.createElement("span");
  segMph.className = "wx-unit-seg";
  segMph.textContent = "MPH";
  const segKt = document.createElement("span");
  segKt.className = "wx-unit-seg";
  segKt.textContent = "KT";
  windBtn.append(segMph, segKt);

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn-secondary";
  refreshBtn.textContent = "↻ REFRESH";

  controlsRow.append(tempBtn, windBtn, refreshBtn);
  header.append(titleCol, controlsRow);

  // 2. Severe / Aviation WX Alert Banner
  const alertBanner = document.createElement("div");
  alertBanner.className = "wx-alert-banner hidden";

  // 3. 4 Metric Cards
  const metricsGrid = document.createElement("div");
  metricsGrid.className = "wx-metrics-grid";
  const tempMetric = makeMetricCard("TEMPERATURE");
  const humMetric = makeMetricCard("HUMIDITY");
  const windMetric = makeMetricCard("WIND");
  const altimMetric = makeMetricCard("ALTIMETER");
  metricsGrid.append(
    tempMetric.card,
    humMetric.card,
    windMetric.card,
    altimMetric.card
  );

  // 4. 12-Hour Forecast Strip Card
  const forecastCard = document.createElement("div");
  forecastCard.className = "card";
  const forecastTitle = document.createElement("h2");
  forecastTitle.textContent = "12-HOUR FORECAST";
  const hourlyStrip = document.createElement("div");
  hourlyStrip.className = "wx-hourly-strip";
  forecastCard.append(forecastTitle, hourlyStrip);

  // 5. Interactive NEXRAD Radar Card (RE-CENTER + PAUSE/PLAY)
  const radarCard = document.createElement("div");
  radarCard.className = "card radar-card";

  const radarControls = document.createElement("div");
  radarControls.className = "radar-controls";

  const radarTimeLabel = document.createElement("div");
  radarTimeLabel.className = "radar-time-label";
  radarTimeLabel.textContent = "LIVE NEXRAD • LIVE";

  const radarBtnGroup = document.createElement("div");
  radarBtnGroup.className = "radar-btn-group";

  const recenterBtn = document.createElement("button");
  recenterBtn.type = "button";
  recenterBtn.className = "btn-secondary btn-xs";
  recenterBtn.textContent = "RE-CENTER";
  recenterBtn.addEventListener("click", () => recenterWeatherRadar());

  const playPauseBtn = document.createElement("button");
  playPauseBtn.type = "button";
  playPauseBtn.className = "btn-secondary btn-xs";
  playPauseBtn.textContent = "PAUSE";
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
    titleEl.textContent = `WEATHER — STATION: ${sta3}`;

    segF.classList.toggle("active", prof.tempUnit === "F");
    segC.classList.toggle("active", prof.tempUnit === "C");
    segMph.classList.toggle("active", prof.windUnit === "MPH");
    segKt.classList.toggle("active", prof.windUnit === "KT");

    if (snap?.fetchedAt) {
      updatedBadge.textContent = formatWeatherLastUpdated(snap.fetchedAt, sta3);
      updatedBadge.classList.remove("hidden");
    } else {
      updatedBadge.classList.add("hidden");
    }

    // Alerts
    alertBanner.innerHTML = "";
    if (snap && snap.alerts.length > 0) {
      alertBanner.classList.remove("hidden");
      for (const a of snap.alerts) {
        const line = document.createElement("div");
        line.textContent = `⚠ ${a.event || a.headline}`;
        alertBanner.appendChild(line);
      }
    } else {
      alertBanner.classList.add("hidden");
    }

    // 4 Metrics
    tempMetric.valEl.textContent = formatTempValue(
      snap?.tempC ?? null,
      prof.tempUnit
    );
    humMetric.valEl.textContent =
      snap?.humidityPct !== null && snap?.humidityPct !== undefined
        ? `${Math.round(snap.humidityPct)}%`
        : "--%";

    windMetric.valEl.innerHTML = "";
    const arrowEl = createWindArrowElement(snap?.windDirDeg ?? null);
    if (arrowEl) windMetric.valEl.appendChild(arrowEl);
    const windSpan = document.createElement("span");
    windSpan.textContent = formatWindValue(
      snap?.windSpeedKt ?? null,
      snap?.windGustKt ?? null,
      prof.windUnit
    );
    windMetric.valEl.appendChild(windSpan);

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
        tempDiv.className = "wx-hour-temp";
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
        popDiv.className = "wx-hour-meta";
        popDiv.style.color = "var(--blue)";
        popDiv.textContent = `💧 ${Math.round(h.popPct)}%`;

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
    if (!icao || fetchingNow) return;
    fetchingNow = true;
    refreshBtn.disabled = true;
    renderSnapshot(getCachedWeather(icao));

    const res = await fetchStationWeather(icao, force);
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

  renderSnapshot(getCachedWeather(getHomeStationIcao()));
}
