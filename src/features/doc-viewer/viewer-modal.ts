import {
  readDocumentBinary,
  readDocumentBlob,
  type LocalDocumentMeta
} from "@entities/docs/store";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { formatByteSize } from "@shared/lib/format";
import { setButtonIcon } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export { formatByteSize };

export interface DocumentViewerCallbacks {
  readonly onShareCardQr?: (doc: LocalDocumentMeta) => Promise<void> | void;
}

function buildDocumentFileName(doc: LocalDocumentMeta): string {
  const fallbackExt =
    doc.kind === "pdf" ? "pdf" : doc.kind === "card" ? "txt" : "webp";
  return (
    doc.fileName ||
    `${doc.title
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .slice(0, 48)}.${fallbackExt}`
  );
}

export async function saveLocalDocumentToDevice(
  doc: LocalDocumentMeta
): Promise<void> {
  try {
    const blob =
      doc.kind === "card"
        ? new Blob([doc.cardBody], { type: "text/plain;charset=utf-8" })
        : await readDocumentBlob(doc.id);
    if (!blob) {
      showToast("LOCAL DOCUMENT FILE NOT AVAILABLE", "error");
      return;
    }
    const fileName = buildDocumentFileName(doc);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      link.remove();
      URL.revokeObjectURL(url);
    }, 1_200);
    showToast(`SAVED ${fileName.toUpperCase()}`, "success");
  } catch {
    recordDiagnosticError("DOC_EXPORT", "SAVE_FAILED");
    showToast("DOCUMENT SAVE FAILED", "error");
  }
}

export async function shareOrDownloadLocalDocument(
  doc: LocalDocumentMeta
): Promise<void> {
  try {
    const blob =
      doc.kind === "card"
        ? new Blob([doc.cardBody], { type: "text/plain;charset=utf-8" })
        : await readDocumentBlob(doc.id);
    if (!blob) {
      showToast("LOCAL DOCUMENT FILE NOT AVAILABLE", "error");
      return;
    }

    const fileName = buildDocumentFileName(doc);
    const file = new File([blob], fileName, {
      type: doc.mimeType || blob.type || "application/octet-stream"
    });

    if (
      typeof navigator !== "undefined" &&
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function"
    ) {
      try {
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ title: doc.title, files: [file] });
          return;
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
      }
    }

    await saveLocalDocumentToDevice(doc);
  } catch {
    recordDiagnosticError("DOC_EXPORT", "SHARE_FAILED");
    showToast("DOCUMENT EXPORT FAILED", "error");
  }
}

function openDocumentFullscreenOverlay(
  title: string,
  mountContent: (stageEl: HTMLElement) => void
): void {
  openCustomModal({
    size: "fullscreen",
    hideHeader: true,
    ariaLabel: `${title} FULL SCREEN`,
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const stage = document.createElement("div");
      stage.className = "cam-stage";
      stage.style.overflow = "auto";
      stage.style.padding = "16px";
      mountContent(stage);

      const controls = document.createElement("div");
      controls.className = "cam-controls-rail";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "cam-close-btn";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      controls.appendChild(closeBtn);

      stage.appendChild(controls);
      bodyEl.appendChild(stage);
    }
  });
}

