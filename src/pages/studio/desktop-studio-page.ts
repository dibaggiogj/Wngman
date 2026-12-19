import "@shared/styles/studio.css";

import {
  bindStudioErrorForwarder,
  clearStudioDiagnosticErrors,
  recordStudioDiagnosticError
} from "@pages/studio/studio-diagnostics";
import { prewarmStudioCardTokenizer } from "@pages/studio/studio-docs-folders";
import {
  loadStudioPackFromDirectoryHandle,
  loadStudioPackFromWebkitDirectoryFiles,
  loadStudioPackFromZipBytes,
  syncStudioPackToDirectoryHandle
} from "@pages/studio/studio-fs";
import { destroyStudioPdfEngine, prewarmStudioPdfEngine } from "@pages/studio/studio-preview-modal";
import { renderStudioPublishRoleView } from "@pages/studio/studio-publish-tab";
import {
  clearActiveStudioPackSource,
  createBlankStudioPack,
  dismissStudioCompactNotice,
  enterStudioVolatileTheme,
  formatStudioSourceModeLabel,
  getStudioState,
  onStudioStateChange,
  openStudioPackInMemory,
  reassertStudioVolatileDomTheme,
  registerStudioDiskSyncHandler,
  resetStudioVolatileState,
  setStudioActiveTab,
  type FileSystemDirectoryHandleLike,
  type StudioTabId,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioCopyDiagnosticsButtonEl,
  buildStudioGuideButtonEl,
  buildStudioRolesBarEl,
  buildThemeSwitchEl,
  prewarmStudioReviewWorkbench,
  renderActiveStudioTabPane,
  renderLazyStudioReviewWorkbench,
  STUDIO_TABS,
  studioBtn,
  studioEl,
  teardownLazyStudioReviewWorkbench
} from "@pages/studio/studio-tabs-view";
import { readBlobBytesCompat } from "@shared/lib/format";
import { pickLocalFile } from "@shared/ui/file-share";
import { createUiIcon } from "@shared/ui/icons";
import { openConfirmModal, openCustomModal, showToast } from "@shared/ui/toast-modal";
import { isCompactDisplayViewport } from "@shared/ui/two-display-text";

export interface MountStudioPageOptions {
  readonly hostEl: HTMLElement;
  readonly onExitToMechanicApp: () => void;
}

export interface StudioPageController {
  readonly unmount: () => void;
}

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options?: {
    readonly mode?: "read" | "readwrite";
  }) => Promise<FileSystemDirectoryHandleLike>;
}

function triggerWebkitDirectoryPicker(onLoaded: (pack: StudioWorkspacePack) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.setAttribute("webkitdirectory", "");
  input.setAttribute("directory", "");
  input.className = "hidden";
  document.body.appendChild(input);

  const cleanup = (): void => {
    input.remove();
  };
  input.addEventListener("cancel", cleanup, { once: true });
  input.addEventListener(
    "change",
    () => {
      const files = input.files;
      cleanup();
      if (!files || files.length === 0) return;
      void loadStudioPackFromWebkitDirectoryFiles(files)
        .then((pack) => {
          onLoaded(pack);
          showToast("OPENED COMPANY FOLDER (READ-ONLY)", "info");
        })
        .catch((err: unknown) => {
          recordStudioDiagnosticError("FOLDER_RO", err);
          showToast(err instanceof Error ? err.message : "UNABLE TO READ FOLDER", "error");
        });
    },
    { once: true }
  );
  input.click();
}

function openReadOnlyFolderFallbackModal(onLoaded: (pack: StudioWorkspacePack) => void): void {
  openCustomModal({
    id: "modal_studio_readonly_fallback",
    title: "READ-ONLY FOLDER ACCESS",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const msg = studioEl(
        "div",
        "studio-prose-sub",
        "Direct folder write access is restricted by browser policy. Select the company folder in Read-Only mode to inspect contents and compile a Master Pack .zip."
      );
      const actions = studioEl("div", "modal-actions");
      const cancelBtn = studioBtn("CANCEL", "btn-secondary", handle.close);
      const selectBtn = studioBtn(
        "SELECT FOLDER (READ-ONLY)",
        "btn-primary",
        () => {
          handle.close();
          triggerWebkitDirectoryPicker(onLoaded);
        },
        "btn-studio-fallback-readonly-pick"
      );
      actions.append(cancelBtn, selectBtn);
      bodyEl.append(msg, actions);
    }
  });
}

