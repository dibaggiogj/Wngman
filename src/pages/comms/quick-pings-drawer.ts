import {
  ensureQuickPingsLoaded,
  getQuickPings,
  onQuickPingsChange,
  type QuickPingChip,
  type QuickPingColor
} from "@entities/profile/quick-pings";
import {
  getActiveCommsRoom,
  sendCommsQuickPing,
  type CommsChatMessage
} from "@features/crew-comms/comms-client";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export function formatQuickPingUtcTimestamp(tsMs: number): string {
  const safeTs = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
  return `${new Date(safeTs).toISOString().slice(11, 19)}Z`;
}

export function formatQuickPingCallsign(senderRaw: string): string {
  return senderRaw.trim().toUpperCase().replace(/\.+$/, "").trim() || "MECH";
}

export function createQuickPingTacticalStripEl(
  msg: CommsChatMessage,
  isMine: boolean
): HTMLElement {
  const tone: QuickPingColor =
    msg.color === "green" ||
    msg.color === "amber" ||
    msg.color === "red" ||
    msg.color === "neutral"
      ? msg.color
      : "neutral";

  const strip = document.createElement("div");
  strip.className = `chat-quick-ping qp-strip-${tone}${isMine ? " mine" : ""}`;
  strip.setAttribute("role", "status");

  const line = document.createElement("div");
  line.className = "chat-qp-line slashed-nums";

  const senderSpan = document.createElement("span");
  senderSpan.className = "chat-qp-sender";
  senderSpan.textContent = formatQuickPingCallsign(msg.sender);

  const sep1 = document.createElement("span");
  sep1.className = "chat-qp-sep";
  sep1.textContent = " • ";

  const timeSpan = document.createElement("span");
  timeSpan.className = "chat-qp-time slashed-nums";
  timeSpan.textContent = formatQuickPingUtcTimestamp(msg.ts);

  const sep2 = document.createElement("span");
  sep2.className = "chat-qp-sep";
  sep2.textContent = " • ";

  const labelStrong = document.createElement("strong");
  labelStrong.className = "chat-qp-label";
  labelStrong.textContent = msg.text;

  line.append(senderSpan, sep1, timeSpan, sep2, labelStrong);
  strip.appendChild(line);
  return strip;
}

export interface QuickPingsDrawerController {
  readonly toggleBtnEl: HTMLButtonElement;
  readonly drawerEl: HTMLElement;
  readonly syncOnlineState: (isLive: boolean) => void;
}

