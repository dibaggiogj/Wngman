import { type Locator, type Page } from "@playwright/test";
import { expect, holdElementWithMouse, test } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "portrait-360", width: 360, height: 800 },
  { name: "portrait-390", width: 390, height: 844 },
  { name: "landscape-844", width: 844, height: 390 },
  { name: "ipad-834", width: 834, height: 1194 }
] as const;

interface TestWindowHooks {
  __lastSpeechRec?: { pushText: (t: string) => void };
  __activeMockRoomWs?: { onmessage?: (ev: { data: string }) => void };
}

async function expectTouch44(loc: Locator): Promise<void> {
  await expect(loc).toBeVisible();
  const box = await loc.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(43.5);
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
}

async function expectSingleRowNoOverflow(
  page: Page,
  rowSelector: string,
  label: string
): Promise<void> {
  const res = await page.evaluate((sel) => {
    const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
    const row = document.querySelector<HTMLElement>(sel);
    if (!row) return { overflow, found: false, maxDeltaY: 999 };
    const isVis = (el: Element): boolean => {
      const st = getComputedStyle(el as HTMLElement);
      if (st.display === "none" || st.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const items = Array.from(row.children)
      .flatMap((c) =>
        getComputedStyle(c).display === "contents" ? Array.from(c.children) : [c]
      )
      .filter(isVis);
    if (items.length <= 1) return { overflow, found: true, maxDeltaY: 0 };
    const r0 = items[0]!.getBoundingClientRect();
    const mid0 = (r0.top + r0.bottom) / 2;
    let maxDeltaY = 0;
    for (const item of items.slice(1)) {
      const r = item.getBoundingClientRect();
      maxDeltaY = Math.max(maxDeltaY, Math.abs((r.top + r.bottom) / 2 - mid0));
    }
    return { overflow, found: true, maxDeltaY };
  }, rowSelector);

  expect(res.found, `${label}: row ${rowSelector} present`).toBe(true);
  expect(res.overflow, `${label}: zero horizontal overflow`).toBe(false);
  expect(res.maxDeltaY, `${label}: single visual row`).toBeLessThanOrEqual(12);
}

async function installMockSpeechAndHardware(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as Record<string, unknown>;

    class E2eMockSpeechRecognition extends EventTarget {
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
      get processLocally(): boolean {
        return false;
      }
      set processLocally(_v: boolean) {
        throw new Error("Q12_7_SAMSUNG_BLINK_SODA_CRASH");
      }
      constructor() {
        super();
        win.__lastSpeechRec = this;
      }
      start(): void {
        this.onstart?.();
      }
      stop(): void {
        setTimeout(() => this.onend?.(), 25);
      }
      abort(): void {}
      pushText(transcript: string): void {
        this.onresult?.({
          resultIndex: 0,
          results: { length: 1, 0: { isFinal: false, length: 1, 0: { transcript } } }
        });
      }
    }
    win.SpeechRecognition = E2eMockSpeechRecognition;
    win.webkitSpeechRecognition = E2eMockSpeechRecognition;

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async (constraints: MediaStreamConstraints) => {
          if (constraints.video) {
            const c = document.createElement("canvas");
            c.width = 320;
            c.height = 200;
            c.getContext("2d")!.fillRect(0, 0, 320, 200);
            return c.captureStream(10);
          }
          const track = {
            id: `mock_mic_${Date.now()}`,
            kind: "audio",
            label: "Mock Ramp Mic",
            enabled: true,
            muted: false,
            readyState: "live",
            onmute: null as (() => void) | null,
            onunmute: null as (() => void) | null,
            onended: null as (() => void) | null,
            stop(): void {
              this.readyState = "ended";
            }
          };
          return {
            id: `mock_stream_${Date.now()}`,
            active: true,
            getAudioTracks: () => [track],
            getVideoTracks: () => [],
            getTracks: () => [track]
          };
        }
      }
    });

    class E2eMockPeerConnection {
      ontrack: ((ev: unknown) => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      iceConnectionState = "connected";
      localDescription: RTCSessionDescriptionInit | null = null;
      remoteDescription: RTCSessionDescriptionInit | null = null;
      addTransceiver(track: MediaStreamTrack): unknown {
        return { mid: "0", sender: { track, replaceTrack: async () => {} } };
      }
      async createOffer(): Promise<RTCSessionDescriptionInit> {
        return { type: "offer", sdp: "v=0\r\na=rtpmap:111 opus/48000/2\r\n" };
      }
      async createAnswer(): Promise<RTCSessionDescriptionInit> {
        return { type: "answer", sdp: "v=0\r\na=rtpmap:111 opus/48000/2\r\n" };
      }
      async setLocalDescription(d: RTCSessionDescriptionInit): Promise<void> {
        this.localDescription = d;
      }
      async setRemoteDescription(d: RTCSessionDescriptionInit): Promise<void> {
        this.remoteDescription = d;
      }
      close(): void {}
    }
    win.RTCPeerConnection = E2eMockPeerConnection;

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
            const roster = [
              {
                clientId: u.searchParams.get("clientId") || "ccli_self",
                deviceId: u.searchParams.get("deviceId") || "dev_self",
                name: u.searchParams.get("name") || "SMITH J.",
                voiceJoined: false,
                talking: false,
                sfuSessionId: "",
                audioTrackName: ""
              }
            ];
            for (let idx = 1; idx <= 11; idx++) {
              roster.push({
                clientId: `peer_cli_${idx}`,
                deviceId: `peer_dev_${idx}`,
                name: idx === 1 ? "JONES M" : idx === 2 ? "CLARK R" : `TECH ${idx}`,
                voiceJoined: idx <= 2,
                talking: false,
                sfuSessionId: "",
                audioTrackName: ""
              });
            }
            this.onmessage?.({
              data: JSON.stringify({ type: "init", roster, messages: [] })
            });
          }
        }, 15);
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
}

