import {
  readDocumentBinary,
  saveBinaryDocument,
  saveTextCardDocument,
  type LocalDocumentMeta
} from "@entities/docs/store";
import { getProfile } from "@entities/profile/store";
import { pickLocalFile } from "@features/backup-io/backup-io";
import { openFullscreenCameraModal } from "@features/camera-media/camera-modal";
import { formatByteSize } from "@features/doc-viewer/viewer-modal";
import { ATA_CHAPTERS, LIMITS } from "@shared/config/constants";
import { ALL_KNOWN_FLEETS, sortFleetCodes } from "@shared/config/fleets";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export function buildAtaSelect(initialAta: string): HTMLSelectElement {
  const select = document.createElement("select");
  for (const ch of ATA_CHAPTERS) {
    const opt = document.createElement("option");
    opt.value = ch;
    opt.textContent = ch;
    select.appendChild(opt);
  }
  if (ATA_CHAPTERS.includes(initialAta)) select.value = initialAta;
  return select;
}

export function renderFleetSelectorSection(params: {
  readonly container: HTMLElement;
  readonly allLabel: string;
  readonly isAllSelected: boolean;
  readonly selectedFleets: Set<string>;
  readonly onToggleAll: () => void;
  readonly onRefresh: () => void;
}): void {
  const { container, isAllSelected, selectedFleets } = params;
  container.innerHTML = "";

  const pillRow = document.createElement("div");
  pillRow.className = "fleet-pill-row";

  const allChip = document.createElement("button");
  allChip.type = "button";
  allChip.className = isAllSelected ? "fleet-toggle-chip active" : "fleet-toggle-chip";
  allChip.textContent = params.allLabel;
  allChip.addEventListener("click", params.onToggleAll);
  pillRow.appendChild(allChip);

  const visibleFleets = sortFleetCodes([
    ...getProfile().myFleets.fleets,
    ...selectedFleets
  ]);
  for (const fl of visibleFleets) {
    const chip = document.createElement("button");
    chip.type = "button";
    const active = !isAllSelected && selectedFleets.has(fl);
    chip.className = active ? "fleet-toggle-chip active" : "fleet-toggle-chip";
    chip.disabled = isAllSelected;
    chip.textContent = fl;
    chip.addEventListener("click", () => {
      if (selectedFleets.has(fl)) selectedFleets.delete(fl);
      else selectedFleets.add(fl);
      params.onRefresh();
    });
    pillRow.appendChild(chip);
  }

  const extraSelect = document.createElement("select");
  extraSelect.disabled = isAllSelected;
  const promptOpt = document.createElement("option");
  promptOpt.value = "";
  promptOpt.textContent = "+ ADD ANOTHER FLEET...";
  extraSelect.appendChild(promptOpt);

  for (const fl of ALL_KNOWN_FLEETS) {
    if (visibleFleets.includes(fl)) continue;
    const opt = document.createElement("option");
    opt.value = fl;
    opt.textContent = fl;
    extraSelect.appendChild(opt);
  }
  extraSelect.addEventListener("change", () => {
    if (extraSelect.value) {
      selectedFleets.add(extraSelect.value);
      params.onRefresh();
    }
  });
  container.append(pillRow, extraSelect);
}

