import {
  readDocumentBinary,
  readDocumentBlob,
  type LocalDocumentMeta
} from "@entities/docs/store";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export interface DocumentViewerCallbacks {
  readonly onShareCardQr?: (doc: LocalDocumentMeta) => Promise<void> | void;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export async function shareOrDownloadLocalDocument(
  doc: LocalDocumentMeta
): Promise<void> {
  try {
    const blob = await readDocumentBlob(doc.id);
    if (!blob) {
      showToast("LOCAL DOCUMENT FILE NOT AVAILABLE", "error");
      return;
    }

    const fallbackExt =
      doc.kind === "pdf" ? "pdf" : doc.kind === "card" ? "txt" : "webp";
    const fileName =
      doc.fileName ||
      `${doc.title
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .slice(0, 48)}.${fallbackExt}`;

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
    recordDiagnosticError("DOC_EXPORT", "SHARE_FAILED");
    showToast("DOCUMENT EXPORT FAILED", "error");
  }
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
      metaSpan.textContent = `STORED ON THIS DEVICE • ${doc.ataChapter} • ${effLabel} • ${formatByteSize(doc.fileSize)}`;

      const rightControls = document.createElement("div");
      rightControls.className = "doc-viewer-zoom-row";

      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.className = "btn-secondary btn-xs";
      shareBtn.textContent =
        doc.kind === "card" && callbacks.onShareCardQr
          ? "QR / SHARE"
          : "SHARE / AIRDROP";
      shareBtn.addEventListener("click", () => {
        if (doc.kind === "card" && callbacks.onShareCardQr) {
          void callbacks.onShareCardQr(doc);
        } else {
          void shareOrDownloadLocalDocument(doc);
        }
      });

      toolbar.append(metaSpan, rightControls);
      bodyEl.appendChild(toolbar);

      const contentHost = document.createElement("div");
      contentHost.className = "doc-viewer-body";
      bodyEl.appendChild(contentHost);

      if (doc.kind === "card") {
        rightControls.appendChild(shareBtn);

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

        const zoomResetBtn = document.createElement("button");
        zoomResetBtn.type = "button";
        zoomResetBtn.className = "btn-secondary btn-xs";
        zoomResetBtn.textContent = "100%";

        const zoomInBtn = document.createElement("button");
        zoomInBtn.type = "button";
        zoomInBtn.className = "btn-secondary btn-xs";
        zoomInBtn.textContent = "+";

        rightControls.append(zoomOutBtn, zoomResetBtn, zoomInBtn, shareBtn);

        const loading = document.createElement("div");
        loading.className = "empty-note";
        loading.textContent = "LOADING LOCAL IMAGE...";
        contentHost.appendChild(loading);

        void (async () => {
          const blob = await readDocumentBlob(doc.id);
          if (closed || !contentHost.isConnected) return;
          contentHost.innerHTML = "";

          if (!blob) {
            const missing = document.createElement("div");
            missing.className = "empty-note";
            missing.textContent = "LOCAL IMAGE FILE NOT FOUND";
            contentHost.appendChild(missing);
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

      // Multi-page self-hosted PDF.js canvas viewer (fixes iPadOS iframe bug)
      let pdfScale = 1.25;
      const zoomOutBtn = document.createElement("button");
      zoomOutBtn.type = "button";
      zoomOutBtn.className = "btn-secondary btn-xs";
      zoomOutBtn.textContent = "−";

      const zoomLabelBtn = document.createElement("button");
      zoomLabelBtn.type = "button";
      zoomLabelBtn.className = "btn-secondary btn-xs";
      zoomLabelBtn.textContent = "125%";

      const zoomInBtn = document.createElement("button");
      zoomInBtn.type = "button";
      zoomInBtn.className = "btn-secondary btn-xs";
      zoomInBtn.textContent = "+";

      rightControls.append(zoomOutBtn, zoomLabelBtn, zoomInBtn, shareBtn);

      const scrollWrap = document.createElement("div");
      scrollWrap.className = "pdf-canvas-scroll";
      contentHost.appendChild(scrollWrap);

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
          const loadingTask = pdfjs.getDocument({
            data: new Uint8Array(buffer)
          });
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
                await page.render({
                  canvas,
                  canvasContext: ctx,
                  viewport
                }).promise;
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
            scrollWrap.innerHTML = `<div class="empty-note">COULD NOT RENDER PDF — USE SHARE / AIRDROP TO OPEN NATIVELY</div>`;
          }
        }
      })();
    }
  });
}
