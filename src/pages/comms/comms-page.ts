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
  isPeerLocallyMuted,
  joinVoiceChannel,
  leaveVoiceChannel,
  onVoiceStateChange,
  resolvePeerMuteKey,
  setPttTransmit,
  toggleHotMicMode,
  togglePeerLocalMute,
  toggleSpeakerMute
} from "@features/crew-comms/sfu-voice";
import { bindHoldToDictate } from "@features/voice-dictation/hold-to-dictate";
import { createCommsViewModeController } from "@pages/comms/comms-view-mode";
import { openCrewAccessSwitchModal } from "@pages/comms/crew-access-modal";
import {
  createQuickPingsDrawerController,
  createQuickPingTacticalStripEl
} from "@pages/comms/quick-pings-drawer";
import { LIMITS } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { bindDomListeners } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  isCompactDisplayViewport,
  setNonDanglingText,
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
  const topBar = document.createElement("div");
  topBar.className = "comms-top-bar";
  topBar.dataset.singleRow = "true";

  const backLeaveBtn = document.createElement("button");
  backLeaveBtn.type = "button";
  backLeaveBtn.className = "btn-comms-leave-back";
  backLeaveBtn.id = "btn-comms-back-leave";

  const backArrow = document.createElement("span");
  backArrow.className = "comms-back-arrow";
  backArrow.setAttribute("aria-hidden", "true");
  backArrow.appendChild(createUiIcon("arrowLeft", { className: "back-arrow-svg" }));

  const backStack = document.createElement("span");
  backStack.className = "comms-back-stack";

  const backPrimary = document.createElement("span");
  backPrimary.className = "comms-back-primary";
  backPrimary.textContent = "CREW COMMS";

  const backSub = document.createElement("span");
  backSub.className = "comms-back-sub";
  backSub.textContent = "LEAVE ROOM";

  backStack.append(backPrimary, backSub);
  backLeaveBtn.append(backArrow, backStack);

  const connPill = document.createElement("span");
  connPill.className = "comms-conn-pill off";
  connPill.id = "comms-conn-pill";
  connPill.textContent = "OFFLINE";

  // 2. SFU Voice & PTT Section (G-5 Unboxed Canvas Section)
  const voiceCard = document.createElement("div");
  voiceCard.className = "comms-voice-panel";

  const talkerBanner = document.createElement("div");
  talkerBanner.className = "comms-talker-banner";
  setTwoDisplayHeading(
    talkerBanner,
    "VOICE STANDBY",
    "TAP JOIN VOICE FOR LIVE AUDIO",
    " — "
  );

  const voiceBtnRow = document.createElement("div");
  voiceBtnRow.className = "comms-voice-btn-row";

  const joinVoiceBtn = document.createElement("button");
  joinVoiceBtn.type = "button";
  joinVoiceBtn.className = "btn-primary comms-voice-btn";
  joinVoiceBtn.id = "btn-comms-join-voice";
  joinVoiceBtn.textContent = "JOIN VOICE";

  const hotMicBtn = document.createElement("button");
  hotMicBtn.type = "button";
  hotMicBtn.className = "btn-secondary comms-voice-btn";
  hotMicBtn.id = "btn-comms-hot-mic";
  hotMicBtn.textContent = "HOT MIC: OFF";
  hotMicBtn.disabled = true;

  const speakerBtn = document.createElement("button");
  speakerBtn.type = "button";
  speakerBtn.className = "btn-secondary comms-voice-btn";
  speakerBtn.id = "btn-comms-speaker";
  speakerBtn.textContent = "SPEAKER: ON";
  speakerBtn.disabled = true;

  const pocketBtn = document.createElement("button");
  pocketBtn.type = "button";
  pocketBtn.className = "btn-secondary comms-voice-btn";
  pocketBtn.id = "btn-comms-pocket-lock";
  pocketBtn.textContent = "POCKET LOCK";
  pocketBtn.disabled = true;

  voiceBtnRow.append(joinVoiceBtn, hotMicBtn, speakerBtn, pocketBtn);

  const pttBtn = document.createElement("button");
  pttBtn.type = "button";
  pttBtn.className = "comms-ptt-btn hidden";
  pttBtn.id = "btn-comms-ptt";
  pttBtn.textContent = "HOLD TO TALK (PTT)";
  pttBtn.disabled = true;

  voiceCard.append(talkerBanner, voiceBtnRow, pttBtn);

  // 3. Crew Roster Section (`CREW ROSTER (N)` left + muted `TAP TO MUTE` right — WCC-3)
  const rosterCard = document.createElement("div");
  rosterCard.className = "comms-roster-card";

  const rosterHead = document.createElement("h2");
  rosterHead.className = "comms-roster-head";
  rosterHead.dataset.singleRow = "true";

  const rosterCountSpan = document.createElement("span");
  rosterCountSpan.className = "comms-roster-count";
  rosterCountSpan.textContent = "CREW ROSTER (0)";

  const rosterSub = document.createElement("span");
  rosterSub.className = "comms-roster-sub";
  rosterSub.textContent = "TAP TO MUTE";

  rosterHead.append(rosterCountSpan, rosterSub);

  const rosterList = document.createElement("div");
  rosterList.className = "roster-list";

  rosterCard.append(rosterHead, rosterList);

  // 4. Ephemeral Shift Chat Section — Unified `[ CHAT MESSAGE... ] [ MIC ] [ SEND ]` (G-10)
  const chatCard = document.createElement("div");
  chatCard.className = "comms-chat-card";

  const chatHead = document.createElement("h2");
  chatHead.className = "comms-chat-head";
  chatHead.dataset.singleRow = "true";
  const chatHeadText = document.createElement("span");
  chatHeadText.className = "comms-chat-head-text";
  chatHeadText.textContent = "SHIFT CHAT (CLEARS IN 10H)";
  chatHead.appendChild(chatHeadText);

  const messagesEl = document.createElement("div");
  messagesEl.className = "comms-messages";

  const composer = document.createElement("div");
  composer.className = "comms-composer";

  const inputRow = document.createElement("div");
  inputRow.className = "comms-input-row";
  inputRow.dataset.singleRow = "true";

  const chatInput = document.createElement("input");
  chatInput.type = "text";
  chatInput.maxLength = LIMITS.CHAT_MAX_CHARS;
  chatInput.placeholder = "CHAT MESSAGE...";
  chatInput.autocomplete = "off";

  const micChatBtn = document.createElement("button");
  micChatBtn.type = "button";
  micChatBtn.className = "btn-comms-mic";
  micChatBtn.title = "HOLD: VOICE → CHAT";
  micChatBtn.setAttribute("aria-label", "HOLD: VOICE → CHAT");
  micChatBtn.appendChild(createUiIcon("mic"));

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "btn-primary comms-send-btn";
  sendBtn.textContent = "SEND";

  inputRow.append(chatInput, micChatBtn, sendBtn);
  composer.append(inputRow);
  chatCard.append(chatHead, messagesEl, composer);

  let viewModeCtrl: ReturnType<typeof createCommsViewModeController> | null = null;
  const quickPingsCtrl = createQuickPingsDrawerController({
    onToggleExpanded: (expanded) => {
      if (expanded && isCompactDisplayViewport()) {
        viewModeCtrl?.setCompactTab("chat");
      }
    }
  });

  topBar.append(backLeaveBtn, connPill, quickPingsCtrl.toggleBtnEl);

  const graceBanner = document.createElement("div");
  graceBanner.className = "crew-grace-banner hidden";
  const graceCopySpan = document.createElement("span");
  const graceScanBtn = document.createElement("button");
  graceScanBtn.type = "button";
  graceScanBtn.className = "btn-primary btn-xs";
  graceScanBtn.textContent = "SCAN NEW QR";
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
    if (room.roomType === "ac" && getActiveAircraft()) {
      return "overview";
    }
    return "lobbies";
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

  graceScanBtn.addEventListener("click", () => {
    openCrewAccessSwitchModal(() => renderComms());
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
    if (document.visibilityState === "hidden") {
      releasePtt();
    }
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
    if (sendCommsChatMessage(raw)) {
      chatInput.value = "";
    }
  };

  sendBtn.addEventListener("click", submitChat);
  chatInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      submitChat();
    }
  });

  const chatReviewConfig = {
    mode: "chat" as const,
    maxChars: LIMITS.CHAT_MAX_CHARS,
    isOnline: (): boolean => getActiveCommsRoom().connected,
    subscribeOnlineChange: onCommsUiUpdate,
    onSendChat: (editedText: string): boolean =>
      sendCommsChatMessage(editedText)
  };

  const unbindMicChat = bindHoldToDictate({
    button: micChatBtn,
    idleLabel: "HOLD: VOICE → CHAT",
    iconOnly: true,
    context: "chat",
    reviewConfig: chatReviewConfig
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

    if (voice.reconnecting) {
      setTwoDisplayHeading(
        talkerBanner,
        "VOICE RECONNECTING",
        "HOLDING CHANNEL FOR SIGNAL",
        " — "
      );
    } else if (voice.joining) {
      talkerBanner.textContent = "CONNECTING ENCRYPTED SFU VOICE...";
    } else if (!voice.joined) {
      setTwoDisplayHeading(
        talkerBanner,
        "VOICE STANDBY",
        "TAP JOIN VOICE FOR LIVE AUDIO",
        " — "
      );
    } else if (voice.needsGestureMicRecovery || voice.micPausedByOs) {
      setTwoDisplayHeading(
        talkerBanner,
        "MIC PAUSED BY DEVICE",
        "HOLD PTT TO RESUME",
        " — "
      );
    } else if (activeTalkers.length > 0) {
      talkerBanner.textContent = "";
      talkerBanner.appendChild(document.createTextNode("TRANSMITTING: "));
      appendAtomicCommaList(talkerBanner, activeTalkers);
    } else if (voice.hotMic) {
      setTwoDisplayHeading(
        talkerBanner,
        "HOT MIC LIVE",
        "HANDS-FREE TRANSMITTING",
        " — "
      );
    } else {
      setTwoDisplayHeading(
        talkerBanner,
        "CHANNEL QUIET",
        "HOLD PTT TO TALK",
        " — "
      );
    }

    joinVoiceBtn.disabled =
      voice.joining || (!room.connected && !voice.joined && !voice.reconnecting);
    if (voice.joining) {
      joinVoiceBtn.className = "btn-secondary comms-voice-btn";
      joinVoiceBtn.textContent = "JOINING...";
    } else if (voice.joined || voice.reconnecting) {
      joinVoiceBtn.className = "btn-danger comms-voice-btn";
      joinVoiceBtn.textContent = "LEAVE VOICE";
    } else {
      joinVoiceBtn.className = "btn-primary comms-voice-btn";
      joinVoiceBtn.textContent = "JOIN VOICE";
    }

    hotMicBtn.disabled = !voice.joined;
    hotMicBtn.className = voice.hotMic
      ? "btn-secondary comms-voice-btn hotmic-on"
      : "btn-secondary comms-voice-btn";
    hotMicBtn.textContent = voice.hotMic ? "HOT MIC: ON" : "HOT MIC: OFF";

    speakerBtn.disabled = !voice.joined;
    speakerBtn.textContent = voice.speakerMuted ? "SPEAKER: OFF" : "SPEAKER: ON";

    pocketBtn.disabled = !voice.joined;

    // Collapse standby PTT slab until voice is joined (CC-3)
    if (!voice.joined) {
      pttBtn.disabled = true;
      pttBtn.classList.add("hidden");
      pttBtn.classList.remove("talking");
      setNonDanglingText(pttBtn, "HOLD TO TALK (PTT)");
    } else if (voice.hotMic) {
      pttBtn.disabled = true;
      pttBtn.classList.remove("hidden");
      pttBtn.classList.add("talking");
      setTwoDisplayHeading(
        pttBtn,
        "HOT MIC TRANSMITTING",
        "HANDS-FREE",
        " — "
      );
    } else {
      pttBtn.disabled = false;
      pttBtn.classList.remove("hidden");
      pttBtn.classList.toggle("talking", voice.talking);
      if (voice.talking) {
        setTwoDisplayHeading(
          pttBtn,
          "TRANSMITTING",
          "RELEASE TO LISTEN",
          " — "
        );
      } else {
        setTwoDisplayHeading(pttBtn, "HOLD TO TALK", "(PTT)", " ");
      }
    }

    const myDeviceId = getProfile().deviceId;
    rosterCountSpan.textContent = `CREW ROSTER (${room.roster.length})`;
    rosterList.innerHTML = "";

    if (room.roster.length === 0) {
      const emptyRoster = document.createElement("div");
      emptyRoster.className = "empty-note";
      emptyRoster.style.width = "100%";
      emptyRoster.textContent = room.connected
        ? "NO OTHER CREW IN ROOM YET"
        : "WAITING FOR ROOM CONNECTION...";
      rosterList.appendChild(emptyRoster);
    } else {
      for (const member of room.roster) {
        const isSelf =
          member.clientId === room.clientId ||
          (Boolean(room.selfMemberId) && member.memberId === room.selfMemberId) ||
          (Boolean(myDeviceId) && member.deviceId === myDeviceId);
        const muteKey = resolvePeerMuteKey(member);
        const muted = !isSelf && isPeerLocallyMuted(muteKey);

        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "roster-chip";
        if (member.voiceJoined) chip.classList.add("in-voice");
        if (member.voiceJoined && member.talking && !muted) {
          chip.classList.add("is-talking");
        }
        if (muted) chip.classList.add("is-muted");

        const statusSuffix = muted
          ? "MUTED"
          : member.hotMic
            ? "HOT MIC"
            : member.talking && member.voiceJoined
              ? "TALKING"
              : member.voiceJoined
                ? "IN VOICE"
                : "CHAT";
        chip.textContent = `${member.name}${isSelf ? " (YOU)" : ""} • ${statusSuffix}`;

        if (!isSelf) {
          chip.addEventListener("click", () => {
            const nowMuted = togglePeerLocalMute(muteKey);
            showToast(
              nowMuted ? `MUTED ${member.name}` : `UNMUTED ${member.name}`,
              "info"
            );
            renderComms();
          });
        } else {
          chip.disabled = true;
        }
        rosterList.appendChild(chip);
      }
    }

    const tz = getStationTimezone(getHomeStation3() || room.stationIcao);
    const latestMsg = room.messages[room.messages.length - 1];
    const msgKey = `${room.roomId}:${room.messages.length}:${latestMsg?.id ?? ""}`;

    viewModeCtrl?.syncRoomState({
      roomId: room.roomId,
      messageCount: room.messages.length,
      latestMessageId: latestMsg?.id ?? "",
      latestMessageFromSelf: Boolean(latestMsg && latestMsg.deviceId === myDeviceId),
      voice,
      activeTalkers
    });

    if (msgKey !== lastRenderedMsgKey) {
      lastRenderedMsgKey = msgKey;
      messagesEl.innerHTML = "";

      if (room.messages.length === 0) {
        const emptyChat = document.createElement("div");
        emptyChat.className = "empty-note";
        setNonDanglingText(emptyChat, "NO MESSAGES IN THE LAST 10 HOURS");
        messagesEl.appendChild(emptyChat);
      } else {
        for (const msg of room.messages) {
          const isMine = msg.deviceId === myDeviceId;
          if (msg.kind === "quick_ping") {
            messagesEl.appendChild(createQuickPingTacticalStripEl(msg, isMine));
            continue;
          }
          const item = document.createElement("div");
          item.className = isMine ? "chat-msg mine" : "chat-msg";

          const meta = document.createElement("div");
          meta.className = "chat-meta";
          const senderStrong = document.createElement("strong");
          senderStrong.textContent = msg.sender;
          const timeSpan = document.createElement("span");
          timeSpan.textContent = formatTime24(msg.ts, tz);
          meta.append(senderStrong, timeSpan);

          const textDiv = document.createElement("div");
          textDiv.className = "chat-text";
          textDiv.textContent = msg.text;

          item.append(meta, textDiv);
          messagesEl.appendChild(item);
        }
        messagesEl.scrollTop = messagesEl.scrollHeight;
      }
    }
  };

  onCommsUiUpdate(renderComms);
  onVoiceStateChange(renderComms);
  onAppEvent("profile_changed", renderComms);
  onAppEvent("comms_room_changed", renderComms);
  onAppEvent("navigate", ({ page }) => {
    if (page === "comms") {
      renderComms();
    }
  });
  renderComms();
}
