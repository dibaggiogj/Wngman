import { type Page } from "@playwright/test";
import {
  expect,
  installTypedWorkerApiMocks,
  test
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "compact-360x800", width: 360, height: 800 },
  { name: "compact-390x844", width: 390, height: 844 },
  { name: "wide-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

const THEMES = ["dark", "light", "red"] as const;

async function installMockCameraAndVoiceWebRtc(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const makeVideoOrAudioStream = (constraints?: MediaStreamConstraints): MediaStream => {
      if (constraints?.audio && !constraints?.video) {
        const ac = new AudioContext();
        const dest = ac.createMediaStreamDestination();
        return dest.stream;
      }
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 200;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#f59e0b";
      ctx.fillText("Q34", 20, 100);
      return c.captureStream(15);
    };

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async (c?: MediaStreamConstraints) => makeVideoOrAudioStream(c)
      }
    });

    class MockE2ePeerConnection {
      iceConnectionState = "connected";
      connectionState = "connected";
      ontrack: unknown = null;
      oniceconnectionstatechange: unknown = null;
      onconnectionstatechange: unknown = null;
      private readonly transceivers: {
        mid: string;
        direction: string;
        sender: { track: MediaStreamTrack | null };
      }[] = [];

      addTransceiver(trackOrKind: MediaStreamTrack | string): unknown {
        const tr = {
          mid: String(this.transceivers.length),
          direction: "sendonly",
          sender: {
            track: typeof trackOrKind === "string" ? null : trackOrKind
          }
        };
        this.transceivers.push(tr);
        return tr;
      }

      getTransceivers(): unknown[] {
        return this.transceivers;
      }

      async createOffer(): Promise<RTCSessionDescriptionInit> {
        return { type: "offer", sdp: "v=0\r\na=mid:0\r\n" };
      }

      async createAnswer(): Promise<RTCSessionDescriptionInit> {
        return { type: "answer", sdp: "v=0\r\na=mid:0\r\n" };
      }

      async setLocalDescription(): Promise<void> {}
      async setRemoteDescription(): Promise<void> {}
      close(): void {
        this.connectionState = "closed";
      }
    }

    (window as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection =
      MockE2ePeerConnection;

    class MockE2eRoomWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 0;
      url: string;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        setTimeout(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.onopen?.();
          if (url.includes("/api/room/ws")) {
            const u = new URL(url);
            this.onmessage?.({
              data: JSON.stringify({
                type: "init",
                roster: [
                  {
                    clientId: u.searchParams.get("clientId") || "ccli_q34",
                    deviceId: u.searchParams.get("deviceId") || "dev_q34",
                    name: u.searchParams.get("name") || "SMITH J",
                    voiceJoined: false,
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

    (window as unknown as { WebSocket: unknown }).WebSocket = MockE2eRoomWebSocket;
  });

  await page.route("**/api/faa-shard/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({})
    });
  });

  await page.route("**/api/lobbies/create", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true })
    });
  });

  await page.route("**/api/weather**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        station: "KDAL",
        station3: "DAL",
        lat: 32.8471,
        lon: -96.8518,
        tempC: 22,
        humidityPct: 45,
        windDirDeg: 180,
        windSpeedKt: 10,
        windGustKt: null,
        altimeterInHg: 29.92,
        rawMetar: "KDAL 141953Z 18010KT 10SM CLR 22/10 A2992",
        alerts: [],
        hourly: [
          {
            timeIso: "2026-12-14T20:00:00Z",
            tempC: 22,
            windSpeedKt: 10,
            windDirDeg: 180,
            popPct: 0,
            shortForecast: "CLEAR"
          }
        ],
        fetchedAt: Date.now()
      })
    });
  });

  const transparentPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64"
  );
  await page.route("**/api/tiles/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: transparentPng
    });
  });

  await page.route("**/api/voice/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/api/voice/turn")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ iceServers: [] })
      });
    }
    if (url.includes("/api/voice/sfu/session")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ sessionId: "sfu_q34", sessionProof: "a".repeat(64) })
      });
    }
    if (url.includes("/api/voice/sfu/tracks/new")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sessionId: "sfu_q34",
          tracks: [{ mid: "0", trackName: "mic_q34" }],
          sessionDescription: { type: "answer", sdp: "v=0\r\n" }
        })
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true })
    });
  });
}

async function setTheme(page: Page, theme: "dark" | "light" | "red"): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.body.setAttribute("data-theme", t);
  }, theme);
}

