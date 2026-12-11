export interface PdfTextLikeItem {
  readonly str?: unknown;
  readonly transform?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly hasEOL?: unknown;
}

export interface PdfViewportLike {
  readonly width: number;
  readonly height: number;
  convertToViewportPoint(x: number, y: number): readonly number[];
}

export interface PdfPageLike {
  getViewport(params: { readonly scale: number }): PdfViewportLike;
  getTextContent(): Promise<{ readonly items: readonly PdfTextLikeItem[] }>;
  cleanup?: () => void;
}

export interface PdfDocumentLike {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
  destroy?: () => Promise<void> | void;
}

export interface PdfNormalizedRect {
  readonly leftPct: number;
  readonly topPct: number;
  readonly widthPct: number;
  readonly heightPct: number;
}

export interface IndexedPdfSpan {
  readonly str: string;
  readonly charStart: number;
  readonly charEnd: number;
  readonly tx: number;
  readonly ty: number;
  readonly pdfWidth: number;
  readonly pdfHeight: number;
}

export interface IndexedPdfPage {
  readonly pageNum: number;
  readonly viewport: PdfViewportLike;
  readonly fullText: string;
  readonly fullTextLower: string;
  readonly spans: readonly IndexedPdfSpan[];
}

export interface PdfSearchIndex {
  readonly numPages: number;
  readonly hasExtractableText: boolean;
  readonly pages: readonly IndexedPdfPage[];
}

export interface PdfSearchMatch {
  readonly matchIndex: number;
  readonly pageNum: number;
  readonly rects: readonly PdfNormalizedRect[];
}

export function clampPdfPage(rawPage: number | undefined, numPages: number): number {
  const safeTotal = Math.max(1, Math.floor(numPages || 1));
  if (typeof rawPage !== "number" || !Number.isFinite(rawPage)) {
    return 1;
  }
  return Math.min(safeTotal, Math.max(1, Math.floor(rawPage)));
}

export function stepPdfMatchIndex(
  currentIndex: number,
  totalMatches: number,
  delta: 1 | -1
): number {
  if (totalMatches <= 0) return -1;
  return (((currentIndex + delta) % totalMatches) + totalMatches) % totalMatches;
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(1, Math.max(0, val));
}

export function computeSpanSliceRect(
  span: IndexedPdfSpan,
  viewport: PdfViewportLike,
  sliceStartInSpan: number,
  sliceEndInSpan: number
): PdfNormalizedRect {
  const len = Math.max(1, span.str.length);
  const sRatio = clamp01(sliceStartInSpan / len);
  const eRatio = Math.max(sRatio + 1 / (len * 2), clamp01(sliceEndInSpan / len));

  const x1 = span.tx + span.pdfWidth * sRatio;
  const x2 = span.tx + span.pdfWidth * eRatio;
  const y1 = span.ty - span.pdfHeight * 0.22;
  const y2 = span.ty + span.pdfHeight * 0.92;

  const corners = [
    viewport.convertToViewportPoint(x1, y1),
    viewport.convertToViewportPoint(x2, y1),
    viewport.convertToViewportPoint(x1, y2),
    viewport.convertToViewportPoint(x2, y2)
  ];

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pt of corners) {
    const px = Number(pt[0] ?? 0);
    const py = Number(pt[1] ?? 0);
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }

  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);

  const leftPct = clamp01(minX / vw);
  const topPct = clamp01(minY / vh);
  const rightPct = clamp01(maxX / vw);
  const bottomPct = clamp01(maxY / vh);

  return {
    leftPct,
    topPct,
    widthPct: Math.max(0.006, rightPct - leftPct),
    heightPct: Math.max(0.01, bottomPct - topPct)
  };
}

