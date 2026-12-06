import { expect, test, type Page } from "@playwright/test";

async function renderTextLinesPngBuffer(
  page: Page,
  lines: readonly string[]
): Promise<Buffer> {
  const base64 = await page.evaluate((textLines) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1100;
    canvas.height = Math.max(260, 80 + textLines.length * 64);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Highlight row 2 in soft green to exercise highlight normalization
    if (textLines.length >= 2) {
      ctx.fillStyle = "#b9fbc0";
      ctx.fillRect(28, 108, canvas.width - 56, 52);
    }
    ctx.fillStyle = "#000000";
    ctx.font = "bold 32px monospace";
    textLines.forEach((line, idx) => {
      ctx.fillText(line, 44, 78 + idx * 62);
    });
    const dataUrl = canvas.toDataURL("image/png");
    return dataUrl.slice("data:image/png;base64,".length);
  }, lines);
  return Buffer.from(base64, "base64");
}

test.describe("Build Queue #5 — Offline /ocr/ WASM Pilot, Format Learner & Smart Camera", () => {
  test("runs 100% same-origin /ocr/ in Airplane Mode after Wi-Fi pre-cache, verifies multi-viewport controls, zero photo retention, and WASM block fallback", async ({
    page,
    context
  }) => {
    test.setTimeout(90_000);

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

    // 1. Unlock Profile & verify DOWNLOAD OFFLINE OCR ENGINE pre-caches /ocr/* into wngman-ocr-v1
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // Open LOCAL WORKSPACE, PRIVACY & DIAGNOSTICS card if collapsed, or verify button visible
    const profOcrBtn = page.locator("#btn-profile-download-ocr");
    await expect(profOcrBtn).toBeVisible();
    const ocrBtnBox = await profOcrBtn.boundingBox();
    expect(ocrBtnBox!.height).toBeGreaterThanOrEqual(44);

    // Wait for SW ready & controller so /ocr/* works seamlessly in Airplane Mode
    await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return;
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          navigator.serviceWorker.addEventListener(
            "controllerchange",
            () => resolve(),
            { once: true }
          );
        });
      }
    });

    await profOcrBtn.click();
    await expect(
      page.locator("#page-profile [data-ocr-cache-badge]")
    ).toContainText("READY OFFLINE", { timeout: 25_000 });

    const hasOcrBucket = await page.evaluate(async () => {
      return caches.has("wngman-ocr-v1");
    });
    expect(hasOcrBucket).toBe(true);

    // 2. Engage Airplane Mode (100% offline from here on!)
    await context.setOffline(true);

    // 3. HOME Smart Camera vs untouched NOTEPAD / PHOTOS Standard Camera across 3 viewports
    await page.click("#rail-btn-home");
    await expect(page.locator("#page-home")).toBeVisible();

    await page.click("#btn-home-scan-qr");
    const modeSelect = page.locator("#sel-smart-cam-mode");
    await expect(modeSelect).toBeVisible();

    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      const selBox = await modeSelect.boundingBox();
      expect(selBox).not.toBeNull();
      expect(selBox!.height).toBeGreaterThanOrEqual(44);
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1
      );
      expect(hasOverflow).toBe(false);
    }

    const homeModeLabels = await modeSelect.locator("option").allTextContents();
    expect(homeModeLabels).toEqual(["AUTO", "QR ONLY", "+ LEARN NEW FORMAT"]);

    // Switching to QR ONLY hides OCR shutter
    await modeSelect.selectOption("qr_only");
    await expect(page.locator("#btn-smart-cam-shutter")).toBeHidden();
    await modeSelect.selectOption("auto");
    await expect(page.locator("#btn-smart-cam-shutter")).toBeVisible();

    // Test real offline board OCR on HOME -> ASSIGNMENT CONFIRM SHEET + in-modal format switcher
    const homeBoardPng = await renderTextLinesPngBuffer(page, [
      "TAIL    GATE    TIME IN    MECHANICS    MEL",
      "8712    C14     2315       SMITH        PACK VALVE"
    ]);
    const [homeChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-smart-cam-photo")
    ]);
    await homeChooser.setFiles({
      name: "board.png",
      mimeType: "image/png",
      buffer: homeBoardPng
    });

    const assignFormatSelect = page.locator("#sel-assign-ocr-format");
    await expect(assignFormatSelect).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".modal-box", { hasText: "N8712L" })).toBeVisible();
    await expect(
      page.locator(".modal-box", { hasText: "ASSIGNED TO YOU" })
    ).toBeVisible();

    // Switch in-modal format dropdown on ASSIGNMENT CONFIRM SHEET without reopening camera
    await assignFormatSelect.selectOption("generic");
    await expect(page.locator(".modal-box", { hasText: "N8712L" })).toBeVisible();
    await page.locator(".modal-box button", { hasText: "LOAD 1 AIRCRAFT" }).click();

    await expect(page.locator("#page-overview")).toBeVisible();
    await expect(page.locator(".ac-identity-tail")).toHaveText("N8712L");

    // Verify NOTEPAD / PHOTOS camera stays strictly STANDARD (zero Smart OCR dropdown)
    await page.click("#rail-btn-home");
    // Mock getUserMedia minimally so standard camera stage stays open if headless has no webcam
    await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 240;
      const fakeStream = c.captureStream(5);
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async () => fakeStream
        }
      });
    });
    await page.locator("#page-home .btn-notepad-cam").click();
    await expect(page.locator(".cam-stage")).toBeVisible();
    await expect(page.locator("#sel-smart-cam-mode")).toHaveCount(0);
    await expect(page.locator("#btn-smart-cam-photo")).toHaveCount(0);
    await page.locator(".cam-close-btn", { hasText: "CLOSE" }).click();

    // 4. LOTO STATUS must NOT show SCAN LOTO, while LOTO CONFIG & TASK BUILDER DO show SCAN LOTO
    await page.locator(".rail-ac-btn", { hasText: "N8712L" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(page.locator("#page-loto")).toBeVisible();
    await expect(page.locator("#btn-loto-paste")).toBeVisible();
    await expect(page.locator("#page-loto button", { hasText: "SCAN LOTO" })).toHaveCount(0);

    // Open LOTO CONFIG -> LOTO FORMATS -> verify SCAN LOTO, READY OFFLINE badge, and LEARN NEW FORMAT
    await page.locator("#page-loto button", { hasText: "⚙ CONFIG" }).click();
    await page.click("#tab-loto-cfg-formats");
    await expect(page.locator("#btn-loto-cfg-scan-loto")).toBeVisible();
    await expect(page.locator("#btn-loto-cfg-download-ocr")).toBeVisible();
    await expect(
      page.locator(".modal-box [data-ocr-cache-badge]")
    ).toContainText("READY OFFLINE");

    await page.click("#btn-loto-cfg-learn-format");
    await expect(page.locator("#learn-mfr-grid")).toBeVisible();
    await expect(
      page.locator('#learn-mfr-grid input[value="BOEING"]')
    ).toBeChecked();
    await expect(page.locator("#chk-learn-fmt-set-active")).toBeChecked();

    const lotoCardPng = await renderTextLinesPngBuffer(page, [
      "P18-2",
      "ROW    COL    NUMBER     NAME",
      "B      5      C00276     ENG 1 TR CTRL"
    ]);
    const [learnChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-learn-from-photo")
    ]);
    await learnChooser.setFiles({
      name: "loto-sample.png",
      mimeType: "image/png",
      buffer: lotoCardPng
    });

    await expect(page.locator("[data-ocr-word-id]").first()).toBeVisible({
      timeout: 30_000
    });
    const firstWordBox = await page
      .locator("[data-ocr-word-id]")
      .first()
      .boundingBox();
    expect(firstWordBox!.width).toBeGreaterThanOrEqual(44);
    expect(firstWordBox!.height).toBeGreaterThanOrEqual(44);

    await page.fill("#inp-learn-fmt-name", "OFFLINE 737 CARD");
    await page.click("#btn-save-learned-format");
    await expect(
      page.locator(".modal-box", { hasText: "OFFLINE 737 CARD" }).first()
    ).toBeVisible();

    // Confirm zero sample photo bytes persisted in IndexedDB or OPFS
    const storedMediaCount = await page.evaluate(async () => {
      const req = indexedDB.open("wngman_db_v2");
      const db = await new Promise<IDBDatabase>((res, rej) => {
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
      const countStore = (name: string) =>
        new Promise<number>((res) => {
          const tx = db.transaction(name, "readonly");
          const r = tx.objectStore(name).count();
          r.onsuccess = () => res(r.result);
        });
      const docs = await countStore("docs_meta");
      const fallback = await countStore("opfs_fallback_blobs");
      db.close();
      return docs + fallback;
    });
    expect(storedMediaCount).toBe(0);

    await page.locator(".modal-box button", { hasText: "DONE" }).click();

    // 5. TASK BUILDER (LOTO tab) -> SCAN LOTO across 3 viewports + PASTE LOTO in-modal format switcher
    await page.click("#rail-btn-library");
    await page
      .locator("#page-library .mode-tab-btn", { hasText: "TASK BUILDER" })
      .click();
    await page
      .locator("#page-library button", { hasText: "+ NEW TEMPLATE" })
      .click();

    for (const vp of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      const scanBtnRect = await page
        .locator("#btn-task-builder-scan-loto")
        .boundingBox();
      expect(scanBtnRect).not.toBeNull();
      expect(scanBtnRect!.height).toBeGreaterThanOrEqual(44);
    }

    await page.click("#btn-task-builder-scan-loto");
    await expect(page.locator("#sel-smart-cam-mode")).toBeVisible();
    const lotoCamModes = await page
      .locator("#sel-smart-cam-mode option")
      .allTextContents();
    expect(lotoCamModes).toContain("AUTO");
    expect(lotoCamModes).toContain("OFFLINE 737 CARD");
    expect(lotoCamModes).toContain("+ LEARN NEW FORMAT");

    const [scanLotoChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-smart-cam-photo")
    ]);
    await scanLotoChooser.setFiles({
      name: "taskcard.png",
      mimeType: "image/png",
      buffer: lotoCardPng
    });

    await expect(page.locator("#sel-paste-loto-format")).toBeVisible({
      timeout: 30_000
    });
    await expect(page.locator("#paste-loto-textarea")).not.toHaveValue("");
    await page.locator("#sel-paste-loto-format").selectOption({
      label: "FORMAT: BOEING DEFAULT"
    });
    await page.locator(".modal-box button", { hasText: "CANCEL" }).last().click();

    // 6. Mock WebAssembly block (MDM / Edge Enhanced Security Mode) -> calm fallback notice, PASTE LOTO stays 100% functional
    await page.evaluate(() => {
      WebAssembly.compile = () =>
        Promise.reject(new DOMException("WASM blocked by MDM", "SecurityError"));
    });

    await page.click("#btn-task-builder-scan-loto");
    await expect(page.locator("#btn-smart-cam-photo")).toBeVisible();
    const [blockedChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-smart-cam-photo")
    ]);
    await blockedChooser.setFiles({
      name: "blocked.png",
      mimeType: "image/png",
      buffer: lotoCardPng
    });

    await expect(page.locator("#smart-cam-status")).toHaveText(
      "OFFLINE OCR UNAVAILABLE ON THIS DEVICE — USE QR SCAN OR PASTE LOTO"
    );
    await page.click("#btn-smart-cam-close");

    // PASTE LOTO still works 100% after WASM block
    await page.click("#btn-task-builder-paste-loto");
    await page.fill("#paste-loto-textarea", "P18-2\nB5  ENGINE 1 THRUST REVERSER");
    await expect(page.locator("#btn-confirm-paste-loto")).toContainText(
      "ADD SELECTED (1)"
    );
    await page.click("#btn-confirm-paste-loto");
    await expect(
      page.locator(".modal-box", { hasText: "P18-2 • B5" }).first()
    ).toBeVisible();

    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
