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
        activeUrl = URL.createObjectURL(currentBlob);
        const base = (options.fileBaseName ?? "wngman-photo")
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-");
        const getFileName = (): string =>
          `${base}.${extensionForMime(currentBlob.type)}`;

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
        stage.appendChild(frame);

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
                markupHost.classList.remove("hidden");

                const exitMarkupMode = (): void => {
                  destroyMarkup?.();
                  destroyMarkup = null;
                  markupHost.classList.add("hidden");
                  actions.classList.remove("hidden");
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

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(saveBtn, "save", "SAVE PHOTO");
        saveBtn.addEventListener("click", () => {
          downloadPhotoBlobLocally(currentBlob, getFileName());
          showToast("SAVED PHOTO TO DEVICE", "success");
        });

        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(shareBtn, "share", "SHARE PHOTO");
        shareBtn.addEventListener("click", () => {
          void shareOrDownloadPhotoBlob(currentBlob, getFileName());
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
      })();
    }
  });
}
