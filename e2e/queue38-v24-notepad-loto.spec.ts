import { type Page } from "@playwright/test";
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

async function setAppTheme(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.body.setAttribute("data-theme", t);
  }, theme);
  await page.waitForTimeout(100);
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
    await page.fill(
      "#page-home .notepad-input-row input",
      "STAGE NITROGEN SERVICE CART AT GATE C12"
    );
    await page.click("#page-home .notepad-add-btn");
    await expect(page.locator("#page-home .note-row .item-passive-stamp")).toHaveText(
      /^\d{2}:\d{2}$/
    );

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
        const npBodySt = getComputedStyle(
          document.querySelector<HTMLElement>("#page-home .notepad-body")!
        );
        const rights = [
          document.getElementById("btn-brand-guide")!,
          document.getElementById("btn-live-board-refresh")!,
          document.getElementById("btn-home-add-ac")!,
          document.querySelector<HTMLElement>(
            "#page-home .notepad-collapse-head .btn-notepad-cam"
          )!,
          document.querySelector<HTMLElement>("#page-home .notepad-add-btn")!,
          document.querySelector<HTMLElement>("#page-home .notepad-clear-btn")!
        ].map((el) => el.getBoundingClientRect().right);
        const addCardSt = getComputedStyle(
          document.querySelector<HTMLElement>(".tail-launcher-card")!
        );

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
    const photoCamDelta = await page.evaluate(() =>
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
      const npSt = getComputedStyle(
        document.querySelector<HTMLElement>("#page-overview .notepad-card")!
      );
      const tileSt = getComputedStyle(
        document.querySelector<HTMLElement>("#page-overview .ac-action-btn")!
      );
      const noteText = document
        .querySelector<HTMLElement>("#page-overview .note-text")!
        .getBoundingClientRect();
      const noteMeta = document
        .querySelector<HTMLElement>("#page-overview .note-meta")!
        .getBoundingClientRect();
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
      return (
        Number.parseFloat(st.borderLeftWidth) >= 1 && Number.parseFloat(st.borderTopLeftRadius) > 0
      );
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
        await page.evaluate(
          (s) => document.documentElement.style.setProperty("--ui-scale", s),
          scale
        );
        await expectZeroOverflow(page, `LOTO @ ${vp.name} scale=${scale}`);

        const cbGeo = await page.evaluate(() => {
          const toggleSt = getComputedStyle(document.getElementById("btn-loto-form-toggle")!);
          const heads = Array.from(
            document.querySelectorAll<HTMLElement>("#page-loto .cb-head-cell:not(.cb-head-state)")
          ).map((el) => el.getBoundingClientRect());
          const cards = Array.from(
            document.querySelectorAll<HTMLElement>("#page-loto .loto-card.cb-row-btn")
          );
          const cardCells = cards.map((card) =>
            Array.from(card.querySelectorAll<HTMLElement>(".cb-cell")).map((c) =>
              c.getBoundingClientRect()
            )
          );
          const maxColDrift = [0, 1, 2].reduce(
            (acc, i) =>
              Math.max(
                acc,
                Math.abs(heads[i]!.left - cardCells[0]![i]!.left),
                Math.abs(cardCells[0]![i]!.left - cardCells[1]![i]!.left)
              ),
            0
          );
          const collisions = Array.from(
            document.querySelectorAll<HTMLElement>("#page-loto .cb-row-wrap")
          ).some((wrap) => {
            const del = wrap.querySelector<HTMLElement>(".loto-del-x")!.getBoundingClientRect();
            const card = wrap.querySelector<HTMLElement>(".loto-card")!.getBoundingClientRect();
            const nm = wrap.querySelector<HTMLElement>(".cb-cell-name")!.getBoundingClientRect();
            const badges = Array.from(wrap.querySelectorAll<HTMLElement>(".loto-state-badge"))
              .filter(
                (b) => getComputedStyle(b).display !== "none" && b.getBoundingClientRect().width > 0
              )
              .map((b) => b.getBoundingClientRect());
            return (
              del.right > card.left + 0.5 ||
              badges.some(
                (b) =>
                  nm.left < b.right - 0.5 &&
                  nm.right > b.left + 0.5 &&
                  nm.top < b.bottom - 0.5 &&
                  nm.bottom > b.top + 0.5
              )
            );
          });
          const cardSt = getComputedStyle(cards[0]!);
          return {
            addToLotoBounded:
              Number.parseFloat(toggleSt.borderLeftWidth) >= 1 &&
              Number.parseFloat(toggleSt.borderTopLeftRadius) > 0,
            cbCardBounded:
              Number.parseFloat(cardSt.borderLeftWidth) >= 1 &&
              Number.parseFloat(cardSt.borderTopLeftRadius) > 0,
            maxColDrift,
            collisions
          };
        });

        expect(cbGeo.addToLotoBounded).toBe(true);
        expect(cbGeo.cbCardBounded).toBe(true);
        expect(
          cbGeo.maxColDrift,
          `ROW|COL|NAME lock @ ${vp.name} scale=${scale}`
        ).toBeLessThanOrEqual(1.2);
        expect(cbGeo.collisions, `Zero [✕]/pill collision @ ${vp.name} scale=${scale}`).toBe(false);
      }
    }
    await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1"));

    await page.click("#page-loto .btn-back-ov");
    for (const theme of THEMES) {
      await setAppTheme(page, theme);
      expect(
        await computeBorderContrastRatio(page, "#page-overview .notepad-input-row input")
      ).toBeGreaterThanOrEqual(3.0);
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
        bounded:
          Number.parseFloat(st.borderLeftWidth) >= 1 &&
          Number.parseFloat(st.borderTopLeftRadius) > 0,
        hasLocalCloseoutStamp: /\b\d{2}:\d{2}\b/.test(meta) && !/Z\b/.test(meta)
      };
    });
    expect(profAudit.bounded).toBe(true);
    expect(profAudit.hasLocalCloseoutStamp).toBe(true);
  });
});
