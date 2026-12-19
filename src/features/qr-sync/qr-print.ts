import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import { downloadBlobWithTtl } from "@shared/ui/file-share";
import { showToast } from "@shared/ui/toast-modal";

export interface QrPrintMeta {
  readonly headerTitle?: string;
  readonly revNumber?: number;
  readonly backupCode?: string;
  readonly isCrewAccessQr?: boolean;
}

const PRINT_SHEET_ID = "downlock-qr-print-sheet";
const PRINT_BODY_CLASS = "downlock-printing-qr";

export function canCopyQrImageToClipboard(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  );
}

export function toQrSlug(raw: string, fallback = "downlock"): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 44) || fallback
  );
}

export function qrCanvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? null), "image/png"));
}

export async function qrCanvasToPngFile(
  canvas: HTMLCanvasElement,
  slugBase: string
): Promise<File | null> {
  const blob = await qrCanvasToPngBlob(canvas);
  return blob
    ? new File([blob], `${toQrSlug(slugBase, "downlock-crew")}-qr.png`, { type: "image/png" })
    : null;
}

export async function copyQrCanvasImage(canvas: HTMLCanvasElement): Promise<boolean> {
  if (!canCopyQrImageToClipboard()) {
    showToast("CLIPBOARD IMAGE COPY NOT SUPPORTED ON THIS BROWSER", "error");
    return false;
  }
  try {
    const pngPromise = qrCanvasToPngBlob(canvas).then((blob) => {
      if (!blob) throw new Error("PNG_BLOB_EMPTY");
      return blob;
    });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngPromise })]);
    showToast("COPIED QR IMAGE TO CLIPBOARD", "success");
    return true;
  } catch {
    showToast("COULD NOT COPY QR IMAGE", "error");
    return false;
  }
}

export function downloadQrCanvasPng(canvas: HTMLCanvasElement, titleRaw: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    downloadBlobWithTtl(blob, `${toQrSlug(titleRaw)}-qr.png`);
    showToast("SAVED QR PNG FOR PRINTING / SHARING", "success");
  }, "image/png");
}

export function cleanupQrPrintSheet(): void {
  if (typeof document === "undefined") return;
  document.getElementById(PRINT_SHEET_ID)?.remove();
  document.body?.classList.remove(PRINT_BODY_CLASS);
}

export function mountAndTriggerQrPrint(params: {
  readonly qrText: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly printMeta?: QrPrintMeta;
  readonly includeBackupCode: boolean;
}): () => void {
  cleanupQrPrintSheet();
  if (typeof document === "undefined" || typeof window === "undefined") return cleanupQrPrintSheet;

  const mk = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls: string,
    txt?: string
  ): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    e.className = cls;
    if (txt !== undefined) e.textContent = txt;
    return e;
  };
  const sheet = mk("div", "qr-print-sheet");
  sheet.id = PRINT_SHEET_ID;
  sheet.appendChild(
    mk(
      "h1",
      "qr-print-title",
      params.printMeta?.headerTitle ??
        (params.printMeta?.isCrewAccessQr
          ? "DOWNLOCK HUD — CREW ACCESS QR"
          : `DOWNLOCK HUD — ${params.title.trim().toUpperCase()}`)
    )
  );
  if (typeof params.printMeta?.revNumber === "number") {
    sheet.appendChild(mk("div", "qr-print-rev", `REV #${params.printMeta.revNumber}`));
  }
  const qrBox = mk("div", "qr-print-box");
  const printCanvas = document.createElement("canvas");
  renderQrToCanvas(params.qrText, printCanvas, 420);
  qrBox.appendChild(printCanvas);
  sheet.appendChild(qrBox);

  if (params.printMeta?.isCrewAccessQr) {
    const stepsWrap = mk("div", "qr-print-steps");
    for (const s of [
      "1. OPEN DOWNLOCKHUD.APP → CREW LOBBIES",
      "2. TAP SCAN CREW QR",
      "3. SCAN CODE TO UNLOCK"
    ]) {
      stepsWrap.appendChild(mk("div", "qr-print-step", s));
    }
    sheet.appendChild(stepsWrap);
  } else if (params.subtitle) {
    sheet.appendChild(mk("div", "qr-print-subtitle", params.subtitle));
  }
  if (params.includeBackupCode && params.printMeta?.backupCode) {
    sheet.appendChild(
      mk("div", "qr-print-backup", `BACKUP TEXT CODE: ${params.printMeta.backupCode}`)
    );
  }

  document.body.appendChild(sheet);
  document.body.classList.add(PRINT_BODY_CLASS);
  window.addEventListener("afterprint", cleanupQrPrintSheet, { once: true });
  if (typeof window.print === "function") window.print();

  return (): void => {
    window.removeEventListener("afterprint", cleanupQrPrintSheet);
    cleanupQrPrintSheet();
  };
}
