import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  holdElementWithMouse,
  installTypedWorkerApiMocks,
  test
} from "./helpers/q24-api-mocks";

async function expectTouch44(loc: Locator, label?: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label ?? "target"} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label ?? "target"} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function installMockCameraAndSpeech(page: Page): Promise<void> {
  await page.addInitScript(() => {
    class MockSpeechRec {
      continuous = true;
      interimResults = true;
      lang = "en-US";
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start(): void {
        (window as unknown as { __q24Speech?: MockSpeechRec }).__q24Speech = this;
      }
      stop(): void {
        this.onend?.();
      }
      abort(): void {
        this.onend?.();
      }
      pushFinal(transcript: string): void {
        const res = [{ transcript, confidence: 0.98 }] as unknown as SpeechRecognitionResult & {
          isFinal: boolean;
        };
        res.isFinal = true;
        this.onresult?.({ resultIndex: 0, results: [res] });
      }
    }
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = MockSpeechRec;
    (window as unknown as Record<string, unknown>).SpeechRecognition = MockSpeechRec;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const c = document.createElement("canvas");
          c.width = 480;
          c.height = 320;
          const ctx = c.getContext("2d")!;
          ctx.fillStyle = "#162130";
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = "#f59e0b";
          ctx.font = "bold 24px sans-serif";
          ctx.fillText("Q24_RAMP_PHOTO", 24, 160);
          return c.captureStream(10);
        }
      }
    });
  });
}

async function unlockProfile(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "smith");
  await page.fill("#prof-first-initial", "j");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

