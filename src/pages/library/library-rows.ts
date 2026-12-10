import {
  canCreateSubfolder,
  formatFolderPathLabel,
  getFolderBreadcrumb,
  getFolderSubtreeCounts,
  type LocalDocFolder,
  type LocalDocKind,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  deleteTaskTemplate,
  getAllTaskTemplates,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  createSortModeToggleButton,
  type LibraryDocViewMode,
  type LibrarySortMode
} from "@pages/shared/fleet-manufacturer-tabs";
import { ATA_CHAPTERS } from "@shared/config/constants";
import { sortFleetCodes } from "@shared/config/fleets";
import { formatByteSize } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { pickLocalFile } from "@shared/ui/file-share";
import {
  createUiIcon,
  setButtonIcon,
  setDisclosureChevron,
  wrapInputWithClearButton
} from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

const DOC_VIEW_STORAGE_KEY = "wngman_lib_doc_view";

export function readPersistedDocViewMode(): LibraryDocViewMode {
  try {
    const raw =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(DOC_VIEW_STORAGE_KEY)
        : null;
    if (raw === "folders" || raw === "ata" || raw === "az") return raw;
  } catch {
    // Ignore storage read errors
  }
  return "folders";
}

export function writePersistedDocViewMode(mode: LibraryDocViewMode): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DOC_VIEW_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage write errors
  }
}

export function createLibraryBackupDisclosureSection(): HTMLElement {
  let backupExpanded = false;
  const backupSection = document.createElement("div");
  backupSection.className = "lib-backup-disclosure";

  const backupToggleBtn = document.createElement("button");
  backupToggleBtn.type = "button";
  backupToggleBtn.className = "lib-backup-toggle-btn";
  backupToggleBtn.id = "btn-lib-backup-toggle";
  const backupLabelSpan = document.createElement("span");
  backupLabelSpan.textContent = "LIBRARY .ZIP BACKUP";
  const backupChevronSpan = document.createElement("span");
  backupToggleBtn.append(backupLabelSpan, backupChevronSpan);

  const backupDrawer = document.createElement("div");
  backupDrawer.className = "lib-backup-drawer hidden";

  const exportZipBtn = document.createElement("button");
  exportZipBtn.type = "button";
  exportZipBtn.className = "btn-secondary";
  exportZipBtn.textContent = "EXPORT LIBRARY";
  exportZipBtn.addEventListener("click", () => {
    void loadLazyChunk("BACKUP_EXPORT_LIB", () =>
      import("@features/backup-io/backup-io")
    )
      .then((m) => m.exportLibraryZipArchive())
      .catch(() => showToast("LIBRARY EXPORT UNAVAILABLE", "error"));
  });

  const importZipBtn = document.createElement("button");
  importZipBtn.type = "button";
  importZipBtn.className = "btn-secondary";
  importZipBtn.textContent = "IMPORT LIBRARY";
  importZipBtn.addEventListener("click", () => {
    void (async () => {
      const file = await pickLocalFile(".zip,.json,application/zip,application/json");
      if (!file) return;
      try {
        const [ioMod, modals] = await Promise.all([
          loadLazyChunk("BACKUP_IMPORT_LIB", () =>
            import("@features/backup-io/backup-io")
          ),
          loadLazyChunk("BACKUP_MODALS_LIB", () =>
            import("@features/backup-io/backup-modals")
          )
        ]);
        const res = await ioMod.importLibraryZipArchive(
          file,
          modals.createInteractiveBackupRestoreOptions()
        );
        showToast(
          `IMPORTED ${res.docsImported} DOC(S) & ${res.tasksImported} TASK(S)`,
          "success"
        );
      } catch (err: unknown) {
        showToast(
          err instanceof Error ? err.message : "LIBRARY .ZIP IMPORT FAILED",
          "error"
        );
      }
    })();
  });

  backupDrawer.append(exportZipBtn, importZipBtn);
  backupSection.append(backupToggleBtn, backupDrawer);

  const syncBackupDisclosure = (): void => {
    backupToggleBtn.setAttribute("aria-expanded", String(backupExpanded));
    setDisclosureChevron(backupChevronSpan, backupExpanded);
    backupDrawer.classList.toggle("hidden", !backupExpanded);
  };
  backupToggleBtn.addEventListener("click", () => {
    backupExpanded = !backupExpanded;
    syncBackupDisclosure();
  });
  syncBackupDisclosure();
  return backupSection;
}