async function mockCrewAndVoiceApis(page: Page): Promise<void> {
  await page.route("**/api/**", async (route) => {
    const url = route.request().url();
    const json = (body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body)
      });

    if (url.includes("/api/crew/unlock")) {
      return json({
        ok: true,
        crewToken: "wng_q12_token.sig",
        inviteToken: "wng_q12_invite.sig",
        groupId: "GRP_Q12",
        isGrace: false,
        graceExpiresAt: null
      });
    }
    if (url.includes("/api/room/ws-ticket")) {
      return json({
        ok: true,
        ticket: "GRP_Q12.0123456789abcdef0123456789abcdef"
      });
    }
    if (url.includes("/api/voice/turn")) {
      return json({
        iceServers: [
          {
            urls: ["turns:turn.cloudflare.com:443?transport=tcp"],
            username: "q12_turn_user",
            credential: "q12_turn_cred"
          }
        ]
      });
    }
    if (url.includes("/api/voice/sfu/session")) {
      return json({
        sessionId: "sfu_q12_sess",
        sessionProof: "a".repeat(64)
      });
    }
    if (url.includes("/api/voice/sfu/tracks/new")) {
      return json({
        sessionId: "sfu_q12_sess",
        tracks: [{ mid: "0", trackName: "mic_local" }],
        sessionDescription: {
          type: "answer",
          sdp: "v=0\r\na=rtpmap:111 opus/48000/2\r\n"
        }
      });
    }
    return json({ ok: true, statuses: {}, stationLobbies: [] });
  });
}

