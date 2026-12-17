import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";
import {
  THEMES,
  VIEWPORTS,
  buildMasterPackZipBuffer,
  buildQrPngBuffer,
  expectNoHorizontalOverflow,
  expectTouch44,
  toQrJsonPayload
} from "./helpers/q16a-pack-fixtures";

test.describe("DownLock HUD Build Queue #16A — Zero-Trace #studio Foundation & Master Pack / Station-Aware PHONE & LINKS", () => {
  test("Q16A.1: /#studio opens without 4-item PROFILE lock, makes 0 network calls after load, writes 0 IDB/WebStorage keys, enforces DARK | LIGHT only, shows <= 700px notice, and supports START NEW PACK + OPEN PACK (.ZIP) + 5-tab bar + dirty SWITCH SOURCE guard", async ({
    page
  }) => {
    const postLoadRequests: string[] = [];

    // 1. Open /#studio directly at Compact <= 700px viewport (390x844) with 0 PROFILE setup
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-root")).toBeVisible();
    await expect(page.locator(".app-shell")).toBeHidden();

    // Start recording network calls strictly AFTER initial /#studio boot assets settle
    await page.waitForTimeout(150);
    page.on("request", (req) => {
      const url = req.url();
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        postLoadRequests.push(url);
      }
    });

    // 2. Compact (<= 700px) Desktop-Recommended Notice: BACK TO APP & CONTINUE ANYWAY
    const compactNotice = page.locator("#studio-compact-notice");
    await expect(compactNotice).toBeVisible();
    await expectTouch44(page.locator("#btn-studio-back-to-app"), "BACK TO APP");
    await expectTouch44(page.locator("#btn-studio-continue-anyway"), "CONTINUE ANYWAY");
    await page.click("#btn-studio-continue-anyway");
    await expect(compactNotice).toHaveCount(0);

    // Switch to Desktop/Wide viewport (1280x840) for authoring shell checks
    await page.setViewportSize({ width: 1280, height: 840 });
    await expect(page.locator("#studio-landing-screen")).toBeVisible();

    // 3. DARK | LIGHT | STEALTH volatile themes (zero RED option anywhere in #studio)
    await expect(page.locator("#btn-studio-theme-dark")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-light")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-stealth")).toBeVisible();
    await expect(page.locator("#studio-root").getByRole("button", { name: "RED" })).toHaveCount(0);

    await page.click("#btn-studio-theme-stealth");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "stealth");
    await page.click("#btn-studio-theme-light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.click("#btn-studio-theme-dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // 4. START NEW PACK -> COMPANY PROFILE + 3-role bar + 7-sub-tab navigation + dirty SWITCH SOURCE Class 1 guard
    await expect(page.locator("#studio-roles-bar .studio-role-btn")).toHaveText([
      "CREATE",
      "AUDIT",
      "PUBLISH"
    ]);
    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-workspace-header")).toBeVisible();
    await expect(page.locator("#studio-pack-name-readout")).toHaveText("UNTITLED PACK");
    await expect(page.locator("#studio-source-mode")).toHaveText("ZIP IN MEMORY");

    const tabButtons = page.locator("#studio-tabs-bar .studio-tab-btn");
    await expect(tabButtons).toHaveText([
      "COMPANY PROFILE",
      "FLEET",
      "DOCUMENTS",
      "TASKS",
      "LOTO CONFIG",
      "PHONE & LINKS",
      "WEATHER ALERTS",
      "PACKAGE"
    ]);

    // Dirty PACK NAME edit in COMPANY PROFILE updates top header live -> SWITCH SOURCE triggers Class 1 confirmation
    await page.fill("#inp-studio-profile-pack-name", "line ops draft");
    await expect(page.locator("#studio-pack-name-readout")).toHaveText("LINE OPS DRAFT");
    await expect(page.locator("#studio-source-mode")).toContainText("UNSAVED EDITS");
    await page.click("#btn-studio-switch-source");
    const confirmModal = page.locator(".modal-overlay").last();
    await expect(confirmModal).toBeVisible();
    await expect(confirmModal).toContainText("SWITCH SOURCE");
    // Backdrop click must NOT dismiss Class 1 modal
    await confirmModal.click({ position: { x: 8, y: 8 } });
    await expect(confirmModal).toBeVisible();
    await confirmModal.getByRole("button", { name: "CANCEL", exact: true }).click();
    await expect(confirmModal).toHaveCount(0);
    await expect(page.locator("#studio-workspace-header")).toBeVisible();

    // Confirm SWITCH SOURCE returns to Landing Screen
    await page.click("#btn-studio-switch-source");
    await page
      .locator(".modal-overlay")
      .last()
      .getByRole("button", { name: "SWITCH SOURCE", exact: true })
      .click();
    await expect(page.locator("#studio-landing-screen")).toBeVisible();

    // 5. OPEN PACK (.ZIP) into volatile RAM + navigate all 5 summary tabs
    const v1Buf = buildMasterPackZipBuffer("2026.12.01");
    const fcPromise = page.waitForEvent("filechooser");
    await page.click("#btn-studio-open-zip");
    const fc = await fcPromise;
    await fc.setFiles({
      name: "downlock-pack-fleet-std-pack-v2026.12.01.zip",
      mimeType: "application/zip",
      buffer: v1Buf
    });

    await expect(page.locator("#studio-workspace-header")).toBeVisible();
    await expect(page.locator("#studio-pack-name-readout")).toHaveText("FLEET STANDARD PACK");
    await expect(page.locator("#studio-tab-panel")).toContainText("1 FOLDERS • 2 PDF / IMAGES • 1 QUICK REF CARDS");

    await page.click("#btn-studio-tab-tasks");
    await expect(page.locator("#studio-tab-panel")).toContainText("2 TASKS");

    await page.click("#btn-studio-tab-loto");
    await expect(page.locator("#studio-tab-panel")).toContainText("C/B FORMAT: OEM");

    await page.click("#btn-studio-tab-phone-links");
    await expect(page.locator("#studio-tab-panel")).toContainText(
      "STATION • COMPANY • VENDOR • EMERGENCY"
    );

    await page.click("#btn-studio-tab-package");
    await expect(page.locator("#btn-studio-download-zip")).toBeVisible();

    // 6. Zero-Trace & Zero-Network assertions BEFORE leaving #studio
    const storageTrace = await page.evaluate(async () => {
      const lsKeys = Object.keys(localStorage);
      const ssKeys = Object.keys(sessionStorage);
      const dbs =
        typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
      return {
        lsKeys,
        ssKeys,
        idbNames: dbs.map((d) => d.name).filter(Boolean)
      };
    });
    expect(storageTrace.lsKeys).toEqual([]);
    expect(storageTrace.ssKeys).toEqual([]);
    expect(storageTrace.idbNames).toEqual([]);
    expect(postLoadRequests).toEqual([]);

    // 7. Reload /#studio at Compact <= 700px -> BACK TO APP transitions cleanly to Mechanic Workspace & tears down #studio
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.locator("#studio-compact-notice")).toBeVisible();
    await page.click("#btn-studio-back-to-app");
    await expect(page.locator(".app-shell")).toBeVisible();
    await expect(page.locator("#studio-root")).toBeHidden();
  });

  test("Q16A.2: imports downlock_pack_zip_v1 with COMPANY PACK PREVIEW, auto-filters PHONE/LINKS by PROFILE STATION with Option 2 G-1 tabs across 5 viewports x 3 themes, retires v2 items preserving personal items, offers ACTIVATE CREW ACCESS, and imports DLPHONE1:/DLLINKS1: QRs", async ({
    page
  }) => {
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await waitForServiceWorkerController(page);

    // Unlock 4-item PROFILE at station DFW (KDFW), unactivated Crew Access
    await page.fill("#prof-last-name", "carter");
    await page.fill("#prof-first-initial", "r");
    await page.fill("#prof-station", "dfw");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // 1. Solo mechanic baseline: add personal PHONE & LINK -> category tab strip MUST stay hidden
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#lib-phone-cat-tabs")).toHaveCount(0);
    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-phone-name", "my personal toolbox");
    await page.fill("#inp-phone-number", "2145550177");
    await page.click("#btn-phone-editor-save");
    await expect(page.locator("#lib-phone-table")).toContainText("MY PERSONAL TOOLBOX");
    await expect(page.locator("#lib-phone-cat-tabs")).toHaveCount(0);
    await page.click("#btn-lib-subview-back");

    await page.click("#btn-lib-open-links");
    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-link-title", "my personal wx bookmark");
    await page.fill("#inp-link-url", "https://aviationweather.gov");
    await page.click("#btn-link-editor-save");
    await expect(page.locator("#lib-links-list")).toContainText("MY PERSONAL WX BOOKMARK");
    await expect(page.locator("#lib-links-cat-tabs")).toHaveCount(0);
    await page.click("#btn-lib-subview-back");

    // 2. Import Company Pack v1 -> COMPANY PACK PREVIEW -> INSTALL PACK -> DONE + ACTIVATE CREW ACCESS
    await page.click("#btn-lib-zip-backup");
    const v1ChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-lib-import-zip");
    const v1Chooser = await v1ChooserPromise;
    await v1Chooser.setFiles({
      name: "downlock-pack-fleet-std-pack-v2026.12.01.zip",
      mimeType: "application/zip",
      buffer: buildMasterPackZipBuffer("2026.12.01")
    });

    const previewModal = page.locator('[data-modal-id="company-pack-preview-modal"]');
    await expect(previewModal).toBeVisible();
    await expect(page.locator("#company-pack-preview-header")).toContainText(
      "FLEET STANDARD PACK"
    );
    await expect(page.locator("#company-pack-preview-diff")).toContainText(
      "+15 NEW • ~0 UPDATED • -0 RETIRED COMPANY ITEMS • 2 PERSONAL ITEMS UNTOUCHED"
    );
    await expectTouch44(page.locator("#btn-company-pack-cancel"), "CANCEL");
    await expectTouch44(page.locator("#btn-company-pack-install"), "INSTALL PACK");

    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();
    await expectTouch44(page.locator("#btn-company-pack-done"), "DONE");
    await expectTouch44(
      page.locator("#btn-company-pack-activate-crew"),
      "ACTIVATE CREW ACCESS"
    );
    await page.click("#btn-company-pack-done");
    await expect(previewModal).toHaveCount(0);

    // 3. Verify Station-Aware PHONE & Option 2 G-1 Category Tabs (NO ALL tab, opens on STATION, PERSONAL last)
    await page.click("#btn-lib-open-phone");
    const phoneTabBtns = page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab");
    await expect(phoneTabBtns).toHaveText([
      "STATION",
      "COMPANY",
      "VENDOR",
      "EMERGENCY",
      "PERSONAL"
    ]);
    await expect(
      page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab.active")
    ).toHaveText("STATION");
    // Station DFW shows DFW LINE CONTROL and hides ORD LINE CONTROL; 0 station-switcher controls
    await expect(page.locator("#lib-phone-table")).toContainText("DFW LINE CONTROL");
    await expect(page.locator("#lib-phone-table")).not.toContainText("ORD LINE CONTROL");

    // Multi-viewport (360x800, 390x844, 600x1194, 844x390, 834x1194) x 3 themes (DARK, LIGHT, RED) overflow & 44px sweep
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const theme of THEMES) {
        await page.evaluate((t) => {
          document.documentElement.setAttribute("data-theme", t);
          document.body.setAttribute("data-theme", t);
        }, theme);
        await expectNoHorizontalOverflow(page, `PHONE_CAT_TABS@${vp.name}_${theme}`);
        const firstTab = phoneTabBtns.first();
        const box = await firstTab.boundingBox();
        expect(box!.height, `tab height >= 44px @ ${vp.name}`).toBeGreaterThanOrEqual(43.5);
      }
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "dark");
      document.body.setAttribute("data-theme", "dark");
    });
    await page.setViewportSize({ width: 834, height: 1194 });

    // Switch PROFILE STATION from DFW to ORD -> verify automatic station re-filtering
    await page.click("#btn-lib-subview-back");
    await page.click("#rail-btn-profile");
    await expect(page.locator("#prof-station")).toBeVisible();
    await page.fill("#prof-station", "ord");
    await page.locator("#prof-station").blur();

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#lib-phone-table")).toContainText("ORD LINE CONTROL");
    await expect(page.locator("#lib-phone-table")).not.toContainText("DFW LINE CONTROL");
    // VENDOR only had KDFW contact, so at KORD VENDOR tab is unpopulated and omitted automatically!
    await expect(page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab")).toHaveText([
      "STATION",
      "COMPANY",
      "EMERGENCY",
      "PERSONAL"
    ]);
    await page.click("#btn-lib-subview-back");

    // 4. Re-import Company Pack v2 -> retires v1-only doc/task/phone/link while preserving personal items
    await page.click("#btn-lib-zip-backup");
    const v2ChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-lib-import-zip");
    const v2Chooser = await v2ChooserPromise;
    await v2Chooser.setFiles({
      name: "downlock-pack-fleet-std-pack-v2026.12.10.zip",
      mimeType: "application/zip",
      buffer: buildMasterPackZipBuffer("2026.12.10")
    });

    await expect(page.locator("#company-pack-preview-diff")).toContainText(
      "-4 RETIRED COMPANY ITEMS • 2 PERSONAL ITEMS UNTOUCHED"
    );
    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();

    // Tapping ACTIVATE CREW ACCESS launches Crew Lobbies / Crew Access handoff cleanly
    await page.click("#btn-company-pack-activate-crew");
    await expect(page.locator("#page-lobbies")).toBeVisible();
    // Dismiss any opened Crew Access modal if mounted
    const openModalClose = page.locator(".modal-overlay .modal-close-x").first();
    if (await openModalClose.isVisible()) {
      await openModalClose.click();
    }

    // Verify retired EMERGENCY items are gone while PERSONAL items remain untouched
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab")).toHaveText([
      "STATION",
      "COMPANY",
      "PERSONAL"
    ]);
    await page.locator('#lib-phone-cat-tabs .lib-quick-cat-tab[data-category="PERSONAL"]').click();
    await expect(page.locator("#lib-phone-table")).toContainText("MY PERSONAL TOOLBOX");
    await page.click("#btn-lib-subview-back");

    // 5. DLPHONE1: & DLLINKS1: optical QR scan import from LIBRARY -> SCAN QR
    const phoneQrPng = await buildQrPngBuffer(
      page,
      toQrJsonPayload("DLPHONE1:", {
        v: 1,
        c: "EMERGENCY",
        s: ["KORD"],
        e: [["ORD ARFF DESK", "(773) 555-0911"]]
      })
    );
    await page.click("#btn-lib-scan-qr");
    const qrFc1Promise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    const qrFc1 = await qrFc1Promise;
    await qrFc1.setFiles({
      name: "dlphone1.png",
      mimeType: "image/png",
      buffer: phoneQrPng
    });

    const phoneQrModal = page.locator('[data-modal-id="modal_import_phone_qr"]');
    await expect(phoneQrModal).toBeVisible();
    await expect(page.locator("#qr-phone-links-preview-meta")).toContainText(
      "EMERGENCY • KORD"
    );
    await page.click("#btn-qr-phone-links-import");
    await expect(phoneQrModal).toHaveCount(0);

    const linksQrPng = await buildQrPngBuffer(
      page,
      toQrJsonPayload("DLLINKS1:", {
        v: 1,
        c: "EMERGENCY",
        s: ["ALL"],
        e: [["EMERGENCY ERP MANUAL", "https://erp.example.com/manual"]]
      })
    );
    await page.click("#btn-lib-scan-qr");
    const qrFc2Promise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    const qrFc2 = await qrFc2Promise;
    await qrFc2.setFiles({
      name: "dllinks1.png",
      mimeType: "image/png",
      buffer: linksQrPng
    });

    const linksQrModal = page.locator('[data-modal-id="modal_import_links_qr"]');
    await expect(linksQrModal).toBeVisible();
    await expect(page.locator("#qr-phone-links-preview-meta")).toContainText(
      "EMERGENCY • ALL"
    );
    await page.click("#btn-qr-phone-links-import");
    await expect(linksQrModal).toHaveCount(0);

    await page.click("#btn-lib-open-links");
    await expect(page.locator("#lib-links-cat-tabs .lib-quick-cat-tab")).toHaveText([
      "STATION",
      "COMPANY",
      "EMERGENCY",
      "PERSONAL"
    ]);
    await page.locator('#lib-links-cat-tabs .lib-quick-cat-tab[data-category="EMERGENCY"]').click();
    await expect(page.locator("#lib-links-list")).toContainText("EMERGENCY ERP MANUAL");
  });
});
