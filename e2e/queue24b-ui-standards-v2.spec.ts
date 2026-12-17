import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  test
} from "./helpers/q24-api-mocks";

const COMPACT_VIEWPORTS = [
  { name: "compact-360x800", width: 360, height: 800 },
  { name: "compact-390x844", width: 390, height: 844 },
  { name: "ipad-split-600x1194", width: 600, height: 1194 }
] as const;

const WIDE_VIEWPORTS = [
  { name: "wide-844x390", width: 844, height: 390 },
  { name: "wide-834x1194", width: 834, height: 1194 }
] as const;

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.width, `${label} width >= 44`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: zero horizontal overflow`).toBe(false);
}

async function holdPointer(
  page: Page,
  loc: Locator,
  ms: number
): Promise<void> {
  await loc.scrollIntoViewIfNeeded();
  const box = (await loc.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

async function installCommsAndVoiceMocks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;

    const makeMockTrack = (): MediaStreamTrack =>
      ({
        kind: "audio",
        enabled: true,
        readyState: "live",
        stop() {
          (this as { readyState: string }).readyState = "ended";
        },
        addEventListener() {},
        removeEventListener() {}
      }) as unknown as MediaStreamTrack;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => ({
          getTracks: () => [makeMockTrack()],
          getAudioTracks: () => [makeMockTrack()],
          getVideoTracks: () => []
        })
      }
    });

    class MockRtcPeerConnection {
      connectionState: RTCPeerConnectionState = "connected";
      addTransceiver() {
        return { mid: "0", receiver: { track: makeMockTrack() } };
      }
      async createOffer() {
        return { type: "offer", sdp: "v=0\r\n" };
      }
      async setLocalDescription() {}
      async setRemoteDescription() {}
      close() {
        this.connectionState = "closed";
      }
      addEventListener() {}
      removeEventListener() {}
    }
    win.RTCPeerConnection = MockRtcPeerConnection;

    class MockCommsWs {
      static OPEN = 1;
      readyState = 1;
      url: string;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        if (url.includes("/api/room/ws") && !url.includes("passive=1")) {
          win.__q24bWs = this;
        }
        setTimeout(() => {
          this.onopen?.();
          if (url.includes("/api/room/ws")) {
            const u = new URL(url);
            this.onmessage?.({
              data: JSON.stringify({
                type: "init",
                roster: [
                  {
                    clientId: u.searchParams.get("clientId") || "cli_self",
                    deviceId: u.searchParams.get("deviceId") || "dev_self",
                    name: "SMITH J",
                    voiceJoined: false,
                    talking: false,
                    sfuSessionId: "",
                    audioTrackName: ""
                  },
                  {
                    clientId: "cli_peer",
                    deviceId: "dev_peer",
                    name: "JONES M",
                    voiceJoined: true,
                    talking: false,
                    sfuSessionId: "",
                    audioTrackName: ""
                  }
                ],
                messages: []
              })
            });
          }
        }, 10);
      }
      send(): void {}
      close(code = 1000, reason = ""): void {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      }
    }
    win.WebSocket = MockCommsWs;
  });

  await page.route("**/api/**", async (route) => {
    const url = route.request().url();
    const json = (body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(body)
      });

    if (url.includes("/api/crew/unlock")) {
      return json({
        ok: true,
        crewToken: "dl_q24b_sess.sig",
        inviteToken: "dl_q24b_inv.sig",
        groupId: "GRP_Q24B",
        isGrace: false,
        graceExpiresAt: null
      });
    }
    if (url.includes("/api/room/ws-ticket")) {
      return json({
        ok: true,
        ticket: "GRP_Q24B.0123456789abcdef0123456789abcdef"
      });
    }
    if (url.includes("/api/voice/turn")) {
      return json({ iceServers: [{ urls: ["turns:turn.cloudflare.com:443?transport=tcp"] }] });
    }
    if (url.includes("/api/voice/sfu/session")) {
      return json({ sessionId: "sfu_q24b", sessionProof: "a".repeat(64) });
    }
    if (url.includes("/api/voice/sfu/tracks/new")) {
      return json({
        sessionId: "sfu_q24b",
        tracks: [{ mid: "0", trackName: "mic_local" }],
        sessionDescription: { type: "answer", sdp: "v=0\r\n" }
      });
    }
    if (url.includes("/api/aircraft/board")) {
      const now = Date.now();
      return json({
        stationIcao: "KDAL",
        serverNow: now,
        aircraft: [
          {
            tail: "N737SW",
            stationIcao: "KDAL",
            fleet: "737-800",
            area: "LINE",
            status: "OTS",
            statusReason: "HYD LEAK #2",
            statusUpdatedBy: "JONES M",
            statusUpdatedAt: now - 20_000,
            lastActionAt: now - 20_000,
            gate: "D1",
            ron: "",
            eta: "12:36",
            crewNames: ["JONES M"],
            crewCount: 1
          },
          {
            tail: "N8712L",
            stationIcao: "KDAL",
            fleet: "737-800",
            area: "LINE",
            status: "GREEN",
            statusReason: "",
            statusUpdatedBy: "SMITH J",
            statusUpdatedAt: now - 40_000,
            lastActionAt: now - 40_000,
            gate: "C4",
            ron: "",
            eta: "14:10",
            crewNames: ["SMITH J"],
            crewCount: 1
          }
        ]
      });
    }
    return json({ ok: true, statuses: {}, stationLobbies: [], aircraft: null, crewCount: 1 });
  });
}

test.describe("DownLock HUD Build Queue #24B — Production UI/UX Standards v2.0 & 14 Bug Fixes", () => {
  test("verifies Compact (<=700px incl. iPad Split View) vs Wide (>700px), G-1–G-11 standards, Q24B.1 DOCUMENTS row + TASKS fit, Clean-Slate .ZIP PROFILE, and all 14 bug fixes across DARK / LIGHT / RED", async ({
    page
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await installCommsAndVoiceMocks(page);
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");

    // 1. Unlock PROFILE & verify P-1..P-9, WP-1..WP-5, WS-1 Dark Lock, LEFT RAIL: ICONS | TEXT, and borderless 100% readout
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // P-2: Gate banner hidden visually once unlocked while preserving DOM textContent
    await expect(page.locator(".profile-gate-banner")).toBeHidden();
    await expect(page.locator(".profile-gate-banner")).toContainText("PROFILE COMPLETE");

    // P-1: Clean-slate .ZIP-only backup buttons (zero legacy EXPORT/IMPORT WORKSPACE or / .JSON label)
    await expect(page.getByRole("button", { name: "EXPORT WORKSPACE" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "IMPORT WORKSPACE" })).toHaveCount(0);
    await expect(page.locator("#btn-save-full-backup-zip")).toHaveText("SAVE BACKUP (.ZIP)");
    await expect(page.locator("#btn-workspace-restore-backup")).toHaveText("RESTORE FROM BACKUP (.ZIP)");

    // P-3 / WP-2: 1-tap expand/collapse chevron on DEVICE PERMISSIONS & LOCAL WORK HISTORY
    const chevronBtns = page.locator("#page-profile .profile-card-chevron-btn");
    await expect(chevronBtns).toHaveCount(2);
    await expectTouch44(chevronBtns.first(), "DEVICE PERMISSIONS 1-tap chevron");

    // P-5 / WP-3: Explicit RUN / TAXI expiration sub-label & P-9 preset-free ADD CERTIFICATION CARD
    await expect(page.locator("#page-profile .cert-exp-sublabel")).toHaveText(
      "EXPIRATION DATE (OPTIONAL)"
    );
    await page.click("#btn-cert-add-card");
    await expect(page.locator(".modal-box .cert-preset-chip")).toHaveCount(0);
    await expect(page.locator(".modal-box")).not.toContainText("OPFS");
    await page.click(".modal-box button:has-text('CANCEL')");

    // P-6 & G-2: LEFT RAIL: ICONS | TEXT toggle + borderless 100% UI SCALE readout
    await expectTouch44(page.locator("#btn-rail-mode-icons"), "LEFT RAIL ICONS");
    await expectTouch44(page.locator("#btn-rail-mode-text"), "LEFT RAIL TEXT");
    await page.click("#btn-rail-mode-icons");
    await expect(page.locator("html")).toHaveClass(/rail-icons-only/);
    await page.click("#btn-rail-mode-text");
    await expect(page.locator("html")).not.toHaveClass(/rail-icons-only/);

    const scaleReadoutBorder = await page
      .locator("#prof-ui-scale-readout")
      .evaluate((el) => getComputedStyle(el).borderTopWidth);
    expect(scaleReadoutBorder).toBe("0px");

    // WS-1: Samsung color-scheme lock across DARK, LIGHT, and STEALTH
    for (const [theme, expectedPattern] of [
      ["dark", /^(only dark|dark only)$/],
      ["light", /^(only light|light only)$/],
      ["stealth", /^(only dark|dark only)$/]
    ] as const) {
      await page.click(`#btn-theme-${theme}`);
      const scheme = await page.evaluate(() =>
        getComputedStyle(document.documentElement).colorScheme
      );
      expect(scheme).toMatch(expectedPattern);
    }
    await page.click("#btn-theme-dark");

    // 2-Mode Display Classification: Compact <= 700px (incl. 600x1194 iPad Split View) hides UI SCALE & TRY SPLIT SCREEN MODE
    await page.evaluate(() => {
      const s = document.querySelector<HTMLInputElement>("#prof-ui-scale")!;
      s.value = "115";
      s.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (const vp of COMPACT_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.locator(".ui-scale-box")).toBeHidden();
      await expect(page.locator("#btn-profile-split-guide")).toBeHidden();
      const rootPx = await page.evaluate(() =>
        parseFloat(getComputedStyle(document.documentElement).fontSize)
      );
      expect(rootPx, `${vp.name} locked to 13.5px`).toBe(13.5);
      await expectNoOverflow(page, `PROFILE@${vp.name}`);
    }
    for (const vp of WIDE_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      if (vp.height > 500) {
        await expect(page.locator(".ui-scale-box")).toBeVisible();
      } else {
        await expect(page.locator(".ui-scale-box")).toBeHidden();
      }
      await expectNoOverflow(page, `PROFILE@${vp.name}`);
    }
    await page.locator(".ui-scale-box button", { hasText: "RESET" }).click();

    // WP-1: CLEAR LOCAL STORAGE fixes "SETTINGS ON" spacing, borderless muted-zero stats, and SAVE BACKUP (.ZIP) FIRST
    await holdPointer(page, page.locator("#btn-clear-storage"), 780);
    const clearModal = page.locator('[data-modal-id="clear-local-storage-modal"]');
    await expect(clearModal).toBeVisible();
    await expect(clearModal).toContainText("AND SETTINGS ON THIS DEVICE?");
    await expect(clearModal).not.toContainText("SETTINGSON");
    await expect(clearModal.locator("#btn-clear-modal-export-first")).toHaveText(
      "SAVE BACKUP (.ZIP) FIRST"
    );
    const countBorder = await clearModal
      .locator(".clear-storage-count-box")
      .first()
      .evaluate((el) => getComputedStyle(el).borderTopWidth);
    expect(countBorder).toBe("0px");
    await clearModal.locator("#btn-clear-modal-cancel").click();

    // WP-4 & WP-5: PRIVACY plain English (zero OPFS/IndexedDB) + FEEDBACK far-left crisp white <- PROFILE & checkbox
    await page.locator("#page-profile button", { hasText: "PRIVACY & HOW IT WORKS" }).click();
    await expect(page.locator(".modal-box")).not.toContainText("OPFS");
    await expect(page.locator(".modal-box")).not.toContainText("IndexedDB");
    await page.click(".modal-box button:has-text('CLOSE')");

    await page.locator("#page-profile button", { hasText: "FEEDBACK & SUPPORT" }).click();
    await expectTouch44(page.locator("#btn-feedback-back-profile"), "<- PROFILE");
    await expect(page.locator("#btn-fb-type-bug")).toHaveClass(/active/);
    await expect(page.locator("#chk-feedback-attach-diagnostics")).toBeVisible();
    await page.click("#btn-feedback-back-profile");

    // G-11: Smart Compact Bottom-right Return-to-Top (↑) on upward scroll
    await page.setViewportSize({ width: 360, height: 800 });
    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 460;
      scroller.dispatchEvent(new Event("scroll"));
      scroller.scrollTop = 360;
      scroller.dispatchEvent(new Event("scroll"));
    });
    const rttBox = (await page.locator("#btn-return-to-top").boundingBox())!;
    expect(rttBox.x).toBeGreaterThan(280);

    // 2. Q24B.1 & Q24B.4: LIBRARY -> DOCUMENTS single-row bar, dedicated FOLDERS row, TASKS 360x800 fit, WLIB-1/2/3, LIB-6, WT-1/2/6
    await page.click("#rail-btn-library");
    for (const vp of [...COMPACT_VIEWPORTS, ...WIDE_VIEWPORTS]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const addBox = (await page.locator("#btn-lib-add-doc").boundingBox())!;
      const viewBox = (await page.locator("#btn-lib-doc-sort").boundingBox())!;
      const nfBox = (await page.locator("#btn-lib-new-folder").boundingBox())!;
      expect(addBox.width).toBeGreaterThanOrEqual(43.5);
      expect(addBox.height).toBeGreaterThanOrEqual(43.5);
      expect(viewBox.height).toBeGreaterThanOrEqual(43.5);
      expect(nfBox.height).toBeGreaterThanOrEqual(43.5);
      expect(Math.abs(addBox.y - viewBox.y), `DOCUMENTS row aligned @ ${vp.name}`).toBeLessThanOrEqual(2);
      expect(Math.abs(addBox.y - nfBox.y), `NEW FOLDER aligned @ ${vp.name}`).toBeLessThanOrEqual(2);
      await expect(page.locator("#page-library .lib-folder-bar-host")).toBeHidden();
      await expectNoOverflow(page, `LIB_DOCS@${vp.name}`);
    }

    // Hide + NEW FOLDER via VIEW: ATA -> [ + ] and [ VIEW: ATA ] stay cleanly left-aligned without stretching
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.click("#btn-lib-doc-sort");
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("VIEW: ATA");
    const ataSortBox = (await page.locator("#btn-lib-doc-sort").boundingBox())!;
    expect(ataSortBox.width).toBeLessThan(260);
    await page.click("#btn-lib-doc-sort");
    await page.click("#btn-lib-doc-sort");
    await expect(page.locator("#btn-lib-doc-sort")).toHaveText("VIEW: FOLDERS");

    // WLIB-2 & WT-6: Deduplicate GENERAL • GENERAL on LIBRARY row & DOCUMENT VIEWER
    await page.click("#btn-lib-add-doc");
    await page.locator(".modal-box .mode-tab-btn", { hasText: "QUICK REF CARD" }).click();
    await page.fill("#inp-doc-title", "GEN TORQUE REF");
    await page.fill(".modal-box textarea", "TORQUE CHECK VALUES");
    await page.click(".modal-box button:has-text('SAVE ON DEVICE')");
    const docMetaText = await page.locator("#page-library .doc-meta-summary").first().textContent();
    expect(docMetaText).not.toContain("GENERAL • GENERAL");
    await page.locator("#page-library .doc-item-main").first().click();
    const viewerMeta = await page.locator(".modal-box .muted").first().textContent();
    expect(viewerMeta).not.toContain("GENERAL • GENERAL");
    await page.click(".modal-close-x");

    // WLIB-3: Single header + ADD on empty PHONE & LINKS
    await page.click("#btn-lib-open-phone");
    await expect(page.locator("#page-library button", { hasText: "+ ADD" })).toHaveCount(1);
    await page.click("#btn-lib-subview-back");

    // User Reminder #2 & WLIB-1: LIBRARY -> TASKS `+ NEW TASK` 360x800 & 390x844 fit + `#1 ENG FAN` space
    await page.click("#btn-lib-tab-tasks");
    for (const vp of [
      { width: 360, height: 800, name: "360x800" },
      { width: 390, height: 844, name: "390x844" }
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const newTaskBtn = page.locator("#btn-lib-new-task");
      await expectTouch44(newTaskBtn, `+ NEW TASK @ ${vp.name}`);
      const clipped = await newTaskBtn.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(clipped, `+ NEW TASK unclipped @ ${vp.name}`).toBe(false);
      await expectNoOverflow(page, `LIB_TASKS@${vp.name}`);
    }
    await page.click("#btn-lib-new-task");
    await page
      .locator(".modal-box .step-pill-btn", { hasText: "COWLS / DOORS" })
      .click();
    const doorChipTexts = await page
      .locator(".modal-box .fleet-toggle-chip")
      .allTextContents();
    expect(doorChipTexts.join(" | ")).not.toContain("ENGFAN");
    expect(doorChipTexts.some((t) => t.includes("#1 ENG FAN"))).toBe(true);
    await page.click(".modal-box button:has-text('CANCEL')");

    // LIB-6, WT-1, WT-2: TOOL BOX Compact 3-in-bar + overflow-in-bag accuracy, TORQUE FASTENER SVG, Sentence-case subtitles
    await page.click("#btn-lib-tab-toolbox");
    await page.click("#btn-toolbox-config-toggle");
    for (const id of ["torque", "units", "drill-frac", "electrical"]) {
      const btn = page.locator(`[data-cfg-tool-id="${id}"] button[data-placement="bar"]`);
      await btn.click();
      await expect(btn).toHaveAttribute("aria-pressed", "true");
    }
    await page.click("#btn-toolbox-config-back");
    await page.setViewportSize({ width: 360, height: 800 });
    await expect(page.locator("#page-library .toolbox-header-sub")).toContainText(
      "3 IN BAR • 1 IN BAG"
    );

    await page.click('.toolbox-tool-card[data-tool-id="torque"]');
    const torqueSvgViewBox = await page
      .locator(".tool-svg-diagram svg")
      .getAttribute("viewBox");
    expect(torqueSvgViewBox).toBe("0 0 416 112");
    await expect(page.locator(".tool-svg-diagram svg text").last()).toHaveText("FASTENER");
    await page.click(".modal-close-x");

    await expect(
      page.locator('#page-library .toolbox-tool-card[data-tool-id="drill-frac"] .toolbox-tool-purpose')
    ).toContainText("Fraction, decimal inch, MM, number (#1–#60)");
    await page.click('.toolbox-tool-card[data-tool-id="drill-frac"]');
    await expect(page.locator(".tool-purpose-banner")).toHaveCount(0);
    await expect(page.locator("#inp-tool-drill-query")).toBeVisible();
    await page.click(".modal-close-x");

    await expect(
      page.locator('#page-library .toolbox-tool-card[data-tool-id="electrical"] .toolbox-tool-purpose')
    ).toContainText("voltage, current, resistance & power solver");
    await page.click('.toolbox-tool-card[data-tool-id="electrical"]');
    await expect(page.locator(".tool-purpose-banner")).toHaveCount(0);
    await expect(page.locator('[data-preset-kind="electrical"]')).toBeVisible();
    await page.click(".modal-close-x");

    // 3. Q24B.3: Collapsible NOTEPAD, LIVE BOARD Option B, WAO-1 quiet STATUS, CD-1, LO-4, LO-6, LO-7, G-4 operational chrome diet
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2424-TEST");
    await page.click("#btn-lobbies-unlock-code");
    // WCC-2: SCAN OR SWITCH CREW ACCESS backup placeholder has zero legacy code prefix
    await page.click("#btn-lobbies-switch-qr");
    await expect(page.locator(".modal-box input[type='text']")).toHaveAttribute(
      "placeholder",
      "ENTER BACKUP CODE..."
    );
    await page.click(".modal-box button:has-text('CANCEL')");

    await page.click("#rail-btn-home");
    await expect(page.locator(".app-brand-bar")).toBeVisible();
    await page.fill("#page-home .notepad-input-row input", "RAMP WALKAROUND");
    await page.click("#page-home .notepad-add-btn");
    await page.click("#page-home .notepad-collapse-btn");
    await expect(page.locator("#page-home .notepad-collapse-title")).toHaveText("NOTEPAD (1)");
    await expect(page.locator("#page-home .notepad-body")).toBeHidden();
    await page.click("#page-home .notepad-collapse-btn");
    await expect(page.locator("#page-home .notepad-body")).toBeVisible();

    // G-5B Static 6-Col LIVE BOARD
    await page.click("#tab-shift-board-live");
    const otsRow = page.locator('.live-board-row[data-tail="N737SW"]');
    await expect(otsRow.locator('[data-col-key="gate"]')).toHaveText("D1");
    await expect(otsRow.locator('[data-col-key="eta"]')).toHaveText("12:36");
    await otsRow.locator(".live-board-open-btn").click();

    // G-4: Operational screen hides top app-brand-bar; WAO-1: nominal STATUS button is quiet "STATUS"
    await expect(page.locator(".app-brand-bar")).toBeHidden();
    await expect(page.locator("#btn-ac-board-status")).toHaveText("STATUS");

    // CD-1: Open COWL card [ ✕ ] never overlaps FAN / CORE COWLS title on 360x800
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    const firstWrap = page.locator("#page-cowls .cowl-card-wrap").first();
    await firstWrap.locator(".cowl-card").click();
    await expect(firstWrap.locator(".cowl-reset-x")).toBeVisible();
    const cowlOverlap = await firstWrap.evaluate((wrap) => {
      const xRect = wrap.querySelector(".cowl-reset-x-badge")!.getBoundingClientRect();
      const titleRect = wrap.querySelector(".cowl-card-title")!.getBoundingClientRect();
      return !(
        xRect.right <= titleRect.left + 1 ||
        xRect.left >= titleRect.right - 1 ||
        xRect.bottom <= titleRect.top + 1 ||
        xRect.top >= titleRect.bottom - 1
      );
    });
    expect(cowlOverlap, "CD-1: [ ✕ ] zero overlap with cowl title").toBe(false);
    await firstWrap.locator(".cowl-card").click();
    await page.click("#page-cowls .btn-back-ov");

    // LO-4, LO-6, LO-7: LOTO STATUS empty hides VERIFY ALL, trimmed placeholder, aligned ROW/COL/NAME
    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    const lotoVerifyBtn = page.locator("#page-loto button", {
      hasText: "VERIFY ALL LOTO RESTORED"
    });
    await expect(lotoVerifyBtn).toHaveCount(1);
    await expect(lotoVerifyBtn).toBeHidden();
    await page.click("#btn-loto-form-toggle");
    await expect(page.locator("#loto-location-input")).toHaveAttribute(
      "placeholder",
      "E.G., P18-2 B5 OR 49VU A03"
    );
    await page.fill("#loto-location-input", "P18-2 B5");
    await page.fill("#loto-desc-input", "HYD PUMP 2");
    await page.click("#btn-loto-save");
    await expect(lotoVerifyBtn).toBeVisible();

    const cbAlign = await page.evaluate(() => {
      const heads = Array.from(
        document.querySelectorAll<HTMLElement>(
          "#page-loto .cb-table-head-grid .cb-head-cell"
        )
      ).map((el) => el.getBoundingClientRect().left);
      const cells = Array.from(
        document.querySelectorAll<HTMLElement>(
          "#page-loto .cb-row-main-grid > .cb-cell"
        )
      ).map((el) => el.getBoundingClientRect().left);
      return heads.map((hx, idx) => Math.abs(hx - (cells[idx] ?? 0)));
    });
    expect(cbAlign.length).toBeGreaterThanOrEqual(3);
    for (const dx of cbAlign) {
      expect(dx, "LO-4: ROW/COL/NAME header aligned with inner cell").toBeLessThanOrEqual(2);
    }
    await page.click("#page-loto .btn-back-ov");

    // 4. Q24B.5: CREW COMMS Compact VOICE | CHAT vs Wide 2-Column + POCKET LOCK PL-1 & PL-2
    await page.click("#rail-btn-lobbies");
    await expect(page.locator("#inp-lobbies-find")).toBeVisible();
    const createLobbyBtn = page.locator("#page-lobbies button", {
      hasText: /\+ CREATE/
    });
    await expect(async () => {
      await page.fill("#inp-lobbies-find", "LINE MX");
      await expect(createLobbyBtn).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 5000 });
    await createLobbyBtn.click();
    await expect(page.locator("#btn-comms-back-leave")).not.toHaveClass(/is-aircraft-tail/);

    // Compact (360x800): VOICE | CHAT tabs + unread dot on CHAT when peer sends message while on VOICE
    await expect(page.locator("#comms-compact-tabs")).toBeVisible();
    await expect(page.locator("#comms-chat-tab-unread-dot")).toBeHidden();
    await page.evaluate(() => {
      const win = window as unknown as {
        __q24bWs?: { onmessage?: (ev: { data: string }) => void };
      };
      win.__q24bWs?.onmessage?.({
        data: JSON.stringify({
          type: "chat",
          message: {
            id: "msg_peer_1",
            sender: "JONES M",
            deviceId: "dev_peer",
            text: "CHOCKS IN",
            ts: Date.now()
          }
        })
      });
    });
    await expect(page.locator("#comms-chat-tab-unread-dot")).toBeVisible();

    // Join voice -> switch to CHAT on Compact -> voice stays live + 1-line live-voice strip appears
    await page.click("#btn-comms-join-voice");
    await expect(page.locator("#btn-comms-join-voice")).toHaveText("LEAVE VOICE");
    await page.click("#tab-comms-chat");
    await expect(page.locator("#comms-chat-tab-unread-dot")).toBeHidden();
    await expect(page.locator("#comms-compact-voice-strip")).toContainText("VOICE LIVE");

    // Wide (834x1194): Side-by-side 2-column layout (Voice left of Chat, tabs hidden)
    await page.setViewportSize({ width: 834, height: 1194 });
    await expect(page.locator("#comms-compact-tabs")).toBeHidden();
    await expect(page.locator(".comms-col-voice")).toBeVisible();
    await expect(page.locator(".comms-col-chat")).toBeVisible();
    const voiceColBox = (await page.locator(".comms-col-voice").boundingBox())!;
    const chatColBox = (await page.locator(".comms-col-chat").boundingBox())!;
    expect(voiceColBox.x + voiceColBox.width).toBeLessThanOrEqual(chatColBox.x + 2);

    // PL-1 & PL-2: POCKET LOCK TRANSMITTING on PTT hold, SPEAKER MUTED + clean 3-path volumeX SVG on mute
    await page.click("#btn-comms-pocket-lock");
    const plOverlay = page.locator("#downlock-pocket-lock");
    await expect(plOverlay).toBeVisible();
    const pttZone = plOverlay.locator(".pl-ptt-zone");
    const pttBox = (await pttZone.boundingBox())!;
    await page.mouse.move(pttBox.x + pttBox.width / 2, pttBox.y + pttBox.height / 2);
    await page.mouse.down();
    await expect(page.locator("#pl-talker-readout")).toHaveText("TRANSMITTING");
    await page.mouse.up();

    await holdPointer(page, page.locator("#btn-pl-speaker-mute"), 780);
    await expect(page.locator("#pl-talker-readout")).toHaveText("SPEAKER MUTED");
    const mutedSvgChildren = await page
      .locator("#btn-pl-speaker-mute svg")
      .evaluate((svg) => ({
        circles: svg.querySelectorAll("circle").length,
        paths: svg.querySelectorAll("path").length
      }));
    expect(mutedSvgChildren).toEqual({ circles: 0, paths: 3 });

    expect(pageErrors).toEqual([]);
  });
});
