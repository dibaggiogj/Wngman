import jsQR from "jsqr";
import type { LocalDocumentMeta } from "@entities/docs/store";
import type { LotoConfigRecord } from "@entities/loto-config/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import {
  decodeAndApplyQrPayload,
  encodeCrewInviteQrPayload,
  encodeDocCardQrPayload,
  encodeLotoConfigQrPayload,
  encodeTaskQrPayload,
  getUtf8ByteLength,
  type DecodedQrResult
} from "@features/qr-sync/qr-payloads";
import { LIMITS } from "@shared/config/constants";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

interface BarcodeDetectorResultLike {
  readonly rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<readonly BarcodeDetectorResultLike[]>;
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
      // Ignore already-stopped track errors
    }
  }
}

export async function shareJsonFallbackFile(
  fileBaseName: string,
  payloadObj: unknown
): Promise<void> {
  const safeBase =
    fileBaseName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "wngman-item";
  const fileName = `${safeBase}.json`;
  const jsonText = JSON.stringify(payloadObj, null, 2);
  const file = new File([jsonText], fileName, { type: "application/json" });

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  ) {
    try {
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ title: fileBaseName, files: [file] });
        return;
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
    }
  }

  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 1_200);
  showToast(`EXPORTED ${fileName.toUpperCase()}`, "success");
}

