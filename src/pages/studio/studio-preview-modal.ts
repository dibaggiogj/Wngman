import {
  formatStudioFolderTrail,
  renderNonNavigatingAutoLinkPreview
} from "@pages/studio/studio-docs-folders";
import { getLiveStudioLotoActionTypes } from "@pages/studio/studio-loto-modals";
import type { ValidatedPackTaskEntry } from "@pages/studio/studio-schemas";
import type { StudioDocumentItem, StudioWorkspacePack } from "@pages/studio/studio-state";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { formatEtopsScopeG2Label, resolveTaskEtopsSignificant } from "@shared/lib/etops-rules";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createStatusSilhouette } from "@shared/ui/icons";
import { openCustomModal } from "@shared/ui/toast-modal";
import type * as PdfJsNamespace from "pdfjs-dist";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker, RenderTask } from "pdfjs-dist";

type PdfJsModule = typeof PdfJsNamespace;
type PdfWorkerInstance = PDFWorker;
type PdfDocumentProxy = PDFDocumentProxy & {
  readonly destroy?: () => Promise<void>;
};
type PdfLoadingTask = PDFDocumentLoadingTask;
type PdfRenderTask = RenderTask;

const STUDIO_PDF_WORKER_SRC = "/vendor/pdf.worker.min.mjs";

let cachedPdfjs: PdfJsModule | null = null;
let studioPdfWorker: PdfWorkerInstance | null = null;
let studioPdfWorkerPort: Worker | null = null;
let pdfPrewarmPromise: Promise<PdfJsModule> | null = null;

function startRawStudioPdfWorker(): {
  readonly port: Worker | null;
  readonly ready: Promise<boolean>;
} {
  if (typeof Worker === "undefined") {
    return { port: null, ready: Promise.resolve(false) };
  }
  try {
    const port = new Worker(STUDIO_PDF_WORKER_SRC, { type: "module" });
    const ready = new Promise<boolean>((resolve) => {
      const done = (ok: boolean): void => {
        port.removeEventListener("message", onMsg);
        port.removeEventListener("error", onErr);
        resolve(ok);
      };
      const onMsg = (): void => done(true);
      const onErr = (): void => done(false);
      port.addEventListener("message", onMsg);
      port.addEventListener("error", onErr);
    });
    return { port, ready };
  } catch {
    return { port: null, ready: Promise.resolve(false) };
  }
}

export function prewarmStudioPdfEngine(): Promise<PdfJsModule> {
  if (cachedPdfjs && studioPdfWorker && !studioPdfWorker.destroyed) {
    return Promise.resolve(cachedPdfjs);
  }
  if (pdfPrewarmPromise) return pdfPrewarmPromise;
  const raw =
    !studioPdfWorker || studioPdfWorker.destroyed
      ? startRawStudioPdfWorker()
      : { port: null, ready: Promise.resolve(false) };
  if (raw.port) {
    studioPdfWorkerPort = raw.port;
  }
  pdfPrewarmPromise = loadLazyChunk("STUDIO_PDFJS_DIST", () => import("pdfjs-dist")).then(
    async (pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = STUDIO_PDF_WORKER_SRC;
      cachedPdfjs = pdfjs;
      if (typeof Worker !== "undefined" && (!studioPdfWorker || studioPdfWorker.destroyed)) {
        try {
          const portReady =
            raw.port !== null && (await raw.ready) && studioPdfWorkerPort === raw.port;
          if (portReady && raw.port) {
            const w = pdfjs.PDFWorker.create({
              name: "studio-pdf-worker",
              port: raw.port
            });
            await w.promise;
            studioPdfWorker = w;
          } else {
            raw.port?.terminate();
            if (studioPdfWorkerPort === raw.port) {
              studioPdfWorkerPort = null;
            }
            if (pdfPrewarmPromise !== null) {
              const w = pdfjs.PDFWorker.create({ name: "studio-pdf-worker" });
              await w.promise;
              studioPdfWorker = w;
            }
          }
        } catch {
          studioPdfWorker?.destroy();
          studioPdfWorker = null;
          raw.port?.terminate();
          if (studioPdfWorkerPort === raw.port) {
            studioPdfWorkerPort = null;
          }
        }
      }
      return pdfjs;
    }
  );
  return pdfPrewarmPromise;
}

