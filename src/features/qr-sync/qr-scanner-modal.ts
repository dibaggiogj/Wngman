import jsQR from "jsqr";
import {
  ensurePhoneBookLoaded,
  ensureQuickLinksLoaded
} from "@entities/docs/phone-links";
import {
  decodeCustomCalcQrPayload,
  isCustomCalcQrText,
  openImportFormulaPreviewModal
} from "@features/qr-sync/qr-calc";
import { openDecodedQrCollisionModal } from "@features/qr-sync/qr-pack-collision";
import {
  decodeAndApplyQrPayload,
  redeemScannedCrewQrOnline,
  type DecodedQrResult
} from "@features/qr-sync/qr-payloads";
import {
  decodePhoneOrLinksQrPayload,
  isPhoneOrLinksQrText,
  openPhoneOrLinksQrPreviewModal
} from "@features/qr-sync/qr-phone-links";
import {
  openExternalZipUrlConfirmModal,
  parseSafeLibraryZipUrl
} from "@features/qr-sync/qr-zip-url";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { onAppEvent } from "@shared/lib/events";
import { createTorchToggleController } from "@shared/lib/torch";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { pickLocalFile } from "@shared/ui/file-share";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

interface BarcodeDetectorResultLike {
  readonly rawValue?: string;
}
interface BarcodeDetectorLike {
  detect(
    source: ImageBitmapSource
  ): Promise<readonly BarcodeDetectorResultLike[]>;
}
interface BarcodeDetectorCtorLike {
  new (options?: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<readonly string[]>;
}

export interface QrScannerModalOptions {
  readonly title?: string;
  readonly expectedKind?: "crew_unlock" | "any";
  readonly onDecoded?: (result: Extract<DecodedQrResult, { ok: true }>) => void;
}

function stopCameraTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      /* Ignore already-stopped track errors */
    }
  }
}

function decodeScaledJsQrSource(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxSide: number,
  canvas = document.createElement("canvas"),
  ctx = canvas.getContext("2d", { willReadFrequently: true })
): string | null {
  if (!ctx) return null;
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH, 1));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  canvas.width = w;
  canvas.height = h;
  ctx.drawImage(source, 0, 0, w, h);
  const hit = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, {
    inversionAttempts: "attemptBoth"
  });
  return hit?.data ? hit.data.trim() : null;
}

