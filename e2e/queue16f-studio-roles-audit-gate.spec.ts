import { readFile } from "node:fs/promises";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  computeBorderContrastRatio,
  computeContrastRatio,
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

function buildMinimalPdfBuffer(pageLines: readonly string[]): Buffer {
  const objects: string[] = ["1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"];
  const pageObjNums: number[] = [];
  let nextId = 4;
  const pageAndContentObjs: string[] = [];

  for (const text of pageLines) {
    const pageId = nextId++;
    const contentId = nextId++;
    pageObjNums.push(pageId);
    const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const streamBody = `BT /F1 18 Tf 48 520 Td (${escaped}) Tj ET`;
    pageAndContentObjs.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 660] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
      `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, "utf8")} >>\nstream\n${streamBody}\nendstream\nendobj\n`
    );
  }

  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjNums.length} >>\nendobj\n`,
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    ...pageAndContentObjs
  );

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

test.describe("Build Queue #16F — DownLock Studio Pass 6: CREATE | AUDIT | PUBLISH 3-Role Workflow, Desktop Workbench Density, STEALTH Parity & Tamper-Evident COMPLETE AUDIT Gate", () => {
  test(
    "verifies 3-role landing & gated pipeline locking, fine-pointer 32-36px Desktop Density, STEALTH #000000 OLED contrast, de-cluttered AUDIT workbench (0 nested scrollbars, single-row top bar, SECTION select, ◆ ETOPS), COMPLETE AUDIT FAIL/PASS signing, PUBLISH tamper detection, 0 trace/0 network, and mechanic >=44px compatibility",
    { tag: "@smoke" },
    async ({ browser, page: touchMechanicPage }) => {
      const desktopCtx = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        hasTouch: false,
        isMobile: false
      });
      const page = await desktopCtx.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.addInitScript(() => {
        let copied = "";
        Object.defineProperty(window, "__studioCopiedText", {
          get: () => copied,
          set: (v: string) => {
            copied = v;
          }
        });
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (txt: string) => {
              (window as unknown as { __studioCopiedText: string }).__studioCopiedText = txt;
            }
          }
        });
      });

      const postLoadRequests: string[] = [];
      let trackRequests = false;
      page.on("request", (req) => {
        const url = req.url();
        if (trackRequests && !url.startsWith("blob:") && !url.startsWith("data:")) {
          postLoadRequests.push(url);
        }
      });

      await page.goto("/#studio");
      await expect(page.locator("#studio-root")).toBeVisible();
      await page.waitForTimeout(350);
      trackRequests = true;

      // 1. Persistent CREATE | AUDIT | PUBLISH 3-Role Top Bar & Role-Organized Fresh Landing Views
      const roleBtns = page.locator("#studio-roles-bar .studio-role-btn");
      await expect(roleBtns).toHaveText(["CREATE", "AUDIT", "PUBLISH"]);
      await expect(page.locator("#studio-landing-screen")).toBeVisible();
      await expect(page.locator("#btn-studio-open-folder")).toBeVisible();
      await expect(page.locator("#btn-studio-open-zip")).toBeVisible();
      await expect(page.locator("#btn-studio-start-new")).toBeVisible();

      // Desktop Workbench Density spot-check (32-36px fine-pointer controls at 1280x720)
      for (const sel of [
        "#btn-studio-role-create",
        "#btn-studio-copy-diagnostics",
        "#btn-studio-theme-stealth",
        "#btn-studio-guide"
      ]) {
        const box = await page.locator(sel).boundingBox();
        expect(box, sel).not.toBeNull();
        expect(box!.height, `${sel} fine-pointer height >= 32px`).toBeGreaterThanOrEqual(31.5);
        expect(box!.height, `${sel} fine-pointer height <= 37px`).toBeLessThanOrEqual(37);
      }

      // Switch across AUDIT and PUBLISH landing screens before any pack is started
      await page.click("#btn-studio-role-audit");
      await expect(page.locator("#studio-audit-landing-panel")).toBeVisible();
      await expect(page.locator("#btn-studio-audit-landing-proposed")).toBeVisible();
      await expect(page.locator("#btn-studio-audit-landing-base")).toBeVisible();

      await page.click("#btn-studio-role-publish");
      await expect(page.locator("#studio-publish-landing")).toBeVisible();
      await expect(page.locator("#btn-studio-publish-load-zip")).toBeVisible();

      // STEALTH OLED theme parity (#000000 canvas + window-switch reassertion + 0 storage writes)
      await page.click("#btn-studio-theme-stealth");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "stealth");
      const stealthCanvasBg = await page.evaluate(() => {
        document.documentElement.setAttribute("data-theme", "light");
        window.dispatchEvent(new Event("focus"));
        return {
          attr: document.documentElement.getAttribute("data-theme"),
          bg: getComputedStyle(document.getElementById("studio-root")!).backgroundColor,
          meta: document.querySelector('meta[name="theme-color"]')?.getAttribute("content")
        };
      });
      expect(stealthCanvasBg).toEqual({
        attr: "stealth",
        bg: "rgb(0, 0, 0)",
        meta: "#000000"
      });

      // 2. CREATE 7-Sub-Tab Pipeline & Gated Pipeline Locking
      await page.click("#btn-studio-role-create");
      await page.click("#btn-studio-start-new");
      await expect(page.locator("#studio-workspace-header")).toBeVisible();
      await expect(page.locator("#studio-tabs-bar .studio-tab-btn")).toHaveText([
        "COMPANY PROFILE",
        "FLEET",
        "DOCUMENTS",
        "TASKS",
        "LOTO CONFIG",
        "PHONE & LINKS",
        "WEATHER ALERTS",
        "PACKAGE"
      ]);

      // AUDIT and PUBLISH immediately locked when a pack is started/edited in CREATE
      await expect(page.locator("#btn-studio-role-audit")).toHaveAttribute("aria-disabled", "true");
      await expect(page.locator("#btn-studio-role-publish")).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      // Verify STEALTH recessed disabled contrast >= 4.5:1 text on locked role tab
      expect(await computeContrastRatio(page, "#btn-studio-role-audit")).toBeGreaterThanOrEqual(
        4.5
      );

      // Clicking locked AUDIT shows lock toast and keeps user in CREATE
      await page.click("#btn-studio-role-audit", { force: true });
      await expect(page.locator("#studio-tabs-bar")).toBeVisible();

      // Author v1.0 ETOPS pack across sections
      await page.fill("#inp-studio-profile-pack-name", "pacific etops ops");
      await page.fill("#inp-studio-profile-pack-id", "pacific-etops-ops");
      await page.locator("#inp-studio-profile-pack-id").dispatchEvent("change");
      await page
        .locator("#studio-company-fleets-section")
        .getByRole("button", { name: "737-800", exact: true })
        .click();
      await page.click("#btn-studio-profile-etops-enabled");

      await page.click("#btn-studio-tab-fleet");
      await page.fill("#inp-studio-roster-tail", "N818PA");
      await page.fill("#inp-studio-roster-nose", "818");
      await page.click("#btn-studio-roster-new-etops");
      await page.click("#btn-studio-add-roster-aircraft");

      await page.click("#btn-studio-tab-documents");
      const pdfChooser = page.waitForEvent("filechooser");
      await page.click("#btn-studio-add-doc-file");
      await (
        await pdfChooser
      ).setFiles({
        name: "hyd-etops-v1.pdf",
        mimeType: "application/pdf",
        buffer: buildMinimalPdfBuffer(["PACIFIC ETOPS HYD SCHEMATIC PAGE 1"])
      });
      await expect(page.locator("#studio-docs-list .studio-select-row")).toHaveCount(1);
      await page.fill("#inp-studio-doc-title", "B737 ETOPS HYD SCHEMATIC");
      await page.selectOption("#sel-studio-doc-ata", "29 HYD");
      await page
        .locator("#studio-doc-detail-pane .studio-fleet-selector")
        .getByRole("button", { name: "737-800", exact: true })
        .click();

      // Verify unfiltered true-color PDF canvas preview in STEALTH
      await page.click("#btn-studio-doc-preview");
      await expect(page.locator('[data-modal-id="modal_studio_doc_preview"]')).toBeVisible();
      const pdfCanvasFilter = await page
        .locator(".studio-preview-pdf-canvas")
        .evaluate((el) => getComputedStyle(el).filter);
      expect(pdfCanvasFilter).toBe("none");
      await page.click("#btn-studio-doc-preview-close");

      await page.click("#btn-studio-tab-tasks");
      await page.click("#btn-studio-new-task");
      await page.fill("#inp-studio-task-title", "IDG OIL FILTER ETOPS CHECK");
      await page.selectOption("#sel-studio-task-ata", "79 ENGINE OIL");
      await page
        .locator("#studio-task-detail-pane .studio-fleet-selector")
        .getByRole("button", { name: "737-800", exact: true })
        .click();
      await page.fill("#inp-studio-task-loto-loc", "P6-2 A1");
      await page.fill("#inp-studio-task-loto-desc", "GEN 1 FIELD");
      await page.click("#btn-studio-add-loto-step");

      await page.click("#btn-studio-tab-phone-links");
      await page.click("#btn-studio-dir-subtab-config");
      await page.fill("#inp-studio-new-station", "KDFW");
      await page.click("#btn-studio-add-station");
      await page.click("#btn-studio-dir-subtab-phone");
      await page.click("#btn-studio-add-phone");
      await page.fill("#inp-studio-phone-name", "PACIFIC MOC ETOPS DESK");
      await page.fill("#inp-studio-phone-number", "2145550190");
      await page.click('[data-station-chip="KDFW"]');
      await page.click("#btn-studio-entry-save");

      // Go to PACKAGE sub-tab: 0 flyer controls in CREATE, compile candidate unlocks AUDIT while keeping PUBLISH locked
      await page.click("#btn-studio-tab-package");
      await expect(page.locator("#studio-package-pack-name-readout")).toHaveText(
        "PACIFIC ETOPS OPS"
      );
      await expect(page.locator("#studio-flyer-preview")).toHaveCount(0);
      await page.fill("#inp-studio-pack-version", "1.0");
      await page.fill("#inp-studio-release-notes", "Initial v1.0 Pacific ETOPS baseline.");

      const draftDl1Promise = page.waitForEvent("download");
      await page.click("#btn-studio-download-zip");
      const unsignedDraftBuffer = await readFile((await (await draftDl1Promise).path())!);

      await expect(page.locator("#btn-studio-role-audit")).not.toHaveAttribute(
        "aria-disabled",
        "true"
      );
      await expect(page.locator("#btn-studio-role-publish")).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      await expect(page.locator("#btn-studio-proceed-to-audit")).toBeVisible();

      // Return to CREATE and make an edit -> immediately invalidates & relocks AUDIT!
      await page.click("#btn-studio-tab-tasks");
      await page.fill("#inp-studio-task-note", "VERIFY IDG FILTER BYPASS POPPET");
      await page.click("#btn-studio-add-note-step");
      await expect(page.locator("#btn-studio-role-audit")).toHaveAttribute("aria-disabled", "true");

      // Re-compile candidate in PACKAGE and proceed to AUDIT
      await page.click("#btn-studio-tab-package");
      await page.fill("#inp-studio-release-notes", "Initial v1.0 Pacific ETOPS pack.");
      const draftDl2Promise = page.waitForEvent("download");
      await page.click("#btn-studio-download-zip");
      await draftDl2Promise;
      await page.click("#btn-studio-proceed-to-audit");

      // Clear auto-populated baseline if any so we test brand-new v1.0 no-base audit (+ ADDED across all items)
      const clearBaseLoc = page.locator("#btn-studio-audit-clear-base");
      if ((await clearBaseLoc.count()) > 0) {
        await clearBaseLoc.click();
      }

      // 3. De-Cluttered AUDIT Workbench Geometry & Contrast Across 1280x720 & 1920x1080 and DARK | LIGHT | STEALTH
      await expect(page.locator("#studio-audit-readonly-badge")).toHaveCount(0);
      await expect(page.locator("#btn-studio-audit-exit")).toHaveCount(0);
      await expect(page.locator("#btn-studio-review-mark-reviewed")).toHaveCount(0);
      await expect(page.locator("#btn-studio-review-inspector-mark")).toHaveCount(1);

      for (const vp of [
        { width: 1280, height: 720 },
        { width: 1920, height: 1080 }
      ]) {
        await page.setViewportSize(vp);
        for (const theme of ["dark", "light", "stealth"] as const) {
          await page.click(`#btn-studio-theme-${theme}`);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

          const auditLayout = await page.evaluate(() => {
            const topBtns = Array.from(
              document.querySelectorAll<HTMLElement>("#studio-audit-topbar button")
            );
            const mids = topBtns.map((b) => {
              const r = b.getBoundingClientRect();
              return (r.top + r.bottom) / 2;
            });
            const maxTopDelta = Math.max(...mids) - Math.min(...mids);

            const statusBar = document.getElementById("studio-review-status-filters")!;
            const statusBtns = Array.from(statusBar.querySelectorAll<HTMLElement>("button"));
            const statusMids = statusBtns.map((b) => {
              const r = b.getBoundingClientRect();
              return (r.top + r.bottom) / 2;
            });
            const statusWrapDelta = Math.max(...statusMids) - Math.min(...statusMids);

            const rail = document.getElementById("studio-review-queue-rail")!;
            const qList = document.getElementById("studio-review-queue-list")!;
            const firstMeta = qList.querySelector<HTMLElement>(".studio-row-meta")!;
            const metaCs = getComputedStyle(firstMeta);

            return {
              singleRowTopBar: maxTopDelta <= 4,
              singleRowStatus:
                statusWrapDelta <= 3 && statusBar.scrollWidth <= statusBar.clientWidth + 1,
              railOverflowY: getComputedStyle(rail).overflowY,
              queueOverflowY: getComputedStyle(qList).overflowY,
              subtitleEllipsis:
                metaCs.whiteSpace === "nowrap" && metaCs.textOverflow === "ellipsis",
              noPageOverflowX: document.documentElement.scrollWidth <= window.innerWidth + 1
            };
          });
          expect(auditLayout, `AUDIT layout @ ${vp.width}x${vp.height} ${theme}`).toEqual({
            singleRowTopBar: true,
            singleRowStatus: true,
            railOverflowY: "hidden",
            queueOverflowY: "auto",
            subtitleEllipsis: true,
            noPageOverflowX: true
          });

          expect(
            await computeContrastRatio(page, ".studio-review-sym.is-added"),
            `+ ADDED contrast @ ${theme}`
          ).toBeGreaterThanOrEqual(4.5);
          expect(
            await computeBorderContrastRatio(page, ".studio-review-sym.is-added"),
            `+ ADDED border contrast @ ${theme}`
          ).toBeGreaterThanOrEqual(3.0);
        }
      }

      await page.setViewportSize({ width: 1280, height: 720 });
      await page.click("#btn-studio-theme-stealth");

      // Verify SECTION <select> counts & standardized ◆ ETOPS badge + tooltip
      const secOptions = await page.locator("#sel-studio-review-section option").allTextContents();
      expect(secOptions[0]).toMatch(/^ALL SECTIONS \(\d+\)$/);
      expect(secOptions.some((o) => o.startsWith("FLEET / ETOPS ("))).toBe(true);

      const etopsPill = page.locator("#studio-review-queue-list .studio-review-etops-pill").first();
      await expect(etopsPill).toBeVisible();
      await expect(etopsPill).toHaveText("ETOPS");
      expect(await etopsPill.getAttribute("title")).toContain("ETOPS-relevant change");

      // Verify AUDIT -> PREVIEW AS MECHANIC hydrates purely in volatile RAM without authoring jump button
      await page.click("#btn-studio-audit-preview-mechanic");
      await expect(page.locator('[data-modal-id="modal_studio_preview_mechanic"]')).toBeVisible();
      await expect(page.locator("#studio-sim-results-list")).toContainText(
        "B737 ETOPS HYD SCHEMATIC"
      );
      await page.click("#btn-studio-sim-close");

      // 4. COMPLETE AUDIT Modal: Neither Pre-Selected, Unreviewed PASS Hard-Block, Immediate FAIL Rejection, Then Full PASS
      const totalAuditItems = await page
        .locator("#studio-review-queue-list .studio-review-queue-row")
        .count();
      expect(totalAuditItems).toBeGreaterThanOrEqual(5);

      await page.click("#btn-studio-complete-audit");
      const auditModal = page.locator('[data-modal-id="modal_studio_complete_audit"]');
      await expect(auditModal).toBeVisible();
      await expect(page.locator("#btn-studio-audit-result-pass")).toHaveAttribute(
        "aria-pressed",
        "false"
      );
      await expect(page.locator("#btn-studio-audit-result-fail")).toHaveAttribute(
        "aria-pressed",
        "false"
      );
      await expect(page.locator("#btn-studio-audit-submit")).toBeDisabled();
      await expect(page.locator("#studio-audit-unreviewed-block")).toContainText(
        `REVIEW ALL REMAINING ITEMS (${totalAuditItems} OF ${totalAuditItems} UNREVIEWED) BEFORE APPROVING`
      );

      // Selecting PASS — APPROVE stays disabled even after filling AUDITED BY while items remain unreviewed
      await page.click("#btn-studio-audit-result-pass");
      await page.fill("#inp-studio-audit-by", "J. CARTER #48210");
      await expect(page.locator("#btn-studio-audit-submit")).toHaveText("APPROVE & EXPORT .ZIP");
      await expect(page.locator("#btn-studio-audit-submit")).toBeDisabled();

      // Selecting FAIL — REJECT requires FINDINGS, then records rejection immediately while keeping PUBLISH locked
      await page.click("#btn-studio-audit-result-fail");
      await expect(page.locator("#btn-studio-audit-submit")).toHaveText("RECORD REJECTION");
      await expect(page.locator("#btn-studio-audit-submit")).toBeDisabled();
      await page.fill(
        "#inp-studio-audit-findings",
        "Verify hydraulic reservoir bleed note before releasing."
      );
      await expect(page.locator("#btn-studio-audit-submit")).toBeEnabled();
      await page.click("#btn-studio-audit-submit");
      await expect(auditModal).toHaveCount(0);

      await expect(page.locator("#btn-studio-role-publish")).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      await expect(page.locator("#studio-audit-failed-card")).toContainText("AUDIT FAILED");
      await expect(page.locator("#studio-audit-failed-findings")).toContainText(
        "Verify hydraulic reservoir bleed note"
      );

      await page.evaluate(() => {
        window.print = () => {
          window.dispatchEvent(new Event("afterprint"));
        };
      });
      await page.click("#btn-studio-copy-audit-report");
      const copiedFailReport = await page.evaluate(
        () => (window as unknown as { __studioCopiedText: string }).__studioCopiedText
      );
      expect(copiedFailReport).toContain("DOWNLOCK STUDIO — AUDIT REJECTION REPORT");
      expect(copiedFailReport).toContain("Verify hydraulic reservoir bleed note");
      await page.click("#btn-studio-print-audit-report");
      await expect(page.locator("#studio-qa-print-sheet")).toHaveCount(0);

      // Now mark every item in the queue REVIEWED and complete PASS — APPROVE
      for (let i = 0; i < totalAuditItems; i += 1) {
        await page.locator("#studio-review-queue-list .studio-review-queue-row").nth(i).click();
        const markBtn = page.locator("#btn-studio-review-inspector-mark");
        if ((await markBtn.textContent()) === "MARK REVIEWED") {
          await markBtn.click();
        }
      }
      await expect(page.locator("#studio-review-progress-readout")).toHaveText(
        `REVIEWED: ${totalAuditItems} / ${totalAuditItems}`
      );

      await page.click("#btn-studio-complete-audit");
      await expect(page.locator("#studio-audit-unreviewed-block")).toBeHidden();
      await page.click("#btn-studio-audit-result-pass");
      await page.fill("#inp-studio-audit-by", "J. CARTER #48210");
      await page.fill(
        "#inp-studio-audit-findings",
        "All 737-800 ETOPS items and hydraulic PDF verified."
      );
      const approvedDlPromise = page.waitForEvent("download");
      await page.click("#btn-studio-audit-submit");
      const approvedZipBuffer = await readFile((await (await approvedDlPromise).path())!);

      await expect(page.locator("#btn-studio-role-publish")).not.toHaveAttribute(
        "aria-disabled",
        "true"
      );
      await expect(page.locator("#studio-audit-approved-banner")).toBeVisible();
      await page.click("#btn-studio-audit-go-publish");

      // 5. Laser-Focused PUBLISH Role Tab: Read-Only Approval Summary + Flyer + Cold-Load Unsigned & Tampered Hard-Blocks
      await expect(page.locator("#inp-studio-pack-version")).toHaveCount(0);
      await expect(page.locator("#btn-studio-download-zip")).toHaveCount(0);
      await expect(page.locator("#btn-studio-preview-as-mechanic")).toHaveCount(0);
      await expect(page.locator("#studio-publish-verified-badge")).toContainText("AUDIT VERIFIED");
      await expect(page.locator("#studio-publish-audited-by-readout")).toContainText(
        "J. CARTER #48210"
      );
      await expect(page.locator("#studio-publish-findings-readout")).toContainText(
        "All 737-800 ETOPS items and hydraulic PDF verified."
      );
      await page.fill(
        "#inp-studio-flyer-pack-url",
        "https://packs.downlockhud.app/pacific-etops-ops.zip"
      );
      await expect(page.locator("#studio-flyer-step-1")).toBeVisible();
      await expect(page.locator("#btn-studio-print-flyer")).not.toHaveAttribute(
        "aria-disabled",
        "true"
      );

      // Cold-load verification on fresh PUBLISH landing (unsigned draft -> tampered -> valid approved)
      await page.click("#btn-studio-switch-source");
      await page.click("#btn-studio-role-publish");
      await expect(page.locator("#studio-publish-landing")).toBeVisible();

      // (a) Cold-load UNSIGNED DRAFT -> hard-blocked
      const unsignedFc = page.waitForEvent("filechooser");
      await page.click("#btn-studio-publish-load-zip");
      await (
        await unsignedFc
      ).setFiles({
        name: "unsigned-draft.zip",
        mimeType: "application/zip",
        buffer: unsignedDraftBuffer
      });
      await expect(page.locator("#studio-publish-gate-callout")).toContainText("UNSIGNED DRAFT");
      await expect(page.locator("#studio-flyer-preview")).toHaveCount(0);

      // (b) Cold-load TAMPERED post-audit .ZIP -> hard-blocked with HASH MISMATCH
      const approvedEntries = unzipSync(new Uint8Array(approvedZipBuffer));
      const tamperedManifest = JSON.parse(strFromU8(approvedEntries["manifest.json"]!)) as Record<
        string,
        unknown
      >;
      tamperedManifest.packName = "TAMPERED POST AUDIT PACK";
      const tamperedZipBuffer = Buffer.from(
        zipSync({
          ...approvedEntries,
          "manifest.json": strToU8(JSON.stringify(tamperedManifest))
        })
      );
      const tamperedFc = page.waitForEvent("filechooser");
      await page.click("#btn-studio-publish-load-zip");
      await (
        await tamperedFc
      ).setFiles({
        name: "tampered-approved.zip",
        mimeType: "application/zip",
        buffer: tamperedZipBuffer
      });
      await expect(page.locator("#studio-publish-gate-callout")).toHaveClass(/is-tampered/);
      await expect(page.locator("#studio-publish-gate-callout")).toContainText(
        "MODIFIED AFTER AUDIT (HASH MISMATCH)"
      );
      await expect(page.locator("#studio-flyer-preview")).toHaveCount(0);

      // (c) Cold-load valid QA-Approved .ZIP -> verified & Breakroom Flyer active
      const validFc = page.waitForEvent("filechooser");
      await page.click("#btn-studio-publish-load-zip");
      await (
        await validFc
      ).setFiles({
        name: "downlock-pack-pacific-etops-ops-v1.0.zip",
        mimeType: "application/zip",
        buffer: approvedZipBuffer
      });
      await expect(page.locator("#studio-publish-verified-badge")).toBeVisible();
      await page.fill(
        "#inp-studio-flyer-pack-url",
        "https://packs.downlockhud.app/pacific-etops-ops.zip"
      );
      await expect(page.locator("#studio-flyer-step-1")).toBeVisible();

      // 6. Zero-Network & Zero-Storage Verification on /#studio
      const zeroTrace = await page.evaluate(async () => {
        const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
        const opfs: string[] = [];
        if (navigator.storage && typeof navigator.storage.getDirectory === "function") {
          const root = await navigator.storage.getDirectory();
          for await (const [name] of (
            root as unknown as { entries: () => AsyncIterable<[string, unknown]> }
          ).entries()) {
            opfs.push(name);
          }
        }
        return {
          ls: Object.keys(localStorage),
          ss: Object.keys(sessionStorage),
          idb: dbs.map((d) => d.name).filter(Boolean),
          opfs
        };
      });
      expect(zeroTrace).toEqual({ ls: [], ss: [], idb: [], opfs: [] });
      expect(postLoadRequests).toEqual([]);
      expect(pageErrors).toEqual([]);
      await desktopCtx.close();

      // Verify Mechanic Ramp App (/) retains >= 44x44px touch targets and imports QA-Approved .ZIP with 0 AUDITED BY leakage
      await touchMechanicPage.setViewportSize({ width: 834, height: 1194 });
      await touchMechanicPage.goto("/");
      await waitForServiceWorkerController(touchMechanicPage);

      const mechImportBtn = touchMechanicPage.locator("#btn-profile-import-company-pack");
      const mechBox = await mechImportBtn.boundingBox();
      expect(mechBox!.height).toBeGreaterThanOrEqual(43.5);

      const mechFc = touchMechanicPage.waitForEvent("filechooser");
      await mechImportBtn.click();
      await (
        await mechFc
      ).setFiles({
        name: "downlock-pack-pacific-etops-ops-v1.0.zip",
        mimeType: "application/zip",
        buffer: approvedZipBuffer
      });
      const mechPreviewModal = touchMechanicPage.locator(
        '[data-modal-id="company-pack-preview-modal"]'
      );
      await expect(mechPreviewModal).toBeVisible();
      await expect(mechPreviewModal).toContainText("PACIFIC ETOPS OPS");
      await expect(mechPreviewModal).not.toContainText("AUDITED BY");
      await expect(mechPreviewModal).not.toContainText("J. CARTER");
      await touchMechanicPage.click("#btn-company-pack-install");
      await expect(touchMechanicPage.locator("#company-pack-complete-banner")).toBeVisible();
      await touchMechanicPage.click("#btn-company-pack-done");
    }
  );
});