export async function openStudioPdfDocumentInRam(pdfBytes: Uint8Array): Promise<{
  readonly loadingTask: PdfLoadingTask;
  readonly pdfDoc: PdfDocumentProxy;
}> {
  const pdfjs = await prewarmStudioPdfEngine();
  const loadingTask = pdfjs.getDocument({
    data: pdfBytes.slice(),
    ...(studioPdfWorker && !studioPdfWorker.destroyed ? { worker: studioPdfWorker } : {}),
    disableWorkerRendering: true,
    useWorkerFetch: false,
    useWasm: false
  });
  const pdfDoc = (await loadingTask.promise) as PdfDocumentProxy;
  return { loadingTask, pdfDoc };
}

export function destroyStudioPdfEngine(): void {
  pdfPrewarmPromise = null;
  if (studioPdfWorker && !studioPdfWorker.destroyed) {
    try {
      studioPdfWorker.destroy();
    } catch {
      // Ignore worker teardown race
    }
  }
  studioPdfWorker = null;
  if (studioPdfWorkerPort) {
    try {
      studioPdfWorkerPort.terminate();
    } catch {
      // Ignore worker port teardown race
    }
  }
  studioPdfWorkerPort = null;
}

export interface StudioRamPreviewHandle {
  readonly destroy: () => void;
}

function buildMetaStripEl(text: string): HTMLElement {
  return studioEl("div", "studio-stat-readout slashed-nums", text);
}

