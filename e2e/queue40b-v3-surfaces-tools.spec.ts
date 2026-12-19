import { type Locator, type Page } from "@playwright/test";
import { expect, holdElementWithMouse, test } from "./helpers/q24-api-mocks";
import { installMockSpeechAndHardware } from "./helpers/q12-voice-mocks";

const TIERS = [
  { name: "tier1-384x744", width: 384, height: 744 },
  { name: "tier2-598x603", width: 598, height: 603 },
  { name: "tier3-747x384", width: 747, height: 384 },
  { name: "tier4-1191x607", width: 1191, height: 607 }
] as const;

const THEMES = ["dark", "light", "stealth"] as const;

async function setTheme(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.body.setAttribute("data-theme", t);
  }, theme);
}

async function expectTouch44(loc: Locator, label: string): Promise<void> {
  await expect(loc, label).toBeVisible();
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(box!.width, `${label} width >= 44`).toBeGreaterThanOrEqual(43.5);
  expect(box!.height, `${label} height >= 44`).toBeGreaterThanOrEqual(43.5);
}

async function expectNoOverflow(page: Page, label: string): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  expect(overflow, `${label}: unexpected horizontal overflow`).toBe(false);
}

async function expectArchetypeBHeader(page: Page, sel: string, label: string): Promise<void> {
  const cols = await page.locator(sel).evaluate((el) => {
    const kids = Array.from(el.children).filter((c) => {
      const st = getComputedStyle(c as HTMLElement);
      return st.display !== "none" && st.visibility !== "hidden";
    });
    const rects = kids.map((k) => k.getBoundingClientRect());
    const top0 = rects[0] ? (rects[0].top + rects[0].bottom) / 2 : 0;
    const maxDy = rects.reduce((m, r) => Math.max(m, Math.abs((r.top + r.bottom) / 2 - top0)), 0);
    return { count: kids.length, maxDy };
  });
  expect(cols.count, `${label}: Archetype B header slots`).toBeGreaterThanOrEqual(2);
  expect(cols.maxDy, `${label}: single-row Archetype B`).toBeLessThanOrEqual(12);
}

async function expectNonLoginAutofill(loc: Locator, label: string): Promise<void> {
  for (const [attr, val] of [
    ["autocomplete", "off"],
    ["data-lpignore", "true"],
    ["data-1p-ignore", "true"],
    ["data-bwignore", "true"],
    ["data-form-type", "other"]
  ] as const) {
    await expect(loc, `${label} ${attr}`).toHaveAttribute(attr, val);
  }
}

async function mockQ40bApis(page: Page, state: { sfuClose410Count: number }): Promise<void> {
  const png1x1 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64"
  );
  await page.route("**/api/**", async (route) => {
    const url = route.request().url();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

    if (url.includes("/api/faa-shard/")) return json({});
    if (url.includes("/api/tiles/")) {
      return route.fulfill({ status: 200, contentType: "image/png", body: png1x1 });
    }
    if (url.includes("/api/crew/unlock")) {
      return json({
        ok: true,
        crewToken: "dl_q40b_sess.sig",
        inviteToken: "dl_q40b_inv.sig",
        groupId: "GRP_Q40B",
        version: 1,
        isGrace: false,
        graceExpiresAt: null
      });
    }
    if (url.includes("/api/flight")) {
      return json({
        tail: "N8718Q",
        flight: "WN1420",
        arrivalStation: "DAL",
        gate: "14",
        eta: "21:45",
        status: "PARKED / MANUAL",
        fleet: "737-MAX8"
      });
    }
    if (url.includes("/api/aircraft/board")) {
      const now = Date.now();
      return json({
        stationIcao: "KDAL",
        serverNow: now,
        aircraft: [
          {
            tail: "N8718Q",
            turnId: "turn_8718",
            stationIcao: "KDAL",
            fleet: "737-MAX8",
            etops: true,
            area: "LINE",
            status: "OTS",
            statusReason: "Waiting on #2 starter valve",
            statusUpdatedBy: "SMITH J",
            statusUpdatedAt: now - 120_000,
            flight: "WN1420",
            gate: "14",
            ron: "RON B3",
            eta: "21:45",
            crewNames: ["SMITH J"],
            crewCount: 1,
            lastActionAt: now - 60_000
          },
          {
            tail: "N737SW",
            turnId: "turn_737",
            stationIcao: "KDAL",
            fleet: "737-800",
            etops: false,
            area: "LINE",
            status: "GREEN",
            statusReason: "",
            statusUpdatedBy: "CLARK R",
            statusUpdatedAt: now - 90_000,
            flight: "WN411",
            gate: "8",
            ron: "TURN",
            eta: "22:10",
            crewNames: ["CLARK R"],
            crewCount: 1,
            lastActionAt: now - 90_000
          }
        ]
      });
    }
    if (url.includes("/api/weather")) {
      const baseMs = Date.now();
      const hourly = Array.from({ length: 12 }, (_, idx) => ({
        timeIso: new Date(baseMs + idx * 3_600_000).toISOString(),
        tempC: 22 + idx,
        windSpeedKt: 17.4,
        windDirDeg: 220,
        popPct: idx === 3 ? 40 : 0,
        shortForecast: idx === 3 ? "SHRA" : "CLR"
      }));
      return json({
        station: "KDAL",
        station3: "DAL",
        lat: 32.8471,
        lon: -96.8518,
        tempC: 22,
        humidityPct: 48,
        windDirDeg: 220,
        windSpeedKt: 14,
        windGustKt: null,
        altimeterInHg: 29.98,
        rawMetar: "KDAL 161853Z 22014KT 10SM CLR 22/11 A2998",
        alerts: [],
        hourly,
        fetchedAt: baseMs
      });
    }
    if (url.includes("/api/room/status")) {
      return json({
        statuses: {
          "lobby:KDAL:LINE HANGAR BAY 14": { crewCount: 1, voiceCount: 0, lastMsgTs: 0 }
        },
        stationLobbies: [
          {
            roomId: "lobby:KDAL:LINE HANGAR BAY 14",
            lobbyName: "LINE HANGAR BAY 14",
            crewCount: 1,
            voiceCount: 0,
            lastMsgTs: 0
          }
        ]
      });
    }
    if (url.includes("/api/room/ws-ticket")) {
      return json({ ok: true, ticket: "GRP_Q40B.0123456789abcdef0123456789abcdef" });
    }
    if (url.includes("/api/voice/turn")) {
      return json({
        iceServers: [
          { urls: ["turns:turn.cloudflare.com:443?transport=tcp"], username: "u", credential: "c" }
        ]
      });
    }
    if (url.includes("/api/voice/sfu/session")) {
      return json({ sessionId: "sfu_q40b", sessionProof: "b".repeat(64) });
    }
    if (url.includes("/api/voice/sfu/tracks/new")) {
      return json({
        sessionId: "sfu_q40b",
        tracks: [{ mid: "0", trackName: "mic_local" }],
        sessionDescription: { type: "answer", sdp: "v=0\r\na=rtpmap:111 opus/48000/2\r\n" }
      });
    }
    if (url.includes("/api/voice/sfu/tracks/close")) {
      state.sfuClose410Count += 1;
      return json({ error: "TRACK_ALREADY_CLOSED" }, 410);
    }
    return json({ ok: true });
  });
}

