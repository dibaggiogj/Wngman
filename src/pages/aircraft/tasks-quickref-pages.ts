import {
  getActiveAircraft,
  inspectTaskCowlLayoutCompatibility,
  stageDeferredAircraftTaskLoad
} from "@entities/aircraft/store";
import {
  getQuickRefDocsForFleet,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  countFleetSpecificTasksHiddenWhenUnset,
  getTasksForAircraftFleet,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import { requestLibraryTab } from "@entities/toolkit/store";
import {
  createSortModeToggleButton,
  type LibrarySortMode
} from "@pages/shared/fleet-manufacturer-tabs";
import { ATA_CHAPTERS } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatByteSize } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createUiIcon, wrapInputWithClearButton } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export { mountCowlsPage } from "@pages/aircraft/cowls-page";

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

let taskStageInFlight = false;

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
    if (taskStageInFlight) return;
    const ac = getActiveAircraft();
    if (!ac || ac.id !== aircraftId) return;
    taskStageInFlight = true;
    void (async () => {
      try {
        const compat = inspectTaskCowlLayoutCompatibility(ac, task);
        if (compat.unmappedSteps.length > 0) {
          const labels = compat.unmappedSteps.map((s) => s.label).join(", ");
          const ok = await openConfirmModal({
            message: `TASK "${task.title}" INCLUDES COWL / DOOR STEP(S) NOT ON ${ac.tail} (${labels}). LOAD REMAINING STEPS ANYWAY?`,
            cancelLabel: "CANCEL",
            confirmLabel: "LOAD TASK",
            tone: "primary"
          });
          if (!ok) return;
        }
        emitAppEvent("navigate", { page: "overview" });
        stageDeferredAircraftTaskLoad(aircraftId, task);
      } finally {
        taskStageInFlight = false;
      }
    })();
  });
  return btn;
}

