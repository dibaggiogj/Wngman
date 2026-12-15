import { type Locator, type Page } from "@playwright/test";
import { expect, holdElementWithMouse, test } from "./helpers/q24-api-mocks";

const ALL_VIEWPORTS = [
  { name: "compact-360x800", width: 360, height: 800, compact: true },
  { name: "compact-390x844", width: 390, height: 844, compact: true },
  { name: "ipad-split-600x1194", width: 600, height: 1194, compact: true },
  { name: "wide-844x390", width: 844, height: 390, compact: false },
  { name: "wide-834x1194", width: 834, height: 1194, compact: false }
] as const;

const TRANSPARENT_PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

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

async function expectZeroTextTruncation(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const clipped = await loc.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(clipped, `${label}: zero ellipsis/clipping`).toBe(false);
}

async function installQueue29Mocks(
  page: Page,
  wxState: { unloaded: boolean }
): Promise<void> {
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
                    memberId: "mbr_self",
                    name: "SMITH J",
                    voiceJoined: false,
                    talking: false,
                    sfuSessionId: "",
                    audioTrackName: ""
                  },
                  {
                    clientId: "cli_peer",
                    memberId: "mbr_peer",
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
    if (url.includes("/api/tiles/")) {
      return route.fulfill({ status: 200, contentType: "image/png", body: TRANSPARENT_PNG_1X1 });
    }
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json; charset=utf-8",
        body: JSON.stringify(body)
      });

    if (url.includes("/api/weather")) {
      if (wxState.unloaded) return json({ ok: false, error: "UPSTREAM_UNAVAILABLE" }, 502);
      const baseHour = Date.now();
      return json({
        station: "KDAL",
        station3: "DAL",
        lat: 32.8471,
        lon: -96.8518,
        tempC: 22,
        humidityPct: 48,
        windDirDeg: 180,
        windSpeedKt: 12,
        windGustKt: null,
        altimeterInHg: 29.96,
        rawMetar: "KDAL 111253Z 18012KT 10SM CLR 22/10 A2996",
        alerts: [],
        hourly: Array.from({ length: 6 }, (_, idx) => ({
          timeIso: new Date(baseHour + idx * 3_600_000).toISOString(),
          tempC: 22 + idx,
          windSpeedKt: 10 + idx,
          windDirDeg: 180,
          popPct: 10,
          shortForecast: "CLEAR"
        }))
      });
    }
    if (url.includes("/api/crew/unlock")) {
      return json({
        ok: true,
        crewToken: "dl_q29_sess.sig",
        inviteToken: "dl_q29_inv.sig",
        groupId: "GRP_Q29",
        isGrace: false,
        graceExpiresAt: null
      });
    }
    if (url.includes("/api/room/ws-ticket")) {
      return json({ ok: true, ticket: "GRP_Q29.0123456789abcdef0123456789abcdef" });
    }
    if (url.includes("/api/voice/turn")) {
      return json({ iceServers: [{ urls: ["turns:turn.cloudflare.com:443?transport=tcp"] }] });
    }
    if (url.includes("/api/voice/sfu/session")) {
      return json({ sessionId: "sfu_q29", sessionProof: "a".repeat(64) });
    }
    if (url.includes("/api/voice/sfu/tracks/new")) {
      return json({
        sessionId: "sfu_q29",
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
            tail: "N8918Q",
            stationIcao: "KDAL",
            fleet: "737-800",
            area: "LINE",
            status: "GREEN",
            statusReason: "",
            statusUpdatedBy: "SMITH J",
            statusUpdatedAt: now - 30_000,
            lastActionAt: now - 30_000,
            gate: "D4",
            ron: "",
            eta: "13:15",
            crewNames: ["SMITH J"],
            crewCount: 1
          }
        ]
      });
    }
    return json({
      ok: true,
      statuses: { "lobby:KDAL:LINE": { crewCount: 1, voiceCount: 0, lastMsgTs: 0 } },
      stationLobbies: [
        { roomId: "lobby:KDAL:LINE", lobbyName: "LINE", crewCount: 1, voiceCount: 0, lastMsgTs: 0 }
      ],
      aircraft: null,
      crewCount: 1
    });
  });
}

