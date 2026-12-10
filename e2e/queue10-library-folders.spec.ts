import { type Locator, type Page } from "@playwright/test";
import { expect, test } from "./helpers/q24-api-mocks";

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

async function expectNoHorizontalOverflow(
  page: Page,
  label: string
): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function installMockCamera(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as Window & {
      __wngCamStopCount?: number;
      __wngTorchOffCount?: number;
    };
    win.__wngCamStopCount = 0;
    win.__wngTorchOffCount = 0;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const c = document.createElement("canvas");
          c.width = 320;
          c.height = 202;
          const ctx = c.getContext("2d")!;
          ctx.fillStyle = "#0b111a";
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = "#f59e0b";
          ctx.fillText("MOCK DIAGRAM", 20, 100);
          const stream = c.captureStream(10);
          for (const tr of stream.getVideoTracks()) {
            const origStop = tr.stop.bind(tr);
            tr.stop = () => {
              win.__wngCamStopCount = (win.__wngCamStopCount ?? 0) + 1;
              origStop();
            };
            (
              tr as MediaStreamTrack & {
                getCapabilities?: () => Record<string, unknown>;
              }
            ).getCapabilities = () => ({ torch: true });
            tr.applyConstraints = async (constraints?: MediaTrackConstraints) => {
              const adv = (
                constraints as { advanced?: { torch?: boolean }[] } | undefined
              )?.advanced;
              if (adv?.some((item) => item.torch === false)) {
                win.__wngTorchOffCount = (win.__wngTorchOffCount ?? 0) + 1;
              }
            };
          }
          return stream;
        }
      }
    });
  });
}

