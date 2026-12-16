import { readFileSync } from "node:fs";
import { type Locator, type Page } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "mobile-360", width: 360, height: 800 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "landscape-844", width: 844, height: 390 },
  { name: "ipad-834", width: 834, height: 1194 }
] as const;

async function expectTouchTarget44(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(43.5);
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
}

async function expectNoHorizontalOverflow(
  page: Page,
  label: string
): Promise<void> {
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflowPx, `Unexpected horizontal overflow on ${label}`).toBeLessThanOrEqual(
    1
  );
}

test.describe("DownLock HUD Build Queue #20 — Storage Persistence, Soft-Gate, Unified downlock-backup.zip & Offline Lazy Pages", () => {
  test("verifies iPadOS Macintosh soft-gate + MDM bypass, Private Mode alert, Dark Cockpit Storage Health, risk-based backup strip + shift silence, and Two-Display themes", async ({
    browser
  }) => {
    // 1. Simulate company iPadOS Safari ("Macintosh" UA + MacIntel + maxTouchPoints = 5) in uninstalled Safari tab
    const ipadContext = await browser.newContext({
      viewport: { width: 834, height: 1194 },
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
      hasTouch: true
    });
    await ipadContext.addInitScript(() => {
      Object.defineProperty(navigator, "platform", {
        configurable: true,
        get: () => "MacIntel"
      });
      Object.defineProperty(navigator, "maxTouchPoints", {
        configurable: true,
        get: () => 5
      });
      // Simulate normal Safari quota (2 GB) and non-persisted tab
      if (navigator.storage) {
        navigator.storage.estimate = async () => ({
          usage: 4 * 1024 * 1024,
          quota: 2 * 1024 * 1024 * 1024
        });
        navigator.storage.persisted = async () => false;
        navigator.storage.persist = async () => false;
      }
      // Force browser-tab download fallback in automated Chromium so we don't hit stubless navigator.share
      Object.defineProperty(navigator, "canShare", {
        configurable: true,
        value: () => false
      });
    });

    const page = await ipadContext.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");

    // Soft-gate renders inline above Identity WITHOUT hiding #prof-last-name..#prof-station
    await expect(page.locator("#profile-install-soft-gate")).toBeVisible();
    await expect(page.locator("#profile-soft-gate-copy")).toContainText(
      /7 days/i
    );
    await expect(page.locator("#prof-last-name")).toBeVisible();
    await expect(page.locator("#prof-first-initial")).toBeVisible();
    await expect(page.locator("#prof-station")).toBeVisible();
    await expect(page.locator("#profile-quick-restore-card")).toBeVisible();

    await expectTouchTarget44(page.locator("#btn-soft-gate-install"));
    await expectTouchTarget44(page.locator("#btn-soft-gate-bypass"));
    await expectTouchTarget44(page.locator("#btn-blank-profile-restore"));

    // INSTALL FULL SCREEN APP modal displays bold iPadOS Safari container-separation warning
    await page.click("#btn-soft-gate-install");
    await expect(page.locator(".install-container-warning")).toBeVisible();
    await expect(page.locator(".install-container-warning")).toContainText(
      /separate storage/i
    );
    await page
      .locator(".modal-box button", { hasText: /DONE|CLOSE/ })
      .first()
      .click();

    // MDM bypass dismisses soft-gate cleanly and focuses #prof-last-name
    await page.click("#btn-soft-gate-bypass");
    await expect(page.locator("#profile-install-soft-gate")).toBeHidden();

    // Dark Cockpit Storage Health on Safari tab shows AMBER "SAFARI TAB — 7-DAY IDLE LIMIT"
    const healthLine = page.locator("#profile-storage-health-line");
    await expect(healthLine).toBeVisible();
    await expect(healthLine).toHaveAttribute("data-health-tone", "amber");
    await expect(healthLine).toContainText("SAFARI TAB");

    // Unlock PROFILE -> creates durable unsavedChanges > 0 on high-risk iPadOS Safari tab
    await page.fill("#prof-last-name", "garcia");
    await page.fill("#prof-first-initial", "m");
    await page.fill("#prof-station", "kdfw");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await expect(page.locator("#profile-quick-restore-card")).toBeHidden();

    // Risk-based SAVE BACKUP (.ZIP) strip appears on HOME and LIBRARY, NEVER on AIRCRAFT OVERVIEW
    await page.click("#rail-btn-home");
    await expect(page.locator("#backup-nudge-strip-home")).toBeVisible();
    await expectTouchTarget44(
      page.locator("#backup-nudge-strip-home .btn-strip-save-backup")
    );
    await expectTouchTarget44(
      page.locator("#backup-nudge-strip-home .btn-strip-dismiss-backup")
    );

    // Open an aircraft tab -> active aircraft screens stay 100% sterile (zero backup strip on OVERVIEW)
    await page.fill("#home-tail-input", "N8712L");
    await page.keyboard.press("Enter");
    await expect(page.locator("#page-overview")).toBeVisible();
    await expect(page.locator("#page-overview .backup-nudge-strip")).toHaveCount(0);

    // Lazy-load LIBRARY -> backup strip is visible on LIBRARY too; dismissing silences across HOME + LIBRARY for shift
    await page.click("#rail-btn-library");
    await expect(page.locator("#page-library")).toBeVisible();
    await expect(page.locator("#backup-nudge-strip-library")).toBeVisible();
    await page
      .locator("#backup-nudge-strip-library .btn-strip-dismiss-backup")
      .click();
    await expect(page.locator("#backup-nudge-strip-library")).toBeHidden();

    await page.click("#rail-btn-home");
    await expect(page.locator("#backup-nudge-strip-home")).toBeHidden();

    // Check Two-Display zero-overflow across all 4 viewports & DARK / LIGHT / STEALTH themes
    await page.click("#rail-btn-profile");
    for (const themeBtn of [
      "#btn-theme-dark",
      "#btn-theme-light",
      "#btn-theme-stealth"
    ]) {
      await page.click(themeBtn);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoHorizontalOverflow(
          page,
          `PROFILE_${themeBtn}@${vp.name}`
        );
      }
    }
    expect(pageErrors).toEqual([]);
    await ipadContext.close();

    // 2. Verify Private Mode (< 128 MB quota heuristic) triggers immediate RED warning & RED storage health
    const privContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      hasTouch: true
    });
    await privContext.addInitScript(() => {
      if (navigator.storage) {
        navigator.storage.estimate = async () => ({
          usage: 512 * 1024,
          quota: 64 * 1024 * 1024 // 64 MB < 128 MB threshold
        });
      }
    });
    const privPage = await privContext.newPage();
    await privPage.goto("/");
    await expect(
      privPage.locator("#profile-private-session-warning")
    ).toBeVisible();
    await expect(
      privPage.locator("#profile-storage-health-line")
    ).toHaveAttribute("data-health-tone", "red");
    await expect(
      privPage.locator("#profile-storage-health-line")
    ).toContainText("TEMPORARY / PRIVATE MODE");
    await privContext.close();
  });

  test("verifies unified downlock-backup.zip export, 700ms CLEAR LOCAL STORAGE Class 1 hold modal, Guided 1-Tap blank-PROFILE restore, fail-closed unknown schema rejection, and Airplane Mode lazy pages", async ({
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

    // Unlock CREW ACCESS once while online, then remove mock route & engage true Airplane Mode
    await page.route("**/api/crew/unlock", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          crewToken: "dl_q20_token.sig",
          groupId: "GRP_Q20",
          isGrace: false,
          graceExpiresAt: null
        })
      });
    });

    await page.goto("/");

    // 1. Complete 4-item PROFILE setup + unlock Crew Access before engaging Airplane Mode
    await page.fill("#prof-last-name", "reyes");
    await page.fill("#prof-first-initial", "k");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2000-TEST");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();
    await page.unroute("**/api/crew/unlock");

    // Wait for SW precache (including lazy chunks & backup-zip.worker) then engage Airplane Mode!
    await waitForServiceWorkerController(page);
    await context.setOffline(true);

    // 2. Lazy-load WEATHER, CREW COMMS, and LIBRARY in 100% Airplane Mode
    await page.click("#rail-btn-weather");
    await expect(page.locator("#page-weather")).toBeVisible();
    await expect(page.locator("#page-weather h1")).toContainText("WEATHER — DAL");

    // Verify CREW COMMS lazy chunk mounts cleanly in Airplane Mode when entering a station lobby
    await page.click("#rail-btn-lobbies");
    await expect(page.locator("#page-lobbies")).toBeVisible();
    await page.fill("#inp-lobbies-find", "LINE MX");
    await page.locator("#page-lobbies button", { hasText: /\+ CREATE/ }).click();
    await expect(page.locator("#page-comms")).toBeVisible();
    await expect(page.locator("#btn-comms-back-leave")).toBeVisible();
    await page.click("#btn-comms-back-leave");
    await expect(page.locator("#page-lobbies")).toBeVisible();

    await page.click("#rail-btn-library");
    await expect(page.locator("#page-library")).toBeVisible();

    // Add 1 Quick Ref Card & 1 Task inside offline lazy LIBRARY
    await page.click("#btn-lib-add-doc");
    await page
      .locator(".modal-box .mode-tab-btn", { hasText: "QUICK REF CARD" })
      .click();
    await page.fill("#inp-doc-title", "B737 APU START LIMITS");
    await page.fill(".modal-box textarea", "MAX EGT 760C CONTINUOUS");
    await page.locator(".modal-box button", { hasText: "SAVE ON DEVICE" }).click();
    await expect(
      page.locator("#page-library .doc-item-title", {
        hasText: "B737 APU START LIMITS"
      })
    ).toBeVisible();

    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-new-task");
    await page
      .locator(".modal-box input[placeholder*='IDG OIL FILTER']")
      .fill("IDG OIL FILTER SWAP");
    await page
      .locator(".modal-box input[placeholder*='P18-2 B5']")
      .fill("P6-2 B4");
    await page
      .locator(".modal-box input[placeholder*='GEN 1 CTRL']")
      .fill("GEN 1 FIELD");
    await page
      .locator(".modal-box button", { hasText: "+ ADD LOTO STEP" })
      .click();
    await page.locator(".modal-box button", { hasText: "SAVE TASK" }).click();
    await expect(
      page.locator("#page-library .doc-item-title", {
        hasText: "IDG OIL FILTER SWAP"
      })
    ).toBeVisible();

    // 3. Export unified fixed-filename downlock-backup.zip from PROFILE -> LOCAL WORKSPACE in Airplane Mode
    await page.click("#rail-btn-profile");
    await expectTouchTarget44(page.locator("#btn-save-full-backup-zip"));
    const downloadPromise = page.waitForEvent("download");
    await page.click("#btn-save-full-backup-zip");
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("downlock-backup.zip");
    const zipPath = await download.path();
    expect(zipPath).toBeTruthy();
    const rawZipBytes = new Uint8Array(readFileSync(zipPath!));

    // Verify COPY DIAGNOSTICS moved into FEEDBACK & SUPPORT and includes DISPLAY_MODE, STORAGE_PERSISTED, USED_MB, and LAST_BACKUP_DAYS_AGO
    await expect(
      page.locator("#page-profile button", { hasText: "COPY DIAGNOSTICS" })
    ).toHaveCount(0);
    await page
      .locator("#page-profile button", { hasText: "FEEDBACK & SUPPORT" })
      .click();
    await page.click("#btn-feedback-copy-diagnostics");
    const diagDialog = page.locator(".modal-box", {
      hasText: "DIAGNOSTICS REPORT"
    });
    await expect(diagDialog).toBeVisible();
    await expect(diagDialog).toContainText("DISPLAY_MODE:");
    await expect(diagDialog).toContainText("STORAGE_PERSISTED:");
    await expect(diagDialog).toContainText("USED_MB:");
    await expect(diagDialog).toContainText("LAST_BACKUP_DAYS_AGO: 0");
    await diagDialog.locator(".modal-close-x").click();
    await expect(diagDialog).toHaveCount(0);
    await page.click("#btn-feedback-back-profile");

    // 4. Verify 700ms CLEAR LOCAL STORAGE hold guard & Class 1 confirmation modal (closeOnBackdrop: false)
    const clearBtn = page.locator("#btn-clear-storage");
    await clearBtn.scrollIntoViewIfNeeded();
    await expectTouchTarget44(clearBtn);

    // Short < 700ms click does NOT open the destructive modal
    await clearBtn.click({ delay: 80 });
    await expect(
      page.locator('[data-modal-id="clear-local-storage-modal"]')
    ).toHaveCount(0);
    await expect(page.locator("#downlock-toast")).toContainText(
      "PRESS & HOLD TO CLEAR STORAGE"
    );

    // Steady >= 700ms hold opens Class 1 modal with exact counts & EXPORT FULL BACKUP FIRST
    const clearBox = (await clearBtn.boundingBox())!;
    await page.mouse.move(
      clearBox.x + clearBox.width / 2,
      clearBox.y + clearBox.height / 2
    );
    await page.mouse.down();
    await page.waitForTimeout(820);
    await page.mouse.up();

    const clearOverlay = page.locator(
      '[data-modal-id="clear-local-storage-modal"]'
    );
    await expect(clearOverlay).toBeVisible();
    await expect(clearOverlay).toContainText("1"); // 1 DOC & 1 TASK
    await expect(clearOverlay).toContainText("ACTIVE"); // CREW ACCESS: ACTIVE
    await expect(
      clearOverlay.locator("#btn-clear-modal-export-first")
    ).toBeVisible();

    // Backdrop click on Class 1 modal MUST NOT dismiss it
    await clearOverlay.click({ position: { x: 4, y: 4 } });
    await expect(clearOverlay).toBeVisible();

    // Confirm ERASE LOCAL STORAGE -> resets to blank locked PROFILE in Airplane Mode
    await clearOverlay.locator("#btn-clear-modal-erase").click();
    await expect(page.locator("body")).toHaveClass(/profile-locked/);
    await expect(page.locator("#btn-blank-profile-restore")).toBeVisible();

    // 5. Guided 1-Tap Restore from blank PROFILE using downlock-backup.zip
    const [chooser1] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-blank-profile-restore")
    ]);
    await chooser1.setFiles({
      name: "downlock-backup.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(rawZipBytes)
    });

    // BACKUP PREVIEW MODAL displays exact verified identity & counts
    await expect(page.locator("#backup-preview-summary")).toContainText(
      "REYES K"
    );
    await expect(page.locator("#backup-preview-summary")).toContainText(
      "1 DOCS"
    );
    await expect(page.locator("#backup-preview-summary")).toContainText(
      "1 TASKS"
    );
    await expectTouchTarget44(page.locator("#btn-restore-my-workspace"));
    await page.click("#btn-restore-my-workspace");

    // Completion stage offers RESTORE CREW / PASS ACCESS + DONE — GO TO HOME and unlocks directly to HOME
    await expect(page.locator("#backup-restore-complete-banner")).toContainText(
      "1 DOCS • 1 TASKS"
    );
    await expect(page.locator("#btn-post-restore-crew-access")).toBeVisible();
    await expectTouchTarget44(page.locator("#btn-post-restore-go-home"));
    await page.click("#btn-post-restore-go-home");

    await expect(page.locator("#page-home")).toBeVisible();
    await expect(page.locator("body")).not.toHaveClass(/profile-locked/);
    await expect(page.locator("#rail-station-badge")).toHaveText("DAL");

    // 6. Clean-slate schema enforcement: unknown/retired backup schemas fail closed without altering device state
    const unzipped = unzipSync(rawZipBytes);
    const badManifest = JSON.parse(
      strFromU8(unzipped["manifest.json"]!)
    ) as Record<string, unknown>;
    badManifest.schema = "unsupported_backup_zip_v0";
    const badWs = JSON.parse(
      strFromU8(unzipped["workspace.json"]!)
    ) as Record<string, unknown>;
    badWs.schema = "unsupported_workspace_v0";
    const badZipBytes = zipSync({
      ...unzipped,
      "manifest.json": strToU8(JSON.stringify(badManifest)),
      "workspace.json": strToU8(JSON.stringify(badWs))
    });

    await page.click("#rail-btn-profile");
    const [chooser2] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-workspace-restore-backup")
    ]);
    await chooser2.setFiles({
      name: "invalid-schema-backup.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(badZipBytes)
    });
    const damagedModal = page.locator('[data-modal-id="backup-damaged-error-modal"]');
    await expect(damagedModal).toBeVisible();
    await expect(damagedModal).toContainText("NOTHING ON THIS DEVICE WAS CHANGED.");
    await damagedModal.locator(".modal-actions button", { hasText: "CLOSE" }).click();
    await expect(damagedModal).toHaveCount(0);

    expect(externalRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
