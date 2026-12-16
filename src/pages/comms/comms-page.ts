import { getActiveAircraft } from "@entities/aircraft/store";
import {
  getCrewGraceState,
  getHomeStation3,
  getProfile
} from "@entities/profile/store";
import {
  getActiveCommsRoom,
  getPocketLockContext,
  leaveActiveCommsRoom,
  onCommsUiUpdate,
  sendCommsChatMessage
} from "@features/crew-comms/comms-client";
import { enterPocketLock } from "@features/crew-comms/pocket-lock";
import {
  getVoiceSnapshot,
  joinVoiceChannel,
  leaveVoiceChannel,
  onVoiceStateChange,
  setPttTransmit,
  toggleHotMicMode,
  toggleSpeakerMute
} from "@features/crew-comms/sfu-voice";
import { bindHoldToDictate } from "@features/voice-dictation/hold-to-dictate";
import {
  renderCommsMessagesIfChanged,
  renderCommsRosterList,
  syncCommsTalkerAndVoiceControls
} from "@pages/comms/comms-roster-chat";
import { createCommsViewModeController } from "@pages/comms/comms-view-mode";
import { openCrewAccessSwitchModal } from "@pages/comms/crew-access-modal";
import { createQuickPingsDrawerController } from "@pages/comms/quick-pings-drawer";
import { LIMITS } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { getStationTimezone } from "@shared/lib/format";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import { bindDomListeners } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import {
  isCompactDisplayViewport,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

let activeCommsTeardown: (() => void) | null = null;

export function unmountCommsPage(): void {
  activeCommsTeardown?.();
  activeCommsTeardown = null;
}

export function mountCommsPage(container: HTMLElement): void {
  unmountCommsPage();
  container.innerHTML = "";
  let lastRenderedMsgKey = "";

  // 1. Headerless Top Control Row (← [TAIL / LOBBY] + Borderless LIVE Readout + PINGS)
  const topBar = createDomEl("div", "comms-top-bar");
  topBar.dataset.singleRow = "true";

  const backLeaveBtn = createDomBtn("btn-comms-leave-back");
  backLeaveBtn.id = "btn-comms-back-leave";

  const backArrow = createDomEl("span", "comms-back-arrow");
  backArrow.setAttribute("aria-hidden", "true");
  backArrow.appendChild(
    createUiIcon("arrowLeft", { className: "back-arrow-svg" })
  );

  const backStack = createDomEl("span", "comms-back-stack");
  const backPrimary = createDomEl("span", "comms-back-primary", "CREW COMMS");
  const backSub = createDomEl("span", "comms-back-sub", "LEAVE ROOM");
  backStack.append(backPrimary, backSub);
  backLeaveBtn.append(backArrow, backStack);

  const connPill = createDomEl("span", "comms-conn-pill off", "OFFLINE");
  connPill.id = "comms-conn-pill";

  // 2. SFU Voice & PTT Section (G-5 Unboxed Canvas Section)
  const voiceCard = createDomEl("div", "comms-voice-panel");
  const talkerBanner = createDomEl("div", "comms-talker-banner");
  setTwoDisplayHeading(
    talkerBanner,
    "VOICE STANDBY",
    "TAP JOIN VOICE FOR LIVE AUDIO",
    " — "
  );

  const voiceBtnRow = createDomEl("div", "comms-voice-btn-row");
  const joinVoiceBtn = createDomBtn(
    "btn-primary comms-voice-btn",
    "JOIN VOICE"
  );
  joinVoiceBtn.id = "btn-comms-join-voice";

  const hotMicBtn = createDomBtn(
    "btn-secondary comms-voice-btn",
    "HOT MIC: OFF"
  );
  hotMicBtn.id = "btn-comms-hot-mic";
  hotMicBtn.disabled = true;

  const speakerBtn = createDomBtn(
    "btn-secondary comms-voice-btn",
    "SPEAKER: ON"
  );
  speakerBtn.id = "btn-comms-speaker";
  speakerBtn.disabled = true;

  const pocketBtn = createDomBtn(
    "btn-secondary comms-voice-btn",
    "POCKET LOCK"
  );
  pocketBtn.id = "btn-comms-pocket-lock";
  pocketBtn.disabled = true;

  voiceBtnRow.append(joinVoiceBtn, hotMicBtn, speakerBtn, pocketBtn);

  const pttBtn = createDomBtn("comms-ptt-btn hidden", "HOLD TO TALK (PTT)");
  pttBtn.id = "btn-comms-ptt";
  pttBtn.disabled = true;

  voiceCard.append(talkerBanner, voiceBtnRow, pttBtn);

  // 3. Crew Roster Section (`CREW ROSTER (N)` left + muted `TAP TO MUTE` right — WCC-3)
  const rosterCard = createDomEl("div", "comms-roster-card");
  const rosterHead = createDomEl("h2", "comms-roster-head");
  rosterHead.dataset.singleRow = "true";
  const rosterCountSpan = createDomEl(
    "span",
    "comms-roster-count",
    "CREW ROSTER (0)"
  );
  const rosterSub = createDomEl("span", "comms-roster-sub", "TAP TO MUTE");
  rosterHead.append(rosterCountSpan, rosterSub);
  const rosterList = createDomEl("div", "roster-list");
  rosterCard.append(rosterHead, rosterList);

  // 4. Ephemeral Shift Chat Section — Unified `[ CHAT MESSAGE... ] [ MIC ] [ SEND ]` (G-10)
  const chatCard = createDomEl("div", "comms-chat-card");
  const chatHead = createDomEl("h2", "comms-chat-head");
  chatHead.dataset.singleRow = "true";
  chatHead.appendChild(
    createDomEl("span", "comms-chat-head-text", "SHIFT CHAT (CLEARS IN 10H)")
  );

  const messagesEl = createDomEl("div", "comms-messages");
  const composer = createDomEl("div", "comms-composer");
  const inputRow = createDomEl("div", "comms-input-row");
  inputRow.dataset.singleRow = "true";

  const chatInput = createDomEl("input");
  chatInput.type = "text";
  chatInput.maxLength = LIMITS.CHAT_MAX_CHARS;
  chatInput.placeholder = "CHAT MESSAGE...";
  setNonLoginAutofillOff(chatInput);
  chatInput.setAttribute("autocapitalize", "sentences");

  const micChatBtn = createDomBtn("btn-comms-mic");
  micChatBtn.title = "HOLD: VOICE → CHAT";
  micChatBtn.setAttribute("aria-label", "HOLD: VOICE → CHAT");
  micChatBtn.appendChild(createUiIcon("mic"));

  const sendBtn = createDomBtn("btn-primary comms-send-btn", "SEND");
  inputRow.append(chatInput, micChatBtn, sendBtn);
  composer.append(inputRow);
  chatCard.append(chatHead, messagesEl, composer);

  let viewModeCtrl: ReturnType<typeof createCommsViewModeController> | null =
    null;
  const quickPingsCtrl = createQuickPingsDrawerController({
    onToggleExpanded: (expanded) => {
      if (expanded && isCompactDisplayViewport()) {
        viewModeCtrl?.setCompactTab("chat");
      }
    }
  });

  topBar.append(backLeaveBtn, connPill, quickPingsCtrl.toggleBtnEl);

  const graceBanner = createDomEl("div", "crew-grace-banner hidden");
  const graceCopySpan = createDomEl("span");
  const graceScanBtn = createDomBtn("btn-primary btn-xs", "SCAN NEW QR", () => {
    openCrewAccessSwitchModal(() => renderComms());
  });
  graceBanner.append(graceCopySpan, graceScanBtn);

  viewModeCtrl = createCommsViewModeController({
    voiceCardEl: voiceCard,
    rosterCardEl: rosterCard,
    quickPingsDrawerEl: quickPingsCtrl.drawerEl,
    chatCardEl: chatCard,
    onChatRevealed: () => {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  });

  container.append(
    topBar,
    graceBanner,
    viewModeCtrl.compactTabsEl,
    viewModeCtrl.columnsEl
  );

  const resolveBackTarget = (): "overview" | "lobbies" => {
    const room = getActiveCommsRoom();
    return room.roomType === "ac" && getActiveAircraft()
      ? "overview"
      : "lobbies";
  };

  let leavingNow = false;
  backLeaveBtn.addEventListener("click", () => {
    if (leavingNow) return;
    leavingNow = true;
    backLeaveBtn.disabled = true;
    const target = resolveBackTarget();
    void leaveActiveCommsRoom()
      .finally(() => {
        leavingNow = false;
        backLeaveBtn.disabled = false;
      })
      .then(() => {
        emitAppEvent("navigate", { page: target, pushHistory: false });
      });
  });

  joinVoiceBtn.addEventListener("click", () => {
    const room = getActiveCommsRoom();
    const voice = getVoiceSnapshot();
    if (voice.joined || voice.desiredJoined || voice.reconnecting) {
      void leaveVoiceChannel(false);
    } else if (room.roomId) {
      void joinVoiceChannel(room.title, {
        roomId: room.roomId,
        stationIcao: room.stationIcao
      });
    }
  });

  hotMicBtn.addEventListener("click", () => {
    toggleHotMicMode();
  });

  speakerBtn.addEventListener("click", () => {
    toggleSpeakerMute();
  });

  pocketBtn.addEventListener("click", () => {
    if (!getVoiceSnapshot().joined) return;
    enterPocketLock(getPocketLockContext);
  });

  let pttKeyActive = false;
  const releasePtt = (): void => {
    pttKeyActive = false;
    setPttTransmit(false);
  };

  const onPttContextMenu = (ev: Event): void => {
    ev.preventDefault();
  };

  const onPttPointerDown = (ev: PointerEvent): void => {
    if (pttBtn.disabled || ev.button !== 0) return;
    ev.preventDefault();
    pttKeyActive = false;
    try {
      pttBtn.setPointerCapture(ev.pointerId);
    } catch {
      // Synthetic event without active pointerId
    }
    setPttTransmit(true);
  };

  const onPttKeyDown = (ev: KeyboardEvent): void => {
    if ((ev.key !== " " && ev.key !== "Enter") || pttBtn.disabled) return;
    ev.preventDefault();
    if (ev.repeat || pttKeyActive) return;
    pttKeyActive = true;
    setPttTransmit(true);
  };

  const onPttKeyUp = (ev: KeyboardEvent): void => {
    if ((ev.key === " " || ev.key === "Enter") && pttKeyActive) {
      ev.preventDefault();
      releasePtt();
    }
  };

  const onVisibilityHidden = (): void => {
    if (document.visibilityState === "hidden") releasePtt();
  };

  const unbindPtt = bindDomListeners([
    [pttBtn, "contextmenu", onPttContextMenu],
    [pttBtn, "pointerdown", onPttPointerDown as EventListener],
    [pttBtn, "pointerup", releasePtt],
    [pttBtn, "pointercancel", releasePtt],
    [pttBtn, "lostpointercapture", releasePtt],
    [pttBtn, "keydown", onPttKeyDown as EventListener],
    [pttBtn, "keyup", onPttKeyUp as EventListener],
    [window, "blur", releasePtt],
    [document, "visibilitychange", onVisibilityHidden]
  ]);

  const submitChat = (): void => {
    const raw = chatInput.value.trim();
    if (!raw) return;
    if (sendCommsChatMessage(raw)) chatInput.value = "";
  };

  sendBtn.addEventListener("click", submitChat);
  chatInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      submitChat();
    }
  });

  const unbindMicChat = bindHoldToDictate({
    button: micChatBtn,
    idleLabel: "HOLD: VOICE → CHAT",
    iconOnly: true,
    context: "chat",
    reviewConfig: {
      mode: "chat",
      maxChars: LIMITS.CHAT_MAX_CHARS,
      isOnline: (): boolean => getActiveCommsRoom().connected,
      subscribeOnlineChange: onCommsUiUpdate,
      onSendChat: (editedText: string): boolean =>
        sendCommsChatMessage(editedText)
    }
  });

  activeCommsTeardown = (): void => {
    unbindMicChat();
    unbindPtt();
  };

  const renderComms = (): void => {
    const room = getActiveCommsRoom();
    if (!room.roomId) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "lobbies", pushHistory: false });
      }
      return;
    }

    const grace = getCrewGraceState();
    if (grace.inGrace) {
      const dayWord = grace.daysRemaining === 1 ? "DAY" : "DAYS";
      setTwoDisplayHeading(
        graceCopySpan,
        "CREW QR UPDATED",
        `SCAN NEW CODE WITHIN ${grace.daysRemaining} ${dayWord}`,
        " — "
      );
      graceBanner.classList.remove("hidden");
    } else {
      graceBanner.classList.add("hidden");
    }

    const isAircraftRoom = room.roomType === "ac";
    const primaryLabel = isAircraftRoom
      ? room.tail || getActiveAircraft()?.tail || "AIRCRAFT"
      : room.lobbyName || room.title || "LOBBY";
    backPrimary.textContent = primaryLabel;
    backLeaveBtn.classList.toggle("is-aircraft-tail", isAircraftRoom);
    backLeaveBtn.setAttribute("aria-label", `${primaryLabel} — LEAVE ROOM`);
    backLeaveBtn.title = `LEAVE ${primaryLabel}`;

    if (room.connected) {
      connPill.className = "comms-conn-pill live";
      connPill.textContent = "LIVE";
    } else if (room.connecting) {
      connPill.className = "comms-conn-pill connecting";
      connPill.textContent = "CONNECTING...";
    } else {
      connPill.className = "comms-conn-pill off";
      connPill.textContent = "OFFLINE";
    }

    const wsDisconnected = !room.connected;
    quickPingsCtrl.syncOnlineState(room.connected);
    chatInput.disabled = wsDisconnected;
    sendBtn.disabled = wsDisconnected;
    micChatBtn.disabled = wsDisconnected;

    const voice = getVoiceSnapshot();
    const activeTalkers = room.roster
      .filter((m) => m.voiceJoined && m.talking)
      .map((m) => m.name);

    syncCommsTalkerAndVoiceControls({
      roomConnected: room.connected,
      voice,
      activeTalkers,
      talkerBanner,
      joinVoiceBtn,
      hotMicBtn,
      speakerBtn,
      pocketBtn,
      pttBtn
    });

    const myDeviceId = getProfile().deviceId ?? "";
    renderCommsRosterList({
      room,
      myDeviceId,
      voiceJoined: voice.joined,
      rosterCountSpan,
      rosterSub,
      rosterList,
      onMuteToggled: renderComms
    });

    const tz = getStationTimezone(getHomeStation3() || room.stationIcao);
    const latestMsg = room.messages[room.messages.length - 1];

    viewModeCtrl?.syncRoomState({
      roomId: room.roomId,
      messageCount: room.messages.length,
      latestMessageId: latestMsg?.id ?? "",
      latestMessageFromSelf: Boolean(
        latestMsg && latestMsg.deviceId === myDeviceId
      ),
      voice,
      activeTalkers
    });

    lastRenderedMsgKey = renderCommsMessagesIfChanged({
      room,
      myDeviceId,
      tz,
      messagesEl,
      lastRenderedMsgKey
    });
  };

  onCommsUiUpdate(renderComms);
  onVoiceStateChange(renderComms);
  onAppEvent("profile_changed", renderComms);
  onAppEvent("comms_room_changed", renderComms);
  onAppEvent("navigate", ({ page }) => {
    if (page === "comms") renderComms();
  });
  renderComms();
}
