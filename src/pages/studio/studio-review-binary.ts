import { isSafeRelativeZipEntryPath } from "@features/backup-io/backup-schemas";
import { executeUnzipPass2EntriesSync } from "@features/backup-io/backup-zip.worker";
import type { StudioComparablePackSnapshot } from "@pages/studio/studio-diff-engine";
import { verifyStrictBinaryMagicBytes } from "@pages/studio/studio-fs";
import { openStudioPdfDocumentInRam } from "@pages/studio/studio-preview-modal";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { LIMITS } from "@shared/config/constants";
import { sha256Hex } from "@shared/lib/format";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";

type PdfDocWithDestroy = PDFDocumentProxy & {
  readonly destroy?: () => Promise<void>;
};

export interface ExtractedSingleBinaryDoc {
  readonly bytes: Uint8Array;
  readonly kind: "pdf" | "image";
  readonly mimeType: string;
  readonly title: string;
}

export interface StudioBinaryCompareHandle {
  readonly destroy: () => void;
}

/**
 * Lazily extracts strictly a single document's binary payload in volatile RAM
 * across all 3 source modes (ZIP IN MEMORY, FOLDER RELEASES/*.zip or live RAM,
 * and Standalone BASE .ZIP vs PROPOSED .ZIP), enforcing per-file MAX_DOC_BYTES,
 * 250 MB zip-bomb cap, strict magic-byte sniffing, and SHA-256 verification.
 */
export async function extractSingleSnapshotDocBinary(
  snapshot: StudioComparablePackSnapshot | null,
  docId: string
): Promise<ExtractedSingleBinaryDoc> {
  if (!snapshot) {
    throw new Error("SNAPSHOT NOT AVAILABLE IN VOLATILE MEMORY");
  }
  const locator = snapshot.binaryHolder.locators.get(docId);
  if (!locator) {
    throw new Error("BINARY DOCUMENT NOT FOUND IN SNAPSHOT");
  }

  let bytes: Uint8Array | undefined;
  if (locator.memoryBytes && locator.memoryBytes.byteLength > 0) {
    bytes = locator.memoryBytes;
  } else if (locator.zipEntryPath && snapshot.binaryHolder.archiveBytes) {
    if (!isSafeRelativeZipEntryPath(locator.zipEntryPath)) {
      throw new Error("UNSAFE FILE PATH IN .ZIP MANIFEST BLOCKED");
    }
    const extracted = executeUnzipPass2EntriesSync(snapshot.binaryHolder.archiveBytes, [
      locator.zipEntryPath
    ]);
    bytes = extracted[locator.zipEntryPath];
  }

  if (!bytes || bytes.byteLength === 0) {
    throw new Error(`MISSING BINARY PAYLOAD FOR "${locator.title}"`);
  }
  if (bytes.byteLength > LIMITS.MAX_DOC_BYTES) {
    throw new Error("DOCUMENT IN .ZIP EXCEEDS 15 MB PER-FILE SAFETY LIMIT");
  }

  const sniffed = verifyStrictBinaryMagicBytes(bytes);
  if (locator.sha256) {
    const actualSha = await sha256Hex(bytes);
    if (actualSha !== locator.sha256) {
      throw new Error(`CHECKSUM MISMATCH FOR "${locator.title}"`);
    }
  }

  return {
    bytes,
    kind: sniffed.kind,
    mimeType: sniffed.mimeType,
    title: locator.title
  };
}

interface PdfSideSlot {
  loadingTask: PDFDocumentLoadingTask | null;
  pdfDoc: PdfDocWithDestroy | null;
  renderTask: RenderTask | null;
  canvas: HTMLCanvasElement | null;
  numPages: number;
  page: number;
}

function makeEmptyPdfSlot(): PdfSideSlot {
  return {
    loadingTask: null,
    pdfDoc: null,
    renderTask: null,
    canvas: null,
    numPages: 1,
    page: 1
  };
}

function destroyPdfSideSlot(slot: PdfSideSlot): void {
  try {
    slot.renderTask?.cancel();
  } catch {
    // Ignore cancelled render task
  }
  slot.renderTask = null;
  if (slot.canvas) {
    slot.canvas.width = 0;
    slot.canvas.height = 0;
    slot.canvas = null;
  }
  if (slot.pdfDoc) {
    void slot.pdfDoc.destroy?.().catch(() => {});
    slot.pdfDoc = null;
  }
  if (slot.loadingTask) {
    void slot.loadingTask.destroy().catch(() => {});
    slot.loadingTask = null;
  }
}

