import { readFile } from "node:fs/promises";
import { expect, test, waitForServiceWorkerController } from "./helpers/q24-api-mocks";
import { authorMetroLineV1PackInStudio } from "./helpers/q16b-studio-authoring";

test.describe("DownLock HUD Build Queue #16B — Library Studio (#studio) Workbench, Compiler, Flyer & Mechanic Round-Trip", () => {
  test("authors full v1 Company Master Pack in /#studio (2-level folders, auto-link preview, custom LOTO->Task wiring, CSV BULK IMPORT, volatile Step 2 flyer, 0 trace/0 network/0 tokens), imports into DownLock HUD at KDFW, then retires items in v2 leaving personal items 100% untouched", async ({
    page
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const studioTracker = { record: false, requests: [] as string[] };
    page.on("request", (req) => {
      if (!studioTracker.record) return;
      const url = req.url();
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        studioTracker.requests.push(url);
      }
    });

    // PHASE 1: AUTHOR COMPLETE V1 MASTER PACK IN /#studio
    const v1ZipBuffer = await authorMetroLineV1PackInStudio(page, studioTracker);

    // =========================================================================
    // PHASE 2: IMPORT V1 .ZIP INTO DOWNLOCK HUD MECHANIC WORKSPACE (KDFW)
    // =========================================================================
    studioTracker.record = false;
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await waitForServiceWorkerController(page);

    await page.fill("#prof-last-name", "carter");
    await page.fill("#prof-first-initial", "r");
    await page.fill("#prof-station", "dfw");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // Create 1 personal Quick Ref Card + 1 personal Phone entry
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-add-doc");
    const docModal = page.locator(".modal-overlay").last();
    await docModal
      .getByRole("button", { name: "QUICK REF CARD", exact: true })
      .click();
    await page.fill("#inp-doc-title", "my personal torque card");
    await docModal
      .locator("textarea")
      .first()
      .fill("PERSONAL B-NUT TORQUE REFERENCE");
    await docModal
      .getByRole("button", { name: "SAVE ON DEVICE", exact: true })
      .click();
    await expect(page.locator("#page-library")).toContainText(
      "MY PERSONAL TORQUE CARD"
    );

    await page.click("#btn-lib-open-phone");
    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-phone-name", "my personal toolbox");
    await page.fill("#inp-phone-number", "2145550188");
    await page.click("#btn-phone-editor-save");
    await page.click("#btn-lib-subview-back");

    // Import compiled v1 .zip via COMPANY PACK PREVIEW -> INSTALL PACK -> DONE
    await page.click("#btn-lib-zip-backup");
    const importV1ChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-lib-import-zip");
    const importV1Chooser = await importV1ChooserPromise;
    await importV1Chooser.setFiles({
      name: "downlock-pack-metro-line-std-v2026.12.01.zip",
      mimeType: "application/zip",
      buffer: v1ZipBuffer
    });

    await expect(
      page.locator('[data-modal-id="company-pack-preview-modal"]')
    ).toBeVisible();
    await expect(page.locator("#company-pack-preview-header")).toContainText(
      "METRO LINE STANDARDS"
    );
    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();
    await page.click("#btn-company-pack-done");

    // Verify authored Folders, Documents, Tasks, Custom LOTO Config, and KDFW-filtered PHONE/LINKS
    await expect(page.locator("#page-library")).toContainText("LINE STANDARDS");
    await expect(page.locator("#page-library")).toContainText(
      "TEMP WINTER BULLETIN"
    );
    await expect(page.locator("#page-library")).toContainText(
      "MY PERSONAL TORQUE CARD"
    );

    // Drill into 2-level folder LINE STANDARDS -> HYDRAULICS -> HYD ZERO PSI CARD
    await page
      .locator("#page-library")
      .getByText("LINE STANDARDS", { exact: false })
      .first()
      .click();
    await expect(page.locator("#page-library")).toContainText("HYDRAULICS");
    await page
      .locator("#page-library")
      .getByText("HYDRAULICS", { exact: false })
      .first()
      .click();
    await expect(page.locator("#page-library")).toContainText(
      "HYD ZERO PSI CARD"
    );

    // Check TASKS tab & LOTO CONFIG modal in mechanic workspace
    await page.click("#btn-lib-tab-tasks");
    await expect(page.locator("#page-library")).toContainText(
      "TEMP DEICE WALKAROUND"
    );
    await page
      .locator("#page-library")
      .getByText("29 HYD", { exact: false })
      .first()
      .click();
    await expect(page.locator("#page-library")).toContainText(
      "B737 HYD ISOLATION"
    );

    await page.locator(".lib-tasks-cfg-btn").click();
    const mechLotoModal = page.locator(".modal-overlay").last();
    await expect(mechLotoModal).toContainText("HYD COLLAR");
    await mechLotoModal.locator(".modal-close-x").click();
    await expect(mechLotoModal).toHaveCount(0);

    // Check KDFW-filtered Option 2 G-1 PHONE tabs (STATION, COMPANY, EMERGENCY, PERSONAL; ORD hidden)
    await page.click("#btn-lib-open-phone");
    await expect(
      page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab")
    ).toHaveText(["STATION", "COMPANY", "EMERGENCY", "PERSONAL"]);
    await expect(page.locator("#lib-phone-table")).toContainText(
      "DFW LINE DESK"
    );
    await expect(page.locator("#lib-phone-table")).not.toContainText(
      "ORD LINE DESK"
    );
    await page.click("#btn-lib-subview-back");

    // Check LINKS tabs at KDFW (STATION, COMPANY)
    await page.click("#btn-lib-open-links");
    await expect(
      page.locator("#lib-links-cat-tabs .lib-quick-cat-tab")
    ).toHaveText(["STATION", "COMPANY"]);
    await expect(page.locator("#lib-links-list")).toContainText(
      "DFW GATE PORTAL"
    );
    await expect(page.locator("#lib-links-list")).not.toContainText(
      "ORD GATE PORTAL"
    );
    await page.click("#btn-lib-subview-back");

    // Verify custom LOTO Action Type ("HYD COLLAR") & Door ("FWD E/E ACCESS DOOR") merged into LOTO config store
    const mergedLotoSummary = await page.evaluate(async () => {
      return new Promise<{ types: string[]; doors: string[] }>(
        (resolve, reject) => {
          const req = indexedDB.open("downlock_db_v1");
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction("loto_config", "readonly");
            const getReq = tx.objectStore("loto_config").get("singleton");
            getReq.onsuccess = () => {
              const rec = getReq.result as {
                lotoTypes?: { label: string }[];
                doorDefinitions?: { label: string }[];
              };
              db.close();
              resolve({
                types: (rec?.lotoTypes ?? []).map((t) => t.label),
                doors: (rec?.doorDefinitions ?? []).map((d) => d.label)
              });
            };
          };
        }
      );
    });
    expect(mergedLotoSummary.types).toContain("HYD COLLAR");
    expect(mergedLotoSummary.doors).toContain("FWD E/E ACCESS DOOR");

    // =========================================================================
    // PHASE 3: RETURN TO /#studio, RETIRE 1 DOC + 1 TASK + 1 PHONE, COMPILE V2
    // =========================================================================
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-landing-screen")).toBeVisible();
    await page.waitForTimeout(150);
    studioTracker.record = true;

    const openV1ChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-studio-open-zip");
    const openV1Chooser = await openV1ChooserPromise;
    await openV1Chooser.setFiles({
      name: "downlock-pack-metro-line-std-v2026.12.01.zip",
      mimeType: "application/zip",
      buffer: v1ZipBuffer
    });
    await expect(page.locator("#studio-workspace-header")).toBeVisible();

    // Retire 1 Document ("TEMP WINTER BULLETIN")
    await page
      .locator("#studio-docs-list .studio-select-row", {
        hasText: "TEMP WINTER BULLETIN"
      })
      .click();
    await page.click("#btn-studio-doc-delete");
    await page
      .locator(".modal-overlay")
      .last()
      .getByRole("button", { name: "DELETE DOCUMENT", exact: true })
      .click();
    await expect(page.locator("#studio-docs-list")).not.toContainText(
      "TEMP WINTER BULLETIN"
    );

    // Retire 1 Task ("TEMP DEICE WALKAROUND")
    await page.click("#btn-studio-tab-tasks");
    await page
      .locator("#studio-tasks-list .studio-select-row", {
        hasText: "TEMP DEICE WALKAROUND"
      })
      .click();
    await page.click("#btn-studio-task-delete");
    await page
      .locator(".modal-overlay")
      .last()
      .getByRole("button", { name: "DELETE TASK", exact: true })
      .click();
    await expect(page.locator("#studio-tasks-list")).not.toContainText(
      "TEMP DEICE WALKAROUND"
    );

    // Retire 1 Phone Contact ("TEMP HAZMAT HOTLINE")
    await page.click("#btn-studio-tab-phone-links");
    await page
      .locator("#studio-phone-list .studio-list-row", {
        hasText: "TEMP HAZMAT HOTLINE"
      })
      .getByRole("button", { name: "DELETE", exact: true })
      .click();
    await page
      .locator(".modal-overlay")
      .last()
      .getByRole("button", { name: "DELETE CONTACT", exact: true })
      .click();
    await expect(page.locator("#studio-phone-list")).not.toContainText(
      "TEMP HAZMAT HOTLINE"
    );

    // Compile v2 .zip in PACKAGE
    await page.click("#btn-studio-tab-package");
    await page.fill("#inp-studio-pack-version", "2026.12.02");
    const v2DownloadPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    const v2Download = await v2DownloadPromise;
    expect(v2Download.suggestedFilename()).toBe(
      "downlock-pack-metro-line-std-v2026.12.02.zip"
    );
    const v2ZipBuffer = await readFile((await v2Download.path())!);
    expect(studioTracker.requests).toEqual([]);

    // =========================================================================
    // PHASE 4: RE-IMPORT V2 .ZIP & ASSERT RETIRED ITEMS GONE + PERSONAL INTACT
    // =========================================================================
    studioTracker.record = false;
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await waitForServiceWorkerController(page);

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-zip-backup");
    const importV2ChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-lib-import-zip");
    const importV2Chooser = await importV2ChooserPromise;
    await importV2Chooser.setFiles({
      name: "downlock-pack-metro-line-std-v2026.12.02.zip",
      mimeType: "application/zip",
      buffer: v2ZipBuffer
    });

    await expect(page.locator("#company-pack-preview-diff")).toContainText(
      "-3 RETIRED COMPANY ITEMS • 2 PERSONAL ITEMS UNTOUCHED"
    );
    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();
    await page.click("#btn-company-pack-done");

    // Root LIBRARY: retired PDF gone, personal Quick Ref Card untouched
    await expect(page.locator("#page-library")).not.toContainText(
      "TEMP WINTER BULLETIN"
    );
    await expect(page.locator("#page-library")).toContainText(
      "MY PERSONAL TORQUE CARD"
    );

    // TASKS: retired task gone, B737 HYD ISOLATION retained
    await page.click("#btn-lib-tab-tasks");
    await page
      .locator("#page-library")
      .getByText("29 HYD", { exact: false })
      .first()
      .click();
    await expect(page.locator("#page-library")).toContainText(
      "B737 HYD ISOLATION"
    );
    await expect(page.locator("#page-library")).not.toContainText(
      "TEMP DEICE WALKAROUND"
    );

    // PHONE: retired EMERGENCY contact gone (EMERGENCY tab auto-hidden), PERSONAL contact untouched
    await page.click("#btn-lib-open-phone");
    await expect(
      page.locator("#lib-phone-cat-tabs .lib-quick-cat-tab")
    ).toHaveText(["STATION", "COMPANY", "PERSONAL"]);
    await page
      .locator('#lib-phone-cat-tabs .lib-quick-cat-tab[data-category="PERSONAL"]')
      .click();
    await expect(page.locator("#lib-phone-table")).toContainText(
      "MY PERSONAL TOOLBOX"
    );

    expect(pageErrors).toEqual([]);
  });
});
