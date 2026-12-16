import {
  formatFolderPathLabel, getFolderBreadcrumb, getFolderSubtreeCounts,
  type LocalDocFolder, type LocalDocumentMeta
} from "@entities/docs/store";
import {
  deleteTaskTemplate, getAllTaskTemplates, hasAnyEtopsScopedTasks, type TaskTemplateRecord
} from "@entities/tasks/store";
import { makeLibBtn, makeLibEl } from "@pages/library/doc-editor-modal";
import { openTaskEditorModal } from "@pages/library/doc-task-modals";
import {
  createCompanyTagEl, formatDocKindBadgeText, openCompanyTaskActionsSheet,
  openDocRowActionsSheet, openFolderActionsSheet, openFolderNameModal
} from "@pages/library/library-folder-modals";
import {
  openLibraryGuideModal,
  openLibraryZipBackupModal
} from "@pages/library/library-guide-modal";
import {
  createSortModeToggleButton, groupItemsByAta, type LibraryDocViewMode, type LibrarySortMode
} from "@pages/shared/fleet-manufacturer-tabs";
import { sortFleetCodes } from "@shared/config/fleets";
import {
  formatEtopsScopeG2Label, getEtopsScopeSortRank, type EtopsScopeValue
} from "@shared/lib/etops-rules";
import { formatByteSize } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import { createUiIcon, setButtonIcon, wrapInputWithClearButton } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText, setTwoDisplayHeading } from "@shared/ui/two-display-text";

export { groupItemsByAta, openLibraryZipBackupModal };

const DOC_VIEW_STORAGE_KEY = "downlock_lib_doc_view";

export function readPersistedDocViewMode(): LibraryDocViewMode {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(DOC_VIEW_STORAGE_KEY) : null;
    if (raw === "folders" || raw === "ata" || raw === "az" || raw === "etops") return raw;
  } catch { /* Ignore storage read errors */ }
  return "folders";
}

export function writePersistedDocViewMode(mode: LibraryDocViewMode): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(DOC_VIEW_STORAGE_KEY, mode);
  } catch { /* Ignore storage write errors */ }
}

export function createLibraryNewFolderButton(
  getParentFolderId: () => string | null
): HTMLButtonElement {
  return makeLibBtn(
    "btn-secondary lib-new-folder-btn",
    "+ NEW FOLDER",
    () => openFolderNameModal({ mode: "create", parentId: getParentFolderId() }),
    "btn-lib-new-folder"
  );
}

export function renderLibraryFolderBar(options: {
  readonly hostEl: HTMLElement;
  readonly isSearching: boolean;
  readonly docViewMode: LibraryDocViewMode;
  readonly currentFolderId: string | null;
  readonly onNavigateFolder: (folderId: string | null) => void;
}): void {
  const { hostEl, isSearching, docViewMode, currentFolderId } = options;
  hostEl.innerHTML = "";

  if (isSearching) {
    hostEl.classList.remove("hidden");
    hostEl.appendChild(makeLibEl("div", "lib-search-scope-note", "SEARCHING ALL FOLDERS"));
    return;
  }

  if (docViewMode !== "folders") {
    hostEl.classList.add("hidden");
    return;
  }

  hostEl.classList.remove("hidden");

  if (currentFolderId === null) {
    const rootRow = makeLibEl("div", "lib-folder-root-bar");
    rootRow.appendChild(makeLibEl("span", "lib-folder-root-label", "FOLDERS"));
    hostEl.appendChild(rootRow);
    return;
  }

  const trail = getFolderBreadcrumb(currentFolderId);
  const bcBar = makeLibEl("nav", "lib-breadcrumb-bar");
  bcBar.setAttribute("aria-label", "FOLDER BREADCRUMB");

  const rootBtn = makeLibBtn(
    "btn-secondary lib-bc-btn",
    "",
    () => options.onNavigateFolder(null),
    "btn-lib-bc-root"
  );
  const arrowWrap = makeLibEl("span", "lib-bc-arrow");
  arrowWrap.appendChild(createUiIcon("arrowLeft"));
  rootBtn.append(arrowWrap, makeLibEl("span", undefined, "FOLDERS"));
  bcBar.appendChild(rootBtn);

  trail.forEach((crumb, idx) => {
    const sep = makeLibEl("span", "lib-bc-sep", "/");
    sep.setAttribute("aria-hidden", "true");
    bcBar.appendChild(sep);

    if (idx < trail.length - 1) {
      bcBar.appendChild(
        makeLibBtn("btn-secondary lib-bc-btn", crumb.name, () =>
          options.onNavigateFolder(crumb.id)
        )
      );
    } else {
      bcBar.appendChild(makeLibEl("span", "lib-bc-current", crumb.name));
    }
  });

  hostEl.appendChild(bcBar);
}

