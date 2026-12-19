import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  holdElementWithMouse,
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
  const box = (await loc.boundingBox()) ?? (await loc.boundingBox());
  expect(box, label).not.toBeNull();
  expect(box!.width, `${label ?? "target"} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label ?? "target"} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function performPointerHold(page: Page, loc: Locator, holdMs: number): Promise<void> {
  await holdElementWithMouse(page, loc, holdMs);
}

async function expectZeroDanglingConnectors(page: Page, selector: string): Promise<void> {
  const violations = await page.evaluate((sel) => {
    const root = document.querySelector<HTMLElement>(sel);
    if (!root) return [`MISSING:${sel}`];
    const bad: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      const txt = node.textContent ?? "";
      if (parent && txt.trim()) {
        const st = getComputedStyle(parent);
        if (st.display !== "none" && st.visibility !== "hidden") {
          const range = document.createRange();
          range.selectNodeContents(node);
          const rects = Array.from(range.getClientRects()).filter(
            (r) => r.width > 0.5 && r.height > 0.5
          );
          if (rects.length === 1 && /^[—–,&/:•-]$/.test(txt.trim())) {
            bad.push(`SOLO_CONNECTOR:${txt.trim()}`);
          }
        }
      }
      node = walker.nextNode();
    }
    return bad;
  }, selector);
  expect(violations, `${selector} clean Two-Display wrap`).toEqual([]);
}

async function installMockCamera(page: Page): Promise<void> {
  await page.addInitScript(() => {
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
          return makeStream(`BOARD_SHOT_${seq}`);
        }
      }
    });
  });
}

async function unlockProfileWithBoeingFleets(page: Page): Promise<void> {
  await page.fill("#prof-last-name", "smith");
  await page.fill("#prof-first-initial", "j");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
  await page.getByRole("button", { name: "737-MAX 9", exact: true }).click();
}

test.describe("DownLock HUD Build Queue #14 — LIVE BOARD, 700ms Hold Unification, Identity Bar & Crew Flight Gate", () => {
  test("Q14.1, Q14.2 & Q14.3: 700ms PROFILE lock, Two-Display Identity Bar across DARK/LIGHT/RED & 4 viewports, Airplane Mode AIRCRAFT STATUS MODAL, and Crew-locked manual /api/flight fallback", async ({
    page,
    context
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    let flightApiHits = 0;
    await context.route("**/api/faa-shard/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "{}"
      });
    });
    await context.route("**/api/flight**", async (route) => {
      flightApiHits += 1;
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          error: "CREW QR REQUIRED",
          code: "CREW_ACCESS_REQUIRED"
        })
      });
    });

    await installMockCamera(page);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await unlockProfileWithBoeingFleets(page);

    // 1. Q14.1: Global HOLD_CONFIRM_MS (700ms) unification on PROFILE card padlock
    const identityLockBtn = page.locator("#page-profile .profile-card-lock-btn").first();
    await expectTouch44(identityLockBtn, "PROFILE padlock");
    await expect(identityLockBtn).toHaveClass(/unlocked/);

    // Short tap (< 700ms) MUST NOT lock
    await performPointerHold(page, identityLockBtn, 200);
    await expect(identityLockBtn).toHaveClass(/unlocked/);
    await expect(page.locator("#downlock-toast")).toContainText("PRESS & HOLD TO LOCK");

    // 820ms hold (>= 700ms, far shorter than retired 1500ms) locks & collapses; second 820ms hold unlocks
    await performPointerHold(page, identityLockBtn, 820);
    await expect(identityLockBtn).toHaveClass(/locked/);
    await performPointerHold(page, identityLockBtn, 820);
    await expect(identityLockBtn).toHaveClass(/unlocked/);

    // 2. Q14.3: Free/manual mode (!isCrewUnlocked) — zero /api/flight calls, offline FAA / manual fields, calm refresh toast
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N200RJ");
    await page.click("#btn-home-add-ac");

    const fleetBtn = page.locator("#btn-ac-identity-fleet");
    await expect(fleetBtn).toHaveText("SET FLEET");
    await expect(fleetBtn.locator("svg.ui-disclosure-chevron")).toBeVisible();
    await expect(fleetBtn).toHaveClass(/is-unset/);
    expect(flightApiHits).toBe(0);

    // Crew hint visible with Two-Display spans and zero dangling "—" on 360x800
    const crewHint = page.locator("#ac-flight-crew-hint");
    await expect(crewHint).toBeVisible();
    await expect(crewHint.locator(".td-connector")).toBeHidden();
    await expectZeroDanglingConnectors(page, "#ac-flight-crew-hint");

    // Manual FLIGHT # / GATE / RON / ETA fields remain editable & manual ↻ tap fires calm toast with 0 /api/flight calls
    await page.fill("#page-overview .ac-field-flight input", "wn412");
    await page.fill("#page-overview .ac-field-gate input", "b14");
    await page.fill("#page-overview .ac-field-ron input", "ron");
    await page.fill("#page-overview .ac-field-eta input", "22:35");
    await page.locator("#page-overview .ac-field-eta input").blur();

    await page.click("#page-overview .btn-icon-refresh");
    await expect(page.locator("#downlock-toast")).toContainText(
      "CREW QR REQUIRED FOR LIVE FLIGHT DATA"
    );
    expect(flightApiHits).toBe(0);

    // Manually assign long fleet "737-MAX 9" -> switches to plain borderless/caretless matched display
    await fleetBtn.click();
    await page.locator(".modal-box .fleet-pill-btn", { hasText: "737-MAX 9" }).click();
    await expect(fleetBtn).toHaveText("737-MAX 9");
    await expect(fleetBtn).toHaveClass(/is-matched/);

    // Preserve Queue #8–#13 AIRCRAFT OVERVIEW invariants (zero legacy 1/3 UNDO button, fixed TOOL BAR timers-anchor, headerless NOTEPAD)
    await expect(page.locator("#page-overview .btn-undo-ac")).toHaveCount(0);
    await expect(page.locator('#page-overview [data-slot="timers-anchor"]')).toHaveCount(1);
    await expect(page.locator("#page-overview .notepad-title")).toHaveCount(0);

    // 3. Q14.2: Verify matched FLEET TYPE styling across DARK, LIGHT (Samsung lock), and STEALTH OLED themes
    for (const theme of ["LIGHT", "STEALTH", "DARK"] as const) {
      await page.click("#rail-btn-profile");
      await page.locator("#page-profile button", { hasText: new RegExp(`^${theme}$`) }).click();
      await page.locator(".rail-ac-btn", { hasText: "N200RJ" }).click();

      const styles = await page.evaluate(() => {
        const btn = document.querySelector<HTMLElement>("#btn-ac-identity-fleet")!;
        const cs = getComputedStyle(btn);
        const rootCs = getComputedStyle(document.documentElement);
        return {
          borderTopColor: cs.borderTopColor,
          bg: cs.backgroundColor,
          color: cs.color,
          themeAttr: document.documentElement.dataset.theme ?? "dark",
          colorScheme: rootCs.colorScheme
        };
      });
      expect(styles.borderTopColor).toBe("rgba(0, 0, 0, 0)");
      expect(styles.bg).toBe("rgba(0, 0, 0, 0)");
      if (theme === "LIGHT") {
        expect(styles.themeAttr).toBe("light");
        expect(styles.colorScheme).toContain("light");
      }
      if (theme === "STEALTH") {
        expect(styles.themeAttr).toBe("stealth");
      }
    }

    // Confirm matched FLEET TYPE remains clickable (never uneditable) even without border or ▾ caret
    await fleetBtn.click();
    await expect(page.locator(".modal-title")).toContainText("SELECT AIRCRAFT FLEET");
    await page.click(".modal-close-x");

    // 4. Q14.2: Multi-viewport Primary vs Flags geometry across 360x800, 390x844, 844x390, and 834x1194
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouch44(fleetBtn, `fleet@${vp.name}`);
      await expectTouch44(page.locator("#page-overview .etops-flag"), `etops@${vp.name}`);
      await expectTouch44(page.locator("#btn-ac-area-flag"), `area@${vp.name}`);
      await expectTouch44(page.locator("#btn-ac-board-status"), `status@${vp.name}`);

      const geom = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
        const primary = document
          .querySelector<HTMLElement>("#page-overview .ac-identity-primary")!
          .getBoundingClientRect();
        const tail = document
          .querySelector<HTMLElement>("#page-overview .ac-identity-tail")!
          .getBoundingClientRect();
        const fleetEl = document.querySelector<HTMLElement>("#btn-ac-identity-fleet")!;
        const fleet = fleetEl.getBoundingClientRect();
        const flagsEl = document.querySelector<HTMLElement>("#page-overview .ac-identity-flags")!;
        const flags = flagsEl.getBoundingClientRect();
        const flagMids = Array.from(flagsEl.children).map((c) => {
          const r = c.getBoundingClientRect();
          return (r.top + r.bottom) / 2;
        });
        const flagsDeltaY = Math.max(...flagMids) - Math.min(...flagMids);
        return {
          overflow,
          primary,
          tail,
          fleet,
          fleetClipped: fleetEl.scrollWidth > fleetEl.clientWidth + 1,
          flags,
          flagsDeltaY
        };
      });

      expect(geom.overflow, `zero overflow @ ${vp.name}`).toBe(false);
      expect(geom.fleetClipped, `zero fleet clipping @ ${vp.name}`).toBe(false);
      expect(
        Math.abs((geom.tail.top + geom.tail.bottom) / 2 - (geom.fleet.top + geom.fleet.bottom) / 2),
        `tail + fleet single row @ ${vp.name}`
      ).toBeLessThanOrEqual(6);
      expect(geom.flagsDeltaY, `3 flags single row @ ${vp.name}`).toBeLessThanOrEqual(6);

      if (vp.narrow) {
        expect(geom.flags.top, `portrait Row 2 below Row 1 @ ${vp.name}`).toBeGreaterThanOrEqual(
          geom.primary.bottom - 2
        );
      } else {
        const primaryMid = (geom.primary.top + geom.primary.bottom) / 2;
        const flagsMid = (geom.flags.top + geom.flags.bottom) / 2;
        expect(
          Math.abs(primaryMid - flagsMid),
          `wide display 1-row Identity Bar @ ${vp.name}`
        ).toBeLessThanOrEqual(10);
      }
    }

    // 5. Q14.1: Wait for SW precache, go Full Offline (Airplane Mode), test LINE/HGR toggle & lazy AIRCRAFT STATUS MODAL
    await page.setViewportSize({ width: 360, height: 800 });
    await waitForServiceWorkerController(page);
    await context.setOffline(true);

    const areaBtn = page.locator("#btn-ac-area-flag");
    await expect(areaBtn).toHaveText("LINE");
    await areaBtn.click();
    await expect(areaBtn).toHaveText("HGR");
    await areaBtn.click();
    await expect(areaBtn).toHaveText("LINE");

    const boardStatusBtn = page.locator("#btn-ac-board-status");
    await expect(boardStatusBtn).toHaveText("STATUS");

    // Short tap (< 700ms) MUST NOT open AIRCRAFT STATUS MODAL
    await performPointerHold(page, boardStatusBtn, 200);
    await expect(page.locator('[data-modal-id="modal-aircraft-status"]')).toHaveCount(0);
    await expect(page.locator("#downlock-toast")).toContainText("PRESS & HOLD TO CHANGE STATUS");

    // 820ms hold opens Workbox-precached AIRCRAFT STATUS MODAL in Airplane Mode
    await performPointerHold(page, boardStatusBtn, 820);
    const statusModal = page.locator('[data-modal-id="modal-aircraft-status"]');
    await expect(statusModal).toBeVisible();
    await statusModal.locator('[data-status-choice="HELP"]').click();
    await statusModal.locator("#inp-ac-status-reason").fill("TUG / GSE");
    await expect(statusModal.locator("#inp-ac-status-reason")).toHaveValue("TUG / GSE");
    await statusModal.locator("#btn-ac-status-save").click();
    await expect(statusModal).toBeHidden();
    await expect(boardStatusBtn).toContainText("HELP");
    await expect(boardStatusBtn).toHaveClass(/is-help/);

    // Re-open, type 20-char custom reason, switch back to GREEN / NORMAL -> auto-clears reason & restores quiet STATUS
    await performPointerHold(page, boardStatusBtn, 820);
    await expect(statusModal).toBeVisible();
    await statusModal.locator("#inp-ac-status-reason").fill("NEED AFT JACK STANDS");
    await statusModal.locator('[data-status-choice="GREEN"]').click();
    await expect(statusModal.locator("#inp-ac-status-reason")).toHaveValue("");
    await expect(statusModal.locator("#inp-ac-status-reason")).toBeDisabled();
    await statusModal.locator("#btn-ac-status-save").click();
    await expect(statusModal).toBeHidden();
    await expect(boardStatusBtn).toHaveText("STATUS");
    await expect(boardStatusBtn).toHaveClass(/is-green/);

    await context.setOffline(false);
    expect(pageErrors).toEqual([]);
  });

  test(
    "Q14.1: Self-Assembling HOME -> SHIFT BOARD (LIVE BOARD | BOARD PHOTO), LINE/HGR OTS->HELP->GREEN sorting, <=480px STATUS DETAIL MODAL, and Airplane Mode IndexedDB cache",
    { tag: "@smoke" },
    async ({ page, context }) => {
      const now = Date.now();
      await page.addInitScript(() => {
        class MockPassiveRoomWs {
          static OPEN = 1;
          readyState = 1;
          onopen: (() => void) | null = null;
          onmessage: ((ev: { data: string }) => void) | null = null;
          onerror: (() => void) | null = null;
          onclose: (() => void) | null = null;
          constructor() {
            setTimeout(() => this.onopen?.(), 10);
          }
          send(): void {}
          close(): void {
            this.readyState = 3;
          }
        }
        (window as unknown as Record<string, unknown>).WebSocket = MockPassiveRoomWs;
      });

      await context.route("**/api/faa-shard/**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: "{}"
        });
      });

      await context.route("**/api/aircraft/sync**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ aircraft: null, crewCount: 1 })
        });
      });

      await context.route("**/api/crew/unlock", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            crewToken: "dl_q14_live_token.sig",
            groupId: "GRP_Q14",
            isGrace: false,
            graceExpiresAt: null
          })
        });
      });

      await context.route("**/api/room/status**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ statuses: {}, stationLobbies: [] })
        });
      });

      await context.route("**/api/room/ws-ticket", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            ticket: "GRP_Q14.0123456789abcdef0123456789abcdef"
          })
        });
      });

      await context.route("**/api/flight**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            flight: "AA1420",
            gate: "C19",
            eta: "21:45",
            status: "EN ROUTE"
          })
        });
      });

      await context.route("**/api/aircraft/join", async (route) => {
        const body = JSON.parse(route.request().postData() || "{}") as {
          aircraft?: Record<string, unknown>;
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ aircraft: body.aircraft ?? {}, crewCount: 1 })
        });
      });

      await context.route("**/api/aircraft/update", async (route) => {
        const body = JSON.parse(route.request().postData() || "{}") as {
          patch?: Record<string, unknown>;
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, aircraft: body.patch ?? {} })
        });
      });

      const mkRow = (
        tail: string,
        fleet: string,
        area: "LINE" | "HGR",
        status: "GREEN" | "HELP" | "OTS",
        statusReason: string,
        statusUpdatedBy: string,
        ageMs: number,
        gate: string,
        ron: string,
        eta: string,
        crewNames: readonly string[]
      ) => ({
        tail,
        stationIcao: "KDAL",
        fleet,
        area,
        status,
        statusReason,
        statusUpdatedBy,
        statusUpdatedAt: now - ageMs,
        gate,
        ron,
        eta,
        crewNames,
        crewCount: crewNames.length,
        lastActionAt: now - ageMs
      });

      await context.route("**/api/aircraft/board**", async (route) => {
        await route.fulfill({
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "private, no-store"
          },
          body: JSON.stringify({
            stationIcao: "KDAL",
            serverNow: now,
            aircraft: [
              mkRow(
                "N1004WN",
                "737-800",
                "LINE",
                "GREEN",
                "",
                "SMITH J",
                120_000,
                "12",
                "",
                "21:10",
                ["SMITH J"]
              ),
              mkRow(
                "N702WN",
                "737-700",
                "LINE",
                "GREEN",
                "",
                "CLARK R",
                90_000,
                "8",
                "RON",
                "23:15",
                ["CLARK R"]
              ),
              mkRow(
                "N401AA",
                "737-MAX 8",
                "LINE",
                "HELP",
                "TUG / GSE",
                "BROWN J",
                60_000,
                "C19",
                "",
                "21:45",
                ["BROWN J", "JONES M", "CLARK R", "ADAMS T", "DAVIS K", "LEE S"]
              ),
              mkRow(
                "N505DL",
                "A321NEO",
                "LINE",
                "OTS",
                "HYD LEAK #2",
                "JONES M",
                30_000,
                "A4",
                "RON",
                "",
                ["JONES M", "LEE S"]
              ),
              mkRow(
                "N880UA",
                "737-900",
                "HGR",
                "HELP",
                "INSP / RII",
                "ADAMS T",
                45_000,
                "BAY 2",
                "RON",
                "",
                ["ADAMS T"]
              ),
              mkRow(
                "N999ST",
                "737-800",
                "LINE",
                "OTS",
                "STALE >6H",
                "OLD M",
                7 * 3600_000,
                "1",
                "",
                "",
                ["OLD M"]
              )
            ]
          })
        });
      });

      await installMockCamera(page);
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/");
      await unlockProfileWithBoeingFleets(page);

      // 1. Before Crew unlock: full-bleed LIVE BOARD | BOARD PHOTO starts collapsed; tapping LIVE BOARD expands calm unlock prompt
      await page.click("#rail-btn-home");
      await expect(page.locator("#shift-board-body")).toBeHidden();
      await page.click("#tab-shift-board-live");
      await expect(page.locator("#shift-board-body")).toBeVisible();
      await expectTouch44(page.locator("#tab-shift-board-live"), "LIVE BOARD tab");
      await expectTouch44(page.locator("#tab-shift-board-photo"), "BOARD PHOTO tab");
      await expect(page.locator("#live-board-unlock-prompt")).toBeVisible();
      await expectZeroDanglingConnectors(page, "#live-board-unlock-prompt");

      // BOARD PHOTO remains 100% offline/OPFS-capable without Crew QR (tab-scoped [ CAMERA ])
      await page.click("#tab-shift-board-photo");
      await page.click("#btn-shift-board-cam");
      const shutterBtn = page.locator(".cam-shutter-btn");
      await expect(shutterBtn).toBeVisible();
      await expect(shutterBtn).toBeEnabled();
      await shutterBtn.click();
      await expect(shutterBtn).toBeHidden();
      await expect(page.locator("#tab-shift-board-photo")).toHaveClass(/active/);
      await expect(page.locator(".shift-board-page-pill")).toHaveCount(1);

      // 2. Unlock Crew Access via CREW LOBBIES -> return to HOME -> switch to LIVE BOARD
      await page.click("#rail-btn-lobbies");
      await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
      await page.click("#btn-lobbies-unlock-code");
      await expect(page.locator("#btn-lobbies-switch-qr")).toBeVisible();

      await page.click("#rail-btn-home");
      await page.click("#tab-shift-board-live");
      await expect(page.locator("#live-board-sync-badge")).toHaveText(/^LIVE - \d{2}:\d{2}$/);
      await expect(page.locator("#live-board-panel .live-board-section")).toHaveCount(2);

      // Verify LINE (top) and HGR (bottom) sections, >6h N999ST pruned, and OTS -> HELP -> GREEN + numeric tail order
      const sections = await page
        .locator("#live-board-panel .live-board-section")
        .evaluateAll((els) =>
          els.map((el) => ({
            area: (el as HTMLElement).dataset.boardArea,
            tails: Array.from(el.querySelectorAll<HTMLElement>(".live-board-row")).map(
              (r) => r.dataset.tail
            )
          }))
        );
      expect(sections).toEqual([
        {
          area: "LINE",
          tails: ["N505DL", "N401AA", "N702WN", "N1004WN"]
        },
        {
          area: "HGR",
          tails: ["N880UA"]
        }
      ]);

      // 3. Compact display (<= 700px, 360x800): static 5-col grid + single-line crew "BROWN J, JONES M (6)" + centered → arrow + 0 right-edge status buttons (row tap opens AIRCRAFT OVERVIEW directly)
      const n401Row = page.locator('.live-board-row[data-tail="N401AA"]');
      await expect(n401Row.locator(".live-board-crew-box")).toHaveText("BROWN J, JONES M (6)");
      await expect(n401Row.locator('[data-col-key="gate"]')).toHaveText("C19");
      await expect(
        n401Row.locator('[data-col-key="gate"] .live-board-seam-arrow svg.gate-ron-arrow-svg')
      ).toBeVisible();
      await expect(n401Row.locator('[data-col-key="eta"]')).toHaveText("21:45");
      await expect(page.locator("#live-board-panel .live-board-status-btn")).toHaveCount(0);

      // Tapping anywhere on N401AA row opens AIRCRAFT OVERVIEW directly into Left Rail and triggers Crew-authenticated /api/flight
      await n401Row.locator(".live-board-open-btn").click();
      await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("N401AA");
      await expect(page.locator("#ac-flight-crew-hint")).toBeHidden();
      await expect(page.locator("#page-overview .ac-field-flight input")).toHaveValue("AA1420");

      // 4. Wide Display (> 700px: 844x390 & 834x1194): GATE / ETA columns + centered → data arrow + 0 right-edge status buttons
      await page.click("#rail-btn-home");
      await expect(page.locator("#btn-live-board-refresh")).toBeEnabled();
      for (const wideVp of [
        { width: 844, height: 390 },
        { width: 834, height: 1194 }
      ]) {
        await page.setViewportSize(wideVp);
        await expect(
          page.locator('#live-board-panel .live-board-head-cell[data-col-key="gate"]')
        ).toHaveText("GATE");
        await expect(n401Row.locator('[data-col-key="gate"]')).toHaveText("C19");
        await expect(n401Row.locator('[data-col-key="eta"]')).toHaveText("21:45");
        await expect(n401Row.locator(".live-board-status-btn")).toHaveCount(0);
      }

      // 5. Airplane Mode at 360x800: IndexedDB cached LIVE BOARD renders local 24h "OFFLINE - HH:MM"
      await page.setViewportSize({ width: 360, height: 800 });
      await waitForServiceWorkerController(page);
      await context.setOffline(true);
      await page.click("#btn-live-board-refresh");

      const syncBadge = page.locator("#live-board-sync-badge");
      await expect(syncBadge).toHaveClass(/is-offline/);
      await expect(syncBadge).toHaveText(/^OFFLINE - \d{2}:\d{2}$/);
      await expectZeroDanglingConnectors(page, "#live-board-sync-badge");
      await expect(page.locator("#live-board-panel .live-board-row")).toHaveCount(5);

      await context.setOffline(false);
    }
  );
});
