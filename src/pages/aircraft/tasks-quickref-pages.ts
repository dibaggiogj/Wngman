import {
  applyTaskTemplateToAircraft,
  getActiveAircraft
} from "@entities/aircraft/store";
import {
  getQuickRefDocsForFleet,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  getTasksForAircraftFleet,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import { shareQuickRefCardViaQrOrFile } from "@features/qr-sync/qr-modals";
import { ATA_CHAPTERS } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatByteSize } from "@shared/lib/format";
import { showToast } from "@shared/ui/toast-modal";

type SortMode = "ata" | "az";

function groupByAtaOrdered<T extends { readonly ataChapter: string }>(
  items: readonly T[]
): [string, T[]][] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const key = item.ataChapter || "GENERAL";
    const arr = buckets.get(key) ?? [];
    arr.push(item);
    buckets.set(key, arr);
  }

  const orderedKeys = Array.from(buckets.keys()).sort((a, b) => {
    const ia = ATA_CHAPTERS.indexOf(a);
    const ib = ATA_CHAPTERS.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  return orderedKeys.map((k) => [k, buckets.get(k) ?? []]);
}

function createTaskCardElement(
  aircraftId: string,
  task: TaskTemplateRecord
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "routine-task-card";

  const titleEl = document.createElement("div");
  titleEl.className = "doc-item-title";
  titleEl.textContent = task.title;

  const metaEl = document.createElement("div");
  metaEl.className = "doc-item-meta";
  const parts: string[] = [task.ataChapter];
  if (task.lotoSteps.length > 0) parts.push(`${task.lotoSteps.length} LOTO`);
  if (task.cowlSteps.length > 0) parts.push(`${task.cowlSteps.length} COWL/DOOR`);
  if (task.noteSteps.length > 0) parts.push(`${task.noteSteps.length} NOTE`);
  parts.push(task.allFleets ? "ALL FLEETS" : task.effectivity.join(" / "));
  metaEl.textContent = parts.join(" • ");

  btn.append(titleEl, metaEl);
  btn.addEventListener("click", () => {
    void (async () => {
      await applyTaskTemplateToAircraft(aircraftId, task);
      showToast(`LOADED TASK: ${task.title}`, "success");
      emitAppEvent("navigate", { page: "overview" });
    })();
  });
  return btn;
}

export function mountTasksPage(container: HTMLElement): void {
  container.innerHTML = "";
  let searchQuery = "";
  let sortMode: SortMode = "ata";
  const expandedAtas = new Set<string>(["71/72 POWERPLANT / ENG", "24 ELEC", "GENERAL"]);

  const header = document.createElement("div");
  header.className = "page-header";
  const titleEl = document.createElement("h1");
  titleEl.textContent = "TASKS";

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions";
  const libBtn = document.createElement("button");
  libBtn.type = "button";
  libBtn.className = "btn-secondary";
  libBtn.textContent = "TASK BUILDER";
  libBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "library" }));

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-secondary";
  backBtn.textContent = "← AIRCRAFT";
  backBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "overview" }));

  headerActions.append(libBtn, backBtn);
  header.append(titleEl, headerActions);

  const filterCard = document.createElement("div");
  filterCard.className = "card";
  const searchRow = document.createElement("div");
  searchRow.className = "docs-search-row";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.placeholder = "SEARCH PERSONAL TASKS...";

  const sortWrap = document.createElement("div");
  sortWrap.className = "docs-sort-toggle";
  const ataSortBtn = document.createElement("button");
  ataSortBtn.type = "button";
  ataSortBtn.className = "btn-secondary active-chip";
  ataSortBtn.textContent = "ATA TREE";
  const azSortBtn = document.createElement("button");
  azSortBtn.type = "button";
  azSortBtn.className = "btn-secondary";
  azSortBtn.textContent = "A–Z";

  sortWrap.append(ataSortBtn, azSortBtn);
  searchRow.append(searchInput, sortWrap);
  filterCard.appendChild(searchRow);

  const listHost = document.createElement("div");
  listHost.className = "doc-items-stack";

  container.append(header, filterCard, listHost);

  const renderTasks = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    titleEl.textContent = `TASKS — ${ac.tail}${ac.fleet ? ` (${ac.fleet})` : ""}`;
    ataSortBtn.classList.toggle("active-chip", sortMode === "ata");
    azSortBtn.classList.toggle("active-chip", sortMode === "az");

    const tasks = getTasksForAircraftFleet(ac.fleet, searchQuery);
    listHost.innerHTML = "";

    if (tasks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = searchQuery
        ? "NO MATCHING PERSONAL TASKS FOUND"
        : "NO PERSONAL TASKS FOR THIS FLEET YET — BUILD OR SCAN ONE IN LIBRARY";
      listHost.appendChild(empty);
      return;
    }

    if (sortMode === "az" || searchQuery.trim().length > 0) {
      for (const t of tasks) {
        listHost.appendChild(createTaskCardElement(ac.id, t));
      }
      return;
    }

    for (const [ata, bucket] of groupByAtaOrdered(tasks)) {
      const folder = document.createElement("div");
      folder.className = "doc-folder";
      const isOpen = expandedAtas.has(ata);

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "doc-folder-toggle";
      const nameSpan = document.createElement("span");
      nameSpan.textContent = `${isOpen ? "▾" : "▸"} ${ata}`;
      const countSpan = document.createElement("span");
      countSpan.className = "pill";
      countSpan.textContent = String(bucket.length);
      toggleBtn.append(nameSpan, countSpan);

      const body = document.createElement("div");
      body.className = isOpen ? "doc-folder-body" : "doc-folder-body hidden";
      for (const t of bucket) {
        body.appendChild(createTaskCardElement(ac.id, t));
      }

      toggleBtn.addEventListener("click", () => {
        if (expandedAtas.has(ata)) expandedAtas.delete(ata);
        else expandedAtas.add(ata);
        renderTasks();
      });

      folder.append(toggleBtn, body);
      listHost.appendChild(folder);
    }
  };

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderTasks();
  });
  ataSortBtn.addEventListener("click", () => {
    sortMode = "ata";
    renderTasks();
  });
  azSortBtn.addEventListener("click", () => {
    sortMode = "az";
    renderTasks();
  });

  onAppEvent("aircraft_changed", renderTasks);
  onAppEvent("library_changed", renderTasks);
  renderTasks();
}