export function renderLibraryFolderBar(options: {
  readonly hostEl: HTMLElement;
  readonly isSearching: boolean;
  readonly docViewMode: LibraryDocViewMode;
  readonly currentFolderId: string | null;
  readonly onNavigateFolder: (folderId: string | null) => void;
  readonly onAddDocHere: (folderId: string | null) => void;
}): void {
  const { hostEl, isSearching, docViewMode, currentFolderId } = options;
  hostEl.innerHTML = "";

  if (isSearching) {
    hostEl.classList.remove("hidden");
    const scopeNote = document.createElement("div");
    scopeNote.className = "lib-search-scope-note";
    scopeNote.textContent = "SEARCHING ALL FOLDERS";
    hostEl.appendChild(scopeNote);
    return;
  }

  if (docViewMode !== "folders") {
    hostEl.classList.add("hidden");
    return;
  }

  hostEl.classList.remove("hidden");

  if (currentFolderId === null) {
    const rootRow = document.createElement("div");
    rootRow.className = "lib-folder-root-bar";
    const rootLbl = document.createElement("span");
    rootLbl.className = "lib-folder-root-label";
    rootLbl.textContent = "FOLDERS";

    const newFolderBtn = document.createElement("button");
    newFolderBtn.type = "button";
    newFolderBtn.className = "btn-secondary lib-new-folder-btn";
    newFolderBtn.id = "btn-lib-new-folder";
    newFolderBtn.textContent = "+ NEW FOLDER";
    newFolderBtn.addEventListener("click", () => {
      void loadLazyChunk("LIB_FOLDER_MODAL", () => import("@pages/library/library-folder-modals"))
        .then(({ openFolderNameModal }) => openFolderNameModal({ mode: "create", parentId: null }))
        .catch(() => showToast("FOLDER MODULE UNAVAILABLE", "error"));
    });

    rootRow.append(rootLbl, newFolderBtn);
    hostEl.appendChild(rootRow);
    return;
  }

  const trail = getFolderBreadcrumb(currentFolderId);
  const bcBar = document.createElement("nav");
  bcBar.className = "lib-breadcrumb-bar";
  bcBar.setAttribute("aria-label", "FOLDER BREADCRUMB");

  const rootBtn = document.createElement("button");
  rootBtn.type = "button";
  rootBtn.className = "btn-secondary lib-bc-btn";
  rootBtn.id = "btn-lib-bc-root";
  const arrowWrap = document.createElement("span");
  arrowWrap.className = "lib-bc-arrow";
  arrowWrap.appendChild(createUiIcon("arrowLeft"));
  const rootText = document.createElement("span");
  rootText.textContent = "DOCUMENTS";
  rootBtn.append(arrowWrap, rootText);
  rootBtn.addEventListener("click", () => options.onNavigateFolder(null));
  bcBar.appendChild(rootBtn);

  trail.forEach((crumb, idx) => {
    const sep = document.createElement("span");
    sep.className = "lib-bc-sep";
    sep.setAttribute("aria-hidden", "true");
    sep.textContent = "/";
    bcBar.appendChild(sep);

    if (idx < trail.length - 1) {
      const parentBtn = document.createElement("button");
      parentBtn.type = "button";
      parentBtn.className = "btn-secondary lib-bc-btn";
      parentBtn.textContent = crumb.name;
      parentBtn.addEventListener("click", () => options.onNavigateFolder(crumb.id));
      bcBar.appendChild(parentBtn);
    } else {
      const activeCrumb = document.createElement("span");
      activeCrumb.className = "lib-bc-current";
      activeCrumb.textContent = crumb.name;
      bcBar.appendChild(activeCrumb);
    }
  });

  const ctxActions = document.createElement("div");
  ctxActions.className = "lib-folder-ctx-actions";

  const addHereBtn = document.createElement("button");
  addHereBtn.type = "button";
  addHereBtn.className = "btn-primary";
  addHereBtn.id = "btn-lib-add-here";
  addHereBtn.textContent = "+ ADD HERE";
  addHereBtn.addEventListener("click", () => options.onAddDocHere(currentFolderId));
  ctxActions.appendChild(addHereBtn);

  if (canCreateSubfolder(currentFolderId)) {
    const newSubBtn = document.createElement("button");
    newSubBtn.type = "button";
    newSubBtn.className = "btn-secondary";
    newSubBtn.id = "btn-lib-new-folder";
    newSubBtn.textContent = "+ NEW FOLDER";
    newSubBtn.addEventListener("click", () => {
      void loadLazyChunk("LIB_FOLDER_MODAL", () => import("@pages/library/library-folder-modals"))
        .then(({ openFolderNameModal }) => openFolderNameModal({ mode: "create", parentId: currentFolderId }))
        .catch(() => showToast("FOLDER MODULE UNAVAILABLE", "error"));
    });
    ctxActions.appendChild(newSubBtn);
  }

  hostEl.append(bcBar, ctxActions);
}

