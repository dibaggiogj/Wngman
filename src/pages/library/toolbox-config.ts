import {
  exportToolLayoutSnapshot,
  getToolLayout,
  getToolPlacement,
  importToolLayoutSnapshot,
  isToolLayoutDefault,
  MOBILE_PORTRAIT_MAX_BAR_SLOTS,
  moveToolInBarOrder,
  resetToolLayoutToDefaults,
  setToolPlacement,
  type ToolPlacement
} from "@entities/toolkit/store";
import { tagOptionalWorkTipBlock } from "@entities/profile/work-tips";
import {
  getToolRegistryEntry,
  TOOL_REGISTRY
} from "@features/toolkit/registry";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

const PLACEMENT_OPTIONS: readonly {
  readonly value: ToolPlacement;
  readonly label: string;
}[] = [
  { value: "bar", label: "BAR" },
  { value: "bag", label: "BAG" },
  { value: "box", label: "BOX" },
  { value: "hide", label: "HIDE" }
];

export function renderToolboxConfigPane(hostEl: HTMLElement): void {
  const layout = getToolLayout();

  // 1. Numbered TOOL BAR ORDER Priority Strip + RESET DEFAULTS (G-5 Flat Hairline Section)
  const orderCard = document.createElement("div");
  orderCard.className = "toolbox-order-card";

  const orderHead = document.createElement("div");
  orderHead.className = "toolbox-order-head";

  const orderTitleWrap = document.createElement("div");
  orderTitleWrap.className = "toolbox-header-meta";

  const orderTitle = document.createElement("div");
  orderTitle.className = "toolbox-header-title";
  orderTitle.textContent = "TOOL BAR ORDER";

  const orderSub = document.createElement("div");
  orderSub.className = "toolbox-header-sub";
  setNonDanglingText(
    orderSub,
    "#1–#3 SHOW IN COMPACT MODE • WIDE SCREENS FIT MORE & OVERFLOW TO TOOL BAG"
  );
  tagOptionalWorkTipBlock(orderSub);
  orderTitleWrap.append(orderTitle, orderSub);

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.id = "btn-toolbox-reset-defaults";
  resetBtn.className = "btn-secondary btn-xs toolbox-reset-hold-btn";
  const resetHoldFill = document.createElement("span");
  resetHoldFill.className = "toolbox-reset-hold-fill";
  resetHoldFill.setAttribute("aria-hidden", "true");
  const resetHoldLabel = document.createElement("span");
  resetHoldLabel.className = "toolbox-reset-hold-label";
  resetHoldLabel.textContent = "RESET DEFAULTS";
  resetBtn.append(resetHoldFill, resetHoldLabel);

  bindHoldAction({
    button: resetBtn,
    holdMs: HOLD_CONFIRM_MS,
    fillEl: resetHoldFill,
    canStart: () => {
      if (isToolLayoutDefault(getToolLayout())) {
        showToast("TOOL BOX ALREADY AT DEFAULT LAYOUT", "info");
        return false;
      }
      return true;
    },
    onShortRelease: () => {
      showToast("PRESS & HOLD TO RESET", "info");
    },
    onComplete: () => {
      const previousSnapshot = exportToolLayoutSnapshot();
      void resetToolLayoutToDefaults().then(() => {
        showGlobalUndoToast({
          actionLabel: "RESETTING",
          itemTitle: "TOOL BOX LAYOUT",
          onCommit: () => {},
          onUndo: async () => {
            await importToolLayoutSnapshot(previousSnapshot);
          }
        });
      });
    }
  });

  orderHead.append(orderTitleWrap, resetBtn);
  orderCard.appendChild(orderHead);

  if (layout.barIds.length === 0) {
    const emptyOrder = document.createElement("div");
    emptyOrder.className = "empty-note";
    setNonDanglingText(
      emptyOrder,
      "NO TOOLS ASSIGNED TO BAR YET • TAP BAR ON ANY TOOL BELOW TO PIN IT"
    );
    orderCard.appendChild(emptyOrder);
  } else {
    const orderList = document.createElement("div");
    orderList.className = "toolbox-order-list";

    layout.barIds.forEach((toolId, idx) => {
      const entry = getToolRegistryEntry(toolId);
      if (!entry) return;

      const row = document.createElement("div");
      row.className = "toolbox-order-item";
      row.dataset.barOrderToolId = entry.id;

      const left = document.createElement("div");
      left.className = "toolbox-order-left";

      const titleLine = document.createElement("div");
      titleLine.className = "toolbox-order-title-line";

      const rankSpan = document.createElement("span");
      rankSpan.className = "toolbox-rank-num";
      rankSpan.textContent = `#${idx + 1}`;

      const nameSpan = document.createElement("span");
      nameSpan.className = "toolbox-tool-name";
      nameSpan.textContent = entry.label;

      titleLine.append(rankSpan, nameSpan);
      left.appendChild(titleLine);

      if (idx < MOBILE_PORTRAIT_MAX_BAR_SLOTS) {
        const mobileBadge = document.createElement("span");
        mobileBadge.className = "toolbox-mobile-badge";
        mobileBadge.textContent = "COMPACT BAR";
        left.appendChild(mobileBadge);
      }

      const arrows = document.createElement("div");
      arrows.className = "toolbox-order-arrows";
      arrows.dataset.singleRow = "true";

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className =
        idx === 0
          ? "btn-secondary btn-icon-sq is-boundary-hidden"
          : "btn-secondary btn-icon-sq";
      setButtonIcon(
        upBtn,
        "chevronUp",
        `MOVE ${entry.label} HIGHER IN TOOL BAR`
      );
      if (idx === 0) {
        upBtn.disabled = true;
        upBtn.tabIndex = -1;
        upBtn.setAttribute("aria-hidden", "true");
      }
      upBtn.addEventListener("click", () => {
        void moveToolInBarOrder(entry.id, -1);
      });

      const isLast = idx === layout.barIds.length - 1;
      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = isLast
        ? "btn-secondary btn-icon-sq is-boundary-hidden"
        : "btn-secondary btn-icon-sq";
      setButtonIcon(
        downBtn,
        "chevronDown",
        `MOVE ${entry.label} LOWER IN TOOL BAR`
      );
      if (isLast) {
        downBtn.disabled = true;
        downBtn.tabIndex = -1;
        downBtn.setAttribute("aria-hidden", "true");
      }
      downBtn.addEventListener("click", () => {
        void moveToolInBarOrder(entry.id, 1);
      });

      arrows.append(upBtn, downBtn);
      row.append(left, arrows);
      orderList.appendChild(row);
    });

    orderCard.appendChild(orderList);
  }

  // 2. Per-Tool 4-Option Segmented Assignment Rows (BAR | BAG | BOX | HIDE)
  const cfgList = document.createElement("div");
  cfgList.className = "toolbox-cfg-list";

  for (const entry of TOOL_REGISTRY) {
    const currentPlacement = getToolPlacement(entry.id, layout);

    const row = document.createElement("div");
    row.className = "toolbox-cfg-row";
    row.dataset.cfgToolId = entry.id;

    const info = document.createElement("div");
    info.className = "toolbox-cfg-info";

    const iconWrap = document.createElement("span");
    iconWrap.className = "toolbox-tool-icon";
    iconWrap.appendChild(createUiIcon(entry.icon));

    const textCol = document.createElement("div");
    textCol.className = "toolbox-tool-text";

    const nameEl = document.createElement("div");
    nameEl.className = "toolbox-tool-name";
    nameEl.textContent = entry.label;

    const purposeEl = document.createElement("div");
    purposeEl.className = "toolbox-tool-purpose";
    setNonDanglingText(purposeEl, entry.purpose);

    textCol.append(nameEl, purposeEl);
    info.append(iconWrap, textCol);

    const segBar = document.createElement("div");
    segBar.className = "toolbox-seg-4";
    segBar.dataset.singleRow = "true";
    segBar.setAttribute("role", "group");
    segBar.setAttribute("aria-label", `${entry.label} PLACEMENT`);

    for (const opt of PLACEMENT_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = currentPlacement === opt.value;
      btn.className = isActive ? "toolbox-seg-btn active" : "toolbox-seg-btn";
      btn.textContent = opt.label;
      btn.dataset.placement = opt.value;
      btn.setAttribute("aria-pressed", String(isActive));
      btn.setAttribute("aria-label", `ASSIGN ${entry.label} TO ${opt.label}`);
      btn.addEventListener("click", () => {
        if (currentPlacement === opt.value) return;
        void setToolPlacement(entry.id, opt.value);
      });
      segBar.appendChild(btn);
    }

    row.append(info, segBar);
    cfgList.appendChild(row);
  }

  hostEl.append(orderCard, cfgList);
}
