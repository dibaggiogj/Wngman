import { beforeEach, describe, expect, it } from "vitest";
import {
  getDocumentById,
  initDocsStore,
  saveBinaryDocument,
  saveDocumentLastPage
} from "@entities/docs/store";
import {
  clampPdfPage,
  extractPdfDocumentSearchIndex,
  findPdfSearchMatches,
  stepPdfMatchIndex,
  type PdfDocumentLike,
  type PdfViewportLike
} from "@features/doc-viewer/pdf-search-engine";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

function makeMockViewport(width = 600, height = 800): PdfViewportLike {
  return {
    width,
    height,
    convertToViewportPoint(x: number, y: number): readonly number[] {
      return [x, height - y];
    }
  };
}

function makeMockPdfDoc(
  pageTextLists: readonly (readonly {
    readonly str: string;
    readonly x: number;
    readonly y: number;
    readonly width?: number;
    readonly height?: number;
  }[])[]
): PdfDocumentLike {
  const vp = makeMockViewport();
  return {
    numPages: pageTextLists.length,
    async getPage(pageNumber: number) {
      const items = (pageTextLists[pageNumber - 1] ?? []).map((item) => ({
        str: item.str,
        transform: [1, 0, 0, 1, item.x, item.y],
        width: item.width ?? Math.max(12, item.str.length * 7),
        height: item.height ?? 12,
        hasEOL: false
      }));
      return {
        getViewport: () => vp,
        getTextContent: async () => ({ items })
      };
    }
  };
}

describe("Q11.1 — PDF Page Jump, Text Search & DOCS_META lastPage Persistence", () => {
  beforeEach(async () => {
    await idbClear(IDB_STORES.DOCS_META);
    await idbClear(IDB_STORES.DOC_FOLDERS);
    await initDocsStore();
  });

  it("clamps PDF page numbers safely within 1..numPages", () => {
    expect(clampPdfPage(undefined, 12)).toBe(1);
    expect(clampPdfPage(Number.NaN, 12)).toBe(1);
    expect(clampPdfPage(0, 12)).toBe(1);
    expect(clampPdfPage(-5, 12)).toBe(1);
    expect(clampPdfPage(7.9, 12)).toBe(7);
    expect(clampPdfPage(42, 12)).toBe(12);
  });

  it("wraps ▲ / ▼ match navigation cleanly in both directions", () => {
    expect(stepPdfMatchIndex(0, 0, 1)).toBe(-1);
    expect(stepPdfMatchIndex(0, 5, 1)).toBe(1);
    expect(stepPdfMatchIndex(4, 5, 1)).toBe(0);
    expect(stepPdfMatchIndex(0, 5, -1)).toBe(4);
    expect(stepPdfMatchIndex(2, 5, -1)).toBe(1);
  });

  it("indexes multi-page PDF text case-insensitively across single and adjacent spans with normalized highlight boxes", async () => {
    const doc = makeMockPdfDoc([
      [
        { str: "HYDRAULIC PUMP PRESSURE CHECK", x: 60, y: 700, width: 220, height: 12 },
        { str: "VERIFY 3000 PSI NOMINAL", x: 60, y: 670, width: 180, height: 12 }
      ],
      [
        { str: "AUXILIARY", x: 60, y: 710, width: 80, height: 12 },
        { str: "PUMP", x: 146, y: 710, width: 42, height: 12 },
        { str: "BYPASS VALVE & PUMP CASE DRAIN", x: 60, y: 680, width: 240, height: 12 }
      ]
    ]);

    const index = await extractPdfDocumentSearchIndex(doc);
    expect(index).not.toBeNull();
    expect(index!.hasExtractableText).toBe(true);

    const pumpMatches = findPdfSearchMatches(index!, "pump");
    expect(pumpMatches).toHaveLength(3);
    expect(pumpMatches.map((m) => m.pageNum)).toEqual([1, 2, 2]);

    for (const match of pumpMatches) {
      expect(match.rects.length).toBeGreaterThanOrEqual(1);
      for (const r of match.rects) {
        expect(r.leftPct).toBeGreaterThanOrEqual(0);
        expect(r.leftPct + r.widthPct).toBeLessThanOrEqual(1.001);
        expect(r.topPct).toBeGreaterThanOrEqual(0);
        expect(r.topPct + r.heightPct).toBeLessThanOrEqual(1.001);
      }
    }

    // Cross-span phrase match ("AUXILIARY PUMP") produces rects spanning both text items
    const phraseMatches = findPdfSearchMatches(index!, "auxiliary pump");
    expect(phraseMatches).toHaveLength(1);
    expect(phraseMatches[0]!.pageNum).toBe(2);
    expect(phraseMatches[0]!.rects).toHaveLength(2);
  });

  it("detects un-OCR'd image-only PDFs with zero extractable text cleanly", async () => {
    const scannedDoc = makeMockPdfDoc([[], [{ str: "   ", x: 10, y: 10 }]]);
    const index = await extractPdfDocumentSearchIndex(scannedDoc);
    expect(index).not.toBeNull();
    expect(index!.hasExtractableText).toBe(false);
    expect(findPdfSearchMatches(index!, "torque")).toEqual([]);
  });

  it("persists additive lastPage on DOCS_META, preserves it on metadata edits, and resets when PDF binary changes", async () => {
    const pdfBytesV1 = new TextEncoder().encode("%PDF-1.4 MOCK PANEL BOOK V1");
    const saved = await saveBinaryDocument({
      title: "737NG PANEL BOOK",
      ataChapter: "24 ELEC",
      isGeneral: false,
      effectivity: ["737-800"],
      fileName: "737ng-panels.pdf",
      mimeType: "application/pdf",
      data: pdfBytesV1
    });
    expect(saved.lastPage).toBeUndefined();

    await saveDocumentLastPage(saved.id, 9);
    expect(getDocumentById(saved.id)?.lastPage).toBe(9);

    // Re-initialize from IndexedDB to confirm durable persistence
    await initDocsStore();
    expect(getDocumentById(saved.id)?.lastPage).toBe(9);

    // Editing metadata with identical PDF bytes preserves lastPage
    await saveBinaryDocument({
      id: saved.id,
      title: "737NG PANEL & CB BOOK",
      ataChapter: "24 ELEC",
      isGeneral: false,
      effectivity: ["737-800"],
      fileName: "737ng-panels.pdf",
      mimeType: "application/pdf",
      data: pdfBytesV1
    });
    expect(getDocumentById(saved.id)?.lastPage).toBe(9);

    // Replacing PDF binary with new bytes resets lastPage cleanly
    const pdfBytesV2 = new TextEncoder().encode("%PDF-1.4 MOCK PANEL BOOK V2 REVISED");
    await saveBinaryDocument({
      id: saved.id,
      title: "737NG PANEL & CB BOOK",
      ataChapter: "24 ELEC",
      isGeneral: false,
      effectivity: ["737-800"],
      fileName: "737ng-panels-v2.pdf",
      mimeType: "application/pdf",
      data: pdfBytesV2
    });
    expect(getDocumentById(saved.id)?.lastPage).toBeUndefined();
  });
});
