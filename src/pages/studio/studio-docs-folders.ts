import type { LinkedCardToken } from "@features/doc-viewer/viewer-modal";
import {
  MAX_FOLDER_DEPTH,
  normalizeFolderKey,
  normalizeFolderName
} from "@entities/docs/folders";
import {
  commitStudioPackMutation,
  getStudioState,
  updateStudioSelection,
  type StudioFolderItem,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { buildStudioLabeledField } from "@pages/studio/studio-tabs-view";
import { makeId } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast,
  TOAST_CUE_MS,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

let cachedCardTokenizer: ((body: string) => LinkedCardToken[]) | null = null;

export function getPrewarmedStudioCardTokenizer():
  | ((body: string) => LinkedCardToken[])
  | null {
  return cachedCardTokenizer;
}

export function prewarmStudioCardTokenizer(): Promise<
  (body: string) => LinkedCardToken[]
> {
  if (cachedCardTokenizer) return Promise.resolve(cachedCardTokenizer);
  return loadLazyChunk("STUDIO_CARD_LINKIFIER", () =>
    import("@features/doc-viewer/viewer-modal")
  ).then((mod) => {
    cachedCardTokenizer = mod.tokenizeQuickRefCardBody;
    return cachedCardTokenizer;
  });
}

export function getStudioFolderDepth(
  folders: readonly StudioFolderItem[],
  folderId: string | null
): number {
  if (!folderId) return 0;
  const byId = new Map(folders.map((f) => [f.id, f]));
  let depth = 0;
  let cur = byId.get(folderId);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    depth += 1;
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return depth;
}

export function formatStudioFolderTrail(
  folders: readonly StudioFolderItem[],
  folderId: string | null
): string {
  if (!folderId) return "DOCUMENTS (ROOT)";
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parts: string[] = [];
  let cur = byId.get(folderId);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    parts.unshift(cur.name);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return parts.join(" › ") || "DOCUMENTS (ROOT)";
}

export function openStudioFolderModal(params: {
  readonly pack: StudioWorkspacePack;
  readonly mode: "create" | "rename";
  readonly parentId: string | null;
  readonly existing?: StudioFolderItem;
}): void {
  const { pack, mode, parentId, existing } = params;
  const parentFolder = parentId
    ? pack.folders.find((f) => f.id === parentId)
    : undefined;
  const title =
    mode === "rename"
      ? "RENAME FOLDER"
      : parentFolder
        ? "NEW SUBFOLDER"
        : "NEW FOLDER";

  openCustomModal({
    id: "modal_studio_folder_editor",
    title,
    size: "sm",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const locReadout = document.createElement("div");
      locReadout.className = "studio-stat-readout";
      locReadout.textContent = parentFolder
        ? `LOCATION: DOCUMENTS › ${parentFolder.name}`
        : "LOCATION: DOCUMENTS (ROOT)";

      const input = document.createElement("input");
      input.type = "text";
      input.id = "inp-studio-folder-name";
      input.maxLength = 48;
      input.autocomplete = "off";
      input.placeholder = "HYDRAULIC SCHEMATICS";
      input.value = existing?.name ?? "";

      const baseVal = (existing?.name ?? "").trim();
      const guard = attachClass2BDirtyGuard(
        handle,
        () => input.value.trim() !== baseVal
      );

      let submitting = false;
      const submit = (): void => {
        if (submitting) return;
        const cleanName = normalizeFolderName(input.value);
        if (!cleanName) {
          showToast("ENTER A FOLDER NAME", "error", TOAST_NOTICE_MS);
          return;
        }
        if (
          mode === "create" &&
          getStudioFolderDepth(pack.folders, parentId) >= MAX_FOLDER_DEPTH
        ) {
          showToast("MAXIMUM 2 FOLDER LEVELS ALLOWED", "error", TOAST_NOTICE_MS);
          return;
        }
        const siblingDup = pack.folders.find(
          (f) =>
            f.parentId === (mode === "rename" ? existing!.parentId : parentId) &&
            f.id !== existing?.id &&
            normalizeFolderKey(f.name) === normalizeFolderKey(cleanName)
        );
        if (siblingDup) {
          showToast(
            "A FOLDER WITH THAT NAME ALREADY EXISTS HERE",
            "error",
            TOAST_NOTICE_MS
          );
          return;
        }
        submitting = true;
        if (mode === "rename" && existing) {
          pack.folders = pack.folders.map((f) =>
            f.id === existing.id ? { ...f, name: cleanName } : f
          );
          guard.closeCleanly();
          commitStudioPackMutation();
          showToast("FOLDER RENAMED", "success");
          return;
        }
        const slug = cleanName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 40);
        const id = makeId(`fld_${slug || "dir"}`).slice(0, 96);
        const created: StudioFolderItem = {
          id,
          packItemId: id,
          name: cleanName,
          parentId
        };
        pack.folders = [...pack.folders, created];
        updateStudioSelection({ selectedFolderId: created.id }, true);
        guard.closeCleanly();
        commitStudioPackMutation();
        showToast("FOLDER CREATED", "success");
      };

      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          submit();
        }
      });

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "btn-studio-folder-cancel";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "btn-studio-folder-save";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE FOLDER";
      saveBtn.addEventListener("click", submit);

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(
        locReadout,
        buildStudioLabeledField("FOLDER NAME", "inp-studio-folder-name", input),
        actions
      );
    }
  });
}

