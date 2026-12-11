import {
  createEtopsSignificantTagEl,
  isLotoItemEtopsSignificant,
  stripInternalLotoCustomEntries
} from "@entities/aircraft/etops-significant";
import {
  formatPassiveAttribution,
  type AircraftLotoItem,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import {
  stageAircraftLotoDeleteWithUndo,
  toggleAircraftLotoItem
} from "@entities/aircraft/store";
import {
  resolveStructuredCbFields,
  type LotoFormatColumnDef,
  type LotoFormatProfile,
  type ResolvedCbCoordinates
} from "@entities/loto-config/oem-formats";
import { getActiveFormatForFleet } from "@entities/loto-config/store";
import { isCrewUnlocked } from "@entities/profile/store";
import { setNonDanglingText } from "@shared/ui/two-display-text";

function getVisibleColumns(
  format: LotoFormatProfile
): LotoFormatColumnDef[] {
  const cols = format.columns.filter((c) => {
    if (c.role === "panel" && format.layoutMode === "panel_grouped") return false;
    return true;
  });

  if (cols.length === 0) {
    return [{ role: "name", header: "NAME" }];
  }
  if (!cols.some((c) => c.role === "name")) {
    return [...cols, { role: "name", header: "NAME" }];
  }
  return cols;
}

function buildCbGridTemplate(cols: readonly LotoFormatColumnDef[]): string {
  return cols
    .map((col) => {
      switch (col.role) {
        case "row":
          return "minmax(22px, 0.34fr)";
        case "col":
          return "minmax(24px, 0.38fr)";
        case "grid":
          return "minmax(32px, 0.54fr)";
        case "panel":
          return "minmax(38px, 0.72fr)";
        case "name":
        default:
          return "minmax(0, 2.3fr)";
      }
    })
    .join(" ");
}

function resolveCellText(
  col: LotoFormatColumnDef,
  item: AircraftLotoItem,
  coords: ResolvedCbCoordinates,
  hasBothRowAndColCols: boolean,
  hasSeparateGridCol: boolean
): { readonly text: string; readonly muted: boolean } {
  switch (col.role) {
    case "panel": {
      const val = hasSeparateGridCol
        ? coords.panel || item.location || "GENERAL"
        : coords.canonicalLocation || item.location || "GENERAL";
      return { text: val, muted: false };
    }
    case "row": {
      if (coords.gridRow) return { text: coords.gridRow, muted: false };
      if (!hasBothRowAndColCols && coords.gridLoc) {
        return { text: coords.gridLoc, muted: false };
      }
      if (coords.gridLoc && !coords.gridCol) {
        return { text: coords.gridLoc, muted: false };
      }
      return { text: "—", muted: true };
    }
    case "col": {
      if (coords.gridCol) return { text: coords.gridCol, muted: false };
      return { text: "—", muted: true };
    }
    case "grid": {
      if (coords.gridLoc) return { text: coords.gridLoc, muted: false };
      return { text: "—", muted: true };
    }
    case "name":
    default: {
      return { text: item.description || item.location || "C/B", muted: false };
    }
  }
}

function buildTableColumnHeaderStrip(
  cols: readonly LotoFormatColumnDef[],
  gridTemplate: string
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "cb-table-head-wrap";

  const delSpacer = document.createElement("div");
  delSpacer.className = "cb-head-del-spacer";
  delSpacer.setAttribute("aria-hidden", "true");

  const headInner = document.createElement("div");
  headInner.className = "cb-table-head-inner";

  const headGrid = document.createElement("div");
  headGrid.className = "cb-table-head-grid";
  headGrid.style.gridTemplateColumns = gridTemplate;

  for (const col of cols) {
    const span = document.createElement("span");
    span.className =
      col.role === "name" ? "cb-head-cell cb-head-name" : "cb-head-cell";
    span.textContent = col.header;
    headGrid.appendChild(span);
  }

  const stateHdr = document.createElement("span");
  stateHdr.className = "cb-head-cell cb-head-state";
  stateHdr.textContent = "STATE";

  headInner.append(headGrid, stateHdr);
  wrap.append(delSpacer, headInner);
  return wrap;
}

function buildCbDataRow(
  aircraftId: string,
  item: AircraftLotoItem,
  coords: ResolvedCbCoordinates,
  cols: readonly LotoFormatColumnDef[],
  gridTemplate: string,
  crewUnlocked: boolean,
  aircraftIsEtops: boolean
): HTMLElement {
  const rowWrap = document.createElement("div");
  rowWrap.className = "loto-row-wrap cb-row-wrap";

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "loto-del-x";
  delBtn.title = "DELETE MISTAKEN C/B ITEM";
  delBtn.setAttribute("aria-label", `DELETE ${item.location} ${item.description}`);
  delBtn.textContent = "✕";
  delBtn.addEventListener("click", (ev: MouseEvent) => {
    ev.stopPropagation();
    void stageAircraftLotoDeleteWithUndo(aircraftId, item.id);
  });

  const rowBtn = document.createElement("button");
  rowBtn.type = "button";
  rowBtn.className = item.done ? "loto-card cb-row-btn done" : "loto-card cb-row-btn";

  const topWrap = document.createElement("div");
  topWrap.className = "cb-row-top-wrap";

  const mainGrid = document.createElement("div");
  mainGrid.className = "cb-row-main-grid";
  mainGrid.style.gridTemplateColumns = gridTemplate;

  const hasBothRowAndColCols =
    cols.some((c) => c.role === "row") && cols.some((c) => c.role === "col");
  const hasSeparateGridCol = cols.some(
    (c) => c.role === "grid" || c.role === "row" || c.role === "col"
  );

  for (const col of cols) {
    const cell = document.createElement("span");
    const resolved = resolveCellText(
      col,
      item,
      coords,
      hasBothRowAndColCols,
      hasSeparateGridCol
    );
    const classes = ["cb-cell"];
    if (col.role === "name") classes.push("cb-cell-name");
    else classes.push("cb-cell-code");
    if (resolved.muted) classes.push("cb-cell-muted");
    cell.className = classes.join(" ");
    cell.textContent = resolved.text;
    mainGrid.appendChild(cell);
  }

  const stateSlot = document.createElement("span");
  stateSlot.className = "cb-state-slot cb-state-desktop";
  const stateBadgeDesktop = document.createElement("span");
  stateBadgeDesktop.className = item.done
    ? "loto-state-badge verified"
    : "loto-state-badge open";
  stateBadgeDesktop.textContent = item.done ? "VERIFIED" : "OPEN";
  stateSlot.appendChild(stateBadgeDesktop);

  topWrap.append(mainGrid, stateSlot);
  rowBtn.appendChild(topWrap);

  const customEntries = stripInternalLotoCustomEntries(item.custom);
  const showItemEtopsSig =
    !item.done && aircraftIsEtops && isLotoItemEtopsSignificant(item);
  if (customEntries.length > 0 || showItemEtopsSig) {
    const tagsRow = document.createElement("div");
    tagsRow.className = "loto-custom-tags";
    if (showItemEtopsSig) {
      tagsRow.appendChild(createEtopsSignificantTagEl());
    }
    for (const [label, val] of customEntries) {
      const tag = document.createElement("span");
      tag.className = "loto-custom-tag";
      tag.textContent = `${label}: ${val}`;
      tagsRow.appendChild(tag);
    }
    rowBtn.appendChild(tagsRow);
  }

  const stamp = formatPassiveAttribution(item, { allowCrewName: crewUnlocked });
  const footerRow = document.createElement("div");
  footerRow.className = stamp ? "cb-row-footer" : "cb-row-footer is-stamp-empty";

  const metaLine = document.createElement("span");
  metaLine.className = "item-passive-stamp cb-row-meta slashed-nums";
  metaLine.textContent = stamp;
  if (stamp) {
    metaLine.title = stamp;
  }

  const stateBadgeMobile = document.createElement("span");
  stateBadgeMobile.className = item.done
    ? "loto-state-badge verified cb-state-mobile"
    : "loto-state-badge open cb-state-mobile";
  stateBadgeMobile.textContent = item.done ? "VERIFIED" : "OPEN";

  footerRow.append(metaLine, stateBadgeMobile);
  rowBtn.appendChild(footerRow);

  rowBtn.addEventListener("click", () => {
    void toggleAircraftLotoItem(aircraftId, item.id);
  });

  rowWrap.append(delBtn, rowBtn);
  return rowWrap;
}

export function renderTaskCardCbSection(
  ac: Pick<AircraftTabRecord, "id" | "fleet"> & {
    readonly etops?: boolean;
  },
  cbItems: readonly AircraftLotoItem[],
  _tz?: string
): HTMLElement {
  const crewUnlocked = isCrewUnlocked();
  const aircraftIsEtops = Boolean(ac.etops);
  const section = document.createElement("div");
  section.className = "cb-section-host";

  const activeFormat = getActiveFormatForFleet(ac.fleet);
  const visibleCols = getVisibleColumns(activeFormat);
  const gridTemplate = buildCbGridTemplate(visibleCols);

  const headRow = document.createElement("div");
  headRow.className = "loto-section-bar";

  const heading = document.createElement("div");
  heading.className = "loto-group-title loto-group-title-lg";
  heading.textContent = `C/B (${cbItems.length})`;

  const fmtPill = document.createElement("span");
  fmtPill.className = "pill cb-format-pill";
  fmtPill.textContent = activeFormat.name;

  headRow.append(heading, fmtPill);
  section.appendChild(headRow);

  const enriched = cbItems.map((item) => ({
    item,
    coords: resolveStructuredCbFields(item)
  }));

  if (activeFormat.layoutMode === "panel_grouped") {
    const groups = new Map<
      string,
      {
        readonly firstCreatedAt: number;
        readonly rows: { item: AircraftLotoItem; coords: ResolvedCbCoordinates }[];
      }
    >();

    for (const entry of enriched) {
      const panelKey = entry.coords.panel || "GENERAL";
      const existing = groups.get(panelKey);
      if (existing) {
        existing.rows.push(entry);
      } else {
        groups.set(panelKey, {
          firstCreatedAt: entry.item.createdAt,
          rows: [entry]
        });
      }
    }

    const orderedPanels = Array.from(groups.entries()).sort(
      (a, b) => a[1].firstCreatedAt - b[1].firstCreatedAt
    );

    for (const [panelKey, group] of orderedPanels) {
      const panelBlock = document.createElement("div");
      panelBlock.className = "cb-panel-group";

      const panelHdr = document.createElement("div");
      panelHdr.className = "cb-panel-header";

      const panelTitle = document.createElement("span");
      panelTitle.className = "cb-panel-title";
      panelTitle.textContent = panelKey;

      const panelMeta = document.createElement("span");
      panelMeta.className = "cb-panel-sub";
      setNonDanglingText(
        panelMeta,
        `${activeFormat.panelGroupLabel || "PANEL"} • ${group.rows.length}`
      );

      panelHdr.append(panelTitle, panelMeta);
      panelBlock.appendChild(panelHdr);
      panelBlock.appendChild(buildTableColumnHeaderStrip(visibleCols, gridTemplate));

      const sortedRows = [...group.rows].sort((a, b) => {
        if (a.item.done !== b.item.done) return a.item.done ? 1 : -1;
        return a.item.createdAt - b.item.createdAt;
      });

      const rowsStack = document.createElement("div");
      rowsStack.className = "cb-panel-rows";
      for (const entry of sortedRows) {
        rowsStack.appendChild(
          buildCbDataRow(
            ac.id,
            entry.item,
            entry.coords,
            visibleCols,
            gridTemplate,
            crewUnlocked,
            aircraftIsEtops
          )
        );
      }
      panelBlock.appendChild(rowsStack);
      section.appendChild(panelBlock);
    }

    return section;
  }

  const tableBlock = document.createElement("div");
  tableBlock.className = "cb-panel-group cb-inline-group";
  tableBlock.appendChild(buildTableColumnHeaderStrip(visibleCols, gridTemplate));

  const sortedInline = [...enriched].sort((a, b) => {
    if (a.item.done !== b.item.done) return a.item.done ? 1 : -1;
    return a.item.createdAt - b.item.createdAt;
  });

  const rowsStack = document.createElement("div");
  rowsStack.className = "cb-panel-rows";
  for (const entry of sortedInline) {
    rowsStack.appendChild(
      buildCbDataRow(
        ac.id,
        entry.item,
        entry.coords,
        visibleCols,
        gridTemplate,
        crewUnlocked,
        aircraftIsEtops
      )
    );
  }
  tableBlock.appendChild(rowsStack);
  section.appendChild(tableBlock);

  return section;
}
