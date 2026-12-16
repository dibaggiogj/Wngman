import { strToU8, zipSync } from "fflate";
import jsQR from "jsqr";
import { ensurePhoneBookLoaded, ensureQuickLinksLoaded } from "@entities/docs/phone-links";
import type { LocalDocumentMeta } from "@entities/docs/store";
import { getLotoConfig, type LotoConfigRecord } from "@entities/loto-config/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import {
  decodeCustomCalcQrPayload, isCustomCalcQrText, openImportFormulaPreviewModal, openShareFormulaQrById
} from "@features/qr-sync/qr-calc";
import { openDecodedQrCollisionModal } from "@features/qr-sync/qr-pack-collision";
import {
  decodePhoneOrLinksQrPayload, isPhoneOrLinksQrText, openPhoneOrLinksQrPreviewModal
} from "@features/qr-sync/qr-phone-links";
import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import {
  decodeAndApplyQrPayload, encodeCrewInviteQrPayload, encodeDocCardQrPayload,
  encodeLotoConfigQrPayload, encodeTaskQrPayload, extractCrewQrUnlockInfo,
  getUtf8ByteLength, redeemScannedCrewQrOnline, type DecodedQrResult
} from "@features/qr-sync/qr-payloads";
import {
  canCopyQrImageToClipboard, cleanupQrPrintSheet, copyQrCanvasImage,
  downloadQrCanvasPng, mountAndTriggerQrPrint, qrCanvasToPngFile, toQrSlug, type QrPrintMeta
} from "@features/qr-sync/qr-print";
import { openExternalZipUrlConfirmModal, parseSafeLibraryZipUrl } from "@features/qr-sync/qr-zip-url";
import { APP_VERSION, LIMITS } from "@shared/config/constants";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { onAppEvent } from "@shared/lib/events";
import { createTorchToggleController } from "@shared/lib/torch";
import { pickLocalFile, shareOrDownloadGeneratedFile } from "@shared/ui/file-share";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export {
  canCopyQrImageToClipboard, cleanupQrPrintSheet, copyQrCanvasImage,
  downloadQrCanvasPng, encodeDocCardQrPayload, encodeLotoConfigQrPayload,
  encodeTaskQrPayload, extractCrewQrUnlockInfo, openShareFormulaQrById,
  qrCanvasToPngFile, redeemScannedCrewQrOnline, renderQrToCanvas,
  type QrPrintMeta
};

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
    try { track.stop(); } catch { /* Ignore already-stopped track errors */ }
  }
}

const makeSafeSlug = (fileBaseName: string): string => toQrSlug(fileBaseName, "downlock-item");

export async function shareSingleItemLibraryZipFallback(
  fileBaseName: string,
  item:
    | { readonly kind: "task"; readonly task: TaskTemplateRecord }
    | { readonly kind: "card"; readonly doc: LocalDocumentMeta }
    | { readonly kind: "loto_config"; readonly lotoConfig: LotoConfigRecord },
  gestureStartedAtMs = Date.now()
): Promise<void> {
  const safeBase = makeSafeSlug(fileBaseName);
  const fileName = `${safeBase}.zip`;
  const manifest = {
    schema: "downlock_library_zip_v2" as const,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    folders: [],
    documents: item.kind === "card" ? [{ meta: item.doc, zipEntryPath: "" }] : [],
    tasks: item.kind === "task" ? [item.task] : [],
    lotoConfig: item.kind === "loto_config" ? item.lotoConfig : getLotoConfig()
  };
  const zipped = zipSync({
    "manifest.json": [strToU8(JSON.stringify(manifest, null, 2)), { level: 6 }]
  });
  const res = await shareOrDownloadGeneratedFile({
    blob: new Blob([zipped as BlobPart], { type: "application/zip" }),
    fileName,
    shareTitle: `DOWNLOCK HUD — ${fileBaseName.toUpperCase()}`,
    gestureStartedAtMs,
    preferSaveFilePicker: false
  });
  if (res.outcome === "downloaded") {
    showToast(`EXPORTED ${fileName.toUpperCase()} (IMPORT IN LIBRARY)`, "success");
  }
}