export function mountStudioPage(options: MountStudioPageOptions): StudioPageController {
  const { hostEl, onExitToMechanicApp } = options;
  document.body.classList.add("studio-mode-active");
  enterStudioVolatileTheme();
  const unbindStudioErrorForwarder = bindStudioErrorForwarder();
  registerStudioDiskSyncHandler(syncStudioPackToDirectoryHandle, (errMsg) => {
    recordStudioDiagnosticError("DISK_SYNC", errMsg);
    showToast(errMsg, "error");
  });

  const onBeforeUnload = (ev: BeforeUnloadEvent): void => {
    if (getStudioState().isDirty) {
      ev.preventDefault();
      ev.returnValue = "";
    }
  };
  const onThemeFocusSync = (): void => {
    if (document.visibilityState !== "hidden") {
      reassertStudioVolatileDomTheme();
    }
  };
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("focus", onThemeFocusSync);
  document.addEventListener("visibilitychange", onThemeFocusSync);

  let unmounted = false;
  let lastCompactFlag = isCompactDisplayViewport();

  const resolveLoadedPackTab = (pack: StudioWorkspacePack): StudioTabId =>
    pack.companyProfile.companyFleets.length > 0 || pack.documents.length > 0
      ? "documents"
      : "company_profile";

  const openLoadedPack = (pack: StudioWorkspacePack): void => {
    openStudioPackInMemory(pack, resolveLoadedPackTab(pack));
  };

  const handleOpenCompanyFolder = (): void => {
    const win = window as WindowWithDirectoryPicker;
    if (typeof win.showDirectoryPicker !== "function") {
      triggerWebkitDirectoryPicker(openLoadedPack);
      return;
    }
    void (async () => {
      try {
        const dirHandle = await win.showDirectoryPicker!({ mode: "readwrite" });
        const pack = await loadStudioPackFromDirectoryHandle(dirHandle, "folder_rw");
        openLoadedPack(pack);
        showToast("COMPANY FOLDER OPENED (READ-WRITE)", "success");
      } catch (err: unknown) {
        const errName = (err as { readonly name?: string })?.name ?? "";
        if (errName === "AbortError") return;
        openReadOnlyFolderFallbackModal(openLoadedPack);
      }
    })();
  };

  const handleOpenZipPack = (): void => {
    void (async () => {
      const file = await pickLocalFile(".zip,application/zip");
      if (!file) return;
      try {
        const bytes = await readBlobBytesCompat(file);
        const pack = await loadStudioPackFromZipBytes(bytes, file.name);
        openLoadedPack(pack);
        showToast(`LOADED ${pack.packName}`, "success");
      } catch (err: unknown) {
        recordStudioDiagnosticError("ZIP_OPEN", err);
        showToast(err instanceof Error ? err.message : "INVALID MASTER PACK .ZIP", "error");
      }
    })();
  };

  const handleRequestSwitchSource = (): void => {
    teardownLazyStudioReviewWorkbench();
    if (!getStudioState().isDirty) {
      clearActiveStudioPackSource();
      return;
    }
    void openConfirmModal({
      title: "UNSAVED PACK EDITS",
      message: "DISCARD UNSAVED IN-MEMORY EDITS AND SWITCH SOURCE?",
      cancelLabel: "CANCEL",
      confirmLabel: "SWITCH SOURCE",
      tone: "danger",
      closeOnBackdrop: false
    }).then((confirmed) => {
      if (confirmed) clearActiveStudioPackSource();
    });
  };

  const render = (): void => {
    if (unmounted) return;
    const state = getStudioState();
    const showCompactNotice = isCompactDisplayViewport() && !state.compactNoticeDismissed;

    hostEl.textContent = "";
    const shell = studioEl("div", "studio-shell");

    if (showCompactNotice) {
      const topBar = studioEl("header", "studio-topbar");
      const brandCluster = studioEl("div", "studio-brand-cluster");
      brandCluster.appendChild(studioEl("h1", "studio-brand-title", "DOWNLOCK STUDIO"));
      const topActions = studioEl("div", "studio-topbar-actions");
      topActions.append(buildThemeSwitchEl(state.theme), buildStudioGuideButtonEl());
      topBar.append(brandCluster, topActions);

      const notice = studioEl(
        "section",
        "studio-compact-notice",
        undefined,
        "studio-compact-notice"
      );
      const actions = studioEl("div", "studio-notice-actions");
      actions.append(
        studioBtn("BACK TO APP", "btn-secondary", onExitToMechanicApp, "btn-studio-back-to-app"),
        studioBtn(
          "CONTINUE ANYWAY",
          "btn-primary",
          dismissStudioCompactNotice,
          "btn-studio-continue-anyway"
        )
      );
      notice.append(
        studioEl("h2", "studio-compact-title", "DESKTOP SCREEN RECOMMENDED"),
        studioEl(
          "p",
          "studio-prose-sub",
          "DownLock Studio is designed for desktop browsers when organizing company folders and compiling Master Pack archives."
        ),
        actions
      );
      shell.append(topBar, notice);
      hostEl.appendChild(shell);
      return;
    }

    const hasLoadedSource = Boolean(
      state.pack || state.audit.baseSlot || state.audit.proposedSlot || state.publishRecord
    );

    if (state.pack) {
      const pack = state.pack;
      const wsHeader = studioEl("header", "studio-ws-header", undefined, "studio-workspace-header");
      const idCol = studioEl("div", "studio-ws-identity");
      const baseModeLabel = formatStudioSourceModeLabel(pack.sourceMode);
      idCol.append(
        studioEl("div", "studio-ws-brand-eyebrow", "DOWNLOCK STUDIO"),
        studioEl(
          "h1",
          "studio-pack-name-readout",
          pack.packName || "UNTITLED PACK",
          "studio-pack-name-readout"
        ),
        studioEl(
          "div",
          state.isDirty
            ? "studio-mode-readout is-dirty slashed-nums"
            : "studio-mode-readout slashed-nums",
          state.isDirty ? `${baseModeLabel} • UNSAVED EDITS` : baseModeLabel,
          "studio-source-mode"
        )
      );

      const actionsCol = studioEl("div", "studio-ws-actions");
      actionsCol.append(
        studioBtn(
          "SWITCH SOURCE",
          "btn-secondary",
          handleRequestSwitchSource,
          "btn-studio-switch-source"
        ),
        buildStudioCopyDiagnosticsButtonEl(),
        buildThemeSwitchEl(state.theme),
        buildStudioGuideButtonEl()
      );
      wsHeader.append(idCol, actionsCol);
      shell.appendChild(wsHeader);
    } else {
      const topBar = studioEl("header", "studio-topbar");
      const brandCluster = studioEl("div", "studio-brand-cluster");
      const titleCol = studioEl("div", "studio-brand-title-col");
      titleCol.append(
        studioEl("h1", "studio-brand-title", "DOWNLOCK STUDIO"),
        studioEl("span", "studio-mode-readout", "VOLATILE IN-MEMORY WORKSPACE")
      );
      brandCluster.appendChild(titleCol);
      const topActions = studioEl("div", "studio-topbar-actions");
      if (hasLoadedSource) {
        topActions.appendChild(
          studioBtn(
            "SWITCH SOURCE",
            "btn-secondary",
            handleRequestSwitchSource,
            "btn-studio-switch-source"
          )
        );
      }
      topActions.append(
        buildStudioCopyDiagnosticsButtonEl(),
        buildThemeSwitchEl(state.theme),
        buildStudioGuideButtonEl()
      );
      topBar.append(brandCluster, topActions);
      shell.appendChild(topBar);
    }

    shell.appendChild(buildStudioRolesBarEl(state.activeRole));

    if (state.activeRole === "audit") {
      const paneHost = studioEl(
        "section",
        "studio-pane is-split-workbench",
        undefined,
        "studio-tab-panel"
      );
      renderLazyStudioReviewWorkbench({ paneHost, auditMode: true, pack: state.pack });
      shell.appendChild(paneHost);
      hostEl.appendChild(shell);
      return;
    }

    if (state.activeRole === "publish") {
      teardownLazyStudioReviewWorkbench();
      const paneHost = studioEl("section", "studio-pane", undefined, "studio-tab-panel");
      renderStudioPublishRoleView(paneHost);
      shell.appendChild(paneHost);
      hostEl.appendChild(shell);
      return;
    }

    teardownLazyStudioReviewWorkbench();
    if (!state.pack) {
      const panel = studioEl("section", "studio-landing-panel", undefined, "studio-landing-screen");
      const intro = studioEl(
        "p",
        "studio-prose-sub",
        "Open a shared company folder, load an existing Master Pack .zip, or start a new pack. Files remain strictly in volatile memory with zero on-device storage writes."
      );
      const actionsWrap = studioEl("div", "studio-landing-actions");
      const openFolderBtn = studioBtn(
        "",
        "btn-primary btn-with-icon",
        handleOpenCompanyFolder,
        "btn-studio-open-folder"
      );
      openFolderBtn.append(createUiIcon("folder"), document.createTextNode("OPEN COMPANY FOLDER"));

      const secondaryRow = studioEl("div", "studio-landing-secondary-row");
      const openZipBtn = studioBtn(
        "",
        "btn-secondary btn-with-icon",
        handleOpenZipPack,
        "btn-studio-open-zip"
      );
      openZipBtn.append(createUiIcon("archive"), document.createTextNode("OPEN PACK (.ZIP)"));

      const startNewBtn = studioBtn(
        "",
        "btn-secondary btn-with-icon",
        () => openStudioPackInMemory(createBlankStudioPack(""), "company_profile"),
        "btn-studio-start-new"
      );
      startNewBtn.append(createUiIcon("plus"), document.createTextNode("START NEW PACK"));

      secondaryRow.append(openZipBtn, startNewBtn);
      actionsWrap.append(openFolderBtn, secondaryRow);
      panel.append(intro, actionsWrap);
      shell.appendChild(panel);
      hostEl.appendChild(shell);
      return;
    }

    const pack = state.pack;
    const tabsBar = studioEl("nav", "studio-tabs-bar", undefined, "studio-tabs-bar");
    tabsBar.setAttribute("aria-label", "STUDIO CREATE SUB-TABS");

    for (const tab of STUDIO_TABS) {
      const isSelected = state.activeTab === tab.id;
      const btn = studioBtn(
        tab.label,
        isSelected ? "studio-tab-btn active slashed-nums" : "studio-tab-btn slashed-nums",
        () => setStudioActiveTab(tab.id),
        tab.btnId
      );
      btn.setAttribute("aria-selected", String(isSelected));
      tabsBar.appendChild(btn);
    }

    const isSplitCreateTab =
      state.activeTab === "documents" ||
      state.activeTab === "tasks" ||
      state.activeTab === "weather_alerts";
    const paneHost = studioEl(
      "section",
      isSplitCreateTab ? "studio-pane is-split-workbench" : "studio-pane",
      undefined,
      "studio-tab-panel"
    );
    renderActiveStudioTabPane(paneHost, pack, state.activeTab);

    shell.append(tabsBar, paneHost);
    hostEl.appendChild(shell);
  };

  let bootReady = typeof Worker === "undefined";
  const renderIfReady = (): void => {
    if (bootReady && !unmounted) render();
  };
  const unsubState = onStudioStateChange(renderIfReady);
  const onResize = (): void => {
    const nowCompact = isCompactDisplayViewport();
    if (nowCompact !== lastCompactFlag) {
      lastCompactFlag = nowCompact;
      renderIfReady();
    }
  };
  window.addEventListener("resize", onResize);

  const prewarm = Promise.allSettled([
    prewarmStudioCardTokenizer(),
    prewarmStudioPdfEngine(),
    prewarmStudioReviewWorkbench()
  ]);
  if (bootReady) {
    render();
  } else {
    void Promise.race([
      prewarm,
      new Promise<void>((r) => {
        setTimeout(r, 2000);
      })
    ]).finally(() => {
      bootReady = true;
      renderIfReady();
    });
  }

  return {
    unmount: (): void => {
      if (unmounted) return;
      unmounted = true;
      unsubState();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("focus", onThemeFocusSync);
      document.removeEventListener("visibilitychange", onThemeFocusSync);
      document.body.classList.remove("studio-mode-active");
      teardownLazyStudioReviewWorkbench();
      destroyStudioPdfEngine();
      unbindStudioErrorForwarder();
      clearStudioDiagnosticErrors();
      resetStudioVolatileState();
      hostEl.textContent = "";
    }
  };
}
