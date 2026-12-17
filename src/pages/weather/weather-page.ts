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
  initWeatherStore,
  type WeatherStationSnapshot
} from "@entities/weather/store";
import { openMechanicAppGuidePreview } from "@features/device-guides/device-guides";
import {
  getWeatherPageAlertsBridge,
  subscribeWeatherPageAlertsBridge
} from "@features/weather-alerts/weather-page-bridge";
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
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

const WEATHER_STALE_MS = 60 * 60_000;

function createWindArrowElement(deg: number | null): HTMLSpanElement | null {
  const rot = computeWindArrowRotation(deg);
  if (rot === null) return null;
  const arrow = createDomEl("span", "wx-wind-arrow", "↑");
  arrow.style.transform = `rotate(${rot}deg)`;
  arrow.title = `WIND FROM ${Math.round(deg ?? 0)}°`;
  return arrow;
}

function makeMetricCard(
  labelText: string,
  extraClass = ""
): {
  readonly card: HTMLElement;
  readonly valEl: HTMLElement;
} {
  const card = createDomEl(
    "div",
    extraClass ? `wx-metric-card ${extraClass}` : "wx-metric-card"
  );
  const valEl = createDomEl("div", "wx-metric-val", "--");
  card.append(createDomEl("div", "wx-metric-label", labelText), valEl);
  return { card, valEl };
}

