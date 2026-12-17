import type { Locator, Page } from "@playwright/test";
import {
  expect,
  installTypedWorkerApiMocks,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const THEMES = ["dark", "light", "stealth"] as const;

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, `${label} boundingBox`).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function unlockProfile737(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "kowalski");
  await page.fill("#prof-first-initial", "m");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
}

test.describe("Queue #21A — Owner /#admin Trial Shield, 30D Space Velocity & Paid-First Flight Controls", () => {
  test("verifies 3FA Owner /#admin PASS & TRIALS sub-view (90D|60D|30D|14D|PAUSED, 30D velocity cap, Paid-First %, non-PII pass counts) across DARK | LIGHT | STEALTH with 0 desktop-* URLs in sw.js", async ({
    page
  }) => {
    await installTypedWorkerApiMocks(page);

    let storedSettings = {
      durationDays: 90 as 90 | 60 | 30 | 14 | 0,
      spaceJoinVelocityCap30d: 25,
      paidFirstThresholdPct: 80,
      updatedAt: Date.UTC(2026, 11, 17, 6, 0, 0)
    };
    const postedUpdates: Array<Record<string, unknown>> = [];

    await page.route("**/api/admin/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === "/api/admin/login") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            adminToken: "dl_admin_q21a_e2e_token",
            email: "owner@downlockhud.app"
          })
        });
        return;
      }
      if (url.pathname === "/api/admin/summary") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ openFeedback: 0, unsubmittedCosts: 0 })
        });
        return;
      }
      if (url.pathname === "/api/admin/crew-groups") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            groups: [
              {
                groupId: "KR9X2P4M",
                isDefault: true,
                label: "DEFAULT GROUP",
                notes: "",
                contacts: [],
                activeVersion: 1,
                graceVersion: null,
                graceExpiresAt: null,
                graceDays: 7,
                rotatedAt: Date.now(),
                backupCode: "DL-4829K-9921X",
                headcountLimit: 0,
                blockOverLimit: false,
                activeDevices30d: 6,
                status: "ACTIVE",
                crewToken: "dl_eyJyb2xlIjoiY3JldyJ9.sig"
              }
            ]
          })
        });
        return;
      }
      if (url.pathname === "/api/admin/trial-settings") {
        const adminHeader = req.headers()["x-downlock-admin-token"];
        if (adminHeader !== "dl_admin_q21a_e2e_token") {
          await route.fulfill({
            status: 401,
            contentType: "application/json",
            body: JSON.stringify({
              error: "ADMIN SESSION REQUIRED",
              code: "ADMIN_TOKEN_MISSING"
            })
          });
          return;
        }
        if (req.method() === "POST" || req.method() === "PUT") {
          const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
          postedUpdates.push(body);
          storedSettings = {
            durationDays: (body.durationDays as 90 | 60 | 30 | 14 | 0) ?? storedSettings.durationDays,
            spaceJoinVelocityCap30d:
              Number(body.spaceJoinVelocityCap30d) ||
              storedSettings.spaceJoinVelocityCap30d,
            paidFirstThresholdPct:
              Number(body.paidFirstThresholdPct) ||
              storedSettings.paidFirstThresholdPct,
            updatedAt: Date.now()
          };
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: true,
              settings: storedSettings,
              passCounts: {
                AUTO_TRIAL: 42,
                INDIVIDUAL: 19,
                SPONSORED: 108
              }
            })
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            settings: storedSettings,
            passCounts: {
              AUTO_TRIAL: 42,
              INDIVIDUAL: 19,
              SPONSORED: 108
            }
          })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [],
          nextCursor: null,
          summary: { total: 0, openCount: 0 }
        })
      });
    });

    await page.setViewportSize({ width: 1191, height: 607 });
    await page.goto("/");
    await unlockProfile737(page);
    await waitForServiceWorkerController(page);

    // 1. Verify sw.js contains strictly 0 desktop-* URLs
    const swText = await page.evaluate(async () => {
      const r = await fetch("/sw.js", { cache: "no-store" });
      return r.text();
    });
    expect(swText).not.toContain("/assets/desktop-");

    // 2. Unlock Owner Admin via 5-tap version footer + 3FA modal
    const footerBtn = page.locator(".profile-version-footer");
    await footerBtn.scrollIntoViewIfNeeded();
    for (let i = 0; i < 5; i++) {
      await footerBtn.click();
    }
    const unlockModal = page.locator(".modal-box", {
      hasText: "OWNER ADMIN UNLOCK (3FA)"
    });
    await expect(unlockModal).toBeVisible();
    await unlockModal.locator('input[type="email"]').fill("owner@downlockhud.app");
    await unlockModal.locator('input[type="password"]').fill("OwnerPass!2026");
    await unlockModal.locator('input[placeholder="000000"]').fill("123456");
    await unlockModal.getByRole("button", { name: "VERIFY & UNLOCK" }).click();

    await expect(page.locator("#page-admin h1")).toHaveText("OWNER ADMIN PANEL");

    // 3. Open CREW QR & SECURITY -> default CREW GROUPS & QR stays active, then switch to PASS & TRIALS
    await page.click("#admin-tab-crew");
    await expect(page.locator("#btn-admin-mode-groups")).toHaveClass(/active/);
    await expect(page.locator("#btn-admin-subtab-groups")).toBeVisible();
    await expectTouch44(page.locator("#btn-admin-mode-trials"), "PASS & TRIALS");
    await page.click("#btn-admin-mode-trials");

    // 4. Verify aggregate non-PII pass counts (zero mechanic names / device IDs) & seeded 90D defaults
    await expect(page.locator("#stat-admin-pass-trial")).toContainText("42");
    await expect(page.locator("#stat-admin-pass-individual")).toContainText("19");
    await expect(page.locator("#stat-admin-pass-sponsored")).toContainText("108");
    await expect(page.locator("#page-admin")).not.toContainText("KOWALSKI");

    await expect(page.locator("#btn-trial-dur-90")).toHaveClass(/active/);
    await expect(page.locator("#inp-admin-trial-velocity")).toHaveValue("25");
    await expect(page.locator("#inp-admin-trial-paid-pct")).toHaveValue("80");

    for (const id of [
      "#btn-trial-dur-90",
      "#btn-trial-dur-60",
      "#btn-trial-dur-30",
      "#btn-trial-dur-14",
      "#btn-trial-dur-0",
      "#btn-admin-save-trial-settings"
    ]) {
      await expectTouch44(page.locator(id), id);
    }

    // 5. Update to 30D, velocity 40, Paid-First 75%, then PAUSED (0D)
    await page.click("#btn-trial-dur-30");
    await page.fill("#inp-admin-trial-velocity", "40");
    await page.fill("#inp-admin-trial-paid-pct", "75");
    await page.click("#btn-admin-save-trial-settings");

    await expect.poll(() => postedUpdates.length).toBe(1);
    expect(postedUpdates[0]).toEqual({
      durationDays: 30,
      spaceJoinVelocityCap30d: 40,
      paidFirstThresholdPct: 75
    });
    await expect(page.locator("#btn-trial-dur-30")).toHaveClass(/active/);
    await expect(page.locator("#inp-admin-trial-velocity")).toHaveValue("40");
    await expect(page.locator("#inp-admin-trial-paid-pct")).toHaveValue("75");

    await page.click("#btn-trial-dur-0");
    await page.click("#btn-admin-save-trial-settings");
    await expect.poll(() => postedUpdates.length).toBe(2);
    expect(postedUpdates[1]?.durationDays).toBe(0);
    await expect(page.locator("#btn-admin-save-trial-settings")).toBeEnabled();
    await expect(page.locator("#btn-trial-dur-0")).toHaveClass(/active/);

    // 6. Verify 100% tokenized rendering & zero horizontal overflow across DARK | LIGHT | STEALTH
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const theme of THEMES) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await expect(page.locator("#page-admin .admin-card").first()).toBeVisible();
      await expect(page.locator("#btn-trial-dur-0")).toBeVisible();

      const themeCheck = await page.evaluate(() => {
        const card = document.querySelector<HTMLElement>("#page-admin .admin-card")!;
        const activeBtn = document.querySelector<HTMLElement>("#btn-trial-dur-0")!;
        activeBtn.style.transition = "none";
        const probe = document.createElement("span");
        probe.style.backgroundColor = "var(--surface)";
        probe.style.borderTop = "1px solid var(--accent)";
        document.body.appendChild(probe);
        const expectedSurface = getComputedStyle(probe).backgroundColor;
        const expectedAccent = getComputedStyle(probe).borderTopColor;
        probe.remove();

        return {
          cardBgMatchesSurface: getComputedStyle(card).backgroundColor === expectedSurface,
          activeBorderMatchesAccent:
            getComputedStyle(activeBtn).borderTopColor === expectedAccent,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1
        };
      });
      expect(themeCheck.cardBgMatchesSurface, `card token bg in ${theme}`).toBe(true);
      expect(themeCheck.activeBorderMatchesAccent, `active pill accent in ${theme}`).toBe(true);
      expect(themeCheck.overflow, `zero overflow in ${theme}`).toBe(false);
    }
  });
});
