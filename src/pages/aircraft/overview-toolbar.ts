import {
  computeToolbarPartition,
  getToolLayout,
  type ToolbarPartitionResult
} from "@entities/toolkit/store";
import {
  getToolRegistryEntry,
  openToolModal
} from "@features/toolkit/registry";
import { requestLibraryTab } from "@pages/library/library-page";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { openCustomModal } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export interface AircraftOverviewToolbarHandle {
  readonly cardEl: HTMLDivElement;
  readonly refresh: () => void;
  readonly destroy: () => void;
}

let activeToolbarCleanup: (() => void) | null = null;

export function createAircraftOverviewToolbar(): AircraftOverviewToolbarHandle {
  // Clean up any prior instance so ResizeObserver and window listeners never leak
  activeToolbarCleanup?.();
  activeToolbarCleanup = null;

  const cardEl = document.createElement("div");
  cardEl.id = "ac-overview-toolbar";
  cardEl.className = "card ac-toolbar-card";
  cardEl.dataset.singleRow = "true";

  // 1. Far-Left Reserved Anchor Slot for Queue #15 (Q15.1 Quick Ramp & Cure Timers)
  const timersAnchorEl = document.createElement("div");
  timersAnchorEl.className = "ac-toolbar-timers-slot";
  timersAnchorEl.dataset.slot = "timers-anchor";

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

  const measureCurrentPartition = (): ToolbarPartitionResult => {
    const winW = typeof window !== "undefined" ? window.innerWidth : 834;
    const isMobilePortrait = winW <= 480;

    let availableMiddleWidthPx = 0;
    if (!isMobilePortrait) {
      const cardWidth = cardEl.clientWidth;
      const timersW =
        timersAnchorEl.childElementCount > 0 ? timersAnchorEl.offsetWidth + 8 : 0;
      // Reserve stable 64px for TOOL BAG button + count badge to prevent threshold oscillation
      if (cardWidth > 0) {
        availableMiddleWidthPx = Math.max(0, cardWidth - 20 - timersW - 8 - 64);
      } else {
        availableMiddleWidthPx = Math.max(180, winW - 210);
      }
    }

    return computeToolbarPartition(getToolLayout(), {
      isMobilePortrait,
      availableMiddleWidthPx,
      slotButtonWidthPx: 46,
      slotGapPx: 6
    });
  };

  let lastRenderedSignature = "";

  const refresh = (): void => {
    const partition = measureCurrentPartition();
    const bagCount = partition.bagModalEntries.length;
    const nextSignature = `${partition.visibleBarIds.join(",")}|bag:${bagCount}`;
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

  const openToolBagModal = (): void => {
    const partition = measureCurrentPartition();

    openCustomModal({
      id: "modal_ac_tool_bag",
      title: "TOOL BAG",
      size: "md",
      closeOnBackdrop: true,
      render: (bodyEl, handle) => {
        // Subtle corner ⚙ shortcut jumping straight to LIBRARY -> TOOL BOX in CONFIG mode
        const topRow = document.createElement("div");
        topRow.className = "tool-bag-top-bar";
        topRow.dataset.singleRow = "true";

        const hintSpan = document.createElement("span");
        hintSpan.className = "tool-bag-top-hint";
        setNonDanglingText(
          hintSpan,
          partition.overflowBarIds.length > 0
            ? "INCLUDES OVERFLOW BAR TOOLS FOR THIS SCREEN WIDTH"
            : "QUICK-ACCESS BAG & OVERFLOW BAR TOOLS"
        );

        const cfgShortcutBtn = document.createElement("button");
        cfgShortcutBtn.type = "button";
        cfgShortcutBtn.id = "btn-tool-bag-config";
        cfgShortcutBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(cfgShortcutBtn, "gear", "CONFIGURE TOOL BOX");
        cfgShortcutBtn.addEventListener("click", () => {
          handle.close();
          requestLibraryTab("toolbox", { toolboxConfig: true });
          emitAppEvent("navigate", { page: "library" });
        });

        topRow.append(hintSpan, cfgShortcutBtn);
        bodyEl.appendChild(topRow);

        if (partition.bagModalEntries.length === 0) {
          const emptyBox = document.createElement("div");
          emptyBox.className = "tool-bag-empty-box";

          const emptyTitle = document.createElement("div");
          emptyTitle.className = "tool-bag-empty-title";
          setNonDanglingText(emptyTitle, "NO TOOLS IN YOUR BAG YET");

          const emptySub = document.createElement("div");
          emptySub.className = "tool-bag-empty-sub";
          setNonDanglingText(
            emptySub,
            "CONFIGURE YOUR TOOL BAR & TOOL BAG IN LIBRARY → TOOL BOX"
          );

          const openBoxBtn = document.createElement("button");
          openBoxBtn.type = "button";
          openBoxBtn.id = "btn-tool-bag-open-toolbox";
          openBoxBtn.className = "btn-primary";
          openBoxBtn.textContent = "OPEN TOOL BOX";
          openBoxBtn.addEventListener("click", () => {
            handle.close();
            requestLibraryTab("toolbox", { toolboxConfig: false });
            emitAppEvent("navigate", { page: "library" });
          });

          emptyBox.append(emptyTitle, emptySub, openBoxBtn);
          bodyEl.appendChild(emptyBox);
          return;
        }

        const grid = document.createElement("div");
        grid.className = "tool-bag-grid";

        for (const item of partition.bagModalEntries) {
          const entry = getToolRegistryEntry(item.id);
          if (!entry) continue;

          const tile = document.createElement("button");
          tile.type = "button";
          tile.className = "tool-bag-tile";
          tile.dataset.toolId = entry.id;
          tile.dataset.toolSource = item.source;
          tile.setAttribute("aria-label", `OPEN ${entry.label}`);

          const iconSpan = document.createElement("span");
          iconSpan.className = "tool-bag-tile-icon";
          iconSpan.appendChild(createUiIcon(entry.icon));
          tile.appendChild(iconSpan);

          const labelSpan = document.createElement("span");
          labelSpan.className = "tool-bag-tile-label";
          labelSpan.textContent = entry.label;
          tile.appendChild(labelSpan);

          if (item.source === "bar-overflow" && item.barRank !== undefined) {
            const badge = document.createElement("span");
            badge.className = "pill pill-amber tool-bag-overflow-tag";
            badge.textContent = `BAR #${item.barRank}`;
            tile.appendChild(badge);
          }

          tile.addEventListener("click", () => {
            // Close TOOL BAG first so Device Back / ✕ returns directly to AIRCRAFT OVERVIEW
            handle.close();
            void openToolModal(entry.id);
          });

          grid.appendChild(tile);
        }

        bodyEl.appendChild(grid);
      }
    });
  };

  bagBtn.addEventListener("click", openToolBagModal);

  let resizeObserver: ResizeObserver | null = null;
  const onViewportResize = (): void => {
    if (!cardEl.isConnected) {
      destroy();
      return;
    }
    refresh();
  };

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      onViewportResize();
    });
    resizeObserver.observe(cardEl);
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
      refresh();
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
