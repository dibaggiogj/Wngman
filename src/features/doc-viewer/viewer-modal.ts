import {
  getDocumentById,
  readDocumentBlob,
  type LocalDocumentMeta
} from "@entities/docs/store";
import {
  renderLinkedQuickRefCardBody,
  tokenizeQuickRefCardBody,
  type LinkedCardToken
} from "@features/doc-viewer/card-linkifier";
import {
  mountPdfViewerPane,
  type MountedPdfViewerHandle
} from "@features/doc-viewer/pdf-viewer-pane";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { formatByteSize } from "@shared/lib/format";
import {
  downloadBlobWithTtl,
  shareOrDownloadGeneratedFile
} from "@shared/ui/file-share";
import { setButtonIcon } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export { formatByteSize, tokenizeQuickRefCardBody, type LinkedCardToken };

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
    downloadBlobWithTtl(blob, fileName);
    showToast(`SAVED ${fileName.toUpperCase()}`, "success");
  } catch {
    recordDiagnosticError("DOC_EXPORT", "SAVE_FAILED");
    showToast("DOCUMENT SAVE FAILED", "error");
  }
}

export async function shareOrDownloadLocalDocument(
  doc: LocalDocumentMeta,
  gestureStartedAtMs = Date.now()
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
    const typedBlob =
      blob.type === (doc.mimeType || blob.type)
        ? blob
        : new Blob([blob], {
            type: doc.mimeType || blob.type || "application/octet-stream"
          });
    const res = await shareOrDownloadGeneratedFile({
      blob: typedBlob,
      fileName,
      shareTitle: doc.title,
      gestureStartedAtMs,
      preferSaveFilePicker: false
    });
    if (res.outcome === "downloaded") {
      showToast(`SAVED ${fileName.toUpperCase()}`, "success");
    }
  } catch {
    recordDiagnosticError("DOC_EXPORT", "SHARE_FAILED");
    showToast("DOCUMENT EXPORT FAILED", "error");
  }
}

function openDocumentFullscreenOverlay(
  title: string,
  mountContent: (stageEl: HTMLElement) => (() => void) | void
): void {
  let onCleanup: (() => void) | void;
  openCustomModal({
    size: "fullscreen",
    hideHeader: true,
    ariaLabel: `${title} FULL SCREEN`,
    closeOnBackdrop: true,
    onClose: () => {
      onCleanup?.();
      onCleanup = undefined;
    },
    render: (bodyEl, handle) => {
      const stage = document.createElement("div");
      stage.className = "cam-stage doc-fs-stage";
      onCleanup = mountContent(stage);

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
  docParam: LocalDocumentMeta,
  callbacks: DocumentViewerCallbacks = {}
): void {
  const doc = getDocumentById(docParam.id) ?? docParam;
  let activeObjectUrl = "";
  let pdfHandle: MountedPdfViewerHandle | null = null;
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
      pdfHandle?.destroy();
      pdfHandle = null;
    },
    render: (bodyEl) => {
      const effLabel = doc.isGeneral ? "GENERAL" : doc.effectivity.join(" / ");
      const toolbar = document.createElement("div");
      toolbar.className = "doc-viewer-toolbar";

      const metaSpan = document.createElement("div");
      metaSpan.className = "muted";
      metaSpan.style.fontSize = "0.74rem";
      metaSpan.style.fontWeight = "800";
      const metaParts =
        doc.ataChapter === effLabel
          ? ["STORED ON THIS DEVICE", doc.ataChapter, formatByteSize(doc.fileSize)]
          : ["STORED ON THIS DEVICE", doc.ataChapter, effLabel, formatByteSize(doc.fileSize)];
      setNonDanglingText(metaSpan, metaParts.join(" • "));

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
          void shareOrDownloadLocalDocument(doc, Date.now());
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
            renderLinkedQuickRefCardBody(fsPre, doc.cardBody);
            box.appendChild(fsPre);
            stage.appendChild(box);
          });
        });

        const cardWrap = document.createElement("div");
        cardWrap.className = "doc-card-viewer";
        const pre = document.createElement("pre");
        pre.className = "doc-card-pre";
        renderLinkedQuickRefCardBody(pre, doc.cardBody);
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

      pdfHandle = mountPdfViewerPane({
        doc,
        toolbarEl: toolbar,
        rightControlsEl: rightControls,
        contentHostEl: contentHost,
        saveBtn,
        shareBtn,
        fsBtn,
        onOpenFullscreen: (scrollWrap) => {
          const originalParent = scrollWrap.parentNode;
          const originalNextSibling = scrollWrap.nextSibling;
          const prevMaxHeight = scrollWrap.style.maxHeight;
          const prevHeight = scrollWrap.style.height;
          const prevWidth = scrollWrap.style.width;
          const savedScrollTop = scrollWrap.scrollTop;

          openDocumentFullscreenOverlay(doc.title, (stage) => {
            stage.style.flexDirection = "column";
            stage.style.justifyContent = "flex-start";
            stage.style.overflow = "hidden";
            const fsH =
              "calc(100dvh - 84px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))";
            scrollWrap.style.maxHeight = fsH;
            scrollWrap.style.height = fsH;
            scrollWrap.style.width = "100%";
            stage.appendChild(scrollWrap);
            scrollWrap.scrollTop = savedScrollTop;

            return () => {
              const fsScrollTop = scrollWrap.scrollTop;
              scrollWrap.style.maxHeight = prevMaxHeight;
              scrollWrap.style.height = prevHeight;
              scrollWrap.style.width = prevWidth;
              if (originalParent && !closed) {
                originalParent.insertBefore(scrollWrap, originalNextSibling);
                scrollWrap.scrollTop = fsScrollTop;
              }
            };
          });
        }
      });
    }
  });
}
