import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  holdElementWithMouse,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

async function expectTouch44(loc: Locator, label?: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label ?? "target"} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label ?? "target"} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoHorizontalOverflow(
  page: Page,
  label: string
): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function expectSingleRowIntegrity(
  page: Page,
  selector: string,
  label: string
): Promise<void> {
  const deltaY = await page.locator(selector).evaluate((row) => {
    const visible = Array.from(row.children).filter((el) => {
      const h = el as HTMLElement;
      const st = getComputedStyle(h);
      if (st.display === "none" || st.visibility === "hidden") return false;
      const r = h.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (visible.length <= 1) return 0;
    const r0 = visible[0]!.getBoundingClientRect();
    const mid0 = (r0.top + r0.bottom) / 2;
    let maxDiff = 0;
    for (const child of visible.slice(1)) {
      const r = child.getBoundingClientRect();
      const mid = (r.top + r.bottom) / 2;
      maxDiff = Math.max(maxDiff, Math.abs(mid - mid0));
    }
    return maxDiff;
  });
  expect(deltaY, `${label}: single-row strip wrapped`).toBeLessThanOrEqual(12);
}

/**
 * Generates a valid, self-contained multi-page PDF 1.4 binary buffer in pure ASCII.
 * When `pageLines` entries are empty strings, generates zero-text pages (simulating an un-OCR'd scan).
 */
function buildMinimalPdfBuffer(pageLines: readonly string[]): Buffer {
  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Helvetica Font
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  const pageObjNums: number[] = [];
  let nextId = 4;
  const pageAndContentObjs: string[] = [];

  for (const text of pageLines) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageObjNums.push(pageId);

    const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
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

async function unlockProfileWith737(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "smith");
  await page.fill("#prof-first-initial", "j");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

test.describe("DownLock HUD Build Queue #11 — PDF Page Jump/Search/Resume & Extensible TOOL BOX / TOOL BAR / TOOL BAG", () => {
  test("Q11.1: PDF page jump, Return-to-Top ⤒, case-insensitive text search with amber highlights, zero-text PDF notice, and persistent lastPage resume across viewports", async ({
    page
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await unlockProfileWith737(page);

    await page.click("#rail-btn-library");

    // 1. Add a 4-page searchable PDF
    const multiPagePdf = buildMinimalPdfBuffer([
      "PAGE ONE HYDRAULIC PUMP PRESSURE CHECK",
      "PAGE TWO AUXILIARY PUMP BYPASS VALVE",
      "PAGE THREE NOSE GEAR STEERING ACTUATOR",
      "PAGE FOUR STANDBY PUMP CASE DRAIN"
    ]);

    await page.click("#btn-lib-add-doc");
    await expect(page.locator(".modal-title")).toHaveText("ADD LOCAL DOCUMENT");
    await page.fill("#inp-doc-title", "737NG HYD PANEL PDF");
    const fc1Promise = page.waitForEvent("filechooser");
    await page.click("#btn-doc-add-file");
    const fc1 = await fc1Promise;
    await fc1.setFiles({
      name: "737ng-hyd-panels.pdf",
      mimeType: "application/pdf",
      buffer: multiPagePdf
    });
    await page.locator(".modal-box").getByRole("button", { name: "SAVE ON DEVICE" }).click();
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    // 2. Add a 1-page un-OCR'd zero-text PDF
    const scannedPdf = buildMinimalPdfBuffer([""]);
    await page.click("#btn-lib-add-doc");
    await page.fill("#inp-doc-title", "SCANNED DIAGRAM ONLY");
    const fc2Promise = page.waitForEvent("filechooser");
    await page.click("#btn-doc-add-file");
    const fc2 = await fc2Promise;
    await fc2.setFiles({
      name: "scanned-diagram.pdf",
      mimeType: "application/pdf",
      buffer: scannedPdf
    });
    await page.locator(".modal-box").getByRole("button", { name: "SAVE ON DEVICE" }).click();
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    // 3. Open 4-page searchable PDF at 360x800 and verify toolbar ergonomics
    await page.locator(".doc-item-main", { hasText: "737NG HYD PANEL PDF" }).click();
    await expect(page.locator("#btn-pdf-page-pill")).toHaveText("PG 1 / 4", {
      timeout: 15_000
    });
    await expect(page.locator(".pdf-page-canvas")).toHaveCount(4);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouch44(page.locator("#btn-pdf-page-pill"), `${vp.name} page pill`);
      await expectTouch44(page.locator("#btn-pdf-top"), `${vp.name} top btn`);
      await expectTouch44(page.locator("#btn-pdf-search-toggle"), `${vp.name} search btn`);
      await expectSingleRowIntegrity(page, ".pdf-nav-row", `${vp.name} pdf-nav-row`);
      await expectSingleRowIntegrity(page, ".doc-viewer-zoom-row", `${vp.name} zoom-row`);
      await expectNoHorizontalOverflow(page, `${vp.name} PDF viewer`);
    }

    await page.setViewportSize({ width: 360, height: 800 });

    // 4. Inline Page Jump -> Page 3
    await page.click("#btn-pdf-page-pill");
    await expect(page.locator("#inp-pdf-page-jump")).toBeVisible();
    await page.fill("#inp-pdf-page-jump", "3");
    await page.click("#btn-pdf-page-go");
    await expect(page.locator("#btn-pdf-page-pill")).toHaveText("PG 3 / 4");

    // 5. Close viewer and reopen -> resumes automatically on saved lastPage (PG 3 / 4)
    await page.click(".modal-close-x");
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    await page.locator(".doc-item-main", { hasText: "737NG HYD PANEL PDF" }).click();
    await expect(page.locator("#btn-pdf-page-pill")).toHaveText("PG 3 / 4", {
      timeout: 15_000
    });

    // 6. Return-to-Top (⤒) snaps back to Page 1 in 1 tap
    await page.click("#btn-pdf-top");
    await expect(page.locator("#btn-pdf-page-pill")).toHaveText("PG 1 / 4");

    // 7. Text Search ("pump") highlights 3 matches in amber, steps ▼ / ▲, survives zoom, and clears on ✕
    await page.click("#btn-pdf-search-toggle");
    await expect(page.locator("#pdf-search-strip")).toBeVisible();
    await expectTouch44(page.locator("#btn-pdf-search-prev"), "prev match");
    await expectTouch44(page.locator("#btn-pdf-search-next"), "next match");
    await expectTouch44(page.locator("#btn-pdf-search-close"), "close search");

    await page.fill("#inp-pdf-search", "pump");
    await expect(page.locator("#pdf-search-status")).toHaveText("1 / 3");
    await expect(page.locator(".pdf-search-highlight")).toHaveCount(3);
    await expect(page.locator(".pdf-search-highlight.is-active")).toHaveCount(1);

    await page.click("#btn-pdf-search-next");
    await expect(page.locator("#pdf-search-status")).toHaveText("2 / 3");
    await expect(page.locator("#btn-pdf-page-pill")).toHaveText("PG 2 / 4");

    // Touch coarse-pointer default hides [- / 100% / +]; 2-finger pinch-to-zoom reveals quiet 100% reset pill & re-mounts percentage-aligned amber highlight overlays automatically
    await expect(
      page.locator('.doc-viewer-zoom-row button[aria-label="RESET ZOOM"]')
    ).toBeHidden();
    await page.evaluate(() => {
      const wrap = document.querySelector<HTMLElement>(".pdf-canvas-scroll")!;
      const mkTouch = (x: number, y: number, id: number): Touch =>
        new Touch({ identifier: id, target: wrap, clientX: x, clientY: y });
      wrap.dispatchEvent(new TouchEvent("touchstart", { touches: [mkTouch(100, 200, 1), mkTouch(200, 200, 2)], bubbles: true }));
      wrap.dispatchEvent(new TouchEvent("touchmove", { touches: [mkTouch(75, 200, 1), mkTouch(225, 200, 2)], bubbles: true, cancelable: true }));
      wrap.dispatchEvent(new TouchEvent("touchend", { touches: [], bubbles: true }));
    });
    await expect(page.locator("#btn-pdf-pinch-reset")).toHaveText("100%");
    await expect(page.locator(".pdf-search-highlight")).toHaveCount(3);

    await page.click("#btn-pdf-search-prev");
    await expect(page.locator("#pdf-search-status")).toHaveText("1 / 3");

    await page.click("#btn-pdf-search-close");
    await expect(page.locator("#pdf-search-strip")).toBeHidden();
    await expect(page.locator(".pdf-search-highlight")).toHaveCount(0);
    await page.click(".modal-close-x");

    // 8. Zero-text image PDF displays calm "NO SEARCHABLE TEXT IN THIS PDF" message
    await page.locator(".doc-item-main", { hasText: "SCANNED DIAGRAM ONLY" }).click();
    await expect(page.locator("#btn-pdf-page-pill")).toHaveText("PG 1 / 1", {
      timeout: 15_000
    });
    await page.click("#btn-pdf-search-toggle");
    await expect(page.locator("#pdf-search-status")).toHaveText(
      "NO SEARCHABLE TEXT IN THIS PDF"
    );
    await expect(page.locator("#btn-pdf-search-prev")).toBeDisabled();
    await expect(page.locator("#btn-pdf-search-next")).toBeDisabled();
    await expectNoHorizontalOverflow(page, "360x800 zero-text PDF search strip");
    await page.click(".modal-close-x");
  });

  test("Q11.2: 3-tab LIBRARY TOOL BOX CONFIG, fixed AIRCRAFT OVERVIEW TOOL BAR (#1–#3 portrait cap + #4+ overflow into TOOL BAG vs wide iPad fit), Workspace .json round-trip, and Airplane Mode lazy-chunk tool launch", async ({
    page,
    context
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await unlockProfileWith737(page);

    // Wait for Service Worker precaching so Airplane Mode lazy-chunk test uses real SW cache
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });

    // Open an aircraft tab (N737SW) — verify HOME has NO TOOL BAR card, while AIRCRAFT OVERVIEW has it
    await page.click("#rail-btn-home");
    await expect(page.locator("#page-home #ac-overview-toolbar")).toHaveCount(0);
    await page.fill("#home-tail-input", "N737SW");
    await page.click("#btn-home-add-ac");

    // Verify fixed TOOL BAR sits directly between CREW COMMS (.ac-action-grid) and NOTEPAD / PHOTOS (.notepad-card)
    const toolbarOrderOk = await page.evaluate(() => {
      const children = Array.from(document.querySelectorAll("#page-overview > *"));
      const gridIdx = children.findIndex((el) => el.classList.contains("ac-action-grid"));
      const barIdx = children.findIndex((el) => el.id === "ac-overview-toolbar");
      const padIdx = children.findIndex((el) => el.classList.contains("notepad-card"));
      return gridIdx !== -1 && barIdx === gridIdx + 1 && padIdx === barIdx + 1;
    });
    expect(toolbarOrderOk).toBe(true);

    // Reserved Q15.1 far-left timers anchor exists; default blank install shows 0 BAR icons
    await expect(
      page.locator('#ac-overview-toolbar [data-slot="timers-anchor"]')
    ).toHaveCount(1);
    await expect(page.locator("#ac-overview-toolbar .ac-toolbar-tool-btn")).toHaveCount(0);
    await expectTouch44(page.locator("#btn-ac-tool-bag"), "TOOL BAG button");

    // Empty TOOL BAG modal: verify Two-Display empty-state copy (no em-dash) + corner ⚙ jumping to CONFIG
    await page.click("#btn-ac-tool-bag");
    await expect(page.locator(".tool-bag-empty-title")).toHaveText(
      "NO TOOLS IN YOUR BAG YET"
    );
    await expect(page.locator("#btn-tool-bag-open-toolbox")).toBeVisible();
    await expectTouch44(page.locator("#btn-tool-bag-config"), "TOOL BAG corner gear");

    await page.click("#btn-tool-bag-config");
    await expect(page.locator("#modal_ac_tool_bag")).toHaveCount(0);

    // Verify we landed directly on LIBRARY -> TOOL BOX dedicated CONFIG sub-view at 360x800
    await expect(page.locator("#btn-toolbox-config-back")).toBeVisible();
    await expectTouch44(page.locator("#btn-toolbox-config-back"), "← TOOL BOX back");
    await expect(page.locator("#btn-toolbox-config-toggle")).toHaveText("DONE");
    await expectTouch44(page.locator("#btn-toolbox-config-toggle"), "CONFIG DONE");
    await expectNoHorizontalOverflow(page, "360x800 TOOL BOX CONFIG");

    // Assign 5 tools to BAR, 1 tool to BAG, and 1 tool to HIDE
    const assignTool = async (toolId: string, placement: string): Promise<void> => {
      const selector = `[data-cfg-tool-id="${toolId}"] button[data-placement="${placement}"]`;
      await expectTouch44(page.locator(selector), `${toolId} -> ${placement}`);
      await page.locator(selector).click();
      await expect(page.locator(selector)).toHaveAttribute("aria-pressed", "true");
    };

    await assignTool("torque", "bar");
    await assignTool("units", "bar");
    await assignTool("mix-ratio", "bar");
    await assignTool("leak-rate", "bar");
    await assignTool("electrical", "bar");
    await assignTool("tap-clear", "bag");
    await assignTool("ruler", "hide");

    // Verify #1–#3 carry MOBILE BAR badge and reorder #3 (MIX RATIO) up to #2 via vertical UP arrow
    await expect(page.locator(".toolbox-mobile-badge")).toHaveCount(3);
    await page
      .locator('[data-bar-order-tool-id="mix-ratio"] button[aria-label*="HIGHER"]')
      .click();

    await expect(
      page.locator("[data-bar-order-tool-id]").nth(1)
    ).toHaveAttribute("data-bar-order-tool-id", "mix-ratio");

    const orderedBarIds = await page
      .locator("[data-bar-order-tool-id]")
      .evaluateAll((els) =>
        els.map((e) => (e as HTMLElement).dataset.barOrderToolId)
      );
    expect(orderedBarIds).toEqual([
      "torque",
      "mix-ratio",
      "units",
      "leak-rate",
      "electrical"
    ]);

    // Exit CONFIG -> verify Browse mode restores single-row 3-tab bar, 12 active tools + collapsed HIDDEN TOOLS (1) drawer
    await page.click("#btn-toolbox-config-toggle");
    await expect(page.locator("#btn-lib-tab-toolbox")).toHaveClass(/active/);
    await expectSingleRowIntegrity(page, "#page-library .mode-tabs-3", "360x800 LIBRARY 3-tab bar");
    await expectTouch44(page.locator("#btn-lib-tab-docs"), "DOCUMENTS tab");
    await expectTouch44(page.locator("#btn-lib-tab-tasks"), "TASKS tab");
    await expectTouch44(page.locator("#btn-lib-tab-toolbox"), "TOOL BOX tab");
    await expect(page.locator("#btn-toolbox-config-toggle")).toHaveText("CONFIG");
    await expect(page.locator(".toolbox-tool-card")).toHaveCount(12);
    await expect(page.locator("#btn-toolbox-hidden-toggle")).toContainText(
      "HIDDEN TOOLS (1)"
    );

    // Check AIRCRAFT OVERVIEW fixed TOOL BAR across Mobile Portrait (360x800, 390x844) vs Wide Display (844x390, 834x1194)
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();

    for (const narrow of [
      { width: 360, height: 800, name: "360x800" },
      { width: 390, height: 844, name: "390x844" }
    ]) {
      await page.setViewportSize({ width: narrow.width, height: narrow.height });
      // Strictly capped to #1–#3 on <= 480px portrait
      await expect(
        page.locator("#ac-overview-toolbar .ac-toolbar-tool-btn")
      ).toHaveCount(3);
      await expectSingleRowIntegrity(
        page,
        "#ac-overview-toolbar",
        `${narrow.name} overview toolbar`
      );
      await expectNoHorizontalOverflow(page, `${narrow.name} overview toolbar`);

      // Open TOOL BAG: #4 (LEAK RATE) and #5 (OHM'S LAW) overflow ahead of TAP & CLEAR (BAG)
      await page.click("#btn-ac-tool-bag");
      const bagIds = await page
        .locator(".tool-bag-tile")
        .evaluateAll((els) =>
          els.map((e) => (e as HTMLElement).dataset.toolId)
        );
      expect(bagIds).toEqual(["leak-rate", "electrical", "tap-clear"]);
      await expect(page.locator(".tool-bag-overflow-tag")).toHaveCount(2);
      await page.click(".modal-close-x");
    }

    for (const wide of [
      { width: 844, height: 390, name: "844x390" },
      { width: 834, height: 1194, name: "834x1194" }
    ]) {
      await page.setViewportSize({ width: wide.width, height: wide.height });
      // Wide Display fits all 5 pinned BAR icons without scrolling
      await expect(
        page.locator("#ac-overview-toolbar .ac-toolbar-tool-btn")
      ).toHaveCount(5);
      await expectSingleRowIntegrity(
        page,
        "#ac-overview-toolbar",
        `${wide.name} overview toolbar`
      );
      await expectNoHorizontalOverflow(page, `${wide.name} overview toolbar`);

      await page.click("#btn-ac-tool-bag");
      const bagIds = await page
        .locator(".tool-bag-tile")
        .evaluateAll((els) =>
          els.map((e) => (e as HTMLElement).dataset.toolId)
        );
      expect(bagIds).toEqual(["tap-clear"]);
      await page.click(".modal-close-x");
    }

    // Clean-Slate .ZIP Backup Export -> Reset Defaults -> Restore Round-Trip
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.click("#rail-btn-profile");

    const downloadPromise = page.waitForEvent("download");
    await page.click("#btn-save-full-backup-zip");
    const download = await downloadPromise;
    const savedZipPath = await download.path();
    expect(savedZipPath).toBeTruthy();

    // Reset layout in LIBRARY -> TOOL BOX -> CONFIG via 700ms hold + 5s Undo
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");
    await page.click("#btn-toolbox-config-toggle");
    await holdElementWithMouse(page, page.locator("#btn-toolbox-reset-defaults"), 760);
    await expect(page.locator("[data-bar-order-tool-id]")).toHaveCount(0);

    // Restore .ZIP backup and verify BAR / BAG / HIDE layout is restored
    await page.click("#rail-btn-profile");
    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.click("#btn-workspace-restore-backup");
    const chooser = await fileChooserPromise;
    await chooser.setFiles(savedZipPath!);
    await page.click("#btn-restore-my-workspace");
    await page.click("#btn-post-restore-go-home");

    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await expect(
      page.locator("#ac-overview-toolbar .ac-toolbar-tool-btn")
    ).toHaveCount(5);

    // Enable Airplane Mode (100% offline) and launch lazy-loaded tools from TOOL BAR & TOOL BAG
    await waitForServiceWorkerController(page);
    await context.setOffline(true);

    // 1. Launch TORQUE from fixed TOOL BAR in Airplane Mode & verify 180° L <= E safety guard
    await page.click('#ac-overview-toolbar [data-tool-id="torque"]');
    await expect(page.locator(".modal-title")).toHaveText("TORQUE");
    await expect(page.locator(".tool-output-card")).toHaveClass(/is-idle/);
    await page.fill("#inp-tool-torque-val", "100");
    await page.fill("#inp-tool-torque-l", "10");
    await page.fill("#inp-tool-torque-e", "2");
    await expect(page.locator(".tool-output-primary")).toContainText("83.33 IN-LBS");
    await page.locator(".tool-chip-btn", { hasText: "180°" }).click();
    await page.fill("#inp-tool-torque-l", "6");
    await page.fill("#inp-tool-torque-e", "6");
    await expect(page.locator(".tool-output-card")).toHaveClass(/is-caution/);
    await expect(page.locator(".tool-output-primary")).toContainText(
      "L MUST EXCEED EXTENSION E"
    );
    await page.click(".modal-close-x");

    // 2. Launch TAP & CLEAR from TOOL BAG in Airplane Mode -> closes TOOL BAG so 1 close returns to AIRCRAFT OVERVIEW
    await page.click("#btn-ac-tool-bag");
    await page.click('.tool-bag-tile[data-tool-id="tap-clear"]');
    await expect(page.locator(".modal-overlay")).toHaveCount(1);
    await expect(page.locator(".modal-title")).toHaveText("TAP & CLEAR");
    await expect(page.locator(".tool-output-primary")).toContainText("#7");
    await page.click(".modal-close-x");
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    await context.setOffline(false);
  });
});
