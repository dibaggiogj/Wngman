import { PERSONAL_PHONE_LINK_CATEGORY } from "@entities/docs/phone-links-validators";
import { normalizeCompanyCategoryName } from "@features/backup-io/pack-schemas";
import { openStudioBulkDirectoryImportModal } from "@pages/studio/studio-directory-import";
import {
  openRenameStudioCategoryModal,
  openStudioDirectoryEntryModal,
  requestDeleteStudioCategory
} from "@pages/studio/studio-directory-modals";
import {
  buildStudioStationLinksQrPayload,
  buildStudioStationPhoneQrPayload,
  openStudioInContextQrModal
} from "@pages/studio/studio-qr-export";
import {
  commitStudioPackMutation,
  getStudioState,
  updateStudioSelection,
  type StudioDirectorySubTab,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  buildStudioReorderButtons
} from "@pages/studio/studio-tabs-view";
import { toIcaoStation } from "@shared/lib/format";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

const DIRECTORY_SUBTABS: readonly {
  readonly id: StudioDirectorySubTab;
  readonly btnId: string;
  readonly label: string;
}[] = [
  { id: "phone", btnId: "btn-studio-dir-subtab-phone", label: "PHONE BOOK" },
  { id: "links", btnId: "btn-studio-dir-subtab-links", label: "LINKS" },
  {
    id: "config",
    btnId: "btn-studio-dir-subtab-config",
    label: "CATEGORIES & STATIONS"
  }
];

function collectAvailableStations(pack: StudioWorkspacePack): string[] {
  const set = new Set<string>(pack.stations);
  for (const p of pack.phoneBook) {
    for (const s of p.stations) if (s !== "ALL") set.add(s);
  }
  for (const l of pack.links) {
    for (const s of l.stations) if (s !== "ALL") set.add(s);
  }
  return Array.from(set).sort();
}

function matchesDirectoryFilters(
  entry: { readonly category: string; readonly stations: readonly string[] },
  stationFilter: string,
  categoryFilter: string
): boolean {
  if (categoryFilter !== "ALL" && entry.category !== categoryFilter) {
    return false;
  }
  if (stationFilter !== "ALL") {
    return (
      entry.stations.includes("ALL") || entry.stations.includes(stationFilter)
    );
  }
  return true;
}

