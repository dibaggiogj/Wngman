import {
  canMoveFolderToParent,
  createDocFolder,
  deleteDocFolderAndDocs,
  deleteDocFolderOnly,
  deleteDocument,
  formatFolderPathLabel,
  getChildDocFolders,
  getDocFolderById,
  getFolderSubtreeCounts,
  isDocFolderEmpty,
  moveDocFolder,
  moveDocumentToFolder,
  renameDocFolder,
  toggleDocumentPinned,
  type LocalDocFolder,
  type LocalDocKind,
  type LocalDocumentMeta
} from "@entities/docs/store";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export interface FolderSelectOption {
  readonly id: string;
  readonly folderId: string | null;
  readonly label: string;
  readonly depth: 0 | 1 | 2;
}

export function formatDocKindBadgeText(kind: LocalDocKind): string {
  if (kind === "pdf") return "PDF";
  if (kind === "image") return "IMG";
  return "CARD";
}

export function getDocKindBadgeClass(kind: LocalDocKind): string {
  if (kind === "pdf") return "pill pill-red doc-kind-badge";
  if (kind === "image") return "pill pill-blue doc-kind-badge";
  return "pill pill-amber doc-kind-badge";
}

export function buildOrderedFolderSelectOptions(): FolderSelectOption[] {
  const options: FolderSelectOption[] = [
    {
      id: "",
      folderId: null,
      label: "DOCUMENTS (ROOT)",
      depth: 0
    }
  ];

  const rootFolders = getChildDocFolders(null);
  for (const root of rootFolders) {
    options.push({
      id: root.id,
      folderId: root.id,
      label: root.name,
      depth: 1
    });
    const subs = getChildDocFolders(root.id);
    for (const sub of subs) {
      options.push({
        id: sub.id,
        folderId: sub.id,
        label: `${root.name} › ${sub.name}`,
        depth: 2
      });
    }
  }
  return options;
}

export function openFolderNameModal(options: {
  readonly mode: "create" | "rename";
  readonly parentId?: string | null;
  readonly folder?: LocalDocFolder;
  readonly onSaved?: (folder: LocalDocFolder) => void;
}): void {
  const parentId =
    options.mode === "rename"
      ? (options.folder?.parentId ?? null)
      : (options.parentId ?? null);
  const parentFolder = parentId ? getDocFolderById(parentId) : undefined;
  const modalTitle =
    options.mode === "rename"
      ? "RENAME FOLDER"
      : parentFolder
        ? "NEW SUBFOLDER"
        : "NEW FOLDER";

  openCustomModal({
    title: modalTitle,
    size: "sm",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const locNote = document.createElement("div");
      locNote.className = "muted";
      locNote.style.fontSize = "0.74rem";
      locNote.style.fontWeight = "800";
      setNonDanglingText(
        locNote,
        parentFolder
          ? `LOCATION: DOCUMENTS › ${parentFolder.name}`
          : "LOCATION: DOCUMENTS (ROOT)"
      );

      const nameGroup = document.createElement("div");
      nameGroup.className = "field-group";
      const nameLbl = document.createElement("label");
      nameLbl.htmlFor = "inp-lib-folder-name";
      nameLbl.textContent = "FOLDER NAME";
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.id = "inp-lib-folder-name";
      nameInput.maxLength = 48;
      nameInput.placeholder = "E.G., 737NG HYDRAULICS";
      nameInput.value = options.folder?.name ?? "";
      nameGroup.append(nameLbl, nameInput);

      const baselineName = (options.folder?.name ?? "").trim();
      const guard = attachClass2BDirtyGuard(
        handle,
        () => nameInput.value.trim() !== baselineName
      );

      let submitting = false;
      const submitFolder = (): void => {
        if (submitting) return;
        submitting = true;
        void (async () => {
          try {
            const saved =
              options.mode === "rename" && options.folder
                ? await renameDocFolder(options.folder.id, nameInput.value)
                : await createDocFolder({
                    name: nameInput.value,
                    parentId
                  });
            guard.closeCleanly();
            options.onSaved?.(saved);
            showToast(
              options.mode === "rename" ? "FOLDER RENAMED" : "FOLDER CREATED",
              "success"
            );
          } catch (err: unknown) {
            showToast(
              err instanceof Error ? err.message : "COULD NOT SAVE FOLDER",
              "error"
            );
          } finally {
            submitting = false;
          }
        })();
      };

      nameInput.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          submitFolder();
        }
      });

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.id = "btn-save-folder";
      saveBtn.textContent = "SAVE FOLDER";
      saveBtn.addEventListener("click", submitFolder);

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(locNote, nameGroup, actions);
    }
  });
}