export function openDocumentEditorModal(existing?: LocalDocumentMeta): void {
  let docMode: "file" | "card" = existing?.kind === "card" ? "card" : "file";
  let isGeneral = existing ? existing.isGeneral : false;
  const selectedFleets = new Set<string>(existing?.effectivity ?? []);

  let pendingBytes: ArrayBuffer | Blob | null = null;
  let pendingFileName = existing?.fileName ?? "";
  let pendingMime = existing?.mimeType ?? "";
  let pendingByteSize = existing?.fileSize ?? 0;

  if (!existing && selectedFleets.size === 0) {
    const firstFleet = getProfile().myFleets.fleets[0];
    if (firstFleet) selectedFleets.add(firstFleet);
    else isGeneral = true;
  }

  openCustomModal({
    title: existing ? "EDIT LOCAL DOCUMENT" : "ADD LOCAL DOCUMENT",
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const modeTabs = document.createElement("div");
      modeTabs.className = "mode-tabs";
      const fileTabBtn = document.createElement("button");
      fileTabBtn.type = "button";
      fileTabBtn.className = "mode-tab-btn";
      fileTabBtn.textContent = "PDF / IMAGE FILE";
      const cardTabBtn = document.createElement("button");
      cardTabBtn.type = "button";
      cardTabBtn.className = "mode-tab-btn";
      cardTabBtn.textContent = "QUICK REF CARD";
      modeTabs.append(fileTabBtn, cardTabBtn);

      const titleGroup = document.createElement("div");
      titleGroup.className = "field-group";
      const titleLbl = document.createElement("label");
      titleLbl.textContent = "DOCUMENT TITLE";
      const titleInput = document.createElement("input");
      titleInput.type = "text";
      titleInput.maxLength = 80;
      titleInput.placeholder = "E.G., 737-800 TIRE PRESSURE LIMITS...";
      titleInput.value = existing?.title ?? "";
      titleGroup.append(titleLbl, titleInput);

      const ataGroup = document.createElement("div");
      ataGroup.className = "field-group";
      const ataLbl = document.createElement("label");
      ataLbl.textContent = "ATA CHAPTER";
      const ataSelect = buildAtaSelect(existing?.ataChapter ?? "GENERAL");
      ataGroup.append(ataLbl, ataSelect);

      const effGroup = document.createElement("div");
      effGroup.className = "field-group";
      const effLbl = document.createElement("label");
      effLbl.textContent = "FLEET EFFECTIVITY (NOTE: GENERAL DOCS STAY IN LIBRARY ONLY, NOT QUICK REF)";
      const effHost = document.createElement("div");
      effHost.style.display = "flex";
      effHost.style.flexDirection = "column";
      effHost.style.gap = "8px";
      effGroup.append(effLbl, effHost);

      const dynamicZone = document.createElement("div");
      dynamicZone.style.display = "flex";
      dynamicZone.style.flexDirection = "column";
      dynamicZone.style.gap = "8px";

      const cardTextarea = document.createElement("textarea");
      cardTextarea.rows = 6;
      cardTextarea.maxLength = 4_000;
      cardTextarea.placeholder = "ENTER QUICK REF CHECKLIST, LIMITS, OR PINOUTS...";
      cardTextarea.value = existing?.cardBody ?? "";

      const fileStatusEl = document.createElement("div");
      fileStatusEl.className = "empty-note";

      const notesGroup = document.createElement("div");
      notesGroup.className = "field-group";
      const notesLbl = document.createElement("label");
      notesLbl.textContent = "OPTIONAL LOCAL NOTE";
      const notesInput = document.createElement("input");
      notesInput.type = "text";
      notesInput.maxLength = 240;
      notesInput.placeholder = "OPTIONAL CONTEXT NOTE...";
      notesInput.value = existing?.notes ?? "";
      notesGroup.append(notesLbl, notesInput);

      const refreshFleetUi = (): void => {
        renderFleetSelectorSection({
          container: effHost,
          allLabel: "GENERAL (NON-FLEET)",
          isAllSelected: isGeneral,
          selectedFleets,
          onToggleAll: () => {
            isGeneral = !isGeneral;
            refreshFleetUi();
          },
          onRefresh: refreshFleetUi
        });
      };

      const updateFileStatusText = (): void => {
        fileStatusEl.textContent = pendingFileName
          ? `SELECTED: ${pendingFileName.toUpperCase()} (${formatByteSize(pendingByteSize)}) • STORED ON THIS DEVICE`
          : "NO FILE SELECTED YET — PICK A PDF / IMAGE (MAX 15 MB) OR SNAP A PHOTO";
      };

      const refreshModeUi = (): void => {
        fileTabBtn.classList.toggle("active", docMode === "file");
        cardTabBtn.classList.toggle("active", docMode === "card");
        dynamicZone.innerHTML = "";

        if (docMode === "file") {
          const btnRow = document.createElement("div");
          btnRow.className = "lib-io-bar";
          const pickBtn = document.createElement("button");
          pickBtn.type = "button";
          pickBtn.className = "btn-secondary";
          pickBtn.textContent = "PICK PDF / IMAGE";
          pickBtn.addEventListener("click", () => {
            void (async () => {
              const file = await pickLocalFile("application/pdf,image/png,image/jpeg,image/webp");
              if (!file) return;
              if (file.size > LIMITS.MAX_DOC_BYTES) {
                showToast("FILE EXCEEDS 15 MB LOCAL LIMIT", "error");
                return;
              }
              pendingBytes = file;
              pendingFileName = file.name;
              pendingMime = file.type || "application/octet-stream";
              pendingByteSize = file.size;
              if (!titleInput.value.trim()) {
                titleInput.value = file.name.replace(/\.[^.]+$/, "").toUpperCase().slice(0, 80);
              }
              updateFileStatusText();
            })();
          });

          const snapBtn = document.createElement("button");
          snapBtn.type = "button";
          snapBtn.className = "btn-secondary";
          snapBtn.textContent = "📷 SNAP DIAGRAM PHOTO";
          snapBtn.addEventListener("click", () => {
            openFullscreenCameraModal({
              onCapture: (photo) => {
                pendingBytes = photo.blob;
                pendingMime = photo.mimeType;
                pendingByteSize = photo.blob.size;
                pendingFileName = `diagram-${Date.now()}.webp`;
                updateFileStatusText();
              }
            });
          });
          btnRow.append(pickBtn, snapBtn);
          updateFileStatusText();
          dynamicZone.append(btnRow, fileStatusEl);
        } else {
          const cardLbl = document.createElement("label");
          cardLbl.style.fontSize = "0.72rem";
          cardLbl.style.fontWeight = "900";
          cardLbl.className = "muted";
          cardLbl.textContent = "QUICK REF CARD BODY (COMPACT CARDS SHARE VIA OFFLINE QR)";
          dynamicZone.append(cardLbl, cardTextarea);
        }
      };

      fileTabBtn.addEventListener("click", () => {
        docMode = "file";
        refreshModeUi();
      });
      cardTabBtn.addEventListener("click", () => {
        docMode = "card";
        refreshModeUi();
      });

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE ON DEVICE";
      saveBtn.addEventListener("click", () => {
        void (async () => {
          try {
            if (docMode === "card") {
              await saveTextCardDocument({
                id: existing?.id,
                title: titleInput.value,
                ataChapter: ataSelect.value,
                isGeneral,
                effectivity: sortFleetCodes(selectedFleets),
                notes: notesInput.value,
                cardBody: cardTextarea.value
              });
            } else {
              let dataToSave: ArrayBuffer | Blob | null = pendingBytes;
              if (!dataToSave && existing && existing.kind !== "card") {
                dataToSave = await readDocumentBinary(existing.id);
              }
              if (!dataToSave) {
                showToast("SELECT A PDF OR IMAGE FILE FIRST", "error");
                return;
              }
              await saveBinaryDocument({
                id: existing?.id,
                title: titleInput.value,
                ataChapter: ataSelect.value,
                isGeneral,
                effectivity: sortFleetCodes(selectedFleets),
                notes: notesInput.value,
                fileName: pendingFileName || "document.pdf",
                mimeType: pendingMime || "application/pdf",
                data: dataToSave
              });
            }
            handle.close();
            showToast("DOCUMENT SAVED ON THIS DEVICE", "success");
          } catch (err: unknown) {
            showToast(err instanceof Error ? err.message : "SAVE FAILED", "error");
          }
        })();
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(modeTabs, titleGroup, ataGroup, effGroup, dynamicZone, notesGroup, actions);
      refreshFleetUi();
      refreshModeUi();
    }
  });
}
