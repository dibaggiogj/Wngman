import { formatPassiveAttribution } from "@entities/aircraft/model";
import type {
  ChecklistNoteItem,
  LocalPhotoMeta
} from "@entities/home-workspace/store";
import type { CapturedPhotoResult } from "@features/camera-media/camera-modal";
import {
  clearPhotoThumbnailUrls,
  renderPhotoThumbnailStrip,
  type PhotoStampContext,
  type UpdatedPhotoPayload
} from "@features/camera-media/photo-viewer";
import { bindHoldToDictate } from "@features/voice-dictation/hold-to-dictate";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { bindHoldAction } from "@shared/ui/hold-action";
import {
  createUiIcon,
  setButtonIcon,
  setDisclosureChevron
} from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

export interface NotepadWidgetConfig {
  readonly titlePrefix: string;
  readonly stationForClock: () => string;
  readonly getNotes: () => readonly ChecklistNoteItem[];
  readonly getPhotos: () => readonly LocalPhotoMeta[];
  readonly isSharedCrewNotes?: () => boolean;
  readonly allowCrewAttribution?: () => boolean;
  readonly onAddNote: (text: string) => Promise<void>;
  readonly onToggleNote: (noteId: string) => Promise<void>;
  readonly onCapturePhoto: (photo: CapturedPhotoResult) => Promise<void>;
  readonly onLoadPhotoBlob: (photoId: string) => Promise<Blob | null>;
  readonly onUpdatePhotoBlob?: (
    photoId: string,
    updated: UpdatedPhotoPayload
  ) => Promise<void>;
  readonly getPhotoStampContext?: (photo: LocalPhotoMeta) => PhotoStampContext;
  readonly onDeletePhoto: (photoId: string) => Promise<void>;
  readonly onStageUndoDeletePhoto?: (photoId: string) => Promise<void>;
  readonly onClearAll: () => Promise<void>;
}

export interface NotepadWidgetHandle {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
  readonly destroy: () => void;
}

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

