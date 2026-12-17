import {
  embedAuditApprovalIntoPackZip,
  verifyApprovedMasterPackZipBytes
} from "@pages/studio/studio-audit-approval";
import {
  buildStudioPortalSigningStatusBar,
  handlePortalAuthFailure,
  requestPortalHashOnlyAuditSign
} from "@pages/studio/studio-portal-sign";
import { sanitizeReleaseNotesText } from "@pages/studio/studio-changelog";
import { copyStudioPlainTextToClipboard } from "@pages/studio/studio-changes-modals";
import type { StudioComparablePackSnapshot } from "@pages/studio/studio-diff-engine";
import {
  formatMasterPackReleaseFilename,
  syncStudioPackToDirectoryHandle,
  writeMasterPackReleaseToDirectoryHandle
} from "@pages/studio/studio-fs";
import {
  formatStudioReviewQaSummaryText,
  printStudioReviewQaReport,
  type StudioQaSummaryModel
} from "@pages/studio/studio-review-print";
import {
  getStudioState,
  recordStudioAuditApprovalPass,
  recordStudioAuditRejection,
  setStudioActiveRole,
  type StudioAuditZipSlot,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  studioBtn,
  studioEl,
  studioTextInput
} from "@pages/studio/studio-tabs-view";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { downloadBlobWithTtl } from "@shared/ui/file-share";
import { createStatusSilhouette } from "@shared/ui/icons";
import {
  openCustomModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

export interface OpenStudioCompleteAuditModalOptions {
  readonly proposedSlot: StudioAuditZipSlot;
  readonly proposedSnap: StudioComparablePackSnapshot;
  readonly baselineLabel: string;
  readonly packName: string;
  readonly packId: string;
  readonly totalCount: number;
  readonly reviewedCount: number;
  readonly activePack: StudioWorkspacePack | null;
  readonly onBeforeCloseWorkbench?: () => void;
}

type AuditResultChoice = "pass" | "fail" | null;

export function openStudioCompleteAuditModal(
  options: OpenStudioCompleteAuditModalOptions
): void {
  const {
    proposedSlot,
    proposedSnap,
    baselineLabel,
    packName,
    packId,
    totalCount,
    reviewedCount,
    activePack
  } = options;
  const archiveBytes =
    proposedSlot.archiveBytes ?? proposedSnap.binaryHolder.archiveBytes;
  if (!archiveBytes) {
    showToast("RELOAD PROPOSED .ZIP BEFORE COMPLETING AUDIT", "error", TOAST_NOTICE_MS);
    return;
  }

  const unreviewedCount = Math.max(0, totalCount - reviewedCount);
  const canPassByReviewGate = unreviewedCount === 0;

  let selectedResult: AuditResultChoice = null;
  let isSubmitting = false;

  openCustomModal({
    id: "modal_studio_complete_audit",
    title: "COMPLETE AUDIT",
    size: "md",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const summaryNote = studioEl(
        "div",
        "studio-g2-note slashed-nums",
        `${packName} (${packId}) • V${proposedSnap.version.toUpperCase()} • ${baselineLabel} • REVIEWED ${reviewedCount} / ${totalCount}`,
        "studio-audit-modal-summary"
      );

      const resultBar = studioEl(
        "div",
        "studio-chip-row",
        undefined,
        "studio-audit-result-selector"
      );
      resultBar.setAttribute("role", "group");
      resultBar.setAttribute("aria-label", "AUDIT RESULT");

      const passChoiceBtn = studioBtn(
        "PASS — APPROVE",
        "studio-choice-chip",
        () => {
          selectedResult = "pass";
          syncFormState();
        },
        "btn-studio-audit-result-pass"
      );
      passChoiceBtn.setAttribute("aria-pressed", "false");

      const failChoiceBtn = studioBtn(
        "FAIL — REJECT",
        "studio-choice-chip",
        () => {
          selectedResult = "fail";
          syncFormState();
        },
        "btn-studio-audit-result-fail"
      );
      failChoiceBtn.setAttribute("aria-pressed", "false");
      resultBar.append(passChoiceBtn, failChoiceBtn);

      const resultField = studioEl("div", "field-group");
      resultField.append(studioEl("label", undefined, "RESULT"), resultBar);

      const unreviewedNotice = studioEl(
        "div",
        "studio-inline-caution-notice slashed-nums",
        undefined,
        "studio-audit-unreviewed-block"
      );
      if (!canPassByReviewGate) {
        unreviewedNotice.append(
          createStatusSilhouette("caution"),
          document.createTextNode(
            `REVIEW ALL REMAINING ITEMS (${unreviewedCount} OF ${totalCount} UNREVIEWED) BEFORE APPROVING`
          )
        );
      } else {
        unreviewedNotice.classList.add("hidden");
      }

      const auditedByIn = studioTextInput(
        "inp-studio-audit-by",
        80,
        "E.G., J. CARTER • EMP #48210"
      );

      const portalStatus = buildStudioPortalSigningStatusBar(auditedByIn, () =>
        syncFormState()
      );

      const findingsIn = studioEl("textarea", "sentence-case", undefined, "inp-studio-audit-findings");
      findingsIn.rows = 3;
      findingsIn.maxLength = 600;
      findingsIn.placeholder = "Optional approval notes, or required defect punch list when rejecting...";

      const findingsCue = studioEl(
        "div",
        "studio-g2-note sentence-case",
        "Select PASS — APPROVE or FAIL — REJECT above.",
        "studio-audit-findings-cue"
      );

      const inlineErr = studioEl(
        "div",
        "studio-inline-error-flag hidden",
        "",
        "studio-audit-modal-error"
      );

      const isDirty = (): boolean =>
        selectedResult !== null ||
        auditedByIn.value.trim().length > 0 ||
        findingsIn.value.trim().length > 0;
      const guard = attachClass2BDirtyGuard(handle, isDirty);

      const actions = studioEl("div", "modal-actions studio-modal-blind-reach");
      const cancelBtn = studioBtn(
        "CANCEL",
        "btn-secondary",
        () => guard.requestClose(),
        "btn-studio-audit-cancel"
      );

      const submitBtn = studioBtn(
        "SELECT AUDIT RESULT",
        "btn-primary",
        () => {
          void handleSubmit();
        },
        "btn-studio-audit-submit"
      );

      const syncFormState = (): void => {
        passChoiceBtn.classList.toggle("active", selectedResult === "pass");
        passChoiceBtn.setAttribute("aria-pressed", String(selectedResult === "pass"));
        failChoiceBtn.classList.toggle("active", selectedResult === "fail");
        failChoiceBtn.setAttribute("aria-pressed", String(selectedResult === "fail"));

        const cleanBy = auditedByIn.value.trim();
        const cleanFindings = sanitizeReleaseNotesText(findingsIn.value);

        if (selectedResult === "pass") {
          submitBtn.textContent = isSubmitting
            ? "SIGNING .ZIP..."
            : "APPROVE & EXPORT .ZIP";
          submitBtn.className = "btn-primary";
          findingsCue.textContent = "Findings note is optional on PASS — APPROVE.";
          const passReady =
            !isSubmitting && canPassByReviewGate && cleanBy.length >= 2;
          submitBtn.disabled = !passReady;
          if (passReady) submitBtn.removeAttribute("aria-disabled");
          else submitBtn.setAttribute("aria-disabled", "true");
        } else if (selectedResult === "fail") {
          submitBtn.textContent = "RECORD REJECTION";
          submitBtn.className = "btn-danger";
          findingsCue.textContent =
            "Findings are required on FAIL — REJECT so the defect punch list returns clearly to the Creator.";
          const failReady =
            !isSubmitting && cleanBy.length >= 2 && cleanFindings.length >= 3;
          submitBtn.disabled = !failReady;
          if (failReady) submitBtn.removeAttribute("aria-disabled");
          else submitBtn.setAttribute("aria-disabled", "true");
        } else {
          submitBtn.textContent = "SELECT AUDIT RESULT";
          submitBtn.className = "btn-primary";
          submitBtn.disabled = true;
          submitBtn.setAttribute("aria-disabled", "true");
          findingsCue.textContent =
            "Select PASS — APPROVE or FAIL — REJECT above.";
        }
      };

      const setInlineError = (msg: string): void => {
        inlineErr.textContent = "";
        if (!msg) {
          inlineErr.classList.add("hidden");
          return;
        }
        inlineErr.classList.remove("hidden");
        inlineErr.append(
          createStatusSilhouette("warning"),
          document.createTextNode(msg)
        );
      };

      const handleSubmit = async (): Promise<void> => {
        if (isSubmitting || !selectedResult) return;
        setInlineError("");
        const cleanBy = auditedByIn.value.trim();
        const cleanFindings = sanitizeReleaseNotesText(findingsIn.value);
        if (cleanBy.length < 2) {
          setInlineError("ENTER AUDITED BY (NAME / EMP #).");
          return;
        }

        if (selectedResult === "fail") {
          if (cleanFindings.length < 3) {
            setInlineError("ENTER AUDIT FINDINGS TO RECORD REJECTION.");
            return;
          }
          void requestPortalHashOnlyAuditSign({
            archiveBytes,
            packId: proposedSnap.packId || packId,
            version: proposedSnap.version,
            verdict: "FAIL",
            findingsSummary: cleanFindings
          }).catch((e: unknown) => {
            handlePortalAuthFailure(e);
          });
          recordStudioAuditRejection({
            status: "failed",
            auditedBy: cleanBy,
            auditedAt: new Date().toISOString(),
            findings: cleanFindings,
            packName,
            packId,
            proposedVersion: proposedSnap.version,
            baselineLabel
          });
          guard.closeCleanly();
          showToast("AUDIT REJECTION RECORDED — PUBLISH REMAINS LOCKED", "info", TOAST_NOTICE_MS);
          return;
        }

        if (!canPassByReviewGate) {
          setInlineError(
            `REVIEW ALL REMAINING ITEMS (${unreviewedCount} OF ${totalCount} UNREVIEWED) BEFORE APPROVING.`
          );
          return;
        }

        isSubmitting = true;
        syncFormState();
        try {
          const signRes = await requestPortalHashOnlyAuditSign({
            archiveBytes,
            packId: proposedSnap.packId || packId,
            version: proposedSnap.version,
            verdict: "PASS",
            ...(cleanFindings ? { findingsSummary: cleanFindings } : {})
          });
          if (signRes && (!signRes.ok || !signRes.signature)) {
            throw new Error("ORG PORTAL ECDSA SIGNING RETURNED EMPTY SIGNATURE");
          }

          const signed = await embedAuditApprovalIntoPackZip(archiveBytes, {
            auditedBy: signRes?.auditedBy || cleanBy,
            ...(signRes?.signedAt ? { auditedAt: signRes.signedAt } : {}),
            ...(cleanFindings ? { findings: cleanFindings } : {}),
            ...(signRes?.signature
              ? {
                  signature: signRes.signature,
                  keyId: signRes.keyId,
                  orgId: signRes.orgId
                }
              : {})
          });
          const approvedFileName = formatMasterPackReleaseFilename({
            packId: proposedSnap.packId || packId || "company-pack",
            version: proposedSnap.version || "1.0"
          });

          if (
            activePack &&
            activePack.sourceMode === "folder_rw" &&
            activePack.dirHandle &&
            proposedSlot.isCompiledCandidate
          ) {
            if (activePack.changelogEntries && activePack.changelogEntries.length > 0) {
              activePack.changelogEntries = [
                {
                  ...activePack.changelogEntries[0]!,
                  auditApproval: signed.auditApproval
                },
                ...activePack.changelogEntries.slice(1)
              ];
            }
            await syncStudioPackToDirectoryHandle(activePack);
            await writeMasterPackReleaseToDirectoryHandle(
              activePack.dirHandle,
              approvedFileName,
              signed.zipBytes
            );
          }

          downloadBlobWithTtl(
            new Blob([signed.zipBytes as BlobPart], {
              type: "application/zip"
            }),
            approvedFileName
          );

          const verified = await verifyApprovedMasterPackZipBytes(
            signed.zipBytes,
            approvedFileName
          );
          if (verified.gateStatus !== "approved") {
            throw new Error(verified.gateDetail);
          }

          recordStudioAuditApprovalPass(
            {
              fileName: approvedFileName,
              zipBytes: signed.zipBytes,
              gateStatus: "approved",
              gateDetail: verified.gateDetail,
              packName: verified.packName,
              packId: verified.packId,
              version: verified.version,
              releaseNotes: verified.releaseNotes,
              packDownloadUrl: verified.packDownloadUrl,
              auditApproval: verified.auditApproval
            },
            proposedSnap
          );

          guard.closeCleanly();
          showToast(
            `AUDIT APPROVED • EXPORTED ${approvedFileName}`,
            "success",
            TOAST_NOTICE_MS
          );
        } catch (err: unknown) {
          handlePortalAuthFailure(err);
          portalStatus.refresh();
          isSubmitting = false;
          syncFormState();
          setInlineError(
            err instanceof Error ? err.message : "UNABLE TO SIGN APPROVED .ZIP"
          );
        }
      };

      auditedByIn.addEventListener("input", () => {
        setInlineError("");
        syncFormState();
      });
      findingsIn.addEventListener("input", () => {
        setInlineError("");
        syncFormState();
      });

      syncFormState();
      actions.append(cancelBtn, submitBtn);

      const formWrap = studioEl("div", "studio-detail-pane");
      formWrap.append(
        summaryNote,
        portalStatus.barEl,
        resultField,
        unreviewedNotice,
        buildStudioLabeledField(
          "AUDITED BY (NAME / EMP #)",
          auditedByIn.id,
          auditedByIn
        ),
        buildStudioLabeledField("FINDINGS", findingsIn.id, findingsIn),
        findingsCue,
        inlineErr,
        actions
      );
      bodyEl.appendChild(formWrap);
    }
  });
}

