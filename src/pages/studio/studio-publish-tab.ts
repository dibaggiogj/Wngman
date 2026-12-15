import {
  MAX_RELEASE_NOTES_LEN,
  snapshotFromStudioPack
} from "@pages/studio/studio-changelog";
import { openStudioReleaseHistoryModal } from "@pages/studio/studio-changes-modals";
import { computeStudioReviewDiff } from "@pages/studio/studio-diff-engine";
import {
  copyBreakroomFlyerImage,
  printBreakroomOnboardingFlyer,
  renderBreakroomFlyerPreviewDom,
  saveBreakroomFlyerPng,
  validateFlyerPackDownloadUrl,
  validateVolatileFlyerCrewQr,
  type BreakroomFlyerRenderModel
} from "@pages/studio/studio-flyer-print";
import { readStudioChangelogArchive } from "@pages/studio/studio-fs";
import {
  executeStudioMasterPackCompile,
  formatArchiveMegabytes,
  inspectStudioPackPreCompile
} from "@pages/studio/studio-pack-compiler";
import { openStudioPreviewAsMechanicModal } from "@pages/studio/studio-simulator-modal";
import {
  commitStudioPackMutation,
  countStudioReviewedDiffItems,
  getStudioCompareOverride,
  getStudioReleaseNotesDraft,
  getStudioVolatileFlyerState,
  setStudioActiveTab,
  setStudioReleaseNotesDraft,
  setStudioVolatileFlyerCrewQr,
  setStudioVolatileFlyerStationHeader,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  studioBtn,
  studioEl,
  studioTextInput
} from "@pages/studio/studio-tabs-view";
import { createStatusSilhouette, createUiIcon } from "@shared/ui/icons";
import { showToast, TOAST_NOTICE_MS } from "@shared/ui/toast-modal";

function buildSummaryRow(label: string, value: string): HTMLElement {
  const row = studioEl("div", "studio-list-row");
  row.append(
    studioEl("span", "studio-row-primary", label),
    studioEl("span", "studio-row-meta slashed-nums", value)
  );
  return row;
}

