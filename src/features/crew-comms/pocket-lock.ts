import {
  registerPocketLockHooks,
  type PocketLockRoomContext
} from "@features/crew-comms/pocket-lock-bridge";
import {
  getVoiceSnapshot,
  onVoiceStateChange,
  recoverMicIfNeeded,
  setPttTransmit,
  toggleSpeakerMute
} from "@features/crew-comms/sfu-voice";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { setSterileOverlayActive } from "@shared/lib/sterile-cockpit";
import { bindDomListeners, bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";

export type { PocketLockRoomContext };

interface PocketLockElements {
  readonly overlay: HTMLElement;
  readonly connFlag: HTMLElement;
  readonly roomLabel: HTMLElement;
  readonly speakerBtn: HTMLButtonElement;
  readonly speakerHoldFill: HTMLElement;
  readonly speakerIconHost: HTMLElement;
  readonly speakerCue: HTMLElement;
  readonly talkerReadout: HTMLElement;
  readonly pttZone: HTMLButtonElement;
  readonly unlockBtn: HTMLButtonElement;
  readonly unlockFill: HTMLElement;
  readonly unlockThumb: HTMLElement;
}

const SLIDE_UNLOCK_THRESHOLD_PCT = 72;
const SLIDE_THUMB_WIDTH_PX = 46;
const SPEAKER_CUE_VISIBLE_MS = 1_600;

let active = false;
let domRefs: PocketLockElements | null = null;
let roomContextGetter: (() => PocketLockRoomContext) | null = null;
let unsubscribeVoice: (() => void) | null = null;
let unbindSpeakerHold: (() => void) | null = null;
let unbindDomListeners: (() => void) | null = null;
let speakerCueTimer: ReturnType<typeof setTimeout> | null = null;
let renderedSpeakerMuted: boolean | null = null;
let previousActiveElement: HTMLElement | null = null;
let focusTrapBound = false;

function ensurePocketLockFocusTrap(): void {
  if (focusTrapBound || typeof window === "undefined") return;
  focusTrapBound = true;
  window.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (!active || ev.key !== "Tab" || !domRefs) return;
    const focusables: HTMLElement[] = [
      domRefs.speakerBtn,
      domRefs.pttZone,
      domRefs.unlockBtn
    ].filter((el) => !el.disabled && el.isConnected);
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const cur = typeof document !== "undefined" ? document.activeElement : null;
    if (ev.shiftKey) {
      if (cur === first || !domRefs.overlay.contains(cur)) {
        ev.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else if (cur === last || !domRefs.overlay.contains(cur)) {
      ev.preventDefault();
      first.focus({ preventScroll: true });
    }
  });
}

function clearSpeakerCueTimer(): void {
  if (speakerCueTimer !== null) {
    clearTimeout(speakerCueTimer);
    speakerCueTimer = null;
  }
}

function hideSpeakerCue(): void {
  clearSpeakerCueTimer();
  if (domRefs) {
    domRefs.speakerCue.classList.add("hidden");
    domRefs.speakerCue.textContent = "";
  }
}

function showSpeakerCue(text: string): void {
  clearSpeakerCueTimer();
  if (!domRefs || !active) return;
  domRefs.speakerCue.textContent = text;
  domRefs.speakerCue.classList.remove("hidden");
  speakerCueTimer = setTimeout(() => {
    speakerCueTimer = null;
    if (domRefs) {
      domRefs.speakerCue.classList.add("hidden");
      domRefs.speakerCue.textContent = "";
    }
  }, SPEAKER_CUE_VISIBLE_MS);
}

function teardownPocketLockSession(): void {
  unbindSpeakerHold?.();
  unbindSpeakerHold = null;
  unbindDomListeners?.();
  unbindDomListeners = null;
  unsubscribeVoice?.();
  unsubscribeVoice = null;
}

function bindPocketLockSession(els: PocketLockElements): void {
  teardownPocketLockSession();
  const { speakerBtn, speakerHoldFill, pttZone, unlockBtn, unlockFill, unlockThumb } = els;

  unbindSpeakerHold = bindHoldAction({
    button: speakerBtn,
    holdMs: HOLD_CONFIRM_MS,
    fillEl: speakerHoldFill,
    canStart: () => active && getVoiceSnapshot().joined,
    onHoldStart: () => {
      hideSpeakerCue();
    },
    onShortRelease: () => {
      const muted = getVoiceSnapshot().speakerMuted;
      showSpeakerCue(muted ? "PRESS & HOLD TO UNMUTE" : "PRESS & HOLD TO MUTE");
    },
    onComplete: () => {
      hideSpeakerCue();
      toggleSpeakerMute();
      refreshPocketLockUi();
    }
  });

  const onContextMenu = (ev: Event): void => {
    ev.preventDefault();
  };

  // Bind tactile center PTT hold zone
  let pttKeyHolding = false;
  const releasePtt = (): void => {
    pttKeyHolding = false;
    setPttTransmit(false);
    refreshPocketLockUi();
  };

  const onPttDown = (ev: PointerEvent): void => {
    if (!active || ev.button !== 0) return;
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
  };

  const onPttKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== " " && ev.key !== "Enter") return;
    if (!active) return;
    ev.preventDefault();
    if (ev.repeat || pttKeyHolding) return;
    const snap = getVoiceSnapshot();
    if (snap.hotMic || !snap.joined) return;
    pttKeyHolding = true;
    setPttTransmit(true);
    refreshPocketLockUi();
  };

  const onPttKeyUp = (ev: KeyboardEvent): void => {
    if ((ev.key === " " || ev.key === "Enter") && pttKeyHolding) {
      ev.preventDefault();
      releasePtt();
    }
  };

  // Bind horizontal slide-to-unlock bar with left thumb handle + remaining-track progress
  let slideStartX: number | null = null;

  const resetSlider = (): void => {
    slideStartX = null;
    unlockFill.style.width = "0%";
    unlockThumb.style.transform = "translateX(0px)";
  };

  const onUnlockDown = (ev: PointerEvent): void => {
    if (!active || ev.button !== 0) return;
    const rect = unlockBtn.getBoundingClientRect();
    const startRelX = ev.clientX - rect.left;
    if (rect.width > 0 && startRelX > Math.max(96, rect.width * 0.45)) {
      return;
    }
    ev.preventDefault();
    slideStartX = ev.clientX;
    unlockFill.style.width = "10%";
    try {
      unlockBtn.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore synthetic pointer capture error
    }
  };

  const onUnlockMove = (ev: PointerEvent): void => {
    if (!active || slideStartX === null) return;
    const totalWidth = Math.max(140, unlockBtn.getBoundingClientRect().width);
    const remainingTrack = Math.max(72, totalWidth - SLIDE_THUMB_WIDTH_PX - 10);
    const delta = Math.max(0, Math.min(remainingTrack, ev.clientX - slideStartX));
    const pct = Math.min(100, Math.round((delta / remainingTrack) * 100));
    unlockThumb.style.transform = `translateX(${Math.round(delta)}px)`;
    unlockFill.style.width = `${Math.min(
      100,
      Math.round(((delta + SLIDE_THUMB_WIDTH_PX) / totalWidth) * 100)
    )}%`;

    if (pct >= SLIDE_UNLOCK_THRESHOLD_PCT) {
      resetSlider();
      exitPocketLock(false);
    }
  };

  const releaseAllOnInterrupt = (): void => {
    resetSlider();
    if (active || pttKeyHolding) releasePtt();
  };
  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") releaseAllOnInterrupt();
  };
  unbindDomListeners = bindDomListeners([
    [pttZone, "contextmenu", onContextMenu],
    [pttZone, "pointerdown", onPttDown as EventListener],
    [pttZone, "pointerup", releasePtt],
    [pttZone, "pointercancel", releasePtt],
    [pttZone, "lostpointercapture", releasePtt],
    [pttZone, "keydown", onPttKeyDown as EventListener],
    [pttZone, "keyup", onPttKeyUp as EventListener],
    [unlockBtn, "contextmenu", onContextMenu],
    [unlockBtn, "pointerdown", onUnlockDown as EventListener],
    [unlockBtn, "pointermove", onUnlockMove as EventListener],
    [unlockBtn, "pointerup", resetSlider],
    [unlockBtn, "pointercancel", resetSlider],
    [unlockBtn, "lostpointercapture", resetSlider],
    [typeof window !== "undefined" ? window : null, "blur", releaseAllOnInterrupt],
    [document, "visibilitychange", onVisibilityChange]
  ]);
  unsubscribeVoice = onVoiceStateChange(() => {
    if (active) refreshPocketLockUi();
  });
}

