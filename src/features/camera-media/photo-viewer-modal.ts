import {
  isPhotoStampEnabled,
  setPhotoStampEnabled
} from "@entities/profile/store";
import type { PhotoViewerOptions } from "@features/camera-media/photo-viewer";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { detectDevicePlatform } from "@shared/lib/format";
import { setButtonIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";

function extensionForMime(mimeType: string): string {
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  return "webp";
}

export function downloadPhotoBlobLocally(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 1_200);
}

export async function shareOrDownloadPhotoBlob(
  blob: Blob,
  fileName: string
): Promise<void> {
  const file = new File([blob], fileName, {
    type: blob.type || "image/webp"
  });

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  ) {
    try {
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ title: fileName, files: [file] });
        return;
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
    }
  }

  downloadPhotoBlobLocally(blob, fileName);
  showToast("SAVED PHOTO TO DEVICE", "success");
}

function getZoomBtnClasses(baseClass: string): string {
  const platform = detectDevicePlatform();
  const mobilePlatform =
    platform.isIpad || platform.isIos || platform.isAndroid;
  return mobilePlatform
    ? `${baseClass} photo-viewer-zoom-btn is-mobile-platform`
    : `${baseClass} photo-viewer-zoom-btn`;
}

function openFullscreenPhotoPreview(imageUrl: string): void {
  let zoomPct = 100;
  openCustomModal({
    size: "fullscreen",
    hideHeader: true,
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const stage = document.createElement("div");
      stage.className = "cam-stage";
      stage.style.overflow = "auto";
      stage.addEventListener("click", (ev: MouseEvent) => {
        if (ev.target === stage) handle.close();
      });

      const img = document.createElement("img");
      img.src = imageUrl;
      img.alt = "FULL SCREEN PHOTO";
      img.style.maxWidth = "100%";
      img.style.maxHeight = "100dvh";
      img.style.objectFit = "contain";

      const zoomBtnClass = getZoomBtnClasses("cam-torch-btn");

      const zoomInBtn = document.createElement("button");
      zoomInBtn.type = "button";
      zoomInBtn.className = zoomBtnClass;
      zoomInBtn.textContent = "+";
      zoomInBtn.setAttribute("aria-label", "ZOOM IN");

      const zoomResetBtn = document.createElement("button");
      zoomResetBtn.type = "button";
      zoomResetBtn.className = zoomBtnClass;
      zoomResetBtn.textContent = "100%";
      zoomResetBtn.setAttribute("aria-label", "RESET ZOOM");

      const zoomOutBtn = document.createElement("button");
      zoomOutBtn.type = "button";
      zoomOutBtn.className = zoomBtnClass;
      zoomOutBtn.textContent = "−";
      zoomOutBtn.setAttribute("aria-label", "ZOOM OUT");

      const applyFsZoom = (nextPct: number): void => {
        zoomPct = Math.min(300, Math.max(100, nextPct));
        zoomResetBtn.textContent = `${zoomPct}%`;
        if (zoomPct === 100) {
          img.style.maxWidth = "100%";
          img.style.maxHeight = "100dvh";
          img.style.width = "";
        } else {
          img.style.maxWidth = "none";
          img.style.maxHeight = "none";
          img.style.width = `${zoomPct}%`;
        }
      };

      zoomInBtn.addEventListener("click", () => applyFsZoom(zoomPct + 50));
      zoomResetBtn.addEventListener("click", () => applyFsZoom(100));
      zoomOutBtn.addEventListener("click", () => applyFsZoom(zoomPct - 50));

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cam-close-btn";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);

      const controls = document.createElement("div");
      controls.className = "cam-controls-rail";
      controls.append(zoomInBtn, zoomResetBtn, zoomOutBtn, closeBtn);
      stage.append(img, controls);
      bodyEl.appendChild(stage);
    }
  });
}