async function verifyCommsRoomAllParts(
  page: Page,
  roomLabel: string
): Promise<void> {
  await expect(page.locator("#page-comms")).toBeVisible();
  await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");

  await expect(
    page.locator("#page-comms .comms-messages .empty-note")
  ).toHaveText("NO MESSAGES IN THE LAST 10 HOURS");

  const chatInput = page.locator("#page-comms .comms-input-row input");
  await expect(chatInput).toHaveAttribute("placeholder", "CHAT MESSAGE...");

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const isPortrait = vp.width <= 480;

    await expect(page.locator("#page-comms .comms-chat-head")).toContainText(
      "SHIFT CHAT (CLEARS IN 10H)"
    );
    await expectSingleRowNoOverflow(
      page,
      "#page-comms .comms-chat-head",
      `${roomLabel}@${vp.name}:chat-head`
    );
    await expectSingleRowNoOverflow(
      page,
      "#page-comms .comms-roster-head",
      `${roomLabel}@${vp.name}:roster-head`
    );

    const sendBtn = page.locator("#page-comms .comms-send-btn");
    await expectTouch44(sendBtn);
    const sendBox = (await sendBtn.boundingBox())!;

    if (isPortrait) {
      await expect(page.locator("#page-comms .comms-roster-portrait-sub")).toBeVisible();
      await expect(page.locator("#page-comms .comms-roster-wide-sub")).toBeHidden();
      await expect(page.locator("#page-comms .comms-roster-count")).toHaveText("CREW ROSTER (12)");
      await expect(page.locator("#page-comms .comms-voice-inline-btn")).toBeHidden();

      const micBtn = page.locator("#page-comms .btn-comms-mic");
      await expectTouch44(micBtn);
      const micBox = (await micBtn.boundingBox())!;
      expect(micBox.x).toBeGreaterThanOrEqual(sendBox.x + sendBox.width - 1);
    } else {
      await expect(page.locator("#page-comms .comms-roster-wide-sub")).toBeVisible();
      await expect(page.locator("#page-comms .comms-roster-portrait-sub")).toBeHidden();
      await expect(page.locator("#page-comms .btn-comms-mic")).toBeHidden();

      const voiceBtn = page.locator("#page-comms .comms-voice-inline-btn");
      await expectTouch44(voiceBtn);
      await expect(voiceBtn).toHaveText("HOLD: VOICE → CHAT");
      const voiceBox = (await voiceBtn.boundingBox())!;
      expect(voiceBox.x).toBeGreaterThanOrEqual(sendBox.x + sendBox.width - 1);
    }

    await expectSingleRowNoOverflow(
      page,
      "#page-comms .comms-input-row",
      `${roomLabel}@${vp.name}:composer`
    );
  }

  // Q12.8 floating Stage 1 dictation HUD & >= 60px slide-to-cancel at 360x800 without shifting or hitting SEND
  await page.setViewportSize({ width: 360, height: 800 });
  const micBtn = page.locator("#page-comms .btn-comms-mic");
  const hud = page.locator("#wngman-dictation-hud");
  await micBtn.scrollIntoViewIfNeeded();
  const micBox = (await micBtn.boundingBox())!;
  const startX = micBox.x + micBox.width / 2;
  const startY = micBox.y + micBox.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await expect(hud).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as TestWindowHooks).__lastSpeechRec?.pushText("ready on headset");
  });
  await expect(hud.locator(".dictation-hud-live-text")).toHaveText("READY ON HEADSET");

  await page.mouse.move(startX - 72, startY);
  await expect(hud).toHaveClass(/is-cancel-armed/);
  await expect(hud.locator(".dictation-hud-status")).toHaveText("RELEASE TO CANCEL");
  await page.waitForTimeout(380);
  await page.mouse.up();
  await expect(hud).toHaveCount(0);
  await expect(chatInput).toHaveValue("");
  await expect(page.locator("#page-comms .chat-msg")).toHaveCount(0);
  await page.waitForTimeout(80);

  // Part 6: Voice-gated POCKET LOCK (disabled before JOIN VOICE, enabled when joined)
  const joinBtn = page.locator("#btn-comms-join-voice");
  const hotMicBtn = page.locator("#btn-comms-hot-mic");
  const lobbySpeakerBtn = page.locator("#btn-comms-speaker");
  const pocketBtn = page.locator("#btn-comms-pocket-lock");
  const pttBtn = page.locator("#btn-comms-ptt");

  await expect(joinBtn).toBeEnabled();
  await expect(hotMicBtn).toBeDisabled();
  await expect(lobbySpeakerBtn).toBeDisabled();
  await expect(pocketBtn).toBeDisabled();
  await expect(pttBtn).toBeDisabled();

  await joinBtn.click();
  await expect(joinBtn).toHaveText("LEAVE VOICE");
  await expect(pocketBtn).toBeEnabled();
  await expect(lobbySpeakerBtn).toBeEnabled();
  await expect(lobbySpeakerBtn).toHaveText("SPEAKER: ON");

  // Part 7: Clean OLED POCKET LOCK Overlay + 700ms Hold-to-Mute SPEAKER
  await pocketBtn.click();
  const overlay = page.locator("#wngman-pocket-lock");
  await expect(overlay).toBeVisible();

  const connFlag = page.locator("#pl-conn-flag");
  await expect(connFlag).toBeVisible();
  expect((await connFlag.textContent())?.trim()).toBe("");
  await expect(connFlag).toHaveClass(/is-live/);
  await expect(connFlag).toHaveAttribute("aria-label", "CONNECTION: LIVE");

  const overlayText = (await overlay.textContent()) ?? "";
  expect(overlayText).not.toContain("PTT STANDBY");
  expect(overlayText).not.toContain("SCREEN AWAKE");
  expect(overlayText).not.toContain("SPEAKER ON");

  const talkerReadout = page.locator("#pl-talker-readout");
  await expect(talkerReadout).toHaveText("LISTENING - CHANNEL QUIET");

  await page.evaluate(() => {
    (window as unknown as TestWindowHooks).__activeMockRoomWs?.onmessage?.({
      data: JSON.stringify({
        type: "roster",
        roster: [
          {
            clientId: "peer_cli_1",
            deviceId: "peer_dev_1",
            name: "JONES M",
            voiceJoined: true,
            talking: true,
            sfuSessionId: "s1",
            audioTrackName: "t1"
          }
        ]
      })
    });
  });
  await expect(talkerReadout).toHaveText("JONES M");

  await page.evaluate(() => {
    (window as unknown as TestWindowHooks).__activeMockRoomWs?.onmessage?.({
      data: JSON.stringify({
        type: "roster",
        roster: [
          {
            clientId: "peer_cli_1",
            deviceId: "peer_dev_1",
            name: "JONES M",
            voiceJoined: true,
            talking: true,
            sfuSessionId: "s1",
            audioTrackName: "t1"
          },
          {
            clientId: "peer_cli_2",
            deviceId: "peer_dev_2",
            name: "CLARK R",
            voiceJoined: true,
            talking: true,
            sfuSessionId: "s2",
            audioTrackName: "t2"
          }
        ]
      })
    });
  });
  await expect(talkerReadout).toHaveText("JONES M +1");

  // Top-right >= 44x44 px SPEAKER button: < 700ms tap & > 12px drag do NOT mute; 700ms hold toggles & syncs
  const plSpeakerBtn = page.locator("#btn-pl-speaker-mute");
  await plSpeakerBtn.scrollIntoViewIfNeeded();
  await expectTouch44(plSpeakerBtn);
  const spkBox = (await plSpeakerBtn.boundingBox())!;
  const sx = spkBox.x + spkBox.width / 2;
  const sy = spkBox.y + spkBox.height / 2;

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.waitForTimeout(180);
  await page.mouse.up();
  await expect(plSpeakerBtn).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#pl-speaker-cue")).toHaveText("PRESS & HOLD TO MUTE");

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx - 24, sy);
  await page.waitForTimeout(760);
  await page.mouse.up();
  await expect(plSpeakerBtn).toHaveAttribute("aria-pressed", "false");

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.waitForTimeout(760);
  await page.mouse.up();
  await expect(plSpeakerBtn).toHaveAttribute("aria-pressed", "true");
  await expect(plSpeakerBtn).toHaveClass(/is-muted/);
  await expect(lobbySpeakerBtn).toHaveText("SPEAKER: OFF");

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.waitForTimeout(760);
  await page.mouse.up();
  await expect(plSpeakerBtn).toHaveAttribute("aria-pressed", "false");
  await expect(lobbySpeakerBtn).toHaveText("SPEAKER: ON");

  // Part 6 (Q25.1): Keep POCKET LOCK active across transient Wi-Fi -> 5G offline blip ("VOICE RECONNECTING..."), auto-rejoin on online, and unlock via >= 44x44 left thumb slide
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
  });
  await expect(overlay).toBeVisible();
  await expect(connFlag).toHaveClass(/is-connecting/);
  await expect(talkerReadout).toHaveText("VOICE RECONNECTING...");

  await page.evaluate(() => {
    window.dispatchEvent(new Event("online"));
  });
  await expect(connFlag).toHaveClass(/is-live/);

  const unlockThumb = overlay.locator(".pl-unlock-thumb");
  await expectTouch44(unlockThumb);
  const unlockBtn = overlay.locator(".pl-unlock-btn");
  await unlockBtn.scrollIntoViewIfNeeded();
  const uBox = (await unlockBtn.boundingBox())!;
  const uxStart = uBox.x + 24;
  const uy = uBox.y + uBox.height / 2;
  await page.mouse.move(uxStart, uy);
  await page.mouse.down();
  await page.mouse.move(uBox.x + uBox.width - 12, uy, { steps: 6 });
  await page.mouse.up();
  await expect(overlay).toBeHidden();

  await joinBtn.click();
  await expect(pocketBtn).toBeDisabled();
  await expect(joinBtn).toHaveText("JOIN VOICE");
  await page.waitForTimeout(60);
}