export function openQrShareCodeModal(options: {
  readonly id?: string;
  readonly title: string;
  readonly titlePrimary?: string;
  readonly titleSecondary?: string;
  readonly titleConnector?: string;
  readonly qrText: string;
  readonly subtitle?: string;
  readonly allowSavePng?: boolean;
  readonly alwaysShowCopyImage?: boolean;
  readonly printMeta?: QrPrintMeta;
}): boolean {
  let renderedOk = true;
  let activePrintCleanup: (() => void) | null = null;

  openCustomModal({
    ...(options.id ? { id: options.id } : {}),
    title: options.title,
    ...(options.titlePrimary && options.titleSecondary
      ? {
          titlePrimary: options.titlePrimary,
          titleSecondary: options.titleSecondary,
          ...(options.titleConnector ? { titleConnector: options.titleConnector } : {})
        }
      : {}),
    size: "sm",
    closeOnBackdrop: true,
    onClose: () => {
      activePrintCleanup?.();
      cleanupQrPrintSheet();
    },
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

      let includeBackupChk: HTMLInputElement | null = null;
      if (options.printMeta?.backupCode) {
        const chkRow = document.createElement("label");
        chkRow.className = "qr-print-code-toggle";
        includeBackupChk = document.createElement("input");
        includeBackupChk.type = "checkbox";
        includeBackupChk.checked = false;
        includeBackupChk.id = "chk-qr-print-backup-code";
        const chkSpan = document.createElement("span");
        chkSpan.textContent = "INCLUDE BACKUP TEXT CODE ON PRINTOUT";
        chkRow.append(includeBackupChk, chkSpan);
        bodyEl.appendChild(chkRow);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions qr-modal-actions";
      const mkQrBtn = (id: string | undefined, txt: string, fn: () => void): HTMLButtonElement => {
        const b = document.createElement("button");
        b.type = "button";
        if (id) b.id = id;
        b.className = "btn-secondary";
        b.textContent = txt;
        b.addEventListener("click", fn);
        return b;
      };

      actions.appendChild(
        mkQrBtn(undefined, "PRINT QR", () => {
          activePrintCleanup = mountAndTriggerQrPrint({
            qrText: options.qrText,
            title: options.title,
            ...(options.subtitle ? { subtitle: options.subtitle } : {}),
            ...(options.printMeta ? { printMeta: options.printMeta } : {}),
            includeBackupCode: Boolean(includeBackupChk?.checked)
          });
        })
      );

      if (options.alwaysShowCopyImage || canCopyQrImageToClipboard()) {
        actions.appendChild(
          mkQrBtn("btn-qr-copy-image", "COPY QR IMAGE", () => {
            void copyQrCanvasImage(canvas);
          })
        );
      }

      if (options.allowSavePng !== false) {
        actions.appendChild(
          mkQrBtn("btn-qr-save-png", "SAVE QR PNG", () => {
            downloadQrCanvasPng(canvas, options.title);
          })
        );
      }

      actions.appendChild(mkQrBtn(undefined, "DONE", handle.close));
      bodyEl.appendChild(actions);
    }
  });

  return renderedOk;
}

async function shareViaQrOrLibraryZipFallback(
  modalTitle: string,
  qrPayload: string,
  subtitle: string,
  fallbackName: string,
  fallbackSpec: Parameters<typeof shareSingleItemLibraryZipFallback>[1],
  largeToast?: string
): Promise<void> {
  const gestureStartedAtMs = Date.now();
  if (
    getUtf8ByteLength(qrPayload) <= LIMITS.QR_CARD_MAX_BYTES &&
    openQrShareCodeModal({ title: modalTitle, qrText: qrPayload, subtitle })
  ) {
    return;
  }
  if (largeToast) showToast(largeToast, "info");
  await shareSingleItemLibraryZipFallback(fallbackName, fallbackSpec, gestureStartedAtMs);
}

