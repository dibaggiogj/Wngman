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
  setPttTransmit,
  toggleHotMicMode,
  togglePeerLocalMute,
  toggleSpeakerMute
} from "@features/crew-comms/sfu-voice";
import { bindHoldToDictate } from "@features/voice-dictation/hold-to-dictate";
import { openCrewAccessSwitchModal } from "@pages/comms/crew-access-modal";
import { LIMITS } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { showToast } from "@shared/ui/toast-modal";

export function mountCommsPage(container: HTMLElement): void {
  container.innerHTML = "";
  let lastRenderedMsgKey = "";

  // 1. Header (Room Title, LIVE/CONNECTING/OFFLINE Pill, LEAVE ROOM, ← BACK)
  const header = document.createElement("div");
  header.className = "page-header";

  const titleWrap = document.createElement("div");
  titleWrap.style.display = "flex";
  titleWrap.style.alignItems = "center";
  titleWrap.style.gap = "8px";
  titleWrap.style.flexWrap = "wrap";

  const titleEl = document.createElement("h1");
  titleEl.textContent = "CREW COMMS";

  const connPill = document.createElement("span");
  connPill.className = "comms-conn-pill off";
  connPill.textContent = "OFFLINE";

  titleWrap.append(titleEl, connPill);

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions";

  const leaveRoomBtn = document.createElement("button");
  leaveRoomBtn.type = "button";
  leaveRoomBtn.className = "btn-danger-sm";
  leaveRoomBtn.textContent = "LEAVE ROOM";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-secondary";
  backBtn.textContent = "← BACK";

  headerActions.append(leaveRoomBtn, backBtn);
  header.append(titleWrap, headerActions);

  // Calm non-blocking Grace Countdown Banner (shown only on expiring grace tokens)
  const graceBanner = document.createElement("div");
  graceBanner.className = "crew-grace-banner hidden";
  const graceCopySpan = document.createElement("span");
  const graceScanBtn = document.createElement("button");
  graceScanBtn.type = "button";
  graceScanBtn.className = "btn-primary btn-xs";
  graceScanBtn.textContent = "SCAN NEW QR";
  graceBanner.append(graceCopySpan, graceScanBtn);

  // 2. SFU Voice & PTT Card
  const voiceCard = document.createElement("div");
  voiceCard.className = "card comms-voice-panel";

  const talkerBanner = document.createElement("div");
  talkerBanner.className = "comms-talker-banner";
  talkerBanner.textContent = "VOICE STANDBY — TAP JOIN VOICE FOR LIVE AUDIO";

  const voiceBtnRow = document.createElement("div");
  voiceBtnRow.className = "comms-voice-btn-row";

  const joinVoiceBtn = document.createElement("button");
  joinVoiceBtn.type = "button";
  joinVoiceBtn.className = "btn-primary comms-voice-btn";
  joinVoiceBtn.textContent = "JOIN VOICE";

  const hotMicBtn = document.createElement("button");
  hotMicBtn.type = "button";
  hotMicBtn.className = "btn-secondary comms-voice-btn";
  hotMicBtn.textContent = "HOT MIC: OFF";

  const speakerBtn = document.createElement("button");
  speakerBtn.type = "button";
  speakerBtn.className = "btn-secondary comms-voice-btn";
  speakerBtn.textContent = "SPEAKER: ON";

  const pocketBtn = document.createElement("button");
  pocketBtn.type = "button";
  pocketBtn.className = "btn-secondary comms-voice-btn";
  pocketBtn.textContent = "POCKET LOCK";

  voiceBtnRow.append(joinVoiceBtn, hotMicBtn, speakerBtn, pocketBtn);

  const pttBtn = document.createElement("button");
  pttBtn.type = "button";
  pttBtn.className = "comms-ptt-btn";
  pttBtn.textContent = "JOIN VOICE ABOVE TO ENABLE PUSH-TO-TALK";
  pttBtn.disabled = true;

  voiceCard.append(talkerBanner, voiceBtnRow, pttBtn);

  // 3. Crew Roster Card
  const rosterCard = document.createElement("div");
  rosterCard.className = "card";

  const rosterHead = document.createElement("h2");
  rosterHead.textContent = "CREW ROSTER";

  const rosterList = document.createElement("div");
  rosterList.className = "roster-list";

  rosterCard.append(rosterHead, rosterList);

  // 4. Ephemeral Shift Chat Card (10-Hour Auto-Clear)
  const chatCard = document.createElement("div");
  chatCard.className = "card";

  const chatHead = document.createElement("h2");
  chatHead.textContent = "SHIFT CHAT (10-HOUR AUTO-CLEAR)";

  const messagesEl = document.createElement("div");
  messagesEl.className = "comms-messages";

  const composer = document.createElement("div");
  composer.className = "comms-composer";

  const voiceChatBtn = document.createElement("button");
  voiceChatBtn.type = "button";
  voiceChatBtn.className = "voice-hold-btn";
  voiceChatBtn.textContent = "HOLD: VOICE → TEXT";

  const inputRow = document.createElement("div");
  inputRow.className = "comms-input-row";

  const chatInput = document.createElement("input");
  chatInput.type = "text";
  chatInput.maxLength = LIMITS.CHAT_MAX_CHARS;
  chatInput.placeholder = "TYPE CREW MESSAGE...";
  chatInput.autocomplete = "off";

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "btn-primary";
  sendBtn.textContent = "SEND";

  inputRow.append(chatInput, sendBtn);
  composer.append(voiceChatBtn, inputRow);
  chatCard.append(chatHead, messagesEl, composer);

  container.append(header, graceBanner, voiceCard, rosterCard, chatCard);

  const resolveBackTarget = (): "overview" | "lobbies" => {
    const room = getActiveCommsRoom();
    if (room.roomType === "ac" && getActiveAircraft()) {
      return "overview";
    }
    return "lobbies";
  };

  backBtn.addEventListener("click", () => {
    emitAppEvent("navigate", { page: resolveBackTarget() });
  });

  leaveRoomBtn.addEventListener("click", () => {
    const target = resolveBackTarget();
    void leaveActiveCommsRoom().then(() => {
      emitAppEvent("navigate", { page: target, pushHistory: false });
    });
  });

  graceScanBtn.addEventListener("click", () => {
    openCrewAccessSwitchModal(() => renderComms());
  });

  joinVoiceBtn.addEventListener("click", () => {
    const room = getActiveCommsRoom();
    const voice = getVoiceSnapshot();
    if (voice.joined || voice.desiredJoined) {
      void leaveVoiceChannel(false);
    } else if (room.roomId) {
      void joinVoiceChannel(room.title);
    }
  });

  hotMicBtn.addEventListener("click", () => {
    toggleHotMicMode();
  });

  speakerBtn.addEventListener("click", () => {
    toggleSpeakerMute();
  });

  pocketBtn.addEventListener("click", () => {
    enterPocketLock(getPocketLockContext);
  });

  const releasePtt = (): void => {
    setPttTransmit(false);
  };

  pttBtn.addEventListener("pointerdown", (ev: PointerEvent) => {
    if (pttBtn.disabled || ev.button > 0) return;
    ev.preventDefault();
    try {
      pttBtn.setPointerCapture(ev.pointerId);
    } catch {
      // Synthetic event without active pointerId
    }
    setPttTransmit(true);
  });
  pttBtn.addEventListener("pointerup", releasePtt);
  pttBtn.addEventListener("pointercancel", releasePtt);
  pttBtn.addEventListener("lostpointercapture", releasePtt);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      releasePtt();
    }
  });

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

  bindHoldToDictate({
    button: voiceChatBtn,
    idleLabel: "HOLD: VOICE → TEXT",
    context: "chat",
    onPartialTranscript: (partial) => {
      chatInput.value = partial;
    },
    onFinalTranscript: (finalText) => {
      chatInput.value = finalText;
      chatInput.focus();
    }
  });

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
      graceCopySpan.textContent = `CREW QR UPDATED — SCAN NEW CODE WITHIN ${grace.daysRemaining} ${dayWord}`;
      graceBanner.classList.remove("hidden");
    } else {
      graceBanner.classList.add("hidden");
    }

    titleEl.textContent = room.title || "CREW COMMS";
    backBtn.textContent =
      room.roomType === "ac" && getActiveAircraft()
        ? "← AIRCRAFT"
        : "← LOBBIES";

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

    const voice = getVoiceSnapshot();
    const activeTalkers = room.roster
      .filter((m) => m.voiceJoined && m.talking)
      .map((m) => m.name);

    if (voice.joining || voice.reconnecting) {
      talkerBanner.textContent = "CONNECTING ENCRYPTED SFU VOICE...";
    } else if (!voice.joined) {
      talkerBanner.textContent = "VOICE STANDBY — TAP JOIN VOICE FOR LIVE AUDIO";
    } else if (voice.needsGestureMicRecovery || voice.micPausedByOs) {
      talkerBanner.textContent = "MIC PAUSED BY DEVICE — HOLD PTT TO RESUME";
    } else if (activeTalkers.length > 0) {
      talkerBanner.textContent = `TRANSMITTING: ${activeTalkers.join(", ")}`;
    } else if (voice.hotMic) {
      talkerBanner.textContent = "HOT MIC LIVE — HANDS-FREE TRANSMITTING";
    } else {
      talkerBanner.textContent = "CHANNEL QUIET — HOLD PTT TO TALK";
    }

    joinVoiceBtn.disabled = voice.joining || !room.connected;
    if (voice.joining) {
      joinVoiceBtn.className = "btn-secondary comms-voice-btn";
      joinVoiceBtn.textContent = "JOINING...";
    } else if (voice.joined) {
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

    speakerBtn.textContent = voice.speakerMuted ? "SPEAKER: OFF" : "SPEAKER: ON";

    if (!voice.joined) {
      pttBtn.disabled = true;
      pttBtn.classList.remove("talking");
      pttBtn.textContent = "JOIN VOICE ABOVE TO ENABLE PUSH-TO-TALK";
    } else if (voice.hotMic) {
      pttBtn.disabled = true;
      pttBtn.classList.add("talking");
      pttBtn.textContent = "HOT MIC TRANSMITTING — HANDS-FREE";
    } else {
      pttBtn.disabled = false;
      pttBtn.classList.toggle("talking", voice.talking);
      pttBtn.textContent = voice.talking
        ? "TRANSMITTING — RELEASE TO LISTEN"
        : "HOLD TO TALK (PTT)";
    }

    const myDeviceId = getProfile().deviceId;
    rosterHead.textContent = `CREW ROSTER (${room.roster.length}) — TAP REMOTE CHIP TO MUTE`;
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
          member.clientId === room.clientId || member.deviceId === myDeviceId;
        const muted = !isSelf && isPeerLocallyMuted(member.clientId);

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
            const nowMuted = togglePeerLocalMute(member.clientId);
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

    if (msgKey !== lastRenderedMsgKey) {
      lastRenderedMsgKey = msgKey;
      messagesEl.innerHTML = "";

      if (room.messages.length === 0) {
        const emptyChat = document.createElement("div");
        emptyChat.className = "empty-note";
        emptyChat.textContent =
          "NO MESSAGES IN THE LAST 10 HOURS — START SHIFT CHAT BELOW";
        messagesEl.appendChild(emptyChat);
      } else {
        for (const msg of room.messages) {
          const item = document.createElement("div");
          item.className =
            msg.deviceId === myDeviceId ? "chat-msg mine" : "chat-msg";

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
}