export function groupItemsByEtopsScope<T extends { readonly title: string }>(
  items: readonly T[],
  getScope: (item: T) => EtopsScopeValue | undefined
): [string, T[]][] {
  const labels = ["ETOPS ONLY", "NON-ETOPS ONLY", "ALL AIRCRAFT"] as const;
  const buckets: [T[], T[], T[]] = [[], [], []];
  for (const item of items) {
    const rank = getEtopsScopeSortRank(getScope(item));
    buckets[rank]!.push(item);
  }
  const out: [string, T[]][] = [];
  for (let i = 0; i < labels.length; i++) {
    const list = buckets[i]!;
    if (list.length > 0) {
      out.push([
        labels[i]!,
        [...list].sort((a, b) => a.title.localeCompare(b.title))
      ]);
    }
  }
  return out;
}

export function appendGroupedLibraryFolders<T>(options: {
  readonly hostEl: HTMLElement;
  readonly groups: readonly [string, readonly T[]][];
  readonly isEtopsMode: boolean;
  readonly expandedKeys: Set<string>;
  readonly countClassName: string;
  readonly buildRow: (item: T) => HTMLElement;
  readonly onRepopulate: () => void;
}): void {
  for (const [groupKey, bucket] of options.groups) {
    const folder = makeLibEl("div", "doc-folder");
    const isOpen = options.isEtopsMode ? true : options.expandedKeys.has(groupKey);
    const toggle = makeLibBtn("doc-folder-toggle", "");
    const s1 = makeLibEl("span", "doc-folder-head-lead");
    const ataTxt = makeLibEl("span");
    setNonDanglingText(ataTxt, groupKey);
    s1.append(
      createUiIcon(isOpen ? "chevronUp" : "chevronDown", {
        className: "ui-disclosure-chevron"
      }),
      ataTxt
    );
    toggle.append(s1, makeLibEl("span", options.countClassName, String(bucket.length)));

    const body = makeLibEl("div", isOpen ? "doc-folder-body" : "doc-folder-body hidden");
    for (const item of bucket) body.appendChild(options.buildRow(item));
    toggle.addEventListener("click", () => {
      if (options.isEtopsMode) {
        body.classList.toggle("hidden");
        return;
      }
      if (options.expandedKeys.has(groupKey)) options.expandedKeys.delete(groupKey);
      else options.expandedKeys.add(groupKey);
      options.onRepopulate();
    });
    folder.append(toggle, body);
    options.hostEl.appendChild(folder);
  }
}

export function openQrHelpModal(): void {
  openLibraryGuideModal("create");
}

