import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { onAppEvent } from "@shared/lib/events";
import {
  encodeCanvasToImageBlob,
  releaseOffscreenCanvas
} from "@shared/lib/media-file";
import { createTorchToggleController } from "@shared/lib/torch";
import { isQuotaExceededError } from "@shared/storage/opfs";
import { pickLocalFile } from "@shared/ui/file-share";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export interface CapturedPhotoResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
}

export interface FullscreenCameraOptions {
  readonly maxDimensionPx?: number;
  readonly onCapture: (photo: CapturedPhotoResult) => Promise<void> | void;
}

export interface WalletScannerOptions {
  readonly sideLabel: "FRONT" | "BACK";
  readonly cardLabel?: string;
  readonly onCapture: (photo: CapturedPhotoResult) => Promise<void> | void;
}

const WALLET_ASPECT_RATIO = 1.586;

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track exceptions
    }
  }
}

async function decodeImageFileToPhoto(
  file: File,
  maxDim: number,
  cropWalletAspect: boolean
): Promise<CapturedPhotoResult> {
  const bitmap =
    typeof createImageBitmap === "function"
      ? await createImageBitmap(file)
      : await new Promise<HTMLImageElement>((resolve, reject) => {
          const url = URL.createObjectURL(file);
          const img = new Image();
          img.onload = (): void => {
            URL.revokeObjectURL(url);
            resolve(img);
          };
          img.onerror = (): void => {
            URL.revokeObjectURL(url);
            reject(new Error("IMAGE_LOAD_FAILED"));
          };
          img.src = url;
        });

  const srcW = bitmap.width;
  const srcH = bitmap.height;

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;

  if (cropWalletAspect && srcW > 0 && srcH > 0) {
    const currentAspect = srcW / srcH;
    if (currentAspect > WALLET_ASPECT_RATIO) {
      sw = Math.round(srcH * WALLET_ASPECT_RATIO);
      sx = Math.round((srcW - sw) / 2);
    } else {
      sh = Math.round(srcW / WALLET_ASPECT_RATIO);
      sy = Math.round((srcH - sh) / 2);
    }
  }

  const scale = Math.min(1, maxDim / Math.max(sw, sh, 1));
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  try {
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("CANVAS_2D_UNAVAILABLE");
    }
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, outH);
    const { blob, mimeType } = await encodeCanvasToImageBlob(canvas);
    return { blob, width: outW, height: outH, mimeType };
  } finally {
    if ("close" in bitmap && typeof bitmap.close === "function") {
      bitmap.close();
    }
    releaseOffscreenCanvas(canvas);
  }
}

async function pickAndDecodeFallbackPhoto(
  maxDim: number,
  cropWalletAspect: boolean,
  onCapture: (photo: CapturedPhotoResult) => Promise<void> | void
): Promise<boolean> {
  const file = await pickLocalFile("image/*");
  if (!file) return false;
  try {
    const result = await decodeImageFileToPhoto(file, maxDim, cropWalletAspect);
    await onCapture(result);
    return true;
  } catch (err: unknown) {
    if (isQuotaExceededError(err)) {
      recordDiagnosticError("CAMERA", "QUOTA_EXCEEDED");
      showToast(
        "DEVICE STORAGE FULL — EXPORT BACKUP OR CLEAR OLD MEDIA",
        "error"
      );
    } else {
      recordDiagnosticError("CAMERA", "FALLBACK_DECODE_ERR");
      showToast("COULD NOT PROCESS PHOTO", "error");
    }
    return false;
  }
}

async function captureVideoFrame(
  video: HTMLVideoElement,
  guideEl: HTMLElement | null,
  maxDim: number
): Promise<CapturedPhotoResult> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) {
    throw new Error("CAMERA_FRAME_NOT_READY");
  }

  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;

  if (guideEl) {
    const vRect = video.getBoundingClientRect();
    const gRect = guideEl.getBoundingClientRect();
    if (vRect.width > 0 && vRect.height > 0 && gRect.width > 0 && gRect.height > 0) {
      const coverScale = Math.max(vRect.width / vw, vRect.height / vh);
      const renderedW = vw * coverScale;
      const renderedH = vh * coverScale;
      const offsetX = (renderedW - vRect.width) / 2;
      const offsetY = (renderedH - vRect.height) / 2;

      const relX = gRect.left - vRect.left + offsetX;
      const relY = gRect.top - vRect.top + offsetY;

      sx = Math.max(0, Math.round(relX / coverScale));
      sy = Math.max(0, Math.round(relY / coverScale));
      sw = Math.min(vw - sx, Math.round(gRect.width / coverScale));
      sh = Math.min(vh - sy, Math.round(gRect.height / coverScale));
    }
  }

  const scale = Math.min(1, maxDim / Math.max(sw, sh, 1));
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  try {
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("CANVAS_2D_UNAVAILABLE");
    }
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);
    const { blob, mimeType } = await encodeCanvasToImageBlob(canvas);
    return { blob, width: outW, height: outH, mimeType };
  } finally {
    releaseOffscreenCanvas(canvas);
  }
}

