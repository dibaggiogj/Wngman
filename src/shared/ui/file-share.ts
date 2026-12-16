import { BACKUP_LIMITS } from "@shared/config/constants";
import { detectDevicePlatform, formatByteSize } from "@shared/lib/format";
import { openCustomModal } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export interface FileShareResult {
  readonly outcome: "shared" | "downloaded" | "cancelled";
}

interface SaveFileWritableStreamLike {
  write(data: Blob | BufferSource | string): Promise<void>;
  close(): Promise<void>;
}

interface SaveFileHandleLike {
  createWritable(): Promise<SaveFileWritableStreamLike>;
}

interface WindowWithSaveFilePicker extends Window {
  showSaveFilePicker?: (options?: {
    readonly suggestedName?: string;
    readonly types?: readonly {
      readonly description?: string;
      readonly accept: Readonly<Record<string, readonly string[]>>;
    }[];
  }) => Promise<SaveFileHandleLike>;
}

export function isAbortDomError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError";
}

export function isNotAllowedDomError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "NotAllowedError";
}

export function pickLocalFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.className = "hidden";
    document.body.appendChild(input);

    let settled = false;
    const finish = (file: File | null): void => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };

    input.addEventListener(
      "change",
      () => {
        finish(input.files?.[0] ?? null);
      },
      { once: true }
    );
    input.addEventListener(
      "cancel",
      () => {
        finish(null);
      },
      { once: true }
    );

    input.click();
  });
}

export function downloadBlobWithTtl(
  blob: Blob,
  fileName: string,
  revokeTtlMs = BACKUP_LIMITS.DOWNLOAD_BLOB_REVOKE_TTL_MS
): void {
  const ttl = Math.max(BACKUP_LIMITS.DOWNLOAD_BLOB_REVOKE_TTL_MS, revokeTtlMs);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.className = "hidden";
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    anchor.remove();
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke race in headless test teardown
    }
  }, ttl);
}

function canNativeShareSingleFile(file: File): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.share !== "function" ||
    typeof navigator.canShare !== "function"
  ) {
    return false;
  }
  try {
    return Boolean(navigator.canShare({ files: [file] }));
  } catch {
    return false;
  }
}

export function canNativeShareFile(
  mimeType = "application/pdf",
  fileName = "downlock-probe.pdf"
): boolean {
  if (typeof File !== "function") return false;
  try {
    const probe = new File(["0"], fileName, {
      type: mimeType || "application/octet-stream"
    });
    return canNativeShareSingleFile(probe);
  } catch {
    return false;
  }
}

async function tryImmediateNativeShare(
  file: File,
  shareTitle: string,
  shareText?: string
): Promise<"shared" | "cancelled" | "needs_gesture" | "failed"> {
  try {
    await navigator.share({
      title: shareTitle,
      ...(shareText ? { text: shareText } : {}),
      files: [file]
    });
    return "shared";
  } catch (err: unknown) {
    if (isAbortDomError(err)) return "cancelled";
    if (isNotAllowedDomError(err)) return "needs_gesture";
    return "failed";
  }
}

