import { beforeEach, describe, expect, it } from "vitest";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import {
  initWeatherStore,
  type WeatherStationSnapshot
} from "@entities/weather/store";
import {
  COMPANY_WEATHER_ALERTS_IDB_KEY,
  PackWeatherAlertEntrySchema,
  toCompanyWeatherAlertRule
} from "@entities/weather-alerts/schema";
import {
  clearCompanyWeatherAlertsMemory,
  initCompanyWeatherAlertsStore
} from "@entities/weather-alerts/store";
import { openPrivacyAndArchitectureModal } from "@features/device-guides/guide-modals";
import { openWeatherAlertDetailModal } from "@features/weather-alerts/weather-alert-modal";
import {
  initWeatherAlertsRuntime,
  syncWeatherAlertsRuntimeNow
} from "@features/weather-alerts/weather-alerts-runtime";
import { getWeatherPageAlertsBridge } from "@features/weather-alerts/weather-page-bridge";
import { IDB_STORES } from "@shared/config/constants";
import { emitAppEvent, type PageId } from "@shared/lib/events";
import { idbClear, idbPut } from "@shared/storage/idb";
import { closeAllModals } from "@shared/ui/toast-modal";

describe("Q16H.2: Mechanic 4-Surface Weather Alert UI, Sterile Screens & Zero-Disclaimer Detail Modal", () => {
  let activePage: PageId = "home";

  beforeEach(async () => {
    closeAllModals();
    for (const st of Object.values(IDB_STORES)) {
      await idbClear(st);
    }
    clearCompanyWeatherAlertsMemory();
    activePage = "home";
    Object.defineProperty(window, "innerWidth", {
      value: 834,
      configurable: true,
      writable: true
    });
    document.body.innerHTML = `
      <div class="app-shell">
        <aside class="left-rail">
          <button id="rail-btn-weather"><span id="rail-wx-alert" class="rail-wx-alert hidden"></span></button>
        </aside>
        <main id="main-scroll">
          <header id="app-brand-bar"></header>
          <section id="page-home" class="page"></section>
          <section id="page-overview" class="page hidden"></section>
          <section id="page-loto" class="page hidden"></section>
          <section id="page-cowls" class="page hidden"></section>
          <section id="page-comms" class="page hidden"></section>
          <section id="page-weather" class="page hidden"></section>
          <section id="page-profile" class="page hidden"></section>
        </main>
      </div>
    `;
    await initProfileStore();
    await updateProfile({
      lastName: "COLE",
      firstInitial: "M",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["B737"] }
    });
  });

  it("renders 4 surfaces, hides root banners on sterile active ramp screens, persists rail & WEATHER rows after dismiss, and keeps Detail Modal 100% disclaimer-free", async () => {
    const nowMs = Date.now();
    const snap: WeatherStationSnapshot = {
      station: "KDAL",
      station3: "DAL",
      lat: 32.8471,
      lon: -96.8518,
      tempC: 2,
      dewPointC: 0.5,
      humidityPct: 90,
      windSpeedKt: 15,
      windGustKt: 28,
      windDirDeg: 350,
      windVariable: false,
      altimeterInHg: 29.91,
      conditionCodes: [],
      attributionEnabled: true,
      alerts: [],
      hourly: Array.from({ length: 12 }, (_, i) => ({
        timeIso: new Date(nowMs + (i + 1) * 3_600_000).toISOString(),
        tempC: 2,
        dewPointC: 0.5,
        humidityPct: 90,
        windSpeedKt: 16,
        windGustKt: i === 1 ? 38 : null,
        windDirDeg: 350,
        popPct: i === 1 ? 80 : 10,
        shortForecast: i === 1 ? "Thunderstorms" : "Cloudy",
        conditionCodes: i === 1 ? ["THUNDERSTORM / LIGHTNING"] : []
      })),
      rawMetar: "KDAL 161853Z 35015G28KT 10SM OVC020 02/01 A2991",
      fetchedAt: nowMs - 75 * 60_000
    };
    await idbPut(IDB_STORES.WEATHER_CACHE, snap);
    await initWeatherStore("KDAL");

    const rules = [
      toCompanyWeatherAlertRule(
        PackWeatherAlertEntrySchema.parse({
          packItemId: "wx-frost",
          alertType: "OPS",
          title: "COLD SOAK FROST CHECK",
          matchMode: "ALL",
          conditions: [
            { metric: "TEMP", operator: "<=", value: 40, unit: "F" },
            { metric: "DEW_POINT_SPREAD", operator: "<=", value: 5, unit: "F" }
          ],
          instructions: "Check upper wing skin.\nRecord fuel temp.",
          manualRef: "AMM 12-33-00"
        }),
        "southwest-pack",
        "wxa_frost"
      ),
      toCompanyWeatherAlertRule(
        PackWeatherAlertEntrySchema.parse({
          packItemId: "wx-ltg",
          alertType: "SAFETY",
          title: "LIGHTNING RAMP STOP",
          matchMode: "ANY",
          conditions: [
            {
              metric: "WEATHER_CONDITION",
              operator: "IS",
              value: "THUNDERSTORM / LIGHTNING"
            }
          ],
          instructions: "Clear open ramp immediately.",
          manualRef: "GMM 4.12"
        }),
        "southwest-pack",
        "wxa_ltg"
      ),
      toCompanyWeatherAlertRule(
        PackWeatherAlertEntrySchema.parse({
          packItemId: "wx-gust",
          alertType: "OPS",
          title: "GUST COWL LATCH",
          matchMode: "ANY",
          conditions: [{ metric: "GUST", operator: ">=", value: 25, unit: "KTS" }],
          instructions: "Verify fan cowl hold-open rods."
        }),
        "southwest-pack",
        "wxa_gust"
      )
    ];

    await idbPut(IDB_STORES.PROFILE_PREFS, {
      key: COMPANY_WEATHER_ALERTS_IDB_KEY,
      items: rules,
      updatedAt: nowMs
    });
    await initCompanyWeatherAlertsStore();

    initWeatherAlertsRuntime(() => activePage);
    syncWeatherAlertsRuntimeNow();
    await new Promise((r) => setTimeout(r, 25));

    // 1. LEFT RAIL badge: Active OPS beats Upcoming SAFETY -> active_ops (solid caution diamond)
    const railBadge = document.getElementById("rail-wx-alert")!;
    expect(railBadge.classList.contains("hidden")).toBe(false);
    expect(railBadge.dataset.wxBadge).toBe("active_ops");
    expect(
      railBadge.querySelector("[data-status-silhouette]")?.getAttribute("data-status-silhouette")
    ).toBe("caution");

    // 2. Tablet (> 480px) stacks 2 banners + "+1 MORE" pill on HOME
    const rootHost = document.getElementById("wx-root-alert-host")!;
    expect(rootHost.classList.contains("hidden")).toBe(false);
    expect(rootHost.querySelectorAll(".wx-root-banner-row")).toHaveLength(2);
    expect(document.getElementById("btn-wx-root-more")?.textContent).toBe("+1 MORE");

    // 3. Navigating to sterile AIRCRAFT OVERVIEW / LOTO / COWLS / CREW COMMS hides root banners immediately
    for (const sterilePage of ["overview", "loto", "cowls", "comms"] as const) {
      activePage = sterilePage;
      emitAppEvent("navigate", { page: sterilePage });
      expect(rootHost.classList.contains("hidden")).toBe(true);
    }
    activePage = "home";
    emitAppEvent("navigate", { page: "home" });
    expect(rootHost.classList.contains("hidden")).toBe(false);

    // 4. Dismissing root banners hides them on HOME, while LEFT RAIL badge and WEATHER page rows persist
    rootHost
      .querySelectorAll<HTMLButtonElement>(".wx-root-dismiss-btn")
      .forEach((b) => b.click());
    rootHost
      .querySelectorAll<HTMLButtonElement>(".wx-root-dismiss-btn")
      .forEach((b) => b.click());
    expect(rootHost.classList.contains("hidden")).toBe(true);
    expect(railBadge.dataset.wxBadge).toBe("active_ops");

    const wxBlock = document.createElement("div");
    const bridge = getWeatherPageAlertsBridge()!;
    bridge.syncCompanyAlertsBlock(wxBlock);
    expect(wxBlock.querySelectorAll(".wx-company-alert-row")).toHaveLength(3);
    expect(wxBlock.querySelector(".wx-root-dismiss-btn")).toBeNull();

    // 5. Forecast hour +2 tile receives SAFETY top accent + silhouette badge
    const chip = document.createElement("div");
    const timeEl = document.createElement("div");
    timeEl.textContent = "14:00";
    chip.appendChild(timeEl);
    bridge.decorateForecastHourChip(chip, timeEl, 1);
    expect(chip.classList.contains("has-wx-alert")).toBe(true);
    expect(chip.classList.contains("is-safety")).toBe(true);
    expect(chip.dataset.wxHourSeverity).toBe("SAFETY");

    // 6. Tapping WEATHER row opens Class 2A Alert Detail Modal w/ stale > 60m flag, mixed-case instructions, and ZERO weather disclaimer
    (wxBlock.querySelector(".wx-company-alert-row") as HTMLButtonElement).click();
    const modalEl = document.querySelector('[data-modal-id="modal_weather_alert_detail"]')!;
    expect(modalEl).not.toBeNull();
    expect(modalEl.textContent).toContain("Check upper wing skin.\nRecord fuel temp.");
    expect(modalEl.textContent).toContain("MANUAL REF: AMM 12-33-00");
    expect(document.getElementById("wx-alert-modal-stale-flag")?.textContent).toContain(
      "UPDATED •"
    );
    expect(modalEl.textContent?.toLowerCase()).not.toContain("informational only");
    expect(modalEl.textContent?.toLowerCase()).not.toContain("weatherapi");
    closeAllModals();

    // 7. PRIVACY & HOW IT WORKS modal contains the quiet WeatherAPI.com & informational ToS disclosure
    openPrivacyAndArchitectureModal();
    expect(document.body.textContent).toContain("WeatherAPI.com");
    expect(document.body.textContent).toContain("informational only");
    closeAllModals();

    // Direct stacked modal invocation orders SAFETY above OPS
    openWeatherAlertDetailModal({
      entries: rules.map((r) => ({
        rule: r,
        phase: "active",
        upcomingTime24: null,
        sample: {
          tempC: 2,
          dewPointC: 0.5,
          humidityPct: 90,
          windSpeedKt: 15,
          windGustKt: 28,
          conditionCodes: ["THUNDERSTORM / LIGHTNING"]
        }
      })),
      tempUnit: "F",
      windUnit: "MPH",
      stationRaw: "DAL",
      fetchedAt: nowMs,
      isStale: false
    });
    const items = document.querySelectorAll(".wx-alert-modal-item");
    expect(items[0]?.getAttribute("data-alert-type")).toBe("SAFETY");
    closeAllModals();
  });
});
