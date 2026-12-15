import "@shared/styles/studio.css";

import { readBlobBytesCompat } from "@shared/lib/format";
import { snapshotFromStudioPack } from "@pages/studio/studio-changelog";
import { computeStudioReviewDiff } from "@pages/studio/studio-diff-engine";
import { prewarmStudioCardTokenizer } from "@pages/studio/studio-docs-folders";
import {
  destroyStudioPdfEngine,
  prewarmStudioPdfEngine
} from "@pages/studio/studio-preview-modal";
import {
  loadStudioPackFromDirectoryHandle,
  loadStudioPackFromWebkitDirectoryFiles,
  loadStudioPackFromZipBytes,
  syncStudioPackToDirectoryHandle
} from "@pages/studio/studio-fs";
import {
  clearActiveStudioPackSource,
  createBlankStudioPack,
  dismissStudioCompactNotice,
  enterStudioStandaloneAuditMode,
  enterStudioVolatileTheme,
  formatStudioSourceModeLabel,
  getStudioCompareOverride,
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
  buildThemeSwitchEl,
  prewarmStudioReviewWorkbench,
  renderActiveStudioTabPane,
  renderLazyStudioReviewWorkbench,
  STUDIO_TABS,
  studioBtn,
  studioEl,
  teardownLazyStudioReviewWorkbench
} from "@pages/studio/studio-tabs-view";
import { pickLocalFile } from "@shared/ui/file-share";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import {
  isCompactDisplayViewport,
  setNonDanglingText
} from "@shared/ui/two-display-text";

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

function triggerWebkitDirectoryPicker(
  onLoaded: (pack: StudioWorkspacePack) => void
): void {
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
          showToast(
            err instanceof Error ? err.message : "UNABLE TO READ FOLDER",
            "error"
          );
        });
    },
    { once: true }
  );
  input.click();
}

function openReadOnlyFolderFallbackModal(
  onLoaded: (pack: StudioWorkspacePack) => void
): void {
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

const STUDIO_GUIDE_PREVIEW_STEPS: readonly string[] = [
  "Open a shared company folder, load an existing Master Pack .zip, or audit two .zip archives in volatile memory with zero on-device storage writes or background network calls.",
  "Author Company Profile fleets, Tail Roster & ETOPS rules, 2-level Documents, Pain-Point LOTO Tasks, LOTO Config, station Phone & Links, and side-by-side Review diffs across the 8-tab workbench.",
  "Use Publish to compile a credential-free Master Pack (.zip) and print a 1- or 2-step Breakroom Onboarding Flyer."
];

function openStudioGuidePreviewModal(): void {
  openCustomModal({
    id: "modal_studio_guide_preview",
    title: "DOWNLOCK STUDIO GUIDE",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const notice = document.createElement("p");
      notice.className = "studio-prose-sub";
      setNonDanglingText(
        notice,
        "The full interactive DownLock Studio Guide with chapter navigation and interactive workbench schematics is coming soon."
      );

      const list = document.createElement("div");
      list.className = "guide-steps-list";
      STUDIO_GUIDE_PREVIEW_STEPS.forEach((stepText, idx) => {
        const row = document.createElement("div");
        row.className = "guide-step";
        const num = document.createElement("span");
        num.className = "guide-step-num";
        num.textContent = String(idx + 1);
        const copy = document.createElement("span");
        setNonDanglingText(copy, stepText);
        row.append(num, copy);
        list.appendChild(row);
      });

      const actions = studioEl("div", "modal-actions");
      const closeBtn = studioBtn(
        "CLOSE",
        "btn-secondary",
        handle.close,
        "btn-studio-guide-close"
      );
      actions.appendChild(closeBtn);

      bodyEl.append(notice, list, actions);
    }
  });
}

function buildStudioGuideButtonEl(): HTMLButtonElement {
  const btn = studioBtn(
    "",
    "btn-help-q",
    openStudioGuidePreviewModal,
    "btn-studio-guide"
  );
  setButtonIcon(btn, "helpQuestion", "DOWNLOCK STUDIO GUIDE");
  return btn;
}

