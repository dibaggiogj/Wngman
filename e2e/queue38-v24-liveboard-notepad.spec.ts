import { type Locator, type Page } from "@playwright/test";
import {
  computeBorderContrastRatio,
  expect,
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

const THEMES = ["dark", "light", "stealth"] as const;

function rectsOverlap2D(
  a: { left: number; right: number; top: number; bottom: number },
  b: { left: number; right: number; top: number; bottom: number },
  tol = 0.75
): boolean {
  return (
    a.left < b.right - tol &&
    a.right > b.left + tol &&
    a.top < b.bottom - tol &&
    a.bottom > b.top + tol
  );
}

async function setAppTheme(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.body.setAttribute("data-theme", t);
  }, theme);
  await page.waitForTimeout(100);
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

async function installMockCamera(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let shot = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          shot += 1;
          const c = document.createElement("canvas");
          c.width = 320;
          c.height = 200;
          const ctx = c.getContext("2d")!;
          ctx.fillStyle = "#0f172a";
          ctx.fillRect(0, 0, 320, 200);
          ctx.fillStyle = "#f59e0b";
          ctx.font = "bold 20px sans-serif";
          ctx.fillText(`Q38_${shot}`, 14, 102);
          return c.captureStream(15);
        }
      }
    });
  });
}

