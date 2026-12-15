import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

async function installMockCamera(page: Page): Promise<void> {
  await page.evaluate(() => {
    const makeStream = (label: string): MediaStream => {
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 202;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#f59e0b";
      ctx.font = "bold 22px sans-serif";
      ctx.fillText(label, 18, 108);
      const stream = c.captureStream(15);
      for (const tr of stream.getVideoTracks()) {
        (
          tr as MediaStreamTrack & {
            getCapabilities?: () => Record<string, unknown>;
          }
        ).getCapabilities = () => ({ torch: true });
        tr.applyConstraints = async () => {};
      }
      return stream;
    };
    let seq = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          seq += 1;
          return makeStream(`MOCK_${seq}`);
        }
      }
    });
  });
}

async function unlockBaseProfile(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "smith");
  await page.fill("#prof-first-initial", "j");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

async function expectTouch44(loc: Locator): Promise<void> {
  await expect(loc).toBeVisible();
  const box = await loc.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(43.5);
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
}

/**
 * Scans visible headings, card titles, modal titles, and primary buttons using
 * DOM Range.getClientRects() to assert zero dangling connectors/delimiters on
 * non-final visual lines, single-row integrity on [data-single-row] containers,
 * and zero horizontal viewport overflow.
 */
async function assertCleanPortraitGeometry(
  page: Page,
  contextName: string
): Promise<void> {
  const report = await page.evaluate(() => {
    const danglingViolations: string[] = [];
    const singleRowViolations: string[] = [];
    const overflowDoc =
      document.documentElement.scrollWidth > window.innerWidth + 1;

    const isVisible = (el: Element): boolean => {
      const h = el as HTMLElement;
      if (h.offsetParent === null && getComputedStyle(h).position !== "fixed") {
        return false;
      }
      const st = getComputedStyle(h);
      if (st.display === "none" || st.visibility === "hidden") return false;
      const r = h.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const headingTargets = document.querySelectorAll(
      ".page:not(.hidden) h1, .page:not(.hidden) h2, .page:not(.hidden) h3, " +
        ".page:not(.hidden) .doc-bucket-head, .page:not(.hidden) .cowl-section-label, " +
        ".page:not(.hidden) .oem-acc-head > span:first-child, " +
        ".page:not(.hidden) .doc-folder-toggle > span:first-child, " +
        ".page:not(.hidden) .ac-action-btn, .page:not(.hidden) .btn-closeout, " +
        ".modal-overlay .modal-title"
    );

    const badEndRe = /(?:[,&/:—(-]|#[1-4]|\bENG)$/;

    for (const el of Array.from(headingTargets)) {
      if (!isVisible(el)) continue;

      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const charBoxes: { ch: string; top: number; bottom: number }[] = [];
      let node = walker.nextNode();
      while (node) {
        const parentEl = node.parentElement;
        if (parentEl && isVisible(parentEl)) {
          const txt = node.nodeValue ?? "";
          const range = document.createRange();
          for (let i = 0; i < txt.length; i++) {
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const rect = range.getBoundingClientRect();
            if (rect.width > 0 || rect.height > 0) {
              charBoxes.push({
                ch: txt[i]!,
                top: rect.top,
                bottom: rect.bottom
              });
            }
          }
        }
        node = walker.nextNode();
      }

      if (charBoxes.length === 0) continue;
      const lines: { midY: number; text: string }[] = [];
      for (const cb of charBoxes) {
        const midY = (cb.top + cb.bottom) / 2;
        const lastLine = lines[lines.length - 1];
        if (!lastLine || Math.abs(midY - lastLine.midY) > 6) {
          lines.push({ midY, text: cb.ch });
        } else {
          lastLine.text += cb.ch;
        }
      }

      for (let i = 0; i < lines.length - 1; i++) {
        const lineText = lines[i]!.text.trim().toUpperCase();
        if (!lineText) continue;
        if (badEndRe.test(lineText)) {
          danglingViolations.push(
            `"${(el.textContent ?? "").trim()}" -> line ${i + 1}/${lines.length} ended with "${lineText}"`
          );
        }
      }
    }

    for (const row of Array.from(
      document.querySelectorAll("[data-single-row='true']")
    )) {
      if (!isVisible(row)) continue;
      const children = Array.from(row.children)
        .flatMap((c) =>
          getComputedStyle(c).display === "contents"
            ? Array.from(c.children)
            : [c]
        )
        .filter(isVisible);
      if (children.length <= 1) continue;
      const firstMid = (() => {
        const r = children[0]!.getBoundingClientRect();
        return (r.top + r.bottom) / 2;
      })();
      for (const child of children.slice(1)) {
        const r = child.getBoundingClientRect();
        const mid = (r.top + r.bottom) / 2;
        if (Math.abs(mid - firstMid) > 12) {
          singleRowViolations.push(
            `${(row as HTMLElement).className}: child "${(child.textContent ?? "").trim() || child.tagName}" wrapped (ΔY=${Math.round(Math.abs(mid - firstMid))}px)`
          );
        }
      }
    }

    return { overflowDoc, danglingViolations, singleRowViolations };
  });

  expect(report.overflowDoc, `${contextName}: horizontal overflow`).toBe(false);
  expect(
    report.danglingViolations,
    `${contextName}: dangling line endings`
  ).toEqual([]);
  expect(
    report.singleRowViolations,
    `${contextName}: wrapped single-row strips`
  ).toEqual([]);
}

test.describe("DownLock HUD Build Queue #9 — Field QA Hotfixes & Two-Display Mobile-Portrait Guardrails", () => {
  test("Q9.1: closing out an aircraft and immediately re-adding that same tail keeps the tab open (Crew-synced online & offline)", async ({
    page,
    context
  }) => {
    let serverRecord: Record<string, unknown> | null = null;

    await page.route("**/api/crew/unlock", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          crewToken: "MOCK_CREW_TOKEN_Q91",
          groupId: "GRP_Q91"
        })
      });
    });

    await page.route("**/api/room/status**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ statuses: {}, stationLobbies: [] })
      });
    });

    await page.route("**/api/room/ws-ticket", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          ticket: "GRP_Q91.0123456789abcdef0123456789abcdef"
        })
      });
    });

    await page.route("**/api/aircraft/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/join")) {
        const body = JSON.parse(route.request().postData() || "{}") as {
          aircraft?: Record<string, unknown>;
        };
        if (
          !serverRecord ||
          serverRecord.closed === true ||
          (body.aircraft?.turnId && serverRecord.turnId !== body.aircraft.turnId)
        ) {
          serverRecord = { ...(body.aircraft ?? {}), closed: false };
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ aircraft: serverRecord, crewCount: 1 })
        });
        return;
      }

      if (url.pathname.endsWith("/close")) {
        const body = JSON.parse(route.request().postData() || "{}") as {
          tail?: string;
          turnId?: string;
        };
        serverRecord = {
          ...(serverRecord ?? {}),
          tail: body.tail ?? "N8712L",
          turnId: body.turnId ?? serverRecord?.turnId,
          closed: true
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true })
        });
        return;
      }

      if (url.pathname.endsWith("/update")) {
        const body = JSON.parse(route.request().postData() || "{}") as {
          patch?: Record<string, unknown>;
        };
        serverRecord = {
          ...(serverRecord ?? {}),
          ...(body.patch ?? {}),
          closed: false
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ aircraft: serverRecord, crewCount: 1 })
        });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          aircraft: serverRecord,
          closed: Boolean(serverRecord?.closed),
          crewCount: 1
        })
      });
    });

    await page.goto("/");
    await unlockBaseProfile(page);

    // Unlock Crew Comms so live /api/aircraft/* sync is active
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-9100-TEST");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    // Add N8712L -> Close Out -> Immediately Re-Add N8712L online
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N8712L"
    );

    await page.click("#page-overview .btn-closeout");
    await page.locator(".modal-box button", { hasText: "CLOSE OUT" }).click();
    await expect(page.locator(".rail-ac-btn")).toHaveCount(0);

    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N8712L"
    );
    await page.waitForTimeout(450);
    await expect(
      page.locator(".rail-ac-btn.active", { hasText: "N8712L" })
    ).toBeVisible();

    // Verify 30-day LOCAL WORK HISTORY preserved prior closeout
    await page.click("#rail-btn-profile");
    await page.locator(".history-date-head").first().click();
    await expect(
      page.locator(".history-tail-chip", { hasText: "N8712L" })
    ).toBeVisible();

    // Repeat closeout -> immediate re-add while Full Offline
    await waitForServiceWorkerController(page);
    await context.setOffline(true);
    await page.locator(".rail-ac-btn", { hasText: "N8712L" }).click();
    await page.click("#page-overview .btn-closeout");
    await page.locator(".modal-box button", { hasText: "CLOSE OUT" }).click();
    await expect(page.locator(".rail-ac-btn")).toHaveCount(0);

    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await page.waitForTimeout(350);
    await expect(
      page.locator(".rail-ac-btn.active", { hasText: "N8712L" })
    ).toBeVisible();
  });

  test("Q9.2, Q9.3 & Q9.4: SVG optical centering, PAD scroll guard, UI scale lock, atomic closeout modal, and line-box audit at 390x844, 360x800, 844x390 & 834x1194", async ({
    page
  }) => {
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await installMockCamera(page);
    await unlockBaseProfile(page);

    // Enable Southwest carrier filter for Q9.3(1) SHOW ALL CARRIERS placement check
    await page.click("#btn-carrier-filter-dropdown");
    await page
      .getByRole("button", { name: "SOUTHWEST AIRLINES (WN)", exact: true })
      .click();

    // Capture RUN / TAXI FRONT & BACK wallet thumbnails for Q9.3(2)
    const rtCamBtn = page.locator("#page-profile .run-taxi-input-row .btn-notepad-cam");
    await rtCamBtn.click();
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#page-profile .wallet-thumb-card")).toHaveCount(1);
    await rtCamBtn.click();
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#page-profile .wallet-thumb-card")).toHaveCount(2);

    // Set UI SCALE to 115% on Wide Display (834x1194) -> 15.525px root font-size
    const uiScaleSlider = page.locator("#prof-ui-scale");
    await expect(uiScaleSlider).toBeVisible();
    await uiScaleSlider.fill("115");
    await uiScaleSlider.dispatchEvent("input");
    const wideFontPx = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).fontSize)
    );
    expect(wideFontPx).toBeCloseTo(15.525, 2);

    // Switch to 360x800 & 390x844 Mobile Portrait -> UI SCALE hidden & root locked to 13.5px
    for (const vp of [
      { width: 390, height: 844 },
      { width: 360, height: 800 }
    ]) {
      await page.setViewportSize(vp);
      await expect(page.locator(".ui-scale-box")).toBeHidden();
      const portraitFontPx = await page.evaluate(() =>
        parseFloat(getComputedStyle(document.documentElement).fontSize)
      );
      expect(portraitFontPx).toBe(13.5);

      // Q9.3(2): FRONT & BACK wallet-card thumbnails side-by-side on 1 row
      const frontBox = await page
        .locator("#page-profile .wallet-thumb-btn")
        .nth(0)
        .boundingBox();
      const backBox = await page
        .locator("#page-profile .wallet-thumb-btn")
        .nth(1)
        .boundingBox();
      expect(Math.abs(frontBox!.y - backBox!.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(frontBox!.width - backBox!.width)).toBeLessThanOrEqual(2);
      expect(frontBox!.height).toBeGreaterThanOrEqual(44);

      await assertCleanPortraitGeometry(page, `PROFILE@${vp.width}x${vp.height}`);
    }

    // Switch to Mobile Landscape (844x390) -> restores saved 115% UI SCALE & reveals control
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.locator(".ui-scale-box")).toBeVisible();
    const landscapeFontPx = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).fontSize)
    );
    expect(landscapeFontPx).toBeCloseTo(15.525, 2);

    // Return to 360x800 (strictest mobile-portrait width) for full HOME/A/C/LIBRARY/MODALS audit
    await page.setViewportSize({ width: 360, height: 800 });
    await page.click("#rail-btn-home");

    // Q24B.3: Collapsible NOTEPAD + unified [CAM] [INPUT] [MIC] [+] across Compact & Wide
    await expect(page.locator("#page-home .notepad-collapse-title")).toContainText("NOTEPAD");
    await expect(page.locator("#page-home .notepad-clear-btn")).toBeHidden();
    await expect(page.locator("#page-home .notepad-voice-inline-btn")).toHaveCount(0);
    const homeCamBtn = page.locator("#page-home .notepad-card .btn-notepad-cam");
    const homeMicBtn = page.locator("#page-home .btn-notepad-mic");
    const homeAddNoteBtn = page.locator("#page-home .notepad-add-btn");
    await expectTouch44(homeCamBtn);
    await expectTouch44(homeMicBtn);
    await expectTouch44(homeAddNoteBtn);
    const micBox = await homeMicBtn.boundingBox();
    const addNoteBox = await homeAddNoteBtn.boundingBox();
    expect(micBox!.x + micBox!.width).toBeLessThanOrEqual(addNoteBox!.x + 1);
    expect(Math.abs(micBox!.y - addNoteBox!.y)).toBeLessThanOrEqual(2);

    // Q9.3(5): Capture BOARD 1 & BOARD 2 -> STORED ON THIS DEVICE hidden in portrait, 1-row pills + red X
    await page.click("#tab-shift-board-photo");
    await page.click("#btn-shift-board-cam");
    await page.click(".cam-shutter-btn");
    await expect(page.locator(".shift-board-page-pill")).toHaveCount(1);
    await page.click("#btn-shift-board-cam");
    await page.click(".cam-shutter-btn");
    await expect(page.locator(".shift-board-page-pill")).toHaveCount(2);
    await expect(page.locator(".shift-board-local-badge")).toBeHidden();
    await expectTouch44(page.locator("#btn-shift-board-del-photo"));

    // Q9.3(1) & Q9.3(7): Zero inline X on #home-tail-input; SHOW ALL CARRIERS below match cards in portrait
    await expect(page.locator("#page-home .nose-launcher-row .input-clear-x")).toHaveCount(0);
    await page.fill("#home-tail-input", "963");
    const matchList = page.locator("#page-home .tail-match-list");
    const showAllBtn = page.locator("#btn-home-show-all-carriers");
    await expect(matchList).toBeVisible();
    await expectTouch44(showAllBtn);
    const listBoxP = await matchList.boundingBox();
    const showAllBoxP = await showAllBtn.boundingBox();
    expect(showAllBoxP!.y).toBeGreaterThanOrEqual(
      listBoxP!.y + listBoxP!.height - 2
    );
    await assertCleanPortraitGeometry(page, "HOME@360x800");

    // Verify Wide Display (834x1194) renders unified square [MIC] left of +, STORED ON THIS DEVICE & inline top SHOW ALL CARRIERS
    await page.setViewportSize({ width: 834, height: 1194 });
    await expect(page.locator("#page-home .notepad-collapse-title")).toContainText("NOTEPAD");
    await expectTouch44(page.locator("#page-home .btn-notepad-mic"));
    await expect(page.locator(".shift-board-local-badge")).toBeVisible();
    const listBoxW = await matchList.boundingBox();
    const showAllBoxW = await showAllBtn.boundingBox();
    expect(showAllBoxW!.y).toBeLessThan(listBoxW!.y);

    // Open N963WN and audit AIRCRAFT OVERVIEW, sub-pages, Q9.2 SVG centering & Q9.4 atomic closeout warning
    await page.setViewportSize({ width: 360, height: 800 });
    await page.locator(".tail-match-btn", { hasText: "N963WN" }).click();
    await expect(page.locator("#page-overview .notepad-collapse-title")).toContainText("NOTEPAD");
    await expect(page.locator("#page-overview .notepad-clear-btn")).toBeHidden();
    await expectTouch44(page.locator("#page-overview .btn-notepad-mic"));
    await assertCleanPortraitGeometry(page, "OVERVIEW@360x800");

    // Q9.2: Check bold inline SVG arrow optical centering across all 4 A/C sub-pages
    for (const sub of [
      { openLabel: "COWLS", pageSel: "#page-cowls" },
      { openLabel: "LOTO", pageSel: "#page-loto" },
      { openLabel: "TASKS", pageSel: "#page-routines" },
      { openLabel: "QUICK REF", pageSel: "#page-quickref" }
    ]) {
      await page
        .locator("#page-overview .ac-action-btn", { hasText: sub.openLabel })
        .first()
        .click();
      const backBtn = page.locator(`${sub.pageSel} .btn-back-ov`);
      await expectTouch44(backBtn);
      const svgBox = await backBtn.locator("svg.back-arrow-svg").boundingBox();
      const tailBox = await backBtn.locator(".btn-back-tail").boundingBox();
      expect(svgBox).not.toBeNull();
      expect(tailBox).not.toBeNull();
      const svgMidY = svgBox!.y + svgBox!.height / 2;
      const tailMidY = tailBox!.y + tailBox!.height / 2;
      expect(Math.abs(svgMidY - tailMidY)).toBeLessThanOrEqual(2.5);
      await assertCleanPortraitGeometry(page, `${sub.pageSel}@360x800`);
      await backBtn.click();
    }

    // Add FWD E/E & MAIN E/E custom doors via LOTO CONFIG (auditing modal at 360x800), then open & latch 4 cowl/door cards
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "COWLS" })
      .click();
    await page.locator("#page-cowls button", { hasText: "CONFIG" }).click();
    await assertCleanPortraitGeometry(page, "LOTO_CONFIG@360x800");
    await page
      .locator(".modal-box .fleet-toggle-chip", { hasText: "ALL FLEETS" })
      .click();
    await page.fill("#inp-loto-door-label", "FWD E/E");
    await page
      .locator(".modal-box button", { hasText: "+ ADD DOOR / PANEL" })
      .click();
    await expect(
      page.locator(".modal-box .doc-item-title", { hasText: "FWD E/E" })
    ).toBeVisible();
    await page.fill("#inp-loto-door-label", "MAIN E/E");
    await page
      .locator(".modal-box button", { hasText: "+ ADD DOOR / PANEL" })
      .click();
    await expect(
      page.locator(".modal-box .doc-item-title", { hasText: "MAIN E/E" })
    ).toBeVisible();
    await page.locator(".modal-box button", { hasText: "DONE" }).click();

    for (const cardMatcher of [
      page.locator("#page-cowls .cowl-card", { hasText: "FWD E/E" }),
      page.locator("#page-cowls .cowl-card", { hasText: "MAIN E/E" }),
      page
        .locator("#page-cowls .cowl-card", { hasText: "#2 ENG" })
        .filter({
          has: page.locator(".cowl-card-title", { hasText: /^FAN COWLS$/ })
        }),
      page
        .locator("#page-cowls .cowl-card", { hasText: "#1 ENG" })
        .filter({
          has: page.locator(".cowl-card-title", {
            hasText: /^FAN \/ CORE COWLS$/
          })
        })
    ]) {
      await cardMatcher.first().click();
      await expect(cardMatcher.first()).toHaveClass(/state-open/);
      await cardMatcher.first().click();
      await expect(cardMatcher.first()).toHaveClass(/state-latched/);
    }
    await page.locator("#page-cowls .btn-back-ov").click();
    await page.click("#page-overview .btn-closeout");

    const atomicItemRectCounts = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(".closeout-cowl-warning .atomic-modal-item")
      ).map((el) => ({
        text: el.textContent ?? "",
        lines: el.getClientRects().length
      }))
    );
    expect(atomicItemRectCounts.length).toBeGreaterThanOrEqual(4);
    for (const item of atomicItemRectCounts) {
      expect(item.lines, `atomic item "${item.text}" split across lines`).toBe(1);
    }
    await page.locator(".modal-box button", { hasText: "CANCEL" }).click();

    // Guardrail #3: LIBRARY -> TASKS toolbar, DOCUMENT VIEWER toolbar, QR SCANNER footer & FEEDBACK stars at 360x800
    await page.click("#rail-btn-library");
    await page.locator("#page-library .mode-tab-btn", { hasText: "TASKS" }).click();
    const newTaskBtn = page.locator("#btn-lib-new-task");
    const lotoCfgBtn = page.locator("#page-library .lib-tasks-cfg-btn");
    const taskSortBtn = page.locator("#btn-lib-task-sort");
    await expectTouch44(newTaskBtn);
    await expectTouch44(lotoCfgBtn);
    await expectTouch44(taskSortBtn);
    const b1 = await newTaskBtn.boundingBox();
    const b2 = await lotoCfgBtn.boundingBox();
    const b3 = await taskSortBtn.boundingBox();
    expect(Math.abs(b1!.y - b2!.y)).toBeLessThanOrEqual(4);
    expect(Math.abs(b1!.y - b3!.y)).toBeLessThanOrEqual(4);
    await assertCleanPortraitGeometry(page, "LIBRARY_TASKS@360x800");

    // Open QR SCANNER modal -> [TORCH] + SCAN FROM PHOTO + CLOSE on 1 row, >= 44x44 px
    await page.click("#btn-lib-scan-qr");
    const qrFooterBtns = page.locator(".qr-scanner-actions > button");
    await expect(qrFooterBtns).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      await expectTouch44(qrFooterBtns.nth(i));
    }
    await assertCleanPortraitGeometry(page, "QR_SCANNER@360x800");
    await qrFooterBtns.filter({ hasText: "CLOSE" }).click();

    // Snap an image document in LIBRARY -> open DOCUMENT VIEWER -> 6 buttons on 1 row, >= 44x44 px
    await page
      .locator("#page-library .mode-tab-btn", { hasText: "DOCUMENTS" })
      .click();
    await page.click("#btn-lib-add-doc");
    await page.fill("#inp-doc-title", "737 HYD SCHEMATIC");
    await page.click("#btn-doc-snap-photo");
    await page.click(".cam-shutter-btn");
    await page.locator(".modal-box button", { hasText: "SAVE ON DEVICE" }).click();
    await page.locator("#page-library .doc-item-main").first().click();
    const viewerBtns = page.locator(".doc-viewer-zoom-row > button");
    await expect(viewerBtns).toHaveCount(6);
    for (let i = 0; i < 6; i++) {
      await expectTouch44(viewerBtns.nth(i));
    }
    await assertCleanPortraitGeometry(page, "DOC_VIEWER@360x800");
    await page.click(".modal-close-x");

    // WEATHER & FEEDBACK 5-star rows at 360x800
    await page.click("#rail-btn-weather");
    await assertCleanPortraitGeometry(page, "WEATHER@360x800");

    await page.click("#rail-btn-profile");
    await page
      .locator("#page-profile button", { hasText: "FEEDBACK & SUPPORT" })
      .click();
    await expectTouch44(page.locator("#btn-fb-type-bug"));
    await expectTouch44(page.locator("#btn-feedback-send"));
    await expectTouch44(page.locator("#btn-feedback-copy-diagnostics"));
    await assertCleanPortraitGeometry(page, "FEEDBACK@360x800");
  });

  test("Q9.3(3) Guardrail #2: PHOTO VIEWER hides zoom buttons on touch phones/iPads while retaining them on Windows touchscreen laptops (pointer: fine)", async ({
    browser
  }) => {
    // 1. Mobile touch context (coarse pointer, no hover) -> zoom buttons hidden
    const touchCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    });
    const touchPage = await touchCtx.newPage();
    await touchPage.goto("/");
    await installMockCamera(touchPage);
    await unlockBaseProfile(touchPage);
    await touchPage.click("#rail-btn-home");
    await touchPage.click("#tab-shift-board-photo");
    await touchPage.click("#btn-shift-board-cam");
    await touchPage.click(".cam-shutter-btn");
    await touchPage.click("#btn-shift-board-preview");
    await expect(touchPage.locator(".photo-viewer-stage")).toBeVisible();
    await expect(touchPage.locator(".photo-viewer-zoom-btn").first()).toBeHidden();
    await expectTouch44(
      touchPage.locator(".photo-viewer-actions button[aria-label='SAVE PHOTO']")
    );
    await expectTouch44(
      touchPage.locator(".photo-viewer-actions button", { hasText: "DELETE" })
    );
    await touchCtx.close();

    // 2. Windows touchscreen laptop context (mouse/trackpad fine pointer + maxTouchPoints=10) -> zoom buttons retained
    const hybridCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      isMobile: false,
      hasTouch: false
    });
    await hybridCtx.addInitScript(() => {
      Object.defineProperty(navigator, "maxTouchPoints", {
        value: 10,
        configurable: true
      });
    });
    const hybridPage = await hybridCtx.newPage();
    await hybridPage.goto("/");
    await installMockCamera(hybridPage);
    await unlockBaseProfile(hybridPage);
    await hybridPage.click("#rail-btn-home");
    await hybridPage.click("#tab-shift-board-photo");
    await hybridPage.click("#btn-shift-board-cam");
    await hybridPage.click(".cam-shutter-btn");
    await hybridPage.click("#btn-shift-board-preview");
    await expect(hybridPage.locator(".photo-viewer-stage")).toBeVisible();
    await expect(
      hybridPage.locator(".photo-viewer-zoom-btn", { hasText: "100%" })
    ).toBeVisible();
    await hybridCtx.close();
  });
});
