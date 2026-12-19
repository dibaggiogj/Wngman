import { type Locator, type Page } from "@playwright/test";
import { expect, installTypedWorkerApiMocks, test } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { label: "mobile-portrait-360x800", width: 360, height: 800 },
  { label: "mobile-portrait-390x844", width: 390, height: 844 },
  { label: "mobile-landscape-844x390", width: 844, height: 390 },
  { label: "ipad-834x1194", width: 834, height: 1194 }
] as const;

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} boundingBox`).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(hasOverflow, `${label}: zero horizontal overflow`).toBe(false);
}

function cowlCardButton(page: Page, groupLabel: string, titleText: string): Locator {
  const titlePattern = new RegExp(
    `^${titleText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}$`
  );
  return page
    .locator("#page-cowls .cowl-card")
    .filter({
      has: page.locator(".cowl-card-sub", { hasText: groupLabel })
    })
    .filter({
      has: page.locator(".cowl-card-title", { hasText: titlePattern })
    });
}

test.describe("DownLock HUD Build Queue #28 (Q28.1) — COWLS / DOORS Rapid-Tap Online Crew Sync Regression", () => {
  test(
    "Q28.1: zero-delay rapid alternating #1 ENG / #2 ENG clicks retain 100% of open states across delayed/out-of-order HTTP /api/aircraft/update ACKs, WS ac_update echoes, reload, and [ ✕ ] reset + immediate sibling tap",
    { tag: "@smoke" },
    async ({ page }) => {
      test.setTimeout(60_000);

      await page.addInitScript(() => {
        const win = window as unknown as Record<string, unknown>;
        const sockets: Q28MockWebSocket[] = [];
        win.__q28BroadcastWs = (payload: Record<string, unknown>) => {
          const raw = JSON.stringify(payload);
          for (const sock of sockets) {
            if (sock.readyState === 1) {
              sock.onmessage?.({ data: raw });
            }
          }
        };

        class Q28MockWebSocket {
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
            sockets.push(this);
            setTimeout(() => {
              if (this.readyState !== 0) return;
              this.readyState = 1;
              this.onopen?.();
              this.onmessage?.({
                data: JSON.stringify({
                  type: "init",
                  selfMemberId: "mbr_q28_self",
                  roster: [
                    {
                      clientId: "c_q28_self",
                      memberId: "mbr_q28_self",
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
            }, 15);
          }

          public send(_data: string): void {}
          public close(code = 1000, reason = ""): void {
            this.readyState = 3;
            this.onclose?.({ code, reason });
          }
        }

        win.WebSocket = Q28MockWebSocket;
      });

      await installTypedWorkerApiMocks(page, {
        crewToken: "dl_q28_e2e_session.sig",
        groupId: "GRP_Q28",
        flightResponse: {
          status: 200,
          body: {
            flight: "WN8918",
            arrivalStation: "DAL",
            gate: "D4",
            eta: "14:20",
            status: "ON TIME"
          }
        }
      });

      // Stateful server box with intentional out-of-order HTTP /api/aircraft/update delay + WS ac_update echoes!
      const serverState: {
        turnId: string;
        cowlDoorStates: Record<string, string>;
        cowlDoorMeta: Record<string, Record<string, unknown>>;
        cowlTombstones: Record<string, number>;
        updateCount: number;
      } = {
        turnId: "",
        cowlDoorStates: {},
        cowlDoorMeta: {},
        cowlTombstones: {},
        updateCount: 0
      };

      const buildServerAircraft = (): Record<string, unknown> => ({
        turnId: serverState.turnId,
        tail: "N8918Q",
        stationIcao: "KDAL",
        fleet: "737-800",
        etops: false,
        area: "LINE",
        boardStatus: "GREEN",
        statusReason: "",
        flight: "WN8918",
        arrivalStation: "DAL",
        gate: "D4",
        ron: "",
        eta: "14:20",
        status: "ON TIME",
        timers: [],
        loto: [],
        cowlDoorStates: { ...serverState.cowlDoorStates },
        cowlDoorMeta: { ...serverState.cowlDoorMeta },
        openedHistory: [],
        syncedDoors: [],
        notes: [],
        deletedIds: {
          loto: [],
          timers: [],
          notes: [],
          cowls: { ...serverState.cowlTombstones }
        },
        closed: false,
        updatedAt: Date.now()
      });

      await page.route("**/api/aircraft/join", async (route) => {
        const body = (route.request().postDataJSON?.() ?? {}) as {
          aircraft?: { turnId?: string };
        };
        if (!serverState.turnId && body.aircraft?.turnId) {
          serverState.turnId = body.aircraft.turnId;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            aircraft: buildServerAircraft(),
            crewCount: 2,
            reopened: false
          })
        });
      });

      await page.route("**/api/aircraft/sync**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            aircraft: serverState.turnId ? buildServerAircraft() : null,
            closed: false,
            crewCount: 2
          })
        });
      });

      await page.route("**/api/aircraft/update", async (route) => {
        serverState.updateCount += 1;
        const callIdx = serverState.updateCount;
        const body = (route.request().postDataJSON?.() ?? {}) as {
          opId?: string;
          deviceId?: string;
          patch?: {
            turnId?: string;
            cowlDoorStates?: Record<string, string>;
            cowlDoorMeta?: Record<string, Record<string, unknown>>;
            deletedIds?: { cowls?: Record<string, number> };
          };
        };
        const patch = body.patch ?? {};
        if (patch.turnId) serverState.turnId = patch.turnId;

        for (const [k, ts] of Object.entries(patch.deletedIds?.cowls ?? {})) {
          serverState.cowlTombstones[k] = Math.max(serverState.cowlTombstones[k] ?? 0, ts);
        }
        for (const [k, st] of Object.entries(patch.cowlDoorStates ?? {})) {
          if (st === "open" || st === "latched") {
            serverState.cowlDoorStates[k] = st;
            if (patch.cowlDoorMeta?.[k]) {
              serverState.cowlDoorMeta[k] = patch.cowlDoorMeta[k]!;
            }
          }
        }
        for (const [k, resetTs] of Object.entries(serverState.cowlTombstones)) {
          const metaTs = Number(serverState.cowlDoorMeta[k]?.updatedAt) || 0;
          if (metaTs <= resetTs) {
            delete serverState.cowlDoorStates[k];
            delete serverState.cowlDoorMeta[k];
          }
        }

        const snapshotAtArrival = buildServerAircraft();

        // Delay early update #1 longer than update #2 and emit delayed/out-of-order WS ac_update echoes!
        const delayMs = callIdx === 1 ? 220 : 40;
        await new Promise((r) => setTimeout(r, delayMs));

        await page
          .evaluate(
            (wsPayload) => {
              const fn = (
                window as unknown as {
                  __q28BroadcastWs?: (p: Record<string, unknown>) => void;
                }
              ).__q28BroadcastWs;
              fn?.(wsPayload);
            },
            {
              type: "ac_update",
              ...(body.opId ? { opId: body.opId } : {}),
              senderDeviceId: body.deviceId ?? "",
              aircraft: snapshotAtArrival
            }
          )
          .catch(() => {});

        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, aircraft: snapshotAtArrival, crewCount: 2 })
        });
      });

      await page.setViewportSize({ width: 834, height: 1194 });
      await page.goto("/");

      // 1. Unlock Profile + Crew Access
      await page.fill("#prof-last-name", "smith");
      await page.fill("#prof-first-initial", "j");
      await page.fill("#prof-station", "dal");
      await page.locator("#prof-station").blur();
      await page.getByRole("button", { name: "737-800", exact: true }).click();

      await page.click("#rail-btn-lobbies");
      await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
      await page.click("#btn-lobbies-unlock-code");
      await expect(page.locator("#btn-rail-sync")).toBeVisible();

      // 2. Launch N8918Q, select 737-800, and open COWLS / DOORS
      await page.click("#rail-btn-home");
      await page.fill("#home-tail-input", "N8918Q");
      await page.click("#btn-home-add-ac");
      await expect(page.locator("#page-overview")).toBeVisible();

      await page.click("#btn-ac-identity-fleet");
      await page
        .locator(".modal-box .fleet-pill-btn", { hasText: /^737-800$/ })
        .first()
        .click();
      await expect(page.locator("#btn-ac-identity-fleet")).toContainText("737-800");

      const ovCowlsBtn = page.locator("#page-overview .ac-action-btn", {
        hasText: /COWLS\s*\/\s*DOORS/
      });
      await ovCowlsBtn.click();
      await expect(page.locator("#page-cowls")).toBeVisible();

      const eng1Fan = cowlCardButton(page, "#1 ENG", "FAN COWLS");
      const eng1Core = cowlCardButton(page, "#1 ENG", "FAN / CORE COWLS");
      const eng2Fan = cowlCardButton(page, "#2 ENG", "FAN COWLS");
      const eng2Core = cowlCardButton(page, "#2 ENG", "FAN / CORE COWLS");

      // 3. Kick off first #1 ENG open so /api/aircraft/update #1 enters flight, then fire ZERO-DELAY rapid alternating clicks across #1 ENG and #2 ENG!
      await eng1Fan.click({ delay: 0 });
      await page.waitForTimeout(430); // Triggers debounce POST #1 (held 220ms on wire)

      // Zero-delay rapid alternating clicks while POST #1 + WS echoes are in flight:
      // eng2Fan -> open; eng1Core -> upgrades #1 ENG to FAN / CORE (open); eng2Fan -> latched -> eng2Fan -> open!
      await eng2Fan.click({ delay: 0 });
      await eng1Core.click({ delay: 0 });
      await eng2Fan.click({ delay: 0 });
      await eng2Fan.click({ delay: 0 });

      // Also inject a stale peer WS ac_update frame missing #1 ENG while sync is settling
      await page.evaluate((turnId) => {
        const fn = (
          window as unknown as {
            __q28BroadcastWs?: (p: Record<string, unknown>) => void;
          }
        ).__q28BroadcastWs;
        fn?.({
          type: "ac_update",
          opId: "acop_peer_stale_echo",
          senderDeviceId: "dev_other_mechanic",
          aircraft: {
            turnId,
            tail: "N8918Q",
            stationIcao: "KDAL",
            fleet: "737-800",
            cowlDoorStates: { eng_2_fan: "open" },
            cowlDoorMeta: {}
          }
        });
      }, serverState.turnId);

      // Wait for debounce + delayed HTTP ACKs + WS echoes to completely settle
      await expect
        .poll(() => serverState.cowlDoorStates, { timeout: 6_000 })
        .toEqual({ eng_1_core: "open", eng_2_fan: "open" });
      await page.waitForTimeout(350);

      // Both #1 ENG (FAN / CORE COWLS) and #2 ENG (FAN COWLS) MUST retain OPEN / UNLATCHED!
      await expect(eng1Core).toHaveClass(/state-open/);
      await expect(eng1Core.locator(".cowl-card-state")).toHaveText("OPEN / UNLATCHED");
      await expect(eng1Fan).toHaveClass(/state-locked/);
      await expect(eng2Fan).toHaveClass(/state-open/);
      await expect(eng2Fan.locator(".cowl-card-state")).toHaveText("OPEN / UNLATCHED");

      // 4. Verify multi-viewport geometry (>= 44x44px touch targets & zero horizontal overflow) across Mobile Portrait, Landscape, and iPad
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoOverflow(page, vp.label);
        await expectTouch44(eng1Core, `${vp.label} #1 ENG FAN / CORE`);
        await expectTouch44(eng2Fan, `${vp.label} #2 ENG FAN`);
      }

      // 5. Full page reload -> tap N8918Q in Left Rail -> navigate back to COWLS / DOORS and assert both engines STILL retain their open states!
      await page.reload();
      const railTailBtn = page.locator("#rail-ac-list").getByRole("button", { name: /N8918Q/ });
      await expect(railTailBtn).toBeVisible();
      await railTailBtn.click();
      await expect(page.locator("#page-overview")).toBeVisible();
      await expect(ovCowlsBtn).toContainText(/COWLS\s*\/\s*DOORS\s*•\s*2\s*OPEN/);
      await ovCowlsBtn.click();
      await expect(page.locator("#page-cowls")).toBeVisible();
      await expect(eng1Core).toHaveClass(/state-open/);
      await expect(eng2Fan).toHaveClass(/state-open/);

      // 6. Tap [ ✕ ] reset on #1 ENG followed IMMEDIATELY (zero delay) by tapping sibling #2 ENG (upgrading #2 ENG to FAN / CORE),
      // then navigate back (flush-on-proceed) -> #1 ENG clears cleanly while #2 ENG stays 100% OPEN!
      const resetEng1Btn = page.getByRole("button", {
        name: "RESET #1 ENG FAN/CORE COWLS",
        exact: true
      });
      await expectTouch44(resetEng1Btn, "RESET #1 ENG [✕]");
      await resetEng1Btn.click({ delay: 0 });
      await eng2Core.click({ delay: 0 });

      // Navigate back to OVERVIEW (triggers flush-on-proceed for the 5s undo toast!)
      await page.locator("#page-cowls .btn-back-ov").click();
      await expect(page.locator("#page-overview")).toBeVisible();
      await expect(ovCowlsBtn).toContainText(/COWLS\s*\/\s*DOORS\s*•\s*1\s*OPEN/);

      await expect
        .poll(() => serverState.cowlDoorStates, { timeout: 6_000 })
        .toEqual({ eng_2_core: "open" });

      await ovCowlsBtn.click();
      await expect(eng1Core).not.toHaveClass(/state-open/);
      await expect(eng1Core.locator(".cowl-card-state")).toHaveText("CLOSED");
      await expect(eng1Fan.locator(".cowl-card-state")).toHaveText("CLOSED");
      await expect(eng2Core).toHaveClass(/state-open/);
      await expect(eng2Core.locator(".cowl-card-state")).toHaveText("OPEN / UNLATCHED");
    }
  );
});