function createQuickRefDocRow(doc: LocalDocumentMeta): HTMLElement {
  const row = document.createElement("div");
  row.className = "doc-item-row";

  const main = document.createElement("div");
  main.className = "doc-item-main";

  const titleLine = document.createElement("div");
  titleLine.className = "doc-item-title-line";
  const kindPill = document.createElement("span");
  kindPill.className = "pill pill-amber";
  kindPill.textContent = doc.kind.toUpperCase();
  const titleSpan = document.createElement("span");
  titleSpan.className = "doc-item-title";
  titleSpan.textContent = doc.title;
  titleLine.append(kindPill, titleSpan);

  const metaLine = document.createElement("div");
  metaLine.className = "doc-item-meta";
  const localSpan = document.createElement("span");
  localSpan.className = "doc-cached-ok";
  localSpan.textContent = "STORED ON THIS DEVICE";
  const infoSpan = document.createElement("span");
  infoSpan.textContent = `• ${doc.ataChapter} • ${formatByteSize(doc.fileSize)}`;
  metaLine.append(localSpan, infoSpan);

  const openDoc = (): void => {
    void import("@features/doc-viewer/viewer-modal").then(
      ({ openDocumentViewerModal }) => {
        openDocumentViewerModal(doc, {
          onShareCardQr: (cardDoc) => shareQuickRefCardViaQrOrFile(cardDoc)
        });
      }
    );
  };

  main.append(titleLine, metaLine);
  main.addEventListener("click", openDoc);

  const actions = document.createElement("div");
  actions.className = "doc-item-actions";

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "btn-primary btn-xs";
  openBtn.textContent = "OPEN";
  openBtn.addEventListener("click", openDoc);

  const shareBtn = document.createElement("button");
  shareBtn.type = "button";
  shareBtn.className = "btn-secondary btn-xs";
  shareBtn.textContent = doc.kind === "card" ? "QR / SHARE" : "SHARE / AIRDROP";
  shareBtn.addEventListener("click", () => {
    if (doc.kind === "card") {
      void shareQuickRefCardViaQrOrFile(doc);
    } else {
      void import("@features/doc-viewer/viewer-modal").then(
        ({ shareOrDownloadLocalDocument }) => shareOrDownloadLocalDocument(doc)
      );
    }
  });

  actions.append(openBtn, shareBtn);
  row.append(main, actions);
  return row;
}

