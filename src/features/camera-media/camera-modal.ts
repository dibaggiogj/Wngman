import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { createTorchToggleController } from "@shared/lib/torch";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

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

async function canvasToOptimizedBlob(
  canvas: HTMLCanvasElement,
  quality = 0.84
): Promise<{ readonly blob: Blob; readonly mimeType: string }> {
  const tryType = (mime: string): Promise<Blob | null> =>
    new Promise((resolve) => {
      canvas.toBlob((b) => resolve(b), mime, quality);
    });

  const webpBlob = await tryType("image/webp");
  if (webpBlob && webpBlob.type === "image/webp") {
    return { blob: webpBlob, mimeType: "image/webp" };
  }

  const jpegBlob = await tryType("image/jpeg");
  if (jpegBlob) {
    return { blob: jpegBlob, mimeType: jpegBlob.type || "image/jpeg" };
  }

  throw new Error("IMAGE_ENCODE_FAILED");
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
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("CANVAS_2D_UNAVAILABLE");
  }
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, outH);

  if ("close" in bitmap && typeof bitmap.close === "function") {
    bitmap.close();
  }

  const { blob, mimeType } = await canvasToOptimizedBlob(canvas);
  return { blob, width: outW, height: outH, mimeType };
}

function triggerFallbackFilePicker(
  maxDim: number,
  cropWalletAspect: boolean,
  onCapture: (photo: CapturedPhotoResult) => Promise<void> | void
): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.setAttribute("capture", "environment");
  input.className = "hidden";
  document.body.appendChild(input);

  input.addEventListener(
    "change",
    () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      void (async () => {
        try {
          const result = await decodeImageFileToPhoto(
            file,
            maxDim,
            cropWalletAspect
          );
          await onCapture(result);
        } catch {
          recordDiagnosticError("CAMERA", "FALLBACK_DECODE_ERR");
          showToast("COULD NOT PROCESS PHOTO", "error");
        }
      })();
    },
    { once: true }
  );

  input.click();
}

function captureVideoFrame(
  video: HTMLVideoElement,
  guideEl: HTMLElement | null,
  maxDim: number
): Promise<CapturedPhotoResult> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) {
    return Promise.reject(new Error("CAMERA_FRAME_NOT_READY"));
  }

  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;

  if (guideEl) {
    const vRect = video.getBoundingClientRect();
    const gRect = guideEl.getBoundingClientRect();
    if (vRect.width > 0 && vRect.height > 0 && gRect.width > 0 && gRect.height > 0) {
      // Map object-fit: cover CSS coordinates back to intrinsic video pixels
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
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return Promise.reject(new Error("CANVAS_2D_UNAVAILABLE"));
  }

  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);
  return canvasToOptimizedBlob(canvas).then(({ blob, mimeType }) => ({
    blob,
    width: outW,
    height: outH,
    mimeType
  }));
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
    triggerFallbackFilePicker(
      params.maxDim,
      Boolean(params.walletSideLabel),
      params.onCapture
    );
    return;
  }

  let activeStream: MediaStream | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let capturing = false;
  const torchCtrl = createTorchToggleController("cam-torch-btn");

  const cleanupHardware = (): void => {
    torchCtrl.reset();
    stopMediaStream(activeStream);
    activeStream = null;
    if (videoEl) {
      videoEl.srcObject = null;
    }
  };

  let modalRefClose: (() => void) | null = null;
  const onVisChange = (): void => {
    if (document.visibilityState === "hidden") {
      cleanupHardware();
      modalRefClose?.();
    }
  };

  document.addEventListener("visibilitychange", onVisChange);

  openCustomModal({
    size: "fullscreen",
    hideHeader: true,
    closeOnBackdrop: false,
    onClose: () => {
      document.removeEventListener("visibilitychange", onVisChange);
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
        const cardTitle = (params.walletCardLabel || "RUN / TAXI").trim().toUpperCase();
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

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cam-close-btn";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);

      shutterBtn.addEventListener("click", () => {
        if (capturing) return;
        capturing = true;
        shutterBtn.disabled = true;

        void (async () => {
          try {
            const captured = await captureVideoFrame(
              video,
              guideEl,
              params.maxDim
            );
            cleanupHardware();
            handle.close();
            await params.onCapture(captured);
          } catch {
            capturing = false;
            shutterBtn.disabled = false;
            showToast("WAIT FOR CAMERA PREVIEW TO FOCUS", "error");
          }
        })();
      });

      controls.append(torchCtrl.buttonEl, shutterBtn, closeBtn);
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
          if (!stage.isConnected) {
            stopMediaStream(stream);
            return;
          }
          activeStream = stream;
          video.srcObject = stream;
          torchCtrl.attachStream(stream);
          await video.play().catch(() => {});
        } catch {
          recordDiagnosticError("CAMERA", "GET_USER_MEDIA_DENIED");
          handle.close();
          showToast("CAMERA BLOCKED — OPENING FILE PICKER", "info");
          triggerFallbackFilePicker(
            params.maxDim,
            Boolean(params.walletSideLabel),
            params.onCapture
          );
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
