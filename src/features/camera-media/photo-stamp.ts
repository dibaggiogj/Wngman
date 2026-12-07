import type { PhotoStampContext } from "@features/camera-media/photo-viewer";
import { toIcaoStation } from "@shared/lib/format";

export function resolvePhotoCaptureUtcMs(
  context: Pick<PhotoStampContext, "capturedAtMs" | "createdAtMs">,
  fallbackMs = Date.now()
): number {
  if (
    typeof context.capturedAtMs === "number" &&
    Number.isFinite(context.capturedAtMs) &&
    context.capturedAtMs > 0
  ) {
    return context.capturedAtMs;
  }
  if (
    typeof context.createdAtMs === "number" &&
    Number.isFinite(context.createdAtMs) &&
    context.createdAtMs > 0
  ) {
    return context.createdAtMs;
  }
  return Number.isFinite(fallbackMs) && fallbackMs > 0 ? fallbackMs : Date.now();
}

export function formatUtcStampDateTime(tsMs: number): string {
  const date = new Date(Number.isFinite(tsMs) ? tsMs : Date.now());
  const yyyy = String(date.getUTCFullYear()).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}Z`;
}

/**
 * Formats non-destructive photo export watermark text strictly in UTC.
 * Filters out any empty tail or station segment so a dangling " • " never appears.
 */
export function formatPhotoUtcWatermark(
  context: PhotoStampContext,
  fallbackMs = Date.now()
): string {
  const cleanTail = (context.tail ?? "").trim().toUpperCase();
  const cleanIcao = toIcaoStation(context.stationRaw ?? "");
  const captureMs = resolvePhotoCaptureUtcMs(context, fallbackMs);
  const utcStr = formatUtcStampDateTime(captureMs);

  return [cleanTail, cleanIcao, utcStr]
    .filter((segment) => segment.length > 0)
    .join(" • ");
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function drawWatermarkStripOnContext(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  stampText: string
): void {
  const text = stampText.trim();
  if (!text || width <= 0 || height <= 0) return;

  const maxDim = Math.max(width, height);
  const fontSize = Math.max(13, Math.round(maxDim * 0.021));
  const padX = Math.max(10, Math.round(fontSize * 0.65));
  const padY = Math.max(6, Math.round(fontSize * 0.42));
  const margin = Math.max(10, Math.round(maxDim * 0.016));

  ctx.save();
  ctx.font = `900 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif`;
  ctx.textBaseline = "middle";

  const measuredWidth =
    typeof ctx.measureText === "function"
      ? ctx.measureText(text).width
      : text.length * fontSize * 0.62;
  const boxW = Math.min(
    Math.max(1, width - margin * 2),
    Math.ceil(measuredWidth + padX * 2)
  );
  const boxH = Math.ceil(fontSize + padY * 2);
  const boxX = Math.max(margin, width - margin - boxW);
  const boxY = Math.max(margin, height - margin - boxH);

  drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, Math.round(fontSize * 0.38));
  ctx.fillStyle = "rgba(11, 17, 26, 0.86)";
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, Math.round(fontSize * 0.1));
  ctx.strokeStyle = "#f59e0b";
  ctx.stroke();

  ctx.fillStyle = "#f8fafc";
  ctx.fillText(text, boxX + padX, boxY + boxH / 2, Math.max(1, boxW - padX * 2));
  ctx.restore();
}

async function decodeSourceBlob(blob: Blob): Promise<{
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  readonly dispose: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    const bmp = await createImageBitmap(blob);
    return {
      source: bmp,
      width: bmp.width,
      height: bmp.height,
      dispose: () => {
        if (typeof bmp.close === "function") bmp.close();
      }
    };
  }

  return await new Promise((resolve, reject) => {
    const tempUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = (): void => {
      URL.revokeObjectURL(tempUrl);
      resolve({
        source: img,
        width: img.naturalWidth || img.width || 1,
        height: img.naturalHeight || img.height || 1,
        dispose: () => {}
      });
    };
    img.onerror = (): void => {
      URL.revokeObjectURL(tempUrl);
      reject(new Error("STAMP_IMAGE_DECODE_FAILED"));
    };
    img.src = tempUrl;
  });
}

async function encodeExportCanvas(
  canvas: HTMLCanvasElement,
  preferredMime: string,
  quality = 0.88
): Promise<Blob> {
  const tryMime = (mime: string): Promise<Blob | null> =>
    new Promise((resolve) => {
      canvas.toBlob((b) => resolve(b), mime, quality);
    });

  const primaryMime =
    preferredMime.includes("png")
      ? "image/png"
      : preferredMime.includes("jpeg") || preferredMime.includes("jpg")
        ? "image/jpeg"
        : "image/webp";

  const primary = await tryMime(primaryMime);
  if (primary && primary.size > 0) return primary;

  const fallback = await tryMime("image/jpeg");
  if (fallback && fallback.size > 0) return fallback;

  throw new Error("STAMP_ENCODE_FAILED");
}

/**
 * Non-destructively composites the Tail/Station/UTC corner strip onto an
 * offscreen <canvas> copy for SAVE / SHARE without mutating the stored OPFS blob.
 */
export async function renderWatermarkedPhotoCopy(
  sourceBlob: Blob,
  context: PhotoStampContext
): Promise<Blob> {
  const stampText = formatPhotoUtcWatermark(context);
  const decoded = await decodeSourceBlob(sourceBlob);
  try {
    const outW = Math.max(1, Math.round(decoded.width));
    const outH = Math.max(1, Math.round(decoded.height));
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("CANVAS_2D_UNAVAILABLE");
    }
    ctx.drawImage(decoded.source, 0, 0, outW, outH);
    drawWatermarkStripOnContext(ctx, outW, outH, stampText);
    return await encodeExportCanvas(canvas, sourceBlob.type || "image/webp");
  } finally {
    decoded.dispose();
  }
}
