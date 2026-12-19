import { type Locator, type Page } from "@playwright/test";
import { expect, test } from "./helpers/q24-api-mocks";
import {
  type TestWindowHooks,
  installMockSpeechAndHardware,
  mockCrewAndVoiceApis
} from "./helpers/q12-voice-mocks";

const TIER_VIEWPORTS = [
  { name: "tier1-384x744", width: 384, height: 744, over480: false },
  { name: "legacy-360x800", width: 360, height: 800, over480: false },
  { name: "tier2-598x603", width: 598, height: 603, over480: true },
  { name: "tier3-747x384", width: 747, height: 384, over480: true },
  { name: "ipad-834x1194", width: 834, height: 1194, over480: true },
  { name: "tier4-1191x607", width: 1191, height: 607, over480: true }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

function rectsOverlap2D(
  a: { left: number; right: number; top: number; bottom: number },
  b: { left: number; right: number; top: number; bottom: number },
  tol = 0.75
): boolean {
  return (
    a.left < b.right - tol &&
    a.right > b.left + tol &&
    a.top < b.bottom - tol &&
    a.bottom > b.top + tol
  );
}

async function setAppTheme(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.body.setAttribute("data-theme", t);
  }, theme);
  await page.waitForTimeout(80);
}
async function setVisualViewportHeight(page: Page, height: number): Promise<void> {
  await page.evaluate((h) => {
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: {
        height: h,
        width: window.innerWidth,
        offsetTop: 0,
        addEventListener: () => {},
        removeEventListener: () => {}
      }
    });
    window.dispatchEvent(new Event("resize"));
  }, height);
}
async function expectTouch44InViewport(page: Page, loc: Locator, label: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} boundingBox`).not.toBeNull();
  const { vw, vh } = await page.evaluate(() => ({ vw: window.innerWidth, vh: window.innerHeight }));
  expect(box!.width, `${label} width >= 44`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44`).toBeGreaterThanOrEqual(43.5);
  expect(box!.y, `${label} top >= 0`).toBeGreaterThanOrEqual(-0.5);
  expect(box!.y + box!.height, `${label} bottom <= innerHeight`).toBeLessThanOrEqual(vh + 0.75);
  expect(box!.x + box!.width, `${label} right <= innerWidth`).toBeLessThanOrEqual(vw + 0.75);
}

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

async function installNarrowPortraitVideoOverride(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const orig = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async (constraints: MediaStreamConstraints) => {
          if (constraints.video) {
            const c = document.createElement("canvas");
            c.width = 112;
            c.height = 360;
            const ctx = c.getContext("2d")!;
            ctx.fillStyle = "#1e293b";
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.fillStyle = "#f59e0b";
            ctx.fillRect(16, 40, 80, 280);
            return c.captureStream(10);
          }
          if (orig) return orig(constraints);
          throw new Error("NO_AUDIO_MOCK");
        }
      }
    });
  });
}

async function unlockProfileWith737(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "smith");
  await page.fill("#prof-first-initial", "j");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

