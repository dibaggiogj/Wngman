import { type Page } from "@playwright/test";
import { expect, test } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "portrait-360", width: 360, height: 800 },
  { name: "portrait-390", width: 390, height: 844 },
  { name: "landscape-844", width: 844, height: 390 },
  { name: "ipad-834", width: 834, height: 1194 }
] as const;

interface E2eSpeechHooks {
  __lastSpeechRec?: { pushText: (t: string) => void };
  __processLocallyCrashCount?: number;
  __activeMockRoomWs?: {
    close: (code?: number, reason?: string) => void;
    onmessage?: (ev: { data: string }) => void;
  };
}

async function installQ12bMocks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__processLocallyCrashCount = 0;

    class SamsungSafeMockSpeechRecognition extends EventTarget {
      lang = "en-US";
      continuous = true;
      interimResults = true;
      maxAlternatives = 1;
      onstart: (() => void) | null = null;
      onaudiostart: (() => void) | null = null;
      onspeechstart: (() => void) | null = null;
      onresult: ((ev: unknown) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onend: (() => void) | null = null;

      constructor() {
        super();
        win.__lastSpeechRec = this;
      }

      get processLocally(): boolean {
        return false;
      }

      set processLocally(_v: boolean) {
        win.__processLocallyCrashCount =
          Number(win.__processLocallyCrashCount || 0) + 1;
        throw new Error("SAMSUNG_BLINK_SODA_TAB_CRASH");
      }

      start(): void {
        this.onstart?.();
      }

      stop(): void {
        setTimeout(() => this.onend?.(), 20);
      }

      abort(): void {}

      pushText(transcript: string): void {
        this.onresult?.({
          resultIndex: 0,
          results: {
            length: 1,
            0: { isFinal: false, length: 1, 0: { transcript } }
          }
        });
      }
    }

    win.SpeechRecognition = SamsungSafeMockSpeechRecognition;
    win.webkitSpeechRecognition = SamsungSafeMockSpeechRecognition;

    class E2eMockRoomWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = 0;
      url: string;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        if (url.includes("/api/room/ws") && !url.includes("passive=1")) {
          win.__activeMockRoomWs = this;
        }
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
                    clientId: u.searchParams.get("clientId") || "ccli_self",
                    deviceId: u.searchParams.get("deviceId") || "dev_self",
                    name: u.searchParams.get("name") || "SMITH J.",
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
        }, 12);
      }

      send(raw: string): void {
        try {
          const parsed = JSON.parse(raw) as { type?: string; text?: string };
          if (parsed.type === "chat" && parsed.text) {
            this.onmessage?.({
              data: JSON.stringify({
                type: "chat",
                message: {
                  id: `m_${Date.now()}`,
                  sender: "SMITH J.",
                  deviceId: "dev_self",
                  text: parsed.text,
                  ts: Date.now()
                }
              })
            });
          }
        } catch {
          // Ignore non-JSON frames
        }
      }

      close(code = 1000, reason = ""): void {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      }
    }

    win.WebSocket = E2eMockRoomWebSocket;
  });

  await page.route("**/api/**", async (route) => {
    const url = route.request().url();
    if (url.includes("/api/crew/unlock")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          crewToken: "wng_q12b_token.sig",
          inviteToken: "wng_q12b_invite.sig",
          groupId: "GRP_Q12B",
          isGrace: false,
          graceExpiresAt: null
        })
      });
    }
    if (url.includes("/api/room/ws-ticket")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          ticket: "GRP_Q12B.0123456789abcdef0123456789abcdef"
        })
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, statuses: {}, stationLobbies: [] })
    });
  });
}

