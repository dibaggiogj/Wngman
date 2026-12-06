import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatByteSize } from "@shared/lib/format";
import { showToast } from "@shared/ui/toast-modal";

export const OCR_CACHE_NAME = "wngman-ocr-v1";
const OCR_FETCH_TIMEOUT_MS = 10_000;
const APPROX_OCR_PACK_LABEL = "~3.9 MB WI-FI";

// Minimal 31-byte W3C WebAssembly 128-bit SIMD validation probe (v128.const + i8x16.splat)
const WASM_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1,
  8, 0, 65, 0, 253, 15, 253, 98, 11
]);

// Minimal 8-byte valid WebAssembly module header (\0asm v1) to verify MDM/Edge allows WASM compile
const MINIMAL_WASM_HEADER = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);

export interface OcrCacheStatus {
  readonly cached: boolean;
  readonly totalBytes: number;
  readonly sizeLabel: string;
}

export function resolveDeviceOcrCorePath(): string {
  try {
    if (
      typeof WebAssembly === "object" &&
      typeof WebAssembly.validate === "function" &&
      WebAssembly.validate(WASM_SIMD_PROBE)
    ) {
      return "/ocr/tesseract-core-simd-lstm.wasm.js";
    }
  } catch {
    // Fall back to baseline LSTM WASM core if SIMD validation is restricted
  }
  return "/ocr/tesseract-core-lstm.wasm.js";
}

export function getRequiredOcrAssetPaths(): readonly string[] {
  return [
    "/ocr/worker.min.js",
    resolveDeviceOcrCorePath(),
    "/ocr/eng.traineddata.gz"
  ];
}

export async function verifyWebAssemblyAllowed(): Promise<boolean> {
  try {
    if (
      typeof WebAssembly !== "object" ||
      typeof WebAssembly.compile !== "function"
    ) {
      return false;
    }
    await WebAssembly.compile(MINIMAL_WASM_HEADER);
    return true;
  } catch {
    return false;
  }
}

function isUnexpectedHtmlContentType(contentType: string): boolean {
  return contentType.toLowerCase().includes("text/html");
}

async function readCachedResponseSize(res: Response): Promise<number> {
  const headerLen = Number.parseInt(res.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(headerLen) && headerLen > 0) {
    return headerLen;
  }
  try {
    const buf = await res.clone().arrayBuffer();
    return buf.byteLength;
  } catch {
    return 0;
  }
}

export async function getOcrEngineCacheStatus(): Promise<OcrCacheStatus> {
  if (typeof caches === "undefined") {
    return { cached: false, totalBytes: 0, sizeLabel: APPROX_OCR_PACK_LABEL };
  }
  try {
    const cache = await caches.open(OCR_CACHE_NAME);
    const paths = getRequiredOcrAssetPaths();
    let totalBytes = 0;

    for (const path of paths) {
      const hit = (await cache.match(path)) ?? (await cache.match(new Request(path)));
      if (!hit || hit.status !== 200) {
        return { cached: false, totalBytes: 0, sizeLabel: APPROX_OCR_PACK_LABEL };
      }
      totalBytes += await readCachedResponseSize(hit);
    }

    return {
      cached: true,
      totalBytes,
      sizeLabel: totalBytes > 0 ? formatByteSize(totalBytes) : APPROX_OCR_PACK_LABEL
    };
  } catch {
    return { cached: false, totalBytes: 0, sizeLabel: APPROX_OCR_PACK_LABEL };
  }
}

export async function precacheOcrEngineAssets(
  onProgress?: (pct: number, stepLabel: string) => void
): Promise<
  | { readonly ok: true; readonly totalBytes: number }
  | { readonly ok: false; readonly error: string }
