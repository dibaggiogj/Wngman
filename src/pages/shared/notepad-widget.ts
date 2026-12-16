import { cleanMechanicCallsign } from "@entities/aircraft/model";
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
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import { bindHoldAction } from "@shared/ui/hold-action";
import { setButtonIcon, setDisclosureChevron } from "@shared/ui/icons";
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

export function formatNotepadLocalAttribution(
  item:
    | { readonly updatedBy?: string; readonly updatedAt?: number }
    | null
    | undefined,
  options: { readonly allowCrewName: boolean; readonly stationRaw: string }
): string {
  const ts = Number(item?.updatedAt);
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const local = formatTime24(ts, getStationTimezone(options.stationRaw));
  if (options.allowCrewName) {
    const name = cleanMechanicCallsign(item?.updatedBy);
    if (name && name !== "MECH") return `${name} • ${local}`;
  }
  return local;
}

export function createNotepadPhotosWidget(
  config: NotepadWidgetConfig
): NotepadWidgetHandle {
  let isExpanded = true;

  const cardEl = createDomEl("div", "notepad-card dl-full-bleed");
  const collapseRow = createDomEl("div", "notepad-collapse-head");
  collapseRow.dataset.singleRow = "true";

  const toggleBtn = createDomBtn("notepad-collapse-btn", undefined, () => {
    isExpanded = !isExpanded;
    syncCollapsedUi();
  });
  toggleBtn.setAttribute("aria-expanded", "true");

  const titleSpan = createDomEl(
    "span",
    "notepad-collapse-title slashed-nums",
    "NOTEPAD"
  );
  const chevronSpan = createDomEl("span", "notepad-collapse-chevron");
  setDisclosureChevron(chevronSpan, true);
  toggleBtn.append(titleSpan, chevronSpan);

  const camBtn = createDomBtn("btn-notepad-cam");
  setButtonIcon(camBtn, "camera", "OPEN CAMERA", {
    title: "OPEN REAR CAMERA"
  });
  collapseRow.append(toggleBtn, camBtn);

  const bodyWrap = createDomEl("div", "notepad-body");
  const composerRow = createDomEl("div", "notepad-composer-row");
  composerRow.dataset.singleRow = "true";

  const inputRow = createDomEl("div", "notepad-input-row");
  const noteInput = createDomEl("input");
  noteInput.type = "text";
  noteInput.placeholder =
    config.titlePrefix === "AIRCRAFT"
      ? "AIRCRAFT NOTE..."
      : "PERSONAL NOTE...";
  setNonLoginAutofillOff(noteInput);
  noteInput.setAttribute("autocapitalize", "sentences");
  noteInput.setAttribute("enterkeyhint", "done");

  const addBtn = createDomBtn("btn-primary btn-icon-sq notepad-add-btn");
  setButtonIcon(addBtn, "plus", "ADD NOTE");
  inputRow.append(noteInput, addBtn);

  const micBtn = createDomBtn("btn-notepad-mic");
  setButtonIcon(micBtn, "mic", "HOLD: VOICE → NOTE");
  composerRow.append(inputRow, micBtn);

  const checklistEl = createDomEl("ul", "checklist");
  const thumbStripEl = createDomEl("div", "photo-thumb-strip");
  const utilityRow = createDomEl("div", "notepad-utility-row hidden");

  const clearBtn = createDomBtn(
    "btn-secondary btn-xs notepad-clear-btn hidden"
  );
  const clearHoldFill = createDomEl("span", "notepad-clear-hold-fill");
  clearHoldFill.setAttribute("aria-hidden", "true");
  clearBtn.append(
    clearHoldFill,
    createDomEl("span", "notepad-clear-label", "CLEAR")
  );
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

  const unbindMicVoice = bindHoldToDictate({
    button: micBtn,
    idleLabel: "HOLD: VOICE → NOTE",
    iconOnly: true,
    context: "notepad",
    reviewConfig: {
      mode: "notepad",
      onConfirmNote: (editedText: string): void => {
        void config.onAddNote(editedText);
      }
    }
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

    const promptMsg = config.isSharedCrewNotes?.()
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
    const stationRaw = config.stationForClock();
    const isEmpty = notes.length === 0 && photos.length === 0;

    utilityRow.classList.toggle("hidden", isEmpty);
    clearBtn.classList.toggle("hidden", isEmpty);
    clearBtn.disabled = isEmpty;
    syncCollapsedUi();
    checklistEl.innerHTML = "";

    for (const item of notes) {
      const li = createDomEl("li", item.done ? "note-row done" : "note-row");
      const body = createDomEl("div", "note-body");
      body.appendChild(createDomEl("div", "note-text", item.text));

      const stamp = formatNotepadLocalAttribution(item, {
        allowCrewName,
        stationRaw
      });
      if (stamp) {
        const metaSpan = createDomEl(
          "div",
          "item-passive-stamp note-meta slashed-nums",
          stamp
        );
        metaSpan.title = stamp;
        body.appendChild(metaSpan);
      }

      li.append(
        createDomEl("span", "note-check", item.done ? "✓" : ""),
        body
      );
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
