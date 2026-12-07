import {
  getToolLayout,
  getToolPlacement,
  isToolLayoutDefault,
  MOBILE_PORTRAIT_MAX_BAR_SLOTS,
  moveToolInBarOrder,
  resetToolLayoutToDefaults,
  setToolPlacement,
  type ToolPlacement
} from "@entities/toolkit/store";
import {
  getToolRegistryEntry,
  TOOL_REGISTRY
} from "@features/toolkit/registry";
import { createUiIcon } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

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

  // 1. Numbered TOOL BAR ORDER Priority Strip + RESET DEFAULTS
  const orderCard = document.createElement("div");
  orderCard.className = "card toolbox-order-card";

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
    "#1–#3 SHOW ON MOBILE PORTRAIT • WIDE SCREENS FIT MORE & OVERFLOW TO TOOL BAG"
  );
  orderTitleWrap.append(orderTitle, orderSub);

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.id = "btn-toolbox-reset-defaults";
  resetBtn.className = "btn-danger-sm";
  resetBtn.textContent = "RESET DEFAULTS";
  resetBtn.addEventListener("click", () => {
    void (async () => {
      if (isToolLayoutDefault(getToolLayout())) {
        showToast("TOOL BOX ALREADY AT DEFAULT LAYOUT", "info");
        return;
      }
      const confirmed = await openConfirmModal({
        message: "RESET TOOL BAR, TOOL BAG & HIDDEN TOOLS TO DEFAULT?",
        confirmLabel: "RESET",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!confirmed) return;
      await resetToolLayoutToDefaults();
      showToast("TOOL BOX LAYOUT RESET TO DEFAULTS", "success");
    })();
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

      const rankSpan = document.createElement("span");
      rankSpan.className = "toolbox-rank-num";
      rankSpan.textContent = `#${idx + 1}`;

      const nameSpan = document.createElement("span");
      nameSpan.className = "toolbox-tool-name";
      nameSpan.textContent = entry.label;

      left.append(rankSpan, nameSpan);

      if (idx < MOBILE_PORTRAIT_MAX_BAR_SLOTS) {
        const mobileBadge = document.createElement("span");
        mobileBadge.className = "pill pill-amber toolbox-mobile-badge";
        mobileBadge.textContent = "MOBILE BAR";
        left.appendChild(mobileBadge);
      }

      const arrows = document.createElement("div");
      arrows.className = "toolbox-order-arrows";
      arrows.dataset.singleRow = "true";

      const leftBtn = document.createElement("button");
      leftBtn.type = "button";
      leftBtn.className = "btn-secondary btn-icon-sq";
      leftBtn.textContent = "◀";
      leftBtn.disabled = idx === 0;
      leftBtn.title = `MOVE ${entry.label} HIGHER IN TOOL BAR`;
      leftBtn.setAttribute(
        "aria-label",
        `MOVE ${entry.label} HIGHER IN TOOL BAR`
      );
      leftBtn.addEventListener("click", () => {
        void moveToolInBarOrder(entry.id, -1);
      });

      const rightBtn = document.createElement("button");
      rightBtn.type = "button";
      rightBtn.className = "btn-secondary btn-icon-sq";
      rightBtn.textContent = "▶";
      rightBtn.disabled = idx === layout.barIds.length - 1;
      rightBtn.title = `MOVE ${entry.label} LOWER IN TOOL BAR`;
      rightBtn.setAttribute(
        "aria-label",
        `MOVE ${entry.label} LOWER IN TOOL BAR`
      );
      rightBtn.addEventListener("click", () => {
        void moveToolInBarOrder(entry.id, 1);
      });

      arrows.append(leftBtn, rightBtn);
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
