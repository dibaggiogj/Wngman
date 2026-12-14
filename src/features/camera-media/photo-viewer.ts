import type { LocalPhotoMeta } from "@entities/home-workspace/store";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

export interface UpdatedPhotoPayload {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
}

export interface PhotoStampContext {
  readonly tail?: string;
  readonly stationRaw?: string;
  readonly capturedAtMs?: number;
  readonly createdAtMs?: number;
}

export interface PhotoViewerOptions {
  readonly title?: string;
  readonly fileBaseName?: string;
  readonly loadBlob: () => Promise<Blob | null>;
  readonly onUpdateBlob?: (updated: UpdatedPhotoPayload) => Promise<void> | void;
  readonly stampContext?: PhotoStampContext;
  readonly onDelete?: () => Promise<void> | void;
  readonly onStageUndoDelete?: () => Promise<void> | void;
  readonly requireConfirmDelete?: boolean;
  readonly confirmDeleteMessage?: string;
}

export interface ThumbnailStripOptions {
  readonly container: HTMLElement;
  readonly photos: readonly LocalPhotoMeta[];
  readonly loadBlob: (photoId: string) => Promise<Blob | null>;
  readonly onUpdatePhoto?: (
    photoId: string,
    updated: UpdatedPhotoPayload
  ) => Promise<void> | void;
  readonly getStampContext?: (photo: LocalPhotoMeta) => PhotoStampContext;
  readonly onDeletePhoto: (photoId: string) => Promise<void> | void;
  readonly onStageUndoDeletePhoto?: (photoId: string) => Promise<void> | void;
  readonly titlePrefix?: string;
}

const stripObjectUrls = new WeakMap<HTMLElement, string[]>();
const stripSignatures = new WeakMap<HTMLElement, string>();

function computePhotoStripSignature(photos: readonly LocalPhotoMeta[]): string {
  return photos
    .map((p) => `${p.id}:${p.opfsPath}:${p.width}x${p.height}`)
    .join("|");
}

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

export function openPhotoViewerModal(options: PhotoViewerOptions): void {
  void loadLazyChunk("PHOTO_VIEWER_CHUNK_ERR", () =>
    import("./photo-viewer-modal")
  )
    .then(({ openPhotoViewerModalImpl }) => {
      openPhotoViewerModalImpl(options);
    })
    .catch(() => {
      showToast("PHOTO VIEWER UNAVAILABLE", "error");
    });
}

export function clearPhotoThumbnailUrls(container: HTMLElement): void {
  revokeUrlList(stripObjectUrls.get(container));
  stripObjectUrls.delete(container);
  stripSignatures.delete(container);
}

export function renderPhotoThumbnailStrip(options: ThumbnailStripOptions): void {
  const { container, photos } = options;
  const nextSignature = computePhotoStripSignature(photos);
  if (
    photos.length > 0 &&
    container.childElementCount === photos.length &&
    stripSignatures.get(container) === nextSignature
  ) {
    return;
  }
  clearPhotoThumbnailUrls(container);
  container.innerHTML = "";
  stripSignatures.set(container, nextSignature);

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
    imgEl.draggable = false;
    openBtn.appendChild(imgEl);

    openBtn.addEventListener("click", () => {
      openPhotoViewerModal({
        title: options.titlePrefix
          ? `${options.titlePrefix} • PHOTO ${idx + 1}`
          : `PHOTO ${idx + 1}`,
        fileBaseName: `${options.titlePrefix ?? "downlock"}-${idx + 1}`,
        loadBlob: () => options.loadBlob(photo.id),
        ...(options.onUpdatePhoto
          ? {
              onUpdateBlob: (updated) =>
                options.onUpdatePhoto?.(photo.id, updated)
            }
          : {}),
        ...(options.getStampContext
          ? { stampContext: options.getStampContext(photo) }
          : {}),
        ...(options.onStageUndoDeletePhoto
          ? {
              onStageUndoDelete: () => options.onStageUndoDeletePhoto?.(photo.id)
            }
          : {}),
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
