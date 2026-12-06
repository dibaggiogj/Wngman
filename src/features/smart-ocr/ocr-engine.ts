import {
  precacheOcrEngineAssets,
  resolveDeviceOcrCorePath,
  verifyWebAssemblyAllowed
} from "@features/smart-ocr/ocr-cache";
import { prepareVolatileOcrSample } from "@features/smart-ocr/ocr-preprocess";
import { recordDiagnosticError } from "@shared/lib/diagnostics";

export const OCR_UNAVAILABLE_NOTICE =
  "OFFLINE OCR UNAVAILABLE ON THIS DEVICE — USE QR SCAN OR PASTE LOTO";

const DEFAULT_OCR_TIMEOUT_MS = 10_000;

export interface OcrNormBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly px0: number;
  readonly py0: number;
  readonly px1: number;
  readonly py1: number;
}

export interface OcrWordItem {
  readonly id: string;
  readonly text: string;
  readonly confidence: number;
  readonly box: OcrNormBox;
}

export interface OcrLineItem {
  readonly id: string;
  readonly text: string;
  readonly tabbedText: string;
  readonly words: readonly OcrWordItem[];
  readonly box: OcrNormBox;
}

export interface OcrResultPayload {
  readonly rawText: string;
  readonly structuredText: string;
  readonly lines: readonly OcrLineItem[];
  readonly words: readonly OcrWordItem[];
  readonly width: number;
  readonly height: number;
}

export type RunLocalOcrResponse =
  | { readonly ok: true; readonly result: OcrResultPayload }
  | { readonly ok: false; readonly error: string };

export interface RunLocalOcrOptions {
  readonly timeoutMs?: number;
  readonly onProgress?: (pct: number, statusLabel: string) => void;
  readonly keepSampleAlive?: boolean;
}

type OcrTestOverrideFn = (
  source: Blob | File | HTMLCanvasElement,
  options?: RunLocalOcrOptions
) => Promise<RunLocalOcrResponse>;

let testOverrideRunner: OcrTestOverrideFn | null = null;

export function setLocalOcrTestRunner(runner: OcrTestOverrideFn | null): void {
  testOverrideRunner = runner;
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, Math.round(val * 10000) / 10000));
}

function toNormBox(
  bbox: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number },
  imgW: number,
  imgH: number
): OcrNormBox {
  const safeW = Math.max(1, imgW);
  const safeH = Math.max(1, imgH);
  return {
    x0: clamp01(bbox.x0 / safeW),
    y0: clamp01(bbox.y0 / safeH),
    x1: clamp01(bbox.x1 / safeW),
    y1: clamp01(bbox.y1 / safeH),
    px0: Math.round(bbox.x0),
    py0: Math.round(bbox.y0),
    px1: Math.round(bbox.x1),
    py1: Math.round(bbox.y1)
  };
}

/**
 * Reconstructs tab-separated table columns from horizontal word bounding-box gaps
 * so multi-column whiteboards, Excel printouts, and AMM C/B tables stay cleanly delimited.
 */
export function buildLineTextsFromWords(words: readonly OcrWordItem[]): {
  readonly text: string;
  readonly tabbedText: string;
} {
  if (words.length === 0) return { text: "", tabbedText: "" };
  const sorted = [...words].sort((a, b) => a.box.x0 - b.box.x0);
  const plainParts: string[] = [];
  const tabbedParts: string[] = [];

  let avgHeight = 0;
  for (const w of sorted) {
    avgHeight += Math.max(0.008, w.box.y1 - w.box.y0);
  }
  avgHeight /= sorted.length;
  const colGapThreshold = Math.max(0.022, avgHeight * 1.15);

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!;
    const cleanWord = cur.text.trim();
    if (!cleanWord) continue;
    plainParts.push(cleanWord);
    if (i === 0) {
      tabbedParts.push(cleanWord);
      continue;
    }
    const prev = sorted[i - 1]!;
    const gap = cur.box.x0 - prev.box.x1;
    tabbedParts.push(gap >= colGapThreshold ? `\t${cleanWord}` : ` ${cleanWord}`);
  }

  return {
    text: plainParts.join(" "),
    tabbedText: tabbedParts.join("")
  };
}

