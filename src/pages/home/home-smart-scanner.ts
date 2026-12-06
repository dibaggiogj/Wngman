import { parseOcrHomeBoard } from "@entities/loto-config/home-formats";
import { getAllHomeBoardFormats } from "@entities/loto-config/store";
import {
  decodeAssignmentQrText,
  type AssignmentRow
} from "@features/qr-sync/assignment-qr";
import { decodeQrTextFromImageData } from "@features/qr-sync/qr-modals";
import { openLearnFormatModal } from "@features/smart-ocr/learn-format-modal";
import { runLocalOcr } from "@features/smart-ocr/ocr-engine";
import {
  openSmartCameraModal,
  type SmartCameraModeOption,
  type SmartCameraRuntimeControls
} from "@features/smart-ocr/smart-camera-modal";
import { openAssignmentConfirmModal } from "@pages/home/assignment-confirm-modal";
import { showToast } from "@shared/ui/toast-modal";

async function tryDecodeQrFromBlob(blob: Blob): Promise<string | null> {
  if (typeof createImageBitmap !== "function") return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height, 1));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const hit = await decodeQrTextFromImageData(ctx.getImageData(0, 0, w, h));
    canvas.width = 0;
    canvas.height = 0;
    return hit;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export function openHomeSmartScanner(): void {
  const savedHomeFormats = getAllHomeBoardFormats();
  const modes: SmartCameraModeOption[] = [
    {
      id: "auto",
      label: "AUTO",
      enableLiveFrame: true,
      enableShutter: true,
      statusHint: "AUTO: SCAN QR LIVE OR TAP SHUTTER FOR BOARD OCR"
    },
    {
      id: "qr_only",
      label: "QR ONLY",
      enableLiveFrame: true,
      enableShutter: false,
      statusHint: "ALIGN WNGMAN ASSIGNMENT QR INSIDE FRAME"
    },
    ...savedHomeFormats.map(
      (fmt): SmartCameraModeOption => ({
        id: fmt.id,
        label: fmt.name,
        enableLiveFrame: false,
        enableShutter: true,
        statusHint: `TAP SHUTTER OR FROM PHOTO TO SCAN: ${fmt.name}`
      })
    )
  ];

  let pendingBatchId = "";
  let pendingTotalParts = 0;
  const collectedParts = new Map<number, readonly AssignmentRow[]>();
  let lastRejectedQr = "";
  let lastRejectedAt = 0;

  const handleAssignmentQrPayload = async (
    rawQr: string,
    controls: SmartCameraRuntimeControls
  ): Promise<boolean> => {
    const trimmed = rawQr.trim();
    if (!trimmed) return false;
    if (trimmed === lastRejectedQr && Date.now() - lastRejectedAt < 1_800) {
      return false;
    }

    const decoded = decodeAssignmentQrText(trimmed);
    if (!decoded.ok) {
      if (decoded.redirectToast) {
        controls.closeCamera();
        showToast(decoded.redirectToast, "info");
        return true;
      }
      lastRejectedQr = trimmed;
      lastRejectedAt = Date.now();
      controls.setStatus(decoded.error);
      showToast(decoded.error, "error");
      return false;
    }

    if (decoded.kind === "tail_card") {
      controls.closeCamera();
      await openAssignmentConfirmModal([decoded.row], "HANGAR RON CARD");
      return true;
    }

    if (decoded.totalParts === 1) {
      controls.closeCamera();
      await openAssignmentConfirmModal(decoded.rows, "SHIFT ASSIGNMENT BOARD");
      return true;
    }

    if (
      pendingBatchId !== decoded.batchId ||
      pendingTotalParts !== decoded.totalParts
    ) {
      pendingBatchId = decoded.batchId;
      pendingTotalParts = decoded.totalParts;
      collectedParts.clear();
    }
    collectedParts.set(decoded.partIndex, decoded.rows);

    if (collectedParts.size >= decoded.totalParts) {
      const merged: AssignmentRow[] = [];
      for (let p = 1; p <= decoded.totalParts; p++) {
        const partRows = collectedParts.get(p);
        if (partRows) merged.push(...partRows);
      }
      controls.closeCamera();
      await openAssignmentConfirmModal(
        merged,
        `SHIFT ASSIGNMENT BOARD (${merged.length} A/C)`
      );
      return true;
    }

    const missingParts: number[] = [];
    for (let p = 1; p <= decoded.totalParts; p++) {
      if (!collectedParts.has(p)) missingParts.push(p);
    }
    const nextPart = missingParts[0] ?? 2;
    controls.setStatus(
      `✓ PART ${decoded.partIndex} OF ${decoded.totalParts} SCANNED — NOW SCAN PART ${nextPart} OF ${decoded.totalParts}`
    );
    controls.setExtraAction(`LOAD PART ${decoded.partIndex} ONLY`, () => {
      const partialRows: AssignmentRow[] = [];
      for (const rows of collectedParts.values()) partialRows.push(...rows);
      controls.closeCamera();
      void openAssignmentConfirmModal(partialRows, "PARTIAL ASSIGNMENT BOARD");
    });
    showToast(
      `PART ${decoded.partIndex}/${decoded.totalParts} CAPTURED — ALIGN PART ${nextPart}`,
      "info"
    );
    return false;
  };

  openSmartCameraModal({
    ariaLabel: "HOME SMART CAMERA",
    modes,
    initialModeId: "auto",
    photoButtonLabel: "FROM PHOTO",
    onSelectLearnNewFormat: () => {
      openLearnFormatModal({ scope: "home" });
    },
    onLiveFrame: async (frame, _video, controls) => {
      const rawQr = await decodeQrTextFromImageData(frame);
      if (!rawQr) return false;
      return handleAssignmentQrPayload(rawQr, controls);
    },
    onCaptureImage: async (blob, source, modeId, controls) => {
      if (modeId === "qr_only") {
        controls.setBusy(true, "SCANNING PHOTO FOR QR...");
        const qrText = await tryDecodeQrFromBlob(blob);
        controls.setBusy(false);
        if (!qrText) {
          controls.setStatus("NO QR CODE DETECTED IN PHOTO");
          showToast("NO QR CODE FOUND IN PHOTO", "error");
          return;
        }
        await handleAssignmentQrPayload(qrText, controls);
        return;
      }

      if (modeId === "auto" && source === "photo") {
        const fastQr = await tryDecodeQrFromBlob(blob);
        if (fastQr) {
          const handled = await handleAssignmentQrPayload(fastQr, controls);
          if (handled) return;
        }
      }

      controls.setBusy(true, "RUNNING OFFLINE BOARD OCR...");
      const ocrRes = await runLocalOcr(blob, {
        onProgress: (pct, label) => {
          controls.setBusy(true, `${pct}% — ${label}`);
        }
      });
      controls.setBusy(false);

      if (!ocrRes.ok) {
        controls.setStatus(ocrRes.error);
        showToast(ocrRes.error, "error");
        return;
      }

      const parsed = parseOcrHomeBoard(
        {
          lines: ocrRes.result.lines,
          rawText: ocrRes.result.structuredText
        },
        {
          formatId: modeId,
          savedFormats: getAllHomeBoardFormats()
        }
      );

      if (parsed.rows.length === 0 && getAllHomeBoardFormats().length === 0) {
        controls.setStatus(
          "NO AIRCRAFT TAIL / NOSE ROWS DETECTED — TRY + LEARN NEW FORMAT"
        );
        showToast("NO TAIL / NOSE ROWS DETECTED IN IMAGE", "error");
        return;
      }

      controls.closeCamera();
      await openAssignmentConfirmModal(
        parsed.rows,
        `SMART OCR — ${parsed.matchedFormatName}`,
        {
          ocrResult: ocrRes.result,
          initialFormatId: modeId
        }
      );
    }
  });
}