export function buildLibraryFolderTile(
  folder: LocalDocFolder,
  filterPill: string,
  callbacks: {
    readonly onOpenFolder: (folderId: string) => void;
    readonly onFolderDeleted?: (fallbackParentId: string | null) => void;
  }
): HTMLElement {
  const tile = makeLibEl("div", "lib-folder-tile");
  tile.dataset.folderId = folder.id;

  const mainBtn = makeLibBtn("lib-folder-tile-main", "", () => callbacks.onOpenFolder(folder.id));
  mainBtn.setAttribute("aria-label", `OPEN FOLDER ${folder.name}`);

  const iconWrap = makeLibEl("span", "lib-folder-tile-icon");
  iconWrap.appendChild(createUiIcon("folder"));

  const textCol = makeLibEl("span", "lib-folder-tile-text");
  const isCompany = hasCompanyPackOwnership(folder);
  const nameSpan = makeLibEl("span", "lib-folder-tile-name", folder.name);
  const nameHost = isCompany ? makeLibEl("span", "doc-item-title-line") : nameSpan;
  if (isCompany) nameHost.append(nameSpan, createCompanyTagEl());

  const counts = getFolderSubtreeCounts(folder.id, filterPill);
  const docCountStr = `${counts.totalDocs} ${counts.totalDocs === 1 ? "DOC" : "DOCS"}`;
  const metaSpan = makeLibEl(
    "span",
    "lib-folder-tile-meta",
    counts.subfolderCount > 0
      ? `${counts.subfolderCount} ${counts.subfolderCount === 1 ? "SUBFOLDER" : "SUBFOLDERS"} • ${docCountStr}`
      : docCountStr
  );

  textCol.append(nameHost, metaSpan);
  mainBtn.append(iconWrap, textCol);
  tile.appendChild(mainBtn);
  if (!isCompany) {
    const moreBtn = makeLibBtn("btn-secondary btn-icon-sq lib-folder-more-btn", "", () =>
      openFolderActionsSheet(folder, callbacks)
    );
    setButtonIcon(moreBtn, "moreHorizontal", `FOLDER ACTIONS FOR ${folder.name}`);
    tile.appendChild(moreBtn);
  }
  return tile;
}

export interface LibraryDocRowOptions {
  readonly showFolderChip?: boolean;
}

export function buildLibraryDocRow(
  doc: LocalDocumentMeta,
  options: LibraryDocRowOptions = {}
): HTMLElement {
  const row = makeLibEl("div", "doc-item-row doc-item-row-compact");
  row.dataset.docId = doc.id;

  const main = makeLibEl("div", "doc-item-main");
  main.setAttribute("role", "button");
  main.tabIndex = 0;
  main.setAttribute("aria-label", `OPEN ${doc.title}`);

  const titleLine = makeLibEl("div", "doc-item-title-line");
  const isCompany = hasCompanyPackOwnership(doc);
  titleLine.appendChild(makeLibEl("span", "doc-kind-badge", formatDocKindBadgeText(doc.kind)));

  if (doc.pinned) {
    const pinStar = makeLibEl("span", "doc-pin-star");
    pinStar.setAttribute("aria-label", "PINNED");
    pinStar.title = "PINNED";
    pinStar.appendChild(createUiIcon("star", { filled: true }));
    titleLine.appendChild(pinStar);
  }

  titleLine.appendChild(makeLibEl("span", "doc-item-title", doc.title));
  if (isCompany) titleLine.appendChild(createCompanyTagEl());

  const metaLine = makeLibEl("div", "doc-item-meta");
  if (options.showFolderChip && doc.folderId) {
    const folderPath = formatFolderPathLabel(doc.folderId, " › ");
    if (folderPath) metaLine.appendChild(makeLibEl("span", "doc-folder-chip", folderPath));
  }

  const effLabel = doc.isGeneral ? "GENERAL" : sortFleetCodes(doc.effectivity).join(" / ");
  const etopsG2 = doc.isGeneral ? "" : formatEtopsScopeG2Label(doc.etopsScope);
  const summaryParts =
    doc.ataChapter === effLabel
      ? [doc.ataChapter, ...(etopsG2 ? [etopsG2] : []), formatByteSize(doc.fileSize)]
      : [doc.ataChapter, effLabel, ...(etopsG2 ? [etopsG2] : []), formatByteSize(doc.fileSize)];
  metaLine.appendChild(makeLibEl("span", "doc-meta-summary", summaryParts.join(" • ")));

  const openDoc = (): void => {
    void loadLazyChunk("DOC_VIEWER_MODAL", () =>
      import("@features/doc-viewer/viewer-modal")
    )
      .then(({ openDocumentViewerModal }) => {
        openDocumentViewerModal(
          doc,
          isCompany
            ? {}
            : {
                onShareCardQr: (c) => {
                  void loadLazyChunk("QR_SHARE_CARD", () =>
                    import("@features/qr-sync/qr-modals")
                  )
                    .then(({ shareQuickRefCardViaQrOrFile }) =>
                      shareQuickRefCardViaQrOrFile(c)
                    )
                    .catch(() => showToast("SHARE MODULE UNAVAILABLE", "error"));
                }
              }
        );
      })
      .catch(() => showToast("DOCUMENT VIEWER UNAVAILABLE", "error"));
  };

  main.append(titleLine, metaLine);
  main.addEventListener("click", openDoc);
  main.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (!ev.repeat && (ev.key === "Enter" || ev.key === " ")) {
      ev.preventDefault();
      openDoc();
    }
  });

  const moreBtn = makeLibBtn("btn-secondary btn-icon-sq doc-row-more-btn", "");
  setButtonIcon(moreBtn, "moreHorizontal", `ACTIONS FOR ${doc.title}`);
  moreBtn.addEventListener("click", (ev: MouseEvent) => {
    ev.stopPropagation();
    openDocRowActionsSheet(doc);
  });

  row.append(main, moreBtn);
  return row;
}

