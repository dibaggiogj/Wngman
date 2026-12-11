import { normalizeAircraftLaunchTail } from "@entities/aircraft/store-helpers";
import { renderStudioFleetEtopsSubTab } from "@pages/studio/studio-fleet-etops-view";
import { openStudioBulkFleetImportModal } from "@pages/studio/studio-fleet-import";
import {
  dedupeAndSortFleetRoster,
  type ValidatedFleetRosterEntry
} from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  getStudioState,
  updateStudioSelection,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { buildStudioLabeledField } from "@pages/studio/studio-tabs-view";
import {
  ALL_KNOWN_FLEETS,
  normalizeFleetCode,
  sortFleetCodes
} from "@shared/config/fleets";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

let rosterShowAllFleetsOverride = false;
let editingTailKey: string | null = null;
let addRowEtopsDraft = false;

function resolveAvailableRosterFleets(
  pack: StudioWorkspacePack,
  includeCurrentFleet?: string
): {
  readonly fleets: readonly string[];
  readonly isScopedToCompany: boolean;
  readonly hasOutsideRosterFleets: boolean;
} {
  const companyFleets = pack.companyProfile.companyFleets;
  if (companyFleets.length === 0) {
    return {
      fleets: ALL_KNOWN_FLEETS,
      isScopedToCompany: false,
      hasOutsideRosterFleets: false
    };
  }
  const companySet = new Set(companyFleets);
  const hasOutside = pack.fleetRoster.some((r) => !companySet.has(r.fleet));
  if (rosterShowAllFleetsOverride) {
    return {
      fleets: ALL_KNOWN_FLEETS,
      isScopedToCompany: false,
      hasOutsideRosterFleets: hasOutside
    };
  }
  const scoped = new Set(companyFleets);
  if (includeCurrentFleet && ALL_KNOWN_FLEETS.includes(includeCurrentFleet)) {
    scoped.add(includeCurrentFleet);
  }
  return {
    fleets: sortFleetCodes(Array.from(scoped)),
    isScopedToCompany: true,
    hasOutsideRosterFleets: hasOutside
  };
}

export function formatStudioFleetStatText(pack: StudioWorkspacePack): string {
  const total = pack.fleetRoster.length;
  if (pack.etopsConfig.mode === "by_tail") {
    const etopsCount = pack.fleetRoster.filter((r) => r.etops).length;
    return `${total} ROSTER TAILS • ETOPS BY TAIL NUMBER (${etopsCount} FLAGGED ETOPS • ${pack.etopsConfig.etopsAtaChapters.length} ETOPS ATA CHAPTERS)`;
  }
  return `${total} ROSTER TAILS • ETOPS MODE: NO ETOPS`;
}