function ensurePocketLockDom(): PocketLockElements {
  if (domRefs && domRefs.overlay.isConnected) {
    return domRefs;
  }

  teardownPocketLockSession();
  renderedSpeakerMuted = null;

  const overlay = document.createElement("div");
  overlay.id = "downlock-pocket-lock";
  overlay.className = "pocket-lock-overlay hidden";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "POCKET LOCK ACTIVE");
  overlay.tabIndex = -1;

  const topStatus = document.createElement("div");
  topStatus.className = "pl-top-status";

  const topBar = document.createElement("div");
  topBar.className = "pl-top-bar";
  topBar.dataset.singleRow = "true";

  // Text-free colored connection flag (LIVE = Green, CONNECTING = Blue, OFFLINE = Red)
  const connFlag = document.createElement("span");
  connFlag.id = "pl-conn-flag";
  connFlag.className = "pl-conn-flag is-live";
  connFlag.setAttribute("role", "img");
  connFlag.setAttribute("aria-label", "CONNECTION: LIVE");
  connFlag.appendChild(
    createUiIcon("flag", { filled: true, className: "pl-conn-flag-svg" })
  );

  const roomLabel = document.createElement("div");
  roomLabel.className = "pl-room-label";
  roomLabel.textContent = "CREW COMMS";

  // Top-right >= 44x44 px press-and-hold (700ms) SPEAKER mute toggle
  const speakerBtn = document.createElement("button");
  speakerBtn.type = "button";
  speakerBtn.id = "btn-pl-speaker-mute";
  speakerBtn.className = "pl-speaker-btn";
  speakerBtn.setAttribute("aria-label", "HOLD TO MUTE SPEAKER");
  speakerBtn.setAttribute("aria-pressed", "false");

  const speakerHoldFill = document.createElement("span");
  speakerHoldFill.className = "pl-speaker-hold-fill";

  const speakerIconHost = document.createElement("span");
  speakerIconHost.className = "pl-speaker-icon";
  speakerIconHost.appendChild(createUiIcon("speakerOn"));

  speakerBtn.append(speakerHoldFill, speakerIconHost);
  topBar.append(connFlag, roomLabel, speakerBtn);

  const speakerCue = document.createElement("div");
  speakerCue.id = "pl-speaker-cue";
  speakerCue.className = "pl-speaker-cue hidden";
  speakerCue.setAttribute("aria-live", "polite");

  const talkerReadout = document.createElement("div");
  talkerReadout.id = "pl-talker-readout";
  talkerReadout.className = "pl-talker-readout";
  talkerReadout.textContent = "LISTENING — CHANNEL QUIET";

  topStatus.append(topBar, speakerCue, talkerReadout);

  const pttZone = document.createElement("button");
  pttZone.type = "button";
  pttZone.className = "pl-ptt-zone";
  pttZone.textContent = "HOLD ANYWHERE HERE TO TALK (PTT)";

  const unlockBtn = document.createElement("button");
  unlockBtn.type = "button";
  unlockBtn.className = "pl-unlock-btn";

  const unlockFill = document.createElement("div");
  unlockFill.className = "pl-unlock-fill";

  const unlockThumb = document.createElement("span");
  unlockThumb.className = "pl-unlock-thumb";
  unlockThumb.setAttribute("aria-hidden", "true");
  unlockThumb.appendChild(createUiIcon("chevronRight"));

  const unlockText = document.createElement("span");
  unlockText.className = "pl-unlock-label";
  unlockText.textContent = "SLIDE TO UNLOCK →";

  unlockBtn.append(unlockFill, unlockThumb, unlockText);
  overlay.append(topStatus, pttZone, unlockBtn);
  document.body.appendChild(overlay);

  domRefs = {
    overlay,
    connFlag,
    roomLabel,
    speakerBtn,
    speakerHoldFill,
    speakerIconHost,
    speakerCue,
    talkerReadout,
    pttZone,
    unlockBtn,
    unlockFill,
    unlockThumb
  };

  return domRefs;
}

