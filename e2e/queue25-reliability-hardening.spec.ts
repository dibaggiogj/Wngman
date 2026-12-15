import { expect, test, type Locator } from "@playwright/test";
import { installTypedWorkerApiMocks } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { label: "Mobile Portrait 360x800", width: 360, height: 800 },
  { label: "Mobile Portrait 390x844", width: 390, height: 844 },
  { label: "Mobile Landscape 844x390", width: 844, height: 390 },
  { label: "iPad Portrait 834x1194", width: 834, height: 1194 }
] as const;

async function expectTouchTarget44(loc: Locator): Promise<void> {
  await expect(loc).toBeVisible();
  await expect
    .poll(async () => {
      const box = await loc.boundingBox();
      return box ? Math.min(box.width, box.height) : 0;
    })
    .toBeGreaterThanOrEqual(43.5);
}

test.describe("DownLock HUD Build Queue #25 — Real-Time Comms, Safety Interlocks, Single-Use WS Tickets & Cutover Resilience", () => {
  test("Q25.5–Q25.7: enforces single-use WS ticket URL without ?token=, blocks mid-turn fleet switch with open cowl, renders UNLISTED / PREVIOUS FLEET recovery, protects remote closeout with open items across 4 viewports & 3 themes, and cuts over pre-Q25 tokens cleanly", async ({
    page
  }) => {
    let statusShouldRejectNonSession = false;
    await installTypedWorkerApiMocks(page, {
      crewToken: "dl_q25_session_only_secret.sig",
      groupId: "GRP_Q25"
    });

    await page.route("**/api/flight**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          flight: "WN1423",
          arrivalStation: "DAL",
          gate: "C12",
          status: "ON TIME"
        })
      });
    });

    await page.route("**/api/room/status**", async (route) => {
      if (statusShouldRejectNonSession) {
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          body: JSON.stringify({
            error: "CREW SESSION UPGRADE REQUIRED — RE-SCAN CREW QR",
            code: "CREW_INVITE_NOT_SESSION"
          })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ statuses: {}, stationLobbies: [] })
      });
    });

    await page.addInitScript(() => {
      const win = window as unknown as Record<string, unknown>;
      const wsUrls: string[] = [];
      const sockets: Q25MockWebSocket[] = [];
      win.__q25WsUrls = wsUrls;
      win.__q25BroadcastWs = (payload: Record<string, unknown>) => {
        const raw = JSON.stringify(payload);
        for (const sock of sockets) {
          if (sock.readyState === 1) {
            sock.onmessage?.({ data: raw });
          }
        }
      };

      class Q25MockWebSocket {
        public static readonly CONNECTING = 0;
        public static readonly OPEN = 1;
        public static readonly CLOSING = 2;
        public static readonly CLOSED = 3;
        public readyState = 0;
        public readonly url: string;
        public onopen: (() => void) | null = null;
        public onmessage: ((ev: { data: string }) => void) | null = null;
        public onerror: (() => void) | null = null;
        public onclose: ((ev: { code: number; reason: string }) => void) | null = null;

        public constructor(url: string) {
          this.url = url;
          wsUrls.push(url);
          sockets.push(this);
          setTimeout(() => {
            if (this.readyState !== 0) return;
            this.readyState = 1;
            this.onopen?.();
            this.onmessage?.({
              data: JSON.stringify({
                type: "init",
                selfMemberId: "mbr_0123456789abcdef",
                roster: [
                  {
                    clientId: "c_self",
                    memberId: "mbr_0123456789abcdef",
                    name: "SMITH J",
                    voiceJoined: false,
                    talking: false,
                    hotMic: false,
                    sfuSessionId: "",
                    audioTrackName: ""
                  }
                ],
                messages: [],
                aircraft: null
              })
            });
          }, 10);
        }
        public send(_data: string): void {}
        public close(code = 1000, reason = ""): void {
          this.readyState = 3;
          this.onclose?.({ code, reason });
        }
      }
      win.WebSocket = Q25MockWebSocket;
    });

    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");

    // 1. Unlock Profile + Crew Comms (both 737-800 & 737-700 in Boeing group)
    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.locator("#prof-station").blur();
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.getByRole("button", { name: "737-700", exact: true }).click();

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    // 2. Launch N8712L, set fleet to 737-800, & verify watch WebSocket URL carries ?ticket= and ZERO ?token= or deviceId
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview")).toBeVisible();

    await page.click("#btn-ac-identity-fleet");
    await page
      .locator(".modal-box .fleet-pill-btn", { hasText: /^737-800$/ })
      .first()
      .click();
    await expect(page.locator("#btn-ac-identity-fleet")).toContainText("737-800");

    await expect
      .poll(async () => {
        const urls = await page.evaluate(
          () => (window as unknown as { __q25WsUrls: string[] }).__q25WsUrls
        );
        return urls.length;
      })
      .toBeGreaterThan(0);

    const recordedWsUrls = await page.evaluate(
      () => (window as unknown as { __q25WsUrls: string[] }).__q25WsUrls
    );
    for (const u of recordedWsUrls) {
      expect(u).toContain("ticket=GRP_Q25.");
      expect(u).not.toContain("token=");
      expect(u).not.toContain("dl_q25_session_only_secret");
      expect(u).not.toContain("deviceId=");
    }

    // 3. Open a cowl card -> verify mid-turn fleet switch to 737-700 is BLOCKED by safety interlock!
    await page
      .locator("#page-overview .ac-action-btn", { hasText: /COWLS \/ DOORS/ })
      .click();
    await expect(page.locator("#page-cowls")).toBeVisible();
    const firstCowlCard = page.locator("#page-cowls .cowl-card").first();
    await expectTouchTarget44(firstCowlCard);
    await firstCowlCard.click();
    await expect(firstCowlCard).toHaveClass(/state-open/);

    await page.click("#page-cowls .btn-back-ov");
    await expect(page.locator("#page-overview")).toBeVisible();
    await page.click("#btn-ac-identity-fleet");
    await page
      .locator(".modal-box .fleet-pill-btn", { hasText: /^737-700$/ })
      .first()
      .click();
    await expect(page.locator("#downlock-toast")).toContainText(
      "LATCH OR RESET OPEN COWLS / DOORS BEFORE CHANGING FLEET"
    );
    await page.keyboard.press("Escape");
    await expect(page.locator("#btn-ac-identity-fleet")).toContainText("737-800");

    // 4. Simulate peer ac_update carrying an unlisted/legacy open cowl key & verify UNLISTED / PREVIOUS FLEET section across 4 viewports
    const activeTurnId = await page.evaluate(async () => {
      const dbReq = indexedDB.open("downlock_db_v1");
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        dbReq.onsuccess = () => resolve(dbReq.result);
        dbReq.onerror = () => reject(dbReq.error);
      });
      const tx = db.transaction("aircraft_tabs", "readonly");
      const store = tx.objectStore("aircraft_tabs");
      const all = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const r = store.getAll();
        r.onsuccess = () => resolve(r.result as Record<string, unknown>[]);
        r.onerror = () => reject(r.error);
      });
      const rec = all[0]!;
      const states = {
        ...((rec.cowlDoorStates as Record<string, string>) ?? {}),
        orphan_legacy_bay_9: "open"
      };
      const turnId = String(rec.turnId ?? "");
      db.close();

      const win = window as unknown as {
        __q25BroadcastWs?: (payload: Record<string, unknown>) => void;
      };
      win.__q25BroadcastWs?.({
        type: "ac_update",
        senderDeviceId: "dev_peer_jones",
        aircraft: {
          turnId,
          tail: "N8712L",
          stationIcao: "KDAL",
          fleet: "737-800",
          cowlDoorStates: states,
          cowlDoorMeta: {
            orphan_legacy_bay_9: {
              openedBy: "JONES M",
              updatedBy: "JONES M",
              updatedAt: Date.now()
            }
          },
          updatedAt: Date.now()
        }
      });
      return turnId;
    });

    await page
      .locator("#page-overview .ac-action-btn", { hasText: /COWLS \/ DOORS/ })
      .click();
    await expect(page.locator("#page-cowls")).toContainText(
      "UNLISTED / PREVIOUS FLEET"
    );

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const unlistedCard = page
        .locator("#page-cowls .cowl-card", { hasText: /ORPHAN\s+LEGACY\s+BAY\s+9/ })
        .first();
      await expectTouchTarget44(unlistedCard);
      const overflowPx = await page.evaluate(() => {
        const scroller = document.getElementById("main-scroll")!;
        return scroller.scrollWidth - scroller.clientWidth;
      });
      expect(overflowPx).toBeLessThanOrEqual(1);
    }

    // 5. Simulate live peer ac_closed while open cowls remain -> tab is NOT auto-archived & shows CLOSED BY JONES M — YOU HAVE OPEN ITEMS across 3 themes
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.click("#page-cowls .btn-back-ov");
    await expect(page.locator("#page-overview")).toBeVisible();

    await expect
      .poll(async () => {
        const urls = await page.evaluate(
          () => (window as unknown as { __q25WsUrls: string[] }).__q25WsUrls
        );
        return urls.length;
      })
      .toBeGreaterThan(0);

    await page.evaluate((turnId) => {
      const win = window as unknown as {
        __q25BroadcastWs?: (payload: Record<string, unknown>) => void;
      };
      win.__q25BroadcastWs?.({
        type: "ac_closed",
        senderDeviceId: "dev_peer_jones",
        turnId,
        closedAt: Date.now(),
        closedBy: "JONES M"
      });
    }, activeTurnId);

    const banner = page.locator("#page-overview .ac-remote-closed-banner");
    await expect(banner).toContainText("CLOSED BY JONES M — YOU HAVE OPEN ITEMS");
    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
      }, theme);
      await expect(banner).toBeVisible();
    }

    // 6. Pre-Q25 CREW_INVITE_NOT_SESSION (403) cutover clears only obsolete Crew token while preserving local aircraft data
    await page.fill("#page-overview .notepad-input-row input", "LOCAL OFFLINE SAFETY NOTE");
    await page.click("#page-overview .notepad-add-btn");
    await expect(page.locator("#page-overview")).toContainText(
      "LOCAL OFFLINE SAFETY NOTE"
    );

    statusShouldRejectNonSession = true;
    await page.click("#btn-rail-sync");
    await expect(page.locator("#btn-rail-sync")).toBeHidden();
    await expect(page.locator("#page-overview")).toContainText(
      "LOCAL OFFLINE SAFETY NOTE"
    );
  });
});