test.describe("DownLock HUD Build Queue #24 — Dark Cockpit, Aviation Safety & Global UI/UX Standards #1–#8", () => {
  test("Q24.3–Q24.4 Part 2: CRM VERIFY ALL peer counts, Global 5s ↩ UNDO + Flush-on-Proceed, 700ms Hold Guards, Vertical Fixed-Slot Arrows, Class 2B Dirty Guard, Single-Step MARKUP Back, Return-to-Top & Focus Trap", async ({
    page
  }) => {
    await installMockCameraAndSpeech(page);
    await installTypedWorkerApiMocks(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await unlockProfile(page);

    // 1. Create an allFleets Task Template + test Class 2B Dirty-Form Guard & Modal Tab Focus Trap
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-new-task");

    const titleInp = page.locator(".modal-box input[placeholder*='IDG OIL FILTER']");
    await titleInp.fill("B737 IDG FILTER CHECK");

    // Backdrop click is silently ignored while Class 2B form is dirty
    await page.locator(".modal-overlay").click({ position: { x: 4, y: 4 } });
    await expect(titleInp).toBeVisible();
    await expect(page.locator(".modal-overlay")).toHaveCount(1);

    // Tab focus stays trapped inside .modal-box
    await page.keyboard.press("Tab");
    const focusInsideModal = await page.evaluate(() =>
      Boolean(document.querySelector(".modal-box")?.contains(document.activeElement))
    );
    expect(focusInsideModal).toBe(true);

    // Escape prompts DISCARD UNSAVED CHANGES? (KEEP EDITING left | DISCARD right); KEEP EDITING preserves input
    await page.keyboard.press("Escape");
    const discardDialog = page.locator(".modal-box", { hasText: "DISCARD UNSAVED CHANGES?" });
    await expect(discardDialog).toBeVisible();
    const keepBox = (await discardDialog
      .locator("button", { hasText: "KEEP EDITING" })
      .boundingBox())!;
    const discBox = (await discardDialog.locator("button", { hasText: "DISCARD" }).boundingBox())!;
    expect(keepBox.x, "Blind-Reach: KEEP EDITING left of DISCARD").toBeLessThan(discBox.x);
    await discardDialog.locator("button", { hasText: "KEEP EDITING" }).click();
    await expect(titleInp).toHaveValue("B737 IDG FILTER CHECK");

    await page.locator(".modal-box .fleet-toggle-chip", { hasText: "ALL FLEETS" }).click();
    await page.locator(".modal-box button", { hasText: /^NOTE \(\d+\)$/ }).click();
    await page
      .locator(".modal-box textarea[placeholder*='CHECKLIST']")
      .fill("VERIFY IDG FILTER BYPASS POP");
    await page.locator(".modal-box button", { hasText: "+ ADD NOTE STEP" }).click();
    await page.locator(".modal-box button", { hasText: "SAVE TASK" }).click();
    await expect(
      page.locator("#page-library .doc-item-title", { hasText: "B737 IDG FILTER CHECK" })
    ).toBeVisible();

    // 2. Vertical Fixed-Slot TOOL BAR ORDER Arrows + 700ms Hold RESET DEFAULTS -> 5s ↩ UNDO
    await page.click("#btn-lib-tab-toolbox");
    await page.click("#btn-toolbox-config-toggle");
    for (const id of ["torque", "units", "mix-ratio"]) {
      await page.click(`[data-cfg-tool-id="${id}"] button[data-placement="bar"]`);
    }
    await expect(page.locator("[data-bar-order-tool-id]")).toHaveCount(3);

    const arrowMetrics = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-bar-order-tool-id]"));
      const firstBtns = rows[0]!.querySelectorAll<HTMLButtonElement>(
        ".toolbox-order-arrows button"
      );
      const midBtns = rows[1]!.querySelectorAll<HTMLButtonElement>(".toolbox-order-arrows button");
      const lastBtns = rows[2]!.querySelectorAll<HTMLButtonElement>(".toolbox-order-arrows button");
      return {
        firstUpHidden: getComputedStyle(firstBtns[0]!).visibility === "hidden",
        firstDownVis: getComputedStyle(firstBtns[1]!).visibility === "visible",
        lastUpVis: getComputedStyle(lastBtns[0]!).visibility === "visible",
        lastDownHidden: getComputedStyle(lastBtns[1]!).visibility === "hidden",
        fixedSlotWidthMatch:
          Math.abs(
            rows[0]!.querySelector(".toolbox-order-arrows")!.getBoundingClientRect().width -
              rows[1]!.querySelector(".toolbox-order-arrows")!.getBoundingClientRect().width
          ) <= 1 && midBtns.length === 2
      };
    });
    expect(arrowMetrics).toEqual({
      firstUpHidden: true,
      firstDownVis: true,
      lastUpVis: true,
      lastDownHidden: true,
      fixedSlotWidthMatch: true
    });

    await holdElementWithMouse(page, page.locator("#btn-toolbox-reset-defaults"), 760);
    await expect(page.locator("[data-bar-order-tool-id]")).toHaveCount(0);
    await expect(page.locator("#downlock-undo-toast .undo-toast-title")).toHaveText(
      "TOOL BOX LAYOUT"
    );

    // Verify :has() auto-lifts standard #downlock-toast above active #downlock-undo-toast & right-of-rail geometry
    await holdElementWithMouse(page, page.locator("#btn-toolbox-reset-defaults"), 180);
    await expect(page.locator("#downlock-toast")).toHaveClass(/show/);
    const toastStackGeo = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".left-rail")!.getBoundingClientRect();
      const undo = document
        .querySelector<HTMLElement>("#downlock-undo-toast")!
        .getBoundingClientRect();
      const std = document.querySelector<HTMLElement>("#downlock-toast")!.getBoundingClientRect();
      return {
        undoRightOfRail: undo.left >= rail.right,
        stdRightOfRail: std.left >= rail.right,
        stdAboveUndo: std.bottom <= undo.top + 4
      };
    });
    expect(toastStackGeo).toEqual({
      undoRightOfRail: true,
      stdRightOfRail: true,
      stdAboveUndo: true
    });

    await page.click("#btn-global-undo-toast");
    await expect(page.locator("[data-bar-order-tool-id]")).toHaveCount(3);
    await page.click("#btn-toolbox-config-toggle");

    // 3. Deferred 5s TASKS Load + [↩ UNDO] Abort + Flush-on-Proceed
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");

    await page.locator("#page-overview .ac-action-btn", { hasText: "TASKS" }).click();
    await page.locator("#page-routines button", { hasText: "SORT: ATA" }).click();
    await page
      .locator("#page-routines .routine-task-card", { hasText: "B737 IDG FILTER CHECK" })
      .click();
    await expect(page.locator("#page-overview")).toBeVisible();
    await expect(page.locator("#downlock-undo-toast .undo-toast-status")).toContainText(
      /LOADING • [1-5]S/
    );
    await expect(page.locator("#page-overview .note-row")).toHaveCount(0);

    // [↩ UNDO] aborts deferred task load with zero mutation
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#page-overview .note-row")).toHaveCount(0);

    // Load again -> open LOTO STATUS -> Flush-on-Proceed commits immediately to N8712L!
    await page.locator("#page-overview .ac-action-btn", { hasText: "TASKS" }).click();
    await page
      .locator("#page-routines .routine-task-card", { hasText: "B737 IDG FILTER CHECK" })
      .click();
    await expect(page.locator("#downlock-undo-toast")).toBeVisible();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(page.locator("#downlock-undo-toast-host")).toHaveClass(/hidden/);
    await page.click("#page-loto .btn-back-ov");
    await expect(
      page.locator("#page-overview .note-text", { hasText: "VERIFY IDG FILTER BYPASS POP" })
    ).toBeVisible();

    // 4. CRM Challenge-Response VERIFY ALL (exact open count + peer attribution) & LOTO/COWL ✕ 5s Undo
    await page.click("#rail-btn-profile");
    await page.fill("#prof-last-name", "jones");
    await page.fill("#prof-first-initial", "m");
    await page.locator(".rail-ac-btn", { hasText: "N8712L" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P6-1 A2");
    await page.fill("#loto-desc-input", "IDG 1 DISC");
    await page.click("#btn-loto-save");

    await page.click("#rail-btn-profile");
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.locator(".rail-ac-btn", { hasText: "N8712L" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();

    await page.locator("#page-loto button", { hasText: "VERIFY ALL LOTO RESTORED" }).click();
    const crmModal = page.locator(".modal-box");
    await expect(crmModal).toContainText("VERIFY ALL 1 OPEN LOTO ITEM RESTORED?");
    await expect(crmModal).toContainText("(1 OPENED BY JONES M)");
    await crmModal.locator("button", { hasText: "CANCEL" }).click();

    // LOTO ✕ delete -> 5s Undo restores item
    await page.locator("#page-loto .loto-del-x").first().click();
    await expect(page.locator("#page-loto .cb-row-btn")).toHaveCount(0);
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#page-loto .cb-row-btn")).toHaveCount(1);
    await page.click("#page-loto .btn-back-ov");

    // 5. PHOTO VIEWER Single-Step Escape from Dirty MARKUP + 700ms Hold Ephemeral Photo DELETE -> 5s Undo
    await page.click("#page-overview .notepad-collapse-head .btn-notepad-cam");
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#page-overview .photo-thumb-btn")).toHaveCount(1);
    await page.click("#page-overview .photo-thumb-btn");
    await expect(page.locator(".photo-viewer-stage")).toBeVisible();

    await page.click("#btn-photo-viewer-markup");
    const canvas = page.locator(".photo-markup-canvas");
    await expect(canvas).toBeVisible();
    const cBox = (await canvas.boundingBox())!;
    await page.mouse.move(cBox.x + 40, cBox.y + 40);
    await page.mouse.down();
    await page.mouse.move(cBox.x + 120, cBox.y + 100);
    await page.mouse.up();

    // Escape inside dirty MARKUP opens DISCARD UNSAVED CHANGES? and steps back to View Mode (never closing viewer)
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal-box", { hasText: "DISCARD UNSAVED CHANGES?" })).toBeVisible();
    await page.locator(".modal-box button", { hasText: "DISCARD" }).click();
    await expect(page.locator(".photo-markup-canvas")).toHaveCount(0);
    await expect(page.locator(".photo-viewer-stage")).toBeVisible();

    // 700ms Hold on PHOTO VIEWER DELETE -> closes viewer, hides thumbnail, stages 5s Undo -> [↩ UNDO] restores photo!
    await holdElementWithMouse(
      page,
      page.locator(".photo-viewer-actions button", { hasText: "DELETE" }),
      760
    );
    await expect(page.locator(".photo-viewer-stage")).toHaveCount(0);
    await expect(page.locator("#page-overview .photo-thumb-btn")).toHaveCount(0);
    await expect(page.locator("#downlock-undo-toast .undo-toast-title")).toHaveText("RAMP PHOTO");
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#page-overview .photo-thumb-btn")).toHaveCount(1);

    // 6. Conditional Return-to-Top (↑) button on PROFILE when #main-scroll >= 320px
    await page.setViewportSize({ width: 360, height: 800 });
    await page.click("#rail-btn-profile");
    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const rttBtn = page.locator("#btn-return-to-top");
    await expect(rttBtn).toBeHidden();

    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 460;
      scroller.dispatchEvent(new Event("scroll"));
      scroller.scrollTop = 360;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expectTouch44(rttBtn, "Return-to-Top ↑ button");
    await rttBtn.click();
    await expect
      .poll(() => page.evaluate(() => document.getElementById("main-scroll")!.scrollTop))
      .toBeLessThanOrEqual(5);
  });
});
