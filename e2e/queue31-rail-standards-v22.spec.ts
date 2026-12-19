import type { Locator, Page } from "@playwright/test";
import { expect, test, waitForServiceWorkerController } from "./helpers/q24-api-mocks";

const MATRIX_VIEWPORTS = [
  { name: "360x800", width: 360, height: 800, compact: true },
  { name: "390x844", width: 390, height: 844, compact: true },
  { name: "600x1194", width: 600, height: 1194, compact: true },
  { name: "834x1194", width: 834, height: 1194, compact: false }
] as const;

interface RailCoordinateSnapshot {
  readonly homeY: number;
  readonly dividerY: number;
  readonly lobbiesY: number;
  readonly libraryY: number;
  readonly weatherY: number;
  readonly profileY: number;
  readonly syncY: number;
  readonly lobbiesH: number;
  readonly syncH: number;
}

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} boundingBox`).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(44);
}

async function expectZeroOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: zero horizontal overflow`).toBe(false);
}

async function expectZeroTruncation(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const clipped = await loc.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(clipped, `${label}: zero text truncation`).toBe(false);
}

async function captureRailCoordinates(page: Page): Promise<RailCoordinateSnapshot> {
  return page.evaluate(() => {
    const rectY = (id: string): { y: number; h: number } => {
      const r = document.getElementById(id)!.getBoundingClientRect();
      return { y: Math.round(r.top * 100) / 100, h: Math.round(r.height * 100) / 100 };
    };
    return {
      homeY: rectY("rail-btn-home").y,
      dividerY: rectY("rail-ac-divider").y,
      lobbiesY: rectY("rail-btn-lobbies").y,
      libraryY: rectY("rail-btn-library").y,
      weatherY: rectY("rail-btn-weather").y,
      profileY: rectY("rail-btn-profile").y,
      syncY: rectY("btn-rail-sync").y,
      lobbiesH: rectY("rail-btn-lobbies").h,
      syncH: rectY("btn-rail-sync").h
    };
  });
}

function expectZeroRailCoordinateShift(
  actual: RailCoordinateSnapshot,
  baseline: RailCoordinateSnapshot,
  contextLabel: string
): void {
  expect(Math.abs(actual.homeY - baseline.homeY), `${contextLabel} HOME y`).toBe(0);
  expect(Math.abs(actual.dividerY - baseline.dividerY), `${contextLabel} A/C divider y`).toBe(0);
  expect(Math.abs(actual.lobbiesY - baseline.lobbiesY), `${contextLabel} LOBBIES y`).toBe(0);
  expect(Math.abs(actual.libraryY - baseline.libraryY), `${contextLabel} LIBRARY y`).toBe(0);
  expect(Math.abs(actual.weatherY - baseline.weatherY), `${contextLabel} WEATHER y`).toBe(0);
  expect(Math.abs(actual.profileY - baseline.profileY), `${contextLabel} PROFILE y`).toBe(0);
  expect(Math.abs(actual.syncY - baseline.syncY), `${contextLabel} SYNC y`).toBe(0);
  expect(actual.lobbiesH, `${contextLabel} LOBBIES height`).toBe(baseline.lobbiesH);
  expect(actual.syncH, `${contextLabel} SYNC height`).toBe(baseline.syncH);
}

