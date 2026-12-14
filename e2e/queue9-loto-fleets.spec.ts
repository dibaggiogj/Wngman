import { expect, test } from "./helpers/q24-api-mocks";

test.describe("DownLock HUD Build Queue #9 — Q9.5 CRJ C/B Grid Parser & Q9.6 Strict MY FLEETS Tabs", () => {
  test("Q9.5 & Q9.6: CRJ CBP-2 5E5 parses into GRID 5E5, and MY FLEETS (CRJ-700 only) never leaks an active CRJ-200 fleet into LOTO CONFIG or LIBRARY tabs", async ({
    page
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");

    // Select ONLY CRJ-700 in PROFILE -> MY FLEETS
    await page
      .locator("#page-profile .oem-acc-head", {
        hasText: "CRJ / BOMBARDIER REGIONAL"
      })
      .click();
    await page.getByRole("button", { name: "CRJ-700", exact: true }).click();

    // Open an unlisted tail and manually set its fleet to CRJ-200 via AIRCRAFT OVERVIEW -> SET FLEET (ALL OTHER FLEETS stays intact)
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N200RJ");
    await page.click("#btn-home-add-ac");
    await page.click("#page-overview .ac-identity-fleet");
    await page
      .locator(".modal-box .oem-acc-head", {
        hasText: "CRJ / BOMBARDIER REGIONAL"
      })
      .click();
    await page
      .locator(".modal-box .fleet-toggle-chip", { hasText: "CRJ-200" })
      .click();
    await expect(page.locator("#page-overview .ac-identity-fleet")).toHaveText(
      "CRJ-200"
    );

    // Q9.5: Enter CRJ C/B "CBP-2 5E5" -> splits cleanly into CBP-2 panel header + 5E5 GRID cell (never "—")
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "LOTO" })
      .click();
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "CBP-2 5E5");
    await page.fill("#loto-desc-input", "L FUEL BOOST PUMP");
    await page.click("#btn-loto-save");
    await expect(page.locator("#page-loto .cb-panel-title")).toHaveText("CBP-2");
    await expect(page.locator("#page-loto .cb-cell-code")).toHaveText("5E5");

    // Q9.6: Open LOTO CONFIG -> COWLS / DOORS -> CRJ / BOMBARDIER REGIONAL shows ONLY CRJ-700 (never CRJ-200) across portrait, landscape & iPad
    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      await page.locator("#page-loto button", { hasText: "CONFIG" }).click();
      await page.click("#tab-loto-cfg-doors");
      const doorChips = await page
        .locator(".modal-box .fleet-toggle-chip")
        .allTextContents();
      expect(doorChips).toEqual(["ALL FLEETS", "CRJ-700"]);
      await page.locator(".modal-box button", { hasText: "DONE" }).click();
    }

    // Q9.6: LIBRARY -> DOCUMENTS, + ADD DOCUMENT, and + NEW TASK also strictly show CRJ-700 only
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click("#rail-btn-library");
    await page
      .locator("#page-library .oem-acc-head", {
        hasText: "CRJ / BOMBARDIER REGIONAL"
      })
      .click();
    await expect(page.locator("#page-library .fleet-toggle-chip")).toHaveText([
      "CRJ-700"
    ]);

    await page.click("#btn-lib-add-doc");
    await expect(page.locator(".modal-box .fleet-toggle-chip")).toHaveText([
      "GENERAL (NON-FLEET)",
      "CRJ-700"
    ]);
    await page.click(".modal-close-x");

    await page
      .locator("#page-library .mode-tab-btn", { hasText: "TASKS" })
      .click();
    await page.click("#btn-lib-new-task");
    await expect(page.locator(".modal-box .fleet-toggle-chip")).toHaveText([
      "ALL FLEETS",
      "CRJ-700"
    ]);
    await page.click(".modal-close-x");
  });
});
