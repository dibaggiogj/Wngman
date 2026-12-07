import {
  readDocumentBinary,
  saveDocumentLastPage,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  clampPdfPage,
  extractPdfDocumentSearchIndex,
  findPdfSearchMatches,
  stepPdfMatchIndex,
  type PdfDocumentLike,
  type PdfPageLike,
  type PdfSearchIndex,
  type PdfSearchMatch
} from "@features/doc-viewer/pdf-search-engine";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { setButtonIcon } from "@shared/ui/icons";

export const NO_SEARCHABLE_PDF_TEXT_MSG = "NO SEARCHABLE TEXT IN THIS PDF";

export interface MountPdfViewerOptions {
  readonly doc: LocalDocumentMeta;
  readonly toolbarEl: HTMLElement;
  readonly rightControlsEl: HTMLElement;
  readonly contentHostEl: HTMLElement;
  readonly saveBtn: HTMLButtonElement;
  readonly shareBtn: HTMLButtonElement;
  readonly fsBtn: HTMLButtonElement;
  readonly onOpenFullscreen: (scrollWrap: HTMLElement) => void;
}

export interface MountedPdfViewerHandle {
  readonly destroy: () => void;
}

function computeMostVisiblePage(scrollEl: HTMLElement): number {
  const wraps = scrollEl.querySelectorAll<HTMLElement>(".pdf-page-wrap[data-page-num]");
  if (wraps.length === 0) return 1;

  const containerRect = scrollEl.getBoundingClientRect();
  const focusY = containerRect.top + Math.min(140, containerRect.height * 0.35);

  let bestPage = 1;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const wrap of Array.from(wraps)) {
    const pageNum = Number(wrap.dataset.pageNum ?? 1);
    const r = wrap.getBoundingClientRect();
    if (r.top <= focusY && r.bottom >= focusY) {
      return pageNum;
    }
    const dist = Math.min(Math.abs(r.top - focusY), Math.abs(r.bottom - focusY));
    if (dist < bestDist) {
      bestDist = dist;
      bestPage = pageNum;
    }
  }

  return bestPage;
}

function scrollPageIntoContainer(
  scrollEl: HTMLElement,
  pageNum: number,
  behavior: ScrollBehavior = "auto"
): void {
  if (pageNum <= 1) {
    scrollEl.scrollTo({ top: 0, behavior });
    return;
  }
  const target = scrollEl.querySelector<HTMLElement>(
    `.pdf-page-wrap[data-page-num="${pageNum}"]`
  );
  if (!target) return;

  const parentRect = scrollEl.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextTop = Math.max(
    0,
    scrollEl.scrollTop + (targetRect.top - parentRect.top) - 6
  );
  scrollEl.scrollTo({ top: nextTop, behavior });
}