export function mountStudioDocumentRamPreview(
  hostEl: HTMLElement,
  pack: StudioWorkspacePack,
  doc: StudioDocumentItem
): StudioRamPreviewHandle {
  hostEl.textContent = "";
  let disposed = false;
  let activeObjectUrl: string | null = null;
  let activeLoadingTask: PdfLoadingTask | null = null;
  let activePdfDoc: PdfDocumentProxy | null = null;
  let activeRenderTask: PdfRenderTask | null = null;
  let activeCanvas: HTMLCanvasElement | null = null;

  const destroy = (): void => {
    if (disposed) return;
    disposed = true;
    try {
      activeRenderTask?.cancel();
    } catch {
      // Ignore cancelled render task
    }
    activeRenderTask = null;
    if (activeCanvas) {
      activeCanvas.width = 0;
      activeCanvas.height = 0;
      activeCanvas = null;
    }
    if (activePdfDoc) {
      void activePdfDoc.destroy?.().catch(() => {});
      activePdfDoc = null;
    }
    if (activeLoadingTask) {
      void activeLoadingTask.destroy().catch(() => {});
      activeLoadingTask = null;
    }
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }
    hostEl.textContent = "";
  };

  const etopsEnabled = pack.etopsConfig.mode === "by_tail";
  const scopeText = doc.allFleets ? "GENERAL (NON-FLEET)" : doc.fleets.join(", ") || "ALL FLEETS";
  const etopsSuffix =
    etopsEnabled && !doc.allFleets && formatEtopsScopeG2Label(doc.etopsScope)
      ? ` • ${formatEtopsScopeG2Label(doc.etopsScope)}`
      : "";
  const ataAndScope =
    doc.allFleets && doc.ata === "GENERAL" ? scopeText : `${doc.ata} • ${scopeText}`;
  const trail = formatStudioFolderTrail(pack.folders, doc.folderId);
  hostEl.appendChild(
    buildMetaStripEl(`${doc.kind.toUpperCase()} • ${ataAndScope}${etopsSuffix} • ${trail}`)
  );

  if (doc.kind === "card") {
    const cardFrame = studioEl(
      "div",
      "studio-card-preview studio-preview-card-surface",
      undefined,
      "studio-preview-card-body"
    );
    renderNonNavigatingAutoLinkPreview(cardFrame, doc.cardBody, true);
    hostEl.appendChild(cardFrame);
    if (doc.notes) {
      hostEl.appendChild(studioEl("div", "studio-g2-note", `NOTES: ${doc.notes}`));
    }
    return { destroy };
  }

  if (!doc.binaryBytes || doc.binaryBytes.byteLength === 0) {
    hostEl.appendChild(
      studioEl("div", "empty-note", "BINARY PAYLOAD NOT AVAILABLE IN VOLATILE MEMORY")
    );
    return { destroy };
  }

  if (doc.kind === "image") {
    let scalePct = 100;
    const bar = studioEl("div", "studio-preview-toolbar");
    const outBtn = studioBtn(
      "−",
      "btn-secondary btn-icon-sq",
      () => applyZoom(scalePct - 25),
      "btn-studio-img-zoom-out"
    );
    outBtn.setAttribute("aria-label", "ZOOM OUT");
    const resetBtn = studioBtn(
      "100%",
      "btn-secondary slashed-nums",
      () => applyZoom(100),
      "btn-studio-img-zoom-reset"
    );
    const inBtn = studioBtn(
      "+",
      "btn-secondary btn-icon-sq",
      () => applyZoom(scalePct + 25),
      "btn-studio-img-zoom-in"
    );
    inBtn.setAttribute("aria-label", "ZOOM IN");
    bar.append(outBtn, resetBtn, inBtn);

    const stage = studioEl("div", "studio-preview-stage");
    const img = studioEl("img", "studio-preview-img", undefined, "studio-preview-image-el");
    img.alt = doc.title;
    img.draggable = false;
    activeObjectUrl = URL.createObjectURL(
      new Blob([doc.binaryBytes.slice()], { type: doc.mimeType || "image/png" })
    );
    img.src = activeObjectUrl;

    const applyZoom = (next: number): void => {
      scalePct = Math.min(250, Math.max(50, next));
      resetBtn.textContent = `${scalePct}%`;
      img.style.width = `${scalePct}%`;
    };

    stage.appendChild(img);
    hostEl.append(bar, stage);
    return { destroy };
  }

  let currentPage = 1;
  let totalPages = 1;
  let scale = 1.25;

  const bar = studioEl("div", "studio-preview-toolbar");
  const prevBtn = studioBtn(
    "PREV",
    "btn-secondary",
    () => {
      if (currentPage > 1) {
        currentPage -= 1;
        void renderPage();
      }
    },
    "btn-studio-pdf-prev"
  );
  prevBtn.disabled = true;
  const pageReadout = studioEl(
    "span",
    "studio-stat-readout slashed-nums",
    "LOADING PDF...",
    "studio-pdf-page-readout"
  );
  const nextBtn = studioBtn(
    "NEXT",
    "btn-secondary",
    () => {
      if (currentPage < totalPages) {
        currentPage += 1;
        void renderPage();
      }
    },
    "btn-studio-pdf-next"
  );
  nextBtn.disabled = true;
  const zoomOutBtn = studioBtn(
    "−",
    "btn-secondary btn-icon-sq",
    () => {
      scale = Math.max(0.75, scale - 0.25);
      void renderPage();
    },
    "btn-studio-pdf-zoom-out"
  );
  zoomOutBtn.setAttribute("aria-label", "ZOOM OUT");
  const zoomResetBtn = studioBtn(
    "125%",
    "btn-secondary slashed-nums",
    () => {
      scale = 1.25;
      void renderPage();
    },
    "btn-studio-pdf-zoom-reset"
  );
  const zoomInBtn = studioBtn(
    "+",
    "btn-secondary btn-icon-sq",
    () => {
      scale = Math.min(2.5, scale + 0.25);
      void renderPage();
    },
    "btn-studio-pdf-zoom-in"
  );
  zoomInBtn.setAttribute("aria-label", "ZOOM IN");
  bar.append(prevBtn, pageReadout, nextBtn, zoomOutBtn, zoomResetBtn, zoomInBtn);

  const stage = studioEl("div", "studio-preview-stage");
  const canvas = studioEl(
    "canvas",
    "studio-preview-pdf-canvas",
    undefined,
    "studio-preview-pdf-canvas"
  );
  activeCanvas = canvas;
  stage.appendChild(canvas);
  hostEl.append(bar, stage);

  const renderPage = async (): Promise<void> => {
    if (disposed || !activePdfDoc || !activeCanvas) return;
    pageReadout.textContent = `PG ${currentPage} / ${totalPages}`;
    prevBtn.disabled = currentPage <= 1;
    nextBtn.disabled = currentPage >= totalPages;
    zoomResetBtn.textContent = `${Math.round(scale * 100)}%`;
    try {
      activeRenderTask?.cancel();
    } catch {
      // Ignore cancel race
    }
    try {
      const page = await activePdfDoc.getPage(currentPage);
      if (disposed || !activeCanvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const viewport = page.getViewport({ scale: scale * dpr });
      activeCanvas.width = Math.max(1, Math.floor(viewport.width));
      activeCanvas.height = Math.max(1, Math.floor(viewport.height));
      activeCanvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
      activeCanvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
      const ctx = activeCanvas.getContext("2d");
      if (!ctx) throw new Error("CANVAS UNAVAILABLE");
      const task = page.render({
        canvasContext: ctx,
        canvas: activeCanvas,
        viewport
      });
      activeRenderTask = task;
      await task.promise;
    } catch (err: unknown) {
      const name = (err as { readonly name?: string })?.name ?? "";
      if (disposed || name === "RenderingCancelledException") return;
      pageReadout.textContent = "PDF RENDER FAILED";
    }
  };

  const pdfBytesCopy = doc.binaryBytes.slice();
  void prewarmStudioPdfEngine()
    .then(async (pdfjs) => {
      if (disposed) return;
      const loadingTask = pdfjs.getDocument({
        data: pdfBytesCopy,
        ...(studioPdfWorker && !studioPdfWorker.destroyed ? { worker: studioPdfWorker } : {}),
        disableWorkerRendering: true,
        useWorkerFetch: false,
        useWasm: false
      });
      activeLoadingTask = loadingTask;
      const pdfDoc = (await loadingTask.promise) as PdfDocumentProxy;
      if (disposed) {
        void pdfDoc.destroy?.().catch(() => {});
        return;
      }
      activePdfDoc = pdfDoc;
      totalPages = Math.max(1, pdfDoc.numPages);
      currentPage = 1;
      await renderPage();
    })
    .catch(() => {
      if (!disposed) pageReadout.textContent = "UNABLE TO RENDER PDF IN MEMORY";
    });

  return { destroy };
}

