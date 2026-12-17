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
import { requestLibraryTab, type LibraryTab } from "@entities/toolkit/store";
import {
  createSortModeToggleButton,
  groupItemsByAta,
  type LibrarySortMode
} from "@pages/shared/fleet-manufacturer-tabs";
import { sortFleetCodes } from "@shared/config/fleets";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatByteSize } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import {
  createDomBtn,
  createDomEl as tqEl
} from "@shared/ui/dom";
import {
  createUiIcon,
  setButtonIcon,
  wrapInputWithClearButton
} from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export { mountCowlsPage } from "@pages/aircraft/cowls-page";

function tqBtn(
  className: string,
  label: string,
  onClick?: () => void,
  id?: string
): HTMLButtonElement {
  return createDomBtn(className, label || undefined, onClick, id);
}

const createAcCompanyTag = (): HTMLSpanElement =>
  tqEl("span", "toolbox-placement-tag company-pack-tag", "COMPANY");

function appendAtaAccordionFolders<T extends { readonly ataChapter: string }>(
  listHost: HTMLElement,
  items: readonly T[],
  expandedAtas: Set<string>,
  buildRow: (item: T) => HTMLElement,
  onRerender: () => void
): void {
  for (const [ata, bucket] of groupItemsByAta(items)) {
    const folder = tqEl("div", "doc-folder");
    const isOpen = expandedAtas.has(ata);
    const toggleBtn = tqBtn("doc-folder-toggle", "", () => {
      if (expandedAtas.has(ata)) expandedAtas.delete(ata);
      else expandedAtas.add(ata);
      onRerender();
    });
    const nameSpan = tqEl("span", "doc-folder-head-lead");
    const ataTxt = tqEl("span");
    setNonDanglingText(ataTxt, ata);
    nameSpan.append(
      createUiIcon(isOpen ? "chevronUp" : "chevronDown", { className: "ui-disclosure-chevron" }),
      ataTxt
    );
    toggleBtn.append(nameSpan, tqEl("span", "pill", String(bucket.length)));

    const body = tqEl("div", isOpen ? "doc-folder-body" : "doc-folder-body hidden");
    for (const item of bucket) body.appendChild(buildRow(item));
    folder.append(toggleBtn, body);
    listHost.appendChild(folder);
  }
}

function createAircraftSubpageScaffold(
  container: HTMLElement,
  titleText: string,
  placeholder: string,
  clearLabel: string,
  sortBtnId: string,
  getSort: () => LibrarySortMode,
  setSort: (next: LibrarySortMode) => void,
  onSearch: (q: string) => void
): {
  readonly listHost: HTMLDivElement;
  readonly syncTailAndSort: (tail: string) => void;
} {
  container.innerHTML = "";
  const topBar = tqEl("div", "subpage-top-bar");
  topBar.dataset.singleRow = "true";

  const backBtn = tqBtn("btn-back-ov", "", () => emitAppEvent("navigate", { page: "overview" }));
  const backArrow = tqEl("span", "btn-back-arrow");
  backArrow.setAttribute("aria-hidden", "true");
  backArrow.appendChild(createUiIcon("arrowLeft", { className: "back-arrow-svg" }));
  const backTail = tqEl("span", "btn-back-tail", "AIRCRAFT");
  backBtn.append(backArrow, backTail);
  topBar.append(backBtn, tqEl("span", "subpage-quiet-title", titleText));

  const searchRow = tqEl("div", "docs-search-row subpage-search-strip");
  searchRow.dataset.singleRow = "true";
  const searchInput = tqEl("input");
  searchInput.type = "text";
  searchInput.placeholder = placeholder;
  const sortToggle = createSortModeToggleButton(getSort, setSort);
  sortToggle.buttonEl.id = sortBtnId;
  searchRow.append(wrapInputWithClearButton(searchInput, clearLabel).wrapEl, sortToggle.buttonEl);

  const listHost = tqEl("div", "doc-items-stack");
  container.append(topBar, searchRow, listHost);
  searchInput.addEventListener("input", () => onSearch(searchInput.value));

  return {
    listHost,
    syncTailAndSort: (tail: string) => {
      backTail.textContent = tail;
      backBtn.setAttribute("aria-label", `BACK TO ${tail} OVERVIEW`);
      backBtn.title = `BACK TO ${tail}`;
      sortToggle.syncLabel();
      listHost.innerHTML = "";
    }
  };
}