export function openSynchronousShareNowModal(params: {
  readonly file: File;
  readonly blob: Blob;
  readonly fileName: string;
  readonly shareTitle: string;
  readonly shareText?: string;
}): Promise<FileShareResult> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: FileShareResult, closeFn?: () => void): void => {
      if (settled) return;
      settled = true;
      closeFn?.();
      resolve(res);
    };

    openCustomModal({
      id: "safari-share-now-modal",
      title: "READY TO SAVE",
      size: "sm",
      closeOnBackdrop: false,
      onClose: () => finish({ outcome: "cancelled" }),
      render: (bodyEl, handle) => {
        const msg = document.createElement("div");
        msg.className = "modal-message";
        setNonDanglingText(
          msg,
          `${params.fileName.toUpperCase()} (${formatByteSize(params.blob.size)}) IS READY. TAP SHARE NOW TO SAVE TO FILES OR SHARE.`
        );

        const actions = document.createElement("div");
        actions.className = "modal-actions";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.id = "btn-share-now-cancel";
        cancelBtn.className = "btn-secondary";
        cancelBtn.textContent = "CANCEL";
        cancelBtn.addEventListener("click", () =>
          finish({ outcome: "cancelled" }, handle.close)
        );

        const shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.id = "btn-share-now-confirm";
        shareBtn.className = "btn-primary";
        shareBtn.textContent = "SHARE NOW";
        shareBtn.addEventListener("click", () => {
          shareBtn.disabled = true;
          void (async () => {
            const attempt = await tryImmediateNativeShare(
              params.file,
              params.shareTitle,
              params.shareText
            );
            if (attempt === "shared") {
              finish({ outcome: "shared" }, handle.close);
              return;
            }
            if (attempt === "cancelled") {
              finish({ outcome: "cancelled" }, handle.close);
              return;
            }
            downloadBlobWithTtl(params.blob, params.fileName);
            finish({ outcome: "downloaded" }, handle.close);
          })();
        });

        actions.append(cancelBtn, shareBtn);
        bodyEl.append(msg, actions);
      }
    });
  });
}

export async function shareOrDownloadGeneratedFile(options: {
  readonly blob: Blob;
  readonly fileName: string;
  readonly shareTitle: string;
  readonly shareText?: string;
  readonly gestureStartedAtMs?: number;
  readonly preferSaveFilePicker?: boolean;
}): Promise<FileShareResult> {
  const platform = detectDevicePlatform();
  const mimeType = options.blob.type || "application/octet-stream";
  const file = new File([options.blob], options.fileName, { type: mimeType });
  const isAppleTouch = platform.isIos || platform.isIpad;

  if (isAppleTouch && canNativeShareSingleFile(file)) {
    const elapsedMs =
      typeof options.gestureStartedAtMs === "number"
        ? Math.max(0, Date.now() - options.gestureStartedAtMs)
        : 0;

    if (elapsedMs < BACKUP_LIMITS.SAFARI_GESTURE_FRESH_MS) {
      const immediate = await tryImmediateNativeShare(
        file,
        options.shareTitle,
        options.shareText
      );
      if (immediate === "shared") return { outcome: "shared" };
      if (immediate === "cancelled") return { outcome: "cancelled" };
      if (immediate === "needs_gesture") {
        return openSynchronousShareNowModal({
          file,
          blob: options.blob,
          fileName: options.fileName,
          shareTitle: options.shareTitle,
          ...(options.shareText ? { shareText: options.shareText } : {})
        });
      }
    } else {
      return openSynchronousShareNowModal({
        file,
        blob: options.blob,
        fileName: options.fileName,
        shareTitle: options.shareTitle,
        ...(options.shareText ? { shareText: options.shareText } : {})
      });
    }
  }

  const isAutomatedWebdriver =
    typeof navigator !== "undefined" && navigator.webdriver === true;

  if (
    !isAppleTouch &&
    !isAutomatedWebdriver &&
    options.preferSaveFilePicker !== false &&
    typeof window !== "undefined"
  ) {
    const picker = (window as WindowWithSaveFilePicker).showSaveFilePicker;
    if (typeof picker === "function") {
      try {
        const ext = options.fileName.includes(".")
          ? `.${options.fileName.split(".").pop()!.toLowerCase()}`
          : ".bin";
        const handle = await picker({
          suggestedName: options.fileName,
          types: [
            {
              description: options.shareTitle,
              accept: { [mimeType]: [ext] }
            }
          ]
        });
        const writable = await handle.createWritable();
        await writable.write(options.blob);
        await writable.close();
        return { outcome: "downloaded" };
      } catch (err: unknown) {
        if (isAbortDomError(err)) {
          return { outcome: "cancelled" };
        }
        // Non-abort picker failure (e.g., corporate browser policy) falls back to <a download>
      }
    }
  }

  downloadBlobWithTtl(options.blob, options.fileName);
  return { outcome: "downloaded" };
}