export function createNotepadPhotosWidget(
  config: NotepadWidgetConfig
): NotepadWidgetHandle {
  let isExpanded = true;

  const cardEl = document.createElement("div");
  cardEl.className = "card notepad-card";

  // Collapsible NOTEPAD Header (Left-paired chevron SVG + persistent right CAMERA; default expanded)
  const collapseRow = document.createElement("div");
  collapseRow.className = "notepad-collapse-head";
  collapseRow.dataset.singleRow = "true";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "notepad-collapse-btn";
  toggleBtn.setAttribute("aria-expanded", "true");

  const titleSpan = document.createElement("span");
  titleSpan.className = "notepad-collapse-title slashed-nums";
  titleSpan.textContent = "NOTEPAD";

  const chevronSpan = document.createElement("span");
  chevronSpan.className = "notepad-collapse-chevron";
  setDisclosureChevron(chevronSpan, true);

  toggleBtn.append(titleSpan, chevronSpan);

  const camBtn = document.createElement("button");
  camBtn.type = "button";
  camBtn.className = "btn-notepad-cam";
  camBtn.title = "OPEN REAR CAMERA";
  camBtn.setAttribute("aria-label", "OPEN CAMERA");
  camBtn.appendChild(createCameraSvg());

  collapseRow.append(toggleBtn, camBtn);

  const bodyWrap = document.createElement("div");
  bodyWrap.className = "notepad-body";

  // Row 1 inside body: [ INPUT ] [ MIC ] [ + ] across BOTH Compact & Wide (G-10)
  // Preserves `.notepad-input-row` (`display: contents`) around [noteInput, addBtn]
  // so protected `#page-home .notepad-input-row button` uniquely matches `+`.
  const composerRow = document.createElement("div");
  composerRow.className = "notepad-composer-row";
  composerRow.dataset.singleRow = "true";

  const inputRow = document.createElement("div");
  inputRow.className = "notepad-input-row";

  const noteInput = document.createElement("input");
  noteInput.type = "text";
  noteInput.placeholder =
    config.titlePrefix === "AIRCRAFT"
      ? "AIRCRAFT NOTE..."
      : "PERSONAL NOTE...";
  noteInput.autocomplete = "off";
  noteInput.setAttribute("autocapitalize", "characters");
  noteInput.setAttribute("enterkeyhint", "done");

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "btn-primary btn-icon-sq notepad-add-btn";
  setButtonIcon(addBtn, "plus", "ADD NOTE");

  inputRow.append(noteInput, addBtn);

  const micBtn = document.createElement("button");
  micBtn.type = "button";
  micBtn.className = "btn-notepad-mic";
  micBtn.title = "HOLD: VOICE → NOTE";
  micBtn.setAttribute("aria-label", "HOLD: VOICE → NOTE");
  micBtn.appendChild(createUiIcon("mic"));

  composerRow.append(inputRow, micBtn);

  const checklistEl = document.createElement("ul");
  checklistEl.className = "checklist";

  const thumbStripEl = document.createElement("div");
  thumbStripEl.className = "photo-thumb-strip";

  const utilityRow = document.createElement("div");
  utilityRow.className = "notepad-utility-row hidden";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn-secondary btn-xs notepad-clear-btn hidden";
  const clearHoldFill = document.createElement("span");
  clearHoldFill.className = "notepad-clear-hold-fill";
  clearHoldFill.setAttribute("aria-hidden", "true");
  const clearLabel = document.createElement("span");
  clearLabel.className = "notepad-clear-label";
  clearLabel.textContent = "CLEAR";
  clearBtn.append(clearHoldFill, clearLabel);
  utilityRow.appendChild(clearBtn);

  bodyWrap.append(composerRow, checklistEl, thumbStripEl, utilityRow);
  cardEl.append(collapseRow, bodyWrap);

  const syncCollapsedUi = (): void => {
    const totalCount = config.getNotes().length + config.getPhotos().length;
    cardEl.classList.toggle("is-collapsed", !isExpanded);
    bodyWrap.classList.toggle("hidden", !isExpanded);
    toggleBtn.setAttribute("aria-expanded", String(isExpanded));
    setDisclosureChevron(chevronSpan, isExpanded);
    titleSpan.textContent =
      !isExpanded && totalCount > 0 ? `NOTEPAD (${totalCount})` : "NOTEPAD";
  };

  toggleBtn.addEventListener("click", () => {
    isExpanded = !isExpanded;
    syncCollapsedUi();
  });

  const submitCurrentInput = (): void => {
    const val = noteInput.value.trim();
    if (!val) return;
    noteInput.value = "";
    void config.onAddNote(val);
  };

  addBtn.addEventListener("click", submitCurrentInput);
  noteInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      submitCurrentInput();
    }
  });

  const noteReviewConfig = {
    mode: "notepad" as const,
    onConfirmNote: (editedText: string): void => {
      void config.onAddNote(editedText);
    }
  };

  const unbindMicVoice = bindHoldToDictate({
    button: micBtn,
    idleLabel: "HOLD: VOICE → NOTE",
    iconOnly: true,
    context: "notepad",
    reviewConfig: noteReviewConfig
  });

  camBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    void loadLazyChunk("CAMERA_MODAL_NOTEPAD", () =>
      import("@features/camera-media/camera-modal")
    )
      .then(({ openFullscreenCameraModal }) => {
        openFullscreenCameraModal({
          onCapture: async (captured) => {
            await config.onCapturePhoto(captured);
            isExpanded = true;
            syncCollapsedUi();
            showToast("PHOTO SAVED ON THIS DEVICE", "success");
          }
        });
      })
      .catch(() => {
        showToast("CAMERA MODULE UNAVAILABLE", "error");
      });
  });

  const openClearConfirmModal = (): void => {
    const notes = config.getNotes();
    const photos = config.getPhotos();
    if (notes.length === 0 && photos.length === 0) return;

    const shared = Boolean(config.isSharedCrewNotes?.());
    const promptMsg = shared
      ? "CLEAR ALL SHARED NOTES AND LOCAL PHOTOS?"
      : "CLEAR ALL NOTES AND PHOTOS?";

    void (async () => {
      const ok = await openConfirmModal({
        message: promptMsg,
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;
      await config.onClearAll();
      showToast("NOTEPAD & PHOTOS CLEARED", "info");
    })();
  };

  const unbindClearHold = bindHoldAction({
    button: clearBtn,
    holdMs: HOLD_CONFIRM_MS,
    fillEl: clearHoldFill,
    canStart: () =>
      config.getNotes().length > 0 || config.getPhotos().length > 0,
    onShortRelease: () => {
      showToast("PRESS & HOLD TO CLEAR", "info");
    },
    onComplete: openClearConfirmModal
  });

  const refresh = (): void => {
    const notes = config.getNotes();
    const photos = config.getPhotos();
    const allowCrewName = Boolean(config.allowCrewAttribution?.());
    const isEmpty = notes.length === 0 && photos.length === 0;

    utilityRow.classList.toggle("hidden", isEmpty);
    clearBtn.classList.toggle("hidden", isEmpty);
    clearBtn.disabled = isEmpty;
    syncCollapsedUi();
    checklistEl.innerHTML = "";

    for (const item of notes) {
      const li = document.createElement("li");
      li.className = item.done ? "note-row done" : "note-row";

      const check = document.createElement("span");
      check.className = "note-check";
      check.textContent = item.done ? "✓" : "";

      const body = document.createElement("div");
      body.className = "note-body";

      const textSpan = document.createElement("div");
      textSpan.className = "note-text";
      textSpan.textContent = item.text;
      body.appendChild(textSpan);

      const stamp = formatPassiveAttribution(item, { allowCrewName });
      if (stamp) {
        const metaSpan = document.createElement("div");
        metaSpan.className = "item-passive-stamp note-meta slashed-nums";
        metaSpan.textContent = stamp;
        metaSpan.title = stamp;
        body.appendChild(metaSpan);
      }

      li.append(check, body);

      li.addEventListener("click", () => {
        void config.onToggleNote(item.id);
      });

      checklistEl.appendChild(li);
    }

    renderPhotoThumbnailStrip({
      container: thumbStripEl,
      photos,
      titlePrefix: config.titlePrefix,
      loadBlob: config.onLoadPhotoBlob,
      ...(config.onUpdatePhotoBlob
        ? { onUpdatePhoto: config.onUpdatePhotoBlob }
        : {}),
      ...(config.getPhotoStampContext
        ? { getStampContext: config.getPhotoStampContext }
        : {}),
      ...(config.onStageUndoDeletePhoto
        ? { onStageUndoDeletePhoto: config.onStageUndoDeletePhoto }
        : {}),
      onDeletePhoto: config.onDeletePhoto
    });
  };

  const destroy = (): void => {
    unbindClearHold();
    unbindMicVoice();
    clearPhotoThumbnailUrls(thumbStripEl);
  };

  return { cardEl, refresh, destroy };
}
