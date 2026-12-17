import {
  makeLibBtn,
  makeLibEl,
  openDocumentEditorModal
} from "@pages/library/doc-editor-modal";
import {
  canCreateSubfolder,
  getChildDocFolders,
  getDocFolderById,
  getLibraryDocsFiltered,
  hasAnyEtopsScopedDocuments
} from "@entities/docs/store";
import { onCompanyPackPrefsChange } from "@entities/profile/company-pack-prefs";
import {
  consumeRequestedLibraryTab,
  requestLibraryTab,
  type LibraryTab
} from "@entities/toolkit/store";
import {
  createLibraryPhoneLinksController,
  type LibraryPhoneLinksController,
  type LibraryQuickSubView
} from "@pages/library/library-phone-links-view";
import {
  appendGroupedLibraryFolders,
  buildLibraryDocRow,
  buildLibraryFolderTile,
  createLibraryNewFolderButton,
  groupItemsByAta,
  groupItemsByEtopsScope,
  openLibraryZipBackupModal,
  openQrHelpModal,
  readPersistedDocViewMode,
  renderLibraryFolderBar,
  renderLibraryTasksPane,
  writePersistedDocViewMode
} from "@pages/library/library-rows";
import { renderLibraryToolboxPane } from "@pages/library/toolbox-tab";
import { createRiskBasedBackupStrip } from "@pages/shared/backup-nudge-strip";
import {
  createDocViewModeToggleButton,
  getLibraryFilterableFleets,
  groupActiveFleetsByManufacturer,
  renderLibraryFleetFilterTabs,
  type LibraryDocViewMode,
  type LibrarySortMode
} from "@pages/shared/fleet-manufacturer-tabs";
import { getFleetManufacturerId } from "@shared/config/fleets";
import { onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import {
  createUiIcon,
  setButtonIcon,
  wrapInputWithClearButton
} from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

import { duplicateCompanyCardWithToast } from "@pages/library/library-folder-modals";
export { duplicateCompanyCardWithToast, requestLibraryTab, type LibraryTab };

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
  let taskFilterPill = "ALL";
  const expandedTaskFilterOems = new Set<string>();
  const expandedTaskAtas = new Set<string>([
    "71/72 POWERPLANT / ENG",
    "24 ELEC",
    "GENERAL"
  ]);
  let toolboxConfigMode = false;
  let toolboxHiddenOpen = false;

  // 1. Single-Row Top Header: LIBRARY + .ZIP BACKUP + SCAN QR + ?
  const header = makeLibEl("div", "page-header lib-top-header");
  header.dataset.singleRow = "true";
  const headerActions = makeLibEl("div", "page-header-actions lib-header-icons");

  const zipBackupBtn = makeLibBtn(
    "btn-secondary btn-icon-sq",
    "",
    openLibraryZipBackupModal,
    "btn-lib-zip-backup"
  );
  setButtonIcon(zipBackupBtn, "archive", "LIBRARY .ZIP BACKUP");

  const scanQrBtn = makeLibBtn(
    "btn-secondary btn-icon-sq",
    "",
    () => {
      void loadLazyChunk("QR_MODALS_LIB_SCAN", () =>
        import("@features/qr-sync/qr-modals")
      )
        .then(({ openQrScannerModal }) => openQrScannerModal())
        .catch(() => showToast("QR SCANNER UNAVAILABLE", "error"));
    },
    "btn-lib-scan-qr"
  );
  setButtonIcon(scanQrBtn, "qrFinder", "SCAN QR");

  const qrHelpBtn = makeLibBtn("btn-help-q", "", openQrHelpModal, "btn-lib-guide");
  setButtonIcon(qrHelpBtn, "helpQuestion", "LIBRARY GUIDE");

  headerActions.append(zipBackupBtn, scanQrBtn, qrHelpBtn);
  header.append(makeLibEl("h1", undefined, "LIBRARY"), headerActions);

  // 1B. Equal-Width Quick-Access Launchers: PHONE | LINKS (directly below LIBRARY title)
  const quickLaunchersRow = makeLibEl("div", "lib-quick-launchers");
  quickLaunchersRow.dataset.singleRow = "true";

  const makeQuickLauncherBtn = (
    id: string,
    iconName: "phone" | "externalLink",
    label: string
  ): HTMLButtonElement => {
    const btn = makeLibBtn("btn-secondary lib-quick-launcher-btn", "", undefined, id);
    btn.append(createUiIcon(iconName), makeLibEl("span", undefined, label));
    return btn;
  };

  const phoneLauncherBtn = makeQuickLauncherBtn("btn-lib-open-phone", "phone", "PHONE");
  const linksLauncherBtn = makeQuickLauncherBtn("btn-lib-open-links", "externalLink", "LINKS");
  quickLaunchersRow.append(phoneLauncherBtn, linksLauncherBtn);

  // 3. Mode Tabs: DOCUMENTS | TASKS | TOOL BOX
  const modeTabs = makeLibEl("div", "mode-tabs mode-tabs-3");
  modeTabs.dataset.singleRow = "true";
  const docsTabBtn = makeLibBtn("mode-tab-btn active", "DOCUMENTS", undefined, "btn-lib-tab-docs");
  const tasksTabBtn = makeLibBtn("mode-tab-btn", "TASKS", undefined, "btn-lib-tab-tasks");
  const toolboxTabBtn = makeLibBtn("mode-tab-btn", "TOOL BOX", undefined, "btn-lib-tab-toolbox");
  modeTabs.append(docsTabBtn, tasksTabBtn, toolboxTabBtn);

  const backupStrip = createRiskBasedBackupStrip("library");
  const tabContentHost = makeLibEl("div", "lib-tab-content-host");
  const subViewHost = makeLibEl("div", "lib-subview-host hidden", undefined, "lib-subview-host");

  container.append(
    backupStrip.stripEl,
    header,
    quickLaunchersRow,
    modeTabs,
    tabContentHost,
    subViewHost
  );

  let phoneLinksCtrl: LibraryPhoneLinksController | null = null;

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

  const openQuickSubView = (mode: LibraryQuickSubView): void => {
    if (!phoneLinksCtrl) {
      phoneLinksCtrl = createLibraryPhoneLinksController({
        hostEl: subViewHost,
        onExitToMainLibrary: () => {
          syncTopLibraryChrome(false);
        }
      });
    }
    syncTopLibraryChrome(true);
    phoneLinksCtrl.open(mode);
  };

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

    if (docViewMode === "etops" && !hasAnyEtopsScopedDocuments()) {
      docViewMode = "folders";
      writePersistedDocViewMode("folders");
    }

    if (activeTab === "docs") {
      // A. Borderless Fleet Filter Strip (outside sticky wrapper; single flat row on Wide > 700px)
      const filterCard = makeLibEl("div", "lib-docs-filter-card");

      const ensureValidFilterPill = (): void => {
        if (docFilterPill === "ALL" || docFilterPill === "GENERAL") return;
        const groups = groupActiveFleetsByManufacturer(
          getLibraryFilterableFleets()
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
        renderLibraryFleetFilterTabs({
          container: filterCard,
          activePill: docFilterPill,
          expandedOems: expandedDocFilterOems,
          topPills: ["ALL", "GENERAL"],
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
      const stickyCard = makeLibEl("div", "lib-docs-sticky-bar");
      const topRow = makeLibEl("div", "docs-search-row");
      const searchInput = makeLibEl("input", undefined, undefined, "inp-lib-doc-search");
      searchInput.type = "text";
      searchInput.placeholder = "SEARCH DOCUMENTS...";
      searchInput.value = docSearch;
      topRow.appendChild(wrapInputWithClearButton(searchInput, "CLEAR DOCUMENT SEARCH").wrapEl);

      const actionRow = makeLibEl("div", "lib-docs-action-row");
      actionRow.dataset.singleRow = "true";

      const addDocBtn = makeLibBtn(
        "btn-primary btn-icon-sq lib-docs-add-btn",
        "",
        () => openDocEditor(docViewMode === "folders" ? currentFolderId : null),
        "btn-lib-add-doc"
      );
      setButtonIcon(addDocBtn, "plus", "ADD DOCUMENT");

      const docViewCtrl = createDocViewModeToggleButton(
        () => docViewMode,
        (nextMode) => {
          docViewMode = nextMode;
          writePersistedDocViewMode(nextMode);
          renderLibrary();
        },
        { allowEtopsSort: () => hasAnyEtopsScopedDocuments() }
      );
      docViewCtrl.buttonEl.id = "btn-lib-doc-sort";

      const newFolderBtn = createLibraryNewFolderButton(() => currentFolderId);
      actionRow.append(addDocBtn, docViewCtrl.buttonEl);

      const folderBarHost = makeLibEl("div", "lib-folder-bar-host");
      stickyCard.append(topRow, actionRow, folderBarHost);

      const docsListHost = makeLibEl("div", "doc-items-stack");
      tabContentHost.append(filterCard, stickyCard, docsListHost);

      const syncFolderBar = (): void => {
        const isSearching = docSearch.trim().length > 0;
        const activeFolder = currentFolderId ? getDocFolderById(currentFolderId) : undefined;
        const inCompanyFolder =
          !isSearching &&
          docViewMode === "folders" &&
          hasCompanyPackOwnership(activeFolder);
        addDocBtn.classList.toggle("hidden", inCompanyFolder);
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
            docsListHost.appendChild(makeLibEl("div", "empty-note", "NO MATCHING LOCAL DOCUMENTS FOUND"));
            return;
          }
          for (const d of matches) docsListHost.appendChild(buildLibraryDocRow(d, { showFolderChip: true }));
          return;
        }

        if (docViewMode === "folders") {
          const childFolders = getChildDocFolders(currentFolderId);
          const folderDocs = getLibraryDocsFiltered(docFilterPill, "", currentFolderId);

          if (childFolders.length === 0 && folderDocs.length === 0) {
            const empty = makeLibEl("div", "empty-note");
            if (currentFolderId === null) {
              setTwoDisplayHeading(
                empty,
                "NO LOCAL DOCUMENTS IN THIS VIEW",
                "TAP +, + NEW FOLDER, OR IMPORT LIBRARY",
                " — "
              );
            } else if (hasCompanyPackOwnership(getDocFolderById(currentFolderId))) {
              setTwoDisplayHeading(
                empty,
                "THIS COMPANY FOLDER IS EMPTY",
                "MANAGED BY COMPANY PACK",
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
          const empty = makeLibEl("div", "empty-note");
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

        const groupedDocs =
          docViewMode === "etops"
            ? groupItemsByEtopsScope(filteredFlat, (d) =>
                d.isGeneral ? undefined : d.etopsScope
              )
            : groupItemsByAta(filteredFlat);

        appendGroupedLibraryFolders({
          hostEl: docsListHost,
          groups: groupedDocs,
          isEtopsMode: docViewMode === "etops",
          expandedKeys: expandedDocAtas,
          countClassName: "pill",
          buildRow: (d) =>
            buildLibraryDocRow(d, {
              showFolderChip: true,
              omitAta: docViewMode === "ata"
            }),
          onRepopulate: populateDocsList
        });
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
      renderLibraryToolboxPane({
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
      return;
    }

    if (taskFilterPill !== "ALL") {
      const validTaskFleets = new Set<string>(
        groupActiveFleetsByManufacturer(getLibraryFilterableFleets()).flatMap(
          (g) => g.fleets
        )
      );
      if (!validTaskFleets.has(taskFilterPill)) {
        taskFilterPill = "ALL";
      } else {
        expandedTaskFilterOems.add(
          getFleetManufacturerId(taskFilterPill) || "OTHER_COMMERCIAL"
        );
      }
    }

    renderLibraryTasksPane({
      hostEl: tabContentHost,
      getFilterPill: () => taskFilterPill,
      setFilterPill: (nextPill) => {
        taskFilterPill = nextPill;
        if (nextPill !== "ALL") {
          expandedTaskFilterOems.add(
            getFleetManufacturerId(nextPill) || "OTHER_COMMERCIAL"
          );
        }
      },
      expandedFilterOems: expandedTaskFilterOems,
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

  onCompanyPackPrefsChange(renderLibrary);
  onAppEvent("library_changed", renderLibrary);
  onAppEvent("profile_changed", renderLibrary);
  applyRequestedTabIfAny();
  renderLibrary();
}
