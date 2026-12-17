import {
  MAX_RELEASE_NOTES_LEN,
  snapshotFromStudioPack
} from "@pages/studio/studio-changelog";
import { openStudioReleaseHistoryModal } from "@pages/studio/studio-changes-modals";
import { computeStudioReviewDiff } from "@pages/studio/studio-diff-engine";
import { readStudioChangelogArchive } from "@pages/studio/studio-fs";
import {
  executeStudioMasterPackCompile,
  formatArchiveMegabytes,
  inspectStudioPackPreCompile
} from "@pages/studio/studio-pack-compiler";
import { openStudioPreviewAsMechanicModal } from "@pages/studio/studio-simulator-modal";
import {
  commitStudioPackMutation,
  getEffectiveStudioReviewBaseline,
  getStudioReleaseNotesDraft,
  getStudioState,
  setStudioActiveRole,
  setStudioActiveTab,
  setStudioReleaseNotesDraft,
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

export function renderStudioPackageTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statReadout: HTMLElement
): void {
  const updateTopStatStrip = (): void => {
    const summary = inspectStudioPackPreCompile(pack);
    statReadout.textContent = `PACK ID: ${pack.packId.toUpperCase()} • VERSION: ${pack.version} • CANDIDATE: ${summary.releaseFileName.toUpperCase()}`;
  };

  const packagePane = studioEl(
    "section",
    "studio-detail-pane",
    undefined,
    "studio-package-compile-section"
  );
  const headBar = studioEl("div", "studio-detail-bar");
  headBar.append(
    studioEl("h2", "studio-section-title", "PACKAGE CANDIDATE (.ZIP)"),
    studioBtn(
      "EDIT IN COMPANY PROFILE",
      "studio-inline-jump-link",
      () => setStudioActiveTab("company_profile"),
      "btn-studio-package-edit-identity"
    )
  );

  const identityStrip = studioEl("div", "studio-publish-identity-strip");
  const packNameReadoutWrap = studioEl("div", "studio-g2-readout-group");
  packNameReadoutWrap.append(
    studioEl("span", "studio-stat-readout", "PACK NAME"),
    studioEl(
      "span",
      "studio-row-primary",
      pack.packName || "UNTITLED PACK",
      "studio-package-pack-name-readout"
    )
  );
  const packIdReadoutWrap = studioEl("div", "studio-g2-readout-group");
  packIdReadoutWrap.append(
    studioEl("span", "studio-stat-readout", "PACK ID"),
    studioEl(
      "span",
      "studio-row-primary slashed-nums",
      pack.packId,
      "studio-package-pack-id-readout"
    )
  );

  const versionInput = studioTextInput(
    "inp-studio-pack-version",
    32,
    "YYYY.MM.DD",
    pack.version
  );
  identityStrip.append(
    packNameReadoutWrap,
    packIdReadoutWrap,
    buildStudioLabeledField("VERSION", versionInput.id, versionInput)
  );

  const releaseNotesArea = studioEl(
    "textarea",
    "sentence-case",
    undefined,
    "inp-studio-release-notes"
  );
  releaseNotesArea.rows = 2;
  releaseNotesArea.maxLength = MAX_RELEASE_NOTES_LEN;
  releaseNotesArea.placeholder = "1–3 LINE SUMMARY OF WHAT CHANGED FOR MECHANICS";
  releaseNotesArea.value = getStudioReleaseNotesDraft();

  const summaryHost = studioEl(
    "div",
    "studio-divided-list",
    undefined,
    "studio-compile-summary"
  );
  const deltaReadoutHost = studioEl(
    "div",
    "studio-publish-review-bar",
    undefined,
    "studio-package-delta-bar"
  );
  const qaActionsRow = studioEl(
    "div",
    "studio-action-bar",
    undefined,
    "studio-package-qa-actions"
  );
  const flagsHost = studioEl(
    "div",
    "studio-detail-pane",
    undefined,
    "studio-compile-flags"
  );
  const nextStepHost = studioEl(
    "div",
    "studio-detail-pane",
    undefined,
    "studio-package-next-step"
  );

  const compileBtn = studioEl(
    "button",
    "btn-primary btn-with-icon",
    undefined,
    "btn-studio-download-zip"
  );
  compileBtn.type = "button";
  compileBtn.append(
    createUiIcon("save"),
    document.createTextNode("COMPILE MASTER PACK (.ZIP)")
  );

  const syncCandidateStageDom = (): void => {
    const st = getStudioState();
    const isCompiledReady =
      st.pipelineStage !== "editing" && Boolean(st.compiledCandidateFileName);
    compileBtn.className = isCompiledReady
      ? "btn-secondary btn-with-icon"
      : "btn-primary btn-with-icon";

    nextStepHost.textContent = "";
    if (isCompiledReady && st.compiledCandidateFileName) {
      const strip = studioEl(
        "div",
        "studio-package-ready-strip",
        undefined,
        "studio-package-compiled-strip"
      );
      const copyCol = studioEl("div", "studio-row-stack");
      const titleRow = studioEl("div", "studio-inline-actions");
      titleRow.append(
        createStatusSilhouette("verified"),
        studioEl(
          "span",
          "studio-row-primary slashed-nums",
          `CANDIDATE READY FOR AUDIT • ${st.compiledCandidateFileName.toUpperCase()}`
        )
      );
      copyCol.append(
        titleRow,
        studioEl(
          "span",
          "studio-g2-note",
          "AUDIT IS UNLOCKED. ANY SUBSEQUENT EDIT IN CREATE WILL INVALIDATE THIS CANDIDATE AND RELOCK AUDIT."
        )
      );
      const proceedBtn = studioBtn(
        "PROCEED TO AUDIT",
        "btn-primary",
        () => {
          setStudioActiveRole("audit");
        },
        "btn-studio-proceed-to-audit"
      );
      strip.append(copyCol, proceedBtn);
      nextStepHost.appendChild(strip);
    }
  };

  const renderCompileSummary = (): void => {
    updateTopStatStrip();
    const s = inspectStudioPackPreCompile(pack);
    summaryHost.textContent = "";
    const profileLabel =
      s.companyFleetsCount > 0
        ? `${s.companyFleetsCount} OPERATED ${
            s.companyFleetsCount === 1 ? "FLEET" : "FLEETS"
          }${s.carrierFilter ? ` • ${s.carrierFilter}` : ""}`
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
      ),
      buildSummaryRow("WEATHER ALERTS", `${s.weatherAlertsCount} WEATHER ALERTS`)
    );

    const baseline = getEffectiveStudioReviewBaseline(pack);
    const diff = computeStudioReviewDiff(snapshotFromStudioPack(pack), baseline);
    deltaReadoutHost.textContent = "";
    deltaReadoutHost.appendChild(
      studioEl(
        "span",
        "studio-stat-readout slashed-nums",
        baseline
          ? `DELTA VS V${baseline.version.toUpperCase()}: +${diff.addedCount} ADDED • ~${diff.modifiedCount} MODIFIED • -${diff.retiredCount} RETIRED`
          : `INITIAL RELEASE SCOPE: +${diff.addedCount} ITEMS QUEUED FOR AUDIT`,
        "studio-package-delta-status"
      )
    );

    qaActionsRow.textContent = "";
    qaActionsRow.appendChild(
      studioBtn(
        "PREVIEW AS MECHANIC",
        "btn-secondary",
        () => openStudioPreviewAsMechanicModal(pack),
        "btn-studio-preview-as-mechanic"
      )
    );

    if (
      (pack.changelogEntries ?? []).length > 0 ||
      (pack.knownArchiveCount ?? 0) > 0
    ) {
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
      flag.append(
        createStatusSilhouette("caution"),
        document.createTextNode(warn)
      );
      flagsHost.appendChild(flag);
    }
    for (const err of s.errors) {
      const flag = studioEl("div", "studio-inline-error-flag");
      flag.append(
        createStatusSilhouette("warning"),
        document.createTextNode(err)
      );
      flagsHost.appendChild(flag);
    }

    syncCandidateStageDom();
  };

  versionInput.addEventListener("input", () => {
    pack.version = versionInput.value.trim();
    commitStudioPackMutation({ silentRender: true });
    renderCompileSummary();
  });

  releaseNotesArea.addEventListener("input", () => {
    setStudioReleaseNotesDraft(releaseNotesArea.value);
    syncCandidateStageDom();
  });

  compileBtn.addEventListener("click", () => {
    const pre = inspectStudioPackPreCompile(pack);
    if (!pre.canCompile) {
      showToast(
        pre.errors[0] ?? "FIX VALIDATION ERRORS BEFORE COMPILING",
        "error",
        TOAST_NOTICE_MS
      );
      return;
    }

    compileBtn.disabled = true;
    void executeStudioMasterPackCompile(pack)
      .then((res) => {
        showToast(
          res.savedToReleases
            ? `SAVED ${res.fileName.toUpperCase()} TO RELEASES/ — AUDIT UNLOCKED`
            : `COMPILED ${res.fileName.toUpperCase()} — AUDIT UNLOCKED`,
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

  packagePane.append(
    headBar,
    identityStrip,
    buildStudioLabeledField(
      "RELEASE NOTES",
      releaseNotesArea.id,
      releaseNotesArea
    ),
    summaryHost,
    deltaReadoutHost,
    qaActionsRow,
    flagsHost,
    compileBtn,
    nextStepHost
  );
  paneHost.appendChild(packagePane);

  renderCompileSummary();
}