export function groupItemsByAta<T extends { readonly ataChapter: string }>(
  items: readonly T[]
): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = item.ataChapter || "GENERAL";
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  }
  const sortedKeys = Array.from(map.keys()).sort((a, b) => {
    const ia = ATA_CHAPTERS.indexOf(a);
    const ib = ATA_CHAPTERS.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
  return sortedKeys.map((k) => [k, map.get(k) ?? []]);
}

function formatDocKindBadgeText(kind: LocalDocKind): string {
  if (kind === "pdf") return "PDF";
  if (kind === "image") return "IMG";
  return "CARD";
}

function getDocKindBadgeClass(_kind: LocalDocKind): string {
  return "pill doc-kind-badge";
}

export function openQrHelpModal(): void {
  void loadLazyChunk("LIB_GUIDE_MODAL", () => import("@pages/library/library-guide-modal"))
    .then(({ openLibraryGuideModal }) => openLibraryGuideModal("create"))
    .catch(() => showToast("GUIDE MODULE UNAVAILABLE", "error"));
}

export function buildLibraryFolderTile(
  folder: LocalDocFolder,
  filterPill: string,
  callbacks: {
    readonly onOpenFolder: (folderId: string) => void;
    readonly onFolderDeleted?: (fallbackParentId: string | null) => void;
  }
): HTMLElement {
  const tile = document.createElement("div");
  tile.className = "lib-folder-tile";
  tile.dataset.folderId = folder.id;

  const mainBtn = document.createElement("button");
  mainBtn.type = "button";
  mainBtn.className = "lib-folder-tile-main";
  mainBtn.setAttribute("aria-label", `OPEN FOLDER ${folder.name}`);

  const iconWrap = document.createElement("span");
  iconWrap.className = "lib-folder-tile-icon";
  iconWrap.appendChild(createUiIcon("folder"));

  const textCol = document.createElement("span");
  textCol.className = "lib-folder-tile-text";

  const nameSpan = document.createElement("span");
  nameSpan.className = "lib-folder-tile-name";
  nameSpan.textContent = folder.name;

  const counts = getFolderSubtreeCounts(folder.id, filterPill);
  const metaSpan = document.createElement("span");
  metaSpan.className = "lib-folder-tile-meta";
  const docCountStr = `${counts.totalDocs} ${counts.totalDocs === 1 ? "DOC" : "DOCS"}`;
  metaSpan.textContent =
    counts.subfolderCount > 0
      ? `${counts.subfolderCount} ${counts.subfolderCount === 1 ? "SUBFOLDER" : "SUBFOLDERS"} • ${docCountStr}`
      : docCountStr;

  textCol.append(nameSpan, metaSpan);
  mainBtn.append(iconWrap, textCol);
  mainBtn.addEventListener("click", () => callbacks.onOpenFolder(folder.id));

  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "btn-secondary btn-icon-sq lib-folder-more-btn";
  setButtonIcon(
    moreBtn,
    "moreHorizontal",
    `FOLDER ACTIONS FOR ${folder.name}`
  );
  moreBtn.addEventListener("click", () => {
    void loadLazyChunk("LIB_FOLDER_ACTIONS", () => import("@pages/library/library-folder-modals"))
      .then(({ openFolderActionsSheet }) => openFolderActionsSheet(folder, callbacks))
      .catch(() => showToast("FOLDER MODULE UNAVAILABLE", "error"));
  });

  tile.append(mainBtn, moreBtn);
  return tile;
}

export interface LibraryDocRowOptions {
  readonly showFolderChip?: boolean;
}

export function buildLibraryDocRow(
  doc: LocalDocumentMeta,
  options: LibraryDocRowOptions = {}
): HTMLElement {
  const row = document.createElement("div");
  row.className = "doc-item-row doc-item-row-compact";
  row.dataset.docId = doc.id;

  const main = document.createElement("div");
  main.className = "doc-item-main";
  main.setAttribute("role", "button");
  main.tabIndex = 0;
  main.setAttribute("aria-label", `OPEN ${doc.title}`);

  const titleLine = document.createElement("div");
  titleLine.className = "doc-item-title-line";

  const kindPill = document.createElement("span");
  kindPill.className = getDocKindBadgeClass(doc.kind);
  kindPill.textContent = formatDocKindBadgeText(doc.kind);
  titleLine.appendChild(kindPill);

  if (doc.pinned) {
    const pinStar = document.createElement("span");
    pinStar.className = "doc-pin-star";
    pinStar.setAttribute("aria-label", "PINNED");
    pinStar.title = "PINNED";
    pinStar.appendChild(createUiIcon("star", { filled: true }));
    titleLine.appendChild(pinStar);
  }

  const titleSpan = document.createElement("span");
  titleSpan.className = "doc-item-title";
  titleSpan.textContent = doc.title;
  titleLine.appendChild(titleSpan);

  const metaLine = document.createElement("div");
  metaLine.className = "doc-item-meta";

  if (options.showFolderChip && doc.folderId) {
    const folderPath = formatFolderPathLabel(doc.folderId, " › ");
    if (folderPath) {
      const folderChip = document.createElement("span");
      folderChip.className = "doc-folder-chip";
      folderChip.textContent = folderPath;
      metaLine.appendChild(folderChip);
    }
  }

  const effLabel = doc.isGeneral
    ? "GENERAL"
    : sortFleetCodes(doc.effectivity).join(" / ");
  const detailSpan = document.createElement("span");
  detailSpan.className = "doc-meta-summary";
  detailSpan.textContent = `${doc.ataChapter} • ${effLabel} • ${formatByteSize(doc.fileSize)}`;
  metaLine.appendChild(detailSpan);

  const openDoc = (): void => {
    void loadLazyChunk("DOC_VIEWER_MODAL", () =>
      import("@features/doc-viewer/viewer-modal")
    )
      .then(({ openDocumentViewerModal }) => {
        openDocumentViewerModal(doc, {
          onShareCardQr: (c) => {
            void loadLazyChunk("QR_SHARE_CARD", () =>
              import("@features/qr-sync/qr-modals")
            )
              .then(({ shareQuickRefCardViaQrOrFile }) =>
                shareQuickRefCardViaQrOrFile(c)
              )
              .catch(() => showToast("SHARE MODULE UNAVAILABLE", "error"));
          }
        });
      })
      .catch(() => showToast("DOCUMENT VIEWER UNAVAILABLE", "error"));
  };

  main.append(titleLine, metaLine);
  main.addEventListener("click", openDoc);
  main.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      openDoc();
    }
  });

  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "btn-secondary btn-icon-sq doc-row-more-btn";
  setButtonIcon(moreBtn, "moreHorizontal", `ACTIONS FOR ${doc.title}`);
  moreBtn.addEventListener("click", (ev: MouseEvent) => {
    ev.stopPropagation();
    void loadLazyChunk("LIB_FOLDER_MODALS", () =>
      import("@pages/library/library-folder-modals")
    )
      .then(({ openDocRowActionsSheet }) => {
        openDocRowActionsSheet(doc);
      })
      .catch(() => showToast("ACTIONS MENU UNAVAILABLE", "error"));
  });

  row.append(main, moreBtn);
  return row;
}

