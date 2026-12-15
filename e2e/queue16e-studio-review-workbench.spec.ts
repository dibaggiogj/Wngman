import { readFile } from "node:fs/promises";
import { expect, test } from "./helpers/q24-api-mocks";

const ONE_BY_ONE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

function buildMinimalPdfBuffer(pageLines: readonly string[]): Buffer {
  const objects: string[] = [];
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  const pageObjNums: number[] = [];
  let nextId = 4;
  const pageAndContentObjs: string[] = [];

  for (const text of pageLines) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageObjNums.push(pageId);

    const escaped = text
      .replace(/\\/g, "\\\\")
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)");
    const streamBody = text
      ? `BT /F1 18 Tf 48 520 Td (${escaped}) Tj ET`
      : "q 0.9 0.9 0.9 rg 40 40 200 200 re f Q";

    pageAndContentObjs.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 660] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
    );
    pageAndContentObjs.push(
      `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, "utf8")} >>\nstream\n${streamBody}\nendstream\nendobj\n`
    );
  }

  const kidsRef = pageObjNums.map((n) => `${n} 0 R`).join(" ");
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${kidsRef}] /Count ${pageObjNums.length} >>\nendobj\n`
  );
  objects.push(
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
  );
  objects.push(...pageAndContentObjs);

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }

  const xrefStart = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, "utf8");
}

test.describe("DownLock HUD Build Queue #16E — DownLock Studio Pass 5 (8th REVIEW Tab, 50/50 Split-Pane QA Workbench, Lazy RAM Binary Compare & Standalone .ZIP vs .ZIP Audit Mode)", () => {
  test("verifies 8-tab Studio bar, Authoring REVIEW filters/stepping/ALL FIELDS|CHANGED ONLY/MARK REVIEWED invalidation/OPEN IN TAB/RETIRED callout/ETOPS suppression vs badge, metadata-first lazy PDF compare, and zero-trace Standalone .ZIP vs .ZIP Audit Mode across DARK & LIGHT", async ({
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

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-root")).toBeVisible();
    // Wait for boot prewarm (card tokenizer + PDF worker + lazy desktop-studio-review chunk)
    await page.waitForTimeout(350);
    recordStudioRequests = true;

    // Verify COMPARE TWO PACKS (.ZIP) secondary button on landing
    await expect(page.locator("#btn-studio-landing-compare-zips")).toBeVisible();

    // =========================================================================
    // 1. AUTHORING MODE: BUILD & COMPILE V1.0 BASELINE ACROSS ALL 6 SECTIONS
    // =========================================================================
    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-workspace-header")).toBeVisible();

    // Verify 8-tab G-1 navigation bar order
    const tabLabels = await page
      .locator("#studio-tabs-bar .studio-tab-btn")
      .allTextContents();
    expect(tabLabels).toEqual([
      "COMPANY PROFILE",
      "FLEET",
      "DOCUMENTS",
      "TASKS",
      "LOTO CONFIG",
      "PHONE & LINKS",
      "REVIEW",
      "PUBLISH"
    ]);

    // Section 1: COMPANY PROFILE (ETOPS DISABLED initially)
    await page.click("#btn-studio-tab-company-profile");
    await page.fill("#inp-studio-profile-pack-name", "metro line pack");
    await page.fill("#inp-studio-profile-pack-id", "metro-line-pack");
    await page.locator("#inp-studio-profile-pack-id").dispatchEvent("change");
    const profileFleets = page.locator("#studio-company-fleets-section");
    await profileFleets.getByRole("button", { name: "737-800", exact: true }).click();
    await profileFleets.getByRole("button", { name: "A320", exact: true }).click();

    // Section 2: FLEET
    await page.click("#btn-studio-tab-fleet");
    await page.click("#btn-studio-roster-bulk-import");
    await page.fill(
      "#inp-studio-fleet-bulk-paste",
      ["Tail, Nose, Fleet", "N737DL, 7371, 737-800", "N320DL, 3201, A320"].join("\n")
    );
    await page.click("#btn-studio-fleet-bulk-confirm");

    // Section 3: DOCUMENTS (2-page PDF, 1-page PDF for metadata-only edit, PNG to retire, Quick Ref Card)
    await page.click("#btn-studio-tab-documents");

    const pdf1Chooser = page.waitForEvent("filechooser");
    await page.click("#btn-studio-add-doc-file");
    await (await pdf1Chooser).setFiles({
      name: "b737-hyd-v1.pdf",
      mimeType: "application/pdf",
      buffer: buildMinimalPdfBuffer(["HYD V1 PAGE 1", "HYD V1 PAGE 2"])
    });
    await expect(page.locator("#studio-docs-list .studio-select-row")).toHaveCount(1);
    await page.fill("#inp-studio-doc-title", "B737 HYD SCHEMATIC");
    await page.selectOption("#sel-studio-doc-ata", "29 HYD");

    const pdf2Chooser = page.waitForEvent("filechooser");
    await page.click("#btn-studio-add-doc-file");
    await (await pdf2Chooser).setFiles({
      name: "a320-bleed.pdf",
      mimeType: "application/pdf",
      buffer: buildMinimalPdfBuffer(["A320 BLEED PAGE 1"])
    });
    await expect(page.locator("#studio-docs-list .studio-select-row")).toHaveCount(2);
    await page.fill("#inp-studio-doc-title", "A320 BLEED CHART");
    await page.selectOption("#sel-studio-doc-ata", "36 PNEUMATIC");

    const pngChooser = page.waitForEvent("filechooser");
    await page.click("#btn-studio-add-doc-file");
    await (await pngChooser).setFiles({
      name: "legacy-pinout.png",
      mimeType: "image/png",
      buffer: ONE_BY_ONE_PNG
    });
    await expect(page.locator("#studio-docs-list .studio-select-row")).toHaveCount(3);
    await page.fill("#inp-studio-doc-title", "LEGACY PINOUT");

    await page.click("#btn-studio-new-card");
    await expect(page.locator("#studio-docs-list .studio-select-row")).toHaveCount(4);
    await page.fill("#inp-studio-doc-title", "DFW RAMP CARD");
    await page.fill(
      "#inp-studio-card-body",
      "STEP 1 CHECK HYD QTY\nCALL MCC 214-555-0140"
    );
    await expect(page.locator("#studio-card-autolink-preview")).toContainText("214-555-0140");

    // Section 4: TASKS (2 ordered LOTO steps so we can insert/modify and test spacer alignment)
    await page.click("#btn-studio-tab-tasks");
    await page.click("#btn-studio-new-task");
    await page.fill("#inp-studio-task-title", "B737 IDG SERVICE");
    await page.selectOption("#sel-studio-task-ata", "24 ELEC");
    await page.fill("#inp-studio-task-loto-loc", "P6-2 A1");
    await page.fill("#inp-studio-task-loto-desc", "GEN 1 FIELD");
    await page.click("#btn-studio-add-loto-step");
    await page.fill("#inp-studio-task-loto-loc", "P6-2 B4");
    await page.fill("#inp-studio-task-loto-desc", "BUS TRANS");
    await page.click("#btn-studio-add-loto-step");

    // Section 6: PHONE & LINKS
    await page.click("#btn-studio-tab-phone-links");
    await page.click("#btn-studio-dir-subtab-config");
    await page.fill("#inp-studio-new-station", "KDFW");
    await page.click("#btn-studio-add-station");
    await page.click("#btn-studio-dir-subtab-phone");
    await page.click("#btn-studio-add-phone");
    await page.fill("#inp-studio-phone-name", "DFW LINE DESK");
    await page.fill("#inp-studio-phone-number", "2145550111");
    await page.click('[data-station-chip="KDFW"]');
    await page.click("#btn-studio-entry-save");

    // Compile v1.0 baseline .zip
    await page.click("#btn-studio-tab-publish");
    await expect(page.locator("#studio-publish-compile-section")).toBeVisible();
    await expect(page.locator("#studio-flyer-preview")).toBeVisible();
    await page.fill("#inp-studio-pack-version", "1.0");
    await page.fill("#inp-studio-release-notes", "Initial v1.0 line pack.");
    const v1DlPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    const v1Buffer = await readFile((await (await v1DlPromise).path())!);

    // Immediately after compile, autoBaseline === current pack -> 0 unpublished changes
    await expect(page.locator("#btn-studio-tab-review")).toHaveText("REVIEW");
    await expect(page.locator("#studio-publish-review-status")).toHaveText(
      "NO UNPUBLISHED CHANGES"
    );

    // =========================================================================
    // 2. AUTHOR V2.0 EDITS ACROSS ALL 6 SECTIONS + TEST REVIEW WORKBENCH
    // =========================================================================
    // Edit Profile (add 737-900 while ETOPS DISABLED)
    await page.click("#btn-studio-tab-company-profile");
    await profileFleets.getByRole("button", { name: "737-900", exact: true }).click();

    // Edit Fleet (add N738DL)
    await page.click("#btn-studio-tab-fleet");
    await page.fill("#inp-studio-roster-tail", "N738DL");
    await page.fill("#inp-studio-roster-nose", "7381");
    await page.selectOption("#sel-studio-roster-fleet", "737-900");
    await page.click("#btn-studio-add-roster-aircraft");

    // Edit Documents:
    // (a) Replace B737 HYD SCHEMATIC binary with 3-page PDF (FILE REPLACED)
    await page.click("#btn-studio-tab-documents");
    await page
      .locator("#studio-docs-list .studio-select-row", { hasText: "B737 HYD SCHEMATIC" })
      .click();
    const replacePdfChooser = page.waitForEvent("filechooser");
    await page.click("#btn-studio-doc-replace-file");
    await (await replacePdfChooser).setFiles({
      name: "b737-hyd-v2-3pages.pdf",
      mimeType: "application/pdf",
      buffer: buildMinimalPdfBuffer([
        "HYD V2 PAGE 1",
        "HYD V2 PAGE 2",
        "HYD V2 PAGE 3 ADDED"
      ])
    });
    await expect(page.getByRole("status")).toContainText("REPLACED FILE");

    // (b) Metadata-only edit on A320 BLEED CHART (FILE UNCHANGED)
    await page
      .locator("#studio-docs-list .studio-select-row", { hasText: "A320 BLEED CHART" })
      .click();
    await page.fill("#inp-studio-doc-title", "A320 BLEED CHART REV B");

    // (c) Delete LEGACY PINOUT (RETIRED)
    await page
      .locator("#studio-docs-list .studio-select-row", { hasText: "LEGACY PINOUT" })
      .click();
    await page.click("#btn-studio-doc-delete");
    await page
      .locator(".modal-overlay")
      .getByRole("button", { name: "DELETE DOCUMENT", exact: true })
      .click();

    // (d) Edit Quick Ref Card lines + HTTPS chip
    await page
      .locator("#studio-docs-list .studio-select-row", { hasText: "DFW RAMP CARD" })
      .click();
    await page.fill(
      "#inp-studio-card-body",
      "STEP 1 CHECK RESERVOIR QTY\nVERIFY PARK BRAKE SET\nCALL MCC 214-555-0140\nPORTAL https://manuals.downlockhud.app"
    );
    await expect(page.locator("#studio-card-autolink-preview")).toContainText(
      "https://manuals.downlockhud.app"
    );

    // Edit Task steps (add 3rd LOTO step to verify aligned spacer row)
    await page.click("#btn-studio-tab-tasks");
    await page.fill("#inp-studio-task-loto-loc", "P18-1 C2");
    await page.fill("#inp-studio-task-loto-desc", "STBY PWR");
    await page.click("#btn-studio-add-loto-step");

    // Edit LOTO Config (OEM -> GENERIC)
    await page.click("#btn-studio-tab-loto");
    await page.click("#btn-studio-cb-fmt-generic");

    // Edit Phone & Links (add KORD station)
    await page.click("#btn-studio-tab-phone-links");
    await page.click("#btn-studio-dir-subtab-config");
    await page.fill("#inp-studio-new-station", "KORD");
    await page.click("#btn-studio-add-station");

    // Verify PUBLISH 2-section preservation & [ REVIEW CHANGES (N) ] jump cue
    await page.click("#btn-studio-tab-publish");
    await expect(page.locator("#studio-publish-compile-section")).toBeVisible();
    await expect(page.locator("#studio-flyer-preview")).toBeVisible();
    await expect(page.locator("#btn-studio-publish-review-changes")).toContainText(
      "REVIEW CHANGES (9)"
    );
    await page.click("#btn-studio-publish-review-changes");
    await expect(page.locator("#studio-review-workbench")).toBeVisible();

    // Verify ETOPS DISABLED suppression: section chip reads "FLEET" (not "FLEET / ETOPS") and 0 ETOPS badges
    await expect(
      page.locator('[data-review-section-filter="fleet"]')
    ).toHaveText("FLEET");
    await expect(page.locator("#studio-review-inspector-etops-badge")).toHaveCount(0);
    await expect(page.locator("#studio-review-counts-readout")).toHaveText(
      "+1 ADDED • ~7 MODIFIED • -1 RETIRED"
    );
    await expect(page.locator("#studio-review-progress-readout")).toHaveText(
      "REVIEWED: 0 / 9"
    );

    // Verify >= 44px touch targets on REVIEW controls
    for (const sel of [
      '[data-review-status-filter="all"]',
      "#btn-studio-review-fields-all",
      "#btn-studio-review-inspector-mark"
    ]) {
      const box = await page.locator(sel).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Filter RETIRED -> verify Set #1 RETIRED warning callout on LEGACY PINOUT
    await page.click('[data-review-status-filter="retired"]');
    await expect(page.locator("#studio-review-queue-list .studio-review-queue-row")).toHaveCount(1);
    await expect(page.locator("#studio-review-retired-callout")).toContainText(
      "PERSONAL ITEMS REMAIN UNTOUCHED"
    );
    await page.click('[data-review-status-filter="all"]');

    // Filter TASKS -> verify LCS step spacer ("— NOT IN BASELINE —") + ALL FIELDS | CHANGED ONLY toggle
    await page.click('[data-review-section-filter="tasks"]');
    await expect(page.locator("#studio-review-split-body")).toContainText(
      "— NOT IN BASELINE —"
    );
    await expect(page.locator("#studio-review-split-body")).toContainText("STBY PWR");
    const allTaskRows = await page.locator(".studio-review-split-row").count();
    await page.click("#btn-studio-review-fields-changed");
    const changedTaskRows = await page.locator(".studio-review-split-row").count();
    expect(changedTaskRows).toBeLessThan(allTaskRows);
    expect(changedTaskRows).toBeGreaterThanOrEqual(1);
    await page.click("#btn-studio-review-fields-all");

    // Test [ MARK REVIEWED ] + [ OPEN IN TAB ] jump + re-edit auto-invalidation!
    await page.click("#btn-studio-review-inspector-mark");
    await expect(page.locator("#studio-review-progress-readout")).toHaveText(
      "REVIEWED: 1 / 9"
    );
    await page.click("#btn-studio-review-open-in-tab");
    await expect(page.locator("#inp-studio-task-title")).toHaveValue("B737 IDG SERVICE");
    // Re-edit the reviewed task -> verify reviewed count resets automatically to 0 / 9!
    await page.fill("#inp-studio-task-title", "B737 IDG OIL & FILTER SERVICE");
    await page.click("#btn-studio-tab-review");
    await expect(page.locator("#studio-review-progress-readout")).toHaveText(
      "REVIEWED: 0 / 9"
    );

    // Filter DOCS -> test Quick Ref Card non-navigating chips (0 <a> tags) & Metadata-First PDF
    await page.click('[data-review-section-filter="docs"]');
    await page
      .locator("#studio-review-queue-list .studio-review-queue-row", {
        hasText: "DFW RAMP CARD"
      })
      .click();
    await expect(page.locator("#studio-review-split-body")).toContainText(
      "HTTPS: https://manuals.downlockhud.app"
    );
    await expect(page.locator("#studio-review-split-body a")).toHaveCount(0);

    // Metadata-only edited PDF shows FILE UNCHANGED + PREVIEW PDF
    await page
      .locator("#studio-review-queue-list .studio-review-queue-row", {
        hasText: "A320 BLEED CHART REV B"
      })
      .click();
    await expect(page.locator("#studio-review-split-body")).toContainText(
      "FILE UNCHANGED"
    );
    await expect(page.locator("#btn-studio-review-preview-pdf")).toBeVisible();

    // =========================================================================
    // 3. METADATA-FIRST LAZY PDF COMPARE (0 EAGER CANVAS, SYNC PAGES ON/OFF, ZOOM, TEARDOWN)
    // =========================================================================
    await page
      .locator("#studio-review-queue-list .studio-review-queue-row", {
        hasText: "B737 HYD SCHEMATIC"
      })
      .click();
    await expect(page.locator("#studio-review-split-body")).toContainText(
      "FILE REPLACED"
    );
    // Strictly 0 <canvas> elements before clicking COMPARE PDF PAGES
    await expect(page.locator("#studio-review-inspector-pane canvas")).toHaveCount(0);

    await page.click("#btn-studio-review-compare-pdf");
    await expect(page.locator("#studio-review-pdf-canvas-left")).toBeVisible();
    await expect(page.locator("#studio-review-pdf-canvas-right")).toBeVisible();
    await expect
      .poll(async () =>
        page
          .locator("#studio-review-pdf-canvas-left")
          .evaluate((el: HTMLCanvasElement) => el.width)
      )
      .toBeGreaterThan(0);
    await expect
      .poll(async () =>
        page
          .locator("#studio-review-pdf-canvas-right")
          .evaluate((el: HTMLCanvasElement) => el.width)
      )
      .toBeGreaterThan(0);

    await expect(page.locator("#studio-review-pdf-page-readout")).toHaveText(
      "PAGE 1 / 3"
    );
    // Step synced to Page 3 (left doc has 2 pages -> calm END OF DOCUMENT panel on left!)
    await page.click("#btn-studio-review-pdf-next");
    await page.click("#btn-studio-review-pdf-next");
    await expect(page.locator("#studio-review-pdf-page-readout")).toHaveText(
      "PAGE 3 / 3"
    );
    await expect(page.locator("#studio-review-pdf-eof-left")).toHaveText(
      "— END OF DOCUMENT (2 PAGES) —"
    );

    // Toggle SYNC PAGES OFF -> independent left & right steppers
    await page.click("#btn-studio-review-pdf-sync");
    await expect(page.locator("#studio-review-pdf-left-readout")).toHaveText(
      "PAGE 2 / 2"
    );
    await expect(page.locator("#studio-review-pdf-right-readout")).toHaveText(
      "PAGE 3 / 3"
    );
    await page.click("#btn-studio-review-pdf-left-prev");
    await expect(page.locator("#studio-review-pdf-left-readout")).toHaveText(
      "PAGE 1 / 2"
    );

    // Zoom + -> 125%, then CLOSE PDF COMPARE -> deterministic teardown (0 canvases left)
    await page.click("#btn-studio-review-zoom-in");
    await expect(page.locator("#btn-studio-review-zoom-reset")).toHaveText("125%");
    await page.click("#btn-studio-review-close-compare");
    await expect(page.locator("#studio-review-inspector-pane canvas")).toHaveCount(0);

    // Test PREV / NEXT stepping across all items
    await page.click('[data-review-section-filter="all"]');
    const firstTitle = await page
      .locator(".studio-review-inspector-title")
      .textContent();
    await page.click("#btn-studio-review-next");
    const secondTitle = await page
      .locator(".studio-review-inspector-title")
      .textContent();
    expect(secondTitle).not.toBe(firstTitle);
    await page.click("#btn-studio-review-prev");
    await expect(page.locator(".studio-review-inspector-title")).toHaveText(
      firstTitle!
    );

    // Enable ETOPS in COMPANY PROFILE -> verify FLEET / ETOPS chip & ETOPS CHANGE badge appear, plus LIGHT theme + COPY/PRINT QA
    await page.click("#btn-studio-tab-company-profile");
    await page.click("#btn-studio-profile-etops-enabled");
    await page.click("#btn-studio-theme-light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.click("#btn-studio-tab-review");
    await expect(
      page.locator('[data-review-section-filter="fleet"]')
    ).toHaveText("FLEET / ETOPS");
    await page
      .locator("#studio-review-queue-list .studio-review-queue-row", {
        hasText: "COMPANY PROFILE"
      })
      .click();
    await expect(page.locator("#studio-review-inspector-etops-badge")).toContainText(
      "ETOPS CHANGE"
    );

    // Stub window.print so PRINT QA REPORT executes cleanly without blocking headless/headed runner
    await page.evaluate(() => {
      window.print = () => {
        window.dispatchEvent(new Event("afterprint"));
      };
    });
    await page.click("#btn-studio-review-copy-summary");
    await page.click("#btn-studio-review-print-report");
    await expect(page.locator("#studio-qa-print-sheet")).toHaveCount(0);

    // Compile v2.0 .zip for Standalone Audit Mode
    await page.click("#btn-studio-tab-publish");
    await page.fill("#inp-studio-pack-version", "2.0");
    await page.fill("#inp-studio-release-notes", "v2.0 ETOPS & 3-page hydraulic rev.");
    const v2DlPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    const v2Buffer = await readFile((await (await v2DlPromise).path())!);

    // =========================================================================
    // 4. STANDALONE .ZIP VS .ZIP AUDIT MODE (LANDING ENTRY, READ-ONLY, DARK & LIGHT, ZERO TRACE)
    // =========================================================================
    await page.click("#btn-studio-switch-source");
    await expect(page.locator("#btn-studio-landing-compare-zips")).toBeVisible();
    await page.click("#btn-studio-landing-compare-zips");

    await expect(page.locator("#studio-audit-readonly-badge")).toContainText(
      "AUDIT MODE — READ ONLY"
    );
    await expect(page.locator("#studio-tabs-bar")).toHaveCount(0);
    await expect(page.locator("#studio-review-empty-audit")).toHaveText(
      "LOAD BASE .ZIP & PROPOSED .ZIP TO BEGIN AUDIT"
    );

    const baseAuditChooser = page.waitForEvent("filechooser");
    await page.click("#btn-studio-audit-pick-base");
    await (await baseAuditChooser).setFiles({
      name: "metro-line-pack-v1.0.zip",
      mimeType: "application/zip",
      buffer: v1Buffer
    });

    const propAuditChooser = page.waitForEvent("filechooser");
    await page.click("#btn-studio-audit-pick-proposed");
    await (await propAuditChooser).setFiles({
      name: "metro-line-pack-v2.0.zip",
      mimeType: "application/zip",
      buffer: v2Buffer
    });

    await expect(page.locator("#studio-review-counts-readout")).toHaveText(
      "+1 ADDED • ~7 MODIFIED • -1 RETIRED"
    );
    // Strict read-only isolation: zero [ OPEN IN TAB ] button in Standalone Audit Mode
    await expect(page.locator("#btn-studio-review-open-in-tab")).toHaveCount(0);

    // Switch back to DARK theme inside Audit Mode and run lazy RAM PDF compare directly between v1.zip and v2.zip
    await page.click("#btn-studio-theme-dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page
      .locator("#studio-review-queue-list .studio-review-queue-row", {
        hasText: "B737 HYD SCHEMATIC"
      })
      .click();
    await page.click("#btn-studio-review-compare-pdf");
    await expect
      .poll(async () =>
        page
          .locator("#studio-review-pdf-canvas-right")
          .evaluate((el: HTMLCanvasElement) => el.width)
      )
      .toBeGreaterThan(0);

    // Test SWAP (tears down active binary compare and flips BASE <-> PROPOSED)
    await page.click("#btn-studio-audit-swap");
    await expect(page.locator("#studio-review-inspector-pane canvas")).toHaveCount(0);
    await expect(page.locator("#studio-review-counts-readout")).toHaveText(
      "+1 ADDED • ~7 MODIFIED • -1 RETIRED"
    );

    // Exit Audit Mode back to landing
    await page.click("#btn-studio-audit-exit");
    await expect(page.locator("#btn-studio-landing-compare-zips")).toBeVisible();

    // Zero post-load network calls, zero pageErrors, and zero IDB / OPFS / WebStorage writes
    expect(studioPostLoadRequests).toEqual([]);
    expect(pageErrors).toEqual([]);

    const storageAudit = await page.evaluate(async () => {
      const lsKeys = Object.keys(window.localStorage);
      const ssKeys = Object.keys(window.sessionStorage);
      const idbs =
        typeof indexedDB.databases === "function"
          ? (await indexedDB.databases()).map((d) => d.name ?? "")
          : [];
      let opfsEntries: string[] = [];
      if (navigator.storage && typeof navigator.storage.getDirectory === "function") {
        const root = await navigator.storage.getDirectory();
        const names: string[] = [];
        for await (const [name] of (
          root as unknown as { entries: () => AsyncIterable<[string, unknown]> }
        ).entries()) {
          names.push(name);
        }
        opfsEntries = names;
      }
      return { lsKeys, ssKeys, idbs, opfsEntries };
    });

    expect(storageAudit.lsKeys).toEqual([]);
    expect(storageAudit.ssKeys).toEqual([]);
    expect(storageAudit.idbs.filter(Boolean)).toEqual([]);
    expect(storageAudit.opfsEntries).toEqual([]);
  });
});