async function createNativeBarcodeDetector(): Promise<BarcodeDetectorLike | null> {
  if (typeof window === "undefined" || !("BarcodeDetector" in window)) {
    return null;
  }
  try {
    const Ctor = (window as Window & { BarcodeDetector?: BarcodeDetectorCtorLike })
      .BarcodeDetector;
    if (!Ctor) return null;
    if (typeof Ctor.getSupportedFormats === "function") {
      const supported = await Ctor.getSupportedFormats();
      if (!supported.includes("qr_code")) return null;
    }
    return new Ctor({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

export async function decodeQrTextFromImageData(
  imageData: ImageData
): Promise<string | null> {
  const hit = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: "attemptBoth"
  });
  return hit?.data ? hit.data.trim() : null;
}

async function decodeQrFromPhotoFile(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    return decodeScaledJsQrSource(bitmap, bitmap.width, bitmap.height, 1600);
  } finally {
    bitmap.close();
  }
}

export function openQrScannerModal(options: QrScannerModalOptions = {}): void {
  let stream: MediaStream | null = null;
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let handlingDecode = false;
  const torchCtrl = createTorchToggleController(
    "btn-secondary btn-icon-sq qr-torch-btn"
  );

  let workCanvasRef: HTMLCanvasElement | null = null;
  const stopAllAsync = async (): Promise<void> => {
    stopped = true;
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    if (workCanvasRef) {
      workCanvasRef.width = 0;
      workCanvasRef.height = 0;
    }
    const currentStream = stream;
    stream = null;
    try {
      await torchCtrl.reset();
    } finally {
      stopCameraTracks(currentStream);
    }
  };
  const stopAllSyncOrSettle = (): void => {
    void stopAllAsync();
  };

  let closeModalRef: (() => void) | null = null;
  const onVisChange = (): void => {
    if (document.visibilityState === "hidden") {
      stopAllSyncOrSettle();
      closeModalRef?.();
    }
  };
  document.addEventListener("visibilitychange", onVisChange);
  const unsubNav = onAppEvent("navigate", () => {
    stopAllSyncOrSettle();
    closeModalRef?.();
  });

  openCustomModal({
    title: options.title ?? "SCAN DOWNLOCK HUD QR CODE",
    size: "md",
    closeOnBackdrop: true,
    onClose: () => {
      document.removeEventListener("visibilitychange", onVisChange);
      unsubNav();
      stopAllSyncOrSettle();
    },
    render: (bodyEl, handle) => {
      closeModalRef = handle.close;
      const layout = createDomEl("div", "qr-scan-layout");
      const stage = createDomEl("div", "qr-scan-stage");
      const video = createDomEl("video", "qr-scan-video");
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "true");
      stage.append(
        video,
        createDomEl("div", "qr-scan-reticle"),
        torchCtrl.buttonEl
      );

      const statusEl = createDomEl("div", "muted qr-scan-caption sentence-case");
      const setScanCaption = (msg: string): void => {
        setNonDanglingText(statusEl, msg);
      };
      setScanCaption("Starting rear camera...");

      const actions = createDomEl("div", "modal-actions qr-scanner-actions");
      actions.dataset.singleRow = "true";

      const photoScanBtn = createDomBtn("btn-secondary", "SCAN FROM PHOTO");
      const closeBtn = createDomBtn("btn-secondary", "CLOSE", handle.close);

      let lastRejectedRaw = "";
      let lastRejectedAt = 0;

      const finishScan = async (afterClose: () => void): Promise<void> => {
        await stopAllAsync();
        handle.close();
        afterClose();
      };

      const applyRawText = async (rawValue: string): Promise<void> => {
        if (handlingDecode) return;
        const trimmedVal = rawValue.trim();
        if (
          !trimmedVal ||
          (trimmedVal === lastRejectedRaw &&
            Date.now() - lastRejectedAt < 1_800)
        ) {
          return;
        }
        const rejectScan = (errMsg: string, toastMsg = errMsg): void => {
          lastRejectedRaw = trimmedVal;
          lastRejectedAt = Date.now();
          handlingDecode = false;
          setScanCaption(errMsg);
          showToast(toastMsg, "error");
        };

        if (
          options.expectedKind === "crew_unlock" &&
          !trimmedVal.startsWith("DLCREW1:")
        ) {
          rejectScan("Scan a Crew Access QR code.", "NOT A CREW ACCESS QR");
          return;
        }

        handlingDecode = true;

        if (trimmedVal.startsWith("DLCREW1:")) {
          const onlineRes = await redeemScannedCrewQrOnline(trimmedVal);
          if (!onlineRes.ok) {
            lastRejectedRaw = trimmedVal;
            lastRejectedAt = Date.now();
            handlingDecode = false;
            if (!onlineRes.cancelled && onlineRes.error) {
              setScanCaption(onlineRes.error);
              showToast(onlineRes.error, "error");
            }
            return;
          }
          await finishScan(() => {
            showToast(onlineRes.title, "success");
            options.onDecoded?.({
              ok: true,
              kind: "crew_unlock",
              title: onlineRes.title
            });
          });
          return;
        }

        if (options.expectedKind !== "crew_unlock") {
          const zipUrlCheck = parseSafeLibraryZipUrl(trimmedVal);
          if (zipUrlCheck.kind === "valid_zip_url") {
            await finishScan(() => openExternalZipUrlConfirmModal(zipUrlCheck));
            return;
          }
          if (zipUrlCheck.kind === "rejected_url") {
            rejectScan(zipUrlCheck.error);
            return;
          }
          if (isCustomCalcQrText(trimmedVal)) {
            const calcRes = decodeCustomCalcQrPayload(trimmedVal);
            if (!calcRes.ok) {
              rejectScan(calcRes.error);
              return;
            }
            await finishScan(() => {
              void openImportFormulaPreviewModal(calcRes.draft);
            });
            return;
          }
          if (isPhoneOrLinksQrText(trimmedVal)) {
            const plRes = decodePhoneOrLinksQrPayload(trimmedVal, "any");
            if (!plRes.ok) {
              rejectScan(plRes.error);
              return;
            }
            await Promise.all([
              ensurePhoneBookLoaded(),
              ensureQuickLinksLoaded()
            ]);
            await finishScan(() => openPhoneOrLinksQrPreviewModal(plRes.payload));
            return;
          }
        }

        const decoded = await decodeAndApplyQrPayload(trimmedVal);
        if (!decoded.ok) {
          if (decoded.packCollision && options.expectedKind !== "crew_unlock") {
            await finishScan(() =>
              openDecodedQrCollisionModal({
                ...(decoded.collisionKindLabel
                  ? { kindLabel: decoded.collisionKindLabel }
                  : {}),
                ...(decoded.collisionSummary
                  ? { itemSummary: decoded.collisionSummary }
                  : {}),
                applyPersonalCopy: async () => {
                  const res = await decodeAndApplyQrPayload(trimmedVal, {
                    onPackCollision: "save_personal_copy"
                  });
                  if (res.ok) options.onDecoded?.(res);
                  return res;
                }
              })
            );
            return;
          }
          rejectScan(decoded.error);
          return;
        }
        if (
          options.expectedKind === "crew_unlock" &&
          decoded.kind !== "crew_unlock"
        ) {
          rejectScan("Scan a Crew Access QR code.", "NOT A CREW ACCESS QR");
          return;
        }
        await finishScan(() => {
          showToast(`IMPORTED: ${decoded.title}`, "success");
          options.onDecoded?.(decoded);
        });
      };

      photoScanBtn.addEventListener("click", () => {
        void (async () => {
          const file = await pickLocalFile("image/*");
          if (!file || stopped) return;
          setScanCaption("Analyzing photo for QR...");
          try {
            const raw = await decodeQrFromPhotoFile(file);
            if (stopped) return;
            if (!raw) {
              setScanCaption("No QR code detected in photo.");
              showToast("NO QR CODE FOUND IN PHOTO", "error");
              return;
            }
            await applyRawText(raw);
          } catch {
            if (stopped) return;
            recordDiagnosticError("QR", "PHOTO_DECODE_FAILED");
            showToast("COULD NOT READ PHOTO", "error");
          }
        })();
      });

      // Blind-Reach Spatial Polarity: 1fr 1fr [ CLOSE ] | [ SCAN FROM PHOTO ]
      layout.append(stage, statusEl);
      actions.append(closeBtn, photoScanBtn);
      bodyEl.append(layout, actions);

      const workCanvas = document.createElement("canvas");
      workCanvasRef = workCanvas;
      const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });

      void (async () => {
        const nativeDetector = await createNativeBarcodeDetector();
        if (
          typeof navigator === "undefined" ||
          !navigator.mediaDevices ||
          typeof navigator.mediaDevices.getUserMedia !== "function"
        ) {
          setScanCaption("Live camera unavailable — use Scan from Photo.");
          return;
        }

        try {
          const media = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: "environment" },
              width: { ideal: 1920 },
              height: { ideal: 1080 }
            }
          });
          if (stopped || !stage.isConnected) {
            stopCameraTracks(media);
            return;
          }
          stream = media;
          video.srcObject = media;
          torchCtrl.attachStream(media);
          await video.play().catch(() => {});
          setScanCaption("Align QR code inside the amber frame.");

          const tick = async (): Promise<void> => {
            if (stopped) return;
            if (
              !handlingDecode &&
              video.readyState >= 2 &&
              video.videoWidth > 0 &&
              video.videoHeight > 0
            ) {
              let frameDetected = false;
              if (nativeDetector) {
                try {
                  const codes = await nativeDetector.detect(video);
                  const val = codes[0]?.rawValue?.trim();
                  if (val) {
                    frameDetected = true;
                    await applyRawText(val);
                  }
                } catch {
                  // Fall back to jsQR below if native BarcodeDetector.detect throws
                }
              }
              if (!frameDetected && !stopped && !handlingDecode && workCtx) {
                try {
                  const hit = decodeScaledJsQrSource(
                    video,
                    video.videoWidth,
                    video.videoHeight,
                    1024,
                    workCanvas,
                    workCtx
                  );
                  if (hit) await applyRawText(hit);
                } catch {
                  // Continue scanning next frame
                }
              }
            }
            if (!stopped) {
              scanTimer = setTimeout(() => {
                void tick();
              }, 175);
            }
          };
          void tick();
        } catch {
          recordDiagnosticError("QR", "CAMERA_PERMISSION_DENIED");
          setScanCaption(
            "Camera access blocked — tap Scan from Photo or check permissions on Profile."
          );
        }
      })();
    }
  });
}
