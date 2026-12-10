import { parseSmartLotoNormalizedSpeech } from "@features/voice-dictation/loto-speech-parser";
import { LIMITS } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { registerDismissibleOverlay } from "@shared/ui/toast-modal";

export interface DictationLotoDraft {
  readonly type: string;
  readonly panel: string;
  readonly gridLoc: string;
  readonly description: string;
}

export type DictationHudReviewConfig =
  | {
      readonly mode: "notepad";
      readonly onConfirmNote: (editedText: string) => void | Promise<void>;
    }
  | {
      readonly mode: "chat";
      readonly maxChars?: number;
      readonly isOnline?: () => boolean;
      readonly subscribeOnlineChange?: (listener: () => void) => () => void;
      readonly onSendChat: (editedText: string) => boolean;
    }
  | {
      readonly mode: "loto";
      readonly getFleet?: () => string;
      readonly onConfirmLoto: (
        draft: DictationLotoDraft
      ) => void | Promise<void>;
    };

export interface MountDictationHudStage2Params {
  readonly hudId: string;
  readonly hudEl: HTMLElement;
  readonly cardEl: HTMLElement;
  readonly normalizedText: string;
  readonly reviewConfig: DictationHudReviewConfig;
  readonly onCancel?: () => void;
  readonly onDisposed: () => void;
}

export function resolveConfirmLabelForMode(
  mode: DictationHudReviewConfig["mode"]
): string {
  switch (mode) {
    case "notepad":
      return "ADD NOTE";
    case "chat":
      return "SEND CHAT";
    case "loto":
      return "ADD LOTO";
  }
}

function resolveStage2HeadingForMode(
  mode: DictationHudReviewConfig["mode"]
): string {
  switch (mode) {
    case "notepad":
      return "REVIEW VOICE NOTE";
    case "chat":
      return "REVIEW VOICE CHAT";
    case "loto":
      return "REVIEW VOICE LOTO";
  }
}

