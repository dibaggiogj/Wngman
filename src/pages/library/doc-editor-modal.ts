import {
  readDocumentBinary,
  saveBinaryDocument,
  saveTextCardDocument,
  type LocalDocumentMeta
} from "@entities/docs/store";
import { getProfile } from "@entities/profile/store";
import { buildOrderedFolderSelectOptions } from "@pages/library/library-folder-modals";
import {
  groupActiveFleetsByManufacturer,
  renderMultiFleetManufacturerSelector
} from "@pages/shared/fleet-manufacturer-tabs";
import { ATA_CHAPTERS, LIMITS } from "@shared/config/constants";
import { getFleetManufacturerId, sortFleetCodes } from "@shared/config/fleets";
import { formatByteSize } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import {
  encodeCanvasToImageBlob,
  releaseOffscreenCanvas,
  sniffBinaryMediaFormat,
  truncateFileNamePreservingExt
} from "@shared/lib/media-file";
import { pickLocalFile } from "@shared/ui/file-share";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

function createCameraSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"
  );
  const circle = document.createElementNS(ns, "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "13");
  circle.setAttribute("r", "3.5");
  svg.append(path, circle);
  return svg;
}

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

export function computeInitialExpandedOems(
  selectedFleets: Iterable<string>
): Set<string> {
  const groups = groupActiveFleetsByManufacturer(getProfile().myFleets.fleets);
  const myGroupIds = new Set<string>(groups.map((g) => g.id));
  const expanded = new Set<string>();
  for (const fl of selectedFleets) {
    const mfr = getFleetManufacturerId(fl) || "OTHER_COMMERCIAL";
    if (myGroupIds.has(mfr)) {
      expanded.add(mfr);
    }
  }
  if (expanded.size === 0 && groups.length === 1 && groups[0]) {
    expanded.add(groups[0].id);
  }
  return expanded;
}

export interface DocumentEditorModalOptions {
  readonly initialFolderId?: string | null;
}

