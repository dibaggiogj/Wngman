import { openDocumentEditorModal } from "@pages/library/doc-task-modals";
import {
  canCreateSubfolder,
  getChildDocFolders,
  getDocFolderById,
  getLibraryDocsFiltered
} from "@entities/docs/store";
import { getProfile } from "@entities/profile/store";
import {
  consumeRequestedLibraryTab,
  requestLibraryTab,
  type LibraryTab
} from "@entities/toolkit/store";
import type {
  createLibraryPhoneLinksController as CreatePhoneLinksCtrlFn,
  LibraryPhoneLinksController,
  LibraryQuickSubView
} from "@pages/library/library-phone-links-view";
import {
  buildLibraryDocRow,
  buildLibraryFolderTile,
  createLibraryNewFolderButton,
  groupItemsByAta,
  openLibraryZipBackupModal,
  openQrHelpModal,
  readPersistedDocViewMode,
  renderLibraryFolderBar,
  renderLibraryTasksPane,
  writePersistedDocViewMode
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

export function mountLibraryPage(container: HTMLElement): void {
  container.innerHTML = "";
  let activeTab: LibraryTab = "docs";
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

  // 1. Single-Row Top Header: LIBRARY + .ZIP BACKUP + SCAN QR + ?
  const header = document.createElement("div");
  header.className = "page-header lib-top-header";
  header.dataset.singleRow = "true";

  const h1 = document.createElement("h1");
  h1.textContent = "LIBRARY";

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions lib-header-icons";

  const zipBackupBtn = document.createElement("button");
  zipBackupBtn.type = "button";
  zipBackupBtn.className = "btn-secondary btn-icon-sq";
  zipBackupBtn.id = "btn-lib-zip-backup";
  setButtonIcon(zipBackupBtn, "archive", "LIBRARY .ZIP BACKUP");
  zipBackupBtn.addEventListener("click", openLibraryZipBackupModal);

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

  headerActions.append(zipBackupBtn, scanQrBtn, qrHelpBtn);
  header.append(h1, headerActions);

  // 1B. Equal-Width Quick-Access Launchers: PHONE | LINKS (directly below LIBRARY title)
  const quickLaunchersRow = document.createElement("div");
  quickLaunchersRow.className = "lib-quick-launchers";
  quickLaunchersRow.dataset.singleRow = "true";

  const makeQuickLauncherBtn = (
    id: string,
    iconName: "phone" | "externalLink",
    label: string
  ): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = id;
    btn.className = "btn-secondary lib-quick-launcher-btn";
    const textSpan = document.createElement("span");
    textSpan.textContent = label;
    btn.append(createUiIcon(iconName), textSpan);
    return btn;
  };

  const phoneLauncherBtn = makeQuickLauncherBtn("btn-lib-open-phone", "phone", "PHONE");
  const linksLauncherBtn = makeQuickLauncherBtn(
    "btn-lib-open-links",
    "externalLink",
    "LINKS"
  );
  quickLaunchersRow.append(phoneLauncherBtn, linksLauncherBtn);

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
  const subViewHost = document.createElement("div");
  subViewHost.id = "lib-subview-host";
  subViewHost.className = "lib-subview-host hidden";

  container.append(
    backupStrip.stripEl,
    header,
    quickLaunchersRow,
    modeTabs,
    tabContentHost,
    subViewHost
  );

  let phoneLinksCtrl: LibraryPhoneLinksController | null = null;
  let phoneLinksModulePromise: Promise<{
    readonly createLibraryPhoneLinksController: typeof CreatePhoneLinksCtrlFn;
  }> | null = null;

  const syncTopLibraryChrome = (quickSubViewOpen: boolean): void => {
    const inToolboxConfig = !quickSubViewOpen && activeTab === "toolbox" && toolboxConfigMode;
    const hideTopChrome = quickSubViewOpen || inToolboxConfig;
    header.classList.toggle("hidden", hideTopChrome);
    quickLaunchersRow.classList.toggle("hidden", hideTopChrome);
    modeTabs.classList.toggle("hidden", hideTopChrome);
    tabContentHost.classList.toggle("hidden", quickSubViewOpen);
    if (hideTopChrome) {
      backupStrip.stripEl.classList.add("hidden");
    } else {
      backupStrip.refresh();
    }
  };

  const setMainLibraryChromeHidden = (hidden: boolean): void => {
    syncTopLibraryChrome(hidden);
  };

  const prewarmPhoneLinksModule = (): Promise<{
    readonly createLibraryPhoneLinksController: typeof CreatePhoneLinksCtrlFn;
  }> => {
    if (!phoneLinksModulePromise) {
      phoneLinksModulePromise = loadLazyChunk("LIB_PHONE_LINKS_VIEW", () =>
        import("@pages/library/library-phone-links-view")
      ).catch((err: unknown) => {
        phoneLinksModulePromise = null;
        throw err;
      });
    }
    return phoneLinksModulePromise;
  };

  const openQuickSubView = (mode: LibraryQuickSubView): void => {
    if (phoneLinksCtrl) {
      setMainLibraryChromeHidden(true);
      phoneLinksCtrl.open(mode);
      return;
    }
    void prewarmPhoneLinksModule()
      .then((mod) => {
        if (!phoneLinksCtrl) {
          phoneLinksCtrl = mod.createLibraryPhoneLinksController({
            hostEl: subViewHost,
            onExitToMainLibrary: () => {
              setMainLibraryChromeHidden(false);
            }
          });
        }
        setMainLibraryChromeHidden(true);
        phoneLinksCtrl.open(mode);
      })
      .catch(() => showToast("QUICK ACCESS VIEW UNAVAILABLE", "error"));
  };

  for (const btn of [phoneLauncherBtn, linksLauncherBtn]) {
    const warm = (): void => {
      void prewarmPhoneLinksModule().catch(() => {});
    };
    btn.addEventListener("pointerenter", warm, { passive: true });
    btn.addEventListener("pointerdown", warm, { passive: true });
    btn.addEventListener("focus", warm, { passive: true });
  }
  phoneLauncherBtn.addEventListener("click", () => openQuickSubView("phone"));
  linksLauncherBtn.addEventListener("click", () => openQuickSubView("links"));

  const openDocEditor = (initialFolderId: string | null): void => {
    openDocumentEditorModal(undefined, { initialFolderId });
  };

  const renderLibrary = (): void => {
    if (currentFolderId && !getDocFolderById(currentFolderId)) {
      currentFolderId = null;
    }

    docsTabBtn.classList.toggle("active", activeTab === "docs");
    tasksTabBtn.classList.toggle("active", activeTab === "tasks");
    toolboxTabBtn.classList.toggle("active", activeTab === "toolbox");
    if (!phoneLinksCtrl?.isOpen()) {
      syncTopLibraryChrome(false);
    }
    tabContentHost.innerHTML = "";

    if (activeTab === "docs") {
      // A. Borderless Fleet Filter Strip (outside sticky wrapper; single flat row on Wide > 700px)
      const filterCard = document.createElement("div");
      filterCard.className = "lib-docs-filter-card";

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

      // B. Compact Borderless Sticky Search + Single-Row Action Bar + Dedicated FOLDERS Row
      const stickyCard = document.createElement("div");
      stickyCard.className = "lib-docs-sticky-bar";

      const topRow = document.createElement("div");
      topRow.className = "docs-search-row";

      const searchInput = document.createElement("input");
      searchInput.type = "text";
      searchInput.id = "inp-lib-doc-search";
      searchInput.placeholder = "SEARCH DOCUMENTS...";
      searchInput.value = docSearch;
      const docSearchClear = wrapInputWithClearButton(
        searchInput,
        "CLEAR DOCUMENT SEARCH"
      );
      topRow.appendChild(docSearchClear.wrapEl);

      const actionRow = document.createElement("div");
      actionRow.className = "lib-docs-action-row";
      actionRow.dataset.singleRow = "true";

      const addDocBtn = document.createElement("button");
      addDocBtn.type = "button";
      addDocBtn.className = "btn-primary btn-icon-sq lib-docs-add-btn";
      addDocBtn.id = "btn-lib-add-doc";
      setButtonIcon(addDocBtn, "plus", "ADD DOCUMENT");
      addDocBtn.addEventListener("click", () => {
        openDocEditor(docViewMode === "folders" ? currentFolderId : null);
      });

      const docViewCtrl = createDocViewModeToggleButton(
        () => docViewMode,
        (nextMode) => {
          docViewMode = nextMode;
          writePersistedDocViewMode(nextMode);
          renderLibrary();
        }
      );
      docViewCtrl.buttonEl.id = "btn-lib-doc-sort";

      const newFolderBtn = createLibraryNewFolderButton(() => currentFolderId);
      actionRow.append(addDocBtn, docViewCtrl.buttonEl);

      const folderBarHost = document.createElement("div");
      folderBarHost.className = "lib-folder-bar-host";
      stickyCard.append(topRow, actionRow, folderBarHost);

      const docsListHost = document.createElement("div");
      docsListHost.className = "doc-items-stack";
      tabContentHost.append(filterCard, stickyCard, docsListHost);

      const syncFolderBar = (): void => {
        const isSearching = docSearch.trim().length > 0;
        const canAddFolder =
          !isSearching &&
          docViewMode === "folders" &&
          (currentFolderId === null || canCreateSubfolder(currentFolderId));
        if (canAddFolder) {
          if (!newFolderBtn.isConnected) actionRow.appendChild(newFolderBtn);
        } else if (newFolderBtn.isConnected) {
          newFolderBtn.remove();
        }
        renderLibraryFolderBar({
          hostEl: folderBarHost,
          isSearching,
          docViewMode,
          currentFolderId,
          onNavigateFolder: (nextFolderId) => {
            currentFolderId = nextFolderId;
            syncFolderBar();
            populateDocsList();
          }
        });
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
                "TAP +, + NEW FOLDER, OR IMPORT LIBRARY",
                " — "
              );
            } else {
              setTwoDisplayHeading(
                empty,
                "THIS FOLDER IS EMPTY",
                canCreateSubfolder(currentFolderId)
                  ? "TAP + OR + NEW FOLDER"
                  : "TAP + TO STORE A DOCUMENT",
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
    toolboxConfigMode = false;
    activeTab = "docs";
    renderLibrary();
  });
  tasksTabBtn.addEventListener("click", () => {
    toolboxConfigMode = false;
    activeTab = "tasks";
    renderLibrary();
  });
  if (typeof window !== "undefined") {
    window.addEventListener("resize", () => {
      if (activeTab === "toolbox" && !toolboxConfigMode && !container.classList.contains("hidden")) {
        renderLibrary();
      }
    });
  }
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
    if (phoneLinksCtrl?.isOpen()) {
      phoneLinksCtrl.close();
    }
    if (page === "library" && applyRequestedTabIfAny()) {
      renderLibrary();
    }
  });

  onAppEvent("storage_reset_pre_teardown", () => {
    phoneLinksCtrl?.close();
  });

  onAppEvent("library_changed", renderLibrary);
  onAppEvent("profile_changed", renderLibrary);
  applyRequestedTabIfAny();
  renderLibrary();
}