test.describe("DownLock HUD Build Queue #29 — UI/UX Standards v2.1, Global G-5 Flattening & Compact Mobile Portrait Polish", () => {
  test("verifies sticky modals, smart Compact ↑, WEATHER hairline grid, 100%-width Compact CREW COMMS, zero-truncation headers, 44px cowl reset, universal chevrons, 2-tier ink contrast & TOOL BOX mobile portrait fixes", async ({
    page
  }) => {
    test.setTimeout(90_000);
    const wxState = { unloaded: true };
    await installQueue29Mocks(page, wxState);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");

    // 1. PROFILE unlock, universal chevrons (^ expanded / v collapsed), visible inert dimmed padlocks & Smart Compact ↑
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    const permChevron = page.locator("#page-profile .profile-card-chevron-btn").first();
    await expect(permChevron).toHaveAttribute("aria-expanded", "true");
    await expect(permChevron.locator("svg path")).toHaveAttribute("d", "m6 15 6-6 6 6");
    await permChevron.click();
    await expect(permChevron).toHaveAttribute("aria-expanded", "false");
    await expect(permChevron.locator("svg path")).toHaveAttribute("d", "m6 9 6 6 6-6");
    await permChevron.click();
    await expect(permChevron.locator("svg path")).toHaveAttribute("d", "m6 15 6-6 6 6");

    const idLockBtn = page.locator("#page-profile .profile-card-lock-btn").first();
    const idCard = page.locator("#page-profile .profile-collapsible-card").first();
    const idBody = idCard.locator(".profile-card-body");
    await holdElementWithMouse(page, idLockBtn, 780);
    await expect(idBody).toBeVisible();
    await expect(idCard).toHaveClass(/is-padlocked/);
    expect(await idBody.evaluate((el) => (el as HTMLElement).inert === true)).toBe(true);
    const idBodyBox = (await idBody.boundingBox())!;
    await page.mouse.click(idBodyBox.x + idBodyBox.width / 2, idBodyBox.y + 24);
    await expect(page.locator("#downlock-toast")).toContainText("PRESS & HOLD TO UNLOCK");
    await holdElementWithMouse(page, idLockBtn, 780);
    await expect(idCard).not.toHaveClass(/is-padlocked/);

    await page.click("#btn-cert-add-card");
    const certModal = page.locator('.modal-box[aria-label="ADD CERTIFICATION CARD"]');
    await expect(certModal).toContainText("LABELS & DATES ALWAYS BACK UP IN .ZIP");
    await expect(certModal.locator("#inp-cert-card-label")).toHaveAttribute(
      "placeholder",
      "E.G., B737 RUN / TAXI"
    );
    await certModal.locator(".modal-close-x").click();

    // Q29.1.C: Smart Compact Return-to-Top (↑) — hidden on down-scroll, shown on up-scroll, fades after 2.5s idle
    const returnTopBtn = page.locator("#btn-return-to-top");
    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
      scroller.scrollTop = 460;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expect(returnTopBtn).toHaveClass(/hidden/);
    await page.evaluate(() => {
      const scroller = document.getElementById("main-scroll")!;
      scroller.scrollTop = 350;
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expect(returnTopBtn).not.toHaveClass(/hidden/);
    await expectTouch44(returnTopBtn, "Smart Compact Return-to-Top ↑");
    await page.waitForTimeout(2650);
    await expect(returnTopBtn).toHaveClass(/hidden/);

    // Q29.2.B & Q29.3.8: FEEDBACK & SUPPORT unboxed G-5 stack & 360px-safe FEATURE IDEA TITLE placeholder
    await page.getByRole("button", { name: "FEEDBACK & SUPPORT" }).click();
    await expect(page.locator("#page-feedback .fb-form-stack")).not.toHaveClass(/card/);
    await page.getByRole("button", { name: "FEATURE REQUEST", exact: true }).click();
    const featInput = page.locator('#page-feedback input[placeholder="E.G., NEW TOOL IDEA"]');
    await expect(featInput).toBeVisible();
    const featPlaceholderFits = await featInput.evaluate((inp: HTMLInputElement) => {
      const cs = window.getComputedStyle(inp);
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const availW = inp.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return ctx.measureText(inp.placeholder).width <= availW;
    });
    expect(featPlaceholderFits, "FEATURE IDEA TITLE placeholder fits at 360px").toBe(true);

    // 2. Q29.2.A: WEATHER unloaded "--" GUST -> live UPDATED • HH:MM, borderless 1px-hairline 2x2+1 grid, forecast ribbon & unboxed LIVE NEXRAD
    await page.click("#rail-btn-weather");
    await expect(page.locator("#page-weather .wx-metric-gust .wx-metric-val")).toHaveText("--");
    wxState.unloaded = false;
    await page.click("#btn-wx-refresh");
    await expect(page.locator("#page-weather .wx-offline-badge")).toContainText("UPDATED • ");
    await expect(page.locator("#page-weather .wx-offline-badge")).not.toContainText("LAST UPDATED -");
    await expect(page.locator("#page-weather .wx-metric-gust .wx-metric-val")).toHaveText("NONE");

    const wxGeometry = await page.evaluate(() => {
      const temp = document.querySelector(".wx-metric-temp")!.getBoundingClientRect();
      const hum = document.querySelector(".wx-metric-hum")!.getBoundingClientRect();
      const wind = document.querySelector(".wx-metric-wind")!.getBoundingClientRect();
      const gust = document.querySelector(".wx-metric-gust")!.getBoundingClientRect();
      const altim = document.querySelector(".wx-metric-altim")!.getBoundingClientRect();
      const grid = document.querySelector(".wx-metrics-grid")!.getBoundingClientRect();
      const tempCs = window.getComputedStyle(document.querySelector(".wx-metric-temp")!);
      const stripCs = window.getComputedStyle(document.querySelector(".wx-hourly-strip")!);
      const pillCs = window.getComputedStyle(document.querySelector(".wx-hour-chip")!);
      const radarCs = window.getComputedStyle(document.querySelector(".wx-radar-section")!);
      return {
        row1Aligned: Math.abs(temp.top - hum.top) <= 2,
        row2Aligned: Math.abs(wind.top - gust.top) <= 2 && wind.top >= temp.bottom - 2,
        row3FullWidth: Math.abs(altim.width - grid.width) <= 2 && altim.top >= wind.bottom - 2,
        metricRadius: tempCs.borderRadius,
        stripTopBorder: stripCs.borderTopWidth,
        stripBottomBorder: stripCs.borderBottomWidth,
        pillRadius: pillCs.borderRadius,
        radarBorder: radarCs.borderTopWidth
      };
    });
    expect(wxGeometry).toEqual({
      row1Aligned: true,
      row2Aligned: true,
      row3FullWidth: true,
      metricRadius: "0px",
      stripTopBorder: "1px",
      stripBottomBorder: "1px",
      pillRadius: "0px",
      radarBorder: "0px"
    });
    await expect(page.locator("#page-weather .radar-time-label")).toHaveText("LIVE NEXRAD • LIVE");

    // 3. Q29.3.7, Q29.2.B & Q29.4: LIBRARY archive SVG, DOCUMENTS action row, LINK ACTIONS URL, sticky modals & TOOL BOX mobile portrait fixes
    await page.click("#rail-btn-library");
    expect(await page.locator("#btn-lib-zip-backup svg path").first().getAttribute("d")).toContain(
      "14 2H6"
    );
    const docsRowGap = await page
      .locator("#page-library .lib-docs-action-row")
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).columnGap));
    expect(docsRowGap).toBeGreaterThanOrEqual(8);

    await page.click("#btn-lib-open-links");
    await page.click("#btn-lib-subview-add");
    const linkModal = page.locator('[data-modal-id="modal_lib_link_editor"]');
    await expect(linkModal.locator("#inp-link-title")).toHaveAttribute("placeholder", "FAA DRS PORTAL");
    await expect(linkModal.locator("#inp-link-url")).toHaveAttribute("placeholder", "https://drs.faa.gov");
    await linkModal.locator("#inp-link-title").fill("FAA DRS");
    await linkModal.locator("#inp-link-url").fill("https://drs.faa.gov");
    await linkModal.locator("#btn-link-editor-save").click();
    await page.locator("#lib-links-list button").last().click();
    const linkActionsModal = page.locator('[data-modal-id="modal_lib_link_actions"]');
    await expect(linkActionsModal.locator("#link-sheet-url")).toHaveText("https://drs.faa.gov/");
    await linkActionsModal.locator(".modal-close-x").click();
    await page.click("#btn-lib-subview-back");

    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-new-task");
    const taskModal = page.locator('.modal-box[aria-label="NEW PERSONAL TASK"]');
    await expect(taskModal.locator('label[for="sel-task-loto-type"]')).toHaveText("LOTO TYPE");
    await expect(taskModal.locator('label[for="inp-task-loto-loc"]')).toHaveText("PANEL / LOCATION");
    await expect(taskModal.locator('label[for="inp-task-loto-desc"]')).toHaveText("DESCRIPTION");
    await taskModal.locator(".modal-close-x").click();

    await page.click("#btn-lib-tab-toolbox");
    await page.click("#btn-toolbox-config-toggle");
    for (const id of ["torque", "units", "mix-ratio"]) {
      await page.click(`[data-cfg-tool-id="${id}"] button[data-placement="bar"]`);
    }
    const mixOrderRow = page.locator('[data-bar-order-tool-id="mix-ratio"]');
    await expectZeroTextTruncation(mixOrderRow.locator(".toolbox-tool-name"), "#3 MIX RATIO");
    const badgeStackedLine2 = await mixOrderRow.evaluate((row) => {
      const titleRect = row.querySelector(".toolbox-order-title-line")!.getBoundingClientRect();
      const badgeRect = row.querySelector(".toolbox-mobile-badge")!.getBoundingClientRect();
      return badgeRect.top >= titleRect.bottom - 1;
    });
    expect(badgeStackedLine2, "COMPACT BAR stacked onto line 2").toBe(true);
    await page.click("#btn-toolbox-config-toggle");

    // Q29.1.B: Sticky-header modal scroll check on DENSITY ALT at short landscape height (844x390)
    await page.setViewportSize({ width: 844, height: 390 });
    await page.click('.toolbox-tool-card[data-tool-id="density-alt"]');
    const daModal = page.locator('[data-modal-id="modal_tool_density-alt"]');
    await expectTouch44(daModal.locator(".modal-close-x"), "DENSITY ALT sticky close ✕");
    const daStickyOk = await daModal.evaluate((overlay) => {
      const modalBox = overlay.querySelector(".modal-box") as HTMLElement;
      const body = overlay.querySelector(".modal-body") as HTMLElement;
      const head = overlay.querySelector(".modal-head") as HTMLElement;
      body.scrollTop = 180;
      return body.scrollTop > 0 && Math.abs(head.getBoundingClientRect().top - modalBox.getBoundingClientRect().top) <= 2;
    });
    expect(daStickyOk, "DENSITY ALT header stays pinned while body scrolls").toBe(true);
    await daModal.locator(".modal-close-x").click();
    await page.setViewportSize({ width: 360, height: 800 });

    // Q29.4: TOOL BOX mobile portrait checks
    await page.click('.toolbox-tool-card[data-tool-id="timer-stopwatch"]');
    const tswModal = page.locator('[data-modal-id="modal_tool_timer-stopwatch"]');
    await expect(tswModal.locator('[data-tmr-preset-min="5"]')).toHaveClass(/active/);
    await tswModal.locator('[data-tmr-preset-min="15"]').click();
    await expect(tswModal.locator('[data-tmr-preset-min="15"]')).toHaveClass(/active/);
    await expect(tswModal.locator('[data-tmr-preset-min="5"]')).not.toHaveClass(/active/);
    await tswModal.getByRole("button", { name: "STOPWATCH", exact: true }).click();
    const lapsEmptyOk = await tswModal.locator("#sw-splits-list").evaluate((list) => {
      const cs = window.getComputedStyle(list.querySelector(".q19-neutral-banner")!);
      return cs.textAlign === "center" && parseFloat(cs.paddingTop) >= 12 && parseFloat(cs.paddingLeft) >= 10;
    });
    expect(lapsEmptyOk, "NO LAPS RECORDED YET centered and padded").toBe(true);
    await tswModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="calc"]');
    const calcModal = page.locator('[data-modal-id="modal_tool_calc"]');
    await calcModal.getByRole("button", { name: "FRAC MATH", exact: true }).click();
    await expect(calcModal.locator("#btn-frac-clear-a")).toHaveText("CLR");
    await expect(calcModal.locator("#btn-frac-clear-b")).toHaveText("CLR");
    await expectTouch44(calcModal.locator("#btn-frac-clear-a"), "FRAC MATH CLR A");
    await calcModal.locator("#btn-frac-clear-a").click();
    await expect(calcModal.locator("#inp-frac-term-a")).toHaveValue("0");
    const fracUtilGeom = await calcModal.evaluate((box) => {
      const signRect = box.querySelector("#btn-frac-sign")!.getBoundingClientRect();
      const useRect = box.querySelector("#btn-frac-use-result")!.getBoundingClientRect();
      return { gap: useRect.left - signRect.right, equalWidth: Math.abs(signRect.width - useRect.width) <= 2 };
    });
    expect(fracUtilGeom.gap).toBeGreaterThanOrEqual(7.5);
    expect(fracUtilGeom.equalWidth).toBe(true);
    await calcModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="torque"]');
    const torqueModal = page.locator('[data-modal-id="modal_tool_torque"]');
    const torqueChipOrder = await torqueModal.evaluate((box) => {
      const angleRect = box.querySelector("#inp-tool-torque-angle")!.getBoundingClientRect();
      const chipRect = box.querySelector(".tool-chip-row")!.getBoundingClientRect();
      const unitRect = box.querySelector("#sel-tool-torque-len-unit")!.getBoundingClientRect();
      return angleRect.bottom <= chipRect.top + 2 && chipRect.bottom <= unitRect.top + 2;
    });
    expect(torqueChipOrder).toBe(true);
    const chip90 = torqueModal.getByRole("button", { name: "SET ANGLE 90 DEGREES" });
    await chip90.click();
    await expect(chip90).toHaveClass(/active/);
    await torqueModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="mix-ratio"]');
    const mixModal = page.locator('[data-modal-id="modal_tool_mix-ratio"]');
    await expect(mixModal.locator(".mode-tab-btn").nth(1)).toHaveText("GIVEN PART A → ADD B");
    await expect(mixModal.locator(".tool-chip-btn", { hasText: "100:10" })).toHaveClass(/active/);
    await mixModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="drill-frac"]');
    const drillModal = page.locator('[data-modal-id="modal_tool_drill-frac"]');
    await expect(drillModal.getByRole("button", { name: "#30", exact: true })).toHaveClass(/active/);
    await drillModal.getByRole("button", { name: "3/16", exact: true }).click();
    await expect(drillModal.getByRole("button", { name: "3/16", exact: true })).toHaveClass(/active/);
    await drillModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="leak-rate"]');
    const leakModal = page.locator('[data-modal-id="modal_tool_leak-rate"]');
    await expect(leakModal.getByRole("button", { name: "5 MIN", exact: true })).toHaveClass(/active/);
    await leakModal.getByRole("button", { name: "15 MIN", exact: true }).click();
    await expect(leakModal.getByRole("button", { name: "15 MIN", exact: true })).toHaveClass(/active/);
    await leakModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="hardware"]');
    const hwModal = page.locator('[data-modal-id="modal_tool_hardware"]');
    await expect(hwModal.getByRole("button", { name: "AN4", exact: true })).toHaveClass(/active/);
    await hwModal.getByRole("button", { name: "AN6", exact: true }).click();
    await expect(hwModal.getByRole("button", { name: "AN6", exact: true })).toHaveClass(/active/);
    await hwModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="ruler"]');
    const rulerModal = page.locator('[data-modal-id="modal_tool_ruler"]');
    expect(
      await rulerModal.locator("#ruler-canvas").evaluate((c: HTMLCanvasElement) => c.width > 200 && c.height > 100)
    ).toBe(true);
    await rulerModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="tap-clear"]');
    const tapModal = page.locator('[data-modal-id="modal_tool_tap-clear"]');
    const nowrapSpans = tapModal.locator(".tool-output-card .u-nowrap");
    await expect(nowrapSpans.filter({ hasText: "(6.53 MM)" }).first()).toBeVisible();
    await expect(nowrapSpans.filter({ hasText: "(6.76 MM)" }).first()).toBeVisible();
    expect(
      await nowrapSpans.filter({ hasText: "(6.53 MM)" }).first().evaluate((el) => getComputedStyle(el).whiteSpace)
    ).toBe("nowrap");
    await tapModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="spread-avg"]');
    const spreadModal = page.locator('[data-modal-id="modal_tool_spread-avg"]');
    await expect(spreadModal.locator(".tool-purpose-banner")).toContainText("signed Δ from avg");
    await expect(spreadModal.locator(".tool-purpose-banner")).not.toContainText("δ");
    await spreadModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="sheet-metal"]');
    const smModal = page.locator('[data-modal-id="modal_tool_sheet-metal"]');
    const btlSideBySide = await smModal.evaluate((box) => {
      const cells = Array.from(box.querySelectorAll(".tool-output-kv"));
      const btl1 = cells.find((c) => c.textContent?.includes("BEND TANGENT LINE 1"));
      const btl2 = cells.find((c) => c.textContent?.includes("BEND TANGENT LINE 2"));
      return Boolean(btl1 && btl2 && Math.abs(btl1.getBoundingClientRect().top - btl2.getBoundingClientRect().top) <= 2);
    });
    expect(btlSideBySide, "BEND TANGENT LINE 2 sits beside BEND TANGENT LINE 1").toBe(true);
    await smModal.locator("#inp-sm-leg2").fill("");
    await expect(smModal.locator(".tool-output-subgrid")).not.toContainText("BEND TANGENT LINE 2");
    await smModal.getByRole("button", { name: "RIVET PROPORTIONS", exact: true }).click();
    await expect(smModal.locator(".tool-chip-btn", { hasText: "-4" })).toHaveClass(/active/);
    await smModal.locator(".modal-close-x").click();

    // 4. Q29.2.B & Q29.3.6: CREW LOBBIES SHARE QR icon parity, 100%-width Compact CREW COMMS VOICE, dimmed standby toggles & POCKET LOCK separator
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2929-TEST");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-lobbies-share-crew-qr svg")).toHaveCount(1);
    await expect(page.locator("#btn-lobbies-switch-qr svg")).toHaveCount(1);

    await page.locator("#page-lobbies .lobby-card").first().click();
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");
    const commsCompactGeom = await page.evaluate(() => {
      const pageEl = document.getElementById("page-comms")!;
      const pageCs = window.getComputedStyle(pageEl);
      const innerW = pageEl.clientWidth - parseFloat(pageCs.paddingLeft) - parseFloat(pageCs.paddingRight);
      const voiceW = document.querySelector(".comms-voice-panel")!.getBoundingClientRect().width;
      const rosterW = document.querySelector(".comms-roster-card")!.getBoundingClientRect().width;
      const topRect = document.querySelector(".comms-top-bar")!.getBoundingClientRect();
      const liveRect = document.getElementById("comms-conn-pill")!.getBoundingClientRect();
      return {
        voiceFullWidth: voiceW >= innerW - 2,
        rosterFullWidth: rosterW >= innerW - 2,
        liveCentered: Math.abs(liveRect.left + liveRect.width / 2 - (topRect.left + topRect.width / 2)) <= 28
      };
    });
    expect(commsCompactGeom).toEqual({ voiceFullWidth: true, rosterFullWidth: true, liveCentered: true });
    await expect(page.locator("#btn-comms-hot-mic")).toBeDisabled();
    await expect(page.locator("#btn-comms-speaker")).toBeDisabled();
    await expect(page.locator("#btn-comms-pocket-lock")).toBeDisabled();

    await page.click("#btn-comms-join-voice");
    await expect(page.locator("#btn-comms-pocket-lock")).toBeEnabled();
    await page.click("#btn-comms-pocket-lock");
    await expect(page.locator("#downlock-pocket-lock")).toContainText("LISTENING — CHANNEL QUIET");
    const slideBox = (await page.locator("#downlock-pocket-lock button").last().boundingBox())!;
    await page.mouse.move(slideBox.x + 20, slideBox.y + slideBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(slideBox.x + slideBox.width - 8, slideBox.y + slideBox.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator("#downlock-pocket-lock")).toBeHidden();
    await page.click("#btn-comms-back-leave");

    // 5. Q29.3.1, Q29.3.2, Q29.3.5, Q29.3.7: AIRCRAFT OVERVIEW, zero-truncation COWLS/LOTO headers, >=44px cowl [✕], 2-tier REMOVE FROM RAIL contrast & LOTO CONFIG polarity
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8918Q");
    await page.click("#btn-home-add-ac");

    await expect(page.locator("#page-overview .ac-top-flight-block")).not.toHaveClass(/card/);
    await expect(page.locator("#page-overview .notepad-input-row input")).toHaveAttribute(
      "placeholder",
      "AIRCRAFT NOTE..."
    );
    const actionableRemoveInk = await page.evaluate(() => {
      const rem = document.getElementById("btn-ac-remove-rail")!;
      return {
        ariaDisabled: rem.getAttribute("aria-disabled"),
        color: getComputedStyle(rem).color,
        primaryInk: getComputedStyle(document.body).color
      };
    });
    expect(actionableRemoveInk.ariaDisabled).toBeNull();
    expect(actionableRemoveInk.color).toBe(actionableRemoveInk.primaryInk);

    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await expectZeroTextTruncation(page.locator("#page-cowls .subpage-quiet-title"), "Compact COWLS / DOORS");
    const cowlCfgBtn = page.locator("#page-cowls .subpage-cfg-btn");
    await expectTouch44(cowlCfgBtn, "Compact COWLS [ ⚙ ]");
    expect((await cowlCfgBtn.boundingBox())!.width).toBeLessThanOrEqual(48);

    const firstCowlWrap = page.locator("#page-cowls .cowl-card-wrap").first();
    await firstCowlWrap.locator(".cowl-card").click();
    await expectTouch44(firstCowlWrap.locator(".cowl-reset-x"), "Open cowl [ ✕ ] reset");
    const cowlNoCollision = await firstCowlWrap.evaluate((wrap) => {
      const xRect = wrap.querySelector(".cowl-reset-x")!.getBoundingClientRect();
      const titleRect = wrap.querySelector(".cowl-card-title")!.getBoundingClientRect();
      const subEl = wrap.querySelector(".cowl-card-sub");
      const overlaps = (a: DOMRect, b: DOMRect) =>
        !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      if (overlaps(xRect, titleRect)) return false;
      return subEl ? !overlaps(xRect, subEl.getBoundingClientRect()) : true;
    });
    expect(cowlNoCollision).toBe(true);
    await page.click("#page-cowls .btn-back-ov");

    await expect(page.locator("#btn-ac-closeout")).toHaveAttribute("aria-disabled", "true");
    const blockedCloseoutInk = await page
      .locator("#btn-ac-closeout")
      .evaluate((el) => getComputedStyle(el).color);
    expect(blockedCloseoutInk).not.toBe(actionableRemoveInk.color);

    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expectZeroTextTruncation(page.locator("#page-loto .subpage-quiet-title"), "Compact LOTO STATUS");
    const lotoCfgBtn = page.locator("#page-loto .subpage-cfg-btn");
    await expectTouch44(lotoCfgBtn, "Compact LOTO [ ⚙ ]");
    await lotoCfgBtn.click();
    const lotoCfgModal = page.locator('.modal-box[aria-label="LOTO & COWLS CONFIG"]');
    await expect(lotoCfgModal.getByRole("button", { name: "+ ADD TYPE" })).toHaveClass(/btn-secondary/);
    await expect(lotoCfgModal.getByRole("button", { name: "RESET TO DEFAULTS" })).toHaveClass(/btn-danger/);
    await expect(lotoCfgModal.getByRole("button", { name: "DONE", exact: true })).toHaveClass(/btn-secondary/);
    await lotoCfgModal.locator("button", { hasText: "SHARE QR" }).click();
    await expect(page.locator(".modal-title").last()).toHaveText("SHARE LOTO & DOOR CONFIG");
    await page.locator(".modal-close-x").last().click();
    await lotoCfgModal.locator(".modal-close-x").click();

    // 6. Multi-Viewport (Compact + Wide) x 3-Theme (DARK / LIGHT / STEALTH) Zero-Overflow & Grid Matrix
    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.click("#rail-btn-profile");
      await page.click(`#btn-theme-${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const vp of ALL_VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoOverflow(page, `PROFILE ${theme} ${vp.name}`);
        await page.click("#rail-btn-weather");
        await expectNoOverflow(page, `WEATHER ${theme} ${vp.name}`);
        if (!vp.compact) {
          const singleRow5 = await page.evaluate(() => {
            const temp = document.querySelector(".wx-metric-temp")!.getBoundingClientRect();
            const altim = document.querySelector(".wx-metric-altim")!.getBoundingClientRect();
            return Math.abs(temp.top - altim.top) <= 2;
          });
          expect(singleRow5, `WEATHER 1x5 Wide row ${theme} ${vp.name}`).toBe(true);
        }
        await page.click("#rail-ac-list button");
        await expectNoOverflow(page, `OVERVIEW ${theme} ${vp.name}`);
      }
    }
  });
});