export function openDocumentViewerModal(
  doc: LocalDocumentMeta,
  callbacks: DocumentViewerCallbacks = {}
): void {
  let activeObjectUrl = "";
  let destroyPdfCallback: (() => void) | null = null;
  let closed = false;

  openCustomModal({
    title: doc.title,
    size: "xl",
    closeOnBackdrop: true,
    onClose: () => {
      closed = true;
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
        activeObjectUrl = "";
      }
      destroyPdfCallback?.();
      destroyPdfCallback = null;
    },
    render: (bodyEl) => {
      const effLabel = doc.isGeneral ? "GENERAL" : doc.effectivity.join(" / ");
      const toolbar = document.createElement("div");
      toolbar.className = "doc-viewer-toolbar";

      const metaSpan = document.createElement("div");
      metaSpan.className = "muted";
      metaSpan.style.fontSize = "0.74rem";
      metaSpan.style.fontWeight = "800";
      setNonDanglingText(
        metaSpan,
        `STORED ON THIS DEVICE • ${doc.ataChapter} • ${effLabel} • ${formatByteSize(doc.fileSize)}`
      );

      const rightControls = document.createElement("div");
      rightControls.className = "doc-viewer-zoom-row";
      rightControls.dataset.singleRow = "true";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-secondary btn-icon-sq";
      setButtonIcon(saveBtn, "save", "SAVE DOCUMENT");
      saveBtn.addEventListener("click", () => {
        void saveLocalDocumentToDevice(doc);
      });

      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.className = "btn-secondary btn-icon-sq";
      setButtonIcon(
        shareBtn,
        doc.kind === "card" && callbacks.onShareCardQr ? "qrFinder" : "share",
        doc.kind === "card" && callbacks.onShareCardQr
          ? "QR / SHARE QUICK REF CARD"
          : "SHARE DOCUMENT"
      );
      shareBtn.addEventListener("click", () => {
        if (doc.kind === "card" && callbacks.onShareCardQr) {
          void callbacks.onShareCardQr(doc);
        } else {
          void shareOrDownloadLocalDocument(doc);
        }
      });

      const fsBtn = document.createElement("button");
      fsBtn.type = "button";
      fsBtn.className = "btn-secondary btn-icon-sq";
      setButtonIcon(fsBtn, "fullscreen", "FULL SCREEN");

      toolbar.append(metaSpan, rightControls);
      bodyEl.appendChild(toolbar);

      const contentHost = document.createElement("div");
      contentHost.className = "doc-viewer-body";
      bodyEl.appendChild(contentHost);

      if (doc.kind === "card") {
        rightControls.append(saveBtn, shareBtn, fsBtn);
        fsBtn.addEventListener("click", () => {
          openDocumentFullscreenOverlay(doc.title, (stage) => {
            const box = document.createElement("div");
            box.className = "doc-card-viewer";
            box.style.maxWidth = "860px";
            box.style.width = "100%";
            const fsPre = document.createElement("pre");
            fsPre.className = "doc-card-pre";
            fsPre.textContent = doc.cardBody;
            box.appendChild(fsPre);
            stage.appendChild(box);
          });
        });

        const cardWrap = document.createElement("div");
        cardWrap.className = "doc-card-viewer";
        const pre = document.createElement("pre");
        pre.className = "doc-card-pre";
        pre.textContent = doc.cardBody;
        cardWrap.appendChild(pre);

        if (doc.notes) {
          const noteBox = document.createElement("div");
          noteBox.className = "doc-viewer-notes";
          noteBox.style.marginTop = "10px";
          noteBox.textContent = `NOTES: ${doc.notes}`;
          cardWrap.appendChild(noteBox);
        }

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn-secondary btn-xs";
        copyBtn.style.marginTop = "10px";
        copyBtn.textContent = "COPY TEXT";
        copyBtn.addEventListener("click", () => {
          void (async () => {
            try {
              await navigator.clipboard.writeText(doc.cardBody);
              showToast("COPIED QUICK REF CARD", "success");
            } catch {
              showToast("CLIPBOARD UNAVAILABLE", "error");
            }
          })();
        });
        cardWrap.appendChild(copyBtn);
        contentHost.appendChild(cardWrap);
        return;
      }

      if (doc.kind === "image") {
        let zoomPct = 100;
        const zoomOutBtn = document.createElement("button");
        zoomOutBtn.type = "button";
        zoomOutBtn.className = "btn-secondary btn-xs";
        zoomOutBtn.textContent = "−";
        zoomOutBtn.setAttribute("aria-label", "ZOOM OUT");

        const zoomResetBtn = document.createElement("button");
        zoomResetBtn.type = "button";
        zoomResetBtn.className = "btn-secondary btn-xs";
        zoomResetBtn.textContent = "100%";
        zoomResetBtn.setAttribute("aria-label", "RESET ZOOM");

        const zoomInBtn = document.createElement("button");
        zoomInBtn.type = "button";
        zoomInBtn.className = "btn-secondary btn-xs";
        zoomInBtn.textContent = "+";
        zoomInBtn.setAttribute("aria-label", "ZOOM IN");

        rightControls.append(
          zoomOutBtn,
          zoomResetBtn,
          zoomInBtn,
          saveBtn,
          shareBtn,
          fsBtn
        );

        fsBtn.addEventListener("click", () => {
          if (!activeObjectUrl) return;
          openDocumentFullscreenOverlay(doc.title, (stage) => {
            const fsImg = document.createElement("img");
            fsImg.src = activeObjectUrl;
            fsImg.alt = doc.title;
            fsImg.style.maxWidth = "100%";
            fsImg.style.maxHeight = "94dvh";
            fsImg.style.objectFit = "contain";
            stage.appendChild(fsImg);
          });
        });

        const loading = document.createElement("div");
        loading.className = "empty-note";
        loading.textContent = "LOADING LOCAL IMAGE...";
        contentHost.appendChild(loading);

        void (async () => {
          const blob = await readDocumentBlob(doc.id);
          if (closed || !contentHost.isConnected) return;
          contentHost.innerHTML = "";
          if (!blob) {
            contentHost.innerHTML = `<div class="empty-note">LOCAL IMAGE FILE NOT FOUND</div>`;
            return;
          }
          activeObjectUrl = URL.createObjectURL(blob);
          const imgWrap = document.createElement("div");
          imgWrap.className = "doc-img-wrap";
          const img = document.createElement("img");
          img.className = "doc-img-preview";
          img.src = activeObjectUrl;
          img.alt = doc.title;

          const applyZoom = (nextPct: number): void => {
            zoomPct = Math.min(300, Math.max(50, nextPct));
            zoomResetBtn.textContent = `${zoomPct}%`;
            img.style.maxWidth = zoomPct === 100 ? "100%" : "none";
            img.style.width = `${zoomPct}%`;
          };
          zoomOutBtn.addEventListener("click", () => applyZoom(zoomPct - 25));
          zoomInBtn.addEventListener("click", () => applyZoom(zoomPct + 25));
          zoomResetBtn.addEventListener("click", () => applyZoom(100));

          imgWrap.appendChild(img);
          contentHost.appendChild(imgWrap);
          if (doc.notes) {
            const noteBox = document.createElement("div");
            noteBox.className = "doc-viewer-notes";
            noteBox.textContent = `NOTES: ${doc.notes}`;
            contentHost.appendChild(noteBox);
          }
        })();
        return;
      }

      let pdfScale = 1.25;
      const zoomOutBtn = document.createElement("button");
      zoomOutBtn.type = "button";
      zoomOutBtn.className = "btn-secondary btn-xs";
      zoomOutBtn.textContent = "−";
      zoomOutBtn.setAttribute("aria-label", "ZOOM OUT");

      const zoomLabelBtn = document.createElement("button");
      zoomLabelBtn.type = "button";
      zoomLabelBtn.className = "btn-secondary btn-xs";
      zoomLabelBtn.textContent = "125%";
      zoomLabelBtn.setAttribute("aria-label", "RESET ZOOM");

      const zoomInBtn = document.createElement("button");
      zoomInBtn.type = "button";
      zoomInBtn.className = "btn-secondary btn-xs";
      zoomInBtn.textContent = "+";
      zoomInBtn.setAttribute("aria-label", "ZOOM IN");

      rightControls.append(
        zoomOutBtn,
        zoomLabelBtn,
        zoomInBtn,
        saveBtn,
        shareBtn,
        fsBtn
      );

      const scrollWrap = document.createElement("div");
      scrollWrap.className = "pdf-canvas-scroll";
      contentHost.appendChild(scrollWrap);

      fsBtn.addEventListener("click", () => {
        openDocumentFullscreenOverlay(doc.title, (stage) => {
          stage.style.flexDirection = "column";
          stage.style.justifyContent = "flex-start";
          stage.style.gap = "14px";
          const canvases = scrollWrap.querySelectorAll("canvas");
          canvases.forEach((srcCanvas) => {
            const clone = document.createElement("canvas");
            clone.width = srcCanvas.width;
            clone.height = srcCanvas.height;
            clone.className = "pdf-page-canvas";
            const ctx = clone.getContext("2d");
            ctx?.drawImage(srcCanvas, 0, 0);
            stage.appendChild(clone);
          });
        });
      });

      if (doc.notes) {
        const noteBox = document.createElement("div");
        noteBox.className = "doc-viewer-notes";
        noteBox.textContent = `NOTES: ${doc.notes}`;
        contentHost.appendChild(noteBox);
      }

      let renderGeneration = 0;
      void (async () => {
        scrollWrap.innerHTML = `<div class="empty-note">RENDERING LOCAL PDF...</div>`;
        try {
          const [buffer, pdfjs] = await Promise.all([
            readDocumentBinary(doc.id),
            import("pdfjs-dist")
          ]);
          if (closed || !scrollWrap.isConnected) return;
          if (!buffer) {
            scrollWrap.innerHTML = `<div class="empty-note">LOCAL PDF NOT FOUND</div>`;
            return;
          }

          pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";
          const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
          const pdfDoc = await loadingTask.promise;
          destroyPdfCallback = (): void => {
            void loadingTask.destroy();
          };

          const renderAllPages = async (scaleVal: number): Promise<void> => {
            renderGeneration += 1;
            const currentGen = renderGeneration;
            scrollWrap.innerHTML = "";
            const dpr = Math.min(window.devicePixelRatio || 1, 2);

            for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
              if (closed || currentGen !== renderGeneration) return;
              const page = await pdfDoc.getPage(pageNum);
              const viewport = page.getViewport({ scale: scaleVal });
              const pageWrap = document.createElement("div");
              pageWrap.className = "pdf-page-wrap";

              const canvas = document.createElement("canvas");
              canvas.className = "pdf-page-canvas";
              canvas.width = Math.floor(viewport.width * dpr);
              canvas.height = Math.floor(viewport.height * dpr);
              canvas.style.width = `${Math.floor(viewport.width)}px`;
              canvas.style.height = `${Math.floor(viewport.height)}px`;

              const label = document.createElement("div");
              label.className = "pdf-page-label";
              label.textContent = `PAGE ${pageNum} OF ${pdfDoc.numPages}`;
              pageWrap.append(canvas, label);
              scrollWrap.appendChild(pageWrap);

              const ctx = canvas.getContext("2d");
              if (ctx) {
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                await page.render({ canvas, canvasContext: ctx, viewport }).promise;
              }
            }
          };

          const updatePdfScale = (nextScale: number): void => {
            pdfScale = Math.min(2.5, Math.max(0.75, nextScale));
            zoomLabelBtn.textContent = `${Math.round(pdfScale * 100)}%`;
            void renderAllPages(pdfScale);
          };
          zoomOutBtn.addEventListener("click", () => updatePdfScale(pdfScale - 0.25));
          zoomInBtn.addEventListener("click", () => updatePdfScale(pdfScale + 0.25));
          zoomLabelBtn.addEventListener("click", () => updatePdfScale(1.25));
          await renderAllPages(pdfScale);
        } catch {
          recordDiagnosticError("PDF_VIEWER", "RENDER_FAILED");
          if (scrollWrap.isConnected) {
            scrollWrap.innerHTML = `<div class="empty-note">COULD NOT RENDER PDF — USE SHARE TO OPEN NATIVELY</div>`;
          }
        }
      })();
    }
  });
}