export function renderStudioPublishTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statReadout: HTMLElement
): void {
  let rawPackUrlDraft = pack.packDownloadUrl ?? "";

  const updateTopStatStrip = (): void => {
    const summary = inspectStudioPackPreCompile(pack);
    statReadout.textContent = `PACK ID: ${pack.packId.toUpperCase()} • VERSION: ${pack.version} • OUTPUT: ${summary.releaseFileName.toUpperCase()}`;
  };

  const grid = studioEl("div", "studio-publish-grid");

  // SECTION A: COMPILE MASTER PACK (.ZIP) + PRE-PUBLISH QA & COMPARE
  const compileCol = studioEl("section", "studio-detail-pane", undefined, "studio-publish-compile-section");
  const compileBar = studioEl("div", "studio-detail-bar");
  compileBar.append(
    studioEl("h2", "studio-section-title", "COMPILE MASTER PACK (.ZIP)"),
    studioBtn(
      "EDIT IN COMPANY PROFILE",
      "studio-inline-jump-link",
      () => setStudioActiveTab("company_profile"),
      "btn-studio-publish-edit-identity"
    )
  );

  const identityStrip = studioEl("div", "studio-publish-identity-strip");
  const packNameReadoutWrap = studioEl("div", "studio-g2-readout-group");
  packNameReadoutWrap.append(
    studioEl("span", "studio-stat-readout", "PACK NAME"),
    studioEl("span", "studio-row-primary", pack.packName || "UNTITLED PACK", "studio-publish-pack-name-readout")
  );
  const packIdReadoutWrap = studioEl("div", "studio-g2-readout-group");
  packIdReadoutWrap.append(
    studioEl("span", "studio-stat-readout", "PACK ID"),
    studioEl("span", "studio-row-primary slashed-nums", pack.packId, "studio-publish-pack-id-readout")
  );

  const versionInput = studioTextInput("inp-studio-pack-version", 32, "YYYY.MM.DD", pack.version);
  identityStrip.append(
    packNameReadoutWrap,
    packIdReadoutWrap,
    buildStudioLabeledField("VERSION", versionInput.id, versionInput)
  );

  const releaseNotesArea = studioEl("textarea", "sentence-case", undefined, "inp-studio-release-notes");
  releaseNotesArea.rows = 2;
  releaseNotesArea.maxLength = MAX_RELEASE_NOTES_LEN;
  releaseNotesArea.placeholder = "1–3 LINE SUMMARY OF WHAT CHANGED FOR MECHANICS";
  releaseNotesArea.value = getStudioReleaseNotesDraft();
  releaseNotesArea.addEventListener("input", () => {
    setStudioReleaseNotesDraft(releaseNotesArea.value);
  });

  const summaryHost = studioEl("div", "studio-divided-list", undefined, "studio-compile-summary");
  const reviewBarHost = studioEl("div", "studio-publish-review-bar", undefined, "studio-publish-review-bar");
  const qaActionsRow = studioEl("div", "studio-action-bar", undefined, "studio-publish-qa-actions");
  const flagsHost = studioEl("div", "studio-detail-pane", undefined, "studio-compile-flags");

  const compileBtn = studioEl("button", "btn-primary btn-with-icon", undefined, "btn-studio-download-zip");
  compileBtn.type = "button";
  compileBtn.append(createUiIcon("save"), document.createTextNode("COMPILE MASTER PACK (.ZIP)"));

  const computeCurrentReviewStatus = () => {
    const override = getStudioCompareOverride();
    const baseline = override ? override.snapshot : (pack.autoBaseline ?? null);
    const diff = computeStudioReviewDiff(snapshotFromStudioPack(pack), baseline);
    const total = diff.items.length;
    const reviewed = countStudioReviewedDiffItems(diff.items, false);
    return { total, unreviewed: Math.max(0, total - reviewed) };
  };

  const renderCompileSummary = (): void => {
    updateTopStatStrip();
    const s = inspectStudioPackPreCompile(pack);
    summaryHost.textContent = "";
    const profileLabel =
      s.companyFleetsCount > 0
        ? `${s.companyFleetsCount} OPERATED ${s.companyFleetsCount === 1 ? "FLEET" : "FLEETS"}${s.carrierFilter ? ` • ${s.carrierFilter}` : ""}`
        : s.carrierFilter
          ? `CARRIER ${s.carrierFilter}`
          : "NONE SELECTED";
    summaryHost.append(
      buildSummaryRow("RELEASE ARCHIVE", s.releaseFileName),
      buildSummaryRow(
        "ARCHIVE SIZE",
        `${formatArchiveMegabytes(s.totalBinaryBytes)} / 150.00 MB`
      ),
      buildSummaryRow("COMPANY PROFILE", profileLabel),
      s.etopsMode === "by_tail"
        ? buildSummaryRow(
            "FLEET ROSTER & ETOPS",
            `${s.fleetRosterCount} TAILS • ETOPS ENABLED (${s.etopsTailCount} ETOPS)`
          )
        : buildSummaryRow("TAIL ROSTER", `${s.fleetRosterCount} TAILS`),
      buildSummaryRow(
        "FOLDERS & DOCUMENTS",
        `${s.foldersCount} FOLDERS • ${s.pdfImageDocsCount} PDF / IMAGES • ${s.quickRefCardsCount} CARDS`
      ),
      buildSummaryRow("TASKS", `${s.tasksCount} TASKS`),
      buildSummaryRow(
        "CUSTOM LOTO & DOORS",
        `${s.customLotoItemsCount} CUSTOM ITEMS`
      ),
      buildSummaryRow(
        "PHONE & HTTPS LINKS",
        `${s.phoneCount} CONTACTS • ${s.linksCount} LINKS (${s.categoriesCount} CATEGORIES)`
      )
    );

    const { total, unreviewed } = computeCurrentReviewStatus();
    reviewBarHost.textContent = "";
    if (unreviewed > 0) {
      reviewBarHost.append(
        studioEl(
          "span",
          "studio-stat-readout slashed-nums",
          `${unreviewed} UNREVIEWED ${unreviewed === 1 ? "CHANGE" : "CHANGES"}`,
          "studio-publish-review-status"
        ),
        studioBtn(
          `REVIEW CHANGES (${unreviewed})`,
          "btn-secondary btn-xs slashed-nums",
          () => setStudioActiveTab("review"),
          "btn-studio-publish-review-changes"
        )
      );
    } else {
      reviewBarHost.appendChild(
        studioEl(
          "span",
          "studio-stat-readout slashed-nums",
          total > 0 ? `ALL ${total} CHANGES REVIEWED` : "NO UNPUBLISHED CHANGES",
          "studio-publish-review-status"
        )
      );
    }

    qaActionsRow.textContent = "";
    qaActionsRow.appendChild(
      studioBtn(
        "PREVIEW AS MECHANIC",
        "btn-secondary",
        () => openStudioPreviewAsMechanicModal(pack),
        "btn-studio-preview-as-mechanic"
      )
    );

    if ((pack.changelogEntries ?? []).length > 0 || (pack.knownArchiveCount ?? 0) > 0) {
      qaActionsRow.appendChild(
        studioBtn(
          "RELEASE HISTORY",
          "btn-secondary",
          () =>
            openStudioReleaseHistoryModal({
              pack,
              loadArchiveEntries: () => readStudioChangelogArchive(pack)
            }),
          "btn-studio-release-history"
        )
      );
    }

    flagsHost.textContent = "";
    for (const warn of s.warnings) {
      const flag = studioEl("div", "studio-fleet-mismatch-flag");
      flag.append(createStatusSilhouette("caution"), document.createTextNode(warn));
      flagsHost.appendChild(flag);
    }
    for (const err of s.errors) {
      const flag = studioEl("div", "studio-inline-error-flag");
      flag.append(createStatusSilhouette("warning"), document.createTextNode(err));
      flagsHost.appendChild(flag);
    }
  };

  // SECTION B: BREAKROOM ONBOARDING FLYER (2-STEP DUAL-QR FLYER)
  const flyerCol = studioEl("section", "studio-detail-pane", undefined, "studio-publish-flyer-section");
  const flyerBar = studioEl("div", "studio-detail-bar");
  flyerBar.appendChild(studioEl("h2", "studio-section-title", "BREAKROOM ONBOARDING FLYER"));

  const volatileInit = getStudioVolatileFlyerState();
  const stationHeaderInput = studioTextInput(
    "inp-studio-flyer-station-header",
    64,
    "KDFW LINE MAINTENANCE",
    volatileInit.stationHeader
  );

  const packUrlInput = studioEl("input", undefined, undefined, "inp-studio-flyer-pack-url");
  packUrlInput.type = "url";
  packUrlInput.maxLength = 512;
  packUrlInput.placeholder = "https://packs.example.com/downlock-pack.zip";
  packUrlInput.value = rawPackUrlDraft;

  const packUrlErrorEl = studioEl("div", undefined, undefined, "studio-flyer-pack-url-error");
  const packUrlHintEl = studioEl(
    "p",
    "studio-prose-sub hidden",
    "Link opens in browser—confirm mechanics can download the .zip from this page.",
    "studio-flyer-pack-url-hint"
  );

  const crewQrInput = studioTextInput("inp-studio-flyer-crew-qr", 900, "DLCREW1:...", volatileInit.crewQrPayload);
  crewQrInput.autocomplete = "off";

  const volatileNotice = studioEl("div", "studio-inline-caution-notice", undefined, "studio-flyer-volatile-notice");
  volatileNotice.append(createStatusSilhouette("caution"), document.createTextNode("NOT SAVED TO FOLDER OR .ZIP"));

  const crewQrErrorEl = studioEl("div", undefined, undefined, "studio-flyer-crew-qr-error");
  const flyerPreviewEl = studioEl("div", "studio-flyer-preview", undefined, "studio-flyer-preview");

  const flyerActions = studioEl("div", "studio-action-bar");
  const printBtn = studioBtn("PRINT FLYER", "btn-secondary", () => {
    printBreakroomOnboardingFlyer(buildCurrentFlyerModel());
  }, "btn-studio-print-flyer");
  const savePngBtn = studioBtn("", "btn-secondary btn-with-icon", () => {
    saveBreakroomFlyerPng(buildCurrentFlyerModel());
  }, "btn-studio-save-flyer-png");
  savePngBtn.append(createUiIcon("save"), document.createTextNode("SAVE FLYER PNG"));
  const copyImgBtn = studioBtn("", "btn-secondary btn-with-icon", () => {
    void copyBreakroomFlyerImage(buildCurrentFlyerModel());
  }, "btn-studio-copy-flyer-image");
  copyImgBtn.append(createUiIcon("share"), document.createTextNode("COPY QR IMAGE"));

  const buildCurrentFlyerModel = (): BreakroomFlyerRenderModel => {
    const vol = getStudioVolatileFlyerState();
    return {
      packName: pack.packName || "UNTITLED PACK",
      packId: pack.packId,
      version: pack.version.trim() || "0.0.0",
      stationHeader: vol.stationHeader,
      packUrl: validateFlyerPackDownloadUrl(rawPackUrlDraft),
      crewQr: validateVolatileFlyerCrewQr(vol.crewQrPayload)
    };
  };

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

  versionInput.addEventListener("input", () => {
    pack.version = versionInput.value.trim();
    commitStudioPackMutation({ silentRender: true });
    renderCompileSummary();
    refreshFlyerPreview();
  });

  stationHeaderInput.addEventListener("input", () => {
    setStudioVolatileFlyerStationHeader(stationHeaderInput.value);
    refreshFlyerPreview();
  });

  packUrlInput.addEventListener("input", () => {
    rawPackUrlDraft = packUrlInput.value.trim();
    const checked = validateFlyerPackDownloadUrl(rawPackUrlDraft);
    if (checked.ok) {
      if (checked.isBlank) {
        delete pack.packDownloadUrl;
      } else {
        pack.packDownloadUrl = checked.href;
      }
      commitStudioPackMutation({ silentRender: true });
      renderCompileSummary();
    }
    refreshFlyerPreview();
  });

  crewQrInput.addEventListener("input", () => {
    setStudioVolatileFlyerCrewQr(crewQrInput.value);
    refreshFlyerPreview();
  });

  compileBtn.addEventListener("click", () => {
    if (!rawPackUrlDraft || validateFlyerPackDownloadUrl(rawPackUrlDraft).ok) {
      const pre = inspectStudioPackPreCompile(pack);
      if (!pre.canCompile) {
        showToast(
          pre.errors[0] ?? "FIX VALIDATION ERRORS BEFORE COMPILING",
          "error",
          TOAST_NOTICE_MS
        );
        return;
      }
    } else {
      const badUrl = validateFlyerPackDownloadUrl(rawPackUrlDraft);
      if (!badUrl.ok) {
        showToast(badUrl.error, "error", TOAST_NOTICE_MS);
        return;
      }
    }

    compileBtn.disabled = true;
    void executeStudioMasterPackCompile(pack)
      .then((res) => {
        showToast(
          res.savedToReleases
            ? `SAVED ${res.fileName.toUpperCase()} TO RELEASES/`
            : `COMPILED ${res.fileName.toUpperCase()}`,
          "success"
        );
      })
      .catch((err: unknown) => {
        showToast(
          err instanceof Error ? err.message : "PACK COMPILE FAILED",
          "error",
          TOAST_NOTICE_MS
        );
      })
      .finally(() => {
        compileBtn.disabled = false;
      });
  });

  flyerActions.append(printBtn, savePngBtn, copyImgBtn);

  compileCol.append(
    compileBar,
    identityStrip,
    buildStudioLabeledField(
      "RELEASE NOTES",
      releaseNotesArea.id,
      releaseNotesArea
    ),
    summaryHost,
    reviewBarHost,
    qaActionsRow,
    flagsHost,
    compileBtn
  );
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

  grid.append(compileCol, flyerCol);
  paneHost.appendChild(grid);

  renderCompileSummary();
  refreshFlyerPreview();
}
