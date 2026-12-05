import { expect, test } from "@playwright/test";

test.describe("MX Wngman Offline-First iPad PWA Smoke Suite", () => {
  test("enforces single-origin CSP, 4-item Profile gate, 44px touch targets, and Airplane Mode turn workflow", async ({
    page,
    context
  }) => {
    const externalRequests: string[] = [];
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

    // 1. Cold boot lands on PROFILE with workspace tabs locked
    await expect(page.locator("#page-profile")).toBeVisible();
    await expect(page.locator("body")).toHaveClass(/profile-locked/);
    await expect(page.locator("#rail-station-badge")).toHaveText("---");

    // Verify iPad 44x44px minimum touch target on Left Rail navigation
    const profileRailBox = await page
      .locator("#rail-btn-profile")
      .boundingBox();
    expect(profileRailBox).not.toBeNull();
    expect(profileRailBox!.width).toBeGreaterThanOrEqual(44);
    expect(profileRailBox!.height).toBeGreaterThanOrEqual(44);

    // 2. Complete all 4 required PROFILE items (Last Name, Initial, Station, MY FLEETS)
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await expect(page.locator("body")).not.toHaveClass(/profile-locked/);
    await expect(page.locator("#rail-station-badge")).toHaveText("DAL");
    await expect(page.locator(".profile-gate-banner")).toContainText(
      "PROFILE COMPLETE"
    );

    // Wait briefly for Service Worker precache installation before going offline
    await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return;
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener(
            "controllerchange",
            () => resolve(),
            { once: true }
          );
        });
      }
    });

    // 3. Engage Airplane Mode (100% offline from this point forward)
    await context.setOffline(true);

    // Navigate to HOME and look up N8712L by 4-digit nose prefix "8712"
    await page.click("#rail-btn-home");
    await expect(page.locator("#page-home")).toBeVisible();
    await page.fill("#home-tail-input", "8712");

    const matchBtn = page.locator(".tail-match-btn", { hasText: "N8712L" });
    await expect(matchBtn).toBeVisible();
    await matchBtn.click();

    // 4. AIRCRAFT OVERVIEW: Toggle ETOPS on & verify STA/GATE/RON width match + 2-row portrait strip
    await expect(page.locator("#page-overview")).toBeVisible();
    await expect(page.locator(".ac-identity-tail")).toHaveText("N8712L");
    await expect(page.locator(".ac-field-ron input")).toHaveAttribute(
      "placeholder",
      "---"
    );

    const staBox = await page.locator(".ac-field-sta input").boundingBox();
    const gateBox = await page.locator(".ac-field-gate input").boundingBox();
    const ronBox = await page.locator(".ac-field-ron input").boundingBox();
    expect(staBox).not.toBeNull();
    expect(gateBox).not.toBeNull();
    expect(ronBox).not.toBeNull();
    expect(Math.abs(staBox!.width - gateBox!.width)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(staBox!.width - ronBox!.width)).toBeLessThanOrEqual(1.5);

    // Check mobile portrait (390x844): 2-row flight strip + 2-column side-by-side COWLS / DOORS grid
    await page.setViewportSize({ width: 390, height: 844 });
    const pFlightBox = await page.locator(".ac-field-flight input").boundingBox();
    const pRonBox = await page.locator(".ac-field-ron input").boundingBox();
    const pEtaBox = await page.locator(".ac-field-eta input").boundingBox();
    const pStatusBox = await page.locator(".ac-field-status input").boundingBox();
    expect(Math.abs(pFlightBox!.y - pRonBox!.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(pEtaBox!.y - pStatusBox!.y)).toBeLessThanOrEqual(2);
    expect(pEtaBox!.y).toBeGreaterThan(pFlightBox!.y + 20);

    const etopsBtn = page.locator("#page-overview .etops-flag");
    await expect(etopsBtn).toHaveText("NON-ETOPS");
    await etopsBtn.click();
    await expect(etopsBtn).toHaveText("ETOPS");

    // 5. COWLS / DOORS: Open #1 ENG FAN / CORE COWLS -> locks FAN COWLS & blocks Close Out
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" })
      .click();
    await expect(page.locator("#page-cowls")).toBeVisible();

    const lhCoreCard = page
      .locator("#page-cowls .cowl-card")
      .filter({ has: page.locator(".cowl-card-sub", { hasText: "#1 ENG" }) })
      .filter({ has: page.locator(".cowl-card-title", { hasText: /^FAN \/ CORE COWLS$/ }) });
    const rhCoreCard = page
      .locator("#page-cowls .cowl-card")
      .filter({ has: page.locator(".cowl-card-sub", { hasText: "#2 ENG" }) })
      .filter({ has: page.locator(".cowl-card-title", { hasText: /^FAN \/ CORE COWLS$/ }) });
    const lhFanOnlyCard = page
      .locator("#page-cowls .cowl-card")
      .filter({ has: page.locator(".cowl-card-sub", { hasText: "#1 ENG" }) })
      .filter({ has: page.locator(".cowl-card-title", { hasText: /^FAN COWLS$/ }) });
    const fwdEeDoorCard = page
      .locator("#page-cowls .cowl-card")
      .filter({ has: page.locator(".cowl-card-title", { hasText: /^FWD E\/E DOOR$/ }) });

    // Confirm 2-column side-by-side layout in mobile portrait and no ACCESS / DOOR sub-label
    const lhCoreRect = await lhCoreCard.boundingBox();
    const rhCoreRect = await rhCoreCard.boundingBox();
    expect(Math.abs(lhCoreRect!.y - rhCoreRect!.y)).toBeLessThanOrEqual(2);
    expect(lhCoreRect!.x).toBeLessThan(rhCoreRect!.x);
    await expect(fwdEeDoorCard.locator(".cowl-card-sub")).toHaveCount(0);

    await page.setViewportSize({ width: 834, height: 1194 });

    await lhCoreCard.click();
    await expect(lhCoreCard).toContainText("OPEN / UNLATCHED");
    await expect(lhFanOnlyCard).toContainText("LOCKED BY FAN / CORE COWLS");

    await page.locator("#page-cowls button", { hasText: "← AIRCRAFT" }).click();
    const closeoutBtn = page.locator("#page-overview .btn-closeout");
    await expect(closeoutBtn).toHaveClass(/blocked/);
    await expect(closeoutBtn).toContainText("CLOSE OUT BLOCKED");
    await expect(page.locator(".rail-ac-btn .rail-loto-dot")).toHaveClass(
      /open/
    );

    // 6. Latch #1 ENG FAN / CORE COWLS green and Close Out with headerless modal + flashing warning
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" })
      .click();
    await lhCoreCard.click();
    await expect(lhCoreCard).toContainText("CLOSED & LATCHED ✓");

    await page.locator("#page-cowls button", { hasText: "← AIRCRAFT" }).click();
    await expect(closeoutBtn).not.toHaveClass(/blocked/);
    await closeoutBtn.click();

    await expect(page.locator(".modal-box .modal-head")).toHaveCount(0);
    const warningBanner = page.locator(".closeout-cowl-warning");
    await expect(warningBanner).toBeVisible();
    await expect(warningBanner).toContainText(
      /(?:WAS|WERE) OPENED — CONFIRM ALL LATCHES SECURE/
    );

    await page
      .locator(".modal-box button", { hasText: "CLOSE OUT" })
      .click();
    await expect(page.locator("#page-home")).toBeVisible();

    // 7. Re-add N8712L offline -> verify ETOPS was remembered locally in known_tails
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .etops-flag")).toHaveText(
      "ETOPS"
    );

    // Zero third-party / CDN calls occurred anywhere
    expect(externalRequests).toEqual([]);
  });

  test("verifies #board-qr pre-unlock bypass, Carrier Filter, Paste-to-LOTO, and 44px touch targets across mobile portrait, mobile landscape, and iPad", async ({
    page,
    context
  }) => {
    const externalRequests: string[] = [];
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

    // 1. Cold boot directly onto #board-qr BEFORE Profile is unlocked (shared Ready-Room PC workflow)
    await page.goto("/#board-qr");
    await expect(page.locator("#page-board-qr")).toBeVisible();
    await expect(page.locator("body")).toHaveClass(/profile-locked/);
    await expect(page.locator("#btn-board-qr-back")).toHaveText("← PROFILE");

    // Paste Line RON rows -> renders high-contrast QR strictly in RAM; CLEAR BOARD wipes it
    await page.fill(
      "#board-qr-paste-input",
      "A/C\tCHECK\tGATE\tTIME IN\tMECHANICS\tLOG/MEL/SPECIAL ITEMS\tREQ\n8712\tSC\tC14\t2305\tSMITH\tMEL 21-31 PACK VALVE\tRII"
    );
    await expect(page.locator(".board-qr-large-wrap canvas")).toBeVisible();

    await page.click("#btn-board-qr-clear");
    await expect(page.locator(".board-qr-large-wrap canvas")).toHaveCount(0);

    // ← PROFILE returns to locked PROFILE; hashchange back to #board-qr also bypasses Profile gate
    await page.click("#btn-board-qr-back");
    await expect(page.locator("#page-profile")).toBeVisible();
    await page.evaluate(() => {
      window.location.hash = "#board-qr";
    });
    await expect(page.locator("#page-board-qr")).toBeVisible();
    await page.click("#btn-board-qr-back");
    await expect(page.locator("#page-profile")).toBeVisible();

    // 2. Unlock Profile + configure collapsible CARRIER FILTER (OPTIONAL)
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.getByRole("button", { name: "737-MAX 8", exact: true }).click();

    const carrierDropBtn = page.locator("#btn-carrier-filter-dropdown");
    const carrierBox = await carrierDropBtn.boundingBox();
    expect(carrierBox!.height).toBeGreaterThanOrEqual(44);
    await expect(carrierDropBtn).toContainText("ALL CARRIERS");
    await carrierDropBtn.click();
    await page.getByRole("button", { name: "SOUTHWEST AIRLINES (WN)" }).click();
    await expect(carrierDropBtn).toContainText("WN");

    // Wait for SW precache and switch to Airplane Mode
    await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return;
      await navigator.serviceWorker.ready;
    });
    await context.setOffline(true);

    // 3. Check HOME SCAN button (>= 44x44px) & 3-tier Carrier Filter across Mobile Portrait (390x844) & Landscape (844x390)
    await page.click("#rail-btn-home");
    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      const scanRect = await page.locator("#btn-home-scan-qr").boundingBox();
      expect(scanRect).not.toBeNull();
      expect(scanRect!.width).toBeGreaterThanOrEqual(44);
      expect(scanRect!.height).toBeGreaterThanOrEqual(44);
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1
      );
      expect(hasOverflow).toBe(false);
    }

    // Type "963" -> WN tail N963WN appears while AA tail N963AN is hidden until SHOW ALL CARRIERS is tapped
    await page.fill("#home-tail-input", "963");
    await expect(page.locator(".tail-match-btn", { hasText: "N963WN" })).toBeVisible();
    await expect(page.locator(".tail-match-btn", { hasText: "N963AN" })).toHaveCount(0);

    const showAllBtn = page.locator("#btn-home-show-all-carriers");
    await expect(showAllBtn).toBeVisible();
    const showAllRect = await showAllBtn.boundingBox();
    expect(showAllRect!.height).toBeGreaterThanOrEqual(44);
    await showAllBtn.click();
    await expect(page.locator(".tail-match-btn", { hasText: "N963AN" })).toBeVisible();

    // 4. Open N963WN -> LOTO STATUS -> 3-Tap PASTE LOTO + DISPLAY COMPONENT ID toggle
    await page.locator(".tail-match-btn", { hasText: "N963WN" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(page.locator("#page-loto")).toBeVisible();

    const pasteBtn = page.locator("#btn-loto-paste");
    const pasteRect = await pasteBtn.boundingBox();
    expect(pasteRect!.height).toBeGreaterThanOrEqual(44);
    await pasteBtn.click();

    await page.fill(
      "#paste-loto-textarea",
      "P18-2\nB5  ENGINE 1 THRUST REVERSER (C00276)\nCONT"
    );
    await expect(page.locator("#btn-confirm-paste-loto")).toContainText("ADD SELECTED (1)");
    await page.click("#btn-confirm-paste-loto");

    await expect(page.locator("#page-loto .loto-card-title")).toContainText(
      "P18-2 • B5 — ENGINE 1 THRUST REVERSER CONT"
    );
    // Component ID C00276 is hidden by default until DISPLAY COMPONENT ID is checked in LOTO CONFIG
    await expect(page.locator("#page-loto .loto-card", { hasText: "C00276" })).toHaveCount(0);

    await page.locator("#page-loto button", { hasText: "⚙ CONFIG" }).click();
    await page.locator("#chk-loto-display-comp-id").check();
    await page.locator(".modal-box button", { hasText: "DONE" }).click();
    await expect(page.locator("#page-loto .loto-card")).toContainText("C00276");

    // Verify UNDO on AIRCRAFT OVERVIEW remains disabled (scoped strictly to TASKS templates)
    await page.locator("#page-loto button", { hasText: "← AIRCRAFT" }).click();
    await expect(page.locator("#page-overview .btn-undo-ac")).toBeDisabled();

    // Verify LIBRARY -> ASSIGNMENT QR uses ← LIBRARY when Profile is unlocked
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-board-qr");
    await expect(page.locator("#page-board-qr")).toBeVisible();
    await expect(page.locator("#btn-board-qr-back")).toHaveText("← LIBRARY");

    expect(externalRequests).toEqual([]);
  });
});