export function mountWeatherPage(container: HTMLElement): void {
  container.innerHTML = "";
  let isOfflineView = false;
  let fetchingNow = false;
  let fetchRequestSeq = 0;
  let activeFetchStation = "";

  // 1. Compact Header (3-letter STATION, LAST UPDATED badge, subdued °F / MPH toggles & refresh)
  const header = createDomEl("div", "wx-header");
  const titleCol = createDomEl("div", "wx-header-left");
  const titleEl = createDomEl("h1", undefined, "WEATHER");
  const updatedBadge = createDomEl("span", "wx-offline-badge hidden");
  titleCol.append(titleEl, updatedBadge);

  const controlsRow = createDomEl("div", "wx-controls-row");
  controlsRow.dataset.singleRow = "true";

  const tempBtn = createDomBtn(
    "btn-unit-amber",
    undefined,
    undefined,
    "btn-wx-temp-unit"
  );
  const windBtn = createDomBtn(
    "btn-unit-amber",
    undefined,
    undefined,
    "btn-wx-wind-unit"
  );
  const refreshBtn = createDomBtn(
    "btn-icon-refresh",
    undefined,
    undefined,
    "btn-wx-refresh"
  );
  setButtonIcon(refreshBtn, "refresh", "REFRESH WEATHER");

  const wxGuideBtn = createDomBtn(
    "btn-help-q wx-guide-btn",
    undefined,
    () => openMechanicAppGuidePreview("weather"),
    "btn-wx-guide"
  );
  setButtonIcon(wxGuideBtn, "helpQuestion", "WEATHER GUIDE");

  controlsRow.append(tempBtn, windBtn, refreshBtn);
  header.append(titleCol, controlsRow, wxGuideBtn);

  // 2. Persistent Company Pack Weather Alerts Block (Flat G-5 Hairlines, Non-Dismissable)
  const companyAlertsBlock = createDomEl(
    "div",
    "wx-company-alerts-block hidden",
    undefined,
    "wx-company-alerts-block"
  );

  // 3. 5 Compact Read-Only Telemetry Cards (TEMPERATURE | HUMIDITY | WIND | GUST | ALTIMETER)
  const metricsGrid = createDomEl("div", "wx-metrics-grid");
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
  const forecastCard = createDomEl("div", "wx-forecast-section");
  const hourlyWrap = createDomEl("div", "wx-hourly-scroll-wrap");
  const hourlyStrip = createDomEl("div", "wx-hourly-strip");
  hourlyWrap.appendChild(hourlyStrip);
  forecastCard.append(
    createDomEl("h2", "wx-section-title", "12-HOUR FORECAST"),
    hourlyWrap
  );

  // 5. Interactive NEXRAD Radar Section (Unboxed G-5 Canvas + Icon-Only RE-CENTER + PAUSE/PLAY)
  const radarCard = createDomEl("div", "wx-radar-section");
  const radarControls = createDomEl("div", "radar-controls");
  radarControls.dataset.singleRow = "true";

  const radarTimeLabel = createDomEl(
    "div",
    "radar-time-label",
    "LIVE NEXRAD • LIVE"
  );
  const radarBtnGroup = createDomEl("div", "radar-btn-group");

  const recenterBtn = createDomBtn(
    "btn-secondary btn-icon-sq",
    undefined,
    () => recenterWeatherRadar(),
    "btn-radar-recenter"
  );
  setButtonIcon(recenterBtn, "recenter", "RE-CENTER RADAR ON STATION");

  const playPauseBtn = createDomBtn(
    "btn-secondary btn-icon-sq",
    undefined,
    () => toggleWeatherRadarPlayback(),
    "btn-radar-play-pause"
  );
  setButtonIcon(playPauseBtn, "pause", "PAUSE RADAR LOOP");

  radarBtnGroup.append(recenterBtn, playPauseBtn);
  radarControls.append(radarTimeLabel, radarBtnGroup);

  const radarMapEl = createDomEl("div", undefined, undefined, "radar-map");
  radarCard.append(radarControls, radarMapEl);

  // 6. Quiet Muted-Neutral Weather Informational Notice & Conditional WeatherAPI.com Attribution
  const tosFooter = createDomEl(
    "footer",
    "wx-tos-footer sentence-case",
    undefined,
    "wx-tos-footer"
  );
  const tosNoticeSpan = createDomEl(
    "span",
    "wx-tos-notice",
    "Weather observations and forecasts are informational only and must not be used as a sole basis for aviation or safety-critical decisions. Always verify official meteorological services and approved operator manuals.",
    "wx-tos-disclaimer"
  );
  const tosAttrSpan = createDomEl(
    "span",
    "wx-tos-attribution hidden",
    " Forecast data powered by WeatherAPI.com.",
    "wx-tos-attribution"
  );
  tosFooter.append(tosNoticeSpan, tosAttrSpan);

  container.append(
    header,
    companyAlertsBlock,
    metricsGrid,
    forecastCard,
    radarCard,
    tosFooter
  );

  const renderSnapshot = (snap: WeatherStationSnapshot | null): void => {
    const prof = getProfile();
    const sta3 = getHomeStation3() || "---";
    setNonDanglingText(titleEl, `WEATHER — ${sta3}`);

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

    const alertsBridge = getWeatherPageAlertsBridge();
    if (alertsBridge) {
      alertsBridge.syncCompanyAlertsBlock(companyAlertsBlock);
    } else {
      companyAlertsBlock.textContent = "";
      companyAlertsBlock.classList.add("hidden");
    }

    tosAttrSpan.classList.toggle("hidden", snap?.attributionEnabled !== true);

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
    windMetric.valEl.appendChild(
      createDomEl(
        "span",
        undefined,
        formatSustainedWindValue(
          snap?.windSpeedKt ?? null,
          prof.windUnit,
          isVar
        )
      )
    );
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

    hourlyStrip.innerHTML = "";
    const hourly = snap?.hourly ?? [];
    if (hourly.length === 0) {
      hourlyStrip.appendChild(
        createDomEl(
          "div",
          "empty-note",
          isOfflineView
            ? "NO CACHED FORECAST ON THIS DEVICE YET"
            : fetchingNow
              ? "LOADING 12-HOUR FORECAST..."
              : "NO HOURLY FORECAST AVAILABLE"
        )
      );
    } else {
      const tz = getStationTimezone(sta3);
      hourly.slice(0, 12).forEach((h, hourIdx) => {
        const chip = createDomEl("div", "wx-hour-chip");
        const parsedMs = Date.parse(h.timeIso);
        const timeText = Number.isFinite(parsedMs)
          ? formatTime24(parsedMs, tz)
          : h.timeIso.slice(11, 16);
        const timeEl = createDomEl("div", "wx-hour-time", timeText);

        const windDiv = createDomEl("div", "wx-hour-meta");
        const hArrow = createWindArrowElement(h.windDirDeg);
        if (hArrow) {
          hArrow.style.marginRight = "3px";
          windDiv.appendChild(hArrow);
        }
        windDiv.appendChild(
          createDomEl(
            "span",
            undefined,
            `${convertKnotsToUnit(h.windSpeedKt, prof.windUnit)} ${prof.windUnit}`
          )
        );

        const popRounded = Math.round(h.popPct);
        const popDiv = createDomEl(
          "div",
          popRounded === 0 ? "wx-hour-meta wx-hour-pop is-dry" : "wx-hour-meta wx-hour-pop"
        );
        popDiv.append(
          createUiIcon("waterDrop"),
          document.createTextNode(`${popRounded}%`)
        );

        const condDiv = createDomEl(
          "div",
          "wx-hour-meta",
          h.shortForecast.toUpperCase()
        );
        condDiv.style.color = "var(--text-muted)";

        chip.append(
          timeEl,
          createDomEl(
            "div",
            h.tempC <= 0 ? "wx-hour-temp is-advisory" : "wx-hour-temp",
            formatTempValue(h.tempC, prof.tempUnit)
          ),
          windDiv,
          popDiv,
          condDiv
        );
        alertsBridge?.decorateForecastHourChip(chip, timeEl, hourIdx);
        hourlyStrip.appendChild(chip);
      });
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
    if (seq !== fetchRequestSeq || getHomeStationIcao() !== icao) return;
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
    if (!container.classList.contains("hidden")) void triggerFetch(false);
  });

  onAppEvent("weather_changed", () => {
    if (!fetchingNow) {
      renderSnapshot(getCachedWeather(getHomeStationIcao()));
    }
  });

  subscribeWeatherPageAlertsBridge(() => {
    renderSnapshot(getCachedWeather(getHomeStationIcao()));
  });

  const initialCached = getCachedWeather(getHomeStationIcao());
  renderSnapshot(initialCached);
  if (!initialCached) {
    void initWeatherStore(getHomeStationIcao()).then((hydrated) => {
      if (hydrated && !fetchingNow) {
        renderSnapshot(hydrated);
        syncRadarIfVisible(hydrated);
      }
    });
  }
  if (!container.classList.contains("hidden")) {
    syncRadarIfVisible(initialCached);
    resumeWeatherRadarLoop();
    void triggerFetch(false);
  }
}
