import type { VoiceSnapshot } from "@features/crew-comms/sfu-voice";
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

  const compactTabsEl = document.createElement("div");
  compactTabsEl.id = "comms-compact-tabs";
  compactTabsEl.className = "mode-tabs comms-compact-tabs";
  compactTabsEl.dataset.singleRow = "true";

  const voiceTabBtn = document.createElement("button");
  voiceTabBtn.type = "button";
  voiceTabBtn.id = "tab-comms-voice";
  voiceTabBtn.className = "mode-tab-btn active";
  voiceTabBtn.textContent = "VOICE";

  const chatTabBtn = document.createElement("button");
  chatTabBtn.type = "button";
  chatTabBtn.id = "tab-comms-chat";
  chatTabBtn.className = "mode-tab-btn comms-chat-tab-btn";
  const chatTabText = document.createElement("span");
  chatTabText.textContent = "CHAT";
  const unreadDot = document.createElement("span");
  unreadDot.id = "comms-chat-tab-unread-dot";
  unreadDot.className = "comms-chat-tab-unread hidden";
  unreadDot.setAttribute("aria-label", "UNREAD CHAT MESSAGES");
  unreadDot.appendChild(createStatusSilhouette("comms"));
  chatTabBtn.append(chatTabText, unreadDot);

  compactTabsEl.append(voiceTabBtn, chatTabBtn);

  const liveVoiceStripEl = document.createElement("div");
  liveVoiceStripEl.id = "comms-compact-voice-strip";
  liveVoiceStripEl.className = "comms-compact-voice-strip hidden";
  const liveVoiceDot = document.createElement("span");
  liveVoiceDot.className = "comms-compact-voice-dot";
  liveVoiceDot.appendChild(createStatusSilhouette("comms"));
  const liveVoiceText = document.createElement("span");
  liveVoiceText.className = "comms-compact-voice-text";
  liveVoiceStripEl.append(liveVoiceDot, liveVoiceText);

  const columnsEl = document.createElement("div");
  columnsEl.className = "comms-columns-layout";

  const leftColEl = document.createElement("div");
  leftColEl.className = "comms-col-voice";
  leftColEl.append(params.voiceCardEl, params.rosterCardEl);

  const rightColEl = document.createElement("div");
  rightColEl.className = "comms-col-chat";
  rightColEl.append(params.quickPingsDrawerEl, liveVoiceStripEl, params.chatCardEl);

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
