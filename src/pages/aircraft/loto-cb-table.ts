import type {
  AircraftLotoItem,
  AircraftTabRecord
} from "@entities/aircraft/model";
import {
  deleteAircraftLotoItem,
  toggleAircraftLotoItem
} from "@entities/aircraft/store";
import {
  resolveStructuredCbFields,
  type LotoFormatColumnDef,
  type LotoFormatProfile,
  type ResolvedCbCoordinates
} from "@entities/loto-config/oem-formats";
import {
  getActiveFormatForFleet,
  getLotoConfig,
  getLotoTypeById
} from "@entities/loto-config/store";
import { formatTime24 } from "@shared/lib/format";

function getVisibleColumns(
  format: LotoFormatProfile,
  showCompId: boolean
): LotoFormatColumnDef[] {
  const cols = format.columns.filter((c) => {
    if (c.role === "action" || c.role === "skip") return false;
    if (c.role === "id" && !showCompId) return false;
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
          return "minmax(38px, 0.68fr)";
        case "id":
          return "minmax(44px, 0.78fr)";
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
  hasBothRowAndColCols: boolean
): { readonly text: string; readonly muted: boolean } {
  switch (col.role) {
    case "panel": {
      const val = coords.panel || item.location || "GENERAL";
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
    case "id": {
      if (item.componentId) return { text: item.componentId, muted: false };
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
  tz?: string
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
    void deleteAircraftLotoItem(aircraftId, item.id);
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

  for (const col of cols) {
    const cell = document.createElement("span");
    const resolved = resolveCellText(col, item, coords, hasBothRowAndColCols);
    const classes = ["cb-cell"];
    if (col.role === "name") classes.push("cb-cell-name");
    else if (col.role === "id") classes.push("cb-cell-id");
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

  const customEntries = Object.entries(item.custom).filter(([, val]) => Boolean(val));
  if (customEntries.length > 0) {
    const tagsRow = document.createElement("div");
    tagsRow.className = "loto-custom-tags";
    for (const [label, val] of customEntries) {
      const tag = document.createElement("span");
      tag.className = "loto-custom-tag";
      tag.textContent = `${label}: ${val}`;
      tagsRow.appendChild(tag);
    }
    rowBtn.appendChild(tagsRow);
  }

  const footerRow = document.createElement("div");
  footerRow.className = "cb-row-footer";

  const metaLine = document.createElement("span");
  metaLine.className = "note-meta cb-row-meta";
  const typeDef = getLotoTypeById(item.type);
  const timeStamp = formatTime24(item.updatedAt || item.createdAt, tz);
  metaLine.textContent = item.done
    ? `${typeDef.label} • VERIFIED BY ${item.verifiedBy || item.pulledBy} • ${timeStamp}`
    : `${typeDef.label} • PULLED BY ${item.pulledBy} • ${timeStamp}`;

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
  ac: Pick<AircraftTabRecord, "id" | "fleet">,
  cbItems: readonly AircraftLotoItem[],
  tz?: string
): HTMLElement {
  const section = document.createElement("div");
  section.className = "cb-section-host";

  const cfg = getLotoConfig();
  const activeFormat = getActiveFormatForFleet(ac.fleet);
  const visibleCols = getVisibleColumns(activeFormat, cfg.displayComponentId);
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
      panelMeta.textContent = `${activeFormat.panelGroupLabel || "PANEL"} • ${group.rows.length}`;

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
            tz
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
        tz
      )
    );
  }
  tableBlock.appendChild(rowsStack);
  section.appendChild(tableBlock);

  return section;
}
