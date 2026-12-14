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
import {
  makeLibBtn,
  makeLibFieldGroup
} from "@pages/library/doc-editor-modal";
import { openDocumentEditorModal } from "@pages/library/doc-task-modals";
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

const makeSheetBtn = makeLibBtn;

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

      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.maxLength = 48;
      nameInput.placeholder = "E.G., 737NG HYDRAULICS";
      nameInput.value = options.folder?.name ?? "";
      const nameGroup = makeLibFieldGroup("FOLDER NAME", nameInput, "inp-lib-folder-name");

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
      actions.append(
        makeSheetBtn("btn-secondary", "CANCEL", guard.requestClose),
        makeSheetBtn("btn-primary", "SAVE FOLDER", submitFolder, "btn-save-folder")
      );
      bodyEl.append(locNote, nameGroup, actions);
    }
  });
}

function openFolderPickerSheetModal(
  title: string,
  itemHeadText: string,
  populateList: (listEl: HTMLElement, close: () => void) => void
): void {
  openCustomModal({
    title,
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const sub = document.createElement("div");
      sub.className = "lib-sheet-item-head";
      sub.textContent = itemHeadText;
      const list = document.createElement("div");
      list.className = "lib-action-sheet-list";
      populateList(list, handle.close);
      const actions = document.createElement("div");
      actions.className = "modal-actions";
      actions.appendChild(makeSheetBtn("btn-secondary", "CANCEL", handle.close));
      bodyEl.append(sub, list, actions);
    }
  });
}

export function openMoveDocToFolderModal(doc: LocalDocumentMeta): void {
  openFolderPickerSheetModal("MOVE TO FOLDER", doc.title, (list, close) => {
    for (const opt of buildOrderedFolderSelectOptions()) {
      const isCurrent = (doc.folderId ?? null) === opt.folderId;
      const btn = makeSheetBtn(
        isCurrent ? "btn-secondary lib-picker-btn active" : "btn-secondary lib-picker-btn",
        "",
        () => {
          void moveDocumentToFolder(doc.id, opt.folderId)
            .then(() => {
              close();
              showToast(
                `MOVED TO ${opt.folderId ? formatFolderPathLabel(opt.folderId) : "DOCUMENTS (ROOT)"}`,
                "success"
              );
            })
            .catch((err: unknown) =>
              showToast(err instanceof Error ? err.message : "MOVE FAILED", "error")
            );
        }
      );
      const labelSpan = document.createElement("span");
      labelSpan.textContent = opt.label;
      btn.appendChild(labelSpan);
      if (isCurrent) {
        const chk = document.createElement("span");
        chk.className = "pill pill-amber";
        chk.textContent = "CURRENT";
        btn.appendChild(chk);
      }
      list.appendChild(btn);
    }
  });
}

function getValidFolderMoveTargets(
  folder: LocalDocFolder
): { readonly parentId: string | null; readonly label: string }[] {
  const candidates: { readonly parentId: string | null; readonly label: string }[] = [];
  if (folder.parentId !== null && canMoveFolderToParent(folder.id, null).ok) {
    candidates.push({ parentId: null, label: "DOCUMENTS (ROOT)" });
  }
  for (const root of getChildDocFolders(null)) {
    if (root.id !== folder.id && root.id !== folder.parentId && canMoveFolderToParent(folder.id, root.id).ok) {
      candidates.push({ parentId: root.id, label: root.name });
    }
  }
  return candidates;
}

function openMoveFolderModal(folder: LocalDocFolder): void {
  const targets = getValidFolderMoveTargets(folder);
  openFolderPickerSheetModal("MOVE FOLDER", folder.name, (list, close) => {
    for (const dest of targets) {
      list.appendChild(
        makeSheetBtn("btn-secondary lib-picker-btn", dest.label, () => {
          void moveDocFolder(folder.id, dest.parentId)
            .then(() => {
              close();
              showToast(`MOVED FOLDER TO ${dest.label}`, "success");
            })
            .catch((err: unknown) =>
              showToast(err instanceof Error ? err.message : "MOVE FAILED", "error")
            );
        })
      );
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

      const folderOnlyBtn = makeSheetBtn(
        "btn-secondary btn-full",
        "DELETE FOLDER ONLY",
        () => {
          void deleteDocFolderOnly(folder.id).then(() => {
            handle.close();
            onDeleted?.(folder.parentId);
            showToast("FOLDER DELETED — ITEMS MOVED UP ONE LEVEL", "info");
          });
        },
        "btn-del-folder-only"
      );
      const folderAndDocsBtn = makeSheetBtn(
        "btn-danger btn-full",
        "",
        () => {
          void deleteDocFolderAndDocs(folder.id).then(() => {
            handle.close();
            onDeleted?.(folder.parentId);
            showToast("FOLDER & LOCAL DOCUMENTS DELETED", "info");
          });
        },
        "btn-del-folder-and-docs"
      );
      setNonDanglingText(folderAndDocsBtn, "DELETE FOLDER & DOCS");
      destructiveStack.append(folderOnlyBtn, folderAndDocsBtn);

      const safeCancelRow = document.createElement("div");
      safeCancelRow.className = "modal-actions";
      safeCancelRow.style.cssText = "justify-content:flex-start;padding-top:6px;border-top:1px solid var(--border)";
      safeCancelRow.appendChild(makeSheetBtn("btn-secondary", "CANCEL", handle.close));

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

      list.append(
        makeSheetBtn("btn-primary btn-full", "OPEN FOLDER", () => {
          handle.close();
          callbacks.onOpenFolder(folder.id);
        }),
        makeSheetBtn("btn-secondary btn-full", "RENAME", () => {
          handle.close();
          openFolderNameModal({ mode: "rename", folder });
        })
      );
      if (moveTargets.length > 0) {
        list.appendChild(
          makeSheetBtn("btn-secondary btn-full", "MOVE FOLDER", () => {
            handle.close();
            openMoveFolderModal(folder);
          })
        );
      }
      list.append(
        makeSheetBtn("btn-danger btn-full", "DELETE", () => {
          handle.close();
          requestDeleteFolder(folder, callbacks.onFolderDeleted);
        }),
        makeSheetBtn("btn-secondary btn-full", "CANCEL", handle.close)
      );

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

      const shareBtn = makeSheetBtn("btn-primary btn-full", "SHARE", () => {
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

      const moveBtn = makeSheetBtn("btn-secondary btn-full", "MOVE TO FOLDER", () => {
        handle.close();
        openMoveDocToFolderModal(doc);
      });

      const pinBtn = makeSheetBtn("btn-secondary btn-full btn-with-icon", "", () => {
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
      pinBtn.append(
        createUiIcon("star", { filled: !doc.pinned }),
        document.createTextNode(doc.pinned ? "UNPIN" : "PIN")
      );

      const editBtn = makeSheetBtn("btn-secondary btn-full", "EDIT", () => {
        handle.close();
        openDocumentEditorModal(doc);
      });

      const delBtn = makeSheetBtn("btn-danger btn-full", "DELETE", () => {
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

      const cancelBtn = makeSheetBtn("btn-secondary btn-full", "CANCEL", handle.close);

      list.append(shareBtn, moveBtn, pinBtn, editBtn, delBtn, cancelBtn);
      bodyEl.append(head, list);
    }
  });
}
