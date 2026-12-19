import { type Locator, type Page } from "@playwright/test";
import {
  expect,
  holdElementWithMouse,
  installTypedWorkerApiMocks,
  test
} from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "compact-360x800", width: 360, height: 800, compact: true },
  { name: "compact-390x844", width: 390, height: 844, compact: true },
  { name: "split-540x768", width: 540, height: 768, compact: true },
  { name: "ipad-834x1194", width: 834, height: 1194, compact: false },
  { name: "landscape-844x390", width: 844, height: 390, compact: false }
] as const;

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.width, `${label} width >= 44`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44`).toBeGreaterThanOrEqual(43.5);
}

async function expectZeroOverflow(page: Page, label: string): Promise<void> {
  const res = await page.evaluate(() => {
    const main = document.getElementById("main-scroll")!;
    return {
      docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      mainOverflow: main.scrollWidth > main.clientWidth + 1
    };
  });
  expect(res.docOverflow, `${label} doc overflow`).toBe(false);
  expect(res.mainOverflow, `${label} #main-scroll overflow`).toBe(false);
}

async function installPortraitCameraWsAndClipboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let shot = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          shot += 1;
          const c = document.createElement("canvas");
          c.width = 200;
          c.height = 360;
          const ctx = c.getContext("2d")!;
          ctx.fillStyle = "#1e293b";
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = "#f59e0b";
          ctx.font = "bold 20px sans-serif";
          ctx.fillText(`PORT_${shot}`, 18, 180);
          return c.captureStream(12);
        }
      }
    });

    const win = window as Window & { __lastCopiedText?: string; WebSocket: unknown };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (txt: string) => {
          win.__lastCopiedText = txt;
        }
      }
    });

    class MockRoomWs {
      static readonly OPEN = 1;
      readyState = 1;
      readonly url: string;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(url: string) {
        this.url = url;
        setTimeout(() => {
          this.onopen?.();
          const u = new URL(this.url);
          this.onmessage?.({
            data: JSON.stringify({
              type: "snapshot",
              members: [
                {
                  memberId: "mbr_self",
                  name: u.searchParams.get("name") || "DIBAGGIO G",
                  inVoice: false,
                  hotMic: false
                }
              ],
              messages: []
            })
          });
        }, 10);
      }
      send(raw: string): void {
        if (raw === "ping") {
          this.onmessage?.({ data: "pong" });
          return;
        }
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
                  id: `m_${Date.now()}`,
                  sender: u.searchParams.get("name") || "DIBAGGIO G",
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
          // ignore
        }
      }
      close(code = 1000, reason = ""): void {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      }
    }
    win.WebSocket = MockRoomWs;
  });
}

async function unlockMechanicAndCrew(page: Page): Promise<void> {
  await page.goto("/");
  await page.fill("#prof-last-name", "dibaggio");
  await page.fill("#prof-first-initial", "g");
  await page.fill("#prof-station", "kdal");
  await page.getByRole("button", { name: "737-800", exact: true }).click();
  await page.click("#rail-btn-lobbies");
  await page.fill("#inp-lobbies-backup-code", "DL-2026-RAMP");
  await page.click("#btn-lobbies-unlock-code");
  await expect(page.locator("#btn-rail-sync")).toBeVisible();
  await page.click("#rail-btn-home");
}

