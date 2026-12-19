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
  type ToolLayoutSnapshot,
  type ToolPlacement
} from "@entities/toolkit/store";
import { tagOptionalWorkTipBlock } from "@entities/profile/work-tips";
import { TOOL_REGISTRY } from "@features/toolkit/registry";
import { makeLibBtn, makeLibEl } from "@pages/library/doc-editor-modal";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";
import { showGlobalUndoToast } from "@shared/ui/undo-toast";

const PLACEMENTS: readonly ToolPlacement[] = ["bar", "bag", "box", "hide"];

const barRank = (id: ToolId, barIds: readonly ToolId[]): number => {
  const idx = barIds.indexOf(id);
  return idx < 0 ? 99 : idx;
};

export function orderToolsByBarRank<T extends { readonly id: ToolId }>(
  entries: readonly T[],
  layout: ToolLayoutSnapshot
): T[] {
  return [...entries].sort((a, b) => barRank(a.id, layout.barIds) - barRank(b.id, layout.barIds));
}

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

  const orderedEntries = orderToolsByBarRank(TOOL_REGISTRY, layout);
  const cfgList = makeLibEl("div", "toolbox-cfg-list");
  for (const entry of orderedEntries) {
    const currentPlacement = getToolPlacement(entry.id, layout);
    const barIdx = currentPlacement === "bar" ? layout.barIds.indexOf(entry.id) : -1;
    const isBar = barIdx !== -1;

    const row = makeLibEl("div", "toolbox-cfg-row");
    row.dataset.cfgToolId = entry.id;
    if (isBar) {
      row.dataset.barOrderToolId = entry.id;
    }

    const topLine = makeLibEl("div", "toolbox-cfg-top");
    const info = makeLibEl("div", "toolbox-cfg-info");
    const iconWrap = makeLibEl("span", "toolbox-tool-icon");
    iconWrap.appendChild(createUiIcon(entry.icon));

    const textCol = makeLibEl("div", "toolbox-tool-text");
    const titleLine = makeLibEl("div", "toolbox-order-title-line");
    if (isBar) {
      titleLine.appendChild(makeLibEl("span", "toolbox-rank-num", `#${barIdx + 1}`));
    }
    titleLine.appendChild(makeLibEl("span", "toolbox-tool-name", entry.label));
    textCol.appendChild(titleLine);

    if (isBar && barIdx < MOBILE_PORTRAIT_MAX_BAR_SLOTS) {
      textCol.appendChild(makeLibEl("span", "toolbox-mobile-badge", "COMPACT BAR"));
    }

    const purposeEl = makeLibEl("div", "toolbox-tool-purpose");
    setNonDanglingText(purposeEl, entry.purpose);
    textCol.appendChild(purposeEl);
    info.append(iconWrap, textCol);
    topLine.appendChild(info);

    if (isBar) {
      const arrows = makeLibEl("div", "toolbox-order-arrows");
      arrows.dataset.singleRow = "true";
      arrows.append(
        mkArrowBtn(
          barIdx === 0,
          "chevronUp",
          `MOVE ${entry.label} HIGHER IN TOOL BAR`,
          -1,
          entry.id
        ),
        mkArrowBtn(
          barIdx === layout.barIds.length - 1,
          "chevronDown",
          `MOVE ${entry.label} LOWER IN TOOL BAR`,
          1,
          entry.id
        )
      );
      topLine.appendChild(arrows);
    }

    const segBar = makeLibEl("div", "toolbox-seg-4");
    segBar.dataset.singleRow = "true";
    segBar.setAttribute("role", "group");
    segBar.setAttribute("aria-label", `${entry.label} PLACEMENT`);

    for (const val of PLACEMENTS) {
      const lbl = val.toUpperCase();
      const isActive = currentPlacement === val;
      const btn = makeLibBtn(isActive ? "toolbox-seg-btn active" : "toolbox-seg-btn", lbl, () => {
        if (currentPlacement !== val) void setToolPlacement(entry.id, val);
      });
      btn.dataset.placement = val;
      btn.setAttribute("aria-pressed", String(isActive));
      btn.setAttribute("aria-label", `ASSIGN ${entry.label} TO ${lbl}`);
      segBar.appendChild(btn);
    }

    row.append(topLine, segBar);
    cfgList.appendChild(row);
  }

  hostEl.append(orderCard, cfgList);
}
