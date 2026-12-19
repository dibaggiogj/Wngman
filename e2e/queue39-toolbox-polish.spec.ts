import { type Locator, type Page } from "@playwright/test";
import { expect, test } from "./helpers/q24-api-mocks";

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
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

test.describe("Queue #39 — TOOL BOX 13-Tool UI/UX, Custom Presets & Ergonomics Polish", () => {
  test("verifies custom preset CRUD + 5s UNDO + .ZIP backup round-trip, CALC | CUSTOM zero-jump header/defaults/solver drawer, and permanent safety disclosures under WORK SCREEN TIPS: HIDE", async ({
    page
  }) => {
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await unlockProfileWith737(page);

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");

    // 1. INTERPOLATOR: collapsed FORMULA & MATH, 2x2 grid, SVG plot, EXTRAPOLATING caution, fixed + axes-only presets & 5s UNDO
    await page.click('.toolbox-tool-card[data-tool-id="interpolator"]');
    const interpModal = page.locator('[data-modal-id="modal_tool_interpolator"]');
    await expect(interpModal.locator(".tool-purpose-banner")).toHaveCount(0);
    await expect(interpModal.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await expect(interpModal.locator(".tool-drawer-btn")).toHaveAttribute("aria-expanded", "false");
    await expect(interpModal.locator("#interp-svg-plot")).toBeVisible();

    await interpModal.getByRole("button", { name: "+ SAVE", exact: true }).click();
    await page.fill("#inp-preset-interp-name", "Strut Chart");
    await page.fill("#inp-preset-interp-xlabel", "in");
    await page.fill("#inp-preset-interp-ylabel", "psi");
    await page.click("#btn-preset-interp-fixed");
    await page.fill("#inp-preset-interp-x1", "0");
    await page.fill("#inp-preset-interp-y1", "200");
    await page.fill("#inp-preset-interp-x2", "10");
    await page.fill("#inp-preset-interp-y2", "1200");
    await page.click("#btn-tool-preset-save");

    await expect(interpModal.locator("#interp-col-x")).toHaveText("X (IN)");
    await expect(interpModal.locator("#interp-col-y")).toHaveText("Y (PSI)");
    await page.fill("#inp-interp-lookup", "5");
    await expect(interpModal.locator(".tool-output-primary")).toContainText(
      "Y = 700 PSI • 50% SPAN"
    );
    await expect(interpModal.locator("#interp-extrap-banner")).toBeHidden();

    await page.fill("#inp-interp-lookup", "12");
    await expect(interpModal.locator("#interp-extrap-banner")).toBeVisible();
    await expect(interpModal.locator("#interp-extrap-banner")).toContainText("EXTRAPOLATING");

    // Axis-labels-only preset + DELETE + 5s UNDO recovery
    await interpModal.getByRole("button", { name: "+ SAVE", exact: true }).click();
    await page.fill("#inp-preset-interp-name", "Temp Map");
    await page.fill("#inp-preset-interp-xlabel", "°F");
    await page.fill("#inp-preset-interp-ylabel", "%");
    await page.click("#btn-preset-interp-axes");
    await page.click("#btn-tool-preset-save");
    await expect(interpModal.locator("#inp-interp-x1")).toHaveValue("");
    await expect(interpModal.locator("#interp-col-x")).toHaveText("X (°F)");

    await interpModal.getByRole("button", { name: "EDIT", exact: true }).click();
    await page.click("#btn-tool-preset-delete");
    await expect(interpModal.getByRole("button", { name: "TEMP MAP", exact: true })).toHaveCount(0);
    await page.click("#btn-global-undo-toast");
    await expect(interpModal.getByRole("button", { name: "TEMP MAP", exact: true })).toBeVisible();
    await interpModal.locator(".modal-close-x").click();

    // 2. TORQUE: wrench preset T000014, live-rotating SVG angle arm, CLEAR keeping wrench L, & session persistence
    await page.click('.toolbox-tool-card[data-tool-id="torque"]');
    const torqueModal = page.locator('[data-modal-id="modal_tool_torque"]');
    await expect(torqueModal.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await expect(torqueModal.locator(".tool-drawer-btn")).toHaveAttribute("aria-expanded", "false");

    await torqueModal.getByRole("button", { name: "+ SAVE", exact: true }).click();
    await page.fill("#inp-preset-torque-name", "t000014");
    await page.fill("#inp-preset-torque-l", "12");
    await page.selectOption("#sel-preset-torque-tunit", "FT-LBS");
    await page.click("#btn-tool-preset-save");
    await expectTouch44(
      torqueModal.getByRole("button", { name: "T000014", exact: true }),
      "TORQUE T000014 chip"
    );

    const armEnd0 = await torqueModal
      .locator("#torque-svg-diagram line")
      .nth(2)
      .evaluate((el) => ({ x2: el.getAttribute("x2"), y2: el.getAttribute("y2") }));
    await torqueModal.getByRole("button", { name: "SET ANGLE 90 DEGREES" }).click();
    const armEnd90 = await torqueModal
      .locator("#torque-svg-diagram line")
      .nth(2)
      .evaluate((el) => ({ x2: el.getAttribute("x2"), y2: el.getAttribute("y2") }));
    expect(armEnd90.x2).not.toBe(armEnd0.x2);
    expect(armEnd90.y2).not.toBe(armEnd0.y2);

    await page.fill("#inp-tool-torque-val", "100");
    await page.fill("#inp-tool-torque-e", "3");
    await expect(torqueModal.locator(".tool-output-primary")).toHaveText("100.00 FT-LBS");
    await expect(
      torqueModal.locator(".tool-output-subcell-lbl", { hasText: /^FT-LBS$/ })
    ).toHaveCount(0);

    await page.click("#btn-torque-clear");
    await expect(torqueModal.locator("#inp-tool-torque-val")).toHaveValue("");
    await expect(torqueModal.locator("#inp-tool-torque-e")).toHaveValue("");
    await expect(torqueModal.locator("#inp-tool-torque-angle")).toHaveValue("0");
    await expect(torqueModal.locator("#inp-tool-torque-l")).toHaveValue("12");
    await torqueModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="torque"]');
    await expect(page.locator("#inp-tool-torque-l")).toHaveValue("12");
    await expect(page.locator("#sel-tool-torque-unit")).toHaveValue("FT-LBS");
    await page.locator('[data-modal-id="modal_tool_torque"] .modal-close-x').click();

    // 3. MIX RATIO & OHM'S LAW: custom presets, starter delete + UNDO, and Dark Cockpit 3+ values caution
    await page.click('.toolbox-tool-card[data-tool-id="mix-ratio"]');
    const mixModal = page.locator('[data-modal-id="modal_tool_mix-ratio"]');
    await expect(mixModal.locator(".tool-notice-banner")).toHaveText(
      "BY WEIGHT ONLY — VERIFY PRODUCT TDS"
    );
    await mixModal.getByRole("button", { name: "+ SAVE", exact: true }).click();
    await page.fill("#inp-preset-mix-name", "PR-1422 B-2");
    await page.fill("#inp-preset-mix-a", "100");
    await page.fill("#inp-preset-mix-b", "10");
    await page.selectOption("#sel-preset-mix-unit", "G");
    await page.click("#btn-tool-preset-save");
    await page.fill("#inp-tool-mix-weight", "55");
    await expect(mixModal.locator(".tool-output-primary")).toHaveText(
      "50.0 G PART A + 5.00 G PART B"
    );
    await mixModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="electrical"]');
    const elecModal = page.locator('[data-modal-id="modal_tool_electrical"]');
    await expect(elecModal.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await expect(elecModal.locator(".tool-output-card")).not.toHaveClass(/is-warning/);
    await elecModal.getByRole("button", { name: "28V DC", exact: true }).click();
    await elecModal.getByRole("button", { name: "EDIT", exact: true }).click();
    await page.click("#btn-tool-preset-delete");
    await expect(elecModal.getByRole("button", { name: "28V DC", exact: true })).toHaveCount(0);
    await page.click("#btn-global-undo-toast");
    await expect(elecModal.getByRole("button", { name: "28V DC", exact: true })).toBeVisible();

    await elecModal.getByRole("button", { name: "+ SAVE", exact: true }).click();
    await page.fill("#inp-preset-elec-name", "270V DC");
    await page.fill("#inp-preset-elec-v", "270");
    await page.click("#btn-tool-preset-save");
    await page.fill("#inp-elec-r", "54");
    await expect(elecModal.locator(".tool-output-label")).toHaveText("FROM 270 V • 54 Ω");
    await expect(elecModal.locator(".tool-output-primary")).toHaveText("I = 5 A • P = 1350 W");
    await page.fill("#inp-elec-p", "100");
    await expect(elecModal.locator(".tool-output-card")).toHaveClass(/is-caution/);
    await expect(elecModal.locator(".tool-output-label")).toHaveText("3+ VALUES ENTERED");
    await elecModal.locator(".modal-close-x").click();

    // 4. CALC | CUSTOM: 0px header jump, HISTORY TAPE CLEAR, tap-to-copy, trig auto-reveal, defaults/outputUnit, SOLVER OPTIONS auto-expand
    await page.click('.toolbox-tool-card[data-tool-id="calc"]');
    const calcModal = page.locator('[data-modal-id="modal_tool_calc"]');
    const headTopCalc = await calcModal
      .locator(".modal-head")
      .evaluate((el) => el.getBoundingClientRect().top);

    await calcModal.locator('[data-calc-key="1"]').click();
    await calcModal.locator('[data-calc-key="0"]').click();
    await calcModal.locator('[data-calc-key="−"]').click();
    await calcModal.locator('[data-calc-key="2"]').click();
    await calcModal.locator('[data-calc-key="."]').click();
    await calcModal.locator('[data-calc-key="5"]').click();
    await calcModal.locator('[data-calc-key="="]').click();
    await expect(calcModal.locator("#calc-primary-readout")).toHaveText("7.5");
    await expect(calcModal.locator("#btn-calc-clear-tape")).toBeVisible();
    await calcModal.locator("#btn-calc-clear-tape").click();
    await expect(calcModal.locator("#btn-calc-clear-tape")).toBeHidden();

    await page.click("#btn-calc-tab-custom");
    const headTopCustom = await calcModal
      .locator(".modal-head")
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(Math.abs(headTopCustom - headTopCalc)).toBeLessThanOrEqual(0.5);
    await expect(calcModal.locator("#cc-empty-example-cue")).toBeVisible();

    await page.click("#btn-cc-new");
    await expect(page.locator("#cc-angle-field")).toBeHidden();
    await page.fill("#inp-cc-expr", "SIN(A)");
    await expect(page.locator("#cc-angle-field")).toBeVisible();
    await page.fill("#inp-cc-name", "Step Ratio");
    await page.fill("#inp-cc-expr", "(GAP / STEP) * 100");
    await expect(page.locator("#cc-angle-field")).toBeHidden();
    await page.fill("#inp-cc-out-label", "Ratio");
    await page.fill("#inp-cc-out-unit", "%");
    await page.locator('[data-var-name="GAP"] .cc-vdi').fill("0.05");
    await page.locator('[data-var-name="STEP"] .cc-vdi').fill("0.5");
    await page.click("#btn-cc-editor-save");

    await calcModal.locator(".cc-tile", { hasText: "STEP RATIO" }).click();
    const wsModal = page.locator('[data-modal-id="modal_custom_calc_workspace"]');
    await expect(wsModal.locator(".tool-output-label")).toHaveText("RATIO (%)");
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("10 %");
    await expect(wsModal.locator("#btn-cc-vars-reset")).toBeHidden();
    await wsModal.locator("#inp-cc-var-GAP").fill("0.1");
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("20 %");
    await expect(wsModal.locator("#btn-cc-vars-reset")).toHaveText("RESET");
    await wsModal.locator("#btn-cc-vars-reset").click();
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("10 %");
    await wsModal.locator("#btn-cc-back").click();

    await page.click("#btn-cc-new");
    await page.click("#btn-cc-mode-solver");
    await page.fill("#inp-cc-name", "Offset Check");
    await page.fill("#inp-cc-expr", "X + 5");
    await page.click("#btn-cc-chip-eq");
    await page.locator("#inp-cc-expr").pressSequentially("2");
    await page.click("#btn-cc-editor-save");

    await calcModal.locator(".cc-tile", { hasText: "OFFSET CHECK" }).click();
    await expect(wsModal.locator("#btn-cc-solver-options")).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    await wsModal.locator("#btn-cc-allow-negative").click();
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("-3");
    await expect(wsModal.locator("#cc-solver-backcheck")).toContainText(
      "LEFT SIDE = 2 | RIGHT SIDE = 2 ✓"
    );
    await wsModal.locator("#btn-cc-back").click();
    await calcModal.locator(".modal-close-x").click();

    // 5. downlock-backup.zip export -> CLEAR LOCAL STORAGE -> restore round-trip
    await page.click("#rail-btn-profile");
    const dlPromise = page.waitForEvent("download");
    await page.click("#btn-save-full-backup-zip");
    const dlPath = await (await dlPromise).path();
    expect(dlPath).toBeTruthy();

    const clearBtn = page.locator("#btn-clear-storage");
    await clearBtn.scrollIntoViewIfNeeded();
    const cBox = (await clearBtn.boundingBox())!;
    await page.mouse.move(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(820);
    await page.mouse.up();
    await page
      .locator('[data-modal-id="clear-local-storage-modal"] #btn-clear-modal-erase')
      .click();
    await expect(page.locator("body")).toHaveClass(/profile-locked/);

    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-workspace-restore-backup")
    ]);
    await chooser.setFiles(dlPath!);
    await page.click("#btn-restore-my-workspace");
    await page.click("#btn-post-restore-go-home");

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");

    await page.click('.toolbox-tool-card[data-tool-id="interpolator"]');
    await expect(page.getByRole("button", { name: "STRUT CHART", exact: true })).toBeVisible();
    await page.locator('[data-modal-id="modal_tool_interpolator"] .modal-close-x').click();

    await page.click('.toolbox-tool-card[data-tool-id="torque"]');
    await expect(page.getByRole("button", { name: "T000014", exact: true })).toBeVisible();
    await page.locator('[data-modal-id="modal_tool_torque"] .modal-close-x').click();

    await page.click('.toolbox-tool-card[data-tool-id="mix-ratio"]');
    await expect(page.getByRole("button", { name: "PR-1422 B-2", exact: true })).toBeVisible();
    await page.locator('[data-modal-id="modal_tool_mix-ratio"] .modal-close-x').click();

    await page.click('.toolbox-tool-card[data-tool-id="electrical"]');
    await expect(page.getByRole("button", { name: "270V DC", exact: true })).toBeVisible();
    await page.locator('[data-modal-id="modal_tool_electrical"] .modal-close-x').click();

    // 6. WORK SCREEN TIPS: HIDE hides empty-state example cue while keeping permanent safety disclosures visible
    await page.click("#rail-btn-profile");
    await page.click("#btn-work-tips-hide");
    await expect(page.locator("body")).toHaveAttribute("data-work-tips", "hide");

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");

    await page.click('.toolbox-tool-card[data-tool-id="mix-ratio"]');
    await expect(
      page.locator('[data-modal-id="modal_tool_mix-ratio"] .tool-notice-banner')
    ).toBeVisible();
    await page.locator('[data-modal-id="modal_tool_mix-ratio"] .modal-close-x').click();

    await page.click('.toolbox-tool-card[data-tool-id="calc"]');
    await page.click("#btn-calc-tab-custom");
    await page.locator(".cc-tile", { hasText: "STEP RATIO" }).click();
    await expect(page.locator("#cc-user-disclosure")).toBeVisible();
    await page.click("#btn-cc-back");
    await page.locator('[data-modal-id="modal_tool_calc"] .modal-close-x').click();

    await page.click('.toolbox-tool-card[data-tool-id="magnifier"]');
    await expect(page.locator("#mag-safety-footer")).toBeVisible();
    await page.locator('[data-modal-id="modal_tool_magnifier"] .modal-close-x').click();

    await page.click('.toolbox-tool-card[data-tool-id="ruler"]');
    await expect(page.locator("#ruler-ref-notice")).toBeVisible();
    await page.locator('[data-modal-id="modal_tool_ruler"] .modal-close-x').click();
  });

  test("verifies UNITS/DRILL/LEAK/STOPWATCH ergonomics, MAGNIFIER frozen zoom/pan + hardware teardown, and RULER rotation-invariant calibration + touch caliper across 360x800, 844x390 & 834x1194 in DARK | LIGHT | STEALTH", async ({
    page
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await unlockProfileWith737(page);

    // Deterministic mock camera with torch + 1x-4x zoom capabilities and canvas dimensions
    await page.evaluate(() => {
      const win = window as Window & { __q39TrackStops?: number; __q39TorchOffs?: number };
      win.__q39TrackStops = 0;
      win.__q39TorchOffs = 0;
      const makeStream = () => {
        const track = {
          readyState: "live",
          getCapabilities: () => ({ torch: true, zoom: { min: 1, max: 4 } }),
          applyConstraints: async (c: MediaTrackConstraints) => {
            const adv = (c.advanced?.[0] ?? c) as { torch?: boolean };
            if (adv.torch === false) win.__q39TorchOffs = (win.__q39TorchOffs ?? 0) + 1;
          },
          stop: () => {
            win.__q39TrackStops = (win.__q39TrackStops ?? 0) + 1;
            track.readyState = "ended";
          }
        };
        return { getVideoTracks: () => [track], getTracks: () => [track] };
      };
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia: async () => makeStream() }
      });
    });

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");

    // 1. UNITS: SVG unitSwap icon (zero raw Unicode arrow), M / OZ / G / FL OZ / ML, TEMP omits subgrid
    await page.click('.toolbox-tool-card[data-tool-id="units"]');
    const unitsModal = page.locator('[data-modal-id="modal_tool_units"]');
    await expect(unitsModal.locator(".tool-drawer-btn")).toHaveCount(0);
    await expect(unitsModal.locator("#btn-units-swap svg")).toHaveCount(1);
    await unitsModal.locator('[data-unit-category="length"]').click();
    await expect(unitsModal.locator('#sel-tool-units-to option[value="M"]')).toHaveCount(1);
    await unitsModal.locator('[data-unit-category="weight"]').click();
    await expect(unitsModal.locator('#sel-tool-units-to option[value="OZ"]')).toHaveCount(1);
    await expect(unitsModal.locator('#sel-tool-units-to option[value="G"]')).toHaveCount(1);
    await unitsModal.locator('[data-unit-category="volume"]').click();
    await expect(unitsModal.locator('#sel-tool-units-to option[value="FL OZ"]')).toHaveCount(1);
    await expect(unitsModal.locator('#sel-tool-units-to option[value="ML"]')).toHaveCount(1);
    await unitsModal.locator('[data-unit-category="temp"]').click();
    await page.fill("#inp-tool-units-val", "212");
    await expect(unitsModal.locator(".tool-output-primary")).toHaveText("100 °C");
    await expect(unitsModal.locator(".tool-output-subgrid")).toBeHidden();
    await unitsModal.locator(".modal-close-x").click();

    // 2. DRILL / FRAC: row highlight & tap-row-to-load + between-size kicker
    await page.click('.toolbox-tool-card[data-tool-id="drill-frac"]');
    const drillModal = page.locator('[data-modal-id="modal_tool_drill-frac"]');
    await expect(drillModal.locator(".tool-drawer-btn")).toHaveCount(0);
    await drillModal.locator('.tool-ref-row[data-drill-label="1/8\\""]').click();
    await expect(drillModal.locator(".tool-output-label")).toHaveText("EXACT CHART MATCH");
    await expect(drillModal.locator(".tool-output-primary")).toContainText('1/8" — 0.1250"');
    await page.fill("#inp-tool-drill-query", "4.8MM");
    await expect(drillModal.locator(".tool-output-label")).toHaveText(
      'CLOSEST TO 4.8 MM (0.1890")'
    );
    await drillModal.locator(".modal-close-x").click();

    // 3. LEAK RATE: inline UTC timer START / STOP fills MM : SS
    await page.click('.toolbox-tool-card[data-tool-id="leak-rate"]');
    const leakModal = page.locator('[data-modal-id="modal_tool_leak-rate"]');
    await page.fill("#inp-tool-leak-start", "45");
    await page.fill("#inp-tool-leak-end", "42.5");
    await page.fill("#inp-tool-leak-sec", "59");
    await page.click("#btn-leak-timer");
    await expect(leakModal.locator("#btn-leak-timer")).toHaveText("STOP");
    await page.click("#btn-leak-timer");
    await expect(leakModal.locator("#btn-leak-timer")).toHaveText("START");
    await expect(leakModal.locator(".tool-output-label")).toContainText("LEAK RATE • OVER 0:59");
    await leakModal.locator(".modal-close-x").click();

    // 4. STOPWATCH: Dark Cockpit idle -> running -> LAP (# | SPLIT | TOTAL + SPLIT #2) -> PAUSED + RESUME
    await page.click('.toolbox-tool-card[data-tool-id="timer-stopwatch"]');
    const swModal = page.locator('[data-modal-id="modal_tool_timer-stopwatch"]');
    await expect(swModal.locator(".tool-drawer-btn")).toHaveCount(0);
    await expect(swModal.locator("#sw-clock-card")).toHaveClass(/is-idle/);
    await expect(swModal.locator("#sw-splits-wrap")).toBeHidden();
    await page.click("#btn-sw-start-pause");
    await page.waitForTimeout(80);
    await page.click("#btn-sw-lap");
    await expect(swModal.locator("#sw-splits-wrap")).toBeVisible();
    await expect(swModal.locator("#sw-split-sub")).toContainText("SPLIT #2");
    await expect(swModal.locator("#btn-sw-copy-splits")).toBeVisible();
    await page.click("#btn-sw-start-pause");
    await expect(swModal.locator("#sw-state-kicker")).toHaveText("PAUSED");
    await expect(swModal.locator("#btn-sw-start-pause")).toHaveText("RESUME");
    await swModal.locator(".modal-close-x").click();

    // 5. MAGNIFIER: 2.0x LIVE -> torch ON -> FREEZE stops camera + torch with 0px freeze button jump -> 4x frozen pan + 3-state filter
    await page.click('.toolbox-tool-card[data-tool-id="magnifier"]');
    const magModal = page.locator('[data-modal-id="modal_tool_magnifier"]');
    await expect(magModal.locator("#mag-zoom-badge")).toHaveText("2.0× • LIVE");
    const torchBtn = magModal.locator(".mag-torch-btn");
    await expect(torchBtn).toBeVisible();
    await torchBtn.click();

    const freezeXBefore = (await magModal.locator("#btn-mag-freeze").boundingBox())!.x;
    const stopsBefore = await page.evaluate(
      () => (window as Window & { __q39TrackStops?: number }).__q39TrackStops ?? 0
    );
    const torchOffsBefore = await page.evaluate(
      () => (window as Window & { __q39TorchOffs?: number }).__q39TorchOffs ?? 0
    );

    await page.click("#btn-mag-freeze");
    await expect(magModal.locator("#mag-zoom-badge")).toHaveText("2.0× • FROZEN");
    await expect(torchBtn).toBeVisible();
    await expect(torchBtn).toBeDisabled();
    const freezeXAfter = (await magModal.locator("#btn-mag-freeze").boundingBox())!.x;
    expect(Math.abs(freezeXAfter - freezeXBefore)).toBeLessThanOrEqual(1);

    const stopsAfter = await page.evaluate(
      () => (window as Window & { __q39TrackStops?: number }).__q39TrackStops ?? 0
    );
    const torchOffsAfter = await page.evaluate(
      () => (window as Window & { __q39TorchOffs?: number }).__q39TorchOffs ?? 0
    );
    expect(stopsAfter).toBeGreaterThan(stopsBefore);
    expect(torchOffsAfter).toBeGreaterThan(torchOffsBefore);

    await magModal.locator('[data-mag-zoom-preset="4"]').click();
    await expect(magModal.locator("#mag-zoom-badge")).toHaveText("4.0× • FROZEN");
    const vpBox = (await magModal.locator("#mag-viewport").boundingBox())!;
    await page.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(vpBox.x + vpBox.width / 2 + 28, vpBox.y + vpBox.height / 2 + 16);
    await page.mouse.up();
    const panTransform = await magModal
      .locator("#mag-freeze-canvas")
      .evaluate((el) => el.style.transform);
    expect(panTransform).toContain("scale(4)");
    expect(panTransform).toContain("translate(28px, 16px)");

    await expect(magModal.locator("#btn-mag-invert")).toHaveText("FILTER: OFF");
    await page.click("#btn-mag-invert");
    await expect(magModal.locator("#btn-mag-invert")).toHaveText("FILTER: HI-CON");
    await expect(magModal.locator("#mag-zoom-badge")).toHaveText("4.0× • FROZEN • HI-CON");
    await page.click("#btn-mag-invert");
    await expect(magModal.locator("#btn-mag-invert")).toHaveText("FILTER: INVERT");
    await expect(magModal.locator("#mag-zoom-badge")).toHaveText("4.0× • FROZEN • INVERT");
    await magModal.locator(".modal-close-x").click();

    // 6. RULER: portrait 360x800 (DARK) calibration + touch caliper -> landscape 844x390 (LIGHT) 1-row header & 2-col cal -> iPad 834x1194 (STEALTH) zero drift
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
      document.body.dataset.theme = "dark";
    });
    await page.click('.toolbox-tool-card[data-tool-id="ruler"]');
    const rulerModal = page.locator('[data-modal-id="modal_tool_ruler"]');
    await expect(rulerModal.locator("#ruler-ref-notice")).toContainText(
      "UNCALIBRATED — CALIBRATE WITH ID CARD"
    );
    await page.click("#btn-ruler-calibrate");
    await expect(rulerModal.locator("#ruler-canvas-shell")).toBeHidden();
    await expect(rulerModal.locator("#ruler-cal-panel")).toBeVisible();
    await page.click("#btn-ruler-cal-save");
    await expect(rulerModal.locator("#ruler-ref-notice")).toHaveText("REFERENCE ONLY • CALIBRATED");

    const rulerBox = (await rulerModal.locator("#ruler-canvas-shell").boundingBox())!;
    await page.mouse.click(rulerBox.x + 110, rulerBox.y + 40);
    await expect(rulerModal.locator("#btn-ruler-caliper-clear")).toBeVisible();
    await expect(rulerModal.locator("#ruler-caliper-bar")).toContainText("MM");
    await page.click("#btn-ruler-caliper-clear");
    await expect(rulerModal.locator("#btn-ruler-caliper-clear")).toBeHidden();
    await expectNoHorizontalOverflow(page, "360x800 DARK RULER");

    // Calibrate on 390x844 portrait, then rotate same device to 844x390 landscape (LIGHT) -> 0 drift alert + 1-row modal-head top bar + 2-col in-place cal
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(rulerModal.locator("#ruler-drift-banner")).toBeVisible();
    await page.click("#btn-ruler-calibrate");
    await page.click("#btn-ruler-cal-save");
    await expect(rulerModal.locator("#ruler-drift-banner")).toBeHidden();

    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      document.body.dataset.theme = "light";
    });
    await expect(rulerModal.locator("#ruler-drift-banner")).toBeHidden();
    await expect(rulerModal.locator("#ruler-ref-notice")).toHaveText("REFERENCE ONLY • CALIBRATED");
    await expect(rulerModal.locator("#btn-ruler-sub-32")).toHaveCount(0);
    await expectTouch44(
      rulerModal.locator(".modal-head #btn-ruler-calibrate"),
      "844x390 RULER CALIBRATE"
    );

    await page.click("#btn-ruler-calibrate");
    await expect(rulerModal.locator("#ruler-ref-notice")).toBeHidden();
    const calDecoupled = await rulerModal.evaluate((box) => {
      const stage = box.querySelector(".ruler-cal-stage")!.getBoundingClientRect();
      const ctrls = box.querySelector(".ruler-cal-controls")!.getBoundingClientRect();
      return stage.bottom <= ctrls.top + 4;
    });
    expect(calDecoupled).toBe(true);
    await expectNoHorizontalOverflow(page, "844x390 LIGHT RULER CALIBRATE");
    await page.click("#btn-ruler-cal-cancel");

    // Switch to iPad 834x1194 <-> 1194x834 in STEALTH theme -> calibrate once, 0 drift alert across rotation, >= 44x44px touch targets, 0 overflow
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "stealth";
      document.body.dataset.theme = "stealth";
    });
    await page.click("#btn-ruler-calibrate");
    await page.click("#btn-ruler-cal-save");
    await expect(rulerModal.locator("#ruler-drift-banner")).toBeHidden();
    await page.setViewportSize({ width: 1194, height: 834 });
    await expect(rulerModal.locator("#ruler-drift-banner")).toBeHidden();
    await page.setViewportSize({ width: 834, height: 1194 });
    await expect(rulerModal.locator("#ruler-drift-banner")).toBeHidden();
    await expectTouch44(
      rulerModal.locator(".modal-head #btn-ruler-calibrate"),
      "834x1194 STEALTH RULER CALIBRATE"
    );
    await expectNoHorizontalOverflow(page, "834x1194 STEALTH RULER");
    await rulerModal.locator(".modal-close-x").click();

    // Verify WORK SCREEN TIPS: HIDE hides #cc-empty-example-cue when CUSTOM has 0 equations
    await page.click("#rail-btn-profile");
    await page.click("#btn-work-tips-hide");
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");
    await page.click('.toolbox-tool-card[data-tool-id="calc"]');
    await page.click("#btn-calc-tab-custom");
    await expect(page.locator("#cc-empty-example-cue")).toBeHidden();
    await page.locator('[data-modal-id="modal_tool_calc"] .modal-close-x').click();
  });
});