export function buildStudioAuditOutcomeStripEl(params: {
  readonly qaModel: StudioQaSummaryModel;
  readonly onGoToPublish: () => void;
}): HTMLElement | null {
  const state = getStudioState();
  const rejection = state.audit.rejection;
  if (rejection) {
    const failedQaModel: StudioQaSummaryModel = {
      ...params.qaModel,
      auditOutcome: {
        status: "failed",
        auditedBy: rejection.auditedBy,
        auditedAt: rejection.auditedAt,
        findings: rejection.findings
      }
    };
    const card = studioEl(
      "div",
      "studio-publish-gate-callout is-tampered",
      undefined,
      "studio-audit-failed-card"
    );
    const titleRow = studioEl("div", "studio-inline-error-flag");
    titleRow.append(
      createStatusSilhouette("warning"),
      document.createTextNode(
        `AUDIT FAILED — REJECTED BY ${rejection.auditedBy.toUpperCase()} (${rejection.auditedAt.slice(0, 16).replace("T", " ")}Z)`
      )
    );
    const findingsEl = studioEl(
      "p",
      "studio-prose-sub sentence-case",
      rejection.findings,
      "studio-audit-failed-findings"
    );
    const btnRow = studioEl("div", "studio-inline-actions");
    btnRow.append(
      studioBtn(
        "COPY AUDIT REPORT",
        "btn-secondary btn-xs",
        () => {
          void copyStudioPlainTextToClipboard(
            formatStudioReviewQaSummaryText(failedQaModel),
            "AUDIT REJECTION REPORT COPIED"
          );
        },
        "btn-studio-copy-audit-report"
      ),
      studioBtn(
        "PRINT AUDIT REPORT",
        "btn-secondary btn-xs",
        () => {
          printStudioReviewQaReport(failedQaModel);
        },
        "btn-studio-print-audit-report"
      )
    );
    card.append(titleRow, findingsEl, btnRow);
    return card;
  }

  const pubRec = state.publishRecord;
  if (pubRec && pubRec.gateStatus === "approved" && pubRec.auditApproval) {
    const strip = studioEl(
      "div",
      "studio-package-ready-strip",
      undefined,
      "studio-audit-approved-banner"
    );
    const msg = studioEl("div", "studio-inline-actions slashed-nums");
    msg.append(
      createStatusSilhouette("verified"),
      document.createTextNode(
        `AUDIT APPROVED BY ${pubRec.auditApproval.auditedBy.toUpperCase()} • ${pubRec.fileName} READY FOR PUBLISH`
      )
    );
    const goBtn = studioBtn(
      "GO TO PUBLISH",
      "btn-primary",
      () => {
        params.onGoToPublish();
        setStudioActiveRole("publish");
      },
      "btn-studio-audit-go-publish"
    );
    strip.append(msg, goBtn);
    return strip;
  }

  return null;
}
