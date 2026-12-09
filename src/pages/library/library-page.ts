import {
  canCreateSubfolder,
  getChildDocFolders,
  getDocFolderById,
  getFolderBreadcrumb,
  getLibraryDocsFiltered
} from "@entities/docs/store";
import { getProfile } from "@entities/profile/store";
import {
  consumeRequestedLibraryTab,
  requestLibraryTab,
  type LibraryTab
} from "@entities/toolkit/store";
import {
  buildLibraryDocRow,
  buildLibraryFolderTile,
  groupItemsByAta,
  openQrHelpModal,
  renderLibraryTasksPane
} from "@pages/library/library-rows";
import type { renderLibraryToolboxPane as RenderToolboxFn } from "@pages/library/toolbox-tab";
import { createRiskBasedBackupStrip } from "@pages/shared/backup-nudge-strip";
import {
  createDocViewModeToggleButton,
  groupActiveFleetsByManufacturer,
  renderLibraryDocFleetFilterTabs,
  type LibraryDocViewMode,
  type LibrarySortMode
} from "@pages/shared/fleet-manufacturer-tabs";
import { getFleetManufacturerId } from "@shared/config/fleets";
import { onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { pickLocalFile } from "@shared/ui/file-share";
import {
  createUiIcon,
  setButtonIcon,
  wrapInputWithClearButton
} from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export { requestLibraryTab, type LibraryTab };

const DOC_VIEW_STORAGE_KEY = "wngman_lib_doc_view";

function readPersistedDocViewMode(): LibraryDocViewMode {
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

function writePersistedDocViewMode(mode: LibraryDocViewMode): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(DOC_VIEW_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage write errors
  }
}

export function mountLibraryPage(container: HTMLElement): void {
  container.innerHTML = "";
  let activeTab: LibraryTab = "docs";
  let backupExpanded = false;
  let docSearch = "";
  let docViewMode: LibraryDocViewMode = readPersistedDocViewMode();
  let currentFolderId: string | null = null;
  let docFilterPill = "ALL";
  const expandedDocFilterOems = new Set<string>();
  const expandedDocAtas = new Set<string>([
    "71/72 POWERPLANT / ENG",
    "24 ELEC",
    "GENERAL"
  ]);

  let taskSearch = "";
  let taskSort: LibrarySortMode = "ata";
  const expandedTaskAtas = new Set<string>([
    "71/72 POWERPLANT / ENG",
    "24 ELEC",
    "GENERAL"
  ]);
  let toolboxConfigMode = false;
  let toolboxHiddenOpen = false;
  let cachedRenderToolbox: typeof RenderToolboxFn | null = null;

  // 1. Single-Row Top Header: LIBRARY + SCAN QR + ?
  const header = document.createElement("div");
  header.className = "page-header lib-top-header";
  header.dataset.singleRow = "true";

  const h1 = document.createElement("h1");
  h1.textContent = "LIBRARY";

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions lib-header-icons";

  const scanQrBtn = document.createElement("button");
  scanQrBtn.type = "button";
  scanQrBtn.className = "btn-secondary btn-icon-sq";
  scanQrBtn.id = "btn-lib-scan-qr";
  setButtonIcon(scanQrBtn, "qrFinder", "SCAN QR");
  scanQrBtn.addEventListener("click", () => {
    void loadLazyChunk("QR_MODALS_LIB_SCAN", () =>
      import("@features/qr-sync/qr-modals")
    )
      .then(({ openQrScannerModal }) => openQrScannerModal())
      .catch(() => showToast("QR SCANNER UNAVAILABLE", "error"));
  });

  const qrHelpBtn = document.createElement("button");
  qrHelpBtn.type = "button";
  qrHelpBtn.className = "btn-help-q";
  qrHelpBtn.id = "btn-lib-guide";
  qrHelpBtn.textContent = "?";
  qrHelpBtn.title = "LIBRARY GUIDE";
  qrHelpBtn.setAttribute("aria-label", "LIBRARY GUIDE");
  qrHelpBtn.addEventListener("click", openQrHelpModal);

  headerActions.append(scanQrBtn, qrHelpBtn);
  header.append(h1, headerActions);

  // 2. Collapsible LIBRARY .ZIP BACKUP Section (default collapsed; outside sticky bar)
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
    backupChevronSpan.textContent = backupExpanded ? "▴" : "▾";
    backupDrawer.classList.toggle("hidden", !backupExpanded);
  };
  backupToggleBtn.addEventListener("click", () => {
    backupExpanded = !backupExpanded;
    syncBackupDisclosure();
  });
  syncBackupDisclosure();

  // 3. Mode Tabs: DOCUMENTS | TASKS | TOOL BOX
  const modeTabs = document.createElement("div");
  modeTabs.className = "mode-tabs mode-tabs-3";
  modeTabs.dataset.singleRow = "true";
  const docsTabBtn = document.createElement("button");
  docsTabBtn.type = "button";
  docsTabBtn.id = "btn-lib-tab-docs";
  docsTabBtn.className = "mode-tab-btn active";
  docsTabBtn.textContent = "DOCUMENTS";
  const tasksTabBtn = document.createElement("button");
  tasksTabBtn.type = "button";
  tasksTabBtn.id = "btn-lib-tab-tasks";
  tasksTabBtn.className = "mode-tab-btn";
  tasksTabBtn.textContent = "TASKS";
  const toolboxTabBtn = document.createElement("button");
  toolboxTabBtn.type = "button";
  toolboxTabBtn.id = "btn-lib-tab-toolbox";
  toolboxTabBtn.className = "mode-tab-btn";
  toolboxTabBtn.textContent = "TOOL BOX";
  modeTabs.append(docsTabBtn, tasksTabBtn, toolboxTabBtn);

  const backupStrip = createRiskBasedBackupStrip("library");
  const tabContentHost = document.createElement("div");
  tabContentHost.className = "lib-tab-content-host";
  container.append(backupStrip.stripEl, header, backupSection, modeTabs, tabContentHost);

  const openDocEditor = (initialFolderId: string | null): void => {
    void loadLazyChunk("DOC_TASK_MODALS", () =>
      import("@pages/library/doc-task-modals")
    )
      .then(({ openDocumentEditorModal }) =>
        openDocumentEditorModal(undefined, { initialFolderId })
      )
      .catch(() => showToast("DOCUMENT EDITOR UNAVAILABLE", "error"));
  };

  const renderLibrary = (): void => {
    if (currentFolderId && !getDocFolderById(currentFolderId)) {
      currentFolderId = null;
    }

    docsTabBtn.classList.toggle("active", activeTab === "docs");
    tasksTabBtn.classList.toggle("active", activeTab === "tasks");
    toolboxTabBtn.classList.toggle("active", activeTab === "toolbox");
    tabContentHost.innerHTML = "";

    if (activeTab === "docs") {
      // A. Fleet Filter Card (outside sticky wrapper so portrait/landscape scroll stays roomy)
      const filterCard = document.createElement("div");
      filterCard.className = "card lib-docs-filter-card";

      const ensureValidFilterPill = (): void => {
        if (docFilterPill === "ALL" || docFilterPill === "GENERAL") return;
        const groups = groupActiveFleetsByManufacturer(
          getProfile().myFleets.fleets
        );
        const validFleets = new Set<string>(groups.flatMap((g) => g.fleets));
        if (!validFleets.has(docFilterPill)) {
          docFilterPill = "ALL";
          return;
        }
        const mfr = getFleetManufacturerId(docFilterPill) || "OTHER_COMMERCIAL";
        expandedDocFilterOems.add(mfr);
      };
      ensureValidFilterPill();

      const refreshDocFilterBar = (): void => {
        renderLibraryDocFleetFilterTabs({
          container: filterCard,
          activePill: docFilterPill,
          expandedOems: expandedDocFilterOems,
          onSelectPill: (nextPill) => {
            docFilterPill = nextPill;
            if (nextPill !== "ALL" && nextPill !== "GENERAL") {
              const mfr = getFleetManufacturerId(nextPill) || "OTHER_COMMERCIAL";
              expandedDocFilterOems.add(mfr);
            }
            renderLibrary();
          },
          onRefresh: refreshDocFilterBar
        });
      };
      refreshDocFilterBar();

      // B. Compact Sticky Search + View + Breadcrumb/Folder Control Card
      const stickyCard = document.createElement("div");
      stickyCard.className = "card lib-docs-sticky-bar";

      const topRow = document.createElement("div");
      topRow.className = "docs-search-row";

      const addDocBtn = document.createElement("button");
      addDocBtn.type = "button";
      addDocBtn.className = "btn-primary btn-icon-sq";
      addDocBtn.id = "btn-lib-add-doc";
      setButtonIcon(addDocBtn, "plus", "ADD DOCUMENT");
      addDocBtn.addEventListener("click", () => {
        openDocEditor(docViewMode === "folders" ? currentFolderId : null);
      });

      const searchInput = document.createElement("input");
      searchInput.type = "text";
      searchInput.id = "inp-lib-doc-search";
      searchInput.placeholder = "SEARCH LOCAL DOCUMENTS...";
      searchInput.value = docSearch;
      const docSearchClear = wrapInputWithClearButton(
        searchInput,
        "CLEAR DOCUMENT SEARCH"
      );

      const docViewCtrl = createDocViewModeToggleButton(
        () => docViewMode,
        (nextMode) => {
          docViewMode = nextMode;
          writePersistedDocViewMode(nextMode);
          renderLibrary();
        }
      );
      docViewCtrl.buttonEl.id = "btn-lib-doc-sort";
      topRow.append(addDocBtn, docSearchClear.wrapEl, docViewCtrl.buttonEl);

      const folderBarHost = document.createElement("div");
      folderBarHost.className = "lib-folder-bar-host";
      stickyCard.append(topRow, folderBarHost);

      const docsListHost = document.createElement("div");
      docsListHost.className = "doc-items-stack";
      tabContentHost.append(filterCard, stickyCard, docsListHost);

      const syncFolderBar = (): void => {
        folderBarHost.innerHTML = "";
        const isSearching = docSearch.trim().length > 0;

        if (isSearching) {
          folderBarHost.classList.remove("hidden");
          const scopeNote = document.createElement("div");
          scopeNote.className = "lib-search-scope-note";
          scopeNote.textContent = "SEARCHING ALL FOLDERS";
          folderBarHost.appendChild(scopeNote);
          return;
        }

        if (docViewMode !== "folders") {
          folderBarHost.classList.add("hidden");
          return;
        }

        folderBarHost.classList.remove("hidden");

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
            void import("@pages/library/library-folder-modals").then(
              ({ openFolderNameModal }) =>
                openFolderNameModal({ mode: "create", parentId: null })
            );
          });

          rootRow.append(rootLbl, newFolderBtn);
          folderBarHost.appendChild(rootRow);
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
        rootBtn.addEventListener("click", () => {
          currentFolderId = null;
          syncFolderBar();
          populateDocsList();
        });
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
            parentBtn.addEventListener("click", () => {
              currentFolderId = crumb.id;
              syncFolderBar();
              populateDocsList();
            });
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
        addHereBtn.addEventListener("click", () => {
          openDocEditor(currentFolderId);
        });
        ctxActions.appendChild(addHereBtn);

        if (canCreateSubfolder(currentFolderId)) {
          const newSubBtn = document.createElement("button");
          newSubBtn.type = "button";
          newSubBtn.className = "btn-secondary";
          newSubBtn.id = "btn-lib-new-folder";
          newSubBtn.textContent = "+ NEW FOLDER";
          newSubBtn.addEventListener("click", () => {
            void import("@pages/library/library-folder-modals").then(
              ({ openFolderNameModal }) =>
                openFolderNameModal({ mode: "create", parentId: currentFolderId })
            );
          });
          ctxActions.appendChild(newSubBtn);
        }

        folderBarHost.append(bcBar, ctxActions);
      };

      const populateDocsList = (): void => {
        docsListHost.innerHTML = "";
        const isSearching = docSearch.trim().length > 0;

        if (isSearching) {
          const matches = getLibraryDocsFiltered(docFilterPill, docSearch);
          if (matches.length === 0) {
            const empty = document.createElement("div");
            empty.className = "empty-note";
            empty.textContent = "NO MATCHING LOCAL DOCUMENTS FOUND";
            docsListHost.appendChild(empty);
            return;
          }
          for (const d of matches) {
            docsListHost.appendChild(
              buildLibraryDocRow(d, { showFolderChip: true })
            );
          }
          return;
        }

        if (docViewMode === "folders") {
          const childFolders = getChildDocFolders(currentFolderId);
          const folderDocs = getLibraryDocsFiltered(
            docFilterPill,
            "",
            currentFolderId
          );

          if (childFolders.length === 0 && folderDocs.length === 0) {
            const empty = document.createElement("div");
            empty.className = "empty-note";
            if (currentFolderId === null) {
              setTwoDisplayHeading(
                empty,
                "NO LOCAL DOCUMENTS IN THIS VIEW",
                "TAP + ADD DOCUMENT, + NEW FOLDER, OR IMPORT LIBRARY",
                " — "
              );
            } else {
              setTwoDisplayHeading(
                empty,
                "THIS FOLDER IS EMPTY",
                canCreateSubfolder(currentFolderId)
                  ? "TAP + ADD HERE OR + NEW FOLDER"
                  : "TAP + ADD HERE TO STORE A DOCUMENT",
                " — "
              );
            }
            docsListHost.appendChild(empty);
            return;
          }

          for (const fld of childFolders) {
            docsListHost.appendChild(
              buildLibraryFolderTile(fld, docFilterPill, {
                onOpenFolder: (nextId) => {
                  currentFolderId = nextId;
                  syncFolderBar();
                  populateDocsList();
                },
                onFolderDeleted: (fallbackId) => {
                  if (currentFolderId === fld.id) {
                    currentFolderId = fallbackId;
                  }
                }
              })
            );
          }

          for (const d of folderDocs) {
            docsListHost.appendChild(
              buildLibraryDocRow(d, { showFolderChip: false })
            );
          }
          return;
        }

        const filteredFlat = getLibraryDocsFiltered(docFilterPill, "");
        if (filteredFlat.length === 0) {
          const empty = document.createElement("div");
          empty.className = "empty-note";
          setTwoDisplayHeading(
            empty,
            "NO LOCAL DOCUMENTS IN THIS VIEW",
            "TAP + ADD DOCUMENT OR IMPORT LIBRARY",
            " — "
          );
          docsListHost.appendChild(empty);
          return;
        }

        if (docViewMode === "az") {
          for (const d of filteredFlat) {
            docsListHost.appendChild(
              buildLibraryDocRow(d, { showFolderChip: true })
            );
          }
          return;
        }

        for (const [ata, bucket] of groupItemsByAta(filteredFlat)) {
          const folder = document.createElement("div");
          folder.className = "doc-folder";
          const isOpen = expandedDocAtas.has(ata);
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.className = "doc-folder-toggle";
          const s1 = document.createElement("span");
          setNonDanglingText(s1, `${isOpen ? "▾" : "▸"} ${ata}`);
          const s2 = document.createElement("span");
          s2.className = "pill";
          s2.textContent = String(bucket.length);
          toggle.append(s1, s2);

          const body = document.createElement("div");
          body.className = isOpen ? "doc-folder-body" : "doc-folder-body hidden";
          for (const d of bucket) {
            body.appendChild(buildLibraryDocRow(d, { showFolderChip: true }));
          }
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
        syncFolderBar();
        populateDocsList();
      });

      syncFolderBar();
      populateDocsList();
      return;
    }

    if (activeTab === "toolbox") {
      const mountToolbox = (fn: typeof RenderToolboxFn): void => {
        if (activeTab !== "toolbox") return;
        tabContentHost.innerHTML = "";
        fn({
          hostEl: tabContentHost,
          isConfigMode: toolboxConfigMode,
          isHiddenDrawerOpen: toolboxHiddenOpen,
          onToggleConfigMode: () => {
            toolboxConfigMode = !toolboxConfigMode;
            renderLibrary();
          },
          onToggleHiddenDrawer: () => {
            toolboxHiddenOpen = !toolboxHiddenOpen;
            renderLibrary();
          }
        });
      };

      if (cachedRenderToolbox) {
        mountToolbox(cachedRenderToolbox);
      } else {
        void loadLazyChunk("TOOLBOX_TAB", () =>
          import("@pages/library/toolbox-tab")
        )
          .then((mod) => {
            cachedRenderToolbox = mod.renderLibraryToolboxPane;
            mountToolbox(mod.renderLibraryToolboxPane);
          })
          .catch(() => showToast("TOOL BOX UNAVAILABLE", "error"));
      }
      return;
    }

    renderLibraryTasksPane({
      hostEl: tabContentHost,
      getSearch: () => taskSearch,
      setSearch: (next) => {
        taskSearch = next;
      },
      getSort: () => taskSort,
      setSort: (next) => {
        taskSort = next;
      },
      expandedAtas: expandedTaskAtas
    });
  };

  docsTabBtn.addEventListener("click", () => {
    activeTab = "docs";
    renderLibrary();
  });
  tasksTabBtn.addEventListener("click", () => {
    activeTab = "tasks";
    renderLibrary();
  });
  toolboxTabBtn.addEventListener("click", () => {
    activeTab = "toolbox";
    renderLibrary();
  });

  const applyRequestedTabIfAny = (): boolean => {
    const req = consumeRequestedLibraryTab();
    if (!req) return false;
    activeTab = req.tab;
    if (req.toolboxConfig !== null) {
      toolboxConfigMode = req.toolboxConfig;
    }
    return true;
  };

  onAppEvent("navigate", ({ page }) => {
    if (page === "library" && applyRequestedTabIfAny()) {
      renderLibrary();
    }
  });

  onAppEvent("library_changed", renderLibrary);
  onAppEvent("profile_changed", renderLibrary);
  applyRequestedTabIfAny();
  renderLibrary();
}
