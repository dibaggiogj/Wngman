import { readFileSync } from "node:fs";
import { type Locator, type Page } from "@playwright/test";
import { expect, test, waitForServiceWorkerController } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

async function expectTouch44(loc: Locator): Promise<void> {
  await expect(loc).toBeVisible();
  const box = await loc.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(43.5);
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function installClipboardAndWindowOpenSpy(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as Window & {
      __lastCopiedText?: string;
      __blockClipboard?: boolean;
      __openedExternalCalls?: [string, string, string][];
    };
    win.__lastCopiedText = "";
    win.__blockClipboard = false;
    win.__openedExternalCalls = [];

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (txt: string) => {
          if (win.__blockClipboard) {
            throw new Error("CLIPBOARD_BLOCKED");
          }
          win.__lastCopiedText = txt;
        }
      }
    });

    window.open = ((url?: string | URL, target?: string, features?: string) => {
      win.__openedExternalCalls!.push([
        String(url ?? ""),
        String(target ?? ""),
        String(features ?? "")
      ]);
      return null;
    }) as typeof window.open;
  });
}

test.describe("DownLock HUD Build Queue #17B (Q17B.1) — Dedicated LIBRARY PHONE & LINKS Quick-Access Views", () => {
  test("verifies PHONE & LINKS launchers, <- LIBRARY + popstate Back stepping, Class 2B dirty guards, plain-text 1-tap number copy + fallback, 2-tap online link launch + Airplane Mode toast, backup round-trip, and Two-Display DARK/LIGHT/RED geometry", async ({
    page,
    context
  }) => {
    const externalRequests: string[] = [];
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("request", (req) => {
      const u = new URL(req.url());
      if (
        u.protocol !== "blob:" &&
        u.protocol !== "data:" &&
        u.hostname !== "localhost" &&
        u.hostname !== "127.0.0.1"
      ) {
        externalRequests.push(req.url());
      }
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await installClipboardAndWindowOpenSpy(page);

    await page.fill("#prof-last-name", "jones");
    await page.fill("#prof-first-initial", "m");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });

    // 1. Navigate to LIBRARY -> verify 0 pre-seeded folders, untouched 3-tab bar, and equal-width PHONE | LINKS launchers
    await page.click("#rail-btn-library");
    await expect(page.locator("#page-library")).toBeVisible();
    await expect(page.locator("#page-library .lib-folder-tile")).toHaveCount(0);
    await expect(page.locator("#page-library .mode-tab-btn")).toHaveText([
      "DOCUMENTS",
      "TASKS",
      "TOOL BOX"
    ]);

    const phoneLauncher = page.locator("#btn-lib-open-phone");
    const linksLauncher = page.locator("#btn-lib-open-links");
    await expectTouch44(phoneLauncher);
    await expectTouch44(linksLauncher);
    await expect(phoneLauncher.locator("svg.ui-svg-icon")).toHaveCount(1);
    await expect(linksLauncher.locator("svg.ui-svg-icon")).toHaveCount(1);

    const headerBox = (await page.locator("#page-library .lib-top-header").boundingBox())!;
    const pBox = (await phoneLauncher.boundingBox())!;
    const lBox = (await linksLauncher.boundingBox())!;
    const tabsBox = (await page.locator("#page-library .mode-tabs-3").boundingBox())!;
    expect(Math.abs(pBox.width - lBox.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(pBox.y - lBox.y)).toBeLessThanOrEqual(2);
    expect(pBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 2);
    expect(tabsBox.y).toBeGreaterThanOrEqual(pBox.y + pBox.height - 2);
    await expectNoHorizontalOverflow(page, "LIBRARY_LAUNCHERS@360x800");

    // 2. Open PHONE sub-view -> verify empty state, <- LIBRARY button, popstate Back stepping, and Left Rail hygiene
    await phoneLauncher.click();
    await expect(page.locator("#lib-subview-host")).toBeVisible();
    await expect(page.locator("#page-library .mode-tabs-3")).toBeHidden();
    await expect(page.locator("#lib-subview-host .lib-quick-empty")).toContainText(
      "NO PHONE NUMBERS YET"
    );
    await expectTouch44(page.locator("#btn-lib-subview-back"));
    await expectTouch44(page.locator("#btn-lib-subview-add"));
    await expect(page.locator("#btn-phone-empty-add")).toHaveCount(0);

    // Hardware/OS popstate Back steps cleanly back to main LIBRARY without leaving #page-library
    await page.goBack();
    await expect(page.locator("#lib-subview-host")).toBeHidden();
    await expect(page.locator("#page-library")).toBeVisible();
    await expect(page.locator("#page-library .mode-tabs-3")).toBeVisible();

    // Re-open PHONE, navigate away via Left Rail -> HOME, return to LIBRARY -> sub-view reset cleanly
    await phoneLauncher.click();
    await expect(page.locator("#lib-subview-host")).toBeVisible();
    await page.click("#rail-btn-home");
    await expect(page.locator("#page-home")).toBeVisible();
    await page.click("#rail-btn-library");
    await expect(page.locator("#lib-subview-host")).toBeHidden();
    await expect(page.locator("#page-library .mode-tabs-3")).toBeVisible();

    // 3. Add Contacts in PHONE -> verify Class 2B silent backdrop block + DISCARD UNSAVED CHANGES? (KEEP EDITING | DISCARD)
    await phoneLauncher.click();
    await page.click("#btn-lib-subview-add");
    await expect(page.locator(".modal-title", { hasText: "ADD CONTACT" })).toBeVisible();

    // Verify >= 16px font-size on inputs/textarea (iOS/iPadOS auto-zoom prevention)
    for (const sel of ["#inp-phone-name", "#inp-phone-number", "#inp-phone-desc"]) {
      const px = await page
        .locator(sel)
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(px).toBeGreaterThanOrEqual(16);
    }

    await page.fill("#inp-phone-name", "zulu avionics shop");
    await page.fill("#inp-phone-number", "2145550199");
    await page.fill("#inp-phone-desc", "Night shift lead: Ask for Mike on Ch. 3");

    // Silent backdrop block when dirty: clicking backdrop does NOT close modal or pop confirm
    await page.mouse.click(4, 4);
    await expect(page.locator("#inp-phone-name")).toBeVisible();
    await expect(page.locator(".modal-box", { hasText: "DISCARD UNSAVED CHANGES?" })).toHaveCount(
      0
    );

    // Explicit CANCEL prompts DISCARD UNSAVED CHANGES? (KEEP EDITING left | DISCARD right, closeOnBackdrop: false)
    await page.click("#btn-phone-editor-cancel");
    const discardModal = page.locator(".modal-box", { hasText: "DISCARD UNSAVED CHANGES?" });
    await expect(discardModal).toBeVisible();
    const keepBtn = discardModal.locator("button", { hasText: "KEEP EDITING" });
    const discardBtn = discardModal.locator("button", { hasText: "DISCARD" });
    await expectTouch44(keepBtn);
    await expectTouch44(discardBtn);
    expect((await keepBtn.boundingBox())!.x).toBeLessThan((await discardBtn.boundingBox())!.x);
    await keepBtn.click();
    await expect(discardModal).toHaveCount(0);

    await page.click("#btn-phone-editor-save");
    await expect(page.locator("#inp-phone-name")).toHaveCount(0);

    // Add second contact with long station/shop name (no description) to test A-Z order + empty-desc omission
    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-phone-name", "alpha heavy maintenance control & aog dispatch");
    await page.fill("#inp-phone-number", "1-800-555-0142");
    await page.click("#btn-phone-editor-save");

    // Verify A-Z order
    await expect(page.locator("#lib-phone-table .lib-phone-name")).toHaveText([
      "ALPHA HEAVY MAINTENANCE CONTROL & AOG DISPATCH",
      "ZULU AVIONICS SHOP"
    ]);

    // Verify plain-text clickable number styling (zero border, transparent background) & unbroken digits on 360x800
    const firstNumBtn = page.locator("#lib-phone-table .lib-phone-num-btn").first();
    await expectTouch44(firstNumBtn);
    const numStyles = await firstNumBtn.evaluate((el) => {
      const st = getComputedStyle(el);
      const digitSpan = el.querySelector(".lib-phone-num-digits")!;
      return {
        borderTopWidth: st.borderTopWidth,
        bg: st.backgroundColor,
        digitLines: digitSpan.getClientRects().length
      };
    });
    expect(numStyles.borderTopWidth).toBe("0px");
    expect(numStyles.bg).toBe("rgba(0, 0, 0, 0)");
    expect(numStyles.digitLines).toBe(1);

    // Portrait (360x800 <= 480px): 2-line left stack; Wide (834x1194 > 480px): right-aligned number
    const portraitNameBox = (await page
      .locator("#lib-phone-table .lib-phone-name")
      .first()
      .boundingBox())!;
    const portraitNumBox = (await firstNumBtn.boundingBox())!;
    expect(portraitNumBox.y).toBeGreaterThan(portraitNameBox.y + 8);

    await page.setViewportSize({ width: 834, height: 1194 });
    const wideNameBox = (await page
      .locator("#lib-phone-table .lib-phone-name")
      .nth(1)
      .boundingBox())!;
    const wideNumBox = (await page
      .locator("#lib-phone-table .lib-phone-num-btn")
      .nth(1)
      .boundingBox())!;
    expect(wideNumBox.x).toBeGreaterThan(wideNameBox.x + 80);
    await page.setViewportSize({ width: 360, height: 800 });

    // 1-tap number copy + clipboard-blocked read-only modal fallback
    await page.locator("#lib-phone-table .lib-phone-num-btn").nth(1).click();
    await expect(page.locator("#downlock-toast")).toHaveText("NUMBER COPIED");
    expect(
      await page.evaluate(
        () => (window as Window & { __lastCopiedText?: string }).__lastCopiedText ?? ""
      )
    ).toBe("(214) 555-0199");

    await page.evaluate(() => {
      (window as Window & { __blockClipboard?: boolean }).__blockClipboard = true;
    });
    await page.locator("#lib-phone-table .lib-phone-num-btn").nth(1).click();
    await expect(page.locator("#inp-lib-copy-fallback")).toHaveValue("(214) 555-0199");
    await page.click("#btn-lib-copy-fallback-close");
    await page.evaluate(() => {
      (window as Window & { __blockClipboard?: boolean }).__blockClipboard = false;
    });

    // Row overflow (•••): verify optional DESCRIPTION omission when empty vs prose-preserved display when present + tel: CALL + Edit + Delete
    await page.locator("#lib-phone-table .lib-quick-more-btn").nth(0).click();
    await expect(page.locator("#phone-sheet-description")).toHaveCount(0);
    await expect(page.locator("#btn-phone-sheet-call")).toHaveAttribute("href", "tel:+18005550142");
    await page.click("#btn-phone-sheet-cancel");

    await page.locator("#lib-phone-table .lib-quick-more-btn").nth(1).click();
    await expect(page.locator("#phone-sheet-description")).toHaveText(
      "Night shift lead: Ask for Mike on Ch. 3"
    );
    await expectTouch44(page.locator("#btn-phone-sheet-copy"));
    await expectTouch44(page.locator("#btn-phone-sheet-call"));
    await expect(page.locator("#btn-phone-sheet-call")).toHaveAttribute("href", "tel:+12145550199");
    await page.click("#btn-phone-sheet-edit");
    await page.fill("#inp-phone-name", "bravo avionics desk");
    await page.click("#btn-phone-editor-save");
    await expect(page.locator("#lib-phone-table .lib-phone-name")).toHaveText([
      "ALPHA HEAVY MAINTENANCE CONTROL & AOG DISPATCH",
      "BRAVO AVIONICS DESK"
    ]);

    // Delete first contact via Class 1 confirm (CANCEL left | DELETE CONTACT right, closeOnBackdrop: false)
    await page.locator("#lib-phone-table .lib-quick-more-btn").nth(0).click();
    await page.click("#btn-phone-sheet-delete");
    const delPhoneModal = page.locator(".modal-box", { hasText: 'DELETE "ALPHA HEAVY' });
    await expect(delPhoneModal).toBeVisible();
    await page.mouse.click(4, 4);
    await expect(delPhoneModal).toBeVisible();
    const delCancel = delPhoneModal.locator("button", { hasText: /^CANCEL$/ });
    const delConfirm = delPhoneModal.locator("button", { hasText: "DELETE CONTACT" });
    expect((await delCancel.boundingBox())!.x).toBeLessThan((await delConfirm.boundingBox())!.x);
    await delConfirm.click();
    await expect(page.locator("#lib-phone-table .lib-phone-name")).toHaveText([
      "BRAVO AVIONICS DESK"
    ]);

    // Step back via <- LIBRARY
    await page.click("#btn-lib-subview-back");
    await expect(page.locator("#page-library .mode-tabs-3")).toBeVisible();

    // 4. Open LINKS sub-view -> verify empty state, unsafe URL rejection, bare-host https:// save, TITLE-only rows, 2-tap online launch, and Airplane Mode toast
    await linksLauncher.click();
    await expect(page.locator("#lib-subview-host .lib-quick-empty")).toContainText("NO LINKS YET");
    await expect(page.locator("#btn-links-empty-add")).toHaveCount(0);
    await page.click("#btn-lib-subview-add");

    // Reject http:// scheme
    await page.fill("#inp-link-title", "unsafe portal");
    await page.fill("#inp-link-url", "http://drs.faa.gov/browse");
    await page.click("#btn-link-editor-save");
    await expect(page.locator("#link-editor-err")).toContainText("ONLY HTTPS://");

    // Save bare host with mixed-case path/query + prose description
    await page.fill("#inp-link-title", "zulu faa drs");
    await page.fill("#inp-link-url", "DRS.FAA.GOV/browse/excelExternalWindow?docId=AbC9");
    await page.fill("#inp-link-desc", "Official FAA ADs & MMEL window");
    await page.click("#btn-link-editor-save");

    await page.click("#btn-lib-subview-add");
    await page.fill("#inp-link-title", "airbus tech portal");
    await page.fill("#inp-link-url", "https://w3.airbus.com/TechData");
    await page.click("#btn-link-editor-save");

    // A-Z order and TITLE-only rows (zero raw URL text visible on rows)
    await expect(page.locator("#lib-links-list .lib-link-title")).toHaveText([
      "AIRBUS TECH PORTAL",
      "ZULU FAA DRS"
    ]);
    await expect(page.locator("#lib-links-list")).not.toContainText("https://");
    await expect(page.locator("#lib-links-list")).not.toContainText("drs.faa.gov");

    // Online 1-tap direct launch (max 2 taps from LIBRARY, zero confirmation modal)
    await page.locator("#lib-links-list .lib-link-row-btn").nth(1).click();
    await expect(page.locator(".modal-box")).toHaveCount(0);
    const openedCalls = await page.evaluate(
      () =>
        (window as Window & { __openedExternalCalls?: [string, string, string][] })
          .__openedExternalCalls ?? []
    );
    expect(openedCalls).toEqual([
      ["https://drs.faa.gov/browse/excelExternalWindow?docId=AbC9", "_blank", "noopener,noreferrer"]
    ]);

    // Airplane Mode: tapping link shows calm offline toast with zero additional window.open calls
    await waitForServiceWorkerController(page);
    await context.setOffline(true);
    await page.locator("#lib-links-list .lib-link-row-btn").nth(0).click();
    await expect(page.locator("#downlock-toast")).toHaveText(
      "CONNECT TO INTERNET TO OPEN EXTERNAL LINK"
    );
    const offlineCalls = await page.evaluate(
      () =>
        (window as Window & { __openedExternalCalls?: [string, string, string][] })
          .__openedExternalCalls ?? []
    );
    expect(offlineCalls).toHaveLength(1);

    // LINKS ••• action sheet works 100% offline (DESCRIPTION, COPY URL, DELETE LINK)
    await page.locator("#lib-links-list .lib-quick-more-btn").nth(1).click();
    await expect(page.locator("#link-sheet-description")).toHaveText(
      "Official FAA ADs & MMEL window"
    );
    await page.click("#btn-link-sheet-copy");
    await expect(page.locator("#downlock-toast")).toHaveText("URL COPIED");
    expect(
      await page.evaluate(
        () => (window as Window & { __lastCopiedText?: string }).__lastCopiedText ?? ""
      )
    ).toBe("https://drs.faa.gov/browse/excelExternalWindow?docId=AbC9");

    await page.locator("#lib-links-list .lib-quick-more-btn").nth(0).click();
    await page.click("#btn-link-sheet-delete");
    const delLinkModal = page.locator(".modal-box", { hasText: 'DELETE "AIRBUS TECH PORTAL"?' });
    await expect(delLinkModal).toBeVisible();
    await delLinkModal.locator("button", { hasText: "DELETE LINK" }).click();
    await expect(page.locator("#lib-links-list .lib-link-title")).toHaveText(["ZULU FAA DRS"]);

    // 5. Multi-viewport (360x800, 390x844, 844x390, 834x1194) & 3-theme (DARK / LIGHT / STEALTH) zero-overflow audit
    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.click("#rail-btn-profile");
      await page.click(`#btn-theme-${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      await page.click("#rail-btn-library");
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoHorizontalOverflow(page, `LIB_MAIN_${theme}@${vp.name}`);
      }

      await page.click("#btn-lib-open-phone");
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoHorizontalOverflow(page, `LIB_PHONE_${theme}@${vp.name}`);
      }
      await page.click("#btn-lib-subview-back");

      await page.click("#btn-lib-open-links");
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoHorizontalOverflow(page, `LIB_LINKS_${theme}@${vp.name}`);
      }
      await page.click("#btn-lib-subview-back");
    }

    // 6. Export downlock-backup.zip -> 700ms CLEAR LOCAL STORAGE -> Restore -> verify PHONE & LINKS round-trip offline
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click("#rail-btn-profile");
    await page.click("#btn-theme-dark");
    const downloadPromise = page.waitForEvent("download");
    await page.click("#btn-save-full-backup-zip");
    const download = await downloadPromise;
    const rawZipBytes = new Uint8Array(readFileSync((await download.path())!));

    const clearBtn = page.locator("#btn-clear-storage");
    await clearBtn.scrollIntoViewIfNeeded();
    const clearBox = (await clearBtn.boundingBox())!;
    await page.mouse.move(clearBox.x + clearBox.width / 2, clearBox.y + clearBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(820);
    await page.mouse.up();
    await page.click("#btn-clear-modal-erase");
    await expect(page.locator("body")).toHaveClass(/profile-locked/);

    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.click("#btn-blank-profile-restore")
    ]);
    await chooser.setFiles({
      name: "downlock-backup.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(rawZipBytes)
    });
    await page.click("#btn-restore-my-workspace");
    await page.locator(".modal-box button", { hasText: /GO TO HOME/ }).click();

    await page.click("#rail-btn-library");
    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#lib-phone-table .lib-phone-name")).toHaveText([
      "BRAVO AVIONICS DESK"
    ]);
    await page.click("#btn-lib-subview-back");
    await page.click("#btn-lib-open-links");
    await expect(page.locator("#lib-links-list .lib-link-title")).toHaveText(["ZULU FAA DRS"]);

    await context.setOffline(false);
    expect(pageErrors).toEqual([]);
    expect(externalRequests).toEqual([]);
  });
});
