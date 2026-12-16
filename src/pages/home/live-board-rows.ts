import { getOpenAircraftTabs } from "@entities/aircraft/store";
import { getKnownTail } from "@entities/known-tails/store";
import {
  formatLiveBoardCrewSummary,
  partitionAndSortLiveBoard,
  type AircraftArea,
  type LiveBoardEntry
} from "@entities/live-board/model";
import {
  getCompanyEtopsMode,
  getCompanyEtopsPrefs,
  getCompanyRosterEntryByTail
} from "@entities/profile/company-pack-prefs";
import {
  getHomeStation3,
  getHomeStationIcao,
  isCrewUnlocked
} from "@entities/profile/store";
import {
  buildLiveBoardColumnHeaderRow,
  formatLiveBoardLocalStamp,
  formatLiveBoardTelemetryCell,
  isLiveBoardEtopsColumnVisible,
  resolveLiveBoardEntryEtops,
  stripLiveBoardRonPrefix
} from "@pages/home/live-board-format";
import { emitAppEvent } from "@shared/lib/events";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { createStatusSilhouette, setButtonIcon } from "@shared/ui/icons";
import {
  isCompactDisplayViewport,
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

function resolveTailEtopsForBoard(
  entry: LiveBoardEntry,
  openEtopsByTail: ReadonlyMap<string, boolean>
): boolean {
  const known = getKnownTail(entry.tail);
  const roster = getCompanyRosterEntryByTail(entry.tail);
  return resolveLiveBoardEntryEtops({
    entryEtops: entry.etops,
    openTabEtops: openEtopsByTail.get(entry.tail),
    knownTailEtops: known?.etops,
    rosterEtops: roster?.etops,
    companyEtopsMode: getCompanyEtopsMode()
  });
}

function renderLiveBoardSection(params: {
  readonly areaLabel: AircraftArea;
  readonly rows: readonly LiveBoardEntry[];
  readonly narrow: boolean;
  readonly showEtops: boolean;
  readonly openEtopsByTail: ReadonlyMap<string, boolean>;
  readonly onOpenTail: (tail: string) => void;
  readonly onOpenStatusDetail: (entry: LiveBoardEntry) => void;
}): HTMLElement {
  const {
    areaLabel,
    rows,
    narrow,
    showEtops,
    openEtopsByTail,
    onOpenTail,
    onOpenStatusDetail
  } = params;
  const sec = createDomEl("div", "live-board-section");
  sec.dataset.boardArea = areaLabel;

  const displayArea = areaLabel === "HGR" ? "HANGAR" : "LINE";
  sec.appendChild(
    createDomEl(
      "div",
      "live-board-section-head",
      `${displayArea} (${rows.length})`
    )
  );

  const list = createDomEl("div", "live-board-list");

  for (const entry of rows) {
    const row = createDomEl(
      "div",
      `live-board-row is-${entry.status.toLowerCase()}`
    );
    row.dataset.tail = entry.tail;
    row.dataset.status = entry.status;

    const openBtn = createDomBtn("live-board-open-btn", undefined, () => {
      onOpenTail(entry.tail);
    });
    openBtn.setAttribute("aria-label", `OPEN ${entry.tail}`);

    const rowGrid = createDomEl("div", "live-board-row-grid");

    const appendTextCell = (
      cls: string,
      colKey: string,
      text: string
    ): HTMLSpanElement => {
      const cell = createDomEl("span", `live-board-cell ${cls}`, text);
      cell.dataset.colKey = colKey;
      rowGrid.appendChild(cell);
      return cell;
    };

    const isTailEtops =
      showEtops && resolveTailEtopsForBoard(entry, openEtopsByTail);
    const tailCell = createDomEl("span", "live-board-cell is-col-tail live-board-tail");
    tailCell.dataset.colKey = "tail";
    tailCell.dataset.etops = String(isTailEtops);
    tailCell.appendChild(
      createDomEl("span", "live-board-tail-num", entry.tail)
    );
    if (isTailEtops) {
      const etBadge = createDomEl("span", "live-board-tail-et", "ET");
      etBadge.setAttribute("role", "img");
      etBadge.setAttribute("aria-label", "ETOPS");
      tailCell.appendChild(etBadge);
    }
    rowGrid.appendChild(tailCell);

    appendTextCell(
      "is-col-type live-board-fleet",
      "type",
      formatLiveBoardTelemetryCell(entry.fleet)
    );

    appendTextCell(
      "is-col-gate",
      "gate",
      formatLiveBoardTelemetryCell(entry.gate)
    );
    appendTextCell("is-col-ron", "ron", stripLiveBoardRonPrefix(entry.ron));

    const etaCell = createDomEl("span", "live-board-cell is-col-eta");
    etaCell.dataset.colKey = "eta";
    etaCell.appendChild(
      createDomEl(
        "span",
        "live-board-eta-text",
        formatLiveBoardTelemetryCell(entry.eta)
      )
    );
    rowGrid.appendChild(etaCell);

    const crewLine = createDomEl(
      "div",
      "live-board-crew-box",
      formatLiveBoardCrewSummary(
        entry.crewNames,
        entry.crewCount,
        narrow ? 2 : 3
      )
    );
    openBtn.append(rowGrid, crewLine);
    row.appendChild(openBtn);

    if (entry.status === "OTS" || entry.status === "HELP") {
      const statusBtn = createDomBtn(
        `live-board-status-btn is-${entry.status.toLowerCase()}`
      );
      const baseAria = `View ${entry.status} details for ${entry.tail}`;
      statusBtn.setAttribute(
        "aria-label",
        entry.statusReason ? `${baseAria} — ${entry.statusReason}` : baseAria
      );

      const glyphWrap = createDomEl("span", "live-board-status-glyph");
      glyphWrap.appendChild(
        createStatusSilhouette(entry.status === "OTS" ? "warning" : "caution")
      );
      statusBtn.appendChild(glyphWrap);

      statusBtn.addEventListener("click", (ev: MouseEvent) => {
        ev.stopPropagation();
        onOpenStatusDetail(entry);
      });
      row.appendChild(statusBtn);
    }

    list.appendChild(row);
  }

  sec.appendChild(list);
  return sec;
}

export function renderLiveBoardDom(
  rootEl: HTMLElement,
  params: {
    readonly currentEntries: readonly LiveBoardEntry[];
    readonly currentFetchedAt: number;
    readonly usingOfflineCache: boolean;
    readonly fetchInFlight: boolean;
    readonly staleMs: number;
    readonly onEntryCountChange?: (count: number) => void;
    readonly onManualRefresh: () => void;
    readonly onOpenTail: (tail: string) => void;
    readonly onOpenStatusDetail: (entry: LiveBoardEntry) => void;
  }
): void {
  rootEl.innerHTML = "";

  if (!isCrewUnlocked()) {
    params.onEntryCountChange?.(0);
    const promptBox = createDomEl(
      "div",
      "empty-note live-board-unlock-prompt dl-home-spine"
    );
    promptBox.id = "live-board-unlock-prompt";

    const msgEl = createDomEl("div");
    setTwoDisplayHeading(
      msgEl,
      "UNLOCK CREW ACCESS",
      "TO VIEW LIVE BOARD",
      " "
    );

    const goLobbiesBtn = createDomBtn(
      "btn-secondary btn-xs live-board-unlock-btn",
      undefined,
      () => emitAppEvent("navigate", { page: "lobbies" })
    );
    goLobbiesBtn.id = "btn-live-board-go-lobbies";
    setNonDanglingText(goLobbiesBtn, "OPEN CREW LOBBIES");

    promptBox.append(msgEl, goLobbiesBtn);
    rootEl.appendChild(promptBox);
    return;
  }

  const sta3 = getHomeStation3() || "STA";
  const stationRaw = getHomeStationIcao() || sta3;
  const offlineNow =
    (typeof navigator !== "undefined" && !navigator.onLine) ||
    params.usingOfflineCache;

  const topBar = createDomEl("div", "live-board-topbar dl-home-spine");
  topBar.dataset.singleRow = "true";

  const isOfflineStale =
    offlineNow &&
    params.currentFetchedAt > 0 &&
    Date.now() - params.currentFetchedAt > params.staleMs;
  const statusBadge = createDomEl(
    "div",
    offlineNow
      ? isOfflineStale
        ? "live-board-sync-badge is-offline is-stale"
        : "live-board-sync-badge is-offline"
      : "live-board-sync-badge is-live",
    formatLiveBoardLocalStamp({
      offline: offlineNow,
      fetchedAt: params.currentFetchedAt,
      stationRaw
    })
  );
  statusBadge.id = "live-board-sync-badge";

  const refreshBtn = createDomBtn(
    params.fetchInFlight ? "btn-icon-refresh spinning" : "btn-icon-refresh",
    undefined,
    params.onManualRefresh
  );
  refreshBtn.id = "btn-live-board-refresh";
  refreshBtn.disabled = params.fetchInFlight;
  setButtonIcon(refreshBtn, "refresh", "REFRESH LIVE BOARD");

  topBar.append(statusBadge, refreshBtn);
  rootEl.appendChild(topBar);

  const narrow = isCompactDisplayViewport();
  const compactGate =
    typeof window !== "undefined" ? window.innerWidth <= 480 : narrow;
  const { line, hgr } = partitionAndSortLiveBoard(params.currentEntries);
  params.onEntryCountChange?.(line.length + hgr.length);

  if (line.length === 0 && hgr.length === 0) {
    const emptyEl = createDomEl(
      "div",
      "empty-note live-board-empty dl-home-spine"
    );
    setTwoDisplayHeading(
      emptyEl,
      `NO ACTIVE AIRCRAFT AT ${sta3}`,
      "ADD AN AIRCRAFT TO POPULATE LIVE BOARD",
      " — "
    );
    rootEl.appendChild(emptyEl);
    return;
  }

  const showEtops = isLiveBoardEtopsColumnVisible(getCompanyEtopsPrefs());
  const openEtopsByTail = new Map<string, boolean>();
  for (const tab of getOpenAircraftTabs()) {
    openEtopsByTail.set(tab.tail, Boolean(tab.etops));
  }

  const tableWrap = createDomEl("div", "live-board-table is-cols-5");
  tableWrap.dataset.colCount = "5";
  tableWrap.appendChild(buildLiveBoardColumnHeaderRow(compactGate));

  for (const [areaLabel, rows] of [
    ["LINE", line],
    ["HGR", hgr]
  ] as const) {
    if (rows.length > 0) {
      tableWrap.appendChild(
        renderLiveBoardSection({
          areaLabel,
          rows,
          narrow,
          showEtops,
          openEtopsByTail,
          onOpenTail: params.onOpenTail,
          onOpenStatusDetail: params.onOpenStatusDetail
        })
      );
    }
  }
  rootEl.appendChild(tableWrap);
}
