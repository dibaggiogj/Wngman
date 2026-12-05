import {
  getVoiceSnapshot,
  onVoiceStateChange,
  recoverMicIfNeeded,
  setPttTransmit
} from "@features/crew-comms/sfu-voice";
import { showToast } from "@shared/ui/toast-modal";

export interface PocketLockRoomContext {
  readonly roomTitle: string;
  readonly roomConnected: boolean;
  readonly activeTalkers: readonly string[];
  readonly voiceCrewCount: number;
}

interface PocketLockElements {
  readonly overlay: HTMLElement;
  readonly roomLabel: HTMLElement;
  readonly modeLabel: HTMLElement;
  readonly talkerLabel: HTMLElement;
  readonly pttZone: HTMLButtonElement;
  readonly unlockBtn: HTMLButtonElement;
  readonly unlockFill: HTMLElement;
}

const SLIDE_UNLOCK_THRESHOLD_PCT = 68;

let active = false;
let domRefs: PocketLockElements | null = null;
let roomContextGetter: (() => PocketLockRoomContext) | null = null;
let unsubscribeVoice: (() => void) | null = null;

function ensurePocketLockDom(): PocketLockElements {
  if (domRefs && domRefs.overlay.isConnected) {
    return domRefs;
  }

  const overlay = document.createElement("div");
  overlay.id = "wngman-pocket-lock";
  overlay.className = "pocket-lock-overlay hidden";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "POCKET LOCK ACTIVE");

  const topStatus = document.createElement("div");
  topStatus.className = "pl-top-status";

  const roomLabel = document.createElement("div");
  roomLabel.className = "pl-room-label";
  roomLabel.textContent = "CREW COMMS";

  const modeLabel = document.createElement("div");
  modeLabel.className = "pl-talker-label";
  modeLabel.textContent = "POCKET LOCK ACTIVE";

  const talkerLabel = document.createElement("div");
  talkerLabel.className = "pl-talker-label";
  talkerLabel.textContent = "LISTENING — CHANNEL QUIET";

  topStatus.append(roomLabel, modeLabel, talkerLabel);

  const pttZone = document.createElement("button");
  pttZone.type = "button";
  pttZone.className = "pl-ptt-zone";
  pttZone.textContent = "HOLD ANYWHERE HERE TO TALK (PTT)";

  const unlockBtn = document.createElement("button");
  unlockBtn.type = "button";
  unlockBtn.className = "pl-unlock-btn";

  const unlockFill = document.createElement("div");
  unlockFill.className = "pl-unlock-fill";

  const unlockText = document.createElement("span");
  unlockText.style.position = "relative";
  unlockText.style.zIndex = "1";
  unlockText.textContent = "SLIDE TO UNLOCK »»";

  unlockBtn.append(unlockFill, unlockText);
  overlay.append(topStatus, pttZone, unlockBtn);
  document.body.appendChild(overlay);

  // Bind tactile center PTT hold zone
  const releasePtt = (): void => {
    setPttTransmit(false);
    refreshPocketLockUi();
  };

  pttZone.addEventListener("pointerdown", (ev: PointerEvent) => {
    if (!active || ev.button > 0) return;
    ev.preventDefault();
    const snap = getVoiceSnapshot();
    if (snap.hotMic || !snap.joined) return;
    try {
      pttZone.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore synthetic events without active pointerId
    }
    setPttTransmit(true);
    refreshPocketLockUi();
  });

  pttZone.addEventListener("pointerup", releasePtt);
  pttZone.addEventListener("pointercancel", releasePtt);
  pttZone.addEventListener("lostpointercapture", releasePtt);

  // Bind horizontal slide-to-unlock bar
  let slideStartX: number | null = null;

  const resetSlider = (): void => {
    slideStartX = null;
    unlockFill.style.width = "0%";
  };

  unlockBtn.addEventListener("pointerdown", (ev: PointerEvent) => {
    if (!active || ev.button > 0) return;
    ev.preventDefault();
    slideStartX = ev.clientX;
    unlockFill.style.width = "8%";
    try {
      unlockBtn.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore synthetic pointer capture error
    }
  });

  unlockBtn.addEventListener("pointermove", (ev: PointerEvent) => {
    if (!active || slideStartX === null) return;
    const width = Math.max(120, unlockBtn.getBoundingClientRect().width);
    const delta = Math.max(0, ev.clientX - slideStartX);
    const pct = Math.min(100, Math.round((delta / width) * 100));
    unlockFill.style.width = `${pct}%`;

    if (pct >= SLIDE_UNLOCK_THRESHOLD_PCT) {
      resetSlider();
      exitPocketLock(false);
    }
  });

  unlockBtn.addEventListener("pointerup", resetSlider);
  unlockBtn.addEventListener("pointercancel", resetSlider);
  unlockBtn.addEventListener("lostpointercapture", resetSlider);

  domRefs = {
    overlay,
    roomLabel,
    modeLabel,
    talkerLabel,
    pttZone,
    unlockBtn,
    unlockFill
  };

  if (!unsubscribeVoice) {
    unsubscribeVoice = onVoiceStateChange(() => {
      if (active) refreshPocketLockUi();
    });
  }

  return domRefs;
}