async function assertZeroShiftAndRailClearanceOnHold(
  page: Page,
  params: {
    readonly label: string;
    readonly resolveVoiceBtnSelector: (width: number) => string;
    readonly anchoredControlSelectors: readonly string[];
    readonly sampleSpeech: string;
  }
): Promise<void> {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const voiceSel = params.resolveVoiceBtnSelector(vp.width);
    const allTrackedSels = [voiceSel, ...params.anchoredControlSelectors];

    const voiceBtn = page.locator(voiceSel);
    await voiceBtn.scrollIntoViewIfNeeded();
    await expect(voiceBtn).toBeVisible();

    const beforeTops = await page.evaluate((sels) => {
      return sels.map((sel) => {
        const el = document.querySelector<HTMLElement>(sel);
        return el ? el.getBoundingClientRect().top : null;
      });
    }, allTrackedSels);

    for (const [idx, topVal] of beforeTops.entries()) {
      expect(
        topVal,
        `${params.label}@${vp.name}: control ${allTrackedSels[idx]} present`
      ).not.toBeNull();
    }

    const box = (await voiceBtn.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;

    await page.mouse.move(cx, cy);
    await page.mouse.down();

    const hudCard = page.locator("#dictation-hud-card");
    await expect(hudCard).toBeVisible();

    await page.evaluate((speech) => {
      (window as unknown as E2eSpeechHooks).__lastSpeechRec?.pushText(speech);
    }, params.sampleSpeech);

    const duringSnapshot = await page.evaluate((sels) => {
      const rail = document.querySelector<HTMLElement>(".left-rail")!;
      const card = document.querySelector<HTMLElement>("#dictation-hud-card")!;
      const railRect = rail.getBoundingClientRect();
      const hudRect = card.getBoundingClientRect();
      const overflow =
        document.documentElement.scrollWidth > window.innerWidth + 1;
      const tops = sels.map((sel) => {
        const el = document.querySelector<HTMLElement>(sel);
        return el ? el.getBoundingClientRect().top : null;
      });
      return {
        tops,
        overflow,
        railRight: railRect.right,
        hudLeft: hudRect.left,
        hudRight: hudRect.right,
        hudTop: hudRect.top,
        hudBottom: hudRect.bottom,
        vw: window.innerWidth,
        vh: window.innerHeight
      };
    }, allTrackedSels);

    // 0px vertical Y-shift on all underlying composer controls
    for (let i = 0; i < beforeTops.length; i++) {
      expect(
        Math.abs((duringSnapshot.tops[i] ?? 0) - (beforeTops[i] ?? 0)),
        `${params.label}@${vp.name}: 0px Y-shift on ${allTrackedSels[i]}`
      ).toBe(0);
    }

    // Clears Left Rail and stays cleanly inside viewport bounds with zero overflow
    expect(
      duringSnapshot.hudLeft,
      `${params.label}@${vp.name}: HUD clears Left Rail`
    ).toBeGreaterThanOrEqual(duringSnapshot.railRight);
    expect(duringSnapshot.hudRight).toBeLessThanOrEqual(duringSnapshot.vw);
    expect(duringSnapshot.hudTop).toBeGreaterThanOrEqual(0);
    expect(duringSnapshot.hudBottom).toBeLessThanOrEqual(duringSnapshot.vh);
    expect(duringSnapshot.overflow).toBe(false);

    // Slide >= 60px away -> RELEASE TO CANCEL -> release discards cleanly
    const cancelX = cx > 180 ? cx - 72 : cx + 72;
    await page.mouse.move(cancelX, cy);
    await expect(page.locator("#wngman-dictation-hud")).toHaveClass(
      /is-cancel-armed/
    );
    await page.waitForTimeout(390);
    await page.mouse.up();
    await expect(page.locator("#wngman-dictation-hud")).toHaveCount(0);
  }
}