> {
  if (typeof caches === "undefined") {
    return {
      ok: false,
      error: "OFFLINE OCR CACHE UNAVAILABLE IN THIS BROWSER"
    };
  }

  const wasmOk = await verifyWebAssemblyAllowed();
  if (!wasmOk) {
    recordDiagnosticError("OCR", "WASM_BLOCKED_BY_POLICY");
    return {
      ok: false,
      error: "OFFLINE OCR UNAVAILABLE ON THIS DEVICE — USE QR SCAN OR PASTE LOTO"
    };
  }

  const paths = getRequiredOcrAssetPaths();
  try {
    const cache = await caches.open(OCR_CACHE_NAME);
    let totalBytes = 0;

    for (let i = 0; i < paths.length; i++) {
      const path = paths[i]!;
      const startPct = Math.round((i / paths.length) * 100);
      onProgress?.(startPct, `CACHING ${path.replace("/ocr/", "").toUpperCase()}...`);

      const existing = await cache.match(path);
      if (existing && existing.status === 200) {
        totalBytes += await readCachedResponseSize(existing);
        continue;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), OCR_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(path, {
          method: "GET",
          credentials: "same-origin",
          signal: controller.signal
        });
        const ct = res.headers.get("content-type") ?? "";
        if (res.status !== 200 || isUnexpectedHtmlContentType(ct)) {
          throw new Error(`OCR_ASSET_HTTP_${res.status}`);
        }
        const body = await res.arrayBuffer();
        totalBytes += body.byteLength;
        const cleanHeaders = new Headers(res.headers);
        await cache.put(
          path,
          new Response(body, {
            status: 200,
            statusText: "OK",
            headers: cleanHeaders
          })
        );
      } finally {
        clearTimeout(timer);
      }
    }

    onProgress?.(100, "OFFLINE OCR ENGINE READY");
    emitAppEvent("ocr_cache_changed", { cached: true, totalBytes });
    return { ok: true, totalBytes };
  } catch {
    recordDiagnosticError("OCR", "PRECACHE_FETCH_FAILED");
    return {
      ok: false,
      error: "COULD NOT DOWNLOAD OFFLINE OCR ENGINE — CHECK WI-FI CONNECTION"
    };
  }
}

export function createOcrPrecacheWidget(options?: {
  readonly buttonId?: string;
}): {
  readonly element: HTMLElement;
  readonly refresh: () => void;
  readonly destroy: () => void;
} {
  const wrap = document.createElement("div");
  wrap.className = "ocr-precache-bar";

  const infoCol = document.createElement("div");
  infoCol.className = "ocr-precache-info";

  const titleLine = document.createElement("div");
  titleLine.className = "ocr-precache-title-row";

  const titleSpan = document.createElement("span");
  titleSpan.className = "ocr-precache-title";
  titleSpan.textContent = "SMART CAMERA OFFLINE OCR";

  const badgeSpan = document.createElement("span");
  badgeSpan.className = "pill";
  badgeSpan.dataset.ocrCacheBadge = "true";
  badgeSpan.textContent = APPROX_OCR_PACK_LABEL;

  titleLine.append(titleSpan, badgeSpan);

  const subSpan = document.createElement("div");
  subSpan.className = "ocr-precache-sub";
  subSpan.textContent =
    "PRE-CACHE ON WI-FI BEFORE ENTERING DEAD-ZONE HANGARS (100% ON-DEVICE)";

  infoCol.append(titleLine, subSpan);

  const dlBtn = document.createElement("button");
  dlBtn.type = "button";
  dlBtn.className = "btn-secondary ocr-precache-btn";
  if (options?.buttonId) {
    dlBtn.id = options.buttonId;
  }
  dlBtn.dataset.ocrPrecacheBtn = "true";
  dlBtn.textContent = "DOWNLOAD OFFLINE OCR ENGINE";

  wrap.append(infoCol, dlBtn);

  let busy = false;

  const refresh = (): void => {
    if (busy) return;
    void getOcrEngineCacheStatus().then((status) => {
      if (!wrap.isConnected && !options?.buttonId) return;
      if (status.cached) {
        badgeSpan.className = "pill pill-green";
        badgeSpan.textContent = `READY OFFLINE • ${status.sizeLabel}`;
        dlBtn.textContent = "DOWNLOAD OFFLINE OCR ENGINE";
        dlBtn.classList.add("is-cached");
        subSpan.textContent =
          "CACHED IN WNGMAN-OCR-V1 — WORKS IN AIRPLANE MODE WITH ZERO NETWORK";
      } else {
        badgeSpan.className = "pill";
        badgeSpan.textContent = status.sizeLabel;
        dlBtn.textContent = "DOWNLOAD OFFLINE OCR ENGINE";
        dlBtn.classList.remove("is-cached");
        subSpan.textContent =
          "PRE-CACHE ON WI-FI BEFORE ENTERING DEAD-ZONE HANGARS (100% ON-DEVICE)";
      }
    });
  };

  dlBtn.addEventListener("click", () => {
    if (busy) return;
    busy = true;
    dlBtn.disabled = true;
    void (async () => {
      const res = await precacheOcrEngineAssets((pct, label) => {
        dlBtn.textContent = `${pct}% — ${label}`;
      });
      busy = false;
      dlBtn.disabled = false;
      if (res.ok) {
        showToast(
          `OFFLINE OCR ENGINE READY (${formatByteSize(res.totalBytes)})`,
          "success"
        );
      } else {
        showToast(res.error, "error");
        subSpan.textContent = res.error;
      }
      refresh();
    })();
  });

  const unsub = onAppEvent("ocr_cache_changed", () => {
    refresh();
  });

  refresh();

  return {
    element: wrap,
    refresh,
    destroy: unsub
  };
}
