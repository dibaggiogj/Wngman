import {
  assembleTechnicalDiagnostics,
  copyDiagnosticsToClipboard,
  formatDiagnosticsReportText
} from "@features/feedback/diagnostics-report";
import {
  enqueuePendingBugReport,
  FEEDBACK_AREAS,
  flushPendingBugReports,
  isQueueableFeedbackFailure,
  loadPendingBugReports,
  onPendingBugReportsChange,
  submitFeedbackReportLive,
  type FeedbackAreaId,
  type FeedbackReportType
} from "@features/feedback/pending-reports";
import { APP_BUILD_ID, resolveAppEnv } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { createUiIcon } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

function openDiagnosticsReportFallbackModal(report: string): void {
  openCustomModal({
    id: "modal_diagnostics_report_fallback",
    title: "DIAGNOSTICS REPORT",
    size: "md",
    render: (bodyEl, handle) => {
      const pre = document.createElement("pre");
      pre.className = "doc-card-pre";
      pre.textContent = report;
      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-secondary btn-full";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);
      bodyEl.append(pre, actions);
    }
  });
}

export function mountFeedbackPage(container: HTMLElement): void {
  container.replaceChildren();

  let reportType: FeedbackReportType = "bug";
  let selectedArea: FeedbackAreaId | null = null;
  let flagOffline = false;
  let flagAlways = false;
  let attachDiagnostics = true;
  let previewExpanded = false;
  let submitting = false;
  let flushingPending = false;

  // Top Bar: Far-Left Crisp White `[ ← PROFILE ] | FEEDBACK & SUPPORT`
  const header = document.createElement("div");
  header.className = "lib-subview-bar fb-top-bar";
  header.dataset.singleRow = "true";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.id = "btn-feedback-back-profile";
  backBtn.className = "btn-secondary lib-subview-back-btn";
  const backLabel = document.createElement("span");
  backLabel.textContent = "PROFILE";
  backBtn.append(createUiIcon("arrowLeft"), backLabel);
  backBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "profile" })
  );

  const titleWrap = document.createElement("div");
  titleWrap.className = "fb-title-cluster";
  const titleEl = document.createElement("h1");
  titleEl.className = "lib-subview-title fb-page-title";
  titleEl.textContent = "FEEDBACK & SUPPORT";
  const buildMetaEl = document.createElement("span");
  buildMetaEl.id = "fb-build-identity";
  buildMetaEl.className = "fb-build-meta slashed-nums";
  buildMetaEl.textContent = `V${APP_BUILD_ID} • ${resolveAppEnv().toUpperCase()}`;
  titleWrap.append(titleEl, buildMetaEl);
  header.append(backBtn, titleWrap);

  // Offline Pending Queue Banner (`SAVED OFFLINE • <N> PENDING` + `SEND PENDING`)
  const pendingBanner = document.createElement("div");
  pendingBanner.id = "fb-pending-banner";
  pendingBanner.className = "fb-pending-banner hidden";

  const pendingLabel = document.createElement("span");
  pendingLabel.id = "fb-pending-label";
  pendingLabel.className = "fb-pending-label slashed-nums";

  const sendPendingBtn = document.createElement("button");
  sendPendingBtn.type = "button";
  sendPendingBtn.id = "btn-feedback-send-pending";
  sendPendingBtn.className = "btn-secondary fb-send-pending-btn";
  sendPendingBtn.textContent = "SEND PENDING";
  pendingBanner.append(pendingLabel, sendPendingBtn);

  // Unboxed G-5 Standardized Form Stack
  const formCard = document.createElement("div");
  formCard.className = "fb-form-stack";

  // 1. Type Chips (Flat G-1 Pills: BUG | SUGGESTION)
  const typeGroup = document.createElement("div");
  typeGroup.className = "field-group";
  const typeLbl = document.createElement("label");
  typeLbl.textContent = "REPORT TYPE";
  const typeRow = document.createElement("div");
  typeRow.className = "fb-tabs-bar";
  typeRow.dataset.singleRow = "true";

  const bugTypeBtn = document.createElement("button");
  bugTypeBtn.type = "button";
  bugTypeBtn.id = "btn-fb-type-bug";
  bugTypeBtn.className = "fb-tab-btn active";
  bugTypeBtn.textContent = "BUG";

  const sugTypeBtn = document.createElement("button");
  sugTypeBtn.type = "button";
  sugTypeBtn.id = "btn-fb-type-suggestion";
  sugTypeBtn.className = "fb-tab-btn";
  sugTypeBtn.textContent = "SUGGESTION";

  typeRow.append(bugTypeBtn, sugTypeBtn);
  typeGroup.append(typeLbl, typeRow);

  // 2. Area Chips (Manual 1-Tap, No Default Required)
  const areaGroup = document.createElement("div");
  areaGroup.className = "field-group";
  const areaLbl = document.createElement("label");
  areaLbl.textContent = "AREA (OPTIONAL)";
  const areaGrid = document.createElement("div");
  areaGrid.className = "fb-chip-grid";

  const areaButtons = new Map<FeedbackAreaId, HTMLButtonElement>();
  for (const area of FEEDBACK_AREAS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "fb-chip-btn";
    chip.dataset.fbArea = area;
    chip.textContent = area;
    chip.setAttribute("aria-pressed", "false");
    chip.addEventListener("click", () => {
      selectedArea = selectedArea === area ? null : area;
      syncChipStates();
    });
    areaButtons.set(area, chip);
    areaGrid.appendChild(chip);
  }
  areaGroup.append(areaLbl, areaGrid);

  // 3. Optional Context Toggle Chips
  const flagsGroup = document.createElement("div");
  flagsGroup.className = "field-group";
  const flagsLbl = document.createElement("label");
  flagsLbl.textContent = "CONTEXT (OPTIONAL)";
  const flagsRow = document.createElement("div");
  flagsRow.className = "fb-chip-row";

  const offlineFlagBtn = document.createElement("button");
  offlineFlagBtn.type = "button";
  offlineFlagBtn.id = "btn-fb-flag-offline";
  offlineFlagBtn.className = "fb-chip-btn";
  offlineFlagBtn.textContent = "HAPPENED OFFLINE";
  offlineFlagBtn.setAttribute("aria-pressed", "false");

  const alwaysFlagBtn = document.createElement("button");
  alwaysFlagBtn.type = "button";
  alwaysFlagBtn.id = "btn-fb-flag-always";
  alwaysFlagBtn.className = "fb-chip-btn";
  alwaysFlagBtn.textContent = "HAPPENS EVERY TIME";
  alwaysFlagBtn.setAttribute("aria-pressed", "false");

  flagsRow.append(offlineFlagBtn, alwaysFlagBtn);
  flagsGroup.append(flagsLbl, flagsRow);

  // 4. Single Anonymous Prose Description Textarea (Standard #2 autocorrect preserved)
  const msgGroup = document.createElement("div");
  msgGroup.className = "field-group";
  const msgLbl = document.createElement("label");
  msgLbl.htmlFor = "inp-feedback-description";
  msgLbl.textContent = "DESCRIPTION";
  const msgTextarea = document.createElement("textarea");
  msgTextarea.id = "inp-feedback-description";
  msgTextarea.className = "prose-free-text";
  msgTextarea.rows = 5;
  msgTextarea.maxLength = 2_000;
  msgTextarea.placeholder = "What happened, and what did you tap right before?";
  msgGroup.append(msgLbl, msgTextarea);

  // 5. INCLUDE TECHNICAL DIAGNOSTICS Toggle + Collapsible PREVIEW DIAGNOSTICS + Anonymous Notice
  const diagSection = document.createElement("div");
  diagSection.className = "fb-diag-section";

  const diagTopRow = document.createElement("div");
  diagTopRow.className = "fb-diag-top-row";

  const diagLabel = document.createElement("label");
  diagLabel.className = "backup-cert-toggle-row fb-diag-checkbox";
  const diagCheckbox = document.createElement("input");
  diagCheckbox.type = "checkbox";
  diagCheckbox.id = "chk-feedback-attach-diagnostics";
  diagCheckbox.checked = attachDiagnostics;
  const diagText = document.createElement("span");
  diagText.textContent = "INCLUDE TECHNICAL DIAGNOSTICS";
  diagLabel.append(diagCheckbox, diagText);

  const previewToggleBtn = document.createElement("button");
  previewToggleBtn.type = "button";
  previewToggleBtn.id = "btn-feedback-preview-toggle";
  previewToggleBtn.className = "btn-secondary fb-preview-toggle-btn";
  previewToggleBtn.textContent = "PREVIEW DIAGNOSTICS";
  previewToggleBtn.setAttribute("aria-expanded", "false");

  diagTopRow.append(diagLabel, previewToggleBtn);

  const anonNotice = document.createElement("div");
  anonNotice.id = "fb-anonymous-notice";
  anonNotice.className = "fb-anon-notice";
  setNonDanglingText(
    anonNotice,
    "ANONYMOUS — NO NAME, TAIL #, OR NOTES SENT"
  );

  const previewPre = document.createElement("pre");
  previewPre.id = "fb-diagnostics-preview";
  previewPre.className = "fb-diag-preview-pre hidden";

  diagSection.append(diagTopRow, anonNotice, previewPre);

  // 6. Actions (Standard #6 Explicit Verbs: SEND REPORT + COPY DIAGNOSTICS)
  const actionsRow = document.createElement("div");
  actionsRow.className = "fb-actions-row";

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.id = "btn-feedback-send";
  sendBtn.className = "btn-primary fb-action-btn";
  sendBtn.textContent = "SEND REPORT";

  const copyDiagBtn = document.createElement("button");
  copyDiagBtn.type = "button";
  copyDiagBtn.id = "btn-feedback-copy-diagnostics";
  copyDiagBtn.className = "btn-secondary fb-action-btn";
  copyDiagBtn.textContent = "COPY DIAGNOSTICS";

  actionsRow.append(sendBtn, copyDiagBtn);

  formCard.append(
    typeGroup,
    areaGroup,
    flagsGroup,
    msgGroup,
    diagSection,
    actionsRow
  );
  container.append(header, pendingBanner, formCard);

  const syncPendingBanner = (count: number): void => {
    pendingBanner.classList.toggle("hidden", count <= 0);
    pendingLabel.textContent = `SAVED OFFLINE • ${count} PENDING`;
  };

  const refreshPendingState = async (): Promise<void> => {
    const items = await loadPendingBugReports();
    syncPendingBanner(items.length);
  };

  const refreshDiagnosticsPreview = async (): Promise<void> => {
    if (!previewExpanded) return;
    previewPre.textContent = "LOADING DIAGNOSTICS SNAPSHOT...";
    const snap = await assembleTechnicalDiagnostics();
    if (previewExpanded) {
      previewPre.textContent = formatDiagnosticsReportText(snap);
    }
  };

  const syncChipStates = (): void => {
    bugTypeBtn.classList.toggle("active", reportType === "bug");
    bugTypeBtn.setAttribute("aria-pressed", String(reportType === "bug"));
    sugTypeBtn.classList.toggle("active", reportType === "suggestion");
    sugTypeBtn.setAttribute("aria-pressed", String(reportType === "suggestion"));

    for (const [area, btn] of areaButtons.entries()) {
      const active = selectedArea === area;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }

    offlineFlagBtn.classList.toggle("active", flagOffline);
    offlineFlagBtn.setAttribute("aria-pressed", String(flagOffline));
    alwaysFlagBtn.classList.toggle("active", flagAlways);
    alwaysFlagBtn.setAttribute("aria-pressed", String(flagAlways));

    diagCheckbox.checked = attachDiagnostics;
    previewToggleBtn.setAttribute("aria-expanded", String(previewExpanded));
    previewToggleBtn.classList.toggle("active", previewExpanded);
    previewPre.classList.toggle("hidden", !previewExpanded);
  };

  bugTypeBtn.addEventListener("click", () => {
    reportType = "bug";
    syncChipStates();
  });
  sugTypeBtn.addEventListener("click", () => {
    reportType = "suggestion";
    syncChipStates();
  });

  offlineFlagBtn.addEventListener("click", () => {
    flagOffline = !flagOffline;
    syncChipStates();
  });
  alwaysFlagBtn.addEventListener("click", () => {
    flagAlways = !flagAlways;
    syncChipStates();
  });

  diagCheckbox.addEventListener("change", () => {
    attachDiagnostics = diagCheckbox.checked;
  });

  previewToggleBtn.addEventListener("click", () => {
    previewExpanded = !previewExpanded;
    syncChipStates();
    if (previewExpanded) {
      void refreshDiagnosticsPreview();
    }
  });

  copyDiagBtn.addEventListener("click", () => {
    void (async () => {
      const res = await copyDiagnosticsToClipboard();
      if (previewExpanded) {
        previewPre.textContent = res.report;
      }
      if (res.ok) {
        showToast("SANITIZED DIAGNOSTICS COPIED", "success");
      } else {
        openDiagnosticsReportFallbackModal(res.report);
      }
    })();
  });

  sendPendingBtn.addEventListener("click", () => {
    if (flushingPending) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      showToast("STILL OFFLINE — REPORTS WILL SEND WHEN CONNECTED", "info");
      return;
    }
    flushingPending = true;
    sendPendingBtn.disabled = true;
    sendPendingBtn.textContent = "SENDING...";
    void flushPendingBugReports()
      .then((res) => {
        syncPendingBanner(res.remainingCount);
        if (res.sentCount > 0) {
          const codePart = res.lastReportCode ? ` • ${res.lastReportCode}` : "";
          showToast(
            `SENT ${res.sentCount} PENDING ${res.sentCount === 1 ? "REPORT" : "REPORTS"}${codePart}`,
            "success"
          );
        } else if (res.remainingCount > 0) {
          showToast("COULD NOT SEND PENDING REPORTS — WILL RETRY", "error");
        }
      })
      .finally(() => {
        flushingPending = false;
        sendPendingBtn.disabled = false;
        sendPendingBtn.textContent = "SEND PENDING";
      });
  });

  const resetComposerAfterAccept = (): void => {
    msgTextarea.value = "";
    selectedArea = null;
    flagOffline = false;
    flagAlways = false;
    syncChipStates();
  };

  sendBtn.addEventListener("click", () => {
    if (submitting) return;
    const rawDesc = msgTextarea.value.trim();
    if (!rawDesc) {
      showToast("ENTER A BRIEF DESCRIPTION BEFORE SENDING", "error");
      msgTextarea.focus();
      return;
    }

    submitting = true;
    sendBtn.disabled = true;
    sendBtn.textContent = "SENDING...";

    const capturedType = reportType;
    const capturedArea = selectedArea ?? undefined;
    const capturedFlags =
      flagOffline || flagAlways
        ? {
            ...(flagOffline ? { offline: true } : {}),
            ...(flagAlways ? { always: true } : {})
          }
        : undefined;
    const capturedIncludeDiag = attachDiagnostics;

    void (async () => {
      const frozenDiag = capturedIncludeDiag
        ? await assembleTechnicalDiagnostics()
        : undefined;

      const queueOfflineFallback = async (): Promise<void> => {
        const queued = await enqueuePendingBugReport({
          type: capturedType,
          ...(capturedArea ? { area: capturedArea } : {}),
          ...(capturedFlags ? { flags: capturedFlags } : {}),
          description: rawDesc,
          includeDiagnostics: capturedIncludeDiag,
          ...(frozenDiag ? { diagnostics: frozenDiag } : {})
        });
        resetComposerAfterAccept();
        syncPendingBanner(queued.pendingCount);
        showToast(
          queued.droppedOldest
            ? "SAVED OFFLINE (5/5 QUEUED — OLDEST REPLACED)"
            : `SAVED OFFLINE • ${queued.pendingCount} PENDING`,
          "info"
        );
      };

      try {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          await queueOfflineFallback();
          return;
        }

        const res = await submitFeedbackReportLive({
          type: capturedType,
          ...(capturedArea ? { area: capturedArea } : {}),
          ...(capturedFlags ? { flags: capturedFlags } : {}),
          description: rawDesc,
          ...(frozenDiag ? { diagnostics: frozenDiag } : {})
        });

        resetComposerAfterAccept();
        showToast(
          res.reportCode
            ? `REPORT SENT • ${res.reportCode}`
            : "REPORT SENT — THANK YOU",
          "success"
        );
        void flushPendingBugReports();
      } catch (err: unknown) {
        if (isQueueableFeedbackFailure(err)) {
          await queueOfflineFallback();
        } else {
          showToast(
            err instanceof Error ? err.message : "UNABLE TO SEND REPORT",
            "error"
          );
        }
      } finally {
        submitting = false;
        sendBtn.disabled = false;
        sendBtn.textContent = "SEND REPORT";
      }
    })();
  });

  onPendingBugReportsChange((items) => {
    syncPendingBanner(items.length);
  });

  onAppEvent("navigate", ({ page }) => {
    if (page === "feedback") {
      void refreshPendingState();
      if (previewExpanded) {
        void refreshDiagnosticsPreview();
      }
    }
  });

  syncChipStates();
  void refreshPendingState();
}
