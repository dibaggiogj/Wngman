export interface PreprocessedOcrSample {
  readonly ocrCanvas: HTMLCanvasElement;
  readonly previewCanvas: HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  readonly isDisposed: () => boolean;
  readonly dispose: () => void;
}

const DEFAULT_MAX_OCR_DIM = 1600;

/**
 * Normalizes RGB channels into high-contrast grayscale so green, yellow, red,
 * or blue highlighted Excel/whiteboard cells retain crisp dark text on a clean
 * white background without color-fill washout.
 */
export function normalizeHighlightedPixelsInPlace(
  rgba: Uint8ClampedArray
): void {
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount === 0) return;

  const lum = new Uint8Array(pixelCount);
  const hist = new Uint32Array(256);

  for (let i = 0; i < pixelCount; i++) {
    const off = i * 4;
    const r = rgba[off]!;
    const g = rgba[off + 1]!;
    const b = rgba[off + 2]!;
    // Channel-minimum + perceptual luminance blend suppresses saturated highlight fills
    // (e.g. bright green [140,255,140] or yellow [255,255,120] stays bright while dark ink stays dark)
    const maxCh = Math.max(r, g, b);
    const minCh = Math.min(r, g, b);
    const satSpan = maxCh - minCh;
    const baseLum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    const deHighlighted =
      satSpan > 48 && maxCh > 150
        ? Math.min(255, Math.round(baseLum * 0.45 + maxCh * 0.55))
        : baseLum;
    lum[i] = deHighlighted;
    hist[deHighlighted] = (hist[deHighlighted] ?? 0) + 1;
  }

  // 2nd and 96th percentile contrast stretch
  const lowTarget = Math.max(1, Math.floor(pixelCount * 0.02));
  const highTarget = Math.max(lowTarget + 1, Math.floor(pixelCount * 0.96));
  let acc = 0;
  let lowVal = 0;
  let highVal = 255;

  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (acc >= lowTarget) {
      lowVal = v;
      break;
    }
  }

  acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (acc >= highTarget) {
      highVal = v;
      break;
    }
  }

  // Invert dark-theme screenshots (white text on dark background) so Tesseract sees dark glyphs on white
  let medianSum = 0;
  let medianVal = 128;
  for (let v = 0; v < 256; v++) {
    medianSum += hist[v]!;
    if (medianSum >= pixelCount / 2) {
      medianVal = v;
      break;
    }
  }
  const invertDarkBg = medianVal < 92;

  const span = Math.max(24, highVal - lowVal);
  for (let i = 0; i < pixelCount; i++) {
    let norm = Math.round(((lum[i]! - lowVal) * 255) / span);
    if (norm < 0) norm = 0;
    else if (norm > 255) norm = 255;
    if (invertDarkBg) {
      norm = 255 - norm;
    }
    // Soft contrast S-curve + clean paper clamp for crisp glyph edges
    const out =
      norm >= 198
        ? 255
        : norm <= 68
          ? 0
          : Math.round(((norm - 68) / 130) * 255);
    const off = i * 4;
    rgba[off] = out;
    rgba[off + 1] = out;
    rgba[off + 2] = out;
    rgba[off + 3] = 255;
  }
}

async function decodeVolatileSource(
  source: Blob | File
): Promise<{
  readonly drawable: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  readonly release: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(source);
    return {
      drawable: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => {
        bitmap.close();
      }
    };
  }

  return new Promise((resolve, reject) => {
    const tempUrl = URL.createObjectURL(source);
    const img = new Image();
    img.onload = (): void => {
      URL.revokeObjectURL(tempUrl);
      resolve({
        drawable: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        release: () => {
          img.src = "";
        }
      });
    };
    img.onerror = (): void => {
      URL.revokeObjectURL(tempUrl);
      reject(new Error("VOLATILE_IMAGE_DECODE_FAILED"));
    };
    img.src = tempUrl;
  });
}

/**
 * Decodes an image strictly in volatile RAM, builds a clean preview canvas and a
 * highlight-normalized OCR canvas, and immediately releases any temporary bitmap/URL.
 * Calling dispose() zeroes both canvases so zero sample image pixels remain in memory.
 */
export async function prepareVolatileOcrSample(
  source: Blob | File | HTMLCanvasElement,
  maxDimensionPx = DEFAULT_MAX_OCR_DIM
): Promise<PreprocessedOcrSample> {
  let srcWidth = 0;
  let srcHeight = 0;
  let drawable: CanvasImageSource;
  let releaseSource: () => void = () => {};

  if (source instanceof HTMLCanvasElement) {
    drawable = source;
    srcWidth = source.width;
    srcHeight = source.height;
  } else {
    const decoded = await decodeVolatileSource(source);
    drawable = decoded.drawable;
    srcWidth = decoded.width;
    srcHeight = decoded.height;
    releaseSource = decoded.release;
  }

  try {
    const scale = Math.min(1, maxDimensionPx / Math.max(srcWidth, srcHeight, 1));
    const width = Math.max(1, Math.round(srcWidth * scale));
    const height = Math.max(1, Math.round(srcHeight * scale));

    const previewCanvas = document.createElement("canvas");
    previewCanvas.width = width;
    previewCanvas.height = height;
    const previewCtx = previewCanvas.getContext("2d", {
      willReadFrequently: true
    });

    const ocrCanvas = document.createElement("canvas");
    ocrCanvas.width = width;
    ocrCanvas.height = height;
    const ocrCtx = ocrCanvas.getContext("2d", { willReadFrequently: true });

    if (!previewCtx || !ocrCtx) {
      throw new Error("CANVAS_2D_CONTEXT_UNAVAILABLE");
    }

    previewCtx.drawImage(drawable, 0, 0, width, height);
    const frame = previewCtx.getImageData(0, 0, width, height);
    normalizeHighlightedPixelsInPlace(frame.data);
    ocrCtx.putImageData(frame, 0, 0);

    let disposed = false;
    return {
      ocrCanvas,
      previewCanvas,
      width,
      height,
      isDisposed: () => disposed,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        previewCanvas.width = 0;
        previewCanvas.height = 0;
        ocrCanvas.width = 0;
        ocrCanvas.height = 0;
      }
    };
  } finally {
    releaseSource();
  }
}
