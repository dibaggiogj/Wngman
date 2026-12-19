import { type Locator, type Page } from "@playwright/test";
import {
  computeBorderContrastRatio,
  computeContrastRatio,
  expect,
  holdElementWithMouse,
  installTypedWorkerApiMocks,
  test
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "compact-360x800", width: 360, height: 800 },
  { name: "compact-390x844", width: 390, height: 844 },
  { name: "wide-844x390", width: 844, height: 390 },
  { name: "wide-834x1194", width: 834, height: 1194 }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

async function installMockCamera(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as { __q33StoppedTracks: number };
    win.__q33StoppedTracks = 0;

    const makeMockStream = (label: string): MediaStream => {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 200;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#f59e0b";
      ctx.font = "bold 22px sans-serif";
      ctx.fillText(label, 16, 106);
      const stream = c.captureStream(15);
      for (const tr of stream.getVideoTracks()) {
        const origStop = tr.stop.bind(tr);
        tr.stop = () => {
          win.__q33StoppedTracks += 1;
          origStop();
        };
      }
      return stream;
    };

    let shot = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          shot += 1;
          return makeMockStream(`Q33_${shot}`);
        }
      }
    });
  });
}

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} boundingBox`).not.toBeNull();
  expect(box!.width, `${label} width >= 44`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label} zero horizontal overflow`).toBe(false);
}

async function expectPlaceholderFitsInput(
  page: Page,
  selector: string,
  expectedText: string,
  label: string
): Promise<void> {
  const result = await page.evaluate((sel) => {
    const input = document.querySelector<HTMLInputElement>(sel)!;
    const placeholder = input.getAttribute("placeholder") ?? "";
    const inputSt = getComputedStyle(input);
    const phSt = getComputedStyle(input, "::placeholder");
    const fontSize = phSt.fontSize || inputSt.fontSize;
    const fontWeight = phSt.fontWeight || "700";
    const fontFamily = phSt.fontFamily || inputSt.fontFamily;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    ctx.font = `${fontWeight} ${fontSize} ${fontFamily}`;
    const textWidth = ctx.measureText(placeholder).width;
    const borderL = Number.parseFloat(inputSt.borderLeftWidth) || 0;
    const borderR = Number.parseFloat(inputSt.borderRightWidth) || 0;
    const padL = Number.parseFloat(inputSt.paddingLeft) || 0;
    const padR = Number.parseFloat(inputSt.paddingRight) || 0;
    const innerWidth = input.getBoundingClientRect().width - borderL - borderR - padL - padR;
    const scrollOverflow = input.scrollWidth > input.clientWidth + 1;
    return { placeholder, textWidth, innerWidth, scrollOverflow };
  }, selector);

  expect(result.placeholder, `${label} placeholder text`).toBe(expectedText);
  expect(result.scrollOverflow, `${label} input zero internal scroll overflow`).toBe(false);
  expect(
    result.textWidth,
    `${label} placeholder fits untruncated inside input (${result.textWidth.toFixed(1)} <= ${result.innerWidth.toFixed(1)})`
  ).toBeLessThanOrEqual(result.innerWidth + 1);
}

async function setAppTheme(page: Page, theme: "dark" | "light" | "stealth"): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.body.setAttribute("data-theme", t);
  }, theme);
  await page.waitForTimeout(220);
}

