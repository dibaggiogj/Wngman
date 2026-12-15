import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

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

test.describe("DownLock HUD Build Queue #16D — DownLock Studio Pass 4 (In-Context RAM Previews, PREVIEW AS MECHANIC, Pack Compare, Rolling-12 Changelog, Profile ETOPS Master Toggle & Operated Fleets Scoping)", () => {
  test("verifies zero-network/zero-trace Studio RAM previews (PDF/Image/Card/Task), ETOPS master toggle hiding/normalization, strict OPERATED FLEETS scoping + orphan badge, single-modal PREVIEW AS MECHANIC, VIEW CHANGES + RELEASE HISTORY, v1->v2->v3 compile, and mechanic fresh + skipped-version changelog & VIEW RELEASE NOTES recall across DARK/LIGHT/RED", async ({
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

    // =========================================================================
    // PHASE 1: DESKTOP /#studio — SCOPING, PREVIEWS, SIMULATOR & V1->V2->V3
    // =========================================================================
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-root")).toBeVisible();
    await page.waitForTimeout(250);
    recordStudioRequests = true;

    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-workspace-header")).toBeVisible();

    // 1A. Default ETOPS DISABLED & Empty OPERATED FLEETS jump-to-profile guard
    await page.click("#btn-studio-tab-company-profile");
    await expect(
      page.locator("#btn-studio-profile-etops-disabled")
    ).toHaveClass(/active/);

    await page.click("#btn-studio-tab-tasks");
    await page.click("#btn-studio-new-task");
    await expect(
      page.locator("#btn-task-eff-jump-company-profile")
    ).toContainText("Select operated fleets in COMPANY PROFILE");
    await expect(
      page
        .locator("#studio-task-detail-pane")
        .getByRole("button", { name: "COMMERCIAL", exact: true })
    ).toHaveCount(0);

    await page.click("#btn-task-eff-jump-company-profile");
    await expect(page.locator("#studio-company-fleets-section")).toBeVisible();

    // Configure COMPANY PROFILE: Pack Metadata + Operated Fleets (737-800, A320, A330-300 temporarily for orphan check)
    await page.fill("#inp-studio-profile-pack-name", "delta line pack");
    await page.fill("#inp-studio-profile-pack-id", "delta-line-pack");
    await page.locator("#inp-studio-profile-pack-id").dispatchEvent("change");

    const profileFleets = page.locator("#studio-company-fleets-section");
    await profileFleets
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await profileFleets
      .getByRole("button", { name: "A320", exact: true })
      .click();
    await profileFleets
      .getByRole("button", { name: "A330-300", exact: true })
      .click();

    // 1B. Enable ETOPS briefly to configure a tail + ETOPS ATA 79 task, then toggle back to ETOPS DISABLED
    await page.click("#btn-studio-profile-etops-enabled");
    await page.click("#btn-studio-tab-fleet");
    await expect(page.locator("#studio-fleet-subtabs")).toBeVisible();

    await page.click("#btn-studio-roster-bulk-import");
    await page.fill(
      "#inp-studio-fleet-bulk-paste",
      [
        "Tail, Nose, Fleet, ETOPS",
        "N737DL, 7371, 737-800, YES",
        "N320DL, 3201, A320, NO"
      ].join("\n")
    );
    await page.click("#btn-studio-fleet-bulk-confirm");

    // Configure Task #1 on TASKS: test flat chip strip, orphan preservation, ETOPS preview banner
    await page.click("#btn-studio-tab-tasks");
    await page.fill("#inp-studio-task-title", "B737 IDG OIL SERVICE");
    await page.selectOption("#sel-studio-task-ata", "79 ENGINE OIL");
    const taskFleetStrip = page.locator(
      "#studio-task-detail-pane .studio-fleet-selector"
    );
    await expect(
      taskFleetStrip.locator(".studio-oem-head-btn")
    ).toHaveCount(0);

    // Tag A330-300 first, then remove A330-300 from COMPANY PROFILE to verify NOT IN OPERATED FLEETS orphan chip
    await taskFleetStrip
      .getByRole("button", { name: "A330-300", exact: true })
      .click();
    await page.click("#btn-studio-tab-company-profile");
    await profileFleets
      .getByRole("button", { name: "A330-300", exact: true })
      .click();

    await page.click("#btn-studio-tab-tasks");
    const orphanChip = page.locator('[data-orphan-fleet="A330-300"]');
    await expect(orphanChip).toContainText("A330-300 • NOT IN OPERATED FLEETS");
    // Clearing the only selected (orphan) chip cleanly falls back to [ ALL FLEETS ]
    await orphanChip.click();
    await expect(
      taskFleetStrip.getByRole("button", { name: "ALL FLEETS", exact: true })
    ).toHaveClass(/active/);

    // Scope Task #1 strictly to 737-800 and add a LOTO step
    await taskFleetStrip
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await page.fill("#inp-studio-task-loto-loc", "P6-2 A1");
    await page.fill("#inp-studio-task-loto-desc", "GEN 1 FIELD");
    await page.click("#btn-studio-add-loto-step");

    // Preview Task while ETOPS ENABLED -> shows ETOPS SIGNIFICANT banner
    await page.click("#btn-studio-task-preview");
    await expect(
      page.locator('[data-modal-id="modal_studio_task_preview"]')
    ).toBeVisible();
    await expect(
      page.locator("#studio-preview-task-etops-banner")
    ).toContainText("ETOPS SIGNIFICANT TASK (ATA 79)");
    await page.click("#btn-studio-task-preview-close");

    // Toggle back to ETOPS DISABLED -> verify all ETOPS subtabs/controls hide while RAM preserves setup
    await page.click("#btn-studio-tab-company-profile");
    await page.click("#btn-studio-profile-etops-disabled");
    await page.click("#btn-studio-tab-fleet");
    await expect(page.locator("#studio-fleet-subtabs")).toHaveCount(0);
    await page.click("#btn-studio-tab-tasks");
    await expect(
      page.locator("#studio-task-etops-significant-box")
    ).toHaveCount(0);

    // 1C. DOCUMENTS: Add PDF, PNG Image, and Quick Ref Card -> verify volatile RAM PREVIEW for all 3
    await page.click("#btn-studio-tab-documents");

    const pdfChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-studio-add-doc-file");
    const pdfChooser = await pdfChooserPromise;
    await pdfChooser.setFiles({
      name: "b737-hyd-schematic.pdf",
      mimeType: "application/pdf",
      buffer: buildMinimalPdfBuffer([
        "B737 HYDRAULIC SCHEMATIC PAGE 1",
        "B737 HYDRAULIC SCHEMATIC PAGE 2"
      ])
    });
    await expect(
      page.locator("#studio-docs-list .studio-select-row")
    ).toHaveCount(1);
    await page.fill("#inp-studio-doc-title", "B737 HYD SCHEMATIC");
    await page.selectOption("#sel-studio-doc-ata", "29 HYD");
    await page
      .locator("#studio-doc-detail-pane .studio-fleet-selector")
      .getByRole("button", { name: "737-800", exact: true })
      .click();

    await page.click("#btn-studio-doc-preview");
    await expect(
      page.locator('[data-modal-id="modal_studio_doc_preview"]')
    ).toBeVisible();
    await expect(page.locator("#studio-pdf-page-readout")).toHaveText(
      "PG 1 / 2"
    );
    await page.click("#btn-studio-pdf-next");
    await expect(page.locator("#studio-pdf-page-readout")).toHaveText(
      "PG 2 / 2"
    );
    await page.click("#btn-studio-doc-preview-close");

    // Add PNG Image & verify zoom preview
    const pngChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-studio-add-doc-file");
    const pngChooser = await pngChooserPromise;
    await pngChooser.setFiles({
      name: "legacy-a320-pinout.png",
      mimeType: "image/png",
      buffer: ONE_BY_ONE_PNG
    });
    await expect(
      page.locator("#studio-docs-list .studio-select-row")
    ).toHaveCount(2);
    await page.fill("#inp-studio-doc-title", "LEGACY A320 PINOUT");
    await page
      .locator("#studio-doc-detail-pane .studio-fleet-selector")
      .getByRole("button", { name: "A320", exact: true })
      .click();

    await page.click("#btn-studio-doc-preview");
    await expect(page.locator("#studio-preview-image-el")).toBeVisible();
    await page.click("#btn-studio-img-zoom-in");
    await expect(page.locator("#btn-studio-img-zoom-reset")).toHaveText("125%");
    await page.click("#btn-studio-doc-preview-close");

    // Add Quick Ref Card & verify non-navigating link chip in RAM preview
    await page.click("#btn-studio-new-card");
    await page.fill("#inp-studio-doc-title", "DFW RAMP FREQUENCIES");
    await page
      .locator("#studio-doc-detail-pane .studio-fleet-selector")
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await page.fill(
      "#inp-studio-card-body",
      "CALL MCC 214-555-0140 OR PORTAL https://manuals.downlockhud.app"
    );
    await page.click("#btn-studio-doc-preview");
    await expect(page.locator("#studio-preview-card-body")).toContainText(
      "https://manuals.downlockhud.app"
    );
    await page.click("#btn-studio-doc-preview-close");

    // 1D. PHONE & LINKS: Configure KDFW + KORD stations and KDFW phone contact
    await page.click("#btn-studio-tab-phone-links");
    await page.click("#btn-studio-dir-subtab-config");
    await page.fill("#inp-studio-new-station", "KDFW");
    await page.click("#btn-studio-add-station");
    await page.fill("#inp-studio-new-station", "KORD");
    await page.click("#btn-studio-add-station");

    await page.click("#btn-studio-dir-subtab-phone");
    await page.click("#btn-studio-add-phone");
    await page.fill("#inp-studio-phone-name", "DFW LINE DESK");
    await page.fill("#inp-studio-phone-number", "2145550111");
    await page.click('[data-station-chip="KDFW"]');
    await page.click("#btn-studio-entry-save");

    // 1E. PUBLISH: Test PREVIEW AS MECHANIC single-modal filter + in-place drill-in & back
    await page.click("#btn-studio-tab-publish");
    await expect(page.locator("#btn-studio-release-history")).toHaveCount(0);

    await page.click("#btn-studio-preview-as-mechanic");
    const simModal = page.locator(
      '[data-modal-id="modal_studio_preview_mechanic"]'
    );
    await expect(simModal).toBeVisible();
    // ETOPS filter hidden while ETOPS DISABLED
    await expect(page.locator("#studio-sim-etops-toggle")).toHaveCount(0);

    // Select tail N737DL -> auto-fills FLEET 737-800; select STATION KDFW
    await page.selectOption("#sel-studio-sim-tail", "N737DL");
    await expect(page.locator("#sel-studio-sim-fleet")).toHaveValue("737-800");
    await page.selectOption("#sel-studio-sim-station", "KDFW");

    await expect(page.locator("#studio-sim-results-list")).toContainText(
      "B737 HYD SCHEMATIC"
    );
    await expect(page.locator("#studio-sim-results-list")).not.toContainText(
      "LEGACY A320 PINOUT"
    );

    // Drill into PDF in-place -> strictly 1 modal overlay (no stacked modals), filters preserved on back!
    await page
      .locator("#studio-sim-results-list .studio-list-row", {
        hasText: "B737 HYD SCHEMATIC"
      })
      .click();
    await expect(page.locator(".modal-overlay")).toHaveCount(1);
    await expect(page.locator("#studio-pdf-page-readout")).toHaveText(
      "PG 1 / 2"
    );
    await page.click("#btn-studio-sim-back");
    await expect(page.locator("#sel-studio-sim-tail")).toHaveValue("N737DL");
    await expect(page.locator("#sel-studio-sim-station")).toHaveValue("KDFW");
    await page.click("#btn-studio-sim-close");

    // 1F. Compile v1.0, v2.0 (retire LEGACY A320 PINOUT + add KORD/A320 items), and v3.0 (add KDFW/737-800 items)
    await page.fill("#inp-studio-pack-version", "1.0");
    await page.fill(
      "#inp-studio-release-notes",
      "Initial baseline pack for DFW and ORD line stations."
    );
    const v1DlPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    const v1Buffer = await readFile((await (await v1DlPromise).path())!);

    const v1Unzipped = unzipSync(new Uint8Array(v1Buffer));
    expect(v1Unzipped["changelog.json"]).toBeDefined();
    const v1Manifest = JSON.parse(
      strFromU8(v1Unzipped["manifest.json"]!)
    ) as Record<string, unknown>;
    expect(v1Manifest.changelogFile).toBe("changelog.json");
    expect(v1Manifest.etopsTailCount).toBe(0);

    // Author v2.0: retire LEGACY A320 PINOUT, add ORD A320 task & ORD phone contact
    await page.click("#btn-studio-tab-documents");
    await page
      .locator("#studio-docs-list .studio-select-row", {
        hasText: "LEGACY A320 PINOUT"
      })
      .click();
    await page.click("#btn-studio-doc-delete");
    await page
      .locator(".modal-overlay")
      .getByRole("button", { name: "DELETE DOCUMENT", exact: true })
      .click();

    await page.click("#btn-studio-tab-tasks");
    await page.click("#btn-studio-new-task");
    await page.fill("#inp-studio-task-title", "A320 THS ACTUATOR LUBE");
    await page.selectOption("#sel-studio-task-ata", "27 FLIGHT CONTROLS");
    await page
      .locator("#studio-task-detail-pane .studio-fleet-selector")
      .getByRole("button", { name: "A320", exact: true })
      .click();
    await page.fill("#inp-studio-task-loto-loc", "49VU A02");
    await page.fill("#inp-studio-task-loto-desc", "ELAC 1");
    await page.click("#btn-studio-add-loto-step");

    await page.click("#btn-studio-tab-phone-links");
    await page.click("#btn-studio-dir-subtab-phone");
    await page.click("#btn-studio-add-phone");
    await page.fill("#inp-studio-phone-name", "ORD HGR CONTROL");
    await page.fill("#inp-studio-phone-number", "3125550199");
    await page.click('[data-station-chip="KORD"]');
    await page.click("#btn-studio-entry-save");

    // Inspect REVIEW CHANGES (N) before compiling v2.0: verify retired warning callout + COPY QA SUMMARY + OPEN IN TAB jump
    await page.click("#btn-studio-tab-publish");
    await page.fill("#inp-studio-pack-version", "2.0");
    await page.fill(
      "#inp-studio-release-notes",
      "Added ORD hangar phone + A320 THS task; retired legacy A320 pinout."
    );
    await expect(
      page.locator("#btn-studio-publish-review-changes")
    ).toHaveText("REVIEW CHANGES (3)");

    await page.click("#btn-studio-publish-review-changes");
    await expect(page.locator("#btn-studio-tab-review")).toHaveClass(/active/);
    await expect(page.locator("#studio-review-counts-readout")).toHaveText(
      "+2 ADDED • ~0 MODIFIED • -1 RETIRED"
    );

    await page
      .locator("#studio-review-queue-list .studio-review-queue-row", {
        hasText: "LEGACY A320 PINOUT"
      })
      .click();
    await expect(
      page.locator("#studio-review-retired-callout")
    ).toContainText("RETIRED");
    await page.click("#btn-studio-review-copy-summary");

    // Jump directly to A320 THS ACTUATOR LUBE in TASKS tab
    await page
      .locator("#studio-review-queue-list .studio-review-queue-row", {
        hasText: "A320 THS ACTUATOR LUBE"
      })
      .click();
    await page.click("#btn-studio-review-open-in-tab");
    await expect(page.locator("#btn-studio-tab-tasks")).toHaveClass(/active/);

    await page.click("#btn-studio-tab-publish");
    const v2DlPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    await v2DlPromise;

    // Author v3.0: add DFW 737-800 Quick Ref card + update DFW RAMP FREQUENCIES
    await page.click("#btn-studio-tab-documents");
    await page.click("#btn-studio-new-card");
    await page.fill("#inp-studio-doc-title", "B737 COLD WEATHER DEICE");
    await page.selectOption("#sel-studio-doc-ata", "30 ICE & RAIN");
    await page
      .locator("#studio-doc-detail-pane .studio-fleet-selector")
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await page.fill(
      "#inp-studio-card-body",
      "VERIFY ENGINE BLEED OFF BEFORE TYPE IV FLUID APPLICATION."
    );

    await page.click("#btn-studio-tab-publish");
    await page.fill("#inp-studio-pack-version", "3.0");
    await page.fill(
      "#inp-studio-release-notes",
      "Added B737 Cold Weather Deice card for DFW winter ops."
    );
    const v3DlPromise = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    const v3Buffer = await readFile((await (await v3DlPromise).path())!);

    // Verify RELEASE HISTORY modal shows all 3 active releases with search & COPY ENTRY
    await page.click("#btn-studio-release-history");
    const histModal = page.locator(
      '[data-modal-id="modal_studio_release_history"]'
    );
    await expect(histModal).toBeVisible();
    await expect(
      histModal.locator("#studio-release-history-list details")
    ).toHaveCount(3);
    await page.fill("#inp-studio-history-search", "WINTER");
    await expect(
      histModal.locator("#studio-release-history-list details")
    ).toHaveCount(1);
    await page.click('[data-copy-release-version="3.0"]');
    await page.click("#btn-studio-history-close");

    // Verify 0 post-load network calls & 0 bytes written to WebStorage / IDB / OPFS on /#studio
    const studioTrace = await page.evaluate(async () => {
      const dbs =
        typeof indexedDB.databases === "function"
          ? await indexedDB.databases()
          : [];
      const opfsEntries: string[] = [];
      if (navigator.storage && typeof navigator.storage.getDirectory === "function") {
        const root = await navigator.storage.getDirectory();
        // @ts-expect-error FileSystemDirectoryHandle async iterator in browser context
        for await (const [name] of root.entries()) {
          opfsEntries.push(String(name));
        }
      }
      return {
        ls: Object.keys(localStorage),
        ss: Object.keys(sessionStorage),
        idb: dbs.map((d) => d.name).filter(Boolean),
        opfs: opfsEntries
      };
    });
    expect(studioTrace).toEqual({ ls: [], ss: [], idb: [], opfs: [] });
    expect(studioPostLoadRequests).toEqual([]);

    // =========================================================================
    // PHASE 2: MECHANIC APP (/) — FRESH V1.0 + SKIPPED V1.0->V3.0 + 3 THEMES
    // =========================================================================
    recordStudioRequests = false;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await waitForServiceWorkerController(page);

    // Unlock Mechanic Profile at DFW with MY FLEETS = ["737-800"] ONLY
    await page.fill("#prof-last-name", "carter");
    await page.fill("#prof-first-initial", "m");
    await page.fill("#prof-station", "dfw");
    await page
      .locator("#page-profile")
      .getByRole("button", { name: "737-800", exact: true })
      .click();

    // 2A. Fresh install v1.0 via PROFILE -> RESTORE FROM BACKUP (.ZIP)
    const freshChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-workspace-restore-backup");
    const freshChooser = await freshChooserPromise;
    await freshChooser.setFiles({
      name: "downlock-pack-delta-line-pack-v1.0.zip",
      mimeType: "application/zip",
      buffer: v1Buffer
    });

    const previewModal = page.locator(
      '[data-modal-id="company-pack-preview-modal"]'
    );
    await expect(previewModal).toBeVisible();
    // Quiet ETOPS when disabled (no ETOPS count clutter)
    await expect(
      page.locator("#company-pack-preview-profile")
    ).not.toContainText("ETOPS:");
    // Fresh install displays v1.0 release notes + compact expandable WHAT'S INSIDE tree
    await expect(page.locator("#company-pack-release-notes")).toContainText(
      "Initial baseline pack for DFW and ORD line stations."
    );
    await expect(page.locator("#company-pack-whats-inside")).toContainText(
      "WHAT'S INSIDE"
    );

    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();
    await page.click("#btn-company-pack-done");

    // 2B. Skipped-version update v1.0 -> v3.0 via LIBRARY -> .ZIP BACKUP -> IMPORT LIBRARY (.ZIP)
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-zip-backup");
    await expect(page.locator("#lib-installed-pack-strip")).toContainText(
      "DELTA LINE PACK • V1.0"
    );

    const updChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-lib-import-zip");
    const updChooser = await updChooserPromise;
    await updChooser.setFiles({
      name: "downlock-pack-delta-line-pack-v3.0.zip",
      mimeType: "application/zip",
      buffer: v3Buffer
    });

    await expect(previewModal).toBeVisible();
    // Stacks BOTH v3.0 and skipped v2.0 release notes (excluding already-installed v1.0)
    const stackedNotes = page.locator("#company-pack-release-notes");
    await expect(stackedNotes).toContainText("RELEASE NOTES (V1.0 -> V3.0)");
    await expect(stackedNotes).toContainText(
      "Added B737 Cold Weather Deice card for DFW winter ops."
    );
    await expect(stackedNotes).toContainText(
      "Added ORD hangar phone + A320 THS task; retired legacy A320 pinout."
    );
    await expect(stackedNotes).not.toContainText("Initial baseline pack");

    // DFW + 737-800 matching item expanded on top; ORD / A320 items collapsed below
    const matchingDetails = page.locator("#company-pack-delta-matching");
    const otherDetails = page.locator("#company-pack-delta-other");
    await expect(matchingDetails).toHaveJSProperty("open", true);
    await expect(matchingDetails).toContainText("B737 COLD WEATHER DEICE");
    await expect(otherDetails).toHaveJSProperty("open", false);
    await expect(otherDetails).toContainText("A320 THS ACTUATOR LUBE");
    await expect(otherDetails).toContainText("ORD HGR CONTROL");
    await expect(otherDetails).toContainText("LEGACY A320 PINOUT");

    await page.click("#btn-company-pack-install");
    await expect(page.locator("#company-pack-complete-banner")).toBeVisible();

    // Post-install completion modal VIEW RELEASE NOTES closes completion modal (no stacked modals)
    await page.click("#btn-company-pack-view-release-notes");
    await expect(page.locator(".modal-overlay")).toHaveCount(1);
    await expect(
      page.locator('[data-modal-id="modal_company_pack_release_notes"]')
    ).toBeVisible();
    await expect(page.locator("#pack-release-notes-header")).toContainText(
      "DELTA LINE PACK • V3.0"
    );
    await page.click("#btn-pack-release-notes-close");

    // 2C. Recall VIEW RELEASE NOTES from LIBRARY -> .ZIP BACKUP across DARK, LIGHT, and STEALTH
    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.click("#rail-btn-profile");
      await page.click(`#btn-theme-${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      await page.click("#rail-btn-library");
      await page.click("#btn-lib-zip-backup");
      await expect(page.locator("#lib-installed-pack-strip")).toContainText(
        "DELTA LINE PACK • V3.0"
      );
      await page.click("#btn-lib-view-pack-release-notes");
      await expect(page.locator(".modal-overlay")).toHaveCount(1);
      const relModal = page.locator(
        '[data-modal-id="modal_company_pack_release_notes"]'
      );
      await expect(relModal).toBeVisible();
      await expect(relModal.locator("details").first()).toContainText("V3.0");
      await page.click("#btn-pack-release-notes-close");
    }

    expect(pageErrors).toEqual([]);
  });
});