export function mountDictationHudStage2(
  params: MountDictationHudStage2Params
): () => void {
  const { hudId, hudEl, cardEl, normalizedText, reviewConfig } = params;
  const headingText = resolveStage2HeadingForMode(reviewConfig.mode);
  const confirmLabel = resolveConfirmLabelForMode(reviewConfig.mode);

  hudEl.classList.remove("is-stage1", "is-reveal-pending", "is-cancel-armed", "is-finalizing");
  hudEl.classList.add("is-stage2");
  hudEl.removeAttribute("role");
  hudEl.removeAttribute("aria-live");

  cardEl.innerHTML = "";
  cardEl.setAttribute("role", "dialog");
  cardEl.setAttribute("aria-modal", "true");
  cardEl.setAttribute("aria-label", headingText);

  const headEl = document.createElement("div");
  headEl.className = "dictation-hud-head";

  const statusSpan = document.createElement("span");
  statusSpan.className = "dictation-hud-status";
  statusSpan.textContent = headingText;
  headEl.appendChild(statusSpan);

  const bodyEl = document.createElement("div");
  bodyEl.className = "dictation-hud-body";

  const actionsEl = document.createElement("div");
  actionsEl.className = "dictation-hud-actions";
  actionsEl.dataset.singleRow = "true";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.id = "btn-dictation-hud-cancel";
  cancelBtn.className = "btn-secondary dictation-hud-btn";
  cancelBtn.textContent = "CANCEL";

  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.id = "btn-dictation-hud-confirm";
  confirmBtn.className = "btn-primary dictation-hud-btn";
  confirmBtn.textContent = confirmLabel;

  actionsEl.append(cancelBtn, confirmBtn);

  let disposed = false;
  let submitting = false;
  let unsubOnline: (() => void) | null = null;
  let removeWindowOnlineListeners: (() => void) | null = null;

  const dispose = (notifyCancel: boolean): void => {
    if (disposed) return;
    disposed = true;
    unregisterOverlay();
    unsubNav();
    unsubOnline?.();
    unsubOnline = null;
    removeWindowOnlineListeners?.();
    removeWindowOnlineListeners = null;
    hudEl.remove();
    params.onDisposed();
    if (notifyCancel) {
      params.onCancel?.();
    }
  };

  cardEl.tabIndex = -1;
  const unregisterOverlay = registerDismissibleOverlay(
    hudId,
    () => {
      dispose(true);
    },
    { boxEl: cardEl }
  );

  const unsubNav = onAppEvent("navigate", () => {
    dispose(true);
  });

  cancelBtn.addEventListener("click", () => {
    dispose(true);
  });

  if (reviewConfig.mode === "notepad") {
    const fieldWrap = document.createElement("div");
    fieldWrap.className = "field-group";

    const lbl = document.createElement("label");
    lbl.htmlFor = "dictation-hud-textarea";
    lbl.textContent = "NOTE TEXT";

    const textarea = document.createElement("textarea");
    textarea.id = "dictation-hud-textarea";
    textarea.className = "dictation-hud-textarea";
    textarea.rows = 3;
    textarea.value = normalizedText;
    textarea.placeholder = "VOICE NOTE...";

    const syncBtnState = (): void => {
      confirmBtn.disabled = submitting || textarea.value.trim().length === 0;
    };

    textarea.addEventListener("input", syncBtnState);
    fieldWrap.append(lbl, textarea);
    bodyEl.appendChild(fieldWrap);
    syncBtnState();

    confirmBtn.addEventListener("click", () => {
      if (submitting) return;
      const cleaned = textarea.value.trim().toUpperCase();
      if (!cleaned) {
        syncBtnState();
        return;
      }
      submitting = true;
      dispose(false);
      void reviewConfig.onConfirmNote(cleaned);
    });
  } else if (reviewConfig.mode === "chat") {
    const offlineBanner = document.createElement("div");
    offlineBanner.id = "dictation-hud-offline-banner";
    offlineBanner.className = "dictation-hud-offline-banner hidden";
    offlineBanner.setAttribute("role", "status");

    const offlinePrimary = document.createElement("span");
    offlinePrimary.className = "dictation-hud-offline-primary";
    offlinePrimary.textContent = "ROOM OFFLINE";

    const offlineSub = document.createElement("span");
    offlineSub.className = "dictation-hud-offline-sub";
    offlineSub.textContent = "RECONNECT TO SEND CHAT";

    offlineBanner.append(offlinePrimary, offlineSub);

    const fieldWrap = document.createElement("div");
    fieldWrap.className = "field-group";

    const lbl = document.createElement("label");
    lbl.htmlFor = "dictation-hud-textarea";
    lbl.textContent = "CHAT MESSAGE";

    const textarea = document.createElement("textarea");
    textarea.id = "dictation-hud-textarea";
    textarea.className = "dictation-hud-textarea";
    textarea.rows = 3;
    textarea.maxLength = reviewConfig.maxChars ?? LIMITS.CHAT_MAX_CHARS;
    textarea.value = normalizedText.slice(
      0,
      reviewConfig.maxChars ?? LIMITS.CHAT_MAX_CHARS
    );
    textarea.placeholder = "CHAT MESSAGE...";

    const checkConnected = (): boolean =>
      reviewConfig.isOnline ? reviewConfig.isOnline() : true;

    const syncChatState = (): void => {
      const online = checkConnected();
      offlineBanner.classList.toggle("hidden", online);
      confirmBtn.disabled =
        submitting || !online || textarea.value.trim().length === 0;
    };

    textarea.addEventListener("input", syncChatState);
    if (reviewConfig.subscribeOnlineChange) {
      unsubOnline = reviewConfig.subscribeOnlineChange(syncChatState);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("online", syncChatState);
      window.addEventListener("offline", syncChatState);
      removeWindowOnlineListeners = (): void => {
        window.removeEventListener("online", syncChatState);
        window.removeEventListener("offline", syncChatState);
      };
    }

    fieldWrap.append(lbl, textarea);
    bodyEl.append(offlineBanner, fieldWrap);
    syncChatState();

    confirmBtn.addEventListener("click", () => {
      if (submitting) return;
      const cleaned = textarea.value.trim().toUpperCase();
      if (!cleaned || !checkConnected()) {
        syncChatState();
        return;
      }
      const sent = reviewConfig.onSendChat(cleaned);
      if (!sent) {
        syncChatState();
        return;
      }
      submitting = true;
      dispose(false);
    });
  } else {
    const fleet = reviewConfig.getFleet?.() ?? "";
    const parsed = parseSmartLotoNormalizedSpeech(normalizedText, { fleet });

    const coordsRow = document.createElement("div");
    coordsRow.className = "dictation-hud-loto-coords";

    const panelGroup = document.createElement("div");
    panelGroup.className = "field-group";
    const panelLbl = document.createElement("label");
    panelLbl.htmlFor = "dictation-hud-loto-panel";
    panelLbl.textContent = "PANEL";
    const panelInput = document.createElement("input");
    panelInput.type = "text";
    panelInput.id = "dictation-hud-loto-panel";
    panelInput.className = "dictation-hud-input";
    panelInput.maxLength = 32;
    panelInput.autocomplete = "off";
    panelInput.placeholder = "E.G., P18-2 OR 49VU";
    panelInput.value = parsed.panel ?? parsed.location;
    panelGroup.append(panelLbl, panelInput);

    const gridGroup = document.createElement("div");
    gridGroup.className = "field-group";
    const gridLbl = document.createElement("label");
    gridLbl.htmlFor = "dictation-hud-loto-grid";
    gridLbl.textContent = "GRID";
    const gridInput = document.createElement("input");
    gridInput.type = "text";
    gridInput.id = "dictation-hud-loto-grid";
    gridInput.className = "dictation-hud-input";
    gridInput.maxLength = 20;
    gridInput.autocomplete = "off";
    gridInput.placeholder = "E.G., B5 OR D07";
    gridInput.value = parsed.gridLoc ?? "";
    gridGroup.append(gridLbl, gridInput);

    coordsRow.append(panelGroup, gridGroup);

    const descGroup = document.createElement("div");
    descGroup.className = "field-group";
    const descLbl = document.createElement("label");
    descLbl.htmlFor = "dictation-hud-loto-desc";
    descLbl.textContent = "DESCRIPTION";
    const descInput = document.createElement("input");
    descInput.type = "text";
    descInput.id = "dictation-hud-loto-desc";
    descInput.className = "dictation-hud-input";
    descInput.maxLength = 80;
    descInput.autocomplete = "off";
    descInput.placeholder = "BREAKER / VALVE / LOCKOUT ITEM...";
    descInput.value = parsed.description;
    descGroup.append(descLbl, descInput);

    const syncLotoState = (): void => {
      const hasAny =
        panelInput.value.trim().length > 0 ||
        gridInput.value.trim().length > 0 ||
        descInput.value.trim().length > 0;
      confirmBtn.disabled = submitting || !hasAny;
    };

    panelInput.addEventListener("input", syncLotoState);
    gridInput.addEventListener("input", syncLotoState);
    descInput.addEventListener("input", syncLotoState);

    bodyEl.append(coordsRow, descGroup);
    syncLotoState();

    confirmBtn.addEventListener("click", () => {
      if (submitting) return;
      const panel = panelInput.value.replace(/\s+/g, " ").trim().toUpperCase();
      const gridLoc = gridInput.value.replace(/\s+/g, " ").trim().toUpperCase();
      const description = descInput.value
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase();
      if (!panel && !gridLoc && !description) {
        syncLotoState();
        return;
      }
      submitting = true;
      dispose(false);
      void reviewConfig.onConfirmLoto({
        type: parsed.type,
        panel,
        gridLoc,
        description
      });
    });
  }

  // Strictly NO auto-focus on Stage 2 open so soft keyboards stay hidden until tapped
  cardEl.append(headEl, bodyEl, actionsEl);

  return (): void => {
    dispose(false);
  };
}