function appendOpenLibraryEmptyState(
  listHost: HTMLElement,
  lead: string,
  sub: string,
  libTab: LibraryTab
): void {
  const emptyWrap = tqEl("div", "subpage-empty-stack");
  const empty = tqEl("div", "empty-note");
  setTwoDisplayHeading(empty, lead, sub, " — ");
  emptyWrap.append(
    empty,
    tqBtn("btn-secondary subpage-open-lib-btn", "OPEN LIBRARY", () => {
      requestLibraryTab(libTab);
      emitAppEvent("navigate", { page: "library" });
    })
  );
  listHost.appendChild(emptyWrap);
}

let taskStageInFlight = false;

function createTaskCardElement(
  aircraftId: string,
  task: TaskTemplateRecord,
  omitAtaInMeta = false
): HTMLButtonElement {
  const btn = tqBtn("routine-task-card", "", () => {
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

  const titleEl = tqEl("div", "doc-item-title-line");
  titleEl.appendChild(tqEl("span", "doc-item-title", task.title));
  if (hasCompanyPackOwnership(task)) titleEl.appendChild(createAcCompanyTag());

  btn.appendChild(titleEl);
  if (!omitAtaInMeta) {
    btn.appendChild(tqEl("div", "doc-item-meta", task.ataChapter));
  }
  return btn;
}

export function mountTasksPage(container: HTMLElement): void {
  let searchQuery = "";
  let sortMode: LibrarySortMode = "ata";
  const expandedAtas = new Set<string>(["71/72 POWERPLANT / ENG", "24 ELEC", "GENERAL"]);

  const scaffold = createAircraftSubpageScaffold(
    container,
    "TASKS",
    "SEARCH TASKS...",
    "CLEAR TASK SEARCH",
    "btn-ac-tasks-sort",
    () => sortMode,
    (next) => {
      sortMode = next;
      renderTasks();
    },
    (q) => {
      searchQuery = q;
      renderTasks();
    }
  );

  const renderTasks = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }
    scaffold.syncTailAndSort(ac.tail);
    const { listHost } = scaffold;
    const tasks = getTasksForAircraftFleet(ac.fleet, searchQuery, ac.etops);

    if (!ac.fleet.trim()) {
      const hiddenFleetCount = countFleetSpecificTasksHiddenWhenUnset(searchQuery);
      const unsetBox = tqEl("div", "card", undefined, "tasks-unset-fleet-banner");
      const unsetNote = tqEl("div", "empty-note");
      setNonDanglingText(
        unsetNote,
        hiddenFleetCount > 0
          ? `FLEET NOT SET FOR ${ac.tail} — SHOWING ALL-FLEETS TASKS ONLY (${hiddenFleetCount} FLEET TASK(S) HIDDEN)`
          : `FLEET NOT SET FOR ${ac.tail} — SHOWING ALL-FLEETS TASKS ONLY`
      );
      unsetBox.append(
        unsetNote,
        tqBtn(
          "btn-primary btn-full",
          "SET AIRCRAFT FLEET",
          () => {
            void loadLazyChunk("AC_FLEET_MODAL_TASKS", () =>
              import("@pages/aircraft/aircraft-status-modal")
            ).then(({ openAircraftFleetPickerModal }) =>
              openAircraftFleetPickerModal(ac.id, ac.fleet)
            );
          },
          "btn-tasks-set-fleet"
        )
      );
      listHost.appendChild(unsetBox);
    }

    if (tasks.length === 0) {
      if (searchQuery) {
        listHost.appendChild(tqEl("div", "empty-note", "NO MATCHING PERSONAL TASKS FOUND"));
      } else {
        const fleetName = ac.fleet.trim();
        appendOpenLibraryEmptyState(
          listHost,
          fleetName ? `NO PERSONAL TASKS FOR ${fleetName} YET` : "NO PERSONAL TASKS FOR THIS FLEET YET",
          "BUILD OR SCAN ONE IN LIBRARY",
          "tasks"
        );
      }
      return;
    }

    if (sortMode === "az" || searchQuery.trim().length > 0) {
      for (const t of tasks) listHost.appendChild(createTaskCardElement(ac.id, t));
      return;
    }

    appendAtaAccordionFolders(
      listHost,
      tasks,
      expandedAtas,
      (t) => createTaskCardElement(ac.id, t, true),
      renderTasks
    );
  };

  onAppEvent("aircraft_changed", renderTasks);
  onAppEvent("library_changed", renderTasks);
  renderTasks();
}

