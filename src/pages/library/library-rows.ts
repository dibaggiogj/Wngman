import { deleteDocument, type LocalDocumentMeta } from "@entities/docs/store";
import { deleteTaskTemplate, type TaskTemplateRecord } from "@entities/tasks/store";
import {
  shareQuickRefCardViaQrOrFile,
  shareTaskTemplateViaQrOrFile
} from "@features/qr-sync/qr-modals";
import { ATA_CHAPTERS } from "@shared/config/constants";
import { sortFleetCodes } from "@shared/config/fleets";
import { formatByteSize } from "@shared/lib/format";
import { openConfirmModal, openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export function groupItemsByAta<T extends { readonly ataChapter: string }>(
  items: readonly T[]
): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = item.ataChapter || "GENERAL";
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  }
  const sortedKeys = Array.from(map.keys()).sort((a, b) => {
    const ia = ATA_CHAPTERS.indexOf(a);
    const ib = ATA_CHAPTERS.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
  return sortedKeys.map((k) => [k, map.get(k) ?? []]);
}

export function openQrHelpModal(): void {
  openCustomModal({
    title: "OFFLINE QR & LIBRARY SHARING",
    titlePrimary: "OFFLINE QR",
    titleSecondary: "LIBRARY SHARING",
    titleConnector: " & ",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const msg = document.createElement("div");
      msg.className = "modal-message";
      msg.textContent =
        "COMPACT PERSONAL TASKS, QUICK REF CARDS, AND LOTO CONFIGS SHARE DIRECTLY DEVICE-TO-DEVICE VIA OFFLINE QR CODE.\n\nLARGER TASKS OR PDF/IMAGE LIBRARIES AUTOMATICALLY USE AIRDROP / QUICK SHARE OR 1-TAP .ZIP ARCHIVES.";
      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "btn-primary";
      okBtn.textContent = "GOT IT";
      okBtn.addEventListener("click", handle.close);
      actions.appendChild(okBtn);
      bodyEl.append(msg, actions);
    }
  });
}

export function buildLibraryDocRow(doc: LocalDocumentMeta): HTMLElement {
  const row = document.createElement("div");
  row.className = "doc-item-row";

  const main = document.createElement("div");
  main.className = "doc-item-main";

  const titleLine = document.createElement("div");
  titleLine.className = "doc-item-title-line";
  const kindPill = document.createElement("span");
  kindPill.className = "pill pill-amber";
  kindPill.textContent = doc.kind.toUpperCase();
  const titleSpan = document.createElement("span");
  titleSpan.className = "doc-item-title";
  titleSpan.textContent = doc.title;
  titleLine.append(kindPill, titleSpan);

  const metaLine = document.createElement("div");
  metaLine.className = "doc-item-meta";
  const storedSpan = document.createElement("span");
  storedSpan.className = "doc-cached-ok";
  storedSpan.textContent = "STORED ON THIS DEVICE";
  const effLabel = doc.isGeneral ? "GENERAL" : sortFleetCodes(doc.effectivity).join(" / ");
  const detailSpan = document.createElement("span");
  detailSpan.textContent = `• ${effLabel} • ${formatByteSize(doc.fileSize)}`;
  metaLine.append(storedSpan, detailSpan);

  const openDoc = (): void => {
    void import("@features/doc-viewer/viewer-modal").then(
      ({ openDocumentViewerModal }) => {
        openDocumentViewerModal(doc, {
          onShareCardQr: (c) => shareQuickRefCardViaQrOrFile(c)
        });
      }
    );
  };

  main.append(titleLine, metaLine);
  main.addEventListener("click", openDoc);

  const actions = document.createElement("div");
  actions.className = "doc-item-actions";

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "btn-primary btn-xs";
  openBtn.textContent = "OPEN";
  openBtn.addEventListener("click", openDoc);

  const shareBtn = document.createElement("button");
  shareBtn.type = "button";
  shareBtn.className = "btn-secondary btn-xs";
  setNonDanglingText(
    shareBtn,
    doc.kind === "card" ? "QR / SHARE" : "SHARE / AIRDROP"
  );
  shareBtn.addEventListener("click", () => {
    if (doc.kind === "card") {
      void shareQuickRefCardViaQrOrFile(doc);
    } else {
      void import("@features/doc-viewer/viewer-modal").then(
        ({ shareOrDownloadLocalDocument }) => shareOrDownloadLocalDocument(doc)
      );
    }
  });

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "btn-secondary btn-xs";
  editBtn.textContent = "EDIT";
  editBtn.addEventListener("click", () => {
    void import("@pages/library/doc-task-modals").then(
      ({ openDocumentEditorModal }) => openDocumentEditorModal(doc)
    );
  });

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "btn-danger-sm";
  delBtn.textContent = "DELETE";
  delBtn.addEventListener("click", () => {
    void (async () => {
      const ok = await openConfirmModal({
        message: `DELETE "${doc.title}" FROM THIS DEVICE?`,
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;
      await deleteDocument(doc.id);
      showToast("DOCUMENT DELETED", "info");
    })();
  });

  actions.append(openBtn, shareBtn, editBtn, delBtn);
  row.append(main, actions);
  return row;
}

export function buildLibraryTaskRow(task: TaskTemplateRecord): HTMLElement {
  const row = document.createElement("div");
  row.className = "doc-item-row";

  const main = document.createElement("div");
  main.className = "doc-item-main";
  const titleSpan = document.createElement("div");
  titleSpan.className = "doc-item-title";
  titleSpan.textContent = task.title;

  const metaLine = document.createElement("div");
  metaLine.className = "doc-item-meta";
  const parts: string[] = [task.ataChapter];
  if (task.lotoSteps.length > 0) parts.push(`${task.lotoSteps.length} LOTO`);
  if (task.cowlSteps.length > 0) parts.push(`${task.cowlSteps.length} COWL/DOOR`);
  if (task.noteSteps.length > 0) parts.push(`${task.noteSteps.length} NOTE`);
  parts.push(task.allFleets ? "ALL FLEETS" : sortFleetCodes(task.effectivity).join(" / "));
  metaLine.textContent = parts.join(" • ");

  const openTaskEditor = (): void => {
    void import("@pages/library/doc-task-modals").then(
      ({ openTaskEditorModal }) => openTaskEditorModal(task)
    );
  };

  main.append(titleSpan, metaLine);
  main.addEventListener("click", openTaskEditor);

  const actions = document.createElement("div");
  actions.className = "doc-item-actions";

  const qrBtn = document.createElement("button");
  qrBtn.type = "button";
  qrBtn.className = "btn-primary btn-xs";
  setNonDanglingText(qrBtn, "QR / SHARE");
  qrBtn.addEventListener("click", () => void shareTaskTemplateViaQrOrFile(task));

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "btn-secondary btn-xs";
  editBtn.textContent = "EDIT";
  editBtn.addEventListener("click", openTaskEditor);

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "btn-danger-sm";
  delBtn.textContent = "DELETE";
  delBtn.addEventListener("click", () => {
    void (async () => {
      const ok = await openConfirmModal({
        message: `DELETE "${task.title}"?`,
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;
      await deleteTaskTemplate(task.id);
      showToast("TASK DELETED", "info");
    })();
  });

  actions.append(qrBtn, editBtn, delBtn);
  row.append(main, actions);
  return row;
}