test.describe("DownLock HUD Build Queue #33 — Q33.1 NOTEPAD Header Camera Parity, Bottom-Right CLEAR & Placeholders", () => {
  test("Q33.1: HOME & AIRCRAFT OVERVIEW header [ CAMERA ] spine parity, collapsed persistent camera capture/cancel, zero orphaned toolbar, 360px placeholders, and bottom-right compact neutral 700ms CLEAR across Compact/Wide & DARK/LIGHT/RED", async ({
    page
  }) => {
    await installMockCamera(page);
    await installTypedWorkerApiMocks(page);
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.click("#rail-btn-home");
    await page.click("#tab-shift-board-photo");

    // 1. Multi-viewport right-edge spine alignment, zero orphaned toolbar row, composer directly under divider & hidden CLEAR at 0 items
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectNoOverflow(page, `HOME @ ${vp.name}`);

      await expect(page.locator("#page-home .notepad-header-bar")).toHaveCount(0);
      await expect(page.locator("#page-home .notepad-utility-row")).toBeHidden();
      await expect(page.locator("#page-home .notepad-clear-btn")).toBeHidden();

      const homeCam = page.locator("#page-home .notepad-collapse-head .btn-notepad-cam");
      await expectTouch44(homeCam, `HOME NOTEPAD header [ CAMERA ] @ ${vp.name}`);
      await expectTouch44(
        page.locator("#page-home .notepad-collapse-btn"),
        `HOME NOTEPAD collapse toggle @ ${vp.name}`
      );
      await expectTouch44(
        page.locator("#page-home .btn-notepad-mic"),
        `HOME NOTEPAD [ MIC ] @ ${vp.name}`
      );
      await expectTouch44(
        page.locator("#page-home .notepad-add-btn"),
        `HOME NOTEPAD [ + ] @ ${vp.name}`
      );

      const spine = await page.evaluate(() => {
        const guideR = document.getElementById("btn-brand-guide")!.getBoundingClientRect().right;
        const sbCamR = document
          .getElementById("btn-shift-board-cam")!
          .getBoundingClientRect().right;
        const addAcR = document.getElementById("btn-home-add-ac")!.getBoundingClientRect().right;
        const npCamR = document
          .querySelector("#page-home .notepad-collapse-head .btn-notepad-cam")!
          .getBoundingClientRect().right;
        const npAddR = document
          .querySelector("#page-home .notepad-add-btn")!
          .getBoundingClientRect().right;
        const bodyFirstClass =
          document.querySelector("#page-home .notepad-body")?.firstElementChild?.className ?? "";
        return {
          maxSpineDeltaPx: Math.max(
            Math.abs(guideR - sbCamR),
            Math.abs(sbCamR - addAcR),
            Math.abs(addAcR - npCamR),
            Math.abs(npCamR - npAddR)
          ),
          bodyFirstClass
        };
      });
      expect(
        spine.maxSpineDeltaPx,
        `HOME right-edge vertical spine @ ${vp.name}`
      ).toBeLessThanOrEqual(1.5);
      expect(spine.bodyFirstClass).toBe("notepad-composer-row");
    }

    // 2. 360x800 untruncated PERSONAL NOTE... placeholder & collapsed persistent [ CAMERA ] (cancel stays collapsed; capture auto-expands)
    await page.setViewportSize({ width: 360, height: 800 });
    await expectPlaceholderFitsInput(
      page,
      "#page-home .notepad-input-row input",
      "PERSONAL NOTE...",
      "HOME@360x800"
    );

    const homeToggle = page.locator("#page-home .notepad-collapse-btn");
    const homeHeadCam = page.locator("#page-home .notepad-collapse-head .btn-notepad-cam");
    await homeToggle.click();
    await expect(homeToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#page-home .notepad-body")).toBeHidden();
    await expectTouch44(homeHeadCam, "Collapsed HOME header [ CAMERA ]");

    // Tap [ CAMERA ] while collapsed -> opens camera WITHOUT toggling collapse; closing camera keeps NOTEPAD collapsed
    await homeHeadCam.click();
    await expect(page.locator(".cam-shutter-btn")).toBeVisible();
    await expect(homeToggle).toHaveAttribute("aria-expanded", "false");
    await page.click(".cam-close-btn");
    await expect(page.locator(".cam-shutter-btn")).toHaveCount(0);
    await expect(homeToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#page-home .notepad-body")).toBeHidden();

    // Tap [ CAMERA ] while collapsed and capture -> auto-expands NOTEPAD and stops track
    await homeHeadCam.click();
    await page.click(".cam-shutter-btn");
    await expect(homeToggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#page-home .notepad-body")).toBeVisible();
    await expect(page.locator("#page-home .photo-thumb-item")).toHaveCount(1);

    // Add a checklist note so both checklist and photo strip sit above bottom-right CLEAR
    await page.fill("#page-home .notepad-input-row input", "VERIFY WALKAROUND FLASHLIGHT");
    await page.click("#page-home .notepad-add-btn");
    await expect(page.locator("#page-home .note-row")).toHaveCount(1);

    // 3. Verify bottom-right compact neutral CLEAR geometry & 3-theme (DARK / LIGHT / RED) --border-subtle + G-7 zero-idle-red tokens
    const distinctHairlineColors = new Set<string>();
    for (const theme of THEMES) {
      await setAppTheme(page, theme);
      const clearMetrics = await page.evaluate(() => {
        const body = document.querySelector<HTMLElement>("#page-home .notepad-body")!;
        const list = document.querySelector<HTMLElement>("#page-home .checklist")!;
        const strip = document.querySelector<HTMLElement>("#page-home .photo-thumb-strip")!;
        const util = document.querySelector<HTMLElement>("#page-home .notepad-utility-row")!;
        const clear = document.querySelector<HTMLElement>("#page-home .notepad-clear-btn")!;
        const cam = document.querySelector<HTMLElement>(
          "#page-home .notepad-collapse-head .btn-notepad-cam"
        )!;
        const utilRect = util.getBoundingClientRect();
        const clearRect = clear.getBoundingClientRect();
        const camRect = cam.getBoundingClientRect();
        const listRect = list.getBoundingClientRect();
        const stripRect = strip.getBoundingClientRect();
        const bodySt = getComputedStyle(body);
        const utilSt = getComputedStyle(util);
        const clearSt = getComputedStyle(clear);
        const camSt = getComputedStyle(cam);
        return {
          belowNotesAndPhotos:
            utilRect.top >= listRect.bottom - 1 && utilRect.top >= stripRect.bottom - 1,
          compactWidthRatio: clearRect.width / utilRect.width,
          rightAlignedDeltaPx: Math.abs(camRect.right - clearRect.right),
          clearW: clearRect.width,
          clearH: clearRect.height,
          hairlineWidth: utilSt.borderTopWidth,
          hairlineColor: utilSt.borderTopColor,
          bodyDividerColor: bodySt.borderTopColor,
          matchesNeutralCamSurface: clearSt.backgroundColor === camSt.backgroundColor,
          matchesNeutralCamBorder: clearSt.borderTopColor === camSt.borderTopColor,
          matchesPrimaryInk: clearSt.color === getComputedStyle(document.body).color
        };
      });

      expect(clearMetrics.belowNotesAndPhotos, `HOME CLEAR below items (${theme})`).toBe(true);
      expect(
        clearMetrics.compactWidthRatio,
        `HOME CLEAR compact < 50% width (${theme})`
      ).toBeLessThan(0.5);
      expect(
        clearMetrics.rightAlignedDeltaPx,
        `HOME CLEAR right-aligned (${theme})`
      ).toBeLessThanOrEqual(1.5);
      expect(clearMetrics.clearW).toBeGreaterThanOrEqual(44);
      expect(clearMetrics.clearH).toBeGreaterThanOrEqual(44);
      expect(clearMetrics.hairlineWidth).toBe("1px");
      expect(clearMetrics.hairlineColor).toBe(clearMetrics.bodyDividerColor);
      expect(clearMetrics.matchesNeutralCamSurface, `Zero idle red surface (${theme})`).toBe(true);
      expect(clearMetrics.matchesNeutralCamBorder, `Zero idle red border (${theme})`).toBe(true);
      expect(clearMetrics.matchesPrimaryInk, `Standard #5 primary ink (${theme})`).toBe(true);
      distinctHairlineColors.add(clearMetrics.hairlineColor);

      expect(
        await computeContrastRatio(page, "#page-home .notepad-clear-btn"),
        `HOME CLEAR text contrast >= 4.5 (${theme})`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        await computeBorderContrastRatio(page, "#page-home .notepad-clear-btn"),
        `HOME CLEAR border contrast >= 3.0 (${theme})`
      ).toBeGreaterThanOrEqual(3.0);
    }
    expect(distinctHairlineColors.size, "3 distinct theme --border-subtle colors").toBe(3);
    await setAppTheme(page, "dark");

    // Short tap < 700ms cues PRESS & HOLD TO CLEAR; >= 700ms hold opens Class 1 Modal -> DELETE clears and hides utility row
    const homeClear = page.locator("#page-home .notepad-clear-btn");
    await homeClear.click();
    await expect(page.locator("#downlock-toast")).toContainText("PRESS & HOLD TO CLEAR");
    await expect(page.locator(".modal-box")).toHaveCount(0);

    await holdElementWithMouse(page, homeClear, 760);
    await expect(page.locator(".modal-box")).toContainText("CLEAR ALL NOTES AND PHOTOS?");
    await page.locator(".modal-overlay").click({ position: { x: 4, y: 4 } });
    await expect(page.locator(".modal-box")).toBeVisible();
    await page.locator(".modal-box button", { hasText: "DELETE" }).click();
    await expect(page.locator("#page-home .notepad-utility-row")).toBeHidden();
    await expect(homeClear).toBeHidden();

    // 4. AIRCRAFT OVERVIEW parity across Compact & Wide: AIRCRAFT NOTE..., collapsed capture auto-expand, and compact non-full-width CLEAR above bottom utility buttons
    await page.fill("#home-tail-input", "N8918Q");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("N8918Q");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectNoOverflow(page, `OVERVIEW @ ${vp.name}`);
      await expect(page.locator("#page-overview .notepad-header-bar")).toHaveCount(0);
      await expect(page.locator("#page-overview .notepad-utility-row")).toBeHidden();
      await expect(page.locator("#page-overview .notepad-clear-btn")).toBeHidden();

      const ovAlign = await page.evaluate(() => {
        const camR = document
          .querySelector("#page-overview .notepad-collapse-head .btn-notepad-cam")!
          .getBoundingClientRect().right;
        const addR = document
          .querySelector("#page-overview .notepad-add-btn")!
          .getBoundingClientRect().right;
        const firstClass =
          document.querySelector("#page-overview .notepad-body")?.firstElementChild?.className ??
          "";
        return { deltaPx: Math.abs(camR - addR), firstClass };
      });
      expect(ovAlign.deltaPx, `OVERVIEW camera/+ spine @ ${vp.name}`).toBeLessThanOrEqual(1.5);
      expect(ovAlign.firstClass).toBe("notepad-composer-row");
    }

    await page.setViewportSize({ width: 360, height: 800 });
    await expectPlaceholderFitsInput(
      page,
      "#page-overview .notepad-input-row input",
      "AIRCRAFT NOTE...",
      "OVERVIEW@360x800"
    );

    const ovToggle = page.locator("#page-overview .notepad-collapse-btn");
    const ovHeadCam = page.locator("#page-overview .notepad-collapse-head .btn-notepad-cam");
    await ovToggle.click();
    await expect(ovToggle).toHaveAttribute("aria-expanded", "false");
    await ovHeadCam.click();
    await expect(ovToggle).toHaveAttribute("aria-expanded", "false");
    await page.click(".cam-shutter-btn");
    await expect(ovToggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#page-overview .notepad-body")).toBeVisible();

    await page.fill("#page-overview .notepad-input-row input", "CHECK #2 IDG OIL LEVEL");
    await page.click("#page-overview .notepad-add-btn");

    for (const vp of [VIEWPORTS[0], VIEWPORTS[3]]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const ovClearGeo = await page.evaluate(() => {
        const utilRect = document
          .querySelector("#page-overview .notepad-utility-row")!
          .getBoundingClientRect();
        const clearRect = document
          .querySelector("#page-overview .notepad-clear-btn")!
          .getBoundingClientRect();
        const camRect = document
          .querySelector("#page-overview .notepad-collapse-head .btn-notepad-cam")!
          .getBoundingClientRect();
        const closeoutRect = document.getElementById("btn-ac-closeout")!.getBoundingClientRect();
        return {
          widthRatio: clearRect.width / utilRect.width,
          rightDeltaPx: Math.abs(camRect.right - clearRect.right),
          aboveBottomUtil: clearRect.bottom < closeoutRect.top
        };
      });
      expect(ovClearGeo.widthRatio, `OVERVIEW CLEAR compact @ ${vp.name}`).toBeLessThan(0.5);
      expect(
        ovClearGeo.rightDeltaPx,
        `OVERVIEW CLEAR right-aligned @ ${vp.name}`
      ).toBeLessThanOrEqual(1.5);
      expect(ovClearGeo.aboveBottomUtil).toBe(true);
    }

    const ovClear = page.locator("#page-overview .notepad-clear-btn");
    await holdElementWithMouse(page, ovClear, 760);
    await expect(page.locator(".modal-box")).toContainText("CLEAR ALL NOTES AND PHOTOS?");
    await page.locator(".modal-box button", { hasText: "DELETE" }).click();
    await expect(page.locator("#page-overview .notepad-utility-row")).toBeHidden();
    await expect(ovClear).toBeHidden();
  });
});