function openQuickRefDocActionsSheet(
  doc: LocalDocumentMeta,
  onOpenDoc: () => void,
  onShareCard: (cardDoc: LocalDocumentMeta) => void
): void {
  const isCompany = hasCompanyPackOwnership(doc);
  const kindBadge =
    doc.kind === "pdf" ? "PDF" : doc.kind === "image" ? "IMG" : "CARD";
  openCustomModal({
    id: "modal_quickref_doc_actions",
    title: "DOCUMENT ACTIONS",
    ...(doc.kind !== "card" ? { titleMeta: formatByteSize(doc.fileSize) } : {}),
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const head = tqEl("div", "lib-sheet-item-head");
      const titleRow = tqEl("div", "doc-item-title-line");
      titleRow.append(
        tqEl(
          "span",
          `pill pill-${doc.kind === "pdf" ? "red" : doc.kind === "image" ? "blue" : "amber"} doc-kind-badge`,
          kindBadge
        ),
        ...(isCompany ? [createAcCompanyTag()] : []),
        tqEl("span", "doc-item-title", doc.title)
      );
      const fleetsLine = doc.isGeneral
        ? "GENERAL"
        : sortFleetCodes(doc.effectivity).join(" / ") || "GENERAL";
      head.append(
        titleRow,
        tqEl("div", "lib-sheet-item-fleets", fleetsLine)
      );
      const list = tqEl("div", "lib-action-sheet-list");
      list.appendChild(
        tqBtn(
          "btn-primary btn-full",
          "OPEN DOCUMENT",
          () => {
            handle.close();
            onOpenDoc();
          },
          "btn-qr-doc-sheet-open"
        )
      );
      if (isCompany) {
        if (doc.kind === "card") {
          list.appendChild(
            tqBtn(
              "btn-secondary btn-full",
              "DUPLICATE TO PERSONAL",
              () => {
                handle.close();
                void loadLazyChunk("DUP_CARD_PERSONAL", () =>
                  import("@pages/library/library-page")
                )
                  .then((m) => m.duplicateCompanyCardWithToast(doc.id))
                  .catch(() => showToast("DUPLICATE FAILED", "error"));
              },
              "btn-qr-doc-sheet-duplicate-personal"
            )
          );
        }
      } else {
        list.appendChild(
          tqBtn(
            "btn-secondary btn-full",
            doc.kind === "card" ? "QR / SHARE" : "SHARE",
            () => {
              handle.close();
              if (doc.kind === "card") {
                onShareCard(doc);
              } else {
                void loadLazyChunk("DOC_VIEWER_SHARE", () =>
                  import("@features/doc-viewer/viewer-modal")
                )
                  .then(({ shareOrDownloadLocalDocument }) =>
                    shareOrDownloadLocalDocument(doc)
                  )
                  .catch(() => showToast("SHARE MODULE UNAVAILABLE", "error"));
              }
            },
            "btn-qr-doc-sheet-share"
          )
        );
      }
      list.appendChild(
        tqBtn("btn-secondary btn-full", "CANCEL", handle.close, "btn-qr-doc-sheet-cancel")
      );
      bodyEl.append(head, list);
    }
  });
}

