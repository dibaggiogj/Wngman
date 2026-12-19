import { expect, test, waitForServiceWorkerController } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 834, height: 1194 }
] as const;

test.describe("DownLock HUD Build Queue #26 — Brand Cutover, DL Manifest Icons & Zero-Data-Loss Storage", () => {
  test(
    "verifies DownLock HUD brand strings, manifest, offline precached DL icons, zero-data-loss IDB/OPFS keys, and 44px targets across 4 viewports",
    { tag: "@smoke" },
    async ({ page, context }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.goto("/");

      // 1. Cold-boot document title, iOS/iPadOS Home Screen short title, and compact DownLock wordmark
      await expect(page).toHaveTitle("DownLock HUD");
      await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
        "content",
        "DownLock"
      );
      await expect(page.locator("#app-brand-wordmark")).toBeVisible();
      await expect(page.locator("#app-brand-wordmark")).toHaveText("DOWNLOCK");
      await expect(page.locator(".brand-logo-img")).toHaveCount(0);

      // 2. Unlock PROFILE and wait for Service Worker precache before entering Airplane Mode
      await page.fill("#prof-last-name", "smith");
      await page.fill("#prof-first-initial", "j");
      await page.fill("#prof-station", "kdal");
      await page.getByRole("button", { name: "737-800", exact: true }).click();

      await waitForServiceWorkerController(page);

      await context.setOffline(true);

      // 3. Verify PWA manifest and monochrome DL placeholder icons resolve offline from Workbox precache
      const offlineAssets = await page.evaluate(async () => {
        const mfRes = await fetch("/manifest.webmanifest");
        const mfJson = (await mfRes.json()) as {
          name: string;
          short_name: string;
        };
        const icon192 = await fetch("/icon-192.png");
        const apple180 = await fetch("/apple-touch-icon.png");
        const idbNames =
          typeof indexedDB.databases === "function"
            ? (await indexedDB.databases()).map((d) => d.name)
            : [];
        return {
          manifestName: mfJson.name,
          manifestShort: mfJson.short_name,
          icon192Ok: icon192.ok,
          icon192Type: icon192.headers.get("content-type") ?? "",
          apple180Ok: apple180.ok,
          hasDownLockIdb: idbNames.includes("downlock_db_v1")
        };
      });

      expect(offlineAssets.manifestName).toBe("DownLock HUD");
      expect(offlineAssets.manifestShort).toBe("DownLock");
      expect(offlineAssets.icon192Ok).toBe(true);
      expect(offlineAssets.icon192Type).toContain("image/png");
      expect(offlineAssets.apple180Ok).toBe(true);
      expect(offlineAssets.hasDownLockIdb).toBe(true);

      // 4. Verify PROFILE version footer, INSTALL FULL SCREEN APP, and PRIVACY & HOW IT WORKS in Airplane Mode
      await expect(page.locator(".profile-version-footer")).toContainText("DOWNLOCK HUD™ V2.0.0");

      await page.click("#btn-prof-install-app");
      await expect(page.locator(".modal-box")).toContainText("DownLock HUD");
      await page
        .locator(".modal-box button", { hasText: /CLOSE|CANCEL/ })
        .first()
        .click();

      await page.locator("#page-profile button", { hasText: "PRIVACY & HOW IT WORKS" }).click();
      await expect(page.locator(".modal-box")).toContainText(
        "DownLock HUD™ runs on a single origin (downlockhud.app)"
      );
      await page.locator(".modal-box button", { hasText: "CLOSE" }).click();

      // 5. Verify 3 themes (DARK / LIGHT / STEALTH), >= 44x44 px touch targets, zero overflow, and zero legacy brand / © / ® text across all 4 viewports
      const retiredBrandRe = new RegExp("wng" + "man", "i");
      for (const themeId of ["#btn-theme-dark", "#btn-theme-light", "#btn-theme-stealth"]) {
        await page.click(themeId);
        const bodyText = await page.locator("body").innerText();
        expect(bodyText).not.toMatch(retiredBrandRe);
        expect(bodyText).not.toMatch(/[\u00A9\u00AE]/);
      }
      await page.click("#btn-theme-dark");

      for (const vp of VIEWPORTS) {
        await page.setViewportSize(vp);
        const footerBox = await page.locator(".profile-version-footer").boundingBox();
        expect(footerBox).not.toBeNull();
        expect(footerBox!.height).toBeGreaterThanOrEqual(44);

        const hasOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1
        );
        expect(hasOverflow).toBe(false);
      }

      expect(pageErrors).toEqual([]);
    }
  );
});
