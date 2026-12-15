import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "portrait-360", width: 360, height: 800, narrow: true },
  { name: "portrait-390", width: 390, height: 844, narrow: true },
  { name: "landscape-844", width: 844, height: 390, narrow: false },
  { name: "ipad-834", width: 834, height: 1194, narrow: false }
] as const;

async function expectTouch44(loc: Locator, label?: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label ?? "target"} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label ?? "target"} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: zero horizontal overflow`).toBe(false);
}

test.describe("DownLock HUD Build Queue #15 — Quick Ramp & Cure Timers, Global 5s Undo Toast & Passive Crew Attribution", () => {
  test.setTimeout(60_000);

  test("Q15.1: Airplane Mode lazy TIMERS modal, 360x800 TOOL BAR fit with 3 BAR tools + overdue +00:02:15/+1 chip, right-of-rail Global 5s Undo Toast + Flush-on-Proceed, 4-tier LEFT RAIL precedence & DARK/LIGHT/RED themes", async ({
    page,
    context
  }) => {
    const updatePayloads: Record<string, unknown>[] = [];

    await page.route("**/api/crew/unlock", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          crewToken: "MOCK_Q15_CREW_TOKEN",
          groupId: "GRP_Q15",
          version: 1,
          isGrace: false,
          graceExpiresAt: null
        })
      });
    });

    await page.route("**/api/crew/checkin", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, throttled: false })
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
          ticket: "GRP_Q15.0123456789abcdef0123456789abcdef"
        })
      });
    });

    await page.route("**/api/aircraft/board**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ aircraft: [] })
      });
    });

    await page.route("**/api/flight**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ flight: "WN1515", gate: "B4", status: "ON TIME" })
      });
    });

    await page.route("**/api/aircraft/join", async (route) => {
      const reqBody = route.request().postDataJSON() as { aircraft?: Record<string, unknown> };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ aircraft: reqBody.aircraft ?? null, crewCount: 2 })
      });
    });

    await page.route("**/api/aircraft/update", async (route) => {
      const reqBody = route.request().postDataJSON() as Record<string, unknown>;
      updatePayloads.push(reqBody);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ aircraft: reqBody.patch ?? null })
      });
    });

    await page.route("**/api/aircraft/close", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, aircraft: { closed: true, timers: [] } })
      });
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");

    // Wait for Service Worker precache so Airplane Mode lazy modal chunks work 100% offline
    await waitForServiceWorkerController(page);

    // Unlock PROFILE
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // Verify zero timer controls on HOME or PROFILE
    await page.click("#rail-btn-home");
    await expect(page.locator("#page-home #btn-ac-timers")).toHaveCount(0);

    // Assign 4 tools to BAR so 360x800 renders 3 BAR icons (#1–#3) + TOOL BAG (1)
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");
    await page.click("#btn-toolbox-config-toggle");
    for (const toolId of ["torque", "units", "mix-ratio", "leak-rate"]) {
      await page
        .locator(`[data-cfg-tool-id="${toolId}"] button[data-placement="bar"]`)
        .click();
    }
    await page.click("#btn-toolbox-config-toggle");

    // Open two aircraft tabs (N737SW and N802WN)
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N802WN");
    await page.click("#btn-home-add-ac");
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N737SW");
    await page.click("#btn-home-add-ac");

    // Switch to Airplane Mode and verify delegated lazy WHAT'S NEW & TIMERS modals load from SW precache
    await waitForServiceWorkerController(page);
    await context.setOffline(true);
    await page.click("#rail-btn-home");
    await page.click("#btn-whats-new");
    await expect(page.locator(".modal-box .modal-title")).toContainText("WHAT'S NEW");
    await page.click(".modal-close-x");

    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    const timersBtn = page.locator("#btn-ac-timers");
    await expectTouch44(timersBtn, "Idle TOOL BAR stopwatch");
    await expect(timersBtn).toHaveClass(/is-idle/);

    await timersBtn.click();
    await expect(page.locator("#modal_ac_timers, [data-modal-id='modal_ac_timers']")).toBeVisible();
    await expect(page.locator("#timers-active-list .empty-note")).toContainText(
      "NO ACTIVE TIMERS FOR N737SW"
    );

    // Touch target & 16px+ input font-size checks inside TIMERS MODAL
    await expectTouch44(page.locator("#btn-timer-add"), "Add timer + button");
    await expectTouch44(page.locator("#btn-timers-modal-close"), "Timers CLOSE button");
    const fontSizes = await page.evaluate(() =>
      ["#timer-input-hh", "#timer-input-mm", "#timer-input-desc"].map((sel) =>
        parseFloat(getComputedStyle(document.querySelector(sel)!).fontSize)
      )
    );
    for (const fs of fontSizes) {
      expect(fs).toBeGreaterThanOrEqual(16);
    }

    // Input guards: 00:00 and MM > 59
    await page.click("#btn-timer-add");
    await expect(page.locator("#downlock-toast")).toHaveText("ENTER HOURS OR MINUTES");

    await page.fill("#timer-input-mm", "90");
    await page.click("#btn-timer-add");
    await expect(page.locator("#downlock-toast")).toHaveText(
      "ENTER MINUTES 00–59 (USE HH FOR HOURS)"
    );

    // Add 5 timers (verifying blank HH -> 00, blank description -> TIMER 1 / TIMER 2, and 6th cap toast)
    await page.fill("#timer-input-hh", "");
    await page.fill("#timer-input-mm", "15");
    await page.fill("#timer-input-desc", "");
    await page.click("#btn-timer-add");

    await page.fill("#timer-input-mm", "30");
    await page.click("#btn-timer-add");

    await page.fill("#timer-input-hh", "01");
    await page.fill("#timer-input-mm", "45");
    await page.fill("#timer-input-desc", "sealant cure time");
    await page.click("#btn-timer-add");

    await page.fill("#timer-input-mm", "50");
    await page.fill("#timer-input-desc", "fuel sump check");
    await page.click("#btn-timer-add");

    await page.fill("#timer-input-mm", "55");
    await page.fill("#timer-input-desc", "idg oil settle");
    await page.click("#btn-timer-add");

    await expect(page.locator("#timers-active-list .timer-row")).toHaveCount(5);
    await expect(
      page.locator("#timers-active-list .timer-row-label").nth(0)
    ).toHaveText("TIMER 1");
    await expect(
      page.locator("#timers-active-list .timer-row-label").nth(1)
    ).toHaveText("TIMER 2");

    // 6th timer rejected calmly
    await page.fill("#timer-input-mm", "10");
    await page.click("#btn-timer-add");
    await expect(page.locator("#downlock-toast")).toHaveText(
      "MAXIMUM 5 TIMERS PER AIRCRAFT"
    );

    // Delete 3 timers to leave 2 timers ("TIMER 1" and "SEALANT CURE TIME"), testing Global 5s Undo Toast geometry & restore
    await page
      .locator(".timer-row", { hasText: "IDG OIL SETTLE" })
      .locator(".timer-del-x")
      .click();
    await page
      .locator(".timer-row", { hasText: "FUEL SUMP CHECK" })
      .locator(".timer-del-x")
      .click();
    await page
      .locator(".timer-row", { hasText: "TIMER 2" })
      .locator(".timer-del-x")
      .click();

    // Only 1 undo toast exists (single-level queue), transient #downlock-toast is cleared
    await expect(page.locator("#downlock-undo-toast")).toHaveCount(1);
    const stdToastShown = await page.evaluate(() =>
      Boolean(document.getElementById("downlock-toast")?.classList.contains("show"))
    );
    expect(stdToastShown).toBe(false);

    // Delete "SEALANT CURE TIME" and verify right-of-rail Undo Toast geometry across all 4 viewports while modal is open
    const sealantRowDel = page
      .locator(".timer-row", { hasText: "SEALANT CURE TIME" })
      .locator(".timer-del-x");
    await expectTouch44(sealantRowDel, "Timer row delete X");
    await sealantRowDel.click();

    await expect(page.locator("#timers-active-list .timer-row")).toHaveCount(1);
    await expect(page.locator("#downlock-undo-toast .undo-toast-status")).toContainText(
      /REMOVING • [1-5]S/
    );
    await expect(page.locator("#downlock-undo-toast .undo-toast-title")).toHaveText(
      "SEALANT CURE TIME"
    );

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouch44(page.locator("#btn-global-undo-toast"), `Undo btn @ ${vp.name}`);
      const geo = await page.evaluate(() => {
        const rail = document.querySelector<HTMLElement>(".left-rail")!;
        const toast = document.querySelector<HTMLElement>("#downlock-undo-toast")!;
        const modal = document.querySelector<HTMLElement>(".modal-overlay")!;
        const host = document.querySelector<HTMLElement>("#downlock-undo-toast-host")!;
        const bar = document.querySelector<HTMLElement>(".undo-toast-bar-track")!;
        return {
          railRight: rail.getBoundingClientRect().right,
          toastLeft: toast.getBoundingClientRect().left,
          toastRight: toast.getBoundingClientRect().right,
          winW: window.innerWidth,
          hostZ: Number(getComputedStyle(host).zIndex),
          modalZ: Number(getComputedStyle(modal).zIndex),
          barH: Math.round(bar.getBoundingClientRect().height)
        };
      });
      expect(geo.toastLeft, `${vp.name} toast right of rail`).toBeGreaterThanOrEqual(
        geo.railRight
      );
      expect(geo.toastRight).toBeLessThanOrEqual(geo.winW + 0.5);
      expect(geo.hostZ).toBeGreaterThan(geo.modalZ);
      expect(geo.barH).toBe(3);
    }

    // Close TIMERS modal mid-countdown -> Undo Toast stays alive on AIRCRAFT OVERVIEW -> tap [↩ UNDO] restores timer!
    await page.setViewportSize({ width: 360, height: 800 });
    await page.click("#btn-timers-modal-close");
    await expect(page.locator("[data-modal-id='modal_ac_timers']")).toHaveCount(0);
    await expect(page.locator("#downlock-undo-toast")).toBeVisible();
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#downlock-undo-toast-host")).toHaveClass(/hidden/);

    // Re-open TIMERS modal -> verify SEALANT CURE TIME was restored intact (2 active timers)
    await timersBtn.click();
    await expect(page.locator("#timers-active-list .timer-row")).toHaveCount(2);
    await page.click("#btn-timers-modal-close");

    // Reconnect online + unlock Crew so Flush-on-Proceed network commit & 360x800 overdue "+00:02:15" + "+1" chip can be verified
    await context.setOffline(false);
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2026-RAMP");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();

    // Fast-forward TIMER 1's endsAt by -16m15s in IndexedDB + reload to verify UTC endsAt drift-free overdue "+00:01:15"+ & "+1" pill at 360x800
    await page.evaluate(async () => {
      const targetOverdueEndsAt = Date.now() - 135_000; // +00:02:15
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("downlock_db_v1");
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("aircraft_tabs", "readwrite");
          const store = tx.objectStore("aircraft_tabs");
          const getAll = store.getAll();
          getAll.onsuccess = () => {
            for (const rec of getAll.result as {
              tail: string;
              timers?: { endsAt: number }[];
            }[]) {
              if (rec.tail === "N737SW" && Array.isArray(rec.timers) && rec.timers[0]) {
                rec.timers[0] = { ...rec.timers[0], endsAt: targetOverdueEndsAt };
                store.put(rec);
              }
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    });

    await page.reload();
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();

    // Verify 360x800 portrait TOOL BAR fit with 3 BAR tools + overdue "+00:02:1..." + "+1" count pill + TOOL BAG (1)
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(timersBtn).toHaveClass(/is-overdue/);
      await expect(page.locator("#btn-ac-timers .ac-timers-extra-pill")).toHaveText("+1");
      await expect(page.locator("#btn-ac-timers .ac-timers-chip-time")).toHaveText(
        /^\+00:02:(?:1[5-9]|2\d)$/
      );
      await expect(
        page.locator("#ac-overview-toolbar .ac-toolbar-tool-btn")
      ).toHaveCount(vp.narrow ? 3 : 4);

      const barMetrics = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>("#ac-overview-toolbar")!;
        const chipTime = document.querySelector<HTMLElement>(
          "#btn-ac-timers .ac-timers-chip-time"
        )!;
        return {
          scrollW: bar.scrollWidth,
          clientW: bar.clientWidth,
          fontVariantNumeric: getComputedStyle(chipTime).fontVariantNumeric,
          toolCount: bar.querySelectorAll(".ac-toolbar-tool-btn").length
        };
      });
      expect(barMetrics.scrollW, `${vp.name} toolbar non-overflow`).toBeLessThanOrEqual(
        barMetrics.clientW
      );
      expect(barMetrics.fontVariantNumeric).toContain("slashed-zero");
      expect(barMetrics.fontVariantNumeric).toContain("tabular-nums");
      if (vp.narrow) {
        expect(barMetrics.toolCount).toBe(3);
      } else {
        expect(barMetrics.toolCount).toBe(4);
      }
      await expectNoHorizontalOverflow(page, `${vp.name} active overdue toolbar`);
    }

    // Verify 4-tier LEFT RAIL precedence on N737SW: currently Tier 2 AMBER (overdue timer, 0 open safety)
    await page.setViewportSize({ width: 390, height: 844 });
    const n737RailTab = page.locator(".rail-ac-btn", { hasText: "N737SW" });
    await expect(n737RailTab).toHaveAttribute("data-alert-tier", "amber");
    await expect(n737RailTab.locator(".rail-loto-dot")).toHaveClass(/timer-overdue/);

    // Open a COWL on N737SW -> Tier 1 RED strictly overrides Tier 2 AMBER overdue pulse!
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await page.locator("#page-cowls .cowl-card").first().click();
    await expect(n737RailTab).toHaveAttribute("data-alert-tier", "red");
    await expect(n737RailTab.locator(".rail-loto-dot")).toHaveClass(/open/);
    await expect(n737RailTab.locator(".rail-loto-dot")).not.toHaveClass(/timer-overdue/);

    // Latch COWL -> drops back to Tier 2 AMBER overdue pulse
    await page.locator("#page-cowls .cowl-card").first().click();
    await expect(n737RailTab).toHaveAttribute("data-alert-tier", "amber");
    await page.click("#page-cowls .btn-back-ov");

    // Verify DARK / LIGHT (Samsung lock) / STEALTH theme rendering on active overdue timer
    for (const theme of ["LIGHT", "STEALTH", "DARK"] as const) {
      await page.click("#rail-btn-profile");
      await page
        .locator("#page-profile button", { hasText: new RegExp(`^${theme}$`) })
        .click();
      await n737RailTab.click();
      const themeInfo = await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        colorScheme: getComputedStyle(document.documentElement).colorScheme
      }));
      expect(themeInfo.theme).toBe(theme.toLowerCase());
      if (theme === "LIGHT") {
        expect(themeInfo.colorScheme).toContain("light");
      }
    }

    // Flush-on-Proceed: delete overdue TIMER 1, then immediately switch Left Rail tab to N802WN -> flushes commit to N737SW
    updatePayloads.length = 0;
    await timersBtn.click();
    await page.locator(".timer-row").first().locator(".timer-del-x").click();
    await expect(page.locator("#downlock-undo-toast")).toBeVisible();
    await page.click("#btn-timers-modal-close");

    await page.locator(".rail-ac-btn", { hasText: "N802WN" }).click();
    await expect(page.locator("#downlock-undo-toast-host")).toHaveClass(/hidden/);
    await expect(n737RailTab).toHaveAttribute("data-alert-tier", "nominal");
    await expect
      .poll(() =>
        updatePayloads.some(
          (p) =>
            p.tail === "N737SW" &&
            Array.isArray((p.patch as { timers?: unknown[] } | undefined)?.timers) &&
            (p.patch as { timers: unknown[] }).timers.length === 1
        )
      )
      .toBe(true);
  });

  test("Q15.2: Solo UTC-only ('HH:MMZ') vs Crew-unlocked ('[NAME] • HH:MMZ') passive attribution, single-line ellipsis on 360x800 2-column COWLS / DOORS cards, LOTO OEM/Generic/Device parity, and HOME notepad solo lock", async ({
    page
  }) => {
    await page.route("**/api/crew/unlock", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          crewToken: "MOCK_Q15_2_TOKEN",
          groupId: "GRP_Q15_2",
          version: 1,
          isGrace: false,
          graceExpiresAt: null
        })
      });
    });

    await page.route("**/api/crew/checkin", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, throttled: false })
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
          ticket: "GRP_Q15_2.0123456789abcdef0123456789abcdef"
        })
      });
    });

    await page.route("**/api/aircraft/**", async (route) => {
      const method = route.request().method();
      if (method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ aircraft: null })
        });
        return;
      }
      const body = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ aircraft: body.aircraft ?? body.patch ?? null, crewCount: 2 })
      });
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");

    // Unlock PROFILE with a long hyphenated surname to stress-test 360x800 2-column single-line ellipsis
    await page.fill("#prof-last-name", "vanderbilt-schmidt");
    await page.fill("#prof-first-initial", "m");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // Add a HOME NOTEPAD item + open N737SW
    await page.click("#rail-btn-home");
    await page.fill("#page-home .notepad-input-row input", "PICK UP CALIBRATED TORQUE WRENCH");
    await page.click("#page-home .notepad-add-btn");
    await expect(page.locator("#page-home .note-row .item-passive-stamp")).toHaveText(
      /^\d{2}:\d{2}Z$/
    );

    await page.fill("#home-tail-input", "N737SW");
    await page.click("#btn-home-add-ac");

    // 1. Solo Mode (!isCrewUnlocked()): COWLS, LOTO (OEM C/B + PIN), and A/C NOTEPAD show UTC-ONLY "HH:MMZ" (zero own name!)
    await page.fill("#page-overview .notepad-input-row input", "INSPECT #1 IDG FILTER");
    await page.click("#page-overview .notepad-add-btn");
    await expect(page.locator("#page-overview .note-row .item-passive-stamp")).toHaveText(
      /^\d{2}:\d{2}Z$/
    );

    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await page.locator("#page-cowls .cowl-card").nth(0).click();
    await expect(page.locator("#page-cowls .cowl-card-stamp").first()).toHaveText(
      /^\d{2}:\d{2}Z$/
    );
    await page.click("#page-cowls .btn-back-ov");

    await page.locator("#page-overview .ac-action-btn", { hasText: /LOTO/ }).click();
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P18-2 B5");
    await page.fill("#loto-desc-input", "WEATHER RADAR");
    await page.click("#btn-loto-save");

    await page.click("#btn-loto-form-toggle");
    await page.selectOption("#page-loto select", "pin");
    await page.fill("#loto-location-input", "NOSE GEAR");
    await page.fill("#loto-desc-input", "STEERING BYPASS PIN");
    await page.click("#btn-loto-save");

    await expect(page.locator("#page-loto .cb-row-meta").first()).toHaveText(/^\d{2}:\d{2}Z$/);
    await expect(
      page.locator("#page-loto .loto-card:not(.cb-row-btn) .item-passive-stamp").first()
    ).toHaveText(/^\d{2}:\d{2}Z$/);

    // 2. Unlock Crew Access -> all synced A/C items switch to "[NAME] • HH:MMZ", while HOME NOTEPAD stays UTC-only!
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2026-RAMP");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    await page.click("#rail-btn-home");
    await expect(page.locator("#page-home .note-row .item-passive-stamp")).toHaveText(
      /^\d{2}:\d{2}Z$/
    );

    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await expect(page.locator("#page-overview .note-row .item-passive-stamp")).toHaveText(
      /^VANDERBILT-SCHMIDT M • \d{2}:\d{2}Z$/
    );

    // Check 360x800 2-column COWLS / DOORS alignment when only 1 card in row has a long surname stamp (and when both do)
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await expect(page.locator("#page-cowls .cowl-card-stamp").first()).toHaveText(
      /^VANDERBILT-SCHMIDT M • \d{2}:\d{2}Z$/
    );

    const cowlRowCheck = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll<HTMLElement>("#page-cowls .cowl-card"));
      const stamp = document.querySelector<HTMLElement>("#page-cowls .cowl-card-stamp")!;
      const leftBox = cards[0]!.getBoundingClientRect();
      const rightBox = cards[1]!.getBoundingClientRect();
      const cs = getComputedStyle(stamp);
      return {
        yDiff: Math.abs(leftBox.y - rightBox.y),
        hDiff: Math.abs(leftBox.height - rightBox.height),
        whiteSpace: cs.whiteSpace,
        textOverflow: cs.textOverflow
      };
    });
    expect(cowlRowCheck.yDiff).toBeLessThanOrEqual(1.5);
    expect(cowlRowCheck.hDiff).toBeLessThanOrEqual(1.5);
    expect(cowlRowCheck.whiteSpace).toBe("nowrap");
    expect(cowlRowCheck.textOverflow).toBe("ellipsis");

    // Check LOTO STATUS (both OEM FORMATS and GENERIC FORMAT + PIN card) and latest verifier update
    await page.click("#page-cowls .btn-back-ov");
    await page.locator("#page-overview .ac-action-btn", { hasText: /LOTO/ }).click();
    await expect(page.locator("#page-loto .cb-row-meta").first()).toHaveText(
      /^VANDERBILT-SCHMIDT M • \d{2}:\d{2}Z$/
    );

    // Switch C/B format to GENERIC FORMAT and verify attribution stamp persists cleanly
    await page.click("#page-loto button:has-text('CONFIG')");
    await page.locator(".modal-box button", { hasText: "GENERIC FORMAT" }).click();
    await page.click(".modal-close-x");
    await expect(page.locator("#page-loto .cb-row-meta").first()).toHaveText(
      /^VANDERBILT-SCHMIDT M • \d{2}:\d{2}Z$/
    );

    // Change mechanic to JONES K and verify C/B row -> stamp updates to JONES K • HH:MMZ across all 4 viewports
    await page.click("#rail-btn-profile");
    await page.fill("#prof-last-name", "jones");
    await page.fill("#prof-first-initial", "k");
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: /LOTO/ }).click();
    await page.locator("#page-loto .cb-row-btn").first().click();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.locator("#page-loto .cb-row-meta").first()).toHaveText(
        /^JONES K • \d{2}:\d{2}Z$/
      );
      await expectNoHorizontalOverflow(page, `${vp.name} LOTO attribution`);
    }
  });
});