function createQuickRefDocRow(
  doc: LocalDocumentMeta,
  omitAtaInMeta = false
): HTMLElement {
  const isCompany = hasCompanyPackOwnership(doc);
  const kindBadge =
    doc.kind === "pdf" ? "PDF" : doc.kind === "image" ? "IMG" : "CARD";
  const row = tqEl("div", "doc-item-row doc-item-row-compact");
  const main = tqEl("div", "doc-item-main");
  main.setAttribute("role", "button");
  main.tabIndex = 0;
  main.setAttribute("aria-label", `OPEN ${doc.title}`);

  const titleLine = tqEl("div", "doc-item-title-line");
  titleLine.append(
    tqEl("span", "doc-kind-badge", kindBadge),
    tqEl("span", "doc-item-title", doc.title),
    ...(isCompany ? [createAcCompanyTag()] : [])
  );

  const shareCardLazy = (cardDoc: LocalDocumentMeta): void => {
    void loadLazyChunk("QR_SHARE_CARD", () => import("@features/qr-sync/qr-modals"))
      .then(({ shareQuickRefCardViaQrOrFile }) => shareQuickRefCardViaQrOrFile(cardDoc))
      .catch(() => showToast("SHARE MODULE UNAVAILABLE", "error"));
  };

  const openDoc = (): void => {
    void loadLazyChunk("DOC_VIEWER_MODAL", () => import("@features/doc-viewer/viewer-modal"))
      .then(({ openDocumentViewerModal }) => {
        openDocumentViewerModal(doc, isCompany ? {} : { onShareCardQr: shareCardLazy });
      })
      .catch(() => showToast("DOCUMENT VIEWER UNAVAILABLE", "error"));
  };

  main.appendChild(titleLine);
  if (!omitAtaInMeta) {
    main.appendChild(tqEl("div", "doc-item-meta", doc.ataChapter));
  }
  main.addEventListener("click", openDoc);
  main.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (!ev.repeat && (ev.key === "Enter" || ev.key === " ")) {
      ev.preventDefault();
      openDoc();
    }
  });

  const moreBtn = tqBtn("btn-secondary btn-icon-sq doc-row-more-btn", "", () =>
    openQuickRefDocActionsSheet(doc, openDoc, shareCardLazy)
  );
  setButtonIcon(moreBtn, "moreHorizontal", `ACTIONS FOR ${doc.title}`);

  row.append(main, moreBtn);
  return row;
}

export function mountQuickRefPage(container: HTMLElement): void {
  let searchQuery = "";
  let sortMode: LibrarySortMode = "ata";
  const expandedAtas = new Set<string>(["71/72 POWERPLANT / ENG", "24 ELEC", "29 HYD"]);

  const scaffold = createAircraftSubpageScaffold(
    container,
    "QUICK REF",
    "SEARCH QUICK REF...",
    "CLEAR QUICK REF SEARCH",
    "btn-ac-quickref-sort",
    () => sortMode,
    (next) => {
      sortMode = next;
      renderQuickRef();
    },
    (q) => {
      searchQuery = q;
      renderQuickRef();
    }
  );

  const renderQuickRef = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }
    scaffold.syncTailAndSort(ac.tail);
    const { listHost } = scaffold;

    if (!ac.fleet) {
      listHost.appendChild(
        tqEl(
          "div",
          "empty-note",
          "SET FLEET ON AIRCRAFT OVERVIEW FIRST TO VIEW FLEET-MATCHED QUICK REF DOCUMENTS"
        )
      );
      return;
    }

    const docs = getQuickRefDocsForFleet(ac.fleet, searchQuery, ac.etops);
    if (docs.length === 0) {
      appendOpenLibraryEmptyState(
        listHost,
        `NO LOCAL DOCUMENTS TAGGED TO ${ac.fleet} ON THIS DEVICE`,
        "ADD DOCS IN LIBRARY",
        "docs"
      );
      return;
    }

    if (sortMode === "az" || searchQuery.trim().length > 0) {
      for (const doc of docs) listHost.appendChild(createQuickRefDocRow(doc, false));
      return;
    }

    appendAtaAccordionFolders(
      listHost,
      docs,
      expandedAtas,
      (doc) => createQuickRefDocRow(doc, true),
      renderQuickRef
    );
  };

  onAppEvent("aircraft_changed", renderQuickRef);
  onAppEvent("library_changed", renderQuickRef);
  renderQuickRef();
}