export function openDocumentEditorModal(
  existing?: LocalDocumentMeta,
  options: DocumentEditorModalOptions = {}
): void {
  let docMode: "file" | "card" = existing?.kind === "card" ? "card" : "file";
  let isGeneral = existing ? existing.isGeneral : false;
  const selectedFleets = new Set<string>(existing?.effectivity ?? []);
  const initialFolderId = existing
    ? (existing.folderId ?? null)
    : (options.initialFolderId ?? null);

  let pendingBytes: ArrayBuffer | Blob | null = null;
  let pendingFileName = existing?.fileName ?? "";
  let pendingMime = existing?.mimeType ?? "";
  let pendingByteSize = existing?.fileSize ?? 0;

  if (!existing && selectedFleets.size === 0) {
    const firstFleet = getProfile().myFleets.fleets[0];
    if (firstFleet) selectedFleets.add(firstFleet);
    else isGeneral = true;
  }

  const expandedOems = computeInitialExpandedOems(selectedFleets);

  openCustomModal({
    title: existing ? "EDIT LOCAL DOCUMENT" : "ADD LOCAL DOCUMENT",
    size: "lg",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const modeTabs = document.createElement("div");
      modeTabs.className = "mode-tabs";
      const fileTabBtn = document.createElement("button");
      fileTabBtn.type = "button";
      fileTabBtn.className = "mode-tab-btn";
      setNonDanglingText(fileTabBtn, "PDF / IMAGE FILE");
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
      titleInput.id = "inp-doc-title";
      titleInput.maxLength = 80;
      titleInput.placeholder = "737NG PANEL BOOK";
      titleInput.value = existing?.title ?? "";
      titleGroup.append(titleLbl, titleInput);

      const ataGroup = document.createElement("div");
      ataGroup.className = "field-group";
      const ataLbl = document.createElement("label");
      ataLbl.textContent = "ATA CHAPTER";
      const ataSelect = buildAtaSelect(existing?.ataChapter ?? "GENERAL");
      ataGroup.append(ataLbl, ataSelect);

      const folderGroup = document.createElement("div");
      folderGroup.className = "field-group";
      const folderLbl = document.createElement("label");
      folderLbl.htmlFor = "sel-doc-folder";
      folderLbl.textContent = "LIBRARY FOLDER";
      const folderSelect = document.createElement("select");
      folderSelect.id = "sel-doc-folder";
      for (const fOpt of buildOrderedFolderSelectOptions()) {
        const optEl = document.createElement("option");
        optEl.value = fOpt.id;
        optEl.textContent = fOpt.label;
        folderSelect.appendChild(optEl);
      }
      if (initialFolderId) {
        const hasMatch = Array.from(folderSelect.options).some(
          (o) => o.value === initialFolderId
        );
        folderSelect.value = hasMatch ? initialFolderId : "";
      } else {
        folderSelect.value = "";
      }
      folderGroup.append(folderLbl, folderSelect);

      const effGroup = document.createElement("div");
      effGroup.className = "field-group";
      const effLbl = document.createElement("label");
      setTwoDisplayHeading(
        effLbl,
        "FLEET EFFECTIVITY",
        "(NOTE: GENERAL DOCS STAY IN LIBRARY ONLY, NOT QUICK REF)",
        " "
      );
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
      cardTextarea.placeholder =
        "ENTER QUICK REF CHECKLIST, LIMITS, OR PINOUTS...";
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
        renderMultiFleetManufacturerSelector({
          container: effHost,
          allLabel: "GENERAL (NON-FLEET)",
          isAllSelected: isGeneral,
          selectedFleets,
          expandedOems,
          onSetAllSelected: (nextGeneral) => {
            isGeneral = nextGeneral;
            refreshFleetUi();
          },
          onRefresh: refreshFleetUi
        });
      };

      const updateFileStatusText = (): void => {
        if (pendingFileName) {
          setNonDanglingText(
            fileStatusEl,
            `SELECTED: ${pendingFileName.toUpperCase()} (${formatByteSize(pendingByteSize)}) • STORED ON THIS DEVICE`
          );
        } else {
          setTwoDisplayHeading(
            fileStatusEl,
            "NO FILE SELECTED YET",
            "ADD A PDF / IMAGE (MAX 15 MB) OR SNAP A PHOTO",
            " — "
          );
        }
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
          pickBtn.id = "btn-doc-add-file";
          setNonDanglingText(pickBtn, "ADD PDF / IMAGE");
          pickBtn.addEventListener("click", () => {
            void (async () => {
              const file = await pickLocalFile(
                "application/pdf,image/*,.heic,.heif"
              );
              if (!file) return;

              let chosenBlob: Blob = file;
              let chosenName = file.name || "document";
              let chosenMime = file.type || "application/octet-stream";

              const lowerName = chosenName.toLowerCase();
              const isHeicLike =
                lowerName.endsWith(".heic") ||
                lowerName.endsWith(".heif") ||
                chosenMime.toLowerCase().includes("heic") ||
                chosenMime.toLowerCase().includes("heif");

              if (isHeicLike) {
                const canvas = document.createElement("canvas");
                let tempUrl = "";
                try {
                  const bitmap =
                    typeof createImageBitmap === "function"
                      ? await createImageBitmap(file)
                      : await new Promise<HTMLImageElement>((resolve, reject) => {
                          tempUrl = URL.createObjectURL(file);
                          const img = new Image();
                          img.onload = (): void => resolve(img);
                          img.onerror = (): void =>
                            reject(new Error("HEIC_DECODE_UNSUPPORTED"));
                          img.src = tempUrl;
                        });
                  const scale = Math.min(
                    1,
                    2048 / Math.max(bitmap.width, bitmap.height, 1)
                  );
                  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
                  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
                  const ctx = canvas.getContext("2d");
                  if (!ctx) throw new Error("CANVAS_2D_UNAVAILABLE");
                  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                  if ("close" in bitmap && typeof bitmap.close === "function") {
                    bitmap.close();
                  }
                  const encoded = await encodeCanvasToImageBlob(canvas);
                  chosenBlob = encoded.blob;
                  chosenMime = encoded.mimeType;
                  const outExt = chosenMime.includes("webp") ? "webp" : "jpg";
                  chosenName = truncateFileNamePreservingExt(chosenName, outExt, 64);
                } catch {
                  showToast("UNSUPPORTED IMAGE FORMAT ON THIS BROWSER", "error");
                  return;
                } finally {
                  if (tempUrl) URL.revokeObjectURL(tempUrl);
                  releaseOffscreenCanvas(canvas);
                }
              } else {
                const headSlice = await file.slice(0, 16).arrayBuffer().catch(() => new ArrayBuffer(0));
                const sniffed = sniffBinaryMediaFormat(headSlice, chosenName, chosenMime);
                chosenMime = sniffed.mimeType;
                chosenName = truncateFileNamePreservingExt(chosenName, sniffed.ext, 64);
              }

              if (chosenBlob.size > LIMITS.MAX_DOC_BYTES) {
                showToast("FILE EXCEEDS 15 MB LOCAL LIMIT", "error");
                return;
              }
              pendingBytes = chosenBlob;
              pendingFileName = chosenName;
              pendingMime = chosenMime;
              pendingByteSize = chosenBlob.size;
              if (!titleInput.value.trim()) {
                titleInput.value = file.name
                  .replace(/\.[^.]+$/, "")
                  .toUpperCase()
                  .slice(0, 80);
              }
              updateFileStatusText();
            })();
          });

          const snapBtn = document.createElement("button");
          snapBtn.type = "button";
          snapBtn.className = "btn-notepad-cam";
          snapBtn.id = "btn-doc-snap-photo";
          snapBtn.setAttribute("aria-label", "SNAP DIAGRAM PHOTO");
          snapBtn.appendChild(createCameraSvg());
          snapBtn.addEventListener("click", () => {
            void loadLazyChunk("CAMERA_MODAL_DOC", () =>
              import("@features/camera-media/camera-modal")
            )
              .then(({ openFullscreenCameraModal }) => {
                openFullscreenCameraModal({
                  onCapture: (photo) => {
                    pendingBytes = photo.blob;
                    pendingMime = photo.mimeType;
                    pendingByteSize = photo.blob.size;
                    const ext = photo.mimeType.includes("png")
                      ? "png"
                      : photo.mimeType.includes("webp")
                        ? "webp"
                        : "jpg";
                    pendingFileName = `diagram-${Date.now()}.${ext}`;
                    updateFileStatusText();
                  }
                });
              })
              .catch(() => showToast("CAMERA MODULE UNAVAILABLE", "error"));
          });
          btnRow.append(pickBtn, snapBtn);
          updateFileStatusText();
          dynamicZone.append(btnRow, fileStatusEl);
        } else {
          const cardLbl = document.createElement("label");
          cardLbl.style.fontSize = "0.72rem";
          cardLbl.style.fontWeight = "900";
          cardLbl.className = "muted";
          setTwoDisplayHeading(
            cardLbl,
            "QUICK REF CARD BODY",
            "(COMPACT CARDS SHARE VIA OFFLINE QR)",
            " "
          );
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

      const computeFormSig = (): string =>
        JSON.stringify({
          docMode,
          title: titleInput.value.trim(),
          ata: ataSelect.value,
          folder: folderSelect.value,
          isGeneral,
          fleets: sortFleetCodes(selectedFleets),
          notes: notesInput.value.trim(),
          card: cardTextarea.value.trim(),
          hasPendingFile: pendingBytes !== null
        });

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE ON DEVICE";

      refreshFleetUi();
      refreshModeUi();
      const baselineSig = computeFormSig();
      const guard = attachClass2BDirtyGuard(
        handle,
        () => computeFormSig() !== baselineSig
      );
      cancelBtn.addEventListener("click", guard.requestClose);

      saveBtn.addEventListener("click", () => {
        void (async () => {
          try {
            const chosenFolderId = folderSelect.value.trim() || null;
            if (docMode === "card") {
              await saveTextCardDocument({
                id: existing?.id,
                title: titleInput.value,
                ataChapter: ataSelect.value,
                isGeneral,
                effectivity: sortFleetCodes(selectedFleets),
                folderId: chosenFolderId,
                pinned: existing?.pinned,
                notes: notesInput.value,
                cardBody: cardTextarea.value
              });
            } else {
              let dataToSave: ArrayBuffer | Blob | null = pendingBytes;
              if (!dataToSave && existing && existing.kind !== "card") {
                dataToSave = await readDocumentBinary(existing.id);
              }
              if (!dataToSave) {
                showToast("ADD A PDF OR IMAGE FILE FIRST", "error");
                return;
              }
              await saveBinaryDocument({
                id: existing?.id,
                title: titleInput.value,
                ataChapter: ataSelect.value,
                isGeneral,
                effectivity: sortFleetCodes(selectedFleets),
                folderId: chosenFolderId,
                pinned: existing?.pinned,
                notes: notesInput.value,
                fileName: pendingFileName || "document.pdf",
                mimeType: pendingMime || "application/pdf",
                data: dataToSave
              });
            }
            guard.closeCleanly();
            showToast("DOCUMENT SAVED ON THIS DEVICE", "success");
          } catch (err: unknown) {
            showToast(err instanceof Error ? err.message : "SAVE FAILED", "error");
          }
        })();
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(
        modeTabs,
        titleGroup,
        ataGroup,
        folderGroup,
        effGroup,
        dynamicZone,
        notesGroup,
        actions
      );
    }
  });
}
