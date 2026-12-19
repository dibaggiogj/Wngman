import { expect, test, type Locator, type Page } from "@playwright/test";

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectZeroOverflow(page: Page, label: string): Promise<void> {
  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(hasOverflow, `zero horizontal overflow (${label})`).toBe(false);
}

test.describe("DownLock HUD Real WebKit iPadOS PWA Smoke Suite (Q0.95-1.3)", () => {
  test("boots on real WebKit engine, unlocks 4-item PROFILE, exercises HOME -> OVERVIEW -> COWLS/LOTO -> LIBRARY -> WEATHER, persists across reload, and holds offline SPA navigation", async ({
    page,
    context,
    browserName
  }) => {
    expect(browserName).toBe("webkit");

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

    // Playwright WebKit does not intercept fetch() calls routed through an active Service Worker
    // process via context.route(); stub /api/weather in page context while keeping real WebKit SW active.
    await page.addInitScript(() => {
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const rawUrl =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (rawUrl.includes("/api/weather")) {
          if (!navigator.onLine) {
            throw new TypeError("WebKit offline mode");
          }
          const now = Date.now();
          return new Response(
            JSON.stringify({
              station: "KDAL",
              station3: "DAL",
              lat: 32.8471,
              lon: -96.8518,
              tempC: 22,
              dewPointC: 11,
              humidityPct: 49,
              windDirDeg: 180,
              windSpeedKt: 12,
              windGustKt: null,
              altimeterInHg: 30.02,
              rawMetar: "KDAL 182153Z 18012KT 10SM CLR 22/11 A3002",
              conditionCodes: [],
              attributionEnabled: false,
              alerts: [],
              hourly: Array.from({ length: 12 }, (_, idx) => ({
                timeIso: new Date(now + idx * 3_600_000).toISOString(),
                tempC: 22 - (idx % 3),
                humidityPct: 50,
                windSpeedKt: 11,
                windGustKt: null,
                windDirDeg: 180,
                popPct: 10,
                shortForecast: "CLEAR",
                conditionCodes: []
              })),
              fetchedAt: now
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json; charset=utf-8" }
            }
          );
        }
        return origFetch(input, init);
      };
    });

    await page.goto("/");

    // 1. Cold-boot WebKit checks: PROFILE lock, compact DownLock wordmark, unified V0.9.0 footer, 44px touch floor
    await expect(page).toHaveTitle("DownLock HUD");
    await expect(page.locator("#page-profile")).toBeVisible();
    await expect(page.locator("body")).toHaveClass(/profile-locked/);
    await expect(page.locator("#app-brand-wordmark")).toHaveText("DOWNLOCK");
    await expect(page.locator(".profile-version-footer")).toContainText("DOWNLOCK HUD™ V0.9.0");
    await expectTouch44(page.locator("#rail-btn-profile"), "Left Rail PROFILE");

    // 2. Unlock 4-item PROFILE (LAST NAME, FIRST INITIAL, STATION, MY FLEETS)
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await expect(page.locator("body")).not.toHaveClass(/profile-locked/);
    await expect(page.locator("#rail-station-badge")).toHaveText("DAL");
    await expect(page.locator(".profile-gate-banner")).toContainText("PROFILE COMPLETE");

    // 3. HOME -> WHAT'S NEW (V0.9.0) -> ADD AIRCRAFT (8712 -> N8712L)
    await page.click("#rail-btn-home");
    await expect(page.locator("#page-home")).toBeVisible();
    await expectTouch44(page.locator("#btn-whats-new"), "HOME WHAT'S NEW");
    await page.click("#btn-whats-new");
    await expect(page.locator(".modal-box")).toContainText("V0.9.0");
    await page.click(".modal-close-x");

    await page.fill("#home-tail-input", "8712");
    const tailMatch = page.locator(".tail-match-btn", { hasText: "N8712L" });
    await expect(tailMatch).toBeVisible();
    await tailMatch.click();

    // 4. AIRCRAFT OVERVIEW -> COWLS / DOORS -> Closeout block -> Latch
    await expect(page.locator("#page-overview")).toBeVisible();
    await expect(page.locator(".ac-identity-tail")).toHaveText("N8712L");

    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await expect(page.locator("#page-cowls")).toBeVisible();
    const lhCoreCard = page
      .locator("#page-cowls .cowl-card")
      .filter({ has: page.locator(".cowl-card-sub", { hasText: "#1 ENG" }) })
      .filter({ has: page.locator(".cowl-card-title", { hasText: /^FAN \/ CORE COWLS$/ }) });
    await lhCoreCard.click();
    await expect(lhCoreCard).toContainText("OPEN / UNLATCHED");
    await expect(page.locator(".rail-ac-btn .rail-loto-dot")).toHaveClass(/open/);

    await page.click("#page-cowls .btn-back-ov");
    await expect(page.locator("#page-overview .btn-closeout")).toContainText("CLOSE OUT BLOCKED");

    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await lhCoreCard.click();
    await expect(lhCoreCard).toContainText("CLOSED & LATCHED ✓");
    await page.click("#page-cowls .btn-back-ov");

    // 5. AIRCRAFT OVERVIEW -> LOTO STATUS -> Single-row collapsible ADD TO LOTO -> OPEN -> VERIFIED
    await page.locator("#page-overview .ac-action-btn", { hasText: /LOTO/ }).click();
    await expect(page.locator("#page-loto")).toBeVisible();
    await expectTouch44(page.locator("#btn-loto-form-toggle"), "ADD TO LOTO toggle");
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P18-2 B5");
    await page.fill("#loto-desc-input", "WX RADAR");
    await page.click("#btn-loto-save");

    const lotoCard = page.locator("#page-loto button.loto-card", { hasText: "WX RADAR" });
    await expect(lotoCard).toBeVisible();
    await expect(lotoCard).toContainText("OPEN");
    await expect(page.locator(".rail-ac-btn .rail-loto-dot")).toHaveClass(/open/);

    await lotoCard.click();
    await expect(lotoCard).toContainText("VERIFIED");

    // 6. LIBRARY & WEATHER lazy mounts + IndexedDB weather snapshot cache
    await page.click("#rail-btn-library");
    await expect(page.locator("#page-library")).toBeVisible();
    await expectTouch44(page.locator("#btn-lib-tab-docs"), "LIBRARY DOCUMENTS tab");
    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-tab-toolbox");
    await expect(page.locator("#page-library")).toContainText("CALC");

    await page.click("#rail-btn-weather");
    await expect(page.locator("#page-weather")).toBeVisible();
    await expect(page.locator("#page-weather h1")).toContainText("WEATHER");
    await expect(page.locator(".wx-metric-altim")).toContainText("30.02");

    // 7. Online reload sanity (WebKit IndexedDB persistence across full page reload)
    await page.reload();
    await expect(page.locator("body")).not.toHaveClass(/profile-locked/);
    await expect(page.locator("#rail-station-badge")).toHaveText("DAL");
    await expect(page.locator(".rail-ac-btn", { hasText: "N8712L" })).toBeVisible();

    // 8. Airplane Mode offline SPA navigation + DARK / LIGHT / STEALTH + iPad & Split View geometry
    await context.setOffline(true);
    await page.locator(".rail-ac-btn", { hasText: "N8712L" }).click();
    await expect(page.locator("#page-overview")).toBeVisible();
    await page.locator("#page-overview .ac-action-btn", { hasText: /LOTO/ }).click();
    await expect(
      page.locator("#page-loto button.loto-card", { hasText: "WX RADAR" })
    ).toContainText("VERIFIED");

    await page.click("#rail-btn-weather");
    await expect(page.locator(".wx-metric-altim")).toContainText("30.02");

    await page.click("#rail-btn-profile");
    for (const themeSelector of ["#btn-theme-light", "#btn-theme-stealth", "#btn-theme-dark"]) {
      await page.click(themeSelector);
      await expectZeroOverflow(page, `${themeSelector} @ 834x1194`);
    }

    await page.setViewportSize({ width: 598, height: 603 });
    await expectZeroOverflow(page, "Split View 598x603");
    await expectTouch44(page.locator(".profile-version-footer"), "PROFILE version footer");

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
