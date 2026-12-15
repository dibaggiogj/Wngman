import { verifyApprovedMasterPackZipBytes } from "@pages/studio/studio-audit-approval";
import { recordStudioDiagnosticError } from "@pages/studio/studio-diagnostics";
import {
  copyBreakroomFlyerImage,
  printBreakroomOnboardingFlyer,
  renderBreakroomFlyerPreviewDom,
  saveBreakroomFlyerPng,
  validateFlyerPackDownloadUrl,
  validateVolatileFlyerCrewQr,
  type BreakroomFlyerRenderModel
} from "@pages/studio/studio-flyer-print";
import {
  getStudioState,
  getStudioVolatileFlyerState,
  isStudioRoleLocked,
  setStudioActiveRole,
  setStudioPublishLoadedRecord,
  setStudioVolatileFlyerCrewQr,
  setStudioVolatileFlyerPackUrl,
  setStudioVolatileFlyerStationHeader
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  studioBtn,
  studioEl,
  studioTextInput
} from "@pages/studio/studio-tabs-view";
import { readBlobBytesCompat } from "@shared/lib/format";
import { pickLocalFile } from "@shared/ui/file-share";
import { createStatusSilhouette, createUiIcon } from "@shared/ui/icons";
import { showToast, TOAST_NOTICE_MS } from "@shared/ui/toast-modal";

function formatAuditUtcStamp(isoRaw: string): string {
  const trimmed = isoRaw.trim();
  if (!trimmed) return "—";
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return trimmed.toUpperCase();
  return `${d.toISOString().slice(0, 16).replace("T", " ")}Z`;
}

function buildG2ReadoutGroup(
  label: string,
  value: string,
  valueId?: string,
  slashed = false,
  sentenceCase = false
): HTMLElement {
  const group = studioEl("div", "studio-g2-readout-group");
  const cls = [
    "studio-row-primary",
    slashed ? "slashed-nums" : "",
    sentenceCase ? "sentence-case" : ""
  ]
    .filter(Boolean)
    .join(" ");
  group.append(
    studioEl("span", "studio-stat-readout", label),
    studioEl("span", cls, value, valueId)
  );
  return group;
}