async function dispatchContextMenuPrevented(
  page: Page,
  selector: string
): Promise<boolean> {
  return page.evaluate((sel) => {
    const el = sel === "body" ? document.body : document.querySelector(sel);
    if (!el) throw new Error(`Missing selector: ${sel}`);
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, selector);
}

test.describe("DownLock HUD Build Queue #34 — Touch, Hold, Input, Overscroll & Night RED Hygiene", () => {
  test("Q34.2 & Q34.3: overscroll-behavior, -webkit-user-drag, Night RED native chrome, focus-visible rings, scoped contextmenu suppression, 0 number/search inputs, and Unicode dash tail/C-B parsing across viewports & themes", async ({
    page
  }) => {
    await installMockCameraAndVoiceWebRtc(page);
    await installTypedWorkerApiMocks(page);
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.click("#rail-btn-home");

    // 1. Multi-viewport & 3-theme overscroll, drag, accent-color, date-picker filter & focus-visible verification
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const theme of THEMES) {
        await setTheme(page, theme);
        const hygiene = await page.evaluate((isShortLandscape) => {
          const htmlSt = getComputedStyle(document.documentElement);
          const bodySt = getComputedStyle(document.body);
          const mainSt = getComputedStyle(document.getElementById("main-scroll")!);
          const railSt = getComputedStyle(document.getElementById("left-rail")!);
          const midSt = getComputedStyle(document.querySelector(".rail-zone-middle")!);
          const btnEl = document.getElementById("rail-btn-home") as HTMLButtonElement;
          const svgEl = btnEl.querySelector("svg")!;
          const inpEl = document.querySelector<HTMLInputElement>("#page-home .nose-launcher-row input")!;
          const inpSt = getComputedStyle(inpEl);

          const dummyColor = document.createElement("span");
          dummyColor.style.color = "var(--accent)";
          document.body.appendChild(dummyColor);
          const resolvedAccent = getComputedStyle(dummyColor).color;
          dummyColor.remove();

          return {
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            htmlOverscroll: htmlSt.overscrollBehavior,
            bodyOverscroll: bodySt.overscrollBehavior,
            mainOverscroll: mainSt.overscrollBehavior,
            railContainerOverscroll: isShortLandscape
              ? railSt.overscrollBehavior
              : midSt.overscrollBehavior,
            btnUserDrag: getComputedStyle(btnEl).getPropertyValue("-webkit-user-drag").trim(),
            svgUserDrag: getComputedStyle(svgEl).getPropertyValue("-webkit-user-drag").trim(),
            inputAccentColor: inpSt.accentColor,
            resolvedAccent,
            dateFilterToken: htmlSt.getPropertyValue("--date-picker-filter").trim()
          };
        }, vp.height <= 500);

        expect(hygiene.overflow, `zero overflow @ ${vp.name}/${theme}`).toBe(false);
        expect(hygiene.htmlOverscroll).toBe("none");
        expect(hygiene.bodyOverscroll).toBe("none");
        expect(hygiene.mainOverscroll).toBe("contain");
        expect(hygiene.railContainerOverscroll).toBe("contain");
        expect(hygiene.btnUserDrag).toBe("none");
        expect(hygiene.svgUserDrag).toBe("none");
        expect(hygiene.inputAccentColor).toBe(hygiene.resolvedAccent);
        if (theme === "red") {
          expect(hygiene.dateFilterToken).toContain("hue-rotate");
        } else {
          expect(hygiene.dateFilterToken).toBe("none");
        }
      }
    }

    await setTheme(page, "red");
    await page.setViewportSize({ width: 834, height: 1194 });

    // Programmatic .focus() triggers :focus:not(:focus-visible) -> outline none; keyboard Tab triggers :focus-visible -> 2px solid var(--accent)
    const programmaticOutline = await page.evaluate(() => {
      const btn = document.getElementById("rail-btn-library") as HTMLButtonElement;
      btn.focus();
      return getComputedStyle(btn).outlineStyle;
    });
    expect(programmaticOutline).toBe("none");

    await page.keyboard.press("Tab");
    const kbOutline = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el.tagName !== "BUTTON") return { matchesFocusVisible: false, style: "", color: "", accent: "" };
      const st = getComputedStyle(el);
      const probe = document.createElement("span");
      probe.style.color = "var(--accent)";
      document.body.appendChild(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      return {
        matchesFocusVisible: el.matches(":focus-visible"),
        style: st.outlineStyle,
        color: st.outlineColor,
        accent
      };
    });
    if (kbOutline.matchesFocusVisible) {
      expect(kbOutline.style).toBe("solid");
      expect(kbOutline.color).toBe(kbOutline.accent);
    }

    // 2. Horizontal strip overscroll-behavior-x: contain across all horizontal ribbons & live WEATHER hourly strip
    const horizontalOverscrolls = await page.evaluate(() => {
      const classes = [
        "lib-quick-cat-tabs",
        "wx-hourly-strip",
        "shift-board-pages-group",
        "ruler-cal-stage"
      ];
      return classes.map((cls) => {
        const probe = document.createElement("div");
        probe.className = cls;
        document.body.appendChild(probe);
        const val = getComputedStyle(probe).overscrollBehaviorX;
        probe.remove();
        return [cls, val] as const;
      });
    });
    for (const [cls, val] of horizontalOverscrolls) {
      expect(val, `${cls} overscroll-behavior-x`).toBe("contain");
    }

    // Verify 0 type="number" / type="search" in LIBRARY & TOOL BOX modals
    await page.click("#rail-btn-library");
    await page.locator("#page-library .mode-tab-btn", { hasText: "TOOL BOX" }).click();
    await page.locator('.toolbox-tool-card[data-tool-id="torque"]').click();
    await expect(page.locator(".modal-overlay")).toBeVisible();
    const modalOverscroll = await page.evaluate(
      () => getComputedStyle(document.querySelector(".modal-overlay")!).overscrollBehavior
    );
    expect(modalOverscroll).toBe("contain");
    await expect(page.locator('input[type="number"], input[type="search"]')).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.click("#rail-btn-weather");
    await expect(page.locator(".wx-hourly-strip")).toBeVisible();
    const wxStripOverscrollX = await page.evaluate(
      () => getComputedStyle(document.querySelector(".wx-hourly-strip")!).overscrollBehaviorX
    );
    expect(wxStripOverscrollX).toBe("contain");

    // 3. NOTEPAD free-text autocorrect preserved + PHOTO VIEWER draggable=false + .photo-markup-canvas scoped contextmenu
    await page.click("#rail-btn-home");
    const notepadInputSelector = "#page-home .notepad-input-row input";
    expect(await page.locator(notepadInputSelector).getAttribute("autocorrect")).not.toBe("off");
    expect(await dispatchContextMenuPrevented(page, notepadInputSelector)).toBe(false);
    expect(await dispatchContextMenuPrevented(page, "body")).toBe(false);
    expect(await dispatchContextMenuPrevented(page, "#page-home .btn-notepad-mic")).toBe(true);

    await page.click("#page-home .notepad-collapse-head .btn-notepad-cam");
    await expect(page.locator(".cam-shutter-btn")).toBeVisible();
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#page-home .photo-thumb-img")).toBeVisible();
    expect(
      await page.locator("#page-home .photo-thumb-img").evaluate((el: HTMLImageElement) => el.draggable)
    ).toBe(false);

    await page.click("#page-home .photo-thumb-btn");
    await expect(page.locator(".photo-viewer-img")).toBeVisible();
    const viewerChecks = await page.evaluate(() => {
      const img = document.querySelector<HTMLImageElement>(".photo-viewer-img")!;
      const stage = document.querySelector<HTMLElement>(".photo-viewer-stage")!;
      return {
        draggable: img.draggable,
        userDrag: getComputedStyle(img).getPropertyValue("-webkit-user-drag").trim(),
        stageOverscroll: getComputedStyle(stage).overscrollBehavior
      };
    });
    expect(viewerChecks).toEqual({
      draggable: false,
      userDrag: "none",
      stageOverscroll: "contain"
    });

    await page.click("#btn-photo-viewer-markup");
    await expect(page.locator(".photo-markup-canvas")).toBeVisible();
    expect(await dispatchContextMenuPrevented(page, ".photo-markup-canvas")).toBe(true);
    expect(await dispatchContextMenuPrevented(page, "body")).toBe(false);
    await page.click("#btn-markup-cancel");
    await page.click(".modal-close-x");

    // 4. Live UI iPadOS smart en-dash foreign tail launch (9V–SMA -> 9V-SMA) & LOTO C/B splitter (P18–2 B5 -> P18-2 / B / 5) + LOTO DESCRIPTION autocorrect preserved
    await page.fill("#home-tail-input", "9V\u2013SMA");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview")).toBeVisible();
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("9V-SMA");

    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expect(page.locator("#page-loto")).toBeVisible();
    const addLotoToggle = page.locator("#btn-loto-form-toggle");
    if ((await addLotoToggle.getAttribute("aria-expanded")) === "false") {
      await addLotoToggle.click();
    }
    const lotoDescInput = page.locator("#loto-desc-input");
    expect(await lotoDescInput.getAttribute("autocorrect")).not.toBe("off");
    expect(await dispatchContextMenuPrevented(page, "#loto-desc-input")).toBe(false);

    await page.fill("#loto-location-input", "P18\u20132 B5");
    await lotoDescInput.fill("WX RADAR R/T");
    await page.click("#btn-loto-save");
    await expect(page.locator("#page-loto")).toContainText("P18-2");

    // 5. CREW COMMS (#btn-comms-ptt, .comms-messages) & POCKET LOCK (.pl-ptt-zone, .pl-unlock-btn) scoped contextmenu
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
    await page.click("#btn-lobbies-unlock-code");
    await page.fill("#inp-lobbies-find", "LINE MX");
    await page.locator("#page-lobbies button", { hasText: /\+ CREATE/ }).click();
    await expect(page.locator("#page-comms")).toBeVisible();

    const commsMessagesOverscroll = await page.evaluate(
      () => getComputedStyle(document.querySelector(".comms-messages")!).overscrollBehavior
    );
    expect(commsMessagesOverscroll).toBe("contain");
    expect(await page.locator(".comms-input-row input").getAttribute("autocorrect")).not.toBe("off");
    expect(await dispatchContextMenuPrevented(page, ".comms-input-row input")).toBe(false);

    await page.click("#btn-comms-join-voice");
    await expect(page.locator("#btn-comms-ptt")).toBeVisible();
    expect(await dispatchContextMenuPrevented(page, "#btn-comms-ptt")).toBe(true);
    expect(await dispatchContextMenuPrevented(page, "body")).toBe(false);

    await page.click("#btn-comms-pocket-lock");
    await expect(page.locator(".pocket-lock-overlay")).toBeVisible();
    expect(await dispatchContextMenuPrevented(page, ".pl-ptt-zone")).toBe(true);
    expect(await dispatchContextMenuPrevented(page, ".pl-unlock-btn")).toBe(true);
    expect(await dispatchContextMenuPrevented(page, "body")).toBe(false);

    const unlockBar = page.locator(".pl-unlock-btn");
    const uBox = (await unlockBar.boundingBox())!;
    await page.mouse.move(uBox.x + 20, uBox.y + uBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(uBox.x + uBox.width - 12, uBox.y + uBox.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator(".pocket-lock-overlay")).toBeHidden();

    // 6. Desktop /#studio route: 0 type="number" / type="search" inputs & .studio-root / .studio-tabs-bar overscroll containment
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto("/#studio");
    await expect(page.locator("#studio-root")).toBeVisible();
    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-tabs-bar")).toBeVisible();
    const studioOverscroll = await page.evaluate(() => ({
      root: getComputedStyle(document.querySelector(".studio-root")!).overscrollBehavior,
      tabsX: getComputedStyle(document.querySelector(".studio-tabs-bar")!).overscrollBehaviorX
    }));
    expect(studioOverscroll).toEqual({ root: "contain", tabsX: "contain" });

    for (const tabName of [
      "COMPANY PROFILE",
      "FLEET",
      "DOCUMENTS",
      "TASKS",
      "LOTO CONFIG",
      "PHONE & LINKS",
      "PUBLISH"
    ]) {
      await page.locator("#studio-tabs-bar .studio-tab-btn", { hasText: tabName }).click();
      await expect(page.locator('input[type="number"], input[type="search"]')).toHaveCount(0);
    }
  });

  test("Q34.3: coarse touch pointer context enforces (hover: hover) === false with zero sticky :hover background leakage on tapped buttons", async ({
    browser
  }) => {
    const touchContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce"
    });
    const touchPage = await touchContext.newPage();
    try {
      await installMockCameraAndVoiceWebRtc(touchPage);
      await installTypedWorkerApiMocks(touchPage);
      await touchPage.goto("/");

      await touchPage.fill("#prof-last-name", "smith");
      await touchPage.fill("#prof-first-initial", "j");
      await touchPage.fill("#prof-station", "dal");
      await touchPage.getByRole("button", { name: "737-800", exact: true }).click();
      await touchPage.click("#rail-btn-home");

      const hoverMediaMatches = await touchPage.evaluate(
        () => window.matchMedia("(hover: hover)").matches
      );
      expect(hoverMediaMatches).toBe(false);

      // Tap a non-active button (HOME GUIDE [ ? ] -> close modal) and confirm its resting background matches pre-tap (never sticky --surface-hover!)
      const guideBtn = touchPage.locator("#btn-brand-guide");
      await expect(guideBtn).toBeVisible();
      const beforeBg = await guideBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
      await guideBtn.tap();
      await expect(touchPage.locator(".modal-overlay")).toBeVisible();
      await touchPage.locator(".modal-close-x").tap();
      await expect(touchPage.locator(".modal-overlay")).toHaveCount(0);

      const afterBg = await guideBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(afterBg).toBe(beforeBg);
    } finally {
      await touchContext.close();
    }
  });
});
