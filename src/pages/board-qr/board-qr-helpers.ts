import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import { showToast } from "@shared/ui/toast-modal";

export interface PrintableQrEntry {
  readonly heading: string;
  readonly subheading: string;
  readonly items: readonly string[];
  readonly qrText: string;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG_BLOB_FAILED"));
    }, "image/png");
  });
}

function buildLabeledQrExportCanvas(
  sourceQrCanvas: HTMLCanvasElement,
  labelTop: string,
  labelSub = ""
): HTMLCanvasElement {
  const pad = 20;
  const headerH = labelSub ? 54 : 34;
  const out = document.createElement("canvas");
  out.width = Math.max(sourceQrCanvas.width + pad * 2, 340);
  out.height = sourceQrCanvas.height + pad * 2 + headerH;

  const ctx = out.getContext("2d");
  if (!ctx) return sourceQrCanvas;

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, out.width, out.height);

  ctx.fillStyle = "#000000";
  ctx.textAlign = "center";
  ctx.font = "bold 18px Arial, sans-serif";
  ctx.fillText(labelTop.toUpperCase().slice(0, 44), out.width / 2, pad + 16);

  if (labelSub) {
    ctx.font = "bold 13px Arial, sans-serif";
    ctx.fillStyle = "#334155";
    ctx.fillText(labelSub.toUpperCase().slice(0, 56), out.width / 2, pad + 36);
  }

  const qrX = Math.round((out.width - sourceQrCanvas.width) / 2);
  ctx.drawImage(sourceQrCanvas, qrX, pad + headerH);
  return out;
}

export async function copyQrCanvasToClipboard(
  qrCanvas: HTMLCanvasElement,
  labelTop: string,
  labelSub = ""
): Promise<void> {
  const exportCanvas = buildLabeledQrExportCanvas(qrCanvas, labelTop, labelSub);

  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === "function" &&
    typeof ClipboardItem !== "undefined"
  ) {
    try {
      const item = new ClipboardItem({
        "image/png": canvasToPngBlob(exportCanvas)
      });
      await navigator.clipboard.write([item]);
      showToast("COPIED QR PNG TO CLIPBOARD", "success");
      return;
    } catch {
      // Fall through to toast guidance if browser blocks image clipboard write
    }
  }
  showToast("CLIPBOARD IMAGE UNSUPPORTED HERE — TAP SAVE PNG", "info");
}

export function downloadQrCanvasAsPng(
  qrCanvas: HTMLCanvasElement,
  fileSlugRaw: string,
  labelTop: string,
  labelSub = ""
): void {
  const exportCanvas = buildLabeledQrExportCanvas(qrCanvas, labelTop, labelSub);
  const slug =
    fileSlugRaw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 44) || "wngman-assignment-qr";

  exportCanvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.png`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1_200);
    showToast(`SAVED ${slug.toUpperCase()}.PNG`, "success");
  }, "image/png");
}

export function printQrSheetEntries(
  entries: readonly PrintableQrEntry[],
  singleBoardMode: boolean
): void {
  if (entries.length === 0 || typeof document === "undefined") return;

  let printRoot = document.getElementById("wngman-board-qr-print-root");
  if (!printRoot) {
    printRoot = document.createElement("div");
    printRoot.id = "wngman-board-qr-print-root";
    printRoot.className = "board-qr-print-root";
    document.body.appendChild(printRoot);
  }
  printRoot.innerHTML = "";

  const grid = document.createElement("div");
  grid.className = singleBoardMode
    ? "print-qr-grid single-board"
    : "print-qr-grid";

  for (const entry of entries) {
    const card = document.createElement("div");
    card.className = "print-qr-item";

    const h = document.createElement("div");
    h.style.fontWeight = "900";
    h.style.fontSize = singleBoardMode ? "18pt" : "13pt";
    h.textContent = entry.heading;
    card.appendChild(h);

    if (entry.subheading) {
      const sub = document.createElement("div");
      sub.style.fontWeight = "700";
      sub.style.fontSize = "10pt";
      sub.textContent = entry.subheading;
      card.appendChild(sub);
    }

    const tempCanvas = document.createElement("canvas");
    renderQrToCanvas(entry.qrText, tempCanvas, singleBoardMode ? 520 : 320);
    const img = document.createElement("img");
    img.src = tempCanvas.toDataURL("image/png");
    img.alt = entry.heading;
    card.appendChild(img);

    if (entry.items.length > 0 && !singleBoardMode) {
      const list = document.createElement("div");
      list.style.fontSize = "8.5pt";
      list.style.textAlign = "left";
      list.style.width = "100%";
      list.textContent = entry.items.slice(0, 6).join(" • ");
      card.appendChild(list);
    }

    grid.appendChild(card);
  }

  printRoot.appendChild(grid);

  const cleanup = (): void => {
    if (printRoot) printRoot.innerHTML = "";
  };

  if (typeof window !== "undefined" && typeof window.print === "function") {
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
    // Wipe temporary print DOM nodes shortly after print dialog triggers (zero trace)
    setTimeout(cleanup, 5_000);
  }
}
