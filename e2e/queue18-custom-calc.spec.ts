import { type Locator, type Page } from "@playwright/test";
import { encodeQrMatrix } from "../src/features/qr-sync/qr-encoder";
import {
  expect,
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

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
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

async function buildQrPngBuffer(page: Page, qrText: string): Promise<Buffer> {
  const matrix = encodeQrMatrix(qrText);
  const dataUrl = await page.evaluate((m) => {
    const qz = 4;
    const sc = 6;
    const dim = (m.size + qz * 2) * sc;
    const c = document.createElement("canvas");
    c.width = dim;
    c.height = dim;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = "#000000";
    for (let r = 0; r < m.size; r += 1) {
      for (let col = 0; col < m.size; col += 1) {
        if (m.modules[r]![col]) {
          ctx.fillRect((col + qz) * sc, (r + qz) * sc, sc, sc);
        }
      }
    }
    return c.toDataURL("image/png");
  }, matrix);
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Buffer.from(base64, "base64");
}

async function unlockProfileWith737(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "smith");
  await page.fill("#prof-first-initial", "j");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

test.describe("Queue #18 — CUSTOM CALC Dual-Mode Engine, Tile Grid & DLCALC1 QR Sync", () => {
  test("launches offline from TOOL BOX & AIRCRAFT OVERVIEW, evaluates FORMULA & SOLVER modes, steps Back cleanly, and syncs backups & DLCALC1 QR", async ({
    page,
    context
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await unlockProfileWith737(page);
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });

    // Open aircraft tab N737SW and pin CUSTOM CALC to BAR in LIBRARY -> TOOL BOX -> CONFIG
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N737SW");
    await page.click("#btn-home-add-ac");

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");
    await expect(
      page.locator('.toolbox-tool-card[data-tool-id="calc"]')
    ).toBeVisible();
    await expect(
      page.locator('.toolbox-tool-card[data-tool-id="custom-calc"]')
    ).toHaveCount(0);

    await page.click("#btn-toolbox-config-toggle");
    const barBtn = page.locator(
      '[data-cfg-tool-id="calc"] button[data-placement="bar"]'
    );
    await expectTouch44(barBtn, "CALC -> BAR");
    await barBtn.click();
    await page.click("#btn-toolbox-config-toggle");

    // Enable 100% Airplane Mode and launch CALC -> CUSTOM from LIBRARY -> TOOL BOX first, then AIRCRAFT OVERVIEW
    await waitForServiceWorkerController(page);
    await context.setOffline(true);

    await page.click('.toolbox-tool-card[data-tool-id="calc"]');
    const ccModal = page.locator('[data-modal-id="modal_tool_calc"]');
    await expect(ccModal).toBeVisible();
    await expect(page.locator("#btn-calc-tab-std")).toHaveClass(/active/);
    await page.click("#btn-calc-tab-custom");
    await expect(page.locator("#btn-calc-tab-custom")).toHaveClass(/active/);
    await expectSingleRowIntegrity(
      page,
      '[data-modal-id="modal_tool_calc"] .cc-tab-actions',
      "360x800 CUSTOM tab single-row actions"
    );
    await expectTouch44(page.locator("#btn-cc-new"), "+ NEW button");
    await expectTouch44(page.locator("#btn-cc-scan-qr"), "SCAN QR button");
    await expectTouch44(ccModal.locator(".modal-close-x"), "CLOSE X button");
    await expectNoHorizontalOverflow(page, "360x800 empty CUSTOM tab");
    await expect(page.locator("#cc-empty-state")).toContainText(
      "NO CUSTOM EQUATIONS YET"
    );
    await expect(page.locator("#cc-empty-state")).toContainText(
      "TAP + NEW OR SCAN QR TO ADD ONE"
    );
    // Strict no-scratchpad check: zero freeform input fields inside tile grid modal
    await expect(ccModal.locator("input")).toHaveCount(0);
    await ccModal.locator(".modal-close-x").click();

    // Launch CALC -> CUSTOM from AIRCRAFT OVERVIEW fixed TOOL BAR in Airplane Mode
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await page.click('#ac-overview-toolbar [data-tool-id="calc"]');
    await expect(ccModal).toBeVisible();
    await page.click("#btn-calc-tab-custom");

    // 1. Class 2B dirty-dismissal guard (KEEP EDITING left | DISCARD CHANGES right) + OUTPUT = ... (FORMULA) creation
    await page.click("#btn-cc-new");
    const editorModal = page.locator('[data-modal-id="modal_custom_calc_editor"]');
    await expect(editorModal).toBeVisible();
    await expect(page.locator("#btn-cc-chip-eq")).toBeHidden();

    await page.fill("#inp-cc-name", "smoothness");
    await page.click("#btn-cc-editor-cancel");
    await expect(page.getByRole("button", { name: "KEEP EDITING", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "DISCARD CHANGES", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "KEEP EDITING", exact: true }).click();
    await expect(page.locator("#inp-cc-name")).toHaveValue("smoothness");

    await page.fill("#inp-cc-purpose", "step to gap ratio");
    await page.click("#btn-cc-icon-toggle");
    await page.locator('.cc-ib[data-icon-id="plane"]').click();
    await page.fill("#inp-cc-expr", "STEP ");
    await page.locator('.cc-mc[data-chip-insert="/"]').click();
    await page.locator("#inp-cc-expr").pressSequentially(" GAP");

    await page.locator('[data-var-name="STEP"] .cc-vli').fill("step height");
    await page.locator('[data-var-name="STEP"] .cc-vui').fill("in");
    await page.locator('[data-var-name="GAP"] .cc-vli').fill("gap width");
    await page.locator('[data-var-name="GAP"] .cc-vui').fill("in");
    await page.click("#btn-cc-editor-save");

    await expect(editorModal).toHaveCount(0);
    await expect(ccModal.locator(".cc-tile")).toHaveCount(1);
    await expect(ccModal.locator(".cc-tile")).toContainText("SMOOTHNESS");

    // Open SMOOTHNESS -> verify quiet neutral disclosure (never amber) + mandatory leading zero 0.25 + domain error
    await ccModal.locator(".cc-tile").first().click();
    const wsModal = page.locator('[data-modal-id="modal_custom_calc_workspace"]');
    await expect(wsModal).toBeVisible();
    await expect(ccModal).toHaveClass(/hidden/);

    const disclosure = wsModal.locator("#cc-user-disclosure");
    await expect(disclosure).toContainText(
      "USER FORMULA — VERIFY MATH & APPROVED DATA"
    );
    const isNeutralNotAmber = await disclosure.evaluate((el) => {
      const mainEl = el.firstElementChild as HTMLElement;
      const mutedColor = getComputedStyle(document.documentElement)
        .getPropertyValue("--text-muted")
        .trim();
      const probe = document.createElement("span");
      probe.style.color = mutedColor;
      document.body.appendChild(probe);
      const expectedRgb = getComputedStyle(probe).color;
      probe.remove();
      return (
        !el.classList.contains("tool-notice-banner") &&
        getComputedStyle(mainEl).color === expectedRgb
      );
    });
    expect(isNeutralNotAmber).toBe(true);

    await page.fill("#inp-cc-var-STEP", "1");
    await page.fill("#inp-cc-var-GAP", "4");
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("0.25");
    await expect(wsModal.locator(".tool-formula-sub")).toContainText(
      "OUTPUT = (1 / 4) = 0.25"
    );

    await page.fill("#inp-cc-var-GAP", "0");
    await expect(wsModal.locator(".tool-output-card")).toHaveClass(/is-warning/);
    await expect(wsModal.locator(".tool-output-primary")).toContainText(
      "DIVISION BY ZERO"
    );
    await page.fill("#inp-cc-var-GAP", "4");
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("0.25");

    // Step back via ← CUSTOM button
    await expectTouch44(page.locator("#btn-cc-back"), "← CUSTOM back");
    await expect(page.locator("#btn-cc-back")).toContainText("CUSTOM");
    await page.click("#btn-cc-back");
    await expect(wsModal).toHaveCount(0);
    await expect(ccModal).toBeVisible();

    // 2. Create LHS = RHS (SOLVER) linear equation (TORQUE EXT) & quadratic multi-root equation (QUAD GAP)
    await page.click("#btn-cc-new");
    await page.click("#btn-cc-mode-solver");
    await expectTouch44(page.locator("#btn-cc-chip-eq"), "conditional = chip");
    await page.fill("#inp-cc-name", "torque ext");
    await page.fill("#inp-cc-expr", "TW * (L + EXT)");
    await page.click("#btn-cc-chip-eq");
    await page.locator("#inp-cc-expr").pressSequentially("TA * L");
    await page.locator('[data-var-name="TW"] .cc-vui').fill("in-lb");
    await page.locator('[data-var-name="TA"] .cc-vui').fill("in-lb");
    await page.click("#btn-cc-editor-save");

    await page.click("#btn-cc-new");
    await page.click("#btn-cc-mode-solver");
    await page.fill("#inp-cc-name", "quad gap");
    await page.fill("#inp-cc-expr", "X ^ 2 = AREA");
    await page.click("#btn-cc-editor-save");
    await expect(ccModal.locator(".cc-tile")).toHaveCount(3);

    // Open TORQUE EXT -> test 1-tap SOLVE variable switch preserving entered numbers + live back-check
    await ccModal.locator(".cc-tile", { hasText: "TORQUE EXT" }).click();
    await expect(wsModal).toBeVisible();
    await expect(page.locator("#inp-cc-var-TW")).toBeDisabled();
    await page.fill("#inp-cc-var-L", "10");
    await page.fill("#inp-cc-var-EXT", "2");
    await page.fill("#inp-cc-var-TA", "120");
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("100 IN-LB");
    await expect(wsModal.locator("#cc-solver-backcheck")).toHaveText(
      "LEFT SIDE = 1200 | RIGHT SIDE = 1200 ✓"
    );
    await expect(wsModal.locator("#cc-multi-root-banner")).toBeHidden();

    // Switch SOLVE target to TA -> verify L (10) & EXT (2) are preserved!
    const solveTaBtn = wsModal.locator('[data-solve-var="TA"]');
    await expectTouch44(solveTaBtn, "SOLVE TA toggle");
    await solveTaBtn.click();
    await expect(page.locator("#inp-cc-var-L")).toHaveValue("10");
    await expect(page.locator("#inp-cc-var-EXT")).toHaveValue("2");
    await expect(page.locator("#inp-cc-var-TA")).toBeDisabled();
    await page.fill("#inp-cc-var-TW", "90");
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("108 IN-LB");
    await expect(wsModal.locator("#cc-solver-backcheck")).toHaveText(
      "LEFT SIDE = 1080 | RIGHT SIDE = 1080 ✓"
    );

    // Hardware/OS Back (popstate) 2-step navigation: opened equation -> tile grid -> parent page
    await page.goBack();
    await expect(wsModal).toHaveCount(0);
    await expect(ccModal).toBeVisible();
    await page.goBack();
    await expect(ccModal).toHaveCount(0);
    await expect(page.locator("#page-overview")).toBeVisible();

    // Re-open CALC -> CUSTOM -> verify multi-root amber notice on QUAD GAP (`0.25`) + Class 1 DELETE FORMULA inside EDIT
    await page.click('#ac-overview-toolbar [data-tool-id="calc"]');
    await page.click("#btn-calc-tab-custom");
    await ccModal.locator(".cc-tile", { hasText: "QUAD GAP" }).click();
    await page.fill("#inp-cc-var-AREA", "0.0625");
    await expect(wsModal.locator(".tool-output-primary")).toHaveText("0.25");
    await expect(wsModal.locator("#cc-multi-root-banner")).toBeVisible();
    await expect(wsModal.locator("#cc-multi-root-banner")).toContainText(
      "MULTIPLE SOLUTIONS POSSIBLE — VERIFY SIGN & RANGE"
    );

    await page.click("#btn-cc-edit");
    await expect(editorModal).toBeVisible();
    await page.click("#btn-cc-delete-formula");
    await page
      .locator(".modal-box")
      .last()
      .getByRole("button", { name: "DELETE FORMULA", exact: true })
      .click();
    await expect(wsModal).toHaveCount(0);
    await expect(ccModal).toBeVisible();
    await expect(ccModal.locator(".cc-tile")).toHaveCount(2);

    // Two-Display Multi-Viewport (360x800, 390x844, 844x390, 834x1194) & Theme (DARK, LIGHT, STEALTH) parity
    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectSingleRowIntegrity(
          page,
          '[data-modal-id="modal_tool_calc"] .cc-tab-actions',
          `${vp.name} (${theme}) header`
        );
        await expectNoHorizontalOverflow(page, `${vp.name} (${theme}) tile grid`);
      }
    }
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });

    await context.setOffline(false);

    // 3. SHARE FORMULA QR (DLCALC1:), SAVE AS COPY, global LIBRARY scan, REPLACE EXISTING & Crew QR isolation
    await ccModal.locator(".cc-tile", { hasText: "SMOOTHNESS" }).click();
    await page.click("#btn-cc-share");
    const shareModal = page.locator('[data-modal-id="modal_share_formula_qr"]');
    await expect(shareModal).toBeVisible();
    await expectTouch44(page.locator("#btn-qr-copy-image"), "COPY QR IMAGE");
    await expectTouch44(page.locator("#btn-qr-save-png"), "SAVE QR PNG");

    const qrDlPromise = page.waitForEvent("download");
    await page.click("#btn-qr-save-png");
    const qrDownload = await qrDlPromise;
    const dlcalcPngPath = await qrDownload.path();
    expect(dlcalcPngPath).toBeTruthy();

    await shareModal.getByRole("button", { name: "DONE", exact: true }).click();
    await page.click("#btn-cc-back");

    // Scan DLCALC1: from CUSTOM CALC -> SCAN QR -> IMPORT FORMULA preview -> SAVE AS COPY
    await page.click("#btn-cc-scan-qr");
    const fc1Promise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    const fc1 = await fc1Promise;
    await fc1.setFiles(dlcalcPngPath!);

    const importModal = page.locator('[data-modal-id="modal_import_formula_qr"]');
    await expect(importModal).toBeVisible();
    await expect(importModal).toContainText("SMOOTHNESS");
    await expect(importModal).toContainText("OUTPUT = STEP / GAP");
    await expect(importModal).toContainText(
      "SHARED USER FORMULA — VERIFY MATH & APPROVED DATA BEFORE USE"
    );
    await page.click("#btn-cc-import-save");

    const collisionModal = page.locator(
      '[data-modal-id="modal_import_formula_collision"]'
    );
    await expect(collisionModal).toBeVisible();
    await page.click("#btn-cc-collision-copy");
    await expect(ccModal.locator(".cc-tile")).toHaveCount(3);
    await expect(
      ccModal.locator(".cc-tile", { hasText: "SMOOTHNESS (2)" })
    ).toBeVisible();
    await ccModal.locator(".modal-close-x").click();

    // Scan DLCALC1: from LIBRARY -> SCAN QR + REPLACE EXISTING on DLCALC1:
    await page.click("#rail-btn-library");
    const secondaryJson = JSON.stringify({
      v: 1,
      n: "FUEL UPLIFT",
      x: "GAL * 6.7"
    });
    const secondaryB64Url = Buffer.from(secondaryJson, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const secondaryPngBuf = await buildQrPngBuffer(
      page,
      `DLCALC1:J:${secondaryB64Url}`
    );

    await page.click("#btn-lib-scan-qr");
    const fc2Promise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    const fc2 = await fc2Promise;
    await fc2.setFiles({
      name: "fuel-uplift-dlcalc.png",
      mimeType: "image/png",
      buffer: secondaryPngBuf
    });
    await expect(importModal).toBeVisible();
    await expect(importModal).toContainText("FUEL UPLIFT");
    await page.click("#btn-cc-import-save");
    await expect(importModal).toHaveCount(0);

    await page.click("#btn-lib-scan-qr");
    const fc3Promise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    const fc3 = await fc3Promise;
    await fc3.setFiles(dlcalcPngPath!);
    await expect(importModal).toBeVisible();
    await page.click("#btn-cc-import-save");
    await expect(collisionModal).toBeVisible();
    await page.click("#btn-cc-collision-replace");
    await expect(importModal).toHaveCount(0);

    // Crew QR isolation: LOBBIES -> SCAN CREW QR rejects DLCALC1: with "NOT A CREW ACCESS QR"
    await page.click("#rail-btn-lobbies");
    await page.getByRole("button", { name: "SCAN CREW QR" }).click();
    const fcCrewPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    const fcCrew = await fcCrewPromise;
    await fcCrew.setFiles(dlcalcPngPath!);
    await expect(page.locator("#downlock-toast")).toContainText("NOT A CREW ACCESS QR");
    await page.click(".modal-close-x");

    // 4. Clean-Slate .ZIP Backup Export -> CLEAR LOCAL STORAGE (700ms hold) -> Restore Round-Trip
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.click("#rail-btn-profile");
    const wsDlPromise = page.waitForEvent("download");
    await page.click("#btn-save-full-backup-zip");
    const wsPath = await (await wsDlPromise).path();
    expect(wsPath).toBeTruthy();

    const clearBtn = page.locator("#btn-clear-storage");
    await clearBtn.scrollIntoViewIfNeeded();
    const clearBox = (await clearBtn.boundingBox())!;
    await page.mouse.move(clearBox.x + clearBox.width / 2, clearBox.y + clearBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(820);
    await page.mouse.up();
    await page.click("#btn-clear-modal-erase");
    await expect(page.locator("body")).toHaveClass(/profile-locked/);

    const wsImportFcPromise = page.waitForEvent("filechooser");
    await page.click("#btn-blank-profile-restore");
    await (await wsImportFcPromise).setFiles(wsPath!);
    await page.click("#btn-restore-my-workspace");
    await page.click("#btn-post-restore-go-home");
    await expect(page.locator("body")).not.toHaveClass(/profile-locked/);

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");
    await page.click('.toolbox-tool-card[data-tool-id="calc"]');
    await page.click("#btn-calc-tab-custom");
    await expect(ccModal.locator(".cc-tile")).toHaveCount(4);
    await expect(ccModal.locator(".cc-tile", { hasText: "FUEL UPLIFT" })).toBeVisible();
  });
});
