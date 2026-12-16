export interface SniffedMediaFormat {
  readonly kind: "pdf" | "image";
  readonly ext: "pdf" | "png" | "jpg" | "webp";
  readonly mimeType: string;
}

export function sniffBinaryMediaFormat(
  bytesOrBuffer: ArrayBuffer | Uint8Array,
  fileName = "",
  mimeHint = ""
): SniffedMediaFormat {
  const head =
    bytesOrBuffer instanceof Uint8Array
      ? bytesOrBuffer.subarray(0, 16)
      : new Uint8Array(bytesOrBuffer, 0, Math.min(16, bytesOrBuffer.byteLength));

  // 1. Magic-byte signatures take precedence over extension / browser MIME hints
  if (
    head.length >= 5 &&
    head[0] === 0x25 &&
    head[1] === 0x50 &&
    head[2] === 0x44 &&
    head[3] === 0x46 &&
    head[4] === 0x2d
  ) {
    return { kind: "pdf", ext: "pdf", mimeType: "application/pdf" };
  }

  if (
    head.length >= 8 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  ) {
    return { kind: "image", ext: "png", mimeType: "image/png" };
  }

  if (
    head.length >= 3 &&
    head[0] === 0xff &&
    head[1] === 0xd8 &&
    head[2] === 0xff
  ) {
    return { kind: "image", ext: "jpg", mimeType: "image/jpeg" };
  }

  if (
    head.length >= 12 &&
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  ) {
    return { kind: "image", ext: "webp", mimeType: "image/webp" };
  }

  // 2. Fallback to declared MIME / extension when bytes lack standard magic header
  const lowerName = fileName.trim().toLowerCase();
  const lowerMime = mimeHint.trim().toLowerCase();

  if (lowerMime.includes("pdf") || lowerName.endsWith(".pdf")) {
    return { kind: "pdf", ext: "pdf", mimeType: "application/pdf" };
  }
  if (lowerMime.includes("png") || lowerName.endsWith(".png")) {
    return { kind: "image", ext: "png", mimeType: "image/png" };
  }
  if (lowerMime.includes("webp") || lowerName.endsWith(".webp")) {
    return { kind: "image", ext: "webp", mimeType: "image/webp" };
  }
  return { kind: "image", ext: "jpg", mimeType: "image/jpeg" };
}

export function truncateFileNamePreservingExt(
  rawFileName: string,
  fallbackExt: string,
  maxLength = 64
): string {
  const cleanExt = fallbackExt.replace(/^\.+/, "").toLowerCase() || "bin";
  const sanitized = rawFileName
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^\.+/, "");
  if (!sanitized) {
    return `file.${cleanExt}`;
  }

  const extSuffix = `.${cleanExt}`;
  const dotIdx = sanitized.lastIndexOf(".");
  const basePart =
    dotIdx > 0 ? sanitized.slice(0, dotIdx) : sanitized;
  const maxBaseLen = Math.max(1, maxLength - extSuffix.length);
  return `${basePart.slice(0, maxBaseLen)}${extSuffix}`;
}

let cachedWebpEncodeSupported: boolean | null = null;

export async function supportsCanvasWebpEncode(): Promise<boolean> {
  if (cachedWebpEncodeSupported !== null) {
    return cachedWebpEncodeSupported;
  }
  if (typeof document === "undefined") {
    cachedWebpEncodeSupported = false;
    return false;
  }
  const probe = document.createElement("canvas");
  probe.width = 2;
  probe.height = 2;
  try {
    const ctx = probe.getContext("2d");
    if (!ctx || typeof probe.toBlob !== "function") {
      cachedWebpEncodeSupported = false;
      return false;
    }
    const blob = await new Promise<Blob | null>((resolve) => {
      probe.toBlob((b) => resolve(b), "image/webp", 0.8);
    });
    cachedWebpEncodeSupported = Boolean(blob && blob.type === "image/webp");
    return cachedWebpEncodeSupported;
  } catch {
    cachedWebpEncodeSupported = false;
    return false;
  } finally {
    probe.width = 0;
    probe.height = 0;
  }
}

export function releaseOffscreenCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export async function encodeCanvasToImageBlob(
  canvas: HTMLCanvasElement,
  preferredMime = "image/webp",
  quality = 0.84
): Promise<{ readonly blob: Blob; readonly mimeType: string }> {
  const tryType = (mime: string): Promise<Blob | null> =>
    new Promise((resolve) => {
      canvas.toBlob((b) => resolve(b), mime, quality);
    });

  if (preferredMime === "image/png" || preferredMime.includes("png")) {
    const pngBlob = await tryType("image/png");
    if (pngBlob && pngBlob.size > 0) {
      return { blob: pngBlob, mimeType: "image/png" };
    }
  }

  const wantsJpeg =
    preferredMime.includes("jpeg") || preferredMime.includes("jpg");
  if (!wantsJpeg && (await supportsCanvasWebpEncode())) {
    const webpBlob = await tryType("image/webp");
    if (webpBlob && webpBlob.size > 0 && webpBlob.type === "image/webp") {
      return { blob: webpBlob, mimeType: "image/webp" };
    }
  }

  const jpegBlob = await tryType("image/jpeg");
  if (jpegBlob && jpegBlob.size > 0) {
    return { blob: jpegBlob, mimeType: jpegBlob.type || "image/jpeg" };
  }

  throw new Error("IMAGE_ENCODE_FAILED");
}

export async function toBinaryArrayBuffer(
  data: ArrayBuffer | Uint8Array | Blob
): Promise<ArrayBuffer> {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  const blobLike = data as Blob;
  if (typeof blobLike.arrayBuffer === "function") {
    return blobLike.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      resolve(
        reader.result instanceof ArrayBuffer
          ? reader.result
          : new ArrayBuffer(0)
      );
    };
    reader.onerror = (): void => {
      reject(reader.error ?? new Error("DOCUMENT_READ_FAILED"));
    };
    reader.readAsArrayBuffer(blobLike);
  });
}