export function renderStudioPublishRoleView(paneHost: HTMLElement): void {
  paneHost.textContent = "";
  const state = getStudioState();
  const record = state.publishRecord;

  const handlePickApprovedZip = (): void => {
    void (async () => {
      const file = await pickLocalFile(".zip,application/zip");
      if (!file) return;
      try {
        const bytes = await readBlobBytesCompat(file);
        const verified = await verifyApprovedMasterPackZipBytes(bytes, file.name);
        setStudioPublishLoadedRecord(verified);
        if (verified.gateStatus === "approved") {
          showToast(
            `VERIFIED QA-APPROVED PACK V${verified.version.toUpperCase()}`,
            "success"
          );
        } else {
          showToast(
            verified.gateStatus === "tampered"
              ? "BLOCKED: PACK MODIFIED AFTER AUDIT"
              : "BLOCKED: UNSIGNED DRAFT REQUIRES AUDIT",
            "error",
            TOAST_NOTICE_MS
          );
        }
      } catch (err: unknown) {
        recordStudioDiagnosticError("PUBLISH_ZIP", err);
        showToast(
          err instanceof Error ? err.message : "INVALID MASTER PACK .ZIP",
          "error",
          TOAST_NOTICE_MS
        );
      }
    })();
  };

  if (!record) {
    const landing = studioEl(
      "section",
      "studio-landing-panel",
      undefined,
      "studio-publish-landing"
    );
    const intro = studioEl(
      "p",
      "studio-prose-sub",
      "Load a QA-approved Master Pack (.zip) to verify its canonical SHA-256 audit signature in volatile memory and generate a 1- or 2-step Breakroom Onboarding Flyer without altering the archive."
    );
    const actions = studioEl("div", "studio-landing-actions");
    const loadBtn = studioBtn(
      "",
      "btn-primary btn-with-icon",
      handlePickApprovedZip,
      "btn-studio-publish-load-zip"
    );
    loadBtn.append(
      createUiIcon("archive"),
      document.createTextNode("LOAD APPROVED .ZIP")
    );
    actions.appendChild(loadBtn);
    landing.append(intro, actions);
    paneHost.appendChild(landing);
    return;
  }

  const statStrip = studioEl("div", "studio-stat-strip");
  const statReadout = studioEl(
    "div",
    "studio-stat-readout slashed-nums",
    `ARCHIVE: ${record.fileName.toUpperCase()} • PACK ID: ${record.packId.toUpperCase()} • V${record.version.toUpperCase()}`
  );
  const loadAnotherBtn = studioBtn(
    "",
    "btn-secondary btn-with-icon",
    handlePickApprovedZip,
    "btn-studio-publish-load-zip"
  );
  loadAnotherBtn.append(
    createUiIcon("archive"),
    document.createTextNode("LOAD APPROVED .ZIP")
  );
  statStrip.append(statReadout, loadAnotherBtn);
  paneHost.appendChild(statStrip);

  if (record.gateStatus !== "approved" || !record.auditApproval) {
    const isTampered = record.gateStatus === "tampered";
    const callout = studioEl(
      "div",
      isTampered
        ? "studio-publish-gate-callout is-tampered"
        : "studio-publish-gate-callout is-unsigned",
      undefined,
      "studio-publish-gate-callout"
    );
    const topRow = studioEl("div", "studio-inline-actions");
    topRow.append(
      createStatusSilhouette(isTampered ? "warning" : "caution"),
      studioEl(
        "strong",
        "studio-section-title",
        isTampered
          ? "PUBLISH BLOCKED — MODIFIED AFTER AUDIT (HASH MISMATCH)"
          : "PUBLISH BLOCKED — UNSIGNED DRAFT"
      )
    );
    const detailEl = studioEl(
      "div",
      "studio-g2-note",
      record.gateDetail,
      "studio-publish-gate-detail"
    );
    const metaRow = studioEl(
      "div",
      "studio-stat-readout slashed-nums",
      `${record.packName} (${record.packId}) • V${record.version.toUpperCase()}`
    );
    const gateActions = studioEl("div", "studio-action-bar");
    if (!isStudioRoleLocked("audit")) {
      gateActions.appendChild(
        studioBtn(
          "GO TO AUDIT",
          "btn-primary",
          () => {
            setStudioActiveRole("audit");
          },
          "btn-studio-publish-go-audit"
        )
      );
    }
    callout.append(topRow, detailEl, metaRow, gateActions);

    const lockedFlyerBar = studioEl("div", "studio-action-bar");
    for (const [id, lbl] of [
      ["btn-studio-print-flyer", "PRINT FLYER"],
      ["btn-studio-save-flyer-png", "SAVE FLYER PNG"],
      ["btn-studio-copy-flyer-image", "COPY QR IMAGE"]
    ] as const) {
      const b = studioBtn(
        lbl,
        "btn-secondary",
        () => {
          showToast(
            "COMPLETE AUDIT APPROVAL BEFORE EXPORTING BREAKROOM FLYER",
            "error",
            TOAST_NOTICE_MS
          );
        },
        id
      );
      b.setAttribute("aria-disabled", "true");
      lockedFlyerBar.appendChild(b);
    }

    paneHost.append(callout, lockedFlyerBar);
    return;
  }

  const approval = record.auditApproval;
  const grid = studioEl("div", "studio-publish-grid");

  // LEFT COLUMN: READ-ONLY VERIFIED PACK & AUDIT APPROVAL SUMMARY (BYTE-FOR-BYTE INTACT)
  const summaryCol = studioEl(
    "section",
    "studio-detail-pane",
    undefined,
    "studio-publish-approval-summary"
  );
  const summaryBar = studioEl("div", "studio-detail-bar");
  const verifiedPill = studioEl(
    "span",
    "studio-publish-verified-pill slashed-nums",
    undefined,
    "studio-publish-verified-badge"
  );
  verifiedPill.append(
    createStatusSilhouette("verified"),
    document.createTextNode(
      `AUDIT VERIFIED • SHA-256 ${approval.contentHash.slice(0, 12).toUpperCase()}`
    )
  );
  summaryBar.append(
    studioEl("h2", "studio-section-title", "APPROVED MASTER PACK"),
    verifiedPill
  );

  const metaGrid = studioEl("div", "studio-field-row-3");
  metaGrid.append(
    buildG2ReadoutGroup(
      "PACK NAME",
      record.packName || "UNTITLED PACK",
      "studio-publish-pack-name-readout"
    ),
    buildG2ReadoutGroup(
      "PACK ID",
      record.packId,
      "studio-publish-pack-id-readout",
      true
    ),
    buildG2ReadoutGroup(
      "VERSION",
      `V${record.version.toUpperCase()}`,
      "studio-publish-version-readout",
      true
    )
  );

  const auditGrid = studioEl("div", "studio-field-row-2");
  auditGrid.append(
    buildG2ReadoutGroup(
      "AUDITED BY",
      approval.auditedBy,
      "studio-publish-audited-by-readout"
    ),
    buildG2ReadoutGroup(
      "AUDIT TIMESTAMP (UTC)",
      formatAuditUtcStamp(approval.auditedAt),
      "studio-publish-audited-at-readout",
      true
    )
  );

  const notesGroup = buildG2ReadoutGroup(
    "RELEASE NOTES",
    record.releaseNotes || "NONE PROVIDED",
    "studio-publish-release-notes-readout",
    false,
    Boolean(record.releaseNotes)
  );

  const findingsGroup = buildG2ReadoutGroup(
    "AUDIT FINDINGS",
    approval.findings || "NO FINDINGS RECORDED",
    "studio-publish-findings-readout",
    false,
    Boolean(approval.findings)
  );

  const intactNote = studioEl(
    "p",
    "studio-prose-sub",
    "The QA-approved .zip remains byte-for-byte intact. Configure your hosted download link and optional station Crew Access QR below to print or save the Breakroom Onboarding Flyer."
  );

  summaryCol.append(
    summaryBar,
    metaGrid,
    auditGrid,
    notesGroup,
    findingsGroup,
    intactNote
  );

  // RIGHT COLUMN: BREAKROOM ONBOARDING FLYER (100% VOLATILE RAM)
  const flyerCol = studioEl(
    "section",
    "studio-detail-pane",
    undefined,
    "studio-publish-flyer-section"
  );
  const flyerBar = studioEl("div", "studio-detail-bar");
  flyerBar.appendChild(
    studioEl("h2", "studio-section-title", "BREAKROOM ONBOARDING FLYER")
  );

  const volatileInit = getStudioVolatileFlyerState();
  const stationHeaderInput = studioTextInput(
    "inp-studio-flyer-station-header",
    64,
    "KDFW LINE MAINTENANCE",
    volatileInit.stationHeader
  );

  const packUrlInput = studioEl(
    "input",
    "sentence-case",
    undefined,
    "inp-studio-flyer-pack-url"
  );
  packUrlInput.type = "url";
  packUrlInput.maxLength = 512;
  packUrlInput.placeholder = "https://packs.example.com/downlock-pack.zip";
  packUrlInput.value = volatileInit.packUrlDraft;

  const packUrlErrorEl = studioEl(
    "div",
    undefined,
    undefined,
    "studio-flyer-pack-url-error"
  );
  const packUrlHintEl = studioEl(
    "p",
    "studio-prose-sub hidden",
    "Link opens in browser—confirm mechanics can download the .zip from this page.",
    "studio-flyer-pack-url-hint"
  );

  const crewQrInput = studioTextInput(
    "inp-studio-flyer-crew-qr",
    900,
    "DLCREW1:...",
    volatileInit.crewQrPayload
  );
  crewQrInput.autocomplete = "off";

  const volatileNotice = studioEl(
    "div",
    "studio-inline-caution-notice",
    undefined,
    "studio-flyer-volatile-notice"
  );
  volatileNotice.append(
    createStatusSilhouette("caution"),
    document.createTextNode("NOT SAVED TO FOLDER OR .ZIP")
  );

  const crewQrErrorEl = studioEl(
    "div",
    undefined,
    undefined,
    "studio-flyer-crew-qr-error"
  );
  const flyerPreviewEl = studioEl(
    "div",
    "studio-flyer-preview",
    undefined,
    "studio-flyer-preview"
  );

  const flyerActions = studioEl("div", "studio-action-bar");
  const buildCurrentFlyerModel = (): BreakroomFlyerRenderModel => {
    const vol = getStudioVolatileFlyerState();
    return {
      packName: record.packName || "UNTITLED PACK",
      packId: record.packId,
      version: record.version.trim() || "0.0.0",
      stationHeader: vol.stationHeader,
      packUrl: validateFlyerPackDownloadUrl(vol.packUrlDraft),
      crewQr: validateVolatileFlyerCrewQr(vol.crewQrPayload)
    };
  };

  const printBtn = studioBtn(
    "PRINT FLYER",
    "btn-secondary",
    () => {
      printBreakroomOnboardingFlyer(buildCurrentFlyerModel());
    },
    "btn-studio-print-flyer"
  );
  const savePngBtn = studioBtn(
    "",
    "btn-secondary btn-with-icon",
    () => {
      saveBreakroomFlyerPng(buildCurrentFlyerModel());
    },
    "btn-studio-save-flyer-png"
  );
  savePngBtn.append(
    createUiIcon("save"),
    document.createTextNode("SAVE FLYER PNG")
  );
  const copyImgBtn = studioBtn(
    "",
    "btn-secondary btn-with-icon",
    () => {
      void copyBreakroomFlyerImage(buildCurrentFlyerModel());
    },
    "btn-studio-copy-flyer-image"
  );
  copyImgBtn.append(
    createUiIcon("share"),
    document.createTextNode("COPY QR IMAGE")
  );
  flyerActions.append(printBtn, savePngBtn, copyImgBtn);

  const refreshFlyerPreview = (): void => {
    const model = buildCurrentFlyerModel();
    packUrlErrorEl.textContent = "";
    if (!model.packUrl.ok) {
      const errSpan = document.createElement("span");
      errSpan.className = "studio-inline-error-flag";
      errSpan.append(
        createStatusSilhouette("warning"),
        document.createTextNode(model.packUrl.error)
      );
      packUrlErrorEl.appendChild(errSpan);
    }
    const showNonZipHint =
      model.packUrl.ok && !model.packUrl.isBlank && !model.packUrl.endsWithZip;
    packUrlHintEl.classList.toggle("hidden", !showNonZipHint);

    crewQrErrorEl.textContent = "";
    if (!model.crewQr.ok) {
      const errSpan = document.createElement("span");
      errSpan.className = "studio-inline-error-flag";
      errSpan.append(
        createStatusSilhouette("warning"),
        document.createTextNode(model.crewQr.error)
      );
      crewQrErrorEl.appendChild(errSpan);
    }

    const flyerExportReady =
      model.packUrl.ok && !model.packUrl.isBlank && model.crewQr.ok;
    for (const btn of [printBtn, savePngBtn, copyImgBtn]) {
      if (flyerExportReady) {
        btn.removeAttribute("aria-disabled");
      } else {
        btn.setAttribute("aria-disabled", "true");
      }
    }

    renderBreakroomFlyerPreviewDom(flyerPreviewEl, model);
  };

  stationHeaderInput.addEventListener("input", () => {
    setStudioVolatileFlyerStationHeader(stationHeaderInput.value);
    refreshFlyerPreview();
  });

  packUrlInput.addEventListener("input", () => {
    setStudioVolatileFlyerPackUrl(packUrlInput.value);
    refreshFlyerPreview();
  });

  crewQrInput.addEventListener("input", () => {
    setStudioVolatileFlyerCrewQr(crewQrInput.value);
    refreshFlyerPreview();
  });

  flyerCol.append(
    flyerBar,
    buildStudioLabeledField(
      "STATION HEADER",
      stationHeaderInput.id,
      stationHeaderInput
    ),
    buildStudioLabeledField(
      "STEP 1 — MASTER PACK DOWNLOAD URL",
      packUrlInput.id,
      packUrlInput
    ),
    packUrlErrorEl,
    packUrlHintEl,
    buildStudioLabeledField(
      "STEP 2 — OPTIONAL STATION CREW ACCESS QR",
      crewQrInput.id,
      crewQrInput
    ),
    volatileNotice,
    crewQrErrorEl,
    flyerPreviewEl,
    flyerActions
  );

  grid.append(summaryCol, flyerCol);
  paneHost.appendChild(grid);
  refreshFlyerPreview();
}
