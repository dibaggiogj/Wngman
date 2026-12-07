import type { LocalPhotoMeta } from "@entities/home-workspace/store";
import { detectDevicePlatform } from "@shared/lib/format";
import { setButtonIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";

export interface PhotoViewerOptions {
  readonly title?: string;
  readonly fileBaseName?: string;
  readonly loadBlob: () => Promise<Blob | null>;
  readonly onDelete?: () => Promise<void> | void;
  readonly confirmDeleteMessage?: string;
}

export interface ThumbnailStripOptions {
  readonly container: HTMLElement;
  readonly photos: readonly LocalPhotoMeta[];
  readonly loadBlob: (photoId: string) => Promise<Blob | null>;
  readonly onDeletePhoto: (photoId: string) => Promise<void> | void;
  readonly titlePrefix?: string;
}

const stripObjectUrls = new WeakMap<HTMLElement, string[]>();

function revokeUrlList(urls: readonly string[] | undefined): void {
  if (!urls) return;
  for (const url of urls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
  }
}

function extensionForMime(mimeType: string): string {
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  return "webp";
}

function downloadBlobLocally(blob: Blob, fileName: string): void {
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

async function shareOrDownloadPhoto(blob: Blob, fileName: string): Promise<void> {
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

  downloadBlobLocally(blob, fileName);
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

      const controls = document.createElement("div");
      controls.className = "cam-controls-rail";

      const zoomBtnClass = getZoomBtnClasses("cam-torch-btn");

      const zoomInBtn = document.createElement("button");
      zoomInBtn.type = "button";
      zoomInBtn.className = zoomBtnClass;
      zoomInBtn.textContent = "+";
      zoomInBtn.setAttribute("aria-label", "ZOOM IN");
      zoomInBtn.addEventListener("click", () => applyFsZoom(zoomPct + 50));

      const zoomResetBtn = document.createElement("button");
      zoomResetBtn.type = "button";
      zoomResetBtn.className = zoomBtnClass;
      zoomResetBtn.textContent = "100%";
      zoomResetBtn.setAttribute("aria-label", "RESET ZOOM");
      zoomResetBtn.addEventListener("click", () => applyFsZoom(100));

      const zoomOutBtn = document.createElement("button");
      zoomOutBtn.type = "button";
      zoomOutBtn.className = zoomBtnClass;
      zoomOutBtn.textContent = "−";
      zoomOutBtn.setAttribute("aria-label", "ZOOM OUT");
      zoomOutBtn.addEventListener("click", () => applyFsZoom(zoomPct - 50));

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cam-close-btn";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);

      controls.append(zoomInBtn, zoomResetBtn, zoomOutBtn, closeBtn);
      stage.append(img, controls);
      bodyEl.appendChild(stage);
    }
  });
}