function buildZoomAndCloseCluster(params: {
  readonly closeLabel: string;
  readonly onZoomDelta: (deltaPct: number) => void;
  readonly onZoomReset: () => void;
  readonly onCloseClick: () => void;
}): { readonly cluster: HTMLElement; readonly resetBtn: HTMLButtonElement } {
  const { closeLabel, onZoomDelta, onZoomReset, onCloseClick } = params;
  const cluster = studioEl("div", "studio-inline-actions");
  const outBtn = studioBtn(
    "−",
    "btn-secondary btn-icon-sq",
    () => onZoomDelta(-25),
    "btn-studio-review-zoom-out"
  );
  outBtn.setAttribute("aria-label", "ZOOM OUT");
  const resetBtn = studioBtn(
    "100%",
    "btn-secondary slashed-nums",
    onZoomReset,
    "btn-studio-review-zoom-reset"
  );
  const inBtn = studioBtn(
    "+",
    "btn-secondary btn-icon-sq",
    () => onZoomDelta(25),
    "btn-studio-review-zoom-in"
  );
  inBtn.setAttribute("aria-label", "ZOOM IN");
  const closeBtn = studioBtn(
    closeLabel,
    "btn-secondary",
    onCloseClick,
    "btn-studio-review-close-compare"
  );
  cluster.append(outBtn, resetBtn, inBtn, closeBtn);
  return { cluster, resetBtn };
}

