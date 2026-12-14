import type {
  DictationHudReviewConfig,
  DictationLotoDraft,
  MountDictationHudStage2Params
} from "@features/voice-dictation/dictation-hud";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { registerDismissibleOverlay, showToast } from "@shared/ui/toast-modal";

export type { DictationHudReviewConfig, DictationLotoDraft };

export const DICTATION_HUD_ROOT_ID = "downlock-dictation-hud";
export const SPEECH_STAGE1_REVEAL_DELAY_MS = 180;

const CANCEL_PROMPT_TEXT = "RELEASE TO CANCEL";
const LISTENING_HEADER_TEXT = "LISTENING...";
const FINALIZING_HEADER_TEXT = "FINALIZING...";
const SPEAK_NOW_PLACEHOLDER = "SPEAK NOW...";
const SLIDE_CANCEL_CUE = "SLIDE AWAY TO CANCEL";
const SLIDE_RESUME_CUE = "SLIDE BACK TO RESUME";

interface DictationHudStage2Chunk {
  readonly mountDictationHudStage2: (
    params: MountDictationHudStage2Params
  ) => () => void;
}

export interface Stage1HudSessionHandle {
  readonly sessionId: number;
  updateLiveState(previewText: string, isCancelArmed: boolean): void;
  enterFinalizing(previewText: string, onUserCancel: () => void): void;
  transitionToStage2(
    normalizedText: string,
    onCancelTranscript?: () => void
  ): void;
  teardownIfOwned(): void;
}

let activeHudCleanup: (() => void) | null = null;
let activeHudSessionSeq = 0;
let activeHudOwnerSession = 0;

export function closeActiveDictationHud(): void {
  activeHudSessionSeq += 1;
  activeHudOwnerSession = 0;
  const cleanup = activeHudCleanup;
  activeHudCleanup = null;
  cleanup?.();
  if (typeof document !== "undefined") {
    document.getElementById(DICTATION_HUD_ROOT_ID)?.remove();
  }
}

