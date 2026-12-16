import type {
  PdfDocumentLike,
  PdfPageLike
} from "@features/doc-viewer/pdf-search-engine";

export interface PdfRenderTaskLike {
  readonly promise: Promise<void>;
  cancel?: () => void;
}

export type RenderablePdfPage = PdfPageLike & {
  render(params: {
    canvas: HTMLCanvasElement;
    canvasContext: CanvasRenderingContext2D;
    viewport: unknown;
  }): PdfRenderTaskLike;
};

export type RenderablePdfDocument = Omit<PdfDocumentLike, "getPage"> & {
  getPage(n: number): Promise<RenderablePdfPage>;
};

export interface PdfCanvasPoolController {
  readonly fitBaseScale: number;
  readonly rebuildForScale: (
    scale: number,
    centerPage: number
  ) => Promise<void>;
  readonly syncVisibleWindow: (centerPage: number) => Promise<void>;
  readonly isPageCanvasRendered: (pageNum: number) => boolean;
  readonly getMountedPageNumbers: () => readonly number[];
  readonly destroy: () => void;
}

export function bindTouchPinchZoom(
  hostEl: HTMLElement,
  getPct: () => number,
  onCommitPct: (nextPct: number) => void
): void {
  let startDist = 0;
  let startPct = 100;
  let pendingPct: number | null = null;
  const dist = (t: TouchList): number =>
    t[0] && t[1]
      ? Math.hypot(t[1].clientX - t[0].clientX, t[1].clientY - t[0].clientY)
      : 0;

  hostEl.addEventListener(
    "touchstart",
    (ev: TouchEvent) => {
      if (ev.touches.length === 2) {
        startDist = dist(ev.touches);
        startPct = getPct();
        pendingPct = null;
      }
    },
    { passive: true }
  );
  hostEl.addEventListener(
    "touchmove",
    (ev: TouchEvent) => {
      if (ev.touches.length !== 2 || startDist < 8) return;
      ev.preventDefault();
      pendingPct = Math.min(
        300,
        Math.max(100, Math.round((startPct * (dist(ev.touches) / startDist)) / 5) * 5)
      );
    },
    { passive: false }
  );
  const finish = (): void => {
    startDist = 0;
    if (pendingPct !== null) {
      const next = pendingPct;
      pendingPct = null;
      onCommitPct(next);
    }
  };
  hostEl.addEventListener("touchend", finish, { passive: true });
  hostEl.addEventListener("touchcancel", finish, { passive: true });
}

interface PageSlotState {
  readonly pageNum: number;
  readonly wrapEl: HTMLElement;
  readonly stageEl: HTMLElement;
  readonly highlightLayerEl: HTMLElement;
  readonly canvasEl: HTMLCanvasElement;
  renderTask: PdfRenderTaskLike | null;
  activePageProxy: RenderablePdfPage | null;
  renderedScale: number;
}

const WINDOW_RADIUS = 2;
const MAX_CANVAS_PIXEL_AREA = 6_291_456; // ~2048 x 3072 iPadOS WebKit canvas safety cap

function releaseSlotResources(slot: PageSlotState): void {
  if (slot.renderTask) {
    try {
      slot.renderTask.cancel?.();
    } catch {
      // Ignore already-completed render cancellation
    }
    slot.renderTask = null;
  }
  if (slot.activePageProxy) {
    try {
      slot.activePageProxy.cleanup?.();
    } catch {
      // Ignore cleanup exception
    }
    slot.activePageProxy = null;
  }
  slot.canvasEl.width = 0;
  slot.canvasEl.height = 0;
  slot.canvasEl.style.width = "0px";
  slot.canvasEl.style.height = "0px";
  slot.highlightLayerEl.innerHTML = "";
  slot.renderedScale = 0;
}