export function shareTaskTemplateViaQrOrFile(task: TaskTemplateRecord): Promise<void> {
  return shareViaQrOrLibraryZipFallback(
    task.title,
    encodeTaskQrPayload(task),
    "SCAN WITH ANOTHER DOWNLOCK HUD DEVICE TO IMPORT THIS TASK",
    task.title,
    { kind: "task", task },
    "LARGE TASK — SHARING AS 1-ITEM LIBRARY .ZIP"
  );
}

export function shareQuickRefCardViaQrOrFile(doc: LocalDocumentMeta): Promise<void> {
  return shareViaQrOrLibraryZipFallback(
    doc.title,
    encodeDocCardQrPayload(doc),
    "SCAN WITH ANOTHER DOWNLOCK HUD DEVICE TO SAVE THIS QUICK REF CARD",
    doc.title,
    { kind: "card", doc },
    "LARGE QUICK REF CARD — SHARING AS 1-ITEM LIBRARY .ZIP"
  );
}

export function shareLotoConfigViaQrOrFile(config: LotoConfigRecord): Promise<void> {
  return shareViaQrOrLibraryZipFallback(
    "SHARE LOTO & DOOR CONFIG",
    encodeLotoConfigQrPayload(config),
    "SCAN TO MERGE CUSTOM LOTO ITEMS, DISPLAY FORMAT & COWL/DOOR CARDS",
    "downlock-loto-config",
    { kind: "loto_config", lotoConfig: config }
  );
}

export function openCrewInviteQrModal(
  crewToken: string,
  stationRaw: string,
  adminMeta?: {
    readonly revNumber?: number;
    readonly backupCode?: string;
    readonly groupId?: string;
  }
): void {
  openQrShareCodeModal({
    title: "CREW ACCESS QR",
    qrText: encodeCrewInviteQrPayload(crewToken, stationRaw, adminMeta?.groupId),
    subtitle: "COWORKERS CAN SCAN THIS QR (OR PRINT FOR READY ROOM) TO UNLOCK CREW COMMS",
    printMeta: {
      headerTitle: "DOWNLOCK HUD — CREW ACCESS QR",
      isCrewAccessQr: true,
      ...(adminMeta?.revNumber !== undefined ? { revNumber: adminMeta.revNumber } : {}),
      ...(adminMeta?.backupCode ? { backupCode: adminMeta.backupCode } : {})
    }
  });
}

async function createNativeBarcodeDetector(): Promise<BarcodeDetectorLike | null> {
  if (typeof window === "undefined" || !("BarcodeDetector" in window)) return null;
  try {
    const Ctor = (window as Window & { BarcodeDetector?: BarcodeDetectorCtorLike }).BarcodeDetector;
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

export async function decodeQrTextFromImageData(imageData: ImageData): Promise<string | null> {
  const hit = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: "attemptBoth"
  });
  return hit?.data ? hit.data.trim() : null;
}

async function decodeQrFromPhotoFile(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height, 1));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, w, h);
    return await decodeQrTextFromImageData(ctx.getImageData(0, 0, w, h));
  } finally {
    bitmap.close();
  }
}

