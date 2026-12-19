import {
  readDocumentBinary,
  saveDocumentLastPage,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  bindTouchPinchZoom,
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
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { setButtonIcon } from "@shared/ui/icons";

export const NO_SEARCHABLE_PDF_TEXT_MSG = "NO SEARCHABLE TEXT IN THIS PDF";

export interface MountPdfViewerOptions {
  readonly doc: LocalDocumentMeta;
  readonly toolbarEl: HTMLElement;
  readonly rightControlsEl: HTMLElement;
  readonly searchHostEl?: HTMLElement;
  readonly contentHostEl: HTMLElement;
  readonly saveBtn: HTMLButtonElement;
  readonly shareBtn: HTMLButtonElement | null;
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
  const target = scrollEl.querySelector<HTMLElement>(`.pdf-page-wrap[data-page-num="${pageNum}"]`);
  if (!target) return;

  const parentRect = scrollEl.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextTop = Math.max(0, scrollEl.scrollTop + (targetRect.top - parentRect.top) - 6);
  scrollEl.scrollTo({ top: nextTop, behavior });
}

export function mountPdfViewerPane(opts: MountPdfViewerOptions): MountedPdfViewerHandle {
  let disposed = false;
  let fitBaseScale = 1;
  let zoomPct = 100;
  let pdfScale = 1;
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
  const mkEl = createDomEl;
  const mkBtn = (cls: string, txt?: string, id?: string, aria?: string): HTMLButtonElement =>
    createDomBtn(cls, txt, undefined, id, aria);

  // 1. PDF Navigation Row (PG X / N pill + Inline Jump + Return-to-Top + Search)
  const navRow = mkEl("div", "pdf-nav-row");
  navRow.dataset.singleRow = "true";

  const pagePillBtn = mkBtn(
    "btn-secondary pdf-page-pill tabular-nums",
    "PG -- / --",
    "btn-pdf-page-pill",
    "JUMP TO PDF PAGE"
  );
  pagePillBtn.title = "JUMP TO PDF PAGE";
  pagePillBtn.disabled = true;

  const jumpInlineWrap = mkEl("div", "pdf-jump-inline hidden");
  const jumpInput = mkEl("input", "pdf-jump-input tabular-nums", undefined, "inp-pdf-page-jump");
  jumpInput.type = "text";
  jumpInput.inputMode = "numeric";
  jumpInput.setAttribute("autocorrect", "off");
  jumpInput.placeholder = "PG #";
  jumpInput.setAttribute("aria-label", "TARGET PDF PAGE NUMBER");

  const jumpGoBtn = mkBtn(
    "btn-primary pdf-jump-go-btn",
    "GO TO PAGE",
    "btn-pdf-page-go",
    "GO TO PAGE"
  );
  jumpGoBtn.title = "GO TO PAGE";
  jumpInlineWrap.append(jumpInput, jumpGoBtn);

  const topBtn = mkBtn("btn-secondary btn-icon-sq", undefined, "btn-pdf-top");
  setButtonIcon(topBtn, "arrowToTop", "RETURN TO PAGE 1");
  topBtn.disabled = true;

  const searchToggleBtn = mkBtn("btn-secondary btn-icon-sq", undefined, "btn-pdf-search-toggle");
  setButtonIcon(searchToggleBtn, "search", "SEARCH PDF");
  searchToggleBtn.disabled = true;

  navRow.append(pagePillBtn, jumpInlineWrap, topBtn, searchToggleBtn);

  // 2. Zoom + Save / Share / Fullscreen Row
  const zoomOutBtn = mkBtn("btn-secondary btn-xs doc-zoom-step-btn", "−", undefined, "ZOOM OUT");
  const zoomLabelBtn = mkBtn(
    "btn-secondary btn-xs tabular-nums doc-zoom-reset-btn",
    "100%",
    undefined,
    "RESET ZOOM"
  );
  const zoomInBtn = mkBtn("btn-secondary btn-xs doc-zoom-step-btn", "+", undefined, "ZOOM IN");
  const pinchResetBtn = mkBtn(
    "btn-secondary btn-xs tabular-nums doc-pinch-reset-pill",
    "100%",
    "btn-pdf-pinch-reset",
    "RESET ZOOM TO 100%"
  );

  opts.rightControlsEl.append(
    zoomOutBtn,
    zoomLabelBtn,
    zoomInBtn,
    opts.saveBtn,
    ...(opts.shareBtn ? [opts.shareBtn] : []),
    opts.fsBtn
  );
  opts.toolbarEl.insertBefore(navRow, opts.rightControlsEl);

  // 3. Slim Slide-Open PDF Search Strip
  const searchStrip = mkEl("div", "pdf-search-strip hidden", undefined, "pdf-search-strip");
  const searchInput = mkEl("input", "pdf-search-input", undefined, "inp-pdf-search");
  searchInput.type = "text";
  searchInput.placeholder = "SEARCH PDF (2+ CHARS)...";
  searchInput.autocomplete = "off";
  searchInput.setAttribute("aria-label", "SEARCH PDF");

  const searchControls = mkEl("div", "pdf-search-controls");
  searchControls.dataset.singleRow = "true";
  const searchStatusEl = mkEl(
    "span",
    "pdf-search-status tabular-nums",
    "0 / 0",
    "pdf-search-status"
  );

  const prevMatchBtn = mkBtn("btn-secondary btn-icon-sq", undefined, "btn-pdf-search-prev");
  setButtonIcon(prevMatchBtn, "chevronUp", "PREVIOUS MATCH");
  prevMatchBtn.disabled = true;

  const nextMatchBtn = mkBtn("btn-secondary btn-icon-sq", undefined, "btn-pdf-search-next");
  setButtonIcon(nextMatchBtn, "chevronDown", "NEXT MATCH");
  nextMatchBtn.disabled = true;

  const closeSearchBtn = mkBtn(
    "btn-secondary btn-icon-sq",
    "✕",
    "btn-pdf-search-close",
    "CLOSE PDF SEARCH"
  );
  closeSearchBtn.title = "CLOSE PDF SEARCH";

  searchControls.append(searchStatusEl, prevMatchBtn, nextMatchBtn, closeSearchBtn);
  searchStrip.append(searchInput, searchControls);
  if (opts.searchHostEl) {
    opts.searchHostEl.insertBefore(searchStrip, opts.contentHostEl);
  } else {
    opts.toolbarEl.insertAdjacentElement("afterend", searchStrip);
  }

  // 4. Canvas Scroll Stage & Optional Notes
  const scrollWrap = mkEl("div", "pdf-canvas-scroll");
  opts.contentHostEl.appendChild(scrollWrap);
  opts.fsBtn.addEventListener("click", () => opts.onOpenFullscreen(scrollWrap));

  if (opts.doc.notes) {
    opts.contentHostEl.appendChild(mkEl("div", "doc-viewer-notes", `NOTES: ${opts.doc.notes}`));
  }

  const syncPagePillText = (): void => {
    pagePillBtn.textContent = pdfLoaded ? `PG ${currentPage} / ${numPages}` : "PG -- / --";
  };

  const closeJumpInline = (): void => {
    opts.toolbarEl.classList.remove("is-jump-open");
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
        mark.className = isCurrent ? "pdf-search-highlight is-active" : "pdf-search-highlight";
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
          scrollWrap.scrollTop + (markRect.top - containerRect.top) - containerRect.height * 0.35
        );
        scrollWrap.scrollTo({ top: targetTop, behavior: "auto" });
      } else {
        scrollPageIntoContainer(scrollWrap, currentPage, "auto");
      }
    }
  };

  const commitPageJump = (rawTarget: number, behavior: ScrollBehavior = "auto"): void => {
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

  const resetSearchMatchesUi = (statusText: string): void => {
    activeMatches = [];
    activeMatchIdx = -1;
    prevMatchBtn.disabled = true;
    nextMatchBtn.disabled = true;
    searchStatusEl.textContent = statusText;
    clearHighlightOverlays();
  };

  const stepSearchMatch = (delta: 1 | -1): void => {
    if (activeMatches.length === 0) return;
    activeMatchIdx = stepPdfMatchIndex(activeMatchIdx, activeMatches.length, delta);
    searchStatusEl.textContent = `${activeMatchIdx + 1} / ${activeMatches.length}`;
    void focusActiveSearchMatch(true);
  };

  const commitJumpInput = (): void => {
    const parsed = Number.parseInt(jumpInput.value, 10);
    commitPageJump(Number.isFinite(parsed) ? parsed : currentPage);
  };

  pagePillBtn.addEventListener("click", () => {
    if (!pdfLoaded) return;
    jumpInput.spellcheck = false;
    jumpInput.value = String(currentPage);
    opts.toolbarEl.classList.add("is-jump-open");
    pagePillBtn.classList.add("hidden");
    jumpInlineWrap.classList.remove("hidden");
    jumpInput.focus();
    jumpInput.select();
  });

  jumpGoBtn.addEventListener("pointerdown", (ev) => ev.preventDefault());
  jumpGoBtn.addEventListener("click", commitJumpInput);

  jumpInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      commitJumpInput();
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
    if (pdfLoaded) commitPageJump(1, "auto");
  });

  const ensureSearchIndex = async (): Promise<PdfSearchIndex | null> => {
    if (cachedSearchIndex) return cachedSearchIndex;
    if (!activePdfDoc) return null;
    searchIndexPromise ??= extractPdfDocumentSearchIndex(activePdfDoc, () => disposed).then(
      (idx) => {
        if (!disposed) cachedSearchIndex = idx;
        return idx;
      }
    );
    return searchIndexPromise;
  };

  const runSearchQuery = async (scrollToActive: boolean): Promise<void> => {
    if (!searchOpen || !pdfLoaded) return;
    const index = await ensureSearchIndex();
    if (disposed || !searchOpen || !index) return;

    if (!index.hasExtractableText) {
      resetSearchMatchesUi(NO_SEARCHABLE_PDF_TEXT_MSG);
      return;
    }

    const q = searchInput.value.trim();
    if (q.length < 2) {
      resetSearchMatchesUi(q.length === 1 ? "TYPE 2+ CHARS" : "0 / 0");
      return;
    }

    activeMatches = findPdfSearchMatches(index, q);
    if (activeMatches.length === 0) {
      resetSearchMatchesUi("0 / 0");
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
    resetSearchMatchesUi("0 / 0");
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
    if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
      searchDebounceTimer = null;
      activeMatchIdx = 0;
      void runSearchQuery(true);
    }, 150);
  });

  searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      stepSearchMatch(ev.shiftKey ? -1 : 1);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeSearchStrip();
    }
  });

  prevMatchBtn.addEventListener("click", () => stepSearchMatch(-1));
  nextMatchBtn.addEventListener("click", () => stepSearchMatch(1));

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
  let queuedZoomPct: number | null = null;
  const applyZoomPct = (nextPct: number): void => {
    const clamped = Math.min(300, Math.max(50, Math.round(nextPct)));
    zoomPct = clamped;
    zoomLabelBtn.textContent = `${zoomPct}%`;
    if (zoomPct !== 100) {
      if (!pinchResetBtn.isConnected)
        opts.rightControlsEl.insertBefore(pinchResetBtn, opts.saveBtn);
    } else {
      pinchResetBtn.remove();
    }
    if (!canvasPool || isApplyingScale) {
      queuedZoomPct = clamped;
      return;
    }
    pdfScale = fitBaseScale * (clamped / 100);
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
        if (!disposed && queuedZoomPct !== null) {
          const pending = queuedZoomPct;
          queuedZoomPct = null;
          applyZoomPct(pending);
        }
      });
  };
  zoomOutBtn.addEventListener("click", () => applyZoomPct(zoomPct - 25));
  zoomInBtn.addEventListener("click", () => applyZoomPct(zoomPct + 25));
  zoomLabelBtn.addEventListener("click", () => applyZoomPct(100));
  pinchResetBtn.addEventListener("click", () => applyZoomPct(100));
  scrollWrap.addEventListener("scroll", onScroll, { passive: true });
  bindTouchPinchZoom(scrollWrap, () => zoomPct, applyZoomPct);

  const setStageMsg = (txt: string): void => {
    scrollWrap.textContent = "";
    scrollWrap.appendChild(mkEl("div", "empty-note", txt));
  };
  void (async () => {
    setStageMsg("RENDERING LOCAL PDF...");
    try {
      const [buffer, pdfjs] = await Promise.all([
        readDocumentBinary(opts.doc.id),
        loadLazyChunk("PDFJS_DIST", () => import("pdfjs-dist"))
      ]);
      if (disposed || !scrollWrap.isConnected) return;
      if (!buffer) {
        setStageMsg("LOCAL PDF NOT FOUND");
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
        onPageRendered: () => {
          if (searchOpen && activeMatches.length > 0) {
            renderVisiblePageHighlights();
          }
        },
        onFatalCanvasError: () => {
          recordDiagnosticError("PDF_VIEWER", "CANVAS_2D_NULL");
          if (scrollWrap.isConnected) {
            setStageMsg("CANVAS GRAPHICS MEMORY UNAVAILABLE — USE SAVE TO OPEN PDF NATIVELY");
          }
        }
      });
      fitBaseScale = canvasPool.fitBaseScale;
      zoomPct = 100;
      pdfScale = fitBaseScale;

      await canvasPool.syncVisibleWindow(currentPage);
      if (currentPage > 1) {
        suppressScrollTrackUntil = Date.now() + 360;
        scrollPageIntoContainer(scrollWrap, currentPage, "auto");
      }
      if (!disposed && queuedZoomPct !== null) {
        const pending = queuedZoomPct;
        queuedZoomPct = null;
        if (pending !== 100) applyZoomPct(pending);
      }
    } catch {
      recordDiagnosticError("PDF_VIEWER", "RENDER_FAILED");
      if (scrollWrap.isConnected) {
        setStageMsg("COULD NOT RENDER PDF — USE SHARE TO OPEN NATIVELY");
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
        void saveDocumentLastPage(opts.doc.id, clampPdfPage(currentPage, numPages));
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