export function buildIndexedPdfPage(
  pageNum: number,
  items: readonly PdfTextLikeItem[],
  viewport: PdfViewportLike
): IndexedPdfPage {
  const spans: IndexedPdfSpan[] = [];
  let fullText = "";

  for (const raw of items) {
    if (typeof raw.str !== "string" || raw.str.length === 0) {
      continue;
    }

    const str = raw.str;
    if (fullText.length > 0 && !/\s$/.test(fullText) && !/^\s/.test(str)) {
      fullText += " ";
    }

    const charStart = fullText.length;
    fullText += str;
    const charEnd = fullText.length;

    const tf = Array.isArray(raw.transform) ? raw.transform : [1, 0, 0, 1, 0, 0];
    const tx = Number(tf[4] ?? 0);
    const ty = Number(tf[5] ?? 0);
    const matrixHeight = Math.hypot(Number(tf[2] ?? 0), Number(tf[3] ?? 0));
    const rawHeight = typeof raw.height === "number" ? raw.height : 0;
    const pdfHeight = rawHeight > 0 ? rawHeight : matrixHeight > 0 ? matrixHeight : 10;
    const rawWidth = typeof raw.width === "number" ? raw.width : 0;
    const pdfWidth =
      rawWidth > 0 ? rawWidth : Math.max(4, str.length * pdfHeight * 0.55);

    spans.push({
      str,
      charStart,
      charEnd,
      tx,
      ty,
      pdfWidth,
      pdfHeight
    });

    if (Boolean(raw.hasEOL) && !/\s$/.test(fullText)) {
      fullText += "\n";
    }
  }

  return {
    pageNum,
    viewport,
    fullText,
    fullTextLower: fullText.toLowerCase(),
    spans
  };
}

export async function extractPdfDocumentSearchIndex(
  pdfDoc: PdfDocumentLike,
  isCancelled: () => boolean = () => false
): Promise<PdfSearchIndex | null> {
  const pages: IndexedPdfPage[] = [];
  let nonWhitespaceChars = 0;

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
    if (isCancelled()) return null;
    const page = await pdfDoc.getPage(pageNum);
    try {
      if (isCancelled()) return null;
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();
      if (isCancelled()) return null;

      const indexedPage = buildIndexedPdfPage(
        pageNum,
        textContent.items,
        viewport
      );
      nonWhitespaceChars += indexedPage.fullText.replace(/\s+/g, "").length;
      pages.push(indexedPage);
    } finally {
      try {
        page.cleanup?.();
      } catch {
        // Ignore cleanup errors on already-released page proxies
      }
    }
  }

  return {
    numPages: pdfDoc.numPages,
    hasExtractableText: nonWhitespaceChars > 0,
    pages
  };
}

export function findPdfSearchMatches(
  index: PdfSearchIndex,
  rawQuery: string
): readonly PdfSearchMatch[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query || !index.hasExtractableText) {
    return [];
  }

  const matches: PdfSearchMatch[] = [];
  const qLen = query.length;

  for (const page of index.pages) {
    if (!page.fullTextLower) continue;
    let searchFrom = 0;
    let spanHint = 0;

    while (searchFrom <= page.fullTextLower.length - qLen) {
      const hitStart = page.fullTextLower.indexOf(query, searchFrom);
      if (hitStart === -1) break;
      const hitEnd = hitStart + qLen;

      while (
        spanHint < page.spans.length &&
        page.spans[spanHint]!.charEnd <= hitStart
      ) {
        spanHint += 1;
      }

      const rects: PdfNormalizedRect[] = [];
      for (let i = spanHint; i < page.spans.length; i += 1) {
        const span = page.spans[i]!;
        if (span.charStart >= hitEnd) break;
        const overlapStart = Math.max(hitStart, span.charStart) - span.charStart;
        const overlapEnd = Math.min(hitEnd, span.charEnd) - span.charStart;
        if (overlapEnd > overlapStart) {
          rects.push(
            computeSpanSliceRect(span, page.viewport, overlapStart, overlapEnd)
          );
        }
      }

      if (rects.length > 0) {
        matches.push({
          matchIndex: matches.length,
          pageNum: page.pageNum,
          rects
        });
      }

      searchFrom = hitStart + Math.max(1, qLen);
    }
  }

  return matches;
}
