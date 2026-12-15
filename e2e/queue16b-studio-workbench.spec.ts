import { readFile } from "node:fs/promises";
import { strFromU8, strToU8, unzipSync } from "fflate";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

function buildValidDlCrew1Payload(): string {
  const payload = {
    k: "dl_eyJhbGciOiJFUzI1NiJ9.eyJnIjoiS0RGV19MSU5FIiwicyI6IkRGVyJ9",
    g: "KDFW_LINE",
    s: "DFW"
  };
  const b64Url = Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `DLCREW1:J:${b64Url}`;
}

test.describe("DownLock HUD Build Queue #16B — Library Studio (#studio) Workbench, Compiler, Flyer & Mechanic Round-Trip", () => {
  test("authors full v1 Company Master Pack in /#studio (2-level folders, auto-link preview, custom LOTO->Task wiring, CSV BULK IMPORT, volatile Step 2 flyer, 0 trace/0 network/0 tokens), imports into DownLock HUD at KDFW, then retires items in v2 leaving personal items 100% untouched", async ({
    page
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const studioPostLoadRequests: string[] = [];
    let recordStudioRequests = false;
    page.on("request", (req) => {
      if (!recordStudioRequests) return;
      const url = req.url();
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        studioPostLoadRequests.push(url);
      }
    });

    // PHASE 1: AUTHOR COMPLETE V1 MASTER PACK IN /#studio
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-root")).toBeVisible();
    await page.waitForTimeout(150);
    recordStudioRequests = true;

    // DARK | LIGHT | STEALTH parity (0 RED)
    await expect(page.locator("#btn-studio-theme-dark")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-light")).toBeVisible();
    await expect(page.locator("#btn-studio-theme-stealth")).toBeVisible();
    await expect(page.locator("#studio-root").getByRole("button", { name: "RED" })).toHaveCount(0);

    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-workspace-header")).toBeVisible();
    await page.fill("#inp-studio-profile-pack-name", "metro line standards");
    await page.fill("#inp-studio-profile-pack-id", "metro-line-std");
    await page.locator("#inp-studio-profile-pack-id").dispatchEvent("change");
    await page.click("#btn-studio-tab-documents");

    // 1A. DOCUMENTS: 2-level folder tree (depth-2 hides + NEW FOLDER), Quick Ref Card auto-link preview & DLDOC1: QR, plus v1-only PDF
    await page.click("#btn-studio-new-folder");
    await page.fill("#inp-studio-folder-name", "line standards");
    await page.click("#btn-studio-folder-save");
    await expect(page.locator("#studio-folder-tree")).toContainText(
      "LINE STANDARDS"
    );

    // Inside depth-1 folder "LINE STANDARDS", create depth-2 subfolder "HYDRAULICS"
    await expect(page.locator("#btn-studio-new-folder")).toBeVisible();
    await page.click("#btn-studio-new-folder");
    await page.fill("#inp-studio-folder-name", "hydraulics");
    await page.click("#btn-studio-folder-save");
    await expect(page.locator("#studio-folder-tree")).toContainText(
      "› HYDRAULICS"
    );
    // Strict 2-level folder depth cap: + NEW FOLDER hidden inside depth-2 subfolder
    await expect(page.locator("#btn-studio-new-folder")).toHaveCount(0);

    // Create Quick Ref Card inside depth-2 subfolder
    await page.click("#btn-studio-new-card");
    await page.fill("#inp-studio-doc-title", "hyd zero psi card");
    await page.selectOption("#sel-studio-doc-ata", "29 HYD");
    await page.fill(
      "#inp-studio-card-body",
      "CALL LINE DESK (972) 555-0110 OR CHECK https://drs.faa.gov/hyd BEFORE OPENING LINES."
    );

    // Verify live non-navigating Auto-Link Preview chips (<span>, 0 <a> tags, 0 network navigation on click)
    const previewChips = page.locator(
      "#studio-card-autolink-preview .studio-autolink-chip"
    );
    await expect(previewChips).toHaveCount(2);
    await expect(
      page.locator("#studio-card-autolink-preview a")
    ).toHaveCount(0);
    await previewChips.first().click();

    // Verify quiet in-context DLDOC1: EXPORT QR modal
    await page.click("#btn-studio-doc-export-qr");
    const cardQrModal = page.locator('[data-modal-id="modal_studio_card_qr"]');
    await expect(cardQrModal).toBeVisible();
    await expect(cardQrModal.locator("canvas")).toBeVisible();
    await cardQrModal.getByRole("button", { name: "DONE", exact: true }).click();
    await expect(cardQrModal).toHaveCount(0);

    // Switch back to root and add a binary PDF (to be retired in v2)
    await page.click("#btn-studio-folder-root");
    await expect(page.locator("#btn-studio-new-folder")).toBeVisible();
    const pdfChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-studio-add-doc-file");
    const pdfChooser = await pdfChooserPromise;
    await pdfChooser.setFiles({
      name: "temp-winter-bulletin.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(
        strToU8("%PDF-1.4\n% TEMP WINTER BULLETIN\n1 0 obj <<>> endobj\n%%EOF\n")
      )
    });
    await expect(page.locator("#studio-docs-list")).toContainText(
      "TEMP-WINTER-BULLETIN"
    );
    await page.fill("#inp-studio-doc-title", "TEMP WINTER BULLETIN");

    // Select 737-800 in COMPANY PROFILE -> OPERATED FLEETS before downstream LOTO/TASKS scoping
    await page.click("#btn-studio-tab-company-profile");
    await page
      .locator("#studio-company-fleets-section")
      .getByRole("button", { name: "737-800", exact: true })
      .click();

    // 1B. LOTO CONFIG: add custom LOTO Action Type + fleet-scoped Door (737-800) + in-context DLLOTO1: QR
    await page.click("#btn-studio-tab-loto");
    await page.fill("#inp-studio-loto-type-label", "hyd collar");
    await page.click("#btn-studio-add-loto-type");
    await expect(page.locator("#studio-loto-types-list")).toContainText(
      "HYD COLLAR"
    );

    // Scope custom door strictly to 737-800
    await page
      .locator(".studio-fleet-selector")
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await page.fill("#inp-studio-loto-door-label", "fwd e/e access door");
    await page.click("#btn-studio-add-loto-door");
    await expect(page.locator("#studio-loto-doors-list")).toContainText(
      "FWD E/E ACCESS DOOR"
    );
    await expect(page.locator("#studio-loto-doors-list")).toContainText(
      "737-800"
    );

    await page.click("#btn-studio-loto-export-qr");
    const lotoQrModal = page.locator('[data-modal-id="modal_studio_loto_qr"]');
    await expect(lotoQrModal).toBeVisible();
    await lotoQrModal.getByRole("button", { name: "DONE", exact: true }).click();

    // 1C. TASKS: live-populated custom LOTO Action Type + custom Door + fleet mismatch warning + vertical reorder + v1-only task
    await page.click("#btn-studio-tab-tasks");
    await page.click("#btn-studio-new-task");
    await page.fill("#inp-studio-task-title", "b737 hyd isolation");
    await page.selectOption("#sel-studio-task-ata", "29 HYD");

    // Verify custom LOTO Action Type "HYD COLLAR" is live-populated in TASKS dropdown
    const collarTypeVal = await page
      .locator("#sel-studio-task-loto-type option", { hasText: "HYD COLLAR" })
      .getAttribute("value");
    expect(collarTypeVal).toBeTruthy();
    await page.selectOption("#sel-studio-task-loto-type", collarTypeVal!);
    await page.fill("#inp-studio-task-loto-loc", "wheel well");
    await page.fill("#inp-studio-task-loto-desc", "install actuator collar");
    await page.click("#btn-studio-add-loto-step");

    await page.selectOption("#sel-studio-task-loto-type", "cb");
    await page.fill("#inp-studio-task-loto-loc", "P6-2 C4");
    await page.fill("#inp-studio-task-loto-desc", "hyd pump a");
    await page.click("#btn-studio-add-loto-step");

    // Verify boundary-hidden fixed-slot reorder arrows & vertical step reorder
    await expect(page.locator("#btn-studio-loto-step-0-up")).toHaveClass(
      /is-boundary-hidden/
    );
    await expect(page.locator("#btn-studio-loto-step-1-down")).toHaveClass(
      /is-boundary-hidden/
    );
    await page.click("#btn-studio-loto-step-1-up");
    await expect(
      page.locator("#studio-task-loto-steps .studio-list-row").first()
    ).toContainText("[C/B] P6-2 • C4 — HYD PUMP A");

    // Select custom door "FWD E/E ACCESS DOOR (737-800)" while task is ALL FLEETS -> verify fleet mismatch warning
    const customDoorVal = await page
      .locator("#sel-studio-task-door-picker option", {
        hasText: "FWD E/E ACCESS DOOR"
      })
      .getAttribute("value");
    expect(customDoorVal).toBeTruthy();
    await page.selectOption("#sel-studio-task-door-picker", customDoorVal!);
    await expect(
      page.locator("#studio-task-door-mismatch-preview")
    ).toBeVisible();
    await expect(
      page.locator("#studio-task-door-mismatch-preview")
    ).toContainText("737-800");
    await page.click("#btn-studio-add-cowl-step");
    await expect(
      page.locator("#studio-task-cowl-steps .studio-fleet-mismatch-flag")
    ).toContainText("737-800");

    // Scope task to 737-800 -> fleet mismatch warning resolves cleanly
    await page
      .locator("#studio-task-detail-pane .studio-fleet-selector")
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await expect(
      page.locator("#studio-task-cowl-steps .studio-fleet-mismatch-flag")
    ).toHaveCount(0);

    await page.fill("#inp-studio-task-note", "verify reservoir zero psi");
    await page.click("#btn-studio-add-note-step");

    // Verify in-context DLTASK1: QR modal
    await page.click("#btn-studio-task-export-qr");
    const taskQrModal = page.locator('[data-modal-id="modal_studio_task_qr"]');
    await expect(taskQrModal).toBeVisible();
    await taskQrModal.getByRole("button", { name: "DONE", exact: true }).click();

    // Add second task to retire in v2
    await page.click("#btn-studio-new-task");
    await page.fill("#inp-studio-task-title", "TEMP DEICE WALKAROUND");

    // 1D. PHONE & LINKS: stations, CSV BULK IMPORT, strict https: rejection, and DLPHONE1:/DLLINKS1: station QRs
    await page.click("#btn-studio-tab-phone-links");
    await page.click("#btn-studio-dir-subtab-config");
    await page.fill("#inp-studio-new-station", "kdfw");
    await page.click("#btn-studio-add-station");
    await page.fill("#inp-studio-new-station", "kord");
    await page.click("#btn-studio-add-station");
    await expect(page.locator("#studio-stations-list")).toContainText("KDFW");
    await expect(page.locator("#studio-stations-list")).toContainText("KORD");

    await page.click("#btn-studio-dir-subtab-phone");
    await page.click("#btn-studio-bulk-import-phone");
    await page.fill(
      "#inp-studio-bulk-paste",
      [
        "Name, Number, Category, Station(s), Description",
        "DFW LINE DESK, (972) 555-0110, STATION, KDFW, Primary DFW desk",
        "ORD LINE DESK, (773) 555-0144, STATION, KORD, Chicago ramp desk",
        "CENTRAL MOC, (800) 555-0199, COMPANY, ALL, 24/7 dispatch",
        "TEMP HAZMAT HOTLINE, (800) 555-0911, EMERGENCY, ALL, Retire in v2"
      ].join("\n")
    );
    await expect(page.locator("#studio-bulk-status-readout")).toContainText(
      "4 VALID • 0 ERROR(S)"
    );
    await page.click("#btn-studio-bulk-confirm");
    await expect(page.locator("#studio-phone-list")).toContainText(
      "DFW LINE DESK"
    );

    // Filter to KDFW + STATION and verify in-context DLPHONE1: EXPORT STATION QR
    await page.selectOption("#sel-studio-dir-filter-station", "KDFW");
    await page.selectOption("#sel-studio-dir-filter-category", "STATION");
    await page.click("#btn-studio-export-phone-qr");
    const phoneQrModal = page.locator('[data-modal-id="modal_studio_phone_qr"]');
    await expect(phoneQrModal).toBeVisible();
    await phoneQrModal.getByRole("button", { name: "DONE", exact: true }).click();
    await page.selectOption("#sel-studio-dir-filter-station", "ALL");
    await page.selectOption("#sel-studio-dir-filter-category", "ALL");

    // LINKS BULK IMPORT: verify http: row highlights error & blocks confirm until fixed to https:
    await page.click("#btn-studio-dir-subtab-links");
    await page.click("#btn-studio-bulk-import-links");
    await page.fill(
      "#inp-studio-bulk-paste",
      [
        "Title, URL, Category, Station(s), Description",
        "INSECURE PORTAL, http://ops.example.com/portal, STATION, KDFW, Must fail",
        "DFW GATE PORTAL, https://ops.example.com/kdfw, STATION, KDFW, Gate board"
      ].join("\n")
    );
    await expect(page.locator("#studio-bulk-status-readout")).toContainText(
      "1 VALID • 1 ERROR(S)"
    );
    await expect(
      page.locator("#studio-bulk-preview-list .studio-bulk-row.has-error")
    ).toHaveCount(1);
    await expect(page.locator("#btn-studio-bulk-confirm")).toBeDisabled();

    await page.fill(
      "#inp-studio-bulk-paste",
      [
        "Title, URL, Category, Station(s), Description",
        "FAA DRS PORTAL, https://drs.faa.gov/, COMPANY, ALL, Regulatory ADs",
        "DFW GATE PORTAL, https://ops.example.com/kdfw, STATION, KDFW, Gate board",
        "ORD GATE PORTAL, https://ops.example.com/kord, STATION, KORD, ORD board"
      ].join("\n")
    );
    await expect(page.locator("#studio-bulk-status-readout")).toContainText(
      "3 VALID • 0 ERROR(S)"
    );
    await page.click("#btn-studio-bulk-confirm");

    await page.selectOption("#sel-studio-dir-filter-category", "COMPANY");
    await page.click("#btn-studio-export-links-qr");
    const linksQrModal = page.locator('[data-modal-id="modal_studio_links_qr"]');
    await expect(linksQrModal).toBeVisible();
    await linksQrModal.getByRole("button", { name: "DONE", exact: true }).click();
    await page.selectOption("#sel-studio-dir-filter-category", "ALL");

    // 1E. PACKAGE -> AUDIT -> PUBLISH: compile v1 candidate, approve in AUDIT, verify Step 1 HTTPS URL + volatile Step 2 DLCREW1: QR in PUBLISH
    await page.click("#btn-studio-tab-package");
    await expect(page.locator("#studio-package-pack-id-readout")).toHaveText("metro-line-std");
    await page.fill("#inp-studio-pack-version", "2026.12.01");

    const v1DraftDlPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    await v1DraftDlPromise;
    await page.click("#btn-studio-proceed-to-audit");

    const auditCount = await page.locator("#studio-review-queue-list .studio-review-queue-row").count();
    for (let i = 0; i < auditCount; i += 1) {
      await page.locator("#studio-review-queue-list .studio-review-queue-row").nth(i).click();
      await page.click("#btn-studio-review-inspector-mark");
    }
    await page.click("#btn-studio-complete-audit");
    await page.click("#btn-studio-audit-result-pass");
    await page.fill("#inp-studio-audit-by", "K. MORGAN #210");
    const v1DownloadPromise = page.waitForEvent("download");
    await page.click("#btn-studio-audit-submit");
    const v1Download = await v1DownloadPromise;
    expect(v1Download.suggestedFilename()).toBe("downlock-pack-metro-line-std-v2026.12.01.zip");
    const v1Path = await v1Download.path();
    expect(v1Path).toBeTruthy();
    const v1ZipBuffer = await readFile(v1Path!);

    await page.click("#btn-studio-audit-go-publish");
    await page.fill("#inp-studio-flyer-station-header", "kdfw line maintenance");
    await page.fill("#inp-studio-flyer-pack-url", "https://packs.example.com/releases/metro-line-std.zip");
    await expect(page.locator("#studio-flyer-step-1")).toBeVisible();
    await expect(page.locator("#studio-flyer-step-2")).toHaveCount(0);

    const crewQrPayload = buildValidDlCrew1Payload();
    await page.fill("#inp-studio-flyer-crew-qr", crewQrPayload);
    await expect(page.locator("#studio-flyer-volatile-notice")).toHaveText("NOT SAVED TO FOLDER OR .ZIP");
    await expect(page.locator("#studio-flyer-step-2")).toBeVisible();

    // Assert 0 DLCREW1: / auth keys anywhere inside compiled v1 .zip bytes
    const v1RawStr = v1ZipBuffer.toString("utf8");
    const v1Unzipped = unzipSync(new Uint8Array(v1ZipBuffer));
    const v1ManifestStr = strFromU8(v1Unzipped["manifest.json"]!);
    for (const forbidden of [
      "DLCREW1:",
      "dl_eyJ",
      "crewToken",
      "crew_invite",
      "crew_session",
      "crewGroupId",
      "crewSharePayload"
    ]) {
      expect(v1RawStr).not.toContain(forbidden);
      expect(v1ManifestStr).not.toContain(forbidden);
    }

    // Assert /#studio wrote 0 bytes to IDB/WebStorage and made 0 post-load network calls
    const studioTrace = await page.evaluate(async () => {
      const dbs =
        typeof indexedDB.databases === "function"
          ? await indexedDB.databases()
          : [];
      return {
        ls: Object.keys(localStorage),
        ss: Object.keys(sessionStorage),
        idb: dbs.map((d) => d.name).filter(Boolean)
      };
    });
    expect(studioTrace).toEqual({ ls: [], ss: [], idb: [] });
    expect(studioPostLoadRequests).toEqual([]);

    // =========================================================================
    // PHASE 2: IMPORT V1 .ZIP INTO DOWNLOCK HUD MECHANIC WORKSPACE (KDFW)
    // =========================================================================
    recordStudioRequests = false;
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
    recordStudioRequests = true;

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
    expect(studioPostLoadRequests).toEqual([]);

    // =========================================================================
    // PHASE 4: RE-IMPORT V2 .ZIP & ASSERT RETIRED ITEMS GONE + PERSONAL INTACT
    // =========================================================================
    recordStudioRequests = false;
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