export function mountStudioTaskRamPreview(
  hostEl: HTMLElement,
  pack: StudioWorkspacePack,
  task: ValidatedPackTaskEntry,
  simulatedEtopsTail?: boolean
): StudioRamPreviewHandle {
  hostEl.textContent = "";
  const etopsEnabled = pack.etopsConfig.mode === "by_tail";
  const scopeText = task.allFleets ? "ALL FLEETS" : task.fleets.join(", ") || "ALL FLEETS";
  const etopsSuffix =
    etopsEnabled && formatEtopsScopeG2Label(task.etopsScope)
      ? ` • ${formatEtopsScopeG2Label(task.etopsScope)}`
      : "";
  hostEl.appendChild(buildMetaStripEl(`TASK • ${task.ata} • ${scopeText}${etopsSuffix}`));

  if (etopsEnabled) {
    const resolved = resolveTaskEtopsSignificant({
      etopsScope: task.etopsScope,
      etopsSignificantOverride: task.etopsSignificantOverride,
      ata: task.ata,
      etopsAtaChapters: pack.etopsConfig.etopsAtaChapters
    });
    const showSig = resolved.effective && (simulatedEtopsTail === undefined || simulatedEtopsTail);
    if (showSig) {
      const sigBanner = document.createElement("div");
      sigBanner.id = "studio-preview-task-etops-banner";
      sigBanner.className = "studio-preview-etops-banner";
      sigBanner.append(
        createStatusSilhouette("caution"),
        document.createTextNode(
          resolved.autoMatchedAta
            ? `ETOPS SIGNIFICANT TASK (ATA ${resolved.autoMatchedAta})`
            : "ETOPS SIGNIFICANT TASK (MANUAL OVERRIDE)"
        )
      );
      hostEl.appendChild(sigBanner);
    }
  }

  const appendStepsBlock = (
    title: string,
    rows: readonly { readonly primary: string; readonly sub?: string }[]
  ): void => {
    const sec = document.createElement("div");
    sec.className = "studio-section";
    const h = document.createElement("h4");
    h.className = "studio-section-title slashed-nums";
    h.textContent = `${title} (${rows.length})`;
    sec.appendChild(h);
    if (rows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "studio-g2-note";
      empty.textContent = "NONE";
      sec.appendChild(empty);
    } else {
      const list = document.createElement("div");
      list.className = "studio-divided-list";
      rows.forEach((r, idx) => {
        const row = document.createElement("div");
        row.className = "studio-list-row";
        const body = document.createElement("div");
        body.className = "studio-row-body";
        const p = document.createElement("div");
        p.className = "studio-row-primary slashed-nums";
        p.textContent = `${idx + 1}. ${r.primary}`;
        body.appendChild(p);
        if (r.sub) {
          const s = document.createElement("div");
          s.className = "studio-row-meta";
          s.textContent = r.sub;
          body.appendChild(s);
        }
        row.appendChild(body);
        list.appendChild(row);
      });
      sec.appendChild(list);
    }
    hostEl.appendChild(sec);
  };

  const liveTypes = getLiveStudioLotoActionTypes(pack.lotoConfig);
  const typeById = new Map(liveTypes.map((t) => [t.id, t.label]));

  appendStepsBlock(
    "LOTO STEPS",
    task.lotoSteps.map((s) => {
      const typeLbl = typeById.get(s.type) ?? s.type.toUpperCase();
      const customPairs = Object.entries(s.custom ?? {})
        .filter(([k, v]) => Boolean(v) && k.trim().toUpperCase() !== "_ETOPS_SIG")
        .map(([k, v]) => `${k}: ${v}`)
        .join(" • ");
      return {
        primary: `[${typeLbl}] ${s.location} — ${s.description}`,
        ...(customPairs ? { sub: customPairs } : {})
      };
    })
  );
  appendStepsBlock(
    "COWLS / DOORS",
    task.cowlSteps.map((s) => ({ primary: s.label }))
  );
  appendStepsBlock(
    "NOTES",
    task.noteSteps.map((s) => ({ primary: s.text }))
  );

  return {
    destroy: () => {
      hostEl.textContent = "";
    }
  };
}

