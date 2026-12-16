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