export function openMoveDocToFolderModal(doc: LocalDocumentMeta): void {
  openCustomModal({
    title: "MOVE TO FOLDER",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const sub = document.createElement("div");
      sub.className = "lib-sheet-item-head";
      sub.textContent = doc.title;

      const list = document.createElement("div");
      list.className = "lib-action-sheet-list";

      for (const opt of buildOrderedFolderSelectOptions()) {
        const isCurrent = (doc.folderId ?? null) === opt.folderId;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = isCurrent
          ? "btn-secondary lib-picker-btn active"
          : "btn-secondary lib-picker-btn";
        const labelSpan = document.createElement("span");
        labelSpan.textContent = opt.label;
        btn.appendChild(labelSpan);

        if (isCurrent) {
          const chk = document.createElement("span");
          chk.className = "pill pill-amber";
          chk.textContent = "CURRENT";
          btn.appendChild(chk);
        }

        btn.addEventListener("click", () => {
          void (async () => {
            try {
              await moveDocumentToFolder(doc.id, opt.folderId);
              handle.close();
              const destLabel = opt.folderId
                ? formatFolderPathLabel(opt.folderId)
                : "DOCUMENTS (ROOT)";
              showToast(`MOVED TO ${destLabel}`, "success");
            } catch (err: unknown) {
              showToast(
                err instanceof Error ? err.message : "MOVE FAILED",
                "error"
              );
            }
          })();
        });
        list.appendChild(btn);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);
      actions.appendChild(cancelBtn);

      bodyEl.append(sub, list, actions);
    }
  });
}

function getValidFolderMoveTargets(
  folder: LocalDocFolder
): { readonly parentId: string | null; readonly label: string }[] {
  const candidates: { readonly parentId: string | null; readonly label: string }[] = [];
  if (
    folder.parentId !== null &&
    canMoveFolderToParent(folder.id, null).ok
  ) {
    candidates.push({ parentId: null, label: "DOCUMENTS (ROOT)" });
  }
  for (const root of getChildDocFolders(null)) {
    if (root.id === folder.id || root.id === folder.parentId) continue;
    if (canMoveFolderToParent(folder.id, root.id).ok) {
      candidates.push({ parentId: root.id, label: root.name });
    }
  }
  return candidates;
}

function openMoveFolderModal(folder: LocalDocFolder): void {
  const targets = getValidFolderMoveTargets(folder);
  openCustomModal({
    title: "MOVE FOLDER",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const sub = document.createElement("div");
      sub.className = "lib-sheet-item-head";
      sub.textContent = folder.name;

      const list = document.createElement("div");
      list.className = "lib-action-sheet-list";

      for (const dest of targets) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn-secondary lib-picker-btn";
        btn.textContent = dest.label;
        btn.addEventListener("click", () => {
          void (async () => {
            try {
              await moveDocFolder(folder.id, dest.parentId);
              handle.close();
              showToast(`MOVED FOLDER TO ${dest.label}`, "success");
            } catch (err: unknown) {
              showToast(
                err instanceof Error ? err.message : "MOVE FAILED",
                "error"
              );
            }
          })();
        });
        list.appendChild(btn);
      }

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);
      actions.appendChild(cancelBtn);

      bodyEl.append(sub, list, actions);
    }
  });
}