test.describe("DownLock HUD Build Queue #40A — Global UI Standards v3.0 Foundation, Short-Height Landscape & Viewers", () => {
  test("Q40A.1–Q40A.3 Part 1: 747x384 flex-locked LEFT RAIL 5-icon visibility, self-only blue voice policy, compact Dictation HUD, [ ↑ ] clearance, --vvh soft-keyboard lift, 3-col Camera, 2-col PHOTO VIEWER + active MARKUP + untruncated STAMP, and 2-col Share/Scan QRs", async ({
    page
  }) => {
    await installMockSpeechAndHardware(page);
    await installNarrowPortraitVideoOverride(page);
    await mockCrewAndVoiceApis(page);
    await page.setViewportSize({ width: 747, height: 384 });
    await page.goto("/");
    expect(await page.locator('meta[name="viewport"]').getAttribute("content")).toContain(
      "interactive-widget=resizes-content"
    );
    await unlockProfileWith737(page);
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-1200-TEST");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();
    // M-17: Self-only LEFT RAIL blue voice policy
    await page.fill("#inp-lobbies-find", "LINE MX");
    await page.locator("#page-lobbies button", { hasText: /\+ CREATE/ }).click();
    await expect(page.locator("#page-comms")).toBeVisible();
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");
    await page.evaluate(() => {
      (window as unknown as TestWindowHooks).__activeMockRoomWs?.onmessage?.({
        data: JSON.stringify({
          type: "roster",
          roster: [
            {
              clientId: "ccli_self",
              deviceId: "dev_self",
              name: "SMITH J.",
              voiceJoined: false,
              talking: false,
              sfuSessionId: "",
              audioTrackName: ""
            },
            {
              clientId: "peer_cli_1",
              deviceId: "peer_dev_1",
              name: "JONES M",
              voiceJoined: true,
              talking: true,
              sfuSessionId: "sfu_peer",
              audioTrackName: "t1"
            }
          ]
        })
      });
    });
    await expect(page.locator("#rail-btn-lobbies")).not.toHaveClass(/has-live-voice/);
    await page.click("#btn-comms-join-voice");
    await expect(page.locator("#btn-comms-join-voice")).toHaveText("LEAVE VOICE");
    await expect(page.locator("#rail-btn-lobbies")).toHaveClass(/has-live-voice/);
    // M-36: Soft-keyboard --vvh lift on CREW COMMS -> CHAT composer inside 747x384
    await page.locator("#page-comms .comms-input-row input").focus();
    await setVisualViewportHeight(page, 220);
    const kbComms = await page.evaluate(() => {
      const root = document.documentElement;
      const inpR = document
        .querySelector<HTMLInputElement>("#page-comms .comms-input-row input")!
        .getBoundingClientRect();
      return {
        vvh: root.style.getPropertyValue("--vvh"),
        inset: root.style.getPropertyValue("--vv-kb-inset"),
        kbClass: root.classList.contains("is-soft-kb-open"),
        inpBottom: inpR.bottom
      };
    });
    expect(kbComms.vvh).toBe("220px");
    expect(kbComms.inset).toBe("164px");
    expect(kbComms.kbClass).toBe(true);
    expect(kbComms.inpBottom).toBeLessThanOrEqual(220.5);
    await setVisualViewportHeight(page, 384);
    await page.click("#btn-comms-join-voice");
    await expect(page.locator("#btn-comms-join-voice")).toHaveText("JOIN VOICE");
    await expect(page.locator("#rail-btn-lobbies")).not.toHaveClass(/has-live-voice/);
    await page.click("#btn-comms-back-leave");

    // Add 6 aircraft tails so — A/C — pocket overflows while LEFT RAIL: TEXT stays active at 747x384
    for (const tail of ["N8711L", "N8712L", "N8713L", "N8714L", "N8715L", "N8716L"]) {
      await page.click("#rail-btn-home");
      await page.fill("#home-tail-input", tail);
      await page.click("#btn-home-add-ac");
    }

    for (const theme of THEMES) {
      await setAppTheme(page, theme);
      const railCheck = await page.evaluate(() => {
        const ids = [
          "rail-btn-home",
          "btn-rail-ac-dropdown",
          "rail-btn-lobbies",
          "rail-btn-library",
          "rail-btn-weather",
          "rail-btn-profile",
          "btn-rail-sync"
        ];
        const rects = ids.map((id) => {
          const r = document.getElementById(id)!.getBoundingClientRect();
          return { id, top: r.top, bottom: r.bottom };
        });
        const dropR = document.getElementById("btn-rail-ac-dropdown")!.getBoundingClientRect();
        return {
          textMode: !document.documentElement.classList.contains("rail-icons-only"),
          vh: window.innerHeight,
          rects,
          dropFit: dropR.width >= 43.5 && dropR.height >= 43.5
        };
      });
      expect(railCheck.textMode).toBe(true);
      expect(railCheck.dropFit).toBe(true);
      for (const r of railCheck.rects) {
        expect(r.top, `${theme} ${r.id} top >= 0`).toBeGreaterThanOrEqual(-0.5);
        expect(r.bottom, `${theme} ${r.id} bottom <= 384`).toBeLessThanOrEqual(railCheck.vh + 0.5);
      }
    }
    await setAppTheme(page, "dark");

    // M-37: Compact Stage 1 Floating Dictation HUD clears held [ 🎤 ] at 747x384
    await page.click("#rail-btn-home");
    const homeMic = page.locator("#page-home .btn-notepad-mic");
    await homeMic.scrollIntoViewIfNeeded();
    const micBox = (await homeMic.boundingBox())!;
    await page.mouse.move(micBox.x + micBox.width / 2, micBox.y + micBox.height / 2);
    await page.mouse.down();
    await expect(page.locator("#dictation-hud-card")).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as TestWindowHooks).__lastSpeechRec?.pushText(
        "inspect left engine fan cowl latch"
      );
    });
    const hudGeo = await page.evaluate(() => {
      const c = document.getElementById("dictation-hud-card")!.getBoundingClientRect();
      const m = document
        .querySelector<HTMLElement>("#page-home .btn-notepad-mic")!
        .getBoundingClientRect();
      return {
        cardRect: { left: c.left, right: c.right, top: c.top, bottom: c.bottom, height: c.height },
        micRect: { left: m.left, right: m.right, top: m.top, bottom: m.bottom }
      };
    });
    expect(hudGeo.cardRect.height).toBeLessThanOrEqual(88);
    expect(rectsOverlap2D(hudGeo.cardRect, hudGeo.micRect)).toBe(false);
    await page.mouse.move(micBox.x + micBox.width / 2 - 76, micBox.y + micBox.height / 2);
    await page.waitForTimeout(380);
    await page.mouse.up();
    await expect(page.locator("#downlock-dictation-hud")).toHaveCount(0);

    // M-09 / M-25 / M-30: Scrollable main pages have >= 72px bottom padding & [ ↑ ] auto-hides near bottom CTAs
    await page.click("#rail-btn-profile");
    const returnTopCheck = await page.evaluate(() => {
      const main = document.getElementById("main-scroll")!;
      const padBottom = Number.parseFloat(getComputedStyle(main).paddingBottom);
      main.scrollTop = 340;
      main.dispatchEvent(new Event("scroll"));
      const btn = document.getElementById("btn-return-to-top")!;
      const visibleMid = !btn.classList.contains("hidden");
      main.scrollTop = main.scrollHeight - main.clientHeight - 10;
      main.dispatchEvent(new Event("scroll"));
      const hiddenAtBottom = btn.classList.contains("hidden");
      main.scrollTop = 0;
      main.dispatchEvent(new Event("scroll"));
      return { padBottom, visibleMid, hiddenAtBottom };
    });
    expect(returnTopCheck.padBottom).toBeGreaterThanOrEqual(72);
    expect(returnTopCheck.visibleMid).toBe(true);
    expect(returnTopCheck.hiddenAtBottom).toBe(true);

    // M-04 / W-88: Symmetric 3-Col Camera Bar & M-03 / M-43 / M-44: 747x384 2-Col PHOTO VIEWER + Active MARKUP + Untruncated STAMP
    await page.click("#rail-btn-home");
    await page.click("#tab-shift-board-photo");
    await page.click("#btn-shift-board-cam");
    await expect(page.locator(".cam-shutter-btn")).toBeVisible();
    const camGeo = await page.evaluate(() => {
      const closeR = document
        .querySelector<HTMLElement>(".cam-bar-left .cam-close-btn")!
        .getBoundingClientRect();
      const shutterR = document
        .querySelector<HTMLElement>(".cam-bar-center .cam-shutter-btn")!
        .getBoundingClientRect();
      const rightR = document.querySelector<HTMLElement>(".cam-bar-right")!.getBoundingClientRect();
      return {
        vw: window.innerWidth,
        closeRight: closeR.right,
        shutterLeft: shutterR.left,
        shutterRight: shutterR.right,
        shutterCenter: (shutterR.left + shutterR.right) / 2,
        rightLeft: rightR.left
      };
    });
    expect(Math.abs(camGeo.shutterCenter - camGeo.vw / 2)).toBeLessThanOrEqual(4);
    expect(camGeo.closeRight).toBeLessThanOrEqual(camGeo.shutterLeft);
    expect(camGeo.shutterRight).toBeLessThanOrEqual(camGeo.rightLeft + 1);
    await page.click(".cam-shutter-btn");

    await page.click("#btn-shift-board-preview");
    const photoModal = page.locator('[data-modal-id="modal_photo_viewer"]');
    await expect(photoModal.locator(".modal-title")).toHaveText("BOARD PHOTO 1");
    await expect(photoModal.locator("#btn-photo-viewer-markup")).toContainText("MARKUP");

    const viewSels = [
      "#btn-photo-viewer-markup",
      "#btn-photo-viewer-stamp",
      '.photo-viewer-actions button[aria-label="SAVE PHOTO"]',
      '.photo-viewer-actions button[aria-label="FULL SCREEN"]',
      ".photo-viewer-del-btn"
    ];
    for (const sel of viewSels) {
      await expectTouch44InViewport(page, photoModal.locator(sel), `View ${sel}`);
    }
    await expect(
      photoModal.locator('.photo-viewer-actions button[aria-label="SHARE PHOTO"]')
    ).toHaveCount(0);

    await page.click("#btn-photo-viewer-stamp");
    await expect(page.locator("#photo-viewer-stamp-preview")).toHaveText(
      /^KDAL • \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/
    );
    const pvLayout = await page.evaluate(() => {
      const stage = document
        .querySelector<HTMLElement>(".photo-viewer-stage")!
        .getBoundingClientRect();
      const rail = document
        .querySelector<HTMLElement>(".photo-viewer-rail")!
        .getBoundingClientRect();
      const stamp = document.getElementById("photo-viewer-stamp-preview")!;
      return {
        stageRight: stage.right,
        railLeft: rail.left,
        railWidth: rail.width,
        stampParentClass: stamp.parentElement?.className ?? "",
        stampNoClip: stamp.scrollWidth <= stamp.clientWidth + 1,
        stampText: stamp.textContent ?? ""
      };
    });
    expect(pvLayout.stageRight).toBeLessThanOrEqual(pvLayout.railLeft + 1);
    expect(pvLayout.railWidth).toBeGreaterThanOrEqual(180);
    expect(pvLayout.railWidth).toBeLessThanOrEqual(216);
    expect(pvLayout.stampParentClass).toContain("photo-viewer-stage");
    expect(pvLayout.stampNoClip).toBe(true);
    expect(pvLayout.stampText.includes("...")).toBe(false);

    // Active MARKUP Mode right vertical control rail inside 747x384
    await page.click("#btn-photo-viewer-markup");
    await expect(page.locator(".photo-markup-canvas")).toBeVisible();
    const markupIds = [
      "#btn-markup-tool-arrow",
      "#btn-markup-tool-circle",
      "#btn-markup-tool-freehand",
      "#btn-markup-color",
      "#btn-markup-cancel",
      "#btn-markup-undo",
      "#btn-markup-save"
    ];
    for (const id of markupIds) {
      await expectTouch44InViewport(page, page.locator(id), `Markup ${id}`);
    }
    await page.click("#btn-markup-cancel");
    await photoModal.locator(".modal-close-x").click();

    // M-12 / M-19 / M-23: 747x384 2-Column Share QR & QR Camera Scanner + Darker Nested Scrim
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-tasks");
    await page.locator(".lib-tasks-cfg-btn").click();
    await page.locator(".modal-box button", { hasText: /QR/ }).first().click();
    await expect(page.locator(".qr-share-layout")).toBeVisible();
    const qrShareCheck = await page.evaluate(() => {
      const overlays = Array.from(document.querySelectorAll<HTMLElement>(".modal-overlay"));
      const parentBg = getComputedStyle(overlays[0]!).backgroundColor;
      const topOverlay = overlays[overlays.length - 1]!;
      const body = topOverlay.querySelector<HTMLElement>(".modal-body")!;
      const qrBox = topOverlay
        .querySelector<HTMLElement>(".qr-canvas-wrap")!
        .getBoundingClientRect();
      const railBox = topOverlay
        .querySelector<HTMLElement>(".qr-share-rail")!
        .getBoundingClientRect();
      const footer = topOverlay.querySelector<HTMLElement>(":scope > .modal-box > .modal-footer");
      return {
        overlayCount: overlays.length,
        darkerNestedScrim: getComputedStyle(topOverlay).backgroundColor !== parentBg,
        qrRight: qrBox.right,
        qrBottom: qrBox.bottom,
        railLeft: railBox.left,
        vh: window.innerHeight,
        scrollFree: body.scrollHeight <= body.clientHeight + 1,
        hasPromotedDoneFooter: Boolean(footer && footer.textContent?.includes("DONE"))
      };
    });
    expect(qrShareCheck.overlayCount).toBe(2);
    expect(qrShareCheck.darkerNestedScrim).toBe(true);
    expect(qrShareCheck.qrRight).toBeLessThanOrEqual(qrShareCheck.railLeft + 1);
    expect(qrShareCheck.qrBottom).toBeLessThanOrEqual(qrShareCheck.vh);
    expect(qrShareCheck.scrollFree).toBe(true);
    expect(qrShareCheck.hasPromotedDoneFooter).toBe(true);
    await page
      .locator(".modal-overlay")
      .last()
      .getByRole("button", { name: "DONE", exact: true })
      .click();
    await page
      .locator(".modal-overlay")
      .last()
      .getByRole("button", { name: "DONE", exact: true })
      .click();

    await page.click("#btn-lib-tab-docs");
    await page.click("#btn-lib-scan-qr");
    await expect(page.locator(".qr-scan-stage")).toBeVisible();
    const qrScanCheck = await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>(".modal-box")!;
      const body = box.querySelector<HTMLElement>(".modal-body")!;
      const stage = box.querySelector<HTMLElement>(".qr-scan-stage")!;
      const cap = box.querySelector<HTMLElement>(".qr-scan-caption")!;
      const footerBtns = Array.from(
        box.querySelectorAll<HTMLButtonElement>(".modal-footer.qr-scanner-actions > button")
      );
      const sr = stage.getBoundingClientRect();
      const cr = cap.getBoundingClientRect();
      return {
        stageRight: sr.right,
        stageBottom: sr.bottom,
        capLeft: cr.left,
        capText: cap.textContent ?? "",
        capTextTransform: getComputedStyle(cap).textTransform,
        vh: window.innerHeight,
        scrollFree: body.scrollHeight <= body.clientHeight + 1,
        footerLabels: footerBtns.map((b) => b.textContent?.trim()),
        equalHalfWidths:
          footerBtns.length === 2 &&
          Math.abs(
            footerBtns[0]!.getBoundingClientRect().width -
              footerBtns[1]!.getBoundingClientRect().width
          ) <= 2
      };
    });
    expect(qrScanCheck.stageRight).toBeLessThanOrEqual(qrScanCheck.capLeft + 2);
    expect(qrScanCheck.stageBottom).toBeLessThanOrEqual(qrScanCheck.vh);
    expect(qrScanCheck.capTextTransform).toBe("none");
    expect(qrScanCheck.capText).toMatch(/[a-z]/);
    expect(qrScanCheck.scrollFree).toBe(true);
    expect(qrScanCheck.footerLabels).toEqual(["CLOSE", "SCAN FROM PHOTO"]);
    expect(qrScanCheck.equalHalfWidths).toBe(true);
    await page.locator(".modal-footer.qr-scanner-actions button", { hasText: "CLOSE" }).click();
  });

  test("Q40A.2–Q40A.3 Part 2: 4-tier right-of-rail (>480px) vs 100vw (<=480px) modals & over-modal toasts, Class 1 confirm headers, 100% Fit PDF + coarse-pointer pinch/single-row + 100vw x 100dvh Fullscreen, capability-gated [ ↑ ] Share, and mixed-case Quick Ref Cards across DARK | LIGHT | STEALTH", async ({
    browser,
    page
  }) => {
    await page.setViewportSize({ width: 1191, height: 607 });
    await page.goto("/");
    await unlockProfileWith737(page);
    await page.click("#rail-btn-library");

    // 1. Save a mixed-case Quick Ref Card with mixed-case NOTES: & verify modal --vvh soft-keyboard lift
    await page.click("#btn-lib-add-doc");
    await page.locator(".modal-box .mode-tab-btn", { hasText: "QUICK REF CARD" }).click();
    await page.fill("#inp-doc-title", "APU FIRE BOTTLE CHECK");
    await page.fill(
      ".modal-box textarea.lib-prose-textarea",
      "Verify Squib Continuity: 1.2 Ohms max.\nCall MCC Desk: (214) 555-0199"
    );
    await page.fill(
      ".modal-box input.lib-prose-textarea",
      "Keep Master Caution reset until squib test ends."
    );

    await page.locator(".modal-box input.lib-prose-textarea").focus();
    await setVisualViewportHeight(page, 310);
    const modalBoxBottom = await page.evaluate(
      () => document.querySelector<HTMLElement>(".modal-box")!.getBoundingClientRect().bottom
    );
    expect(modalBoxBottom).toBeLessThanOrEqual(310.5);
    await setVisualViewportHeight(page, 607);

    await page.locator(".modal-footer button", { hasText: "SAVE ON DEVICE" }).click();
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    await page
      .locator("#page-library .doc-item-main", { hasText: "APU FIRE BOTTLE CHECK" })
      .click();
    await expect(page.locator(".doc-card-pre")).toContainText(
      "Verify Squib Continuity: 1.2 Ohms max."
    );
    await expect(page.locator(".doc-viewer-notes")).toHaveText(
      "NOTES: Keep Master Caution reset until squib test ends."
    );
    await expect(
      page.locator('.doc-viewer-zoom-row button[aria-label="QR / SHARE QUICK REF CARD"]')
    ).toBeVisible();
    await expect(page.locator(".modal-box")).not.toContainText("STORED ON THIS DEVICE");
    await page.click(".modal-close-x");

    // 2. Add 3-page PDF & verify 4-tier right-of-rail vs 100vw modal + over-modal toast + 1fr 1fr footer across DARK | LIGHT | STEALTH
    const pdfBuf = buildMinimalPdfBuffer([
      "PAGE ONE HYD SYSTEM A",
      "PAGE TWO HYD SYSTEM B",
      "PAGE THREE STANDBY HYD"
    ]);
    await page.click("#btn-lib-add-doc");
    await page.fill("#inp-doc-title", "B737 HYD SCHEMATIC PDF");
    const fcPromise = page.waitForEvent("filechooser");
    await page.click("#btn-doc-add-file");
    const fc = await fcPromise;
    await fc.setFiles({ name: "b737-hyd.pdf", mimeType: "application/pdf", buffer: pdfBuf });

    for (const vp of TIER_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setVisualViewportHeight(page, vp.height);
      for (const theme of THEMES) {
        await setAppTheme(page, theme);
        const geo = await page.evaluate(() => {
          const rail = document.getElementById("left-rail")!.getBoundingClientRect();
          const box = document.querySelector<HTMLElement>(".modal-box")!.getBoundingClientRect();
          const footer = document.querySelector<HTMLElement>(".modal-box > .modal-footer")!;
          const fBtns = Array.from(footer.querySelectorAll("button"));
          return {
            vw: window.innerWidth,
            railRight: rail.right,
            boxLeft: box.left,
            boxCenter: (box.left + box.right) / 2,
            wsCenter: (rail.right + window.innerWidth) / 2,
            footerOutsideBody: footer.parentElement?.classList.contains("modal-box"),
            twoEqualCols:
              fBtns.length === 2 &&
              Math.abs(
                fBtns[0]!.getBoundingClientRect().width - fBtns[1]!.getBoundingClientRect().width
              ) <= 2
          };
        });
        expect(geo.footerOutsideBody).toBe(true);
        expect(geo.twoEqualCols).toBe(true);
        if (vp.over480) {
          expect(geo.boxLeft, `${vp.name} ${theme} right of rail`).toBeGreaterThanOrEqual(
            geo.railRight - 0.5
          );
          expect(
            Math.abs(geo.boxCenter - geo.wsCenter),
            `${vp.name} ${theme} ws center`
          ).toBeLessThanOrEqual(3);
        } else {
          expect(
            Math.abs(geo.boxCenter - geo.vw / 2),
            `${vp.name} ${theme} 100vw center`
          ).toBeLessThanOrEqual(3);
        }
      }
    }
    await setAppTheme(page, "dark");

    // Over-modal toast centers on 100vw at 384x744 and right-of-rail at 598x603 while docked clear of modal footer
    await page.fill("#inp-doc-title", "");
    for (const vp of [
      { width: 384, height: 744, over480: false },
      { width: 598, height: 603, over480: true }
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setVisualViewportHeight(page, vp.height);
      await page.locator(".modal-footer button", { hasText: "SAVE ON DEVICE" }).click();
      await expect(page.locator("#downlock-toast")).toHaveClass(/show/);
      await page.waitForTimeout(210);
      const toastGeo = await page.evaluate(() => {
        const railR = document.getElementById("left-rail")!.getBoundingClientRect().right;
        const tR = document.getElementById("downlock-toast")!.getBoundingClientRect();
        const fR = document
          .querySelector<HTMLElement>(".modal-box > .modal-footer")!
          .getBoundingClientRect();
        return {
          vw: window.innerWidth,
          toastCenter: (tR.left + tR.right) / 2,
          wsCenter: (railR + window.innerWidth) / 2,
          toastBottom: tR.bottom,
          footerTop: fR.top
        };
      });
      expect(
        Math.abs(toastGeo.toastCenter - (vp.over480 ? toastGeo.wsCenter : toastGeo.vw / 2))
      ).toBeLessThanOrEqual(4);
      expect(toastGeo.toastBottom).toBeLessThanOrEqual(toastGeo.footerTop + 14);
      await page.click("#downlock-toast");
    }

    await page.fill("#inp-doc-title", "B737 HYD SCHEMATIC PDF");
    await page.locator(".modal-footer button", { hasText: "SAVE ON DEVICE" }).click();
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    // Canonical Class 1 confirm header (.modal-confirm-head + [ ✕ ]) on DELETE prompt
    await page
      .locator("#page-library .doc-item-row", { hasText: "APU FIRE BOTTLE CHECK" })
      .locator(".doc-row-more-btn")
      .click();
    await page.locator(".lib-action-sheet-list button", { hasText: "DELETE" }).click();
    await expect(page.locator(".modal-confirm-head .modal-title")).toBeVisible();
    await expect(page.locator(".modal-confirm-head .modal-close-x")).toBeVisible();
    await page.locator(".modal-confirm-head .modal-close-x").click();
    await expect(page.locator(".modal-overlay")).toHaveCount(0);

    // PDF 100% Fit-to-Width default, 0 nested vertical scrollbars, Archetype C >=12px gap before [ ✕ ], unclipped GO TO PAGE, and 100vw x 100dvh Fullscreen
    await page.setViewportSize({ width: 747, height: 384 });
    await setVisualViewportHeight(page, 384);
    await page
      .locator("#page-library .doc-item-main", { hasText: "B737 HYD SCHEMATIC PDF" })
      .click();
    await expect(page.locator("#btn-pdf-page-pill")).toHaveText("PG 1 / 3");
    await expect(page.locator('.doc-viewer-zoom-row button[aria-label="RESET ZOOM"]')).toBeHidden();
    await expect(page.locator('.doc-viewer-zoom-row button[aria-label="RESET ZOOM"]')).toHaveText(
      "100%"
    );
    await expect(
      page.locator('.doc-viewer-zoom-row button[aria-label="SHARE DOCUMENT"]')
    ).toHaveCount(0);

    const pdfHeadGeo = await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>(
        '[data-modal-id="modal_doc_viewer"] > .modal-box > .modal-body'
      )!;
      const tbR = document
        .querySelector<HTMLElement>(".doc-viewer-toolbar")!
        .getBoundingClientRect();
      const closeR = document
        .querySelector<HTMLElement>(".modal-head-archetype-c > .modal-close-x")!
        .getBoundingClientRect();
      return {
        bodyOverflowY: getComputedStyle(body).overflowY,
        gapToCloseX: closeR.left - tbR.right
      };
    });
    expect(pdfHeadGeo.bodyOverflowY).toBe("hidden");
    expect(pdfHeadGeo.gapToCloseX).toBeGreaterThanOrEqual(12);

    await page.setViewportSize({ width: 384, height: 744 });
    await setVisualViewportHeight(page, 744);
    await page.click("#btn-pdf-page-pill");
    const jumpGeo = await page.evaluate(() => {
      const go = document.getElementById("btn-pdf-page-go")!;
      const box = document.querySelector<HTMLElement>(".modal-box")!;
      return {
        goRight: go.getBoundingClientRect().right,
        boxRight: box.getBoundingClientRect().right,
        noEllipsis: go.scrollWidth <= go.clientWidth + 1
      };
    });
    expect(jumpGeo.goRight).toBeLessThanOrEqual(jumpGeo.boxRight);
    expect(jumpGeo.noEllipsis).toBe(true);
    await page.fill("#inp-pdf-page-jump", "2");
    await page.click("#btn-pdf-page-go");
    await expect(page.locator("#btn-pdf-page-pill")).toHaveText("PG 2 / 3");

    await page.setViewportSize({ width: 747, height: 384 });
    await setVisualViewportHeight(page, 384);
    await page.locator('.doc-viewer-zoom-row button[aria-label="FULL SCREEN"]').click();
    const fsGeo = await page.evaluate(() => {
      const fsBox = document.querySelector<HTMLElement>(".modal-box-fullscreen")!;
      const fsScroll = document.querySelector<HTMLElement>(".doc-fs-stage > .pdf-canvas-scroll")!;
      const br = fsBox.getBoundingClientRect();
      const sr = fsScroll.getBoundingClientRect();
      return {
        vw: window.innerWidth,
        vh: window.innerHeight,
        boxW: br.width,
        boxH: br.height,
        boxRadius: getComputedStyle(fsBox).borderRadius,
        scrollW: sr.width,
        scrollH: sr.height,
        scrollRadius: getComputedStyle(fsScroll).borderRadius
      };
    });
    expect(fsGeo.boxW).toBe(fsGeo.vw);
    expect(fsGeo.boxH).toBe(fsGeo.vh);
    expect(fsGeo.boxRadius).toBe("0px");
    expect(fsGeo.scrollW).toBe(fsGeo.vw);
    expect(fsGeo.scrollH).toBe(fsGeo.vh);
    expect(fsGeo.scrollRadius).toBe("0px");
    await page.locator(".fs-top-bar .cam-close-btn").click();
    await page.locator('[data-modal-id="modal_doc_viewer"] .modal-close-x').click();

    // 3. Coarse-pointer touch context w/ mocked navigator.canShare({ files }) === true + Fine-pointer desktop context verifying visible 100% Fit-to-Width button
    const fineCtx = await browser.newContext({
      viewport: { width: 747, height: 384 },
      hasTouch: false,
      isMobile: false
    });
    const finePage = await fineCtx.newPage();
    await finePage.goto("/");
    await unlockProfileWith737(finePage);
    await finePage.click("#rail-btn-library");
    await finePage.click("#btn-lib-add-doc");
    await finePage.fill("#inp-doc-title", "DESKTOP FINE PDF");
    const fFcP = finePage.waitForEvent("filechooser");
    await finePage.click("#btn-doc-add-file");
    await (
      await fFcP
    ).setFiles({ name: "fine-hyd.pdf", mimeType: "application/pdf", buffer: pdfBuf });
    await finePage.locator(".modal-footer button", { hasText: "SAVE ON DEVICE" }).click();
    await finePage.locator("#page-library .doc-item-main", { hasText: "DESKTOP FINE PDF" }).click();
    const fineZoomReset = finePage.locator('.doc-viewer-zoom-row button[aria-label="RESET ZOOM"]');
    await expect(fineZoomReset).toBeVisible();
    await expect(fineZoomReset).toHaveText("100%");
    await fineCtx.close();

    const touchCtx = await browser.newContext({
      viewport: { width: 384, height: 744 },
      hasTouch: true,
      isMobile: true
    });
    const touchPage = await touchCtx.newPage();
    await touchPage.addInitScript(() => {
      Object.defineProperty(navigator, "share", { configurable: true, value: async () => {} });
      Object.defineProperty(navigator, "canShare", {
        configurable: true,
        value: (data?: { files?: unknown[] }) =>
          Boolean(data && Array.isArray(data.files) && data.files.length > 0)
      });
    });
    await touchPage.goto("/");
    await unlockProfileWith737(touchPage);
    await touchPage.click("#rail-btn-library");
    await touchPage.click("#btn-lib-add-doc");
    await touchPage.fill("#inp-doc-title", "TOUCH PDF SHARE & PINCH");
    const tFcP = touchPage.waitForEvent("filechooser");
    await touchPage.click("#btn-doc-add-file");
    const tFc = await tFcP;
    await tFc.setFiles({ name: "touch-hyd.pdf", mimeType: "application/pdf", buffer: pdfBuf });
    await touchPage.locator(".modal-footer button", { hasText: "SAVE ON DEVICE" }).click();
    await touchPage
      .locator("#page-library .doc-item-main", { hasText: "TOUCH PDF SHARE & PINCH" })
      .click();
    await expect(touchPage.locator("#btn-pdf-page-pill")).toHaveText("PG 1 / 3");
    await expect(touchPage.locator(".pdf-page-canvas").first()).toBeVisible();

    await expect(
      touchPage.locator('.doc-viewer-zoom-row button[aria-label="SHARE DOCUMENT"]')
    ).toBeVisible();
    await expect(
      touchPage.locator('.doc-viewer-zoom-row button[aria-label="ZOOM IN"]')
    ).toBeHidden();
    const touchRowCheck = await touchPage.evaluate(() => {
      const tb = document.querySelector<HTMLElement>(".doc-viewer-toolbar")!;
      const btns = Array.from(tb.querySelectorAll<HTMLButtonElement>("button")).filter(
        (b) => b.getBoundingClientRect().width > 0 && b.getBoundingClientRect().height > 0
      );
      const y0 = btns[0]!.getBoundingClientRect().top;
      return {
        count: btns.length,
        maxDeltaY: Math.max(...btns.map((b) => Math.abs(b.getBoundingClientRect().top - y0)))
      };
    });
    expect(touchRowCheck.count).toBe(6);
    expect(touchRowCheck.maxDeltaY).toBeLessThanOrEqual(6);

    await touchPage.evaluate(() => {
      const wrap = document.querySelector<HTMLElement>(".pdf-canvas-scroll")!;
      const mkTouch = (x: number, y: number, id: number): Touch =>
        new Touch({ identifier: id, target: wrap, clientX: x, clientY: y });
      wrap.dispatchEvent(
        new TouchEvent("touchstart", {
          touches: [mkTouch(100, 200, 1), mkTouch(200, 200, 2)],
          bubbles: true
        })
      );
      wrap.dispatchEvent(
        new TouchEvent("touchmove", {
          touches: [mkTouch(60, 200, 1), mkTouch(240, 200, 2)],
          bubbles: true,
          cancelable: true
        })
      );
      wrap.dispatchEvent(new TouchEvent("touchend", { touches: [], bubbles: true }));
    });
    const pinchPill = touchPage.locator("#btn-pdf-pinch-reset");
    await expect(pinchPill).toHaveText("100%");
    await pinchPill.click();
    await expect(pinchPill).toHaveCount(0);
    await touchCtx.close();
  });
});