test.describe("DownLock HUD Build Queue #31 — UI/UX Standards v2.2: Static 3-Zone Left Rail, Compact DownLock Header & Uniform Root [ ? ] Triggers", () => {
  test(
    "verifies Static 3-Zone Left Rail 0px bottom-nav shift (0->6 tails, ICONS|TEXT, Crew SYNC), compact DownLock header, Airplane Mode root [ ? ] modals, 0 sub-page [ ? ], and PROFILE Work Screen Tip across viewports & themes",
    { tag: "@smoke" },
    async ({ page, context }) => {
      await context.route("**/api/**", async (route) => {
        const url = route.request().url();
        const json = (body: unknown) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(body)
          });
        if (url.includes("/api/crew/unlock")) {
          return json({
            ok: true,
            crewToken:
              "dl_eyJyb2xlIjoiY3JldyIsInR5cCI6ImNyZXdfc2Vzc2lvbiIsImciOiJLUjlYMlA0TSIsInYiOjJ9.sig",
            inviteToken:
              "dl_eyJyb2xlIjoiY3JldyIsInR5cCI6ImNyZXdfaW52aXRlIiwiZyI6IktSOVgyUDRNIiwidjI6Mn0.sig",
            groupId: "KR9X2P4M",
            isGrace: false,
            graceExpiresAt: null
          });
        }
        if (url.includes("/api/room/ws-ticket")) {
          return json({
            ok: true,
            ticket: "KR9X2P4M.0123456789abcdef0123456789abcdef"
          });
        }
        if (url.includes("/api/weather")) {
          return json({
            station: "KDAL",
            station3: "DAL",
            lat: 32.8471,
            lon: -96.8518,
            tempC: 21,
            humidityPct: 45,
            windDirDeg: 170,
            windVariable: false,
            windSpeedKt: 11,
            windGustKt: null,
            altimeterInHg: 30.02,
            rawMetar: "KDAL 131853Z 17011KT 10SM CLR 21/08 A3002",
            alerts: [],
            hourly: [],
            fetchedAt: Date.now()
          });
        }
        return json({
          ok: true,
          statuses: {},
          stationLobbies: [],
          aircraft: [],
          serverNow: Date.now(),
          crewCount: 1
        });
      });

      await page.setViewportSize({ width: 834, height: 1194 });
      await page.goto("/");

      // 1. Pre-unlock PROFILE: verify 0 raster logo images, compact DownLock wordmark, reserved SYNC slot, permanent — A/C — divider, and 0 dashed empty box
      await expect(page.locator("#page-profile")).toBeVisible();
      await expect(page.locator('img[src*="logo-"], .brand-logo-img')).toHaveCount(0);
      await expect(page.locator("#app-brand-wordmark")).toHaveText("DOWNLOCK");
      await expect(page.locator("#btn-rail-sync")).toBeHidden();

      const preUnlockRailState = await page.evaluate(() => {
        const topIds = Array.from(document.querySelectorAll("#rail-zone-top > [id]")).map(
          (el) => el.id
        );
        const bottomIds = Array.from(document.querySelectorAll("#rail-zone-bottom > button")).map(
          (el) => el.id
        );
        const divider = document.getElementById("rail-ac-divider")!;
        const acList = document.getElementById("rail-ac-list")!;
        const syncBtn = document.getElementById("btn-rail-sync")!;
        const dividerCs = getComputedStyle(divider);
        const beforeCs = getComputedStyle(divider, "::before");
        const afterCs = getComputedStyle(divider, "::after");
        const acListCs = getComputedStyle(acList);
        return {
          topIds,
          bottomIds,
          dividerText: divider.textContent?.trim(),
          dividerVisible:
            dividerCs.display !== "none" && divider.getBoundingClientRect().height > 0,
          beforeHairlinePx: parseFloat(beforeCs.height),
          afterHairlinePx: parseFloat(afterCs.height),
          acListBorderStyle: acListCs.borderStyle,
          acListChildCount: acList.children.length,
          syncVisibility: getComputedStyle(syncBtn).visibility,
          syncAriaHidden: syncBtn.getAttribute("aria-hidden")
        };
      });
      expect(preUnlockRailState).toEqual({
        topIds: ["rail-clock", "rail-station-badge", "rail-btn-home"],
        bottomIds: [
          "rail-btn-lobbies",
          "rail-btn-library",
          "rail-btn-weather",
          "rail-btn-profile",
          "btn-rail-sync"
        ],
        dividerText: "A/C",
        dividerVisible: true,
        beforeHairlinePx: 1,
        afterHairlinePx: 1,
        acListBorderStyle: "none",
        acListChildCount: 0,
        syncVisibility: "hidden",
        syncAriaHidden: "true"
      });
      expect(preUnlockRailState.acListBorderStyle).not.toContain("dashed");

      const baseWideCoords = await captureRailCoordinates(page);
      expect(baseWideCoords.lobbiesY).toBeLessThan(baseWideCoords.libraryY);
      expect(baseWideCoords.libraryY).toBeLessThan(baseWideCoords.weatherY);
      expect(baseWideCoords.weatherY).toBeLessThan(baseWideCoords.profileY);
      expect(baseWideCoords.profileY).toBeLessThan(baseWideCoords.syncY);

      // 2. PROFILE Day-1 WORK SCREEN TIPS pointer placement (inline Wide > 700px vs below header row Compact <= 700px) & SHOW|HIDE decoupling
      const tipLoc = page.locator("#profile-app-guide-tip");
      const brandGuideLoc = page.locator("#btn-brand-guide");
      await expect(tipLoc).toBeVisible();
      await expect(tipLoc).toHaveText(
        "Tap ? on any main screen for quick help or the full App Guide."
      );
      await expectTouch44(brandGuideLoc, "PROFILE [ ? ]");

      const wideTipGeo = await page.evaluate(() => {
        const tip = document.getElementById("profile-app-guide-tip")!;
        const btn = document.getElementById("btn-brand-guide")!;
        const tipCs = getComputedStyle(tip);
        const tipR = tip.getBoundingClientRect();
        const btnR = btn.getBoundingClientRect();
        return {
          borderTop: tipCs.borderTopWidth,
          textTransform: tipCs.textTransform,
          inlineLeftOfButton: tipR.right <= btnR.left + 1,
          sameVerticalBand:
            Math.abs((tipR.top + tipR.bottom) / 2 - (btnR.top + btnR.bottom) / 2) <= 14
        };
      });
      expect(wideTipGeo).toEqual({
        borderTop: "0px",
        textTransform: "none",
        inlineLeftOfButton: true,
        sameVerticalBand: true
      });

      await page.setViewportSize({ width: 360, height: 800 });
      const compactTipBelow = await page.evaluate(() => {
        const wordmark = document.getElementById("app-brand-wordmark")!.getBoundingClientRect();
        const btn = document.getElementById("btn-brand-guide")!.getBoundingClientRect();
        const tip = document.getElementById("profile-app-guide-tip")!.getBoundingClientRect();
        return {
          headerRowAligned:
            Math.abs((wordmark.top + wordmark.bottom) / 2 - (btn.top + btn.bottom) / 2) <= 3,
          tipBelowHeaderRow: tip.top >= Math.max(wordmark.bottom, btn.bottom) - 1
        };
      });
      expect(compactTipBelow).toEqual({
        headerRowAligned: true,
        tipBelowHeaderRow: true
      });
      await expectZeroOverflow(page, "PROFILE pre-unlock @ 360x800");

      // Toggle WORK SCREEN TIPS: HIDE -> hides pointer, NEVER hides [ ? ]
      await page.setViewportSize({ width: 834, height: 1194 });
      await page.click("#btn-work-tips-hide");
      await expect(tipLoc).toBeHidden();
      await expect(brandGuideLoc).toBeVisible();
      await page.click("#btn-work-tips-show");
      await expect(tipLoc).toBeVisible();

      // 3. Unlock 4-item PROFILE + Crew SYNC -> verify 0.0px coordinate delta on bottom rail
      await page.fill("#prof-last-name", "smith");
      await page.fill("#prof-first-initial", "j");
      await page.fill("#prof-station", "dal");
      await page.getByRole("button", { name: "737-800", exact: true }).click();

      expectZeroRailCoordinateShift(
        await captureRailCoordinates(page),
        baseWideCoords,
        "Post-Profile-Unlock @ 834x1194"
      );

      await page.click("#rail-btn-lobbies");
      await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
      await page.click("#btn-lobbies-unlock-code");
      await expect(page.locator("#btn-rail-sync")).toBeVisible();

      expectZeroRailCoordinateShift(
        await captureRailCoordinates(page),
        baseWideCoords,
        "Post-Crew-Unlock @ 834x1194"
      );

      // 4. HOME compact DownLock header alignment (360x800..834x1194) with unread WHAT'S NEW dot active
      await page.click("#rail-btn-home");
      await expect(page.locator("#whats-new-dot")).toBeVisible();
      await expect(page.locator("#page-home .ac-plane-divider-img")).toBeVisible();
      await page.click("#tab-shift-board-photo");

      for (const vp of MATRIX_VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectTouch44(page.locator("#btn-whats-new"), `WHAT'S NEW @ ${vp.name}`);
        await expectTouch44(brandGuideLoc, `HOME [ ? ] @ ${vp.name}`);
        const homeHeaderGeo = await page.evaluate(() => {
          const wm = document.getElementById("app-brand-wordmark")!.getBoundingClientRect();
          const wn = document.getElementById("btn-whats-new")!.getBoundingClientRect();
          const q = document.getElementById("btn-brand-guide")!.getBoundingClientRect();
          const cam = document.getElementById("btn-shift-board-cam")!.getBoundingClientRect();
          return {
            singleRow:
              Math.abs((wm.top + wm.bottom) / 2 - (q.top + q.bottom) / 2) <= 3 &&
              Math.abs((wn.top + wn.bottom) / 2 - (q.top + q.bottom) / 2) <= 3,
            leftRightOrder: wm.right <= wn.left - 4 && wn.right < q.left,
            gapPx: Math.round((q.left - wn.right) * 10) / 10,
            camRightDeltaPx: Math.abs(q.right - cam.right)
          };
        });
        expect(homeHeaderGeo.singleRow, `HOME single-row header @ ${vp.name}`).toBe(true);
        expect(homeHeaderGeo.leftRightOrder, `HOME left/right order @ ${vp.name}`).toBe(true);
        expect(Math.abs(homeHeaderGeo.gapPx - 8), `HOME 8px gap @ ${vp.name}`).toBeLessThanOrEqual(
          1
        );
        expect(
          homeHeaderGeo.camRightDeltaPx,
          `HOME [ ? ] aligned with SHIFT BOARD Camera @ ${vp.name}`
        ).toBeLessThanOrEqual(1.5);
        await expectZeroOverflow(page, `HOME header @ ${vp.name}`);
      }

      // 5. Add 0 -> 6 aircraft tails & toggle ICONS | TEXT across 360x800, 390x844, 600x1194, 834x1194 -> exact 0.0px bottom-nav shift
      const baselineByVp = new Map<string, RailCoordinateSnapshot>();
      for (const vp of MATRIX_VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        baselineByVp.set(vp.name, await captureRailCoordinates(page));
      }

      await page.setViewportSize({ width: 834, height: 1194 });
      const tails = ["N8711A", "N8712B", "N8713C", "N8714D", "N8715E", "N8716F"];
      for (const tail of tails) {
        await page.click("#rail-btn-home");
        await page.fill("#home-tail-input", tail);
        await page.click("#btn-home-add-ac");
      }
      await expect(page.locator("#rail-ac-list .rail-ac-btn")).toHaveCount(6);
      await expect(page.locator("#page-overview .ac-plane-divider-img")).toBeVisible();

      for (const railModeBtn of ["#btn-rail-mode-icons", "#btn-rail-mode-text"] as const) {
        await page.click("#rail-btn-profile");
        await page.click(railModeBtn);
        for (const vp of MATRIX_VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          expectZeroRailCoordinateShift(
            await captureRailCoordinates(page),
            baselineByVp.get(vp.name)!,
            `6 tails + ${railModeBtn} @ ${vp.name}`
          );
        }
      }

      // Verify Zone 2 independent scroll when middle pocket exceeds available vertical space (e.g. 834x560) + 844x390 landscape usability
      await page.setViewportSize({ width: 834, height: 560 });
      const beforeMiddleScroll = await captureRailCoordinates(page);
      const middleScrollResult = await page.evaluate(() => {
        const mid = document.getElementById("rail-zone-middle")!;
        const firstBefore = mid.querySelector(".rail-ac-btn")!.getBoundingClientRect().top;
        mid.scrollTop = 120;
        const firstAfter = mid.querySelector(".rail-ac-btn")!.getBoundingClientRect().top;
        return {
          overflowY: getComputedStyle(mid).overflowY,
          canScroll: mid.scrollHeight > mid.clientHeight,
          tailMovedUp: firstAfter < firstBefore - 10
        };
      });
      expect(middleScrollResult).toEqual({
        overflowY: "auto",
        canScroll: true,
        tailMovedUp: true
      });
      expectZeroRailCoordinateShift(
        await captureRailCoordinates(page),
        beforeMiddleScroll,
        "Zone 2 scroll invariance @ 834x560"
      );

      await page.setViewportSize({ width: 844, height: 390 });
      await expectTouch44(
        page.locator("#btn-rail-ac-dropdown"),
        "Landscape A/C dropdown @ 844x390"
      );
      await page.click("#btn-rail-ac-dropdown");
      const lastTailBtn = page.locator("#rail-ac-list .rail-ac-btn").nth(5);
      await lastTailBtn.scrollIntoViewIfNeeded();
      await expectTouch44(lastTailBtn, "6th tail reachable @ 844x390");
      await page.click("#btn-rail-ac-dropdown");

      // 6. Engage Airplane Mode -> verify uniform 44x44px 2px-stroke [ ? ] triggers, zero 360px truncation, Class 2A dismissal, & 0 sub-page [ ? ]
      await page.setViewportSize({ width: 360, height: 800 });
      await waitForServiceWorkerController(page);
      await context.setOffline(true);

      const verifyRootGuideTrigger = async (opts: {
        readonly btnSelector: string;
        readonly expectedModalTitle: string;
        readonly dismissMode: "close_btn" | "x_btn" | "backdrop" | "escape";
        readonly titleLoc?: Locator;
      }): Promise<void> => {
        const btn = page.locator(opts.btnSelector);
        await expectTouch44(btn, opts.expectedModalTitle);
        const svgStroke = await btn.locator("svg").evaluate((svg) => ({
          viewBox: svg.getAttribute("viewBox"),
          strokeWidth: svg.getAttribute("stroke-width")
        }));
        expect(svgStroke).toEqual({ viewBox: "0 0 24 24", strokeWidth: "2" });

        if (opts.titleLoc) {
          await expectZeroTruncation(opts.titleLoc, `${opts.expectedModalTitle} header @ 360px`);
        }

        await btn.click();
        const modalTitle = page.locator(".modal-box .modal-title");
        await expect(modalTitle).toHaveText(opts.expectedModalTitle);
        await expectTouch44(page.locator(".modal-box .modal-close-x"), "Modal [ ✕ ]");
        const closeBtn = page.locator(".modal-box .modal-actions button", {
          hasText: "CLOSE"
        });
        await expectTouch44(closeBtn, "Passive [ CLOSE ]");
        await expect(closeBtn).toHaveClass(/btn-secondary/);

        if (opts.dismissMode === "close_btn") {
          await closeBtn.click();
        } else if (opts.dismissMode === "x_btn") {
          await page.click(".modal-box .modal-close-x");
        } else if (opts.dismissMode === "backdrop") {
          await page.mouse.click(4, 4);
        } else {
          await page.keyboard.press("Escape");
        }
        await expect(page.locator(".modal-overlay")).toHaveCount(0);
      };

      // Root 1: HOME
      await page.click("#rail-btn-home");
      await expect(page.locator(".app-brand-bar")).toBeVisible();
      await verifyRootGuideTrigger({
        btnSelector: "#btn-brand-guide",
        expectedModalTitle: "HOME GUIDE",
        dismissMode: "close_btn",
        titleLoc: page.locator("#app-brand-wordmark")
      });

      // Root 2: AIRCRAFT OVERVIEW (+ sub-pages COWLS / DOORS, LOTO STATUS, TASKS, QUICK REF have 0 visible .btn-help-q)
      await page.locator("#rail-ac-list .rail-ac-btn").first().click();
      await expect(page.locator(".app-brand-bar")).toBeHidden();
      await expectZeroTruncation(
        page.locator("#page-overview .ac-identity-tail"),
        "OVERVIEW tail @ 360px"
      );
      await expectZeroTruncation(page.locator("#btn-ac-identity-fleet"), "OVERVIEW fleet @ 360px");
      await verifyRootGuideTrigger({
        btnSelector: "#btn-overview-guide",
        expectedModalTitle: "AIRCRAFT OVERVIEW GUIDE",
        dismissMode: "x_btn"
      });

      for (const sub of [
        { actionText: "COWLS / DOORS", pageSel: "#page-cowls" },
        { actionText: "LOTO", pageSel: "#page-loto" },
        { actionText: "TASKS", pageSel: "#page-routines" },
        { actionText: "QUICK REF", pageSel: "#page-quickref" }
      ]) {
        await page.locator("#page-overview .ac-action-btn", { hasText: sub.actionText }).click();
        await expect(page.locator(sub.pageSel)).toBeVisible();
        await expect(page.locator(".btn-help-q:visible")).toHaveCount(0);
        await page.click(`${sub.pageSel} .btn-back-ov`);
      }

      // Sub-page CREW COMMS active room (#page-comms) has 0 visible .btn-help-q
      await page.click("#page-overview .btn-comms-ac");
      await expect(page.locator("#page-comms")).toBeVisible();
      await expect(page.locator(".btn-help-q:visible")).toHaveCount(0);
      await page.click("#btn-comms-back-leave");

      // Root 3: CREW LOBBIES
      await page.click("#rail-btn-lobbies");
      await verifyRootGuideTrigger({
        btnSelector: "#btn-lobbies-guide",
        expectedModalTitle: "CREW COMMS GUIDE",
        dismissMode: "backdrop",
        titleLoc: page.locator("#page-lobbies .lobbies-page-header > h1")
      });

      // Root 4: WEATHER
      await page.click("#rail-btn-weather");
      await verifyRootGuideTrigger({
        btnSelector: "#btn-wx-guide",
        expectedModalTitle: "WEATHER GUIDE",
        dismissMode: "escape",
        titleLoc: page.locator("#page-weather .wx-header-left > h1")
      });

      // Root 5: LIBRARY (retains LIBRARY GUIDE until #32; PHONE, LINKS, TOOL BOX CONFIG, and Class 2B editor modals have 0 visible [ ? ])
      await page.click("#rail-btn-library");
      await verifyRootGuideTrigger({
        btnSelector: "#btn-lib-guide",
        expectedModalTitle: "LIBRARY GUIDE",
        dismissMode: "close_btn",
        titleLoc: page.locator("#page-library .lib-top-header > h1")
      });

      await page.click("#btn-lib-add-doc");
      await expect(page.locator(".modal-box .btn-help-q")).toHaveCount(0);
      await page.click(".modal-box button:has-text('CANCEL')");

      await page.click("#btn-lib-open-phone");
      await expect(page.locator(".btn-help-q:visible")).toHaveCount(0);
      await page.click("#lib-subview-host .lib-subview-back-btn");

      await page.click("#btn-lib-open-links");
      await expect(page.locator(".btn-help-q:visible")).toHaveCount(0);
      await page.click("#lib-subview-host .lib-subview-back-btn");

      await page.click("#btn-lib-tab-toolbox");
      await page.locator("#page-library button", { hasText: "CONFIG" }).click();
      await expect(page.locator(".btn-help-q:visible")).toHaveCount(0);
      await page.locator("#page-library button", { hasText: "DONE" }).click();

      // Root 6: PROFILE (+ sub-page FEEDBACK & SUPPORT has 0 visible [ ? ])
      await page.click("#rail-btn-profile");
      await verifyRootGuideTrigger({
        btnSelector: "#btn-brand-guide",
        expectedModalTitle: "PROFILE GUIDE",
        dismissMode: "escape",
        titleLoc: page.locator("#app-brand-wordmark")
      });

      await page.locator("#page-profile button", { hasText: "FEEDBACK & SUPPORT" }).click();
      await expect(page.locator("#page-feedback")).toBeVisible();
      await expect(page.locator(".btn-help-q:visible")).toHaveCount(0);
      await page.click("#btn-feedback-back-profile");

      // 7. Multi-Viewport (360x800, 390x844, 600x1194, 834x1194) x 3-Theme (DARK | LIGHT | STEALTH) Zero-Overflow Matrix
      for (const theme of ["dark", "light", "stealth"] as const) {
        await page.click("#rail-btn-profile");
        await page.click(`#btn-theme-${theme}`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        for (const vp of MATRIX_VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await expectZeroOverflow(page, `PROFILE ${theme} @ ${vp.name}`);
          await page.click("#rail-btn-home");
          await expectZeroOverflow(page, `HOME ${theme} @ ${vp.name}`);
          await page.click("#rail-btn-weather");
          await expectZeroOverflow(page, `WEATHER ${theme} @ ${vp.name}`);
          await page.click("#rail-btn-lobbies");
          await expectZeroOverflow(page, `LOBBIES ${theme} @ ${vp.name}`);
          await page.click("#rail-btn-library");
          await expectZeroOverflow(page, `LIBRARY ${theme} @ ${vp.name}`);
          await page.locator("#rail-ac-list .rail-ac-btn").first().click();
          await expectZeroOverflow(page, `OVERVIEW ${theme} @ ${vp.name}`);
          await page.click("#rail-btn-profile");
        }
      }
    }
  );

  test("verifies DownLock Studio (/#studio) isolated [ ? ] trigger & guide preview modal (0 raster logos, DARK|LIGHT only, 0 post-load network calls, 0 IDB/WebStorage writes)", async ({
    page
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-compact-notice")).toBeVisible();

    const postLoadRequests: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        postLoadRequests.push(url);
      }
    });

    // Compact Notice @ 360x800: 0 raster logos, zero title truncation, >=44x44 [ ? ]
    await expect(page.locator('#studio-root img[src*="logo-"]')).toHaveCount(0);
    await expectZeroTruncation(
      page.locator("#studio-root .studio-brand-title"),
      "STUDIO title @ 360x800"
    );
    await expectTouch44(page.locator("#btn-studio-guide"), "STUDIO Compact [ ? ]");
    await expectZeroOverflow(page, "STUDIO Compact Notice @ 360x800");

    // Switch to desktop viewport -> Landing Screen & 7-Tab Workbench [ ? ] + DARK|LIGHT only
    await page.setViewportSize({ width: 1200, height: 860 });
    await expect(page.locator("#studio-landing-screen")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-red")).toHaveCount(0);
    await expectTouch44(page.locator("#btn-studio-guide"), "STUDIO Landing [ ? ]");

    await page.click("#btn-studio-guide");
    await expect(page.locator(".modal-box .modal-title")).toHaveText("DOWNLOCK STUDIO GUIDE");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.click("#btn-studio-guide-close");
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    await page.click("#btn-studio-theme-light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-workspace-header")).toBeVisible();
    await expectTouch44(page.locator("#btn-studio-guide"), "STUDIO Workbench [ ? ]");

    await page.click("#btn-studio-guide");
    await expect(page.locator(".modal-box .modal-title")).toHaveText("DOWNLOCK STUDIO GUIDE");
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    const zeroTrace = await page.evaluate(async () => {
      const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
      return {
        idbCount: dbs.length,
        localKeys: Object.keys(localStorage).length,
        sessionKeys: Object.keys(sessionStorage).length
      };
    });
    expect(zeroTrace).toEqual({ idbCount: 0, localKeys: 0, sessionKeys: 0 });
    expect(postLoadRequests).toEqual([]);
  });
});
