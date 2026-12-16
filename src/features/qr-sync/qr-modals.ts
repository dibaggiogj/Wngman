import { strToU8, zipSync } from "fflate";
import type { LocalDocumentMeta } from "@entities/docs/store";
import {
  getLotoConfig,
  type LotoConfigRecord
} from "@entities/loto-config/store";
import type { TaskTemplateRecord } from "@entities/tasks/store";
import { openShareFormulaQrById } from "@features/qr-sync/qr-calc";
import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import {
  encodeCrewInviteQrPayload,
  encodeDocCardQrPayload,
  encodeLotoConfigQrPayload,
  encodeTaskQrPayload,
  extractCrewQrUnlockInfo,
  getUtf8ByteLength,
  redeemScannedCrewQrOnline
} from "@features/qr-sync/qr-payloads";
import {
  canCopyQrImageToClipboard,
  cleanupQrPrintSheet,
  copyQrCanvasImage,
  downloadQrCanvasPng,
  mountAndTriggerQrPrint,
  qrCanvasToPngFile,
  toQrSlug,
  type QrPrintMeta
} from "@features/qr-sync/qr-print";
import {
  decodeQrTextFromImageData,
  openQrScannerModal,
  type QrScannerModalOptions
} from "@features/qr-sync/qr-scanner-modal";
import { APP_VERSION, LIMITS } from "@shared/config/constants";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { shareOrDownloadGeneratedFile } from "@shared/ui/file-share";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export {
  canCopyQrImageToClipboard,
  cleanupQrPrintSheet,
  copyQrCanvasImage,
  decodeQrTextFromImageData,
  downloadQrCanvasPng,
  encodeDocCardQrPayload,
  encodeLotoConfigQrPayload,
  encodeTaskQrPayload,
  extractCrewQrUnlockInfo,
  openQrScannerModal,
  openShareFormulaQrById,
  qrCanvasToPngFile,
  redeemScannedCrewQrOnline,
  renderQrToCanvas,
  type QrPrintMeta,
  type QrScannerModalOptions
};

async function shareSingleItemLibraryZipFallback(
  fileBaseName: string,
  item:
    | { readonly kind: "task"; readonly task: TaskTemplateRecord }
    | { readonly kind: "card"; readonly doc: LocalDocumentMeta }
    | { readonly kind: "loto_config"; readonly lotoConfig: LotoConfigRecord },
  gestureStartedAtMs = Date.now()
): Promise<void> {
  const safeBase = toQrSlug(fileBaseName, "downlock-item");
  const fileName = `${safeBase}.zip`;
  const manifest = {
    schema: "downlock_library_zip_v2" as const,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    folders: [],
    documents:
      item.kind === "card" ? [{ meta: item.doc, zipEntryPath: "" }] : [],
    tasks: item.kind === "task" ? [item.task] : [],
    lotoConfig:
      item.kind === "loto_config" ? item.lotoConfig : getLotoConfig()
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
          ...(options.titleConnector
            ? { titleConnector: options.titleConnector }
            : {})
        }
      : {}),
    size: "sm",
    closeOnBackdrop: true,
    onClose: () => {
      activePrintCleanup?.();
      cleanupQrPrintSheet();
    },
    render: (bodyEl, handle) => {
      const layout = createDomEl("div", "qr-share-layout");
      const canvasWrap = createDomEl("div", "qr-canvas-wrap");
      const canvas = createDomEl("canvas");
      canvasWrap.appendChild(canvas);

      try {
        renderQrToCanvas(options.qrText, canvas, 300);
      } catch {
        renderedOk = false;
        handle.close();
        return;
      }

      const rail = createDomEl("div", "qr-share-rail");

      if (options.subtitle) {
        rail.appendChild(
          createDomEl("div", "muted qr-share-subtitle", options.subtitle)
        );
      }

      let includeBackupChk: HTMLInputElement | null = null;
      if (options.printMeta?.backupCode) {
        const chkRow = createDomEl("label", "qr-print-code-toggle");
        includeBackupChk = createDomEl("input");
        includeBackupChk.type = "checkbox";
        includeBackupChk.checked = false;
        includeBackupChk.id = "chk-qr-print-backup-code";
        chkRow.append(
          includeBackupChk,
          createDomEl("span", undefined, "INCLUDE BACKUP TEXT CODE ON PRINTOUT")
        );
        rail.appendChild(chkRow);
      }

      const utilActions = createDomEl("div", "qr-modal-actions qr-share-util-actions");
      const mkQrBtn = (
        id: string | undefined,
        txt: string,
        fn: () => void
      ): HTMLButtonElement => {
        const b = createDomBtn("btn-secondary", txt, fn);
        if (id) b.id = id;
        return b;
      };

      utilActions.appendChild(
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
        utilActions.appendChild(
          mkQrBtn("btn-qr-copy-image", "COPY QR IMAGE", () => {
            void copyQrCanvasImage(canvas);
          })
        );
      }

      if (options.allowSavePng !== false) {
        utilActions.appendChild(
          mkQrBtn("btn-qr-save-png", "SAVE QR PNG", () => {
            downloadQrCanvasPng(canvas, options.title);
          })
        );
      }

      rail.appendChild(utilActions);
      layout.append(canvasWrap, rail);

      const footerActions = createDomEl("div", "modal-actions");
      footerActions.appendChild(mkQrBtn(undefined, "DONE", handle.close));
      bodyEl.append(layout, footerActions);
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
  await shareSingleItemLibraryZipFallback(
    fallbackName,
    fallbackSpec,
    gestureStartedAtMs
  );
}

export function shareTaskTemplateViaQrOrFile(
  task: TaskTemplateRecord
): Promise<void> {
  return shareViaQrOrLibraryZipFallback(
    task.title,
    encodeTaskQrPayload(task),
    "SCAN WITH ANOTHER DOWNLOCK HUD DEVICE TO IMPORT THIS TASK",
    task.title,
    { kind: "task", task },
    "LARGE TASK — SHARING AS 1-ITEM LIBRARY .ZIP"
  );
}

export function shareQuickRefCardViaQrOrFile(
  doc: LocalDocumentMeta
): Promise<void> {
  return shareViaQrOrLibraryZipFallback(
    doc.title,
    encodeDocCardQrPayload(doc),
    "SCAN WITH ANOTHER DOWNLOCK HUD DEVICE TO SAVE THIS QUICK REF CARD",
    doc.title,
    { kind: "card", doc },
    "LARGE QUICK REF CARD — SHARING AS 1-ITEM LIBRARY .ZIP"
  );
}

export function shareLotoConfigViaQrOrFile(
  config: LotoConfigRecord
): Promise<void> {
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
    qrText: encodeCrewInviteQrPayload(
      crewToken,
      stationRaw,
      adminMeta?.groupId
    ),
    subtitle:
      "COWORKERS CAN SCAN THIS QR (OR PRINT FOR READY ROOM) TO UNLOCK CREW COMMS",
    printMeta: {
      headerTitle: "DOWNLOCK HUD — CREW ACCESS QR",
      isCrewAccessQr: true,
      ...(adminMeta?.revNumber !== undefined
        ? { revNumber: adminMeta.revNumber }
        : {}),
      ...(adminMeta?.backupCode ? { backupCode: adminMeta.backupCode } : {})
    }
  });
}