export function openDeleteNonEmptyFolderModal(
  folder: LocalDocFolder,
  onDeleted?: (fallbackParentId: string | null) => void
): void {
  const counts = getFolderSubtreeCounts(folder.id, "ALL");
  openCustomModal({
    hideHeader: true,
    ariaLabel: "DELETE FOLDER CONFIRMATION",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const msg = document.createElement("div");
      msg.className = "modal-message";
      const contentsSummary =
        counts.subfolderCount > 0
          ? `${counts.subfolderCount} SUBFOLDER(S) & ${counts.totalDocs} DOCUMENT(S)`
          : `${counts.totalDocs} DOCUMENT(S)`;
      setNonDanglingText(
        msg,
        `FOLDER "${folder.name}" CONTAINS ${contentsSummary}. CHOOSE HOW TO DELETE:`
      );

      const destructiveStack = document.createElement("div");
      destructiveStack.className = "lib-action-sheet-list";

      const folderOnlyBtn = document.createElement("button");
      folderOnlyBtn.type = "button";
      folderOnlyBtn.className = "btn-secondary btn-full";
      folderOnlyBtn.id = "btn-del-folder-only";
      folderOnlyBtn.textContent = "DELETE FOLDER ONLY";
      folderOnlyBtn.addEventListener("click", () => {
        void (async () => {
          await deleteDocFolderOnly(folder.id);
          handle.close();
          onDeleted?.(folder.parentId);
          showToast("FOLDER DELETED — ITEMS MOVED UP ONE LEVEL", "info");
        })();
      });

      const folderAndDocsBtn = document.createElement("button");
      folderAndDocsBtn.type = "button";
      folderAndDocsBtn.className = "btn-danger btn-full";
      folderAndDocsBtn.id = "btn-del-folder-and-docs";
      setNonDanglingText(folderAndDocsBtn, "DELETE FOLDER & DOCS");
      folderAndDocsBtn.addEventListener("click", () => {
        void (async () => {
          await deleteDocFolderAndDocs(folder.id);
          handle.close();
          onDeleted?.(folder.parentId);
          showToast("FOLDER & LOCAL DOCUMENTS DELETED", "info");
        })();
      });

      destructiveStack.append(folderOnlyBtn, folderAndDocsBtn);

      // Separated Safe CANCEL Row (Left-Aligned Away From Destructive Actions)
      const safeCancelRow = document.createElement("div");
      safeCancelRow.className = "modal-actions";
      safeCancelRow.style.justifyContent = "flex-start";
      safeCancelRow.style.paddingTop = "6px";
      safeCancelRow.style.borderTop = "1px solid var(--border)";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);
      safeCancelRow.appendChild(cancelBtn);

      bodyEl.append(msg, destructiveStack, safeCancelRow);
    }
  });
}

export function requestDeleteFolder(
  folder: LocalDocFolder,
  onDeleted?: (fallbackParentId: string | null) => void
): void {
  if (isDocFolderEmpty(folder.id)) {
    void (async () => {
      await deleteDocFolderOnly(folder.id);
      onDeleted?.(folder.parentId);
      showToast("EMPTY FOLDER DELETED", "info");
    })();
    return;
  }
  openDeleteNonEmptyFolderModal(folder, onDeleted);
}