test.describe("DownLock HUD Build Queue #38B — UI/UX Standards v2.4.1 & Locked Lane A Addendum", () => {
  test("Q38B Part 2: AIRCRAFT OVERVIEW Flight Strip GATE->RON arrow + inline FLIGHT UPDATED + flush-right 737 + expanded NOTEPAD hairline + balanced TOOL BAR, COWLS & CREW COMMS local 24h, 3-row non-C/B LOTO cards, and LOCAL WORK HISTORY local 24h", async ({
    page
  }) => {
    await installPortraitCameraWsAndClipboard(page);
    await installTypedWorkerApiMocks(page);
    await page.route("**/api/flight**", async (route) => {
      const tail = (new URL(route.request().url()).searchParams.get("tail") ?? "").toUpperCase();
      if (tail === "N991MN") {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ error: "NOT_FOUND" })
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          flight: "WN1420",
          gate: "C12",
          ron: "6C",
          eta: "14:30",
          status: "ON TIME"
        })
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await unlockMechanicAndCrew(page);

    // 4. AIRCRAFT OVERVIEW: Flight Strip Row 1 GATE->RON centered labels + arrow, inline FLIGHT UPDATED + flush-right 737, expanded NOTEPAD closing hairline, balanced TOOL BAR margins
    await page.fill("#home-tail-input", "N8918Q");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("N8918Q");
    await expect(page.locator("#ac-flight-freshness")).toHaveText(/^FLIGHT UPDATED \d{2}:\d{2}$/);

    await page.fill("#page-overview .notepad-input-row input", "INSPECT T/R LOCKOUT");
    await page.click("#page-overview .notepad-add-btn");
    await expect(page.locator("#page-overview .notepad-clear-btn")).toBeVisible();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectZeroOverflow(page, `OVERVIEW @ ${vp.name}`);

      const ovGeo = await page.evaluate(() => {
        const fltLbl = document.querySelector<HTMLElement>(
          "#page-overview .ac-field-flight label"
        )!;
        const staLbl = document.querySelector<HTMLElement>("#page-overview .ac-field-sta label")!;
        const gateLbl = document.querySelector<HTMLElement>("#page-overview .ac-field-gate label")!;
        const ronLbl = document.querySelector<HTMLElement>("#page-overview .ac-field-ron label")!;
        const staBox = document
          .querySelector<HTMLElement>("#page-overview .ac-field-sta input")!
          .getBoundingClientRect();
        const gateInp = document.querySelector<HTMLElement>("#page-overview .ac-field-gate input")!;
        const gateBox = gateInp.getBoundingClientRect();
        const ronBox = document
          .querySelector<HTMLElement>("#page-overview .ac-field-ron input")!
          .getBoundingClientRect();
        const arrowBox = gateLbl
          .querySelector<SVGElement>(".ac-gate-ron-arrow svg.gate-ron-arrow-svg")!
          .getBoundingClientRect();
        const freshness = document.getElementById("ac-flight-freshness")!.getBoundingClientRect();
        const plane = document
          .querySelector<HTMLElement>("#page-overview .ac-plane-divider-img")!
          .getBoundingClientRect();
        const infoRight = document
          .querySelector<HTMLElement>("#page-overview .ac-info-grid")!
          .getBoundingClientRect().right;
        const gridBottom = document
          .querySelector<HTMLElement>("#page-overview .ac-action-grid")!
          .getBoundingClientRect().bottom;
        const tbRect = document.getElementById("ac-overview-toolbar")!.getBoundingClientRect();
        const np = document.querySelector<HTMLElement>("#page-overview .notepad-card")!;
        const npRect = np.getBoundingClientRect();

        return {
          fltAlign: getComputedStyle(fltLbl).textAlign,
          staAlign: getComputedStyle(staLbl).textAlign,
          gateAlign: getComputedStyle(gateLbl).textAlign,
          ronAlign: getComputedStyle(ronLbl).textAlign,
          gateFontPx: Number.parseFloat(getComputedStyle(gateInp).fontSize),
          widthDiffs: [
            Math.abs(gateBox.width - staBox.width),
            Math.abs(ronBox.width - staBox.width)
          ],
          arrowGapCenterDelta: Math.abs(
            (arrowBox.left + arrowBox.right) / 2 - (gateBox.right + ronBox.left) / 2
          ),
          inlineRowYDelta: Math.abs(
            (freshness.top + freshness.bottom) / 2 - (plane.top + plane.bottom) / 2
          ),
          planeRightDelta: Math.abs(plane.right - infoRight),
          topFlightBorderB: getComputedStyle(
            document.querySelector<HTMLElement>("#page-overview .ac-top-flight-block")!
          ).borderBottomWidth,
          toolbarGapDiff: Math.abs(tbRect.top - gridBottom - (npRect.top - tbRect.bottom)),
          expandedNpBottomBorder: getComputedStyle(np).borderBottomWidth
        };
      });

      expect(["left", "start"]).toContain(ovGeo.fltAlign);
      expect(["left", "start"]).toContain(ovGeo.staAlign);
      expect(ovGeo.gateAlign).toBe("center");
      expect(ovGeo.ronAlign).toBe("center");
      expect(ovGeo.gateFontPx).toBeGreaterThanOrEqual(16);
      expect(ovGeo.widthDiffs[0]).toBeLessThanOrEqual(1.5);
      expect(ovGeo.widthDiffs[1]).toBeLessThanOrEqual(1.5);
      expect(
        ovGeo.arrowGapCenterDelta,
        `OVERVIEW GATE->RON arrow @ ${vp.name}`
      ).toBeLessThanOrEqual(1.5);
      expect(ovGeo.inlineRowYDelta).toBeLessThanOrEqual(3);
      expect(ovGeo.planeRightDelta).toBeLessThanOrEqual(2);
      expect(ovGeo.topFlightBorderB).toBe("0px");
      expect(ovGeo.toolbarGapDiff, `balanced TOOL BAR margins @ ${vp.name}`).toBeLessThanOrEqual(
        2.5
      );
      expect(ovGeo.expandedNpBottomBorder).toBe("1px");
    }

    // Manual-only aircraft (N991MN -> 404 flight lookup): #ac-flight-freshness hidden, 737 stays anchored flush-right
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N991MN");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#ac-flight-freshness")).toBeHidden();
    const manualPlaneDelta = await page.evaluate(() =>
      Math.abs(
        document
          .querySelector<HTMLElement>("#page-overview .ac-plane-divider-img")!
          .getBoundingClientRect().right -
          document
            .querySelector<HTMLElement>("#page-overview .ac-field-ron input")!
            .getBoundingClientRect().right
      )
    );
    expect(manualPlaneDelta).toBeLessThanOrEqual(2);

    // 5. CREW COMMS local 24h chat ("22:12") & Quick-Ping ("22:12:08") + COWLS / DOORS local 24h stamp
    await page.locator(".rail-ac-btn", { hasText: "N8918Q" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await page.locator("#page-cowls .cowl-card").first().click();
    await expect(page.locator("#page-cowls .cowl-card-stamp").first()).toHaveText(
      /^DIBAGGIO G • \d{2}:\d{2}$/
    );
    await page.locator("#page-cowls .cowl-card").first().click();
    await page.click("#page-cowls .btn-back-ov");

    await page.locator("#page-overview .ac-action-btn", { hasText: "CREW COMMS" }).click();
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");
    await page.click("#btn-comms-quick-pings-toggle");
    await page.fill("#page-comms .comms-input-row input", "HYD SERVICE COMPLETE");
    await page.click("#page-comms .comms-send-btn");
    await expect(page.locator("#page-comms .chat-msg .chat-meta span").first()).toHaveText("22:12");
    await holdElementWithMouse(
      page,
      page.locator("#comms-quick-pings-drawer .comms-qp-chip").first(),
      780
    );
    await expect(page.locator("#page-comms .chat-quick-ping").first()).toHaveText(
      "DIBAGGIO G • 22:12:08 • CLEAR"
    );
    await page.click("#btn-comms-back-leave");

    // 6. LOTO STATUS: 3-row non-C/B cards, right-rail [OPEN]/[VERIFIED] alignment with C/B cards, centered 48-56px [✕], blank-location Row 1 pill, and matching LOTO (N) hairline
    await page.locator("#page-overview .ac-action-btn", { hasText: /LOTO/ }).click();
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P18-2 B6");
    await page.fill("#loto-desc-input", "WEATHER RADAR TRANSCEIVER");
    await page.click("#btn-loto-save");

    await page.click("#btn-loto-form-toggle");
    await page.selectOption("#page-loto select", "valve");
    await page.fill("#loto-location-input", "LEFT W/W");
    await page.fill(
      "#loto-desc-input",
      "THRUST REVERSER ISOLATION VALVE LOCKOUT PIN AND HYDRAULIC SHUTOFF COLLAR INSTALLED FOR BORESCOPE ACCESS"
    );
    await page.click("#btn-loto-save");

    await page.click("#btn-loto-form-toggle");
    await page.selectOption("#page-loto select", { label: "TAG" });
    await page.fill("#loto-location-input", "");
    await page.fill("#loto-desc-input", "DO NOT OPERATE FLAPS");
    await page.click("#btn-loto-save");

    await expectTouch44(page.locator("#page-loto .loto-del-x").first(), "LOTO [✕]");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectZeroOverflow(page, `LOTO @ ${vp.name}`);

      const lotoGeo = await page.evaluate(() => {
        const cbBadge = Array.from(
          document.querySelectorAll<HTMLElement>("#page-loto .cb-row-btn .loto-state-badge")
        )
          .find((b) => b.getBoundingClientRect().width > 0)!
          .getBoundingClientRect();
        const nonCbWraps = Array.from(
          document.querySelectorAll<HTMLElement>("#page-loto .loto-row-wrap:not(.cb-row-wrap)")
        );
        const [valveWrap, tagWrap] = [nonCbWraps[0]!, nonCbWraps[1]!];
        const vCard = valveWrap.querySelector<HTMLElement>(".loto-card")!;
        const vDel = valveWrap.querySelector<HTMLElement>(".loto-del-x")!.getBoundingClientRect();
        const vCardRect = vCard.getBoundingClientRect();
        const vTop = vCard.querySelector<HTMLElement>(".loto-card-top")!.getBoundingClientRect();
        const vPill = vCard.querySelector<HTMLElement>(".loto-type-pill")!.getBoundingClientRect();
        const vDesc = vCard.querySelector<HTMLElement>(".loto-card-title")!.getBoundingClientRect();
        const vFoot = vCard
          .querySelector<HTMLElement>(".loto-card-footer")!
          .getBoundingClientRect();
        const vMeta = vCard.querySelector<HTMLElement>(".loto-card-meta")!;
        const vBadge = vCard
          .querySelector<HTMLElement>(".loto-state-badge")!
          .getBoundingClientRect();
        const tagPill = tagWrap
          .querySelector<HTMLElement>(".loto-type-pill")!
          .getBoundingClientRect();
        const tagBadge = tagWrap
          .querySelector<HTMLElement>(".loto-state-badge")!
          .getBoundingClientRect();

        return {
          threeRowOrder: vTop.bottom <= vDesc.top + 2 && vDesc.bottom <= vFoot.top + 2,
          valveTallMultiLine: vCardRect.height > 72,
          delHeight: vDel.height,
          delCenterDelta: Math.abs(
            (vDel.top + vDel.bottom) / 2 - (vCardRect.top + vCardRect.bottom) / 2
          ),
          rightRailScanDelta: Math.max(
            Math.abs(vBadge.right - cbBadge.right),
            Math.abs(tagBadge.right - cbBadge.right),
            Math.abs(vPill.right - vBadge.right),
            Math.abs(tagPill.right - tagBadge.right)
          ),
          metaText: vMeta.textContent ?? "",
          devHeadBorderB: getComputedStyle(
            document.querySelector<HTMLElement>("#page-loto .loto-dev-group-head")!
          ).borderBottomWidth
        };
      });

      expect(lotoGeo.threeRowOrder, `3-row non-C/B layout @ ${vp.name}`).toBe(true);
      if (vp.compact) expect(lotoGeo.valveTallMultiLine).toBe(true);
      expect(lotoGeo.delHeight).toBeGreaterThanOrEqual(48);
      expect(lotoGeo.delHeight).toBeLessThanOrEqual(56);
      expect(lotoGeo.delCenterDelta).toBeLessThanOrEqual(2);
      expect(lotoGeo.rightRailScanDelta).toBeLessThanOrEqual(1.5);
      expect(lotoGeo.metaText).toMatch(/^DIBAGGIO G • \d{2}:\d{2}$/);
      expect(lotoGeo.devHeadBorderB).toBe("1px");
    }

    // Close out N8918Q -> confirm PROFILE -> LOCAL WORK HISTORY & copied recap use local 24h (zero Z / zero UTC)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#page-loto button", { hasText: "VERIFY ALL LOTO RESTORED" }).click();
    await page.locator(".modal-box button", { hasText: "VERIFY ALL" }).click();
    await expect(page.locator("#page-overview")).not.toHaveClass(/hidden/);
    await page.click("#btn-ac-closeout");
    await page.locator(".modal-box button", { hasText: "CLOSE OUT" }).click();
    await page.click("#rail-btn-profile");
    const historyCard = page.locator(".profile-collapsible-card", {
      hasText: "LOCAL WORK HISTORY"
    });
    await historyCard.locator(".history-date-head").first().click();
    const entryMeta =
      (await historyCard.locator(".history-entry-meta").first().textContent()) ?? "";
    expect(entryMeta).toMatch(/\b\d{2}:\d{2}\b/);
    expect(entryMeta).not.toMatch(/Z\b/);
    await historyCard.locator(".history-entry-head", { hasText: "N8918Q" }).click();
    const recapBody = historyCard.locator(".history-recap-body").first();
    await expect(recapBody).not.toContainText(/\bUTC\b/);
    await recapBody.locator(".history-recap-copy-btn").click();
    const copiedText = await page.evaluate(
      () => (window as Window & { __lastCopiedText?: string }).__lastCopiedText ?? ""
    );
    expect(copiedText).toMatch(/OPENED AT \/ CLOSED AT: \d{4}-\d{2}-\d{2} \d{2}:\d{2} ->/);
    expect(copiedText).not.toMatch(/\d{2}:\d{2}Z/);
    expect(copiedText).not.toMatch(/\bUTC\b/);
  });
});
