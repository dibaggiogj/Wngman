import type { Locator, Page } from "@playwright/test";
import { encodeQrMatrix } from "../src/features/qr-sync/qr-encoder";
import {
  expect,
  installTypedWorkerApiMocks,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

interface WindowWithClipboardProbe extends Window {
  __lastCopiedText?: string;
}

async function installClipboardProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as WindowWithClipboardProbe;
    win.__lastCopiedText = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string): Promise<void> => {
          win.__lastCopiedText = String(text);
        },
        readText: async (): Promise<string> => win.__lastCopiedText ?? ""
      }
    });
  });
}

async function waitForCopiedTextContaining(page: Page, expectedSubstring: string): Promise<string> {
  await expect
    .poll(
      () =>
        page.evaluate(() => (window as unknown as WindowWithClipboardProbe).__lastCopiedText ?? ""),
      { timeout: 5_000 }
    )
    .toContain(expectedSubstring);
  return page.evaluate(
    () => (window as unknown as WindowWithClipboardProbe).__lastCopiedText ?? ""
  );
}

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, `${label} boundingBox`).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectZeroOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label} zero horizontal overflow`).toBe(false);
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
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

async function unlockProfile737(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "kowalski");
  await page.fill("#prof-first-initial", "m");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

test.describe("Queue #35 — Pruned 13-Tool Box, Zero-PII Diagnostics, Offline Feedback Queue, Chakra Petch Wordmark & Bug Triage Bridge", () => {
  test(
    "verifies 13-tool lineup, CALC | CUSTOM + DLCALC1:, OHM'S LAW, STOPWATCH, Chakra Petch wordmark, FEEDBACK & SUPPORT offline queue/flush, and /#admin COPY FOR BUG TRIAGE across DARK | LIGHT | STEALTH",
    { tag: "@smoke" },
    async ({ page, context }) => {
      const externalFontRequests: string[] = [];
      page.on("request", (req) => {
        const u = req.url();
        if (u.includes("fonts.googleapis.com") || u.includes("fonts.gstatic.com")) {
          externalFontRequests.push(u);
        }
      });

      await installClipboardProbe(page);
      await installTypedWorkerApiMocks(page);

      interface StoredMockFeedback {
        id: string;
        reportCode?: string;
        type?: "bug" | "suggestion";
        area?: string;
        flags?: { offline?: boolean; always?: boolean };
        category?: string;
        title?: string;
        description?: string;
        message?: string;
        diagnostics?: unknown;
        createdAt: number;
      }

      const storedFeedback: StoredMockFeedback[] = [
        {
          id: "fb_legacy_001",
          category: "FEATURE",
          title: "LEGACY NOTE",
          message: "Legacy stored feedback without reportCode or area",
          createdAt: Date.UTC(2026, 11, 14, 18, 0, 0)
        }
      ];
      let codeSeq = 0;
      let failNextFeedback503 = false;
      const sampleCodes = ["DL-R4M8", "DL-K7P9", "DL-W3X6", "DL-B8N5"];

      await page.route("**/api/feedback", async (route) => {
        if (route.request().method() !== "POST") {
          await route.fulfill({
            status: 405,
            contentType: "application/json",
            body: JSON.stringify({ error: "METHOD NOT ALLOWED" })
          });
          return;
        }
        if (failNextFeedback503) {
          failNextFeedback503 = false;
          await route.fulfill({
            status: 503,
            headers: { "cf-ray": "98abc123def-ORD", "x-request-id": "req_q35_503" },
            contentType: "application/json",
            body: JSON.stringify({ error: "UPSTREAM BUSY" })
          });
          return;
        }
        const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
        const reportCode = sampleCodes[codeSeq % sampleCodes.length]!;
        codeSeq += 1;
        const id = `fb_q35_${codeSeq}`;
        storedFeedback.unshift({
          id,
          reportCode,
          type: body.type === "suggestion" ? "suggestion" : "bug",
          ...(typeof body.area === "string" ? { area: body.area } : {}),
          ...(body.flags && typeof body.flags === "object"
            ? { flags: body.flags as { offline?: boolean; always?: boolean } }
            : {}),
          category: body.type === "suggestion" ? "FEATURE" : "BUG",
          description: String(body.description ?? ""),
          diagnostics: body.diagnostics,
          createdAt: Date.UTC(2026, 11, 15, 4, 30, codeSeq)
        });
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, id, reportCode })
        });
      });

      await page.route("**/api/admin/login", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            adminToken: "dl_admin_test_session",
            email: "owner@downlockhud.app"
          })
        });
      });

      await page.route("**/api/admin/summary", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            openFeedback: storedFeedback.length,
            unsubmittedCosts: 0
          })
        });
      });

      await page.route("**/api/admin/feedback**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (req.method() === "DELETE") {
          const delId = url.searchParams.get("id");
          const idx = storedFeedback.findIndex((x) => x.id === delId);
          if (idx !== -1) storedFeedback.splice(idx, 1);
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true })
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: storedFeedback,
            nextCursor: null,
            summary: {
              total: storedFeedback.length,
              openCount: storedFeedback.length
            }
          })
        });
      });

      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/");
      await unlockProfile737(page);
      await waitForServiceWorkerController(page);

      // 1. PROFILE has NO standalone COPY DIAGNOSTICS; DownLock wordmark uses self-hosted Chakra Petch & #sw-update-banner stays blue
      await expect(
        page.locator("#page-profile button", { hasText: "COPY DIAGNOSTICS" })
      ).toHaveCount(0);
      await expect(
        page.locator("#page-profile button", { hasText: "PRIVACY & HOW IT WORKS" })
      ).toBeVisible();

      const swBannerBlueOk = await page.evaluate(() => {
        const banner = document.getElementById("sw-update-banner")!;
        const cs = getComputedStyle(banner);
        const probe = document.createElement("span");
        probe.style.borderColor = "var(--blue)";
        document.body.appendChild(probe);
        const expectedBlue = getComputedStyle(probe).borderColor;
        probe.remove();
        return cs.borderTopColor === expectedBlue;
      });
      expect(swBannerBlueOk, "#sw-update-banner retains blue styling").toBe(true);

      // Retired downlock-wordmark.svg is absent from SW precache & static public dir
      const oldSvgInSw = await page.evaluate(async () => {
        const res = await fetch("/sw.js");
        const txt = await res.text();
        return {
          hasChakraFont: txt.includes("/fonts/chakra-petch-700.woff2"),
          hasOldSvg: txt.includes("downlock-wordmark.svg"),
          hasDesktopChunk: txt.includes("/assets/desktop-")
        };
      });
      expect(oldSvgInSw).toEqual({
        hasChakraFont: true,
        hasOldSvg: false,
        hasDesktopChunk: false
      });

      // Verify HOME & PROFILE Chakra Petch wordmark + b737-divider across DARK | LIGHT | STEALTH & 4 viewports
      await page.click("#rail-btn-home");
      await expect(page.locator("#page-home .ac-plane-divider-img")).toBeVisible();
      for (const theme of THEMES) {
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);
        for (const vp of [
          { name: "mobile-360x800", width: 360, height: 800 },
          { name: "ipad-834x1194", width: 834, height: 1194 }
        ] as const) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          const geo = await page.evaluate(() => {
            const wm = document.getElementById("app-brand-wordmark")!;
            const wn = document.getElementById("btn-whats-new")!.getBoundingClientRect();
            const q = document.getElementById("btn-brand-guide")!.getBoundingClientRect();
            const r = wm.getBoundingClientRect();
            const cs = getComputedStyle(wm);
            return {
              font: cs.fontFamily,
              fontSizePx: parseFloat(cs.fontSize),
              fitsLeftOfWhatsNew: r.right <= wn.left - 4 && wn.right < q.left
            };
          });
          expect(geo.font).toContain("DownLockWordmark");
          if (vp.width > 700) {
            expect(geo.fontSizePx).toBe(30);
          } else {
            expect(geo.fontSizePx).toBeLessThanOrEqual(24);
          }
          expect(geo.fitsLeftOfWhatsNew, `wordmark fits @ ${vp.name} (${theme})`).toBe(true);
          await expectZeroOverflow(page, `HOME @ ${vp.name} (${theme})`);
        }
      }
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "dark";
      });

      // Open an aircraft tab to confirm b737-divider.png & aircraft TIMERS remain intact
      await page.fill("#home-tail-input", "N8918Q");
      await page.click("#btn-home-add-ac");
      await expect(page.locator("#page-overview .ac-plane-divider-img")).toBeVisible();
      await expect(page.locator("#btn-ac-timers")).toBeVisible();

      // 2. Pruned 13-Tool TOOL BOX, CALC | CUSTOM + DLCALC1: QR, OHM'S LAW & STOPWATCH
      await page.click("#rail-btn-library");
      await page.click("#btn-lib-tab-toolbox");

      const toolTitles = await page
        .locator("#page-library .toolbox-tool-card .toolbox-tool-name")
        .allTextContents();
      expect(toolTitles).toEqual([
        "CALC",
        "TORQUE",
        "UNITS",
        "DRILL / FRAC",
        "TAP & CLEAR",
        "LEAK RATE",
        "MIX RATIO",
        "INTERPOLATOR",
        "AVG / SPREAD",
        "OHM'S LAW",
        "STOPWATCH",
        "RULER",
        "MAGNIFIER"
      ]);
      for (const retired of ["hardware", "sheet-metal", "density-alt", "custom-calc"]) {
        await expect(
          page.locator(`#page-library .toolbox-tool-card[data-tool-id="${retired}"]`)
        ).toHaveCount(0);
      }

      // CALC | CUSTOM lazy tab + saved formula + DLCALC1: QR
      await page.click('.toolbox-tool-card[data-tool-id="calc"]');
      const calcModal = page.locator('[data-modal-id="modal_tool_calc"]');
      await expect(calcModal).toBeVisible();
      await expect(calcModal.locator("#btn-calc-tab-frac")).toHaveCount(0);
      await expect(calcModal.locator("#btn-calc-tab-std")).toHaveClass(/active/);
      await page.click("#btn-calc-tab-custom");
      await expectTouch44(page.locator("#btn-cc-new"), "+ NEW formula");
      await expectTouch44(page.locator("#btn-cc-scan-qr"), "SCAN QR formula");

      await page.click("#btn-cc-new");
      await page.fill("#inp-cc-name", "fuel uplift");
      await page.fill("#inp-cc-expr", "GAL * 6.7");
      await page.click("#btn-cc-editor-save");
      await expect(calcModal.locator(".cc-tile", { hasText: "FUEL UPLIFT" })).toBeVisible();

      const qrJson = JSON.stringify({ v: 1, n: "STEP RATIO", x: "STEP / GAP" });
      const qrB64 = Buffer.from(qrJson, "utf8")
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      const qrPng = await buildQrPngBuffer(page, `DLCALC1:J:${qrB64}`);
      await page.click("#btn-cc-scan-qr");
      const fcPromise = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
      await (
        await fcPromise
      ).setFiles({
        name: "step-ratio.png",
        mimeType: "image/png",
        buffer: qrPng
      });
      await page.click("#btn-cc-import-save");
      await expect(calcModal.locator(".cc-tile", { hasText: "STEP RATIO" })).toBeVisible();
      await calcModal.locator(".modal-close-x").click();

      // OHM'S LAW (focused single-mode, zero PARALLEL R / WIRE DROP tabs)
      await page.click('.toolbox-tool-card[data-tool-id="electrical"]');
      const elecModal = page.locator('[data-modal-id="modal_tool_electrical"]');
      await expect(elecModal).toBeVisible();
      await expect(elecModal.locator(".q19-tab-btn")).toHaveCount(0);
      await elecModal.getByRole("button", { name: "CLEAR", exact: true }).click();
      await elecModal.getByRole("button", { name: "28V DC", exact: true }).click();
      await page.fill("#inp-elec-r", "56");
      await expect(elecModal.locator(".tool-output-label")).toContainText("FROM 28 V • 56 Ω");
      await expect(elecModal.locator(".tool-output-primary")).toContainText("I = 0.5 A • P = 14 W");
      await elecModal.locator(".modal-close-x").click();

      // STOPWATCH (focused single-mode, zero foreground TIMER tab)
      await page.click('.toolbox-tool-card[data-tool-id="timer-stopwatch"]');
      const swModal = page.locator('[data-modal-id="modal_tool_timer-stopwatch"]');
      await expect(swModal).toBeVisible();
      await expect(swModal.locator("#tmr-clock-readout")).toHaveCount(0);
      await page.click("#btn-sw-start-pause");
      await page.waitForTimeout(80);
      await page.click("#btn-sw-lap");
      await expect(swModal.locator(".tsw-split-row")).toHaveCount(1);
      await page.click("#btn-sw-start-pause");
      await page.click("#btn-sw-reset");
      await swModal.locator(".modal-close-x").click();

      // 3. FEEDBACK & SUPPORT across viewports & themes + Offline Queue + Reconnect Flush
      await page.click("#rail-btn-profile");
      await page.locator("#page-profile button", { hasText: "FEEDBACK & SUPPORT" }).click();
      await expect(page.locator("#page-feedback")).toBeVisible();

      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectTouch44(page.locator("#btn-fb-type-bug"), `BUG @ ${vp.name}`);
        await expectTouch44(page.locator("#btn-fb-type-suggestion"), `SUGGESTION @ ${vp.name}`);
        await expectTouch44(page.locator("#btn-feedback-send"), `SEND REPORT @ ${vp.name}`);
        await expect(page.locator("#btn-feedback-copy-diagnostics")).toHaveCount(0);
        await expectZeroOverflow(page, `FEEDBACK @ ${vp.name}`);
      }

      await expect(page.locator("#chk-feedback-attach-diagnostics")).toBeChecked();
      await expect(page.locator("#fb-anonymous-notice")).toContainText(
        "ANONYMOUS — NO NAME, TAIL #, OR NOTES SENT"
      );
      await page.click("#btn-feedback-preview-toggle");
      await expect(page.locator("#fb-diagnostics-preview")).toBeVisible();
      await expect(page.locator("#fb-diagnostics-preview")).toContainText(
        "DOWNLOCK HUD DIAGNOSTICS"
      );
      await expect(page.locator("#fb-diagnostics-preview")).toContainText("TAILS=1");
      await expect(page.locator("#fb-diagnostics-preview")).not.toContainText("KOWALSKI");
      await expect(page.locator("#fb-diagnostics-preview")).not.toContainText("N8918Q");

      // 3A. 5xx failure queues locally -> manual 1-tap SEND PENDING flushes cleanly
      failNextFeedback503 = true;
      await page.click("#btn-fb-type-suggestion");
      await page.fill(
        "#inp-feedback-description",
        "Add quick keyboard shortcut hint in desktop view"
      );
      await page.click("#btn-feedback-send");
      await expect(page.locator("#fb-pending-banner")).toBeVisible();
      await expect(page.locator("#fb-pending-label")).toHaveText("SAVED OFFLINE • 1 PENDING");
      await expectTouch44(page.locator("#btn-feedback-send-pending"), "SEND PENDING");
      await page.click("#btn-feedback-send-pending");
      await expect(page.locator("#fb-pending-banner")).toHaveClass(/hidden/);

      // 3B. Go offline -> queue BUG report locally (`SAVED OFFLINE • 1 PENDING`) -> reconnect auto-flushes on `online`
      await context.setOffline(true);
      await page.click("#btn-fb-type-bug");
      await page.click('[data-fb-area="AIRCRAFT"]');
      await page.click("#btn-fb-flag-offline");
      await page.click("#btn-fb-flag-always");
      await page.fill(
        "#inp-feedback-description",
        "LOTO scroll jumped right after tapping filter chip on N8918Q"
      );
      await page.click("#btn-feedback-send");

      await expect(page.locator("#fb-pending-banner")).toBeVisible();
      await expect(page.locator("#fb-pending-label")).toHaveText("SAVED OFFLINE • 1 PENDING");

      await context.setOffline(false);
      await expect(page.locator("#fb-pending-banner")).toHaveClass(/hidden/);

      // 4. /#admin Feedback Inbox: DL-XXXX report code, COPY FOR BUG TRIAGE Markdown, legacy item safety & DELETE
      await page.click("#btn-feedback-back-profile");
      const footerBtn = page.locator(".profile-version-footer");
      await footerBtn.scrollIntoViewIfNeeded();
      for (let t = 0; t < 5; t++) {
        await footerBtn.click();
      }
      const adminModal = page.locator(".modal-box", {
        hasText: "OWNER ADMIN UNLOCK (3FA)"
      });
      await expect(adminModal).toBeVisible();
      await adminModal.locator('input[type="email"]').fill("owner@downlockhud.app");
      await adminModal.locator('input[type="password"]').fill("ValidPass!123");
      await adminModal.locator('input[placeholder="000000"]').fill("123456");
      await adminModal.getByRole("button", { name: "VERIFY & UNLOCK" }).click();

      await expect(page.locator("#page-admin")).toBeVisible();
      const firstCard = page.locator(".admin-triage-card").first();
      await expect(firstCard).toContainText("DL-K7P9");
      await expect(firstCard).toContainText("BUG • AIRCRAFT");
      await expect(firstCard).toContainText("OFFLINE");
      await expect(firstCard).toContainText("ALWAYS");
      // Legacy item also renders without crashing
      await expect(page.locator(".admin-triage-card", { hasText: "fb_legacy_001" })).toBeVisible();

      const triageBtn = firstCard.getByRole("button", {
        name: "COPY FOR BUG TRIAGE",
        exact: true
      });
      await expectTouch44(triageBtn, "COPY FOR BUG TRIAGE");
      await triageBtn.click();
      const triageMd = await waitForCopiedTextContaining(
        page,
        "## DownLock HUD Bug Triage — DL-K7P9"
      );
      expect(triageMd).toContain("- **Type / Area:** BUG • AIRCRAFT");
      expect(triageMd).toContain("- **Context Flags:** OFFLINE, ALWAYS");
      expect(triageMd).toContain("### Runtime & Storage Snapshot");
      expect(triageMd).toContain("### Recent Breadcrumbs");
      expect(triageMd).not.toContain("N8918Q");

      // DELETE report card cleanly
      await firstCard.getByRole("button", { name: "DELETE", exact: true }).click();
      await page
        .locator(".modal-box")
        .last()
        .getByRole("button", { name: "DELETE", exact: true })
        .click();
      await expect(page.locator(".admin-triage-card", { hasText: "DL-K7P9" })).toHaveCount(0);

      expect(externalFontRequests, "zero external font CDN requests").toEqual([]);
    }
  );

  test("verifies /#studio COPY DIAGNOSTICS operates strictly in volatile RAM with 0 post-load network calls and 0 IDB/OPFS/WebStorage writes", async ({
    browser
  }) => {
    const studioCtx = await browser.newContext({
      viewport: { width: 1280, height: 820 }
    });
    const studioPage = await studioCtx.newPage();
    await installClipboardProbe(studioPage);

    await studioPage.goto("/#studio");
    await expect(studioPage.locator("#studio-landing-screen")).toBeVisible();

    const postLoadRequests: string[] = [];
    studioPage.on("request", (req) => {
      postLoadRequests.push(req.url());
    });

    await studioPage.click("#btn-studio-start-new");
    await expect(studioPage.locator("#studio-workspace-header")).toBeVisible();

    const isFinePointer = await studioPage.evaluate(
      () => window.matchMedia("(pointer: fine)").matches
    );
    const copyBtn = studioPage.locator("#btn-studio-copy-diagnostics");
    await expect(copyBtn).toBeVisible();
    const copyBox = await copyBtn.boundingBox();
    expect(copyBox).not.toBeNull();
    expect(copyBox!.width).toBeGreaterThanOrEqual(44);
    if (isFinePointer) {
      expect(copyBox!.height).toBeGreaterThanOrEqual(32);
      expect(copyBox!.height).toBeLessThanOrEqual(37);
    } else {
      expect(copyBox!.height).toBeGreaterThanOrEqual(43.5);
    }
    await copyBtn.click();

    const studioDiag = await waitForCopiedTextContaining(
      studioPage,
      "DOWNLOCK STUDIO DIAGNOSTICS (VOLATILE RAM — ZERO STORAGE)"
    );
    expect(studioDiag).toContain("ACTIVE_VIEW: COMPANY PROFILE");
    expect(studioDiag).toContain("PACK_COUNTS: FLEETS=0 | TAILS=0 | DOCS=0");

    const storageAudit = await studioPage.evaluate(async () => {
      const lsKeys = Object.keys(localStorage);
      const ssKeys = Object.keys(sessionStorage);
      const idbList = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
      return {
        lsCount: lsKeys.length,
        ssCount: ssKeys.length,
        idbCount: idbList.length
      };
    });
    expect(storageAudit).toEqual({ lsCount: 0, ssCount: 0, idbCount: 0 });
    expect(postLoadRequests, "0 post-load network requests on /#studio").toEqual([]);

    await studioCtx.close();
  });
});