export function openFolderActionsSheet(
  folder: LocalDocFolder,
  callbacks: {
    readonly onOpenFolder: (folderId: string) => void;
    readonly onFolderDeleted?: (fallbackParentId: string | null) => void;
  }
): void {
  const moveTargets = getValidFolderMoveTargets(folder);

  openCustomModal({
    title: "FOLDER ACTIONS",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const head = document.createElement("div");
      head.className = "lib-sheet-item-head";
      head.textContent = folder.name;

      const list = document.createElement("div");
      list.className = "lib-action-sheet-list";

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn-primary btn-full";
      openBtn.textContent = "OPEN FOLDER";
      openBtn.addEventListener("click", () => {
        handle.close();
        callbacks.onOpenFolder(folder.id);
      });
      list.appendChild(openBtn);

      const renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "btn-secondary btn-full";
      renameBtn.textContent = "RENAME";
      renameBtn.addEventListener("click", () => {
        handle.close();
        openFolderNameModal({ mode: "rename", folder });
      });
      list.appendChild(renameBtn);

      if (moveTargets.length > 0) {
        const moveBtn = document.createElement("button");
        moveBtn.type = "button";
        moveBtn.className = "btn-secondary btn-full";
        moveBtn.textContent = "MOVE FOLDER";
        moveBtn.addEventListener("click", () => {
          handle.close();
          openMoveFolderModal(folder);
        });
        list.appendChild(moveBtn);
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-danger btn-full";
      delBtn.textContent = "DELETE";
      delBtn.addEventListener("click", () => {
        handle.close();
        requestDeleteFolder(folder, callbacks.onFolderDeleted);
      });
      list.appendChild(delBtn);

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary btn-full";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);
      list.appendChild(cancelBtn);

      bodyEl.append(head, list);
    }
  });
}

export function openDocRowActionsSheet(doc: LocalDocumentMeta): void {
  openCustomModal({
    title: "DOCUMENT ACTIONS",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const head = document.createElement("div");
      head.className = "lib-sheet-item-head";
      const badge = document.createElement("span");
      badge.className = getDocKindBadgeClass(doc.kind);
      badge.textContent = formatDocKindBadgeText(doc.kind);
      const titleSpan = document.createElement("span");
      titleSpan.textContent = doc.title;
      head.append(badge, titleSpan);

      const list = document.createElement("div");
      list.className = "lib-action-sheet-list";

      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.className = "btn-primary btn-full";
      shareBtn.textContent = "SHARE";
      shareBtn.addEventListener("click", () => {
        handle.close();
        if (doc.kind === "card") {
          void loadLazyChunk("QR_SHARE_CARD", () =>
            import("@features/qr-sync/qr-modals")
          )
            .then(({ shareQuickRefCardViaQrOrFile }) =>
              shareQuickRefCardViaQrOrFile(doc)
            )
            .catch(() => showToast("SHARE MODULE UNAVAILABLE", "error"));
        } else {
          void loadLazyChunk("DOC_VIEWER_SHARE", () =>
            import("@features/doc-viewer/viewer-modal")
          )
            .then(({ shareOrDownloadLocalDocument }) =>
              shareOrDownloadLocalDocument(doc)
            )
            .catch(() => showToast("SHARE MODULE UNAVAILABLE", "error"));
        }
      });

      const moveBtn = document.createElement("button");
      moveBtn.type = "button";
      moveBtn.className = "btn-secondary btn-full";
      moveBtn.textContent = "MOVE TO FOLDER";
      moveBtn.addEventListener("click", () => {
        handle.close();
        openMoveDocToFolderModal(doc);
      });

      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = "btn-secondary btn-full btn-with-icon";
      pinBtn.append(
        createUiIcon("star", { filled: !doc.pinned }),
        document.createTextNode(doc.pinned ? "UNPIN" : "PIN")
      );
      pinBtn.addEventListener("click", () => {
        handle.close();
        void (async () => {
          const updated = await toggleDocumentPinned(doc.id);
          if (updated) {
            showToast(
              updated.pinned ? "PINNED TO TOP" : "DOCUMENT UNPINNED",
              "info"
            );
          }
        })();
      });

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn-secondary btn-full";
      editBtn.textContent = "EDIT";
      editBtn.addEventListener("click", () => {
        handle.close();
        void loadLazyChunk("DOC_EDITOR_MODAL", () =>
          import("@pages/library/doc-task-modals")
        )
          .then(({ openDocumentEditorModal }) => openDocumentEditorModal(doc))
          .catch(() => showToast("EDITOR MODULE UNAVAILABLE", "error"));
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-danger btn-full";
      delBtn.textContent = "DELETE";
      delBtn.addEventListener("click", () => {
        handle.close();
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

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary btn-full";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      list.append(shareBtn, moveBtn, pinBtn, editBtn, delBtn, cancelBtn);
      bodyEl.append(head, list);
    }
  });
}
