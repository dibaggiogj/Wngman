import {
  ensureQuickPingsLoaded,
  getQuickPings,
  onQuickPingsChange,
  type QuickPingChip,
  type QuickPingColor
} from "@entities/profile/quick-pings";
import { getHomeStation3 } from "@entities/profile/store";
import {
  getActiveCommsRoom,
  sendCommsQuickPing,
  type CommsChatMessage
} from "@features/crew-comms/comms-client";
import { openEditQuickPingsModal } from "@pages/comms/quick-pings-modal";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { formatTime24Seconds, getStationTimezone } from "@shared/lib/format";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export function formatQuickPingLocalTimestamp(
  tsMs: number,
  stationRaw?: string
): string {
  const safeTs = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
  const tz = getStationTimezone(
    stationRaw || getHomeStation3() || getActiveCommsRoom()?.stationIcao || ""
  );
  return formatTime24Seconds(safeTs, tz);
}

function formatQuickPingCallsign(senderRaw: string): string {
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

  const strip = createDomEl(
    "div",
    `chat-quick-ping qp-strip-${tone}${isMine ? " mine" : ""}`
  );
  strip.setAttribute("role", "status");

  const line = createDomEl("div", "chat-qp-line slashed-nums");
  line.append(
    createDomEl("span", "chat-qp-sender", formatQuickPingCallsign(msg.sender)),
    createDomEl("span", "chat-qp-sep", " • "),
    createDomEl(
      "span",
      "chat-qp-time slashed-nums",
      formatQuickPingLocalTimestamp(msg.ts)
    ),
    createDomEl("span", "chat-qp-sep", " • "),
    createDomEl("strong", "chat-qp-label", msg.text)
  );
  strip.appendChild(line);
  return strip;
}

export interface QuickPingsDrawerController {
  readonly toggleBtnEl: HTMLButtonElement;
  readonly drawerEl: HTMLElement;
  readonly syncOnlineState: (isLive: boolean) => void;
}

export interface QuickPingsDrawerOptions {
  readonly onToggleExpanded?: (expanded: boolean) => void;
}

export function createQuickPingsDrawerController(
  options: QuickPingsDrawerOptions = {}
): QuickPingsDrawerController {
  let expanded = false;
  let roomIsLive = false;
  let lastRoomId = "";
  let activeHoldUnbinds: (() => void)[] = [];

  const toggleBtnEl = createDomBtn(
    "btn-secondary comms-qp-toggle-btn",
    undefined,
    undefined,
    "btn-comms-quick-pings-toggle",
    "QUICK-PINGS"
  );
  toggleBtnEl.setAttribute("aria-expanded", "false");
  toggleBtnEl.setAttribute("aria-controls", "comms-quick-pings-drawer");
  toggleBtnEl.title = "QUICK-PINGS";

  const toggleIconWrap = createDomEl("span", "comms-qp-toggle-icon");
  toggleIconWrap.appendChild(createUiIcon("boltZap"));

  const toggleChevronWrap = createDomEl("span", "comms-qp-toggle-chevron");
  toggleChevronWrap.appendChild(createUiIcon("chevronDown"));

  toggleBtnEl.append(
    toggleIconWrap,
    createDomEl("span", "comms-qp-toggle-label", "PINGS"),
    toggleChevronWrap
  );

  const drawerEl = createDomEl(
    "div",
    "comms-qp-drawer hidden",
    undefined,
    "comms-quick-pings-drawer"
  );

  const drawerHead = createDomEl("div", "comms-qp-drawer-head");
  const headCopy = createDomEl("div", "comms-qp-head-copy");
  const hintEl = createDomEl("span", "comms-qp-hint");
  setNonDanglingText(hintEl, "PRESS & HOLD TO SEND");
  headCopy.append(createDomEl("h2", "comms-qp-title", "QUICK-PINGS"), hintEl);

  const editBtn = createDomBtn(
    "btn-secondary comms-qp-edit-btn",
    undefined,
    () => openEditQuickPingsModal(),
    "btn-comms-quick-pings-edit",
    "EDIT QUICK-PINGS"
  );
  editBtn.title = "EDIT QUICK-PINGS";
  editBtn.append(createUiIcon("gear"), createDomEl("span", undefined, "EDIT"));

  drawerHead.append(headCopy, editBtn);

  const gridEl = createDomEl("div", "comms-qp-grid");
  drawerEl.append(drawerHead, gridEl);

  const clearHoldBindings = (): void => {
    for (const unbind of activeHoldUnbinds) unbind();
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
    const isStopAbort = chip.label === "STOP / ABORT";
    const btn = createDomBtn(
      `comms-qp-chip qp-chip-${chip.color}${isStopAbort ? " is-stop-abort" : ""}${roomIsLive ? "" : " is-offline"}`
    );
    btn.dataset.pingId = chip.id;
    btn.dataset.pingColor = chip.color;
    btn.dataset.pingLabel = chip.label;
    btn.setAttribute("aria-disabled", String(!roomIsLive));

    const fillEl = createDomEl("span", "comms-qp-hold-fill");
    fillEl.setAttribute("aria-hidden", "true");
    btn.append(fillEl, createDomEl("span", "comms-qp-chip-label", chip.label));

    const ensureConnected = (): boolean => {
      if (!getActiveCommsRoom().connected) {
        showToast("OFFLINE — REQUIRES SIGNAL", "info");
        return false;
      }
      return true;
    };

    activeHoldUnbinds.push(
      bindHoldAction({
        button: btn,
        holdMs: HOLD_CONFIRM_MS,
        fillEl,
        canStart: ensureConnected,
        onShortRelease: () => {
          if (ensureConnected()) showToast("PRESS & HOLD TO SEND", "info");
        },
        onComplete: () => {
          if (ensureConnected()) sendCommsQuickPing(chip.label, chip.color);
        }
      })
    );

    return btn;
  };

  const renderChips = (): void => {
    clearHoldBindings();
    gridEl.innerHTML = "";
    for (const chip of getQuickPings()) {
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
    options.onToggleExpanded?.(expanded);
  });

  onQuickPingsChange(renderChips);
  void ensureQuickPingsLoaded().then(renderChips);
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
