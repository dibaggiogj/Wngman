import { type Locator, type Page } from "@playwright/test";
import { expect, holdElementWithMouse, test } from "./helpers/q24-api-mocks";
import { installMockSpeechAndHardware } from "./helpers/q12-voice-mocks";
import { buildQ16gCompanyPackZipBuffer, importPackViaProfile } from "./helpers/q16g-pack-fixtures";

const TIERS = [
  { name: "tier1-384x744", width: 384, height: 744 },
  { name: "tier2-598x603", width: 598, height: 603 },
  { name: "tier3-747x384", width: 747, height: 384 },
  { name: "tier4-1191x607", width: 1191, height: 607 }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

async function setTheme(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.body.setAttribute("data-theme", t);
  }, theme);
}

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.width, `${label} width >= 44`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function mockQ40cApis(page: Page): Promise<void> {
  await page.route("**/api/**", async (route) => {
    const url = route.request().url();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

    if (url.includes("/api/faa-shard/")) return json({});
    if (url.includes("/api/crew/unlock")) {
      return json({
        ok: true,
        crewToken: "dl_q40c_sess.sig",
        inviteToken: "dl_q40c_inv.sig",
        groupId: "GRP_Q40C",
        version: 1,
        isGrace: false,
        graceExpiresAt: null
      });
    }
    if (url.includes("/api/flight")) {
      return json({
        tail: "N8710M",
        flight: "WN1420",
        arrivalStation: "DFW",
        gate: "C10",
        eta: "21:45",
        status: "PARKED / MANUAL",
        fleet: "737-MAX 8"
      });
    }
    if (url.includes("/api/aircraft/board")) {
      const now = Date.now();
      return json({
        stationIcao: "KDFW",
        serverNow: now,
        aircraft: [
          {
            tail: "N8710M",
            turnId: "turn_8710",
            stationIcao: "KDFW",
            fleet: "737-MAX 8",
            etops: true,
            area: "LINE",
            status: "OTS",
            statusReason: "Waiting on #2 starter valve",
            statusUpdatedBy: "SMITH J",
            statusUpdatedAt: now - 120_000,
            flight: "WN1420",
            gate: "10",
            ron: "RON 6C",
            eta: "21:45",
            crewNames: ["SMITH J"],
            crewCount: 1,
            lastActionAt: now - 60_000
          },
          {
            tail: "N8713M",
            turnId: "turn_8713",
            stationIcao: "KDFW",
            fleet: "737-800",
            etops: false,
            area: "LINE",
            status: "HELP",
            statusReason: "Need extra hand on hydraulic service",
            statusUpdatedBy: "CLARK R",
            statusUpdatedAt: now - 90_000,
            flight: "WN411",
            gate: "C45",
            ron: "",
            eta: "22:10",
            crewNames: ["CLARK R"],
            crewCount: 1,
            lastActionAt: now - 90_000
          },
          {
            tail: "N737SW",
            turnId: "turn_737",
            stationIcao: "KDFW",
            fleet: "737-800",
            etops: false,
            area: "LINE",
            status: "GREEN",
            statusReason: "",
            statusUpdatedBy: "ADAMS T",
            statusUpdatedAt: now - 75_000,
            flight: "WN902",
            gate: "51",
            ron: "B7",
            eta: "23:05",
            crewNames: ["ADAMS T"],
            crewCount: 1,
            lastActionAt: now - 75_000
          }
        ]
      });
    }
    if (url.includes("/api/room/status")) {
      return json({
        statuses: { "lobby:KDFW:TEST LOBBY": { crewCount: 2, voiceCount: 0, lastMsgTs: 0 } },
        stationLobbies: [
          {
            roomId: "lobby:KDFW:TEST LOBBY",
            lobbyName: "TEST LOBBY",
            crewCount: 2,
            voiceCount: 0,
            lastMsgTs: 0
          }
        ]
      });
    }
    if (url.includes("/api/room/ws-ticket")) {
      return json({ ok: true, ticket: "GRP_Q40C.0123456789abcdef0123456789abcdef" });
    }
    return json({ ok: true });
  });
}