export function mountPdfViewerPane(
  opts: MountPdfViewerOptions
): MountedPdfViewerHandle {
  let disposed = false;
  let pdfScale = 1.25;
  let numPages = 1;
  let currentPage = Math.max(1, Math.floor(opts.doc.lastPage ?? 1));
  let pdfLoaded = false;
  let isRenderingPages = false;
  let renderGeneration = 0;
  let suppressScrollTrackUntil = 0;

  let scrollDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyLoadingTask: (() => void) | null = null;
  let activePdfDoc: (PdfDocumentLike & {
    getPage(n: number): Promise<
      PdfPageLike & {
        render(params: {
          canvas: HTMLCanvasElement;
          canvasContext: CanvasRenderingContext2D;
          viewport: unknown;
        }): { readonly promise: Promise<void> };
      }
    >;
  }) | null = null;

  let searchOpen = false;
  let searchIndexPromise: Promise<PdfSearchIndex | null> | null = null;
  let cachedSearchIndex: PdfSearchIndex | null = null;
  let activeMatches: readonly PdfSearchMatch[] = [];
  let activeMatchIdx = -1;

  const cancelPendingLastPageDebounce = (): void => {
    if (scrollDebounceTimer !== null) {
      clearTimeout(scrollDebounceTimer);
      scrollDebounceTimer = null;
    }
  };

  // 1. PDF Navigation Row (PG X / N pill + Inline Jump + Return-to-Top ⤒ + Search 🔍)
  const navRow = document.createElement("div");
  navRow.className = "pdf-nav-row";
  navRow.dataset.singleRow = "true";

  const pagePillBtn = document.createElement("button");
  pagePillBtn.type = "button";
  pagePillBtn.id = "btn-pdf-page-pill";
  pagePillBtn.className = "btn-secondary pdf-page-pill tabular-nums";
  pagePillBtn.textContent = "PG -- / --";
  pagePillBtn.title = "JUMP TO PDF PAGE";
  pagePillBtn.setAttribute("aria-label", "JUMP TO PDF PAGE");
  pagePillBtn.disabled = true;

  const jumpInlineWrap = document.createElement("div");
  jumpInlineWrap.className = "pdf-jump-inline hidden";

  const jumpInput = document.createElement("input");
  jumpInput.type = "number";
  jumpInput.id = "inp-pdf-page-jump";
  jumpInput.className = "pdf-jump-input tabular-nums";
  jumpInput.inputMode = "numeric";
  jumpInput.min = "1";
  jumpInput.placeholder = "PG #";
  jumpInput.setAttribute("aria-label", "TARGET PDF PAGE NUMBER");

  const jumpGoBtn = document.createElement("button");
  jumpGoBtn.type = "button";
  jumpGoBtn.id = "btn-pdf-page-go";
  jumpGoBtn.className = "btn-primary pdf-jump-go-btn";
  jumpGoBtn.textContent = "GO";
  jumpGoBtn.title = "GO TO PAGE";
  jumpGoBtn.setAttribute("aria-label", "GO TO PAGE");

  jumpInlineWrap.append(jumpInput, jumpGoBtn);

  const topBtn = document.createElement("button");
  topBtn.type = "button";
  topBtn.id = "btn-pdf-top";
  topBtn.className = "btn-secondary btn-icon-sq";
  setButtonIcon(topBtn, "arrowToTop", "RETURN TO PAGE 1");
  topBtn.disabled = true;

  const searchToggleBtn = document.createElement("button");
  searchToggleBtn.type = "button";
  searchToggleBtn.id = "btn-pdf-search-toggle";
  searchToggleBtn.className = "btn-secondary btn-icon-sq";
  setButtonIcon(searchToggleBtn, "search", "SEARCH PDF");
  searchToggleBtn.disabled = true;

  navRow.append(pagePillBtn, jumpInlineWrap, topBtn, searchToggleBtn);

  // 2. Zoom + Save / Share / Fullscreen Row
  const zoomOutBtn = document.createElement("button");
  zoomOutBtn.type = "button";
  zoomOutBtn.className = "btn-secondary btn-xs";
  zoomOutBtn.textContent = "−";
  zoomOutBtn.setAttribute("aria-label", "ZOOM OUT");

  const zoomLabelBtn = document.createElement("button");
  zoomLabelBtn.type = "button";
  zoomLabelBtn.className = "btn-secondary btn-xs tabular-nums";
  zoomLabelBtn.textContent = "125%";
  zoomLabelBtn.setAttribute("aria-label", "RESET ZOOM");

  const zoomInBtn = document.createElement("button");
  zoomInBtn.type = "button";
  zoomInBtn.className = "btn-secondary btn-xs";
  zoomInBtn.textContent = "+";
  zoomInBtn.setAttribute("aria-label", "ZOOM IN");

  opts.rightControlsEl.append(
    zoomOutBtn,
    zoomLabelBtn,
    zoomInBtn,
    opts.saveBtn,
    opts.shareBtn,
    opts.fsBtn
  );
  opts.toolbarEl.insertBefore(navRow, opts.rightControlsEl);

  // 3. Slim Slide-Open PDF Search Strip directly beneath .doc-viewer-toolbar
  const searchStrip = document.createElement("div");
  searchStrip.id = "pdf-search-strip";
  searchStrip.className = "pdf-search-strip hidden";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.id = "inp-pdf-search";
  searchInput.className = "pdf-search-input";
  searchInput.placeholder = "SEARCH PDF...";
  searchInput.autocomplete = "off";
  searchInput.setAttribute("aria-label", "SEARCH PDF");

  const searchControls = document.createElement("div");
  searchControls.className = "pdf-search-controls";
  searchControls.dataset.singleRow = "true";

  const searchStatusEl = document.createElement("span");
  searchStatusEl.id = "pdf-search-status";
  searchStatusEl.className = "pdf-search-status tabular-nums";
  searchStatusEl.textContent = "0 / 0";

  const prevMatchBtn = document.createElement("button");
  prevMatchBtn.type = "button";
  prevMatchBtn.id = "btn-pdf-search-prev";
  prevMatchBtn.className = "btn-secondary btn-icon-sq";
  prevMatchBtn.textContent = "▲";
  prevMatchBtn.title = "PREVIOUS MATCH";
  prevMatchBtn.setAttribute("aria-label", "PREVIOUS MATCH");
  prevMatchBtn.disabled = true;

  const nextMatchBtn = document.createElement("button");
  nextMatchBtn.type = "button";
  nextMatchBtn.id = "btn-pdf-search-next";
  nextMatchBtn.className = "btn-secondary btn-icon-sq";
  nextMatchBtn.textContent = "▼";
  nextMatchBtn.title = "NEXT MATCH";
  nextMatchBtn.setAttribute("aria-label", "NEXT MATCH");
  nextMatchBtn.disabled = true;

  const closeSearchBtn = document.createElement("button");
  closeSearchBtn.type = "button";
  closeSearchBtn.id = "btn-pdf-search-close";
  closeSearchBtn.className = "btn-secondary btn-icon-sq";
  closeSearchBtn.textContent = "✕";
  closeSearchBtn.title = "CLOSE PDF SEARCH";
  closeSearchBtn.setAttribute("aria-label", "CLOSE PDF SEARCH");

  searchControls.append(
    searchStatusEl,
    prevMatchBtn,
    nextMatchBtn,
    closeSearchBtn
  );
  searchStrip.append(searchInput, searchControls);
  opts.toolbarEl.insertAdjacentElement("afterend", searchStrip);

  // 4. Canvas Scroll Stage & Optional Notes
  const scrollWrap = document.createElement("div");
  scrollWrap.className = "pdf-canvas-scroll";
  opts.contentHostEl.appendChild(scrollWrap);

  opts.fsBtn.addEventListener("click", () => opts.onOpenFullscreen(scrollWrap));

  if (opts.doc.notes) {
    const noteBox = document.createElement("div");
    noteBox.className = "doc-viewer-notes";
    noteBox.textContent = `NOTES: ${opts.doc.notes}`;
    opts.contentHostEl.appendChild(noteBox);
  }

  const syncPagePillText = (): void => {
    pagePillBtn.textContent = pdfLoaded
      ? `PG ${currentPage} / ${numPages}`
      : "PG -- / --";
  };

  const closeJumpInline = (): void => {
    jumpInlineWrap.classList.add("hidden");
    pagePillBtn.classList.remove("hidden");
  };

  const commitPageJump = (rawTarget: number, behavior: ScrollBehavior = "auto"): void => {
    if (!pdfLoaded) return;
    const targetPage = clampPdfPage(rawTarget, numPages);
    cancelPendingLastPageDebounce();
    currentPage = targetPage;
    syncPagePillText();
    closeJumpInline();
    suppressScrollTrackUntil = Date.now() + 360;
    scrollPageIntoContainer(scrollWrap, targetPage, behavior);
    void saveDocumentLastPage(opts.doc.id, targetPage);
  };

  pagePillBtn.addEventListener("click", () => {
    if (!pdfLoaded) return;
    jumpInput.max = String(numPages);
    jumpInput.value = String(currentPage);
    pagePillBtn.classList.add("hidden");
    jumpInlineWrap.classList.remove("hidden");
    jumpInput.focus();
    jumpInput.select();
  });

  jumpGoBtn.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
  });
  jumpGoBtn.addEventListener("click", () => {
    const parsed = Number.parseInt(jumpInput.value, 10);
    commitPageJump(Number.isFinite(parsed) ? parsed : currentPage);
  });

  jumpInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      const parsed = Number.parseInt(jumpInput.value, 10);
      commitPageJump(Number.isFinite(parsed) ? parsed : currentPage);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeJumpInline();
    }
  });

  jumpInlineWrap.addEventListener("focusout", (ev: FocusEvent) => {
    const nextTarget = ev.relatedTarget as Node | null;
    if (nextTarget && jumpInlineWrap.contains(nextTarget)) return;
    closeJumpInline();
  });

  topBtn.addEventListener("click", () => {
    if (!pdfLoaded) return;
    commitPageJump(1, "auto");
  });

  // 5. Amber Highlight Overlay Renderer
  const clearHighlightOverlays = (): void => {
    const layers = scrollWrap.querySelectorAll<HTMLElement>(".pdf-highlight-layer");
    layers.forEach((layer) => {
      layer.innerHTML = "";
    });
  };

  const renderHighlightOverlays = (scrollToActive: boolean): void => {
    clearHighlightOverlays();
    if (!searchOpen || activeMatches.length === 0) return;

    let activeHighlightEl: HTMLElement | null = null;
    for (const match of activeMatches) {
      const layer = scrollWrap.querySelector<HTMLElement>(
        `.pdf-page-wrap[data-page-num="${match.pageNum}"] .pdf-highlight-layer`
      );
      if (!layer) continue;
      const isCurrent = match.matchIndex === activeMatchIdx;

      for (const rect of match.rects) {
        const mark = document.createElement("div");
        mark.className = isCurrent
          ? "pdf-search-highlight is-active"
          : "pdf-search-highlight";
        mark.style.left = `${(rect.leftPct * 100).toFixed(3)}%`;
        mark.style.top = `${(rect.topPct * 100).toFixed(3)}%`;
        mark.style.width = `${(rect.widthPct * 100).toFixed(3)}%`;
        mark.style.height = `${(rect.heightPct * 100).toFixed(3)}%`;
        layer.appendChild(mark);
        if (isCurrent && !activeHighlightEl) {
          activeHighlightEl = mark;
        }
      }
    }

    if (scrollToActive && activeMatchIdx >= 0 && activeMatches[activeMatchIdx]) {
      const activeMatch = activeMatches[activeMatchIdx]!;
      currentPage = clampPdfPage(activeMatch.pageNum, numPages);
      syncPagePillText();
      cancelPendingLastPageDebounce();
      void saveDocumentLastPage(opts.doc.id, currentPage);

      if (activeHighlightEl) {
        const containerRect = scrollWrap.getBoundingClientRect();
        const markRect = activeHighlightEl.getBoundingClientRect();
        const targetTop = Math.max(
          0,
          scrollWrap.scrollTop +
            (markRect.top - containerRect.top) -
            containerRect.height * 0.35
        );
        suppressScrollTrackUntil = Date.now() + 360;
        scrollWrap.scrollTo({ top: targetTop, behavior: "auto" });
      } else {
        suppressScrollTrackUntil = Date.now() + 360;
        scrollPageIntoContainer(scrollWrap, currentPage, "auto");
      }
    }
  };

  const ensureSearchIndex = async (): Promise<PdfSearchIndex | null> => {
    if (cachedSearchIndex) return cachedSearchIndex;
    if (!activePdfDoc) return null;
    if (!searchIndexPromise) {
      searchIndexPromise = extractPdfDocumentSearchIndex(
        activePdfDoc,
        () => disposed
      ).then((idx) => {
        cachedSearchIndex = idx;
        return idx;
      });
    }
    return searchIndexPromise;
  };

  const runSearchQuery = async (scrollToActive: boolean): Promise<void> => {
    if (!searchOpen || !pdfLoaded) return;
    const index = await ensureSearchIndex();
    if (disposed || !searchOpen || !index) return;

    if (!index.hasExtractableText) {
      activeMatches = [];
      activeMatchIdx = -1;
      prevMatchBtn.disabled = true;
      nextMatchBtn.disabled = true;
      searchStatusEl.textContent = NO_SEARCHABLE_PDF_TEXT_MSG;
      clearHighlightOverlays();
      return;
    }

    const q = searchInput.value.trim();
    if (!q) {
      activeMatches = [];
      activeMatchIdx = -1;
      prevMatchBtn.disabled = true;
      nextMatchBtn.disabled = true;
      searchStatusEl.textContent = "0 / 0";
      clearHighlightOverlays();
      return;
    }

    activeMatches = findPdfSearchMatches(index, q);
    if (activeMatches.length === 0) {
      activeMatchIdx = -1;
      prevMatchBtn.disabled = true;
      nextMatchBtn.disabled = true;
      searchStatusEl.textContent = "0 / 0";
      clearHighlightOverlays();
      return;
    }

    if (activeMatchIdx < 0 || activeMatchIdx >= activeMatches.length) {
      activeMatchIdx = 0;
    }
    prevMatchBtn.disabled = false;
    nextMatchBtn.disabled = false;
    searchStatusEl.textContent = `${activeMatchIdx + 1} / ${activeMatches.length}`;
    renderHighlightOverlays(scrollToActive);
  };

  const closeSearchStrip = (): void => {
    searchOpen = false;
    searchToggleBtn.classList.remove("active-chip");
    searchStrip.classList.add("hidden");
    searchInput.value = "";
    activeMatches = [];
    activeMatchIdx = -1;
    prevMatchBtn.disabled = true;
    nextMatchBtn.disabled = true;
    searchStatusEl.textContent = "0 / 0";
    clearHighlightOverlays();
  };

  searchToggleBtn.addEventListener("click", () => {
    if (!pdfLoaded) return;
    if (searchOpen) {
      closeSearchStrip();
      return;
    }
    searchOpen = true;
    searchToggleBtn.classList.add("active-chip");
    searchStrip.classList.remove("hidden");
    searchInput.focus();
    void runSearchQuery(false);
  });

  closeSearchBtn.addEventListener("click", closeSearchStrip);

  searchInput.addEventListener("input", () => {
    activeMatchIdx = 0;
    void runSearchQuery(true);
  });

  searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      if (activeMatches.length > 0) {
        activeMatchIdx = stepPdfMatchIndex(
          activeMatchIdx,
          activeMatches.length,
          ev.shiftKey ? -1 : 1
        );
        searchStatusEl.textContent = `${activeMatchIdx + 1} / ${activeMatches.length}`;
        renderHighlightOverlays(true);
      }
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeSearchStrip();
    }
  });

  prevMatchBtn.addEventListener("click", () => {
    if (activeMatches.length === 0) return;
    activeMatchIdx = stepPdfMatchIndex(activeMatchIdx, activeMatches.length, -1);
    searchStatusEl.textContent = `${activeMatchIdx + 1} / ${activeMatches.length}`;
    renderHighlightOverlays(true);
  });

  nextMatchBtn.addEventListener("click", () => {
    if (activeMatches.length === 0) return;
    activeMatchIdx = stepPdfMatchIndex(activeMatchIdx, activeMatches.length, 1);
    searchStatusEl.textContent = `${activeMatchIdx + 1} / ${activeMatches.length}`;
    renderHighlightOverlays(true);
  });

  // 6. Live Scroll Page Tracking & 250ms Debounced lastPage Persistence
  const onScroll = (): void => {
    if (disposed || !pdfLoaded || isRenderingPages) return;
    if (Date.now() < suppressScrollTrackUntil) return;

    const visiblePage = clampPdfPage(computeMostVisiblePage(scrollWrap), numPages);
    if (visiblePage !== currentPage) {
      currentPage = visiblePage;
      syncPagePillText();
    }

    cancelPendingLastPageDebounce();
    scrollDebounceTimer = setTimeout(() => {
      scrollDebounceTimer = null;
      if (!disposed && pdfLoaded && !isRenderingPages) {
        void saveDocumentLastPage(opts.doc.id, currentPage);
      }
    }, 250);
  };
  scrollWrap.addEventListener("scroll", onScroll, { passive: true });

  // 7. PDF Loading, Canvas Rendering, Zoom & Automatic Resume
  void (async () => {
    scrollWrap.innerHTML = `<div class="empty-note">RENDERING LOCAL PDF...</div>`;
    try {
      const [buffer, pdfjs] = await Promise.all([
        readDocumentBinary(opts.doc.id),
        import("pdfjs-dist")
      ]);
      if (disposed || !scrollWrap.isConnected) return;
      if (!buffer) {
        scrollWrap.innerHTML = `<div class="empty-note">LOCAL PDF NOT FOUND</div>`;
        return;
      }

      pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";
      const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
      destroyLoadingTask = (): void => {
        void loadingTask.destroy();
      };
      const pdfDoc = await loadingTask.promise;
      if (disposed || !scrollWrap.isConnected) return;

      activePdfDoc = pdfDoc as unknown as typeof activePdfDoc;
      numPages = Math.max(1, pdfDoc.numPages);
      currentPage = clampPdfPage(opts.doc.lastPage, numPages);
      pdfLoaded = true;
      pagePillBtn.disabled = false;
      topBtn.disabled = false;
      searchToggleBtn.disabled = false;
      syncPagePillText();

      const renderAllPages = async (
        scaleVal: number,
        targetResumePage: number
      ): Promise<void> => {
        renderGeneration += 1;
        const currentGen = renderGeneration;
        isRenderingPages = true;
        scrollWrap.innerHTML = "";
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
          if (disposed || currentGen !== renderGeneration) return;
          const page = await pdfDoc.getPage(pageNum);
          if (disposed || currentGen !== renderGeneration) return;
          const viewport = page.getViewport({ scale: scaleVal });

          const pageWrap = document.createElement("div");
          pageWrap.className = "pdf-page-wrap";
          pageWrap.dataset.pageNum = String(pageNum);

          const stage = document.createElement("div");
          stage.className = "pdf-page-stage";

          const canvas = document.createElement("canvas");
          canvas.className = "pdf-page-canvas";
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;

          const highlightLayer = document.createElement("div");
          highlightLayer.className = "pdf-highlight-layer";

          stage.append(canvas, highlightLayer);

          const label = document.createElement("div");
          label.className = "pdf-page-label";
          label.textContent = `PAGE ${pageNum} OF ${pdfDoc.numPages}`;

          pageWrap.append(stage, label);
          scrollWrap.appendChild(pageWrap);

          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            await page.render({ canvas, canvasContext: ctx, viewport }).promise;
          }
        }

        if (disposed || currentGen !== renderGeneration) return;

        // Re-mount percentage-aligned amber highlight overlays on zoom without re-extracting
        if (searchOpen && activeMatches.length > 0) {
          renderHighlightOverlays(false);
        }

        if (targetResumePage > 1) {
          suppressScrollTrackUntil = Date.now() + 360;
          scrollPageIntoContainer(scrollWrap, targetResumePage, "auto");
        }
        currentPage = clampPdfPage(targetResumePage, numPages);
        syncPagePillText();
        isRenderingPages = false;
      };

      const updatePdfScale = (nextScale: number): void => {
        pdfScale = Math.min(2.5, Math.max(0.75, nextScale));
        zoomLabelBtn.textContent = `${Math.round(pdfScale * 100)}%`;
        void renderAllPages(pdfScale, currentPage);
      };
      zoomOutBtn.addEventListener("click", () => updatePdfScale(pdfScale - 0.25));
      zoomInBtn.addEventListener("click", () => updatePdfScale(pdfScale + 0.25));
      zoomLabelBtn.addEventListener("click", () => updatePdfScale(1.25));

      await renderAllPages(pdfScale, currentPage);
    } catch {
      recordDiagnosticError("PDF_VIEWER", "RENDER_FAILED");
      if (scrollWrap.isConnected) {
        scrollWrap.innerHTML = `<div class="empty-note">COULD NOT RENDER PDF — USE SHARE TO OPEN NATIVELY</div>`;
      }
    }
  })();

  return {
    destroy: () => {
      if (disposed) return;
      disposed = true;
      cancelPendingLastPageDebounce();
      scrollWrap.removeEventListener("scroll", onScroll);
      if (pdfLoaded && numPages >= 1) {
        void saveDocumentLastPage(opts.doc.id, clampPdfPage(currentPage, numPages));
      }
      destroyLoadingTask?.();
      destroyLoadingTask = null;
      activePdfDoc = null;
    }
  };
}
