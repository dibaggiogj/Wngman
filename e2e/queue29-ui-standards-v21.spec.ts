import { expect, holdElementWithMouse, test } from "./helpers/q24-api-mocks";
import {
  ALL_VIEWPORTS,
  expectNoOverflow,
  expectTouch44,
  expectZeroTextTruncation,
  installQueue29Mocks
} from "./helpers/q29-mocks";

test.describe("DownLock HUD Build Queue #29 — UI/UX Standards v2.1, Global G-5 Flattening & Compact Mobile Portrait Polish", () => {
  test("verifies sticky modals, smart Compact ↑, WEATHER hairline grid, 100%-width Compact CREW COMMS, zero-truncation headers, 44px cowl reset, universal chevrons, 2-tier ink contrast & TOOL BOX mobile portrait fixes", async ({
    page
  }) => {
    test.setTimeout(90_000);
    const wxState = { unloaded: true };
    await installQueue29Mocks(page, wxState);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");

    // 1. PROFILE unlock, universal chevrons (^ expanded / v collapsed), visible inert dimmed padlocks & Smart Compact ↑
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    const permChevron = page.locator("#page-profile .profile-card-chevron-btn").first();
    await expect(permChevron).toHaveAttribute("aria-expanded", "true");
    await expect(permChevron.locator("svg path")).toHaveAttribute("d", "m6 15 6-6 6 6");
    await permChevron.click();
    await expect(permChevron).toHaveAttribute("aria-expanded", "false");
    await expect(permChevron.locator("svg path")).toHaveAttribute("d", "m6 9 6 6 6-6");
    await permChevron.click();
    await expect(permChevron.locator("svg path")).toHaveAttribute("d", "m6 15 6-6 6 6");

    const idLockBtn = page.locator("#page-profile .profile-card-lock-btn").first();
    const idCard = page.locator("#page-profile .profile-collapsible-card").first();
    const idBody = idCard.locator(".profile-card-body");
    await holdElementWithMouse(page, idLockBtn, 780);
    await expect(idBody).toBeVisible();
    await expect(idCard).toHaveClass(/is-padlocked/);
    expect(await idBody.evaluate((el) => (el as HTMLElement).inert === true)).toBe(true);
    const idBodyBox = (await idBody.boundingBox())!;
    await page.mouse.click(idBodyBox.x + idBodyBox.width / 2, idBodyBox.y + 24);
    await expect(page.locator("#downlock-toast")).toContainText("PRESS & HOLD TO UNLOCK");
    await holdElementWithMouse(page, idLockBtn, 780);
    await expect(idCard).not.toHaveClass(/is-padlocked/);

    await page.click("#btn-cert-add-card");
    const certModal = page.locator('.modal-box[aria-label="ADD CERTIFICATION CARD"]');
    await expect(certModal).toContainText("Labels and dates always back up in .zip");
    await expect(certModal.locator("#inp-cert-card-label")).toHaveAttribute(
      "placeholder",
      "E.G., B737 RUN / TAXI"
    );
    await certModal.locator(".modal-close-x").click();

    // Q29.1.C: Smart Compact Return-to-Top (↑) — hidden on down-scroll, shown on up-scroll, fades after 2.5s idle
    await expect(page.locator("#downlock-toast")).not.toHaveClass(/show/);
    const returnTopBtn = page.locator("#btn-return-to-top");
    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
      scroller.scrollTop = 460;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expect(returnTopBtn).toHaveClass(/hidden/);
    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 350;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expect(returnTopBtn).not.toHaveClass(/hidden/);
    await expectTouch44(returnTopBtn, "Smart Compact Return-to-Top ↑");
    await page.waitForTimeout(2650);
    await expect(returnTopBtn).toHaveClass(/hidden/);

    // Q29.2.B & Q35.2: FEEDBACK & SUPPORT unboxed G-5 stack, anonymous prose textarea & explicit action verbs
    await page.getByRole("button", { name: "FEEDBACK & SUPPORT" }).click();
    await expect(page.locator("#page-feedback .fb-form-stack")).not.toHaveClass(/card/);
    await page.click("#btn-fb-type-suggestion");
    await expect(page.locator("#btn-fb-type-suggestion")).toHaveClass(/active/);
    await expect(page.locator("#inp-feedback-description")).toHaveAttribute(
      "placeholder",
      "What would make this faster or easier on the ramp?"
    );
    await expect(page.locator("#btn-feedback-send")).toHaveText("SEND REPORT");
    await expect(page.locator("#btn-feedback-copy-diagnostics")).toHaveCount(0);

    // 2. Q29.2.A: WEATHER unloaded "--" GUST -> live UPDATED • HH:MM, borderless 1px-hairline 2x2+1 grid, forecast ribbon & unboxed LIVE NEXRAD
    await page.click("#rail-btn-weather");
    await expect(page.locator("#page-weather .wx-metric-gust .wx-metric-val")).toHaveText("--");
    wxState.unloaded = false;
    await page.click("#btn-wx-refresh");
    await expect(page.locator("#page-weather .wx-offline-badge")).toContainText("UPDATED • ");
    await expect(page.locator("#page-weather .wx-offline-badge")).not.toContainText(
      "LAST UPDATED -"
    );
    await expect(page.locator("#page-weather .wx-metric-gust .wx-metric-val")).toHaveText("NONE");

    const wxGeometry = await page.evaluate(() => {
      const temp = document.querySelector(".wx-metric-temp")!.getBoundingClientRect();
      const hum = document.querySelector(".wx-metric-hum")!.getBoundingClientRect();
      const wind = document.querySelector(".wx-metric-wind")!.getBoundingClientRect();
      const gust = document.querySelector(".wx-metric-gust")!.getBoundingClientRect();
      const altim = document.querySelector(".wx-metric-altim")!.getBoundingClientRect();
      const grid = document.querySelector(".wx-metrics-grid")!.getBoundingClientRect();
      const tempCs = window.getComputedStyle(document.querySelector(".wx-metric-temp")!);
      const stripCs = window.getComputedStyle(document.querySelector(".wx-hourly-strip")!);
      const pillCs = window.getComputedStyle(document.querySelector(".wx-hour-chip")!);
      const radarCs = window.getComputedStyle(document.querySelector(".wx-radar-section")!);
      return {
        row1Aligned: Math.abs(temp.top - hum.top) <= 2,
        row2Aligned: Math.abs(wind.top - gust.top) <= 2 && wind.top >= temp.bottom - 2,
        row3FullWidth: Math.abs(altim.width - grid.width) <= 2 && altim.top >= wind.bottom - 2,
        metricRadius: tempCs.borderRadius,
        stripTopBorder: stripCs.borderTopWidth,
        stripBottomBorder: stripCs.borderBottomWidth,
        pillRadius: pillCs.borderRadius,
        radarBorder: radarCs.borderTopWidth
      };
    });
    expect(wxGeometry).toEqual({
      row1Aligned: true,
      row2Aligned: true,
      row3FullWidth: true,
      metricRadius: "0px",
      stripTopBorder: "1px",
      stripBottomBorder: "1px",
      pillRadius: "0px",
      radarBorder: "0px"
    });
    await expect(page.locator("#page-weather .radar-time-label")).toHaveText("LIVE NEXRAD • LIVE");

    // 3. Q29.3.7, Q29.2.B & Q29.4: LIBRARY archive SVG, DOCUMENTS action row, LINK ACTIONS URL, sticky modals & TOOL BOX mobile portrait fixes
    await page.click("#rail-btn-library");
    expect(await page.locator("#btn-lib-zip-backup svg path").first().getAttribute("d")).toContain(
      "14 2H6"
    );
    const docsRowGap = await page
      .locator("#page-library .lib-docs-action-row")
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).columnGap));
    expect(docsRowGap).toBeGreaterThanOrEqual(8);

    await page.click("#btn-lib-open-links");
    await page.click("#btn-lib-subview-add");
    const linkModal = page.locator('[data-modal-id="modal_lib_link_editor"]');
    await expect(linkModal.locator("#inp-link-title")).toHaveAttribute(
      "placeholder",
      "E.G., FAA DRS PORTAL"
    );
    await expect(linkModal.locator("#inp-link-url")).toHaveAttribute(
      "placeholder",
      "E.G., https://drs.faa.gov"
    );
    await linkModal.locator("#inp-link-title").fill("FAA DRS");
    await linkModal.locator("#inp-link-url").fill("https://drs.faa.gov");
    await linkModal.locator("#btn-link-editor-save").click();
    await page.locator("#lib-links-list button").last().click();
    const linkActionsModal = page.locator('[data-modal-id="modal_lib_link_actions"]');
    await expect(linkActionsModal.locator("#link-sheet-url")).toHaveText("https://drs.faa.gov/");
    await linkActionsModal.locator(".modal-close-x").click();
    await page.click("#btn-lib-subview-back");

    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-new-task");
    const taskModal = page.locator('.modal-box[aria-label="NEW PERSONAL TASK"]');
    await expect(taskModal.locator('label[for="sel-task-loto-type"]')).toHaveText("LOTO TYPE");
    await expect(taskModal.locator('label[for="inp-task-loto-loc"]')).toHaveText(
      "PANEL / LOCATION"
    );
    await expect(taskModal.locator('label[for="inp-task-loto-desc"]')).toHaveText("DESCRIPTION");
    await taskModal.locator(".modal-close-x").click();

    await page.click("#btn-lib-tab-toolbox");
    await page.click("#btn-toolbox-config-toggle");
    for (const id of ["torque", "units", "mix-ratio"]) {
      const btn = page.locator(`[data-cfg-tool-id="${id}"] button[data-placement="bar"]`);
      await btn.click();
      await expect(btn).toHaveAttribute("aria-pressed", "true");
    }
    const mixOrderRow = page.locator('[data-bar-order-tool-id="mix-ratio"]');
    await expectZeroTextTruncation(mixOrderRow.locator(".toolbox-tool-name"), "#3 MIX RATIO");
    const badgeStackedLine2 = await mixOrderRow.evaluate((row) => {
      const titleRect = row.querySelector(".toolbox-order-title-line")!.getBoundingClientRect();
      const badgeRect = row.querySelector(".toolbox-mobile-badge")!.getBoundingClientRect();
      return badgeRect.top >= titleRect.bottom - 1;
    });
    expect(badgeStackedLine2, "COMPACT BAR stacked onto line 2").toBe(true);
    await page.click("#btn-toolbox-config-toggle");

    // Q29.1.B: Sticky-header modal scroll check on TORQUE at short landscape height (844x390)
    await page.setViewportSize({ width: 844, height: 390 });
    await page.click('.toolbox-tool-card[data-tool-id="torque"]');
    const shortTorqueModal = page.locator('[data-modal-id="modal_tool_torque"]');
    await expectTouch44(shortTorqueModal.locator(".modal-close-x"), "TORQUE sticky close ✕");
    await shortTorqueModal.locator(".tool-drawer-btn").click();
    const stickyOk = await shortTorqueModal.evaluate((overlay) => {
      const modalBox = overlay.querySelector(".modal-box") as HTMLElement;
      const body = overlay.querySelector(".modal-body") as HTMLElement;
      const head = overlay.querySelector(".modal-head") as HTMLElement;
      body.scrollTop = 180;
      const canScroll = body.scrollHeight > body.clientHeight + 2;
      return (
        (!canScroll || body.scrollTop > 0) &&
        Math.abs(head.getBoundingClientRect().top - modalBox.getBoundingClientRect().top) <= 2
      );
    });
    expect(stickyOk, "TORQUE header stays pinned while body scrolls").toBe(true);
    await shortTorqueModal.locator(".modal-close-x").click();
    await page.setViewportSize({ width: 360, height: 800 });

    // Q29.4 / Q35.1 / Q39.3: TOOL BOX mobile portrait checks (STOPWATCH + CALC | CUSTOM)
    await page.click('.toolbox-tool-card[data-tool-id="timer-stopwatch"]');
    const tswModal = page.locator('[data-modal-id="modal_tool_timer-stopwatch"]');
    await expect(tswModal.locator("#sw-clock-card")).toHaveClass(/is-idle/);
    await expect(tswModal.locator("#sw-splits-wrap")).toBeHidden();
    await expect(tswModal.locator("#btn-sw-reset")).toBeDisabled();
    await expect(tswModal.locator("#btn-sw-lap")).toBeDisabled();
    await tswModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="calc"]');
    const calcModal = page.locator('[data-modal-id="modal_tool_calc"]');
    await calcModal.getByRole("button", { name: "CUSTOM", exact: true }).click();
    await expectTouch44(calcModal.locator("#btn-cc-new"), "CALC CUSTOM + NEW");
    await expectTouch44(calcModal.locator("#btn-cc-scan-qr"), "CALC CUSTOM SCAN QR");
    const customActionsGeom = await calcModal.evaluate((box) => {
      const newRect = box.querySelector("#btn-cc-new")!.getBoundingClientRect();
      const scanRect = box.querySelector("#btn-cc-scan-qr")!.getBoundingClientRect();
      return {
        gap: scanRect.left - newRect.right,
        equalWidth: Math.abs(newRect.width - scanRect.width) <= 2
      };
    });
    expect(customActionsGeom.gap).toBeGreaterThanOrEqual(7.5);
    expect(customActionsGeom.equalWidth).toBe(true);
    await calcModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="torque"]');
    const torqueModal = page.locator('[data-modal-id="modal_tool_torque"]');
    const torqueChipOrder = await torqueModal.evaluate((box) => {
      const lenRect = box.querySelector("#btn-torque-unit-in")!.getBoundingClientRect();
      const angleRect = box.querySelector("#inp-tool-torque-angle")!.getBoundingClientRect();
      const chip0Rect = box
        .querySelector(".torque-angle-row .tool-chip-btn")!
        .getBoundingClientRect();
      return lenRect.bottom <= angleRect.top + 2 && angleRect.right <= chip0Rect.left + 2;
    });
    expect(torqueChipOrder).toBe(true);
    const chip90 = torqueModal.getByRole("button", { name: "SET ANGLE 90 DEGREES" });
    await chip90.click();
    await expect(chip90).toHaveClass(/active/);
    await torqueModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="mix-ratio"]');
    const mixModal = page.locator('[data-modal-id="modal_tool_mix-ratio"]');
    await expect(mixModal.locator("#btn-mix-mode-part-a")).toHaveText("GIVEN PART A → ADD B");
    await expect(mixModal.locator(".tool-chip-btn", { hasText: "100:10" })).toHaveClass(/active/);
    await mixModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="drill-frac"]');
    const drillModal = page.locator('[data-modal-id="modal_tool_drill-frac"]');
    await expect(drillModal.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await drillModal.getByRole("button", { name: "#30", exact: true }).click();
    await expect(drillModal.getByRole("button", { name: "#30", exact: true })).toHaveClass(
      /active/
    );
    await drillModal.getByRole("button", { name: "3/16", exact: true }).click();
    await expect(drillModal.getByRole("button", { name: "3/16", exact: true })).toHaveClass(
      /active/
    );
    await drillModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="leak-rate"]');
    const leakModal = page.locator('[data-modal-id="modal_tool_leak-rate"]');
    await expect(leakModal.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await leakModal.getByRole("button", { name: "5 MIN", exact: true }).click();
    await expect(leakModal.getByRole("button", { name: "5 MIN", exact: true })).toHaveClass(
      /active/
    );
    await leakModal.getByRole("button", { name: "15 MIN", exact: true }).click();
    await expect(leakModal.getByRole("button", { name: "15 MIN", exact: true })).toHaveClass(
      /active/
    );
    await leakModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="ruler"]');
    const rulerModal = page.locator('[data-modal-id="modal_tool_ruler"]');
    expect(
      await rulerModal
        .locator("#ruler-canvas")
        .evaluate((c: HTMLCanvasElement) => c.width > 200 && c.height > 100)
    ).toBe(true);
    await rulerModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="tap-clear"]');
    const tapModal = page.locator('[data-modal-id="modal_tool_tap-clear"]');
    const nowrapSpans = tapModal.locator(".tool-output-card .u-nowrap");
    await expect(nowrapSpans.filter({ hasText: "(6.53 MM)" }).first()).toBeVisible();
    await expect(nowrapSpans.filter({ hasText: "(6.76 MM)" }).first()).toBeVisible();
    expect(
      await nowrapSpans
        .filter({ hasText: "(6.53 MM)" })
        .first()
        .evaluate((el) => getComputedStyle(el).whiteSpace)
    ).toBe("nowrap");
    await tapModal.locator(".modal-close-x").click();

    await expect(
      page.locator(
        '#page-library .toolbox-tool-card[data-tool-id="spread-avg"] .toolbox-tool-purpose'
      )
    ).toContainText("average, min, max & total spread");
    await expect(
      page.locator(
        '#page-library .toolbox-tool-card[data-tool-id="leak-rate"] .toolbox-tool-purpose'
      )
    ).toContainText("ΔPSI");
    await expect(
      page.locator(
        '#page-library .toolbox-tool-card[data-tool-id="leak-rate"] .toolbox-tool-purpose'
      )
    ).not.toContainText("δ");
    await page.click('.toolbox-tool-card[data-tool-id="spread-avg"]');
    const spreadModal = page.locator('[data-modal-id="modal_tool_spread-avg"]');
    await expect(spreadModal.locator(".tool-purpose-banner")).toHaveCount(0);
    await expect(spreadModal.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await spreadModal.locator(".modal-close-x").click();

    // 4. Q29.2.B & Q29.3.6: CREW LOBBIES SHARE QR icon parity, 100%-width Compact CREW COMMS VOICE, dimmed standby toggles & POCKET LOCK separator
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2929-TEST");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-lobbies-share-crew-qr svg")).toHaveCount(1);
    await expect(page.locator("#btn-lobbies-switch-qr svg")).toHaveCount(1);

    await page.locator("#page-lobbies .lobby-card").first().click();
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");
    const commsCompactGeom = await page.evaluate(() => {
      const pageEl = document.getElementById("page-comms")!;
      const pageCs = window.getComputedStyle(pageEl);
      const innerW =
        pageEl.clientWidth - parseFloat(pageCs.paddingLeft) - parseFloat(pageCs.paddingRight);
      const voiceW = document.querySelector(".comms-voice-panel")!.getBoundingClientRect().width;
      const rosterW = document.querySelector(".comms-roster-card")!.getBoundingClientRect().width;
      const backRect = document.getElementById("btn-comms-back-leave")!.getBoundingClientRect();
      const liveRect = document.getElementById("comms-conn-pill")!.getBoundingClientRect();
      const pingsRect = document
        .getElementById("btn-comms-quick-pings-toggle")!
        .getBoundingClientRect();
      return {
        voiceFullWidth: voiceW >= innerW - 2,
        rosterFullWidth: rosterW >= innerW - 2,
        liveSlotClear: liveRect.left >= backRect.right - 1 && liveRect.right <= pingsRect.left + 1
      };
    });
    expect(commsCompactGeom).toEqual({
      voiceFullWidth: true,
      rosterFullWidth: true,
      liveSlotClear: true
    });
    await expect(page.locator("#btn-comms-hot-mic")).toBeDisabled();
    await expect(page.locator("#btn-comms-speaker")).toBeDisabled();
    await expect(page.locator("#btn-comms-pocket-lock")).toBeDisabled();

    await page.click("#btn-comms-join-voice");
    await expect(page.locator("#btn-comms-pocket-lock")).toBeEnabled();
    await page.click("#btn-comms-pocket-lock");
    await expect(page.locator("#downlock-pocket-lock")).toContainText("LISTENING — CHANNEL QUIET");
    const slideBox = (await page.locator("#downlock-pocket-lock button").last().boundingBox())!;
    await page.mouse.move(slideBox.x + 20, slideBox.y + slideBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(slideBox.x + slideBox.width - 8, slideBox.y + slideBox.height / 2, {
      steps: 8
    });
    await page.mouse.up();
    await expect(page.locator("#downlock-pocket-lock")).toBeHidden();
    await page.click("#btn-comms-back-leave");

    // 5. Q29.3.1, Q29.3.2, Q29.3.5, Q29.3.7: AIRCRAFT OVERVIEW, zero-truncation COWLS/LOTO headers, >=44px cowl [✕], 2-tier REMOVE FROM RAIL contrast & LOTO CONFIG polarity
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8918Q");
    await page.click("#btn-home-add-ac");

    await expect(page.locator("#page-overview .ac-top-flight-block")).not.toHaveClass(/card/);
    await expect(page.locator("#page-overview .notepad-input-row input")).toHaveAttribute(
      "placeholder",
      "AIRCRAFT NOTE..."
    );
    const actionableRemoveInk = await page.evaluate(() => {
      const rem = document.getElementById("btn-ac-remove-rail")!;
      return {
        ariaDisabled: rem.getAttribute("aria-disabled"),
        color: getComputedStyle(rem).color,
        primaryInk: getComputedStyle(document.body).color
      };
    });
    expect(actionableRemoveInk.ariaDisabled).toBeNull();
    expect(actionableRemoveInk.color).toBe(actionableRemoveInk.primaryInk);

    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await expectZeroTextTruncation(
      page.locator("#page-cowls .subpage-quiet-title"),
      "Compact COWLS / DOORS"
    );
    const cowlCfgBtn = page.locator("#page-cowls .subpage-cfg-btn");
    await expectTouch44(cowlCfgBtn, "Compact COWLS [ ⚙ ]");
    expect((await cowlCfgBtn.boundingBox())!.width).toBeLessThanOrEqual(48);

    const firstCowlWrap = page.locator("#page-cowls .cowl-card-wrap").first();
    await firstCowlWrap.locator(".cowl-card").click();
    await expectTouch44(firstCowlWrap.locator(".cowl-reset-x"), "Open cowl [ ✕ ] reset");
    const cowlNoCollision = await firstCowlWrap.evaluate((wrap) => {
      const xRect = wrap.querySelector(".cowl-reset-x")!.getBoundingClientRect();
      const titleRect = wrap.querySelector(".cowl-card-title")!.getBoundingClientRect();
      const subEl = wrap.querySelector(".cowl-card-sub");
      const overlaps = (a: DOMRect, b: DOMRect) =>
        !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      if (overlaps(xRect, titleRect)) return false;
      return subEl ? !overlaps(xRect, subEl.getBoundingClientRect()) : true;
    });
    expect(cowlNoCollision).toBe(true);
    await page.click("#page-cowls .btn-back-ov");

    await expect(page.locator("#btn-ac-closeout")).toHaveAttribute("aria-disabled", "true");
    const blockedCloseoutInk = await page
      .locator("#btn-ac-closeout")
      .evaluate((el) => getComputedStyle(el).color);
    expect(blockedCloseoutInk).not.toBe(actionableRemoveInk.color);

    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expectZeroTextTruncation(
      page.locator("#page-loto .subpage-quiet-title"),
      "Compact LOTO STATUS"
    );
    const lotoCfgBtn = page.locator("#page-loto .subpage-cfg-btn");
    await expectTouch44(lotoCfgBtn, "Compact LOTO [ ⚙ ]");
    await lotoCfgBtn.click();
    const lotoCfgModal = page.locator('.modal-box[aria-label="LOTO & COWLS CONFIG"]');
    await expect(lotoCfgModal.getByRole("button", { name: "+ ADD TYPE" })).toHaveClass(
      /btn-secondary/
    );
    await expect(
      lotoCfgModal.locator(".modal-head-archetype-c #btn-loto-cfg-reset-all")
    ).toHaveText("RESET");
    await expect(lotoCfgModal.getByRole("button", { name: "DONE", exact: true })).toHaveClass(
      /btn-secondary/
    );
    await lotoCfgModal.locator("button", { hasText: "SHARE QR" }).click();
    await expect(page.locator(".modal-title").last()).toHaveText("SHARE LOTO & DOOR CONFIG");
    await page.locator(".modal-close-x").last().click();
    await lotoCfgModal.locator(".modal-close-x").click();

    // 6. Multi-Viewport (Compact + Wide) x 3-Theme (DARK / LIGHT / STEALTH) Zero-Overflow & Grid Matrix
    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.click("#rail-btn-profile");
      await page.click(`#btn-theme-${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const vp of ALL_VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoOverflow(page, `PROFILE ${theme} ${vp.name}`);
        await page.click("#rail-btn-weather");
        await expectNoOverflow(page, `WEATHER ${theme} ${vp.name}`);
        if (!vp.compact) {
          const singleRow5 = await page.evaluate(() => {
            const temp = document.querySelector(".wx-metric-temp")!.getBoundingClientRect();
            const altim = document.querySelector(".wx-metric-altim")!.getBoundingClientRect();
            return Math.abs(temp.top - altim.top) <= 2;
          });
          expect(singleRow5, `WEATHER 1x5 Wide row ${theme} ${vp.name}`).toBe(true);
        }
        await page.click("#rail-ac-list button");
        await expectNoOverflow(page, `OVERVIEW ${theme} ${vp.name}`);
      }
    }
  });
});
