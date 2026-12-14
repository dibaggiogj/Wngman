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
  type ToolId,
  type ToolPlacement
} from "@entities/toolkit/store";
import { tagOptionalWorkTipBlock } from "@entities/profile/work-tips";
import {
  getToolRegistryEntry,
  TOOL_REGISTRY
} from "@features/toolkit/registry";
import { makeLibBtn, makeLibEl } from "@pages/library/doc-editor-modal";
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

  const orderCard = makeLibEl("div", "toolbox-order-card");
  const orderHead = makeLibEl("div", "toolbox-order-head");
  const orderTitleWrap = makeLibEl("div", "toolbox-header-meta");
  const orderSub = makeLibEl("div", "toolbox-header-sub");
  setNonDanglingText(
    orderSub,
    "#1–#3 SHOW IN COMPACT MODE • WIDE SCREENS FIT MORE & OVERFLOW TO TOOL BAG"
  );
  tagOptionalWorkTipBlock(orderSub);
  orderTitleWrap.append(makeLibEl("div", "toolbox-header-title", "TOOL BAR ORDER"), orderSub);

  const resetBtn = makeLibBtn(
    "btn-secondary btn-xs toolbox-reset-hold-btn",
    "",
    undefined,
    "btn-toolbox-reset-defaults"
  );
  const resetHoldFill = makeLibEl("span", "toolbox-reset-hold-fill");
  resetHoldFill.setAttribute("aria-hidden", "true");
  resetBtn.append(resetHoldFill, makeLibEl("span", "toolbox-reset-hold-label", "RESET DEFAULTS"));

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
    onShortRelease: () => showToast("PRESS & HOLD TO RESET", "info"),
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
    const emptyOrder = makeLibEl("div", "empty-note");
    setNonDanglingText(
      emptyOrder,
      "NO TOOLS ASSIGNED TO BAR YET • TAP BAR ON ANY TOOL BELOW TO PIN IT"
    );
    orderCard.appendChild(emptyOrder);
  } else {
    const orderList = makeLibEl("div", "toolbox-order-list");
    const mkArrowBtn = (
      isBound: boolean,
      icon: "chevronUp" | "chevronDown",
      aria: string,
      delta: -1 | 1,
      toolId: ToolId
    ): HTMLButtonElement => {
      const b = makeLibBtn(
        isBound ? "btn-secondary btn-icon-sq is-boundary-hidden" : "btn-secondary btn-icon-sq",
        "",
        () => {
          void moveToolInBarOrder(toolId, delta);
        }
      );
      setButtonIcon(b, icon, aria);
      if (isBound) {
        b.disabled = true;
        b.tabIndex = -1;
        b.setAttribute("aria-hidden", "true");
      }
      return b;
    };

    layout.barIds.forEach((toolId, idx) => {
      const entry = getToolRegistryEntry(toolId);
      if (!entry) return;
      const row = makeLibEl("div", "toolbox-order-item");
      row.dataset.barOrderToolId = entry.id;

      const left = makeLibEl("div", "toolbox-order-left");
      const titleLine = makeLibEl("div", "toolbox-order-title-line");
      titleLine.append(
        makeLibEl("span", "toolbox-rank-num", `#${idx + 1}`),
        makeLibEl("span", "toolbox-tool-name", entry.label)
      );
      left.appendChild(titleLine);
      if (idx < MOBILE_PORTRAIT_MAX_BAR_SLOTS) {
        left.appendChild(makeLibEl("span", "toolbox-mobile-badge", "COMPACT BAR"));
      }

      const arrows = makeLibEl("div", "toolbox-order-arrows");
      arrows.dataset.singleRow = "true";
      arrows.append(
        mkArrowBtn(idx === 0, "chevronUp", `MOVE ${entry.label} HIGHER IN TOOL BAR`, -1, entry.id),
        mkArrowBtn(
          idx === layout.barIds.length - 1,
          "chevronDown",
          `MOVE ${entry.label} LOWER IN TOOL BAR`,
          1,
          entry.id
        )
      );
      row.append(left, arrows);
      orderList.appendChild(row);
    });
    orderCard.appendChild(orderList);
  }

  const cfgList = makeLibEl("div", "toolbox-cfg-list");
  for (const entry of TOOL_REGISTRY) {
    const currentPlacement = getToolPlacement(entry.id, layout);
    const row = makeLibEl("div", "toolbox-cfg-row");
    row.dataset.cfgToolId = entry.id;

    const info = makeLibEl("div", "toolbox-cfg-info");
    const iconWrap = makeLibEl("span", "toolbox-tool-icon");
    iconWrap.appendChild(createUiIcon(entry.icon));

    const textCol = makeLibEl("div", "toolbox-tool-text");
    const purposeEl = makeLibEl("div", "toolbox-tool-purpose");
    setNonDanglingText(purposeEl, entry.purpose);
    textCol.append(makeLibEl("div", "toolbox-tool-name", entry.label), purposeEl);
    info.append(iconWrap, textCol);

    const segBar = makeLibEl("div", "toolbox-seg-4");
    segBar.dataset.singleRow = "true";
    segBar.setAttribute("role", "group");
    segBar.setAttribute("aria-label", `${entry.label} PLACEMENT`);

    for (const opt of PLACEMENT_OPTIONS) {
      const isActive = currentPlacement === opt.value;
      const btn = makeLibBtn(
        isActive ? "toolbox-seg-btn active" : "toolbox-seg-btn",
        opt.label,
        () => {
          if (currentPlacement === opt.value) return;
          void setToolPlacement(entry.id, opt.value);
        }
      );
      btn.dataset.placement = opt.value;
      btn.setAttribute("aria-pressed", String(isActive));
      btn.setAttribute("aria-label", `ASSIGN ${entry.label} TO ${opt.label}`);
      segBar.appendChild(btn);
    }

    row.append(info, segBar);
    cfgList.appendChild(row);
  }

  hostEl.append(orderCard, cfgList);
}