export async function createPdfWindowedCanvasPool(options: {
  readonly pdfDoc: RenderablePdfDocument;
  readonly scrollWrap: HTMLElement;
  readonly initialScale?: number;
  readonly onPageRendered?: (pageNum: number) => void;
  readonly onFatalCanvasError?: () => void;
}): Promise<PdfCanvasPoolController> {
  const { pdfDoc, scrollWrap } = options;
  const totalPages = Math.max(1, pdfDoc.numPages);
  let disposed = false;
  let generation = 0;

  const firstPage = await pdfDoc.getPage(1);
  const baseUnitViewport = firstPage.getViewport({ scale: 1 });
  const baseUnitW = Math.max(200, baseUnitViewport.width || 612);
  const baseUnitH = Math.max(260, baseUnitViewport.height || 792);
  try {
    firstPage.cleanup?.();
  } catch {
    // Ignore cleanup errors
  }

  const availW = Math.max(220, (scrollWrap.clientWidth || 640) - 26);
  const fitBaseScale = Math.min(2.0, Math.max(0.42, availW / baseUnitW));
  let currentScale = options.initialScale ?? fitBaseScale;

  scrollWrap.innerHTML = "";
  const slots = new Map<number, PageSlotState>();

  for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
    const wrapEl = document.createElement("div");
    wrapEl.className = "pdf-page-wrap";
    wrapEl.dataset.pageNum = String(pageNum);

    const stageEl = document.createElement("div");
    stageEl.className = "pdf-page-stage";
    stageEl.style.width = `${Math.floor(baseUnitW * currentScale)}px`;
    stageEl.style.height = `${Math.floor(baseUnitH * currentScale)}px`;

    const canvasEl = document.createElement("canvas");
    canvasEl.className = "pdf-page-canvas";
    canvasEl.width = 0;
    canvasEl.height = 0;
    canvasEl.style.width = "0px";
    canvasEl.style.height = "0px";

    const highlightLayerEl = document.createElement("div");
    highlightLayerEl.className = "pdf-highlight-layer";
    stageEl.append(canvasEl, highlightLayerEl);

    const labelEl = document.createElement("div");
    labelEl.className = "pdf-page-label";
    labelEl.textContent = `PAGE ${pageNum} OF ${totalPages}`;

    wrapEl.append(stageEl, labelEl);
    scrollWrap.appendChild(wrapEl);

    slots.set(pageNum, {
      pageNum,
      wrapEl,
      stageEl,
      highlightLayerEl,
      canvasEl,
      renderTask: null,
      activePageProxy: null,
      renderedScale: 0
    });
  }

  const renderSingleSlot = async (
    slot: PageSlotState,
    scaleVal: number,
    gen: number
  ): Promise<void> => {
    if (disposed || gen !== generation) return;
    if (
      slot.canvasEl.width > 0 &&
      slot.renderedScale === scaleVal &&
      !slot.renderTask
    ) {
      return;
    }

    releaseSlotResources(slot);

    const page = await pdfDoc.getPage(slot.pageNum);
    if (disposed || gen !== generation) {
      try {
        page.cleanup?.();
      } catch {
        // Ignore cleanup errors
      }
      return;
    }

    slot.activePageProxy = page;
    const viewport = page.getViewport({ scale: scaleVal });
    const cssW = Math.max(1, Math.floor(viewport.width));
    const cssH = Math.max(1, Math.floor(viewport.height));
    slot.stageEl.style.width = `${cssW}px`;
    slot.stageEl.style.height = `${cssH}px`;

    const rawDpr = Math.min(
      typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
      2
    );
    const rawArea = cssW * rawDpr * (cssH * rawDpr);
    const areaClampRatio =
      rawArea > MAX_CANVAS_PIXEL_AREA
        ? Math.sqrt(MAX_CANVAS_PIXEL_AREA / rawArea)
        : 1;
    const effectiveDpr = Math.max(0.5, rawDpr * areaClampRatio);

    const canvas = slot.canvasEl;
    canvas.width = Math.max(1, Math.floor(cssW * effectiveDpr));
    canvas.height = Math.max(1, Math.floor(cssH * effectiveDpr));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      canvas.style.width = "0px";
      canvas.style.height = "0px";
      try {
        page.cleanup?.();
      } catch {
        // Ignore cleanup errors
      }
      slot.activePageProxy = null;
      options.onFatalCanvasError?.();
      throw new Error("CANVAS_2D_UNAVAILABLE");
    }

    ctx.setTransform(effectiveDpr, 0, 0, effectiveDpr, 0, 0);
    const task = page.render({ canvas, canvasContext: ctx, viewport });
    slot.renderTask = task;

    try {
      await task.promise;
      if (disposed || gen !== generation || canvas.width === 0) {
        return;
      }
      slot.renderedScale = scaleVal;
      options.onPageRendered?.(slot.pageNum);
    } catch {
      // Cancelled render task during scroll/zoom eviction is non-fatal
    } finally {
      if (slot.renderTask === task) {
        slot.renderTask = null;
      }
      if (slot.activePageProxy === page) {
        slot.activePageProxy = null;
      }
      try {
        page.cleanup?.();
      } catch {
        // Ignore cleanup errors
      }
    }
  };

  const syncVisibleWindow = async (centerPage: number): Promise<void> => {
    if (disposed) return;
    const gen = generation;
    const clampedCenter = Math.min(totalPages, Math.max(1, Math.floor(centerPage)));
    const minPage = Math.max(1, clampedCenter - WINDOW_RADIUS);
    const maxPage = Math.min(totalPages, clampedCenter + WINDOW_RADIUS);

    for (const [pNum, slot] of slots.entries()) {
      if (pNum < minPage || pNum > maxPage) {
        if (slot.canvasEl.width > 0 || slot.renderTask) {
          releaseSlotResources(slot);
        }
      }
    }

    const orderedWindow: number[] = [clampedCenter];
    for (let offset = 1; offset <= WINDOW_RADIUS; offset += 1) {
      if (clampedCenter + offset <= maxPage) orderedWindow.push(clampedCenter + offset);
      if (clampedCenter - offset >= minPage) orderedWindow.push(clampedCenter - offset);
    }

    for (const pNum of orderedWindow) {
      if (disposed || gen !== generation) return;
      const slot = slots.get(pNum);
      if (slot) {
        await renderSingleSlot(slot, currentScale, gen);
      }
    }
  };

  const rebuildForScale = async (
    nextScale: number,
    centerPage: number
  ): Promise<void> => {
    if (disposed) return;
    generation += 1;
    currentScale = nextScale;

    const estW = Math.max(1, Math.floor(baseUnitW * currentScale));
    const estH = Math.max(1, Math.floor(baseUnitH * currentScale));
    for (const slot of slots.values()) {
      releaseSlotResources(slot);
      slot.stageEl.style.width = `${estW}px`;
      slot.stageEl.style.height = `${estH}px`;
    }

    await syncVisibleWindow(centerPage);
  };

  const isPageCanvasRendered = (pageNum: number): boolean => {
    const slot = slots.get(pageNum);
    return Boolean(
      slot && slot.canvasEl.width > 0 && slot.renderedScale === currentScale
    );
  };

  const getMountedPageNumbers = (): readonly number[] => {
    const out: number[] = [];
    for (const [pNum, slot] of slots.entries()) {
      if (slot.canvasEl.width > 0) out.push(pNum);
    }
    return out;
  };

  const destroy = (): void => {
    if (disposed) return;
    disposed = true;
    generation += 1;
    for (const slot of slots.values()) {
      releaseSlotResources(slot);
    }
    slots.clear();
  };

  return {
    fitBaseScale,
    rebuildForScale,
    syncVisibleWindow,
    isPageCanvasRendered,
    getMountedPageNumbers,
    destroy
  };
}