function launchCameraViewfinder(params: {
  readonly maxDim: number;
  readonly walletSideLabel?: "FRONT" | "BACK";
  readonly walletCardLabel?: string;
  readonly onCapture: (photo: CapturedPhotoResult) => Promise<void> | void;
}): void {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    void pickAndDecodeFallbackPhoto(
      params.maxDim,
      Boolean(params.walletSideLabel),
      params.onCapture
    );
    return;
  }

  let activeStream: MediaStream | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let capturing = false;
  let closed = false;
  const torchCtrl = createTorchToggleController("cam-torch-btn");

  const cleanupHardware = (): void => {
    const streamToStop = activeStream;
    activeStream = null;
    if (videoEl) {
      videoEl.srcObject = null;
    }
    void torchCtrl.reset().finally(() => {
      stopMediaStream(streamToStop);
    });
  };

  let modalRefClose: (() => void) | null = null;
  const onVisChange = (): void => {
    if (document.visibilityState === "hidden") {
      cleanupHardware();
      modalRefClose?.();
    }
  };

  document.addEventListener("visibilitychange", onVisChange);
  const unsubNav = onAppEvent("navigate", () => {
    cleanupHardware();
    modalRefClose?.();
  });

  openCustomModal({
    size: "fullscreen",
    hideHeader: true,
    closeOnBackdrop: false,
    onClose: () => {
      closed = true;
      document.removeEventListener("visibilitychange", onVisChange);
      unsubNav();
      cleanupHardware();
    },
    render: (bodyEl, handle) => {
      modalRefClose = handle.close;

      const stage = document.createElement("div");
      stage.className = params.walletSideLabel
        ? "wallet-scan-stage"
        : "cam-stage";

      const video = document.createElement("video");
      video.className = "cam-video";
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "true");
      videoEl = video;
      stage.appendChild(video);

      let guideEl: HTMLElement | null = null;
      if (params.walletSideLabel) {
        guideEl = document.createElement("div");
        guideEl.className = "wallet-scan-guide";
        const tag = document.createElement("span");
        tag.className = "wallet-scan-guide-tag";
        const cardTitle = (params.walletCardLabel || "RUN / TAXI")
          .trim()
          .toUpperCase();
        tag.textContent = `ALIGN ${cardTitle} CARD — ${params.walletSideLabel}`;
        guideEl.appendChild(tag);
        stage.appendChild(guideEl);
      }

      const controls = document.createElement("div");
      controls.className = "cam-controls-rail";

      const shutterBtn = document.createElement("button");
      shutterBtn.type = "button";
      shutterBtn.className = "cam-shutter-btn";
      shutterBtn.setAttribute("aria-label", "CAPTURE PHOTO");

      const chooseBtn = document.createElement("button");
      chooseBtn.type = "button";
      chooseBtn.id = "btn-camera-choose-photo";
      chooseBtn.className = "btn-primary hidden";
      chooseBtn.textContent = "CHOOSE PHOTO";

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cam-close-btn";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);

      chooseBtn.addEventListener("click", () => {
        if (capturing) return;
        capturing = true;
        chooseBtn.disabled = true;
        void pickAndDecodeFallbackPhoto(
          params.maxDim,
          Boolean(params.walletSideLabel),
          async (photo) => {
            handle.close();
            await params.onCapture(photo);
          }
        ).finally(() => {
          capturing = false;
          chooseBtn.disabled = false;
        });
      });

      shutterBtn.addEventListener("click", () => {
        if (capturing) return;
        capturing = true;
        shutterBtn.disabled = true;

        void (async () => {
          let captured: CapturedPhotoResult;
          try {
            captured = await captureVideoFrame(video, guideEl, params.maxDim);
          } catch {
            capturing = false;
            shutterBtn.disabled = false;
            showToast("WAIT FOR CAMERA PREVIEW TO FOCUS", "error");
            return;
          }

          try {
            await params.onCapture(captured);
            cleanupHardware();
            handle.close();
          } catch (saveErr: unknown) {
            capturing = false;
            shutterBtn.disabled = false;
            if (isQuotaExceededError(saveErr)) {
              recordDiagnosticError("CAMERA", "QUOTA_EXCEEDED");
              showToast(
                "DEVICE STORAGE FULL — EXPORT BACKUP OR CLEAR OLD MEDIA",
                "error"
              );
            } else {
              recordDiagnosticError("CAMERA", "PHOTO_SAVE_FAILED");
              showToast("COULD NOT SAVE PHOTO ON THIS DEVICE", "error");
            }
          }
        })();
      });

      controls.append(torchCtrl.buttonEl, shutterBtn, chooseBtn, closeBtn);
      stage.appendChild(controls);
      bodyEl.appendChild(stage);

      void (async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: "environment" },
              width: { ideal: 1920 },
              height: { ideal: 1080 }
            }
          });
          if (closed || !stage.isConnected) {
            stopMediaStream(stream);
            return;
          }
          activeStream = stream;
          video.srcObject = stream;
          torchCtrl.attachStream(stream);
          await video.play().catch(() => {});
        } catch {
          if (closed || !stage.isConnected) return;
          recordDiagnosticError("CAMERA", "GET_USER_MEDIA_DENIED");
          shutterBtn.classList.add("hidden");
          chooseBtn.classList.remove("hidden");
          video.classList.add("hidden");
          guideEl?.classList.add("hidden");

          const deniedCard = document.createElement("div");
          deniedCard.className = "empty-note";
          deniedCard.style.maxWidth = "420px";
          deniedCard.style.margin = "auto";
          setNonDanglingText(
            deniedCard,
            "LIVE CAMERA ACCESS BLOCKED — TAP CHOOSE PHOTO BELOW OR ENABLE CAMERA IN BROWSER / IPADOS SETTINGS."
          );
          stage.insertBefore(deniedCard, controls);
        }
      })();
    }
  });
}

export function openFullscreenCameraModal(
  options: FullscreenCameraOptions
): void {
  launchCameraViewfinder({
    maxDim: options.maxDimensionPx ?? 1920,
    onCapture: options.onCapture
  });
}

export function openWalletCardScannerModal(
  options: WalletScannerOptions
): void {
  launchCameraViewfinder({
    maxDim: 1280,
    walletSideLabel: options.sideLabel,
    ...(options.cardLabel ? { walletCardLabel: options.cardLabel } : {}),
    onCapture: options.onCapture
  });
}