function openRamPreviewDialog(
  id: string,
  title: string,
  size: "lg" | "xl",
  closeId: string,
  mountFn: (host: HTMLElement) => StudioRamPreviewHandle
): void {
  let activeHandle: StudioRamPreviewHandle | null = null;
  openCustomModal({
    id,
    title,
    size,
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const host = studioEl("div", "studio-preview-host");
      activeHandle = mountFn(host);
      const actions = studioEl("div", "modal-actions");
      actions.appendChild(studioBtn("CLOSE", "btn-secondary", handle.close, closeId));
      bodyEl.append(host, actions);
    },
    onClose: () => {
      activeHandle?.destroy();
      activeHandle = null;
    }
  });
}

export function openStudioDocumentPreviewModal(
  pack: StudioWorkspacePack,
  doc: StudioDocumentItem
): void {
  openRamPreviewDialog(
    "modal_studio_doc_preview",
    `PREVIEW — ${doc.title}`,
    "xl",
    "btn-studio-doc-preview-close",
    (host) => mountStudioDocumentRamPreview(host, pack, doc)
  );
}

export function openStudioTaskPreviewModal(
  pack: StudioWorkspacePack,
  task: ValidatedPackTaskEntry
): void {
  openRamPreviewDialog(
    "modal_studio_task_preview",
    `PREVIEW — ${task.title}`,
    "lg",
    "btn-studio-task-preview-close",
    (host) => mountStudioTaskRamPreview(host, pack, task)
  );
}