test.describe("MX Wngman Hotfix Queue #12B — Q12.7 Samsung Crash Fix & Q12.8 Zero-Shift Floating Dictation HUD", () => {
  test("Q12.7 & Q12.8: Zero processLocally mutation, 0px Y-shift across all 4 surfaces & 4 viewports, Left Rail clearance, unfocused Stage 2 edit/confirm, LOTO edit, CREW COMMS WS guard, and DARK/LIGHT/RED themes", async ({
    page
  }) => {
    await installQ12bMocks(page);
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.click("#rail-btn-home");

    // 1. HOME NOTEPAD: 0px Y-shift across all 4 viewports (portrait MIC & wide HOLD: VOICE -> NOTE)
    await assertZeroShiftAndRailClearanceOnHold(page, {
      label: "HOME_NOTEPAD",
      resolveVoiceBtnSelector: (w) =>
        w <= 480
          ? "#page-home .btn-notepad-mic"
          : "#page-home .notepad-voice-inline-btn",
      anchoredControlSelectors: [
        "#page-home .notepad-input-row input",
        "#page-home .notepad-add-btn"
      ],
      sampleSpeech: "check nose gear"
    });

    // Short < 350ms tap never flashes #dictation-hud-card and leaves 0 HUD elements
    await page.setViewportSize({ width: 360, height: 800 });
    const homeMic = page.locator("#page-home .btn-notepad-mic");
    await homeMic.scrollIntoViewIfNeeded();
    const hmBox = (await homeMic.boundingBox())!;
    await page.mouse.move(hmBox.x + hmBox.width / 2, hmBox.y + hmBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(90);
    await expect(page.locator("#dictation-hud-card")).toBeHidden();
    await page.mouse.up();
    await expect(page.locator("#wngman-dictation-hud")).toHaveCount(0);
    await expect(page.locator("#wngman-toast")).toContainText(
      "HOLD BUTTON DOWN WHILE SPEAKING"
    );

    // Stage 1 -> slide-out -> slide-back -> Stage 2 unfocused + DARK/LIGHT/RED themes + edit -> ADD NOTE
    await page.mouse.move(hmBox.x + hmBox.width / 2, hmBox.y + hmBox.height / 2);
    await page.mouse.down();
    await expect(page.locator("#dictation-hud-card")).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as E2eSpeechHooks).__lastSpeechRec?.pushText(
        "service nose strut"
      );
    });
    await page.mouse.move(hmBox.x + hmBox.width / 2 - 70, hmBox.y + hmBox.height / 2);
    await expect(page.locator("#wngman-dictation-hud")).toHaveClass(
      /is-cancel-armed/
    );
    await page.mouse.move(hmBox.x + hmBox.width / 2, hmBox.y + hmBox.height / 2);
    await expect(page.locator("#wngman-dictation-hud")).not.toHaveClass(
      /is-cancel-armed/
    );
    await page.waitForTimeout(390);
    await page.mouse.up();

    const noteTextarea = page.locator("#dictation-hud-textarea");
    await expect(noteTextarea).toHaveValue("SERVICE NOSE STRUT");
    const activeIdHome = await page.evaluate(
      () => document.activeElement?.id ?? ""
    );
    expect(activeIdHome).not.toBe("dictation-hud-textarea");

    // Verify DARK, LIGHT (Samsung lock), and RED themes on Stage 2 card
    for (const theme of ["dark", "light", "red"] as const) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute("data-theme", t);
      }, theme);
      const cardBg = await page.evaluate(
        () =>
          getComputedStyle(document.getElementById("dictation-hud-card")!)
            .backgroundColor
      );
      expect(cardBg).not.toBe("rgba(0, 0, 0, 0)");
    }
    await page.evaluate(() =>
      document.documentElement.setAttribute("data-theme", "dark")
    );

    await noteTextarea.fill("service nose strut to spec");
    await page.click("#btn-dictation-hud-confirm");
    await expect(
      page.locator("#page-home .note-text", {
        hasText: "SERVICE NOSE STRUT TO SPEC"
      })
    ).toBeVisible();
    await expect(page.locator("#page-home .notepad-clear-btn")).toBeVisible();

    // 2. AIRCRAFT OVERVIEW NOTEPAD & 3. LOTO STATUS
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText(
      "N8712L"
    );

    await assertZeroShiftAndRailClearanceOnHold(page, {
      label: "OVERVIEW_NOTEPAD",
      resolveVoiceBtnSelector: (w) =>
        w <= 480
          ? "#page-overview .btn-notepad-mic"
          : "#page-overview .notepad-voice-inline-btn",
      anchoredControlSelectors: [
        "#page-overview .notepad-input-row input",
        "#page-overview .notepad-add-btn"
      ],
      sampleSpeech: "check apu oil level"
    });

    // Overview Stage 2 Escape dismissal + ADD NOTE
    await page.setViewportSize({ width: 834, height: 1194 });
    const ovVoice = page.locator("#page-overview .notepad-voice-inline-btn");
    await ovVoice.scrollIntoViewIfNeeded();
    const ovBox = (await ovVoice.boundingBox())!;
    await page.mouse.move(ovBox.x + ovBox.width / 2, ovBox.y + ovBox.height / 2);
    await page.mouse.down();
    await page.evaluate(() => {
      (window as unknown as E2eSpeechHooks).__lastSpeechRec?.pushText(
        "discard this note"
      );
    });
    await page.waitForTimeout(400);
    await page.mouse.up();
    await expect(page.locator("#dictation-hud-textarea")).toHaveValue(
      "DISCARD THIS NOTE"
    );
    await page.keyboard.press("Escape");
    await expect(page.locator("#wngman-dictation-hud")).toHaveCount(0);
    await expect(page.locator("#page-overview .note-row")).toHaveCount(0);

    await page.mouse.move(ovBox.x + ovBox.width / 2, ovBox.y + ovBox.height / 2);
    await page.mouse.down();
    await page.evaluate(() => {
      (window as unknown as E2eSpeechHooks).__lastSpeechRec?.pushText(
        "check idg sight glass"
      );
    });
    await page.waitForTimeout(400);
    await page.mouse.up();
    await expect(page.locator("#dictation-hud-textarea")).toHaveValue(
      "CHECK IDG SIGHT GLASS"
    );
    await page.click("#btn-dictation-hud-confirm");
    await expect(
      page.locator("#page-overview .note-text", {
        hasText: "CHECK IDG SIGHT GLASS"
      })
    ).toBeVisible();

    // LOTO STATUS: 0px Y-shift across all 4 viewports + PANEL "P8-2" -> "P18-2" edit -> ADD LOTO
    await page
      .locator("#page-overview .ac-action-btn", { hasText: "LOTO" })
      .click();

    await assertZeroShiftAndRailClearanceOnHold(page, {
      label: "LOTO_STATUS",
      resolveVoiceBtnSelector: () => "#btn-loto-voice",
      anchoredControlSelectors: ["#btn-loto-form-toggle"],
      sampleSpeech: "P18 2 bravo 5 weather radar"
    });

    await page.setViewportSize({ width: 390, height: 844 });
    const lotoVoice = page.locator("#btn-loto-voice");
    await lotoVoice.scrollIntoViewIfNeeded();
    const lvBox = (await lotoVoice.boundingBox())!;
    await page.mouse.move(lvBox.x + lvBox.width / 2, lvBox.y + lvBox.height / 2);
    await page.mouse.down();
    await page.evaluate(() => {
      (window as unknown as E2eSpeechHooks).__lastSpeechRec?.pushText(
        "P8 dash 2 bravo 5 weather radar"
      );
    });
    await page.waitForTimeout(400);
    await page.mouse.up();

    const panelInp = page.locator("#dictation-hud-loto-panel");
    const gridInp = page.locator("#dictation-hud-loto-grid");
    const descInp = page.locator("#dictation-hud-loto-desc");
    await expect(panelInp).toHaveValue("P8-2");
    await expect(gridInp).toHaveValue("B5");
    await expect(descInp).toHaveValue("WEATHER RADAR");

    const activeLotoFocus = await page.evaluate(
      () => document.activeElement?.id ?? ""
    );
    expect(activeLotoFocus).not.toContain("dictation-hud-loto");

    await panelInp.fill("P18-2");
    await page.click("#btn-dictation-hud-confirm");
    await expect(page.locator("#page-loto .cb-panel-title")).toHaveText("P18-2");
    await expect(page.locator("#page-loto .cb-cell-name")).toHaveText(
      "WEATHER RADAR"
    );

    // 4. CREW COMMS: 0px Y-shift across all 4 viewports + unfocused Stage 2 + WebSocket drop guard + SEND CHAT
    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "WNG-1200-TEST");
    await page.click("#btn-lobbies-unlock-code");
    await page.fill("#inp-lobbies-find", "HANGAR 2");
    await page
      .locator("#page-lobbies button", { hasText: /\+ CREATE/ })
      .click();
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");

    await assertZeroShiftAndRailClearanceOnHold(page, {
      label: "CREW_COMMS",
      resolveVoiceBtnSelector: (w) =>
        w <= 480
          ? "#page-comms .btn-comms-mic"
          : "#page-comms .comms-voice-inline-btn",
      anchoredControlSelectors: [
        "#page-comms .comms-input-row input",
        "#page-comms .comms-send-btn"
      ],
      sampleSpeech: "ready on headset"
    });

    await page.setViewportSize({ width: 360, height: 800 });
    const commsMic = page.locator("#page-comms .btn-comms-mic");
    await commsMic.scrollIntoViewIfNeeded();
    const cmBox = (await commsMic.boundingBox())!;
    await page.mouse.move(cmBox.x + cmBox.width / 2, cmBox.y + cmBox.height / 2);
    await page.mouse.down();
    await page.evaluate(() => {
      (window as unknown as E2eSpeechHooks).__lastSpeechRec?.pushText(
        "chocks in brakes set"
      );
    });
    await page.waitForTimeout(400);
    await page.mouse.up();

    const chatHudArea = page.locator("#dictation-hud-textarea");
    await expect(chatHudArea).toHaveValue("CHOCKS IN BRAKES SET");
    const activeCommsFocus = await page.evaluate(
      () => document.activeElement?.id ?? ""
    );
    expect(activeCommsFocus).not.toBe("dictation-hud-textarea");

    // Simulate WebSocket drop mid-review -> disables SEND CHAT & renders 2-part notice without em-dash
    await page.evaluate(() => {
      (window as unknown as E2eSpeechHooks).__activeMockRoomWs?.close(
        1006,
        "DROP"
      );
    });
    await expect(page.locator("#btn-dictation-hud-confirm")).toBeDisabled();
    await expect(page.locator("#dictation-hud-offline-banner")).toBeVisible();
    await expect(
      page.locator("#dictation-hud-offline-banner")
    ).not.toContainText("—");

    // Wait for auto-reconnect (or trigger manual SYNC) -> SEND CHAT re-enables and sends
    await page.click("#btn-dictation-hud-cancel");
    await page.click("#btn-rail-sync");
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");

    await commsMic.scrollIntoViewIfNeeded();
    const cmBox2 = (await commsMic.boundingBox())!;
    await page.mouse.move(
      cmBox2.x + cmBox2.width / 2,
      cmBox2.y + cmBox2.height / 2
    );
    await page.mouse.down();
    await page.evaluate(() => {
      (window as unknown as E2eSpeechHooks).__lastSpeechRec?.pushText(
        "chocks in brakes set"
      );
    });
    await page.waitForTimeout(400);
    await page.mouse.up();
    await page.click("#btn-dictation-hud-confirm");
    await expect(
      page.locator("#page-comms .chat-text", {
        hasText: "CHOCKS IN BRAKES SET"
      })
    ).toBeVisible();

    const processLocallyCrashes = await page.evaluate(
      () => (window as unknown as E2eSpeechHooks).__processLocallyCrashCount ?? 0
    );
    expect(processLocallyCrashes).toBe(0);
  });
});
