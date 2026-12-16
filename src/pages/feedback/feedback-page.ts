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
import {
  createDomBtn,
  createDomEl,
  createDomFieldGroup
} from "@shared/ui/dom";
import { createUiIcon } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

function openDiagnosticsReportFallbackModal(report: string): void {
  openCustomModal({
    id: "modal_diagnostics_report_fallback",
    title: "DIAGNOSTICS REPORT",
    size: "md",
    render: (bodyEl, handle) => {
      const actions = createDomEl("div", "modal-actions");
      actions.appendChild(
        createDomBtn("btn-secondary btn-full", "CLOSE", handle.close)
      );
      bodyEl.append(createDomEl("pre", "doc-card-pre", report), actions);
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
  const header = createDomEl("div", "lib-subview-bar fb-top-bar");
  header.dataset.singleRow = "true";

  const backBtn = createDomBtn(
    "btn-secondary lib-subview-back-btn",
    undefined,
    () => emitAppEvent("navigate", { page: "profile" }),
    "btn-feedback-back-profile"
  );
  backBtn.append(
    createUiIcon("arrowLeft"),
    createDomEl("span", undefined, "PROFILE")
  );

  const titleWrap = createDomEl("div", "fb-title-cluster");
  titleWrap.append(
    createDomEl("h1", "lib-subview-title fb-page-title", "FEEDBACK & SUPPORT"),
    createDomEl(
      "span",
      "fb-build-meta slashed-nums",
      `V${APP_BUILD_ID} • ${resolveAppEnv().toUpperCase()}`,
      "fb-build-identity"
    )
  );
  header.append(backBtn, titleWrap);

  // Offline Pending Queue Banner (`SAVED OFFLINE • <N> PENDING` + `SEND PENDING`)
  const pendingBanner = createDomEl(
    "div",
    "fb-pending-banner hidden",
    undefined,
    "fb-pending-banner"
  );
  const pendingLabel = createDomEl(
    "span",
    "fb-pending-label slashed-nums",
    undefined,
    "fb-pending-label"
  );
  const sendPendingBtn = createDomBtn(
    "btn-secondary fb-send-pending-btn",
    "SEND PENDING",
    undefined,
    "btn-feedback-send-pending"
  );
  pendingBanner.append(pendingLabel, sendPendingBtn);

  // Unboxed G-5 Standardized Form Stack
  const formCard = createDomEl("div", "fb-form-stack");

  // 1. Type Chips (Flat G-1 Pills: BUG | SUGGESTION)
  const typeRow = createDomEl("div", "fb-tabs-bar");
  typeRow.dataset.singleRow = "true";
  const bugTypeBtn = createDomBtn(
    "fb-tab-btn active",
    "BUG",
    undefined,
    "btn-fb-type-bug"
  );
  const sugTypeBtn = createDomBtn(
    "fb-tab-btn",
    "SUGGESTION",
    undefined,
    "btn-fb-type-suggestion"
  );
  typeRow.append(bugTypeBtn, sugTypeBtn);
  const typeGroup = createDomFieldGroup("REPORT TYPE", typeRow);

  // 2. Area Chips (Manual 1-Tap, No Default Required)
  const areaGrid = createDomEl("div", "fb-chip-grid");
  const areaButtons = new Map<FeedbackAreaId, HTMLButtonElement>();
  for (const area of FEEDBACK_AREAS) {
    const chip = createDomBtn("fb-chip-btn", area, () => {
      selectedArea = selectedArea === area ? null : area;
      syncChipStates();
    });
    chip.dataset.fbArea = area;
    chip.setAttribute("aria-pressed", "false");
    areaButtons.set(area, chip);
    areaGrid.appendChild(chip);
  }
  const areaGroup = createDomFieldGroup("AREA (OPTIONAL)", areaGrid);

  // 3. Optional Context Toggle Chips
  const flagsRow = createDomEl("div", "fb-chip-row");
  const offlineFlagBtn = createDomBtn(
    "fb-chip-btn",
    "HAPPENED OFFLINE",
    undefined,
    "btn-fb-flag-offline"
  );
  offlineFlagBtn.setAttribute("aria-pressed", "false");
  const alwaysFlagBtn = createDomBtn(
    "fb-chip-btn",
    "HAPPENS EVERY TIME",
    undefined,
    "btn-fb-flag-always"
  );
  alwaysFlagBtn.setAttribute("aria-pressed", "false");
  flagsRow.append(offlineFlagBtn, alwaysFlagBtn);
  const flagsGroup = createDomFieldGroup("CONTEXT (OPTIONAL)", flagsRow);

  // 4. Single Anonymous Prose Description Textarea (Standard #2 autocorrect preserved)
  const msgTextarea = createDomEl("textarea", "prose-free-text");
  msgTextarea.rows = 5;
  msgTextarea.maxLength = 2_000;
  msgTextarea.placeholder = "What happened, and what did you tap right before?";
  const msgGroup = createDomFieldGroup(
    "DESCRIPTION",
    msgTextarea,
    "inp-feedback-description"
  );

  // 5. INCLUDE TECHNICAL DIAGNOSTICS Toggle + Collapsible PREVIEW DIAGNOSTICS + Anonymous Notice
  const diagSection = createDomEl("div", "fb-diag-section");
  const diagTopRow = createDomEl("div", "fb-diag-top-row");

  const diagLabel = createDomEl(
    "label",
    "backup-cert-toggle-row fb-diag-checkbox"
  );
  const diagCheckbox = createDomEl(
    "input",
    undefined,
    undefined,
    "chk-feedback-attach-diagnostics"
  );
  diagCheckbox.type = "checkbox";
  diagCheckbox.checked = attachDiagnostics;
  diagLabel.append(
    diagCheckbox,
    createDomEl("span", undefined, "INCLUDE TECHNICAL DIAGNOSTICS")
  );

  const previewToggleBtn = createDomBtn(
    "btn-secondary fb-preview-toggle-btn",
    "PREVIEW DIAGNOSTICS",
    undefined,
    "btn-feedback-preview-toggle"
  );
  previewToggleBtn.setAttribute("aria-expanded", "false");
  diagTopRow.append(diagLabel, previewToggleBtn);

  const anonNotice = createDomEl(
    "div",
    "fb-anon-notice",
    undefined,
    "fb-anonymous-notice"
  );
  setNonDanglingText(
    anonNotice,
    "ANONYMOUS — NO NAME, TAIL #, OR NOTES SENT"
  );

  const previewPre = createDomEl(
    "pre",
    "fb-diag-preview-pre hidden",
    undefined,
    "fb-diagnostics-preview"
  );
  diagSection.append(diagTopRow, anonNotice, previewPre);

  // 6. Actions (Standard #6 Explicit Verbs: SEND REPORT + COPY DIAGNOSTICS)
  const actionsRow = createDomEl("div", "fb-actions-row");
  const sendBtn = createDomBtn(
    "btn-primary fb-action-btn",
    "SEND REPORT",
    undefined,
    "btn-feedback-send"
  );
  const copyDiagBtn = createDomBtn(
    "btn-secondary fb-action-btn",
    "COPY DIAGNOSTICS",
    undefined,
    "btn-feedback-copy-diagnostics"
  );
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

  const setChipPressed = (btn: HTMLButtonElement, active: boolean): void => {
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  };

  const syncChipStates = (): void => {
    setChipPressed(bugTypeBtn, reportType === "bug");
    setChipPressed(sugTypeBtn, reportType === "suggestion");
    for (const [area, btn] of areaButtons.entries()) {
      setChipPressed(btn, selectedArea === area);
    }
    setChipPressed(offlineFlagBtn, flagOffline);
    setChipPressed(alwaysFlagBtn, flagAlways);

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
    if (previewExpanded) void refreshDiagnosticsPreview();
  });

  copyDiagBtn.addEventListener("click", () => {
    void (async () => {
      const res = await copyDiagnosticsToClipboard();
      if (previewExpanded) previewPre.textContent = res.report;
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
      if (previewExpanded) void refreshDiagnosticsPreview();
    }
  });

  syncChipStates();
  void refreshPendingState();
}