export function isPocketLockActive(): boolean {
  return active;
}

export function refreshPocketLockUi(): void {
  if (!active || !domRefs) return;

  const voice = getVoiceSnapshot();
  const ctx: PocketLockRoomContext = roomContextGetter
    ? roomContextGetter()
    : {
        roomTitle: "CREW COMMS",
        roomConnected: true,
        activeTalkers: [],
        voiceCrewCount: 1
      };

  domRefs.roomLabel.textContent = ctx.roomTitle || "CREW COMMS";

  const connPart = !ctx.roomConnected
    ? "RECONNECTING..."
    : voice.wakeLockActive
      ? "LIVE • SCREEN AWAKE"
      : "LIVE • VOICE READY";
  const modePart = voice.needsGestureMicRecovery
    ? "MIC PAUSED — SLIDE TO RESUME"
    : voice.hotMic
      ? "HOT MIC LIVE"
      : voice.joined
        ? "PTT STANDBY"
        : "CHAT / LISTEN ONLY";
  const spkPart = voice.speakerMuted ? "SPEAKER MUTED" : "SPEAKER ON";

  domRefs.modeLabel.textContent = `${connPart} • ${modePart} • ${ctx.voiceCrewCount} IN VOICE (${spkPart})`;

  if (ctx.activeTalkers.length > 0) {
    domRefs.talkerLabel.textContent = `TRANSMITTING: ${ctx.activeTalkers.join(", ")}`;
  } else {
    domRefs.talkerLabel.textContent = "LISTENING — CHANNEL QUIET";
  }

  if (voice.hotMic && voice.joined) {
    domRefs.pttZone.classList.add("talking");
    domRefs.pttZone.textContent = "HOT MIC TRANSMITTING — HANDS-FREE";
  } else if (voice.talking && voice.joined) {
    domRefs.pttZone.classList.add("talking");
    domRefs.pttZone.textContent = "TRANSMITTING — RELEASE TO LISTEN";
  } else if (voice.joined) {
    domRefs.pttZone.classList.remove("talking");
    domRefs.pttZone.textContent = "HOLD ANYWHERE HERE TO TALK (PTT)";
  } else {
    domRefs.pttZone.classList.remove("talking");
    domRefs.pttZone.textContent = "TOUCH LOCKED — VOICE NOT JOINED";
  }
}

export function enterPocketLock(
  contextProvider: () => PocketLockRoomContext
): void {
  if (typeof document === "undefined") return;
  const els = ensurePocketLockDom();
  roomContextGetter = contextProvider;
  active = true;
  els.unlockFill.style.width = "0%";
  els.overlay.classList.remove("hidden");
  refreshPocketLockUi();
}

export function exitPocketLock(silent = false): void {
  if (!active) return;
  active = false;
  setPttTransmit(false);
  if (domRefs) {
    domRefs.unlockFill.style.width = "0%";
    domRefs.overlay.classList.add("hidden");
  }
  void recoverMicIfNeeded();
  if (!silent) {
    showToast("POCKET LOCK OFF", "info");
  }
}
