import {
  getToolLayout,
  getToolPlacement,
  setToolPlacement
} from "@entities/toolkit/store";
import {
  openToolModal,
  TOOL_REGISTRY
} from "@features/toolkit/registry";
import { renderToolboxConfigPane } from "@pages/library/toolbox-config";
import { createUiIcon, setDisclosureChevron } from "@shared/ui/icons";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export interface RenderToolboxTabOptions {
  readonly hostEl: HTMLElement;
  readonly isConfigMode: boolean;
  readonly isHiddenDrawerOpen: boolean;
  readonly onToggleConfigMode: () => void;
  readonly onToggleHiddenDrawer: () => void;
}

export function renderLibraryToolboxPane(
  opts: RenderToolboxTabOptions
): void {
  const layout = getToolLayout();

  // 1. Header Card: TOOL BOX Summary + CONFIG / DONE Button
  const headerCard = document.createElement("div");
  headerCard.className = "card toolbox-header-card";

  const headerRow = document.createElement("div");
  headerRow.className = "toolbox-header-row";
  headerRow.dataset.singleRow = "true";

  const metaWrap = document.createElement("div");
  metaWrap.className = "toolbox-header-meta";

  const titleEl = document.createElement("div");
  titleEl.className = "toolbox-header-title";
  titleEl.textContent = opts.isConfigMode
    ? "CONFIGURE TOOL BAR & BAG"
    : "OFFLINE MX TOOL BOX";

  const subEl = document.createElement("div");
  subEl.className = "toolbox-header-sub tabular-nums";
  setNonDanglingText(
    subEl,
    opts.isConfigMode
      ? "ASSIGN TOOLS TO BAR, BAG, BOX OR HIDE"
      : `${layout.barIds.length} IN BAR • ${layout.bagIds.length} IN BAG • 100% OFFLINE`
  );
  metaWrap.append(titleEl, subEl);

  const configBtn = document.createElement("button");
  configBtn.type = "button";
  configBtn.id = "btn-toolbox-config-toggle";
  configBtn.className = opts.isConfigMode ? "btn-primary" : "btn-secondary";
  configBtn.textContent = opts.isConfigMode ? "DONE" : "CONFIG";
  configBtn.setAttribute(
    "aria-label",
    opts.isConfigMode ? "FINISH TOOL BOX CONFIG" : "CONFIGURE TOOL BOX"
  );
  configBtn.addEventListener("click", opts.onToggleConfigMode);

  headerRow.append(metaWrap, configBtn);
  headerCard.appendChild(headerRow);
  opts.hostEl.appendChild(headerCard);

  if (opts.isConfigMode) {
    renderToolboxConfigPane(opts.hostEl);
    return;
  }

  // 2. Browse Mode: Active (Unhidden) Built-In Tool Cards
  const hiddenSet = new Set(layout.hiddenIds);
  const activeEntries = TOOL_REGISTRY.filter((e) => !hiddenSet.has(e.id));
  const hiddenEntries = TOOL_REGISTRY.filter((e) => hiddenSet.has(e.id));

  if (activeEntries.length === 0) {
    const emptyEl = document.createElement("div");
    emptyEl.className = "empty-note";
    setNonDanglingText(
      emptyEl,
      "ALL TOOLS ARE CURRENTLY HIDDEN • EXPAND HIDDEN TOOLS OR TAP CONFIG"
    );
    opts.hostEl.appendChild(emptyEl);
  } else {
    const grid = document.createElement("div");
    grid.className = "toolbox-grid";

    for (const entry of activeEntries) {
      const cardBtn = document.createElement("button");
      cardBtn.type = "button";
      cardBtn.className = "toolbox-tool-card";
      cardBtn.dataset.toolId = entry.id;
      cardBtn.setAttribute("aria-label", `OPEN ${entry.label} TOOL`);

      const iconWrap = document.createElement("span");
      iconWrap.className = "toolbox-tool-icon";
      iconWrap.appendChild(createUiIcon(entry.icon));

      const textCol = document.createElement("span");
      textCol.className = "toolbox-tool-text";

      const topRow = document.createElement("span");
      topRow.className = "toolbox-tool-top";

      const nameSpan = document.createElement("span");
      nameSpan.className = "toolbox-tool-name";
      nameSpan.textContent = entry.label;
      topRow.appendChild(nameSpan);

      const placement = getToolPlacement(entry.id, layout);
      if (placement === "bar") {
        const rank = layout.barIds.indexOf(entry.id) + 1;
        const pill = document.createElement("span");
        pill.className = "pill pill-amber tabular-nums";
        pill.textContent = `BAR #${rank}`;
        topRow.appendChild(pill);
      } else if (placement === "bag") {
        const pill = document.createElement("span");
        pill.className = "pill tabular-nums";
        pill.textContent = "BAG";
        topRow.appendChild(pill);
      }

      const purposeSpan = document.createElement("span");
      purposeSpan.className = "toolbox-tool-purpose";
      setNonDanglingText(purposeSpan, entry.purpose);

      textCol.append(topRow, purposeSpan);
      cardBtn.append(iconWrap, textCol);
      cardBtn.addEventListener("click", () => {
        void openToolModal(entry.id);
      });
      grid.appendChild(cardBtn);
    }

    opts.hostEl.appendChild(grid);
  }

  // 3. Bottom Collapsed HIDDEN TOOLS (N) Drawer
  if (hiddenEntries.length > 0) {
    const disclosure = document.createElement("div");
    disclosure.className = "toolbox-hidden-disclosure";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.id = "btn-toolbox-hidden-toggle";
    toggleBtn.className = "toolbox-hidden-toggle tabular-nums";
    toggleBtn.setAttribute("aria-expanded", String(opts.isHiddenDrawerOpen));

    const labelSpan = document.createElement("span");
    labelSpan.textContent = `HIDDEN TOOLS (${hiddenEntries.length})`;

    const chevSpan = document.createElement("span");
    setDisclosureChevron(chevSpan, opts.isHiddenDrawerOpen);

    toggleBtn.append(labelSpan, chevSpan);
    toggleBtn.addEventListener("click", opts.onToggleHiddenDrawer);
    disclosure.appendChild(toggleBtn);

    if (opts.isHiddenDrawerOpen) {
      const body = document.createElement("div");
      body.className = "toolbox-hidden-body";

      for (const entry of hiddenEntries) {
        const row = document.createElement("div");
        row.className = "toolbox-hidden-row";
        row.dataset.hiddenToolId = entry.id;

        const nameEl = document.createElement("span");
        nameEl.className = "toolbox-tool-name";
        nameEl.textContent = entry.label;

        const actions = document.createElement("div");
        actions.className = "toolbox-hidden-actions";
        actions.dataset.singleRow = "true";

        const launchBtn = document.createElement("button");
        launchBtn.type = "button";
        launchBtn.className = "btn-secondary btn-xs";
        launchBtn.textContent = "OPEN";
        launchBtn.setAttribute("aria-label", `OPEN ${entry.label}`);
        launchBtn.addEventListener("click", () => {
          void openToolModal(entry.id);
        });

        const restoreBtn = document.createElement("button");
        restoreBtn.type = "button";
        restoreBtn.className = "btn-primary btn-xs";
        restoreBtn.textContent = "RESTORE";
        restoreBtn.setAttribute(
          "aria-label",
          `RESTORE ${entry.label} TO TOOL BOX`
        );
        restoreBtn.addEventListener("click", () => {
          void setToolPlacement(entry.id, "box");
        });

        actions.append(launchBtn, restoreBtn);
        row.append(nameEl, actions);
        body.appendChild(row);
      }

      disclosure.appendChild(body);
    }

    opts.hostEl.appendChild(disclosure);
  }
}
