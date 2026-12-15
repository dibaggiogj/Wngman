import type { Locator, Page } from "@playwright/test";
import { computeContrastRatio, expect, holdElementWithMouse, installTypedWorkerApiMocks, test, waitForServiceWorkerController } from "./helpers/q24-api-mocks";
import { encodeQrMatrix } from "../src/features/qr-sync/qr-encoder";

const VIEWPORTS = [
  { name: "mobile-360x800", width: 360, height: 800, compact: true },
  { name: "landscape-844x390", width: 844, height: 390, compact: false },
  { name: "ipad-834x1194", width: 834, height: 1194, compact: false }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, `${label} visible`).toBeVisible();
  const box = await loc.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.width, `${label} width >= 44px`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44px`).toBeGreaterThanOrEqual(43.5);
}

async function expectZeroOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label} zero horizontal overflow`).toBe(false);
}

async function buildQrPngBuffer(page: Page, text: string): Promise<Buffer> {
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

async function installMechanicMocks(page: Page): Promise<void> {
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
                roster: [{ memberId: "mbr_q37", name: "SMITH J.", voiceJoined: false, talking: false }],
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
  const jsonOk = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/faa-shard/**", (r) => r.fulfill(jsonOk({})));
  await page.route("**/api/lobbies/create", (r) => r.fulfill(jsonOk({ ok: true })));
  await page.route("**/api/weather**", (r) =>
    r.fulfill(
      jsonOk({
        station: "KDAL", station3: "DAL", lat: 32.8471, lon: -96.8518, tempC: 22, humidityPct: 45,
        windDirDeg: 180, windSpeedKt: 10, windGustKt: null, altimeterInHg: 29.92,
        rawMetar: "KDAL 141953Z 18010KT 10SM CLR 22/10 A2992", alerts: [],
        hourly: [{ timeIso: "2026-12-14T20:00:00Z", tempC: 22, windSpeedKt: 10, windDirDeg: 180, popPct: 0, shortForecast: "CLEAR" }],
        fetchedAt: Date.now()
      })
    )
  );
  const tilePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  await page.route("**/api/tiles/**", (r) => r.fulfill({ status: 200, contentType: "image/png", body: tilePng }));
  await page.route("**/api/voice/**", (r) => {
    const url = r.request().url();
    if (url.includes("/api/voice/turn")) return r.fulfill(jsonOk({ iceServers: [] }));
    if (url.includes("/api/voice/sfu/session")) return r.fulfill(jsonOk({ sessionId: "sfu_q37", sessionProof: "a".repeat(64) }));
    if (url.includes("/api/voice/sfu/tracks/new")) {
      return r.fulfill(jsonOk({ sessionId: "sfu_q37", tracks: [{ mid: "0", trackName: "mic_q37" }], sessionDescription: { type: "answer", sdp: "v=0\r\n" } }));
    }
    return r.fulfill(jsonOk({ ok: true }));
  });
}

test.describe("Build Queue #37 — Studio DARK/LIGHT Polish, STEALTH OLED Swap & Mechanic Polish", () => {
  test("Q37.1: DownLock Studio DARK/LIGHT polish, window-switch theme lock, single-source metadata, relaxed https:// Flyer URLs, and 0 network/storage trace", async ({
    page
  }) => {
    await page.setViewportSize({ width: 1280, height: 840 });
    const studioPostLoadRequests: string[] = [];
    let trackRequests = false;
    page.on("request", (req) => {
      const u = req.url();
      if (trackRequests && !u.startsWith("blob:") && !u.startsWith("data:")) {
        studioPostLoadRequests.push(u);
      }
    });

    await page.goto("/#studio");
    await expect(page.locator("#studio-landing-screen")).toBeVisible();
    await page.waitForTimeout(150);
    trackRequests = true;

    const landingGeo = await page.evaluate(() => {
      const st = getComputedStyle(document.getElementById("studio-landing-screen")!);
      return { borderTop: st.borderTopWidth, borderLeft: st.borderLeftWidth, bg: st.backgroundColor };
    });
    expect(landingGeo).toEqual({ borderTop: "0px", borderLeft: "0px", bg: "rgba(0, 0, 0, 0)" });
    await expect(page.locator("#btn-studio-theme-stealth")).toBeVisible();
    await expect(page.locator("#studio-root").getByRole("button", { name: "RED" })).toHaveCount(0);

    await page.click("#btn-studio-theme-light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "dark");
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.click("#btn-studio-start-new");
    await expect(page.locator("#studio-company-meta-section")).toBeVisible();
    await expect(page.locator("#studio-pack-name-readout")).toHaveText("UNTITLED PACK");
    await expect(page.locator("#inp-studio-pack-name")).toHaveCount(0);
    await expect(page.locator("#btn-studio-publish-cta")).toHaveCount(0);
    await expect(page.locator("#btn-studio-clear-company-fleets")).toBeHidden();

    await page.fill("#inp-studio-profile-pack-name", "hangar ops master");
    await expect(page.locator("#studio-pack-name-readout")).toHaveText("HANGAR OPS MASTER");

    await page
      .locator("#studio-company-fleets-section")
      .getByRole("button", { name: "737-800", exact: true })
      .click();
    await expect(page.locator("#btn-studio-clear-company-fleets")).toBeVisible();
    const studioLightChipContrast = await computeContrastRatio(
      page,
      "#studio-company-fleets-section .studio-choice-chip.active"
    );
    expect(studioLightChipContrast).toBeGreaterThanOrEqual(7);

    await page.click("#btn-studio-profile-etops-enabled");
    await expect(page.locator("#btn-studio-profile-etops-enabled")).toHaveClass(/studio-choice-chip/);
    await page.click("#btn-studio-tab-fleet");
    await expect(page.locator("#btn-studio-add-roster-aircraft")).not.toContainText("+");
    await page.fill("#inp-studio-roster-tail", "N8712M");
    await page.click("#btn-studio-add-roster-aircraft");
    await expect(page.locator("#btn-studio-clear-roster")).toHaveClass(/btn-secondary/);
    await page.click("#btn-studio-fleet-subtab-etops");
    await expect(
      page.locator(".studio-utility-footer-row #btn-studio-reset-etops-preset")
    ).toBeVisible();

    await page.click("#btn-studio-tab-documents");
    for (const sel of ["#btn-studio-add-doc-file", "#btn-studio-new-card", "#btn-studio-new-folder"]) {
      await expect(page.locator(sel)).not.toContainText("+");
    }
    const docsSidebarPos = await page
      .locator("#studio-tab-panel .studio-master-pane")
      .evaluate((el) => getComputedStyle(el).position);
    expect(docsSidebarPos).toBe("sticky");

    await page.click("#btn-studio-new-card");
    await expect(page.locator("#inp-studio-card-body")).toHaveValue("");
    await expect(page.locator("#studio-docs-list")).toContainText("CARD • GENERAL");
    await expect(page.locator("#studio-docs-list")).not.toContainText("GENERAL • GENERAL");
    await expect(page.locator("#btn-studio-doc-delete")).toHaveClass(/btn-secondary/);
    const autoLinkGeo = await page
      .locator("#studio-card-autolink-preview")
      .evaluate((el) => {
        const st = getComputedStyle(el);
        return { left: st.borderLeftWidth, right: st.borderRightWidth, bottom: st.borderBottomWidth, bg: st.backgroundColor };
      });
    expect(autoLinkGeo).toEqual({
      left: "0px",
      right: "0px",
      bottom: "0px",
      bg: "rgba(0, 0, 0, 0)"
    });
    await page.fill("#inp-studio-card-body", "VERIFY HYD RESERVOIR QTY");

    await page.click("#btn-studio-tab-tasks");
    await expect(page.locator("#btn-studio-new-task")).not.toContainText("+");
    await page.click("#btn-studio-new-task");
    await expect(page.locator("#btn-studio-task-delete")).toHaveClass(/btn-secondary/);
    const doorOptionTexts = await page
      .locator("#sel-studio-task-door-picker option")
      .allTextContents();
    expect(doorOptionTexts.some((t) => t.includes("BUILT-IN"))).toBe(false);
    expect(doorOptionTexts).toContain("#1 ENG FAN COWLS");

    await page.click("#btn-studio-tab-phone-links");
    await expect(page.locator("#studio-tab-panel")).toContainText("0 CONTACTS • 0 HTTPS LINKS");
    await page.click("#btn-studio-dir-subtab-phone");
    await expect(page.locator("#btn-studio-add-phone")).not.toContainText("+");

    await page.click("#btn-studio-tab-package");
    await expect(page.locator("#studio-package-pack-name-readout")).toHaveText("HANGAR OPS MASTER");
    const draftDl = page.waitForEvent("download");
    await page.click("#btn-studio-download-zip");
    await draftDl;
    await page.click("#btn-studio-proceed-to-audit");
    const itemCount = await page.locator("#studio-review-queue-list .studio-review-queue-row").count();
    for (let i = 0; i < itemCount; i += 1) {
      await page.locator("#studio-review-queue-list .studio-review-queue-row").nth(i).click();
      await page.click("#btn-studio-review-inspector-mark");
    }
    await page.click("#btn-studio-complete-audit");
    await page.click("#btn-studio-audit-result-pass");
    await page.fill("#inp-studio-audit-by", "SMITH J.");
    const appDl = page.waitForEvent("download");
    await page.click("#btn-studio-audit-submit");
    await appDl;
    await page.click("#btn-studio-audit-go-publish");

    await expect(page.locator("#studio-publish-pack-name-readout")).toHaveText("HANGAR OPS MASTER");
    const step2Ph = await page.locator("#inp-studio-flyer-crew-qr").getAttribute("placeholder");
    expect(step2Ph ?? "").toContain("DLCREW1:");
    expect(step2Ph ?? "").not.toContain("DLSPACE1");

    await expect(page.locator("#btn-studio-print-flyer")).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("#studio-flyer-preview")).toContainText(
      "ENTER A VALID HTTPS URL ABOVE TO GENERATE QR"
    );

    await page.fill("#inp-studio-flyer-pack-url", "https://contoso.sharepoint.com/sites/mx/Shared%20Documents/MasterPack?download=1");
    await expect(page.locator("#studio-flyer-pack-url-error")).toHaveText("");
    await expect(page.locator("#studio-flyer-pack-url-hint")).toBeVisible();
    await expect(page.locator("#studio-flyer-pack-url-hint")).toContainText("Link opens in browser");
    await expect(page.locator("#studio-flyer-preview canvas")).toHaveCount(1);
    await expect(page.locator("#btn-studio-print-flyer")).not.toHaveAttribute("aria-disabled", "true");

    await page.fill("#inp-studio-flyer-pack-url", "https://intranet.airline-ops.example/packs/hangar-ops.zip");
    await expect(page.locator("#studio-flyer-pack-url-hint")).toBeHidden();

    await page.fill("#inp-studio-flyer-pack-url", "http://intranet.airline-ops.example/packs/hangar-ops.zip");
    await expect(page.locator("#studio-flyer-pack-url-error")).not.toHaveText("");
    await expect(page.locator("#btn-studio-print-flyer")).toHaveAttribute("aria-disabled", "true");

    const zeroTrace = await page.evaluate(async () => {
      const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
      return {
        ls: Object.keys(localStorage),
        ss: Object.keys(sessionStorage),
        idb: dbs.map((d) => d.name).filter(Boolean)
      };
    });
    expect(zeroTrace).toEqual({ ls: [], ss: [], idb: [] });
    expect(studioPostLoadRequests).toEqual([]);
  });

  test("Q37.2: STEALTH OLED swap + legacy RED migration, CSS stencil DownLock wordmark, bottom-pinned CHAT composer, standardized CALC keypad & mechanic token hygiene across 360x800, 844x390 & 834x1194", async ({
    page
  }) => {
    await installMechanicMocks(page);
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.goto("/");
    await waitForServiceWorkerController(page);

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
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => { db.close(); reject(tx.error); };
        };
      });
    });
    await page.reload();

    await expect(page.locator("html")).toHaveAttribute("data-theme", "stealth");
    const stealthBoot = await page.evaluate(async () => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--modal-scrim)";
      document.body.appendChild(probe);
      const scrim = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const idbTheme = await new Promise<string>((resolve) => {
        const req = indexedDB.open("downlock_db_v1");
        req.onsuccess = () => {
          const db = req.result;
          const g = db.transaction("profile_prefs", "readonly").objectStore("profile_prefs").get("singleton");
          g.onsuccess = () => { db.close(); resolve(String(g.result?.theme ?? "")); };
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
    expect(stealthBoot).toEqual({
      lsTheme: "stealth",
      idbTheme: "stealth",
      metaColor: "#000000",
      bg: "rgb(0, 0, 0)",
      scrim: "rgba(0, 0, 0, 0.86)"
    });
    await expect(page.locator("#btn-theme-stealth")).toHaveText("STEALTH");
    await expect(page.locator("#btn-theme-red")).toHaveCount(0);

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    const checkMyFleetsUnderline = async (label: string): Promise<void> => {
      const colors = await page.evaluate(() => {
        const btn = document.querySelector<HTMLElement>(".fleet-cat-btn.active")!;
        const probe = document.createElement("span");
        probe.style.color = "var(--accent)";
        document.body.appendChild(probe);
        const accent = getComputedStyle(probe).color;
        probe.remove();
        return { borderBottom: getComputedStyle(btn).borderBottomColor, accent };
      });
      expect(colors.borderBottom, label).toBe(colors.accent);
    };
    await checkMyFleetsUnderline("MY FLEETS unlocked underline");
    await holdElementWithMouse(
      page,
      page
        .locator(".profile-collapsible-card")
        .filter({ hasText: "MY FLEETS" })
        .locator(".profile-card-lock-btn")
    );
    await checkMyFleetsUnderline("MY FLEETS padlocked underline");

    for (const theme of THEMES) {
      await page.click("#rail-btn-profile");
      await page.click(`#btn-theme-${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.locator("#app-brand-wordmark")).toBeVisible();
      await expect(page.locator("#app-brand-wordmark")).toHaveText("DOWNLOCK");

      await page.click("#rail-btn-home");
      await page.setViewportSize({ width: 360, height: 800 });
      const wordmarkInfo = await page.evaluate(() => {
        const wm = document.getElementById("app-brand-wordmark")!;
        const cs = getComputedStyle(wm);
        const before = getComputedStyle(wm, "::before");
        const probe = document.createElement("span");
        probe.style.color = "var(--text-primary)";
        document.body.appendChild(probe);
        const expectedInk = getComputedStyle(probe).color;
        probe.remove();
        const wmRect = wm.getBoundingClientRect();
        const qRect = document.getElementById("btn-brand-guide")!.getBoundingClientRect();
        return {
          hasWordmarkFont: cs.fontFamily.includes("DownLockWordmark"),
          noSvgMask: !before.maskImage || before.maskImage === "none",
          inkColor: cs.color,
          expectedInk,
          alignedRow: Math.abs((wmRect.top + wmRect.bottom) / 2 - (qRect.top + qRect.bottom) / 2) <= 3
        };
      });
      expect(wordmarkInfo.hasWordmarkFont, `Chakra Petch DownLockWordmark @ ${theme}`).toBe(true);
      expect(wordmarkInfo.noSvgMask, `no retired SVG mask @ ${theme}`).toBe(true);
      expect(wordmarkInfo.inkColor, `monochrome var(--text-primary) @ ${theme}`).toBe(
        wordmarkInfo.expectedInk
      );
      expect(wordmarkInfo.alignedRow, `360px alignment @ ${theme}`).toBe(true);
      await expect(page.locator("#page-home .ac-plane-divider-img")).toBeVisible();
      await expectZeroOverflow(page, `HOME 360x800 @ ${theme}`);
    }

    await page.click("#rail-btn-profile");
    await page.click("#btn-theme-light");
    await page.click("#rail-btn-home");
    const lightPhInfo = await page.evaluate(() => {
      const inp = document.querySelector<HTMLInputElement>("#page-home .notepad-composer-row input")!;
      return {
        phColor: getComputedStyle(inp, "::placeholder").color,
        valColor: getComputedStyle(inp).color
      };
    });
    expect(lightPhInfo.phColor).not.toBe(lightPhInfo.valColor);

    await page.click("#rail-btn-profile");
    await page.click("#btn-theme-stealth");
    await page.click("#rail-btn-weather");
    const stealthRadar = await page.evaluate(() => ({
      baseFilter: getComputedStyle(document.querySelector(".base-map-tiles")!).filter,
      nexradFilter: getComputedStyle(document.querySelector(".nexrad-map-tiles")!).filter
    }));
    expect(stealthRadar.baseFilter).toContain("invert");
    expect(stealthRadar.nexradFilter).toBe("none");

    await page.click("#rail-btn-home");
    await page.click("#page-home .notepad-collapse-head .btn-notepad-cam");
    await page.waitForFunction(
      () => (document.querySelector(".cam-video") as HTMLVideoElement | null)?.videoWidth
    );
    await page.click(".cam-shutter-btn");
    await page.locator("#page-home .photo-thumb-btn").first().click();
    const photoFilter = await page
      .locator(".photo-viewer-img")
      .evaluate((el) => getComputedStyle(el).filter);
    expect(photoFilter).toBe("none");
    await page.click(".modal-close-x");

    const qrPng = await buildQrPngBuffer(
      page,
      "https://contoso.sharepoint.com/sites/mx/Shared%20Documents/MasterPack?download=1"
    );
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-scan-qr");
    const fcPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "SCAN FROM PHOTO", exact: true }).click();
    await (await fcPromise).setFiles({ name: "pack-url.png", mimeType: "image/png", buffer: qrPng });
    await expect(page.locator(".modal-title").last()).toHaveText("EXTERNAL LIBRARY .ZIP");
    await expect(page.locator(".qr-zip-confirm-details")).toContainText("contoso.sharepoint.com");
    await page.locator(".modal-box button", { hasText: "CANCEL" }).last().click();

    await page.click("#btn-lib-tab-toolbox");
    for (const theme of THEMES) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute("data-theme", t);
        document.body.setAttribute("data-theme", t);
      }, theme);

      await page.click('.toolbox-tool-card[data-tool-id="units"]');
      const torqueChipSel = '[data-unit-category="torque"].tool-chip-btn.active';
      await expect(page.locator(torqueChipSel)).toBeVisible();
      expect(await computeContrastRatio(page, torqueChipSel), `TORQUE >= 7:1 @ ${theme}`).toBeGreaterThanOrEqual(7);
      await page.click(".modal-close-x");

      await page.click('.toolbox-tool-card[data-tool-id="calc"]');
      await expect(page.locator('[data-calc-key="C"]')).toBeVisible();
      const keypadRoles = await page.evaluate(() => {
        const readKey = (k: string) => {
          const st = getComputedStyle(document.querySelector(`[data-calc-key="${k}"]`)!);
          return `${st.backgroundColor}|${st.color}`;
        };
        const digitSet = new Set(
          ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "."].map(readKey)
        );
        const opSet = new Set(["C", "BKSP", "%", "\u00f7", "\u00d7", "\u2212", "+", "SIGN"].map(readKey));
        return {
          digits: digitSet.size,
          ops: opSet.size,
          digitSample: [...digitSet][0],
          opSample: [...opSet][0],
          eqStyle: readKey("=")
        };
      });
      expect(keypadRoles.digits, `digits uniform @ ${theme}`).toBe(1);
      expect(keypadRoles.ops, `operators uniform @ ${theme}`).toBe(1);
      expect(keypadRoles.digitSample).not.toBe(keypadRoles.opSample);
      expect(keypadRoles.eqStyle).not.toBe(keypadRoles.opSample);
      await page.click(".modal-close-x");
    }

    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8918Q");
    await page.click("#btn-home-add-ac");
    await expect(page.locator(".app-brand-bar")).toBeHidden();
    await expect(page.locator("#page-overview .ac-plane-divider-img")).toBeVisible();

    await page.locator("#page-overview .ac-action-btn", { hasText: "COWLS / DOORS" }).click();
    await page.locator("#page-cowls .cowl-card").first().click();
    const resetBtn = page.locator("#page-cowls .cowl-reset-btn").first();
    await expectTouch44(resetBtn, ".cowl-reset-btn");
    const resetBgs = new Set<string>();
    for (const theme of THEMES) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute("data-theme", t);
        document.body.setAttribute("data-theme", t);
      }, theme);
      const bg = await resetBtn.evaluate((el: HTMLElement) => {
        el.style.transition = "none";
        return getComputedStyle(el).backgroundColor;
      });
      expect(bg).not.toBe("rgba(15, 23, 42, 0.86)");
      resetBgs.add(bg);
    }
    expect(resetBgs.size).toBe(3);
    await page.click("#page-cowls .btn-back-ov");

    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await page.click("#btn-loto-form-toggle");
    await page.fill("#loto-location-input", "P18-2 B5");
    await page.fill("#loto-desc-input", "GEN 1 FIELD");
    await page.click("#btn-loto-save");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const colDelta = await page.evaluate(() => {
        const heads = Array.from(document.querySelectorAll(".cb-table-head-grid > .cb-head-cell"));
        const cells = Array.from(document.querySelectorAll(".cb-row-main-grid > .cb-cell"));
        return heads.map((h, i) =>
          Math.abs(h.getBoundingClientRect().left - cells[i]!.getBoundingClientRect().left)
        );
      });
      expect(colDelta.length).toBeGreaterThanOrEqual(3);
      for (const d of colDelta) {
        expect(d, `LOTO header-to-cell delta @ ${vp.name}`).toBeLessThanOrEqual(1);
      }
      await expectZeroOverflow(page, `LOTO @ ${vp.name}`);
    }

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-4829-KILO");
    await page.click("#btn-lobbies-unlock-code");
    await page.fill("#inp-lobbies-find", "LINE MX");
    await page.locator("#page-lobbies button", { hasText: /\+ CREATE/ }).click();
    await expect(page.locator("#page-comms")).toBeVisible();

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      if (vp.compact) await page.click("#tab-comms-chat");
      const zeroMsgGeo = await page.evaluate(
        () =>
          window.innerHeight -
          document.querySelector("#page-comms .comms-composer")!.getBoundingClientRect().bottom
      );
      expect(zeroMsgGeo, `0-msg bottom pin @ ${vp.name}`).toBeGreaterThanOrEqual(0);
      expect(zeroMsgGeo, `0-msg bottom pin tight @ ${vp.name}`).toBeLessThanOrEqual(28);
    }

    const chatInp = page.locator("#page-comms .comms-input-row input");
    for (let i = 1; i <= 4; i++) {
      await chatInp.fill(`RAMP CHECK ${i}`);
      await page.click("#page-comms .comms-send-btn");
    }
    await page.setViewportSize({ width: 844, height: 390 });
    await page.click("#btn-comms-quick-pings-toggle");
    await expect(page.locator("#comms-quick-pings-drawer")).toBeVisible();
    const shortLandscapeChat = await page.evaluate(() => {
      const feed = document.querySelector("#page-comms .comms-messages")!.getBoundingClientRect();
      const comp = document.querySelector("#page-comms .comms-composer")!.getBoundingClientRect();
      return { feedHeight: feed.height, bottomGap: window.innerHeight - comp.bottom };
    });
    expect(shortLandscapeChat.feedHeight).toBeGreaterThanOrEqual(80);
    expect(shortLandscapeChat.bottomGap).toBeGreaterThanOrEqual(0);
    expect(shortLandscapeChat.bottomGap).toBeLessThanOrEqual(24);
    await expectZeroOverflow(page, "CREW COMMS @ 844x390 with QUICK-PINGS");

    await page.setViewportSize({ width: 834, height: 1194 });
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "stealth");
      document.body.setAttribute("data-theme", "stealth");
    });
    await page.click("#btn-comms-join-voice");
    await expect(page.locator("#btn-comms-pocket-lock")).toBeEnabled();
    await page.click("#btn-comms-pocket-lock");
    await expect(page.locator("#downlock-pocket-lock")).toBeVisible();

    const pttBox = (await page.locator(".pl-ptt-zone").boundingBox())!;
    await page.mouse.move(pttBox.x + pttBox.width / 2, pttBox.y + pttBox.height / 2);
    await page.mouse.down();
    await expect(page.locator(".pl-ptt-zone")).toHaveClass(/talking/);
    await expect(page.locator("#pl-talker-readout")).toHaveText("TRANSMITTING");
    const stealthPlTransmit = await page.evaluate(() => {
      const ov = document.getElementById("downlock-pocket-lock")!;
      const zone = document.querySelector<HTMLElement>(".pl-ptt-zone.talking")!;
      const zSt = getComputedStyle(zone);
      return {
        overlayBg: getComputedStyle(ov).backgroundColor,
        zoneBg: zSt.backgroundColor,
        zoneBorderStyle: zSt.borderTopStyle,
        textAlign: zSt.textAlign
      };
    });
    await page.mouse.up();
    expect(stealthPlTransmit).toEqual({
      overlayBg: "rgb(0, 0, 0)",
      zoneBg: "rgb(0, 0, 0)",
      zoneBorderStyle: "solid",
      textAlign: "center"
    });
  });
});