test.describe("DownLock HUD Build Queue #38 — Pre-Guide UI/UX Standards v2.4", () => {
  test("Q38.1: Full-bleed collapsible LIVE BOARD | BOARD PHOTO, tab-scoped [ CAMERA ], local 24h LIVE/OFFLINE stamps, static 6/5-col hairline grid, static --etops-dot contrast, stripped RON codes, single-line crew sub-row, and zero-ETA-overlap icon-only ▲/◆ triggers across 5 viewports, ICONS/TEXT rail & DARK/LIGHT/STEALTH", async ({
    page,
    context
  }) => {
    await installMockCamera(page);
    await installTypedWorkerApiMocks(page);

    const nowMs = Date.now();
    await page.route("**/api/aircraft/board*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          serverNow: nowMs,
          aircraft: [
            {
              tail: "N8918Q",
              turnId: "turn_8918",
              stationIcao: "KDAL",
              fleet: "B738",
              etops: true,
              area: "LINE",
              status: "OTS",
              statusReason: "IDG #1 OIL FILTER",
              statusUpdatedBy: "SMITH J",
              statusUpdatedAt: nowMs - 120_000,
              flight: "WN1420",
              gate: "C12",
              ron: "RON 6C",
              eta: "14:30",
              crewNames: [],
              crewCount: 0,
              lastActionAt: nowMs - 60_000
            },
            {
              tail: "N8710M",
              turnId: "turn_8710",
              stationIcao: "KDAL",
              fleet: "B38M",
              etops: false,
              area: "LINE",
              status: "HELP",
              statusReason: "TUG / GSE",
              statusUpdatedBy: "ADAMS R",
              statusUpdatedAt: nowMs - 90_000,
              flight: "WN902",
              gate: "B4",
              ron: "RON",
              eta: "16:45",
              crewNames: [],
              crewCount: 0,
              lastActionAt: nowMs - 45_000
            },
            {
              tail: "N737SW",
              turnId: "turn_737",
              stationIcao: "KDAL",
              fleet: "B737",
              etops: false,
              area: "LINE",
              status: "GREEN",
              statusReason: "",
              statusUpdatedBy: "DOE A",
              statusUpdatedAt: nowMs - 180_000,
              flight: "WN411",
              gate: "A8",
              ron: "TURN",
              eta: "18:10",
              crewNames: [
                "VANDERBILT-SCHMIDT M",
                "MONTGOMERY-WELLS K",
                "CHRISTOPHERSON J",
                "ALVAREZ-TORRES D"
              ],
              crewCount: 4,
              lastActionAt: nowMs - 30_000
            },
            {
              tail: "N8801Q",
              turnId: "turn_8801",
              stationIcao: "KDAL",
              fleet: "B38M",
              etops: true,
              area: "HGR",
              status: "GREEN",
              statusReason: "",
              statusUpdatedBy: "LEE T",
              statusUpdatedAt: nowMs - 240_000,
              flight: "",
              gate: "",
              ron: "RON C2",
              eta: "",
              crewNames: ["LEE T"],
              crewCount: 1,
              lastActionAt: nowMs - 20_000
            }
          ]
        })
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2026-RAMP");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();
    await page.click("#rail-btn-home");

    // 1. Retired outer wrapper & collapsed Normal = Dark state
    await expect(page.locator("#btn-shift-board-toggle")).toHaveCount(0);
    await expect(page.locator(".shift-board-tabs #btn-shift-board-cam")).toHaveCount(0);
    await expect(page.locator("#shift-board-body")).toBeHidden();
    await expect(page.locator("#tab-shift-board-live")).not.toHaveClass(/active/);
    await expect(page.locator("#tab-shift-board-photo")).not.toHaveClass(/active/);

    // 2. Expand LIVE BOARD -> switch to BOARD PHOTO (capture photo via tab-scoped [ CAMERA ]) -> collapse -> re-expand LIVE BOARD
    await page.click("#tab-shift-board-live");
    await expect(page.locator("#shift-board-body")).toBeVisible();
    await expect(page.locator("#tab-shift-board-live")).toHaveClass(/active/);
    await expect(page.locator("#live-board-sync-badge")).toHaveText(/^LIVE - \d{2}:\d{2}$/);
    await expect(page.locator(".live-board-row")).toHaveCount(4);

    await page.click("#tab-shift-board-photo");
    await expect(page.locator("#tab-shift-board-photo")).toHaveClass(/active/);
    await expect(page.locator("#tab-shift-board-live")).toContainText("LIVE BOARD (4)");
    await expectTouch44(page.locator("#btn-shift-board-cam"), "BOARD PHOTO [ CAMERA ]");
    await page.click("#btn-shift-board-cam");
    await page.click(".cam-shutter-btn");
    await expect(page.locator("#tab-shift-board-photo")).toContainText("BOARD PHOTO (1)");

    await page.click("#tab-shift-board-photo");
    await expect(page.locator("#shift-board-body")).toBeHidden();
    await expect(page.locator("#tab-shift-board-live")).not.toHaveClass(/active/);
    await expect(page.locator("#tab-shift-board-photo")).not.toHaveClass(/active/);
    await expect(page.locator("#tab-shift-board-live")).toContainText("LIVE BOARD (4)");
    await expect(page.locator("#tab-shift-board-photo")).toContainText("BOARD PHOTO (1)");

    await page.click("#tab-shift-board-live");
    await expect(page.locator("#shift-board-pane-live")).toBeVisible();

    // RON prefix stripping, blank non-ETOPS (never "--"), and "--" unloaded telemetry
    await expect(page.locator('.live-board-row[data-tail="N8918Q"] .is-col-ron')).toHaveText("6C");
    await expect(page.locator('.live-board-row[data-tail="N8918Q"] .is-col-etops .live-board-et-dot')).toHaveCount(1);
    await expect(page.locator('.live-board-row[data-tail="N8710M"] .is-col-ron')).toHaveText("RON");
    await expect(page.locator('.live-board-row[data-tail="N8710M"] .is-col-etops')).toHaveText("");
    await expect(page.locator('.live-board-row[data-tail="N737SW"] .is-col-ron')).toHaveText("TURN");
    await expect(page.locator('.live-board-row[data-tail="N737SW"] .is-col-etops')).toHaveText("");
    await expect(page.locator('.live-board-row[data-tail="N8801Q"] .is-col-gate')).toHaveText("--");
    await expect(page.locator('.live-board-row[data-tail="N8801Q"] .is-col-ron')).toHaveText("C2");
    await expect(page.locator('.live-board-row[data-tail="N8801Q"] .is-col-eta')).toHaveText("--");

    // 3. 5-Viewport Matrix + ICONS/TEXT Rail + UI SCALE 120% + Guardrail #1 zero ▲/◆ overlap with ETA
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const railModes: readonly ("icons" | "text")[] =
        vp.width === 360 || vp.width === 834 ? ["icons", "text"] : ["text"];
      const uiScales: readonly string[] = vp.width === 834 ? ["1", "1.2"] : ["1"];

      for (const railMode of railModes) {
        await setRailMode(page, railMode);
        for (const scale of uiScales) {
          await page.evaluate((s) => {
            document.documentElement.style.setProperty("--ui-scale", s);
          }, scale);
          const ctxLabel = `${vp.name} rail=${railMode} scale=${scale}`;
          await expectZeroOverflow(page, ctxLabel);

          await expect(page.locator(".live-board-head-cell")).toHaveText(
            vp.compact
              ? ["A/C", "TYPE", "ET", "GT", "RON", "ETA"]
              : ["A/C", "TYPE", "ETOPS", "GATE", "RON", "ETA"]
          );

          const geo = await page.evaluate(() => {
            const railR = document.getElementById("left-rail")!.getBoundingClientRect().right;
            const main = document.getElementById("main-scroll")!;
            const mainR = main.getBoundingClientRect().left + main.clientWidth;
            const sb = document.getElementById("shift-board-card")!.getBoundingClientRect();
            const headCells = Array.from(
              document.querySelectorAll<HTMLElement>(".live-board-head-cell")
            ).map((el) => el.getBoundingClientRect());
            const rows = Array.from(document.querySelectorAll<HTMLElement>(".live-board-row"));
            const rowHeights = rows.map((r) => r.getBoundingClientRect().height);

            let maxDividerDrift = 0;
            for (const row of rows) {
              const cells = Array.from(row.querySelectorAll<HTMLElement>(".live-board-cell")).map(
                (el) => el.getBoundingClientRect()
              );
              for (let i = 0; i < headCells.length - 1; i++) {
                maxDividerDrift = Math.max(
                  maxDividerDrift,
                  Math.abs(headCells[i]!.right - cells[i]!.right)
                );
              }
            }

            const crewSingleLine = Array.from(
              document.querySelectorAll<HTMLElement>(".live-board-crew-box")
            ).every((el) => {
              const st = getComputedStyle(el);
              return (
                st.whiteSpace === "nowrap" &&
                st.textOverflow === "ellipsis" &&
                st.borderRightWidth === "0px"
              );
            });
            const secFullWidth = Array.from(
              document.querySelectorAll<HTMLElement>(".live-board-section-head")
            ).every((el) => Math.abs(el.getBoundingClientRect().width - sb.width) <= 2);

            const box = (el: HTMLElement) => {
              const b = el.getBoundingClientRect();
              return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
            };
            const alertChecks = ["N8918Q", "N8710M"].map((tail) => {
              const row = document.querySelector<HTMLElement>(`.live-board-row[data-tail="${tail}"]`)!;
              const etaEl = row.querySelector<HTMLElement>(".live-board-eta-text")!;
              const btnEl = row.querySelector<HTMLElement>(".live-board-status-btn")!;
              const glyphEl = row.querySelector<HTMLElement>(".live-board-status-glyph")!;
              return {
                tail,
                btnText: btnEl.textContent?.trim() ?? "",
                aria: btnEl.getAttribute("aria-label") ?? "",
                etaTruncated: etaEl.scrollWidth > etaEl.clientWidth + 1,
                etaRect: box(etaEl),
                btnRect: box(btnEl),
                glyphRect: box(glyphEl)
              };
            });

            return {
              bleedLeftDelta: Math.abs(sb.left - railR),
              bleedRightDelta: Math.abs(sb.right - mainR),
              maxDividerDrift,
              maxRowHeightDiff: Math.max(...rowHeights) - Math.min(...rowHeights),
              crewSingleLine,
              secFullWidth,
              livePanelMaxHeight: getComputedStyle(document.getElementById("live-board-panel")!).maxHeight,
              alertChecks
            };
          });

          expect(geo.bleedLeftDelta, `bleed left @ ${ctxLabel}`).toBeLessThanOrEqual(1.5);
          expect(geo.bleedRightDelta, `bleed right @ ${ctxLabel}`).toBeLessThanOrEqual(1.5);
          expect(geo.maxDividerDrift, `0px divider drift @ ${ctxLabel}`).toBeLessThanOrEqual(1.2);
          expect(geo.maxRowHeightDiff, `uniform row height @ ${ctxLabel}`).toBeLessThanOrEqual(1.5);
          expect(geo.crewSingleLine).toBe(true);
          expect(geo.secFullWidth).toBe(true);
          expect(geo.livePanelMaxHeight).toBe("none");

          for (const ac of geo.alertChecks) {
            expect(ac.btnText).toBe("");
            expect(ac.aria).toContain(`details for ${ac.tail}`);
            expect(ac.btnRect.width).toBeGreaterThanOrEqual(43.5);
            expect(ac.btnRect.height).toBeGreaterThanOrEqual(43.5);
            expect(ac.etaTruncated, `${ac.tail} ETA untruncated @ ${ctxLabel}`).toBe(false);
            expect(ac.glyphRect.top >= ac.etaRect.bottom - 0.5, `${ac.tail} glyph sits below ETA band @ ${ctxLabel}`).toBe(true);
            expect(rectsOverlap2D(ac.etaRect, ac.glyphRect), `${ac.tail} zero ETA vs glyph overlap @ ${ctxLabel}`).toBe(false);
          }
        }
      }
    }
    await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1"));
    await setRailMode(page, "text");

    // 4. 3-Theme --etops-dot >= 3.0:1 UI contrast & icon-only ▲ opens Class 2A STATUS DETAIL MODAL with stopPropagation()
    for (const theme of THEMES) {
      await setAppTheme(page, theme);
      const dotContrast = await page.evaluate(() => {
        const dot = document.querySelector<HTMLElement>('.live-board-row[data-tail="N8918Q"] .live-board-et-dot')!;
        const main = document.getElementById("main-scroll")!;
        const parse = (raw: string): [number, number, number] => {
          const m = raw.match(/[\d.]+/g) ?? ["0", "0", "0"];
          return [Number(m[0]), Number(m[1]), Number(m[2])];
        };
        const lum = ([r, g, b]: [number, number, number]): number => {
          const f = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const l1 = lum(parse(getComputedStyle(dot).backgroundColor));
        const l2 = lum(parse(getComputedStyle(main).backgroundColor));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      });
      expect(dotContrast, `--etops-dot >= 3.0:1 in ${theme}`).toBeGreaterThanOrEqual(3.0);
    }
    await setAppTheme(page, "dark");

    await page.locator('.live-board-row[data-tail="N8918Q"] .live-board-status-btn').click();
    await expect(
      page.locator('[data-modal-id="modal-live-board-status-detail"]')
    ).toContainText("IDG #1 OIL FILTER");
    await expect(page.locator("#page-home")).not.toHaveClass(/hidden/);
    await page.click("#btn-status-detail-close");

    // 5. Offline local 24h OFFLINE - HH:MM stamp + dynamic 5-column ETOPS CONTROL: HIDE switch
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.locator("#live-board-sync-badge")).toHaveText(/^OFFLINE - \d{2}:\d{2}$/);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await page.click("#rail-btn-profile");
    if (!(await page.locator("#btn-etops-control-hide").isVisible())) {
      await page.locator("#page-profile button", { hasText: /DISPLAY/ }).first().click();
    }
    await page.click("#btn-etops-control-hide");
    await page.click("#rail-btn-home");

    await page.setViewportSize({ width: 360, height: 800 });
    await expect(page.locator(".live-board-head-cell")).toHaveText(["A/C", "TYPE", "GT", "RON", "ETA"]);
    await expect(page.locator(".live-board-table")).toHaveAttribute("data-col-count", "5");
    await page.setViewportSize({ width: 834, height: 1194 });
    await expect(page.locator(".live-board-head-cell")).toHaveText(["A/C", "TYPE", "GATE", "RON", "ETA"]);
  });

  test("Q38.2: Full-bleed flat NOTEPAD w/ local 24h HH:MM stamps & right-edge vertical spine, fixed-track ROW | COL | NAME inside bounded LOTO C/B cards, UTC closeout preservation, and intact bounded safety/control cards across 5 viewports & 3 themes", async ({
    page
  }) => {
    await installMockCamera(page);
    await installTypedWorkerApiMocks(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-2026-RAMP");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();
    await page.click("#rail-btn-home");

    await expect(page.locator("#page-home .notepad-clear-btn")).toBeHidden();
    await page.fill("#page-home .notepad-input-row input", "STAGE NITROGEN SERVICE CART AT GATE C12");
    await page.click("#page-home .notepad-add-btn");
    await expect(page.locator("#page-home .note-row .item-passive-stamp")).toHaveText(/^\d{2}:\d{2}$/);

    await page.click("#tab-shift-board-live");
    await expect(page.locator("#btn-live-board-refresh")).toBeVisible();
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expectZeroOverflow(page, `HOME @ ${vp.name}`);

      const homeAudit = await page.evaluate(() => {
        const railR = document.getElementById("left-rail")!.getBoundingClientRect().right;
        const main = document.getElementById("main-scroll")!;
        const mainR = main.getBoundingClientRect().left + main.clientWidth;
        const np = document.querySelector<HTMLElement>("#page-home .notepad-card")!;
        const nr = document.querySelector<HTMLElement>("#page-home .note-row")!;
        const npSt = getComputedStyle(np);
        const nrSt = getComputedStyle(nr);
        const npBodySt = getComputedStyle(document.querySelector<HTMLElement>("#page-home .notepad-body")!);
        const rights = [
          document.getElementById("btn-brand-guide")!,
          document.getElementById("btn-live-board-refresh")!,
          document.getElementById("btn-home-add-ac")!,
          document.querySelector<HTMLElement>("#page-home .notepad-collapse-head .btn-notepad-cam")!,
          document.querySelector<HTMLElement>("#page-home .notepad-add-btn")!,
          document.querySelector<HTMLElement>("#page-home .notepad-clear-btn")!
        ].map((el) => el.getBoundingClientRect().right);
        const addCardSt = getComputedStyle(document.querySelector<HTMLElement>(".tail-launcher-card")!);

        return {
          npBleedL: Math.abs(np.getBoundingClientRect().left - railR),
          npBleedR: Math.abs(np.getBoundingClientRect().right - mainR),
          npTopBorder: npSt.borderTopWidth,
          npBottomBorder: npSt.borderBottomWidth,
          npLeftBorder: npSt.borderLeftWidth,
          npRadius: npSt.borderRadius,
          npBodyMaxHeight: npBodySt.maxHeight,
          nrTopBorder: nrSt.borderTopWidth,
          nrLeftBorder: nrSt.borderLeftWidth,
          nrRadius: nrSt.borderRadius,
          spineDelta: Math.max(...rights) - Math.min(...rights),
          addAircraftBounded:
            Number.parseFloat(addCardSt.borderLeftWidth) >= 1 &&
            Number.parseFloat(addCardSt.borderTopLeftRadius) > 0
        };
      });

      expect(homeAudit.npBleedL).toBeLessThanOrEqual(1.5);
      expect(homeAudit.npBleedR).toBeLessThanOrEqual(1.5);
      expect(homeAudit.npTopBorder).toBe("1px");
      expect(homeAudit.npBottomBorder).toBe("1px");
      expect(homeAudit.npLeftBorder).toBe("0px");
      expect(homeAudit.npRadius).toBe("0px");
      expect(homeAudit.npBodyMaxHeight).toBe("none");
      expect(homeAudit.nrTopBorder).toBe("1px");
      expect(homeAudit.nrLeftBorder).toBe("0px");
      expect(homeAudit.nrRadius).toBe("0px");
      expect(homeAudit.spineDelta, `HOME spine @ ${vp.name}`).toBeLessThanOrEqual(1.5);
      expect(homeAudit.addAircraftBounded).toBe(false);
    }

    await page.click("#tab-shift-board-photo");
    await expect(page.locator("#btn-shift-board-cam")).toBeVisible();
    const photoCamDelta = await page.evaluate(
      () =>
        Math.abs(
          document.getElementById("btn-brand-guide")!.getBoundingClientRect().right -
            document.getElementById("btn-shift-board-cam")!.getBoundingClientRect().right
        )
    );
    expect(photoCamDelta).toBeLessThanOrEqual(1.5);

    // AIRCRAFT OVERVIEW flat full-bleed NOTEPAD + bounded 2x2 tiles
    await page.fill("#home-tail-input", "N8918Q");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("N8918Q");

    await page.fill("#page-overview .notepad-input-row input", "TORQUE #1 IDG FILTER BOWL");
    await page.click("#page-overview .notepad-add-btn");
    await expect(page.locator("#page-overview .note-row .item-passive-stamp")).toHaveText(
      /^SMITH J • \d{2}:\d{2}$/
    );

    const ovAudit = await page.evaluate(() => {
      const npSt = getComputedStyle(document.querySelector<HTMLElement>("#page-overview .notepad-card")!);
      const tileSt = getComputedStyle(document.querySelector<HTMLElement>("#page-overview .ac-action-btn")!);
      const noteText = document.querySelector<HTMLElement>("#page-overview .note-text")!.getBoundingClientRect();
      const noteMeta = document.querySelector<HTMLElement>("#page-overview .note-meta")!.getBoundingClientRect();
      return {
        npTopBorder: npSt.borderTopWidth,
        npRadius: npSt.borderRadius,
        tileBounded:
          Number.parseFloat(tileSt.borderLeftWidth) >= 1 &&
          Number.parseFloat(tileSt.borderTopLeftRadius) > 0,
        metaBelowText: noteMeta.top >= noteText.bottom - 1
      };
    });
    expect(ovAudit.npTopBorder).toBe("1px");
    expect(ovAudit.npRadius).toBe("0px");
    expect(ovAudit.tileBounded).toBe(true);
    expect(ovAudit.metaBelowText).toBe(true);

    // COWLS / DOORS bounded cards + LOTO STATUS fixed-track ROW | COL | NAME across B 6 (OPEN) & A 16 (VERIFIED)
    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    const cowlBounded = await page.evaluate(() => {
      const st = getComputedStyle(document.querySelector<HTMLElement>("#page-cowls .cowl-card")!);
      return Number.parseFloat(st.borderLeftWidth) >= 1 && Number.parseFloat(st.borderTopLeftRadius) > 0;
    });
    expect(cowlBounded).toBe(true);
    await page.click("#page-cowls .btn-back-ov");

    await page.locator("#page-overview .ac-action-btn", { hasText: /LOTO/ }).click();
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P18-2 B6");
    await page.fill("#loto-desc-input", "WEATHER RADAR TRANSCEIVER");
    await page.click("#btn-loto-save");

    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P18-2 A16");
    await page.fill("#loto-desc-input", "STANDBY HYD PUMP CONT");
    await page.click("#btn-loto-save");

    await page.locator("#page-loto .loto-card.cb-row-btn", { hasText: "STANDBY HYD PUMP" }).click();
    await expect(page.locator("#page-loto .loto-card.cb-row-btn.done")).toHaveCount(1);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const scale of vp.width === 834 ? ["1", "1.2"] : ["1"]) {
        await page.evaluate((s) => document.documentElement.style.setProperty("--ui-scale", s), scale);
        await expectZeroOverflow(page, `LOTO @ ${vp.name} scale=${scale}`);

        const cbGeo = await page.evaluate(() => {
          const toggleSt = getComputedStyle(document.getElementById("btn-loto-form-toggle")!);
          const heads = Array.from(
            document.querySelectorAll<HTMLElement>("#page-loto .cb-head-cell:not(.cb-head-state)")
          ).map((el) => el.getBoundingClientRect());
          const cards = Array.from(document.querySelectorAll<HTMLElement>("#page-loto .loto-card.cb-row-btn"));
          const cardCells = cards.map((card) =>
            Array.from(card.querySelectorAll<HTMLElement>(".cb-cell")).map((c) => c.getBoundingClientRect())
          );
          const maxColDrift = [0, 1, 2].reduce(
            (acc, i) => Math.max(acc, Math.abs(heads[i]!.left - cardCells[0]![i]!.left), Math.abs(cardCells[0]![i]!.left - cardCells[1]![i]!.left)),
            0
          );
          const collisions = Array.from(document.querySelectorAll<HTMLElement>("#page-loto .cb-row-wrap")).some(
            (wrap) => {
              const del = wrap.querySelector<HTMLElement>(".loto-del-x")!.getBoundingClientRect();
              const card = wrap.querySelector<HTMLElement>(".loto-card")!.getBoundingClientRect();
              const nm = wrap.querySelector<HTMLElement>(".cb-cell-name")!.getBoundingClientRect();
              const badges = Array.from(wrap.querySelectorAll<HTMLElement>(".loto-state-badge"))
                .filter((b) => getComputedStyle(b).display !== "none" && b.getBoundingClientRect().width > 0)
                .map((b) => b.getBoundingClientRect());
              return (
                del.right > card.left + 0.5 ||
                badges.some(
                  (b) => nm.left < b.right - 0.5 && nm.right > b.left + 0.5 && nm.top < b.bottom - 0.5 && nm.bottom > b.top + 0.5
                )
              );
            }
          );
          const cardSt = getComputedStyle(cards[0]!);
          return {
            addToLotoBounded:
              Number.parseFloat(toggleSt.borderLeftWidth) >= 1 && Number.parseFloat(toggleSt.borderTopLeftRadius) > 0,
            cbCardBounded:
              Number.parseFloat(cardSt.borderLeftWidth) >= 1 && Number.parseFloat(cardSt.borderTopLeftRadius) > 0,
            maxColDrift,
            collisions
          };
        });

        expect(cbGeo.addToLotoBounded).toBe(true);
        expect(cbGeo.cbCardBounded).toBe(true);
        expect(cbGeo.maxColDrift, `ROW|COL|NAME lock @ ${vp.name} scale=${scale}`).toBeLessThanOrEqual(1.2);
        expect(cbGeo.collisions, `Zero [✕]/pill collision @ ${vp.name} scale=${scale}`).toBe(false);
      }
    }
    await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1"));

    await page.click("#page-loto .btn-back-ov");
    for (const theme of THEMES) {
      await setAppTheme(page, theme);
      expect(await computeBorderContrastRatio(page, "#page-overview .notepad-input-row input")).toBeGreaterThanOrEqual(3.0);
    }
    await setAppTheme(page, "dark");

    await page.locator("#page-overview .ac-action-btn", { hasText: /LOTO/ }).click();
    await page.locator("#page-loto .loto-card.cb-row-btn:not(.done)").click();
    await expect(page.locator("#page-loto .loto-card.cb-row-btn:not(.done)")).toHaveCount(0);
    await page.click("#page-loto .btn-back-ov");

    await page.click("#btn-ac-closeout");
    await page.locator(".modal-box button", { hasText: "CLOSE OUT" }).click();
    await expect(page.locator("#page-home")).not.toHaveClass(/hidden/);

    await page.click("#rail-btn-profile");
    await expect(page.locator("#page-profile .history-entry-tail")).toContainText("N8918Q");
    const profAudit = await page.evaluate(() => {
      const st = getComputedStyle(document.querySelector<HTMLElement>("#page-profile .card")!);
      const meta = document.querySelector("#page-profile .history-entry-meta")?.textContent ?? "";
      return {
        bounded: Number.parseFloat(st.borderLeftWidth) >= 1 && Number.parseFloat(st.borderTopLeftRadius) > 0,
        hasLocalCloseoutStamp: /\b\d{2}:\d{2}\b/.test(meta) && !/Z\b/.test(meta)
      };
    });
    expect(profAudit.bounded).toBe(true);
    expect(profAudit.hasLocalCloseoutStamp).toBe(true);
  });
});
