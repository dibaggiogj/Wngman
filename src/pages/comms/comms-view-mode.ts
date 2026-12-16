import type { VoiceSnapshot } from "@features/crew-comms/sfu-voice";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { createStatusSilhouette } from "@shared/ui/icons";
import { isCompactDisplayViewport } from "@shared/ui/two-display-text";

export type CommsCompactTab = "voice" | "chat";

export interface CommsViewModeController {
  readonly compactTabsEl: HTMLElement;
  readonly columnsEl: HTMLElement;
  readonly getCompactTab: () => CommsCompactTab;
  readonly setCompactTab: (tab: CommsCompactTab) => void;
  readonly syncRoomState: (params: {
    readonly roomId: string;
    readonly messageCount: number;
    readonly latestMessageId: string;
    readonly latestMessageFromSelf: boolean;
    readonly voice: VoiceSnapshot;
    readonly activeTalkers: readonly string[];
  }) => void;
}

export function createCommsViewModeController(params: {
  readonly voiceCardEl: HTMLElement;
  readonly rosterCardEl: HTMLElement;
  readonly quickPingsDrawerEl: HTMLElement;
  readonly chatCardEl: HTMLElement;
  readonly onChatRevealed?: () => void;
}): CommsViewModeController {
  let activeTab: CommsCompactTab = "voice";
  let unreadOnChatTab = false;
  let trackedRoomId = "";
  let seenMessageId = "";
  let seenMessageCount = 0;
  let lastVoice: VoiceSnapshot | null = null;
  let lastTalkers: readonly string[] = [];

  const compactTabsEl = createDomEl(
    "div",
    "mode-tabs comms-compact-tabs",
    undefined,
    "comms-compact-tabs"
  );
  compactTabsEl.dataset.singleRow = "true";

  const voiceTabBtn = createDomBtn(
    "mode-tab-btn active",
    "VOICE",
    undefined,
    "tab-comms-voice"
  );

  const chatTabBtn = createDomBtn(
    "mode-tab-btn comms-chat-tab-btn",
    undefined,
    undefined,
    "tab-comms-chat"
  );
  const chatTabText = createDomEl("span", undefined, "CHAT");
  const unreadDot = createDomEl(
    "span",
    "comms-chat-tab-unread hidden",
    undefined,
    "comms-chat-tab-unread-dot"
  );
  unreadDot.setAttribute("aria-label", "UNREAD CHAT MESSAGES");
  unreadDot.appendChild(createStatusSilhouette("comms"));
  chatTabBtn.append(chatTabText, unreadDot);

  compactTabsEl.append(voiceTabBtn, chatTabBtn);

  const liveVoiceStripEl = createDomEl(
    "div",
    "comms-compact-voice-strip hidden",
    undefined,
    "comms-compact-voice-strip"
  );
  const liveVoiceDot = createDomEl("span", "comms-compact-voice-dot");
  liveVoiceDot.appendChild(createStatusSilhouette("comms"));
  const liveVoiceText = createDomEl("span", "comms-compact-voice-text");
  liveVoiceStripEl.append(liveVoiceDot, liveVoiceText);

  const columnsEl = createDomEl("div", "comms-columns-layout");

  const leftColEl = createDomEl("div", "comms-col-voice");
  leftColEl.append(params.voiceCardEl, params.rosterCardEl);

  const rightColEl = createDomEl("div", "comms-col-chat");
  rightColEl.append(
    params.quickPingsDrawerEl,
    liveVoiceStripEl,
    params.chatCardEl
  );

  columnsEl.append(leftColEl, rightColEl);

  const applyVisibility = (): void => {
    const compact = isCompactDisplayViewport();
    voiceTabBtn.classList.toggle("active", activeTab === "voice");
    chatTabBtn.classList.toggle("active", activeTab === "chat");
    voiceTabBtn.setAttribute("aria-selected", String(activeTab === "voice"));
    chatTabBtn.setAttribute("aria-selected", String(activeTab === "chat"));

    if (compact) {
      leftColEl.classList.toggle("is-compact-hidden", activeTab !== "voice");
      rightColEl.classList.toggle("is-compact-hidden", activeTab !== "chat");
    } else {
      leftColEl.classList.remove("is-compact-hidden");
      rightColEl.classList.remove("is-compact-hidden");
      unreadOnChatTab = false;
    }
    unreadDot.classList.toggle("hidden", !compact || !unreadOnChatTab);

    const showLiveStrip =
      compact &&
      activeTab === "chat" &&
      lastVoice !== null &&
      (lastVoice.joined || lastVoice.reconnecting || lastVoice.joining);
    liveVoiceStripEl.classList.toggle("hidden", !showLiveStrip);
    if (showLiveStrip && lastVoice) {
      if (lastVoice.reconnecting) {
        liveVoiceText.textContent = "VOICE RECONNECTING — HOLDING CHANNEL";
      } else if (lastVoice.joining) {
        liveVoiceText.textContent = "CONNECTING VOICE...";
      } else if (lastVoice.talking) {
        liveVoiceText.textContent = "VOICE LIVE • TRANSMITTING";
      } else if (lastVoice.hotMic) {
        liveVoiceText.textContent = "VOICE LIVE • HOT MIC ON";
      } else if (lastVoice.speakerMuted) {
        liveVoiceText.textContent = "VOICE LIVE • SPEAKER MUTED";
      } else if (lastTalkers.length > 0) {
        liveVoiceText.textContent = `TRANSMITTING: ${lastTalkers.join(", ")}`;
      } else {
        liveVoiceText.textContent = "VOICE LIVE • CHANNEL QUIET";
      }
    }
  };

  const setCompactTab = (next: CommsCompactTab): void => {
    activeTab = next;
    if (next === "chat") {
      unreadOnChatTab = false;
    }
    applyVisibility();
    if (next === "chat") {
      params.onChatRevealed?.();
    }
  };

  voiceTabBtn.addEventListener("click", () => setCompactTab("voice"));
  chatTabBtn.addEventListener("click", () => setCompactTab("chat"));

  if (typeof window !== "undefined") {
    window.addEventListener("resize", applyVisibility);
  }

  applyVisibility();

  return {
    compactTabsEl,
    columnsEl,
    getCompactTab: () => activeTab,
    setCompactTab,
    syncRoomState: (state) => {
      const compact = isCompactDisplayViewport();
      if (state.roomId !== trackedRoomId) {
        trackedRoomId = state.roomId;
        seenMessageId = state.latestMessageId;
        seenMessageCount = state.messageCount;
        unreadOnChatTab = false;
      } else {
        const hasNewMsg =
          state.messageCount > seenMessageCount &&
          state.latestMessageId !== "" &&
          state.latestMessageId !== seenMessageId;
        seenMessageId = state.latestMessageId;
        seenMessageCount = state.messageCount;
        if (hasNewMsg && compact && activeTab === "voice" && !state.latestMessageFromSelf) {
          unreadOnChatTab = true;
        }
      }

      lastVoice = state.voice;
      lastTalkers = state.activeTalkers;
      applyVisibility();
    }
  };
}
