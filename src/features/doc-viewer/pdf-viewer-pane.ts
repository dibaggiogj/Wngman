import {
  readDocumentBinary,
  saveDocumentLastPage,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  createPdfWindowedCanvasPool,
  type PdfCanvasPoolController,
  type RenderablePdfDocument
} from "@features/doc-viewer/pdf-canvas-pool";
import {
  clampPdfPage,
  extractPdfDocumentSearchIndex,
  findPdfSearchMatches,
  stepPdfMatchIndex,
  type PdfSearchIndex,
  type PdfSearchMatch
} from "@features/doc-viewer/pdf-search-engine";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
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
    if (r.top <= focusY && r.bottom >= focusY) return pageNum;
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
  let isApplyingScale = false;
  let suppressScrollTrackUntil = 0;

  let scrollDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyLoadingTask: (() => void) | null = null;
  let activePdfDoc: RenderablePdfDocument | null = null;
  let canvasPool: PdfCanvasPoolController | null = null;

  let searchOpen = false;
  let searchIndexPromise: Promise<PdfSearchIndex | null> | null = null;
  let cachedSearchIndex: PdfSearchIndex | null = null;
  let activeMatches: readonly PdfSearchMatch[] = [];
  let activeMatchIdx = -1;

  const cancelPendingTimers = (): void => {
    if (scrollDebounceTimer !== null) {
      clearTimeout(scrollDebounceTimer);
      scrollDebounceTimer = null;
    }
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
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

  // 3. Slim Slide-Open PDF Search Strip
  const searchStrip = document.createElement("div");
  searchStrip.id = "pdf-search-strip";
  searchStrip.className = "pdf-search-strip hidden";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.id = "inp-pdf-search";
  searchInput.className = "pdf-search-input";
  searchInput.placeholder = "SEARCH PDF (2+ CHARS)...";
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

  const clearHighlightOverlays = (): void => {
    const layers = scrollWrap.querySelectorAll<HTMLElement>(".pdf-highlight-layer");
    layers.forEach((layer) => {
      layer.innerHTML = "";
    });
  };

  const renderVisiblePageHighlights = (): HTMLElement | null => {
    clearHighlightOverlays();
    if (!searchOpen || activeMatches.length === 0) return null;

    const restrictToWindow = activeMatches.length > 64;
    const mountedSet = restrictToWindow
      ? new Set<number>(canvasPool?.getMountedPageNumbers() ?? [currentPage])
      : null;
    let activeHighlightEl: HTMLElement | null = null;

    for (const match of activeMatches) {
      if (mountedSet && !mountedSet.has(match.pageNum)) continue;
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
    return activeHighlightEl;
  };

  const focusActiveSearchMatch = async (scrollToActive: boolean): Promise<void> => {
    if (!searchOpen || activeMatches.length === 0) {
      clearHighlightOverlays();
      return;
    }
    if (scrollToActive && activeMatchIdx >= 0 && activeMatches[activeMatchIdx]) {
      const activeMatch = activeMatches[activeMatchIdx]!;
      currentPage = clampPdfPage(activeMatch.pageNum, numPages);
      syncPagePillText();
      await canvasPool?.syncVisibleWindow(currentPage);
      void saveDocumentLastPage(opts.doc.id, currentPage);
    }

    const activeHighlightEl = renderVisiblePageHighlights();
    if (scrollToActive) {
      suppressScrollTrackUntil = Date.now() + 360;
      if (activeHighlightEl) {
        const containerRect = scrollWrap.getBoundingClientRect();
        const markRect = activeHighlightEl.getBoundingClientRect();
        const targetTop = Math.max(
          0,
          scrollWrap.scrollTop +
            (markRect.top - containerRect.top) -
            containerRect.height * 0.35
        );
        scrollWrap.scrollTo({ top: targetTop, behavior: "auto" });
      } else {
        scrollPageIntoContainer(scrollWrap, currentPage, "auto");
      }
    }
  };

  const commitPageJump = (
    rawTarget: number,
    behavior: ScrollBehavior = "auto"
  ): void => {
    if (!pdfLoaded) return;
    const targetPage = clampPdfPage(rawTarget, numPages);
    if (scrollDebounceTimer !== null) {
      clearTimeout(scrollDebounceTimer);
      scrollDebounceTimer = null;
    }
    currentPage = targetPage;
    syncPagePillText();
    closeJumpInline();
    suppressScrollTrackUntil = Date.now() + 360;
    scrollPageIntoContainer(scrollWrap, targetPage, behavior);
    void canvasPool?.syncVisibleWindow(targetPage).then(() => {
      renderVisiblePageHighlights();
    });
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

  jumpGoBtn.addEventListener("pointerdown", (ev) => ev.preventDefault());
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

  const ensureSearchIndex = async (): Promise<PdfSearchIndex | null> => {
    if (cachedSearchIndex) return cachedSearchIndex;
    if (!activePdfDoc) return null;
    if (!searchIndexPromise) {
      searchIndexPromise = extractPdfDocumentSearchIndex(
        activePdfDoc,
        () => disposed
      ).then((idx) => {
        if (!disposed) cachedSearchIndex = idx;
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
    if (q.length < 2) {
      activeMatches = [];
      activeMatchIdx = -1;
      prevMatchBtn.disabled = true;
      nextMatchBtn.disabled = true;
      searchStatusEl.textContent = q.length === 1 ? "TYPE 2+ CHARS" : "0 / 0";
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
    await focusActiveSearchMatch(scrollToActive);
  };

  const closeSearchStrip = (): void => {
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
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
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer);
    }
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      activeMatchIdx = 0;
      void runSearchQuery(true);
    }, 150);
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
        void focusActiveSearchMatch(true);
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
    void focusActiveSearchMatch(true);
  });

  nextMatchBtn.addEventListener("click", () => {
    if (activeMatches.length === 0) return;
    activeMatchIdx = stepPdfMatchIndex(activeMatchIdx, activeMatches.length, 1);
    searchStatusEl.textContent = `${activeMatchIdx + 1} / ${activeMatches.length}`;
    void focusActiveSearchMatch(true);
  });

  const onScroll = (): void => {
    if (disposed || !pdfLoaded || isApplyingScale) return;
    if (Date.now() < suppressScrollTrackUntil) return;

    const visiblePage = clampPdfPage(computeMostVisiblePage(scrollWrap), numPages);
    if (visiblePage !== currentPage) {
      currentPage = visiblePage;
      syncPagePillText();
      void canvasPool?.syncVisibleWindow(currentPage).then(() => {
        renderVisiblePageHighlights();
      });
    }

    if (scrollDebounceTimer !== null) {
      clearTimeout(scrollDebounceTimer);
    }
    scrollDebounceTimer = setTimeout(() => {
      scrollDebounceTimer = null;
      if (!disposed && pdfLoaded && !isApplyingScale) {
        void saveDocumentLastPage(opts.doc.id, currentPage);
      }
    }, 250);
  };
  scrollWrap.addEventListener("scroll", onScroll, { passive: true });

  void (async () => {
    scrollWrap.innerHTML = `<div class="empty-note">RENDERING LOCAL PDF...</div>`;
    try {
      const [buffer, pdfjs] = await Promise.all([
        readDocumentBinary(opts.doc.id),
        loadLazyChunk("PDFJS_DIST", () => import("pdfjs-dist"))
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
      if (disposed || !scrollWrap.isConnected) {
        void (pdfDoc as unknown as RenderablePdfDocument).destroy?.();
        destroyLoadingTask();
        return;
      }

      activePdfDoc = pdfDoc as unknown as RenderablePdfDocument;
      numPages = Math.max(1, pdfDoc.numPages);
      currentPage = clampPdfPage(opts.doc.lastPage, numPages);
      pdfLoaded = true;
      pagePillBtn.disabled = false;
      topBtn.disabled = false;
      searchToggleBtn.disabled = false;
      syncPagePillText();

      canvasPool = await createPdfWindowedCanvasPool({
        pdfDoc: activePdfDoc,
        scrollWrap,
        initialScale: pdfScale,
        onPageRendered: () => {
          if (searchOpen && activeMatches.length > 0) {
            renderVisiblePageHighlights();
          }
        },
        onFatalCanvasError: () => {
          recordDiagnosticError("PDF_VIEWER", "CANVAS_2D_NULL");
          if (scrollWrap.isConnected) {
            scrollWrap.innerHTML = `<div class="empty-note">CANVAS GRAPHICS MEMORY UNAVAILABLE — USE SHARE TO OPEN PDF NATIVELY</div>`;
          }
        }
      });

      await canvasPool.syncVisibleWindow(currentPage);
      if (currentPage > 1) {
        suppressScrollTrackUntil = Date.now() + 360;
        scrollPageIntoContainer(scrollWrap, currentPage, "auto");
      }

      const updatePdfScale = (nextScale: number): void => {
        if (!canvasPool || isApplyingScale) return;
        pdfScale = Math.min(2.5, Math.max(0.75, nextScale));
        zoomLabelBtn.textContent = `${Math.round(pdfScale * 100)}%`;
        isApplyingScale = true;
        const targetPage = currentPage;
        void canvasPool
          .rebuildForScale(pdfScale, targetPage)
          .then(() => {
            if (disposed) return;
            if (targetPage > 1) {
              suppressScrollTrackUntil = Date.now() + 360;
              scrollPageIntoContainer(scrollWrap, targetPage, "auto");
            }
            renderVisiblePageHighlights();
          })
          .finally(() => {
            isApplyingScale = false;
          });
      };

      zoomOutBtn.addEventListener("click", () => updatePdfScale(pdfScale - 0.25));
      zoomInBtn.addEventListener("click", () => updatePdfScale(pdfScale + 0.25));
      zoomLabelBtn.addEventListener("click", () => updatePdfScale(1.25));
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
      cancelPendingTimers();
      scrollWrap.removeEventListener("scroll", onScroll);
      if (pdfLoaded && numPages >= 1) {
        void saveDocumentLastPage(
          opts.doc.id,
          clampPdfPage(currentPage, numPages)
        );
      }
      canvasPool?.destroy();
      canvasPool = null;
      cachedSearchIndex = null;
      searchIndexPromise = null;
      const docToDestroy = activePdfDoc;
      activePdfDoc = null;
      try {
        void docToDestroy?.destroy?.();
      } catch {
        // Ignore pdfDoc destroy errors
      }
      destroyLoadingTask?.();
      destroyLoadingTask = null;
    }
  };
}
