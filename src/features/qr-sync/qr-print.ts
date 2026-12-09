import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import { showToast } from "@shared/ui/toast-modal";

export interface QrPrintMeta {
  readonly headerTitle?: string;
  readonly revNumber?: number;
  readonly backupCode?: string;
  readonly isCrewAccessQr?: boolean;
}

const PRINT_SHEET_ID = "wngman-qr-print-sheet";
const PRINT_BODY_CLASS = "wngman-printing-qr";

export function canCopyQrImageToClipboard(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  );
}

export function qrCanvasToPngBlob(
  canvas: HTMLCanvasElement
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob ?? null), "image/png");
  });
}

export async function qrCanvasToPngFile(
  canvas: HTMLCanvasElement,
  slugBase: string
): Promise<File | null> {
  const blob = await qrCanvasToPngBlob(canvas);
  if (!blob) return null;
  const slug =
    slugBase
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "downlock-crew";
  return new File([blob], `${slug}-qr.png`, { type: "image/png" });
}

export async function copyQrCanvasImage(
  canvas: HTMLCanvasElement
): Promise<boolean> {
  if (!canCopyQrImageToClipboard()) {
    showToast("CLIPBOARD IMAGE COPY NOT SUPPORTED ON THIS BROWSER", "error");
    return false;
  }
  try {
    const blob = await qrCanvasToPngBlob(canvas);
    if (!blob) throw new Error("PNG_BLOB_EMPTY");
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": blob })
    ]);
    showToast("COPIED QR IMAGE TO CLIPBOARD", "success");
    return true;
  } catch {
    showToast("COULD NOT COPY QR IMAGE", "error");
    return false;
  }
}

export function downloadQrCanvasPng(
  canvas: HTMLCanvasElement,
  titleRaw: string
): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const slug =
      titleRaw
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "downlock";
    a.download = `${slug}-qr.png`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1_200);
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
  if (typeof document === "undefined" || typeof window === "undefined") {
    return cleanupQrPrintSheet;
  }

  const sheet = document.createElement("div");
  sheet.id = PRINT_SHEET_ID;
  sheet.className = "qr-print-sheet";

  const heading = document.createElement("h1");
  heading.className = "qr-print-title";
  heading.textContent =
    params.printMeta?.headerTitle ??
    (params.printMeta?.isCrewAccessQr
      ? "DOWNLOCK HUD — CREW ACCESS QR"
      : `DOWNLOCK HUD — ${params.title.trim().toUpperCase()}`);
  sheet.appendChild(heading);

  if (typeof params.printMeta?.revNumber === "number") {
    const revEl = document.createElement("div");
    revEl.className = "qr-print-rev";
    revEl.textContent = `REV #${params.printMeta.revNumber}`;
    sheet.appendChild(revEl);
  }

  const qrBox = document.createElement("div");
  qrBox.className = "qr-print-box";
  const printCanvas = document.createElement("canvas");
  renderQrToCanvas(params.qrText, printCanvas, 420);
  qrBox.appendChild(printCanvas);
  sheet.appendChild(qrBox);

  if (params.printMeta?.isCrewAccessQr) {
    const stepsWrap = document.createElement("div");
    stepsWrap.className = "qr-print-steps";
    for (const stepText of [
      "1. OPEN DOWNLOCKHUD.APP → CREW LOBBIES",
      "2. TAP SCAN CREW QR",
      "3. SCAN CODE TO UNLOCK"
    ]) {
      const row = document.createElement("div");
      row.className = "qr-print-step";
      row.textContent = stepText;
      stepsWrap.appendChild(row);
    }
    sheet.appendChild(stepsWrap);
  } else if (params.subtitle) {
    const sub = document.createElement("div");
    sub.className = "qr-print-subtitle";
    sub.textContent = params.subtitle;
    sheet.appendChild(sub);
  }

  if (params.includeBackupCode && params.printMeta?.backupCode) {
    const codeBox = document.createElement("div");
    codeBox.className = "qr-print-backup";
    codeBox.textContent = `BACKUP TEXT CODE: ${params.printMeta.backupCode}`;
    sheet.appendChild(codeBox);
  }

  document.body.appendChild(sheet);
  document.body.classList.add(PRINT_BODY_CLASS);

  const onAfterPrint = (): void => {
    cleanupQrPrintSheet();
  };
  window.addEventListener("afterprint", onAfterPrint, { once: true });

  if (typeof window.print === "function") {
    window.print();
  }

  return (): void => {
    window.removeEventListener("afterprint", onAfterPrint);
    cleanupQrPrintSheet();
  };
}