test.describe("Queue #40C — Post-#40B Final Cross-Viewport Mechanic UI Polish (Items #1–#11)", () => {
  test("Q40C.1 (Items #1–#8): LIVE BOARD retired status buttons & reduced-motion bars, centered Gate -> RON arrow, Wide Desktop HOME spine, ADD AIRCRAFT solo vs. COMPANY/OTHER CARRIERS, Overview left-aligned STA/ETA, Landscape Left Rail A/C dropdown, CREW LOBBIES <560px 2-row header, and CREW COMMS <=480px centered LIVE/OFFLINE", async ({
    page
  }) => {
    await installMockSpeechAndHardware(page);
    await mockQ40cApis(page);

    await page.setViewportSize({ width: 1191, height: 607 });
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdfw");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.getByRole("button", { name: "737-MAX 8", exact: true }).click();
    await page.click("#btn-carrier-filter-dropdown");
    await page.locator(".oem-acc-body button", { hasText: "(WN)" }).click();
    await page.click("#btn-carrier-filter-dropdown");

    // Item #7: CREW LOBBIES shortened headers & responsive 2-row button layout (< 560px workspace)
    await page.click("#rail-btn-lobbies");
    await expect(page.locator("#page-lobbies .lobbies-page-header h1")).toHaveText("CREW LOBBIES");
    await page.fill("#inp-lobbies-backup-code", "DL-2026-RAMP");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#page-lobbies .lobby-section h2").nth(1)).toHaveText("ACTIVE");

    const wideSingleRow = await page.evaluate(() => {
      const h1 = document.querySelector<HTMLElement>("#page-lobbies .lobbies-page-header h1")!;
      const qr = document.querySelector<HTMLElement>("#page-lobbies .lobbies-qr-actions")!;
      const icons = document.querySelector<HTMLElement>("#page-lobbies .lobbies-top-icons")!;
      const [rH, rQ, rI] = [h1, qr, icons].map((el) => el.getBoundingClientRect());
      return (
        h1.scrollWidth <= h1.clientWidth + 1 &&
        Math.abs((rH!.top + rH!.bottom) / 2 - (rQ!.top + rQ!.bottom) / 2) <= 10 &&
        Math.abs((rH!.top + rH!.bottom) / 2 - (rI!.top + rI!.bottom) / 2) <= 10
      );
    });
    expect(wideSingleRow).toBe(true);

    for (const vp of [
      { width: 598, height: 603 },
      { width: 384, height: 744 }
    ]) {
      await page.setViewportSize(vp);
      const twoRowStats = await page.evaluate(() => {
        const h1 = document.querySelector<HTMLElement>("#page-lobbies .lobbies-page-header h1")!;
        const [rH, rRef, rGuide, rShare, rScan] = [
          h1,
          document.getElementById("btn-lobbies-refresh")!,
          document.getElementById("btn-lobbies-guide")!,
          document.getElementById("btn-lobbies-share-crew-qr")!,
          document.getElementById("btn-lobbies-switch-qr")!
        ].map((el) => el.getBoundingClientRect());
        return {
          titleTruncated: h1.scrollWidth > h1.clientWidth + 1,
          row1Aligned: Math.abs((rH!.top + rH!.bottom) / 2 - (rRef!.top + rRef!.bottom) / 2) <= 10,
          refreshLeftOfGuide: rRef!.right <= rGuide!.left + 2,
          row2BelowRow1: rShare!.top >= rH!.bottom - 2,
          equalHalfCols:
            Math.abs(rShare!.width - rScan!.width) <= 2 && Math.abs(rShare!.top - rScan!.top) <= 2
        };
      });
      expect(twoRowStats, `CREW LOBBIES 2-row @ ${vp.width}x${vp.height}`).toEqual({
        titleTruncated: false,
        row1Aligned: true,
        refreshLeftOfGuide: true,
        row2BelowRow1: true,
        equalHalfCols: true
      });
      await expectNoOverflow(page, `CREW LOBBIES @ ${vp.width}x${vp.height}`);
    }

    // Item #8: CREW COMMS <= 480px (384x744) centered LIVE / OFFLINE without clipping TEST LOBBY
    await page.locator(".lobby-card", { hasText: "TEST LOBBY" }).click();
    await expect(page.locator("#page-comms")).toBeVisible();
    const commsCenter = await page.evaluate(() => {
      const back = document.getElementById("btn-comms-back-leave")!;
      const primary = back.querySelector<HTMLElement>(".comms-back-primary")!;
      const [rBack, rPill, rPings] = [
        back,
        document.getElementById("comms-conn-pill")!,
        document.getElementById("btn-comms-quick-pings-toggle")!
      ].map((el) => el.getBoundingClientRect());
      return {
        primaryText: primary.textContent?.trim(),
        primaryClipped: primary.scrollWidth > primary.clientWidth + 1,
        centerDelta: Math.abs((rPill!.left + rPill!.right) / 2 - (rBack!.right + rPings!.left) / 2),
        clearOfPings: rPings!.left - rPill!.right
      };
    });
    expect(commsCenter.primaryText).toBe("TEST LOBBY");
    expect(commsCenter.primaryClipped).toBe(false);
    expect(commsCenter.centerDelta).toBeLessThanOrEqual(6);
    expect(commsCenter.clearOfPings).toBeGreaterThanOrEqual(6);

    // Items #1 & #2: LIVE BOARD retired right-edge buttons, centered Gate -> RON data arrow, 4 tiers x 3 themes
    await page.click("#rail-btn-home");
    await page.click("#tab-shift-board-live");
    await expect(page.locator(".live-board-row")).toHaveCount(3);
    await expect(page.locator(".live-board-status-btn")).toHaveCount(0);

    for (const tier of TIERS) {
      await page.setViewportSize({ width: tier.width, height: tier.height });
      for (const theme of THEMES) {
        await setTheme(page, theme);
        await expectNoOverflow(page, `HOME ${tier.name} ${theme}`);
      }
      const arrowAlign = await page.evaluate(() => {
        const hdrArrow = document.querySelector<HTMLElement>(
          ".live-board-head-cell .live-board-seam-arrow"
        )!;
        const hdrX =
          (hdrArrow.getBoundingClientRect().left + hdrArrow.getBoundingClientRect().right) / 2;
        const rowArrows = Array.from(
          document.querySelectorAll<HTMLElement>(".live-board-row .live-board-seam-arrow")
        );
        const maxDx = rowArrows.reduce((m, el) => {
          const r = el.getBoundingClientRect();
          return Math.max(m, Math.abs((r.left + r.right) / 2 - hdrX));
        }, 0);
        const ronBorders = Array.from(
          document.querySelectorAll<HTMLElement>(".live-board-cell.is-col-ron")
        ).map((el) => parseFloat(getComputedStyle(el).borderLeftWidth || "0"));
        return { count: rowArrows.length, maxDx, maxRonBorder: Math.max(...ronBorders) };
      });
      expect(arrowAlign.count).toBe(3);
      expect(arrowAlign.maxDx).toBeLessThanOrEqual(1.5);
      expect(arrowAlign.maxRonBorder).toBe(0);
    }
    await setTheme(page, "dark");

    await page.emulateMedia({ reducedMotion: "reduce" });
    const reducedBars = await page.evaluate(() => {
      const ots = getComputedStyle(
        document.querySelector('.live-board-row[data-tail="N8710M"]')!,
        "::before"
      );
      const help = getComputedStyle(
        document.querySelector('.live-board-row[data-tail="N8713M"]')!,
        "::before"
      );
      return {
        otsBg: ots.backgroundImage,
        helpBg: help.backgroundImage,
        helpAnim: help.animationName
      };
    });
    expect(reducedBars.otsBg).toBe("none");
    expect(reducedBars.helpBg).toContain("repeating-linear-gradient");
    expect(reducedBars.helpAnim).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // Item #3: Wide Desktop (1191x607) HOME 4-section horizontal content spine alignment
    await page.setViewportSize({ width: 1191, height: 607 });
    await page.waitForFunction(() => {
      const img = document.querySelector<HTMLImageElement>(
        ".tail-launcher-head .ac-plane-divider-img"
      );
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    const spineAlign = await page.evaluate(() => {
      const leftSels = [
        "#app-brand-wordmark",
        "#live-board-sync-badge",
        ".tail-launcher-head h2",
        "#home-tail-input",
        "#page-home .notepad-collapse-btn"
      ];
      const rightSels = [
        "#btn-brand-guide",
        "#btn-live-board-refresh",
        ".tail-launcher-head .ac-plane-divider-img",
        "#btn-home-add-ac",
        "#page-home .notepad-card .btn-notepad-cam",
        "#page-home .notepad-card .notepad-add-btn"
      ];
      const lefts = leftSels.map(
        (s) => document.querySelector<HTMLElement>(s)!.getBoundingClientRect().left
      );
      const rights = rightSels.map(
        (s) => document.querySelector<HTMLElement>(s)!.getBoundingClientRect().right
      );
      return {
        lefts,
        rights,
        leftSpan: Math.max(...lefts) - Math.min(...lefts),
        rightSpan: Math.max(...rights) - Math.min(...rights)
      };
    });
    expect(spineAlign.leftSpan, JSON.stringify(spineAlign)).toBeLessThanOrEqual(1.5);
    expect(spineAlign.rightSpan, JSON.stringify(spineAlign)).toBeLessThanOrEqual(1.5);

    // Item #1 (1-tap row -> Overview, 0 modal) + Item #5 (Overview left-aligned STA & ETA, centered GATE & RON)
    await page.click('.live-board-row[data-tail="N8710M"] .live-board-open-btn');
    await expect(page.locator("#page-overview")).toBeVisible();
    await expect(page.locator(".modal-backdrop")).toHaveCount(0);

    const ovAlign = await page.evaluate(() => {
      const st = (s: string) => getComputedStyle(document.querySelector<HTMLElement>(s)!);
      return {
        staAlign: st(".ac-field-sta input").textAlign,
        etaAlign: st(".ac-field-eta input").textAlign,
        gateAlign: st(".ac-field-gate input").textAlign,
        ronAlign: st(".ac-field-ron input").textAlign,
        staPadL: st(".ac-field-sta input").paddingLeft,
        fltPadL: st(".ac-field-flight input").paddingLeft,
        headerArrows: document.querySelectorAll(".ac-field-gate label .ac-gate-ron-arrow").length,
        primaryCount: document.querySelector(".ac-flight-row-primary")!.children.length
      };
    });
    expect(ovAlign.staAlign).toMatch(/^(left|start)$/);
    expect(ovAlign.etaAlign).toMatch(/^(left|start)$/);
    expect(ovAlign.gateAlign).toBe("center");
    expect(ovAlign.ronAlign).toBe("center");
    expect(ovAlign.staPadL).toBe(ovAlign.fltPadL);
    expect(ovAlign.headerArrows).toBe(1);
    expect(ovAlign.primaryCount).toBe(4);

    // Item #6: LEFT RAIL Mobile Landscape (max-height: 500px, 747x384) A/C Tail Dropdown
    await page.setViewportSize({ width: 747, height: 384 });
    await expect(page.locator("#btn-rail-ac-dropdown")).toBeHidden();
    await expect(page.locator("#rail-ac-list .rail-ac-btn")).toHaveCount(1);
    await expect(page.locator("#rail-ac-list .rail-ac-btn").first()).toBeVisible();

    await page.click("#rail-btn-home");
    await page.click('.live-board-row[data-tail="N8713M"] .live-board-open-btn');
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P6-1 A1");
    await page.fill("#loto-desc-input", "Hyd pump B");
    await page.click("#btn-loto-save");

    const acDropBtn = page.locator("#btn-rail-ac-dropdown");
    await expectTouch44(acDropBtn, "Landscape A/C dropdown button");
    await expect(acDropBtn).toHaveClass(/active/);
    await expect(acDropBtn).toHaveClass(/has-open-safety/);
    await expect(acDropBtn).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#rail-ac-list")).toBeHidden();
    for (const sel of [
      "#rail-btn-lobbies",
      "#rail-btn-library",
      "#rail-btn-weather",
      "#rail-btn-profile",
      "#btn-rail-sync"
    ]) {
      await expect(page.locator(sel)).toBeVisible();
    }

    await acDropBtn.click();
    await expect(acDropBtn).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".rail-zone-bottom")).toBeHidden();
    await expect(page.locator("#rail-ac-list .rail-ac-btn")).toHaveCount(2);
    await expect(page.locator("#rail-ac-list .rail-ac-btn").first()).toBeVisible();

    await page.locator("#rail-ac-list .rail-ac-btn", { hasText: "N8710M" }).click();
    await expect(acDropBtn).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".rail-zone-bottom")).toBeVisible();

    await acDropBtn.click();
    await expect(page.locator(".rail-zone-bottom")).toBeHidden();
    await page.setViewportSize({ width: 384, height: 744 });
    await expect(page.locator("#left-rail")).not.toHaveClass(/is-ac-dropdown-open/);
    await expect(page.locator(".rail-zone-bottom")).toBeVisible();

    // Item #4: HOME -> ADD AIRCRAFT Solo (MY FLEET) vs. Managed Company Master Pack (COMPANY + OTHER CARRIERS)
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "871");
    await expect(page.locator(".tail-match-list .tail-match-btn").first()).toContainText(
      "MY FLEET"
    );
    await expect(page.locator("#btn-home-show-all-carriers")).toContainText("SHOW ALL CARRIERS");

    await importPackViaProfile(
      page,
      buildQ16gCompanyPackZipBuffer({ version: "1.4", etopsMode: "by_tail" }),
      "apex-q40c.zip"
    );
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "891");
    await expect(page.locator(".tail-match-list .tail-match-btn")).toHaveCount(1);
    await expect(page.locator(".tail-match-list .tail-match-btn").first()).toContainText("N8918Q");
    await expect(page.locator(".tail-match-list .tail-match-btn").first()).toContainText("COMPANY");
    await expect(page.locator(".tail-match-list")).not.toContainText("MY FLEET");
    await expect(page.locator("#btn-home-show-all-carriers")).toContainText(
      "SHOW OTHER CARRIERS (+"
    );

    await page.click("#btn-home-show-all-carriers");
    await expect(page.locator("#btn-home-show-all-carriers")).toHaveText("HIDE OTHER CARRIERS");
    await expect(page.locator(".tail-match-group-head")).toHaveText("OTHER CARRIERS");
    await expect(page.locator(".tail-match-list")).toContainText("N8910Q");
    await expect(page.locator(".tail-match-list")).not.toContainText("MY FLEET");
  });

  test("Q40C.2 (Items #9–#11): LIBRARY & QUICK REF row declutter + action-sheet metadata + shared TASKS fleet filter + inline pill & ATA badge consistency, TOOL BOX DRILL/FRAC & idle CALC 0-scrollbar split layout + MAGNIFIER copy, and app-wide prose text-transform:none vs. uppercase aviation codes", async ({
    page
  }) => {
    await installMockSpeechAndHardware(page);
    await mockQ40cApis(page);

    await page.setViewportSize({ width: 598, height: 603 });
    await page.goto("/");

    await page.fill("#prof-last-name", "morgan");
    await page.fill("#prof-first-initial", "k");
    await page.fill("#prof-station", "kdfw");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.getByRole("button", { name: "737-MAX 8", exact: true }).click();

    await importPackViaProfile(
      page,
      buildQ16gCompanyPackZipBuffer({ version: "1.4", etopsMode: "by_tail" }),
      "apex-lib.zip"
    );

    // Item #9 + Item #11: Multi-line Quick Ref Card with mixed-case prose body/notes
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-add-doc");
    await page.locator(".modal-box .mode-tab-btn", { hasText: "QUICK REF CARD" }).click();
    await page.fill(
      "#inp-doc-title",
      "EXTENDED MULTI LINE HYDRAULIC RESERVOIR BLEED AND ISOLATION QUICK REFERENCE PROCEDURE CARD"
    );
    const cardBodyTa = page.locator(".modal-box textarea").first();
    const cardNotesInp = page.locator('.modal-box input[placeholder*="FLEET BULLETIN"]');
    expect(await cardBodyTa.evaluate((el) => getComputedStyle(el).textTransform)).toBe("none");
    expect(await cardNotesInp.evaluate((el) => getComputedStyle(el).textTransform)).toBe("none");
    await cardBodyTa.fill("Check reservoir sight glass before pressurizing Sys B.");
    await cardNotesInp.fill("Ref AMM 29-11-00 Rev 4");
    expect(await cardBodyTa.inputValue()).toBe(
      "Check reservoir sight glass before pressurizing Sys B."
    );
    await page.locator(".modal-box button", { hasText: "SAVE ON DEVICE" }).click();

    // Verify DOCUMENTS list rows omit file sizes & fleet strings; action sheets display them cleanly
    await page
      .locator(".lib-folder-tile", { hasText: "COMPANY OPS" })
      .locator(".lib-folder-tile-main")
      .click();
    const companyPdfRow = page.locator(".doc-item-row", { hasText: "COMPANY MEL PDF" });
    await expect(companyPdfRow).not.toContainText("737-800");
    await expect(companyPdfRow).not.toContainText(/\b\d+(\.\d+)?\s*(B|KB|MB)\b/);

    await companyPdfRow.locator(".doc-row-more-btn").click();
    const docModal = page.locator(".modal-box");
    await expect(docModal.locator(".modal-title")).toHaveText("DOCUMENT ACTIONS");
    await expect(docModal.locator(".modal-title-meta")).toHaveText(/\b\d+(\.\d+)?\s*(B|KB|MB)\b/);
    await expect(docModal.locator(".lib-sheet-item-fleets")).toHaveText("737-800");
    await docModal.getByRole("button", { name: "CANCEL", exact: true }).click();

    await page
      .locator(".doc-item-row", { hasText: "COMPANY HYD ISOLATION CARD" })
      .locator(".doc-row-more-btn")
      .click();
    await expect(docModal.locator(".modal-title-meta")).toHaveCount(0);
    await expect(docModal.locator(".lib-sheet-item-fleets")).toHaveText("737-800");
    await expect(docModal.locator("#btn-doc-sheet-duplicate-personal")).toBeVisible();
    await docModal.getByRole("button", { name: "CANCEL", exact: true }).click();

    await page.click("#btn-lib-bc-root");
    for (const vp of [
      { width: 384, height: 744 },
      { width: 598, height: 603 }
    ]) {
      await page.setViewportSize(vp);
      const pillInline = await page
        .locator(".doc-item-row", { hasText: "EXTENDED MULTI LINE HYDRAULIC" })
        .evaluate((row) => {
          const rB = row.querySelector<HTMLElement>(".doc-kind-badge")!.getBoundingClientRect();
          const rT = row.querySelector<HTMLElement>(".doc-item-title")!.getBoundingClientRect();
          return {
            multiLine: rT.height > rB.height * 1.35,
            inlineLeft: rB.right <= rT.left + 8 && Math.abs(rB.top - rT.top) <= 6
          };
        });
      expect(pillInline).toEqual({ multiLine: true, inlineLeft: true });
    }

    // LIBRARY -> TASKS: prose case on LOTO desc & note textarea, row declutter, TASK ACTIONS metadata, shared Fleet Type filter
    await page.setViewportSize({ width: 598, height: 603 });
    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-new-task");
    await page
      .locator(".modal-box input[placeholder*='IDG OIL FILTER']")
      .fill("MAX 8 APU BLEED CHECK");
    await page.locator(".modal-box .fleet-toggle-chip", { hasText: "ALL FLEETS" }).click();
    await page.locator(".modal-box .fleet-toggle-chip", { hasText: "737-MAX 8" }).click();
    expect(
      await page.locator("#inp-task-loto-loc").evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("uppercase");
    expect(
      await page.locator("#inp-task-loto-desc").evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("none");
    await page.fill("#inp-task-loto-loc", "P6-2 B4");
    await page.fill("#inp-task-loto-desc", "Pull APU bleed air breaker");
    await page.locator(".modal-box button", { hasText: "+ ADD LOTO STEP" }).click();
    await page.locator(".modal-box .step-pill-btn", { hasText: "NOTE" }).click();
    const taskNoteTa = page.locator("#inp-task-note-step");
    expect(await taskNoteTa.evaluate((el) => getComputedStyle(el).textTransform)).toBe("none");
    await taskNoteTa.fill("Verify duct pressure drops below 5 psi.");
    await page.locator(".modal-box button", { hasText: "+ ADD NOTE STEP" }).click();
    await page.locator(".modal-box button", { hasText: "SAVE TASK" }).click();

    await expect(page.locator("#page-library .doc-folder-toggle .pill").first()).toBeVisible();
    await page.click("#btn-lib-task-sort"); // SORT: A-Z flat view
    const coTaskRow = page.locator("#page-library .doc-item-row", {
      hasText: "COMPANY B737 HYD LOTO"
    });
    await expect(coTaskRow).not.toContainText("1 LOTO");
    await expect(coTaskRow).not.toContainText("737-800");

    await coTaskRow.locator(".task-row-more-btn").click();
    const coTaskSheet = page.locator('[data-modal-id="modal_lib_company_task_actions"]');
    await expect(coTaskSheet.locator(".modal-title")).toHaveText("TASK ACTIONS");
    await expect(coTaskSheet.locator(".modal-title-meta")).toHaveText(
      "1 LOTO \u2022 1 COWL/DOOR \u2022 1 NOTE"
    );
    await expect(coTaskSheet.locator(".lib-sheet-item-fleets")).toHaveText("737-800");
    await coTaskSheet.getByRole("button", { name: "CANCEL", exact: true }).click();

    await expect(
      page.locator("#page-library .docs-filter-row .doc-filter-pill", { hasText: "ALL" })
    ).toHaveClass(/active/);
    await page.locator("#page-library .oem-acc-head", { hasText: "BOEING" }).click();
    expect(
      await page.locator("#page-library .oem-acc-body .fleet-toggle-chip").allInnerTexts()
    ).toEqual(["737-800", "737-MAX 8"]);
    await page
      .locator("#page-library .oem-acc-body .fleet-toggle-chip", { hasText: "737-MAX 8" })
      .click();
    await expect(
      page.locator("#page-library .doc-item-row", { hasText: "MAX 8 APU BLEED CHECK" })
    ).toBeVisible();
    await expect(
      page.locator("#page-library .doc-item-row", { hasText: "COMPANY B737 HYD LOTO" })
    ).toHaveCount(0);

    // Item #10: TOOL BOX MAGNIFIER subtitle, DRILL / FRAC single table scroll on 598x603 vs <=500px outer scroll, idle CALC 0 scrollbar
    await page.click("#btn-lib-tab-toolbox");
    await expect(
      page.locator('.toolbox-tool-card[data-tool-id="magnifier"] .toolbox-tool-purpose')
    ).toHaveText("1\u00d7\u20138\u00d7 rear-camera zoom with flashlight & freeze");

    await page.click('.toolbox-tool-card[data-tool-id="drill-frac"]');
    const drillModal = page.locator('[data-modal-id="modal_tool_drill-frac"]');
    await expect(drillModal).toBeVisible();
    const drillSplit = await drillModal.evaluate((m) => {
      const body = m.querySelector<HTMLElement>(".modal-body")!;
      const wrap = m.querySelector<HTMLElement>(".tool-ref-table-wrap")!;
      return {
        bodyOv: getComputedStyle(body).overflowY,
        bodyDelta: body.scrollHeight - body.clientHeight,
        tableOv: getComputedStyle(wrap).overflowY,
        tableScrolls: wrap.scrollHeight > wrap.clientHeight + 20
      };
    });
    expect(drillSplit).toEqual({
      bodyOv: "hidden",
      bodyDelta: 0,
      tableOv: "auto",
      tableScrolls: true
    });

    await page.setViewportSize({ width: 747, height: 384 });
    const drillShort = await drillModal.evaluate((m) => ({
      bodyOv: getComputedStyle(m.querySelector<HTMLElement>(".modal-body")!).overflowY,
      tableOv: getComputedStyle(m.querySelector<HTMLElement>(".tool-ref-table-wrap")!).overflowY
    }));
    expect(drillShort).toEqual({ bodyOv: "auto", tableOv: "visible" });
    await drillModal.locator(".modal-close-x").click();

    for (const vp of [
      { width: 598, height: 603 },
      { width: 1191, height: 607 }
    ]) {
      await page.setViewportSize(vp);
      await page.click('.toolbox-tool-card[data-tool-id="calc"]');
      const calcModal = page.locator('[data-modal-id="modal_tool_calc"]');
      await expect(calcModal).toBeVisible();
      await expectTouch44(
        calcModal.locator(".calc-key-btn").first(),
        `CALC key @ ${vp.width}x${vp.height}`
      );
      expect(
        await calcModal.locator(".modal-body").evaluate((b) => b.scrollHeight - b.clientHeight)
      ).toBeLessThanOrEqual(1);
      if (vp.width === 598) {
        for (let i = 0; i < 6; i += 1) {
          for (const k of ["7", "+", "3", "="])
            await calcModal.locator(".calc-key-btn", { hasText: k }).click();
        }
        expect(
          await calcModal
            .locator(".modal-body")
            .evaluate((b) => b.scrollHeight > b.clientHeight + 10)
        ).toBe(true);
      }
      await calcModal.locator(".modal-close-x").click();
    }

    // Item #9 (AIRCRAFT QUICK REF & TASKS) + Item #11 (Prose text-transform:none across NOTEPAD, STATUS, LOTO, TIMERS, SHIFT CHAT, FEEDBACK)
    await page.setViewportSize({ width: 598, height: 603 });
    await page.click("#rail-btn-home");
    const homeNotepadInp = page.locator("#page-home .notepad-input-row input");
    expect(await homeNotepadInp.evaluate((el) => getComputedStyle(el).textTransform)).toBe("none");
    expect(
      await page.locator("#home-tail-input").evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("uppercase");
    await homeNotepadInp.fill("Check chocks & Nose gear pin before push.");
    expect(await homeNotepadInp.inputValue()).toBe("Check chocks & Nose gear pin before push.");

    await page.fill("#home-tail-input", "N8918Q");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview")).toBeVisible();
    expect(
      await page
        .locator(".ac-field-flight input")
        .evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("uppercase");

    await holdElementWithMouse(page, page.locator("#btn-ac-board-status"), 780);
    await expect(page.locator("#inp-ac-status-reason")).toBeVisible();
    expect(
      await page
        .locator("#inp-ac-status-reason")
        .evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("none");
    await page.locator(".modal-box").getByRole("button", { name: "CANCEL", exact: true }).click();

    await page.locator("#page-overview .ac-action-btn", { hasText: "QUICK REF" }).click();
    await page.click("#btn-ac-quickref-sort");
    await expect(
      page.locator("#page-quickref .doc-item-row", { hasText: "COMPANY MEL PDF" })
    ).not.toContainText(/\b\d+(\.\d+)?\s*(B|KB|MB)\b/);
    await page.click("#page-quickref .btn-back-ov");

    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    expect(
      await page
        .locator("#loto-location-input")
        .evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("uppercase");
    expect(
      await page.locator("#loto-desc-input").evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("none");
    await page.click("#page-loto .btn-back-ov");

    await page.click("#btn-ac-timers");
    const timerInp = page.locator("#timer-input-desc");
    await expect(timerInp).toBeVisible();
    expect(await timerInp.evaluate((el) => getComputedStyle(el).textTransform)).toBe("none");
    await page.locator(".modal-box .modal-close-x").click();

    await page.click("#rail-btn-lobbies");
    expect(
      await page
        .locator("#inp-lobbies-backup-code")
        .evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("uppercase");
    await page.fill("#inp-lobbies-backup-code", "DL-2026-RAMP");
    await page.click("#btn-lobbies-unlock-code");
    await page.locator(".lobby-card", { hasText: "TEST LOBBY" }).click();
    await expect(page.locator("#page-comms")).toBeVisible();
    expect(
      await page
        .locator("#page-comms .comms-input-row input")
        .evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("none");

    await page.click("#rail-btn-profile");
    await page.getByRole("button", { name: "FEEDBACK & SUPPORT", exact: true }).click();
    await expect(page.locator("#page-feedback")).toBeVisible();
    expect(
      await page
        .locator("#page-feedback textarea")
        .first()
        .evaluate((el) => getComputedStyle(el).textTransform)
    ).toBe("none");
  });
});