export function isPocketLockActive(): boolean {
  return active;
}

export function refreshPocketLockUi(): void {
  if (!active || !domRefs) return;

  const voice = getVoiceSnapshot();
  if (!voice.joined && !voice.reconnecting && !voice.joining) {
    exitPocketLock(true);
    return;
  }

  const ctx: PocketLockRoomContext = roomContextGetter
    ? roomContextGetter()
    : {
        roomTitle: "CREW COMMS",
        roomConnected: true,
        roomConnecting: false,
        activeTalkers: []
      };

  if (ctx.roomId !== undefined && !ctx.roomId) {
    exitPocketLock(true);
    return;
  }

  domRefs.roomLabel.textContent = ctx.roomTitle || "CREW COMMS";

  // 1. Text-free colored connection flag (LIVE = Green, CONNECTING = Blue, OFFLINE = Red)
  if (ctx.roomConnecting || voice.reconnecting || voice.joining) {
    domRefs.connFlag.className = "pl-conn-flag is-connecting";
    domRefs.connFlag.setAttribute("aria-label", "CONNECTION: CONNECTING");
  } else if (ctx.roomConnected) {
    domRefs.connFlag.className = "pl-conn-flag is-live";
    domRefs.connFlag.setAttribute("aria-label", "CONNECTION: LIVE");
  } else {
    domRefs.connFlag.className = "pl-conn-flag is-offline";
    domRefs.connFlag.setAttribute("aria-label", "CONNECTION: OFFLINE");
  }

  // 2. Synced top-right SPEAKER mute icon & state
  const spkLabel = voice.speakerMuted
    ? "SPEAKER MUTED — HOLD TO UNMUTE"
    : "SPEAKER ON — HOLD TO MUTE";
  domRefs.speakerBtn.classList.toggle("is-muted", voice.speakerMuted);
  domRefs.speakerBtn.setAttribute("aria-label", spkLabel);
  domRefs.speakerBtn.setAttribute("aria-pressed", String(voice.speakerMuted));
  domRefs.speakerBtn.title = spkLabel;

  if (renderedSpeakerMuted !== voice.speakerMuted) {
    renderedSpeakerMuted = voice.speakerMuted;
    domRefs.speakerIconHost.innerHTML = "";
    domRefs.speakerIconHost.appendChild(
      createUiIcon(voice.speakerMuted ? "speakerMuted" : "speakerOn")
    );
  }

  // 3. Prominent Channel, Local Transmit, Muted Speaker & Remote Talker Readout (PL-1)
  const showMutedAlert =
    !voice.reconnecting &&
    !(voice.talking && voice.joined) &&
    !(voice.hotMic && voice.joined) &&
    voice.speakerMuted;
  domRefs.talkerReadout.classList.toggle("is-muted-alert", showMutedAlert);

  if (voice.reconnecting) {
    domRefs.talkerReadout.textContent = "VOICE RECONNECTING...";
  } else if (voice.talking && voice.joined) {
    domRefs.talkerReadout.textContent = "TRANSMITTING";
  } else if (voice.hotMic && voice.joined) {
    domRefs.talkerReadout.textContent = "HOT MIC LIVE";
  } else if (voice.speakerMuted) {
    domRefs.talkerReadout.textContent = "SPEAKER MUTED";
  } else if (ctx.activeTalkers.length === 1) {
    domRefs.talkerReadout.textContent = ctx.activeTalkers[0]!;
  } else if (ctx.activeTalkers.length > 1) {
    domRefs.talkerReadout.textContent = `${ctx.activeTalkers[0]!} +${ctx.activeTalkers.length - 1}`;
  } else {
    domRefs.talkerReadout.textContent = "LISTENING — CHANNEL QUIET";
  }

  // 4. Local Transmit Feedback on Tactile PTT Zone
  if (voice.hotMic && voice.joined) {
    domRefs.pttZone.classList.add("talking");
    domRefs.pttZone.textContent = "HOT MIC TRANSMITTING — HANDS-FREE";
  } else if (voice.talking && voice.joined) {
    domRefs.pttZone.classList.add("talking");
    domRefs.pttZone.textContent = "TRANSMITTING — RELEASE TO LISTEN";
  } else {
    domRefs.pttZone.classList.remove("talking");
    domRefs.pttZone.textContent = "HOLD ANYWHERE HERE TO TALK (PTT)";
  }
}