export function mountTasksPage(container: HTMLElement): void {
  container.innerHTML = "";
  let searchQuery = "";
  let sortMode: LibrarySortMode = "ata";
  const expandedAtas = new Set<string>(["71/72 POWERPLANT / ENG", "24 ELEC", "GENERAL"]);

  const topBar = document.createElement("div");
  topBar.className = "subpage-top-bar";
  topBar.dataset.singleRow = "true";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-back-ov";
  const backArrow = document.createElement("span");
  backArrow.className = "btn-back-arrow";
  backArrow.setAttribute("aria-hidden", "true");
  backArrow.appendChild(createUiIcon("arrowLeft", { className: "back-arrow-svg" }));
  const backTail = document.createElement("span");
  backTail.className = "btn-back-tail";
  backTail.textContent = "AIRCRAFT";
  backBtn.append(backArrow, backTail);
  backBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "overview" }));

  const pageTitle = document.createElement("span");
  pageTitle.className = "subpage-quiet-title";
  pageTitle.textContent = "TASKS";
  topBar.append(backBtn, pageTitle);

  const searchRow = document.createElement("div");
  searchRow.className = "docs-search-row subpage-search-strip";
  searchRow.dataset.singleRow = "true";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.placeholder = "SEARCH TASKS...";
  const searchClear = wrapInputWithClearButton(searchInput, "CLEAR TASK SEARCH");

  const sortToggle = createSortModeToggleButton(
    () => sortMode,
    (nextMode) => {
      sortMode = nextMode;
      renderTasks();
    }
  );
  sortToggle.buttonEl.id = "btn-ac-tasks-sort";

  searchRow.append(searchClear.wrapEl, sortToggle.buttonEl);

  const listHost = document.createElement("div");
  listHost.className = "doc-items-stack";

  container.append(topBar, searchRow, listHost);

  const renderTasks = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    backTail.textContent = ac.tail;
    backBtn.setAttribute("aria-label", `BACK TO ${ac.tail} OVERVIEW`);
    backBtn.title = `BACK TO ${ac.tail}`;
    sortToggle.syncLabel();

    const tasks = getTasksForAircraftFleet(ac.fleet, searchQuery, ac.etops);
    listHost.innerHTML = "";

    if (!ac.fleet.trim()) {
      const hiddenFleetCount = countFleetSpecificTasksHiddenWhenUnset(searchQuery);
      const unsetBox = document.createElement("div");
      unsetBox.className = "card";
      unsetBox.id = "tasks-unset-fleet-banner";
      const unsetNote = document.createElement("div");
      unsetNote.className = "empty-note";
      setNonDanglingText(
        unsetNote,
        hiddenFleetCount > 0
          ? `FLEET NOT SET FOR ${ac.tail} — SHOWING ALL-FLEETS TASKS ONLY (${hiddenFleetCount} FLEET TASK(S) HIDDEN)`
          : `FLEET NOT SET FOR ${ac.tail} — SHOWING ALL-FLEETS TASKS ONLY`
      );
      const setFleetBtn = document.createElement("button");
      setFleetBtn.type = "button";
      setFleetBtn.id = "btn-tasks-set-fleet";
      setFleetBtn.className = "btn-primary btn-full";
      setFleetBtn.textContent = "SET AIRCRAFT FLEET";
      setFleetBtn.addEventListener("click", () => {
        void loadLazyChunk("AC_FLEET_MODAL_TASKS", () =>
          import("@pages/aircraft/aircraft-status-modal")
        ).then(({ openAircraftFleetPickerModal }) => {
          openAircraftFleetPickerModal(ac.id, ac.fleet);
        });
      });
      unsetBox.append(unsetNote, setFleetBtn);
      listHost.appendChild(unsetBox);
    }

    if (tasks.length === 0) {
      const emptyWrap = document.createElement("div");
      emptyWrap.className = "subpage-empty-stack";
      const empty = document.createElement("div");
      empty.className = "empty-note";
      if (searchQuery) {
        empty.textContent = "NO MATCHING PERSONAL TASKS FOUND";
        emptyWrap.appendChild(empty);
      } else {
        const fleetName = ac.fleet.trim();
        setTwoDisplayHeading(
          empty,
          fleetName
            ? `NO PERSONAL TASKS FOR ${fleetName} YET`
            : "NO PERSONAL TASKS FOR THIS FLEET YET",
          "BUILD OR SCAN ONE IN LIBRARY",
          " — "
        );
        const openLibBtn = document.createElement("button");
        openLibBtn.type = "button";
        openLibBtn.className = "btn-secondary subpage-open-lib-btn";
        openLibBtn.textContent = "OPEN LIBRARY";
        openLibBtn.addEventListener("click", () => {
          requestLibraryTab("tasks");
          emitAppEvent("navigate", { page: "library" });
        });
        emptyWrap.append(empty, openLibBtn);
      }
      listHost.appendChild(emptyWrap);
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
      nameSpan.className = "doc-folder-head-lead";
      const ataTxt = document.createElement("span");
      setNonDanglingText(ataTxt, ata);
      nameSpan.append(
        createUiIcon(isOpen ? "chevronUp" : "chevronDown", {
          className: "ui-disclosure-chevron"
        }),
        ataTxt
      );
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
  kindPill.className = "pill doc-kind-badge";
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

  const shareCardLazy = (cardDoc: LocalDocumentMeta): void => {
    void loadLazyChunk("QR_SHARE_CARD", () =>
      import("@features/qr-sync/qr-modals")
    )
      .then(({ shareQuickRefCardViaQrOrFile }) =>
        shareQuickRefCardViaQrOrFile(cardDoc)
      )
      .catch(() => {
        showToast("SHARE MODULE UNAVAILABLE", "error");
      });
  };

  const openDoc = (): void => {
    void loadLazyChunk("DOC_VIEWER_MODAL", () =>
      import("@features/doc-viewer/viewer-modal")
    )
      .then(({ openDocumentViewerModal }) => {
        openDocumentViewerModal(doc, {
          onShareCardQr: (cardDoc) => shareCardLazy(cardDoc)
        });
      })
      .catch(() => {
        showToast("DOCUMENT VIEWER UNAVAILABLE", "error");
      });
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
      shareCardLazy(doc);
    } else {
      void loadLazyChunk("DOC_VIEWER_SHARE", () =>
        import("@features/doc-viewer/viewer-modal")
      )
        .then(({ shareOrDownloadLocalDocument }) =>
          shareOrDownloadLocalDocument(doc)
        )
        .catch(() => {
          showToast("SHARE MODULE UNAVAILABLE", "error");
        });
    }
  });

  actions.append(openBtn, shareBtn);
  row.append(main, actions);
  return row;
}

