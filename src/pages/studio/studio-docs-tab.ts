import { strToU8 } from "fflate";
import {
  MAX_FOLDER_DEPTH,
  normalizeQuickRefCardBody
} from "@entities/docs/folders";
import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  formatStudioFolderTrail,
  getStudioFolderDepth,
  openStudioFolderModal,
  renderNonNavigatingAutoLinkPreview,
  requestDeleteStudioFolder
} from "@pages/studio/studio-docs-folders";
import {
  buildStudioEtopsScopeChipsEl,
  formatStudioItemEtopsMetaSuffix
} from "@pages/studio/studio-etops-controls";
import { ingestStudioBinaryFile } from "@pages/studio/studio-fs";
import { openStudioDocumentPreviewModal } from "@pages/studio/studio-preview-modal";
import {
  buildStudioCardQrPayload,
  openStudioInContextQrModal
} from "@pages/studio/studio-qr-export";
import {
  commitStudioPackMutation,
  getStudioState,
  updateStudioSelection,
  type StudioDocumentItem,
  type StudioFolderItem,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioAtaSelect,
  buildStudioLabeledField,
  createStudioFolderPlusIcon,
  findOrphanFleetsForPack,
  renderStudioCanonicalFleetsSelector,
  studioBtn,
  studioEl,
  studioTextInput
} from "@pages/studio/studio-tabs-view";
import { ALL_KNOWN_FLEETS, sortFleetCodes } from "@shared/config/fleets";
import { formatByteSize, makeId, sha256Hex } from "@shared/lib/format";
import { pickLocalFile } from "@shared/ui/file-share";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

export function formatStudioDocsStatText(pack: StudioWorkspacePack): string {
  const pdfImgCount = pack.documents.filter((d) => d.kind !== "card").length;
  const cardCount = pack.documents.filter((d) => d.kind === "card").length;
  const totalBytes = pack.documents.reduce((sum, d) => sum + d.fileSize, 0);
  return `${pack.folders.length} FOLDERS • ${pdfImgCount} PDF / IMAGES • ${cardCount} QUICK REF CARDS • ${formatByteSize(totalBytes)}`;
}