export async function runLocalOcr(
  source: Blob | File | HTMLCanvasElement,
  options: RunLocalOcrOptions = {}
): Promise<RunLocalOcrResponse> {
  const wasmAllowed = await verifyWebAssemblyAllowed();
  if (!wasmAllowed) {
    recordDiagnosticError("OCR", "WASM_COMPILE_BLOCKED");
    return { ok: false, error: OCR_UNAVAILABLE_NOTICE };
  }

  if (testOverrideRunner) {
    return testOverrideRunner(source, options);
  }

  // Ensure /ocr/* runtime files are populated in wngman-ocr-v1 on first Smart OCR tap
  const cacheReady = await precacheOcrEngineAssets((pct, label) => {
    options.onProgress?.(Math.round(pct * 0.45), label);
  });
  if (!cacheReady.ok) {
    return { ok: false, error: OCR_UNAVAILABLE_NOTICE };
  }

  let sample: Awaited<ReturnType<typeof prepareVolatileOcrSample>> | null = null;
  interface TerminableWorker {
    terminate: () => Promise<unknown>;
  }
  const holder: { worker: TerminableWorker | null } = { worker: null };
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  try {
    sample = await prepareVolatileOcrSample(source);
    const timeoutMs = options.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS;
    const corePath = resolveDeviceOcrCorePath();

    const tesseractMod = await import("tesseract.js");
    const createWorkerFn = tesseractMod.createWorker;

    const ocrPromise = (async (): Promise<OcrResultPayload> => {
      const worker = await createWorkerFn("eng", 1, {
        workerPath: "/ocr/worker.min.js",
        corePath,
        langPath: "/ocr",
        gzip: true,
        cacheMethod: "none",
        workerBlobURL: false,
        errorHandler: () => {
          // Handled via promise rejection below without uncaught worker throws
        },
        logger: (msg) => {
          if (typeof msg?.progress === "number") {
            const scaled = 45 + Math.round(msg.progress * 55);
            options.onProgress?.(
              Math.min(99, scaled),
              String(msg.status || "RECOGNIZING TEXT").toUpperCase()
            );
          }
        }
      });
      holder.worker = worker;

      await worker.setParameters({
        preserve_interword_spaces: "1"
      });

      const rec = await worker.recognize(
        sample!.ocrCanvas,
        {},
        { text: true, blocks: true }
      );

      const allWords: OcrWordItem[] = [];
      const rawLines: {
        readonly words: OcrWordItem[];
        readonly box: OcrNormBox;
        readonly fallbackText: string;
      }[] = [];

      let wordSeq = 0;
      for (const block of rec.data.blocks ?? []) {
        for (const para of block.paragraphs ?? []) {
          for (const ln of para.lines ?? []) {
            const lineWords: OcrWordItem[] = [];
            for (const wd of ln.words ?? []) {
              const txt = String(wd.text ?? "").trim();
              if (!txt) continue;
              wordSeq += 1;
              const wordItem: OcrWordItem = {
                id: `w_${wordSeq}`,
                text: txt,
                confidence: Number(wd.confidence ?? 0),
                box: toNormBox(wd.bbox, sample!.width, sample!.height)
              };
              allWords.push(wordItem);
              lineWords.push(wordItem);
            }
            const cleanLineText = String(ln.text ?? "").trim();
            if (lineWords.length > 0 || cleanLineText) {
              rawLines.push({
                words: lineWords,
                box: toNormBox(ln.bbox, sample!.width, sample!.height),
                fallbackText: cleanLineText
              });
            }
          }
        }
      }

      rawLines.sort((a, b) => a.box.y0 - b.box.y0);

      const lines: OcrLineItem[] = rawLines.map((entry, idx) => {
        const built =
          entry.words.length > 0
            ? buildLineTextsFromWords(entry.words)
            : { text: entry.fallbackText, tabbedText: entry.fallbackText };
        return {
          id: `ln_${idx + 1}`,
          text: built.text,
          tabbedText: built.tabbedText,
          words: entry.words,
          box: entry.box
        };
      });

      const structuredText =
        lines.length > 0
          ? lines.map((l) => l.tabbedText).join("\n")
          : String(rec.data.text ?? "").trim();

      return {
        rawText: String(rec.data.text ?? "").trim(),
        structuredText,
        lines,
        words: allWords,
        width: sample!.width,
        height: sample!.height
      };
    })();

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new Error("OCR_TIMEOUT"));
      }, timeoutMs);
    });

    const result = await Promise.race([ocrPromise, timeoutPromise]);
    options.onProgress?.(100, "OCR COMPLETE");
    return { ok: true, result };
  } catch {
    recordDiagnosticError("OCR", "ENGINE_EXEC_FAILED");
    return { ok: false, error: OCR_UNAVAILABLE_NOTICE };
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
    if (holder.worker) {
      try {
        await holder.worker.terminate();
      } catch {
        // Ignore worker termination cleanup errors
      }
    }
    if (sample && !options.keepSampleAlive) {
      sample.dispose();
    }
  }
}
