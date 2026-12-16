import {
  isPhotoStampEnabled,
  setPhotoStampEnabled
} from "@entities/profile/store";
import type { MarkupEditorHandle } from "@features/camera-media/photo-markup";
import type { PhotoViewerOptions } from "@features/camera-media/photo-viewer";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { detectDevicePlatform } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { setSterileOverlayActive } from "@shared/lib/sterile-cockpit";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import {
  canNativeShareFile,
  downloadBlobWithTtl,
  shareOrDownloadGeneratedFile
} from "@shared/ui/file-share";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  registerDismissibleOverlay,
  showToast
} from "@shared/ui/toast-modal";

function extensionForMime(mimeType: string): string {
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  return "webp";
}

async function shareOrDownloadPhotoBlob(
  blob: Blob,
  fileName: string,
  gestureStartedAtMs = Date.now()
): Promise<void> {
  const res = await shareOrDownloadGeneratedFile({
    blob,
    fileName,
    shareTitle: fileName,
    gestureStartedAtMs,
    preferSaveFilePicker: false
  });
  if (res.outcome === "downloaded") {
    showToast("SAVED PHOTO TO DEVICE", "success");
  }
}

function getZoomBtnClasses(baseClass: string): string {
  const p = detectDevicePlatform();
  return p.isIpad || p.isIos || p.isAndroid
    ? `${baseClass} photo-viewer-zoom-btn is-mobile-platform`
    : `${baseClass} photo-viewer-zoom-btn`;
}

function createZoomControls(
  btnClass: string,
  maxHAt100: string,
  img: HTMLImageElement
): {
  readonly zoomOutBtn: HTMLButtonElement;
  readonly zoomResetBtn: HTMLButtonElement;
  readonly zoomInBtn: HTMLButtonElement;
  readonly applyZoom: (nextPct: number) => void;
} {
  let zoomPct = 100;
  const zoomOutBtn = createDomBtn(
    btnClass,
    "−",
    () => applyZoom(zoomPct - 50),
    undefined,
    "ZOOM OUT"
  );
  const zoomResetBtn = createDomBtn(
    btnClass,
    "100%",
    () => applyZoom(100),
    undefined,
    "RESET ZOOM"
  );
  const zoomInBtn = createDomBtn(
    btnClass,
    "+",
    () => applyZoom(zoomPct + 50),
    undefined,
    "ZOOM IN"
  );
  const applyZoom = (nextPct: number): void => {
    zoomPct = Math.min(300, Math.max(100, nextPct));
    zoomResetBtn.textContent = `${zoomPct}%`;
    img.style.maxWidth = zoomPct === 100 ? "100%" : "none";
    img.style.maxHeight = zoomPct === 100 ? maxHAt100 : "none";
    img.style.width = zoomPct === 100 ? "" : `${zoomPct}%`;
  };
  return { zoomOutBtn, zoomResetBtn, zoomInBtn, applyZoom };
}

function openFullscreenPhotoPreview(imageUrl: string): void {
  openCustomModal({
    size: "fullscreen",
    hideHeader: true,
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const stage = createDomEl("div", "cam-stage cam-stage-scroll");
      stage.addEventListener("click", (ev: MouseEvent) => {
        if (ev.target === stage) handle.close();
      });

      const img = createDomEl("img");
      img.src = imageUrl;
      img.alt = "FULL SCREEN PHOTO";
      img.draggable = false;
      img.style.maxWidth = "100%";
      img.style.maxHeight = "100dvh";
      img.style.objectFit = "contain";

      const { zoomOutBtn, zoomResetBtn, zoomInBtn } = createZoomControls(
        getZoomBtnClasses("cam-torch-btn"),
        "100dvh",
        img
      );

      const controls = createDomEl("div", "fs-top-bar");
      controls.append(
        zoomInBtn,
        zoomResetBtn,
        zoomOutBtn,
        createDomBtn("cam-close-btn", "CLOSE", handle.close)
      );
      stage.append(img, controls);
      bodyEl.appendChild(stage);
    }
  });
}