function renderFleetRosterSubTab(
  host: HTMLElement,
  pack: StudioWorkspacePack
): void {
  const sel = getStudioState().selection;
  const isByTail = pack.etopsConfig.mode === "by_tail";
  const fleetScope = resolveAvailableRosterFleets(pack);

  // Add Aircraft + Bulk Import bar
  const addSec = document.createElement("section");
  addSec.id = "studio-roster-add-section";
  addSec.className = "studio-detail-pane";

  const headBar = document.createElement("div");
  headBar.className = "studio-detail-bar";
  const headTitle = document.createElement("h2");
  headTitle.className = "studio-section-title";
  headTitle.textContent = "COMPANY TAIL ROSTER";

  const headActions = document.createElement("div");
  headActions.className = "studio-inline-actions";

  if (pack.companyProfile.companyFleets.length > 0) {
    const scopeToggleBtn = document.createElement("button");
    scopeToggleBtn.type = "button";
    scopeToggleBtn.id = "btn-studio-roster-show-all-fleets";
    scopeToggleBtn.className = "btn-secondary btn-xs";
    scopeToggleBtn.textContent = rosterShowAllFleetsOverride
      ? "SCOPE TO OPERATED FLEETS"
      : "SHOW ALL FLEETS";
    scopeToggleBtn.addEventListener("click", () => {
      rosterShowAllFleetsOverride = !rosterShowAllFleetsOverride;
      updateStudioSelection({});
    });
    headActions.appendChild(scopeToggleBtn);
  }

  const bulkBtn = document.createElement("button");
  bulkBtn.type = "button";
  bulkBtn.id = "btn-studio-roster-bulk-import";
  bulkBtn.className = "btn-secondary btn-with-icon";
  bulkBtn.append(
    createUiIcon("plus"),
    document.createTextNode("BULK IMPORT")
  );
  bulkBtn.addEventListener("click", () => {
    openStudioBulkFleetImportModal(pack);
  });
  headActions.appendChild(bulkBtn);
  headBar.append(headTitle, headActions);

  const tailIn = document.createElement("input");
  tailIn.type = "text";
  tailIn.id = "inp-studio-roster-tail";
  tailIn.maxLength = 12;
  tailIn.autocomplete = "off";
  tailIn.placeholder = "N8712M OR C-FGDT";

  const noseIn = document.createElement("input");
  noseIn.type = "text";
  noseIn.id = "inp-studio-roster-nose";
  noseIn.maxLength = 12;
  noseIn.autocomplete = "off";
  noseIn.placeholder = "8712";

  const fleetSel = document.createElement("select");
  fleetSel.id = "sel-studio-roster-fleet";
  for (const fl of fleetScope.fleets) {
    const opt = document.createElement("option");
    opt.value = fl;
    opt.textContent = fl;
    fleetSel.appendChild(opt);
  }

  const addGrid = document.createElement("div");
  addGrid.className = "studio-add-inline-grid";
  addGrid.append(
    buildStudioLabeledField("TAIL", tailIn.id, tailIn),
    buildStudioLabeledField("NOSE # (OPTIONAL)", noseIn.id, noseIn),
    buildStudioLabeledField("FLEET TYPE", fleetSel.id, fleetSel)
  );

  if (isByTail) {
    const newEtopsBtn = document.createElement("button");
    newEtopsBtn.type = "button";
    newEtopsBtn.id = "btn-studio-roster-new-etops";
    newEtopsBtn.className = addRowEtopsDraft
      ? "studio-choice-chip active"
      : "studio-choice-chip";
    newEtopsBtn.textContent = addRowEtopsDraft ? "ETOPS: YES" : "ETOPS: NO";
    newEtopsBtn.setAttribute("aria-pressed", String(addRowEtopsDraft));
    newEtopsBtn.addEventListener("click", () => {
      addRowEtopsDraft = !addRowEtopsDraft;
      newEtopsBtn.className = addRowEtopsDraft
        ? "studio-choice-chip active"
        : "studio-choice-chip";
      newEtopsBtn.textContent = addRowEtopsDraft ? "ETOPS: YES" : "ETOPS: NO";
      newEtopsBtn.setAttribute("aria-pressed", String(addRowEtopsDraft));
    });
    addGrid.appendChild(
      buildStudioLabeledField("ETOPS", newEtopsBtn.id, newEtopsBtn)
    );
  }

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.id = "btn-studio-add-roster-aircraft";
  addBtn.className = "btn-primary btn-with-icon";
  addBtn.append(
    createUiIcon("plus"),
    document.createTextNode("+ ADD AIRCRAFT")
  );
  addBtn.addEventListener("click", () => {
    const tail = normalizeAircraftLaunchTail(tailIn.value);
    if (!tail || !/^[A-Z0-9][A-Z0-9-]{1,11}$/.test(tail)) {
      showToast("ENTER A VALID TAIL NUMBER", "error", TOAST_NOTICE_MS);
      return;
    }
    const nose = noseIn.value.trim().toUpperCase();
    if (nose && !/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(nose)) {
      showToast("INVALID NOSE NUMBER FORMAT", "error", TOAST_NOTICE_MS);
      return;
    }
    const fleet = normalizeFleetCode(fleetSel.value);
    if (!fleet || !ALL_KNOWN_FLEETS.includes(fleet)) {
      showToast("SELECT A VALID FLEET TYPE", "error", TOAST_NOTICE_MS);
      return;
    }
    const entry: ValidatedFleetRosterEntry = {
      tail,
      ...(nose ? { nose } : {}),
      fleet,
      etops: isByTail ? addRowEtopsDraft : false
    };
    const existed = pack.fleetRoster.some((r) => r.tail === tail);
    pack.fleetRoster = dedupeAndSortFleetRoster([...pack.fleetRoster, entry]);
    tailIn.value = "";
    noseIn.value = "";
    addRowEtopsDraft = false;
    commitStudioPackMutation();
    showToast(
      existed ? `UPDATED ${tail} IN ROSTER` : `ADDED ${tail} TO ROSTER`,
      "success"
    );
  });
  addGrid.appendChild(addBtn);

  addSec.append(headBar, addGrid);
  if (fleetScope.isScopedToCompany && fleetScope.hasOutsideRosterFleets) {
    const outsideNote = document.createElement("div");
    outsideNote.className = "studio-g2-note";
    outsideNote.textContent =
      "ROSTER CONTAINS AIRCRAFT OUTSIDE OPERATED FLEETS — USE SHOW ALL FLEETS TO EDIT OUTSIDE FLEET TYPES.";
    addSec.appendChild(outsideNote);
  }
  host.appendChild(addSec);

  // Search & Filter Bar
  const filterSec = document.createElement("div");
  filterSec.className = "studio-section";
  const filterRow = document.createElement("div");
  filterRow.className = "studio-add-inline-grid";

  const searchIn = document.createElement("input");
  searchIn.type = "search";
  searchIn.id = "inp-studio-roster-search";
  searchIn.placeholder = "SEARCH TAIL, NOSE #, OR FLEET";
  searchIn.value = sel.fleetRosterSearch;

  const filterFleetSel = document.createElement("select");
  filterFleetSel.id = "sel-studio-roster-filter-fleet";
  const allOpt = document.createElement("option");
  allOpt.value = "ALL";
  allOpt.textContent = "ALL ROSTER FLEETS";
  filterFleetSel.appendChild(allOpt);
  const rosterFleets = sortFleetCodes(
    Array.from(
      new Set([
        ...pack.companyProfile.companyFleets,
        ...pack.fleetRoster.map((r) => r.fleet)
      ])
    )
  );
  for (const fl of rosterFleets) {
    const opt = document.createElement("option");
    opt.value = fl;
    opt.textContent = fl;
    filterFleetSel.appendChild(opt);
  }
  filterFleetSel.value = rosterFleets.includes(sel.fleetRosterFleetFilter)
    ? sel.fleetRosterFleetFilter
    : "ALL";

  filterRow.append(
    buildStudioLabeledField("SEARCH ROSTER", searchIn.id, searchIn),
    buildStudioLabeledField("FILTER FLEET", filterFleetSel.id, filterFleetSel)
  );

  if (isByTail) {
    const etopsOnlyBtn = document.createElement("button");
    etopsOnlyBtn.type = "button";
    etopsOnlyBtn.id = "btn-studio-roster-filter-etops-only";
    etopsOnlyBtn.className = sel.fleetRosterEtopsOnly
      ? "studio-choice-chip active"
      : "studio-choice-chip";
    etopsOnlyBtn.textContent = "ETOPS ONLY";
    etopsOnlyBtn.setAttribute("aria-pressed", String(sel.fleetRosterEtopsOnly));
    etopsOnlyBtn.addEventListener("click", () => {
      updateStudioSelection({
        fleetRosterEtopsOnly: !sel.fleetRosterEtopsOnly
      });
    });
    filterRow.appendChild(etopsOnlyBtn);
  }
  filterSec.appendChild(filterRow);

  const tableHost = document.createElement("div");
  tableHost.id = "studio-fleet-roster-table";
  tableHost.className = "studio-roster-table-wrap";

  const renderRosterTableRows = (): void => {
    tableHost.textContent = "";
    const curSel = getStudioState().selection;
    const q = curSel.fleetRosterSearch.trim().toUpperCase();
    const flFilter = curSel.fleetRosterFleetFilter;
    const etopsOnly = isByTail && curSel.fleetRosterEtopsOnly;

    const filtered = pack.fleetRoster.filter((entry) => {
      if (flFilter !== "ALL" && entry.fleet !== flFilter) return false;
      if (etopsOnly && !entry.etops) return false;
      if (!q) return true;
      return (
        entry.tail.includes(q) ||
        (entry.nose ?? "").includes(q) ||
        entry.fleet.includes(q)
      );
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent =
        pack.fleetRoster.length === 0
          ? "NO AIRCRAFT IN COMPANY TAIL ROSTER — ADD AIRCRAFT OR USE BULK IMPORT"
          : "NO ROSTER AIRCRAFT MATCH CURRENT FILTER";
      tableHost.appendChild(empty);
      return;
    }

    const headRow = document.createElement("div");
    headRow.className = isByTail
      ? "studio-roster-grid-row is-head has-etops"
      : "studio-roster-grid-row is-head";
    for (const col of isByTail
      ? ["TAIL", "NOSE #", "FLEET TYPE", "ETOPS", "ACTIONS"]
      : ["TAIL", "NOSE #", "FLEET TYPE", "ACTIONS"]) {
      const cell = document.createElement("span");
      cell.className = "studio-stat-readout";
      cell.textContent = col;
      headRow.appendChild(cell);
    }
    tableHost.appendChild(headRow);

    for (const entry of filtered) {
      const row = document.createElement("div");
      row.className = isByTail
        ? "studio-roster-grid-row has-etops"
        : "studio-roster-grid-row";
      row.dataset.rosterTail = entry.tail;

      if (editingTailKey === entry.tail) {
        const editTailIn = document.createElement("input");
        editTailIn.type = "text";
        editTailIn.maxLength = 12;
        editTailIn.value = entry.tail;
        editTailIn.setAttribute("aria-label", `EDIT TAIL ${entry.tail}`);

        const editNoseIn = document.createElement("input");
        editNoseIn.type = "text";
        editNoseIn.maxLength = 12;
        editNoseIn.value = entry.nose ?? "";
        editNoseIn.setAttribute("aria-label", `EDIT NOSE ${entry.tail}`);

        const rowFleets = resolveAvailableRosterFleets(pack, entry.fleet).fleets;
        const editFleetSel = document.createElement("select");
        editFleetSel.setAttribute("aria-label", `EDIT FLEET ${entry.tail}`);
        for (const fl of rowFleets) {
          const opt = document.createElement("option");
          opt.value = fl;
          opt.textContent = fl;
          editFleetSel.appendChild(opt);
        }
        editFleetSel.value = entry.fleet;

        let editEtops = Boolean(entry.etops);
        row.append(editTailIn, editNoseIn, editFleetSel);

        if (isByTail) {
          const editEtopsBtn = document.createElement("button");
          editEtopsBtn.type = "button";
          editEtopsBtn.className = editEtops
            ? "studio-choice-chip active"
            : "studio-choice-chip";
          editEtopsBtn.textContent = editEtops ? "ETOPS" : "NON-ETOPS";
          editEtopsBtn.addEventListener("click", () => {
            editEtops = !editEtops;
            editEtopsBtn.className = editEtops
              ? "studio-choice-chip active"
              : "studio-choice-chip";
            editEtopsBtn.textContent = editEtops ? "ETOPS" : "NON-ETOPS";
          });
          row.appendChild(editEtopsBtn);
        }

        const tools = document.createElement("div");
        tools.className = "studio-row-tools";
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn-secondary btn-xs";
        cancelBtn.textContent = "CANCEL";
        cancelBtn.addEventListener("click", () => {
          editingTailKey = null;
          renderRosterTableRows();
        });

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "btn-primary btn-xs";
        saveBtn.textContent = "SAVE ROW";
        saveBtn.addEventListener("click", () => {
          const nextTail = normalizeAircraftLaunchTail(editTailIn.value);
          if (!nextTail || !/^[A-Z0-9][A-Z0-9-]{1,11}$/.test(nextTail)) {
            showToast("INVALID TAIL NUMBER", "error", TOAST_NOTICE_MS);
            return;
          }
          const nextNose = editNoseIn.value.trim().toUpperCase();
          if (nextNose && !/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(nextNose)) {
            showToast("INVALID NOSE NUMBER", "error", TOAST_NOTICE_MS);
            return;
          }
          const withoutOld = pack.fleetRoster.filter(
            (r) => r.tail !== entry.tail
          );
          pack.fleetRoster = dedupeAndSortFleetRoster([
            ...withoutOld,
            {
              tail: nextTail,
              ...(nextNose ? { nose: nextNose } : {}),
              fleet: normalizeFleetCode(editFleetSel.value) || entry.fleet,
              etops: isByTail ? editEtops : Boolean(entry.etops)
            }
          ]);
          editingTailKey = null;
          commitStudioPackMutation();
        });
        tools.append(cancelBtn, saveBtn);
        row.appendChild(tools);
        tableHost.appendChild(row);
        continue;
      }

      const tailCell = document.createElement("span");
      tailCell.className = "studio-row-primary slashed-nums";
      tailCell.textContent = entry.tail;

      const noseCell = document.createElement("span");
      noseCell.className = "studio-row-meta slashed-nums";
      noseCell.textContent = entry.nose || "—";

      const fleetCell = document.createElement("span");
      fleetCell.className = "studio-row-primary slashed-nums";
      fleetCell.textContent = entry.fleet;

      row.append(tailCell, noseCell, fleetCell);

      if (isByTail) {
        const etopsToggle = document.createElement("button");
        etopsToggle.type = "button";
        etopsToggle.className = entry.etops
          ? "studio-choice-chip active"
          : "studio-choice-chip";
        etopsToggle.dataset.toggleEtopsTail = entry.tail;
        etopsToggle.textContent = entry.etops ? "ETOPS" : "NON-ETOPS";
        etopsToggle.setAttribute("aria-pressed", String(Boolean(entry.etops)));
        etopsToggle.addEventListener("click", () => {
          pack.fleetRoster = pack.fleetRoster.map((r) =>
            r.tail === entry.tail ? { ...r, etops: !r.etops } : r
          );
          commitStudioPackMutation();
        });
        row.appendChild(etopsToggle);
      }

      const tools = document.createElement("div");
      tools.className = "studio-row-tools";
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn-secondary btn-xs";
      editBtn.textContent = "EDIT";
      editBtn.setAttribute("aria-label", `EDIT ${entry.tail}`);
      editBtn.addEventListener("click", () => {
        editingTailKey = entry.tail;
        renderRosterTableRows();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-secondary btn-xs";
      delBtn.textContent = "DELETE";
      delBtn.setAttribute("aria-label", `DELETE ${entry.tail}`);
      delBtn.addEventListener("click", () => {
        pack.fleetRoster = pack.fleetRoster.filter(
          (r) => r.tail !== entry.tail
        );
        commitStudioPackMutation();
      });
      tools.append(editBtn, delBtn);
      row.appendChild(tools);
      tableHost.appendChild(row);
    }
  };

  searchIn.addEventListener("input", () => {
    updateStudioSelection({ fleetRosterSearch: searchIn.value }, true);
    renderRosterTableRows();
  });
  filterFleetSel.addEventListener("change", () => {
    updateStudioSelection({ fleetRosterFleetFilter: filterFleetSel.value });
  });

  renderRosterTableRows();
  filterSec.appendChild(tableHost);

  if (pack.fleetRoster.length > 0) {
    const footerRow = document.createElement("div");
    footerRow.className = "studio-action-bar";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.id = "btn-studio-clear-roster";
    clearBtn.className = "btn-danger";
    clearBtn.textContent = "CLEAR ROSTER";
    clearBtn.addEventListener("click", () => {
      void openConfirmModal({
        title: "CLEAR TAIL ROSTER",
        message: `CLEAR ALL ${pack.fleetRoster.length} AIRCRAFT FROM THIS PACK'S TAIL ROSTER?`,
        cancelLabel: "CANCEL",
        confirmLabel: "CLEAR ROSTER",
        tone: "danger",
        closeOnBackdrop: false
      }).then((ok) => {
        if (!ok) return;
        pack.fleetRoster = [];
        editingTailKey = null;
        commitStudioPackMutation();
        showToast("TAIL ROSTER CLEARED", "info");
      });
    });
    footerRow.appendChild(clearBtn);
    filterSec.appendChild(footerRow);
  }

  host.appendChild(filterSec);
}

export function renderStudioFleetTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statReadout: HTMLElement
): void {
  statReadout.textContent = formatStudioFleetStatText(pack);
  const sel = getStudioState().selection;

  const subBar = document.createElement("div");
  subBar.id = "studio-fleet-subtabs";
  subBar.className = "studio-subtabs-bar";
  subBar.setAttribute("role", "tablist");
  subBar.setAttribute("aria-label", "FLEET SUB-TABS");

  for (const [subId, btnId, label] of [
    ["roster", "btn-studio-fleet-subtab-roster", "TAIL ROSTER"],
    ["etops", "btn-studio-fleet-subtab-etops", "ETOPS"]
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = btnId;
    btn.className =
      sel.fleetSubTab === subId
        ? "studio-subtab-btn active"
        : "studio-subtab-btn";
    btn.textContent = label;
    btn.setAttribute("aria-selected", String(sel.fleetSubTab === subId));
    btn.addEventListener("click", () => {
      if (sel.fleetSubTab === subId) return;
      editingTailKey = null;
      updateStudioSelection({ fleetSubTab: subId });
    });
    subBar.appendChild(btn);
  }
  paneHost.appendChild(subBar);

  const subPane = document.createElement("div");
  subPane.className = "studio-detail-pane";
  if (sel.fleetSubTab === "etops") {
    renderStudioFleetEtopsSubTab(subPane, pack);
  } else {
    renderFleetRosterSubTab(subPane, pack);
  }
  paneHost.appendChild(subPane);
}
