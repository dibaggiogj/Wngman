import type {
  ChecklistNoteItem,
  LocalPhotoMeta
} from "@entities/home-workspace/store";
import {
  openFullscreenCameraModal,
  type CapturedPhotoResult
} from "@features/camera-media/camera-modal";
import {
  clearPhotoThumbnailUrls,
  renderPhotoThumbnailStrip,
  type PhotoStampContext,
  type UpdatedPhotoPayload
} from "@features/camera-media/photo-viewer";
import {
  bindHoldToDictate,
  createVoiceInterimStrip
} from "@features/voice-dictation/hold-to-dictate";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

export interface NotepadWidgetConfig {
  readonly titlePrefix: string;
  readonly stationForClock: () => string;
  readonly getNotes: () => readonly ChecklistNoteItem[];
  readonly getPhotos: () => readonly LocalPhotoMeta[];
  readonly isSharedCrewNotes?: () => boolean;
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
  const cardEl = document.createElement("div");
  cardEl.className = "card notepad-card";

  // Row 1: Far-left CAMERA icon button + conditional far-right CLEAR button (headerless)
  const headerBar = document.createElement("div");
  headerBar.className = "notepad-header-bar";
  headerBar.dataset.singleRow = "true";

  const camBtn = document.createElement("button");
  camBtn.type = "button";
  camBtn.className = "btn-notepad-cam";
  camBtn.title = "OPEN REAR CAMERA";
  camBtn.setAttribute("aria-label", "OPEN CAMERA");
  camBtn.appendChild(createCameraSvg());

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn-danger-sm notepad-clear-btn hidden";
  clearBtn.textContent = "CLEAR";

  headerBar.append(camBtn, clearBtn);

  // Full-width live interim amber transcript strip directly above Row 2
  const interimStripEl = createVoiceInterimStrip();

  // Row 2: [TEXT INPUT] [MIC (<=480px) | HOLD: VOICE → NOTE (>480px)] [+]
  // Preserves `.notepad-input-row` wrapper around input + addBtn via `display: contents`
  // so existing strict selectors `#page-home .notepad-input-row button` match `+` uniquely.
  const composerRow = document.createElement("div");
  composerRow.className = "notepad-composer-row";
  composerRow.dataset.singleRow = "true";

  const inputRow = document.createElement("div");
  inputRow.className = "notepad-input-row";

  const noteInput = document.createElement("input");
  noteInput.type = "text";
  noteInput.placeholder = "TYPE A NOTE OR HOLD VOICE TO ADD...";
  noteInput.autocomplete = "off";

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

  const voiceBtn = document.createElement("button");
  voiceBtn.type = "button";
  voiceBtn.className = "voice-hold-btn notepad-voice-inline-btn";
  voiceBtn.textContent = "HOLD: VOICE → NOTE";

  composerRow.append(inputRow, micBtn, voiceBtn);

  const checklistEl = document.createElement("ul");
  checklistEl.className = "checklist";

  const thumbStripEl = document.createElement("div");
  thumbStripEl.className = "photo-thumb-strip";

  cardEl.append(
    headerBar,
    interimStripEl,
    composerRow,
    checklistEl,
    thumbStripEl
  );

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

  const handleFinalTranscript = (finalText: string): void => {
    void config.onAddNote(finalText);
  };

  const unbindVoice = bindHoldToDictate({
    button: voiceBtn,
    idleLabel: "HOLD: VOICE → NOTE",
    recordingLabel: "LISTENING...",
    context: "notepad",
    interimStripEl,
    onFinalTranscript: handleFinalTranscript
  });

  const unbindMicVoice = bindHoldToDictate({
    button: micBtn,
    idleLabel: "HOLD: VOICE → NOTE",
    iconOnly: true,
    context: "notepad",
    interimStripEl,
    onFinalTranscript: handleFinalTranscript
  });

  camBtn.addEventListener("click", () => {
    openFullscreenCameraModal({
      onCapture: async (captured) => {
        await config.onCapturePhoto(captured);
        showToast("PHOTO SAVED ON THIS DEVICE", "success");
      }
    });
  });

  clearBtn.addEventListener("click", () => {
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
  });

  const refresh = (): void => {
    const notes = config.getNotes();
    const photos = config.getPhotos();
    const tz = getStationTimezone(config.stationForClock());
    const isEmpty = notes.length === 0 && photos.length === 0;

    clearBtn.classList.toggle("hidden", isEmpty);
    clearBtn.disabled = isEmpty;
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

      const metaSpan = document.createElement("div");
      metaSpan.className = "note-meta";
      if (item.done) {
        const doneTime = formatTime24(item.doneAt || item.updatedAt, tz);
        metaSpan.textContent = `COMPLETED BY ${item.doneBy || item.by} • ${doneTime}`;
      } else {
        const createdTime = formatTime24(item.createdAt, tz);
        metaSpan.textContent = `${item.by} • ${createdTime}`;
      }

      body.append(textSpan, metaSpan);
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
      onDeletePhoto: config.onDeletePhoto
    });
  };

  const destroy = (): void => {
    unbindVoice();
    unbindMicVoice();
    clearPhotoThumbnailUrls(thumbStripEl);
  };

  return { cardEl, refresh, destroy };
}
