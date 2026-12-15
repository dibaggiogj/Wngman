import { type Locator, type Page } from "@playwright/test";
import {
  computeContrastRatio,
  expect,
  holdElementWithMouse,
  installTypedWorkerApiMocks,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "portrait-360", width: 360, height: 800, narrow: true },
  { name: "portrait-390", width: 390, height: 844, narrow: true },
  { name: "landscape-844", width: 844, height: 390, narrow: false },
  { name: "ipad-834", width: 834, height: 1194, narrow: false }
] as const;

async function expectTouch44(loc: Locator, label?: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label ?? "target"} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label ?? "target"} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectZeroOverflow(page: Page, ctx: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `zero horizontal overflow @ ${ctx}`).toBe(false);
}

async function installMockCameraAndSpeech(page: Page): Promise<void> {
  await page.addInitScript(() => {
    class MockSpeechRec {
      continuous = true;
      interimResults = true;
      lang = "en-US";
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start(): void {
        (window as unknown as { __q24Speech?: MockSpeechRec }).__q24Speech = this;
      }
      stop(): void {
        this.onend?.();
      }
      abort(): void {
        this.onend?.();
      }
      pushFinal(transcript: string): void {
        const res = [{ transcript, confidence: 0.98 }] as unknown as SpeechRecognitionResult & {
          isFinal: boolean;
        };
        res.isFinal = true;
        this.onresult?.({ resultIndex: 0, results: [res] });
      }
    }
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = MockSpeechRec;
    (window as unknown as Record<string, unknown>).SpeechRecognition = MockSpeechRec;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const c = document.createElement("canvas");
          c.width = 480;
          c.height = 320;
          const ctx = c.getContext("2d")!;
          ctx.fillStyle = "#162130";
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = "#f59e0b";
          ctx.font = "bold 24px sans-serif";
          ctx.fillText("Q24_RAMP_PHOTO", 24, 160);
          return c.captureStream(10);
        }
      }
    });
  });
}

async function unlockProfile(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "smith");
  await page.fill("#prof-first-initial", "j");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

