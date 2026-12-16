import type { ActiveCommsRoomSnapshot } from "@features/crew-comms/comms-client";
import {
  isPeerLocallyMuted,
  resolvePeerMuteKey,
  togglePeerLocalMute,
  type VoiceSnapshot
} from "@features/crew-comms/sfu-voice";
import { createQuickPingTacticalStripEl } from "@pages/comms/quick-pings-drawer";
import { formatTime24 } from "@shared/lib/format";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { showToast } from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function syncCommsTalkerAndVoiceControls(params: {
  readonly roomConnected: boolean;
  readonly voice: VoiceSnapshot;
  readonly activeTalkers: readonly string[];
  readonly talkerBanner: HTMLElement;
  readonly joinVoiceBtn: HTMLButtonElement;
  readonly hotMicBtn: HTMLButtonElement;
  readonly speakerBtn: HTMLButtonElement;
  readonly pocketBtn: HTMLButtonElement;
  readonly pttBtn: HTMLButtonElement;
}): void {
  const {
    roomConnected,
    voice,
    activeTalkers,
    talkerBanner,
    joinVoiceBtn,
    hotMicBtn,
    speakerBtn,
    pocketBtn,
    pttBtn
  } = params;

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
    talkerBanner.textContent = "CHANNEL QUIET";
  }

  joinVoiceBtn.disabled =
    voice.joining || (!roomConnected && !voice.joined && !voice.reconnecting);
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
  speakerBtn.className =
    voice.joined && voice.speakerMuted
      ? "btn-secondary comms-voice-btn speaker-off"
      : "btn-secondary comms-voice-btn";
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
    setTwoDisplayHeading(pttBtn, "HOT MIC", "HANDS-FREE", " • ");
  } else {
    pttBtn.disabled = false;
    pttBtn.classList.remove("hidden");
    pttBtn.classList.toggle("talking", voice.talking);
    if (voice.talking) {
      setTwoDisplayHeading(pttBtn, "TRANSMITTING", "RELEASE TO LISTEN", " — ");
    } else {
      setTwoDisplayHeading(pttBtn, "HOLD TO TALK", "(PTT)", " ");
    }
  }
}

export function renderCommsRosterList(params: {
  readonly room: ActiveCommsRoomSnapshot;
  readonly myDeviceId: string;
  readonly voiceJoined: boolean;
  readonly rosterCountSpan: HTMLElement;
  readonly rosterSub: HTMLElement;
  readonly rosterList: HTMLElement;
  readonly onMuteToggled: () => void;
}): void {
  const {
    room,
    myDeviceId,
    voiceJoined,
    rosterCountSpan,
    rosterSub,
    rosterList,
    onMuteToggled
  } = params;
  rosterCountSpan.textContent = `CREW ROSTER (${room.roster.length})`;
  const hasRemotePeer = room.roster.some((member) => {
    const isSelf =
      member.clientId === room.clientId ||
      (Boolean(room.selfMemberId) && member.memberId === room.selfMemberId) ||
      (Boolean(myDeviceId) && member.deviceId === myDeviceId);
    return !isSelf;
  });
  rosterSub.classList.toggle("hidden", !voiceJoined || !hasRemotePeer);
  rosterList.innerHTML = "";

  if (room.roster.length === 0) {
    const emptyRoster = createDomEl(
      "div",
      "empty-note",
      room.connected
        ? "NO OTHER CREW IN ROOM YET"
        : "WAITING FOR ROOM CONNECTION..."
    );
    emptyRoster.style.width = "100%";
    rosterList.appendChild(emptyRoster);
    return;
  }

  for (const member of room.roster) {
    const isSelf =
      member.clientId === room.clientId ||
      (Boolean(room.selfMemberId) && member.memberId === room.selfMemberId) ||
      (Boolean(myDeviceId) && member.deviceId === myDeviceId);
    const muteKey = resolvePeerMuteKey(member);
    const muted = !isSelf && isPeerLocallyMuted(muteKey);

    const chip = createDomBtn("roster-chip");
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
        onMuteToggled();
      });
    } else {
      chip.disabled = true;
    }
    rosterList.appendChild(chip);
  }
}

export function renderCommsMessagesIfChanged(params: {
  readonly room: ActiveCommsRoomSnapshot;
  readonly myDeviceId: string;
  readonly tz: string | undefined;
  readonly messagesEl: HTMLElement;
  readonly lastRenderedMsgKey: string;
}): string {
  const { room, myDeviceId, tz, messagesEl, lastRenderedMsgKey } = params;
  const latestMsg = room.messages[room.messages.length - 1];
  const msgKey = `${room.roomId}:${room.messages.length}:${latestMsg?.id ?? ""}`;
  if (msgKey === lastRenderedMsgKey) return msgKey;

  messagesEl.innerHTML = "";

  if (room.messages.length === 0) {
    const emptyChat = createDomEl("div", "empty-note");
    setNonDanglingText(emptyChat, "NO MESSAGES IN THE LAST 10 HOURS");
    messagesEl.appendChild(emptyChat);
    return msgKey;
  }

  for (const msg of room.messages) {
    const isMine = msg.deviceId === myDeviceId;
    if (msg.kind === "quick_ping") {
      messagesEl.appendChild(createQuickPingTacticalStripEl(msg, isMine));
      continue;
    }
    const item = createDomEl("div", isMine ? "chat-msg mine" : "chat-msg");
    const meta = createDomEl("div", "chat-meta");
    meta.append(
      createDomEl("strong", undefined, msg.sender),
      createDomEl("span", undefined, formatTime24(msg.ts, tz))
    );
    item.append(meta, createDomEl("div", "chat-text", msg.text));
    messagesEl.appendChild(item);
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return msgKey;
}
