import { type Locator, type Page } from "@playwright/test";
import { expect, test, waitForServiceWorkerController } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "mobile-portrait", width: 390, height: 844 },
  { name: "mobile-landscape", width: 844, height: 390 },
  { name: "ipad", width: 834, height: 1194 }
] as const;

async function expectTouchTarget44(loc: Locator): Promise<void> {
  await expect(loc).toBeVisible();
  const box = await loc.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
}

async function expectZeroHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow).toBe(false);
}

test.describe("DownLock HUD Build Queue #6 — UI Polish, Unified Lookup, Weather & Contextual Sync", () => {
  test("verifies Q6.4, Q6.6–Q6.12 across 390x844, 844x390, and 834x1194 in dark & light themes (Airplane Mode safe)", async ({
    page,
    context
  }) => {
    const externalRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("request", (req) => {
      const url = req.url();
      if (
        !url.startsWith("http://127.0.0.1:4173") &&
        !url.startsWith("blob:") &&
        !url.startsWith("data:")
      ) {
        externalRequests.push(url);
      }
    });

    await page.goto("/");

    // Q6.3: Left Rail SYNC is hidden when Crew-locked; locked banner shows 2-line Compact vs 1-line Wide
    await expect(page.locator("#btn-rail-sync")).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(".profile-gate-banner")).toBeVisible();
    const p1BoxC = await page.locator(".profile-gate-line1 .td-head-p").boundingBox();
    const p2BoxC = await page.locator(".profile-gate-line1 .td-head-s").boundingBox();
    expect(p2BoxC!.y).toBeGreaterThan(p1BoxC!.y + 8);

    await page.setViewportSize({ width: 834, height: 1194 });
    const p1BoxW = await page.locator(".profile-gate-line1 .td-head-p").boundingBox();
    const p2BoxW = await page.locator(".profile-gate-line1 .td-head-s").boundingBox();
    expect(Math.abs(p1BoxW!.y - p2BoxW!.y)).toBeLessThanOrEqual(3);

    // Unlock 4-item Profile gate
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.getByRole("button", { name: "737-MAX 8", exact: true }).click();
    await expect(page.locator("#btn-rail-sync")).toBeHidden();

    // Q6.9 & M-30: OTHER COMMERCIAL is a direct >=44x44 toggle button with clear OFF/SELECTED state pill (zero ▾, zero (1) badge)
    const otherCommBtn = page.locator("#btn-oem-other-commercial");
    await expect(otherCommBtn).toBeVisible();
    await expect(otherCommBtn).toContainText("OTHER COMMERCIAL");
    await expect(otherCommBtn.locator(".pill")).toHaveText("OFF");
    await expectTouchTarget44(otherCommBtn);
    await otherCommBtn.click();
    await expect(otherCommBtn).toHaveClass(/active/);
    await expect(otherCommBtn.locator(".pill")).toHaveText("SELECTED");
    await otherCommBtn.click();
    await expect(otherCommBtn).not.toHaveClass(/active/);

    // Q6.7: CARRIER FILTER -> ALL CARRIERS on dedicated top row at 390x844 (100% UI scale)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click("#btn-carrier-filter-dropdown");
    const allCarriersBtn = page.locator("#btn-carrier-all");
    const abxBtn = page.getByRole("button", { name: "ABX AIR (ABX)", exact: true });
    await expectTouchTarget44(allCarriersBtn);
    const allBox = await allCarriersBtn.boundingBox();
    const abxBox = await abxBtn.boundingBox();
    expect(abxBox!.y).toBeGreaterThanOrEqual(allBox!.y + allBox!.height - 1);
    await page.getByRole("button", { name: "SOUTHWEST AIRLINES (WN)", exact: true }).click();

    // P-2 (Q24B.5): Unlock banner hides visually once all 4 Profile gate items are complete
    await expect(page.locator(".profile-gate-banner")).toBeHidden();
    await page.setViewportSize({ width: 834, height: 1194 });

    // Q6.8: INSTALL FULL SCREEN APP visible in browser tab, hidden when standalone=true
    await expect(page.locator("#btn-prof-install-app")).toBeVisible();

    // Q6.10: RUN / TAXI inline status & mobile-portrait visual flag (zero bottom bar)
    await expect(page.locator(".run-taxi-badge")).toHaveCount(0);
    const soonIso = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await page.evaluate((iso) => {
      const inp = document.querySelector<HTMLInputElement>(".run-taxi-input-row input")!;
      inp.type = "date";
      inp.value = iso;
      inp.dispatchEvent(new Event("change", { bubbles: true }));
    }, soonIso);

    const rtStatus = page.locator("#run-taxi-inline-status");
    await expect(rtStatus).toBeVisible();
    await expect(rtStatus).toHaveAttribute("aria-label", "RUN / TAXI STATUS: EXPIRING");
    await expect(rtStatus.locator(".run-taxi-status-text")).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(rtStatus.locator(".run-taxi-status-text")).toBeHidden();
    await expect(rtStatus.locator("svg")).toBeVisible();
    await expectZeroHorizontalOverflow(page);

    // Wait for SW precache & switch to Airplane Mode
    await waitForServiceWorkerController(page);
    await context.setOffline(true);

    // Q6.4, Q6.12 & Q9.3(7): Unified HOME lookup (871, N871, 8712, N8712), "+" icon button & zero inline "✕" clear
    await page.click("#rail-btn-home");
    await expect(page.locator("#page-home .tail-launcher-card h2")).toHaveText("ADD AIRCRAFT");
    const homeAddBtn = page.locator("#btn-home-add-ac");
    const homeClearBtn = page.locator("#page-home .nose-launcher-row .input-clear-x");
    await expectTouchTarget44(homeAddBtn);
    await expect(homeClearBtn).toHaveCount(0);

    for (const q of ["871", "N871", "8712", "N8712"]) {
      await page.fill("#home-tail-input", q);
      await expect(homeClearBtn).toHaveCount(0);
      await expect(page.locator(".tail-match-btn", { hasText: "N8712L" })).toBeVisible();
    }
    await page.fill("#home-tail-input", "");
    await expect(page.locator("#home-tail-input")).toHaveValue("");

    // Launch foreign tail directly via "+" icon button
    await page.fill("#home-tail-input", "C-FGDT");
    await homeAddBtn.click();
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("C-FGDT");
    await expect(page.locator("#page-overview .btn-undo-ac")).toHaveCount(0);

    // Trigger transient toast and verify bottom-center positioning right of Left Rail (never covering top controls)
    await page.click("#page-overview .btn-icon-refresh");
    const toastEl = page.locator("#downlock-toast");
    await expect(toastEl).toHaveClass(/show/);
    const toastBox = await toastEl.boundingBox();
    const railBox = await page.locator(".left-rail").boundingBox();
    expect(toastBox).not.toBeNull();
    expect(railBox).not.toBeNull();
    expect(toastBox!.y).toBeGreaterThan(700);
    const railRight = railBox!.x + railBox!.width;
    expect(toastBox!.x).toBeGreaterThanOrEqual(railRight);
    const expectedCenter = railRight + (390 - railRight) / 2;
    expect(Math.abs(toastBox!.x + toastBox!.width / 2 - expectedCenter)).toBeLessThanOrEqual(4);

    // Q6.11: Headerless COWLS / DOORS, LOTO STATUS, TASKS, QUICK REF (zero <h1>, no LIBRARY duplicate)
    for (const sub of [
      { btnText: "COWLS / DOORS", pageSel: "#page-cowls", hasConfig: true },
      { btnText: "LOTO", pageSel: "#page-loto", hasConfig: true },
      { btnText: "TASKS", pageSel: "#page-routines", hasConfig: false },
      { btnText: "QUICK REF", pageSel: "#page-quickref", hasConfig: false }
    ]) {
      await page.locator("#page-overview .ac-action-btn", { hasText: sub.btnText }).click();
      const subPage = page.locator(sub.pageSel);
      await expect(subPage).toBeVisible();
      await expect(subPage.locator("h1")).toHaveCount(0);
      await expect(subPage.locator("button", { hasText: /^LIBRARY$/ })).toHaveCount(0);

      const backOv = subPage.locator(".btn-back-ov");
      await expect(backOv).toContainText("C-FGDT");
      await expectTouchTarget44(backOv);
      const pos = await subPage
        .locator(".subpage-top-bar")
        .evaluate((el) => getComputedStyle(el).position);
      expect(pos).not.toBe("sticky");
      expect(pos).not.toBe("fixed");

      if (sub.hasConfig) {
        await expect(subPage.locator("button", { hasText: "CONFIG" })).toBeVisible();
      }
      await backOv.click();
      await expect(page.locator("#page-overview")).toBeVisible();
    }

    // Q24B.4: LIBRARY header .ZIP icon opens LIBRARY .ZIP BACKUP sheet & uses >=44x44 QR-finder and "+" icon buttons
    await page.click("#rail-btn-library");
    await expectTouchTarget44(page.locator("#btn-lib-zip-backup"));
    await page.click("#btn-lib-zip-backup");
    await expect(page.locator("#btn-lib-export-zip")).toBeVisible();
    await expect(page.locator("#btn-lib-import-zip")).toBeVisible();
    await page.click(".modal-close-x");
    await expectTouchTarget44(page.locator("#btn-lib-scan-qr"));
    await expectTouchTarget44(page.locator("#btn-lib-add-doc"));

    // Verify both dark & light mode across all 3 viewports have zero horizontal overflow
    for (const theme of ["light", "dark"] as const) {
      await page.click("#rail-btn-profile");
      const currentTheme = await page.locator("html").getAttribute("data-theme");
      if (currentTheme !== theme) {
        await page.click(`#btn-theme-${theme}`);
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectZeroHorizontalOverflow(page);
      }
    }

    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });

  test("verifies Q6.1 Apple-only Voice Isolation, Q6.2 headerless CREW COMMS, Q6.3 contextual SYNC, Q6.5 WEATHER 5-card split, and Q6.8 standalone hide", async ({
    browser
  }) => {
    // 1. Standalone iPadOS context -> verifies Q6.1 NOISE FILTER visible + Q6.8 INSTALL hidden
    const ipadCtx = await browser.newContext({
      viewport: { width: 834, height: 1194 },
      userAgent:
        "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      hasTouch: true
    });
    await ipadCtx.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", {
        configurable: true,
        get: () => true
      });
    });

    const ipadPage = await ipadCtx.newPage();
    await ipadPage.route("**/api/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/api/crew/unlock")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            crewToken: "dl_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjJ9.sig",
            inviteToken:
              "dl_eyJyb2xlIjoiY3JldyIsInR5cCI6ImNyZXdfaW52aXRlIiwiZyI6IktSOVgyUDRNIiwidjI6Mn0.sig",
            groupId: "KR9X2P4M",
            isGrace: false,
            graceExpiresAt: null
          })
        });
        return;
      }
      if (url.includes("/api/room/ws-ticket")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            ticket: "KR9X2P4M.0123456789abcdef0123456789abcdef"
          })
        });
        return;
      }
      if (url.includes("/api/weather")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            station: "KDAL",
            station3: "DAL",
            lat: 32.8471,
            lon: -96.8518,
            tempC: 20,
            humidityPct: 48,
            windDirDeg: null,
            windVariable: true,
            windSpeedKt: 10,
            windGustKt: 22,
            altimeterInHg: 30.04,
            rawMetar: "KDAL 061853Z VRB10G22KT 10SM CLR 20/08 A3004",
            alerts: [],
            hourly: [
              {
                timeIso: "2026-12-06T19:00:00-06:00",
                tempC: 20,
                windSpeedKt: 9.5587,
                windDirDeg: 180,
                popPct: 10,
                shortForecast: "CLEAR"
              }
            ],
            fetchedAt: Date.now()
          })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, statuses: {}, stationLobbies: [] })
      });
    });

    await ipadPage.goto("/");
    await ipadPage.fill("#prof-last-name", "jones");
    await ipadPage.fill("#prof-first-initial", "m");
    await ipadPage.fill("#prof-station", "dal");
    await ipadPage.getByRole("button", { name: "737-800", exact: true }).click();

    // Q6.8: Standalone mode hides INSTALL FULL SCREEN APP while keeping THEME, RAIL, UI SCALE
    await expect(ipadPage.locator("#btn-prof-install-app")).toBeHidden();
    await expect(ipadPage.locator("#prof-ui-scale")).toBeVisible();

    // Q6.1: iPadOS renders NOISE FILTER (VOICE ISOLATION) on CREW LOBBIES
    await ipadPage.click("#rail-btn-lobbies");
    const ipadNoiseBtn = ipadPage.locator("#btn-lobbies-noise-filter");
    await expect(ipadNoiseBtn).toBeVisible();
    await expect(ipadNoiseBtn).toHaveText("NOISE FILTER (VOICE ISOLATION)");

    // Q6.3: Unlock Crew Access -> #btn-rail-sync immediately appears without reload
    await expect(ipadPage.locator("#btn-rail-sync")).toBeHidden();
    await ipadPage.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
    await ipadPage.click("#btn-lobbies-unlock-code");
    const syncBtn = ipadPage.locator("#btn-rail-sync");
    await expect(syncBtn).toBeVisible();
    await expectTouchTarget44(syncBtn);
    await expect(ipadPage.locator("#btn-lobbies-share-crew-qr")).toHaveText("SHARE QR");
    await expectTouchTarget44(ipadPage.locator("#btn-lobbies-switch-qr"));
    await expectTouchTarget44(ipadPage.locator("#btn-lobbies-refresh"));

    // Q6.2: Open long-name Station Lobby -> verify headerless CREW COMMS top bar across all 3 viewports
    await ipadPage.fill("#inp-lobbies-find", "HANGAR 2 HEAVY LINE MX");
    await ipadPage.locator("#page-lobbies button", { hasText: /\+ CREATE/ }).click();
    await expect(ipadPage.locator("#page-comms")).toBeVisible();
    await expect(ipadPage.locator("#page-comms h1")).toHaveCount(0);
    await expect(
      ipadPage.locator("#page-comms .btn-danger-sm", { hasText: "LEAVE ROOM" })
    ).toHaveCount(0);

    const leaveBackBtn = ipadPage.locator("#btn-comms-back-leave");
    const connPill = ipadPage.locator("#comms-conn-pill");
    await expect(leaveBackBtn).toContainText("HANGAR 2 HEAVY LINE MX");
    await expect(leaveBackBtn).toContainText("LEAVE ROOM");

    for (const vp of VIEWPORTS) {
      await ipadPage.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouchTarget44(leaveBackBtn);
      const bRect = await leaveBackBtn.boundingBox();
      const pRect = await connPill.boundingBox();
      expect(pRect!.x).toBeGreaterThanOrEqual(bRect!.x + bRect!.width - 2);
      expect(
        Math.abs(pRect!.y + pRect!.height / 2 - (bRect!.y + bRect!.height / 2))
      ).toBeLessThanOrEqual(12);
      await expectZeroHorizontalOverflow(ipadPage);
    }

    await leaveBackBtn.click();
    await expect(ipadPage.locator("#page-lobbies")).toBeVisible();

    // Q6.5: WEATHER 5-card WIND/GUST split + single-state amber °F/MPH buttons + single-row controls at 390x844
    await ipadPage.click("#rail-btn-weather");
    await expect(ipadPage.locator("#page-weather")).toBeVisible();
    await expect(ipadPage.locator("#page-weather .wx-metric-card")).toHaveCount(5);

    const tempUnitBtn = ipadPage.locator("#btn-wx-temp-unit");
    const windUnitBtn = ipadPage.locator("#btn-wx-wind-unit");
    const wxRefreshBtn = ipadPage.locator("#btn-wx-refresh");
    await expect(tempUnitBtn).toHaveText("°F");
    await expect(windUnitBtn).toHaveText("MPH");
    await expect(ipadPage.locator(".wx-metric-wind .wx-metric-val")).toHaveText("VRB 12 MPH");
    await expect(ipadPage.locator(".wx-metric-gust .wx-metric-val")).toHaveText("25 MPH");
    await expect(ipadPage.locator(".wx-hour-chip").first()).toContainText("11 MPH");

    await windUnitBtn.click();
    await expect(windUnitBtn).toHaveText("KT");
    await expect(ipadPage.locator(".wx-metric-wind .wx-metric-val")).toHaveText("VRB 10 KT");
    await expect(ipadPage.locator(".wx-metric-gust .wx-metric-val")).toHaveText("22 KT");

    for (const vp of VIEWPORTS) {
      await ipadPage.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouchTarget44(tempUnitBtn);
      await expectTouchTarget44(windUnitBtn);
      await expectTouchTarget44(wxRefreshBtn);
      await expectTouchTarget44(ipadPage.locator("#btn-radar-recenter"));
      await expectTouchTarget44(ipadPage.locator("#btn-radar-play-pause"));

      const windBox = await ipadPage.locator(".wx-metric-wind").boundingBox();
      const gustBox = await ipadPage.locator(".wx-metric-gust").boundingBox();
      expect(gustBox!.x).toBeGreaterThan(windBox!.x);
      expect(Math.abs(gustBox!.y - windBox!.y)).toBeLessThanOrEqual(2);

      // Header & radar icon controls stay on a single row even at 390x844
      const tBox = await tempUnitBtn.boundingBox();
      const rBox = await wxRefreshBtn.boundingBox();
      expect(Math.abs(tBox!.y - rBox!.y)).toBeLessThanOrEqual(4);

      const rcBox = await ipadPage.locator("#btn-radar-recenter").boundingBox();
      const ppBox = await ipadPage.locator("#btn-radar-play-pause").boundingBox();
      expect(Math.abs(rcBox!.y - ppBox!.y)).toBeLessThanOrEqual(2);
      await expectZeroHorizontalOverflow(ipadPage);
    }

    await ipadCtx.close();

    // 2. Desktop Windows user agent -> verifies Q6.1 omits NOISE FILTER completely
    const winCtx = await browser.newContext({
      viewport: { width: 834, height: 1194 },
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
    });
    const winPage = await winCtx.newPage();
    await winPage.goto("/");
    await winPage.fill("#prof-last-name", "clark");
    await winPage.fill("#prof-first-initial", "r");
    await winPage.fill("#prof-station", "dal");
    await winPage.getByRole("button", { name: "737-800", exact: true }).click();
    await winPage.click("#rail-btn-lobbies");
    await expect(winPage.locator("#btn-lobbies-noise-filter")).toHaveCount(0);
    await winCtx.close();
  });
});