test.describe("DownLock HUD Build Queue #24 — Dark Cockpit, Aviation Safety & Global UI/UX Standards #1–#8", () => {
  test("Q24.2–Q24.4 Part 1: Dark Cockpit LIVE BOARD & symmetric 2x2 OVERVIEW, Single-Row Collapsible ADD TO LOTO + MIC, Set #1 4-Tier Rail, Staleness Flags, Sterile Cockpit Inhibit, WORK SCREEN TIPS & 3-Theme WCAG AA Contrast across 4 viewports", async ({
    page,
    context
  }) => {
    await installMockCameraAndSpeech(page);
    await installTypedWorkerApiMocks(page, {
      flightResponse: {
        body: {
          flight: "WN2424",
          gate: "B12",
          eta: "22:15",
          status: "ON TIME"
        }
      }
    });

    const boardBaseTs = Date.now();
    await page.route("**/api/aircraft/board**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          stationIcao: "KDAL",
          serverNow: boardBaseTs,
          aircraft: [
            {
              tail: "N505DL",
              stationIcao: "KDAL",
              fleet: "737-800",
              area: "LINE",
              status: "OTS",
              statusReason: "HYD #2 LEAK",
              statusUpdatedBy: "JONES M",
              statusUpdatedAt: boardBaseTs - 30_000,
              gate: "A4",
              ron: "RON",
              eta: "",
              crewNames: ["JONES M"],
              crewCount: 1,
              lastActionAt: boardBaseTs - 30_000
            },
            {
              tail: "N401AA",
              stationIcao: "KDAL",
              fleet: "737-800",
              area: "LINE",
              status: "HELP",
              statusReason: "NEED TUG",
              statusUpdatedBy: "CLARK R",
              statusUpdatedAt: boardBaseTs - 45_000,
              gate: "C9",
              ron: "",
              eta: "21:50",
              crewNames: ["CLARK R"],
              crewCount: 1,
              lastActionAt: boardBaseTs - 45_000
            },
            {
              tail: "N737SW",
              stationIcao: "KDAL",
              fleet: "737-800",
              area: "LINE",
              status: "GREEN",
              statusReason: "",
              statusUpdatedBy: "SMITH J",
              statusUpdatedAt: boardBaseTs - 60_000,
              gate: "B12",
              ron: "",
              eta: "22:15",
              crewNames: ["SMITH J"],
              crewCount: 1,
              lastActionAt: boardBaseTs - 60_000
            }
          ]
        })
      });
    });

    let mockWeatherOffline = false;
    await page.route("**/api/weather**", async (route) => {
      if (mockWeatherOffline) {
        await route.abort("internetdisconnected");
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          station: "KDAL",
          station3: "DAL",
          lat: 32.8471,
          lon: -96.8518,
          tempC: 24,
          humidityPct: 48,
          windDirDeg: 180,
          windSpeedKt: 12,
          windGustKt: null,
          altimeterInHg: 29.98,
          rawMetar: "KDAL 101453Z 18012KT 10SM CLR 24/12 A2998",
          alerts: [],
          hourly: []
        })
      });
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await unlockProfile(page);

    // 1. WORK SCREEN TIPS: SHOW | HIDE toggle (0 edits to profile/store.ts) + persistence across reload
    const tipsShowBtn = page.locator("#btn-work-tips-show");
    const tipsHideBtn = page.locator("#btn-work-tips-hide");
    await expectTouch44(tipsShowBtn, "WORK SCREEN TIPS SHOW");
    await expectTouch44(tipsHideBtn, "WORK SCREEN TIPS HIDE");
    await expect(tipsShowBtn).toHaveClass(/active/);

    await tipsHideBtn.click();
    await expect(page.locator("body")).toHaveAttribute("data-work-tips", "hide");
    await page.reload();
    await expect(page.locator("body")).toHaveAttribute("data-work-tips", "hide");
    await page.click("#rail-btn-profile");
    await expect(page.locator("#btn-work-tips-hide")).toHaveClass(/active/);
    await page.click("#btn-work-tips-show");
    await expect(page.locator("body")).toHaveAttribute("data-work-tips", "show");

    // 2. Unlock Crew Access -> verify LIVE BOARD nominal Dark Cockpit cleanup (0 green badges on GREEN rows)
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2424-DARK");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    await page.click("#rail-btn-home");
    await page.click("#btn-shift-board-toggle");
    await page.click("#tab-shift-board-live");
    await expect(page.locator('.live-board-row[data-tail="N505DL"]')).toBeVisible();

    const otsRow = page.locator('.live-board-row[data-tail="N505DL"]');
    const helpRow = page.locator('.live-board-row[data-tail="N401AA"]');
    const greenRow = page.locator('.live-board-row[data-tail="N737SW"]');
    await expect(otsRow.locator('.live-board-status-btn.is-ots [data-status-silhouette="warning"]')).toBeVisible();
    await expect(helpRow.locator('.live-board-status-btn.is-help [data-status-silhouette="caution"]')).toBeVisible();
    await expect(greenRow.locator(".live-board-status-btn")).toHaveCount(0);

    // 3. WEATHER 44x44 Leaflet zoom controls & >60m staleness validity flag
    await page.click("#rail-btn-weather");
    await expect(page.locator("#page-weather .wx-offline-badge")).toBeVisible();
    await expect(page.locator("#page-weather .wx-offline-badge")).not.toHaveClass(/is-stale/);
    const zoomInBtn = page.locator("#radar-map .leaflet-control-zoom-in");
    if ((await zoomInBtn.count()) > 0) {
      await expectTouch44(zoomInBtn, "Leaflet zoom-in 44x44");
    }

    // 4. Open N737SW from LIVE BOARD -> verify symmetric 2x2 grid (0 .btn-undo-ac) & >=16px flight strip inputs
    await page.click("#rail-btn-home");
    await greenRow.locator(".live-board-open-btn").click();
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("N737SW");
    await expect(page.locator("#page-overview .btn-undo-ac")).toHaveCount(0);
    await expect(page.locator("#ac-flight-freshness")).toBeVisible();
    await expect(page.locator("#ac-flight-freshness")).not.toHaveClass(/is-stale/);

    const flightInputPx = await page.evaluate(() =>
      parseFloat(
        getComputedStyle(
          document.querySelector("#page-overview .ac-info-grid .field-group input[type='text']")!
        ).fontSize
      )
    );
    expect(flightInputPx).toBeGreaterThanOrEqual(16);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const gridMetrics = await page.evaluate(() => {
        const btns = Array.from(
          document.querySelectorAll<HTMLElement>("#page-overview .ac-action-grid .ac-action-btn")
        );
        const rects = btns.map((b) => b.getBoundingClientRect());
        return {
          count: rects.length,
          row1SameY: Math.abs(rects[0]!.top - rects[1]!.top) <= 2,
          row2SameY: Math.abs(rects[2]!.top - rects[3]!.top) <= 2,
          tasksMatchesCowlsW: Math.abs(rects[3]!.width - rects[0]!.width) <= 2,
          tasksMatchesQuickRefW: Math.abs(rects[3]!.width - rects[1]!.width) <= 2,
          commsFullRow: rects[4]!.top >= rects[2]!.bottom - 2 && rects[4]!.width > rects[0]!.width * 1.8
        };
      });
      expect(gridMetrics.count).toBe(5);
      expect(gridMetrics.row1SameY, `row 1 aligned @ ${vp.name}`).toBe(true);
      expect(gridMetrics.row2SameY, `row 2 aligned @ ${vp.name}`).toBe(true);
      expect(gridMetrics.tasksMatchesCowlsW, `TASKS 50% width @ ${vp.name}`).toBe(true);
      expect(gridMetrics.tasksMatchesQuickRefW, `TASKS == QUICK REF @ ${vp.name}`).toBe(true);
      expect(gridMetrics.commsFullRow, `CREW COMMS full width @ ${vp.name}`).toBe(true);
      await expectZeroOverflow(page, `OVERVIEW@${vp.name}`);
    }

    // 5. Data Staleness Validity Flags: advance clock +65m while offline -> LIVE BOARD (>15m), FLIGHT (>60m), WEATHER (>60m) turn .is-stale
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForServiceWorkerController(page);
    mockWeatherOffline = true;
    await context.setOffline(true);
    await page.evaluate(() => {
      const realNow = Date.now.bind(Date);
      (window as unknown as { __realNow?: () => number }).__realNow = realNow;
      Date.now = () => realNow() + 65 * 60_000;
    });

    await page.click("#rail-btn-home");
    await page.click("#btn-live-board-refresh");
    await expect(page.locator("#live-board-sync-badge")).toHaveClass(/is-stale/);

    await page.click("#rail-btn-weather");
    await expect(page.locator("#page-weather .wx-offline-badge")).toHaveClass(/is-stale/);

    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await expect(page.locator("#ac-flight-freshness")).toHaveClass(/is-stale/);

    await page.evaluate(() => {
      const realNow = (window as unknown as { __realNow?: () => number }).__realNow;
      if (realNow) Date.now = realNow;
    });
    mockWeatherOffline = false;
    await context.setOffline(false);

    // 6. Single-Row Collapsible ADD TO LOTO + Right-Aligned MIC across 4 viewports
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N802WN");
    await page.click("#btn-home-add-ac");
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();

    const toggleBtn = page.locator("#btn-loto-form-toggle");
    const voiceBtn = page.locator("#btn-loto-voice");
    const drawer = page.locator("#loto-entry-drawer");
    await expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    await expect(drawer).toBeHidden();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouch44(toggleBtn, `ADD TO LOTO @ ${vp.name}`);
      await expectTouch44(voiceBtn, `LOTO MIC @ ${vp.name}`);
      const rowGeo = await page.evaluate(() => {
        const t = document.getElementById("btn-loto-form-toggle")!.getBoundingClientRect();
        const m = document.getElementById("btn-loto-voice")!.getBoundingClientRect();
        return {
          sameRow: Math.abs((t.top + t.bottom) / 2 - (m.top + m.bottom) / 2) <= 3,
          micRight: m.left >= t.right + 4
        };
      });
      expect(rowGeo.sameRow, `single-row LOTO bar @ ${vp.name}`).toBe(true);
      expect(rowGeo.micRight, `right-aligned MIC @ ${vp.name}`).toBe(true);
      await expectZeroOverflow(page, `LOTO_COLLAPSED@${vp.name}`);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    // Holding MIC launches Dictation HUD directly WITHOUT expanding manual drawer
    const micBox = (await voiceBtn.boundingBox())!;
    await page.mouse.move(micBox.x + micBox.width / 2, micBox.y + micBox.height / 2);
    await page.mouse.down();
    await expect(page.locator("#downlock-dictation-hud")).toBeVisible();
    await expect(drawer).toBeHidden();
    await page.evaluate(() => {
      (window as unknown as { __q24Speech?: { pushFinal: (s: string) => void } }).__q24Speech?.pushFinal(
        "P6 2 bravo 4 fuel boost"
      );
    });
    await page.waitForTimeout(400);
    await page.mouse.up();
    await expect(page.locator("#dictation-hud-loto-panel")).toHaveValue("P6-2");
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();

    // Expanding drawer does NOT auto-focus inputs; empty submit keeps drawer open; valid SAVE TO LOTO auto-collapses
    await toggleBtn.click();
    await expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    await expect(drawer).toBeVisible();
    await expect(page.locator("#btn-loto-save")).toHaveText("SAVE TO LOTO");
    const activeTagOnExpand = await page.evaluate(() => document.activeElement?.id ?? "");
    expect(["loto-location-input", "loto-desc-input"]).not.toContain(activeTagOnExpand);

    await page.click("#btn-loto-save");
    await expect(drawer).toBeVisible();

    await page.fill("#loto-location-input", "P18-2 B5");
    await page.fill("#loto-desc-input", "WEATHER RADAR");
    await page.click("#btn-loto-save");
    await expect(drawer).toBeHidden();
    await expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

    // Re-expand, then switch tail -> resets to collapsed on tail switch
    await toggleBtn.click();
    await expect(drawer).toBeVisible();
    await page.locator(".rail-ac-btn", { hasText: "N802WN" }).click();
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(drawer).toBeHidden();

    // 7. LEFT RAIL Set #1 warning silhouette while LOTO is open, then verify item -> verified contrast across DARK/LIGHT/RED
    const n737Tab = page.locator(".rail-ac-btn", { hasText: "N737SW" });
    await expect(n737Tab).toHaveAttribute("data-alert-tier", "red");
    await expect(n737Tab.locator('.rail-loto-dot [data-status-silhouette="warning"]')).toBeVisible();

    await page.locator("#page-loto .cb-row-btn").first().click();
    await expect(n737Tab).toHaveAttribute("data-alert-tier", "nominal");
    await expect(n737Tab.locator(".rail-loto-dot")).toHaveCount(1);

    await page.click("#page-loto .btn-back-ov");
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await page.locator("#page-cowls .cowl-card").first().click();
    await page.locator("#page-cowls .cowl-card").first().click();
    await expect(page.locator("#page-cowls .cowl-card.state-latched")).toHaveCount(1);

    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.click("#rail-btn-profile");
      await page.click(`#btn-theme-${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      if (theme === "light") {
        const cs = await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
        expect(cs).toContain("light");
      }

      await n737Tab.click();
      const verifiedBtnContrast = await computeContrastRatio(
        page,
        "#page-overview .ac-action-btn.status-verified"
      );
      expect(verifiedBtnContrast, `OVERVIEW verified >= 4.5:1 (${theme})`).toBeGreaterThanOrEqual(4.5);

      await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
      const latchedContrast = await computeContrastRatio(
        page,
        "#page-cowls .cowl-card.state-latched .cowl-card-state"
      );
      expect(latchedContrast, `COWL latched >= 4.5:1 (${theme})`).toBeGreaterThanOrEqual(4.5);

      await page.click("#page-cowls .btn-back-ov");
      await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
      await page.click("#btn-loto-form-toggle");
      const saveLotoContrast = await computeContrastRatio(page, "#btn-loto-save");
      expect(saveLotoContrast, `SAVE TO LOTO >= 4.5:1 (${theme})`).toBeGreaterThanOrEqual(4.5);
    }

    // 8. Temporal Sterile Cockpit Inhibition: reload with active SW controller, trigger update inside LOTO -> suppressed until HOME
    await page.click("#rail-btn-profile");
    await page.click("#btn-theme-dark");
    await waitForServiceWorkerController(page);
    await page.reload();
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();

    await page.evaluate(() => {
      navigator.serviceWorker?.dispatchEvent(new Event("controllerchange"));
    });
    await expect(page.locator("#sw-update-banner")).toBeHidden();
    await page.click("#rail-btn-home");
    await expect(page.locator("#sw-update-banner")).toBeVisible();
  });

  test("Q24.3–Q24.4 Part 2: CRM VERIFY ALL peer counts, Global 5s ↩ UNDO + Flush-on-Proceed, 700ms Hold Guards, Vertical Fixed-Slot Arrows, Class 2B Dirty Guard, Single-Step MARKUP Back, Return-to-Top & Focus Trap", async ({
    page
  }) => {
    await installMockCameraAndSpeech(page);
    await installTypedWorkerApiMocks(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await unlockProfile(page);

    // 1. Create an allFleets Task Template + test Class 2B Dirty-Form Guard & Modal Tab Focus Trap
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-new-task");

    const titleInp = page.locator(".modal-box input[placeholder*='IDG OIL FILTER']");
    await titleInp.fill("B737 IDG FILTER CHECK");

    // Backdrop click is silently ignored while Class 2B form is dirty
    await page.locator(".modal-overlay").click({ position: { x: 4, y: 4 } });
    await expect(titleInp).toBeVisible();
    await expect(page.locator(".modal-overlay")).toHaveCount(1);

    // Tab focus stays trapped inside .modal-box
    await page.keyboard.press("Tab");
    const focusInsideModal = await page.evaluate(() =>
      Boolean(document.querySelector(".modal-box")?.contains(document.activeElement))
    );
    expect(focusInsideModal).toBe(true);

    // Escape prompts DISCARD UNSAVED CHANGES? (KEEP EDITING left | DISCARD right); KEEP EDITING preserves input
    await page.keyboard.press("Escape");
    const discardDialog = page.locator(".modal-box", { hasText: "DISCARD UNSAVED CHANGES?" });
    await expect(discardDialog).toBeVisible();
    const keepBox = (await discardDialog.locator("button", { hasText: "KEEP EDITING" }).boundingBox())!;
    const discBox = (await discardDialog.locator("button", { hasText: "DISCARD" }).boundingBox())!;
    expect(keepBox.x, "Blind-Reach: KEEP EDITING left of DISCARD").toBeLessThan(discBox.x);
    await discardDialog.locator("button", { hasText: "KEEP EDITING" }).click();
    await expect(titleInp).toHaveValue("B737 IDG FILTER CHECK");

    await page.locator(".modal-box .fleet-toggle-chip", { hasText: "ALL FLEETS" }).click();
    await page.locator(".modal-box button", { hasText: /^NOTE \(\d+\)$/ }).click();
    await page.locator(".modal-box textarea[placeholder*='CHECKLIST']").fill("VERIFY IDG FILTER BYPASS POP");
    await page.locator(".modal-box button", { hasText: "+ ADD NOTE STEP" }).click();
    await page.locator(".modal-box button", { hasText: "SAVE TASK" }).click();
    await expect(page.locator("#page-library .doc-item-title", { hasText: "B737 IDG FILTER CHECK" })).toBeVisible();

    // 2. Vertical Fixed-Slot TOOL BAR ORDER Arrows + 700ms Hold RESET DEFAULTS -> 5s ↩ UNDO
    await page.click("#btn-lib-tab-toolbox");
    await page.click("#btn-toolbox-config-toggle");
    for (const id of ["torque", "units", "mix-ratio"]) {
      await page.click(`[data-cfg-tool-id="${id}"] button[data-placement="bar"]`);
    }
    await expect(page.locator("[data-bar-order-tool-id]")).toHaveCount(3);

    const arrowMetrics = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-bar-order-tool-id]"));
      const firstBtns = rows[0]!.querySelectorAll<HTMLButtonElement>(".toolbox-order-arrows button");
      const midBtns = rows[1]!.querySelectorAll<HTMLButtonElement>(".toolbox-order-arrows button");
      const lastBtns = rows[2]!.querySelectorAll<HTMLButtonElement>(".toolbox-order-arrows button");
      return {
        firstUpHidden: getComputedStyle(firstBtns[0]!).visibility === "hidden",
        firstDownVis: getComputedStyle(firstBtns[1]!).visibility === "visible",
        lastUpVis: getComputedStyle(lastBtns[0]!).visibility === "visible",
        lastDownHidden: getComputedStyle(lastBtns[1]!).visibility === "hidden",
        fixedSlotWidthMatch:
          Math.abs(
            rows[0]!.querySelector(".toolbox-order-arrows")!.getBoundingClientRect().width -
              rows[1]!.querySelector(".toolbox-order-arrows")!.getBoundingClientRect().width
          ) <= 1 && midBtns.length === 2
      };
    });
    expect(arrowMetrics).toEqual({
      firstUpHidden: true,
      firstDownVis: true,
      lastUpVis: true,
      lastDownHidden: true,
      fixedSlotWidthMatch: true
    });

    await holdElementWithMouse(page, page.locator("#btn-toolbox-reset-defaults"), 760);
    await expect(page.locator("[data-bar-order-tool-id]")).toHaveCount(0);
    await expect(page.locator("#downlock-undo-toast .undo-toast-title")).toHaveText("TOOL BOX LAYOUT");

    // Verify :has() auto-lifts standard #downlock-toast above active #downlock-undo-toast & right-of-rail geometry
    await holdElementWithMouse(page, page.locator("#btn-toolbox-reset-defaults"), 180);
    await expect(page.locator("#downlock-toast")).toHaveClass(/show/);
    const toastStackGeo = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".left-rail")!.getBoundingClientRect();
      const undo = document.querySelector<HTMLElement>("#downlock-undo-toast")!.getBoundingClientRect();
      const std = document.querySelector<HTMLElement>("#downlock-toast")!.getBoundingClientRect();
      return {
        undoRightOfRail: undo.left >= rail.right,
        stdRightOfRail: std.left >= rail.right,
        stdAboveUndo: std.bottom <= undo.top + 4
      };
    });
    expect(toastStackGeo).toEqual({
      undoRightOfRail: true,
      stdRightOfRail: true,
      stdAboveUndo: true
    });

    await page.click("#btn-global-undo-toast");
    await expect(page.locator("[data-bar-order-tool-id]")).toHaveCount(3);
    await page.click("#btn-toolbox-config-toggle");

    // 3. Deferred 5s TASKS Load + [↩ UNDO] Abort + Flush-on-Proceed
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");

    await page.locator("#page-overview .ac-action-btn", { hasText: "TASKS" }).click();
    await page.locator("#page-routines button", { hasText: "SORT: ATA" }).click();
    await page.locator("#page-routines .routine-task-card", { hasText: "B737 IDG FILTER CHECK" }).click();
    await expect(page.locator("#page-overview")).toBeVisible();
    await expect(page.locator("#downlock-undo-toast .undo-toast-status")).toContainText(/LOADING • [1-5]S/);
    await expect(page.locator("#page-overview .note-row")).toHaveCount(0);

    // [↩ UNDO] aborts deferred task load with zero mutation
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#page-overview .note-row")).toHaveCount(0);

    // Load again -> open LOTO STATUS -> Flush-on-Proceed commits immediately to N8712L!
    await page.locator("#page-overview .ac-action-btn", { hasText: "TASKS" }).click();
    await page.locator("#page-routines .routine-task-card", { hasText: "B737 IDG FILTER CHECK" }).click();
    await expect(page.locator("#downlock-undo-toast")).toBeVisible();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(page.locator("#downlock-undo-toast-host")).toHaveClass(/hidden/);
    await page.click("#page-loto .btn-back-ov");
    await expect(
      page.locator("#page-overview .note-text", { hasText: "VERIFY IDG FILTER BYPASS POP" })
    ).toBeVisible();

    // 4. CRM Challenge-Response VERIFY ALL (exact open count + peer attribution) & LOTO/COWL ✕ 5s Undo
    await page.click("#rail-btn-profile");
    await page.fill("#prof-last-name", "jones");
    await page.fill("#prof-first-initial", "m");
    await page.locator(".rail-ac-btn", { hasText: "N8712L" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P6-1 A2");
    await page.fill("#loto-desc-input", "IDG 1 DISC");
    await page.click("#btn-loto-save");

    await page.click("#rail-btn-profile");
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.locator(".rail-ac-btn", { hasText: "N8712L" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();

    await page.locator("#page-loto button", { hasText: "VERIFY ALL LOTO RESTORED" }).click();
    const crmModal = page.locator(".modal-box");
    await expect(crmModal).toContainText("VERIFY ALL 1 OPEN LOTO ITEM RESTORED?");
    await expect(crmModal).toContainText("(1 OPENED BY JONES M)");
    await crmModal.locator("button", { hasText: "CANCEL" }).click();

    // LOTO ✕ delete -> 5s Undo restores item
    await page.locator("#page-loto .loto-del-x").first().click();
    await expect(page.locator("#page-loto .cb-row-btn")).toHaveCount(0);
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#page-loto .cb-row-btn")).toHaveCount(1);
    await page.click("#page-loto .btn-back-ov");

    // 5. PHOTO VIEWER Single-Step Escape from Dirty MARKUP + 700ms Hold Ephemeral Photo DELETE -> 5s Undo
    await page.click("#page-overview .notepad-collapse-head .btn-notepad-cam");
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#page-overview .photo-thumb-btn")).toHaveCount(1);
    await page.click("#page-overview .photo-thumb-btn");
    await expect(page.locator(".photo-viewer-stage")).toBeVisible();

    await page.click("#btn-photo-viewer-markup");
    const canvas = page.locator(".photo-markup-canvas");
    await expect(canvas).toBeVisible();
    const cBox = (await canvas.boundingBox())!;
    await page.mouse.move(cBox.x + 40, cBox.y + 40);
    await page.mouse.down();
    await page.mouse.move(cBox.x + 120, cBox.y + 100);
    await page.mouse.up();

    // Escape inside dirty MARKUP opens DISCARD UNSAVED CHANGES? and steps back to View Mode (never closing viewer)
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal-box", { hasText: "DISCARD UNSAVED CHANGES?" })).toBeVisible();
    await page.locator(".modal-box button", { hasText: "DISCARD" }).click();
    await expect(page.locator(".photo-markup-canvas")).toHaveCount(0);
    await expect(page.locator(".photo-viewer-stage")).toBeVisible();

    // 700ms Hold on PHOTO VIEWER DELETE -> closes viewer, hides thumbnail, stages 5s Undo -> [↩ UNDO] restores photo!
    await holdElementWithMouse(
      page,
      page.locator(".photo-viewer-actions button", { hasText: "DELETE" }),
      760
    );
    await expect(page.locator(".photo-viewer-stage")).toHaveCount(0);
    await expect(page.locator("#page-overview .photo-thumb-btn")).toHaveCount(0);
    await expect(page.locator("#downlock-undo-toast .undo-toast-title")).toHaveText("RAMP PHOTO");
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#page-overview .photo-thumb-btn")).toHaveCount(1);

    // 6. Conditional Return-to-Top (↑) button on PROFILE when #main-scroll >= 320px
    await page.setViewportSize({ width: 360, height: 800 });
    await page.click("#rail-btn-profile");
    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const rttBtn = page.locator("#btn-return-to-top");
    await expect(rttBtn).toBeHidden();

    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 460;
      scroller.dispatchEvent(new Event("scroll"));
      scroller.scrollTop = 360;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expectTouch44(rttBtn, "Return-to-Top ↑ button");
    await rttBtn.click();
    await expect
      .poll(() => page.evaluate(() => document.getElementById("main-scroll")!.scrollTop))
      .toBeLessThanOrEqual(5);
  });
});