function getConfirmLabelPreview(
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

export function openStage1FloatingHud(
  reviewConfig?: DictationHudReviewConfig
): Stage1HudSessionHandle {
  closeActiveDictationHud();

  activeHudSessionSeq += 1;
  const sessionId = activeHudSessionSeq;
  activeHudOwnerSession = sessionId;

  if (typeof document === "undefined" || !document.body) {
    return {
      sessionId,
      updateLiveState: () => {},
      enterFinalizing: () => {},
      transitionToStage2: () => {},
      teardownIfOwned: () => {}
    };
  }

  const hudEl = document.createElement("div");
  hudEl.id = DICTATION_HUD_ROOT_ID;
  hudEl.className = "dictation-hud is-stage1 is-reveal-pending";
  hudEl.setAttribute("role", "status");
  hudEl.setAttribute("aria-live", "polite");
  hudEl.addEventListener("click", (ev: MouseEvent) => {
    if (ev.target === hudEl) {
      ev.stopPropagation();
    }
  });

  const cardEl = document.createElement("div");
  cardEl.id = "dictation-hud-card";
  cardEl.className = "dictation-hud-card";

  const headEl = document.createElement("div");
  headEl.className = "dictation-hud-head";

  const dotEl = document.createElement("span");
  dotEl.className = "dictation-hud-dot";
  dotEl.setAttribute("aria-hidden", "true");

  const statusEl = document.createElement("span");
  statusEl.className = "dictation-hud-status";
  statusEl.textContent = LISTENING_HEADER_TEXT;
  headEl.append(dotEl, statusEl);

  const liveTextEl = document.createElement("div");
  liveTextEl.className = "dictation-hud-live-text is-placeholder";
  liveTextEl.textContent = SPEAK_NOW_PLACEHOLDER;

  const cueEl = document.createElement("div");
  cueEl.className = "dictation-hud-cue";
  cueEl.textContent = SLIDE_CANCEL_CUE;

  cardEl.append(headEl, liveTextEl, cueEl);
  hudEl.appendChild(cardEl);
  document.body.appendChild(hudEl);

  let revealTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    revealTimer = null;
    if (activeHudSessionSeq === sessionId && hudEl.classList.contains("is-stage1")) {
      hudEl.classList.remove("is-reveal-pending");
    }
  }, SPEECH_STAGE1_REVEAL_DELAY_MS);

  let unregisterFinalizingOverlay: (() => void) | null = null;
  let unsubFinalizingNav: (() => void) | null = null;
  let navigatedDuringHandoff = false;

  const clearFinalizingGuards = (): void => {
    unregisterFinalizingOverlay?.();
    unregisterFinalizingOverlay = null;
    unsubFinalizingNav?.();
    unsubFinalizingNav = null;
  };

  const clearRevealTimer = (): void => {
    if (revealTimer !== null) {
      clearTimeout(revealTimer);
      revealTimer = null;
    }
  };

  activeHudCleanup = (): void => {
    clearRevealTimer();
    clearFinalizingGuards();
    hudEl.remove();
  };

  const hudModulePromise: Promise<DictationHudStage2Chunk | null> | null =
    reviewConfig
      ? loadLazyChunk("DICTATION_HUD_STAGE2", () =>
          import("@features/voice-dictation/dictation-hud")
        ).catch(() => null)
      : null;

  const teardownIfOwned = (): void => {
    if (activeHudOwnerSession === sessionId) {
      closeActiveDictationHud();
    }
  };

  return {
    sessionId,
    updateLiveState(previewText: string, isCancelArmed: boolean): void {
      if (activeHudSessionSeq !== sessionId) return;
      // Never flip FINALIZING... back to LISTENING... if late recognizer results arrive post-release
      if (hudEl.classList.contains("is-finalizing")) {
        if (previewText) {
          liveTextEl.textContent = previewText;
          liveTextEl.classList.remove("is-placeholder");
        }
        return;
      }
      hudEl.classList.toggle("is-cancel-armed", isCancelArmed);
      statusEl.textContent = isCancelArmed
        ? CANCEL_PROMPT_TEXT
        : LISTENING_HEADER_TEXT;
      liveTextEl.textContent = previewText || SPEAK_NOW_PLACEHOLDER;
      liveTextEl.classList.toggle("is-placeholder", !previewText);
      cueEl.textContent = isCancelArmed ? SLIDE_RESUME_CUE : SLIDE_CANCEL_CUE;
    },
    enterFinalizing(previewText: string, onUserCancel: () => void): void {
      if (!reviewConfig || activeHudSessionSeq !== sessionId) return;
      clearRevealTimer();
      hudEl.classList.remove("is-stage1", "is-reveal-pending", "is-cancel-armed");
      hudEl.classList.add("is-stage2", "is-finalizing");
      statusEl.textContent = FINALIZING_HEADER_TEXT;
      liveTextEl.textContent = previewText || "FINALIZING VOICE CAPTURE...";
      liveTextEl.classList.toggle("is-placeholder", !previewText);
      cueEl.classList.add("hidden");

      const actionsEl = document.createElement("div");
      actionsEl.className = "dictation-hud-actions";
      actionsEl.dataset.singleRow = "true";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "btn-dictation-hud-cancel";
      cancelBtn.className = "btn-secondary dictation-hud-btn";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", onUserCancel);

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.id = "btn-dictation-hud-confirm";
      confirmBtn.className = "btn-primary dictation-hud-btn";
      confirmBtn.textContent = getConfirmLabelPreview(reviewConfig.mode);
      confirmBtn.disabled = true;

      actionsEl.append(cancelBtn, confirmBtn);
      cardEl.appendChild(actionsEl);

      clearFinalizingGuards();
      unregisterFinalizingOverlay = registerDismissibleOverlay(
        DICTATION_HUD_ROOT_ID,
        onUserCancel,
        { boxEl: cardEl }
      );
      unsubFinalizingNav = onAppEvent("navigate", () => {
        navigatedDuringHandoff = true;
        onUserCancel();
      });
    },
    transitionToStage2(
      normalizedText: string,
      onCancelTranscript?: () => void
    ): void {
      if (!reviewConfig) {
        teardownIfOwned();
        return;
      }

      if (!normalizedText) {
        clearFinalizingGuards();
        teardownIfOwned();
        showToast("NO SPEECH DETECTED", "info");
        return;
      }

      if (activeHudSessionSeq !== sessionId || navigatedDuringHandoff) {
        clearFinalizingGuards();
        teardownIfOwned();
        return;
      }

      // Keep modalStack & navigate ownership active continuously across async chunkPromise!
      const abortPendingStage2 = (): void => {
        navigatedDuringHandoff = true;
        clearFinalizingGuards();
        teardownIfOwned();
        onCancelTranscript?.();
      };
      clearFinalizingGuards();
      unregisterFinalizingOverlay = registerDismissibleOverlay(
        DICTATION_HUD_ROOT_ID,
        abortPendingStage2,
        { boxEl: cardEl }
      );
      unsubFinalizingNav = onAppEvent("navigate", abortPendingStage2);

      const chunkPromise =
        hudModulePromise ??
        loadLazyChunk("DICTATION_HUD_STAGE2", () =>
          import("@features/voice-dictation/dictation-hud")
        ).catch(() => null);

      void chunkPromise.then((mod) => {
        if (
          navigatedDuringHandoff ||
          activeHudSessionSeq !== sessionId ||
          !hudEl.isConnected
        ) {
          clearFinalizingGuards();
          return;
        }
        if (!mod) {
          clearFinalizingGuards();
          recordDiagnosticError("LAZY", "DICTATION_HUD_CHUNK_ERR");
          teardownIfOwned();
          showToast("DICTATION REVIEW UNAVAILABLE", "error");
          return;
        }
        // Unregister finalizing guards synchronously immediately before Stage 2 registers its own
        clearFinalizingGuards();
        const disposeStage2 = mod.mountDictationHudStage2({
          hudId: DICTATION_HUD_ROOT_ID,
          hudEl,
          cardEl,
          normalizedText,
          reviewConfig,
          ...(onCancelTranscript ? { onCancel: onCancelTranscript } : {}),
          onDisposed: () => {
            if (activeHudOwnerSession === sessionId) {
              activeHudCleanup = null;
              activeHudOwnerSession = 0;
            }
          }
        });
        activeHudCleanup = disposeStage2;
      });
    },
    teardownIfOwned
  };
}