export function mountStudioPage(
  options: MountStudioPageOptions
): StudioPageController {
  const { hostEl, onExitToMechanicApp } = options;
  document.body.classList.add("studio-mode-active");
  enterStudioVolatileTheme();
  registerStudioDiskSyncHandler(syncStudioPackToDirectoryHandle, (errMsg) => {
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
        const pack = await loadStudioPackFromDirectoryHandle(
          dirHandle,
          "folder_rw"
        );
        openLoadedPack(pack);
        showToast("COMPANY FOLDER OPENED (READ-WRITE)", "success");
      } catch (err: unknown) {
        const errName = (err as { readonly name?: string })?.name ?? "";
        if (errName === "AbortError") {
          return;
        }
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
        showToast(
          err instanceof Error ? err.message : "INVALID MASTER PACK .ZIP",
          "error"
        );
      }
    })();
  };

  const handleRequestSwitchSource = (): void => {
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
      if (confirmed) {
        clearActiveStudioPackSource();
      }
    });
  };

  const render = (): void => {
    if (unmounted) return;
    const state = getStudioState();
    const showCompactNotice =
      isCompactDisplayViewport() && !state.compactNoticeDismissed;

    hostEl.textContent = "";
    const shell = document.createElement("div");
    shell.className = "studio-shell";

    if (showCompactNotice) {
      const topBar = studioEl("header", "studio-topbar");
      const brandCluster = studioEl("div", "studio-brand-cluster");
      brandCluster.appendChild(studioEl("h1", "studio-brand-title", "DOWNLOCK STUDIO"));
      const topActions = studioEl("div", "studio-topbar-actions");
      topActions.append(buildThemeSwitchEl(state.theme), buildStudioGuideButtonEl());
      topBar.append(brandCluster, topActions);

      const notice = studioEl("section", "studio-compact-notice");
      notice.id = "studio-compact-notice";
      const title = studioEl("h2", "studio-compact-title", "DESKTOP SCREEN RECOMMENDED");
      const copy = studioEl(
        "p",
        "studio-prose-sub",
        "DownLock Studio is designed for desktop browsers when organizing company folders and compiling Master Pack archives."
      );
      const actions = studioEl("div", "studio-notice-actions");
      const backBtn = studioBtn(
        "BACK TO APP",
        "btn-secondary",
        onExitToMechanicApp,
        "btn-studio-back-to-app"
      );
      const continueBtn = studioBtn(
        "CONTINUE ANYWAY",
        "btn-primary",
        dismissStudioCompactNotice,
        "btn-studio-continue-anyway"
      );

      actions.append(backBtn, continueBtn);
      notice.append(title, copy, actions);
      shell.append(topBar, notice);
      hostEl.appendChild(shell);
      return;
    }

    if (state.audit.active) {
      const wsHeader = studioEl("header", "studio-ws-header", undefined, "studio-workspace-header");
      const idCol = studioEl("div", "studio-ws-identity");
      idCol.append(
        studioEl("div", "studio-ws-brand-eyebrow", "DOWNLOCK STUDIO"),
        studioEl("h1", "studio-pack-name-readout", "COMPARE TWO PACKS (.ZIP)", "studio-pack-name-readout"),
        studioEl("div", "studio-mode-readout slashed-nums", "AUDIT MODE — READ ONLY", "studio-source-mode")
      );
      const actionsCol = studioEl("div", "studio-ws-actions");
      actionsCol.append(buildThemeSwitchEl(state.theme), buildStudioGuideButtonEl());
      wsHeader.append(idCol, actionsCol);

      const paneHost = studioEl("section", "studio-pane", undefined, "studio-tab-panel");
      renderLazyStudioReviewWorkbench({ paneHost, auditMode: true, pack: null });
      shell.append(wsHeader, paneHost);
      hostEl.appendChild(shell);
      return;
    }

    if (!state.pack) {
      const topBar = studioEl("header", "studio-topbar");
      const brandCluster = studioEl("div", "studio-brand-cluster");
      const titleCol = studioEl("div", "studio-brand-title-col");
      titleCol.append(
        studioEl("h1", "studio-brand-title", "DOWNLOCK STUDIO"),
        studioEl("span", "studio-mode-readout", "VOLATILE IN-MEMORY WORKSPACE")
      );
      brandCluster.appendChild(titleCol);
      const topActions = studioEl("div", "studio-topbar-actions");
      topActions.append(buildThemeSwitchEl(state.theme), buildStudioGuideButtonEl());
      topBar.append(brandCluster, topActions);

      const panel = studioEl("section", "studio-landing-panel");
      panel.id = "studio-landing-screen";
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
        () => {
          openStudioPackInMemory(createBlankStudioPack(""), "company_profile");
        },
        "btn-studio-start-new"
      );
      startNewBtn.append(createUiIcon("plus"), document.createTextNode("START NEW PACK"));

      const compareZipsBtn = studioBtn(
        "",
        "btn-secondary btn-with-icon",
        enterStudioStandaloneAuditMode,
        "btn-studio-landing-compare-zips"
      );
      compareZipsBtn.append(createUiIcon("unitSwap"), document.createTextNode("COMPARE TWO PACKS (.ZIP)"));

      secondaryRow.append(openZipBtn, startNewBtn, compareZipsBtn);
      actionsWrap.append(openFolderBtn, secondaryRow);
      panel.append(intro, actionsWrap);
      shell.append(topBar, panel);
      hostEl.appendChild(shell);
      return;
    }

    const pack = state.pack;
    const wsHeader = document.createElement("header");
    wsHeader.id = "studio-workspace-header";
    wsHeader.className = "studio-ws-header";

    const idCol = document.createElement("div");
    idCol.className = "studio-ws-identity";

    const brandEyebrow = document.createElement("div");
    brandEyebrow.className = "studio-ws-brand-eyebrow";
    brandEyebrow.textContent = "DOWNLOCK STUDIO";

    const nameReadout = document.createElement("h1");
    nameReadout.id = "studio-pack-name-readout";
    nameReadout.className = "studio-pack-name-readout";
    nameReadout.textContent = pack.packName || "UNTITLED PACK";

    const modeReadout = document.createElement("div");
    modeReadout.id = "studio-source-mode";
    const baseModeLabel = formatStudioSourceModeLabel(pack.sourceMode);
    modeReadout.className = state.isDirty
      ? "studio-mode-readout is-dirty slashed-nums"
      : "studio-mode-readout slashed-nums";
    modeReadout.textContent = state.isDirty
      ? `${baseModeLabel} • UNSAVED EDITS`
      : baseModeLabel;

    idCol.append(brandEyebrow, nameReadout, modeReadout);

    const actionsCol = document.createElement("div");
    actionsCol.className = "studio-ws-actions";

    const switchBtn = document.createElement("button");
    switchBtn.type = "button";
    switchBtn.id = "btn-studio-switch-source";
    switchBtn.className = "btn-secondary";
    switchBtn.textContent = "SWITCH SOURCE";
    switchBtn.addEventListener("click", handleRequestSwitchSource);

    actionsCol.append(
      switchBtn,
      buildThemeSwitchEl(state.theme),
      buildStudioGuideButtonEl()
    );
    wsHeader.append(idCol, actionsCol);

    const tabsBar = document.createElement("nav");
    tabsBar.id = "studio-tabs-bar";
    tabsBar.className = "studio-tabs-bar";
    tabsBar.setAttribute("aria-label", "STUDIO WORKSPACE TABS");

    const override = getStudioCompareOverride();
    const reviewDiffCount = computeStudioReviewDiff(
      snapshotFromStudioPack(pack),
      override ? override.snapshot : (pack.autoBaseline ?? null)
    ).items.length;

    for (const tab of STUDIO_TABS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = tab.btnId;
      btn.className =
        state.activeTab === tab.id
          ? "studio-tab-btn active slashed-nums"
          : "studio-tab-btn slashed-nums";
      btn.textContent =
        tab.id === "review" && reviewDiffCount > 0
          ? `REVIEW (${reviewDiffCount})`
          : tab.label;
      btn.setAttribute("aria-selected", String(state.activeTab === tab.id));
      btn.addEventListener("click", () => {
        setStudioActiveTab(tab.id);
      });
      tabsBar.appendChild(btn);
    }

    const paneHost = document.createElement("section");
    paneHost.id = "studio-tab-panel";
    paneHost.className = "studio-pane";
    renderActiveStudioTabPane(paneHost, pack, state.activeTab);

    shell.append(wsHeader, tabsBar, paneHost);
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
      resetStudioVolatileState();
      hostEl.textContent = "";
    }
  };
}