export function openQrScannerModal(options: QrScannerModalOptions = {}): void {
  let stream: MediaStream | null = null;
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let handlingDecode = false;
  const torchCtrl = createTorchToggleController("btn-secondary btn-icon-sq qr-torch-btn");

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
      actions.className = "modal-actions qr-scanner-actions";
      actions.dataset.singleRow = "true";

      const photoScanBtn = document.createElement("button");
      photoScanBtn.type = "button";
      photoScanBtn.className = "btn-secondary";
      photoScanBtn.textContent = "SCAN FROM PHOTO";

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-secondary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);

      let lastRejectedRaw = "";
      let lastRejectedAt = 0;

      const applyRawText = async (rawValue: string): Promise<void> => {
        if (handlingDecode) return;
        const trimmedVal = rawValue.trim();
        if (!trimmedVal) return;
        if (trimmedVal === lastRejectedRaw && Date.now() - lastRejectedAt < 1_800) {
          return;
        }
        const rejectScan = (errMsg: string, toastMsg = errMsg): void => {
          lastRejectedRaw = trimmedVal;
          lastRejectedAt = Date.now();
          handlingDecode = false;
          statusEl.textContent = errMsg;
          showToast(toastMsg, "error");
        };

        // Pre-decode prefix gate: NEVER write non-DLCREW1 payloads to IDB inside SCAN CREW QR
        if (
          options.expectedKind === "crew_unlock" &&
          !trimmedVal.startsWith("DLCREW1:")
        ) {
          rejectScan("SCAN A CREW ACCESS QR CODE", "NOT A CREW ACCESS QR");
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
              statusEl.textContent = onlineRes.error;
              showToast(onlineRes.error, "error");
            }
            return;
          }
          await stopAllAsync();
          handle.close();
          showToast(onlineRes.title, "success");
          options.onDecoded?.({
            ok: true,
            kind: "crew_unlock",
            title: onlineRes.title
          });
          return;
        }

        if (options.expectedKind !== "crew_unlock") {
          const zipUrlCheck = parseSafeLibraryZipUrl(trimmedVal);
          if (zipUrlCheck.kind === "valid_zip_url") {
            await stopAllAsync();
            handle.close();
            openExternalZipUrlConfirmModal(zipUrlCheck);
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
            await stopAllAsync();
            handle.close();
            void openImportFormulaPreviewModal(calcRes.draft);
            return;
          }
          if (isPhoneOrLinksQrText(trimmedVal)) {
            const plRes = decodePhoneOrLinksQrPayload(trimmedVal, "any");
            if (!plRes.ok) {
              rejectScan(plRes.error);
              return;
            }
            await Promise.all([ensurePhoneBookLoaded(), ensureQuickLinksLoaded()]);
            await stopAllAsync();
            handle.close();
            openPhoneOrLinksQrPreviewModal(plRes.payload);
            return;
          }
        }

        const decoded = await decodeAndApplyQrPayload(trimmedVal);
        if (!decoded.ok) {
          if (decoded.packCollision && options.expectedKind !== "crew_unlock") {
            await stopAllAsync();
            handle.close();
            openDecodedQrCollisionModal({
              ...(decoded.collisionKindLabel ? { kindLabel: decoded.collisionKindLabel } : {}),
              ...(decoded.collisionSummary ? { itemSummary: decoded.collisionSummary } : {}),
              applyPersonalCopy: async () => {
                const res = await decodeAndApplyQrPayload(trimmedVal, { onPackCollision: "save_personal_copy" });
                if (res.ok) options.onDecoded?.(res);
                return res;
              }
            });
            return;
          }
          rejectScan(decoded.error);
          return;
        }
        if (options.expectedKind === "crew_unlock" && decoded.kind !== "crew_unlock") {
          rejectScan("SCAN A CREW ACCESS QR CODE", "NOT A CREW ACCESS QR");
          return;
        }
        await stopAllAsync();
        handle.close();
        showToast(`IMPORTED: ${decoded.title}`, "success");
        options.onDecoded?.(decoded);
      };

      photoScanBtn.addEventListener("click", () => {
        void (async () => {
          const file = await pickLocalFile("image/*");
          if (!file || stopped) return;
          statusEl.textContent = "ANALYZING PHOTO FOR QR...";
          try {
            const raw = await decodeQrFromPhotoFile(file);
            if (stopped) return;
            if (!raw) {
              statusEl.textContent = "NO QR CODE DETECTED IN PHOTO";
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

      // Blind-Reach Spatial Polarity: Safe CLOSE on Left, camera actions on Right
      actions.append(closeBtn, torchCtrl.buttonEl, photoScanBtn);
      bodyEl.append(stage, statusEl, actions);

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
          statusEl.textContent = "LIVE CAMERA UNAVAILABLE — USE SCAN FROM PHOTO";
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
          statusEl.textContent = "ALIGN QR CODE INSIDE THE AMBER FRAME";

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
                  const scale = Math.min(
                    1,
                    1024 / Math.max(video.videoWidth, video.videoHeight)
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
                  }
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
          setNonDanglingText(
            statusEl,
            "CAMERA ACCESS BLOCKED — TAP SCAN FROM PHOTO OR CHECK PERMISSIONS ON PROFILE"
          );
        }
      })();
    }
  });
}
