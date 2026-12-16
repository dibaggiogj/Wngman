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
import { getHomeStation3, isCrewUnlocked } from "@entities/profile/store";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { setNonDanglingText } from "@shared/ui/two-display-text";

function getVisibleColumns(format: LotoFormatProfile): LotoFormatColumnDef[] {
  const cols = format.columns.filter(
    (c) => !(c.role === "panel" && format.layoutMode === "panel_grouped")
  );
  if (cols.length === 0) return [{ role: "name", header: "NAME" }];
  if (!cols.some((c) => c.role === "name")) {
    return [...cols, { role: "name", header: "NAME" }];
  }
  return cols;
}

export function buildCbGridTemplate(
  cols: readonly LotoFormatColumnDef[]
): string {
  const hasCoordCols = cols.some(
    (c) => c.role === "row" || c.role === "col" || c.role === "grid"
  );
  return cols
    .map((col) => {
      switch (col.role) {
        case "row":
          return "2.65rem";
        case "col":
          return "2.85rem";
        case "grid":
          return "3.8rem";
        case "panel":
          return hasCoordCols ? "5.2rem" : "minmax(5.2rem, 0.65fr)";
        case "name":
        default:
          return "minmax(0, 1fr)";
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
    case "panel":
      return {
        text: hasSeparateGridCol
          ? coords.panel || item.location || "GENERAL"
          : coords.canonicalLocation || item.location || "GENERAL",
        muted: false
      };
    case "row":
      if (coords.gridRow) return { text: coords.gridRow, muted: false };
      if (
        (!hasBothRowAndColCols && coords.gridLoc) ||
        (coords.gridLoc && !coords.gridCol)
      ) {
        return { text: coords.gridLoc, muted: false };
      }
      return { text: "—", muted: true };
    case "col":
      return coords.gridCol
        ? { text: coords.gridCol, muted: false }
        : { text: "—", muted: true };
    case "grid":
      return coords.gridLoc
        ? { text: coords.gridLoc, muted: false }
        : { text: "—", muted: true };
    case "name":
    default:
      return { text: item.description || item.location || "C/B", muted: false };
  }
}

function buildTableColumnHeaderStrip(
  cols: readonly LotoFormatColumnDef[]
): HTMLElement {
  const wrap = createDomEl("div", "cb-table-head-wrap");
  const delSpacer = createDomEl("div", "cb-head-del-spacer");
  delSpacer.setAttribute("aria-hidden", "true");

  const headInner = createDomEl("div", "cb-table-head-inner");
  const headGrid = createDomEl("div", "cb-table-head-grid");
  for (const col of cols) {
    headGrid.appendChild(
      createDomEl(
        "span",
        col.role === "name" ? "cb-head-cell cb-head-name" : "cb-head-cell",
        col.header
      )
    );
  }
  headInner.append(
    headGrid,
    createDomEl("span", "cb-head-cell cb-head-state", "STATE")
  );
  wrap.append(delSpacer, headInner);
  return wrap;
}

function buildCbDataRow(
  aircraftId: string,
  item: AircraftLotoItem,
  coords: ResolvedCbCoordinates,
  cols: readonly LotoFormatColumnDef[],
  crewUnlocked: boolean,
  aircraftIsEtops: boolean,
  stationRaw: string
): HTMLElement {
  const rowWrap = createDomEl("div", "loto-row-wrap cb-row-wrap");

  const delBtn = createDomBtn(
    "loto-del-x",
    "✕",
    undefined,
    undefined,
    `DELETE ${item.location} ${item.description}`
  );
  delBtn.title = "DELETE MISTAKEN C/B ITEM";
  delBtn.addEventListener("click", (ev: MouseEvent) => {
    ev.stopPropagation();
    void stageAircraftLotoDeleteWithUndo(aircraftId, item.id);
  });

  const rowBtn = createDomBtn(
    item.done ? "loto-card cb-row-btn done" : "loto-card cb-row-btn",
    undefined,
    () => {
      void toggleAircraftLotoItem(aircraftId, item.id);
    }
  );

  const topWrap = createDomEl("div", "cb-row-top-wrap");
  const mainGrid = createDomEl("div", "cb-row-main-grid");

  const hasBothRowAndColCols =
    cols.some((c) => c.role === "row") && cols.some((c) => c.role === "col");
  const hasSeparateGridCol = cols.some(
    (c) => c.role === "grid" || c.role === "row" || c.role === "col"
  );

  for (const col of cols) {
    const resolved = resolveCellText(
      col,
      item,
      coords,
      hasBothRowAndColCols,
      hasSeparateGridCol
    );
    const baseCls =
      col.role === "name" ? "cb-cell cb-cell-name" : "cb-cell cb-cell-code";
    mainGrid.appendChild(
      createDomEl(
        "span",
        resolved.muted ? `${baseCls} cb-cell-muted` : baseCls,
        resolved.text
      )
    );
  }

  const stateSlot = createDomEl("span", "cb-state-slot cb-state-desktop");
  const badgeWord = item.done ? "VERIFIED" : "OPEN";
  const badgeTone = item.done ? "verified" : "open";
  stateSlot.appendChild(
    createDomEl("span", `loto-state-badge ${badgeTone}`, badgeWord)
  );

  topWrap.append(mainGrid, stateSlot);
  rowBtn.appendChild(topWrap);

  const customEntries = stripInternalLotoCustomEntries(item.custom);
  const showItemEtopsSig =
    !item.done && aircraftIsEtops && isLotoItemEtopsSignificant(item);
  if (customEntries.length > 0 || showItemEtopsSig) {
    const tagsRow = createDomEl("div", "loto-custom-tags");
    if (showItemEtopsSig) tagsRow.appendChild(createEtopsSignificantTagEl());
    for (const [label, val] of customEntries) {
      tagsRow.appendChild(
        createDomEl("span", "loto-custom-tag", `${label}: ${val}`)
      );
    }
    rowBtn.appendChild(tagsRow);
  }

  const stamp = formatPassiveAttribution(item, {
    allowCrewName: crewUnlocked,
    stationRaw
  });
  const footerRow = createDomEl(
    "div",
    stamp ? "cb-row-footer" : "cb-row-footer is-stamp-empty"
  );
  const metaLine = createDomEl(
    "span",
    "item-passive-stamp cb-row-meta slashed-nums",
    stamp
  );
  if (stamp) metaLine.title = stamp;

  footerRow.append(
    metaLine,
    createDomEl(
      "span",
      `loto-state-badge ${badgeTone} cb-state-mobile`,
      badgeWord
    )
  );
  rowBtn.appendChild(footerRow);

  rowWrap.append(delBtn, rowBtn);
  return rowWrap;
}

export function renderTaskCardCbSection(
  ac: Pick<AircraftTabRecord, "id" | "fleet"> & {
    readonly etops?: boolean;
    readonly arrivalStation?: string;
  },
  cbItems: readonly AircraftLotoItem[],
  _tz?: string
): HTMLElement {
  const crewUnlocked = isCrewUnlocked();
  const stationRaw = ac.arrivalStation || getHomeStation3();
  const aircraftIsEtops = Boolean(ac.etops);
  const section = createDomEl("div", "cb-section-host");

  const activeFormat = getActiveFormatForFleet(ac.fleet);
  const visibleCols = getVisibleColumns(activeFormat);
  const gridTemplate = buildCbGridTemplate(visibleCols);

  const headRow = createDomEl("div", "loto-section-bar");
  headRow.append(
    createDomEl(
      "div",
      "loto-group-title loto-group-title-lg",
      `C/B (${cbItems.length})`
    ),
    createDomEl("span", "pill cb-format-pill", activeFormat.name)
  );
  section.appendChild(headRow);

  const enriched = cbItems.map((item) => ({
    item,
    coords: resolveStructuredCbFields(item)
  }));

  const renderSortedRowsStack = (
    rows: readonly { item: AircraftLotoItem; coords: ResolvedCbCoordinates }[]
  ): HTMLElement => {
    const sorted = [...rows].sort((a, b) =>
      a.item.done !== b.item.done
        ? a.item.done
          ? 1
          : -1
        : a.item.createdAt - b.item.createdAt
    );
    const stack = createDomEl("div", "cb-panel-rows");
    for (const entry of sorted) {
      stack.appendChild(
        buildCbDataRow(
          ac.id,
          entry.item,
          entry.coords,
          visibleCols,
          crewUnlocked,
          aircraftIsEtops,
          stationRaw
        )
      );
    }
    return stack;
  };

  if (activeFormat.layoutMode === "panel_grouped") {
    const groups = new Map<
      string,
      {
        readonly firstCreatedAt: number;
        readonly rows: {
          item: AircraftLotoItem;
          coords: ResolvedCbCoordinates;
        }[];
      }
    >();

    for (const entry of enriched) {
      const panelKey = entry.coords.panel || "GENERAL";
      const existing = groups.get(panelKey);
      if (existing) existing.rows.push(entry);
      else {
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
      const panelBlock = createDomEl("div", "cb-panel-group");
      panelBlock.style.setProperty("--cb-grid-cols", gridTemplate);

      const panelHdr = createDomEl("div", "cb-panel-header");
      const panelMeta = createDomEl("span", "cb-panel-sub");
      setNonDanglingText(
        panelMeta,
        `${activeFormat.panelGroupLabel || "PANEL"} • ${group.rows.length}`
      );
      panelHdr.append(
        createDomEl("span", "cb-panel-title", panelKey),
        panelMeta
      );

      panelBlock.append(
        panelHdr,
        buildTableColumnHeaderStrip(visibleCols),
        renderSortedRowsStack(group.rows)
      );
      section.appendChild(panelBlock);
    }

    return section;
  }

  const tableBlock = createDomEl("div", "cb-panel-group cb-inline-group");
  tableBlock.style.setProperty("--cb-grid-cols", gridTemplate);
  tableBlock.append(
    buildTableColumnHeaderStrip(visibleCols),
    renderSortedRowsStack(enriched)
  );
  section.appendChild(tableBlock);

  return section;
}
