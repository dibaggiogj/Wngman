import { parseSmartLotoNormalizedSpeech } from "@features/voice-dictation/loto-speech-parser";
import { LIMITS } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import {
  createDomBtn,
  createDomEl,
  createDomFieldGroup
} from "@shared/ui/dom";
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

function resolveConfirmLabelForMode(
  mode: DictationHudReviewConfig["mode"]
): string {
  return mode === "notepad"
    ? "ADD NOTE"
    : mode === "chat"
      ? "SEND CHAT"
      : "ADD LOTO";
}

function resolveStage2HeadingForMode(
  mode: DictationHudReviewConfig["mode"]
): string {
  return mode === "notepad"
    ? "REVIEW VOICE NOTE"
    : mode === "chat"
      ? "REVIEW VOICE CHAT"
      : "REVIEW VOICE LOTO";
}

export function mountDictationHudStage2(
  params: MountDictationHudStage2Params
): () => void {
  const { hudId, hudEl, cardEl, normalizedText, reviewConfig } = params;
  const headingText = resolveStage2HeadingForMode(reviewConfig.mode);
  const confirmLabel = resolveConfirmLabelForMode(reviewConfig.mode);

  hudEl.classList.remove(
    "is-stage1",
    "is-reveal-pending",
    "is-cancel-armed",
    "is-finalizing"
  );
  hudEl.classList.add("is-stage2");
  hudEl.removeAttribute("role");
  hudEl.removeAttribute("aria-live");

  cardEl.innerHTML = "";
  cardEl.setAttribute("role", "dialog");
  cardEl.setAttribute("aria-modal", "true");
  cardEl.setAttribute("aria-label", headingText);

  const headEl = createDomEl("div", "dictation-hud-head");
  headEl.appendChild(createDomEl("span", "dictation-hud-status", headingText));

  const bodyEl = createDomEl("div", "dictation-hud-body");
  const actionsEl = createDomEl("div", "dictation-hud-actions");
  actionsEl.dataset.singleRow = "true";

  const cancelBtn = createDomBtn(
    "btn-secondary dictation-hud-btn",
    "CANCEL",
    undefined,
    "btn-dictation-hud-cancel"
  );
  const confirmBtn = createDomBtn(
    "btn-primary dictation-hud-btn",
    confirmLabel,
    undefined,
    "btn-dictation-hud-confirm"
  );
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
    if (notifyCancel) params.onCancel?.();
  };

  cardEl.tabIndex = -1;
  const unregisterOverlay = registerDismissibleOverlay(
    hudId,
    () => dispose(true),
    { boxEl: cardEl }
  );

  const unsubNav = onAppEvent("navigate", () => dispose(true));
  cancelBtn.addEventListener("click", () => dispose(true));

  if (reviewConfig.mode === "notepad") {
    const textarea = createDomEl("textarea", "dictation-hud-textarea");
    textarea.rows = 3;
    textarea.value = normalizedText;
    textarea.placeholder = "VOICE NOTE...";

    const syncBtnState = (): void => {
      confirmBtn.disabled = submitting || textarea.value.trim().length === 0;
    };

    textarea.addEventListener("input", syncBtnState);
    bodyEl.appendChild(
      createDomFieldGroup("NOTE TEXT", textarea, "dictation-hud-textarea")
    );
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
    const offlineBanner = createDomEl(
      "div",
      "dictation-hud-offline-banner hidden",
      undefined,
      "dictation-hud-offline-banner"
    );
    offlineBanner.setAttribute("role", "status");
    offlineBanner.append(
      createDomEl("span", "dictation-hud-offline-primary", "ROOM OFFLINE"),
      createDomEl("span", "dictation-hud-offline-sub", "RECONNECT TO SEND CHAT")
    );

    const maxLen = reviewConfig.maxChars ?? LIMITS.CHAT_MAX_CHARS;
    const textarea = createDomEl("textarea", "dictation-hud-textarea");
    textarea.rows = 3;
    textarea.maxLength = maxLen;
    textarea.value = normalizedText.slice(0, maxLen);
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

    bodyEl.append(
      offlineBanner,
      createDomFieldGroup("CHAT MESSAGE", textarea, "dictation-hud-textarea")
    );
    syncChatState();

    confirmBtn.addEventListener("click", () => {
      if (submitting) return;
      const cleaned = textarea.value.trim().toUpperCase();
      if (!cleaned || !checkConnected()) {
        syncChatState();
        return;
      }
      if (!reviewConfig.onSendChat(cleaned)) {
        syncChatState();
        return;
      }
      submitting = true;
      dispose(false);
    });
  } else {
    const fleet = reviewConfig.getFleet?.() ?? "";
    const parsed = parseSmartLotoNormalizedSpeech(normalizedText, { fleet });

    const makeLotoInput = (
      maxLength: number,
      placeholder: string,
      val: string
    ): HTMLInputElement => {
      const inp = createDomEl("input", "dictation-hud-input");
      inp.type = "text";
      inp.maxLength = maxLength;
      inp.autocomplete = "off";
      inp.placeholder = placeholder;
      inp.value = val;
      return inp;
    };

    const panelInput = makeLotoInput(
      32,
      "E.G., P18-2 OR 49VU",
      parsed.panel ?? parsed.location
    );
    const gridInput = makeLotoInput(20, "E.G., B5 OR D07", parsed.gridLoc ?? "");
    const descInput = makeLotoInput(
      80,
      "BREAKER / VALVE / LOCKOUT ITEM...",
      parsed.description
    );

    const coordsRow = createDomEl("div", "dictation-hud-loto-coords");
    coordsRow.append(
      createDomFieldGroup("PANEL", panelInput, "dictation-hud-loto-panel"),
      createDomFieldGroup("GRID", gridInput, "dictation-hud-loto-grid")
    );

    const syncLotoState = (): void => {
      const hasAny =
        panelInput.value.trim().length > 0 ||
        gridInput.value.trim().length > 0 ||
        descInput.value.trim().length > 0;
      confirmBtn.disabled = submitting || !hasAny;
    };

    for (const inp of [panelInput, gridInput, descInput]) {
      inp.addEventListener("input", syncLotoState);
    }

    bodyEl.append(
      coordsRow,
      createDomFieldGroup("DESCRIPTION", descInput, "dictation-hud-loto-desc")
    );
    syncLotoState();

    confirmBtn.addEventListener("click", () => {
      if (submitting) return;
      const cleanVal = (inp: HTMLInputElement): string =>
        inp.value.replace(/\s+/g, " ").trim().toUpperCase();
      const panel = cleanVal(panelInput);
      const gridLoc = cleanVal(gridInput);
      const description = cleanVal(descInput);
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