export function enterPocketLock(
  contextProvider: () => PocketLockRoomContext
): void {
  if (typeof document === "undefined") return;
  const voice = getVoiceSnapshot();
  if (!voice.joined) return;

  ensurePocketLockFocusTrap();
  previousActiveElement =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  const els = ensurePocketLockDom();
  roomContextGetter = contextProvider;
  active = true;
  bindPocketLockSession(els);
  setSterileOverlayActive("pocket-lock", true);
  hideSpeakerCue();
  els.unlockFill.style.width = "0%";
  els.unlockThumb.style.transform = "translateX(0px)";
  els.speakerHoldFill.style.width = "0%";
  els.overlay.classList.remove("hidden");
  refreshPocketLockUi();
  try {
    els.overlay.focus({ preventScroll: true });
  } catch {
    // Ignore focus error in synthetic DOM
  }
}

export function exitPocketLock(silent = false): void {
  if (!active) return;
  active = false;
  teardownPocketLockSession();
  setSterileOverlayActive("pocket-lock", false);
  hideSpeakerCue();
  setPttTransmit(false);
  if (domRefs) {
    domRefs.unlockFill.style.width = "0%";
    domRefs.unlockThumb.style.transform = "translateX(0px)";
    domRefs.speakerHoldFill.style.width = "0%";
    domRefs.overlay.classList.add("hidden");
  }
  const toRestore = previousActiveElement;
  previousActiveElement = null;
  if (toRestore && toRestore.isConnected) {
    try {
      toRestore.focus({ preventScroll: true });
    } catch {
      // Ignore detached focus target
    }
  }
  void recoverMicIfNeeded(false);
  if (!silent) {
    showToast("POCKET LOCK OFF", "info");
  }
}

registerPocketLockHooks({
  isActive: () => active,
  refresh: () => refreshPocketLockUi(),
  exit: (silent) => exitPocketLock(silent)
});
