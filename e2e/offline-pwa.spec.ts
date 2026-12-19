import { expect, test } from "@playwright/test";

test.describe("DownLock HUD Offline-First iPad PWA Smoke Suite", () => {
  test("enforces single-origin CSP, 4-item Profile gate, 44px touch targets, and Airplane Mode turn workflow", async ({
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

    // 1. Cold boot lands on PROFILE with workspace tabs locked
    await expect(page.locator("#page-profile")).toBeVisible();
    await expect(page.locator("body")).toHaveClass(/profile-locked/);
    await expect(page.locator("#rail-station-badge")).toHaveText("---");

    // Verify iPad 44x44px minimum touch target on Left Rail navigation
    const profileRailBox = await page.locator("#rail-btn-profile").boundingBox();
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
    await expect(page.locator(".profile-gate-banner")).toContainText("PROFILE COMPLETE");

    // Wait briefly for Service Worker precache installation before going offline
    await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return;
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), {
            once: true
          });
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
    await expect(page.locator(".ac-field-ron input")).toHaveAttribute("placeholder", "---");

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
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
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

    // Confirm 2-column side-by-side layout in mobile portrait and zero default 737 E/E doors
    const lhCoreRect = await lhCoreCard.boundingBox();
    const rhCoreRect = await rhCoreCard.boundingBox();
    expect(Math.abs(lhCoreRect!.y - rhCoreRect!.y)).toBeLessThanOrEqual(2);
    expect(lhCoreRect!.x).toBeLessThan(rhCoreRect!.x);
    await expect(
      page.locator("#page-cowls .cowl-card-title", { hasText: "FWD E/E DOOR" })
    ).toHaveCount(0);

    await page.setViewportSize({ width: 834, height: 1194 });

    await lhCoreCard.click();
    await expect(lhCoreCard).toContainText("OPEN / UNLATCHED");
    await expect(lhFanOnlyCard).toContainText("LOCKED BY FAN / CORE COWLS");

    await page.click("#page-cowls .btn-back-ov");
    const closeoutBtn = page.locator("#page-overview .btn-closeout");
    await expect(closeoutBtn).toHaveClass(/blocked/);
    await expect(closeoutBtn).toContainText("CLOSE OUT BLOCKED");
    await expect(page.locator(".rail-ac-btn .rail-loto-dot")).toHaveClass(/open/);

    // 6. Latch #1 ENG FAN / CORE COWLS green and Close Out with headerless modal + flashing warning
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await lhCoreCard.click();
    await expect(lhCoreCard).toContainText("CLOSED & LATCHED ✓");

    await page.click("#page-cowls .btn-back-ov");
    await expect(closeoutBtn).not.toHaveClass(/blocked/);
    await closeoutBtn.click();

    await expect(page.locator(".modal-box .modal-head")).toHaveCount(0);
    const warningBanner = page.locator(".closeout-cowl-warning");
    await expect(warningBanner).toBeVisible();
    await expect(warningBanner).toContainText(/(?:WAS|WERE) OPENED — CONFIRM ALL LATCHES SECURE/);

    await page.locator(".modal-box button", { hasText: "CLOSE OUT" }).click();
    await expect(page.locator("#page-home")).toBeVisible();

    // 7. Re-add N8712L offline -> verify ETOPS was remembered locally in known_tails
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .etops-flag")).toHaveText("ETOPS");

    // Zero third-party / CDN calls occurred anywhere
    expect(externalRequests).toEqual([]);
  });

  test("verifies Carrier Filter, OEM vs Generic C/B format toggle, 2-tab LOTO CONFIG, and 44px touch targets across mobile portrait, mobile landscape, and iPad", async ({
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
    await expect(page.locator("#page-profile")).toBeVisible();
    await expect(page.locator("#btn-profile-lead-qr")).toHaveCount(0);
    await expect(page.locator("#btn-profile-download-ocr")).toHaveCount(0);

    // 1. Unlock Profile + configure collapsible CARRIER FILTER (OPTIONAL)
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

    // Unlock Owner Admin via standard 5-tap UI flow while online
    await page.route("**/api/admin/**", async (route) => {
      const url = route.request().url();
      if (url.endsWith("/api/admin/login")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            adminToken: "e2e_test_admin_token_v2",
            email: "owner@downlockhud.app"
          })
        });
        return;
      }
      if (url.endsWith("/api/admin/crew-groups")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            groups: [
              {
                groupId: "KR9X2P4M",
                isDefault: true,
                label: "DEFAULT GROUP",
                notes: "E2E GROUP",
                contacts: ["lead@example.com"],
                activeVersion: 2,
                graceVersion: 1,
                graceExpiresAt: Date.now() + 5 * 86_400_000,
                graceDays: 7,
                rotatedAt: Date.now() - 86_400_000,
                backupCode: "DL-4829-KILO",
                headcountLimit: 250,
                blockOverLimit: false,
                activeDevices30d: 14,
                status: "ACTIVE",
                crewToken: "dl_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjJ9.sig"
              }
            ]
          })
        });
        return;
      }
      if (url.endsWith("/api/admin/send-template")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            template: {
              subject: "DOWNLOCK HUD — REV {{REV}}",
              body: "BACKUP: {{BACKUP_CODE}} ({{GRACE_DAYS}}D)"
            }
          })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          openFeedback: 0,
          unsubmittedCosts: 0,
          items: [],
          summary: { total: 0, openCount: 0, averages: {} }
        })
      });
    });
    for (let i = 0; i < 5; i++) {
      await page.click(".profile-version-footer");
    }
    await page.fill('.modal-box input[type="email"]', "owner@downlockhud.app");
    await page.fill('.modal-box input[type="password"]', "test-password-123");
    await page.fill('.modal-box input[inputmode="numeric"]', "123456");
    await page.click('.modal-box button[type="submit"]');
    await expect(page.locator("#page-admin h1")).toHaveText("OWNER ADMIN PANEL");

    // Verify 2x2 Admin Tab Grid at 390x844 portrait and 1x4 row at 844x390 & 834x1194 (>= 44x44px, zero clipping)
    for (const vp of [
      { width: 390, height: 844, isPortraitGrid: true },
      { width: 844, height: 390, isPortraitGrid: false },
      { width: 834, height: 1194, isPortraitGrid: false }
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const b1 = await page.locator("#admin-tab-feedback").boundingBox();
      const b2 = await page.locator("#admin-tab-flight").boundingBox();
      const b3 = await page.locator("#admin-tab-costs").boundingBox();
      const b4 = await page.locator("#admin-tab-crew").boundingBox();
      for (const b of [b1, b2, b3, b4]) {
        expect(b!.width).toBeGreaterThanOrEqual(44);
        expect(b!.height).toBeGreaterThanOrEqual(44);
      }
      if (vp.isPortraitGrid) {
        expect(Math.abs(b1!.y - b2!.y)).toBeLessThanOrEqual(2);
        expect(Math.abs(b3!.y - b4!.y)).toBeLessThanOrEqual(2);
        expect(b3!.y).toBeGreaterThan(b1!.y + 30);
      } else {
        expect(Math.abs(b1!.y - b4!.y)).toBeLessThanOrEqual(2);
        expect(b1!.x).toBeLessThan(b2!.x);
        expect(b2!.x).toBeLessThan(b3!.x);
        expect(b3!.x).toBeLessThan(b4!.x);
      }
      const adminClip = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".admin-tab-btn")).some(
          (el) => el.scrollWidth > el.clientWidth + 1
        )
      );
      expect(adminClip).toBe(false);
    }

    // Verify CREW GROUPS | SEND TEMPLATE sub-tabs, expandable Group Detail Page, and PRINT QR controls
    await page.click("#admin-tab-crew");
    await expect(page.locator("#btn-admin-subtab-groups")).toHaveText("CREW GROUPS");
    await expect(page.locator("#btn-admin-subtab-template")).toHaveText("SEND TEMPLATE");
    await page.locator(".admin-group-row-btn", { hasText: "DEFAULT GROUP" }).click();
    await expect(page.locator("#page-admin button", { hasText: "← ALL GROUPS" })).toBeVisible();
    await expect(page.locator("#page-admin button", { hasText: "END GRACE NOW" })).toBeVisible();
    await page.evaluate(() => {
      window.print = (): void => {};
    });
    await page.click(".admin-qr-thumb-btn");
    const backupPrintChk = page.locator("#chk-qr-print-backup-code");
    await expect(backupPrintChk).not.toBeChecked();
    await page.locator(".modal-box button", { hasText: "PRINT QR" }).click();
    await expect(page.locator("#downlock-qr-print-sheet")).toContainText(
      "DOWNLOCK HUD — CREW ACCESS QR"
    );
    await expect(page.locator("#downlock-qr-print-sheet")).not.toContainText("DL-4829-KILO");
    await page.locator(".modal-box button", { hasText: "DONE" }).click();
    await expect(page.locator("#downlock-qr-print-sheet")).toHaveCount(0);

    await page.locator("#page-admin button", { hasText: "← PROFILE" }).click();

    // Wait for SW precache, switch to Airplane Mode, and reload fresh
    await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return;
      await navigator.serviceWorker.ready;
    });
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator("#page-home")).toBeVisible();
    await expect(page.locator("#btn-home-scan-qr")).toHaveCount(0);

    // Verify OWNER ADMIN PANEL lazy chunk loads cleanly from SW precache in Airplane Mode
    await page.click("#rail-btn-profile");
    for (let i = 0; i < 5; i++) {
      await page.click(".profile-version-footer");
    }
    await expect(page.locator("#page-admin h1")).toHaveText("OWNER ADMIN PANEL");
    await page.locator("#page-admin button", { hasText: "← PROFILE" }).click();

    // 2. Check SHIFT BOARD slim empty state at top of HOME + ADD A/C button & 3-tier Carrier Filter across 3 viewports
    await page.click("#rail-btn-home");
    const shiftBoardCard = page.locator("#shift-board-card");
    await expect(shiftBoardCard).toBeVisible();
    await expect(page.locator("#btn-shift-board-clear")).toBeHidden();
    await expect(page.locator("#shift-board-body")).toBeHidden();
    await expect(shiftBoardCard.locator("button", { hasText: /FROM PHOTO/i })).toHaveCount(0);

    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      const sbRect = await shiftBoardCard.boundingBox();
      const tailInputRect = await page.locator("#home-tail-input").boundingBox();
      const sbCamRect = await page.locator("#tab-shift-board-photo").boundingBox();
      const addRect = await page.locator("#btn-home-add-ac").boundingBox();
      expect(sbRect).not.toBeNull();
      expect(tailInputRect).not.toBeNull();
      expect(sbRect!.y).toBeLessThan(tailInputRect!.y);
      expect(sbCamRect!.width).toBeGreaterThanOrEqual(44);
      expect(sbCamRect!.height).toBeGreaterThanOrEqual(44);
      expect(addRect!.width).toBeGreaterThanOrEqual(44);
      expect(addRect!.height).toBeGreaterThanOrEqual(44);
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1
      );
      expect(hasOverflow).toBe(false);
    }

    // Install synthetic canvas camera stream with track.stop() counter to verify camera-only multi-photo SHIFT BOARD
    await page.evaluate(() => {
      (window as unknown as { __stoppedTracks: number }).__stoppedTracks = 0;
      const makeMockStream = (label: string): MediaStream => {
        const c = document.createElement("canvas");
        c.width = 320;
        c.height = 200;
        const ctx = c.getContext("2d")!;
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(0, 0, 320, 200);
        ctx.fillStyle = "#f59e0b";
        ctx.font = "bold 24px sans-serif";
        ctx.fillText(label, 20, 100);
        const stream = c.captureStream(15);
        for (const tr of stream.getTracks()) {
          const origStop = tr.stop.bind(tr);
          tr.stop = (): void => {
            (window as unknown as { __stoppedTracks: number }).__stoppedTracks += 1;
            origStop();
          };
        }
        return stream;
      };
      let shot = 0;
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async () => {
            shot += 1;
            return makeMockStream(`BOARD ${shot}`);
          }
        }
      });
    });

    // Add a NOTEPAD item first to prove SHIFT BOARD clear/delete never touches NOTEPAD / PHOTOS
    await page.fill("#page-home .notepad-input-row input", "CHECK TIRE GAUGE");
    await page.click("#page-home .notepad-input-row button");
    await expect(
      page.locator("#page-home .note-text", { hasText: "CHECK TIRE GAUGE" })
    ).toBeVisible();

    // Snap Board 1 while empty -> auto-expands, reveals CLEAR, stops camera track immediately
    await page.click("#tab-shift-board-photo");
    await page.click("#btn-shift-board-cam");
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#shift-board-body")).toBeVisible();
    await expect(page.locator("#btn-shift-board-clear")).toBeVisible();
    await expect(page.locator(".shift-board-page-pill", { hasText: "BOARD 1" })).toHaveClass(
      /active/
    );
    expect(
      await page.evaluate(() => (window as unknown as { __stoppedTracks: number }).__stoppedTracks)
    ).toBeGreaterThanOrEqual(1);

    // Collapse header -> snap Board 2 while collapsed -> auto-expands and selects BOARD 2
    await page.click("#tab-shift-board-photo");
    await expect(page.locator("#shift-board-body")).toBeHidden();
    await page.click("#tab-shift-board-photo");
    await page.click("#btn-shift-board-cam");
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#shift-board-body")).toBeVisible();
    await expect(page.locator(".shift-board-page-pill")).toHaveCount(2);
    await expect(page.locator(".shift-board-page-pill", { hasText: "BOARD 2" })).toHaveClass(
      /active/
    );

    // Tap inline board photo -> opens zoomable PHOTO VIEWER; 700ms hold on DELETE inside PHOTO VIEWER -> deletes BOARD 2 cleanly
    await page.click("#btn-shift-board-preview");
    await expect(page.locator(".photo-viewer-stage")).toBeVisible();
    const pvDelBox = (await page
      .locator(".photo-viewer-actions button", { hasText: "DELETE" })
      .boundingBox())!;
    await page.mouse.move(pvDelBox.x + pvDelBox.width / 2, pvDelBox.y + pvDelBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(760);
    await page.mouse.up();
    await expect(page.locator(".shift-board-page-pill")).toHaveCount(1);
    await expect(
      page.locator("#page-home .note-text", { hasText: "CHECK TIRE GAUGE" })
    ).toBeVisible();

    // Clear SHIFT BOARD via headerless confirm -> returns to slim bar with CLEAR hidden, NOTEPAD untouched
    await page.click("#btn-shift-board-clear");
    await expect(page.locator(".modal-box .modal-head")).toHaveCount(0);
    await expect(page.locator(".modal-box")).toContainText("CLEAR ALL SHIFT BOARD PHOTOS?");
    await page.locator(".modal-box button", { hasText: "DELETE" }).click();
    await expect(page.locator("#shift-board-body")).toBeHidden();
    await expect(page.locator("#btn-shift-board-clear")).toBeHidden();
    await expect(
      page.locator("#page-home .note-text", { hasText: "CHECK TIRE GAUGE" })
    ).toBeVisible();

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

    // 3. Open N963WN -> LOTO STATUS -> manual C/B entry ("P18-2 B5") auto-splits into ROW | COL | NAME with zero ID column
    await page.locator(".tail-match-btn", { hasText: "N963WN" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(page.locator("#page-loto")).toBeVisible();
    await expect(page.locator("#btn-loto-paste")).toHaveCount(0);

    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P18-2 B5");
    await page.fill("#loto-desc-input", "ENGINE 1 THRUST REVERSER CONT");
    await page.click("#btn-loto-save");

    await expect(
      page.locator("#page-loto .loto-group-title", { hasText: "C/B (1)" })
    ).toBeVisible();
    await expect(page.locator("#page-loto .cb-panel-title", { hasText: "P18-2" })).toBeVisible();
    await expect(page.locator("#page-loto .cb-head-cell", { hasText: "ROW" })).toBeVisible();
    await expect(page.locator("#page-loto .cb-head-cell", { hasText: "COL" })).toBeVisible();
    await expect(page.locator("#page-loto .cb-head-cell", { hasText: "NAME" })).toBeVisible();
    await expect(page.locator("#page-loto .cb-head-cell", { hasText: "NUMBER" })).toHaveCount(0);
    await expect(
      page.locator("#page-loto .cb-cell-name", { hasText: "ENGINE 1 THRUST REVERSER CONT" })
    ).toBeVisible();

    // Open lazy-split LOTO CONFIG in Airplane Mode -> verify 2 tabs, 5 built-in action types, FIELD NAME placeholder, empty doors, and OEM vs GENERIC
    await page.locator("#page-loto button", { hasText: "CONFIG" }).click();
    await expect(page.locator("#tab-loto-cfg-items")).toBeVisible();
    await expect(page.locator("#tab-loto-cfg-doors")).toBeVisible();
    await expect(page.locator("#tab-loto-cfg-formats")).toHaveCount(0);
    await expect(page.locator("#chk-loto-display-comp-id")).toHaveCount(0);

    const builtInTypeTitles = await page.locator(".modal-box .doc-item-title").allTextContents();
    expect(builtInTypeTitles).toEqual(["C/B", "PIN", "SWITCH", "VALVE", "TAG"]);
    await expect(page.locator("#inp-loto-custom-field")).toHaveAttribute(
      "placeholder",
      "FIELD NAME"
    );

    // Check COWLS / DOORS tab: starts empty, uses collapsible BOEING manufacturer accordion, zero + ADD ANOTHER FLEET, zero bottom reset button
    await page.click("#tab-loto-cfg-doors");
    await expect(
      page.locator(".modal-box .empty-note", {
        hasText: "NO DOOR / ACCESS PANEL CARDS CONFIGURED"
      })
    ).toBeVisible();
    await expect(page.locator(".modal-box .oem-acc-head", { hasText: "BOEING" })).toBeVisible();
    await expect(page.locator(".modal-box select", { hasText: /ADD ANOTHER FLEET/i })).toHaveCount(
      0
    );
    await expect(page.locator(".modal-box button", { hasText: /RESET DOORS/i })).toHaveCount(0);

    await page.click("#tab-loto-cfg-items");
    await expect(page.locator("#btn-cb-fmt-oem")).toHaveClass(/active/);
    await page.click("#btn-cb-fmt-generic");
    await expect(page.locator("#btn-cb-fmt-generic")).toHaveClass(/active/);
    await page.locator(".modal-box button", { hasText: "DONE" }).click();

    // GENERIC FORMAT renders inline LOCATION | DESCRIPTION preserving P18-2 • B5
    await expect(page.locator("#page-loto .cb-format-pill")).toHaveText("GENERIC DEFAULT");
    await expect(page.locator("#page-loto .cb-head-cell", { hasText: "LOCATION" })).toBeVisible();
    await expect(page.locator("#page-loto .cb-row-btn", { hasText: "P18-2 • B5" })).toBeVisible();

    // Switch back to OEM FORMATS and verify across 3 viewports
    await page.locator("#page-loto button", { hasText: "CONFIG" }).click();
    await page.click("#btn-cb-fmt-oem");
    await page.locator(".modal-box button", { hasText: "DONE" }).click();
    await expect(page.locator("#page-loto .cb-format-pill")).toHaveText("BOEING DEFAULT");

    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      const delBox = await page
        .locator("#page-loto .cb-row-wrap .loto-del-x")
        .first()
        .boundingBox();
      expect(delBox).not.toBeNull();
      expect(delBox!.width).toBeGreaterThanOrEqual(44);
      expect(delBox!.height).toBeGreaterThanOrEqual(44);
      const hasLotoOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1
      );
      expect(hasLotoOverflow).toBe(false);
    }

    // Switch aircraft fleet to A320 on OVERVIEW -> LOTO STATUS switches to AIRBUS DEFAULT (PANEL | DESIGNATION | LOC, zero FIN)
    await page.click("#page-loto .btn-back-ov");
    await page.locator("#page-overview .ac-identity-fleet").click();
    await page.locator(".modal-box .oem-acc-head", { hasText: "AIRBUS" }).click();
    await page.getByRole("button", { name: "A320", exact: true }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(page.locator("#page-loto .cb-format-pill")).toHaveText("AIRBUS DEFAULT");
    await expect(
      page.locator("#page-loto .cb-head-cell", { hasText: "DESIGNATION" })
    ).toBeVisible();
    await expect(page.locator("#page-loto .cb-head-cell", { hasText: "FIN" })).toHaveCount(0);

    // 4. Verify Aircraft TASKS & QUICK REF single amber SORT: ATA <-> SORT: A-Z toggle
    await page.click("#page-loto .btn-back-ov");
    await page.locator("#page-overview .ac-action-btn", { hasText: "TASKS" }).click();
    await expect(page.locator("#page-routines")).toBeVisible();
    await expect(
      page.locator("#page-routines button", { hasText: /TASK BUILDER|ATA TREE/i })
    ).toHaveCount(0);
    await expect(page.locator("#btn-ac-tasks-sort")).toHaveText("SORT: ATA");
    await page.click("#btn-ac-tasks-sort");
    await expect(page.locator("#btn-ac-tasks-sort")).toHaveText("SORT: A-Z");

    await page.click("#page-routines .btn-back-ov");
    await page.locator("#page-overview .ac-action-btn", { hasText: "QUICK REF" }).click();
    await expect(page.locator("#page-quickref")).toBeVisible();
    await expect(page.locator("#page-quickref button", { hasText: /ATA TREE/i })).toHaveCount(0);
    await expect(page.locator("#btn-ac-quickref-sort")).toHaveText("SORT: ATA");
    await page.click("#btn-ac-quickref-sort");
    await expect(page.locator("#btn-ac-quickref-sort")).toHaveText("SORT: A-Z");

    // 5. Verify LIBRARY (DOCUMENTS | TASKS, SORT: ATA <-> SORT: A-Z, collapsible MY FLEETS tabs, ADD LOCAL DOCUMENT, NEW PERSONAL TASK) across 3 viewports
    await page.click("#rail-btn-library");
    await expect(page.locator("#page-library")).toBeVisible();
    await expect(page.locator("#btn-lib-board-qr")).toHaveCount(0);
    await expect(page.locator("#page-library .mode-tab-btn").nth(0)).toHaveText("DOCUMENTS");
    await expect(page.locator("#page-library .mode-tab-btn").nth(1)).toHaveText("TASKS");
    await expect(
      page.locator("#page-library button", { hasText: /TASK BUILDER|TEMPLATE|ATA TREE/i })
    ).toHaveCount(0);

    // Verify LIBRARY -> DOCUMENTS collapsible manufacturer accordion & sort toggle across 3 viewports
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("VIEW: FOLDERS");
    await page.click("#btn-lib-doc-sort");
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("VIEW: ATA");
    await expect(page.locator("#page-library .oem-acc-head", { hasText: "BOEING" })).toBeVisible();

    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      const sortRect = await page.locator("#btn-lib-doc-sort").boundingBox();
      expect(sortRect!.width).toBeGreaterThanOrEqual(44);
      expect(sortRect!.height).toBeGreaterThanOrEqual(44);
      const libOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1
      );
      expect(libOverflow).toBe(false);
    }

    // Open ADD LOCAL DOCUMENT -> verify 737NG PANEL BOOK placeholder, ADD PDF / IMAGE, amber camera icon button, and collapsible manufacturer tabs
    await page.click("#btn-lib-add-doc");
    await expect(page.locator("#inp-doc-title")).toHaveAttribute("placeholder", "737NG PANEL BOOK");
    await expect(page.locator("#btn-doc-add-file")).toHaveText("ADD PDF / IMAGE");
    const docSnapBtn = page.locator("#btn-doc-snap-photo");
    await expect(docSnapBtn).toHaveAttribute("aria-label", "SNAP DIAGRAM PHOTO");
    await expect(docSnapBtn).toHaveText("");
    const snapBox = await docSnapBtn.boundingBox();
    expect(snapBox!.width).toBeGreaterThanOrEqual(44);
    expect(snapBox!.height).toBeGreaterThanOrEqual(44);
    await expect(page.locator(".modal-box .empty-note")).toContainText(
      "NO FILE SELECTED YET — ADD A PDF / IMAGE (MAX 15 MB) OR SNAP A PHOTO"
    );
    await expect(page.locator(".modal-box select", { hasText: /ADD ANOTHER FLEET/i })).toHaveCount(
      0
    );
    await expect(page.locator(".modal-box .oem-acc-head", { hasText: "BOEING" })).toBeVisible();
    await page.locator(".modal-box button", { hasText: "CANCEL" }).click();

    // Switch to LIBRARY -> TASKS -> verify + NEW TASK, SORT: ATA <-> SORT: A-Z, and NEW PERSONAL TASK modal
    await page.locator("#page-library .mode-tab-btn", { hasText: "TASKS" }).click();
    await expect(page.locator("#btn-lib-new-task")).toHaveAttribute("aria-label", "NEW TASK");
    await expect(page.locator("#btn-lib-task-sort")).toHaveText("SORT: ATA");
    await page.click("#btn-lib-task-sort");
    await expect(page.locator("#btn-lib-task-sort")).toHaveText("SORT: A-Z");
    await expect(page.locator("#page-library .empty-note")).toHaveText(
      "NO PERSONAL TASKS YET — TAP + NEW TASK OR SCAN QR"
    );

    await page.click("#btn-lib-new-task");
    await expect(page.locator(".modal-box .modal-title")).toHaveText("NEW PERSONAL TASK");
    await expect(page.locator(".modal-box label", { hasText: "TASK TITLE" })).toBeVisible();
    await expect(page.locator(".modal-box button", { hasText: "SAVE TASK" })).toBeVisible();
    await expect(page.locator(".modal-box select", { hasText: /ADD ANOTHER FLEET/i })).toHaveCount(
      0
    );
    await expect(page.locator(".modal-box .oem-acc-head", { hasText: "BOEING" })).toBeVisible();
    await page.locator(".modal-box button", { hasText: "CANCEL" }).click();

    // Verify offline Crew Comms unlock displays calm message without clearing local state
    await page.click("#rail-btn-lobbies");
    await expect(page.locator("#lobbies-offline-unlock-note")).toContainText(
      "CONNECT TO INTERNET TO UNLOCK CREW COMMS"
    );
    await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#lobbies-offline-unlock-note")).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
