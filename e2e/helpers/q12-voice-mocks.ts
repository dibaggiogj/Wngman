import { type Locator, type Page } from "@playwright/test";
import { expect } from "./q24-api-mocks";

export const VIEWPORTS = [
  { name: "portrait-360", width: 360, height: 800 },
  { name: "portrait-390", width: 390, height: 844 },
  { name: "landscape-844", width: 844, height: 390 },
  { name: "ipad-834", width: 834, height: 1194 }
] as const;

export interface TestWindowHooks {
  __lastSpeechRec?: { pushText: (t: string) => void };
  __activeMockRoomWs?: { onmessage?: (ev: { data: string }) => void };
}

export async function expectTouch44(loc: Locator): Promise<void> {
  await expect(loc).toBeVisible();
  const box = await loc.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(43.5);
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
}

export async function expectSingleRowNoOverflow(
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

export async function installMockSpeechAndHardware(page: Page): Promise<void> {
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

export async function mockCrewAndVoiceApis(page: Page): Promise<void> {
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
        crewToken: "dl_q12_token.sig",
        inviteToken: "dl_q12_invite.sig",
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
