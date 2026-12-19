import {
  getToolLayout,
  getToolPlacement,
  MOBILE_PORTRAIT_MAX_BAR_SLOTS,
  setToolPlacement
} from "@entities/toolkit/store";
import { openToolModal, TOOL_REGISTRY } from "@features/toolkit/registry";
import { makeLibBtn, makeLibEl } from "@pages/library/doc-editor-modal";
import { orderToolsByBarRank, renderToolboxConfigPane } from "@pages/library/toolbox-config";
import { createUiIcon, setDisclosureChevron } from "@shared/ui/icons";
import { isCompactDisplayViewport, setNonDanglingText } from "@shared/ui/two-display-text";

export interface RenderToolboxTabOptions {
  readonly hostEl: HTMLElement;
  readonly isConfigMode: boolean;
  readonly isHiddenDrawerOpen: boolean;
  readonly onToggleConfigMode: () => void;
  readonly onToggleHiddenDrawer: () => void;
}

export function renderLibraryToolboxPane(opts: RenderToolboxTabOptions): void {
  const layout = getToolLayout();

  if (opts.isConfigMode) {
    const subviewBar = makeLibEl("div", "lib-subview-bar");
    subviewBar.dataset.singleRow = "true";

    const backBtn = makeLibBtn(
      "btn-secondary lib-subview-back-btn",
      "",
      opts.onToggleConfigMode,
      "btn-toolbox-config-back"
    );
    backBtn.setAttribute("aria-label", "BACK TO TOOL BOX");
    backBtn.append(createUiIcon("arrowLeft"), makeLibEl("span", undefined, "TOOL BOX"));

    const doneBtn = makeLibBtn(
      "btn-secondary lib-subview-add-btn",
      "DONE",
      opts.onToggleConfigMode,
      "btn-toolbox-config-toggle"
    );
    doneBtn.setAttribute("aria-label", "FINISH TOOL BOX CONFIG");

    subviewBar.append(backBtn, makeLibEl("h2", "lib-subview-title", "CONFIG"), doneBtn);
    opts.hostEl.appendChild(subviewBar);
    renderToolboxConfigPane(opts.hostEl);
    return;
  }

  const isCompact = isCompactDisplayViewport();
  const effectiveBarCount = isCompact
    ? Math.min(layout.barIds.length, MOBILE_PORTRAIT_MAX_BAR_SLOTS)
    : layout.barIds.length;
  const effectiveBagCount =
    layout.bagIds.length + Math.max(0, layout.barIds.length - effectiveBarCount);

  const headerCard = makeLibEl("div", "toolbox-header-card");
  const headerRow = makeLibEl("div", "toolbox-header-row");
  headerRow.dataset.singleRow = "true";

  const metaWrap = makeLibEl("div", "toolbox-header-meta");
  const subEl = makeLibEl("div", "toolbox-header-sub tabular-nums");
  setNonDanglingText(
    subEl,
    `${effectiveBarCount} IN BAR • ${effectiveBagCount} IN BAG • 100% OFFLINE`
  );
  metaWrap.append(makeLibEl("div", "toolbox-header-title", "OFFLINE MX TOOL BOX"), subEl);

  const configBtn = makeLibBtn(
    "btn-secondary",
    "CONFIG",
    opts.onToggleConfigMode,
    "btn-toolbox-config-toggle"
  );
  configBtn.setAttribute("aria-label", "CONFIGURE TOOL BOX");

  headerRow.append(metaWrap, configBtn);
  headerCard.appendChild(headerRow);
  opts.hostEl.appendChild(headerCard);

  const hiddenSet = new Set(layout.hiddenIds);
  const activeEntries = orderToolsByBarRank(
    TOOL_REGISTRY.filter((e) => !hiddenSet.has(e.id)),
    layout
  );
  const hiddenEntries = TOOL_REGISTRY.filter((e) => hiddenSet.has(e.id));

  if (activeEntries.length === 0) {
    const emptyEl = makeLibEl("div", "empty-note");
    setNonDanglingText(
      emptyEl,
      "ALL TOOLS ARE CURRENTLY HIDDEN • EXPAND HIDDEN TOOLS OR TAP CONFIG"
    );
    opts.hostEl.appendChild(emptyEl);
  } else {
    const grid = makeLibEl("div", "toolbox-grid");
    for (const entry of activeEntries) {
      const cardBtn = makeLibBtn("toolbox-tool-card", "", () => {
        void openToolModal(entry.id);
      });
      cardBtn.dataset.toolId = entry.id;
      cardBtn.setAttribute("aria-label", `OPEN ${entry.label} TOOL`);

      const iconWrap = makeLibEl("span", "toolbox-tool-icon");
      iconWrap.appendChild(createUiIcon(entry.icon));

      const textCol = makeLibEl("span", "toolbox-tool-text");
      const topRow = makeLibEl("span", "toolbox-tool-top");
      topRow.appendChild(makeLibEl("span", "toolbox-tool-name", entry.label));

      const placement = getToolPlacement(entry.id, layout);
      if (placement === "bar" || placement === "bag") {
        const rank = layout.barIds.indexOf(entry.id) + 1;
        const txt =
          placement === "bag"
            ? "BAG"
            : isCompact && rank > MOBILE_PORTRAIT_MAX_BAR_SLOTS
              ? `BAG • BAR #${rank}`
              : `BAR #${rank}`;
        topRow.appendChild(makeLibEl("span", "toolbox-placement-tag tabular-nums", txt));
      }

      const purposeSpan = makeLibEl("span", "toolbox-tool-purpose");
      setNonDanglingText(purposeSpan, entry.purpose);
      textCol.append(topRow, purposeSpan);
      cardBtn.append(iconWrap, textCol);
      grid.appendChild(cardBtn);
    }
    opts.hostEl.appendChild(grid);
  }

  if (hiddenEntries.length > 0) {
    const disclosure = makeLibEl("div", "toolbox-hidden-disclosure");
    const toggleBtn = makeLibBtn(
      "toolbox-hidden-toggle tabular-nums",
      "",
      opts.onToggleHiddenDrawer,
      "btn-toolbox-hidden-toggle"
    );
    toggleBtn.setAttribute("aria-expanded", String(opts.isHiddenDrawerOpen));
    const chevSpan = makeLibEl("span");
    setDisclosureChevron(chevSpan, opts.isHiddenDrawerOpen);
    toggleBtn.append(
      makeLibEl("span", undefined, `HIDDEN TOOLS (${hiddenEntries.length})`),
      chevSpan
    );
    disclosure.appendChild(toggleBtn);

    if (opts.isHiddenDrawerOpen) {
      const body = makeLibEl("div", "toolbox-hidden-body");
      for (const entry of hiddenEntries) {
        const row = makeLibEl("div", "toolbox-hidden-row");
        row.dataset.hiddenToolId = entry.id;
        const actions = makeLibEl("div", "toolbox-hidden-actions");
        actions.dataset.singleRow = "true";

        const launchBtn = makeLibBtn("btn-secondary btn-xs", "OPEN", () => {
          void openToolModal(entry.id);
        });
        launchBtn.setAttribute("aria-label", `OPEN ${entry.label}`);

        const restoreBtn = makeLibBtn("btn-primary btn-xs", "RESTORE", () => {
          void setToolPlacement(entry.id, "box");
        });
        restoreBtn.setAttribute("aria-label", `RESTORE ${entry.label} TO TOOL BOX`);

        actions.append(launchBtn, restoreBtn);
        row.append(makeLibEl("span", "toolbox-tool-name", entry.label), actions);
        body.appendChild(row);
      }
      disclosure.appendChild(body);
    }
    opts.hostEl.appendChild(disclosure);
  }
}