test.describe("MX Wngman Build Queue #12 — Voice Engine Phase 1, Headerless NOTEPAD & CREW COMMS / POCKET LOCK", () => {
  test("Q12.1–Q12.3 & Q12.5: Headerless NOTEPAD parity, conditional CLEAR, full-width interim strip, reversible slide-to-cancel, and dash-less OEM VOICE -> LOTO across 360x800, 390x844, 844x390 & 834x1194", async ({
    page
  }) => {
    await installMockSpeechAndHardware(page);
    await mockCrewAndVoiceApis(page);
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.click("#rail-btn-home");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.locator("#page-home .notepad-title")).toHaveCount(0);
      await expect(page.locator("#page-home .notepad-clear-btn")).toBeHidden();
      await expectTouch44(page.locator("#page-home .notepad-header-bar .btn-notepad-cam"));
      await expectSingleRowNoOverflow(page, "#page-home .notepad-composer-row", `HOME@${vp.name}`);
    }

    await page.setViewportSize({ width: 360, height: 800 });
    const homeMic = page.locator("#page-home .btn-notepad-mic");
    const hud = page.locator("#wngman-dictation-hud");
    await homeMic.scrollIntoViewIfNeeded();
    const micBox = (await homeMic.boundingBox())!;
    const mx = micBox.x + micBox.width / 2;
    const my = micBox.y + micBox.height / 2;

    await page.mouse.move(mx, my);
    await page.mouse.down();
    await page.waitForTimeout(120);
    await page.mouse.up();
    await expect(page.locator("#wngman-toast")).toContainText("HOLD BUTTON DOWN WHILE SPEAKING");
    await expect(hud).toHaveCount(0);
    await expect(page.locator("#page-home .note-row")).toHaveCount(0);

    await page.mouse.move(mx, my);
    await page.mouse.down();
    await expect(hud).toBeVisible();

    await page.evaluate(() => {
      (window as unknown as TestWindowHooks).__lastSpeechRec?.pushText("inspect after cargo door");
    });
    await expect(hud.locator(".dictation-hud-live-text")).toHaveText("INSPECT AFT CARGO DOOR");

    await page.mouse.move(mx - 70, my);
    await expect(hud).toHaveClass(/is-cancel-armed/);
    await expect(hud.locator(".dictation-hud-status")).toHaveText("RELEASE TO CANCEL");

    await page.mouse.move(mx, my);
    await expect(hud).not.toHaveClass(/is-cancel-armed/);
    await expect(hud.locator(".dictation-hud-live-text")).toHaveText("INSPECT AFT CARGO DOOR");

    await page.waitForTimeout(420);
    await page.mouse.up();
    await expect(page.locator("#dictation-hud-textarea")).toHaveValue("INSPECT AFT CARGO DOOR");
    await page.click("#btn-dictation-hud-confirm");
    await expect(page.locator("#page-home .note-text", { hasText: "INSPECT AFT CARGO DOOR" })).toBeVisible();

    const homeClear = page.locator("#page-home .notepad-clear-btn");
    await expectTouch44(homeClear);
    await holdElementWithMouse(page, homeClear, 760);
    await page.locator(".modal-box button", { hasText: "DELETE" }).click();
    await expect(homeClear).toBeHidden();

    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("N8712L");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.locator("#page-overview .notepad-title")).toHaveCount(0);
      await expect(page.locator("#page-overview .notepad-clear-btn")).toBeHidden();
      await expectSingleRowNoOverflow(page, "#page-overview .notepad-composer-row", `OVERVIEW@${vp.name}`);
    }

    await page.click("#page-overview .notepad-header-bar .btn-notepad-cam");
    await page.click(".cam-shutter-btn");
    const ovClear = page.locator("#page-overview .notepad-clear-btn");
    await expectTouch44(ovClear);
    await page.click("#page-overview .photo-thumb-del");
    await page.locator(".modal-box button", { hasText: "DELETE" }).click();
    await expect(ovClear).toBeHidden();

    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    const lotoVoiceBtn = page.locator("#btn-loto-voice");
    await lotoVoiceBtn.scrollIntoViewIfNeeded();
    const lvBox = (await lotoVoiceBtn.boundingBox())!;
    await page.mouse.move(lvBox.x + lvBox.width / 2, lvBox.y + lvBox.height / 2);
    await page.mouse.down();
    await page.evaluate(() => {
      (window as unknown as TestWindowHooks).__lastSpeechRec?.pushText("P18 2 bravo 5 weather radar");
    });
    await page.waitForTimeout(420);
    await page.mouse.up();
    await expect(page.locator("#dictation-hud-loto-panel")).toHaveValue("P18-2");
    await expect(page.locator("#dictation-hud-loto-grid")).toHaveValue("B5");
    await expect(page.locator("#dictation-hud-loto-desc")).toHaveValue("WEATHER RADAR");
    await page.click("#btn-dictation-hud-confirm");

    await expect(page.locator("#page-loto .cb-panel-title")).toHaveText("P18-2");
    await expect(page.locator("#page-loto .cb-cell-name")).toHaveText("WEATHER RADAR");
  });

  test("Q12.6: Identical single-row composer, single-row headers, simplified empty state, voice-gated POCKET LOCK, clean OLED overlay, and 700ms hold-to-mute SPEAKER in BOTH Station CREW LOBBIES and A/C LOBBIES", async ({
    page
  }) => {
    await installMockSpeechAndHardware(page);
    await mockCrewAndVoiceApis(page);
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "WNG-1200-TEST");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    await page.fill("#inp-lobbies-find", "LINE MX");
    await page.locator("#page-lobbies button", { hasText: /\+ CREATE/ }).click();
    await verifyCommsRoomAllParts(page, "STATION_LOBBY");

    await page.click("#btn-comms-back-leave");
    await expect(page.locator("#page-lobbies")).toBeVisible();

    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await page.locator("#page-overview .ac-action-btn.btn-comms-ac").click();
    await verifyCommsRoomAllParts(page, "AC_LOBBY");
  });
});
