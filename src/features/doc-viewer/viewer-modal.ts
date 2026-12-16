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
import { bindTouchPinchZoom } from "@features/doc-viewer/pdf-canvas-pool";
import {
  mountPdfViewerPane,
  type MountedPdfViewerHandle
} from "@features/doc-viewer/pdf-viewer-pane";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { formatByteSize } from "@shared/lib/format";
import { hasCompanyPackOwnership } from "@shared/lib/pack-ownership";
import {
  createDomBtn,
  createDomEl as mkVEl
} from "@shared/ui/dom";
import {
  canNativeShareFile,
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

async function readDocExportBlob(doc: LocalDocumentMeta): Promise<Blob | null> {
  const blob =
    doc.kind === "card"
      ? new Blob([doc.cardBody], { type: "text/plain;charset=utf-8" })
      : await readDocumentBlob(doc.id);
  if (!blob) showToast("LOCAL DOCUMENT FILE NOT AVAILABLE", "error");
  return blob;
}

function mkViewerBtn(
  className: string,
  label: string,
  onClick?: () => void,
  ariaLabel?: string
): HTMLButtonElement {
  return createDomBtn(
    className,
    label || undefined,
    onClick,
    undefined,
    ariaLabel
  );
}

async function saveLocalDocumentToDevice(
  doc: LocalDocumentMeta
): Promise<void> {
  try {
    const blob = await readDocExportBlob(doc);
    if (!blob) return;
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
    const blob = await readDocExportBlob(doc);
    if (!blob) return;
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
      const stage = mkVEl("div", "cam-stage doc-fs-stage");
      onCleanup = mountContent(stage);
      const controls = mkVEl("div", "fs-top-bar");
      controls.appendChild(mkViewerBtn("cam-close-btn", "CLOSE", handle.close));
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
    id: "modal_doc_viewer",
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
    render: (bodyEl, handle) => {
      const isCompany = hasCompanyPackOwnership(doc);
      const effLabel = doc.isGeneral ? "GENERAL" : doc.effectivity.join(" / ");
      const toolbar = mkVEl("div", "doc-viewer-toolbar");

      const headEl = handle.boxEl.querySelector<HTMLElement>(":scope > .modal-head");
      const titleEl = headEl?.querySelector<HTMLElement>(":scope > .modal-title");
      const closeX = headEl?.querySelector<HTMLElement>(":scope > .modal-close-x");
      if (headEl && titleEl && closeX) {
        headEl.classList.add("modal-head-archetype-c");
        const titleCluster = mkVEl("div", "modal-title-cluster");
        headEl.insertBefore(titleCluster, titleEl);
        titleCluster.appendChild(titleEl);
        const subMeta = mkVEl("div", "muted doc-viewer-submeta");
        if (isCompany) {
          subMeta.appendChild(
            mkVEl("span", "toolbox-placement-tag company-pack-tag", "COMPANY")
          );
        }
        const metaLabel =
          doc.ataChapter === effLabel
            ? doc.ataChapter
            : `${doc.ataChapter} • ${effLabel}`;
        const metaText = mkVEl("span");
        setNonDanglingText(metaText, metaLabel);
        subMeta.appendChild(metaText);
        titleCluster.appendChild(subMeta);
        headEl.insertBefore(toolbar, closeX);
      } else {
        bodyEl.appendChild(toolbar);
      }

      const rightControls = mkVEl("div", "doc-viewer-zoom-row");
      rightControls.dataset.singleRow = "true";

      const saveBtn = mkViewerBtn("btn-secondary btn-icon-sq", "", () => {
        void saveLocalDocumentToDevice(doc);
      });
      setButtonIcon(saveBtn, "save", "SAVE DOCUMENT");

      const isCardQr = Boolean(!isCompany && doc.kind === "card" && callbacks.onShareCardQr);
      const exportFileName = buildDocumentFileName(doc);
      const exportMime =
        doc.mimeType ||
        (doc.kind === "pdf"
          ? "application/pdf"
          : doc.kind === "card"
            ? "text/plain"
            : "image/webp");
      const canShowShare =
        !isCompany && (isCardQr || canNativeShareFile(exportMime, exportFileName));

      const shareBtn = !canShowShare
        ? null
        : mkViewerBtn("btn-secondary btn-icon-sq", "", () => {
            if (doc.kind === "card" && callbacks.onShareCardQr) {
              void callbacks.onShareCardQr(doc);
            } else {
              void shareOrDownloadLocalDocument(doc, Date.now());
            }
          });
      if (shareBtn) {
        setButtonIcon(
          shareBtn,
          isCardQr ? "qrFinder" : "share",
          isCardQr ? "QR / SHARE QUICK REF CARD" : "SHARE DOCUMENT"
        );
      }

      const fsBtn = mkViewerBtn("btn-secondary btn-icon-sq", "");
      setButtonIcon(fsBtn, "fullscreen", "FULL SCREEN");

      toolbar.appendChild(rightControls);
      const contentHost = mkVEl("div", "doc-viewer-body");
      bodyEl.appendChild(contentHost);

      if (doc.kind === "card") {
        rightControls.append(saveBtn, ...(shareBtn ? [shareBtn] : []), fsBtn);
        fsBtn.addEventListener("click", () => {
          openDocumentFullscreenOverlay(doc.title, (stage) => {
            const scrollArea = mkVEl("div", "doc-fs-card-scroll");
            const box = mkVEl("div", "doc-card-viewer");
            box.style.cssText = "max-width:860px;width:100%";
            const fsPre = mkVEl("pre", "doc-card-pre");
            renderLinkedQuickRefCardBody(fsPre, doc.cardBody);
            box.appendChild(fsPre);
            scrollArea.appendChild(box);
            stage.appendChild(scrollArea);
          });
        });

        const cardWrap = mkVEl("div", "doc-card-viewer");
        const pre = mkVEl("pre", "doc-card-pre");
        renderLinkedQuickRefCardBody(pre, doc.cardBody);
        cardWrap.appendChild(pre);

        if (doc.notes) {
          const noteBox = mkVEl("div", "doc-viewer-notes", `NOTES: ${doc.notes}`);
          noteBox.style.marginTop = "10px";
          cardWrap.appendChild(noteBox);
        }

        const copyBtn = mkViewerBtn("btn-secondary btn-xs", "COPY TEXT", () => {
          void navigator.clipboard
            .writeText(doc.cardBody)
            .then(() => showToast("COPIED QUICK REF CARD", "success"))
            .catch(() => showToast("CLIPBOARD UNAVAILABLE", "error"));
        });
        copyBtn.style.marginTop = "10px";
        cardWrap.appendChild(copyBtn);
        contentHost.appendChild(cardWrap);
        return;
      }

      if (doc.kind === "image") {
        let zoomPct = 100;
        const zoomOutBtn = mkViewerBtn(
          "btn-secondary btn-xs doc-zoom-step-btn",
          "−",
          undefined,
          "ZOOM OUT"
        );
        const zoomResetBtn = mkViewerBtn(
          "btn-secondary btn-xs tabular-nums doc-zoom-reset-btn",
          "100%",
          undefined,
          "RESET ZOOM"
        );
        const zoomInBtn = mkViewerBtn(
          "btn-secondary btn-xs doc-zoom-step-btn",
          "+",
          undefined,
          "ZOOM IN"
        );
        const pinchResetBtn = mkViewerBtn(
          "btn-secondary btn-xs tabular-nums doc-pinch-reset-pill",
          "100%",
          undefined,
          "RESET ZOOM TO 100%"
        );

        rightControls.append(
          zoomOutBtn,
          zoomResetBtn,
          zoomInBtn,
          saveBtn,
          ...(shareBtn ? [shareBtn] : []),
          fsBtn
        );

        fsBtn.addEventListener("click", () => {
          if (!activeObjectUrl) return;
          openDocumentFullscreenOverlay(doc.title, (stage) => {
            const fsImg = mkVEl("img");
            fsImg.src = activeObjectUrl;
            fsImg.alt = doc.title;
            fsImg.draggable = false;
            fsImg.style.cssText = "max-width:100vw;max-height:100dvh;object-fit:contain";
            stage.appendChild(fsImg);
          });
        });

        contentHost.appendChild(mkVEl("div", "empty-note", "LOADING LOCAL IMAGE..."));

        void (async () => {
          const blob = await readDocumentBlob(doc.id);
          if (closed || !contentHost.isConnected) return;
          contentHost.innerHTML = "";
          if (!blob) {
            contentHost.appendChild(mkVEl("div", "empty-note", "LOCAL IMAGE FILE NOT FOUND"));
            return;
          }
          activeObjectUrl = URL.createObjectURL(blob);
          const imgWrap = mkVEl("div", "doc-img-wrap");
          const img = mkVEl("img", "doc-img-preview");
          img.src = activeObjectUrl;
          img.alt = doc.title;
          img.draggable = false;

          const applyZoom = (nextPct: number): void => {
            zoomPct = Math.min(300, Math.max(50, nextPct));
            zoomResetBtn.textContent = `${zoomPct}%`;
            if (zoomPct !== 100) {
              if (!pinchResetBtn.isConnected) {
                rightControls.insertBefore(pinchResetBtn, saveBtn);
              }
            } else {
              pinchResetBtn.remove();
            }
            img.style.maxWidth = zoomPct === 100 ? "100%" : "none";
            img.style.width = `${zoomPct}%`;
          };
          zoomOutBtn.addEventListener("click", () => applyZoom(zoomPct - 25));
          zoomInBtn.addEventListener("click", () => applyZoom(zoomPct + 25));
          zoomResetBtn.addEventListener("click", () => applyZoom(100));
          pinchResetBtn.addEventListener("click", () => applyZoom(100));
          bindTouchPinchZoom(imgWrap, () => zoomPct, applyZoom);

          imgWrap.appendChild(img);
          contentHost.appendChild(imgWrap);
          if (doc.notes) {
            contentHost.appendChild(mkVEl("div", "doc-viewer-notes", `NOTES: ${doc.notes}`));
          }
        })();
        return;
      }

      pdfHandle = mountPdfViewerPane({
        doc,
        toolbarEl: toolbar,
        rightControlsEl: rightControls,
        searchHostEl: bodyEl,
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
            scrollWrap.style.maxHeight = "100dvh";
            scrollWrap.style.height = "100dvh";
            scrollWrap.style.width = "100vw";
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
