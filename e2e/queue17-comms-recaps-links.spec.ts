import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  test,
  waitForServiceWorkerController
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "landscape-844x390", width: 844, height: 390 },
  { name: "ipad-834x1194", width: 834, height: 1194 }
] as const;

async function expectTouch44(loc: Locator): Promise<void> {
  await expect(loc).toBeVisible();
  const box = await loc.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(43.5);
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
}

async function expectNoHorizontalOverflow(
  page: Page,
  label: string
): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function installMockRoomWebSocketAndClipboard(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as Window & {
      __activeMockRoomWs?: {
        readyState: number;
        sentFrames: string[];
        simulateDrop: () => void;
      } | null;
      __lastCopiedText?: string;
      __openedExternalCalls?: [string, string, string][];
      WebSocket: unknown;
    };

    win.__lastCopiedText = "";
    win.__openedExternalCalls = [];

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (txt: string) => {
          win.__lastCopiedText = txt;
        }
      }
    });

    window.open = ((url?: string | URL, target?: string, features?: string) => {
      win.__openedExternalCalls!.push([
        String(url ?? ""),
        String(target ?? ""),
        String(features ?? "")
      ]);
      return null;
    }) as typeof window.open;

    class E2eQueue17MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readyState = 0;
      url: string;
      sentFrames: string[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;

      constructor(url: string) {
        this.url = url;
        if (url.includes("/api/room/ws") && url.includes("inView=1")) {
          win.__activeMockRoomWs = this;
        }
        setTimeout(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.onopen?.();
          if (url.includes("/api/room/ws")) {
            const u = new URL(url);
            const selfName = u.searchParams.get("name") || "JONES M.";
            this.onmessage?.({
              data: JSON.stringify({
                type: "init",
                roster: [
                  {
                    clientId: u.searchParams.get("clientId") || "ccli_self",
                    deviceId: u.searchParams.get("deviceId") || "dev_self",
                    name: selfName,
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
        this.sentFrames.push(raw);
        try {
          const parsed = JSON.parse(raw) as {
            type?: string;
            kind?: string;
            text?: string;
            color?: string;
          };
          if (parsed.type === "chat" && parsed.text) {
            const u = new URL(this.url);
            this.onmessage?.({
              data: JSON.stringify({
                type: "chat",
                message: {
                  id: `m_${Date.now()}_${this.sentFrames.length}`,
                  sender: u.searchParams.get("name") || "JONES M.",
                  deviceId: u.searchParams.get("deviceId") || "dev_self",
                  text: parsed.text,
                  ts: Date.UTC(2026, 11, 9, 4, 12, 8),
                  ...(parsed.kind === "quick_ping"
                    ? { kind: "quick_ping", color: parsed.color || "neutral" }
                    : {})
                }
              })
            });
          }
        } catch {
          // Ignore ping strings
        }
      }

      simulateDrop(): void {
        this.readyState = 3;
        this.onclose?.({ code: 1000, reason: "test_offline" });
      }

      close(code = 1000, reason = ""): void {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      }
    }

    win.WebSocket = E2eQueue17MockWebSocket;
  });
}

async function mockCrewApis(page: Page): Promise<void> {
  await page.route("**/api/**", async (route) => {
    const url = route.request().url();
    const fulfillJson = (body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body)
      });

    if (url.includes("/api/crew/unlock")) {
      return fulfillJson({
        ok: true,
        crewToken: "dl_eyJyb2xlIjoiY3JldyIsImciOiJHUFBfUTE3IiwidjoxfQ.sig",
        inviteToken: "dl_eyJyb2xlIjoiY3JldyIsInR5cCI6ImNyZXdfaW52aXRlIiwiZyI6IkdSUF9RMTciLCJ2IjoxfQ.sig",
        groupId: "GRP_Q17",
        isGrace: false,
        graceExpiresAt: null
      });
    }
    if (url.includes("/api/room/ws-ticket")) {
      return fulfillJson({
        ok: true,
        ticket: "GRP_Q17.0123456789abcdef0123456789abcdef"
      });
    }
    return fulfillJson({ ok: true, statuses: {}, stationLobbies: [] });
  });
}

async function holdElementForMs(
  page: Page,
  loc: Locator,
  durationMs: number
): Promise<void> {
  const box = (await loc.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.waitForTimeout(durationMs);
  await page.mouse.up();
}

test.describe("DownLock HUD Build Queue #17 — Tactical Quick-Pings, Shift Recaps & Library Auto-Links", () => {
  test("Q17.1: CREW COMMS Quick-Pings drawer, 700ms hold/drag/palm guards, Class 2B editor, tactical strips, and recessed offline guard across Station & A/C lobbies", async ({
    page
  }) => {
    await mockCrewApis(page);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await installMockRoomWebSocketAndClipboard(page);

    // Unlock Profile + Crew Access
    await page.fill("#prof-last-name", "jones");
    await page.fill("#prof-first-initial", "m");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    // 1. Enter Station Lobby with long name -> verify 360x800 single-row top bar + collapsed default
    await page.fill("#inp-lobbies-find", "HANGAR 4 HEAVY LINE MX");
    await page.locator("#page-lobbies button", { hasText: /\+ CREATE/ }).click();
    await expect(page.locator("#page-comms")).toBeVisible();
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");

    const toggleBtn = page.locator("#btn-comms-quick-pings-toggle");
    const drawer = page.locator("#comms-quick-pings-drawer");
    await expect(drawer).toBeHidden();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectTouch44(toggleBtn);
      const leaveBox = (await page.locator("#btn-comms-back-leave").boundingBox())!;
      const pillBox = (await page.locator("#comms-conn-pill").boundingBox())!;
      const togBox = (await toggleBtn.boundingBox())!;
      expect(Math.abs(leaveBox.y + leaveBox.height / 2 - (togBox.y + togBox.height / 2))).toBeLessThanOrEqual(10);
      expect(togBox.x).toBeGreaterThanOrEqual(pillBox.x + pillBox.width - 2);
      await expectNoHorizontalOverflow(page, `COMMS_TOP@${vp.name}`);
    }

    await page.setViewportSize({ width: 360, height: 800 });
    await toggleBtn.click();
    await expect(drawer).toBeVisible();

    // Verify 7 starter chips (zero NEED HANDS), >= 44x44px, and ONLY STOP / ABORT has red-tinted class
    const chips = drawer.locator(".comms-qp-chip");
    await expect(chips).toHaveText([
      "CLEAR",
      "COPY",
      "READY",
      "STAND BY",
      "HOLD",
      "ON MY WAY",
      "STOP / ABORT"
    ]);
    await expect(drawer.locator(".comms-qp-chip.is-stop-abort")).toHaveCount(1);
    await expect(drawer.locator(".comms-qp-chip.is-stop-abort")).toHaveText("STOP / ABORT");
    await expectTouch44(chips.first());
    await expectTouch44(page.locator("#btn-comms-quick-pings-edit"));

    // Short tap (< 700ms) fires calm cue without transmitting
    await holdElementForMs(page, chips.first(), 180);
    await expect(page.locator("#downlock-toast")).toHaveText("PRESS & HOLD TO SEND");
    await expect(page.locator("#page-comms .chat-quick-ping")).toHaveCount(0);

    // Steady >= 700ms hold transmits tactical strip in slashed-zero tabular-nums
    await holdElementForMs(page, chips.first(), 780);
    const strip = page.locator("#page-comms .chat-quick-ping");
    await expect(strip).toHaveCount(1);
    await expect(strip).toHaveText("JONES M • 04:12:08Z • CLEAR");

    // Open Class 2B EDIT QUICK-PINGS modal: verify fixed-width boundary hiding on UP/DOWN & dirty guard
    await page.click("#btn-comms-quick-pings-edit");
    await expect(page.locator(".modal-title", { hasText: "EDIT QUICK-PINGS" })).toBeVisible();
    const firstUpVis = await page
      .locator(".qp-edit-row")
      .first()
      .locator(".qp-move-up")
      .evaluate((el) => getComputedStyle(el).visibility);
    const lastDownVis = await page
      .locator(".qp-edit-row")
      .last()
      .locator(".qp-move-down")
      .evaluate((el) => getComputedStyle(el).visibility);
    expect(firstUpVis).toBe("hidden");
    expect(lastDownVis).toBe("hidden");

    // Verify zero horizontal shift of Delete button between row 1 and row 2
    const delX0 = (await page.locator(".qp-edit-row").nth(0).locator(".qp-delete-btn").boundingBox())!.x;
    const delX1 = (await page.locator(".qp-edit-row").nth(1).locator(".qp-delete-btn").boundingBox())!.x;
    expect(Math.abs(delX0 - delX1)).toBeLessThanOrEqual(1);

    await page.click("#btn-qp-add-chip");
    await page.locator(".qp-edit-input").last().fill("chocks installed now");
    // Class 2B dirty guard prompts before discarding
    await page.click("#btn-qp-edit-cancel");
    await expect(page.locator(".modal-box", { hasText: "DISCARD UNSAVED QUICK-PING CHANGES?" })).toBeVisible();
    await page.locator(".modal-box button", { hasText: "CANCEL" }).last().click();
    await page.click("#btn-qp-edit-save");
    await expect(drawer.locator(".comms-qp-chip").last()).toHaveText("CHOCKS INSTALLED N");

    // Simulate WebSocket drop -> recessed offline state (opacity 1, aria-disabled="true", zero queueing)
    await page.evaluate(() => {
      const win = window as Window & {
        __activeMockRoomWs?: { simulateDrop: () => void } | null;
      };
      win.__activeMockRoomWs?.simulateDrop();
    });
    await expect(page.locator("#comms-conn-pill")).toHaveText("OFFLINE");
    await expect(chips.first()).toHaveAttribute("aria-disabled", "true");
    const offlineOpacity = await chips.first().evaluate((el) => getComputedStyle(el).opacity);
    expect(offlineOpacity).toBe("1");

    await chips.first().click({ force: true });
    await expect(page.locator("#downlock-toast")).toHaveText("OFFLINE — REQUIRES SIGNAL");
    await expect(page.locator("#page-comms .chat-quick-ping")).toHaveCount(1);

    // 2. Verify identical Quick-Pings drawer inside Aircraft Lobby
    await page.click("#btn-comms-back-leave");
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await page.locator("#page-overview .ac-action-btn", { hasText: "CREW COMMS" }).click();
    await expect(page.locator("#page-comms")).toBeVisible();
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");
    await page.click("#btn-comms-quick-pings-toggle");
    await expect(page.locator("#comms-quick-pings-drawer .comms-qp-chip")).toHaveCount(8);
    await holdElementForMs(
      page,
      page.locator("#comms-quick-pings-drawer .comms-qp-chip", { hasText: "STOP / ABORT" }),
      780
    );
    await expect(page.locator("#page-comms .chat-quick-ping.qp-strip-red")).toContainText(
      "STOP / ABORT"
    );
    await page.click("#btn-comms-back-leave");
  });

  test("Q17.2 & Q17.3: LOCAL WORK HISTORY expandable recap + COPY, zero pre-seeded folders on fresh boot, auto-linked Quick Ref tel: & https:// modals (online + Airplane Mode), and DARK/LIGHT/RED parity", async ({
    page,
    context
  }) => {
    const externalRequests: string[] = [];
    page.on("request", (req) => {
      const u = new URL(req.url());
      if (u.hostname !== "localhost" && u.hostname !== "127.0.0.1") {
        externalRequests.push(req.url());
      }
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await installMockRoomWebSocketAndClipboard(page);

    await page.fill("#prof-last-name", "jones");
    await page.fill("#prof-first-initial", "m");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    // Wait for SW precache so Airplane Mode checks work cleanly
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });

    // Q17.2: Open N8712L, set HGR + flight/gate + notepad + verified LOTO, then Close Out
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await page.click("#page-overview .ac-area-flag");
    await expect(page.locator("#page-overview .ac-area-flag")).toHaveText("HGR");
    await page.fill("#page-overview .ac-field-flight input", "WN1423");
    await page.fill("#page-overview .ac-field-gate input", "C19");

    await page.fill("#page-overview .notepad-input-row input", "HYD B RESERVOIR SERVICED");
    await page.click("#page-overview .notepad-add-btn");
    await page.locator("#page-overview .note-row", { hasText: "HYD B RESERVOIR SERVICED" }).click();
    await page.fill("#page-overview .notepad-input-row input", "WALKAROUND FINAL CHECK");
    await page.click("#page-overview .notepad-add-btn");

    await page.click("#page-overview .btn-closeout");
    await page.locator(".modal-box button", { hasText: "CLOSE OUT" }).click();

    // Verify expandable recap & COPY on PROFILE -> LOCAL WORK HISTORY
    await page.click("#rail-btn-profile");
    const historyCard = page.locator(".profile-collapsible-card", {
      hasText: "LOCAL WORK HISTORY"
    });
    await historyCard.locator(".history-date-head").first().click();
    const entryHead = historyCard.locator(".history-entry-head", { hasText: "N8712L • DAL" });
    await expectTouch44(entryHead);
    await entryHead.click();

    const recapBody = historyCard.locator(".history-recap-body").first();
    await expect(recapBody).toBeVisible();
    await expect(recapBody).toContainText("N8712L");
    await expect(recapBody).toContainText("737-MAX 8");
    await expect(recapBody).toContainText("HGR");
    await expect(recapBody).toContainText("[x] HYD B RESERVOIR SERVICED");
    await expect(recapBody).toContainText("[ ] WALKAROUND FINAL CHECK");
    await expect(recapBody).not.toContainText("WN1423");
    await expect(recapBody).not.toContainText("C19");

    const copyBtn = recapBody.locator(".history-recap-copy-btn");
    await expectTouch44(copyBtn);
    await copyBtn.click();
    await expect(page.locator("#downlock-toast")).toHaveText("SHIFT RECAP COPIED");
    const copiedRecap = await page.evaluate(
      () => (window as Window & { __lastCopiedText?: string }).__lastCopiedText ?? ""
    );
    expect(copiedRecap).toContain("TAIL: N8712L");
    expect(copiedRecap).toContain("LINE / HGR: HGR");
    expect(copiedRecap).toContain("[x] HYD B RESERVOIR SERVICED");
    expect(copiedRecap).not.toContain("WN1423");

    // Q17.3 + Q17B.1: Navigate to LIBRARY -> verify 0 pre-seeded root folders on fresh boot, then add GENERAL Quick Ref card
    await page.click("#rail-btn-library");
    await expect(page.locator("#page-library .lib-folder-tile")).toHaveCount(0);
    await page.click("#btn-lib-add-doc");
    await page
      .locator(".modal-box .mode-tab-btn", { hasText: "QUICK REF CARD" })
      .click();
    await page
      .locator(".modal-box .fleet-toggle-chip", { hasText: "GENERAL (NON-FLEET)" })
      .click();
    await page.fill("#inp-doc-title", "DAL STATION DIRECTORY");
    await page.fill(
      ".modal-box textarea",
      [
        "MCC DESK: (214) 555-0199",
        "PARTS: BACB30-1234 | P/N 123-4567 | ATA 32-11-01 | CBP-2 5E5 | N8712Q",
        "DRS: [FAA DRS](https://drs.faa.gov/browse/excelExternalWindow?docId=AbC9)",
        "BLOCKED: http://unsafe.example.com javascript:alert(1)"
      ].join("\n")
    );
    await page.locator(".modal-box button", { hasText: "SAVE ON DEVICE" }).click();

    // Open card in DOCUMENT VIEWER -> verify ONLY valid phone & https:// link are interactive chips
    await page
      .locator("#page-library .doc-item-main", { hasText: "DAL STATION DIRECTORY" })
      .click();
    const phoneChips = page.locator(".doc-card-pre .card-phone-chip");
    const urlChips = page.locator(".doc-card-pre .card-url-chip");
    await expect(phoneChips).toHaveCount(1);
    await expect(phoneChips.first()).toContainText("(214) 555-0199");
    await expect(urlChips).toHaveCount(1);
    await expect(urlChips.first()).toContainText("FAA DRS");
    await expectTouch44(phoneChips.first());
    await expectTouch44(urlChips.first());

    // Phone chip opens 2-action PHONE NUMBER modal (CANCEL | COPY NUMBER | CALL tel:...)
    await phoneChips.first().click();
    await expect(page.locator("#card-phone-confirm-number")).toHaveText("(214) 555-0199");
    await expectTouch44(page.locator("#btn-card-phone-cancel"));
    await expectTouch44(page.locator("#btn-card-phone-copy"));
    await expectTouch44(page.locator("#btn-card-phone-call"));
    await expect(page.locator("#btn-card-phone-call")).toHaveAttribute(
      "href",
      "tel:+12145550199"
    );
    await page.click("#btn-card-phone-copy");
    await expect(page.locator("#downlock-toast")).toHaveText("PHONE NUMBER COPIED");

    // Online https:// chip opens Class 1 OPEN EXTERNAL LINK modal (closeOnBackdrop: false)
    await urlChips.first().click();
    await expect(page.locator("#card-url-confirm-host")).toHaveText("drs.faa.gov");
    await expect(page.locator("#card-url-confirm-target")).toHaveText(
      "https://drs.faa.gov/browse/excelExternalWindow?docId=AbC9"
    );
    // Backdrop click must NOT dismiss Class 1 confirmation modal
    await page.mouse.click(4, 4);
    await expect(page.locator("#card-url-confirm-host")).toBeVisible();
    await expectTouch44(page.locator("#btn-card-url-cancel"));
    await expectTouch44(page.locator("#btn-card-url-open"));
    await page.click("#btn-card-url-open");

    const openedCalls = await page.evaluate(
      () =>
        (window as Window & { __openedExternalCalls?: [string, string, string][] })
          .__openedExternalCalls ?? []
    );
    expect(openedCalls).toEqual([
      [
        "https://drs.faa.gov/browse/excelExternalWindow?docId=AbC9",
        "_blank",
        "noopener,noreferrer"
      ]
    ]);

    // Airplane Mode: tapping https:// chip shows calm offline toast without opening modal or dead tab
    await waitForServiceWorkerController(page);
    await context.setOffline(true);
    await urlChips.first().click();
    await expect(page.locator("#downlock-toast")).toHaveText(
      "CONNECT TO INTERNET TO OPEN EXTERNAL LINK"
    );
    await expect(page.locator("#card-url-confirm-host")).toHaveCount(0);
    await page.click(".modal-close-x");

    // Confirm GENERAL station card stays strictly out of Aircraft QUICK REF
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N963WN");
    await page.click("#btn-home-add-ac");
    await page.click("#page-overview .ac-identity-fleet");
    await page
      .locator(".modal-box")
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "QUICK REF" }).click();
    await expect(
      page.locator("#page-quickref .doc-item-title", { hasText: "DAL STATION DIRECTORY" })
    ).toHaveCount(0);

    // Multi-viewport & 3-Theme (DARK / LIGHT / STEALTH) zero-overflow verification
    for (const theme of ["dark", "light", "stealth"] as const) {
      await page.click("#rail-btn-profile");
      await page.click(`#btn-theme-${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoHorizontalOverflow(page, `PROFILE_${theme}@${vp.name}`);
      }
      await page.click("#rail-btn-library");
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expectNoHorizontalOverflow(page, `LIBRARY_${theme}@${vp.name}`);
      }
    }

    expect(externalRequests).toEqual([]);
  });
});