export function openPhotoViewerModalImpl(options: PhotoViewerOptions): void {
  let activeUrl = "";
  let destroyMarkup: (() => void) | null = null;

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
    title: options.title ?? "PHOTO VIEWER",
    size: "lg",
    closeOnBackdrop: true,
    onClose: () => {
      destroyMarkup?.();
      destroyMarkup = null;
      revokeActiveUrl();
    },
    render: (bodyEl, handle) => {
      const loadingEl = document.createElement("div");
      loadingEl.className = "empty-note";
      loadingEl.textContent = "LOADING LOCAL PHOTO...";
      bodyEl.appendChild(loadingEl);

      void (async () => {
        const loadedBlob = await options.loadBlob();
        if (!bodyEl.isConnected) return;
        bodyEl.innerHTML = "";

        if (!loadedBlob) {
          const errNote = document.createElement("div");
          errNote.className = "empty-note";
          errNote.textContent = "LOCAL PHOTO NOT FOUND ON THIS DEVICE";
          bodyEl.appendChild(errNote);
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

        let zoomPct = 100;
        const stage = document.createElement("div");
        stage.className = "photo-viewer-stage";

        const frame = document.createElement("div");
        frame.className = "photo-viewer-img-frame";

        const img = document.createElement("img");
        img.className = "photo-viewer-img";
        img.src = activeUrl;
        img.alt = options.title ?? "LOCAL PHOTO";
        frame.appendChild(img);

        const stampPreviewEl = document.createElement("div");
        stampPreviewEl.className = "photo-viewer-stamp-preview tabular-nums hidden";
        stampPreviewEl.id = "photo-viewer-stamp-preview";
        frame.appendChild(stampPreviewEl);
        stage.appendChild(frame);

        const syncStampPreview = (): void => {
          const ctx = options.stampContext;
          if (!ctx || !stampOn || Boolean(destroyMarkup)) {
            stampPreviewEl.classList.add("hidden");
            return;
          }
          void import("./photo-stamp")
            .then(({ formatPhotoUtcWatermark }) => {
              if (!frame.isConnected || !stampOn || Boolean(destroyMarkup)) return;
              stampPreviewEl.textContent = formatPhotoUtcWatermark(ctx);
              stampPreviewEl.classList.remove("hidden");
            })
            .catch(() => {
              recordDiagnosticError("LAZY", "PHOTO_STAMP_CHUNK_ERR");
            });
        };

        const modalZoomClass = getZoomBtnClasses("btn-secondary");

        const zoomOutBtn = document.createElement("button");
        zoomOutBtn.type = "button";
        zoomOutBtn.className = modalZoomClass;
        zoomOutBtn.textContent = "−";
        zoomOutBtn.setAttribute("aria-label", "ZOOM OUT");

        const zoomResetBtn = document.createElement("button");
        zoomResetBtn.type = "button";
        zoomResetBtn.className = modalZoomClass;
        zoomResetBtn.textContent = "100%";
        zoomResetBtn.setAttribute("aria-label", "RESET ZOOM");

        const zoomInBtn = document.createElement("button");
        zoomInBtn.type = "button";
        zoomInBtn.className = modalZoomClass;
        zoomInBtn.textContent = "+";
        zoomInBtn.setAttribute("aria-label", "ZOOM IN");

        const applyStageZoom = (nextPct: number): void => {
          zoomPct = Math.min(300, Math.max(100, nextPct));
          zoomResetBtn.textContent = `${zoomPct}%`;
          if (zoomPct === 100) {
            img.style.maxWidth = "100%";
            img.style.maxHeight = "68dvh";
            img.style.width = "";
          } else {
            img.style.maxWidth = "none";
            img.style.maxHeight = "none";
            img.style.width = `${zoomPct}%`;
          }
        };

        zoomOutBtn.addEventListener("click", () => applyStageZoom(zoomPct - 50));
        zoomResetBtn.addEventListener("click", () => applyStageZoom(100));
        zoomInBtn.addEventListener("click", () => applyStageZoom(zoomPct + 50));

        const actions = document.createElement("div");
        actions.className = "photo-viewer-actions";

        const markupHost = document.createElement("div");
        markupHost.className = "photo-markup-host hidden";

        actions.append(zoomOutBtn, zoomResetBtn, zoomInBtn);

        if (options.onUpdateBlob) {
          const markupBtn = document.createElement("button");
          markupBtn.type = "button";
          markupBtn.id = "btn-photo-viewer-markup";
          markupBtn.className = "btn-secondary btn-icon-sq";
          setButtonIcon(markupBtn, "pen", "MARKUP PHOTO");
          markupBtn.addEventListener("click", () => {
            if (destroyMarkup) return;
            applyStageZoom(100);
            void import("./photo-markup")
              .then(({ mountPhotoMarkupEditor }) => {
                if (!bodyEl.isConnected || destroyMarkup) return;
                actions.classList.add("hidden");
                stampPreviewEl.classList.add("hidden");
                markupHost.classList.remove("hidden");

                const exitMarkupMode = (): void => {
                  destroyMarkup?.();
                  destroyMarkup = null;
                  markupHost.classList.add("hidden");
                  actions.classList.remove("hidden");
                  syncStampPreview();
                };

                const editor = mountPhotoMarkupEditor({
                  frameEl: frame,
                  imgEl: img,
                  toolbarHostEl: markupHost,
                  getSourceBlob: () => currentBlob,
                  onCancel: exitMarkupMode,
                  onSave: async (flattened) => {
                    await options.onUpdateBlob?.(flattened);
                    currentBlob = flattened.blob;
                    const nextUrl = URL.createObjectURL(currentBlob);
                    revokeActiveUrl();
                    activeUrl = nextUrl;
                    img.src = activeUrl;
                    exitMarkupMode();
                    showToast("PHOTO MARKUP SAVED ON THIS DEVICE", "success");
                  }
                });
                destroyMarkup = editor.destroy;
              })
              .catch(() => {
                recordDiagnosticError("LAZY", "PHOTO_MARKUP_CHUNK_ERR");
                showToast("MARKUP TOOL UNAVAILABLE", "error");
              });
          });
          actions.appendChild(markupBtn);
        }

        if (options.stampContext) {
          const stampBtn = document.createElement("button");
          stampBtn.type = "button";
          stampBtn.id = "btn-photo-viewer-stamp";
          stampBtn.className = stampOn
            ? "btn-secondary photo-stamp-toggle-btn active"
            : "btn-secondary photo-stamp-toggle-btn";
          stampBtn.textContent = "STAMP";
          stampBtn.title = "TOGGLE TAIL / UTC EXPORT WATERMARK";
          stampBtn.setAttribute("aria-label", "TOGGLE EXPORT WATERMARK STAMP");
          stampBtn.setAttribute("aria-pressed", String(stampOn));
          stampBtn.addEventListener("click", () => {
            stampOn = !stampOn;
            stampBtn.classList.toggle("active", stampOn);
            stampBtn.setAttribute("aria-pressed", String(stampOn));
            void setPhotoStampEnabled(stampOn);
            syncStampPreview();
          });
          actions.appendChild(stampBtn);
        }

        const resolveExportBlob = async (): Promise<Blob> => {
          if (!options.stampContext || !stampOn) return currentBlob;
          const { renderWatermarkedPhotoCopy } = await import("./photo-stamp");
          return renderWatermarkedPhotoCopy(currentBlob, options.stampContext);
        };

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(saveBtn, "save", "SAVE PHOTO");
        saveBtn.addEventListener("click", () => {
          if (exporting) return;
          exporting = true;
          void (async () => {
            try {
              const outBlob = await resolveExportBlob();
              downloadPhotoBlobLocally(outBlob, getFileName(outBlob));
              showToast("SAVED PHOTO TO DEVICE", "success");
            } catch {
              recordDiagnosticError("STAMP", "SAVE_EXPORT_ERR");
              showToast("COULD NOT EXPORT PHOTO", "error");
            } finally {
              exporting = false;
            }
          })();
        });

        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(shareBtn, "share", "SHARE PHOTO");
        shareBtn.addEventListener("click", () => {
          if (exporting) return;
          exporting = true;
          void (async () => {
            try {
              const outBlob = await resolveExportBlob();
              await shareOrDownloadPhotoBlob(outBlob, getFileName(outBlob));
            } catch {
              recordDiagnosticError("STAMP", "SHARE_EXPORT_ERR");
              showToast("COULD NOT SHARE PHOTO", "error");
            } finally {
              exporting = false;
            }
          })();
        });

        const fsBtn = document.createElement("button");
        fsBtn.type = "button";
        fsBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(fsBtn, "fullscreen", "FULL SCREEN");
        fsBtn.addEventListener("click", () => {
          openFullscreenPhotoPreview(activeUrl);
        });

        actions.append(saveBtn, shareBtn, fsBtn);

        if (options.onDelete) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn-danger photo-viewer-del-btn";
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
          actions.appendChild(delBtn);
        }

        bodyEl.append(stage, actions, markupHost);
        syncStampPreview();
      })();
    }
  });
}
