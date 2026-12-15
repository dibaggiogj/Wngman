import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "portrait-360", width: 360, height: 800 },
  { name: "portrait-390", width: 390, height: 844 },
  { name: "landscape-844", width: 844, height: 390 },
  { name: "ipad-834", width: 834, height: 1194 }
] as const;

async function installMockCamera(page: Page): Promise<void> {
  await page.evaluate(() => {
    const makeStream = (label: string): MediaStream => {
      const c = document.createElement("canvas");
      c.width = 480;
      c.height = 320;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#1e293b";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#38bdf8";
      ctx.font = "bold 26px sans-serif";
      ctx.fillText(label, 24, 160);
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
          return makeStream(`RAMP_SHOT_${seq}`);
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

async function expectZeroDocOverflow(page: Page, ctx: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${ctx}: horizontal overflow`).toBe(false);
}

test.describe("DownLock HUD Build Queue #13 — Photo Markup, Night Flight-Deck Red Theme, CERTIFICATIONS Wallet, Export Stamp & Rail UTC Date", () => {
  test("Q13.2, Q13.3 & Q13.5: RED night theme + pre-paint Airplane Mode boot, expandable CERTIFICATIONS wallet, and Left Rail MM/DD UTC date across 360x800, 390x844, 844x390 & 834x1194", async ({
    page,
    context
  }) => {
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

    await page.route("**/api/crew/unlock", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          crewToken: "dl_eyJyb2xlIjoiY3JldyIsImciOiJLUjlYMlA0TSIsInYiOjJ9.sig",
          inviteToken: "dl_eyJyb2xlIjoiY3JldyIsInR5cCI6ImNyZXdfaW52aXRlIiwiZyI6IktSOVgyUDRNIiwidjI6Mn0.sig",
          groupId: "KR9X2P4M",
          isGrace: false,
          graceExpiresAt: null
        })
      });
    });
    await page.route("**/api/**", async (route) => {
      if (route.request().url().includes("/api/crew/unlock")) {
        await route.fallback();
        return;
      }
      if (route.request().url().includes("/api/room/ws-ticket")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            ticket: "KR9X2P4M.0123456789abcdef0123456789abcdef"
          })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, statuses: {}, stationLobbies: [], alerts: [], hourly: [] })
      });
    });

    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await installMockCamera(page);
    await unlockBaseProfile(page);

    // Q13.5: Verify RAIL CLOCK MM/DD UTC date sits directly above amber HH:MMZ UTC time and local station time
    const dateEl = page.locator("#rail-clock-date");
    const utcEl = page.locator("#rail-clock-utc");
    const localEl = page.locator("#rail-clock-local");
    await expect(dateEl).toHaveText(/^\d{2}\/\d{2}$/);
    await expect(utcEl).toHaveText(/^\d{2}:\d{2}Z$/);
    await expect(localEl).toHaveText(/^\d{2}:\d{2}$/);
    const expectedUtcMmDd = await page.evaluate(() => {
      const now = new Date();
      const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(now.getUTCDate()).padStart(2, "0");
      return `${mm}/${dd}`;
    });
    await expect(dateEl).toHaveText(expectedUtcMmDd);
    const dBox = await dateEl.boundingBox();
    const uBox = await utcEl.boundingBox();
    const lBox = await localEl.boundingBox();
    expect(dBox!.y + dBox!.height).toBeLessThanOrEqual(uBox!.y + 3);
    expect(uBox!.y + uBox!.height).toBeLessThanOrEqual(lBox!.y + 3);

    // Q13.2 / Q37.2: Single-row 3-option DARK | LIGHT | STEALTH theme switcher (>= 44x44 px targets)
    const darkBtn = page.locator("#btn-theme-dark");
    const lightBtn = page.locator("#btn-theme-light");
    const stealthBtn = page.locator("#btn-theme-stealth");
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouch44(darkBtn);
      await expectTouch44(lightBtn);
      await expectTouch44(stealthBtn);
      const bDark = await darkBtn.boundingBox();
      const bStealth = await stealthBtn.boundingBox();
      expect(Math.abs(bDark!.y - bStealth!.y)).toBeLessThanOrEqual(2);
      await expectZeroDocOverflow(page, `THEME_SWITCHER@${vp.name}`);
    }

    // Verify LIGHT mode Samsung auto-dark locks remain intact
    await lightBtn.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const lightLock = await page.evaluate(() => {
      const st = getComputedStyle(document.documentElement);
      return {
        colorScheme: st.colorScheme,
        forcedColorAdjust: st.getPropertyValue("forced-color-adjust").trim()
      };
    });
    expect(lightLock.colorScheme).toContain("light");
    expect(lightLock.forcedColorAdjust).toBe("none");

    // Switch to STEALTH OLED theme -> verify #000000 OLED black, compact DownLock wordmark, darkened neutral basemap, & unfiltered NEXRAD radar
    await stealthBtn.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "stealth");
    await expect(page.locator("body")).toHaveAttribute("data-theme", "stealth");
    const stealthBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(stealthBg).toBe("rgb(0, 0, 0)");
    await expect(page.locator("#app-brand-wordmark")).toBeVisible();
    await expect(page.locator("#app-brand-wordmark")).toHaveText("DOWNLOCK");
    await expect(page.locator(".brand-logo-img")).toHaveCount(0);

    await page.click("#rail-btn-weather");
    const radarFilterInfo = await page.evaluate(() => {
      const mapEl = document.getElementById("radar-map")!;
      const basePane = document.querySelector(".base-map-tiles");
      const nexradPane = document.querySelector(".nexrad-map-tiles");
      return {
        mapBg: getComputedStyle(mapEl).backgroundColor,
        baseFilter: basePane ? getComputedStyle(basePane).filter : "",
        nexradFilter: nexradPane ? getComputedStyle(nexradPane).filter : ""
      };
    });
    expect(radarFilterInfo.mapBg).toBe("rgb(0, 0, 0)");
    expect(radarFilterInfo.baseFilter).toContain("invert");
    expect(radarFilterInfo.nexradFilter).toBe("none");

    // Q13.3: Expandable CERTIFICATIONS wallet on PROFILE (zero Left Rail expiry dot!)
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.click("#rail-btn-profile");
    await expect(
      page.locator("#page-profile h2", { hasText: "CERTIFICATIONS" })
    ).toBeVisible();
    await expect(page.locator(".cert-wallet-count")).toHaveText("1 / 8 CARDS");
    await expect(page.locator("#btn-cert-additional-toggle")).toBeHidden();

    // Set expiring date on default RUN / TAXI card -> Wide text vs Portrait flag, zero Left Rail warning dot
    const expSoon = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10);
    await page.evaluate((iso) => {
      const inp = document.querySelector<HTMLInputElement>(".run-taxi-input-row input")!;
      inp.type = "date";
      inp.value = iso;
      inp.dispatchEvent(new Event("change", { bubbles: true }));
    }, expSoon);
    await expect(page.locator("#run-taxi-inline-status .run-taxi-status-text")).toBeVisible();
    await expect(page.locator("#rail-btn-profile .rail-unread-dot, #rail-btn-profile .rail-loto-dot")).toHaveCount(0);

    // Add non-expiring A&P LICENSE card (blank expiration date)
    const addCardBtn = page.locator("#btn-cert-add-card");
    await expectTouch44(addCardBtn);
    await addCardBtn.click();
    await page.fill("#inp-cert-card-label", "A&P LICENSE");
    await expect(page.locator("#inp-cert-card-label")).toHaveValue("A&P LICENSE");
    await page.click("#btn-cert-modal-save");

    // Extra cards stay collapsed by default behind ADDITIONAL CARDS (1) ▾
    await expect(page.locator(".cert-wallet-count")).toHaveText("2 / 8 CARDS");
    const addlToggle = page.locator("#btn-cert-additional-toggle");
    await expectTouch44(addlToggle);
    await expect(addlToggle).toContainText("ADDITIONAL CARDS (1)");
    await expect(page.locator("#cert-additional-list")).toBeHidden();

    // Expand ADDITIONAL CARDS (1) -> verify blank date omits expiry badge/flag completely
    await addlToggle.click();
    await expect(page.locator("#cert-additional-list")).toBeVisible();
    const apCard = page
      .locator("#cert-additional-list .cert-wallet-subcard")
      .filter({ hasText: "A&P LICENSE" });
    await expect(apCard).toBeVisible();
    await expect(apCard.locator(".run-taxi-inline-status")).toBeHidden();
    await expect(apCard.locator(".cert-subcard-exp")).toHaveCount(0);

    // Scan FRONT & BACK 1.586:1 photos for A&P LICENSE -> hides camera icon; side-by-side 1-row at 360x800
    const apCamBtn = apCard.locator(".btn-notepad-cam");
    await expectTouch44(apCamBtn);
    await apCamBtn.click();
    await page.click(".cam-shutter-btn");
    await expect(apCard.locator(".wallet-thumb-card")).toHaveCount(1);
    await apCard.locator(".btn-notepad-cam").click();
    await page.click(".cam-shutter-btn");
    await expect(apCard.locator(".wallet-thumb-card")).toHaveCount(2);
    await expect(apCard.locator(".btn-notepad-cam")).toHaveCount(0);

    await page.setViewportSize({ width: 360, height: 800 });
    const fBox = await apCard.locator(".wallet-thumb-btn").nth(0).boundingBox();
    const bBox = await apCard.locator(".wallet-thumb-btn").nth(1).boundingBox();
    expect(Math.abs(fBox!.y - bBox!.y)).toBeLessThanOrEqual(2);
    await expectZeroDocOverflow(page, "CERTIFICATIONS@360x800");

    // Open wallet badge in PHOTO VIEWER -> verify MARKUP & STAMP are omitted on badge cards; delete BACK restores camera icon
    await apCard.locator(".wallet-thumb-btn").nth(1).click();
    await expect(page.locator(".photo-viewer-stage")).toBeVisible();
    await expect(page.locator("#btn-photo-viewer-markup")).toHaveCount(0);
    await expect(page.locator("#btn-photo-viewer-stamp")).toHaveCount(0);
    await page.locator(".photo-viewer-actions button", { hasText: "DELETE" }).click();
    await page.locator(".modal-box button", { hasText: "DELETE" }).last().click();
    await expect(apCard.locator(".wallet-thumb-card")).toHaveCount(1);
    await expect(apCard.locator(".btn-notepad-cam")).toBeVisible();

    // Unlock Crew SYNC & verify Left Rail compactness on 844x390 (default + SYNC) and with 6 active A/C tabs on 360x800 / 390x844 / 834x1194
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    await page.setViewportSize({ width: 844, height: 390 });
    const shortLandscapeRailFit = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".left-rail")!;
      const clock = document.getElementById("rail-clock")!;
      return {
        railOverflowsVertically: rail.scrollHeight > rail.clientHeight + 1,
        clockClipped: clock.scrollWidth > clock.clientWidth + 1
      };
    });
    expect(shortLandscapeRailFit.railOverflowsVertically).toBe(false);
    expect(shortLandscapeRailFit.clockClipped).toBe(false);

    await page.click("#rail-btn-home");
    for (const tail of ["N8711A", "N8712B", "N8713C", "N8714D", "N8715E", "N8716F"]) {
      await page.fill("#home-tail-input", tail);
      await page.click("#btn-home-add-ac");
      await page.click("#rail-btn-home");
    }
    await expect(page.locator(".rail-ac-btn")).toHaveCount(6);

    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      const railMetrics = await page.evaluate(() => {
        const rail = document.querySelector<HTMLElement>(".left-rail")!;
        const clock = document.getElementById("rail-clock")!;
        return {
          railOverflowsVertically: rail.scrollHeight > rail.clientHeight + 1,
          clockClipped: clock.scrollWidth > clock.clientWidth + 1
        };
      });
      expect(railMetrics.railOverflowsVertically).toBe(false);
      expect(railMetrics.clockClipped).toBe(false);
      await expectZeroDocOverflow(page, `RAIL_6_AC@${vp.width}x${vp.height}`);
    }

    // Engage Airplane Mode -> reload -> verify STEALTH theme boots pre-paint from SW-precached /theme-init.js with zero white flash
    await waitForServiceWorkerController(page);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "stealth");
    const offlineBootBg = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor
    );
    expect(offlineBootBg).toBe("rgb(0, 0, 0)");

    // Delete custom A&P LICENSE card in Airplane Mode -> cleans up back to 1 / 8 CARDS
    await page.click("#rail-btn-profile");
    await page.click("#btn-cert-additional-toggle");
    await page
      .locator("#cert-additional-list .cert-wallet-subcard")
      .filter({ hasText: "A&P LICENSE" })
      .locator(".cert-del-btn")
      .click();
    await page.locator(".modal-box button", { hasText: "DELETE" }).click();
    await expect(page.locator(".cert-wallet-count")).toHaveText("1 / 8 CARDS");
    await expect(page.locator("#btn-cert-additional-toggle")).toBeHidden();

    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });

  test("Q13.1 & Q13.4: Airplane Mode lazy-loaded PHOTO VIEWER MARKUP canvas drawing/save & non-destructive Tail/Station/UTC STAMP export across 360x800, 390x844 & 834x1194", async ({
    browser
  }) => {
    const touchCtx = await browser.newContext({
      viewport: { width: 360, height: 800 },
      isMobile: true,
      hasTouch: true
    });
    const page = await touchCtx.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto("/");
    await installMockCamera(page);
    await unlockBaseProfile(page);

    // Wait for SW precache so lazy chunks (photo-viewer-modal, photo-markup, photo-stamp) load 100% offline
    await waitForServiceWorkerController(page);
    await touchCtx.setOffline(true);

    // 1. Capture HOME SHIFT BOARD photo -> verify STAMP shows "[ICAO] • YYYY-MM-DD HH:MMZ" (no tail) & persists ON
    await page.click("#rail-btn-home");
    await page.click("#tab-shift-board-photo");
    await page.click("#btn-shift-board-cam");
    await page.click(".cam-shutter-btn");
    await page.click("#btn-shift-board-preview");

    const markupBtn = page.locator("#btn-photo-viewer-markup");
    const stampBtn = page.locator("#btn-photo-viewer-stamp");
    const stampPreview = page.locator("#photo-viewer-stamp-preview");
    await expectTouch44(markupBtn);
    await expectTouch44(stampBtn);
    // Preserve Q9.3: zoom buttons stay hidden on touch phones/iPads
    await expect(page.locator(".photo-viewer-zoom-btn").first()).toBeHidden();
    await expect(stampPreview).toBeHidden();

    await stampBtn.click();
    await expect(stampBtn).toHaveAttribute("aria-pressed", "true");
    await expect(stampPreview).toBeVisible();
    await expect(stampPreview).toHaveText(
      /^KDAL • \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z$/
    );
    await expectZeroDocOverflow(page, "PHOTO_VIEWER_BOARD@360x800");
    await page.click(".modal-close-x");

    // 2. Open aircraft N8712L in Airplane Mode -> capture A/C NOTEPAD photo -> verify STAMP persisted ON with "[TAIL] • [ICAO] • YYYY-MM-DD HH:MMZ"
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N8712L"
    );
    await page.click("#page-overview .notepad-collapse-head .btn-notepad-cam");
    await page.click(".cam-shutter-btn");
    await page.click("#page-overview .photo-thumb-btn");

    await expect(stampBtn).toHaveAttribute("aria-pressed", "true");
    await expect(stampPreview).toBeVisible();
    await expect(stampPreview).toHaveText(
      /^N8712L • KDAL • \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z$/
    );

    // Record initial OPFS byte signature before MARKUP
    const beforeSize = await page.evaluate(async () => {
      const img = document.querySelector<HTMLImageElement>(".photo-viewer-img")!;
      const res = await fetch(img.src);
      return (await res.arrayBuffer()).byteLength;
    });

    // 3. Enter MARKUP mode -> verify >= 44x44 px overlay controls across 360x800, 390x844, and 834x1194
    await markupBtn.click();
    const canvas = page.locator(".photo-markup-canvas");
    await expect(canvas).toBeVisible();
    const touchAction = await canvas.evaluate((el) => getComputedStyle(el).touchAction);
    expect(touchAction).toBe("none");

    for (const vp of [
      { width: 360, height: 800 },
      { width: 390, height: 844 },
      { width: 834, height: 1194 }
    ]) {
      await page.setViewportSize(vp);
      for (const sel of [
        "#btn-markup-tool-arrow",
        "#btn-markup-tool-circle",
        "#btn-markup-tool-freehand",
        "#btn-markup-color",
        "#btn-markup-undo",
        "#btn-markup-cancel",
        "#btn-markup-save"
      ]) {
        await expectTouch44(page.locator(sel));
      }
      await expectZeroDocOverflow(page, `MARKUP@${vp.width}x${vp.height}`);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const cBox = await canvas.boundingBox();
    const drawStroke = async (x1: number, y1: number, x2: number, y2: number): Promise<void> => {
      await page.mouse.move(x1, y1);
      await page.mouse.down();
      await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2);
      await page.mouse.move(x2, y2);
      await page.mouse.up();
    };

    // Draw stroke -> UNDO disables SAVE -> CANCEL discards without mutating OPFS
    await drawStroke(
      cBox!.x + 30,
      cBox!.y + 30,
      cBox!.x + cBox!.width - 30,
      cBox!.y + cBox!.height - 30
    );
    await expect(page.locator("#btn-markup-undo")).toBeEnabled();
    await page.click("#btn-markup-undo");
    await expect(page.locator("#btn-markup-undo")).toBeDisabled();
    await page.click("#btn-markup-cancel");
    await expect(page.locator(".photo-markup-canvas")).toHaveCount(0);

    // Re-open MARKUP -> draw Red ARROW + Amber CIRCLE -> SAVE flattened image back to OPFS
    await markupBtn.click();
    const cBox2 = await canvas.boundingBox();
    await drawStroke(
      cBox2!.x + 25,
      cBox2!.y + 25,
      cBox2!.x + cBox2!.width - 25,
      cBox2!.y + cBox2!.height - 25
    );
    await page.click("#btn-markup-color");
    await page.click("#btn-markup-tool-circle");
    await drawStroke(
      cBox2!.x + 40,
      cBox2!.y + 40,
      cBox2!.x + 140,
      cBox2!.y + 120
    );
    await page.click("#btn-markup-save");
    await expect(page.locator(".photo-markup-canvas")).toHaveCount(0);

    const afterMarkupSize = await page.evaluate(async () => {
      const img = document.querySelector<HTMLImageElement>(".photo-viewer-img")!;
      const res = await fetch(img.src);
      return (await res.arrayBuffer()).byteLength;
    });
    expect(afterMarkupSize).not.toBe(beforeSize);

    // 4. Trigger SAVE export with STAMP ON -> verify non-destructive download leaves stored OPFS photo un-mutated
    const downloadPromise = page.waitForEvent("download");
    await page.click(".photo-viewer-actions button[aria-label='SAVE PHOTO']");
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain("aircraft-1");

    const afterStampExportSize = await page.evaluate(async () => {
      const img = document.querySelector<HTMLImageElement>(".photo-viewer-img")!;
      const res = await fetch(img.src);
      return (await res.arrayBuffer()).byteLength;
    });
    expect(afterStampExportSize).toBe(afterMarkupSize);

    // Reload in Airplane Mode -> flattened markup & STAMP preference both persist across offline reload!
    await page.click(".modal-close-x");
    await page.reload();
    await installMockCamera(page);
    await page.locator(".rail-ac-btn", { hasText: "N8712L" }).click();
    await page.click("#page-overview .photo-thumb-btn");
    await expect(page.locator("#btn-photo-viewer-stamp")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const reloadedSize = await page.evaluate(async () => {
      const img = document.querySelector<HTMLImageElement>(".photo-viewer-img")!;
      const res = await fetch(img.src);
      return (await res.arrayBuffer()).byteLength;
    });
    expect(reloadedSize).toBe(afterMarkupSize);

    expect(pageErrors).toEqual([]);
    await touchCtx.close();
  });
});