export function openPhotoViewerModal(options: PhotoViewerOptions): void {
  let activeUrl = "";

  openCustomModal({
    title: options.title ?? "PHOTO VIEWER",
    size: "lg",
    closeOnBackdrop: true,
    onClose: () => {
      if (activeUrl) {
        URL.revokeObjectURL(activeUrl);
        activeUrl = "";
      }
    },
    render: (bodyEl, handle) => {
      const loadingEl = document.createElement("div");
      loadingEl.className = "empty-note";
      loadingEl.textContent = "LOADING LOCAL PHOTO...";
      bodyEl.appendChild(loadingEl);

      void (async () => {
        const blob = await options.loadBlob();
        if (!bodyEl.isConnected) return;
        bodyEl.innerHTML = "";

        if (!blob) {
          const errNote = document.createElement("div");
          errNote.className = "empty-note";
          errNote.textContent = "LOCAL PHOTO NOT FOUND ON THIS DEVICE";
          bodyEl.appendChild(errNote);
          return;
        }

        activeUrl = URL.createObjectURL(blob);
        const ext = extensionForMime(blob.type);
        const base = (options.fileBaseName ?? "wngman-photo")
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, "-");
        const fileName = `${base}.${ext}`;

        let zoomPct = 100;
        const stage = document.createElement("div");
        stage.className = "photo-viewer-stage";

        const img = document.createElement("img");
        img.className = "photo-viewer-img";
        img.src = activeUrl;
        img.alt = options.title ?? "LOCAL PHOTO";
        stage.appendChild(img);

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

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(saveBtn, "save", "SAVE PHOTO");
        saveBtn.addEventListener("click", () => {
          downloadBlobLocally(blob, fileName);
          showToast("SAVED PHOTO TO DEVICE", "success");
        });

        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(shareBtn, "share", "SHARE PHOTO");
        shareBtn.addEventListener("click", () => {
          void shareOrDownloadPhoto(blob, fileName);
        });

        const fsBtn = document.createElement("button");
        fsBtn.type = "button";
        fsBtn.className = "btn-secondary btn-icon-sq";
        setButtonIcon(fsBtn, "fullscreen", "FULL SCREEN");
        fsBtn.addEventListener("click", () => {
          openFullscreenPhotoPreview(activeUrl);
        });

        actions.append(
          zoomOutBtn,
          zoomResetBtn,
          zoomInBtn,
          saveBtn,
          shareBtn,
          fsBtn
        );

        if (options.onDelete) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn-danger";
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

        bodyEl.append(stage, actions);
      })();
    }
  });
}

export function clearPhotoThumbnailUrls(container: HTMLElement): void {
  revokeUrlList(stripObjectUrls.get(container));
  stripObjectUrls.delete(container);
}

export function renderPhotoThumbnailStrip(options: ThumbnailStripOptions): void {
  const { container, photos } = options;
  clearPhotoThumbnailUrls(container);
  container.innerHTML = "";

  if (photos.length === 0) return;

  const createdUrls: string[] = [];
  stripObjectUrls.set(container, createdUrls);

  for (const [idx, photo] of photos.entries()) {
    const itemWrap = document.createElement("div");
    itemWrap.className = "photo-thumb-item";

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "photo-thumb-btn";
    openBtn.setAttribute("aria-label", `OPEN PHOTO ${idx + 1}`);

    const imgEl = document.createElement("img");
    imgEl.className = "photo-thumb-img";
    imgEl.alt = `PHOTO ${idx + 1}`;
    openBtn.appendChild(imgEl);

    openBtn.addEventListener("click", () => {
      openPhotoViewerModal({
        title: options.titlePrefix
          ? `${options.titlePrefix} • PHOTO ${idx + 1}`
          : `PHOTO ${idx + 1}`,
        fileBaseName: `${options.titlePrefix ?? "wngman"}-${idx + 1}`,
        loadBlob: () => options.loadBlob(photo.id),
        onDelete: () => options.onDeletePhoto(photo.id)
      });
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "photo-thumb-del";
    delBtn.setAttribute("aria-label", "DELETE PHOTO");

    const badge = document.createElement("span");
    badge.className = "photo-thumb-del-badge";
    badge.textContent = "✕";
    delBtn.appendChild(badge);

    delBtn.addEventListener("click", (ev: MouseEvent) => {
      ev.stopPropagation();
      void (async () => {
        const confirmed = await openConfirmModal({
          message: "DELETE PHOTO?",
          confirmLabel: "DELETE",
          cancelLabel: "CANCEL",
          tone: "danger"
        });
        if (!confirmed) return;
        await options.onDeletePhoto(photo.id);
        showToast("PHOTO DELETED", "info");
      })();
    });

    itemWrap.append(openBtn, delBtn);
    container.appendChild(itemWrap);

    void (async () => {
      const blob = await options.loadBlob(photo.id);
      if (!blob || !imgEl.isConnected) return;
      const objUrl = URL.createObjectURL(blob);
      createdUrls.push(objUrl);
      imgEl.src = objUrl;
    })();
  }
}