export function requestDeleteStudioFolder(
  pack: StudioWorkspacePack,
  folder: StudioFolderItem
): void {
  const childSubs = pack.folders.filter((f) => f.parentId === folder.id);
  const subIds = new Set<string>([folder.id, ...childSubs.map((s) => s.id)]);
  const containedDocs = pack.documents.filter(
    (d) => d.folderId !== null && subIds.has(d.folderId)
  );

  if (childSubs.length === 0 && containedDocs.length === 0) {
    void openConfirmModal({
      title: "DELETE EMPTY FOLDER",
      message: `DELETE EMPTY FOLDER "${folder.name}"?`,
      cancelLabel: "CANCEL",
      confirmLabel: "DELETE FOLDER",
      tone: "danger",
      closeOnBackdrop: false
    }).then((ok) => {
      if (!ok) return;
      pack.folders = pack.folders.filter((f) => f.id !== folder.id);
      if (getStudioState().selection.selectedFolderId === folder.id) {
        updateStudioSelection({ selectedFolderId: folder.parentId }, true);
      }
      commitStudioPackMutation();
      showToast("FOLDER DELETED", "info");
    });
    return;
  }

  openCustomModal({
    id: "modal_studio_delete_nonempty_folder",
    title: "DELETE NON-EMPTY FOLDER",
    size: "md",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const msg = document.createElement("div");
      msg.className = "studio-prose-sub";
      msg.textContent = `Folder "${folder.name}" contains ${childSubs.length} subfolder(s) and ${containedDocs.length} document(s). Choose whether to move items up one level or delete everything inside.`;

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "btn-studio-del-folder-cancel";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const rightCluster = document.createElement("div");
      rightCluster.className = "studio-inline-actions";

      const onlyBtn = document.createElement("button");
      onlyBtn.type = "button";
      onlyBtn.id = "btn-studio-del-folder-only";
      onlyBtn.className = "btn-secondary";
      onlyBtn.textContent = "DELETE FOLDER ONLY";
      onlyBtn.addEventListener("click", () => {
        const upParent = folder.parentId;
        const surviving = pack.folders.filter((f) => f.id !== folder.id);
        pack.folders = surviving.map((f) => {
          if (f.parentId !== folder.id) return f;
          let nextName = f.name;
          let suffix = 2;
          while (
            surviving.some(
              (s) =>
                s.id !== f.id &&
                s.parentId === upParent &&
                normalizeFolderKey(s.name) === normalizeFolderKey(nextName)
            )
          ) {
            nextName = `${f.name.slice(0, 42)} (${suffix})`;
            suffix += 1;
          }
          return { ...f, name: nextName, parentId: upParent };
        });
        pack.documents = pack.documents.map((d) =>
          d.folderId === folder.id ? { ...d, folderId: upParent } : d
        );
        updateStudioSelection({ selectedFolderId: upParent }, true);
        handle.close();
        commitStudioPackMutation();
        showToast("FOLDER DELETED — ITEMS MOVED UP ONE LEVEL", "info");
      });

      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.id = "btn-studio-del-folder-and-docs";
      allBtn.className = "btn-danger";
      allBtn.textContent = "DELETE FOLDER & DOCS";
      allBtn.addEventListener("click", () => {
        pack.folders = pack.folders.filter((f) => !subIds.has(f.id));
        pack.documents = pack.documents.filter(
          (d) => !(d.folderId !== null && subIds.has(d.folderId))
        );
        updateStudioSelection(
          {
            selectedFolderId: folder.parentId,
            selectedDocId: pack.documents[0]?.packItemId ?? null
          },
          true
        );
        handle.close();
        commitStudioPackMutation();
        showToast("FOLDER & CONTAINED DOCUMENTS DELETED", "info");
      });

      rightCluster.append(onlyBtn, allBtn);
      actions.append(cancelBtn, rightCluster);
      bodyEl.append(msg, actions);
    }
  });
}

export function renderNonNavigatingAutoLinkPreview(
  previewHost: HTMLElement,
  rawBody: string,
  interactiveToast = false
): void {
  previewHost.textContent = "";
  if (!rawBody.trim()) {
    const empty = document.createElement("span");
    empty.className = "muted";
    empty.textContent = interactiveToast
      ? "EMPTY QUICK REF CARD BODY"
      : "TYPE PHONE NUMBERS OR HTTPS:// LINKS TO PREVIEW";
    previewHost.appendChild(empty);
    return;
  }
  const renderWithTokens = (tokens: readonly LinkedCardToken[]): void => {
    previewHost.textContent = "";
    for (const token of tokens) {
      if (token.kind === "text") {
        previewHost.appendChild(document.createTextNode(token.text));
        continue;
      }
      const chip = document.createElement(interactiveToast ? "button" : "span");
      if (chip instanceof HTMLButtonElement) {
        chip.type = "button";
        chip.addEventListener("click", () => {
          showToast(
            "PREVIEW ONLY — OPENS CONFIRMATION ON MECHANIC DEVICE",
            "info",
            TOAST_CUE_MS
          );
        });
      }
      chip.className =
        token.kind === "phone"
          ? "studio-autolink-chip is-phone slashed-nums"
          : "studio-autolink-chip is-url";
      chip.appendChild(
        createUiIcon(token.kind === "phone" ? "phone" : "externalLink")
      );
      const txt = document.createElement("span");
      txt.textContent = token.kind === "phone" ? token.display : token.label;
      chip.appendChild(txt);
      previewHost.appendChild(chip);
    }
  };

  if (cachedCardTokenizer) {
    renderWithTokens(cachedCardTokenizer(rawBody));
    return;
  }
  previewHost.textContent = rawBody;
  void prewarmStudioCardTokenizer()
    .then((tokenize) => {
      if (previewHost.isConnected) {
        renderWithTokens(tokenize(rawBody));
      }
    })
    .catch(() => {});
}