export function buildLibraryTaskRow(task: TaskTemplateRecord): HTMLElement {
  const isCompany = hasCompanyPackOwnership(task);
  const row = makeLibEl("div", isCompany ? "doc-item-row doc-item-row-compact" : "doc-item-row");
  row.dataset.taskId = task.id;

  const main = makeLibEl("div", "doc-item-main");
  const titleLine = makeLibEl("div", "doc-item-title-line");
  titleLine.appendChild(makeLibEl("span", "doc-item-title", task.title));
  if (isCompany) titleLine.appendChild(createCompanyTagEl());

  const parts: string[] = [task.ataChapter];
  if (task.lotoSteps.length > 0) parts.push(`${task.lotoSteps.length} LOTO`);
  if (task.cowlSteps.length > 0) parts.push(`${task.cowlSteps.length} COWL/DOOR`);
  if (task.noteSteps.length > 0) parts.push(`${task.noteSteps.length} NOTE`);
  parts.push(task.allFleets ? "ALL FLEETS" : sortFleetCodes(task.effectivity).join(" / "));
  const taskEtopsG2 = formatEtopsScopeG2Label(task.etopsScope);
  if (taskEtopsG2) parts.push(taskEtopsG2);
  main.append(titleLine, makeLibEl("div", "doc-item-meta", parts.join(" • ")));

  if (isCompany) {
    const openActions = (): void => openCompanyTaskActionsSheet(task);
    main.addEventListener("click", openActions);
    const moreBtn = makeLibBtn("btn-secondary btn-icon-sq task-row-more-btn", "");
    setButtonIcon(moreBtn, "moreHorizontal", `ACTIONS FOR ${task.title}`);
    moreBtn.addEventListener("click", (ev: MouseEvent) => {
      ev.stopPropagation();
      openActions();
    });
    row.append(main, moreBtn);
    return row;
  }

  const openTaskEditor = (): void => openTaskEditorModal(task);
  main.addEventListener("click", openTaskEditor);

  const actions = makeLibEl("div", "doc-item-actions");

  const qrBtn = makeLibBtn("btn-primary btn-xs", "", () => {
    void loadLazyChunk("QR_SHARE_TASK", () => import("@features/qr-sync/qr-modals"))
      .then(({ shareTaskTemplateViaQrOrFile }) => shareTaskTemplateViaQrOrFile(task))
      .catch(() => showToast("SHARE MODULE UNAVAILABLE", "error"));
  });
  setNonDanglingText(qrBtn, "QR / SHARE");

  actions.append(
    qrBtn,
    makeLibBtn("btn-secondary btn-xs", "EDIT", openTaskEditor),
    makeLibBtn("btn-secondary btn-xs", "DELETE", () => {
      void openConfirmModal({
        message: `DELETE "${task.title}"?`,
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger"
      }).then(async (ok) => {
        if (!ok) return;
        await deleteTaskTemplate(task.id);
        showToast("TASK DELETED", "info");
      });
    })
  );
  row.append(main, actions);
  return row;
}