test.describe("Queue #40B — Global UI Standards v3.0 Part 2 (Surfaces, Unified Rows, 13-Tool Modals & Unified CONFIG)", () => {
  test("Q40B.1 + Q40B.2: verifies Archetype A/B/D headers, 5-col inline [ET] LIVE BOARD, unclipped PARKED / MANUAL, LOTO OPEN red vs calm VERIFIED, 2-row <960px ADD TO LOTO, ✓ NORMAL, CREW COMMS + clamped POCKET LOCK + SFU 410 hygiene, unified 1-tap + [ ••• ] rows, 12-col Wide WEATHER + clamped NEXRAD, and PROFILE / FEEDBACK / autofill hygiene across 4 tiers & 3 themes", async ({
    page
  }) => {
    const apiState = { sfuClose410Count: 0 };
    await installMockSpeechAndHardware(page);
    await mockQ40bApis(page, apiState);

    await page.setViewportSize({ width: 384, height: 744 });
    await page.goto("/");

    // 1. Pre-unlock PROFILE: quick-restore cards above MY FLEETS, neutral padlocks, autofill attrs
    await expectNonLoginAutofill(page.locator("#prof-last-name"), "PROFILE last name");
    await expectNonLoginAutofill(page.locator("#prof-station"), "PROFILE station");
    const restoreAboveFleets = await page.evaluate(() => {
      const pack = document.getElementById("profile-company-pack-card")!;
      const restore = document.getElementById("profile-quick-restore-card")!;
      const fleets = Array.from(
        document.querySelectorAll<HTMLElement>("#page-profile .profile-collapsible-card")
      ).find((c) => c.querySelector("h2")?.textContent?.includes("MY FLEETS"))!;
      return (
        pack.getBoundingClientRect().bottom <= fleets.getBoundingClientRect().top + 2 &&
        restore.getBoundingClientRect().bottom <= fleets.getBoundingClientRect().top + 2
      );
    });
    expect(restoreAboveFleets).toBe(true);

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.getByRole("button", { name: "737-MAX 8", exact: true }).click();
    await expect(page.locator("#page-profile .profile-card-lock-btn svg").first()).toBeVisible();

    await page.setViewportSize({ width: 747, height: 384 });
    await expect(page.locator("#btn-profile-split-guide")).toBeHidden();
    await expect(page.locator("#page-profile .ui-scale-box")).toBeHidden();

    await page.setViewportSize({ width: 1191, height: 607 });
    await expect(page.locator("#btn-profile-split-guide")).toBeVisible();
    await expect(page.locator("#page-profile .ui-scale-box")).toBeVisible();
    const toggles3Col = await page.locator("#page-profile .profile-toggles-grid").evaluate((el) => {
      const kids = Array.from(el.children).map((c) => c.getBoundingClientRect());
      return (
        kids.length === 3 &&
        Math.abs(kids[0]!.top - kids[1]!.top) <= 2 &&
        Math.abs(kids[1]!.top - kids[2]!.top) <= 2
      );
    });
    expect(toggles3Col).toBe(true);

    // 2. CREW LOBBIES, unclipped [ UNLOCK ], compact room header @ 384px, SPEAKER: OFF, POCKET LOCK & SFU 410
    await page.setViewportSize({ width: 384, height: 744 });
    await page.click("#rail-btn-lobbies");
    await expect(page.locator("#page-lobbies .lobbies-page-header h1")).toHaveText("CREW LOBBIES");
    const unlockBtn = page.locator("#btn-lobbies-unlock-code");
    await expectTouch44(unlockBtn, "CREW LOBBIES UNLOCK @ 384px");
    expect(await unlockBtn.evaluate((b) => b.scrollWidth > b.clientWidth + 1)).toBe(false);

    await page.fill("#inp-lobbies-backup-code", "DL-2026-RAMP");
    await unlockBtn.click();
    await page.locator(".lobby-card", { hasText: "LINE HANGAR BAY 14" }).click();
    await expect(page.locator("#page-comms")).toBeVisible();
    await expectArchetypeBHeader(page, "#page-comms .comms-top-bar", "CREW COMMS @ 384px");
    await expectNoOverflow(page, "CREW COMMS 14+ char lobby @ 384px");

    await expect(page.locator("#btn-comms-join-voice")).toBeEnabled();
    await page.click("#btn-comms-join-voice");
    await expect(page.locator("#btn-comms-speaker")).toBeEnabled();
    await page.click("#btn-comms-speaker");
    await expect(page.locator("#btn-comms-speaker")).toHaveText("SPEAKER: OFF");
    await expect(page.locator("#btn-comms-speaker")).toHaveClass(/speaker-off/);

    await page.click("#btn-comms-hot-mic");
    await expect(page.locator("#btn-comms-ptt")).toContainText("HOT MIC");
    await expect(page.locator("#btn-comms-ptt")).toContainText("HANDS-FREE");

    await page.setViewportSize({ width: 1191, height: 607 });
    await page.click("#btn-comms-pocket-lock");
    await expect(page.locator("#downlock-pocket-lock")).toBeVisible();
    const plTrack = page.locator("#downlock-pocket-lock .pl-unlock-btn");
    const plBox = (await plTrack.boundingBox())!;
    expect(plBox.width).toBeLessThanOrEqual(481);
    await expect(page.locator("#downlock-pocket-lock")).not.toContainText("⚑");
    await page.mouse.move(plBox.x + 20, plBox.y + plBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(plBox.x + plBox.width - 8, plBox.y + plBox.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator("#downlock-pocket-lock")).toBeHidden();

    await page.fill("#page-comms .comms-input-row input", "Starter valve ready at Gate 14");
    await page.click("#page-comms .comms-send-btn");
    await expect(page.locator("#page-comms .comms-messages")).toContainText(
      "Starter valve ready at Gate 14"
    );

    await page.click("#btn-comms-quick-pings-toggle");
    await page.click("#btn-comms-quick-pings-edit");
    const qpModal = page.locator('[data-modal-id="modal_edit_quick_pings"]');
    await expectTouch44(
      qpModal.locator(".modal-head #btn-qp-reset-defaults"),
      "EDIT QUICK-PINGS Archetype C RESET"
    );
    await qpModal.locator(".modal-close-x").click();

    await page.click("#btn-comms-join-voice");
    await expect.poll(() => apiState.sfuClose410Count).toBeGreaterThanOrEqual(1);

    // 3. HOME 5-col inline [ET] LIVE BOARD across all 4 tiers & mixed-case NOTEPAD
    await page.click("#rail-btn-home");
    await page.click("#tab-shift-board-live");
    await expect(page.locator('.live-board-row[data-tail="N8718Q"]')).toBeVisible();

    for (const [idx, vp] of TIERS.entries()) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setTheme(page, THEMES[idx % THEMES.length]!);
      const lbMetrics = await page.evaluate(() => {
        const cols = getComputedStyle(document.querySelector(".live-board-col-head")!)
          .gridTemplateColumns.trim()
          .split(/\s+/).length;
        const etBadge = document.querySelector(
          '.live-board-row[data-tail="N8718Q"] .live-board-tail-et'
        );
        const nonEtBadge = document.querySelector(
          '.live-board-row[data-tail="N737SW"] .live-board-tail-et'
        );
        const fleetCell = document.querySelector<HTMLElement>(
          '.live-board-row[data-tail="N8718Q"] .is-col-type'
        )!;
        const tailCell = document.querySelector<HTMLElement>(
          '.live-board-row[data-tail="N8718Q"] .is-col-tail'
        )!;
        const rAlert = document
          .querySelector('.live-board-row[data-tail="N8718Q"]')!
          .getBoundingClientRect().height;
        const rNom = document
          .querySelector('.live-board-row[data-tail="N737SW"]')!
          .getBoundingClientRect().height;
        return {
          cols,
          hasEt: Boolean(etBadge && etBadge.textContent === "ET"),
          hasNonEt: Boolean(nonEtBadge),
          fleetTrunc: fleetCell.scrollWidth > fleetCell.clientWidth + 1,
          tailTrunc: tailCell.scrollWidth > tailCell.clientWidth + 1,
          rowDelta: Math.abs(rAlert - rNom)
        };
      });
      expect(lbMetrics.cols, `${vp.name} 5-col LIVE BOARD`).toBe(5);
      expect(lbMetrics.hasEt).toBe(true);
      expect(lbMetrics.hasNonEt).toBe(false);
      expect(lbMetrics.fleetTrunc, `${vp.name} 737-MAX8 untruncated`).toBe(false);
      expect(lbMetrics.tailTrunc, `${vp.name} N8718Q [ET] untruncated`).toBe(false);
      expect(lbMetrics.rowDelta, `${vp.name} 0px alert row delta`).toBeLessThanOrEqual(1);
      await expectNoOverflow(page, `HOME @ ${vp.name}`);
    }

    await page.fill("#page-home .notepad-input-row input", "Check IDG oil sight glass");
    await page.click("#page-home .notepad-add-btn");
    await expect(page.locator("#page-home .checklist")).toContainText("Check IDG oil sight glass");

    // 4. AIRCRAFT OVERVIEW, unclipped PARKED / MANUAL @ 384px, ✓ NORMAL, LOTO OPEN red vs calm VERIFIED, <960px 2-row ADD TO LOTO & LOTO CONFIG Archetype C RESET
    await page.setViewportSize({ width: 384, height: 744 });
    await page.fill("#home-tail-input", "N8718Q");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-field-status input")).toHaveValue(
      "PARKED / MANUAL"
    );
    const statusUnclipped = await page
      .locator("#page-overview .ac-field-status input")
      .evaluate((el) => {
        const inp = el as HTMLInputElement;
        return inp.scrollWidth <= inp.clientWidth + 2;
      });
    expect(statusUnclipped).toBe(true);

    await holdElementWithMouse(page, page.locator("#btn-ac-board-status"), 760);
    const statusModal = page.locator('[data-modal-id="modal-aircraft-status"]');
    await expect(statusModal).toContainText("NORMAL");
    await expect(statusModal).not.toContainText("GREEN / NORMAL");
    await statusModal.locator('[data-status-choice="HELP"]').click();
    await expect(statusModal.locator("#inp-ac-status-reason")).toHaveAttribute(
      "placeholder",
      "E.G., WAITING ON PART"
    );
    await page.fill("#inp-ac-status-reason", "Waiting on hyd cart");
    await page.click("#btn-ac-status-save");
    await holdElementWithMouse(page, page.locator("#btn-ac-board-status"), 760);
    await expect(statusModal.locator("#inp-ac-status-reason")).toHaveValue("Waiting on hyd cart");
    await statusModal.locator('[data-status-choice="GREEN"]').click();
    await page.click("#btn-ac-status-save");

    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    await expectArchetypeBHeader(page, "#page-loto .subpage-top-bar", "LOTO STATUS @ 384px");
    await page.click("#btn-loto-form-toggle");
    await page.setViewportSize({ width: 747, height: 384 });
    const loto2Row = await page.evaluate(() => {
      const groups = Array.from(
        document.querySelectorAll<HTMLElement>("#loto-entry-drawer .loto-form-grid > .field-group")
      );
      const [typeBox, locBox, descBox] = groups.map((g) => g.getBoundingClientRect());
      return Boolean(
        typeBox &&
        locBox &&
        descBox &&
        Math.abs(typeBox.top - locBox.top) <= 4 &&
        descBox.top >= typeBox.bottom - 2
      );
    });
    expect(loto2Row, "747x384 2-row ADD TO LOTO").toBe(true);

    await page.locator("#loto-entry-drawer select").selectOption({ index: 1 });
    await page.fill("#loto-location-input", "NLG DOWNLOCK");
    await page.fill("#loto-desc-input", "RED STREAMER INSTALLED");
    await page.click("#btn-loto-save");

    for (const theme of THEMES) {
      await setTheme(page, theme);
      const openBorder = await page
        .locator("#page-loto .loto-card:not(.done)")
        .evaluate((el) => getComputedStyle(el).borderColor);
      await page.click("#page-loto .loto-card:not(.done)");
      const verBorder = await page
        .locator("#page-loto .loto-card.done")
        .evaluate((el) => getComputedStyle(el).borderColor);
      expect(openBorder, `${theme}: OPEN red border differs from calm VERIFIED`).not.toBe(
        verBorder
      );
      await page.click("#page-loto .loto-card.done");
    }

    await page.click("#page-loto .subpage-cfg-btn");
    const lotoCfgBox = page.locator(".modal-box", { hasText: "LOTO & COWLS CONFIG" });
    await expectTouch44(
      lotoCfgBox.locator(".modal-head #btn-loto-cfg-reset-all"),
      "LOTO CONFIG Archetype C RESET"
    );
    await expect(
      lotoCfgBox.locator(".modal-body button", { hasText: "RESET TO DEFAULTS" })
    ).toHaveCount(0);
    await lotoCfgBox.locator(".modal-close-x").click();

    // 5. Unified 1-tap + [ ••• ] rows across DOCUMENTS, TASKS & LINKS
    await page.setViewportSize({ width: 1191, height: 607 });
    await setTheme(page, "dark");
    await page.click("#rail-btn-library");
    await expect(page.locator("#page-library .lib-folder-section-head")).toHaveCount(0);

    await page.click("#btn-lib-add-doc");
    await page.locator(".modal-box .mode-tab-btn", { hasText: "QUICK REF CARD" }).click();
    await expectNonLoginAutofill(page.locator("#inp-doc-title"), "ADD DOC title");
    await page.fill("#inp-doc-title", "B737 HYD SERVICE");
    await page.fill(".modal-box textarea.lib-prose-textarea", "Reservoir pressure check 45 PSI");
    await page.locator(".modal-box button", { hasText: "SAVE ON DEVICE" }).click();

    await expect(
      page.locator("#page-library .doc-item-row", { hasText: "B737 HYD SERVICE" })
    ).toBeVisible();
    await expect(
      page.locator("#page-library .doc-item-row button", { hasText: /^OPEN$/ })
    ).toHaveCount(0);
    await expectTouch44(
      page.locator("#page-library .doc-row-more-btn").first(),
      "DOCUMENTS [ ••• ]"
    );

    await page.click("#btn-lib-tab-tasks");
    await page.click("#btn-lib-new-task");
    await page.fill('.modal-box input[placeholder*="IDG OIL FILTER"]', "HYD B ISOLATION");
    await page.fill("#inp-task-loto-loc", "P6-2 C4");
    await page.fill("#inp-task-loto-desc", "HYD B PUMP");
    await page.locator(".modal-box button", { hasText: "+ ADD LOTO STEP" }).click();
    await page.locator(".modal-box button", { hasText: "SAVE TASK" }).click();
    await expectTouch44(page.locator("#page-library .task-row-more-btn").first(), "TASKS [ ••• ]");
    await page.locator("#page-library .task-row-more-btn").first().click();
    await expect(page.locator(".modal-box .btn-primary").first()).toContainText("QR / SHARE");
    await page.keyboard.press("Escape");

    await page.click("#btn-lib-open-links");
    await expectArchetypeBHeader(page, "#page-library .lib-subview-bar", "LINKS Archetype B");
    await page.click("#btn-lib-subview-add");
    await expectNonLoginAutofill(page.locator("#inp-link-title"), "ADD LINK title");
    await page.fill("#inp-link-title", "FAA DRS PORTAL");
    await page.fill("#inp-link-url", "https://drs.faa.gov");
    await page.click("#btn-link-editor-save");
    await page.locator("#lib-links-list .lib-quick-more-btn").first().click();
    await expect(page.locator(".modal-box .btn-primary").first()).toContainText("OPEN LINK");
    await page.keyboard.press("Escape");
    await page.click("#btn-lib-subview-back");

    // 6. WEATHER — DAL: 12-col scroll-free Wide forecast ribbon + muted dry 0% + clamped LIVE NEXRAD
    await page.click("#rail-btn-weather");
    await expect(page.locator("#page-weather .wx-header h1")).toHaveText("WEATHER — DAL");
    await expect(page.locator("#page-weather .wx-hourly-strip > *")).toHaveCount(12);
    const wxWide = await page.evaluate(() => {
      const strip = document.querySelector<HTMLElement>("#page-weather .wx-hourly-strip")!;
      const radar = document.getElementById("radar-map")!.getBoundingClientRect();
      return {
        scrollFree12Col: strip.children.length === 12 && strip.scrollWidth <= strip.clientWidth + 2,
        hasDryClass: Boolean(strip.querySelector(".wx-hour-pop.is-dry, .wx-hour-precip.is-dry")),
        radarFitsViewport: radar.height >= 238 && radar.height <= 362
      };
    });
    expect(wxWide.scrollFree12Col).toBe(true);
    expect(wxWide.hasDryClass).toBe(true);
    expect(wxWide.radarFitsViewport).toBe(true);

    // 7. FEEDBACK & SUPPORT: single [ SEND REPORT ], SUGGESTION prompt swap, and 0 SFU_HTTP_410 errors
    await page.click("#rail-btn-profile");
    await page.locator("#page-profile button", { hasText: "FEEDBACK & SUPPORT" }).click();
    await expectArchetypeBHeader(page, "#page-feedback .fb-top-bar", "FEEDBACK Archetype B");
    await expect(page.locator("#btn-feedback-copy-diagnostics")).toHaveCount(0);
    await expect(page.locator("#btn-fb-flag-offline")).toBeVisible();

    await page.click("#btn-fb-type-suggestion");
    await expect(page.locator("#btn-fb-flag-offline")).toBeHidden();
    await expect(page.locator("#inp-feedback-description")).toHaveAttribute(
      "placeholder",
      /faster or easier on the ramp/i
    );

    await page.click("#btn-feedback-preview-toggle");
    await expect(page.locator("#fb-diagnostics-preview")).not.toContainText("SFU_HTTP_410");
  });

  test("Q40B.3: verifies 2-col >=720px tool modals + Archetype C headers across 12/13 tools, AVG / SPREAD, 1/16\" + MM RULER + decoupled ID-1 stage, unspaced 28V DC / 115V AC 2-decimal OHM'S LAW, progressive STOPWATCH, MAGNIFIER frozen INVERT + capability-gated torch copy, live TOOL BAG sync, and unified 13-row CONFIG across 4 tiers & 3 themes", async ({
    page
  }) => {
    await page.setViewportSize({ width: 1191, height: 607 });
    await page.goto("/");

    await page.evaluate(() => {
      const win = window as Window & { __mockHasTorch?: boolean };
      win.__mockHasTorch = false;
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia: async () => {
            const c = document.createElement("canvas");
            c.width = 320;
            c.height = 200;
            c.getContext("2d")!.fillRect(0, 0, 320, 200);
            const base = c.captureStream(10);
            const vTrack = base.getVideoTracks()[0]!;
            Object.defineProperty(vTrack, "getCapabilities", {
              configurable: true,
              value: () =>
                win.__mockHasTorch
                  ? { torch: true, zoom: { min: 1, max: 4 } }
                  : { zoom: { min: 1, max: 4 } }
            });
            Object.defineProperty(vTrack, "applyConstraints", {
              configurable: true,
              value: async () => {}
            });
            return base;
          }
        }
      });
    });

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "kdal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N737SW");
    await page.click("#btn-home-add-ac");

    // 1. Unified 13-Row TOOL BOX -> CONFIG, distinct LEAK RATE vs STOPWATCH icons, & #12 RULER before #13 MAGNIFIER
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");

    const defaultLabels = await page
      .locator(".toolbox-tool-card .toolbox-tool-name")
      .allTextContents();
    expect(defaultLabels.slice(-5)).toEqual([
      "AVG / SPREAD",
      "OHM'S LAW",
      "STOPWATCH",
      "RULER",
      "MAGNIFIER"
    ]);

    const iconsDistinct = await page.evaluate(() => {
      const leakSvg = document.querySelector(
        '.toolbox-tool-card[data-tool-id="leak-rate"] svg'
      )!.innerHTML;
      const swSvg = document.querySelector(
        '.toolbox-tool-card[data-tool-id="timer-stopwatch"] svg'
      )!.innerHTML;
      return leakSvg !== swSvg;
    });
    expect(iconsDistinct).toBe(true);

    await page.click("#btn-toolbox-config-toggle");
    await expectArchetypeBHeader(
      page,
      "#page-library .lib-subview-bar",
      "TOOL BOX CONFIG Archetype B"
    );
    await expect(page.locator("[data-cfg-tool-id]")).toHaveCount(13);
    await expect(page.locator(".toolbox-order-item")).toHaveCount(0);

    for (const toolId of ["electrical", "torque", "units", "mix-ratio", "leak-rate"]) {
      const btn = page.locator(`[data-cfg-tool-id="${toolId}"] button[data-placement="bar"]`);
      await btn.click();
      await expect(btn).toHaveAttribute("aria-pressed", "true");
    }
    await expect(page.locator("[data-cfg-tool-id]")).toHaveCount(13);
    const topFiveCfgIds = await page
      .locator("[data-cfg-tool-id]")
      .evaluateAll((els) => els.slice(0, 5).map((e) => (e as HTMLElement).dataset.cfgToolId));
    expect(topFiveCfgIds).toEqual(["electrical", "torque", "units", "mix-ratio", "leak-rate"]);

    await page.click("#btn-toolbox-config-toggle");
    const topFiveBrowseIds = await page
      .locator(".toolbox-tool-card")
      .evaluateAll((els) => els.slice(0, 5).map((e) => (e as HTMLElement).dataset.toolId));
    expect(topFiveBrowseIds).toEqual(["electrical", "torque", "units", "mix-ratio", "leak-rate"]);

    // 2. Live TOOL BAG resize/rotate sync + Archetype C [ ⚙ ] header
    await page.locator(".rail-ac-btn", { hasText: "N737SW" }).click();
    await page.click("#btn-ac-tool-bag");
    const bagModal = page.locator('[data-modal-id="modal_ac_tool_bag"]');
    await expectTouch44(
      bagModal.locator(".modal-head #btn-tool-bag-config"),
      "TOOL BAG Archetype C [ ⚙ ]"
    );
    await expect(bagModal.locator(".tool-bag-tile")).toHaveCount(0);

    await page.setViewportSize({ width: 384, height: 744 });
    await expect(bagModal.locator(".tool-bag-tile")).toHaveCount(2);
    await bagModal.locator(".modal-close-x").click();

    // 3. 2-col >=720px tool modals + Archetype C gap >= 12px + Per-Tool Polish
    await page.setViewportSize({ width: 747, height: 384 });
    await setTheme(page, "stealth");
    await page.click("#rail-btn-library");
    await page.click("#btn-lib-tab-toolbox");

    // OHM'S LAW: 2-col @ 747x384, Archetype C CLEAR gap >= 12px, unspaced 28V DC & 115V AC, numeric E.G. hints, 2-decimal max solved readout
    await page.click('.toolbox-tool-card[data-tool-id="electrical"]');
    const elecModal = page.locator('[data-modal-id="modal_tool_electrical"]');
    const elecGeom = await elecModal.evaluate((ov) => {
      const clearR = ov.querySelector("#btn-elec-clear")!.getBoundingClientRect();
      const closeR = ov.querySelector(".modal-close-x")!.getBoundingClientRect();
      const inCol = ov.querySelector(".tool-inputs-section")!.getBoundingClientRect();
      const outCol = ov.querySelector(".tool-results-col")!.getBoundingClientRect();
      return { headGap: closeR.left - clearR.right, twoCol: inCol.right <= outCol.left + 4 };
    });
    expect(elecGeom.headGap).toBeGreaterThanOrEqual(12);
    expect(elecGeom.twoCol).toBe(true);
    await expect(elecModal.getByRole("button", { name: "28V DC", exact: true })).toBeVisible();
    await expect(elecModal.getByRole("button", { name: "115V AC", exact: true })).toBeVisible();
    await expect(elecModal.locator("#inp-elec-v")).toHaveAttribute("placeholder", "E.G. 28");
    await expect(elecModal.locator("#inp-elec-r")).toHaveAttribute("placeholder", "E.G. 4.7K");
    await elecModal.getByRole("button", { name: "28V DC", exact: true }).click();
    await page.fill("#inp-elec-r", "3");
    await expect(elecModal.locator(".tool-output-primary")).toHaveText("I = 9.33 A • P = 261.33 W");
    await elecModal.locator(".modal-close-x").click();

    // AVG / SPREAD: 0 Δ column, 0px MIN/MAX staircase, 2-col >480px vs 1-col <=480px
    await page.setViewportSize({ width: 1191, height: 607 });
    await setTheme(page, "light");
    await page.click('.toolbox-tool-card[data-tool-id="spread-avg"]');
    const spreadModal = page.locator('[data-modal-id="modal_tool_spread-avg"]');
    await expect(spreadModal.locator(".modal-title")).toHaveText("AVG / SPREAD");
    await expect(spreadModal.locator(".spread-delta-tag")).toHaveCount(0);
    await page.click("#btn-spread-add");
    await page.fill("#inp-spread-r-1", "10.0");
    await page.fill("#inp-spread-r-2", "10.2");
    await page.fill("#inp-spread-r-3", "10.5");
    const spreadGeomWide = await spreadModal.evaluate((ov) => {
      const r1 = ov.querySelector("#inp-spread-r-1")!.getBoundingClientRect();
      const r2 = ov.querySelector("#inp-spread-r-2")!.getBoundingClientRect();
      const r3 = ov.querySelector("#inp-spread-r-3")!.getBoundingClientRect();
      return {
        twoColRows: Math.abs(r1.top - r2.top) <= 2 && r2.left > r1.right,
        zeroStaircaseX: Math.abs(r1.left - r3.left) <= 1 && Math.abs(r1.width - r2.width) <= 1
      };
    });
    expect(spreadGeomWide.twoColRows).toBe(true);
    expect(spreadGeomWide.zeroStaircaseX).toBe(true);

    await page.setViewportSize({ width: 384, height: 744 });
    const spread1Col = await spreadModal.evaluate((ov) => {
      const r1 = ov.querySelector("#inp-spread-r-1")!.getBoundingClientRect();
      const r2 = ov.querySelector("#inp-spread-r-2")!.getBoundingClientRect();
      return r2.top >= r1.bottom - 1 && Math.abs(r1.left - r2.left) <= 1;
    });
    expect(spread1Col).toBe(true);
    await spreadModal.locator(".modal-close-x").click();

    // STOPWATCH: 2-col @ 1191x607, 00.0 idle progressive format, [ RESET ] disabled while running
    await page.setViewportSize({ width: 1191, height: 607 });
    await setTheme(page, "dark");
    await page.click('.toolbox-tool-card[data-tool-id="timer-stopwatch"]');
    const swModal = page.locator('[data-modal-id="modal_tool_timer-stopwatch"]');
    await expect(swModal.locator("#sw-clock-readout")).toHaveText("00.0");
    const sw2Col = await swModal.evaluate((ov) => {
      const c = ov.querySelector("#sw-clock-card")!.getBoundingClientRect();
      const a = ov.querySelector(".tsw-actions-3")!.getBoundingClientRect();
      return c.right <= a.left + 4;
    });
    expect(sw2Col).toBe(true);
    await page.click("#btn-sw-start-pause");
    await expect(swModal.locator("#btn-sw-reset")).toBeDisabled();
    await page.click("#btn-sw-start-pause");
    await expect(swModal.locator("#btn-sw-reset")).toBeEnabled();
    await swModal.locator(".modal-close-x").click();

    // TAP & CLEAR, INTERPOLATOR & UNITS: single G-1 tab bar / symmetric swap row
    await page.click('.toolbox-tool-card[data-tool-id="tap-clear"]');
    const tapModal = page.locator('[data-modal-id="modal_tool_tap-clear"]');
    await expect(tapModal.locator(".q19-tabs-2")).toHaveCount(1);
    await tapModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="interpolator"]');
    const interpModal = page.locator('[data-modal-id="modal_tool_interpolator"]');
    await expect(interpModal.locator(".q19-tabs-2")).toHaveCount(0);
    await interpModal.locator(".modal-close-x").click();

    await page.click('.toolbox-tool-card[data-tool-id="units"]');
    const unitsModal = page.locator('[data-modal-id="modal_tool_units"]');
    const unitsSym = await unitsModal.evaluate((ov) => {
      const f = ov.querySelector("#sel-tool-units-from")!.getBoundingClientRect().width;
      const t = ov.querySelector("#sel-tool-units-to")!.getBoundingClientRect().width;
      return Math.abs(f - t) <= 2;
    });
    expect(unitsSym).toBe(true);
    await unitsModal.locator(".modal-close-x").click();

    // RULER: 1/16" + MM locked, Archetype C CALIBRATE, omitted UNCALIBRATED while calibrating, 0.0px stationary slider & footer on drag
    await page.click('.toolbox-tool-card[data-tool-id="ruler"]');
    const rulerModal = page.locator('[data-modal-id="modal_tool_ruler"]');
    await expect(rulerModal.locator("#btn-ruler-sub-32")).toHaveCount(0);
    await expectTouch44(
      rulerModal.locator(".modal-head #btn-ruler-calibrate"),
      "RULER Archetype C CALIBRATE"
    );
    await expect(rulerModal.locator("#ruler-ref-notice")).toBeVisible();
    await page.click("#btn-ruler-calibrate");
    await expect(rulerModal.locator("#ruler-ref-notice")).toBeHidden();

    const beforeDrag = await rulerModal.evaluate((ov) => ({
      nudgeTop: ov.querySelector(".ruler-nudge-row")!.getBoundingClientRect().top,
      saveTop: ov.querySelector("#btn-ruler-cal-save")!.getBoundingClientRect().top
    }));
    await rulerModal.locator("#inp-ruler-cal-slider").fill("6.8");
    await rulerModal.locator("#inp-ruler-cal-slider").dispatchEvent("input");
    const afterDrag = await rulerModal.evaluate((ov) => ({
      nudgeTop: ov.querySelector(".ruler-nudge-row")!.getBoundingClientRect().top,
      saveTop: ov.querySelector("#btn-ruler-cal-save")!.getBoundingClientRect().top
    }));
    expect(Math.abs(afterDrag.nudgeTop - beforeDrag.nudgeTop)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(afterDrag.saveTop - beforeDrag.saveTop)).toBeLessThanOrEqual(0.5);
    await rulerModal.locator(".modal-close-x").click();

    // MAGNIFIER: torch-less footer copy -> torch-enabled footer copy + frozen <canvas> FILTER: INVERT sync
    await page.click('.toolbox-tool-card[data-tool-id="magnifier"]');
    const magModal = page.locator('[data-modal-id="modal_tool_magnifier"]');
    await expect(magModal.locator("#mag-safety-footer")).toHaveText(
      "Zero photos saved • Freeze stops camera"
    );
    await magModal.locator(".modal-close-x").click();

    await page.evaluate(() => {
      (window as Window & { __mockHasTorch?: boolean }).__mockHasTorch = true;
    });
    await page.click('.toolbox-tool-card[data-tool-id="magnifier"]');
    await expect(magModal.locator("#mag-safety-footer")).toHaveText(
      "Zero photos saved • Freeze stops camera & torch"
    );
    await page.click("#btn-mag-freeze");
    await page.click("#btn-mag-invert");
    await page.click("#btn-mag-invert");
    const frozenFilter = await magModal
      .locator("#mag-freeze-canvas")
      .evaluate((el) => getComputedStyle(el).filter);
    expect(frozenFilter).toContain("invert(1)");
    await magModal.locator(".modal-close-x").click();
  });
});
