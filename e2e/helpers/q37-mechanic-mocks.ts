import type { Locator, Page } from "@playwright/test";
import { encodeQrMatrix } from "../../src/features/qr-sync/qr-encoder";
import { expect, installTypedWorkerApiMocks } from "./q24-api-mocks";

export const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800, compact: true },
  { name: "landscape-844x390", width: 844, height: 390, compact: false },
  { name: "ipad-834x1194", width: 834, height: 1194, compact: false }
] as const;

export const THEMES = ["dark", "light", "stealth"] as const;

export async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

export async function expectZeroOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label} zero horizontal overflow`).toBe(false);
}

export async function buildQrPngBuffer(page: Page, text: string): Promise<Buffer> {
  const matrix = encodeQrMatrix(text);
  const dataUrl = await page.evaluate(
    ({ size, modules }) => {
      const quiet = 4;
      const scale = 6;
      const dim = (size + quiet * 2) * scale;
      const c = document.createElement("canvas");
      c.width = dim;
      c.height = dim;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, dim, dim);
      ctx.fillStyle = "#000000";
      for (let r = 0; r < size; r++) {
        for (let col = 0; col < size; col++) {
          if (modules[r]?.[col]) {
            ctx.fillRect((col + quiet) * scale, (r + quiet) * scale, scale, scale);
          }
        }
      }
      return c.toDataURL("image/png");
    },
    { size: matrix.size, modules: matrix.modules }
  );
  return Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64");
}

export async function seedLegacyRedTheme(page: Page): Promise<void> {
  await page.evaluate(async () => {
    localStorage.setItem("downlock_theme_v1", "red");
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open("downlock_db_v1");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("profile_prefs", "readwrite");
        const st = tx.objectStore("profile_prefs");
        const getReq = st.get("singleton");
        getReq.onsuccess = () => {
          st.put({ ...(getReq.result ?? { key: "singleton" }), theme: "red" });
        };
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
    });
  });
}

export async function readStealthBootState(page: Page): Promise<{
  lsTheme: string | null;
  idbTheme: string;
  metaColor: string | null | undefined;
  bg: string;
  scrim: string;
}> {
  return page.evaluate(async () => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--modal-scrim)";
    document.body.appendChild(probe);
    const scrim = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const idbTheme = await new Promise<string>((resolve) => {
      const req = indexedDB.open("downlock_db_v1");
      req.onsuccess = () => {
        const db = req.result;
        const g = db
          .transaction("profile_prefs", "readonly")
          .objectStore("profile_prefs")
          .get("singleton");
        g.onsuccess = () => {
          db.close();
          resolve(String(g.result?.theme ?? ""));
        };
      };
    });
    return {
      lsTheme: localStorage.getItem("downlock_theme_v1"),
      idbTheme,
      metaColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
      bg: getComputedStyle(document.body).backgroundColor,
      scrim
    };
  });
}

export async function installMechanicMocks(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const makeStream = (constraints?: MediaStreamConstraints): MediaStream => {
      if (constraints?.audio && !constraints?.video) {
        return new AudioContext().createMediaStreamDestination().stream;
      }
      const c = document.createElement("canvas");
      c.width = 320;
      c.height = 200;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#1d4ed8";
      ctx.fillRect(0, 0, 320, 200);
      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(24, 24, 120, 80);
      return c.captureStream(15);
    };

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async (c?: MediaStreamConstraints) => makeStream(c) }
    });

    class MockPeerConnection {
      iceConnectionState = "connected";
      connectionState = "connected";
      private readonly transceivers: unknown[] = [];
      addTransceiver(t: MediaStreamTrack | string): unknown {
        const tr = {
          mid: String(this.transceivers.length),
          direction: "sendonly",
          sender: { track: typeof t === "string" ? null : t }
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
    (window as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = MockPeerConnection;

    class MockRoomSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 0;
      url: string;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      constructor(url: string) {
        this.url = url;
        setTimeout(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.onopen?.();
          if (url.includes("/api/room/ws")) {
            this.onmessage?.({
              data: JSON.stringify({
                type: "init",
                roster: [
                  { memberId: "mbr_q37", name: "SMITH J.", voiceJoined: false, talking: false }
                ],
                messages: []
              })
            });
          }
        }, 10);
      }
      send(raw: string): void {
        try {
          const parsed = JSON.parse(raw) as { type?: string; text?: string };
          if (parsed.type === "chat" && parsed.text) {
            this.onmessage?.({
              data: JSON.stringify({
                type: "chat",
                message: {
                  id: `msg_${Date.now()}_${Math.random()}`,
                  sender: "SMITH J.",
                  senderMemberId: "mbr_q37",
                  text: parsed.text,
                  ts: Date.now()
                }
              })
            });
          }
        } catch {
          // Ignore ping
        }
      }
      close(code = 1000, reason = ""): void {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      }
    }
    (window as unknown as { WebSocket: unknown }).WebSocket = MockRoomSocket;
  });

  await installTypedWorkerApiMocks(page);
  const jsonOk = (body: unknown) => ({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body)
  });
  await page.route("**/api/faa-shard/**", (r) => r.fulfill(jsonOk({})));
  await page.route("**/api/lobbies/create", (r) => r.fulfill(jsonOk({ ok: true })));
  await page.route("**/api/weather**", (r) =>
    r.fulfill(
      jsonOk({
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
    )
  );
  const tilePng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64"
  );
  await page.route("**/api/tiles/**", (r) =>
    r.fulfill({ status: 200, contentType: "image/png", body: tilePng })
  );
  await page.route("**/api/voice/**", (r) => {
    const url = r.request().url();
    if (url.includes("/api/voice/turn")) return r.fulfill(jsonOk({ iceServers: [] }));
    if (url.includes("/api/voice/sfu/session"))
      return r.fulfill(jsonOk({ sessionId: "sfu_q37", sessionProof: "a".repeat(64) }));
    if (url.includes("/api/voice/sfu/tracks/new")) {
      return r.fulfill(
        jsonOk({
          sessionId: "sfu_q37",
          tracks: [{ mid: "0", trackName: "mic_q37" }],
          sessionDescription: { type: "answer", sdp: "v=0\r\n" }
        })
      );
    }
    return r.fulfill(jsonOk({ ok: true }));
  });
}