export function mountStudioReviewBinaryCompare(params: {
  readonly hostEl: HTMLElement;
  readonly docId: string;
  readonly kind: "pdf" | "image";
  readonly mode: "compare" | "preview_single";
  readonly baselineSnap: StudioComparablePackSnapshot | null;
  readonly proposedSnap: StudioComparablePackSnapshot;
  readonly leftColLabel: string;
  readonly rightColLabel: string;
  readonly onClose: () => void;
}): StudioBinaryCompareHandle {
  const {
    hostEl,
    docId,
    kind,
    mode,
    baselineSnap,
    proposedSnap,
    leftColLabel,
    rightColLabel,
    onClose
  } = params;
  hostEl.textContent = "";

  let disposed = false;
  const leftPdf = makeEmptyPdfSlot();
  const rightPdf = makeEmptyPdfSlot();
  const objectUrls: string[] = [];

  const destroy = (): void => {
    if (disposed) return;
    disposed = true;
    destroyPdfSideSlot(leftPdf);
    destroyPdfSideSlot(rightPdf);
    while (objectUrls.length > 0) {
      const u = objectUrls.pop();
      if (u) URL.revokeObjectURL(u);
    }
    hostEl.textContent = "";
  };

  const wrap = studioEl(
    "div",
    "studio-review-binary-wrap",
    undefined,
    "studio-review-binary-stage"
  );
  const statusEl = studioEl("div", "studio-g2-note", "EXTRACTING DOCUMENT IN VOLATILE MEMORY...");
  wrap.appendChild(statusEl);
  hostEl.appendChild(wrap);

  const isSingle = mode === "preview_single";
  const singleSourceSnap = proposedSnap.binaryHolder.locators.has(docId)
    ? proposedSnap
    : baselineSnap;

  if (kind === "image") {
    void (async () => {
      try {
        const pairs = isSingle
          ? [await extractSingleSnapshotDocBinary(singleSourceSnap, docId)]
          : await Promise.all([
              extractSingleSnapshotDocBinary(baselineSnap, docId),
              extractSingleSnapshotDocBinary(proposedSnap, docId)
            ]);
        if (disposed) return;
        wrap.textContent = "";

        let zoomPct = 100;
        const imgs: HTMLImageElement[] = [];
        const bar = studioEl("div", "studio-review-binary-toolbar");
        const { cluster, resetBtn } = buildZoomAndCloseCluster({
          closeLabel: isSingle ? "CLOSE PREVIEW" : "CLOSE IMAGE COMPARE",
          onZoomDelta: (d) => applyZoom(zoomPct + d),
          onZoomReset: () => applyZoom(100),
          onCloseClick: () => {
            destroy();
            onClose();
          }
        });
        bar.appendChild(cluster);
        wrap.appendChild(bar);

        const stageGrid = studioEl(
          "div",
          isSingle ? "studio-detail-pane" : "studio-review-binary-grid"
        );
        const buildImgPane = (
          docData: ExtractedSingleBinaryDoc,
          colHeading: string,
          imgId: string
        ): HTMLElement => {
          const col = studioEl("div", "studio-review-binary-col");
          col.appendChild(studioEl("div", "studio-stat-readout", colHeading));
          const well = studioEl("div", "studio-review-binary-well");
          const img = studioEl("img", undefined, undefined, imgId);
          img.alt = docData.title;
          img.draggable = false;
          const url = URL.createObjectURL(
            new Blob([docData.bytes.slice()], { type: docData.mimeType })
          );
          objectUrls.push(url);
          img.src = url;
          imgs.push(img);
          well.appendChild(img);
          col.appendChild(well);
          return col;
        };

        if (isSingle) {
          stageGrid.appendChild(
            buildImgPane(
              pairs[0]!,
              singleSourceSnap === baselineSnap ? leftColLabel : rightColLabel,
              "studio-review-img-single"
            )
          );
        } else {
          stageGrid.append(
            buildImgPane(pairs[0]!, leftColLabel, "studio-review-img-left"),
            buildImgPane(pairs[1]!, rightColLabel, "studio-review-img-right")
          );
        }
        wrap.appendChild(stageGrid);

        const applyZoom = (next: number): void => {
          zoomPct = Math.min(250, Math.max(50, next));
          resetBtn.textContent = `${zoomPct}%`;
          for (const im of imgs) im.style.width = `${zoomPct}%`;
        };
      } catch (err: unknown) {
        if (!disposed) {
          statusEl.textContent = err instanceof Error ? err.message : "UNABLE TO COMPARE IMAGES";
        }
      }
    })();

    return { destroy };
  }

  // PDF Compare / Single PDF Preview
  void (async () => {
    try {
      if (isSingle) {
        const extracted = await extractSingleSnapshotDocBinary(singleSourceSnap, docId);
        if (disposed) return;
        const opened = await openStudioPdfDocumentInRam(extracted.bytes);
        leftPdf.loadingTask = opened.loadingTask;
        if (disposed) {
          destroyPdfSideSlot(leftPdf);
          return;
        }
        leftPdf.pdfDoc = opened.pdfDoc;
        leftPdf.numPages = Math.max(1, opened.pdfDoc.numPages);
      } else {
        const [leftBin, rightBin] = await Promise.all([
          extractSingleSnapshotDocBinary(baselineSnap, docId),
          extractSingleSnapshotDocBinary(proposedSnap, docId)
        ]);
        if (disposed) return;
        const [lOpen, rOpen] = await Promise.all([
          openStudioPdfDocumentInRam(leftBin.bytes),
          openStudioPdfDocumentInRam(rightBin.bytes)
        ]);
        leftPdf.loadingTask = lOpen.loadingTask;
        rightPdf.loadingTask = rOpen.loadingTask;
        if (disposed) {
          leftPdf.pdfDoc = lOpen.pdfDoc;
          rightPdf.pdfDoc = rOpen.pdfDoc;
          destroyPdfSideSlot(leftPdf);
          destroyPdfSideSlot(rightPdf);
          return;
        }
        leftPdf.pdfDoc = lOpen.pdfDoc;
        rightPdf.pdfDoc = rOpen.pdfDoc;
        leftPdf.numPages = Math.max(1, lOpen.pdfDoc.numPages);
        rightPdf.numPages = Math.max(1, rOpen.pdfDoc.numPages);
      }

      wrap.textContent = "";
      let syncPages = true;
      let sharedPage = 1;
      let scale = 1.0;

      const renderSlotToCanvas = async (
        slot: PdfSideSlot,
        targetPage: number,
        eofEl: HTMLElement
      ): Promise<void> => {
        if (disposed || !slot.pdfDoc || !slot.canvas) return;
        try {
          slot.renderTask?.cancel();
        } catch {
          // Ignore cancel race
        }
        slot.renderTask = null;

        if (targetPage > slot.numPages) {
          slot.canvas.width = 0;
          slot.canvas.height = 0;
          slot.canvas.classList.add("hidden");
          eofEl.textContent = `— END OF DOCUMENT (${slot.numPages} ${slot.numPages === 1 ? "PAGE" : "PAGES"}) —`;
          eofEl.classList.remove("hidden");
          return;
        }

        eofEl.classList.add("hidden");
        slot.canvas.classList.remove("hidden");
        try {
          const page = await slot.pdfDoc.getPage(targetPage);
          if (disposed || !slot.canvas) return;
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const viewport = page.getViewport({ scale: scale * dpr });
          slot.canvas.width = Math.max(1, Math.floor(viewport.width));
          slot.canvas.height = Math.max(1, Math.floor(viewport.height));
          slot.canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
          slot.canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
          const ctx = slot.canvas.getContext("2d");
          if (!ctx) return;
          const task = page.render({ canvasContext: ctx, canvas: slot.canvas, viewport });
          slot.renderTask = task;
          await task.promise;
        } catch (err: unknown) {
          const name = (err as { readonly name?: string })?.name ?? "";
          if (disposed || name === "RenderingCancelledException") return;
          eofEl.textContent = "PDF PAGE RENDER FAILED";
          eofEl.classList.remove("hidden");
        }
      };

      const toolbar = studioEl("div", "studio-review-binary-toolbar");
      const leftCtrlCluster = studioEl("div", "studio-inline-actions");

      const maxSyncedPages = () =>
        isSingle ? leftPdf.numPages : Math.max(leftPdf.numPages, rightPdf.numPages);

      const syncPrevBtn = studioBtn(
        "<",
        "btn-secondary btn-icon-sq",
        () => {
          if (sharedPage > 1) {
            sharedPage -= 1;
            leftPdf.page = Math.min(sharedPage, leftPdf.numPages);
            rightPdf.page = Math.min(sharedPage, rightPdf.numPages);
            void refreshAll();
          }
        },
        "btn-studio-review-pdf-prev"
      );
      syncPrevBtn.setAttribute("aria-label", "PREVIOUS PAGE");

      const syncReadout = studioEl(
        "span",
        "studio-stat-readout slashed-nums",
        "PAGE 1 / 1",
        "studio-review-pdf-page-readout"
      );

      const syncNextBtn = studioBtn(
        ">",
        "btn-secondary btn-icon-sq",
        () => {
          if (sharedPage < maxSyncedPages()) {
            sharedPage += 1;
            leftPdf.page = Math.min(sharedPage, leftPdf.numPages);
            rightPdf.page = Math.min(sharedPage, rightPdf.numPages);
            void refreshAll();
          }
        },
        "btn-studio-review-pdf-next"
      );
      syncNextBtn.setAttribute("aria-label", "NEXT PAGE");

      const syncToggleBtn = studioBtn(
        "SYNC PAGES",
        "studio-choice-chip active",
        () => {
          syncPages = !syncPages;
          syncToggleBtn.className = syncPages ? "studio-choice-chip active" : "studio-choice-chip";
          syncToggleBtn.setAttribute("aria-pressed", String(syncPages));
          if (syncPages) {
            sharedPage = Math.max(leftPdf.page, rightPdf.page);
          } else {
            leftPdf.page = Math.min(sharedPage, leftPdf.numPages);
            rightPdf.page = Math.min(sharedPage, rightPdf.numPages);
          }
          void refreshAll();
        },
        "btn-studio-review-pdf-sync"
      );
      syncToggleBtn.setAttribute("aria-pressed", "true");

      if (!isSingle) {
        leftCtrlCluster.append(syncToggleBtn);
      }
      const syncedStepperWrap = studioEl(
        "div",
        "studio-inline-actions",
        undefined,
        "studio-review-pdf-synced-stepper"
      );
      syncedStepperWrap.append(syncPrevBtn, syncReadout, syncNextBtn);
      leftCtrlCluster.appendChild(syncedStepperWrap);

      const { cluster: rightCtrlCluster, resetBtn: zoomResetBtn } = buildZoomAndCloseCluster({
        closeLabel: isSingle ? "CLOSE PREVIEW" : "CLOSE PDF COMPARE",
        onZoomDelta: (d) => {
          scale = Math.min(2.5, Math.max(0.5, scale + d / 100));
          void refreshAll();
        },
        onZoomReset: () => {
          scale = 1.0;
          void refreshAll();
        },
        onCloseClick: () => {
          destroy();
          onClose();
        }
      });
      toolbar.append(leftCtrlCluster, rightCtrlCluster);
      wrap.appendChild(toolbar);

      const stageGrid = studioEl(
        "div",
        isSingle ? "studio-detail-pane" : "studio-review-binary-grid"
      );

      const buildPdfColumn = (slot: PdfSideSlot, side: "left" | "right", colHeading: string) => {
        const col = studioEl("div", "studio-review-binary-col");
        const head = studioEl("div", "studio-review-binary-col-head");
        head.appendChild(studioEl("span", "studio-stat-readout slashed-nums", colHeading));

        const indepWrap = studioEl(
          "div",
          "studio-inline-actions hidden",
          undefined,
          `studio-review-pdf-${side}-stepper`
        );
        const pBtn = studioBtn(
          "<",
          "btn-secondary btn-icon-sq",
          () => {
            if (slot.page > 1) {
              slot.page -= 1;
              void refreshAll();
            }
          },
          `btn-studio-review-pdf-${side}-prev`
        );
        const rd = studioEl(
          "span",
          "studio-stat-readout slashed-nums",
          "PAGE 1 / 1",
          `studio-review-pdf-${side}-readout`
        );
        const nBtn = studioBtn(
          ">",
          "btn-secondary btn-icon-sq",
          () => {
            if (slot.page < slot.numPages) {
              slot.page += 1;
              void refreshAll();
            }
          },
          `btn-studio-review-pdf-${side}-next`
        );
        indepWrap.append(pBtn, rd, nBtn);
        head.appendChild(indepWrap);

        const well = studioEl("div", "studio-review-binary-well");
        const canvas = studioEl("canvas", undefined, undefined, `studio-review-pdf-canvas-${side}`);
        slot.canvas = canvas;
        const eofEl = studioEl(
          "div",
          "empty-note hidden slashed-nums",
          "",
          `studio-review-pdf-eof-${side}`
        );
        well.append(canvas, eofEl);
        col.append(head, well);
        return { col, indepWrap, pBtn, rd, nBtn, eofEl };
      };

      const leftUi = buildPdfColumn(
        leftPdf,
        "left",
        isSingle ? (singleSourceSnap === baselineSnap ? leftColLabel : rightColLabel) : leftColLabel
      );
      stageGrid.appendChild(leftUi.col);
      const rightUi = isSingle ? null : buildPdfColumn(rightPdf, "right", rightColLabel);
      if (rightUi) stageGrid.appendChild(rightUi.col);
      wrap.appendChild(stageGrid);

      const refreshAll = async (): Promise<void> => {
        if (disposed) return;
        zoomResetBtn.textContent = `${Math.round(scale * 100)}%`;
        const useSynced = isSingle || syncPages;
        syncedStepperWrap.classList.toggle("hidden", !useSynced);
        leftUi.indepWrap.classList.toggle("hidden", useSynced);
        rightUi?.indepWrap.classList.toggle("hidden", useSynced);

        if (useSynced) {
          const totalMax = maxSyncedPages();
          syncReadout.textContent = `PAGE ${sharedPage} / ${totalMax}`;
          syncPrevBtn.disabled = sharedPage <= 1;
          syncNextBtn.disabled = sharedPage >= totalMax;
          await Promise.all([
            renderSlotToCanvas(leftPdf, sharedPage, leftUi.eofEl),
            rightUi ? renderSlotToCanvas(rightPdf, sharedPage, rightUi.eofEl) : Promise.resolve()
          ]);
        } else {
          leftUi.rd.textContent = `PAGE ${leftPdf.page} / ${leftPdf.numPages}`;
          leftUi.pBtn.disabled = leftPdf.page <= 1;
          leftUi.nBtn.disabled = leftPdf.page >= leftPdf.numPages;
          if (rightUi) {
            rightUi.rd.textContent = `PAGE ${rightPdf.page} / ${rightPdf.numPages}`;
            rightUi.pBtn.disabled = rightPdf.page <= 1;
            rightUi.nBtn.disabled = rightPdf.page >= rightPdf.numPages;
          }
          await Promise.all([
            renderSlotToCanvas(leftPdf, leftPdf.page, leftUi.eofEl),
            rightUi ? renderSlotToCanvas(rightPdf, rightPdf.page, rightUi.eofEl) : Promise.resolve()
          ]);
        }
      };

      await refreshAll();
    } catch (err: unknown) {
      if (!disposed) {
        statusEl.textContent =
          err instanceof Error ? err.message : "UNABLE TO RENDER PDF COMPARE IN MEMORY";
      }
    }
  })();

  return { destroy };
}
