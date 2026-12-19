import { type Locator, type Page } from "@playwright/test";
import { expect } from "./q24-api-mocks";

export const ALL_VIEWPORTS = [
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

export async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.width, `${label} width >= 44`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44`).toBeGreaterThanOrEqual(43.5);
}

export async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: zero horizontal overflow`).toBe(false);
}

export async function expectZeroTextTruncation(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const clipped = await loc.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(clipped, `${label}: zero ellipsis/clipping`).toBe(false);
}

export async function installQueue29Mocks(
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
