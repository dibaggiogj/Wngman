import { type Locator, type Page } from "@playwright/test";
import { expect, test, waitForServiceWorkerController } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

const Q19_TOOL_IDS = [
  "calc",
  "interpolator",
  "spread-avg",
  "tap-clear",
  "timer-stopwatch",
  "magnifier",
  "ruler"
] as const;

async function expectTouch44(loc: Locator, label?: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label ?? "target"} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label ?? "target"} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function unlockProfileWith737(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "smith");
  await page.fill("#prof-first-initial", "j");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

test.describe("Queue #19 — 7 Lazy-Loaded Offline Ramp & Everyday iPad Utilities", () => {
  test("launches all 7 tools in Airplane Mode from TOOL BOX & AIRCRAFT OVERVIEW and verifies interactive math, hardware teardown, RULER UI SCALE invariance, and backup exclusion", async ({
    page,
    context
  }) => {
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await unlockProfileWith737(page);
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });

    // Install deterministic mock rear camera so MAGNIFIER live/freeze/teardown is verified end-to-end
    await page.evaluate(() => {
      const win = window as Window & { __magTrackStops?: number; __magTorchOffs?: number };
      win.__magTrackStops = 0;
      win.__magTorchOffs = 0;
      const makeStream = () => {
        const track = {
          readyState: "live",
          getCapabilities: () => ({ torch: true, zoom: { min: 1, max: 4 } }),
          applyConstraints: async (c: MediaTrackConstraints) => {
            const adv = (c.advanced?.[0] ?? c) as { torch?: boolean };
            if (adv.torch === false) win.__magTorchOffs = (win.__magTorchOffs ?? 0) + 1;
          },
          stop: () => {
            win.__magTrackStops = (win.__magTrackStops ?? 0) + 1;
            track.readyState = "ended";
          }
        };
        return {
          getVideoTracks: () => [track],
          getTracks: () => [track]
        };
      };
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia: async () => makeStream() }
      });
    });

    // Open aircraft N737SW and pin Q19 tools across BAR and BAG in LIBRARY -> TOOL BOX -> CONFIG
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N737SW");
    await page.click("#btn-home-add-ac");

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");
    for (const id of Q19_TOOL_IDS) {
      await expect(page.locator(`.toolbox-tool-card[data-tool-id="${id}"]`)).toBeVisible();
    }

    await page.click("#btn-toolbox-config-toggle");
    for (const barId of ["calc", "interpolator", "ruler"] as const) {
      await page.click(`[data-cfg-tool-id="${barId}"] button[data-placement="bar"]`);
    }
    for (const bagId of ["spread-avg", "tap-clear", "timer-stopwatch", "magnifier"] as const) {
      await page.click(`[data-cfg-tool-id="${bagId}"] button[data-placement="bag"]`);
    }
    await page.click("#btn-toolbox-config-toggle");

    // Enter 100% Airplane Mode
    await waitForServiceWorkerController(page);
    await context.setOffline(true);

    // 1. CALC + FRAC MATH from LIBRARY -> TOOL BOX
    await page.click('.toolbox-tool-card[data-tool-id="calc"]');
    const calcModal = page.locator('[data-modal-id="modal_tool_calc"]');
    await expect(calcModal).toBeVisible();
    await expectTouch44(calcModal.locator('[data-calc-key="7"]'), "CALC key 7");
    await calcModal.locator('[data-calc-key="1"]').click();
    await calcModal.locator('[data-calc-key="\u00f7"]').click();
    await calcModal.locator('[data-calc-key="4"]').click();
    await calcModal.locator('[data-calc-key="="]').click();
    await expect(page.locator("#calc-primary-readout")).toHaveText("0.25");

    await page.click("#btn-calc-tab-custom");
    await expect(page.locator("#btn-cc-new")).toBeVisible();
    await expect(page.locator("#btn-cc-scan-qr")).toBeVisible();
    await calcModal.locator(".modal-close-x").click();

    // 2. INTERPOLATOR from AIRCRAFT OVERVIEW fixed TOOL BAR
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await page.click('#ac-overview-toolbar [data-tool-id="interpolator"]');
    const interpModal = page.locator('[data-modal-id="modal_tool_interpolator"]');
    await expect(interpModal).toBeVisible();
    await expect(interpModal.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await page.fill("#inp-interp-x1", "4");
    await page.fill("#inp-interp-y1", "0");
    await page.fill("#inp-interp-x2", "20");
    await page.fill("#inp-interp-y2", "100");
    await page.fill("#inp-interp-lookup", "12");
    await expect(interpModal.locator(".tool-output-primary")).toContainText("Y = 50");
    await page.fill("#inp-interp-lookup", "25");
    await expect(page.locator("#interp-extrap-banner")).toBeVisible();
    await page.fill("#inp-interp-custom-pct", "10");
    await page.click("#btn-interp-add-pct");
    await expect(interpModal.locator('[data-span-pct="10"]')).toContainText("5.6");
    await page.click("#btn-interp-dir-x");
    await expect(interpModal.locator("#btn-interp-dir-x")).toHaveClass(/active/);
    await expect(interpModal.locator(".tool-output-primary")).toContainText("X = ");
    await interpModal.locator(".modal-close-x").click();

    // 3. SPREAD / AVG from AIRCRAFT OVERVIEW -> TOOL BAG
    await page.click("#btn-ac-tool-bag");
    await page.click('.tool-bag-tile[data-tool-id="spread-avg"]');
    const spreadModal = page.locator('[data-modal-id="modal_tool_spread-avg"]');
    await expect(spreadModal).toBeVisible();
    await expect(spreadModal.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await page.fill("#inp-spread-r-1", "10.2");
    await page.fill("#inp-spread-r-2", "10.05");
    await page.click("#btn-spread-add");
    await page.fill("#inp-spread-r-3", "10.35");
    await expect(spreadModal.locator(".tool-output-primary")).toContainText("AVG 10.2");
    await expect(spreadModal.locator(".tool-output-primary")).toContainText("SPREAD 0.3");
    await page.click("#btn-spread-add");
    await expect(spreadModal.locator(".spread-reading-row")).toHaveCount(4);
    await spreadModal.locator(".modal-close-x").click();

    // 4. TAP & CLEAR from TOOL BAG (UNC/UNF + Tough Material + Metric)
    await page.click("#btn-ac-tool-bag");
    await page.click('.tool-bag-tile[data-tool-id="tap-clear"]');
    const tapModal = page.locator('[data-modal-id="modal_tool_tap-clear"]');
    await expect(tapModal).toBeVisible();
    await expect(tapModal.locator(".tool-output-primary")).toContainText("#7");
    await expect(tapModal.locator(".tool-output-subgrid")).toContainText("75.4%");
    await page.click("#btn-tap-mat-tough");
    await expect(tapModal.locator(".tool-output-primary")).toContainText("#3");
    await page.click("#btn-tap-sys-metric");
    await expect(tapModal.locator(".tool-output-primary")).toContainText("5.2 MM");
    await page.click("#btn-tap-mat-std");
    await expect(tapModal.locator(".tool-output-primary")).toContainText("5.0 MM");
    await expect(tapModal.locator(".tool-output-subgrid")).toContainText("77.0%");
    await tapModal.locator(".modal-close-x").click();

    // 5. STOPWATCH from TOOL BAG (drift-free UTC lap/split list)
    await page.click("#btn-ac-tool-bag");
    await page.click('.tool-bag-tile[data-tool-id="timer-stopwatch"]');
    const tswModal = page.locator('[data-modal-id="modal_tool_timer-stopwatch"]');
    await expect(tswModal).toBeVisible();
    await expect(tswModal.locator("#tmr-clock-readout")).toHaveCount(0);
    await page.click("#btn-sw-start-pause");
    await page.click("#btn-sw-lap");
    await expect(page.locator("#sw-splits-list .tsw-split-row")).toHaveCount(1);
    await tswModal.locator(".modal-close-x").click();

    // 6. MAGNIFIER from TOOL BAG (FREEZE stops camera track immediately)
    await page.click("#btn-ac-tool-bag");
    await page.click('.tool-bag-tile[data-tool-id="magnifier"]');
    const magModal = page.locator('[data-modal-id="modal_tool_magnifier"]');
    await expect(magModal).toBeVisible();
    await page.click("#btn-mag-invert");
    await expect(page.locator("#mag-viewport")).toHaveClass(/is-hicon/);
    await page.click("#btn-mag-invert");
    await expect(page.locator("#mag-viewport")).toHaveClass(/is-invert/);
    const stopsBeforeFreeze = await page.evaluate(
      () => (window as Window & { __magTrackStops?: number }).__magTrackStops ?? 0
    );
    await page.click("#btn-mag-freeze");
    await expect(page.locator("#btn-mag-freeze")).toHaveText("UNFREEZE");
    const stopsAfterFreeze = await page.evaluate(
      () => (window as Window & { __magTrackStops?: number }).__magTrackStops ?? 0
    );
    expect(stopsAfterFreeze).toBeGreaterThan(stopsBeforeFreeze);
    await magModal.locator(".modal-close-x").click();

    // 7. RULER from AIRCRAFT OVERVIEW TOOL BAR: ID-1 Calibration, UI SCALE 80% vs 120% invariance & backup exclusion
    await page.click('#ac-overview-toolbar [data-tool-id="ruler"]');
    const rulerModal = page.locator('[data-modal-id="modal_tool_ruler"]');
    await expect(rulerModal).toBeVisible();
    await expect(page.locator("#ruler-ref-notice")).toContainText(
      "UNCALIBRATED — CALIBRATE WITH ID CARD"
    );
    await page.click("#btn-ruler-calibrate");
    await page.click("#btn-ruler-cal-plus");
    await page.click("#btn-ruler-cal-plus");
    await page.click("#btn-ruler-cal-save");
    await expect(page.locator("#ruler-ref-notice")).toHaveText("REFERENCE ONLY • CALIBRATED");
    const savedLocalCal = await page.evaluate(() => localStorage.getItem("downlock_ruler_cal_v1"));
    expect(savedLocalCal).toContain("pxPerMm");
    const stepAt100 = await page.locator("#ruler-canvas").getAttribute("data-inch-step-px");
    const mmAt100 = await page.locator("#ruler-canvas").getAttribute("data-mm-step-px");
    await rulerModal.locator(".modal-close-x").click();

    // Change UI SCALE to 80% and 120% on Wide Display -> verify 0.0px tick change
    for (const scaleVal of ["0.8", "1.2"]) {
      await page.evaluate((s) => {
        document.documentElement.style.setProperty("--ui-scale", s);
      }, scaleVal);
      await page.click('#ac-overview-toolbar [data-tool-id="ruler"]');
      await expect(page.locator("#ruler-canvas")).toHaveAttribute("data-inch-step-px", stepAt100!);
      await expect(page.locator("#ruler-canvas")).toHaveAttribute("data-mm-step-px", mmAt100!);
      await rulerModal.locator(".modal-close-x").click();
    }
    await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1"));

    // Verify Clean-Slate .ZIP backup strictly excludes device-local RULER calibration on restore
    await page.click("#rail-btn-profile");
    const downloadPromise = page.waitForEvent("download");
    await page.click("#btn-save-full-backup-zip");
    const download = await downloadPromise;
    const dlPath = await download.path();
    expect(dlPath).toBeTruthy();
    await page.evaluate(() => localStorage.removeItem("downlock_ruler_cal_v1"));
    const [calRestoreChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-workspace-restore-backup")
    ]);
    await calRestoreChooser.setFiles(dlPath!);
    await page.click("#btn-restore-my-workspace");
    await page.click("#btn-post-restore-go-home");
    const restoredCal = await page.evaluate(() => localStorage.getItem("downlock_ruler_cal_v1"));
    expect(restoredCal).toBeNull();

    // Two-Display zero-overflow & >= 44x44px check across all 4 viewports and DARK / LIGHT / STEALTH themes
    const themes = ["dark", "light", "stealth"] as const;
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");

    for (const [idx, vp] of VIEWPORTS.entries()) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const theme = themes[idx % themes.length]!;
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
        document.body.dataset.theme = t;
      }, theme);
      await expectNoHorizontalOverflow(page, `${vp.name} (${theme}) TOOL BOX`);

      await page.click('.toolbox-tool-card[data-tool-id="ruler"]');
      await page.click("#btn-ruler-calibrate");
      await expectTouch44(page.locator("#btn-ruler-cal-cancel"), `${vp.name} RULER CANCEL`);
      await expectTouch44(page.locator("#btn-ruler-cal-save"), `${vp.name} RULER SAVE`);
      if (vp.width <= 480) {
        await expect(page.locator("#ruler-id-card-guide")).toHaveAttribute(
          "data-orientation",
          "vertical"
        );
      } else {
        await expect(page.locator("#ruler-id-card-guide")).toHaveAttribute(
          "data-orientation",
          "horizontal"
        );
      }
      await expectNoHorizontalOverflow(page, `${vp.name} (${theme}) RULER CALIBRATE`);
      await page.locator('[data-modal-id="modal_tool_ruler"] .modal-close-x').click();

      await page.click('.toolbox-tool-card[data-tool-id="calc"]');
      await expectTouch44(page.locator("#btn-calc-tab-std"), `${vp.name} CALC tab`);
      await expectTouch44(page.locator("#btn-calc-tab-custom"), `${vp.name} CUSTOM tab`);
      await expectNoHorizontalOverflow(page, `${vp.name} (${theme}) CALC`);
      await page.locator('[data-modal-id="modal_tool_calc"] .modal-close-x').click();
    }

    // Verify CLEAR LOCAL STORAGE (700ms hold) wipes device-local RULER calibration completely
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.click("#rail-btn-profile");
    const clearBtn = page.locator("#btn-clear-storage");
    await clearBtn.scrollIntoViewIfNeeded();
    const clearBox = (await clearBtn.boundingBox())!;
    await page.mouse.move(clearBox.x + clearBox.width / 2, clearBox.y + clearBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(820);
    await page.mouse.up();
    await page
      .locator('[data-modal-id="clear-local-storage-modal"] #btn-clear-modal-erase')
      .click();
    await expect(page.locator("body")).toHaveClass(/profile-locked/);
    const wipedCal = await page.evaluate(() => localStorage.getItem("downlock_ruler_cal_v1"));
    expect(wipedCal).toBeNull();

    await context.setOffline(false);
  });
});