export function mountQuickRefPage(container: HTMLElement): void {
  container.innerHTML = "";
  let searchQuery = "";
  let sortMode: LibrarySortMode = "ata";
  const expandedAtas = new Set<string>(["71/72 POWERPLANT / ENG", "24 ELEC", "29 HYD"]);

  const topBar = document.createElement("div");
  topBar.className = "subpage-top-bar";
  topBar.dataset.singleRow = "true";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-back-ov";
  const backArrow = document.createElement("span");
  backArrow.className = "btn-back-arrow";
  backArrow.setAttribute("aria-hidden", "true");
  backArrow.appendChild(createUiIcon("arrowLeft", { className: "back-arrow-svg" }));
  const backTail = document.createElement("span");
  backTail.className = "btn-back-tail";
  backTail.textContent = "AIRCRAFT";
  backBtn.append(backArrow, backTail);
  backBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "overview" }));

  const pageTitle = document.createElement("span");
  pageTitle.className = "subpage-quiet-title";
  pageTitle.textContent = "QUICK REF";
  topBar.append(backBtn, pageTitle);

  const searchRow = document.createElement("div");
  searchRow.className = "docs-search-row subpage-search-strip";
  searchRow.dataset.singleRow = "true";
  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.placeholder = "SEARCH QUICK REF...";
  const searchClear = wrapInputWithClearButton(
    searchInput,
    "CLEAR QUICK REF SEARCH"
  );

  const sortToggle = createSortModeToggleButton(
    () => sortMode,
    (nextMode) => {
      sortMode = nextMode;
      renderQuickRef();
    }
  );
  sortToggle.buttonEl.id = "btn-ac-quickref-sort";

  searchRow.append(searchClear.wrapEl, sortToggle.buttonEl);

  const listHost = document.createElement("div");
  listHost.className = "doc-items-stack";

  container.append(topBar, searchRow, listHost);

  const renderQuickRef = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    backTail.textContent = ac.tail;
    backBtn.setAttribute("aria-label", `BACK TO ${ac.tail} OVERVIEW`);
    backBtn.title = `BACK TO ${ac.tail}`;
    sortToggle.syncLabel();
    listHost.innerHTML = "";

    if (!ac.fleet) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent =
        "SET FLEET ON AIRCRAFT OVERVIEW FIRST TO VIEW FLEET-MATCHED QUICK REF DOCUMENTS";
      listHost.appendChild(empty);
      return;
    }

    const docs = getQuickRefDocsForFleet(ac.fleet, searchQuery, ac.etops);
    if (docs.length === 0) {
      const emptyWrap = document.createElement("div");
      emptyWrap.className = "subpage-empty-stack";
      const empty = document.createElement("div");
      empty.className = "empty-note";
      setTwoDisplayHeading(
        empty,
        `NO LOCAL DOCUMENTS TAGGED TO ${ac.fleet} ON THIS DEVICE`,
        "ADD DOCS IN LIBRARY",
        " — "
      );
      const openLibBtn = document.createElement("button");
      openLibBtn.type = "button";
      openLibBtn.className = "btn-secondary subpage-open-lib-btn";
      openLibBtn.textContent = "OPEN LIBRARY";
      openLibBtn.addEventListener("click", () => {
        requestLibraryTab("docs");
        emitAppEvent("navigate", { page: "library" });
      });
      emptyWrap.append(empty, openLibBtn);
      listHost.appendChild(emptyWrap);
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
      nameSpan.className = "doc-folder-head-lead";
      const ataTxt = document.createElement("span");
      setNonDanglingText(ataTxt, ata);
      nameSpan.append(
        createUiIcon(isOpen ? "chevronUp" : "chevronDown", {
          className: "ui-disclosure-chevron"
        }),
        ataTxt
      );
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

  onAppEvent("aircraft_changed", renderQuickRef);
  onAppEvent("library_changed", renderQuickRef);
  renderQuickRef();
}