export function renderStudioDirectoryTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statReadout: HTMLElement
): void {
  const stationsSummary =
    pack.stations.length > 0 ? pack.stations.join(", ") : "ALL STATIONS";
  statReadout.textContent = `CATEGORIES: ${pack.categories.join(" • ")} | STATIONS: ${stationsSummary} | ${pack.phoneBook.length} CONTACTS • ${pack.links.length} HTTPS LINKS`;

  const sel = getStudioState().selection;
  const subTabBar = document.createElement("div");
  subTabBar.id = "studio-directory-subtabs";
  subTabBar.className = "studio-subtabs-bar";
  subTabBar.setAttribute("role", "tablist");
  subTabBar.setAttribute("aria-label", "PHONE & LINKS SUB-TABS");

  for (const st of DIRECTORY_SUBTABS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = st.btnId;
    btn.className =
      sel.directorySubTab === st.id
        ? "studio-subtab-btn active"
        : "studio-subtab-btn";
    btn.textContent = st.label;
    btn.setAttribute("aria-selected", String(sel.directorySubTab === st.id));
    btn.addEventListener("click", () => {
      updateStudioSelection({ directorySubTab: st.id });
    });
    subTabBar.appendChild(btn);
  }
  paneHost.appendChild(subTabBar);

  if (sel.directorySubTab === "config") {
    // 1. CATEGORIES
    const catSec = document.createElement("section");
    catSec.className = "studio-section";
    const catHead = document.createElement("h2");
    catHead.className = "studio-section-title";
    catHead.textContent = `COMPANY CATEGORIES (${pack.categories.length})`;
    const catList = document.createElement("div");
    catList.id = "studio-categories-list";
    catList.className = "studio-divided-list";

    pack.categories.forEach((cat, idx) => {
      const row = document.createElement("div");
      row.className = "studio-list-row";
      row.dataset.categoryName = cat;
      const phoneCnt = pack.phoneBook.filter((p) => p.category === cat).length;
      const linkCnt = pack.links.filter((l) => l.category === cat).length;

      const left = document.createElement("div");
      left.className = "studio-row-stack";
      const p = document.createElement("span");
      p.className = "studio-row-primary";
      p.textContent = cat;
      const m = document.createElement("span");
      m.className = "studio-row-meta slashed-nums";
      m.textContent = `${phoneCnt} CONTACT(S) • ${linkCnt} LINK(S)`;
      left.append(p, m);

      const tools = document.createElement("div");
      tools.className = "studio-row-tools";
      tools.appendChild(
        buildStudioReorderButtons({
          index: idx,
          total: pack.categories.length,
          itemLabel: `CATEGORY ${cat}`,
          idPrefix: `btn-studio-cat-${idx}`,
          onMove: (delta) => {
            const target = idx + delta;
            if (target < 0 || target >= pack.categories.length) return;
            const next = [...pack.categories];
            const tmp = next[idx]!;
            next[idx] = next[target]!;
            next[target] = tmp;
            pack.categories = next;
            commitStudioPackMutation();
          }
        })
      );

      const renBtn = document.createElement("button");
      renBtn.type = "button";
      renBtn.className = "btn-secondary btn-xs";
      renBtn.textContent = "RENAME";
      renBtn.addEventListener("click", () => {
        openRenameStudioCategoryModal(pack, cat);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-secondary btn-xs";
      delBtn.textContent = "DELETE";
      delBtn.addEventListener("click", () => {
        requestDeleteStudioCategory(pack, cat);
      });

      tools.append(renBtn, delBtn);
      row.append(left, tools);
      catList.appendChild(row);
    });

    const newCatIn = document.createElement("input");
    newCatIn.type = "text";
    newCatIn.id = "inp-studio-new-category";
    newCatIn.maxLength = 32;
    newCatIn.placeholder = "AVIONICS OR LINE DESK";

    const addCatBtn = document.createElement("button");
    addCatBtn.type = "button";
    addCatBtn.id = "btn-studio-add-category";
    addCatBtn.className = "btn-secondary";
    addCatBtn.textContent = "+ ADD CATEGORY";
    addCatBtn.addEventListener("click", () => {
      const upper = newCatIn.value.trim().toUpperCase();
      if (upper === PERSONAL_PHONE_LINK_CATEGORY || upper === "ALL") {
        showToast(
          `"${upper}" IS RESERVED FOR MECHANIC DEVICES`,
          "error",
          TOAST_NOTICE_MS
        );
        return;
      }
      const norm = normalizeCompanyCategoryName(newCatIn.value);
      if (!norm) {
        showToast("ENTER A CATEGORY NAME", "error", TOAST_NOTICE_MS);
        return;
      }
      if (pack.categories.includes(norm)) {
        showToast("CATEGORY ALREADY EXISTS", "error", TOAST_NOTICE_MS);
        return;
      }
      if (pack.categories.length >= 24) {
        showToast("MAXIMUM 24 COMPANY CATEGORIES", "error", TOAST_NOTICE_MS);
        return;
      }
      pack.categories = [...pack.categories, norm];
      newCatIn.value = "";
      commitStudioPackMutation();
      showToast(`ADDED CATEGORY: ${norm}`, "success");
    });

    const catAddRow = document.createElement("div");
    catAddRow.className = "studio-add-inline-grid";
    catAddRow.append(
      buildStudioLabeledField(
        "NEW CATEGORY NAME",
        "inp-studio-new-category",
        newCatIn
      ),
      addCatBtn
    );
    catSec.append(catHead, catList, catAddRow);

    // 2. STATIONS
    const staSec = document.createElement("section");
    staSec.className = "studio-section";
    const staHead = document.createElement("h2");
    staHead.className = "studio-section-title";
    staHead.textContent = `COMPANY STATIONS (${pack.stations.length})`;
    const staList = document.createElement("div");
    staList.id = "studio-stations-list";
    staList.className = "studio-divided-list";

    if (pack.stations.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent =
        "NO STATION ICAOS CONFIGURED — ENTRIES DEFAULT TO ALL STATIONS";
      staList.appendChild(empty);
    } else {
      for (const icao of pack.stations) {
        const row = document.createElement("div");
        row.className = "studio-list-row";
        row.dataset.stationIcao = icao;
        const pCnt = pack.phoneBook.filter((p) =>
          p.stations.includes(icao)
        ).length;
        const lCnt = pack.links.filter((l) => l.stations.includes(icao)).length;

        const left = document.createElement("span");
        left.className = "studio-row-primary slashed-nums";
        left.textContent = icao;
        const rightWrap = document.createElement("div");
        rightWrap.className = "studio-row-tools";
        const meta = document.createElement("span");
        meta.className = "studio-row-meta slashed-nums";
        meta.textContent = `${pCnt} CONTACT(S) • ${lCnt} LINK(S)`;

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-secondary btn-xs";
        delBtn.textContent = "DELETE";
        delBtn.addEventListener("click", () => {
          const singleScoped =
            pack.phoneBook.filter(
              (p) => p.stations.length === 1 && p.stations[0] === icao
            ).length +
            pack.links.filter(
              (l) => l.stations.length === 1 && l.stations[0] === icao
            ).length;
          const note =
            singleScoped > 0
              ? ` (${singleScoped} ENTRY(IES) SCOPED ONLY TO ${icao} WILL REVERT TO ALL STATIONS)`
              : "";
          void openConfirmModal({
            title: "DELETE STATION",
            message: `DELETE STATION "${icao}"${note}?`,
            cancelLabel: "CANCEL",
            confirmLabel: "DELETE STATION",
            tone: "danger",
            closeOnBackdrop: false
          }).then((ok) => {
            if (!ok) return;
            const stripStation = (list: readonly string[]): string[] => {
              const next = list.filter((s) => s !== icao);
              return next.length > 0 ? next : ["ALL"];
            };
            pack.stations = pack.stations.filter((s) => s !== icao);
            pack.phoneBook = pack.phoneBook.map((p) => ({
              ...p,
              stations: stripStation(p.stations)
            }));
            pack.links = pack.links.map((l) => ({
              ...l,
              stations: stripStation(l.stations)
            }));
            commitStudioPackMutation();
            showToast(`DELETED STATION ${icao}`, "info");
          });
        });

        rightWrap.append(meta, delBtn);
        row.append(left, rightWrap);
        staList.appendChild(row);
      }
    }

    const newStaIn = document.createElement("input");
    newStaIn.type = "text";
    newStaIn.id = "inp-studio-new-station";
    newStaIn.maxLength = 4;
    newStaIn.placeholder = "4-LETTER ICAO CODE";

    const addStaBtn = document.createElement("button");
    addStaBtn.type = "button";
    addStaBtn.id = "btn-studio-add-station";
    addStaBtn.className = "btn-secondary";
    addStaBtn.textContent = "+ ADD STATION";
    addStaBtn.addEventListener("click", () => {
      const raw = newStaIn.value.trim().toUpperCase();
      if (!raw || raw === "ALL" || !/^[A-Z0-9]{3,4}$/.test(raw)) {
        showToast("ENTER A 3- OR 4-LETTER STATION CODE", "error", TOAST_NOTICE_MS);
        return;
      }
      const icao = toIcaoStation(raw);
      if (icao.length !== 4) {
        showToast("ENTER A VALID 4-LETTER ICAO CODE", "error", TOAST_NOTICE_MS);
        return;
      }
      if (pack.stations.includes(icao)) {
        showToast(`STATION ${icao} ALREADY EXISTS`, "error", TOAST_NOTICE_MS);
        return;
      }
      pack.stations = [...pack.stations, icao];
      newStaIn.value = "";
      commitStudioPackMutation();
      showToast(`ADDED STATION ${icao}`, "success");
    });

    const staAddRow = document.createElement("div");
    staAddRow.className = "studio-add-inline-grid";
    staAddRow.append(
      buildStudioLabeledField(
        "STATION ICAO",
        "inp-studio-new-station",
        newStaIn
      ),
      addStaBtn
    );
    staSec.append(staHead, staList, staAddRow);
    paneHost.append(catSec, staSec);
    return;
  }

  // PHONE BOOK OR LINKS SUB-TAB
  const isPhone = sel.directorySubTab === "phone";
  const allStations = collectAvailableStations(pack);
  const activeStation =
    sel.directoryStationFilter === "ALL" ||
    allStations.includes(sel.directoryStationFilter)
      ? sel.directoryStationFilter
      : "ALL";
  const activeCategory =
    sel.directoryCategoryFilter === "ALL" ||
    pack.categories.includes(sel.directoryCategoryFilter)
      ? sel.directoryCategoryFilter
      : "ALL";

  const staFilterSel = document.createElement("select");
  staFilterSel.id = "sel-studio-dir-filter-station";
  const allStaOpt = document.createElement("option");
  allStaOpt.value = "ALL";
  allStaOpt.textContent = "ALL STATIONS";
  staFilterSel.appendChild(allStaOpt);
  for (const s of allStations) {
    const opt = document.createElement("option");
    opt.value = s;
    opt.textContent = s;
    staFilterSel.appendChild(opt);
  }
  staFilterSel.value = activeStation;
  staFilterSel.addEventListener("change", () => {
    updateStudioSelection({ directoryStationFilter: staFilterSel.value });
  });

  const catFilterSel = document.createElement("select");
  catFilterSel.id = "sel-studio-dir-filter-category";
  const allCatOpt = document.createElement("option");
  allCatOpt.value = "ALL";
  allCatOpt.textContent = "ALL CATEGORIES";
  catFilterSel.appendChild(allCatOpt);
  for (const c of pack.categories) {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c;
    catFilterSel.appendChild(opt);
  }
  catFilterSel.value = activeCategory;
  catFilterSel.addEventListener("change", () => {
    updateStudioSelection({ directoryCategoryFilter: catFilterSel.value });
  });

  const addEntryBtn = document.createElement("button");
  addEntryBtn.type = "button";
  addEntryBtn.id = isPhone ? "btn-studio-add-phone" : "btn-studio-add-link";
  addEntryBtn.className = "btn-primary btn-with-icon";
  addEntryBtn.append(
    createUiIcon("plus"),
    document.createTextNode("+ ADD ENTRY")
  );
  addEntryBtn.addEventListener("click", () => {
    openStudioDirectoryEntryModal({
      pack,
      kind: isPhone ? "phone" : "link"
    });
  });

  const bulkBtn = document.createElement("button");
  bulkBtn.type = "button";
  bulkBtn.id = isPhone
    ? "btn-studio-bulk-import-phone"
    : "btn-studio-bulk-import-links";
  bulkBtn.className = "btn-secondary";
  bulkBtn.textContent = "BULK IMPORT";
  bulkBtn.addEventListener("click", () => {
    openStudioBulkDirectoryImportModal(pack, isPhone ? "phone" : "links");
  });

  const exportQrBtn = document.createElement("button");
  exportQrBtn.type = "button";
  exportQrBtn.id = isPhone
    ? "btn-studio-export-phone-qr"
    : "btn-studio-export-links-qr";
  exportQrBtn.className = "btn-secondary btn-with-icon";
  exportQrBtn.append(
    createUiIcon("qrFinder"),
    document.createTextNode("EXPORT STATION QR")
  );

  const filterGrid = document.createElement("div");
  filterGrid.className = "studio-add-inline-grid";
  filterGrid.append(
    buildStudioLabeledField(
      "FILTER STATION",
      "sel-studio-dir-filter-station",
      staFilterSel
    ),
    buildStudioLabeledField(
      "FILTER CATEGORY",
      "sel-studio-dir-filter-category",
      catFilterSel
    ),
    addEntryBtn,
    bulkBtn,
    exportQrBtn
  );
  paneHost.appendChild(filterGrid);

  if (isPhone) {
    const filtered = pack.phoneBook.filter((p) =>
      matchesDirectoryFilters(p, activeStation, activeCategory)
    );
    exportQrBtn.addEventListener("click", () => {
      if (filtered.length === 0) {
        showToast("NO CONTACTS IN CURRENT FILTER", "error", TOAST_NOTICE_MS);
        return;
      }
      const distinctCats = Array.from(new Set(filtered.map((p) => p.category)));
      const qrCategory =
        activeCategory !== "ALL"
          ? activeCategory
          : distinctCats.length === 1
            ? distinctCats[0]!
            : "";
      if (!qrCategory) {
        showToast(
          "FILTER TO ONE CATEGORY BEFORE EXPORTING STATION QR",
          "error",
          TOAST_NOTICE_MS
        );
        return;
      }
      const qrStations = activeStation === "ALL" ? ["ALL"] : [activeStation];
      openStudioInContextQrModal({
        modalId: "modal_studio_phone_qr",
        title: `${qrCategory} PHONE QR (${qrStations[0]})`,
        subtitle: "SCAN IN DOWNLOCK HUD LIBRARY TO IMPORT PHONE CONTACTS",
        result: buildStudioStationPhoneQrPayload({
          packId: pack.packId,
          category: qrCategory,
          stations: qrStations,
          entries: filtered
        })
      });
    });

    const list = document.createElement("div");
    list.id = "studio-phone-list";
    list.className = "studio-divided-list";
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "NO PHONE CONTACTS MATCH CURRENT FILTER";
      list.appendChild(empty);
    } else {
      for (const entry of filtered) {
        const row = document.createElement("div");
        row.className = "studio-list-row";
        row.dataset.phoneId = entry.packItemId;
        const left = document.createElement("div");
        left.className = "studio-row-stack";
        const p = document.createElement("span");
        p.className = "studio-row-primary slashed-nums";
        p.textContent = `${entry.name} • ${entry.number}`;
        const m = document.createElement("span");
        m.className = "studio-row-meta";
        m.textContent = entry.description
          ? `${entry.category} • ${entry.stations.join(", ")} • ${entry.description.toUpperCase()}`
          : `${entry.category} • ${entry.stations.join(", ")}`;
        left.append(p, m);

        const tools = document.createElement("div");
        tools.className = "studio-row-tools";
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn-secondary btn-xs";
        editBtn.textContent = "EDIT";
        editBtn.addEventListener("click", () => {
          openStudioDirectoryEntryModal({ pack, kind: "phone", existing: entry });
        });
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-secondary btn-xs";
        delBtn.textContent = "DELETE";
        delBtn.addEventListener("click", () => {
          void openConfirmModal({
            title: "DELETE CONTACT",
            message: `DELETE CONTACT "${entry.name}"?`,
            cancelLabel: "CANCEL",
            confirmLabel: "DELETE CONTACT",
            tone: "danger",
            closeOnBackdrop: false
          }).then((ok) => {
            if (!ok) return;
            pack.phoneBook = pack.phoneBook.filter(
              (x) => x.packItemId !== entry.packItemId
            );
            commitStudioPackMutation();
            showToast("CONTACT DELETED", "info");
          });
        });
        tools.append(editBtn, delBtn);
        row.append(left, tools);
        list.appendChild(row);
      }
    }
    paneHost.appendChild(list);
    return;
  }

  const filteredLinks = pack.links.filter((l) =>
    matchesDirectoryFilters(l, activeStation, activeCategory)
  );
  exportQrBtn.addEventListener("click", () => {
    if (filteredLinks.length === 0) {
      showToast("NO HTTPS LINKS IN CURRENT FILTER", "error", TOAST_NOTICE_MS);
      return;
    }
    const distinctCats = Array.from(
      new Set(filteredLinks.map((l) => l.category))
    );
    const qrCategory =
      activeCategory !== "ALL"
        ? activeCategory
        : distinctCats.length === 1
          ? distinctCats[0]!
          : "";
    if (!qrCategory) {
      showToast(
        "FILTER TO ONE CATEGORY BEFORE EXPORTING STATION QR",
        "error",
        TOAST_NOTICE_MS
      );
      return;
    }
    const qrStations = activeStation === "ALL" ? ["ALL"] : [activeStation];
    openStudioInContextQrModal({
      modalId: "modal_studio_links_qr",
      title: `${qrCategory} LINKS QR (${qrStations[0]})`,
      subtitle: "SCAN IN DOWNLOCK HUD LIBRARY TO IMPORT HTTPS LINKS",
      result: buildStudioStationLinksQrPayload({
        packId: pack.packId,
        category: qrCategory,
        stations: qrStations,
        entries: filteredLinks
      })
    });
  });

  const list = document.createElement("div");
  list.id = "studio-links-list";
  list.className = "studio-divided-list";
  if (filteredLinks.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent = "NO HTTPS LINKS MATCH CURRENT FILTER";
    list.appendChild(empty);
  } else {
    for (const entry of filteredLinks) {
      const row = document.createElement("div");
      row.className = "studio-list-row";
      row.dataset.linkId = entry.packItemId;
      const left = document.createElement("div");
      left.className = "studio-row-stack";
      const p = document.createElement("span");
      p.className = "studio-row-primary";
      p.textContent = entry.title;
      const m = document.createElement("span");
      m.className = "studio-row-meta sentence-case";
      m.textContent = `${entry.url} • ${entry.category} • ${entry.stations.join(", ")}`;
      left.append(p, m);

      const tools = document.createElement("div");
      tools.className = "studio-row-tools";
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn-secondary btn-xs";
      editBtn.textContent = "EDIT";
      editBtn.addEventListener("click", () => {
        openStudioDirectoryEntryModal({ pack, kind: "link", existing: entry });
      });
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-secondary btn-xs";
      delBtn.textContent = "DELETE";
      delBtn.addEventListener("click", () => {
        void openConfirmModal({
          title: "DELETE LINK",
          message: `DELETE HTTPS LINK "${entry.title}"?`,
          cancelLabel: "CANCEL",
          confirmLabel: "DELETE LINK",
          tone: "danger",
          closeOnBackdrop: false
        }).then((ok) => {
          if (!ok) return;
          pack.links = pack.links.filter(
            (x) => x.packItemId !== entry.packItemId
          );
          commitStudioPackMutation();
          showToast("HTTPS LINK DELETED", "info");
        });
      });
      tools.append(editBtn, delBtn);
      row.append(left, tools);
      list.appendChild(row);
    }
  }
  paneHost.appendChild(list);
}
