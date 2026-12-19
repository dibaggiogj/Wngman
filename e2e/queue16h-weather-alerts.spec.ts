import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import {
  expect,
  holdElementWithMouse,
  installTypedWorkerApiMocks,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

type WeatherConditionCode =
  | "THUNDERSTORM / LIGHTNING"
  | "FREEZING PRECIP"
  | "SNOW / SLEET"
  | "RAIN / SHOWERS"
  | "FOG / LOW VISIBILITY";

interface MockWeatherScenario {
  readonly station?: string;
  readonly tempC: number;
  readonly dewPointC: number;
  readonly humidityPct: number;
  readonly windSpeedKt: number;
  readonly windGustKt: number | null;
  readonly conditionCodes: readonly WeatherConditionCode[];
  readonly attributionEnabled: boolean;
  readonly hourly: readonly {
    readonly offsetHours: number;
    readonly tempC: number;
    readonly dewPointC: number;
    readonly humidityPct: number;
    readonly windSpeedKt: number;
    readonly windGustKt: number | null;
    readonly conditionCodes: readonly WeatherConditionCode[];
  }[];
}

function buildMockWeatherPayload(s: MockWeatherScenario, nowEpochMs: number) {
  const station = s.station ?? "KDAL";
  const hours = Array.from({ length: 12 }, (_, idx) => {
    const ov = s.hourly.find((h) => h.offsetHours === idx + 1);
    return {
      timeIso: new Date(nowEpochMs + (idx + 1) * 3_600_000).toISOString(),
      tempC: ov?.tempC ?? 20,
      dewPointC: ov?.dewPointC ?? 8,
      humidityPct: ov?.humidityPct ?? 48,
      windDirDeg: 180,
      windSpeedKt: ov?.windSpeedKt ?? 10,
      windGustKt: ov ? ov.windGustKt : null,
      popPct: (ov?.conditionCodes.length ?? 0) > 0 ? 70 : 0,
      shortForecast: ov?.conditionCodes[0] ?? "CLEAR",
      conditionCodes: [...(ov?.conditionCodes ?? [])]
    };
  });
  return {
    station,
    station3: station.slice(1),
    lat: 32.8471,
    lon: -96.8518,
    tempC: s.tempC,
    dewPointC: s.dewPointC,
    humidityPct: s.humidityPct,
    windDirDeg: 180,
    windVariable: false,
    windSpeedKt: s.windSpeedKt,
    windGustKt: s.windGustKt,
    altimeterInHg: 29.96,
    rawMetar: `${station} 161853Z 18012KT 10SM CLR 20/08 A2996`,
    conditionCodes: [...s.conditionCodes],
    attributionEnabled: s.attributionEnabled,
    alertsUnavailable: false,
    alerts: [],
    hourly: hours,
    fetchedAt: nowEpochMs
  };
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

test.describe("Build Queue #16H — Customizable Master Pack Weather Alerts & Studio 8th Sub-Tab / 7th Audit Family", () => {
  test(
    "authors weather-alerts.json in 0-trace/0-network /#studio, verifies 0-alert baseline + WeatherAPI ToS footer/Privacy notice, and validates 4-surface mechanic alerts, escalation, 60m anti-flap, stale >60m offline retention, backup round-trip, and REMOVE MASTER PACK across DARK|LIGHT|STEALTH & 360x800/747x384/834x1194",
    { tag: "@smoke" },
    async ({ browser, page, context }) => {
      // PART 1: DOWNLOCK STUDIO (/#studio) — 0 NETWORK, 0 STORAGE, 8TH SUB-TAB & 7TH AUDIT FAMILY
      const desktopCtx = await browser.newContext({
        viewport: { width: 1280, height: 860 },
        hasTouch: false,
        isMobile: false
      });
      const studioPage = await desktopCtx.newPage();
      const studioErrors: string[] = [];
      studioPage.on("pageerror", (err) => studioErrors.push(err.message));

      await studioPage.addInitScript(() => {
        let copied = "";
        let lastPrinted = "";
        Object.defineProperty(window, "__studioCopiedText", {
          get: () => copied,
          set: (v: string) => {
            copied = v;
          }
        });
        Object.defineProperty(window, "__lastPrintedReportText", { get: () => lastPrinted });
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (txt: string) => {
              (window as unknown as { __studioCopiedText: string }).__studioCopiedText = txt;
            }
          }
        });
        window.print = () => {
          lastPrinted = document.body.textContent ?? "";
        };
      });

      const studioPostLoadRequests: string[] = [];
      let trackStudioNet = false;
      studioPage.on("request", (req) => {
        const url = req.url();
        if (trackStudioNet && !url.startsWith("blob:") && !url.startsWith("data:")) {
          studioPostLoadRequests.push(url);
        }
      });

      await studioPage.goto("/#studio");
      await expect(studioPage.locator("#studio-root")).toBeVisible();
      await studioPage.waitForTimeout(350);
      trackStudioNet = true;

      for (const th of ["stealth", "light", "dark"] as const) {
        await studioPage.click(`#btn-studio-theme-${th}`);
        await expect(studioPage.locator("html")).toHaveAttribute("data-theme", th);
      }

      await studioPage.click("#btn-studio-start-new");
      await expect(studioPage.locator("#studio-tabs-bar .studio-tab-btn")).toHaveText([
        "COMPANY PROFILE",
        "FLEET",
        "DOCUMENTS",
        "TASKS",
        "LOTO CONFIG",
        "PHONE & LINKS",
        "WEATHER ALERTS",
        "PACKAGE"
      ]);

      await studioPage.fill("#inp-studio-profile-pack-name", "APEX RAMP OPS");
      await studioPage.fill("#inp-studio-profile-pack-id", "apex-ramp-ops");
      await studioPage.locator("#inp-studio-profile-pack-id").dispatchEvent("change");
      await studioPage
        .locator("#studio-company-fleets-section")
        .getByRole("button", { name: "737-800", exact: true })
        .click();

      await studioPage.click("#btn-studio-tab-weather-alerts");
      await expect(studioPage.locator('input[type="number"], input[type="search"]')).toHaveCount(0);

      // Rule 1: SAFETY — RAMP LIGHTNING STOP (multi-line mixed-case instructions + GMM 4.12)
      await studioPage.click("#btn-studio-new-weather-alert");
      await studioPage.click("#btn-studio-wx-type-safety");
      await studioPage.fill("#inp-studio-wx-title", "RAMP LIGHTNING STOP");
      await studioPage.selectOption("#sel-studio-wx-metric-0", "WEATHER_CONDITION");
      await studioPage.selectOption("#sel-studio-wx-cond-val-0", "THUNDERSTORM / LIGHTNING");
      const lightningInstr =
        "Suspend all exterior ramp servicing immediately.\nDisconnect headset cords and shelter inside terminal.";
      await studioPage.fill("#inp-studio-wx-instructions", lightningInstr);
      await studioPage.fill("#inp-studio-wx-manual-ref", "GMM 4.12");

      await studioPage.click("#btn-studio-wx-test-modal");
      const studioTestModal = studioPage.locator('[data-modal-id="modal_weather_alert_detail"]');
      await expect(studioTestModal).toBeVisible();
      await expect(studioTestModal).toContainText("SAFETY • ACTIVE");
      await expect(studioTestModal).toContainText("COMPANY");
      await expect(studioTestModal.locator(".wx-alert-modal-instructions")).toHaveText(
        lightningInstr
      );
      await expect(studioTestModal).toContainText("MANUAL REF: GMM 4.12");
      await expect(studioTestModal).not.toContainText("informational only");
      await expect(studioTestModal).not.toContainText("WeatherAPI");
      await studioPage.click("#btn-wx-alert-modal-close");

      // Rule 2: OPS — COLD SOAK FROST CHECK (ALL: TEMP <= 40 °F AND DEW_POINT_SPREAD <= 5 °F)
      await studioPage.click("#btn-studio-new-weather-alert");
      await studioPage.fill("#inp-studio-wx-title", "COLD SOAK FROST CHECK");
      await studioPage.selectOption("#sel-studio-wx-metric-0", "TEMP");
      await studioPage.selectOption("#sel-studio-wx-op-0", "<=");
      await studioPage.fill("#inp-studio-wx-val-0", "40");
      await studioPage.locator("#inp-studio-wx-val-0").dispatchEvent("change");
      await studioPage.click("#btn-studio-wx-add-cond");
      await studioPage.fill("#inp-studio-wx-val-1", "5");
      await studioPage.locator("#inp-studio-wx-val-1").dispatchEvent("change");
      await studioPage.fill(
        "#inp-studio-wx-instructions",
        "Inspect upper wing cold-soaked fuel frost."
      );
      await studioPage.fill("#inp-studio-wx-manual-ref", "AMM 12-33-00");

      // Rule 3: OPS — HIGH GUST COWL LATCH (ANY: GUST >= 25 KTS)
      await studioPage.click("#btn-studio-new-weather-alert");
      await studioPage.click("#btn-studio-wx-match-any");
      await studioPage.fill("#inp-studio-wx-title", "HIGH GUST COWL LATCH");
      await studioPage.selectOption("#sel-studio-wx-metric-0", "GUST");
      await studioPage.selectOption("#sel-studio-wx-op-0", ">=");
      await studioPage.fill("#inp-studio-wx-val-0", "25");
      await studioPage.locator("#inp-studio-wx-val-0").dispatchEvent("change");
      await studioPage.click("#btn-studio-wx-unit-0-KTS");
      await studioPage.fill("#inp-studio-wx-instructions", "Verify dual hold-open rods engaged.");

      // PACKAGE -> PREVIEW AS MECHANIC -> WEATHER ALERTS (3) -> 1-click TEST MODAL
      await studioPage.click("#btn-studio-tab-package");
      await expect(studioPage.locator("#studio-compile-summary")).toContainText("3 WEATHER ALERTS");
      await studioPage.click("#btn-studio-preview-as-mechanic");
      await studioPage.click("#btn-studio-sim-tab-weather_alerts");
      await expect(studioPage.locator("#studio-sim-results-list .studio-list-row")).toHaveCount(3);
      await studioPage
        .locator("#studio-sim-results-list button[data-test-wx-modal]")
        .first()
        .click();
      await expect(studioTestModal).toBeVisible();
      await expect(studioTestModal).not.toContainText("informational only");
      await studioPage.click("#btn-wx-alert-modal-close");
      await studioPage.click("#btn-studio-sim-close");

      await studioPage.fill("#inp-studio-pack-version", "1.0");
      await studioPage.fill("#inp-studio-release-notes", "Initial v1.0 ramp weather alerts.");
      const v1DlPromise = studioPage.waitForEvent("download");
      await studioPage.click("#btn-studio-download-zip");
      const v1ZipBuffer = Buffer.from(readFileSync((await (await v1DlPromise).path())!));
      const v1Manifest = JSON.parse(
        strFromU8(unzipSync(new Uint8Array(v1ZipBuffer))["manifest.json"]!)
      ) as { weatherAlerts: unknown[] };
      expect(v1Manifest.weatherAlerts).toHaveLength(3);

      // AUDIT 7th diff family (MARK REVIEWED + COPY QA SUMMARY + PRINT QA REPORT)
      await studioPage.click("#btn-studio-proceed-to-audit");
      expect(
        await studioPage.locator("#sel-studio-review-section option").allTextContents()
      ).toContain("WEATHER ALERTS (3)");
      await studioPage.selectOption("#sel-studio-review-section", "weather_alerts");
      await expect(
        studioPage.locator("#studio-review-queue-list .studio-review-queue-row")
      ).toHaveCount(3);
      await studioPage.click("#btn-studio-review-inspector-mark");
      await expect(studioPage.locator("#studio-review-progress-readout")).toContainText(
        "REVIEWED: 1 /"
      );

      await studioPage.click("#btn-studio-review-copy-summary");
      const qaCopied = await studioPage.evaluate(
        () => (window as unknown as { __studioCopiedText: string }).__studioCopiedText
      );
      expect(qaCopied).toContain("[WEATHER ALERTS]");
      expect(qaCopied).toContain("RAMP LIGHTNING STOP");

      await studioPage.click("#btn-studio-review-print-report");
      expect(
        await studioPage.evaluate(
          () => (window as unknown as { __lastPrintedReportText: string }).__lastPrintedReportText
        )
      ).toContain("WEATHER ALERTS");

      // Edit Rule 1 in CREATE -> auto-invalidates MARK REVIEWED; retire Rule 3; add Rule 4 -> v1.0 vs v2.0 diff
      await studioPage.click("#btn-studio-role-create");
      await studioPage.click("#btn-studio-tab-weather-alerts");
      await studioPage
        .locator("#studio-weather-alerts-list .studio-select-row", {
          hasText: "RAMP LIGHTNING STOP"
        })
        .click();
      await studioPage.fill("#inp-studio-wx-manual-ref", "GMM 4.12 REV B");
      await studioPage
        .locator("#studio-weather-alerts-list .studio-select-row", {
          hasText: "HIGH GUST COWL LATCH"
        })
        .click();
      await studioPage.click("#btn-studio-wx-delete-alert");
      await studioPage.locator(".modal-box button", { hasText: "DELETE ALERT" }).click();

      await studioPage.click("#btn-studio-new-weather-alert");
      await studioPage.fill("#inp-studio-wx-title", "FREEZING PRECIP DEICE HOLD");
      await studioPage.selectOption("#sel-studio-wx-metric-0", "WEATHER_CONDITION");
      await studioPage.selectOption("#sel-studio-wx-cond-val-0", "FREEZING PRECIP");
      await studioPage.fill("#inp-studio-wx-instructions", "Coordinate Type IV holdover check.");

      await studioPage.click("#btn-studio-tab-package");
      await studioPage.fill("#inp-studio-pack-version", "2.0");
      const v2DlPromise = studioPage.waitForEvent("download");
      await studioPage.click("#btn-studio-download-zip");
      await v2DlPromise;

      await studioPage.click("#btn-studio-proceed-to-audit");
      const [baseChooser] = await Promise.all([
        studioPage.waitForEvent("filechooser"),
        studioPage.click("#btn-studio-audit-pick-base")
      ]);
      await baseChooser.setFiles({
        name: "apex-ramp-ops-v1.0.zip",
        mimeType: "application/zip",
        buffer: v1ZipBuffer
      });
      await studioPage.selectOption("#sel-studio-review-section", "weather_alerts");
      await expect(studioPage.locator("#studio-review-progress-readout")).toContainText(
        "REVIEWED: 0 /"
      );
      await expect(studioPage.locator("#studio-review-counts-readout")).toContainText(
        "+1 ADDED • ~1 MODIFIED • -1 RETIRED"
      );
      await studioPage
        .locator("#studio-review-queue-list .studio-review-queue-row", {
          hasText: "HIGH GUST COWL LATCH"
        })
        .click();
      await expect(studioPage.locator("#studio-review-retired-callout")).toBeVisible();

      const studioStorage = await studioPage.evaluate(async () => {
        const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
        return { ls: localStorage.length, ss: sessionStorage.length, dbs: dbs.map((d) => d.name) };
      });
      expect(studioStorage).toEqual({ ls: 0, ss: 0, dbs: [] });
      expect(studioPostLoadRequests).toEqual([]);
      expect(studioErrors).toEqual([]);
      await desktopCtx.close();

      // PART 2: MECHANIC ZERO-ALERT BASELINE, TOS FOOTER/PRIVACY & 4-SURFACE DARK COCKPIT DISPLAY
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false });
        const realNow = Date.now.bind(Date);
        let offsetMs = 0;
        (window as unknown as { __setClockOffsetMs: (ms: number) => void }).__setClockOffsetMs = (
          ms: number
        ) => {
          offsetMs = ms;
        };
        Date.now = () => realNow() + offsetMs;
      });

      await installTypedWorkerApiMocks(page);
      await page.route("**/api/tiles/**", async (route) => {
        await route.fulfill({ status: 200, contentType: "image/png", body: PNG_1X1 });
      });

      let wxHits = 0;
      let mockClockOffsetMs = 0;
      let mockIsOffline = false;
      const setMockOffline = async (offline: boolean): Promise<void> => {
        mockIsOffline = offline;
        await context.setOffline(offline);
      };
      const setPageClockOffset = async (ms: number): Promise<void> => {
        mockClockOffsetMs = ms;
        await page.evaluate(
          (v) =>
            (window as unknown as { __setClockOffsetMs: (n: number) => void }).__setClockOffsetMs(
              v
            ),
          ms
        );
      };
      let currentWxScenario: MockWeatherScenario = {
        station: "KDAL",
        tempC: 21,
        dewPointC: 8,
        humidityPct: 45,
        windSpeedKt: 10,
        windGustKt: null,
        conditionCodes: [],
        attributionEnabled: true,
        hourly: []
      };
      await page.route("**/api/weather**", async (route) => {
        if (mockIsOffline) return void (await route.abort("internetdisconnected"));
        wxHits += 1;
        const reqStation = new URL(route.request().url()).searchParams.get("station") ?? "KDAL";
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(
            buildMockWeatherPayload(
              { ...currentWxScenario, station: reqStation },
              Date.now() + mockClockOffsetMs
            )
          )
        });
      });

      await page.setViewportSize({ width: 834, height: 1194 });
      await page.goto("/");
      await page.fill("#prof-last-name", "morgan");
      await page.fill("#prof-first-initial", "k");
      await page.fill("#prof-station", "kdal");
      await page.getByRole("button", { name: "737-800", exact: true }).click();
      await waitForServiceWorkerController(page);

      await page.click("#rail-btn-home");
      await page.waitForTimeout(250);
      expect(wxHits).toBe(0);
      await expect(page.locator("#rail-wx-alert")).toBeHidden();
      await expect(page.locator("#wx-root-alert-host")).toHaveCount(0);

      await page.fill("#page-home .notepad-input-row input", "Verify hydraulic cart");
      await page.click("#page-home .notepad-add-btn");
      await expect(page.locator("#backup-nudge-strip-home")).toBeVisible();

      await page.click("#rail-btn-weather");
      await expect(page.locator("#wx-company-alerts-block")).toBeHidden();
      await expect(page.locator("#wx-tos-disclaimer")).toContainText("informational only");
      await expect(page.locator("#wx-tos-attribution")).toBeVisible();
      await expect(page.locator("#wx-tos-attribution")).toContainText("WeatherAPI.com");

      currentWxScenario = { ...currentWxScenario, attributionEnabled: false };
      await page.click("#btn-wx-refresh");
      await expect(page.locator("#wx-tos-attribution")).toBeHidden();
      await expect(page.locator("#wx-tos-disclaimer")).toBeVisible();

      await page.click("#rail-btn-profile");
      await page.getByRole("button", { name: "PRIVACY & HOW IT WORKS" }).click();
      await expect(page.locator(".modal-box")).toContainText("informational only");
      await page.locator(".modal-box .modal-close-x").click();

      // Seed ACTIVE OPS (GUST 28 KT) + UPCOMING <= 6h OPS (hour +1 ΔT 2.5°C <= 2.78°C) + UPCOMING <= 6h SAFETY (hour +2 LIGHTNING)
      currentWxScenario = {
        station: "KDAL",
        tempC: 12,
        dewPointC: 2,
        humidityPct: 52,
        windSpeedKt: 18,
        windGustKt: 28,
        conditionCodes: [],
        attributionEnabled: true,
        hourly: [
          {
            offsetHours: 1,
            tempC: 4.0,
            dewPointC: 1.5,
            humidityPct: 84,
            windSpeedKt: 14,
            windGustKt: 27,
            conditionCodes: []
          },
          {
            offsetHours: 2,
            tempC: 15,
            dewPointC: 12,
            humidityPct: 82,
            windSpeedKt: 16,
            windGustKt: null,
            conditionCodes: ["THUNDERSTORM / LIGHTNING"]
          }
        ]
      };
      await page.click("#rail-btn-weather");
      await page.click("#btn-wx-refresh");

      await page.click("#rail-btn-profile");
      const [packChooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.click("#btn-workspace-restore-backup")
      ]);
      await packChooser.setFiles({
        name: "apex-ramp-ops-v1.0.zip",
        mimeType: "application/zip",
        buffer: v1ZipBuffer
      });
      await expect(page.locator('[data-modal-id="company-pack-preview-modal"]')).toContainText(
        "3 WEATHER ALERTS"
      );
      await page.click("#btn-company-pack-install");
      await page.click("#btn-company-pack-done");

      // Active ◆ outranks Upcoming △ on LEFT RAIL
      await expect(page.locator("#rail-wx-alert")).toHaveAttribute("data-wx-badge", "active_ops");

      await page.click("#rail-btn-home");
      await expect(page.locator("#wx-root-alert-host .wx-root-banner-row")).toHaveCount(2);
      await expect(page.locator("#btn-wx-root-more")).toHaveText("+1 MORE");
      const hostBox = (await page.locator("#wx-root-alert-host").boundingBox())!;
      const stripBox = (await page.locator("#backup-nudge-strip-home").boundingBox())!;
      expect(hostBox.y + hostBox.height).toBeLessThanOrEqual(stripBox.y + 1);
      expect(Math.abs(hostBox.width - stripBox.width)).toBeLessThanOrEqual(2);

      for (const theme of ["stealth", "light", "dark"] as const) {
        await page.click("#rail-btn-profile");
        await page.click(`#btn-theme-${theme}`);
        await expect(page.locator("#wx-root-alert-host")).toBeVisible();
      }
      await page.click("#btn-rail-mode-icons");
      await expect(page.locator("#rail-wx-alert")).toBeVisible();
      await page.click("#btn-rail-mode-text");

      for (const vp of [
        { w: 747, h: 384, rows: 2, more: "+1 MORE" },
        { w: 360, h: 800, rows: 1, more: "+2" },
        { w: 834, h: 1194, rows: 2, more: "+1 MORE" }
      ] as const) {
        await page.setViewportSize({ width: vp.w, height: vp.h });
        await page.click("#rail-btn-home");
        await expect(page.locator("#wx-root-alert-host .wx-root-banner-row")).toHaveCount(vp.rows);
        await expect(page.locator("#btn-wx-root-more")).toHaveText(vp.more);
        const dBox = (await page
          .locator("#wx-root-alert-host .wx-root-dismiss-btn")
          .first()
          .boundingBox())!;
        expect(dBox.width).toBeGreaterThanOrEqual(43.5);
        expect(dBox.height).toBeGreaterThanOrEqual(43.5);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth
          )
        ).toBeLessThanOrEqual(1);
      }

      const detailModal = page.locator('[data-modal-id="modal_weather_alert_detail"]');
      await page.click("#btn-wx-root-more");
      await expect(detailModal.locator(".wx-alert-modal-item")).toHaveCount(3);
      await expect(detailModal).not.toContainText("informational only");
      await expect(detailModal).not.toContainText("WeatherAPI");
      await page.click("#btn-wx-alert-modal-close");

      // Root pages vs. sterile active ramp screens (AIRCRAFT OVERVIEW, COWLS, LOTO, CREW COMMS)
      await page.click("#rail-btn-lobbies");
      await expect(page.locator("#wx-root-alert-host")).toBeVisible();
      await page.fill("#inp-lobbies-backup-code", "DL-1600-WX");
      await page.click("#btn-lobbies-unlock-code");
      await expect(page.locator("#btn-rail-sync")).toBeVisible();

      await page.click("#rail-btn-library");
      await expect(page.locator("#wx-root-alert-host")).toBeVisible();
      await page.click("#btn-lib-open-phone");
      await expect(page.locator("#wx-root-alert-host")).toBeHidden();
      await page.click("#btn-lib-subview-back");
      await expect(page.locator("#wx-root-alert-host")).toBeVisible();

      await page.click("#rail-btn-home");
      await page.fill("#home-tail-input", "N8918Q");
      await page.keyboard.press("Enter");
      await expect(page.locator("#page-overview")).toBeVisible();
      await expect(page.locator("#wx-root-alert-host")).toBeHidden();

      await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS" }).click();
      await expect(page.locator("#wx-root-alert-host")).toBeHidden();
      await page.click("#page-cowls .btn-back-ov");

      await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
      await expect(page.locator("#wx-root-alert-host")).toBeHidden();
      await page.click("#page-loto .btn-back-ov");

      await page.locator("#page-overview .btn-comms-ac").click();
      await expect(page.locator("#page-comms")).toBeVisible();
      await expect(page.locator("#wx-root-alert-host")).toBeHidden();
      await page.click("#btn-comms-back-leave");

      // WEATHER persistent rows + tappable 12-HOUR FORECAST tile badges
      await page.click("#rail-btn-weather");
      await expect(page.locator("#wx-root-alert-host")).toBeHidden();
      await expect(page.locator("#wx-company-alerts-block .wx-company-alert-row")).toHaveCount(3);
      await expect(page.locator("#wx-company-alerts-block .wx-root-dismiss-btn")).toHaveCount(0);

      const flaggedChips = page.locator("#page-weather .wx-hour-chip.has-wx-alert");
      await expect(flaggedChips).toHaveCount(2);
      await expect(flaggedChips.nth(0)).toHaveAttribute("data-wx-hour-match-count", "2");
      await expect(flaggedChips.nth(1)).toHaveAttribute("data-wx-hour-severity", "SAFETY");
      await flaggedChips.nth(0).click();
      await expect(detailModal.locator(".wx-alert-modal-item")).toHaveCount(2);
      await page.click("#btn-wx-alert-modal-close");

      // Dismiss root banners -> LEFT RAIL & WEATHER rows persist; UPCOMING -> ACTIVE escalation overrides dismissal
      await page.click("#rail-btn-home");
      while ((await page.locator("#wx-root-alert-host .wx-root-dismiss-btn").count()) > 0) {
        await page.locator("#wx-root-alert-host .wx-root-dismiss-btn").first().click();
      }
      await expect(page.locator("#wx-root-alert-host")).toBeHidden();
      await expect(page.locator("#rail-wx-alert")).toHaveAttribute("data-wx-badge", "active_ops");

      currentWxScenario = {
        ...currentWxScenario,
        windGustKt: null,
        conditionCodes: ["THUNDERSTORM / LIGHTNING"],
        hourly: []
      };
      await page.click("#rail-btn-weather");
      await page.click("#btn-wx-refresh");
      await expect(page.locator("#rail-wx-alert")).toHaveAttribute(
        "data-wx-badge",
        "active_safety"
      );
      await page.click("#rail-btn-home");
      await expect(page.locator("#wx-root-alert-host")).toContainText("RAMP LIGHTNING STOP");

      // 60-min anti-flap cooldown (< 60m clear suppresses; > 60m clear re-fires)
      await page.locator("#wx-root-alert-host .wx-root-dismiss-btn").click();
      currentWxScenario = { ...currentWxScenario, conditionCodes: [] };
      await page.click("#rail-btn-weather");
      await page.click("#btn-wx-refresh");
      await expect(page.locator("#rail-wx-alert")).toBeHidden();

      await setPageClockOffset(30 * 60_000);
      currentWxScenario = { ...currentWxScenario, conditionCodes: ["THUNDERSTORM / LIGHTNING"] };
      await page.click("#btn-wx-refresh");
      await expect(page.locator("#rail-wx-alert")).toHaveAttribute(
        "data-wx-badge",
        "active_safety"
      );
      await page.click("#rail-btn-home");
      await expect(page.locator("#wx-root-alert-host")).toBeHidden();

      currentWxScenario = { ...currentWxScenario, conditionCodes: [] };
      await page.click("#rail-btn-weather");
      await page.click("#btn-wx-refresh");
      await expect(page.locator("#rail-wx-alert")).toBeHidden();

      await setPageClockOffset(95 * 60_000);
      currentWxScenario = { ...currentWxScenario, conditionCodes: ["THUNDERSTORM / LIGHTNING"] };
      await page.click("#btn-wx-refresh");
      await expect(page.locator("#rail-wx-alert")).toHaveAttribute(
        "data-wx-badge",
        "active_safety"
      );
      await page.click("#rail-btn-home");
      await expect(page.locator("#wx-root-alert-host")).toBeVisible();

      // Stale > 60m offline retention + amber UPDATED • HH:MM flag
      await setMockOffline(true);
      await setPageClockOffset(165 * 60_000);
      await page.click("#rail-btn-weather");
      await page.click("#btn-wx-refresh");
      await expect(page.locator("#wx-company-alerts-block .wx-company-alert-row")).toHaveCount(1);
      await expect(page.locator("#page-weather .wx-offline-badge")).toHaveClass(/is-stale/);
      await page.locator("#wx-company-alerts-block .wx-company-alert-row").first().click();
      await expect(page.locator("#wx-alert-modal-stale-flag")).toContainText("UPDATED •");
      await page.click("#btn-wx-alert-modal-close");

      // downlock-backup.zip round-trip & 700ms REMOVE MASTER PACK atomic cleanup
      await page.click("#rail-btn-profile");
      const backupDlPromise = page.waitForEvent("download");
      await page.click("#btn-save-full-backup-zip");
      const backupZipBuffer = Buffer.from(readFileSync((await (await backupDlPromise).path())!));

      await holdElementWithMouse(page, page.locator("#btn-clear-storage"), 820);
      await page.click("#btn-clear-modal-erase");
      await expect(page.locator("body")).toHaveClass(/profile-locked/);

      const [restoreChooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.click("#btn-blank-profile-restore")
      ]);
      await restoreChooser.setFiles({
        name: "downlock-backup.zip",
        mimeType: "application/zip",
        buffer: backupZipBuffer
      });
      await page.click("#btn-restore-my-workspace");
      await page.locator(".modal-box button", { hasText: /GO TO HOME/ }).click();

      await setMockOffline(false);
      await page.click("#rail-btn-weather");
      await page.click("#btn-wx-refresh");
      await expect(page.locator("#wx-company-alerts-block .wx-company-alert-row")).toHaveCount(1);
      await setMockOffline(true);
      await expect(page.locator("#wx-company-alerts-block .wx-company-alert-row")).toHaveCount(1);

      await page.click("#rail-btn-profile");
      await holdElementWithMouse(page, page.locator("#btn-remove-master-pack"), 820);
      await expect(page.locator("#remove-pack-counts-summary")).toContainText("3 WEATHER ALERTS");
      await page.click("#btn-remove-pack-confirm");
      await expect(page.locator("#profile-remove-pack-block")).toBeHidden();
      await expect(page.locator("#rail-wx-alert")).toBeHidden();
      await expect(page.locator("#wx-root-alert-host")).toHaveCount(0);
      await expect(page.locator("#rail-ac-list .rail-ac-btn", { hasText: "N8918Q" })).toBeVisible();
      await page.click("#rail-btn-home");
      await expect(page.locator("#page-home")).toContainText(/Verify hydraulic cart/i);

      await setMockOffline(false);
    }
  );
});