export interface RenderLibraryTasksPaneOptions {
  readonly hostEl: HTMLElement;
  readonly getSearch: () => string;
  readonly setSearch: (next: string) => void;
  readonly getSort: () => LibrarySortMode;
  readonly setSort: (next: LibrarySortMode) => void;
  readonly expandedAtas: Set<string>;
}

export function renderLibraryTasksPane(
  options: RenderLibraryTasksPaneOptions
): void {
  const { hostEl, expandedAtas } = options;

  const tbCard = makeLibEl("div", "lib-tasks-toolbar");
  const searchRow = makeLibEl("div", "docs-search-row");
  const searchInput = makeLibEl("input");
  searchInput.type = "text";
  searchInput.placeholder = "SEARCH TASKS...";
  searchInput.value = options.getSearch();
  searchRow.appendChild(wrapInputWithClearButton(searchInput, "CLEAR TASK SEARCH").wrapEl);

  const tbTop = makeLibEl("div", "lib-tasks-action-row");
  tbTop.dataset.singleRow = "true";

  const newBtn = makeLibBtn(
    "btn-primary lib-tasks-new-btn",
    "+ NEW TASK",
    () => openTaskEditorModal(),
    "btn-lib-new-task"
  );
  newBtn.setAttribute("aria-label", "NEW TASK");

  const cfgBtn = makeLibBtn("btn-secondary lib-tasks-cfg-btn btn-with-icon", "", () => {
    void loadLazyChunk("LOTO_CONFIG_MODAL", () => import("@pages/aircraft/loto-config-modal"))
      .then(({ openLotoConfigModal }) => openLotoConfigModal("items"))
      .catch(() => showToast("LOTO CONFIG UNAVAILABLE", "error"));
  });
  cfgBtn.append(createUiIcon("gear"), document.createTextNode("LOTO CONFIG"));

  const tasksListHost = makeLibEl("div", "doc-items-stack");

  const populateTasksList = (): void => {
    if (options.getSort() === "etops" && !hasAnyEtopsScopedTasks()) {
      options.setSort("ata");
    }
    tasksListHost.innerHTML = "";
    const q = options.getSearch().trim().toUpperCase();
    const filtered = getAllTaskTemplates().filter(
      (t) =>
        !q ||
        t.title.includes(q) ||
        t.ataChapter.includes(q) ||
        formatEtopsScopeG2Label(t.etopsScope).includes(q)
    );
    if (filtered.length === 0) {
      const empty = makeLibEl("div", "empty-note");
      setTwoDisplayHeading(empty, "NO PERSONAL TASKS YET", "TAP + NEW TASK OR SCAN QR", " — ");
      tasksListHost.appendChild(empty);
      return;
    }
    const sortMode = options.getSort();
    if (sortMode === "az" || q.length > 0) {
      for (const t of filtered) {
        tasksListHost.appendChild(buildLibraryTaskRow(t));
      }
      return;
    }
    const groupedTasks =
      sortMode === "etops"
        ? groupItemsByEtopsScope(filtered, (t) => t.etopsScope)
        : groupItemsByAta(filtered);
    appendGroupedLibraryFolders({
      hostEl: tasksListHost,
      groups: groupedTasks,
      isEtopsMode: sortMode === "etops",
      expandedKeys: expandedAtas,
      countClassName: "toolbox-placement-tag",
      buildRow: buildLibraryTaskRow,
      onRepopulate: populateTasksList
    });
  };

  const taskSortCtrl = createSortModeToggleButton(
    options.getSort,
    (nextMode) => {
      options.setSort(nextMode);
      taskSortCtrl.syncLabel();
      populateTasksList();
    },
    { allowEtopsSort: () => hasAnyEtopsScopedTasks() }
  );
  taskSortCtrl.buttonEl.id = "btn-lib-task-sort";
  tbTop.append(newBtn, taskSortCtrl.buttonEl, cfgBtn);
  tbCard.append(searchRow, tbTop);
  hostEl.append(tbCard, tasksListHost);

  searchInput.addEventListener("input", () => {
    options.setSearch(searchInput.value);
    populateTasksList();
  });
  populateTasksList();
}