export function buildLibraryTaskRow(task: TaskTemplateRecord): HTMLElement {
  const row = document.createElement("div");
  row.className = "doc-item-row";

  const main = document.createElement("div");
  main.className = "doc-item-main";
  const titleSpan = document.createElement("div");
  titleSpan.className = "doc-item-title";
  titleSpan.textContent = task.title;

  const metaLine = document.createElement("div");
  metaLine.className = "doc-item-meta";
  const parts: string[] = [task.ataChapter];
  if (task.lotoSteps.length > 0) parts.push(`${task.lotoSteps.length} LOTO`);
  if (task.cowlSteps.length > 0) parts.push(`${task.cowlSteps.length} COWL/DOOR`);
  if (task.noteSteps.length > 0) parts.push(`${task.noteSteps.length} NOTE`);
  parts.push(task.allFleets ? "ALL FLEETS" : sortFleetCodes(task.effectivity).join(" / "));
  metaLine.textContent = parts.join(" • ");

  const openTaskEditor = (): void => {
    void loadLazyChunk("DOC_TASK_MODALS", () =>
      import("@pages/library/doc-task-modals")
    )
      .then(({ openTaskEditorModal }) => openTaskEditorModal(task))
      .catch(() => showToast("TASK EDITOR UNAVAILABLE", "error"));
  };

  main.append(titleSpan, metaLine);
  main.addEventListener("click", openTaskEditor);

  const actions = document.createElement("div");
  actions.className = "doc-item-actions";

  const qrBtn = document.createElement("button");
  qrBtn.type = "button";
  qrBtn.className = "btn-primary btn-xs";
  setNonDanglingText(qrBtn, "QR / SHARE");
  qrBtn.addEventListener("click", () => {
    void loadLazyChunk("QR_SHARE_TASK", () =>
      import("@features/qr-sync/qr-modals")
    )
      .then(({ shareTaskTemplateViaQrOrFile }) =>
        shareTaskTemplateViaQrOrFile(task)
      )
      .catch(() => showToast("SHARE MODULE UNAVAILABLE", "error"));
  });

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "btn-secondary btn-xs";
  editBtn.textContent = "EDIT";
  editBtn.addEventListener("click", openTaskEditor);

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "btn-danger-sm";
  delBtn.textContent = "DELETE";
  delBtn.addEventListener("click", () => {
    void (async () => {
      const ok = await openConfirmModal({
        message: `DELETE "${task.title}"?`,
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;
      await deleteTaskTemplate(task.id);
      showToast("TASK DELETED", "info");
    })();
  });

  actions.append(qrBtn, editBtn, delBtn);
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

  const tbCard = document.createElement("div");
  tbCard.className = "card";
  const tbTop = document.createElement("div");
  tbTop.className = "docs-search-row lib-tasks-toolbar-row";

  const newBtn = document.createElement("button");
  newBtn.type = "button";
  newBtn.className = "btn-primary btn-icon-sq";
  newBtn.id = "btn-lib-new-task";
  setButtonIcon(newBtn, "plus", "NEW TASK");
  newBtn.addEventListener("click", () => {
    void loadLazyChunk("DOC_TASK_MODALS", () =>
      import("@pages/library/doc-task-modals")
    )
      .then(({ openTaskEditorModal }) => openTaskEditorModal())
      .catch(() => showToast("TASK EDITOR UNAVAILABLE", "error"));
  });

  const cfgBtn = document.createElement("button");
  cfgBtn.type = "button";
  cfgBtn.className = "btn-secondary lib-tasks-cfg-btn btn-with-icon";
  cfgBtn.append(createUiIcon("gear"), document.createTextNode("LOTO CONFIG"));
  cfgBtn.addEventListener("click", () => {
    void loadLazyChunk("LOTO_CONFIG_MODAL", () =>
      import("@pages/aircraft/loto-config-modal")
    )
      .then(({ openLotoConfigModal }) => openLotoConfigModal("items"))
      .catch(() => showToast("LOTO CONFIG UNAVAILABLE", "error"));
  });

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.placeholder = "SEARCH TASKS...";
  searchInput.value = options.getSearch();
  const taskSearchClear = wrapInputWithClearButton(
    searchInput,
    "CLEAR TASK SEARCH"
  );

  const tasksListHost = document.createElement("div");
  tasksListHost.className = "doc-items-stack";

  const populateTasksList = (): void => {
    tasksListHost.innerHTML = "";
    const q = options.getSearch().trim().toUpperCase();
    const filtered = getAllTaskTemplates().filter(
      (t) => !q || t.title.includes(q) || t.ataChapter.includes(q)
    );
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      setTwoDisplayHeading(
        empty,
        "NO PERSONAL TASKS YET",
        "TAP + NEW TASK OR SCAN QR",
        " — "
      );
      tasksListHost.appendChild(empty);
      return;
    }
    if (options.getSort() === "az" || q.length > 0) {
      for (const t of filtered) {
        tasksListHost.appendChild(buildLibraryTaskRow(t));
      }
      return;
    }
    for (const [ata, bucket] of groupItemsByAta(filtered)) {
      const folder = document.createElement("div");
      folder.className = "doc-folder";
      const isOpen = expandedAtas.has(ata);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "doc-folder-toggle";
      const s1 = document.createElement("span");
      s1.className = "doc-folder-head-lead";
      const ataTxt = document.createElement("span");
      setNonDanglingText(ataTxt, ata);
      s1.append(
        createUiIcon(isOpen ? "chevronDown" : "chevronRight", {
          className: "ui-disclosure-chevron"
        }),
        ataTxt
      );
      const s2 = document.createElement("span");
      s2.className = "pill";
      s2.textContent = String(bucket.length);
      toggle.append(s1, s2);

      const body = document.createElement("div");
      body.className = isOpen ? "doc-folder-body" : "doc-folder-body hidden";
      for (const t of bucket) body.appendChild(buildLibraryTaskRow(t));
      toggle.addEventListener("click", () => {
        if (expandedAtas.has(ata)) expandedAtas.delete(ata);
        else expandedAtas.add(ata);
        populateTasksList();
      });
      folder.append(toggle, body);
      tasksListHost.appendChild(folder);
    }
  };

  const taskSortCtrl = createSortModeToggleButton(
    options.getSort,
    (nextMode) => {
      options.setSort(nextMode);
      taskSortCtrl.syncLabel();
      populateTasksList();
    }
  );
  taskSortCtrl.buttonEl.id = "btn-lib-task-sort";
  tbTop.append(newBtn, cfgBtn, taskSearchClear.wrapEl, taskSortCtrl.buttonEl);
  tbCard.appendChild(tbTop);
  hostEl.append(tbCard, tasksListHost);

  searchInput.addEventListener("input", () => {
    options.setSearch(searchInput.value);
    populateTasksList();
  });
  populateTasksList();
}
