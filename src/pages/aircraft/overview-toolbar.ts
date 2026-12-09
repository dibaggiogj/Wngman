import {
  formatTimerDisplay,
  hasOverdueAircraftTimer,
  sortAircraftTimers
} from "@entities/aircraft/model";
import { getActiveAircraft } from "@entities/aircraft/store";
import { subscribeAircraftTimerTicks } from "@entities/aircraft/timers-attribution";
import {
  computeToolbarPartition,
  getToolLayout,
  type ToolbarPartitionResult
} from "@entities/toolkit/store";
import {
  getToolRegistryEntry,
  openToolModal
} from "@features/toolkit/registry";
import type {
  openAircraftTimersModal as OpenTimersModalFn,
  openAircraftToolBagModal as OpenToolBagModalFn
} from "@pages/aircraft/timers-modal";
import { onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";

export interface AircraftOverviewToolbarHandle {
  readonly cardEl: HTMLDivElement;
  readonly refresh: () => void;
  readonly destroy: () => void;
}

interface TimersModalModule {
  readonly openAircraftTimersModal: typeof OpenTimersModalFn;
  readonly openAircraftToolBagModal: typeof OpenToolBagModalFn;
}

let activeToolbarCleanup: (() => void) | null = null;
let cachedTimersModalMod: TimersModalModule | null = null;
let timersModalLoadPromise: Promise<TimersModalModule | null> | null = null;

function warmTimersModalChunk(): Promise<TimersModalModule | null> {
  if (cachedTimersModalMod) {
    return Promise.resolve(cachedTimersModalMod);
  }
  if (!timersModalLoadPromise) {
    timersModalLoadPromise = loadLazyChunk("AC_TIMERS_MODAL_CHUNK_ERR", () =>
      import("@pages/aircraft/timers-modal")
    )
      .then((mod) => {
        cachedTimersModalMod = mod;
        return mod;
      })
      .catch(() => {
        timersModalLoadPromise = null;
        return null;
      });
  }
  return timersModalLoadPromise;
}

export function createAircraftOverviewToolbar(): AircraftOverviewToolbarHandle {
  activeToolbarCleanup?.();
  activeToolbarCleanup = null;

  const cardEl = document.createElement("div");
  cardEl.id = "ac-overview-toolbar";
  cardEl.className = "card ac-toolbar-card";
  cardEl.dataset.singleRow = "true";

  // 1. Far-Left Reserved Anchor Slot for Q15.1 Quick Ramp & Cure Timers
  const timersAnchorEl = document.createElement("div");
  timersAnchorEl.className = "ac-toolbar-timers-slot";
  timersAnchorEl.dataset.slot = "timers-anchor";

  const timersBtn = document.createElement("button");
  timersBtn.type = "button";
  timersBtn.id = "btn-ac-timers";
  timersBtn.className = "ac-toolbar-timers-btn is-idle";
  timersBtn.title = "TIMERS";
  timersBtn.setAttribute("aria-label", "OPEN TIMERS");

  const timersChipTop = document.createElement("span");
  timersChipTop.className = "ac-timers-chip-top";

  const stopwatchSvg = createUiIcon("stopwatch", {
    className: "ac-timers-top-icon"
  });

  const extraPillEl = document.createElement("span");
  extraPillEl.className = "ac-timers-extra-pill slashed-nums hidden";

  timersChipTop.append(stopwatchSvg, extraPillEl);

  const timersChipTime = document.createElement("span");
  timersChipTime.className = "ac-timers-chip-time slashed-nums hidden";

  timersBtn.append(timersChipTop, timersChipTime);
  timersAnchorEl.appendChild(timersBtn);

  // 2. Middle Ranked BAR Icon Buttons (strictly non-scrolling, non-wrapping)
  const barSlotsEl = document.createElement("div");
  barSlotsEl.className = "ac-toolbar-bar-slots";

  // 3. Far-Right Fixed TOOL BAG Button
  const bagBtn = document.createElement("button");
  bagBtn.type = "button";
  bagBtn.id = "btn-ac-tool-bag";
  bagBtn.className = "ac-toolbar-bag-btn";
  bagBtn.title = "TOOL BAG";
  bagBtn.setAttribute("aria-label", "OPEN TOOL BAG");

  cardEl.append(timersAnchorEl, barSlotsEl, bagBtn);

  let lastChipShapeKey = "";
  let lastRenderedSignature = "";

  const measureCurrentPartition = (): ToolbarPartitionResult => {
    const winW = typeof window !== "undefined" ? window.innerWidth : 834;
    const isMobilePortrait = winW <= 480;

    let availableMiddleWidthPx = 0;
    if (!isMobilePortrait) {
      const cardWidth = cardEl.clientWidth;
      const measuredTimersW = timersAnchorEl.offsetWidth;
      const fallbackTimersW = timersBtn.classList.contains("is-active") ? 132 : 46;
      const timersW = (measuredTimersW > 0 ? measuredTimersW : fallbackTimersW) + 8;
      if (cardWidth > 0) {
        availableMiddleWidthPx = Math.max(0, cardWidth - 20 - timersW - 8 - 64);
      } else {
        availableMiddleWidthPx = Math.max(180, winW - 210 - timersW);
      }
    }

    return computeToolbarPartition(getToolLayout(), {
      isMobilePortrait,
      availableMiddleWidthPx,
      slotButtonWidthPx: 46,
      slotGapPx: 6
    });
  };

  const renderBarAndBag = (): void => {
    const partition = measureCurrentPartition();
    const bagCount = partition.bagModalEntries.length;
    const nextSignature = `${partition.visibleBarIds.join(",")}|bag:${bagCount}|chip:${lastChipShapeKey}`;
    if (nextSignature === lastRenderedSignature) {
      return;
    }
    lastRenderedSignature = nextSignature;

    barSlotsEl.innerHTML = "";
    for (const toolId of partition.visibleBarIds) {
      const entry = getToolRegistryEntry(toolId);
      if (!entry) continue;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ac-toolbar-tool-btn";
      btn.dataset.toolId = entry.id;
      setButtonIcon(btn, entry.icon, entry.label);
      btn.addEventListener("click", () => {
        void openToolModal(entry.id);
      });
      barSlotsEl.appendChild(btn);
    }

    bagBtn.innerHTML = "";
    bagBtn.appendChild(createUiIcon("toolBag"));
    if (bagCount > 0) {
      const countSpan = document.createElement("span");
      countSpan.className = "ac-toolbar-bag-count tabular-nums";
      countSpan.textContent = String(bagCount);
      bagBtn.appendChild(countSpan);
      bagBtn.setAttribute("aria-label", `OPEN TOOL BAG (${bagCount})`);
      bagBtn.title = `TOOL BAG (${bagCount})`;
    } else {
      bagBtn.setAttribute("aria-label", "OPEN TOOL BAG");
      bagBtn.title = "TOOL BAG";
    }
  };

  const syncTimersChip = (nowMs = Date.now()): boolean => {
    const timers = sortAircraftTimers(getActiveAircraft()?.timers ?? []);
    if (timers.length === 0) {
      timersBtn.className = "ac-toolbar-timers-btn is-idle";
      timersChipTime.classList.add("hidden");
      timersChipTime.textContent = "";
      extraPillEl.classList.add("hidden");
      extraPillEl.textContent = "";
      timersBtn.setAttribute("aria-label", "OPEN TIMERS");
      timersBtn.title = "TIMERS";
      const changed = lastChipShapeKey !== "idle";
      lastChipShapeKey = "idle";
      return changed;
    }

    const lead = timers[0]!;
    const disp = formatTimerDisplay(lead.endsAt, nowMs);
    const anyOverdue = hasOverdueAircraftTimer(timers, nowMs);
    timersBtn.className = anyOverdue
      ? "ac-toolbar-timers-btn is-active is-overdue"
      : "ac-toolbar-timers-btn is-active";

    if (timersChipTime.textContent !== disp.text) {
      timersChipTime.textContent = disp.text;
    }
    timersChipTime.classList.remove("hidden");

    const extraCount = timers.length - 1;
    if (extraCount >= 1) {
      const pillText = `+${extraCount}`;
      if (extraPillEl.textContent !== pillText) {
        extraPillEl.textContent = pillText;
      }
      extraPillEl.classList.remove("hidden");
    } else {
      extraPillEl.classList.add("hidden");
      extraPillEl.textContent = "";
    }

    const extraLabel = extraCount >= 1 ? ` (+${extraCount} MORE)` : "";
    timersBtn.setAttribute(
      "aria-label",
      `TIMERS: ${lead.label} ${disp.text}${extraLabel}`
    );
    timersBtn.title = `${lead.label}: ${disp.text}${extraLabel}`;

    const nextShape = `${anyOverdue ? "over" : "act"}:${extraCount}`;
    const changed = nextShape !== lastChipShapeKey;
    lastChipShapeKey = nextShape;
    return changed;
  };

  const refresh = (): void => {
    syncTimersChip(Date.now());
    renderBarAndBag();
  };

  let openingTimersModal = false;
  timersBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac || openingTimersModal) return;
    if (cachedTimersModalMod) {
      cachedTimersModalMod.openAircraftTimersModal(ac.id);
      return;
    }
    openingTimersModal = true;
    void warmTimersModalChunk()
      .then((mod) => {
        if (mod) mod.openAircraftTimersModal(ac.id);
      })
      .finally(() => {
        openingTimersModal = false;
      });
  });

  let openingBagModal = false;
  bagBtn.addEventListener("click", () => {
    if (openingBagModal) return;
    const partition = measureCurrentPartition();
    if (cachedTimersModalMod) {
      cachedTimersModalMod.openAircraftToolBagModal(partition);
      return;
    }
    openingBagModal = true;
    void warmTimersModalChunk()
      .then((mod) => {
        if (mod) mod.openAircraftToolBagModal(partition);
      })
      .finally(() => {
        openingBagModal = false;
      });
  });

  let resizeObserver: ResizeObserver | null = null;
  const onViewportResize = (): void => {
    if (!cardEl.isConnected) {
      destroy();
      return;
    }
    lastRenderedSignature = "";
    refresh();
  };

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      onViewportResize();
    });
    resizeObserver.observe(cardEl);
    resizeObserver.observe(timersAnchorEl);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("resize", onViewportResize);
  }

  const unsubLib = onAppEvent("library_changed", ({ scope }) => {
    if (scope === "toolkit" || scope === "all") {
      lastRenderedSignature = "";
      refresh();
    }
  });

  const unsubNav = onAppEvent("navigate", ({ page }) => {
    if (page === "overview") {
      void warmTimersModalChunk();
      refresh();
    }
  });

  const unsubTick = subscribeAircraftTimerTicks((nowMs) => {
    const shapeChanged = syncTimersChip(nowMs);
    if (shapeChanged) {
      lastRenderedSignature = "";
      renderBarAndBag();
    }
  });

  let destroyed = false;
  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", onViewportResize);
    }
    unsubLib();
    unsubNav();
    unsubTick();
    if (activeToolbarCleanup === destroy) {
      activeToolbarCleanup = null;
    }
  };

  activeToolbarCleanup = destroy;
  refresh();

  return {
    cardEl,
    refresh,
    destroy
  };
}