test.describe("MX Wngman Build Queue #10 — 2-Level Folders, Decluttered Rows, .zip URL QR & LIBRARY GUIDE", () => {
  test("Q10.1 & Q10.2: 2-level folders, decluttered rows, 3-state VIEW cycle, QUICK REF fleet match, folder deletion paths, and idempotent .zip round-trip", async ({
    page
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await installMockCamera(page);

    // Unlock profile strictly with 737-800
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // Open an aircraft tab to verify non-sticky COWLS / DOORS & LOTO STATUS + fleet-matched QUICK REF
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N737SW");
    await page.click("#btn-home-add-ac");
    await page.click("#page-overview .ac-identity-fleet");
    await page
      .locator(".modal-box")
      .getByRole("button", { name: "737-800", exact: true })
      .click();

    for (const sub of ["COWLS / DOORS", "LOTO"] as const) {
      await page.locator("#page-overview .ac-action-btn", { hasText: sub }).click();
      const topPos = await page
        .locator(".page:not(.hidden) .subpage-top-bar")
        .evaluate((el) => getComputedStyle(el).position);
      expect(topPos).not.toBe("sticky");
      expect(topPos).not.toBe("fixed");
      await page.click(".page:not(.hidden) .btn-back-ov");
    }

    // Navigate to LIBRARY -> DOCUMENTS
    await page.click("#rail-btn-library");
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("VIEW: FOLDERS");

    // Verify compact sticky bar guardrail: ONLY .lib-docs-sticky-bar is sticky; backup & MY FLEETS filter card are non-sticky
    const stickyPos = await page
      .locator("#page-library .lib-docs-sticky-bar")
      .evaluate((el) => getComputedStyle(el).position);
    expect(stickyPos).toBe("sticky");
    const filterPos = await page
      .locator("#page-library .lib-docs-filter-card")
      .evaluate((el) => getComputedStyle(el).position);
    expect(filterPos).not.toBe("sticky");

    // Collapsible EXPORT / IMPORT LIBRARY section starts collapsed, expands on 1 tap
    await expect(
      page.locator("#page-library button", { hasText: "EXPORT LIBRARY" })
    ).toBeHidden();
    await expectTouch44(page.locator("#btn-lib-backup-toggle"));
    await page.click("#btn-lib-backup-toggle");
    await expectTouch44(
      page.locator("#page-library button", { hasText: "EXPORT LIBRARY" })
    );
    await expectTouch44(
      page.locator("#page-library button", { hasText: "IMPORT LIBRARY" })
    );

    // Create Depth-1 folder "737NG PACK" and Depth-2 subfolder "29 HYDRAULICS"
    await expectTouch44(page.locator("#btn-lib-new-folder"));
    await page.click("#btn-lib-new-folder");
    await page.fill("#inp-lib-folder-name", "737ng pack");
    await page.click("#btn-save-folder");

    await page
      .locator("#page-library .lib-folder-tile-main", { hasText: "737NG PACK" })
      .click();
    await expect(page.locator("#btn-lib-bc-root")).toContainText("DOCUMENTS");
    await expectTouch44(page.locator("#btn-lib-add-here"));
    await expectTouch44(page.locator("#btn-lib-new-folder"));

    await page.click("#btn-lib-new-folder");
    await page.fill("#inp-lib-folder-name", "29 hydraulics");
    await page.click("#btn-save-folder");

    // Enter Depth-2 subfolder -> + NEW FOLDER is strictly hidden (zero depth-3 escape hatch)
    await page
      .locator("#page-library .lib-folder-tile-main", {
        hasText: "29 HYDRAULICS"
      })
      .click();
    await expect(page.locator("#btn-lib-new-folder")).toHaveCount(0);
    await expectTouch44(page.locator("#btn-lib-add-here"));

    // + ADD HERE pre-selects "737NG PACK › 29 HYDRAULICS" -> add a fleet-matched CARD and a GENERAL IMG
    await page.click("#btn-lib-add-here");
    await expect(page.locator("#sel-doc-folder")).toHaveValue(/fld_/);
    await page
      .locator(".modal-box .mode-tab-btn", { hasText: "QUICK REF CARD" })
      .click();
    await page.fill("#inp-doc-title", "STBY HYD PINOUT");
    await page.fill(".modal-box textarea", "CHECK STBY PUMP PRESSURE 3000 PSI");
    await page.locator(".modal-box button", { hasText: "SAVE ON DEVICE" }).click();

    await page.click("#btn-lib-add-here");
    await page.fill("#inp-doc-title", "RAMP GENERAL DIAGRAM");
    await page
      .locator(".modal-box .fleet-toggle-chip", {
        hasText: "GENERAL (NON-FLEET)"
      })
      .click();
    await page.click("#btn-doc-snap-photo");
    await page.click(".cam-shutter-btn");
    await page.locator(".modal-box button", { hasText: "SAVE ON DEVICE" }).click();

    // Verify decluttered 2-line rows: CARD & IMG badges, zero OPEN button, zero STORED ON THIS DEVICE row text
    await expect(
      page.locator("#page-library .doc-item-row button", { hasText: /^OPEN$/ })
    ).toHaveCount(0);
    await expect(page.locator("#page-library .doc-item-row").first()).not.toContainText(
      "STORED ON THIS DEVICE"
    );
    await expect(
      page.locator("#page-library .doc-kind-badge")
    ).toHaveText(["IMG", "CARD"]);

    // Tap row directly to open DOCUMENT VIEWER (which retains STORED ON THIS DEVICE disclosure)
    await page
      .locator("#page-library .doc-item-main", { hasText: "STBY HYD PINOUT" })
      .click();
    await expect(page.locator(".doc-viewer-toolbar")).toContainText(
      "STORED ON THIS DEVICE"
    );
    await page.click(".modal-close-x");

    // Tap 44x44 ... button -> PIN ★ sorts STBY HYD PINOUT to top, then MOVE TO FOLDER moves RAMP GENERAL DIAGRAM up to 737NG PACK
    const pinRowMore = page
      .locator("#page-library .doc-item-row", { hasText: "STBY HYD PINOUT" })
      .locator(".doc-row-more-btn");
    await expectTouch44(pinRowMore);
    await pinRowMore.click();
    for (const actionLabel of [
      "SHARE",
      "MOVE TO FOLDER",
      "PIN",
      "EDIT",
      "DELETE"
    ]) {
      await expectTouch44(
        page.locator(".modal-box .lib-action-sheet-list button", {
          hasText: actionLabel
        })
      );
    }
    await page
      .locator(".modal-box .lib-action-sheet-list button", { hasText: /^PIN$/ })
      .click();
    await expect(
      page.locator("#page-library .doc-item-title").first()
    ).toHaveText("STBY HYD PINOUT");

    await page
      .locator("#page-library .doc-item-row", { hasText: "RAMP GENERAL DIAGRAM" })
      .locator(".doc-row-more-btn")
      .click();
    await page
      .locator(".modal-box button", { hasText: "MOVE TO FOLDER" })
      .click();
    await page
      .locator(".modal-box .lib-picker-btn", { hasText: /^737NG PACK$/ })
      .click();

    // Return to ROOT via breadcrumb -> test Global SEARCH folder chips & 3-state VIEW toggle
    await page.click("#btn-lib-bc-root");
    await page.fill("#inp-lib-doc-search", "PINOUT");
    await expect(page.locator("#page-library .doc-folder-chip")).toHaveText(
      "737NG PACK › 29 HYDRAULICS"
    );
    await page.click("#page-library .input-clear-x");

    await page.click("#btn-lib-doc-sort");
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("VIEW: ATA");
    await expect(
      page.locator("#page-library .doc-folder-chip", {
        hasText: "737NG PACK › 29 HYDRAULICS"
      })
    ).toBeVisible();

    await page.click("#btn-lib-doc-sort");
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("VIEW: A–Z");
    await page.click("#btn-lib-doc-sort");
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("VIEW: FOLDERS");

    // LIBRARY -> TASKS retains SORT: ATA <-> SORT: A-Z
    await page
      .locator("#page-library .mode-tab-btn", { hasText: "TASKS" })
      .click();
    await expect(page.locator("#btn-lib-task-sort")).toHaveText("SORT: ATA");
    await page
      .locator("#page-library .mode-tab-btn", { hasText: "DOCUMENTS" })
      .click();

    // Multi-viewport overflow & touch target check across 360x800, 390x844, 844x390, and iPad
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouch44(page.locator("#btn-lib-doc-sort"));
      await expectNoHorizontalOverflow(page, `LIBRARY_DOCS@${vp.name}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // Aircraft QUICK REF remains strictly fleet-matched (shows 737-800 nested card, excludes GENERAL diagram)
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "QUICK REF" })
      .click();
    await expect(page.locator("#page-quickref .doc-item-title")).toHaveText([
      "STBY HYD PINOUT"
    ]);

    // Return to LIBRARY -> EXPORT LIBRARY .zip -> test DELETE FOLDER ONLY & DELETE FOLDER & DOCS -> re-import .zip twice idempotently
    await page.click("#rail-btn-library");
    const downloadPromise = page.waitForEvent("download");
    await page
      .locator("#page-library button", { hasText: "EXPORT LIBRARY" })
      .click();
    const download = await downloadPromise;
    const zipPath = await download.path();
    expect(zipPath).toBeTruthy();

    // Open 737NG PACK -> delete non-empty subfolder 29 HYDRAULICS with DELETE FOLDER ONLY (moves STBY HYD PINOUT up to 737NG PACK)
    await page
      .locator("#page-library .lib-folder-tile-main", { hasText: "737NG PACK" })
      .click();
    await page
      .locator("#page-library .lib-folder-tile", { hasText: "29 HYDRAULICS" })
      .locator(".lib-folder-more-btn")
      .click();
    await page
      .locator(".modal-box .lib-action-sheet-list button", { hasText: "DELETE" })
      .click();
    await expectTouch44(page.locator("#btn-del-folder-only"));
    await expectTouch44(page.locator("#btn-del-folder-and-docs"));
    await page.click("#btn-del-folder-only");
    await expect(page.locator("#page-library .doc-item-title")).toHaveText([
      "STBY HYD PINOUT",
      "RAMP GENERAL DIAGRAM"
    ]);

    // Return to ROOT -> delete 737NG PACK with DELETE FOLDER & DOCS (purges folder and both docs, leaving 0 root folders)
    await page.click("#btn-lib-bc-root");
    await page
      .locator("#page-library .lib-folder-tile", { hasText: "737NG PACK" })
      .locator(".lib-folder-more-btn")
      .click();
    await page
      .locator(".modal-box .lib-action-sheet-list button", { hasText: "DELETE" })
      .click();
    await page.click("#btn-del-folder-and-docs");
    await expect(page.locator("#page-library .lib-folder-tile")).toHaveCount(0);

    // Import the exported .zip twice -> restores 2-level hierarchy on 1st import and creates ZERO duplicate folders on 2nd import
    for (let pass = 1; pass <= 2; pass++) {
      const chooserPromise = page.waitForEvent("filechooser");
      await page
        .locator("#page-library button", { hasText: "IMPORT LIBRARY" })
        .click();
      const chooser = await chooserPromise;
      await chooser.setFiles(zipPath!);
      await expect(page.locator("#page-library .lib-folder-tile")).toHaveCount(1);
    }
    await page
      .locator("#page-library .lib-folder-tile-main", { hasText: "737NG PACK" })
      .click();
    await expect(page.locator("#page-library .lib-folder-tile")).toHaveCount(1);
    await expect(
      page.locator("#page-library .lib-folder-tile-name")
    ).toHaveText("29 HYDRAULICS");
  });

  test("Q10.3 & Q10.4: IT-safe https .zip URL QR handoff (camera/torch stop, non-https block, zero fetch) and 4-tab LIBRARY GUIDE across viewports", async ({
    page
  }) => {
    const externalRequests: string[] = [];
    page.on("request", (req) => {
      const u = new URL(req.url());
      if (u.hostname !== "localhost" && u.hostname !== "127.0.0.1") {
        externalRequests.push(req.url());
      }
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await installMockCamera(page);

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.click("#rail-btn-library");

    // Install controllable BarcodeDetector and window.open spy
    await page.evaluate(() => {
      const win = window as Window & {
        __wngQrValue?: string;
        __wngOpenedCalls?: [string, string, string][];
        BarcodeDetector?: unknown;
      };
      win.__wngQrValue = "";
      win.__wngOpenedCalls = [];
      window.open = ((url?: string | URL, target?: string, features?: string) => {
        win.__wngOpenedCalls!.push([
          String(url ?? ""),
          String(target ?? ""),
          String(features ?? "")
        ]);
        return null;
      }) as typeof window.open;

      win.BarcodeDetector = class {
        static async getSupportedFormats(): Promise<string[]> {
          return ["qr_code"];
        }
        async detect(): Promise<{ rawValue: string }[]> {
          return win.__wngQrValue ? [{ rawValue: win.__wngQrValue }] : [];
        }
      };
    });

    await page.click("#btn-lib-scan-qr");
    await expect(page.locator(".qr-torch-btn")).toBeVisible();
    await page.click(".qr-torch-btn");
    await expect(page.locator(".qr-torch-btn")).toHaveClass(/is-on/);

    // 1. Non-https scheme is strictly rejected with zero navigation
    await page.evaluate(() => {
      (window as Window & { __wngQrValue?: string }).__wngQrValue =
        "http://files.example.com/unsafe-pack.zip";
    });
    await expect(page.locator("#wngman-toast")).toContainText("HTTPS .ZIP LINKS ONLY");
    expect(
      await page.evaluate(
        () =>
          (window as Window & { __wngOpenedCalls?: unknown[] }).__wngOpenedCalls
            ?.length ?? 0
      )
    ).toBe(0);

    // 2. Valid https://.../*.zip immediately stops camera + torch and renders confirmation modal
    await page.evaluate(() => {
      (window as Window & { __wngQrValue?: string }).__wngQrValue =
        "https://files.example.com/packs/737ng-station-pack-v2.zip?rev=2";
    });
    await expect(page.locator("#qr-zip-confirm-host")).toHaveText(
      "files.example.com"
    );
    await expect(page.locator("#qr-zip-confirm-filename")).toHaveText(
      "737ng-station-pack-v2.zip"
    );
    await expect(page.locator("#qr-zip-confirm-instructions")).toHaveText(
      "DOWNLOAD IN YOUR BROWSER, THEN TAP IMPORT LIBRARY"
    );

    const hwCounts = await page.evaluate(() => {
      const win = window as Window & {
        __wngCamStopCount?: number;
        __wngTorchOffCount?: number;
      };
      return {
        camStops: win.__wngCamStopCount ?? 0,
        torchOffs: win.__wngTorchOffCount ?? 0
      };
    });
    expect(hwCounts.camStops).toBeGreaterThanOrEqual(1);
    expect(hwCounts.torchOffs).toBeGreaterThanOrEqual(1);

    await expectTouch44(page.locator("#btn-qr-zip-open"));
    await expectTouch44(page.locator("#btn-qr-zip-cancel"));
    await page.click("#btn-qr-zip-open");

    const openedCalls = await page.evaluate(
      () =>
        (window as Window & { __wngOpenedCalls?: [string, string, string][] })
          .__wngOpenedCalls ?? []
    );
    expect(openedCalls).toEqual([
      [
        "https://files.example.com/packs/737ng-station-pack-v2.zip?rev=2",
        "_blank",
        "noopener,noreferrer"
      ]
    ]);
    expect(externalRequests).toEqual([]);

    // 3. Q10.4: 4-Tab LIBRARY GUIDE modal (?) across 360x800, 390x844, 844x390, and iPad
    await expectTouch44(page.locator("#btn-lib-guide"));
    await page.click("#btn-lib-guide");
    await expect(page.locator(".modal-box.modal-box-lg .modal-title")).toHaveText(
      "LIBRARY GUIDE"
    );
    const guideTabs = page.locator(".wn-tabs-bar-4 .wn-tab-btn");
    await expect(guideTabs).toHaveText(["CREATE", "IMPORT", "EXPORT", "SHARE"]);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const firstBox = await guideTabs.nth(0).boundingBox();
      for (let i = 0; i < 4; i++) {
        await expectTouch44(guideTabs.nth(i));
        const tabBox = await guideTabs.nth(i).boundingBox();
        expect(Math.abs(tabBox!.y - firstBox!.y)).toBeLessThanOrEqual(4);
      }
      await expectNoHorizontalOverflow(page, `LIBRARY_GUIDE@${vp.name}`);
    }

    await page.setViewportSize({ width: 360, height: 800 });
    await page.click("#tab-lib-guide-import");
    await expect(page.locator(".modal-box .guide-steps-list")).toContainText(
      "download in your browser and tap IMPORT LIBRARY"
    );
    await page.click("#tab-lib-guide-export");
    await expect(page.locator(".modal-box .guide-steps-list")).toContainText(
      "EXPORT LIBRARY"
    );
    await page.click("#tab-lib-guide-share");
    await expect(page.locator(".modal-box .guide-steps-list")).toContainText(
      "PRINT QR"
    );
    await page.locator(".modal-box button", { hasText: "CLOSE" }).click();
    await expect(page.locator(".modal-box")).toHaveCount(0);
  });
});
