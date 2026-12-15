import { type Locator, type Page } from "@playwright/test";
import {
  computeBorderContrastRatio,
  computeContrastRatio,
  expect,
  holdElementWithMouse,
  installTypedWorkerApiMocks,
  test,
  type MockAircraftLeaveRequestDto,
  type MockAircraftLeaveResponseDto
} from "./helpers/q24-api-mocks";

const COMPACT_VIEWPORTS = [
  { label: "compact-360x800", width: 360, height: 800 },
  { label: "compact-390x844", width: 390, height: 844 },
  { label: "ipad-split-600x1194", width: 600, height: 1194 }
] as const;

const WIDE_VIEWPORTS = [
  { label: "wide-844x390", width: 844, height: 390 },
  { label: "wide-834x1194", width: 834, height: 1194 }
] as const;

const ALL_THEMES = ["dark", "light", "stealth"] as const;

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} boundingBox`).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(hasOverflow, `${label}: zero horizontal overflow`).toBe(false);
}

async function setThemeViaProfile(
  page: Page,
  theme: "dark" | "light" | "stealth"
): Promise<void> {
  await page.evaluate((nextTheme) => {
    document.documentElement.setAttribute("data-theme", nextTheme);
    document.body.setAttribute("data-theme", nextTheme);
    for (const anim of document.getAnimations()) {
      anim.finish();
    }
  }, theme);
}

async function installPassiveRoomSocketMock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    class Q27MockRoomSocket {
      public static readonly CONNECTING = 0;
      public static readonly OPEN = 1;
      public static readonly CLOSING = 2;
      public static readonly CLOSED = 3;
      public readyState = 0;
      public onopen: (() => void) | null = null;
      public onmessage: ((ev: { data: string }) => void) | null = null;
      public onerror: (() => void) | null = null;
      public onclose: ((ev: { code: number; reason: string }) => void) | null =
        null;

      public constructor() {
        setTimeout(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.onopen?.();
        }, 10);
      }

      public send(_data: string): void {}
      public close(code = 1000, reason = ""): void {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      }
    }
    (window as unknown as Record<string, unknown>).WebSocket =
      Q27MockRoomSocket;
  });
}

async function countLocalWorkHistoryEntries(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open("downlock_db_v1");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("work_history", "readonly");
          const countReq = tx.objectStore("work_history").count();
          countReq.onsuccess = () => {
            db.close();
            resolve(countReq.result);
          };
          countReq.onerror = () => {
            db.close();
            reject(countReq.error);
          };
        };
      })
  );
}

test.describe("DownLock HUD Build Queue #27 — REMOVE FROM RAIL (Local Tail Detach & Ghost-Turn Pruning)", () => {
  test("Q27.1–Q27.2: enforces zero LEFT RAIL [✕] buttons, 2-mode Blind-Reach layout & 3-theme WCAG AA contrast, short-tap/drag/offline HARD_BLOCK guards, Tier 2 5s UNDO spectator detach, Tier 3 Class 1 modal, and Ghost-Turn Typo Prune", async ({
    page,
    context
  }) => {
    test.setTimeout(60_000);
    const leaveCalls: {
      readonly req: MockAircraftLeaveRequestDto;
      readonly res: MockAircraftLeaveResponseDto;
    }[] = [];

    const now = Date.now();
    await installPassiveRoomSocketMock(page);
    await installTypedWorkerApiMocks(page, {
      crewToken: "dl_q27_session_token.sig",
      groupId: "GRP_Q27",
      enableLiveBoardMock: true,
      flightResponse: {
        status: 200,
        body: {
          flight: "WN1423",
          arrivalStation: "DAL",
          gate: "D1",
          eta: "12:36",
          status: "ON TIME"
        }
      },
      seedAircraftByTail: {
        N702WN: {
          turnId: "turn_ots_peer_1",
          tail: "N702WN",
          stationIcao: "KDAL",
          fleet: "737-800",
          etops: false,
          area: "LINE",
          boardStatus: "OTS",
          statusReason: "HYD LEAK #2",
          statusUpdatedBy: "JONES M",
          statusUpdatedAt: now - 15_000,
          gate: "D1",
          eta: "12:36",
          cowlDoorStates: { eng_1_fan: "open" },
          cowlDoorMeta: {
            eng_1_fan: {
              openedBy: "JONES M",
              updatedBy: "JONES M",
              updatedAt: now - 15_000
            }
          },
          loto: [],
          timers: [],
          notes: [],
          crewNames: ["JONES M"],
          crewCount: 2,
          otherPeerConnected: true,
          lastActionAt: now - 15_000,
          closed: false
        }
      },
      onAircraftLeave: (req, res) => {
        leaveCalls.push({ req, res });
      }
    });

    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");

    // Unlock PROFILE & Crew Access
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-lobbies-switch-qr")).toBeVisible();

    // Open an anchor tail N100AA so exact LEFT RAIL slot restoration can be verified
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N100AA");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N100AA"
    );

    const removeBtn = page.locator("#btn-ac-remove-rail");
    const closeoutBtn = page.locator("#btn-ac-closeout");

    // 1. Verify 2-Mode Layout, >= 44px targets, zero LEFT RAIL [✕] buttons & 3-theme WCAG AA contrast across all 5 viewports
    for (const vp of WIDE_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await removeBtn.scrollIntoViewIfNeeded();
      await expectTouch44(removeBtn, `REMOVE FROM RAIL @ ${vp.label}`);
      await expectTouch44(closeoutBtn, `CLOSE OUT @ ${vp.label}`);
      const rBox = (await removeBtn.boundingBox())!;
      const cBox = (await closeoutBtn.boundingBox())!;
      expect(
        cBox.x - (rBox.x + rBox.width),
        `Wide ${vp.label}: REMOVE left of CLOSE OUT with >= 8px gap`
      ).toBeGreaterThanOrEqual(7.5);
      expect(Math.abs(rBox.y - cBox.y)).toBeLessThanOrEqual(2);
      await expect(page.locator("#rail-ac-list .rail-ac-btn button")).toHaveCount(0);
      await expect(page.locator("#rail-ac-list")).not.toContainText("✕");
      await expectNoOverflow(page, `OVERVIEW@${vp.label}`);
    }

    for (const vp of COMPACT_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await removeBtn.scrollIntoViewIfNeeded();
      await expectTouch44(removeBtn, `REMOVE FROM RAIL @ ${vp.label}`);
      await expectTouch44(closeoutBtn, `CLOSE OUT @ ${vp.label}`);
      const rBox = (await removeBtn.boundingBox())!;
      const cBox = (await closeoutBtn.boundingBox())!;
      expect(
        rBox.y - (cBox.y + cBox.height),
        `Compact ${vp.label}: REMOVE stacked below CLOSE OUT with >= 8px gap`
      ).toBeGreaterThanOrEqual(7.5);
      await expect(page.locator("#rail-ac-list .rail-ac-btn button")).toHaveCount(0);
      await expect(page.locator("#rail-ac-list")).not.toContainText("✕");
      await expectNoOverflow(page, `OVERVIEW@${vp.label}`);
    }

    for (const theme of ALL_THEMES) {
      await setThemeViaProfile(page, theme);
      const textCr = await computeContrastRatio(page, "#btn-ac-remove-rail");
      const borderCr = await computeBorderContrastRatio(
        page,
        "#btn-ac-remove-rail"
      );
      expect(textCr, `idle text contrast @ ${theme}`).toBeGreaterThanOrEqual(4.5);
      expect(borderCr, `idle border contrast @ ${theme}`).toBeGreaterThanOrEqual(3.0);
    }
    await setThemeViaProfile(page, "dark");
    await page.setViewportSize({ width: 834, height: 1194 });

    // 2. Short-tap (< 700ms) cue & mid-hold (> 12px) drag cancel
    await holdElementWithMouse(page, removeBtn, 200);
    await expect(page.locator("#downlock-toast")).toContainText(
      "PRESS & HOLD TO REMOVE"
    );
    await expect(page.locator("#rail-ac-list .rail-ac-btn")).toHaveCount(1);

    await removeBtn.scrollIntoViewIfNeeded();
    const dragBox = (await removeBtn.boundingBox())!;
    await page.mouse.move(
      dragBox.x + dragBox.width / 2,
      dragBox.y + dragBox.height / 2
    );
    await page.mouse.down();
    await page.waitForTimeout(180);
    await page.mouse.move(
      dragBox.x + dragBox.width / 2 + 24,
      dragBox.y + dragBox.height / 2
    );
    await page.waitForTimeout(650);
    await page.mouse.up();
    await expect(page.locator("#downlock-undo-toast-host")).toBeHidden();
    await expect(page.locator("#rail-ac-list .rail-ac-btn")).toHaveCount(1);

    // 3. Offline tail with 1 open LOTO item -> HARD_BLOCK (aria-disabled="true") across all 3 themes
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "LOTO" })
      .click();
    await page.click(".btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P18-2 B5");
    await page.fill("#loto-desc-input", "WX RADAR");
    await page.click("#btn-loto-save");
    await page.click("#page-loto .btn-back-ov");

    await context.setOffline(true);
    await expect(removeBtn).toHaveAttribute("aria-disabled", "true");
    for (const theme of ALL_THEMES) {
      await setThemeViaProfile(page, theme);
      const blockedTextCr = await computeContrastRatio(
        page,
        "#btn-ac-remove-rail"
      );
      const blockedBorderCr = await computeBorderContrastRatio(
        page,
        "#btn-ac-remove-rail"
      );
      expect(
        blockedTextCr,
        `HARD_BLOCK text contrast @ ${theme}`
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        blockedBorderCr,
        `HARD_BLOCK border contrast @ ${theme}`
      ).toBeGreaterThanOrEqual(3.0);
    }
    await setThemeViaProfile(page, "dark");

    await holdElementWithMouse(page, removeBtn, 120);
    await expect(page.locator("#downlock-toast")).toContainText(
      "RESOLVE OPEN ITEMS OR SYNC FIRST"
    );
    await holdElementWithMouse(page, removeBtn, 820);
    await expect(page.locator("#downlock-toast")).toContainText(
      "RESOLVE OPEN ITEMS OR SYNC FIRST"
    );
    await expect(page.locator("#rail-ac-list .rail-ac-btn")).toHaveCount(1);
    await context.setOffline(false);

    // 4. Tier 2 Clean Crew Spectator: open OTS coworker tail N702WN from LIVE BOARD alongside N303CC
    await page.click("#rail-btn-home");
    await page.click("#tab-shift-board-live");
    await expect(
      page.locator('#live-board-panel .live-board-row[data-tail="N702WN"]')
    ).toBeVisible();
    await page
      .locator(
        '#live-board-panel .live-board-row[data-tail="N702WN"] .live-board-open-btn'
      )
      .click();
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N702WN"
    );

    // Add a 3rd tab N303CC so N702WN sits in middle slot (index 1: [N100AA, N702WN, N303CC])
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N303CC");
    await page.click("#btn-home-add-ac");
    await page
      .locator("#rail-ac-list .rail-ac-btn", { hasText: "N702WN" })
      .click();

    await expect(closeoutBtn).toHaveClass(/blocked/);
    await expect(removeBtn).not.toHaveAttribute("aria-disabled", "true");

    // 700ms hold -> hides N702WN, routes to HOME, shows right-of-rail 5s UNDO pill without flushing on HOME redirect
    await holdElementWithMouse(page, removeBtn, 780);
    await expect(page.locator("#page-home")).toBeVisible();
    await expect(page.locator("#rail-ac-list .rail-ac-tail")).toHaveText([
      "N100AA",
      "N303CC"
    ]);

    const undoPill = page.locator("#downlock-undo-toast");
    await expect(undoPill).toBeVisible();
    await expect(undoPill).toContainText("REMOVING •");
    await expect(undoPill).toContainText("N702WN — RAIL");
    const railRect = (await page.locator(".left-rail").boundingBox())!;
    const toastRect = (await undoPill.boundingBox())!;
    expect(toastRect.x).toBeGreaterThanOrEqual(railRect.x + railRect.width);

    // Tap [↩ UNDO] -> restores exact middle slot [N100AA, N702WN, N303CC] & returns to AIRCRAFT OVERVIEW without /api/aircraft/leave
    await page.click("#btn-global-undo-toast");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N702WN"
    );
    await expect(page.locator("#rail-ac-list .rail-ac-tail")).toHaveText([
      "N100AA",
      "N702WN",
      "N303CC"
    ]);
    expect(leaveCalls).toHaveLength(0);

    // Hold again -> re-tap N702WN on LIVE BOARD during 5s window -> cancels pending removal cleanly
    await holdElementWithMouse(page, removeBtn, 780);
    await expect(page.locator("#page-home")).toBeVisible();
    await expect(undoPill).toBeVisible();
    await page
      .locator(
        '#live-board-panel .live-board-row[data-tail="N702WN"] .live-board-open-btn'
      )
      .click();
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N702WN"
    );
    await expect(page.locator("#downlock-undo-toast-host")).toBeHidden();
    expect(leaveCalls).toHaveLength(0);

    // Hold again + wait 5s commit -> fires /api/aircraft/leave once, leaves LIVE BOARD OTS row intact, persists across reload, 0 work history
    await holdElementWithMouse(page, removeBtn, 780);
    await expect
      .poll(() => leaveCalls.length, { timeout: 7_500 })
      .toBe(1);
    expect(leaveCalls[0]!.req.tail).toBe("N702WN");
    expect(leaveCalls[0]!.res.action).toBe("detached");
    await expect(
      page.locator('#live-board-panel .live-board-row[data-tail="N702WN"]')
    ).toBeVisible();
    expect(await countLocalWorkHistoryEntries(page)).toBe(0);

    await page.reload();
    await expect(page.locator("#rail-ac-list .rail-ac-tail")).toHaveText([
      "N100AA",
      "N303CC"
    ]);

    // 5. Tier 3 Class 1 Confirmation Modal (2 notes + 1 timer on N303CC)
    await page
      .locator("#rail-ac-list .rail-ac-btn", { hasText: "N303CC" })
      .click();
    const noteInput = page.locator(
      "#page-overview .notepad-composer-row input[type='text']"
    );
    const noteAddBtn = page.locator("#page-overview .notepad-add-btn");
    await noteInput.fill("CHECK IDG OIL");
    await noteAddBtn.click();
    await noteInput.fill("TORQUE B-NUT");
    await noteAddBtn.click();

    await page.click("#btn-ac-timers");
    await page.fill("#timer-input-mm", "10");
    await page.fill("#timer-input-desc", "SEALANT CURE");
    await page.click("#btn-timer-add");
    await page.click("#btn-timers-modal-close");

    await holdElementWithMouse(page, removeBtn, 780);
    const tier3Modal = page.locator(
      '[data-modal-id="modal_remove_from_rail_confirm"]'
    );
    await expect(tier3Modal).toBeVisible();
    await expect(tier3Modal).toContainText("REMOVE N303CC FROM RAIL?");
    await expect(tier3Modal).toContainText("2 NOTES");
    await expect(tier3Modal).toContainText("1 TIMER");
    await expect(tier3Modal).not.toContainText("OPFS");

    // closeOnBackdrop: false -> clicking overlay corner keeps modal open
    await tier3Modal.click({ position: { x: 4, y: 4 } });
    await expect(tier3Modal).toBeVisible();

    // Tab focus trap inside modal-box & Blind-Reach polarity ([CANCEL] left | [REMOVE FROM RAIL] right)
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const focusInsideModal = await page.evaluate(() =>
      Boolean(
        document
          .querySelector('[data-modal-id="modal_remove_from_rail_confirm"] .modal-box')
          ?.contains(document.activeElement)
      )
    );
    expect(focusInsideModal).toBe(true);

    const cancelBtn = tier3Modal.locator("#btn-remove-rail-cancel");
    const confirmBtn = tier3Modal.locator("#btn-remove-rail-confirm");
    const cancelBox = (await cancelBtn.boundingBox())!;
    const confirmBox = (await confirmBtn.boundingBox())!;
    expect(cancelBox.x + cancelBox.width).toBeLessThanOrEqual(confirmBox.x);

    await cancelBtn.click();
    await expect(tier3Modal).toHaveCount(0);
    await expect(
      page.locator("#rail-ac-list .rail-ac-btn", { hasText: "N303CC" })
    ).toHaveCount(1);

    await holdElementWithMouse(page, removeBtn, 780);
    await expect(tier3Modal).toBeVisible();
    await confirmBtn.click();
    await expect
      .poll(() => leaveCalls.length, { timeout: 4_000 })
      .toBe(2);
    expect(leaveCalls[1]!.req.tail).toBe("N303CC");
    await expect(
      page.locator("#rail-ac-list .rail-ac-btn", { hasText: "N303CC" })
    ).toHaveCount(0);
    expect(await countLocalWorkHistoryEntries(page)).toBe(0);

    // 6. Ghost-Turn Typo Prune (N8918Q, sole peer, empty -> pruned_empty_turn clears BOTH LEFT RAIL & LIVE BOARD)
    await page.click("#rail-btn-home");
    if (
      (await page.locator("#shift-board-body").isHidden()) ||
      !(await page
        .locator("#tab-shift-board-live")
        .evaluate((el) => el.classList.contains("active")))
    ) {
      await page.click("#tab-shift-board-live");
    }
    await page.fill("#home-tail-input", "N8918Q");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N8918Q"
    );
    await page.click("#rail-btn-home");
    await expect(
      page.locator('#live-board-panel .live-board-row[data-tail="N8918Q"]')
    ).toBeVisible();
    await page
      .locator("#rail-ac-list .rail-ac-btn", { hasText: "N8918Q" })
      .click();

    await holdElementWithMouse(page, removeBtn, 780);
    await expect(page.locator("#page-home")).toBeVisible();
    await expect
      .poll(() => leaveCalls.length, { timeout: 7_500 })
      .toBe(3);
    expect(leaveCalls[2]!.req.tail).toBe("N8918Q");
    expect(leaveCalls[2]!.res.action).toBe("pruned_empty_turn");

    await expect(
      page.locator("#rail-ac-list .rail-ac-btn", { hasText: "N8918Q" })
    ).toHaveCount(0);
    await expect(
      page.locator('#live-board-panel .live-board-row[data-tail="N8918Q"]')
    ).toHaveCount(0);
    expect(await countLocalWorkHistoryEntries(page)).toBe(0);
  });
});
