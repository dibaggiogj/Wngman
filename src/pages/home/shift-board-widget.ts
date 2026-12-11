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
  getHomeStationIcao
} from "@entities/profile/store";
import { openPhotoViewerModal } from "@features/camera-media/photo-viewer";
import type { LiveBoardPanelHandle } from "@pages/home/live-board-widget";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { setDisclosureChevron } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export interface ShiftBoardWidgetHandle {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
  readonly destroy: () => void;
}

function createCameraSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"
  );
  const circle = document.createElementNS(ns, "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "13");
  circle.setAttribute("r", "3.5");
  svg.append(path, circle);
  return svg;
}

export function createShiftBoardWidget(): ShiftBoardWidgetHandle {
  let activePreviewUrl = "";
  let renderSeq = 0;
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

  const cardEl = document.createElement("div");
  cardEl.className = "card shift-board-card is-slim";
  cardEl.id = "shift-board-card";

  const headerBar = document.createElement("div");
  headerBar.className = "shift-board-header";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "shift-board-toggle-btn is-interactive";
  toggleBtn.id = "btn-shift-board-toggle";

  const titleSpan = document.createElement("span");
  titleSpan.className = "shift-board-title";
  titleSpan.textContent = "SHIFT BOARD";

  const chevronSpan = document.createElement("span");
  chevronSpan.className = "shift-board-chevron";
  setDisclosureChevron(chevronSpan, false);

  toggleBtn.append(titleSpan, chevronSpan);

  const actionsRight = document.createElement("div");
  actionsRight.className = "shift-board-actions";

  const camBtn = document.createElement("button");
  camBtn.type = "button";
  camBtn.className = "btn-notepad-cam";
  camBtn.id = "btn-shift-board-cam";
  camBtn.title = "CAPTURE SHIFT BOARD PHOTO";
  camBtn.setAttribute("aria-label", "CAPTURE SHIFT BOARD PHOTO");
  camBtn.appendChild(createCameraSvg());

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn-secondary btn-xs hidden";
  clearBtn.id = "btn-shift-board-clear";
  clearBtn.textContent = "CLEAR";

  actionsRight.append(camBtn, clearBtn);
  headerBar.append(toggleBtn, actionsRight);

  const bodyEl = document.createElement("div");
  bodyEl.className = "shift-board-body hidden";
  bodyEl.id = "shift-board-body";

  const tabsBar = document.createElement("div");
  tabsBar.className = "shift-board-tabs";
  tabsBar.dataset.singleRow = "true";

  const liveTabBtn = document.createElement("button");
  liveTabBtn.type = "button";
  liveTabBtn.className = "shift-board-tab-btn active";
  liveTabBtn.id = "tab-shift-board-live";
  setNonDanglingText(liveTabBtn, "LIVE BOARD");

  const photoTabBtn = document.createElement("button");
  photoTabBtn.type = "button";
  photoTabBtn.className = "shift-board-tab-btn";
  photoTabBtn.id = "tab-shift-board-photo";
  setNonDanglingText(photoTabBtn, "BOARD PHOTO");

  tabsBar.append(liveTabBtn, photoTabBtn);

  const livePane = document.createElement("div");
  livePane.className = "shift-board-pane";
  livePane.id = "shift-board-pane-live";

  const photoPane = document.createElement("div");
  photoPane.className = "shift-board-pane hidden";
  photoPane.id = "shift-board-pane-photo";

  const photoEmptyNote = document.createElement("div");
  photoEmptyNote.className = "empty-note shift-board-photo-empty";
  setTwoDisplayHeading(
    photoEmptyNote,
    "NO BOARD PHOTOS SAVED",
    "TAP CAMERA TO SNAP WHITEBOARD",
    " — "
  );

  const pagesBar = document.createElement("div");
  pagesBar.className = "shift-board-pages-bar";
  pagesBar.dataset.singleRow = "true";

  const pagesGroup = document.createElement("div");
  pagesGroup.className = "shift-board-pages-group";

  const metaRight = document.createElement("div");
  metaRight.className = "shift-board-meta-right";

  const localBadge = document.createElement("span");
  localBadge.className = "doc-cached-ok shift-board-local-badge";
  localBadge.textContent = "STORED ON THIS DEVICE";

  const deleteSingleBtn = document.createElement("button");
  deleteSingleBtn.type = "button";
  deleteSingleBtn.className = "loto-del-x shift-board-del-x";
  deleteSingleBtn.id = "btn-shift-board-del-photo";
  deleteSingleBtn.title = "DELETE ACTIVE SHIFT BOARD PHOTO";
  deleteSingleBtn.setAttribute("aria-label", "DELETE SHIFT BOARD PHOTO");
  deleteSingleBtn.textContent = "✕";

  metaRight.append(localBadge, deleteSingleBtn);
  pagesBar.append(pagesGroup, metaRight);

  const previewBtn = document.createElement("button");
  previewBtn.type = "button";
  previewBtn.className = "shift-board-preview-btn";
  previewBtn.id = "btn-shift-board-preview";
  previewBtn.setAttribute("aria-label", "OPEN SHIFT BOARD PHOTO FULL SCREEN");

  const previewImg = document.createElement("img");
  previewImg.className = "shift-board-preview-img";
  previewImg.alt = "SHIFT BOARD PHOTO";
  previewBtn.appendChild(previewImg);

  photoPane.append(photoEmptyNote, pagesBar, previewBtn);
  bodyEl.append(tabsBar, livePane, photoPane);
  cardEl.append(headerBar, bodyEl);

  const ensureLiveBoardMounted = (): Promise<LiveBoardPanelHandle | null> => {
    if (liveBoardHandle) return Promise.resolve(liveBoardHandle);
    if (!liveBoardPromise) {
      liveBoardPromise = loadLazyChunk("LIVE_BOARD_CHUNK_ERR", () =>
        import("@pages/home/live-board-widget")
      )
        .then(({ createLiveBoardPanel }) => {
          liveBoardHandle = createLiveBoardPanel();
          livePane.innerHTML = "";
          livePane.appendChild(liveBoardHandle.rootEl);
          const ws = getHomeWorkspace();
          liveBoardHandle.setActive(
            ws.boardExpanded && ws.boardActiveTab === "live"
          );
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

  toggleBtn.addEventListener("click", () => {
    const ws = getHomeWorkspace();
    void setShiftBoardExpanded(!ws.boardExpanded);
  });

  liveTabBtn.addEventListener("click", () => {
    void setShiftBoardActiveTab("live");
  });

  photoTabBtn.addEventListener("click", () => {
    void setShiftBoardActiveTab("photo");
  });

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

  const refresh = (): void => {
    renderSeq += 1;
    const seq = renderSeq;
    revokePreviewUrl();

    const ws = getHomeWorkspace();
    const count = ws.boardPhotos.length;
    const isEmptyPhotos = count === 0;
    const isExpanded = ws.boardExpanded;
    const activeTab = ws.boardActiveTab === "photo" ? "photo" : "live";

    cardEl.classList.toggle("is-slim", !isExpanded);
    bodyEl.classList.toggle("hidden", !isExpanded);
    toggleBtn.setAttribute("aria-expanded", String(isExpanded));
    titleSpan.textContent = count > 0 ? `SHIFT BOARD (${count})` : "SHIFT BOARD";
    setDisclosureChevron(chevronSpan, isExpanded);

    const showClear = isExpanded && activeTab === "photo" && !isEmptyPhotos;
    clearBtn.classList.toggle("hidden", !showClear);

    liveTabBtn.classList.toggle("active", activeTab === "live");
    liveTabBtn.setAttribute("aria-selected", String(activeTab === "live"));
    photoTabBtn.classList.toggle("active", activeTab === "photo");
    photoTabBtn.setAttribute("aria-selected", String(activeTab === "photo"));
    setNonDanglingText(
      photoTabBtn,
      count > 0 ? `BOARD PHOTO (${count})` : "BOARD PHOTO"
    );

    livePane.classList.toggle("hidden", activeTab !== "live");
    photoPane.classList.toggle("hidden", activeTab !== "photo");

    if (isExpanded && activeTab === "live") {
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
    pagesBar.classList.toggle("hidden", isEmptyPhotos);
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
    revokePreviewUrl();
    liveBoardHandle?.destroy();
    liveBoardHandle = null;
  };

  return { cardEl, refresh, destroy };
}