export function createQuickPingsDrawerController(): QuickPingsDrawerController {
  let expanded = false;
  let roomIsLive = false;
  let lastRoomId = "";
  let activeHoldUnbinds: (() => void)[] = [];

  const toggleBtnEl = document.createElement("button");
  toggleBtnEl.type = "button";
  toggleBtnEl.className = "btn-secondary comms-qp-toggle-btn";
  toggleBtnEl.id = "btn-comms-quick-pings-toggle";
  toggleBtnEl.setAttribute("aria-expanded", "false");
  toggleBtnEl.setAttribute("aria-controls", "comms-quick-pings-drawer");
  toggleBtnEl.setAttribute("aria-label", "QUICK-PINGS");
  toggleBtnEl.title = "QUICK-PINGS";

  const toggleIconWrap = document.createElement("span");
  toggleIconWrap.className = "comms-qp-toggle-icon";
  toggleIconWrap.appendChild(createUiIcon("boltZap"));

  const toggleTextSpan = document.createElement("span");
  toggleTextSpan.className = "comms-qp-toggle-label";
  toggleTextSpan.textContent = "QUICK-PINGS";

  const toggleChevronWrap = document.createElement("span");
  toggleChevronWrap.className = "comms-qp-toggle-chevron";
  toggleChevronWrap.appendChild(createUiIcon("chevronDown"));

  toggleBtnEl.append(toggleIconWrap, toggleTextSpan, toggleChevronWrap);

  const drawerEl = document.createElement("div");
  drawerEl.className = "card comms-qp-drawer hidden";
  drawerEl.id = "comms-quick-pings-drawer";

  const drawerHead = document.createElement("div");
  drawerHead.className = "comms-qp-drawer-head";

  const headCopy = document.createElement("div");
  headCopy.className = "comms-qp-head-copy";

  const titleEl = document.createElement("h2");
  titleEl.className = "comms-qp-title";
  titleEl.textContent = "QUICK-PINGS";

  const hintEl = document.createElement("span");
  hintEl.className = "comms-qp-hint";
  setNonDanglingText(hintEl, "PRESS & HOLD TO SEND");

  headCopy.append(titleEl, hintEl);

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "btn-secondary comms-qp-edit-btn";
  editBtn.id = "btn-comms-quick-pings-edit";
  editBtn.setAttribute("aria-label", "EDIT QUICK-PINGS");
  editBtn.title = "EDIT QUICK-PINGS";
  editBtn.appendChild(createUiIcon("gear"));
  const editText = document.createElement("span");
  editText.textContent = "EDIT";
  editBtn.appendChild(editText);

  editBtn.addEventListener("click", () => {
    void loadLazyChunk("QUICK_PINGS_MODAL", () =>
      import("@pages/comms/quick-pings-modal")
    )
      .then(({ openEditQuickPingsModal }) => {
        openEditQuickPingsModal();
      })
      .catch(() => {
        showToast("QUICK-PING EDITOR UNAVAILABLE", "error");
      });
  });

  drawerHead.append(headCopy, editBtn);

  const gridEl = document.createElement("div");
  gridEl.className = "comms-qp-grid";

  drawerEl.append(drawerHead, gridEl);

  const clearHoldBindings = (): void => {
    for (const unbind of activeHoldUnbinds) {
      unbind();
    }
    activeHoldUnbinds = [];
  };

  const applyChipOnlineVisuals = (): void => {
    setNonDanglingText(
      hintEl,
      roomIsLive ? "PRESS & HOLD TO SEND" : "OFFLINE — REQUIRES SIGNAL"
    );
    hintEl.classList.toggle("is-offline", !roomIsLive);
    for (const btn of Array.from(
      gridEl.querySelectorAll<HTMLButtonElement>(".comms-qp-chip")
    )) {
      btn.classList.toggle("is-offline", !roomIsLive);
      btn.setAttribute("aria-disabled", String(!roomIsLive));
    }
  };

  const buildChipButton = (chip: QuickPingChip): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    const isStopAbort = chip.label === "STOP / ABORT";
    btn.className = `comms-qp-chip qp-chip-${chip.color}${isStopAbort ? " is-stop-abort" : ""}${roomIsLive ? "" : " is-offline"}`;
    btn.dataset.pingId = chip.id;
    btn.dataset.pingColor = chip.color;
    btn.dataset.pingLabel = chip.label;
    btn.setAttribute("aria-disabled", String(!roomIsLive));

    const fillEl = document.createElement("span");
    fillEl.className = "comms-qp-hold-fill";
    fillEl.setAttribute("aria-hidden", "true");

    const labelEl = document.createElement("span");
    labelEl.className = "comms-qp-chip-label";
    labelEl.textContent = chip.label;

    btn.append(fillEl, labelEl);

    const unbind = bindHoldAction({
      button: btn,
      holdMs: HOLD_CONFIRM_MS,
      fillEl,
      canStart: () => {
        if (!getActiveCommsRoom().connected) {
          showToast("OFFLINE — REQUIRES SIGNAL", "info");
          return false;
        }
        return true;
      },
      onShortRelease: () => {
        if (!getActiveCommsRoom().connected) {
          showToast("OFFLINE — REQUIRES SIGNAL", "info");
          return;
        }
        showToast("PRESS & HOLD TO SEND", "info");
      },
      onComplete: () => {
        if (!getActiveCommsRoom().connected) {
          showToast("OFFLINE — REQUIRES SIGNAL", "info");
          return;
        }
        sendCommsQuickPing(chip.label, chip.color);
      }
    });
    activeHoldUnbinds.push(unbind);

    // Keyboard activation guard: never allow instant Enter/Space tap to transmit a 700ms hold ping
    btn.addEventListener("click", (ev: MouseEvent) => {
      if (ev.detail === 0) {
        ev.preventDefault();
        if (!getActiveCommsRoom().connected) {
          showToast("OFFLINE — REQUIRES SIGNAL", "info");
        } else {
          showToast("PRESS & HOLD TO SEND", "info");
        }
      }
    });

    return btn;
  };

  const renderChips = (): void => {
    clearHoldBindings();
    gridEl.innerHTML = "";
    const chips = getQuickPings();
    for (const chip of chips) {
      gridEl.appendChild(buildChipButton(chip));
    }
    applyChipOnlineVisuals();
  };

  const syncDisclosure = (): void => {
    toggleBtnEl.setAttribute("aria-expanded", String(expanded));
    toggleBtnEl.classList.toggle("active", expanded);
    toggleChevronWrap.innerHTML = "";
    toggleChevronWrap.appendChild(
      createUiIcon(expanded ? "chevronUp" : "chevronDown")
    );
    drawerEl.classList.toggle("hidden", !expanded);
  };

  toggleBtnEl.addEventListener("click", () => {
    expanded = !expanded;
    syncDisclosure();
  });

  onQuickPingsChange(renderChips);
  void ensureQuickPingsLoaded().then(() => {
    renderChips();
  });
  renderChips();
  syncDisclosure();

  return {
    toggleBtnEl,
    drawerEl,
    syncOnlineState: (isLive: boolean) => {
      const curRoomId = getActiveCommsRoom().roomId;
      if (curRoomId !== lastRoomId) {
        lastRoomId = curRoomId;
        if (expanded) {
          expanded = false;
          syncDisclosure();
        }
      }
      roomIsLive = isLive;
      applyChipOnlineVisuals();
    }
  };
}
