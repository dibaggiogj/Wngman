import { type Locator, type Page } from "@playwright/test";
import { expect, holdElementWithMouse, installTypedWorkerApiMocks, test } from "./helpers/q24-api-mocks";

const VIEWPORTS = [
  { name: "compact-360x800", width: 360, height: 800, compact: true },
  { name: "compact-390x844", width: 390, height: 844, compact: true },
  { name: "split-540x768", width: 540, height: 768, compact: true },
  { name: "ipad-834x1194", width: 834, height: 1194, compact: false },
  { name: "landscape-844x390", width: 844, height: 390, compact: false }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

function rectsOverlap2D(
  a: { left: number; right: number; top: number; bottom: number },
  b: { left: number; right: number; top: number; bottom: number },
  tol = 0.75
): boolean {
  return a.left < b.right - tol && a.right > b.left + tol && a.top < b.bottom - tol && a.bottom > b.top + tol;
}

async function setAppTheme(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.body.setAttribute("data-theme", t);
  }, theme);
  await page.waitForTimeout(230);
}

async function setRailMode(page: Page, mode: "icons" | "text"): Promise<void> {
  await page.evaluate((m) => {
    document.documentElement.classList.toggle("rail-icons-only", m === "icons");
    document.body.classList.toggle("rail-icons-only", m === "icons");
  }, mode);
}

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
              members: [{ memberId: "mbr_self", name: u.searchParams.get("name") || "DIBAGGIO G", inVoice: false, hotMic: false }],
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
          const parsed = JSON.parse(raw) as { type?: string; kind?: string; text?: string; color?: string };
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
                  ...(parsed.kind === "quick_ping" ? { kind: "quick_ping", color: parsed.color || "neutral" } : {})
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
  test("Q38B Part 1: LIVE BOARD untruncated 737-MAX8 + centered ET/GT->RON/ETA + omitted inner hairline + seam SVG arrow + 0px alert delta + non-sticky tabs, BOARD PHOTO --surface-recessed, flat ADD AIRCRAFT + inline flush-right 737 + unified [+] accent, PHOTO VIEWER & WEATHER local 24h vs RAIL CLOCK UTC", async ({
    page
  }) => {
    await installPortraitCameraWsAndClipboard(page);
    await installTypedWorkerApiMocks(page);
    await page.route("**/api/tiles/**", (route) => route.fulfill({ status: 204, body: "" }));

    const nowMs = Date.now();

    await page.route("**/api/weather**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          station: "KDAL", station3: "DAL", lat: 32.8471, lon: -96.8518, tempC: 23, humidityPct: 45,
          windDirDeg: 170, windSpeedKt: 11, windGustKt: null, altimeterInHg: 29.99,
          rawMetar: "KDAL 151853Z 17011KT 10SM CLR 23/10 A2999", alerts: [], hourly: []
        })
      });
    });

    await page.route("**/api/aircraft/board**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          stationIcao: "KDAL",
          serverNow: nowMs,
          aircraft: [
            {
              tail: "N963WN", turnId: "turn_963", stationIcao: "KDAL", fleet: "737-800", etops: true, area: "LINE",
              status: "OTS", statusReason: "HYD #1 CASE DRAIN", statusUpdatedBy: "DIBAGGIO G",
              statusUpdatedAt: Date.UTC(2026, 11, 9, 6, 5, 0), flight: "WN963", gate: "C12", ron: "RON 6C",
              eta: "14:30", crewNames: [], crewCount: 0, lastActionAt: nowMs - 30_000
            },
            {
              tail: "N8710M", turnId: "turn_8710", stationIcao: "KDAL", fleet: "737-MAX8", etops: true, area: "LINE",
              status: "HELP", statusReason: "NEED TUG", statusUpdatedBy: "ADAMS R", statusUpdatedAt: nowMs - 60_000,
              flight: "WN871", gate: "", ron: "RON", eta: "00:15", crewNames: ["ADAMS R", "DIBAGGIO G"],
              crewCount: 2, lastActionAt: nowMs - 45_000
            },
            {
              tail: "N8918Q", turnId: "turn_8918", stationIcao: "KDAL", fleet: "737-MAX8", etops: false, area: "LINE",
              status: "GREEN", statusReason: "", statusUpdatedBy: "DIBAGGIO G", statusUpdatedAt: nowMs - 90_000,
              flight: "WN411", gate: "A8", ron: "", eta: "18:10", crewNames: ["DIBAGGIO G"],
              crewCount: 1, lastActionAt: nowMs - 50_000
            }
          ]
        })
      });
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await unlockMechanicAndCrew(page);

    // Left Rail RAIL CLOCK remains strictly UTC ("MM/DD" + "HH:MMZ")
    await expect(page.locator("#rail-clock-utc")).toHaveText(/^\d{2}:\d{2}Z$/);

    // 1. Sticky tab background fix across collapsed & expanded states + 3 themes
    for (const theme of THEMES) {
      await setAppTheme(page, theme);
      const collapsedTabBgs = await page.evaluate(() => [
        getComputedStyle(document.getElementById("tab-shift-board-live")!).backgroundColor,
        getComputedStyle(document.getElementById("tab-shift-board-photo")!).backgroundColor
      ]);
      expect(collapsedTabBgs, `collapsed tab idle bg in ${theme}`).toEqual(["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);
    }
    await setAppTheme(page, "dark");

    await page.click("#tab-shift-board-live");
    await expect(page.locator("#shift-board-pane-live")).toBeVisible();
    await expect(page.locator("#live-board-sync-badge")).toHaveText(/^LIVE - \d{2}:\d{2}$/);
    await expect(page.locator('.live-board-row[data-tail="N8710M"] .is-col-type')).toHaveText("737-MAX8");

    await page.fill("#page-home .notepad-input-row input", "CHECK HYD CART");
    await page.click("#page-home .notepad-add-btn");
    await expect(page.locator("#page-home .note-row .item-passive-stamp")).toHaveText(/^\d{2}:\d{2}$/);

    // 2. 5-Viewport Matrix (incl. 120% UI SCALE & ICONS/TEXT rail): LIVE BOARD G-5B + GT->RON Addendum + Flat ADD AIRCRAFT + Inline 737
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const railModes: readonly ("icons" | "text")[] = vp.width === 360 || vp.width === 390 ? ["icons", "text"] : ["text"];
      const scales: readonly string[] = vp.width === 834 ? ["1", "1.2"] : ["1"];

      for (const railMode of railModes) {
        await setRailMode(page, railMode);
        for (const scale of scales) {
          await page.evaluate((s) => document.documentElement.style.setProperty("--ui-scale", s), scale);
          const ctx = `${vp.name} rail=${railMode} scale=${scale}`;
          await expectZeroOverflow(page, ctx);

          const boardAndHome = await page.evaluate(() => {
            const syncLeft = document.getElementById("live-board-sync-badge")!.getBoundingClientRect().left;
            const acHead = document.querySelector<HTMLElement>(".live-board-head-cell.is-col-tail")!;
            const secHead = document.querySelector<HTMLElement>(".live-board-section-head")!;
            const lineHeadTextLeft = secHead.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(secHead).paddingLeft);
            const etHead = document.querySelector<HTMLElement>(".live-board-head-cell.is-col-etops")!;
            const gateHead = document.querySelector<HTMLElement>(".live-board-head-cell.is-col-gate")!;
            const ronHead = document.querySelector<HTMLElement>(".live-board-head-cell.is-col-ron")!;
            const etaHead = document.querySelector<HTMLElement>(".live-board-head-cell.is-col-eta")!;
            const seamArrow = gateHead.querySelector<SVGElement>(".live-board-seam-arrow svg.gate-ron-arrow-svg");
            const seamArrowWrap = gateHead.querySelector<HTMLElement>(".live-board-seam-arrow")!;

            const rows = Array.from(document.querySelectorAll<HTMLElement>(".live-board-row"));
            const rowHeights = rows.map((r) => r.getBoundingClientRect().height);
            const maxTypeClip = rows.some((r) => {
              const t = r.querySelector<HTMLElement>(".is-col-type")!;
              return t.scrollWidth > t.clientWidth + 1;
            });
            const gateRowBordersZero = rows.every(
              (r) => getComputedStyle(r.querySelector<HTMLElement>(".is-col-gate")!).borderRightWidth === "0px"
            );
            const outerBordersOne =
              Number.parseFloat(getComputedStyle(etHead).borderRightWidth) >= 1 &&
              Number.parseFloat(getComputedStyle(ronHead).borderRightWidth) >= 1 &&
              rows.every(
                (r) =>
                  Number.parseFloat(getComputedStyle(r.querySelector<HTMLElement>(".is-col-etops")!).borderRightWidth) >= 1 &&
                  Number.parseFloat(getComputedStyle(r.querySelector<HTMLElement>(".is-col-ron")!).borderRightWidth) >= 1
              );

            const alignCheck = {
              tailAlign: getComputedStyle(acHead).textAlign,
              typeAlign: getComputedStyle(document.querySelector<HTMLElement>(".live-board-head-cell.is-col-type")!).textAlign,
              etJustify: getComputedStyle(etHead).justifyContent,
              gateJustify: getComputedStyle(gateHead).justifyContent,
              ronJustify: getComputedStyle(ronHead).justifyContent,
              etaJustify: getComputedStyle(etaHead).justifyContent,
              cellEtJustify: getComputedStyle(document.querySelector<HTMLElement>(".live-board-cell.is-col-etops")!).justifyContent,
              cellGateAlign: getComputedStyle(document.querySelector<HTMLElement>(".live-board-cell.is-col-gate")!).textAlign,
              cellRonAlign: getComputedStyle(document.querySelector<HTMLElement>(".live-board-cell.is-col-ron")!).textAlign,
              cellEtaAlign: getComputedStyle(document.querySelector<HTMLElement>(".live-board-cell.is-col-eta")!).textAlign
            };

            const refreshRight = document.getElementById("btn-live-board-refresh")!.getBoundingClientRect().right;
            const n963 = document.querySelector<HTMLElement>('.live-board-row[data-tail="N963WN"]')!;
            const n963Eta = n963.querySelector<HTMLElement>(".live-board-eta-text")!.getBoundingClientRect();
            const n963Btn = n963.querySelector<HTMLElement>(".live-board-status-btn")!.getBoundingClientRect();
            const n963Glyph = n963.querySelector<HTMLElement>(".live-board-status-glyph")!.getBoundingClientRect();
            const n963Crew = n963.querySelector<HTMLElement>(".live-board-crew-box")!.getBoundingClientRect();

            const launcherSt = getComputedStyle(document.querySelector<HTMLElement>("#page-home .tail-launcher-card")!);
            const planeImg = document.querySelector<HTMLElement>("#page-home .ac-plane-divider-img")!.getBoundingClientRect();
            const sbBottom = document.getElementById("shift-board-card")!.getBoundingClientRect().bottom;
            const addBtnRight = document.getElementById("btn-home-add-ac")!.getBoundingClientRect().right;
            const npSt = getComputedStyle(document.querySelector<HTMLElement>("#page-home .notepad-card")!);
            const arrowBox = seamArrow!.getBoundingClientRect();
            const gateHeadBox = gateHead.getBoundingClientRect();

            return {
              freshnessToAcDelta: Math.abs(syncLeft - (acHead.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(acHead).paddingLeft))),
              freshnessToLineDelta: Math.abs(syncLeft - lineHeadTextLeft),
              etClipped: etHead.scrollWidth > etHead.clientWidth + 1,
              maxTypeClip,
              maxRowHeightDelta: Math.max(...rowHeights) - Math.min(...rowHeights),
              gateHeadBorderR: getComputedStyle(gateHead).borderRightWidth,
              gateRowBordersZero,
              outerBordersOne,
              hasSeamArrow: Boolean(seamArrow),
              seamArrowPointerEvents: getComputedStyle(seamArrowWrap).pointerEvents,
              seamArrowAriaHidden: seamArrowWrap.getAttribute("aria-hidden"),
              seamArrowCenterDelta: Math.abs((arrowBox.left + arrowBox.right) / 2 - gateHeadBox.right),
              dataRowArrowCount: document.querySelectorAll(".live-board-row .gate-ron-arrow-svg").length,
              alignCheck,
              n963RightSpineDelta: Math.abs(n963Btn.right - refreshRight),
              n963GlyphCrewCenterDelta: Math.abs((n963Glyph.top + n963Glyph.bottom) / 2 - (n963Crew.top + n963Crew.bottom) / 2),
              n963EtaRect: { left: n963Eta.left, right: n963Eta.right, top: n963Eta.top, bottom: n963Eta.bottom },
              n963GlyphRect: { left: n963Glyph.left, right: n963Glyph.right, top: n963Glyph.top, bottom: n963Glyph.bottom },
              launcherFlat:
                launcherSt.borderTopWidth === "0px" &&
                launcherSt.borderLeftWidth === "0px" &&
                launcherSt.borderTopLeftRadius === "0px" &&
                launcherSt.backgroundColor === "rgba(0, 0, 0, 0)",
              legacyDividers: document.querySelectorAll(".ac-plane-divider").length,
              planeRightDelta: Math.abs(planeImg.right - addBtnRight),
              planeClearsBoard: planeImg.top >= sbBottom + 2,
              homeNpBorders: [npSt.borderTopWidth, npSt.borderBottomWidth]
            };
          });

          expect(boardAndHome.freshnessToAcDelta, `freshness left axis @ ${ctx}`).toBeLessThanOrEqual(1.5);
          expect(boardAndHome.freshnessToLineDelta, `freshness vs LINE (N) @ ${ctx}`).toBeLessThanOrEqual(1.5);
          expect(boardAndHome.etClipped, `ET untruncated @ ${ctx}`).toBe(false);
          expect(boardAndHome.maxTypeClip, `737-MAX8 untruncated @ ${ctx}`).toBe(false);
          expect(boardAndHome.maxRowHeightDelta, `0px alert row delta @ ${ctx}`).toBeLessThanOrEqual(1.5);
          expect(boardAndHome.gateHeadBorderR).toBe("0px");
          expect(boardAndHome.gateRowBordersZero).toBe(true);
          expect(boardAndHome.outerBordersOne).toBe(true);
          expect(boardAndHome.hasSeamArrow).toBe(true);
          expect(boardAndHome.seamArrowPointerEvents).toBe("none");
          expect(boardAndHome.seamArrowAriaHidden).toBe("true");
          expect(boardAndHome.seamArrowCenterDelta, `GT->RON seam arrow centered @ ${ctx}`).toBeLessThanOrEqual(1.5);
          expect(boardAndHome.dataRowArrowCount).toBe(0);
          expect(["left", "start"]).toContain(boardAndHome.alignCheck.tailAlign);
          expect(["left", "start"]).toContain(boardAndHome.alignCheck.typeAlign);
          expect(boardAndHome.alignCheck.etJustify).toBe("center");
          expect(boardAndHome.alignCheck.gateJustify).toBe("center");
          expect(boardAndHome.alignCheck.ronJustify).toBe("center");
          expect(boardAndHome.alignCheck.etaJustify).toBe("center");
          expect(boardAndHome.alignCheck.cellEtJustify).toBe("center");
          expect(boardAndHome.alignCheck.cellGateAlign).toBe("center");
          expect(boardAndHome.alignCheck.cellRonAlign).toBe("center");
          expect(boardAndHome.alignCheck.cellEtaAlign).toBe("center");
          expect(boardAndHome.n963RightSpineDelta, `alert right spine @ ${ctx}`).toBeLessThanOrEqual(1.5);
          expect(boardAndHome.n963GlyphCrewCenterDelta, `alert vertical band center @ ${ctx}`).toBeLessThanOrEqual(2);
          expect(rectsOverlap2D(boardAndHome.n963EtaRect, boardAndHome.n963GlyphRect)).toBe(false);
          expect(boardAndHome.launcherFlat).toBe(true);
          expect(boardAndHome.legacyDividers).toBe(0);
          expect(boardAndHome.planeRightDelta, `HOME inline 737 flush-right @ ${ctx}`).toBeLessThanOrEqual(1.5);
          expect(boardAndHome.planeClearsBoard, `HOME 737 fin clears board @ ${ctx}`).toBe(true);
          expect(boardAndHome.homeNpBorders).toEqual(["1px", "1px"]);
        }
      }
    }
    await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1"));
    await setRailMode(page, "text");
    await page.setViewportSize({ width: 390, height: 844 });

    // Verify 3-theme GT->RON seam arrow muted color, active tab transparent bg, unified [+] accent, and BOARD PHOTO --surface-recessed
    for (const theme of THEMES) {
      await setAppTheme(page, theme);
      const liveTheme = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.color = "var(--text-muted)";
        document.body.appendChild(probe);
        const expectedMuted = getComputedStyle(probe).color;
        probe.remove();
        const arrowColor = getComputedStyle(document.querySelector<HTMLElement>(".live-board-seam-arrow")!).color;
        const liveTabBg = getComputedStyle(document.getElementById("tab-shift-board-live")!).backgroundColor;
        return { arrowColor, expectedMuted, liveTabBg };
      });
      expect(liveTheme.arrowColor, `seam arrow var(--text-muted) in ${theme}`).toBe(liveTheme.expectedMuted);
      expect(liveTheme.liveTabBg).toBe("rgba(0, 0, 0, 0)");
    }
    await setAppTheme(page, "dark");

    // 5-col ETOPS CONTROL: HIDE check on Compact 360x800 (outer .is-col-type border 1px, inner .is-col-gate border 0px, GT->RON arrow centered)
    await page.click("#rail-btn-profile");
    if (!(await page.locator("#btn-etops-control-hide").isVisible())) {
      await page.locator("#page-profile button", { hasText: /DISPLAY/ }).first().click();
    }
    await page.click("#btn-etops-control-hide");
    await page.click("#rail-btn-home");
    await page.setViewportSize({ width: 360, height: 800 });
    const fiveColCheck = await page.evaluate(() => {
      const typeHead = document.querySelector<HTMLElement>(".live-board-head-cell.is-col-type")!;
      const gateHead = document.querySelector<HTMLElement>(".live-board-head-cell.is-col-gate")!;
      const ronHead = document.querySelector<HTMLElement>(".live-board-head-cell.is-col-ron")!;
      const arrow = gateHead.querySelector<SVGElement>(".live-board-seam-arrow svg.gate-ron-arrow-svg")!.getBoundingClientRect();
      return {
        typeBorderR: Number.parseFloat(getComputedStyle(typeHead).borderRightWidth) >= 1,
        gateBorderR: getComputedStyle(gateHead).borderRightWidth,
        ronBorderR: Number.parseFloat(getComputedStyle(ronHead).borderRightWidth) >= 1,
        seamDelta: Math.abs((arrow.left + arrow.right) / 2 - gateHead.getBoundingClientRect().right)
      };
    });
    expect(fiveColCheck.typeBorderR).toBe(true);
    expect(fiveColCheck.gateBorderR).toBe("0px");
    expect(fiveColCheck.ronBorderR).toBe(true);
    expect(fiveColCheck.seamDelta).toBeLessThanOrEqual(1.5);
    await page.click("#rail-btn-profile");
    await page.click("#btn-etops-control-show");
    await page.click("#rail-btn-home");
    await page.setViewportSize({ width: 390, height: 844 });

    // 3. BOARD PHOTO --surface-recessed + Gate-1 [CLEAR] + unified [+] accent across 3 themes
    await page.click("#tab-shift-board-photo");
    await expect(page.locator("#btn-shift-board-clear")).toBeHidden();
    await page.click("#btn-shift-board-cam");
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#btn-shift-board-clear")).toBeVisible();

    for (const theme of THEMES) {
      await setAppTheme(page, theme);
      const photoAndBtns = await page.evaluate(() => {
        const photoTabBg = getComputedStyle(document.getElementById("tab-shift-board-photo")!).backgroundColor;
        const previewBtn = document.getElementById("btn-shift-board-preview")!;
        const previewImg = previewBtn.querySelector<HTMLElement>(".shift-board-preview-img")!;
        const probe = document.createElement("div");
        probe.style.backgroundColor = "var(--surface-recessed)";
        document.body.appendChild(probe);
        const expectedRecessed = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const addAcSt = getComputedStyle(document.getElementById("btn-home-add-ac")!);
        const addNoteSt = getComputedStyle(document.querySelector<HTMLElement>("#page-home .notepad-add-btn")!);
        return {
          photoTabBg,
          previewBg: getComputedStyle(previewBtn).backgroundColor,
          expectedRecessed,
          imgFit: getComputedStyle(previewImg).objectFit,
          addAcAccent: [addAcSt.backgroundColor, addAcSt.borderTopColor, addAcSt.color],
          addNoteAccent: [addNoteSt.backgroundColor, addNoteSt.borderTopColor, addNoteSt.color]
        };
      });
      expect(photoAndBtns.photoTabBg).toBe("rgba(0, 0, 0, 0)");
      expect(photoAndBtns.previewBg).toBe(photoAndBtns.expectedRecessed);
      if (theme !== "stealth") {
        expect(photoAndBtns.previewBg).not.toBe("rgb(0, 0, 0)");
      }
      expect(photoAndBtns.imgFit).toBe("contain");
      expect(photoAndBtns.addAcAccent, `[+] accent parity in ${theme}`).toEqual(photoAndBtns.addNoteAccent);
    }
    await setAppTheme(page, "dark");

    // PHOTO VIEWER -> STAMP, STATUS DETAIL MODAL (midnight 00:05 h23), and WEATHER local 24h checks
    await page.click("#btn-shift-board-preview");
    await page.click("#btn-photo-viewer-stamp");
    await expect(page.locator("#photo-viewer-stamp-preview")).toHaveText(/^KDAL • \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    await page.click(".modal-close-x");

    await page.click("#tab-shift-board-live");
    await page.locator('.live-board-row[data-tail="N963WN"] .live-board-status-btn').click();
    const statusModal = page.locator('[data-modal-id="modal-live-board-status-detail"]');
    await expect(statusModal).toContainText("DIBAGGIO G • 00:05");
    await expect(statusModal).not.toContainText("00:05Z");
    await expect(statusModal).not.toContainText("24:05");
    await page.click("#btn-status-detail-close");

    await page.click("#rail-btn-weather");
    await expect(page.locator("#page-weather .wx-offline-badge")).toHaveText(/^UPDATED • \d{2}:\d{2}$/);
  });

  test("Q38B Part 2: AIRCRAFT OVERVIEW Flight Strip GATE->RON arrow + inline FLIGHT UPDATED + flush-right 737 + expanded NOTEPAD hairline + balanced TOOL BAR, COWLS & CREW COMMS local 24h, 3-row non-C/B LOTO cards, and LOCAL WORK HISTORY local 24h", async ({
    page
  }) => {
    await installPortraitCameraWsAndClipboard(page);
    await installTypedWorkerApiMocks(page);
    await page.route("**/api/flight**", async (route) => {
      const tail = (new URL(route.request().url()).searchParams.get("tail") ?? "").toUpperCase();
      if (tail === "N991MN") {
        await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "NOT_FOUND" }) });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ flight: "WN1420", gate: "C12", ron: "6C", eta: "14:30", status: "ON TIME" })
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
        const fltLbl = document.querySelector<HTMLElement>("#page-overview .ac-field-flight label")!;
        const staLbl = document.querySelector<HTMLElement>("#page-overview .ac-field-sta label")!;
        const gateLbl = document.querySelector<HTMLElement>("#page-overview .ac-field-gate label")!;
        const ronLbl = document.querySelector<HTMLElement>("#page-overview .ac-field-ron label")!;
        const staBox = document.querySelector<HTMLElement>("#page-overview .ac-field-sta input")!.getBoundingClientRect();
        const gateInp = document.querySelector<HTMLElement>("#page-overview .ac-field-gate input")!;
        const gateBox = gateInp.getBoundingClientRect();
        const ronBox = document.querySelector<HTMLElement>("#page-overview .ac-field-ron input")!.getBoundingClientRect();
        const arrowBox = gateLbl.querySelector<SVGElement>(".ac-gate-ron-arrow svg.gate-ron-arrow-svg")!.getBoundingClientRect();
        const freshness = document.getElementById("ac-flight-freshness")!.getBoundingClientRect();
        const plane = document.querySelector<HTMLElement>("#page-overview .ac-plane-divider-img")!.getBoundingClientRect();
        const infoRight = document.querySelector<HTMLElement>("#page-overview .ac-info-grid")!.getBoundingClientRect().right;
        const gridBottom = document.querySelector<HTMLElement>("#page-overview .ac-action-grid")!.getBoundingClientRect().bottom;
        const tbRect = document.getElementById("ac-overview-toolbar")!.getBoundingClientRect();
        const np = document.querySelector<HTMLElement>("#page-overview .notepad-card")!;
        const npRect = np.getBoundingClientRect();

        return {
          fltAlign: getComputedStyle(fltLbl).textAlign,
          staAlign: getComputedStyle(staLbl).textAlign,
          gateAlign: getComputedStyle(gateLbl).textAlign,
          ronAlign: getComputedStyle(ronLbl).textAlign,
          gateFontPx: Number.parseFloat(getComputedStyle(gateInp).fontSize),
          widthDiffs: [Math.abs(gateBox.width - staBox.width), Math.abs(ronBox.width - staBox.width)],
          arrowGapCenterDelta: Math.abs((arrowBox.left + arrowBox.right) / 2 - (gateBox.right + ronBox.left) / 2),
          inlineRowYDelta: Math.abs((freshness.top + freshness.bottom) / 2 - (plane.top + plane.bottom) / 2),
          planeRightDelta: Math.abs(plane.right - infoRight),
          topFlightBorderB: getComputedStyle(document.querySelector<HTMLElement>("#page-overview .ac-top-flight-block")!).borderBottomWidth,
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
      expect(ovGeo.arrowGapCenterDelta, `OVERVIEW GATE->RON arrow @ ${vp.name}`).toBeLessThanOrEqual(1.5);
      expect(ovGeo.inlineRowYDelta).toBeLessThanOrEqual(3);
      expect(ovGeo.planeRightDelta).toBeLessThanOrEqual(2);
      expect(ovGeo.topFlightBorderB).toBe("0px");
      expect(ovGeo.toolbarGapDiff, `balanced TOOL BAR margins @ ${vp.name}`).toBeLessThanOrEqual(2.5);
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
        document.querySelector<HTMLElement>("#page-overview .ac-plane-divider-img")!.getBoundingClientRect().right -
          document.querySelector<HTMLElement>("#page-overview .ac-field-ron input")!.getBoundingClientRect().right
      )
    );
    expect(manualPlaneDelta).toBeLessThanOrEqual(2);

    // 5. CREW COMMS local 24h chat ("22:12") & Quick-Ping ("22:12:08") + COWLS / DOORS local 24h stamp
    await page.locator(".rail-ac-btn", { hasText: "N8918Q" }).click();
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await page.locator("#page-cowls .cowl-card").first().click();
    await expect(page.locator("#page-cowls .cowl-card-stamp").first()).toHaveText(/^DIBAGGIO G • \d{2}:\d{2}$/);
    await page.locator("#page-cowls .cowl-card").first().click();
    await page.click("#page-cowls .btn-back-ov");

    await page.locator("#page-overview .ac-action-btn", { hasText: "CREW COMMS" }).click();
    await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");
    await page.click("#btn-comms-quick-pings-toggle");
    await page.fill("#page-comms .comms-input-row input", "HYD SERVICE COMPLETE");
    await page.click("#page-comms .comms-send-btn");
    await expect(page.locator("#page-comms .chat-msg .chat-meta span").first()).toHaveText("22:12");
    await holdElementWithMouse(page, page.locator("#comms-quick-pings-drawer .comms-qp-chip").first(), 780);
    await expect(page.locator("#page-comms .chat-quick-ping").first()).toHaveText("DIBAGGIO G • 22:12:08 • CLEAR");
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
    await page.fill("#loto-desc-input", "THRUST REVERSER ISOLATION VALVE LOCKOUT PIN AND HYDRAULIC SHUTOFF COLLAR INSTALLED FOR BORESCOPE ACCESS");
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
        const nonCbWraps = Array.from(document.querySelectorAll<HTMLElement>("#page-loto .loto-row-wrap:not(.cb-row-wrap)"));
        const [valveWrap, tagWrap] = [nonCbWraps[0]!, nonCbWraps[1]!];
        const vCard = valveWrap.querySelector<HTMLElement>(".loto-card")!;
        const vDel = valveWrap.querySelector<HTMLElement>(".loto-del-x")!.getBoundingClientRect();
        const vCardRect = vCard.getBoundingClientRect();
        const vTop = vCard.querySelector<HTMLElement>(".loto-card-top")!.getBoundingClientRect();
        const vPill = vCard.querySelector<HTMLElement>(".loto-type-pill")!.getBoundingClientRect();
        const vDesc = vCard.querySelector<HTMLElement>(".loto-card-title")!.getBoundingClientRect();
        const vFoot = vCard.querySelector<HTMLElement>(".loto-card-footer")!.getBoundingClientRect();
        const vMeta = vCard.querySelector<HTMLElement>(".loto-card-meta")!;
        const vBadge = vCard.querySelector<HTMLElement>(".loto-state-badge")!.getBoundingClientRect();
        const tagPill = tagWrap.querySelector<HTMLElement>(".loto-type-pill")!.getBoundingClientRect();
        const tagBadge = tagWrap.querySelector<HTMLElement>(".loto-state-badge")!.getBoundingClientRect();

        return {
          threeRowOrder: vTop.bottom <= vDesc.top + 2 && vDesc.bottom <= vFoot.top + 2,
          valveTallMultiLine: vCardRect.height > 72,
          delHeight: vDel.height,
          delCenterDelta: Math.abs((vDel.top + vDel.bottom) / 2 - (vCardRect.top + vCardRect.bottom) / 2),
          rightRailScanDelta: Math.max(
            Math.abs(vBadge.right - cbBadge.right),
            Math.abs(tagBadge.right - cbBadge.right),
            Math.abs(vPill.right - vBadge.right),
            Math.abs(tagPill.right - tagBadge.right)
          ),
          metaText: vMeta.textContent ?? "",
          devHeadBorderB: getComputedStyle(document.querySelector<HTMLElement>("#page-loto .loto-dev-group-head")!).borderBottomWidth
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
    const historyCard = page.locator(".profile-collapsible-card", { hasText: "LOCAL WORK HISTORY" });
    await historyCard.locator(".history-date-head").first().click();
    const entryMeta = (await historyCard.locator(".history-entry-meta").first().textContent()) ?? "";
    expect(entryMeta).toMatch(/\b\d{2}:\d{2}\b/);
    expect(entryMeta).not.toMatch(/Z\b/);
    await historyCard.locator(".history-entry-head", { hasText: "N8918Q" }).click();
    const recapBody = historyCard.locator(".history-recap-body").first();
    await expect(recapBody).not.toContainText(/\bUTC\b/);
    await recapBody.locator(".history-recap-copy-btn").click();
    const copiedText = await page.evaluate(() => (window as Window & { __lastCopiedText?: string }).__lastCopiedText ?? "");
    expect(copiedText).toMatch(/OPENED AT \/ CLOSED AT: \d{4}-\d{2}-\d{2} \d{2}:\d{2} ->/);
    expect(copiedText).not.toMatch(/\d{2}:\d{2}Z/);
    expect(copiedText).not.toMatch(/\bUTC\b/);
  });
});
