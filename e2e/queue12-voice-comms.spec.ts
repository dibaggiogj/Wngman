import { type Page } from "@playwright/test";
import { expect, holdElementWithMouse, test } from "./helpers/q24-api-mocks";
import {
  type TestWindowHooks,
  VIEWPORTS,
  expectSingleRowNoOverflow,
  expectTouch44,
  installMockSpeechAndHardware,
  mockCrewAndVoiceApis
} from "./helpers/q12-voice-mocks";

async function verifyCommsRoomAllParts(page: Page, roomLabel: string): Promise<void> {
  await expect(page.locator("#page-comms")).toBeVisible();
  await expect(page.locator("#comms-conn-pill")).toHaveText("LIVE");

  if (await page.locator("#tab-comms-chat").isVisible()) {
    await page.click("#tab-comms-chat");
  }
  await expect(page.locator("#page-comms .comms-messages .empty-note")).toHaveText(
    "NO MESSAGES IN THE LAST 10 HOURS"
  );

  const chatInput = page.locator("#page-comms .comms-input-row input");
  await expect(chatInput).toHaveAttribute("placeholder", "CHAT MESSAGE...");

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const isCompact = vp.width <= 700;

    if (isCompact) {
      await page.click("#tab-comms-voice");
    }
    await expectSingleRowNoOverflow(
      page,
      "#page-comms .comms-roster-head",
      `${roomLabel}@${vp.name}:roster-head`
    );
    await expect(page.locator("#page-comms .comms-roster-sub")).toBeHidden();
    await expect(page.locator("#page-comms .comms-roster-count")).toHaveText("CREW ROSTER (12)");

    if (isCompact) {
      await page.click("#tab-comms-chat");
    }
    await expect(page.locator("#page-comms .comms-chat-head")).toContainText(
      "SHIFT CHAT (CLEARS IN 10H)"
    );
    await expectSingleRowNoOverflow(
      page,
      "#page-comms .comms-chat-head",
      `${roomLabel}@${vp.name}:chat-head`
    );

    const sendBtn = page.locator("#page-comms .comms-send-btn");
    const micBtn = page.locator("#page-comms .btn-comms-mic");
    await expectTouch44(sendBtn);
    await expectTouch44(micBtn);
    const sendBox = (await sendBtn.boundingBox())!;
    const micBox = (await micBtn.boundingBox())!;
    expect(micBox.x + micBox.width).toBeLessThanOrEqual(sendBox.x + 1);

    await expectSingleRowNoOverflow(
      page,
      "#page-comms .comms-input-row",
      `${roomLabel}@${vp.name}:composer`
    );
  }

  // Q12.8 floating Stage 1 dictation HUD & >= 60px slide-to-cancel at 360x800 without shifting or hitting SEND
  await page.setViewportSize({ width: 360, height: 800 });
  await page.click("#tab-comms-chat");
  const micBtn = page.locator("#page-comms .btn-comms-mic");
  const hud = page.locator("#downlock-dictation-hud");
  await micBtn.scrollIntoViewIfNeeded();
  const micBox = (await micBtn.boundingBox())!;
  const startX = micBox.x + micBox.width / 2;
  const startY = micBox.y + micBox.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await expect(hud).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as TestWindowHooks).__lastSpeechRec?.pushText("ready on headset");
  });
  await expect(hud.locator(".dictation-hud-live-text")).toHaveText("READY ON HEADSET");

  await page.mouse.move(startX - 72, startY);
  await expect(hud).toHaveClass(/is-cancel-armed/);
  await expect(hud.locator(".dictation-hud-status")).toHaveText("RELEASE TO CANCEL");
  await page.waitForTimeout(380);
  await page.mouse.up();
  await expect(hud).toHaveCount(0);
  await expect(chatInput).toHaveValue("");
  await expect(page.locator("#page-comms .chat-msg")).toHaveCount(0);
  await page.waitForTimeout(80);

  // Part 6: Voice-gated POCKET LOCK (disabled before JOIN VOICE, standby PTT slab collapsed until joined)
  await page.click("#tab-comms-voice");
  const joinBtn = page.locator("#btn-comms-join-voice");
  const hotMicBtn = page.locator("#btn-comms-hot-mic");
  const lobbySpeakerBtn = page.locator("#btn-comms-speaker");
  const pocketBtn = page.locator("#btn-comms-pocket-lock");
  const pttBtn = page.locator("#btn-comms-ptt");

  await expect(joinBtn).toBeEnabled();
  await expect(hotMicBtn).toBeDisabled();
  await expect(lobbySpeakerBtn).toBeDisabled();
  await expect(pocketBtn).toBeDisabled();
  await expect(pttBtn).toBeHidden();

  await joinBtn.click();
  await expect(joinBtn).toHaveText("LEAVE VOICE");
  await expect(page.locator("#page-comms .comms-roster-sub")).toBeVisible();
  await expect(pocketBtn).toBeEnabled();
  await expect(lobbySpeakerBtn).toBeEnabled();
  await expect(lobbySpeakerBtn).toHaveText("SPEAKER: ON");

  // Part 7: Clean OLED POCKET LOCK Overlay + 700ms Hold-to-Mute SPEAKER
  await pocketBtn.click();
  const overlay = page.locator("#downlock-pocket-lock");
  await expect(overlay).toBeVisible();

  const connFlag = page.locator("#pl-conn-flag");
  await expect(connFlag).toBeVisible();
  expect((await connFlag.textContent())?.trim()).toBe("");
  await expect(connFlag).toHaveClass(/is-live/);
  await expect(connFlag).toHaveAttribute("aria-label", "CONNECTION: LIVE");

  const overlayText = (await overlay.textContent()) ?? "";
  expect(overlayText).not.toContain("PTT STANDBY");
  expect(overlayText).not.toContain("SCREEN AWAKE");
  expect(overlayText).not.toContain("SPEAKER ON");

  const talkerReadout = page.locator("#pl-talker-readout");
  await expect(talkerReadout).toHaveText("LISTENING — CHANNEL QUIET");

  await page.evaluate(() => {
    (window as unknown as TestWindowHooks).__activeMockRoomWs?.onmessage?.({
      data: JSON.stringify({
        type: "roster",
        roster: [
          {
            clientId: "peer_cli_1",
            deviceId: "peer_dev_1",
            name: "JONES M",
            voiceJoined: true,
            talking: true,
            sfuSessionId: "s1",
            audioTrackName: "t1"
          }
        ]
      })
    });
  });
  await expect(talkerReadout).toHaveText("JONES M");

  await page.evaluate(() => {
    (window as unknown as TestWindowHooks).__activeMockRoomWs?.onmessage?.({
      data: JSON.stringify({
        type: "roster",
        roster: [
          {
            clientId: "peer_cli_1",
            deviceId: "peer_dev_1",
            name: "JONES M",
            voiceJoined: true,
            talking: true,
            sfuSessionId: "s1",
            audioTrackName: "t1"
          },
          {
            clientId: "peer_cli_2",
            deviceId: "peer_dev_2",
            name: "CLARK R",
            voiceJoined: true,
            talking: true,
            sfuSessionId: "s2",
            audioTrackName: "t2"
          }
        ]
      })
    });
  });
  await expect(talkerReadout).toHaveText("JONES M +1");

  // Top-right >= 44x44 px SPEAKER button: < 700ms tap & > 12px drag do NOT mute; 700ms hold toggles & syncs
  const plSpeakerBtn = page.locator("#btn-pl-speaker-mute");
  await plSpeakerBtn.scrollIntoViewIfNeeded();
  await expectTouch44(plSpeakerBtn);
  const spkBox = (await plSpeakerBtn.boundingBox())!;
  const sx = spkBox.x + spkBox.width / 2;
  const sy = spkBox.y + spkBox.height / 2;

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.waitForTimeout(180);
  await page.mouse.up();
  await expect(plSpeakerBtn).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#pl-speaker-cue")).toHaveText("PRESS & HOLD TO MUTE");

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(sx - 24, sy);
  await page.waitForTimeout(760);
  await page.mouse.up();
  await expect(plSpeakerBtn).toHaveAttribute("aria-pressed", "false");

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.waitForTimeout(760);
  await page.mouse.up();
  await expect(plSpeakerBtn).toHaveAttribute("aria-pressed", "true");
  await expect(plSpeakerBtn).toHaveClass(/is-muted/);
  await expect(talkerReadout).toHaveText("SPEAKER MUTED");
  await expect(lobbySpeakerBtn).toHaveText("SPEAKER: OFF");

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.waitForTimeout(760);
  await page.mouse.up();
  await expect(plSpeakerBtn).toHaveAttribute("aria-pressed", "false");
  await expect(lobbySpeakerBtn).toHaveText("SPEAKER: ON");

  // Part 6 (Q25.1): Keep POCKET LOCK active across transient Wi-Fi -> 5G offline blip ("VOICE RECONNECTING..."), auto-rejoin on online, and unlock via >= 44x44 left thumb slide
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
  });
  await expect(overlay).toBeVisible();
  await expect(connFlag).toHaveClass(/is-connecting/);
  await expect(talkerReadout).toHaveText("VOICE RECONNECTING...");

  await page.evaluate(() => {
    window.dispatchEvent(new Event("online"));
  });
  await expect(connFlag).toHaveClass(/is-live/);

  const unlockThumb = overlay.locator(".pl-unlock-thumb");
  await expectTouch44(unlockThumb);
  const unlockBtn = overlay.locator(".pl-unlock-btn");
  await unlockBtn.scrollIntoViewIfNeeded();
  const uBox = (await unlockBtn.boundingBox())!;
  const uxStart = uBox.x + 24;
  const uy = uBox.y + uBox.height / 2;
  await page.mouse.move(uxStart, uy);
  await page.mouse.down();
  await page.mouse.move(uBox.x + uBox.width - 12, uy, { steps: 6 });
  await page.mouse.up();
  await expect(overlay).toBeHidden();

  await joinBtn.click();
  await expect(pocketBtn).toBeDisabled();
  await expect(joinBtn).toHaveText("JOIN VOICE");
  await expect(page.locator("#page-comms .comms-roster-sub")).toBeHidden();
  await page.waitForTimeout(60);
}