export function renderStudioDocumentsTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statReadout: HTMLElement
): void {
  const syncStat = (): void => {
    statReadout.textContent = formatStudioDocsStatText(pack);
  };
  syncStat();

  const sel = getStudioState().selection;
  const validFolderIds = new Set(pack.folders.map((f) => f.id));
  const activeFolderId =
    sel.selectedFolderId && validFolderIds.has(sel.selectedFolderId)
      ? sel.selectedFolderId
      : null;
  const activeFolderDepth = getStudioFolderDepth(pack.folders, activeFolderId);

  const visibleDocs =
    activeFolderId === null
      ? pack.documents
      : pack.documents.filter((d) => d.folderId === activeFolderId);
  const selectedDoc =
    pack.documents.find((d) => d.packItemId === sel.selectedDocId) ??
    visibleDocs[0] ??
    null;

  const grid = document.createElement("div");
  grid.className = "studio-workbench-grid";

  const master = document.createElement("div");
  master.className = "studio-master-pane";

  const actionRow = document.createElement("div");
  actionRow.className = "studio-docs-action-bar";

  const handleIngestFiles = async (files: readonly File[]): Promise<void> => {
    if (files.length === 0) return;
    let added = 0;
    let lastAddedId: string | null = null;
    for (const file of files) {
      try {
        const doc = await ingestStudioBinaryFile(
          pack,
          file,
          file.name,
          activeFolderId
        );
        pack.documents = [...pack.documents, doc];
        lastAddedId = doc.packItemId;
        added += 1;
      } catch (err: unknown) {
        showToast(
          err instanceof Error ? err.message : "INVALID DOCUMENT FILE",
          "error",
          TOAST_NOTICE_MS
        );
      }
    }
    if (added > 0) {
      updateStudioSelection({ selectedDocId: lastAddedId }, true);
      commitStudioPackMutation();
      showToast(
        added === 1 ? "ADDED 1 DOCUMENT" : `ADDED ${added} DOCUMENTS`,
        "success"
      );
    }
  };

  const addFileBtn = document.createElement("button");
  addFileBtn.type = "button";
  addFileBtn.id = "btn-studio-add-doc-file";
  addFileBtn.className = "btn-primary btn-with-icon";
  addFileBtn.append(
    createUiIcon("plus"),
    document.createTextNode("ADD FILE")
  );
  addFileBtn.addEventListener("click", () => {
    void pickLocalFile(
      ".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
    ).then((file) => {
      if (file) void handleIngestFiles([file]);
    });
  });

  const newCardBtn = document.createElement("button");
  newCardBtn.type = "button";
  newCardBtn.id = "btn-studio-new-card";
  newCardBtn.className = "btn-secondary btn-with-icon";
  newCardBtn.append(
    createUiIcon("plus"),
    document.createTextNode("NEW CARD")
  );
  newCardBtn.addEventListener("click", () => {
    void (async () => {
      const id = makeId("card_qref").slice(0, 96);
      const initialBody = "";
      const bodyBytes = strToU8(initialBody);
      const created: StudioDocumentItem = {
        packItemId: id,
        kind: "card",
        title: "NEW QUICK REF CARD",
        ata: "GENERAL",
        fleets: [],
        allFleets: true,
        folderId: activeFolderId,
        pinned: false,
        notes: "",
        cardBody: initialBody,
        fileName: `${id}.card.json`,
        mimeType: "text/plain",
        fileSize: bodyBytes.byteLength,
        sha256: await sha256Hex(bodyBytes),
        binaryBytes: null
      };
      pack.documents = [...pack.documents, created];
      updateStudioSelection({ selectedDocId: created.packItemId }, true);
      commitStudioPackMutation();
      showToast("QUICK REF CARD CREATED", "success");
    })();
  });

  actionRow.append(addFileBtn, newCardBtn);

  if (activeFolderDepth < MAX_FOLDER_DEPTH) {
    const newFolderBtn = document.createElement("button");
    newFolderBtn.type = "button";
    newFolderBtn.id = "btn-studio-new-folder";
    newFolderBtn.className = "btn-secondary btn-with-icon";
    newFolderBtn.append(
      createStudioFolderPlusIcon(),
      document.createTextNode("NEW FOLDER")
    );
    newFolderBtn.addEventListener("click", () => {
      openStudioFolderModal({
        pack,
        mode: "create",
        parentId: activeFolderId
      });
    });
    actionRow.appendChild(newFolderBtn);
  }
  master.appendChild(actionRow);

  const dropStrip = document.createElement("div");
  dropStrip.id = "studio-doc-dropzone";
  dropStrip.className = "studio-drop-strip";
  dropStrip.textContent = "DROP PDF, PNG, JPG, OR WEBP FILES HERE (MAX 15 MB)";
  dropStrip.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dropStrip.classList.add("is-dragover");
  });
  dropStrip.addEventListener("dragleave", () => {
    dropStrip.classList.remove("is-dragover");
  });
  dropStrip.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dropStrip.classList.remove("is-dragover");
    const dtFiles = ev.dataTransfer?.files
      ? Array.from(ev.dataTransfer.files)
      : [];
    void handleIngestFiles(dtFiles);
  });
  master.appendChild(dropStrip);

  const folderList = document.createElement("div");
  folderList.id = "studio-folder-tree";
  folderList.className = "studio-divided-list";

  const rootBtn = document.createElement("button");
  rootBtn.type = "button";
  rootBtn.id = "btn-studio-folder-root";
  rootBtn.className =
    activeFolderId === null
      ? "studio-select-row active"
      : "studio-select-row";
  const rootLabel = document.createElement("span");
  rootLabel.className = "studio-row-primary";
  rootLabel.textContent = "ALL DOCUMENTS (ROOT)";
  const rootMeta = document.createElement("span");
  rootMeta.className = "studio-row-meta slashed-nums";
  rootMeta.textContent = `${pack.documents.length}`;
  rootBtn.append(rootLabel, rootMeta);
  rootBtn.addEventListener("click", () => {
    updateStudioSelection({ selectedFolderId: null });
  });
  folderList.appendChild(rootBtn);

  const appendFolderRow = (fld: StudioFolderItem, depth: 1 | 2): void => {
    const row = studioEl(
      "div",
      activeFolderId === fld.id ? "studio-folder-tree-row active" : "studio-folder-tree-row"
    );
    row.dataset.folderDepth = String(depth);

    const pickBtn = studioBtn(
      "",
      depth === 2 ? "studio-folder-pick-btn is-depth-2" : "studio-folder-pick-btn",
      () => {
        const firstInFolder =
          pack.documents.find((d) => d.folderId === fld.id)?.packItemId ?? sel.selectedDocId;
        updateStudioSelection({ selectedFolderId: fld.id, selectedDocId: firstInFolder });
      }
    );
    pickBtn.append(
      createUiIcon("folder"),
      document.createTextNode(depth === 2 ? `› ${fld.name}` : fld.name)
    );

    const tools = studioEl("div", "studio-row-tools");
    const renBtn = studioBtn("RENAME", "btn-secondary btn-xs", () => {
      openStudioFolderModal({ pack, mode: "rename", parentId: fld.parentId, existing: fld });
    });
    renBtn.setAttribute("aria-label", `RENAME FOLDER ${fld.name}`);
    const delBtn = studioBtn("DELETE", "btn-secondary btn-xs", () => {
      requestDeleteStudioFolder(pack, fld);
    });
    delBtn.setAttribute("aria-label", `DELETE FOLDER ${fld.name}`);

    tools.append(renBtn, delBtn);
    row.append(pickBtn, tools);
    folderList.appendChild(row);
  };

  const roots = [...pack.folders.filter((f) => f.parentId === null)].sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const r of roots) {
    appendFolderRow(r, 1);
    const subs = [...pack.folders.filter((f) => f.parentId === r.id)].sort(
      (a, b) => a.name.localeCompare(b.name)
    );
    for (const s of subs) appendFolderRow(s, 2);
  }
  master.appendChild(folderList);

  const docsList = document.createElement("div");
  docsList.id = "studio-docs-list";
  docsList.className = "studio-divided-list";
  const rowTitleSpans = new Map<string, HTMLElement>();

  if (visibleDocs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent = "NO DOCUMENTS OR QUICK REF CARDS IN THIS VIEW";
    docsList.appendChild(empty);
  } else {
    for (const doc of visibleDocs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        selectedDoc?.packItemId === doc.packItemId
          ? "studio-select-row active"
          : "studio-select-row";
      btn.dataset.docId = doc.packItemId;

      const left = document.createElement("span");
      left.className = "studio-row-primary";
      left.textContent = doc.pinned ? `${doc.title} • PINNED` : doc.title;
      rowTitleSpans.set(doc.packItemId, left);

      const scopeLabel = doc.allFleets
        ? "GENERAL"
        : doc.fleets.length >= ALL_KNOWN_FLEETS.length
          ? "ALL FLEETS"
          : `${doc.fleets.length} ${doc.fleets.length === 1 ? "FLEET" : "FLEETS"}`;
      const orphanSuffix =
        findOrphanFleetsForPack(pack, doc.allFleets, doc.fleets).length > 0
          ? " • NOT IN OPERATED FLEETS"
          : "";
      const etopsSuffix = formatStudioItemEtopsMetaSuffix(
        pack.etopsConfig.mode,
        doc.allFleets,
        doc.etopsScope
      );
      const ataAndScope =
        doc.allFleets && doc.ata === "GENERAL"
          ? "GENERAL"
          : `${doc.ata} • ${scopeLabel}`;
      const right = document.createElement("span");
      right.className = "studio-row-meta slashed-nums";
      right.textContent = `${doc.kind.toUpperCase()} • ${ataAndScope}${orphanSuffix}${etopsSuffix}`;

      btn.append(left, right);
      btn.addEventListener("click", () => {
        updateStudioSelection({ selectedDocId: doc.packItemId });
      });
      docsList.appendChild(btn);
    }
  }
  master.appendChild(docsList);

  const detail = document.createElement("div");
  detail.id = "studio-doc-detail-pane";
  detail.className = "studio-detail-pane";

  if (!selectedDoc) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent = "SELECT A DOCUMENT OR CREATE A NEW QUICK REF CARD";
    detail.appendChild(empty);
    grid.append(master, detail);
    paneHost.appendChild(grid);
    return;
  }

  const updateDoc = (
    mutator: (cur: StudioDocumentItem) => StudioDocumentItem,
    silentRender = false
  ): StudioDocumentItem => {
    let updatedItem = selectedDoc;
    pack.documents = pack.documents.map((d) => {
      if (d.packItemId !== selectedDoc.packItemId) return d;
      updatedItem = mutator(d);
      return updatedItem;
    });
    syncStat();
    commitStudioPackMutation({ silentRender });
    return updatedItem;
  };

  const detailBar = studioEl("div", "studio-detail-bar");
  const kindMeta = studioEl(
    "span",
    "studio-stat-readout",
    `${selectedDoc.kind.toUpperCase()} • ${formatByteSize(selectedDoc.fileSize)} • ${formatStudioFolderTrail(pack.folders, selectedDoc.folderId)}`
  );
  const detailActions = studioEl("div", "studio-inline-actions");
  const latestDoc = (): StudioDocumentItem =>
    pack.documents.find((d) => d.packItemId === selectedDoc.packItemId) ?? selectedDoc;

  detailActions.appendChild(
    studioBtn(
      "PREVIEW",
      "btn-secondary",
      () => openStudioDocumentPreviewModal(pack, latestDoc()),
      "btn-studio-doc-preview"
    )
  );

  if (selectedDoc.kind !== "card") {
    detailActions.appendChild(
      studioBtn(
        "REPLACE FILE",
        "btn-secondary",
        () => {
          void pickLocalFile(
            ".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
          ).then(async (file) => {
            if (!file) return;
            try {
              const ingested = await ingestStudioBinaryFile(pack, file, file.name, latestDoc().folderId);
              updateDoc((d) => ({
                ...d,
                kind: ingested.kind,
                fileName: ingested.fileName,
                mimeType: ingested.mimeType,
                fileSize: ingested.fileSize,
                sha256: ingested.sha256,
                binaryBytes: ingested.binaryBytes
              }));
              showToast(`REPLACED FILE FOR ${latestDoc().title}`, "success");
            } catch (err: unknown) {
              showToast(err instanceof Error ? err.message : "INVALID DOCUMENT FILE", "error", TOAST_NOTICE_MS);
            }
          });
        },
        "btn-studio-doc-replace-file"
      )
    );
  }

  if (selectedDoc.kind === "card") {
    const qrBtn = studioBtn(
      "",
      "btn-secondary btn-with-icon",
      () => {
        const latest = latestDoc();
        openStudioInContextQrModal({
          modalId: "modal_studio_card_qr",
          title: latest.title,
          subtitle: "SCAN IN DOWNLOCK HUD LIBRARY TO SAVE QUICK REF CARD",
          result: buildStudioCardQrPayload(latest)
        });
      },
      "btn-studio-doc-export-qr"
    );
    qrBtn.append(createUiIcon("qrFinder"), document.createTextNode("EXPORT QR"));
    detailActions.appendChild(qrBtn);
  }

  const delVerb = selectedDoc.kind === "card" ? "DELETE CARD" : "DELETE DOCUMENT";
  detailActions.appendChild(
    studioBtn(
      delVerb,
      "btn-secondary",
      () => {
        const latest = latestDoc();
        void openConfirmModal({
          title: delVerb,
          message: `DELETE "${latest.title}" FROM THIS PACK?`,
          cancelLabel: "CANCEL",
          confirmLabel: delVerb,
          tone: "danger",
          closeOnBackdrop: false
        }).then((ok) => {
          if (!ok) return;
          pack.documents = pack.documents.filter((d) => d.packItemId !== latest.packItemId);
          updateStudioSelection({ selectedDocId: pack.documents[0]?.packItemId ?? null }, true);
          commitStudioPackMutation();
          showToast(`${delVerb} COMPLETED`, "info");
        });
      },
      "btn-studio-doc-delete"
    )
  );
  detailBar.append(kindMeta, detailActions);
  detail.appendChild(detailBar);

  const titleInput = studioTextInput(
    "inp-studio-doc-title",
    80,
    "HYDRAULIC RESERVOIR SERVICE",
    selectedDoc.title
  );
  titleInput.addEventListener("input", () => {
    const clean =
      sanitizeUpperTitleField(titleInput.value, 80) || selectedDoc.title;
    const updated = updateDoc((d) => ({ ...d, title: clean }), true);
    const rowSpan = rowTitleSpans.get(updated.packItemId);
    if (rowSpan) {
      rowSpan.textContent = updated.pinned
        ? `${updated.title} • PINNED`
        : updated.title;
    }
  });

  const ataSelect = buildStudioAtaSelect("sel-studio-doc-ata", selectedDoc.ata);
  ataSelect.addEventListener("change", () => {
    updateDoc((d) => ({ ...d, ata: ataSelect.value }));
  });

  const folderSelect = document.createElement("select");
  folderSelect.id = "sel-studio-doc-folder";
  const rootOpt = document.createElement("option");
  rootOpt.value = "";
  rootOpt.textContent = "DOCUMENTS (ROOT)";
  folderSelect.appendChild(rootOpt);
  for (const r of roots) {
    const opt1 = document.createElement("option");
    opt1.value = r.id;
    opt1.textContent = r.name;
    folderSelect.appendChild(opt1);
    const subs = [...pack.folders.filter((f) => f.parentId === r.id)].sort(
      (a, b) => a.name.localeCompare(b.name)
    );
    for (const s of subs) {
      const opt2 = document.createElement("option");
      opt2.value = s.id;
      opt2.textContent = `${r.name} › ${s.name}`;
      folderSelect.appendChild(opt2);
    }
  }
  folderSelect.value = selectedDoc.folderId ?? "";
  folderSelect.addEventListener("change", () => {
    updateDoc((d) => ({ ...d, folderId: folderSelect.value || null }));
  });

  const pinBtn = document.createElement("button");
  pinBtn.type = "button";
  pinBtn.id = "btn-studio-doc-pinned";
  pinBtn.className = selectedDoc.pinned
    ? "studio-choice-chip active"
    : "studio-choice-chip";
  pinBtn.textContent = selectedDoc.pinned ? "PINNED" : "OFF";
  pinBtn.setAttribute("aria-pressed", String(selectedDoc.pinned));
  pinBtn.addEventListener("click", () => {
    updateDoc((d) => ({ ...d, pinned: !d.pinned }));
  });

  const metaGrid = document.createElement("div");
  metaGrid.className = "studio-field-row-3";
  metaGrid.append(
    buildStudioLabeledField("ATA CHAPTER", "sel-studio-doc-ata", ataSelect),
    buildStudioLabeledField("FOLDER", "sel-studio-doc-folder", folderSelect),
    buildStudioLabeledField("PIN TO TOP", "btn-studio-doc-pinned", pinBtn)
  );

  const fleetHost = document.createElement("div");
  renderStudioCanonicalFleetsSelector({
    hostEl: fleetHost,
    idPrefix: "doc-eff",
    allowGeneralNonFleet: true,
    isGeneralNonFleet: selectedDoc.allFleets,
    selectedFleets: selectedDoc.fleets,
    onChange: (next) => {
      updateDoc((d) => {
        const copy = {
          ...d,
          allFleets: next.isGeneralNonFleet,
          fleets: next.isGeneralNonFleet ? [] : sortFleetCodes(next.fleets)
        };
        if (next.isGeneralNonFleet) {
          delete copy.etopsScope;
        }
        return copy;
      });
    }
  });

  detail.append(
    buildStudioLabeledField("TITLE", "inp-studio-doc-title", titleInput),
    metaGrid,
    buildStudioLabeledField("FLEET EFFECTIVITY", "doc-eff-group", fleetHost)
  );

  if (pack.etopsConfig.mode === "by_tail" && !selectedDoc.allFleets) {
    const scopeEl = buildStudioEtopsScopeChipsEl({
      idPrefix: "studio-doc",
      currentScope: selectedDoc.etopsScope,
      onChange: (nextScope) => {
        updateDoc((d) => {
          const copy = { ...d };
          if (nextScope.etops && nextScope.nonEtops) {
            delete copy.etopsScope;
          } else {
            copy.etopsScope = nextScope;
          }
          return copy;
        });
      }
    });
    detail.appendChild(
      buildStudioLabeledField(
        "ETOPS APPLICABILITY",
        "studio-doc-etops-scope-group",
        scopeEl
      )
    );
  }

  if (selectedDoc.kind === "card") {
    const bodyArea = document.createElement("textarea");
    bodyArea.id = "inp-studio-card-body";
    bodyArea.rows = 6;
    bodyArea.maxLength = 20_000;
    bodyArea.className = "sentence-case";
    bodyArea.placeholder = "ENTER CHECKLIST STEPS, PHONE NUMBERS, OR HTTPS:// LINKS";
    bodyArea.value = selectedDoc.cardBody;

    const previewBox = document.createElement("div");
    previewBox.id = "studio-card-autolink-preview";
    previewBox.className = "studio-autolink-preview";
    renderNonNavigatingAutoLinkPreview(previewBox, selectedDoc.cardBody);

    bodyArea.addEventListener("input", () => {
      const normalized = normalizeQuickRefCardBody(bodyArea.value, 20_000);
      renderNonNavigatingAutoLinkPreview(previewBox, normalized);
      const bytes = strToU8(normalized);
      void sha256Hex(bytes).then((sha) => {
        updateDoc(
          (d) => ({
            ...d,
            cardBody: normalized,
            fileSize: bytes.byteLength,
            sha256: sha
          }),
          true
        );
      });
    });

    detail.append(
      buildStudioLabeledField("CARD BODY", "inp-studio-card-body", bodyArea),
      buildStudioLabeledField(
        "DETECTED PHONE & LINK CHIPS",
        "studio-card-autolink-preview",
        previewBox
      )
    );
  }

  const notesInput = document.createElement("input");
  notesInput.type = "text";
  notesInput.id = "inp-studio-doc-notes";
  notesInput.maxLength = 240;
  notesInput.placeholder = "REVISION OR APPLICABILITY NOTE";
  notesInput.value = selectedDoc.notes;
  notesInput.addEventListener("input", () => {
    updateDoc(
      (d) => ({ ...d, notes: sanitizeUpperTitleField(notesInput.value, 240) }),
      true
    );
  });
  detail.appendChild(
    buildStudioLabeledField("NOTES (OPTIONAL)", "inp-studio-doc-notes", notesInput)
  );

  grid.append(master, detail);
  paneHost.appendChild(grid);
}