export function openQrShareCodeModal(options: {
  readonly title: string;
  readonly qrText: string;
  readonly subtitle?: string;
  readonly allowSavePng?: boolean;
}): boolean {
  let renderedOk = true;

  openCustomModal({
    title: options.title,
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const canvasWrap = document.createElement("div");
      canvasWrap.className = "qr-canvas-wrap";

      const canvas = document.createElement("canvas");
      canvasWrap.appendChild(canvas);

      try {
        renderQrToCanvas(options.qrText, canvas, 300);
      } catch {
        renderedOk = false;
        handle.close();
        return;
      }

      bodyEl.appendChild(canvasWrap);

      if (options.subtitle) {
        const subEl = document.createElement("div");
        subEl.className = "muted";
        subEl.style.fontSize = "0.75rem";
        subEl.style.fontWeight = "800";
        subEl.style.textAlign = "center";
        subEl.textContent = options.subtitle;
        bodyEl.appendChild(subEl);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      if (options.allowSavePng !== false) {
        const savePngBtn = document.createElement("button");
        savePngBtn.type = "button";
        savePngBtn.className = "btn-secondary";
        savePngBtn.textContent = "SAVE QR PNG";
        savePngBtn.addEventListener("click", () => {
          canvas.toBlob((blob) => {
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${options.title
              .toLowerCase()
              .replace(/[^a-z0-9_-]+/g, "-")
              .slice(0, 40)}-qr.png`;
            document.body.appendChild(a);
            a.click();
            setTimeout(() => {
              a.remove();
              URL.revokeObjectURL(url);
            }, 1_200);
            showToast("SAVED QR PNG FOR PRINTING / SHARING", "success");
          }, "image/png");
        });
        actions.appendChild(savePngBtn);
      }

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-primary";
      closeBtn.textContent = "DONE";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);

      bodyEl.appendChild(actions);
    }
  });

  return renderedOk;
}

export async function shareTaskTemplateViaQrOrFile(
  task: TaskTemplateRecord
): Promise<void> {
  const qrPayload = encodeTaskQrPayload(task);
  if (getUtf8ByteLength(qrPayload) <= LIMITS.QR_CARD_MAX_BYTES) {
    const ok = openQrShareCodeModal({
      title: task.title,
      qrText: qrPayload,
      subtitle: "SCAN WITH ANOTHER MX WNGMAN DEVICE TO IMPORT THIS TASK"
    });
    if (ok) return;
  }
  showToast("LARGE TASK TEMPLATE — SHARING AS .JSON FILE", "info");
  await shareJsonFallbackFile(task.title, task);
}

export async function shareQuickRefCardViaQrOrFile(
  doc: LocalDocumentMeta
): Promise<void> {
  const qrPayload = encodeDocCardQrPayload(doc);
  if (getUtf8ByteLength(qrPayload) <= LIMITS.QR_CARD_MAX_BYTES) {
    const ok = openQrShareCodeModal({
      title: doc.title,
      qrText: qrPayload,
      subtitle: "SCAN WITH ANOTHER MX WNGMAN DEVICE TO SAVE THIS QUICK REF CARD"
    });
    if (ok) return;
  }
  await shareJsonFallbackFile(doc.title, {
    kind: "wngman_card_v2",
    doc
  });
}

export async function shareLotoConfigViaQrOrFile(
  config: LotoConfigRecord
): Promise<void> {
  const qrPayload = encodeLotoConfigQrPayload(config);
  if (getUtf8ByteLength(qrPayload) <= LIMITS.QR_CARD_MAX_BYTES) {
    const ok = openQrShareCodeModal({
      title: "SHARE LOTO & DOOR CONFIG",
      qrText: qrPayload,
      subtitle: "SCAN TO MERGE CUSTOM LOTO ITEMS & FLEET COWL/DOOR CARDS"
    });
    if (ok) return;
  }
  await shareJsonFallbackFile("wngman-loto-config", config);
}

export function openCrewInviteQrModal(
  crewToken: string,
  stationRaw: string
): void {
  const qrPayload = encodeCrewInviteQrPayload(crewToken, stationRaw);
  openQrShareCodeModal({
    title: "CREW ACCESS QR",
    qrText: qrPayload,
    subtitle: "COWORKERS CAN SCAN THIS QR (OR PRINT FOR READY ROOM) TO UNLOCK CREW COMMS"
  });
}

async function createNativeBarcodeDetector(): Promise<BarcodeDetectorLike | null> {
  if (typeof window === "undefined" || !("BarcodeDetector" in window)) {
    return null;
  }
  try {
    const Ctor = (
      window as Window & { BarcodeDetector?: BarcodeDetectorCtorLike }
    ).BarcodeDetector;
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
    const maxDim = 1200;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height, 1));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    return await decodeQrTextFromImageData(imgData);
  } finally {
    bitmap.close();
  }
}

export function openQrScannerModal(options: QrScannerModalOptions = {}): void {
  let stream: MediaStream | null = null;
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let handlingDecode = false;

  const stopAll = (): void => {
    stopped = true;
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    stopCameraTracks(stream);
    stream = null;
  };

  let closeModalRef: (() => void) | null = null;
  const onVisChange = (): void => {
    if (document.visibilityState === "hidden") {
      stopAll();
      closeModalRef?.();
    }
  };
  document.addEventListener("visibilitychange", onVisChange);

  openCustomModal({
    title: options.title ?? "SCAN WNGMAN QR CODE",
    size: "md",
    closeOnBackdrop: true,
    onClose: () => {
      document.removeEventListener("visibilitychange", onVisChange);
      stopAll();
    },
    render: (bodyEl, handle) => {
      closeModalRef = handle.close;

      const stage = document.createElement("div");
      stage.className = "qr-scan-stage";

      const video = document.createElement("video");
      video.className = "qr-scan-video";
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "true");

      const reticle = document.createElement("div");
      reticle.className = "qr-scan-reticle";

      stage.append(video, reticle);

      const statusEl = document.createElement("div");
      statusEl.className = "muted";
      statusEl.style.textAlign = "center";
      statusEl.style.fontSize = "0.78rem";
      statusEl.style.fontWeight = "800";
      statusEl.textContent = "STARTING REAR CAMERA...";

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const photoScanBtn = document.createElement("button");
      photoScanBtn.type = "button";
      photoScanBtn.className = "btn-secondary";
      photoScanBtn.textContent = "SCAN FROM PHOTO";

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-secondary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);

      const applyRawText = async (rawValue: string): Promise<void> => {
        if (handlingDecode) return;
        handlingDecode = true;
        const decoded = await decodeAndApplyQrPayload(rawValue);
        if (!decoded.ok) {
          handlingDecode = false;
          statusEl.textContent = decoded.error;
          showToast(decoded.error, "error");
          return;
        }
        if (
          options.expectedKind === "crew_unlock" &&
          decoded.kind !== "crew_unlock"
        ) {
          handlingDecode = false;
          statusEl.textContent = "SCAN A CREW ACCESS QR CODE";
          showToast("NOT A CREW ACCESS QR", "error");
          return;
        }
        stopAll();
        handle.close();
        showToast(`IMPORTED: ${decoded.title}`, "success");
        options.onDecoded?.(decoded);
      };

      photoScanBtn.addEventListener("click", () => {
        const picker = document.createElement("input");
        picker.type = "file";
        picker.accept = "image/*";
        picker.className = "hidden";
        document.body.appendChild(picker);
        picker.addEventListener(
          "change",
          () => {
            const file = picker.files?.[0];
            picker.remove();
            if (!file) return;
            void (async () => {
              statusEl.textContent = "ANALYZING PHOTO FOR QR...";
              try {
                const raw = await decodeQrFromPhotoFile(file);
                if (!raw) {
                  statusEl.textContent = "NO QR CODE DETECTED IN PHOTO";
                  showToast("NO QR CODE FOUND IN PHOTO", "error");
                  return;
                }
                await applyRawText(raw);
              } catch {
                recordDiagnosticError("QR", "PHOTO_DECODE_FAILED");
                showToast("COULD NOT READ PHOTO", "error");
              }
            })();
          },
          { once: true }
        );
        picker.click();
      });

      actions.append(photoScanBtn, closeBtn);
      bodyEl.append(stage, statusEl, actions);

      const workCanvas = document.createElement("canvas");
      const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });

      void (async () => {
        const nativeDetector = await createNativeBarcodeDetector();

        if (
          typeof navigator === "undefined" ||
          !navigator.mediaDevices ||
          typeof navigator.mediaDevices.getUserMedia !== "function"
        ) {
          statusEl.textContent = "LIVE CAMERA UNAVAILABLE — USE SCAN FROM PHOTO";
          return;
        }

        try {
          const media = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: "environment" },
              width: { ideal: 1280 },
              height: { ideal: 720 }
            }
          });
          if (stopped || !stage.isConnected) {
            stopCameraTracks(media);
            return;
          }
          stream = media;
          video.srcObject = media;
          await video.play().catch(() => {});
          statusEl.textContent = "ALIGN QR CODE INSIDE THE AMBER FRAME";

          const tick = async (): Promise<void> => {
            if (stopped || handlingDecode) return;

            if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
              try {
                if (nativeDetector) {
                  const codes = await nativeDetector.detect(video);
                  const val = codes[0]?.rawValue?.trim();
                  if (val) {
                    await applyRawText(val);
                    return;
                  }
                }

                if (workCtx) {
                  const maxScanDim = 640;
                  const scale = Math.min(
                    1,
                    maxScanDim / Math.max(video.videoWidth, video.videoHeight)
                  );
                  const sw = Math.max(1, Math.round(video.videoWidth * scale));
                  const sh = Math.max(1, Math.round(video.videoHeight * scale));
                  workCanvas.width = sw;
                  workCanvas.height = sh;
                  workCtx.drawImage(video, 0, 0, sw, sh);
                  const frame = workCtx.getImageData(0, 0, sw, sh);
                  const jsQrHit = jsQR(frame.data, sw, sh, {
                    inversionAttempts: "attemptBoth"
                  });
                  if (jsQrHit?.data) {
                    await applyRawText(jsQrHit.data);
                    return;
                  }
                }
              } catch {
                // Transient frame decode error — continue scanning next frame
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
          statusEl.textContent =
            "CAMERA ACCESS BLOCKED — TAP SCAN FROM PHOTO OR CHECK PERMISSIONS ON PROFILE";
        }
      })();
    }
  });
}