test.describe("DownLock HUD Build Queue #12 — Voice Engine Phase 1, Headerless NOTEPAD & CREW COMMS / POCKET LOCK", () => {
  test("Q12.1–Q12.3 & Q12.5: Headerless NOTEPAD parity, conditional CLEAR, full-width interim strip, reversible slide-to-cancel, and dash-less OEM VOICE -> LOTO across 360x800, 390x844, 844x390 & 834x1194", async ({
    page
  }) => {
    await installMockSpeechAndHardware(page);
    await mockCrewAndVoiceApis(page);
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();
    await page.click("#rail-btn-home");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.locator("#page-home .notepad-collapse-title")).toContainText("NOTEPAD");
      await expect(page.locator("#page-home .notepad-clear-btn")).toBeHidden();
      await expectTouch44(page.locator("#page-home .notepad-card .btn-notepad-cam"));
      await expectSingleRowNoOverflow(page, "#page-home .notepad-composer-row", `HOME@${vp.name}`);
    }

    await page.setViewportSize({ width: 360, height: 800 });
    const homeMic = page.locator("#page-home .btn-notepad-mic");
    const hud = page.locator("#downlock-dictation-hud");
    await homeMic.scrollIntoViewIfNeeded();
    const micBox = (await homeMic.boundingBox())!;
    const mx = micBox.x + micBox.width / 2;
    const my = micBox.y + micBox.height / 2;

    await page.mouse.move(mx, my);
    await page.mouse.down();
    await page.waitForTimeout(120);
    await page.mouse.up();
    await expect(page.locator("#downlock-toast")).toContainText("HOLD BUTTON DOWN WHILE SPEAKING");
    await expect(hud).toHaveCount(0);
    await expect(page.locator("#page-home .note-row")).toHaveCount(0);

    await page.mouse.move(mx, my);
    await page.mouse.down();
    await expect(hud).toBeVisible();

    await page.evaluate(() => {
      (window as unknown as TestWindowHooks).__lastSpeechRec?.pushText("inspect after cargo door");
    });
    await expect(hud.locator(".dictation-hud-live-text")).toHaveText("INSPECT AFT CARGO DOOR");

    await page.mouse.move(mx - 70, my);
    await expect(hud).toHaveClass(/is-cancel-armed/);
    await expect(hud.locator(".dictation-hud-status")).toHaveText("RELEASE TO CANCEL");

    await page.mouse.move(mx, my);
    await expect(hud).not.toHaveClass(/is-cancel-armed/);
    await expect(hud.locator(".dictation-hud-live-text")).toHaveText("INSPECT AFT CARGO DOOR");

    await page.waitForTimeout(420);
    await page.mouse.up();
    await expect(page.locator("#dictation-hud-textarea")).toHaveValue("INSPECT AFT CARGO DOOR");
    await page.click("#btn-dictation-hud-confirm");
    await expect(
      page.locator("#page-home .note-text", { hasText: "INSPECT AFT CARGO DOOR" })
    ).toBeVisible();

    const homeClear = page.locator("#page-home .notepad-clear-btn");
    await expectTouch44(homeClear);
    await holdElementWithMouse(page, homeClear, 760);
    await page.locator(".modal-box button", { hasText: "DELETE" }).click();
    await expect(homeClear).toBeHidden();

    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await expect(page.locator("#page-overview .ac-identity-tail")).toHaveText("N8712L");

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect(page.locator("#page-overview .notepad-collapse-title")).toContainText("NOTEPAD");
      await expect(page.locator("#page-overview .notepad-clear-btn")).toBeHidden();
      await expectSingleRowNoOverflow(
        page,
        "#page-overview .notepad-composer-row",
        `OVERVIEW@${vp.name}`
      );
    }

    await page.click("#page-overview .notepad-card .btn-notepad-cam");
    await page.click(".cam-shutter-btn");
    const ovClear = page.locator("#page-overview .notepad-clear-btn");
    await expectTouch44(ovClear);
    await page.click("#page-overview .photo-thumb-del");
    await page.locator(".modal-box button", { hasText: "DELETE" }).click();
    await expect(ovClear).toBeHidden();

    await page.locator("#page-overview .ac-action-btn", { hasText: "LOTO" }).click();
    const lotoVoiceBtn = page.locator("#btn-loto-voice");
    await lotoVoiceBtn.scrollIntoViewIfNeeded();
    const lvBox = (await lotoVoiceBtn.boundingBox())!;
    await page.mouse.move(lvBox.x + lvBox.width / 2, lvBox.y + lvBox.height / 2);
    await page.mouse.down();
    await page.evaluate(() => {
      (window as unknown as TestWindowHooks).__lastSpeechRec?.pushText(
        "P18 2 bravo 5 weather radar"
      );
    });
    await page.waitForTimeout(420);
    await page.mouse.up();
    await expect(page.locator("#dictation-hud-loto-panel")).toHaveValue("P18-2");
    await expect(page.locator("#dictation-hud-loto-grid")).toHaveValue("B5");
    await expect(page.locator("#dictation-hud-loto-desc")).toHaveValue("WEATHER RADAR");
    await page.click("#btn-dictation-hud-confirm");

    await expect(page.locator("#page-loto .cb-panel-title")).toHaveText("P18-2");
    await expect(page.locator("#page-loto .cb-cell-name")).toHaveText("WEATHER RADAR");
  });

  test("Q12.6: Identical single-row composer, single-row headers, simplified empty state, voice-gated POCKET LOCK, clean OLED overlay, and 700ms hold-to-mute SPEAKER in BOTH Station CREW LOBBIES and A/C LOBBIES", async ({
    page
  }) => {
    await installMockSpeechAndHardware(page);
    await mockCrewAndVoiceApis(page);
    await page.goto("/");

    await page.fill("#prof-last-name", "smith");
    await page.fill("#prof-first-initial", "j");
    await page.fill("#prof-station", "dal");
    await page.getByRole("button", { name: "737-800", exact: true }).click();

    await page.click("#rail-btn-lobbies");
    await page.fill("#inp-lobbies-backup-code", "DL-1200-TEST");
    await page.click("#btn-lobbies-unlock-code");
    await expect(page.locator("#btn-rail-sync")).toBeVisible();

    await page.fill("#inp-lobbies-find", "LINE MX");
    await page.locator("#page-lobbies button", { hasText: /\+ CREATE/ }).click();
    await verifyCommsRoomAllParts(page, "STATION_LOBBY");

    await page.click("#btn-comms-back-leave");
    await expect(page.locator("#page-lobbies")).toBeVisible();

    await page.click("#rail-btn-home");
    await page.fill("#home-tail-input", "N8712L");
    await page.click("#btn-home-add-ac");
    await page.locator("#page-overview .ac-action-btn.btn-comms-ac").click();
    await verifyCommsRoomAllParts(page, "AC_LOBBY");
  });
});
