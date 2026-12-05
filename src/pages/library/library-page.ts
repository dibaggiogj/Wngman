import { getAllDocuments, getLibraryDocsFiltered } from "@entities/docs/store";
import { getProfile } from "@entities/profile/store";
import { getAllTaskTemplates } from "@entities/tasks/store";
import {
  exportLibraryZipArchive,
  importLibraryZipArchive,
  pickLocalFile
} from "@features/backup-io/backup-io";
import { openQrScannerModal } from "@features/qr-sync/qr-modals";
import {
  buildLibraryDocRow,
  buildLibraryTaskRow,
  groupItemsByAta,
  openQrHelpModal
} from "@pages/library/library-rows";
import { sortFleetCodes } from "@shared/config/fleets";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { showToast } from "@shared/ui/toast-modal";

type LibraryTab = "docs" | "tasks";
type SortMode = "ata" | "az";

export function mountLibraryPage(container: HTMLElement): void {
  container.innerHTML = "";
  let activeTab: LibraryTab = "docs";
  let docSearch = "";
  let docSort: SortMode = "ata";
  let docFilterPill = "ALL";
  const expandedDocAtas = new Set<string>(["71/72 POWERPLANT / ENG", "24 ELEC", "GENERAL"]);

  let taskSearch = "";
  let taskSort: SortMode = "ata";
  const expandedTaskAtas = new Set<string>(["71/72 POWERPLANT / ENG", "24 ELEC", "GENERAL"]);

  const header = document.createElement("div");
  header.className = "page-header";
  const h1 = document.createElement("h1");
  h1.textContent = "LIBRARY";

  const ioBar = document.createElement("div");
  ioBar.className = "lib-io-bar";

  const exportZipBtn = document.createElement("button");
  exportZipBtn.type = "button";
  exportZipBtn.className = "btn-secondary";
  exportZipBtn.textContent = "EXPORT LIBRARY";
  exportZipBtn.addEventListener("click", () => void exportLibraryZipArchive());

  const importZipBtn = document.createElement("button");
  importZipBtn.type = "button";
  importZipBtn.className = "btn-secondary";
  importZipBtn.textContent = "IMPORT LIBRARY";
  importZipBtn.addEventListener("click", () => {
    void (async () => {
      const file = await pickLocalFile(".zip,application/zip");
      if (!file) return;
      try {
        const res = await importLibraryZipArchive(file);
        showToast(`IMPORTED ${res.docsImported} DOC(S) & ${res.tasksImported} TASK(S)`, "success");
      } catch (err: unknown) {
        showToast(err instanceof Error ? err.message : "LIBRARY .ZIP IMPORT FAILED", "error");
      }
    })();
  });

  const boardQrBtn = document.createElement("button");
  boardQrBtn.type = "button";
  boardQrBtn.className = "btn-secondary";
  boardQrBtn.id = "btn-lib-board-qr";
  boardQrBtn.textContent = "ASSIGNMENT QR";
  boardQrBtn.addEventListener("click", () => {
    emitAppEvent("navigate", { page: "board-qr" });
  });

  const scanQrBtn = document.createElement("button");
  scanQrBtn.type = "button";
  scanQrBtn.className = "btn-secondary";
  scanQrBtn.textContent = "SCAN QR";
  scanQrBtn.addEventListener("click", () => openQrScannerModal());

  const qrHelpBtn = document.createElement("button");
  qrHelpBtn.type = "button";
  qrHelpBtn.className = "btn-help-q";
  qrHelpBtn.textContent = "?";
  qrHelpBtn.title = "QR SHARING HELP";
  qrHelpBtn.addEventListener("click", openQrHelpModal);

  ioBar.append(exportZipBtn, importZipBtn, boardQrBtn, scanQrBtn, qrHelpBtn);
  header.append(h1, ioBar);

  const modeTabs = document.createElement("div");
  modeTabs.className = "mode-tabs";
  const docsTabBtn = document.createElement("button");
  docsTabBtn.type = "button";
  docsTabBtn.className = "mode-tab-btn active";
  docsTabBtn.textContent = "DOCUMENTS";
  const tasksTabBtn = document.createElement("button");
  tasksTabBtn.type = "button";
  tasksTabBtn.className = "mode-tab-btn";
  tasksTabBtn.textContent = "TASK BUILDER";
  modeTabs.append(docsTabBtn, tasksTabBtn);

  const tabContentHost = document.createElement("div");
  tabContentHost.style.display = "flex";
  tabContentHost.style.flexDirection = "column";
  tabContentHost.style.gap = "12px";
  container.append(header, modeTabs, tabContentHost);

  const renderLibrary = (): void => {
    docsTabBtn.classList.toggle("active", activeTab === "docs");
    tasksTabBtn.classList.toggle("active", activeTab === "tasks");
    tabContentHost.innerHTML = "";

    if (activeTab === "docs") {
      const toolbarCard = document.createElement("div");
      toolbarCard.className = "card";
      const topRow = document.createElement("div");
      topRow.className = "docs-search-row";

      const addDocBtn = document.createElement("button");
      addDocBtn.type = "button";
      addDocBtn.className = "btn-primary";
      addDocBtn.textContent = "+ ADD DOCUMENT";
      addDocBtn.addEventListener("click", () => {
        void import("@pages/library/doc-task-modals").then(
          ({ openDocumentEditorModal }) => openDocumentEditorModal()
        );
      });

      const searchInput = document.createElement("input");
      searchInput.type = "text";
      searchInput.placeholder = "SEARCH LOCAL DOCUMENTS...";
      searchInput.value = docSearch;

      const sortGroup = document.createElement("div");
      sortGroup.className = "docs-sort-toggle";
      const ataBtn = document.createElement("button");
      ataBtn.type = "button";
      ataBtn.className = docSort === "ata" ? "btn-secondary active-chip" : "btn-secondary";
      ataBtn.textContent = "ATA TREE";
      const azBtn = document.createElement("button");
      azBtn.type = "button";
      azBtn.className = docSort === "az" ? "btn-secondary active-chip" : "btn-secondary";
      azBtn.textContent = "A–Z";
      sortGroup.append(ataBtn, azBtn);
      topRow.append(addDocBtn, searchInput, sortGroup);

      const filterRow = document.createElement("div");
      filterRow.className = "docs-filter-row";
      const allDocFleets = new Set<string>(getProfile().myFleets.fleets);
      for (const d of getAllDocuments()) {
        for (const fl of d.effectivity) allDocFleets.add(fl);
      }
      const pills = ["ALL", "GENERAL", ...sortFleetCodes(allDocFleets)];
      if (!pills.includes(docFilterPill)) docFilterPill = "ALL";
      for (const pillLabel of pills) {
        const pBtn = document.createElement("button");
        pBtn.type = "button";
        pBtn.className = docFilterPill === pillLabel ? "doc-filter-pill active" : "doc-filter-pill";
        pBtn.textContent = pillLabel;
        pBtn.addEventListener("click", () => {
          docFilterPill = pillLabel;
          renderLibrary();
        });
        filterRow.appendChild(pBtn);
      }

      toolbarCard.append(topRow, filterRow);
      const docsListHost = document.createElement("div");
      docsListHost.className = "doc-items-stack";
      tabContentHost.append(toolbarCard, docsListHost);

      const populateDocsList = (): void => {
        docsListHost.innerHTML = "";
        const filtered = getLibraryDocsFiltered(docFilterPill, docSearch);
        if (filtered.length === 0) {
          const empty = document.createElement("div");
          empty.className = "empty-note";
          empty.textContent = "NO LOCAL DOCUMENTS IN THIS VIEW — TAP + ADD DOCUMENT OR IMPORT LIBRARY";
          docsListHost.appendChild(empty);
          return;
        }
        if (docSort === "az" || docSearch.trim().length > 0) {
          for (const d of filtered) docsListHost.appendChild(buildLibraryDocRow(d));
          return;
        }
        for (const [ata, bucket] of groupItemsByAta(filtered)) {
          const folder = document.createElement("div");
          folder.className = "doc-folder";
          const isOpen = expandedDocAtas.has(ata);
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.className = "doc-folder-toggle";
          const s1 = document.createElement("span");
          s1.textContent = `${isOpen ? "▾" : "▸"} ${ata}`;
          const s2 = document.createElement("span");
          s2.className = "pill";
          s2.textContent = String(bucket.length);
          toggle.append(s1, s2);

          const body = document.createElement("div");
          body.className = isOpen ? "doc-folder-body" : "doc-folder-body hidden";
          for (const d of bucket) body.appendChild(buildLibraryDocRow(d));
          toggle.addEventListener("click", () => {
            if (expandedDocAtas.has(ata)) expandedDocAtas.delete(ata);
            else expandedDocAtas.add(ata);
            populateDocsList();
          });
          folder.append(toggle, body);
          docsListHost.appendChild(folder);
        }
      };

      searchInput.addEventListener("input", () => {
        docSearch = searchInput.value;
        populateDocsList();
      });
      ataBtn.addEventListener("click", () => {
        docSort = "ata";
        renderLibrary();
      });
      azBtn.addEventListener("click", () => {
        docSort = "az";
        renderLibrary();
      });
      populateDocsList();
      return;
    }

    const tbCard = document.createElement("div");
    tbCard.className = "card";
    const tbTop = document.createElement("div");
    tbTop.className = "docs-search-row";

    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "btn-primary";
    newBtn.textContent = "+ NEW TEMPLATE";
    newBtn.addEventListener("click", () => {
      void import("@pages/library/doc-task-modals").then(
        ({ openTaskTemplateEditorModal }) => openTaskTemplateEditorModal()
      );
    });

    const cfgBtn = document.createElement("button");
    cfgBtn.type = "button";
    cfgBtn.className = "btn-secondary";
    cfgBtn.textContent = "⚙ LOTO CONFIG";
    cfgBtn.addEventListener("click", () => {
      void import("@pages/aircraft/loto-config-modal").then(
        ({ openLotoConfigModal }) => openLotoConfigModal("items")
      );
    });

    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.placeholder = "SEARCH TASK TEMPLATES...";
    searchInput.value = taskSearch;

    const sortGroup = document.createElement("div");
    sortGroup.className = "docs-sort-toggle";
    const ataBtn = document.createElement("button");
    ataBtn.type = "button";
    ataBtn.className = taskSort === "ata" ? "btn-secondary active-chip" : "btn-secondary";
    ataBtn.textContent = "ATA TREE";
    const azBtn = document.createElement("button");
    azBtn.type = "button";
    azBtn.className = taskSort === "az" ? "btn-secondary active-chip" : "btn-secondary";
    azBtn.textContent = "A–Z";
    sortGroup.append(ataBtn, azBtn);
    tbTop.append(newBtn, cfgBtn, searchInput, sortGroup);
    tbCard.appendChild(tbTop);

    const tasksListHost = document.createElement("div");
    tasksListHost.className = "doc-items-stack";
    tabContentHost.append(tbCard, tasksListHost);

    const populateTasksList = (): void => {
      tasksListHost.innerHTML = "";
      const q = taskSearch.trim().toUpperCase();
      const filtered = getAllTaskTemplates().filter(
        (t) => !q || t.title.includes(q) || t.ataChapter.includes(q)
      );
      if (filtered.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-note";
        empty.textContent = "NO PERSONAL TASK TEMPLATES YET — TAP + NEW TEMPLATE OR SCAN QR";
        tasksListHost.appendChild(empty);
        return;
      }
      if (taskSort === "az" || q.length > 0) {
        for (const t of filtered) tasksListHost.appendChild(buildLibraryTaskRow(t));
        return;
      }
      for (const [ata, bucket] of groupItemsByAta(filtered)) {
        const folder = document.createElement("div");
        folder.className = "doc-folder";
        const isOpen = expandedTaskAtas.has(ata);
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "doc-folder-toggle";
        const s1 = document.createElement("span");
        s1.textContent = `${isOpen ? "▾" : "▸"} ${ata}`;
        const s2 = document.createElement("span");
        s2.className = "pill";
        s2.textContent = String(bucket.length);
        toggle.append(s1, s2);

        const body = document.createElement("div");
        body.className = isOpen ? "doc-folder-body" : "doc-folder-body hidden";
        for (const t of bucket) body.appendChild(buildLibraryTaskRow(t));
        toggle.addEventListener("click", () => {
          if (expandedTaskAtas.has(ata)) expandedTaskAtas.delete(ata);
          else expandedTaskAtas.add(ata);
          populateTasksList();
        });
        folder.append(toggle, body);
        tasksListHost.appendChild(folder);
      }
    };

    searchInput.addEventListener("input", () => {
      taskSearch = searchInput.value;
      populateTasksList();
    });
    ataBtn.addEventListener("click", () => {
      taskSort = "ata";
      renderLibrary();
    });
    azBtn.addEventListener("click", () => {
      taskSort = "az";
      renderLibrary();
    });
    populateTasksList();
  };

  docsTabBtn.addEventListener("click", () => {
    activeTab = "docs";
    renderLibrary();
  });
  tasksTabBtn.addEventListener("click", () => {
    activeTab = "tasks";
    renderLibrary();
  });

  onAppEvent("library_changed", renderLibrary);
  onAppEvent("profile_changed", renderLibrary);
  renderLibrary();
}