export function mountQuickRefPage(container: HTMLElement): void {
  container.innerHTML = "";
  let searchQuery = "";
  let sortMode: SortMode = "ata";
  const expandedAtas = new Set<string>(["71/72 POWERPLANT / ENG", "24 ELEC", "29 HYD"]);

  const header = document.createElement("div");
  header.className = "page-header";
  const titleEl = document.createElement("h1");
  titleEl.textContent = "QUICK REF";

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions";
  const libBtn = document.createElement("button");
  libBtn.type = "button";
  libBtn.className = "btn-secondary";
  libBtn.textContent = "LIBRARY";
  libBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "library" }));

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-secondary";
  backBtn.textContent = "← AIRCRAFT";
  backBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "overview" }));

  headerActions.append(libBtn, backBtn);
  header.append(titleEl, headerActions);

  const filterCard = document.createElement("div");
  filterCard.className = "card";
  const searchRow = document.createElement("div");
  searchRow.className = "docs-search-row";
  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.placeholder = "SEARCH FLEET QUICK REF DOCS...";

  const sortWrap = document.createElement("div");
  sortWrap.className = "docs-sort-toggle";
  const ataSortBtn = document.createElement("button");
  ataSortBtn.type = "button";
  ataSortBtn.className = "btn-secondary active-chip";
  ataSortBtn.textContent = "ATA TREE";
  const azSortBtn = document.createElement("button");
  azSortBtn.type = "button";
  azSortBtn.className = "btn-secondary";
  azSortBtn.textContent = "A–Z";

  sortWrap.append(ataSortBtn, azSortBtn);
  searchRow.append(searchInput, sortWrap);
  filterCard.appendChild(searchRow);

  const listHost = document.createElement("div");
  listHost.className = "doc-items-stack";

  container.append(header, filterCard, listHost);

  const renderQuickRef = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    titleEl.textContent = `QUICK REF — ${ac.tail}${ac.fleet ? ` (${ac.fleet})` : ""}`;
    ataSortBtn.classList.toggle("active-chip", sortMode === "ata");
    azSortBtn.classList.toggle("active-chip", sortMode === "az");
    listHost.innerHTML = "";

    if (!ac.fleet) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent =
        "SET FLEET ON AIRCRAFT OVERVIEW FIRST TO VIEW FLEET-MATCHED QUICK REF DOCUMENTS";
      listHost.appendChild(empty);
      return;
    }

    const docs = getQuickRefDocsForFleet(ac.fleet, searchQuery);
    if (docs.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = `NO LOCAL DOCUMENTS TAGGED TO ${ac.fleet} ON THIS DEVICE — ADD DOCS IN LIBRARY`;
      listHost.appendChild(empty);
      return;
    }

    if (sortMode === "az" || searchQuery.trim().length > 0) {
      for (const doc of docs) {
        listHost.appendChild(createQuickRefDocRow(doc));
      }
      return;
    }

    for (const [ata, bucket] of groupByAtaOrdered(docs)) {
      const folder = document.createElement("div");
      folder.className = "doc-folder";
      const isOpen = expandedAtas.has(ata);

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "doc-folder-toggle";
      const nameSpan = document.createElement("span");
      nameSpan.textContent = `${isOpen ? "▾" : "▸"} ${ata}`;
      const countSpan = document.createElement("span");
      countSpan.className = "pill";
      countSpan.textContent = String(bucket.length);
      toggleBtn.append(nameSpan, countSpan);

      const body = document.createElement("div");
      body.className = isOpen ? "doc-folder-body" : "doc-folder-body hidden";
      for (const doc of bucket) {
        body.appendChild(createQuickRefDocRow(doc));
      }

      toggleBtn.addEventListener("click", () => {
        if (expandedAtas.has(ata)) expandedAtas.delete(ata);
        else expandedAtas.add(ata);
        renderQuickRef();
      });

      folder.append(toggleBtn, body);
      listHost.appendChild(folder);
    }
  };

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderQuickRef();
  });
  ataSortBtn.addEventListener("click", () => {
    sortMode = "ata";
    renderQuickRef();
  });
  azSortBtn.addEventListener("click", () => {
    sortMode = "az";
    renderQuickRef();
  });

  onAppEvent("aircraft_changed", renderQuickRef);
  onAppEvent("library_changed", renderQuickRef);
  renderQuickRef();
}
