import {
  computeStudioPackDiff,
  extractPass1ComparableBaselineFromZipBytes,
  MAX_RELEASE_NOTES_LEN,
  snapshotFromStudioPack
} from "@pages/studio/studio-changelog";
import {
  openStudioPackChangesModal,
  openStudioReleaseHistoryModal
} from "@pages/studio/studio-changes-modals";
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
  formatStudioSourceModeLabel,
  getStudioCompareOverride,
  getStudioReleaseNotesDraft,
  getStudioVolatileFlyerState,
  setStudioCompareOverride,
  setStudioReleaseNotesDraft,
  setStudioVolatileFlyerCrewQr,
  setStudioVolatileFlyerStationHeader,
  slugifyStudioPackId,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  studioBtn,
  studioEl
} from "@pages/studio/studio-tabs-view";
import { readBlobBytesCompat } from "@shared/lib/format";
import { pickLocalFile } from "@shared/ui/file-share";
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

  const grid = document.createElement("div");
  grid.className = "studio-publish-grid";

  // =========================================================================
  // SECTION A: COMPILE MASTER PACK (.ZIP) + PRE-PUBLISH QA & COMPARE
  // =========================================================================
  const compileCol = document.createElement("section");
  compileCol.id = "studio-publish-compile-section";
  compileCol.className = "studio-detail-pane";

  const compileBar = document.createElement("div");
  compileBar.className = "studio-detail-bar";
  const compileTitle = document.createElement("h2");
  compileTitle.className = "studio-section-title";
  compileTitle.textContent = "COMPILE MASTER PACK (.ZIP)";
  const modeMeta = document.createElement("span");
  modeMeta.className = "studio-stat-readout";
  modeMeta.textContent = formatStudioSourceModeLabel(pack.sourceMode);
  compileBar.append(compileTitle, modeMeta);

  const idVerRow = document.createElement("div");
  idVerRow.className = "studio-field-row-2";

  const packIdInput = document.createElement("input");
  packIdInput.type = "text";
  packIdInput.id = "inp-studio-pack-id";
  packIdInput.maxLength = 48;
  packIdInput.placeholder = "LINE-MAINT-PACK";
  packIdInput.value = pack.packId;

  const versionInput = document.createElement("input");
  versionInput.type = "text";
  versionInput.id = "inp-studio-pack-version";
  versionInput.maxLength = 32;
  versionInput.placeholder = "YYYY.MM.DD";
  versionInput.value = pack.version;

  idVerRow.append(
    buildStudioLabeledField("PACK ID", packIdInput.id, packIdInput),
    buildStudioLabeledField("VERSION", versionInput.id, versionInput)
  );

  const releaseNotesArea = document.createElement("textarea");
  releaseNotesArea.id = "inp-studio-release-notes";
  releaseNotesArea.rows = 2;
  releaseNotesArea.maxLength = MAX_RELEASE_NOTES_LEN;
  releaseNotesArea.className = "sentence-case";
  releaseNotesArea.placeholder =
    "OPTIONAL 1–3 LINE RELEASE SUMMARY FOR MECHANICS (WRITTEN TO CHANGELOG.JSON)";
  releaseNotesArea.value = getStudioReleaseNotesDraft();
  releaseNotesArea.addEventListener("input", () => {
    setStudioReleaseNotesDraft(releaseNotesArea.value);
  });

  const summaryHost = document.createElement("div");
  summaryHost.id = "studio-compile-summary";
  summaryHost.className = "studio-divided-list";

  const qaActionsRow = document.createElement("div");
  qaActionsRow.id = "studio-publish-qa-actions";
  qaActionsRow.className = "studio-action-bar";

  const diffBarHost = document.createElement("div");
  diffBarHost.id = "studio-publish-diff-bar";
  diffBarHost.className = "studio-publish-diff-bar";

  const flagsHost = document.createElement("div");
  flagsHost.id = "studio-compile-flags";
  flagsHost.className = "studio-detail-pane";

  const compileBtn = document.createElement("button");
  compileBtn.type = "button";
  compileBtn.id = "btn-studio-download-zip";
  compileBtn.className = "btn-primary btn-with-icon";
  compileBtn.append(
    createUiIcon("save"),
    document.createTextNode("COMPILE MASTER PACK (.ZIP)")
  );

  const computeCurrentLiveDiff = () => {
    const override = getStudioCompareOverride();
    const baseline = override ? override.snapshot : (pack.autoBaseline ?? null);
    const diff = computeStudioPackDiff(snapshotFromStudioPack(pack), baseline);
    const baselineLabel = override
      ? `VS ${override.fileName.toUpperCase()} (V${override.snapshot.version.toUpperCase()})`
      : baseline
        ? `VS V${baseline.version.toUpperCase()}`
        : "INITIAL RELEASE";
    return { diff, baselineLabel, hasOverride: Boolean(override) };
  };

  const renderCompileSummary = (): void => {
    updateTopStatStrip();
    const s = inspectStudioPackPreCompile(pack);
    summaryHost.textContent = "";
    const profileLabel =
      s.companyFleetsCount > 0
        ? `${s.companyFleetsCount} OPERATED FLEET(S)${s.carrierFilter ? ` • ${s.carrierFilter}` : ""}`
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

    const { diff, baselineLabel, hasOverride } = computeCurrentLiveDiff();
    diffBarHost.textContent = "";
    const diffText = studioEl(
      "span",
      "studio-stat-readout slashed-nums",
      `${baselineLabel}: +${diff.addedCount} NEW • ~${diff.updatedCount} UPDATED • -${diff.retiredCount} RETIRED`,
      "studio-publish-diff-summary"
    );

    const compareCluster = studioEl("div", "studio-inline-actions");
    compareCluster.appendChild(
      studioBtn(
        "COMPARE AGAINST .ZIP",
        "btn-secondary btn-xs",
        () => {
          void (async () => {
            const file = await pickLocalFile(".zip,application/zip");
            if (!file) return;
            try {
              const bytes = await readBlobBytesCompat(file);
              const pass1 = extractPass1ComparableBaselineFromZipBytes(bytes);
              setStudioCompareOverride({ fileName: file.name, snapshot: pass1.snapshot });
              showToast(`COMPARING AGAINST V${pass1.snapshot.version.toUpperCase()}`, "info");
            } catch (err: unknown) {
              showToast(
                err instanceof Error ? err.message : "INVALID BASELINE .ZIP",
                "error",
                TOAST_NOTICE_MS
              );
            }
          })();
        },
        "btn-studio-compare-zip"
      )
    );

    if (hasOverride) {
      compareCluster.appendChild(
        studioBtn(
          "RESET BASELINE",
          "btn-secondary btn-xs",
          () => setStudioCompareOverride(null),
          "btn-studio-reset-baseline"
        )
      );
    }
    diffBarHost.append(diffText, compareCluster);

    qaActionsRow.textContent = "";
    qaActionsRow.append(
      studioBtn(
        "PREVIEW AS MECHANIC",
        "btn-secondary",
        () => openStudioPreviewAsMechanicModal(pack),
        "btn-studio-preview-as-mechanic"
      ),
      studioBtn(
        "VIEW CHANGES",
        "btn-secondary",
        () => {
          const cur = computeCurrentLiveDiff();
          openStudioPackChangesModal({
            pack,
            diff: cur.diff,
            baselineLabel: cur.baselineLabel,
            releaseNotesDraft: getStudioReleaseNotesDraft()
          });
        },
        "btn-studio-view-changes"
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

  // =========================================================================
  // SECTION B: BREAKROOM ONBOARDING FLYER (2-STEP DUAL-QR FLYER)
  // =========================================================================
  const flyerCol = document.createElement("section");
  flyerCol.id = "studio-publish-flyer-section";
  flyerCol.className = "studio-detail-pane";

  const flyerBar = document.createElement("div");
  flyerBar.className = "studio-detail-bar";
  const flyerTitle = document.createElement("h2");
  flyerTitle.className = "studio-section-title";
  flyerTitle.textContent = "BREAKROOM ONBOARDING FLYER";
  flyerBar.appendChild(flyerTitle);

  const volatileInit = getStudioVolatileFlyerState();

  const stationHeaderInput = document.createElement("input");
  stationHeaderInput.type = "text";
  stationHeaderInput.id = "inp-studio-flyer-station-header";
  stationHeaderInput.maxLength = 64;
  stationHeaderInput.placeholder = "KDFW LINE MAINTENANCE";
  stationHeaderInput.value = volatileInit.stationHeader;

  const packUrlInput = document.createElement("input");
  packUrlInput.type = "url";
  packUrlInput.id = "inp-studio-flyer-pack-url";
  packUrlInput.maxLength = 512;
  packUrlInput.placeholder = "https://packs.example.com/downlock-pack.zip";
  packUrlInput.value = rawPackUrlDraft;

  const packUrlErrorEl = document.createElement("div");
  packUrlErrorEl.id = "studio-flyer-pack-url-error";

  const crewQrInput = document.createElement("input");
  crewQrInput.type = "text";
  crewQrInput.id = "inp-studio-flyer-crew-qr";
  crewQrInput.maxLength = 900;
  crewQrInput.autocomplete = "off";
  crewQrInput.placeholder = "WNGCREW2:... OR DLSPACE1:...";
  crewQrInput.value = volatileInit.crewQrPayload;

  const volatileNotice = document.createElement("div");
  volatileNotice.id = "studio-flyer-volatile-notice";
  volatileNotice.className = "studio-inline-caution-notice";
  volatileNotice.append(
    createStatusSilhouette("caution"),
    document.createTextNode("NOT SAVED TO FOLDER OR .ZIP")
  );

  const crewQrErrorEl = document.createElement("div");
  crewQrErrorEl.id = "studio-flyer-crew-qr-error";

  const flyerPreviewEl = document.createElement("div");
  flyerPreviewEl.id = "studio-flyer-preview";
  flyerPreviewEl.className = "studio-flyer-preview";

  const buildCurrentFlyerModel = (): BreakroomFlyerRenderModel => {
    const vol = getStudioVolatileFlyerState();
    return {
      packName: pack.packName,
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

    renderBreakroomFlyerPreviewDom(flyerPreviewEl, model);
  };

  packIdInput.addEventListener("change", () => {
    const slug = slugifyStudioPackId(packIdInput.value);
    packIdInput.value = slug;
    if (slug !== pack.packId) {
      pack.packId = slug;
      commitStudioPackMutation({ silentRender: true });
    }
    renderCompileSummary();
    refreshFlyerPreview();
  });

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

  const flyerActions = document.createElement("div");
  flyerActions.className = "studio-action-bar";

  const printBtn = document.createElement("button");
  printBtn.type = "button";
  printBtn.id = "btn-studio-print-flyer";
  printBtn.className = "btn-secondary";
  printBtn.textContent = "PRINT FLYER";
  printBtn.addEventListener("click", () => {
    printBreakroomOnboardingFlyer(buildCurrentFlyerModel());
  });

  const savePngBtn = document.createElement("button");
  savePngBtn.type = "button";
  savePngBtn.id = "btn-studio-save-flyer-png";
  savePngBtn.className = "btn-secondary btn-with-icon";
  savePngBtn.append(
    createUiIcon("save"),
    document.createTextNode("SAVE FLYER PNG")
  );
  savePngBtn.addEventListener("click", () => {
    saveBreakroomFlyerPng(buildCurrentFlyerModel());
  });

  const copyImgBtn = document.createElement("button");
  copyImgBtn.type = "button";
  copyImgBtn.id = "btn-studio-copy-flyer-image";
  copyImgBtn.className = "btn-secondary btn-with-icon";
  copyImgBtn.append(
    createUiIcon("share"),
    document.createTextNode("COPY QR IMAGE")
  );
  copyImgBtn.addEventListener("click", () => {
    void copyBreakroomFlyerImage(buildCurrentFlyerModel());
  });

  flyerActions.append(printBtn, savePngBtn, copyImgBtn);

  compileCol.append(
    compileBar,
    idVerRow,
    buildStudioLabeledField(
      "RELEASE NOTES (OPTIONAL)",
      releaseNotesArea.id,
      releaseNotesArea
    ),
    summaryHost,
    qaActionsRow,
    diffBarHost,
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
      "STEP 1 — MASTER PACK DOWNLOAD URL (.ZIP)",
      packUrlInput.id,
      packUrlInput
    ),
    packUrlErrorEl,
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
