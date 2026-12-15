import {
  addShiftBoardPhoto,
  clearShiftBoardPhotos,
  deleteShiftBoardPhoto,
  getHomeWorkspace,
  readShiftBoardPhotoBlob,
  setShiftBoardActivePhoto,
  setShiftBoardActiveTab,
  setShiftBoardExpanded,
  stageShiftBoardPhotoDeleteWithUndo,
  updateShiftBoardPhotoBlob
} from "@entities/home-workspace/store";
import {
  getHomeStation3,
  getHomeStationIcao,
  isCrewUnlocked
} from "@entities/profile/store";
import { openPhotoViewerModal } from "@features/camera-media/photo-viewer";
import type { LiveBoardPanelHandle } from "@pages/home/live-board-widget";
import { onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { setButtonIcon, setDisclosureChevron } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export interface ShiftBoardWidgetHandle {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
  readonly destroy: () => void;
}

export function createShiftBoardWidget(): ShiftBoardWidgetHandle {
  let activePreviewUrl = "";
  let renderSeq = 0;
  let liveAircraftCount = 0;
  let liveBoardHandle: LiveBoardPanelHandle | null = null;
  let liveBoardPromise: Promise<LiveBoardPanelHandle | null> | null = null;

  const revokePreviewUrl = (): void => {
    if (activePreviewUrl) {
      try {
        URL.revokeObjectURL(activePreviewUrl);
      } catch {
        // Ignore already-revoked URL errors
      }
      activePreviewUrl = "";
    }
  };

  const mkEl = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls: string,
    id?: string
  ): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    node.className = cls;
    if (id) node.id = id;
    return node;
  };
  const mkBtn = (cls: string, id?: string): HTMLButtonElement => {
    const btn = mkEl("button", cls, id);
    btn.type = "button";
    return btn;
  };

  const cardEl = mkEl(
    "div",
    "shift-board-workspace dl-full-bleed is-slim",
    "shift-board-card"
  );

  // Full-bleed edge-to-edge 50/50 G-1 vertical-divider collapsible tabs: LIVE BOARD | BOARD PHOTO
  const tabsBar = mkEl("div", "shift-board-tabs");
  tabsBar.dataset.singleRow = "true";
  tabsBar.setAttribute("role", "tablist");

  const mkTab = (id: string, text: string) => {
    const btn = mkBtn("shift-board-tab-btn", id);
    btn.setAttribute("role", "tab");
    const label = mkEl("span", "shift-board-tab-label slashed-nums");
    label.textContent = text;
    const chev = mkEl("span", "shift-board-tab-chevron");
    setDisclosureChevron(chev, false);
    btn.append(label, chev);
    return { btn, label, chev };
  };

  const liveTab = mkTab("tab-shift-board-live", "LIVE BOARD");
  const photoTab = mkTab("tab-shift-board-photo", "BOARD PHOTO");
  tabsBar.append(liveTab.btn, photoTab.btn);

  const bodyEl = mkEl("div", "shift-board-body hidden", "shift-board-body");
  const livePane = mkEl("div", "shift-board-pane", "shift-board-pane-live");
  const photoPane = mkEl(
    "div",
    "shift-board-pane shift-board-pane-photo dl-home-spine hidden",
    "shift-board-pane-photo"
  );

  const pagesBar = mkEl("div", "shift-board-pages-bar");
  pagesBar.dataset.singleRow = "true";

  const photoEmptyNote = mkEl("div", "empty-note shift-board-photo-empty");
  setTwoDisplayHeading(
    photoEmptyNote,
    "NO BOARD PHOTOS SAVED",
    "TAP CAMERA TO SNAP WHITEBOARD",
    " — "
  );

  const pagesGroup = mkEl("div", "shift-board-pages-group hidden");
  const metaRight = mkEl("div", "shift-board-meta-right");

  const localBadge = mkEl(
    "span",
    "doc-cached-ok shift-board-local-badge hidden"
  );
  localBadge.textContent = "STORED ON THIS DEVICE";

  const deleteSingleBtn = mkBtn(
    "loto-del-x shift-board-del-x hidden",
    "btn-shift-board-del-photo"
  );
  deleteSingleBtn.title = "DELETE ACTIVE SHIFT BOARD PHOTO";
  deleteSingleBtn.setAttribute("aria-label", "DELETE SHIFT BOARD PHOTO");
  deleteSingleBtn.textContent = "✕";

  const camBtn = mkBtn("btn-notepad-cam", "btn-shift-board-cam");
  setButtonIcon(camBtn, "camera", "CAPTURE SHIFT BOARD PHOTO");

  metaRight.append(localBadge, deleteSingleBtn, camBtn);
  pagesBar.append(photoEmptyNote, pagesGroup, metaRight);

  const previewBtn = mkBtn(
    "shift-board-preview-btn hidden",
    "btn-shift-board-preview"
  );
  previewBtn.setAttribute("aria-label", "OPEN SHIFT BOARD PHOTO FULL SCREEN");

  const previewImg = mkEl("img", "shift-board-preview-img");
  previewImg.alt = "SHIFT BOARD PHOTO";
  previewImg.draggable = false;
  previewBtn.appendChild(previewImg);

  const utilityRow = mkEl("div", "shift-board-utility-row hidden");
  const clearBtn = mkBtn(
    "btn-secondary btn-xs hidden",
    "btn-shift-board-clear"
  );
  clearBtn.textContent = "CLEAR";
  utilityRow.appendChild(clearBtn);

  photoPane.append(pagesBar, previewBtn, utilityRow);
  bodyEl.append(livePane, photoPane);
  cardEl.append(tabsBar, bodyEl);

  const syncTabLabelsAndState = (): void => {
    const ws = getHomeWorkspace();
    const photoCount = ws.boardPhotos.length;
    const isExpanded = ws.boardExpanded;
    const activeTab = ws.boardActiveTab === "photo" ? "photo" : "live";

    cardEl.classList.toggle("is-slim", !isExpanded);
    bodyEl.classList.toggle("hidden", !isExpanded);

    const liveActive = isExpanded && activeTab === "live";
    const photoActive = isExpanded && activeTab === "photo";
    const liveWithCount =
      liveAircraftCount > 0
        ? `LIVE BOARD (${liveAircraftCount})`
        : "LIVE BOARD";
    const photoWithCount =
      photoCount > 0 ? `BOARD PHOTO (${photoCount})` : "BOARD PHOTO";

    const applyTab = (
      t: typeof liveTab,
      text: string,
      active: boolean,
      showChev: boolean
    ): void => {
      t.btn.classList.toggle("active", active);
      t.btn.setAttribute("aria-selected", String(active));
      t.btn.setAttribute("aria-expanded", String(active));
      t.label.textContent = text;
      t.chev.classList.toggle("hidden", !showChev);
      if (showChev) setDisclosureChevron(t.chev, isExpanded);
      else t.chev.textContent = "";
    };

    applyTab(
      liveTab,
      liveActive ? "LIVE BOARD" : liveWithCount,
      liveActive,
      !isExpanded || liveActive
    );
    applyTab(photoTab, photoWithCount, photoActive, !isExpanded || photoActive);
  };

  const ensureLiveBoardMounted = (): Promise<LiveBoardPanelHandle | null> => {
    if (liveBoardHandle) return Promise.resolve(liveBoardHandle);
    if (!liveBoardPromise) {
      liveBoardPromise = loadLazyChunk("LIVE_BOARD_CHUNK_ERR", () =>
        import("@pages/home/live-board-widget")
      )
        .then(({ createLiveBoardPanel }) => {
          liveBoardHandle = createLiveBoardPanel({
            onEntryCountChange: (nextCount) => {
              liveAircraftCount = nextCount;
              syncTabLabelsAndState();
            }
          });
          livePane.innerHTML = "";
          livePane.appendChild(liveBoardHandle.rootEl);
          const ws = getHomeWorkspace();
          const shouldBeActive =
            ws.boardExpanded && ws.boardActiveTab === "live";
          liveBoardHandle.setActive(shouldBeActive);
          if (!shouldBeActive && isCrewUnlocked()) {
            liveBoardHandle.refresh(false);
          }
          return liveBoardHandle;
        })
        .catch(() => {
          liveBoardPromise = null;
          return null;
        });
    }
    return liveBoardPromise;
  };

  const launchShiftBoardCamera = (): void => {
    void loadLazyChunk("CAMERA_MODAL_BOARD", () =>
      import("@features/camera-media/camera-modal")
    )
      .then(({ openFullscreenCameraModal }) => {
        openFullscreenCameraModal({
          onCapture: async (captured) => {
            await addShiftBoardPhoto(
              captured.blob,
              captured.width,
              captured.height,
              captured.mimeType
            );
            showToast("SHIFT BOARD PHOTO SAVED ON THIS DEVICE", "success");
          }
        });
      })
      .catch(() => {
        showToast("CAMERA MODULE UNAVAILABLE", "error");
      });
  };

  const bindTabClick = (
    btn: HTMLButtonElement,
    tab: "live" | "photo"
  ): void => {
    btn.addEventListener("click", () => {
      const ws = getHomeWorkspace();
      const cur = ws.boardActiveTab === "photo" ? "photo" : "live";
      if (ws.boardExpanded && cur === tab) {
        void setShiftBoardExpanded(false);
      } else {
        void setShiftBoardActiveTab(tab, true);
      }
    });
  };
  bindTabClick(liveTab.btn, "live");
  bindTabClick(photoTab.btn, "photo");

  camBtn.addEventListener("click", launchShiftBoardCamera);

  clearBtn.addEventListener("click", () => {
    const ws = getHomeWorkspace();
    if (ws.boardPhotos.length === 0) return;
    void (async () => {
      const ok = await openConfirmModal({
        message: "CLEAR ALL SHIFT BOARD PHOTOS?",
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;
      await clearShiftBoardPhotos();
      showToast("SHIFT BOARD CLEARED", "info");
    })();
  });

  deleteSingleBtn.addEventListener("click", () => {
    const ws = getHomeWorkspace();
    const active =
      ws.boardPhotos.find((p) => p.id === ws.boardActivePhotoId) ??
      ws.boardPhotos[0];
    if (!active) return;
    void stageShiftBoardPhotoDeleteWithUndo(active.id);
  });

  previewBtn.addEventListener("click", () => {
    const ws = getHomeWorkspace();
    const idx = Math.max(
      0,
      ws.boardPhotos.findIndex((p) => p.id === ws.boardActivePhotoId)
    );
    const active = ws.boardPhotos[idx];
    if (!active) return;
    const pageNum = idx + 1;
    openPhotoViewerModal({
      title: `SHIFT BOARD • BOARD ${pageNum}`,
      fileBaseName: `shift-board-${pageNum}`,
      confirmDeleteMessage: "DELETE SHIFT BOARD PHOTO?",
      loadBlob: () => readShiftBoardPhotoBlob(active.id),
      onUpdateBlob: async (updated) => {
        await updateShiftBoardPhotoBlob(
          active.id,
          updated.blob,
          updated.width,
          updated.height,
          updated.mimeType
        );
      },
      stampContext: {
        stationRaw: getHomeStationIcao() || getHomeStation3(),
        capturedAtMs: active.capturedAt,
        createdAtMs: active.createdAt
      },
      onStageUndoDelete: async () => {
        await stageShiftBoardPhotoDeleteWithUndo(active.id);
      },
      onDelete: async () => {
        await deleteShiftBoardPhoto(active.id);
      }
    });
  });

  const unsubGroup = onAppEvent("crew_group_switched", () => {
    liveAircraftCount = 0;
    syncTabLabelsAndState();
  });

  const refresh = (): void => {
    renderSeq += 1;
    const seq = renderSeq;
    revokePreviewUrl();

    const ws = getHomeWorkspace();
    const count = ws.boardPhotos.length;
    const isEmptyPhotos = count === 0;
    const isExpanded = ws.boardExpanded;
    const activeTab = ws.boardActiveTab === "photo" ? "photo" : "live";

    if (!isCrewUnlocked()) {
      liveAircraftCount = 0;
    }
    syncTabLabelsAndState();

    const showClear = isExpanded && activeTab === "photo" && !isEmptyPhotos;
    utilityRow.classList.toggle("hidden", !showClear);
    clearBtn.classList.toggle("hidden", !showClear);

    livePane.classList.toggle("hidden", activeTab !== "live");
    photoPane.classList.toggle("hidden", activeTab !== "photo");

    const liveVisible = isExpanded && activeTab === "live";
    if (liveVisible || isCrewUnlocked()) {
      void ensureLiveBoardMounted().then((handle) => {
        const latest = getHomeWorkspace();
        handle?.setActive(
          latest.boardExpanded && latest.boardActiveTab === "live"
        );
      });
    } else if (liveBoardHandle) {
      liveBoardHandle.setActive(false);
    }

    if (!isExpanded || activeTab !== "photo") {
      pagesGroup.innerHTML = "";
      previewImg.removeAttribute("src");
      return;
    }

    photoEmptyNote.classList.toggle("hidden", !isEmptyPhotos);
    pagesGroup.classList.toggle("hidden", isEmptyPhotos);
    localBadge.classList.toggle("hidden", isEmptyPhotos);
    deleteSingleBtn.classList.toggle("hidden", isEmptyPhotos);
    previewBtn.classList.toggle("hidden", isEmptyPhotos);

    if (isEmptyPhotos) {
      pagesGroup.innerHTML = "";
      previewImg.removeAttribute("src");
      return;
    }

    const activeIdx = Math.max(
      0,
      ws.boardPhotos.findIndex((p) => p.id === ws.boardActivePhotoId)
    );
    const activePhoto = ws.boardPhotos[activeIdx]!;

    pagesGroup.innerHTML = "";
    ws.boardPhotos.forEach((photo, idx) => {
      const pageBtn = document.createElement("button");
      pageBtn.type = "button";
      pageBtn.className =
        idx === activeIdx
          ? "shift-board-page-pill active"
          : "shift-board-page-pill";
      pageBtn.textContent = `BOARD ${idx + 1}`;
      pageBtn.addEventListener("click", () => {
        void setShiftBoardActivePhoto(photo.id);
      });
      pagesGroup.appendChild(pageBtn);
    });

    previewImg.alt = `SHIFT BOARD ${activeIdx + 1}`;
    void readShiftBoardPhotoBlob(activePhoto.id).then((blob) => {
      if (seq !== renderSeq || !blob || !previewImg.isConnected) return;
      activePreviewUrl = URL.createObjectURL(blob);
      previewImg.src = activePreviewUrl;
    });
  };

  const destroy = (): void => {
    renderSeq += 1;
    unsubGroup();
    revokePreviewUrl();
    liveBoardHandle?.destroy();
    liveBoardHandle = null;
  };

  return { cardEl, refresh, destroy };
}