export function openPhotoViewerModalImpl(options: PhotoViewerOptions): void {
  let activeUrl = "";
  let activeMarkupEditor: MarkupEditorHandle | null = null;
  let unregisterMarkupLayer: (() => void) | null = null;
  let unbindDelHold: (() => void) | null = null;

  const revokeActiveUrl = (): void => {
    if (activeUrl) {
      try {
        URL.revokeObjectURL(activeUrl);
      } catch {
        // Ignore already-revoked URL
      }
      activeUrl = "";
    }
  };

  openCustomModal({
    id: "modal_photo_viewer",
    title: options.title ?? "PHOTO VIEWER",
    size: "lg",
    closeOnBackdrop: true,
    onClose: () => {
      unbindDelHold?.();
      unbindDelHold = null;
      unregisterMarkupLayer?.();
      unregisterMarkupLayer = null;
      activeMarkupEditor?.destroy();
      activeMarkupEditor = null;
      setSterileOverlayActive("photo-markup", false);
      revokeActiveUrl();
    },
    render: (bodyEl, handle) => {
      bodyEl.appendChild(
        createDomEl("div", "empty-note", "LOADING LOCAL PHOTO...")
      );

      void (async () => {
        const loadedBlob = await options.loadBlob();
        if (!bodyEl.isConnected) return;
        bodyEl.innerHTML = "";

        if (!loadedBlob) {
          bodyEl.appendChild(
            createDomEl(
              "div",
              "empty-note",
              "LOCAL PHOTO NOT FOUND ON THIS DEVICE"
            )
          );
          return;
        }

        let currentBlob: Blob = loadedBlob;
        let stampOn = Boolean(options.stampContext) && isPhotoStampEnabled();
        let exporting = false;
        activeUrl = URL.createObjectURL(currentBlob);

        const base = (options.fileBaseName ?? "downlock-photo")
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-");
        const getFileName = (blobForExt: Blob = currentBlob): string =>
          `${base}.${extensionForMime(blobForExt.type)}`;

        const stage = createDomEl("div", "photo-viewer-stage");
        const frame = createDomEl("div", "photo-viewer-img-frame");

        const img = createDomEl("img", "photo-viewer-img");
        img.src = activeUrl;
        img.alt = options.title ?? "LOCAL PHOTO";
        img.draggable = false;

        const stampPreviewEl = createDomEl(
          "div",
          "photo-viewer-stamp-preview tabular-nums hidden",
          undefined,
          "photo-viewer-stamp-preview"
        );
        frame.appendChild(img);
        stage.append(frame, stampPreviewEl);

        const syncStampPreview = (): void => {
          const ctx = options.stampContext;
          if (!ctx || !stampOn || Boolean(activeMarkupEditor)) {
            stampPreviewEl.classList.add("hidden");
            return;
          }
          void loadLazyChunk("PHOTO_STAMP_CHUNK_ERR", () =>
            import("./photo-stamp")
          )
            .then(({ formatPhotoLocalWatermark }) => {
              if (
                !frame.isConnected ||
                !stampOn ||
                Boolean(activeMarkupEditor)
              ) {
                return;
              }
              stampPreviewEl.textContent = formatPhotoLocalWatermark(ctx);
              stampPreviewEl.classList.remove("hidden");
            })
            .catch(() => {
              recordDiagnosticError("LAZY", "PHOTO_STAMP_CHUNK_ERR");
            });
        };

        const {
          zoomOutBtn,
          zoomResetBtn,
          zoomInBtn,
          applyZoom: applyStageZoom
        } = createZoomControls(
          getZoomBtnClasses("btn-secondary"),
          "68dvh",
          img
        );

        const actions = createDomEl("div", "photo-viewer-actions");
        const markupHost = createDomEl("div", "photo-markup-host hidden");
        actions.append(zoomOutBtn, zoomResetBtn, zoomInBtn);

        if (options.onUpdateBlob) {
          const markupBtn = createDomBtn(
            "btn-secondary btn-with-icon photo-markup-launch-btn",
            undefined,
            () => {
              if (activeMarkupEditor) return;
              applyStageZoom(100);
              void loadLazyChunk("PHOTO_MARKUP_CHUNK_ERR", () =>
                import("./photo-markup")
              )
                .then(({ mountPhotoMarkupEditor }) => {
                  if (!bodyEl.isConnected || activeMarkupEditor) return;
                  actions.classList.add("hidden");
                  stampPreviewEl.classList.add("hidden");
                  markupHost.classList.remove("hidden");
                  setSterileOverlayActive("photo-markup", true);

                  let discardPromptOpen = false;
                  const exitMarkupMode = (): void => {
                    unregisterMarkupLayer?.();
                    unregisterMarkupLayer = null;
                    activeMarkupEditor?.destroy();
                    activeMarkupEditor = null;
                    setSterileOverlayActive("photo-markup", false);
                    markupHost.classList.add("hidden");
                    actions.classList.remove("hidden");
                    syncStampPreview();
                  };

                  const armSingleStepMarkupBack = (): void => {
                    unregisterMarkupLayer?.();
                    unregisterMarkupLayer = registerDismissibleOverlay(
                      "photo_viewer_markup_layer",
                      () => {
                        if (!activeMarkupEditor) return;
                        if (activeMarkupEditor.hasUnsavedStrokes()) {
                          armSingleStepMarkupBack();
                        }
                        requestCancelMarkup();
                      },
                      { boxEl: handle.boxEl }
                    );
                  };

                  const requestCancelMarkup = (): void => {
                    if (!activeMarkupEditor) return;
                    if (!activeMarkupEditor.hasUnsavedStrokes()) {
                      exitMarkupMode();
                      return;
                    }
                    if (discardPromptOpen) return;
                    discardPromptOpen = true;
                    void openConfirmModal({
                      title: "DISCARD UNSAVED CHANGES",
                      message: "DISCARD UNSAVED CHANGES?",
                      cancelLabel: "KEEP EDITING",
                      confirmLabel: "DISCARD",
                      tone: "danger",
                      closeOnBackdrop: false
                    }).then((discard) => {
                      discardPromptOpen = false;
                      if (discard) exitMarkupMode();
                    });
                  };

                  activeMarkupEditor = mountPhotoMarkupEditor({
                    frameEl: frame,
                    imgEl: img,
                    toolbarHostEl: markupHost,
                    getSourceBlob: () => currentBlob,
                    onCancel: requestCancelMarkup,
                    onSave: async (flattened) => {
                      await options.onUpdateBlob?.(flattened);
                      if (!bodyEl.isConnected) return;
                      currentBlob = flattened.blob;
                      const nextUrl = URL.createObjectURL(currentBlob);
                      revokeActiveUrl();
                      activeUrl = nextUrl;
                      img.src = activeUrl;
                      exitMarkupMode();
                      showToast("PHOTO MARKUP SAVED ON THIS DEVICE", "success");
                    }
                  });
                  armSingleStepMarkupBack();
                })
                .catch(() => {
                  recordDiagnosticError("LAZY", "PHOTO_MARKUP_CHUNK_ERR");
                  showToast("MARKUP TOOL UNAVAILABLE", "error");
                });
            },
            "btn-photo-viewer-markup",
            "MARKUP PHOTO"
          );
          markupBtn.title = "MARKUP PHOTO";
          markupBtn.append(
            createUiIcon("pen"),
            createDomEl("span", undefined, "MARKUP")
          );
          actions.appendChild(markupBtn);
        }

        if (options.stampContext) {
          const stampBtn = createDomBtn(
            stampOn
              ? "btn-secondary photo-stamp-toggle-btn active"
              : "btn-secondary photo-stamp-toggle-btn",
            "STAMP",
            () => {
              stampOn = !stampOn;
              stampBtn.classList.toggle("active", stampOn);
              stampBtn.setAttribute("aria-pressed", String(stampOn));
              void setPhotoStampEnabled(stampOn);
              syncStampPreview();
            },
            "btn-photo-viewer-stamp",
            "TOGGLE EXPORT WATERMARK STAMP"
          );
          stampBtn.title = "TOGGLE TAIL / TIME EXPORT WATERMARK";
          stampBtn.setAttribute("aria-pressed", String(stampOn));
          actions.appendChild(stampBtn);
        }

        const resolveExportBlob = async (): Promise<Blob> => {
          if (!options.stampContext || !stampOn) return currentBlob;
          const { renderWatermarkedPhotoCopy } = await loadLazyChunk(
            "PHOTO_STAMP_EXPORT_ERR",
            () => import("./photo-stamp")
          );
          return renderWatermarkedPhotoCopy(currentBlob, options.stampContext);
        };

        const saveBtn = createDomBtn(
          "btn-secondary btn-icon-sq",
          undefined,
          () => {
            if (exporting) return;
            exporting = true;
            void (async () => {
              try {
                const outBlob = await resolveExportBlob();
                downloadBlobWithTtl(outBlob, getFileName(outBlob));
                showToast("SAVED PHOTO TO DEVICE", "success");
              } catch {
                recordDiagnosticError("STAMP", "SAVE_EXPORT_ERR");
                showToast("COULD NOT EXPORT PHOTO", "error");
              } finally {
                exporting = false;
              }
            })();
          }
        );
        setButtonIcon(saveBtn, "save", "SAVE PHOTO");

        const canSharePhoto = canNativeShareFile(
          currentBlob.type || "image/webp",
          getFileName(currentBlob)
        );
        const shareBtn = !canSharePhoto
          ? null
          : createDomBtn(
              "btn-secondary btn-icon-sq",
              undefined,
              () => {
                if (exporting) return;
                exporting = true;
                const gestureStartedAtMs = Date.now();
                void (async () => {
                  try {
                    const outBlob = await resolveExportBlob();
                    await shareOrDownloadPhotoBlob(
                      outBlob,
                      getFileName(outBlob),
                      gestureStartedAtMs
                    );
                  } catch {
                    recordDiagnosticError("STAMP", "SHARE_EXPORT_ERR");
                    showToast("COULD NOT SHARE PHOTO", "error");
                  } finally {
                    exporting = false;
                  }
                })();
              }
            );
        if (shareBtn) {
          setButtonIcon(shareBtn, "share", "SHARE PHOTO");
        }

        const fsBtn = createDomBtn(
          "btn-secondary btn-icon-sq",
          undefined,
          () => openFullscreenPhotoPreview(activeUrl)
        );
        setButtonIcon(fsBtn, "fullscreen", "FULL SCREEN");

        actions.append(saveBtn, ...(shareBtn ? [shareBtn] : []), fsBtn);

        if (options.onDelete || options.onStageUndoDelete) {
          const delBtn = createDomBtn("btn-danger photo-viewer-del-btn");

          if (options.onStageUndoDelete && !options.requireConfirmDelete) {
            const delHoldFill = createDomEl("span", "photo-del-hold-fill");
            delHoldFill.setAttribute("aria-hidden", "true");
            delBtn.append(
              delHoldFill,
              createDomEl("span", "photo-del-hold-label", "DELETE")
            );

            unbindDelHold = bindHoldAction({
              button: delBtn,
              holdMs: HOLD_CONFIRM_MS,
              fillEl: delHoldFill,
              onShortRelease: () => {
                showToast("PRESS & HOLD TO DELETE", "info");
              },
              onComplete: () => {
                handle.close();
                void options.onStageUndoDelete?.();
              }
            });
          } else {
            delBtn.textContent = "DELETE";
            delBtn.addEventListener("click", () => {
              void (async () => {
                const confirmed = await openConfirmModal({
                  message: options.confirmDeleteMessage ?? "DELETE PHOTO?",
                  confirmLabel: "DELETE",
                  cancelLabel: "CANCEL",
                  tone: "danger"
                });
                if (!confirmed) return;
                await options.onDelete?.();
                handle.close();
                showToast("PHOTO DELETED", "info");
              })();
            });
          }
          actions.appendChild(delBtn);
        }

        const layout = createDomEl("div", "photo-viewer-layout");
        const rail = createDomEl("div", "photo-viewer-rail");
        rail.append(actions, markupHost);
        layout.append(stage, rail);
        bodyEl.appendChild(layout);
        syncStampPreview();
      })();
    }
  });
}
