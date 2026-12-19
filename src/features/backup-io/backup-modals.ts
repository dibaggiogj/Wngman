import type { AircraftConflictResolution } from "@entities/aircraft/aircraft-restore";
import { getAllDocuments } from "@entities/docs/store";
import { getInstalledCompanyPackSummary } from "@entities/profile/company-pack-prefs";
import { getCertificationCards, isCrewUnlocked, isProfileUnlocked } from "@entities/profile/store";
import { getAllTaskTemplates, type TaskConflictResolution } from "@entities/tasks/store";
import {
  applyCompanyPackRestore,
  applyInspectedBackup,
  computeCompanyPackDiffPreview,
  exportLibraryZipArchive,
  exportUnifiedFullBackupZip,
  inspectBackupFile,
  pickLocalFile,
  type BackupRestoreOptions,
  type BackupRestoreSummary,
  type CompanyPackInstallResult,
  type CompanyPackTaskConflictResolution,
  type InspectedBackupPackage
} from "@features/backup-io/backup-io";
import {
  openInstalledCompanyPackReleaseNotesModal,
  renderCompanyPackChangelogSection
} from "@features/backup-io/pack-changelog";
import {
  getInstalledCompanyPackCounts,
  removeInstalledMasterPack
} from "@features/backup-io/pack-remove";
import { emitAppEvent } from "@shared/lib/events";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  appendNonDanglingText,
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export {
  applyInspectedBackup,
  exportLibraryZipArchive,
  exportUnifiedFullBackupZip,
  inspectBackupFile,
  openInstalledCompanyPackReleaseNotesModal,
  type BackupRestoreOptions,
  type BackupRestoreSummary,
  type InspectedBackupPackage
};

const makeModalBtn = (
  id: string | undefined,
  className: string,
  label: string,
  onClick?: () => void
): HTMLButtonElement => createDomBtn(className, label, onClick, id);

const mkSpan = (className: string, text: string): HTMLSpanElement =>
  createDomEl("span", className, text);

function mkDiv(className: string, id?: string, text?: string): HTMLDivElement {
  const d = createDomEl("div", className, undefined, id);
  if (text !== undefined) setNonDanglingText(d, text);
  return d;
}

function launchPostRestoreCrewHandoff(): void {
  if (isProfileUnlocked()) {
    emitAppEvent("navigate", { page: "lobbies" });
    emitAppEvent("open_crew_access_handoff", {});
  } else {
    showToast("COMPLETE PROFILE FIELDS TO UNLOCK CREW LOBBIES", "info");
  }
}

function openThreeChoiceConflictModal<T extends string>(cfg: {
  readonly modalId: string;
  readonly title: string;
  readonly renderMessage: (msgEl: HTMLElement) => void;
  readonly cancelId?: string;
  readonly primaryId: string;
  readonly primaryLabel: string;
  readonly primaryValue: T;
  readonly dangerId: string;
  readonly dangerLabel: string;
  readonly dangerValue: T;
}): Promise<T | "cancel"> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice: T | "cancel", closeFn?: () => void): void => {
      if (settled) return;
      settled = true;
      closeFn?.();
      resolve(choice);
    };
    openCustomModal({
      id: cfg.modalId,
      title: cfg.title,
      size: "sm",
      closeOnBackdrop: false,
      onClose: () => finish("cancel"),
      render: (bodyEl, handle) => {
        const msg = mkDiv("modal-message");
        cfg.renderMessage(msg);

        const actions = mkDiv("modal-actions");
        actions.append(
          makeModalBtn(cfg.cancelId, "btn-secondary", "CANCEL", () =>
            finish("cancel", handle.close)
          ),
          makeModalBtn(cfg.primaryId, "btn-primary", cfg.primaryLabel, () =>
            finish(cfg.primaryValue, handle.close)
          ),
          makeModalBtn(cfg.dangerId, "btn-danger", cfg.dangerLabel, () =>
            finish(cfg.dangerValue, handle.close)
          )
        );
        bodyEl.append(msg, actions);
      }
    });
  });
}

const renderConflictingTasksList =
  (lead: string, titles: readonly string[]) =>
  (msg: HTMLElement): void => {
    msg.appendChild(document.createTextNode(`${titles.length} ${lead}: `));
    appendAtomicCommaList(msg, titles.slice(0, 5));
  };

function openTaskRestoreConflictModal(
  conflictingTitles: readonly string[]
): Promise<TaskConflictResolution | "cancel"> {
  return openThreeChoiceConflictModal({
    modalId: "backup-task-conflict-modal",
    title: "MODIFIED LOCAL TASKS FOUND",
    renderMessage: renderConflictingTasksList(
      "LOCAL TASK(S) DIFFER FROM THIS BACKUP",
      conflictingTitles
    ),
    primaryId: "btn-task-conflict-keep-both",
    primaryLabel: "KEEP BOTH",
    primaryValue: "keep_both",
    dangerId: "btn-task-conflict-overwrite",
    dangerLabel: "OVERWRITE TASKS",
    dangerValue: "overwrite"
  });
}

function openAircraftRestoreConflictModal(
  conflictReasons: readonly string[]
): Promise<AircraftConflictResolution | "cancel"> {
  return openThreeChoiceConflictModal({
    modalId: "backup-aircraft-conflict-modal",
    title: "LIVE OPEN AIRCRAFT DETECTED",
    renderMessage: (msg) =>
      setNonDanglingText(
        msg,
        `${conflictReasons[0] ?? "LIVE AIRCRAFT TABS ARE OPEN"}. KEEP BOTH PRESERVES LIVE TABS; REPLACE TABS OVERWRITES OPEN TABS.`
      ),
    primaryId: "btn-ac-conflict-keep-both",
    primaryLabel: "KEEP BOTH",
    primaryValue: "keep_both",
    dangerId: "btn-ac-conflict-replace",
    dangerLabel: "REPLACE TABS",
    dangerValue: "replace_tabs"
  });
}

function openCompanyPackTaskConflictModal(
  conflictingTitles: readonly string[]
): Promise<CompanyPackTaskConflictResolution | "cancel"> {
  return openThreeChoiceConflictModal({
    modalId: "company-pack-task-conflict-modal",
    title: "MODIFIED LOCAL TASKS FOUND",
    renderMessage: renderConflictingTasksList(
      "LOCALLY EDITED TASK(S) DIFFER FROM THIS PACK",
      conflictingTitles
    ),
    cancelId: "btn-pack-task-cancel",
    primaryId: "btn-pack-task-keep-mine",
    primaryLabel: "KEEP MINE",
    primaryValue: "keep_mine",
    dangerId: "btn-pack-task-replace",
    dangerLabel: "REPLACE WITH PACK",
    dangerValue: "replace_with_pack"
  });
}

export function createInteractiveBackupRestoreOptions(): BackupRestoreOptions {
  return {
    resolveTaskConflict: openTaskRestoreConflictModal,
    resolveAircraftConflict: openAircraftRestoreConflictModal,
    resolveCompanyPackTaskConflict: openCompanyPackTaskConflictModal
  };
}

function openDamagedBackupErrorModal(errorMessage: string): void {
  openCustomModal({
    id: "backup-damaged-error-modal",
    title: "UNABLE TO READ BACKUP FILE",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const actions = mkDiv("modal-actions");
      actions.append(
        makeModalBtn(undefined, "btn-secondary", "CLOSE", handle.close),
        makeModalBtn("btn-backup-error-pick-again", "btn-primary", "PICK ANOTHER FILE", () => {
          handle.close();
          void openGuidedBackupRestoreFlow();
        })
      );
      bodyEl.append(
        mkDiv("admin-error", undefined, errorMessage),
        mkDiv(
          "modal-message sentence-case",
          undefined,
          "Pick downlock-backup.zip or a DownLock HUD workspace .json file. Nothing on this device was changed."
        ),
        actions
      );
    }
  });
}

function openSettledPreviewModal(
  id: string,
  title: string,
  renderModal: (
    bodyEl: HTMLElement,
    handle: { readonly close: () => void },
    finish: (res: BackupRestoreSummary | null, closeFn?: () => void) => void
  ) => void
): Promise<BackupRestoreSummary | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: BackupRestoreSummary | null, closeFn?: () => void): void => {
      if (settled) return;
      settled = true;
      closeFn?.();
      resolve(res);
    };
    openCustomModal({
      id,
      title,
      size: "md",
      closeOnBackdrop: false,
      onClose: () => finish(null),
      render: (bodyEl, handle) => renderModal(bodyEl, handle, finish)
    });
  });
}

function bindGuardedPrimaryPair(
  cancelBtn: HTMLButtonElement,
  primaryBtn: HTMLButtonElement,
  run: () => Promise<boolean>,
  onErr: (err: unknown) => void
): HTMLDivElement {
  const actions = mkDiv("modal-actions");
  primaryBtn.addEventListener("click", () => {
    primaryBtn.disabled = true;
    cancelBtn.disabled = true;
    void run()
      .then((keepDisabled) => {
        if (!keepDisabled) {
          primaryBtn.disabled = false;
          cancelBtn.disabled = false;
        }
      })
      .catch(onErr);
  });
  actions.append(cancelBtn, primaryBtn);
  return actions;
}

export async function openCompanyPackPreviewModal(
  pkg: InspectedBackupPackage
): Promise<BackupRestoreSummary | null> {
  if (!pkg.companyPack) return null;
  const companyPack = pkg.companyPack;
  const diff = await computeCompanyPackDiffPreview(companyPack);
  const verClean = diff.version.trim();
  const verLabel = /^[vV]/.test(verClean) ? verClean.toUpperCase() : `V${verClean.toUpperCase()}`;

  return openSettledPreviewModal(
    "company-pack-preview-modal",
    "COMPANY PACK PREVIEW",
    (bodyEl, handle, finish) => {
      const renderPreviewStage = (): void => {
        bodyEl.textContent = "";
        const headBanner = mkDiv(
          "backup-preview-summary slashed-nums",
          "company-pack-preview-header"
        );
        setTwoDisplayHeading(headBanner, diff.packName, verLabel, " • ");

        const p = diff.profilePreview;
        const fleetsLabel = p.operatedFleets.length > 0 ? p.operatedFleets.join(", ") : "NONE";
        const etopsPart =
          p.etopsMode === "by_tail"
            ? ` • ETOPS: ETOPS BY TAIL NUMBER (${p.etopsTailCount} FLAGGED)`
            : "";
        const profileBanner = mkDiv(
          "backup-preview-summary slashed-nums",
          "company-pack-preview-profile",
          `OPERATED FLEETS: ${fleetsLabel} • CARRIER FILTER: ${p.carrierDisplayLabel} • FLEET ROSTER: ${p.fleetRosterCount} ${p.fleetRosterCount === 1 ? "TAIL" : "TAILS"}${etopsPart}`
        );
        const diffBanner = mkDiv(
          "backup-preview-summary slashed-nums",
          "company-pack-preview-diff",
          `+${diff.newCount} NEW • ~${diff.updatedCount} UPDATED • -${diff.retiredCount} RETIRED COMPANY ITEMS • ${diff.personalUntouchedCount} PERSONAL ITEMS UNTOUCHED`
        );
        const fileNote = mkDiv(
          "backup-preview-file-meta slashed-nums",
          "company-pack-preview-meta",
          `FILE: ${pkg.fileName.toUpperCase()} • ${diff.activeDocsCount} DOCS • ${diff.activeTasksCount} TASKS • ${diff.activePhonesCount} PHONE • ${diff.activeLinksCount} LINKS • ${diff.activeWeatherAlertsCount} WEATHER ALERTS`
        );

        const cancelBtn = makeModalBtn("btn-company-pack-cancel", "btn-secondary", "CANCEL", () =>
          finish(null, handle.close)
        );
        const installBtn = makeModalBtn("btn-company-pack-install", "btn-primary", "INSTALL PACK");
        const actions = bindGuardedPrimaryPair(
          cancelBtn,
          installBtn,
          async () => {
            const res = await applyCompanyPackRestore(companyPack, {
              resolveCompanyPackTaskConflict: openCompanyPackTaskConflictModal
            });
            if (res.cancelled) return false;
            renderCompletionStage(res);
            return true;
          },
          (err) => {
            handle.close();
            openDamagedBackupErrorModal(
              err instanceof Error ? err.message : "COMPANY PACK INSTALL FAILED"
            );
          }
        );

        const changelogSection = renderCompanyPackChangelogSection({
          isUpdateInstall: diff.isUpdateInstall,
          installedVersion: diff.installedVersion,
          incomingVersion: diff.version,
          liveDeltaItems: diff.liveDeltaItems,
          payload: companyPack
        });

        bodyEl.append(headBanner, profileBanner);
        const orgTrustBannerText = companyPack.orgVerification?.trustBannerText ?? null;
        if (orgTrustBannerText) {
          bodyEl.appendChild(
            mkDiv(
              "backup-preview-file-meta slashed-nums",
              "company-pack-preview-org-trust",
              orgTrustBannerText
            )
          );
        }
        if (p.v2DeltaNotice) {
          bodyEl.appendChild(
            mkDiv(
              "backup-preview-file-meta slashed-nums",
              "company-pack-preview-delta",
              p.v2DeltaNotice
            )
          );
        }
        bodyEl.appendChild(diffBanner);
        if (changelogSection.childElementCount > 0) bodyEl.appendChild(changelogSection);
        bodyEl.append(fileNote, actions);
      };

      const renderCompletionStage = (res: CompanyPackInstallResult): void => {
        bodyEl.textContent = "";
        const summary: BackupRestoreSummary = {
          cancelled: false,
          docsImported: res.docsImported,
          tasksImported: res.tasksImported,
          certCardsCount: 0,
          profileUnlocked: isProfileUnlocked()
        };
        const completeBanner = mkDiv(
          "backup-complete-banner slashed-nums",
          "company-pack-complete-banner"
        );
        setTwoDisplayHeading(
          completeBanner,
          `PACK INSTALLED: ${res.packName}`,
          `+${res.newCount} NEW • ~${res.updatedCount} UPDATED • -${res.retiredCount} RETIRED`,
          " — "
        );
        const actions = mkDiv("modal-actions");
        actions.append(
          makeModalBtn("btn-company-pack-done", "btn-secondary", "DONE", () =>
            finish(summary, handle.close)
          ),
          makeModalBtn(
            "btn-company-pack-view-release-notes",
            "btn-secondary",
            "VIEW RELEASE NOTES",
            () => {
              finish(summary, handle.close);
              void openInstalledCompanyPackReleaseNotesModal(res.packId);
            }
          )
        );
        if (!isCrewUnlocked()) {
          actions.appendChild(
            makeModalBtn(
              "btn-company-pack-activate-crew",
              "btn-primary",
              "ACTIVATE CREW ACCESS",
              () => {
                finish(summary, handle.close);
                launchPostRestoreCrewHandoff();
              }
            )
          );
        }
        bodyEl.append(completeBanner, actions);
      };

      renderPreviewStage();
    }
  );
}

function openBackupPreviewModal(pkg: InspectedBackupPackage): Promise<BackupRestoreSummary | null> {
  if (pkg.kind === "company_pack_zip") {
    return openCompanyPackPreviewModal(pkg);
  }
  return openSettledPreviewModal(
    "backup-preview-modal",
    "BACKUP PREVIEW",
    (bodyEl, handle, finish) => {
      const renderPreviewStage = (): void => {
        bodyEl.textContent = "";
        const cancelBtn = makeModalBtn("btn-backup-preview-cancel", "btn-secondary", "CANCEL", () =>
          finish(null, handle.close)
        );
        const restoreBtn = makeModalBtn(
          "btn-restore-my-workspace",
          "btn-primary",
          "RESTORE MY WORKSPACE"
        );
        const actions = bindGuardedPrimaryPair(
          cancelBtn,
          restoreBtn,
          async () => {
            const res = await applyInspectedBackup(pkg, createInteractiveBackupRestoreOptions());
            if (res.cancelled) return false;
            if (isProfileUnlocked()) emitAppEvent("navigate", { page: "home" });
            renderCompletionStage(res);
            return true;
          },
          (err) => {
            handle.close();
            openDamagedBackupErrorModal(
              err instanceof Error ? err.message : "BACKUP RESTORE FAILED"
            );
          }
        );

        bodyEl.append(
          mkDiv(
            "backup-preview-summary slashed-nums",
            "backup-preview-summary",
            `PROFILE: ${pkg.profileSummary} • ${pkg.docsCount} DOCS • ${pkg.tasksCount} TASKS • ${pkg.certCardsCount} CERT CARDS`
          ),
          mkDiv(
            "backup-preview-file-meta slashed-nums",
            undefined,
            pkg.walletPhotosCount > 0
              ? `FILE: ${pkg.fileName.toUpperCase()} • INCLUDES ${pkg.walletPhotosCount} CERT WALLET PHOTO(S)`
              : `FILE: ${pkg.fileName.toUpperCase()}`
          ),
          actions
        );
      };

      const renderCompletionStage = (res: BackupRestoreSummary): void => {
        bodyEl.textContent = "";
        const completeBanner = mkDiv(
          "backup-complete-banner slashed-nums",
          "backup-restore-complete-banner"
        );
        setTwoDisplayHeading(
          completeBanner,
          "WORKSPACE RESTORED",
          `${res.docsImported} DOCS • ${res.tasksImported} TASKS • ${res.certCardsCount} CERT CARDS`,
          " — "
        );
        const actions = mkDiv("modal-actions");
        const goHomeBtn = makeModalBtn(
          "btn-post-restore-go-home",
          "btn-primary",
          isProfileUnlocked() ? "DONE — GO TO HOME" : "DONE",
          () => {
            if (isProfileUnlocked()) emitAppEvent("navigate", { page: "home" });
            finish(res, handle.close);
          }
        );
        if (!isCrewUnlocked()) {
          actions.appendChild(
            makeModalBtn(
              "btn-post-restore-crew-access",
              "btn-secondary",
              "RESTORE CREW / PASS ACCESS",
              () => {
                finish(res, handle.close);
                launchPostRestoreCrewHandoff();
              }
            )
          );
        }
        actions.appendChild(goHomeBtn);
        bodyEl.append(completeBanner, actions);
      };

      renderPreviewStage();
    }
  );
}

export async function openGuidedBackupRestoreFlow(
  accept = ".zip,.json,application/zip,application/json",
  prePickedFile?: File | null
): Promise<BackupRestoreSummary | null> {
  const file = prePickedFile !== undefined ? prePickedFile : await pickLocalFile(accept);
  if (!file) return null;
  try {
    const inspected = await inspectBackupFile(file);
    return await openBackupPreviewModal(inspected);
  } catch (err: unknown) {
    openDamagedBackupErrorModal(
      err instanceof Error ? err.message : "INVALID OR DAMAGED BACKUP FILE"
    );
    return null;
  }
}

export async function openRemoveMasterPackConfirmModal(): Promise<void> {
  const summary = getInstalledCompanyPackSummary();
  if (!summary) return;
  const counts = await getInstalledCompanyPackCounts();

  openCustomModal({
    id: "remove-master-pack-modal",
    title: "REMOVE MASTER PACK?",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const countsEl = mkDiv("backup-preview-summary slashed-nums", "remove-pack-counts-summary");
      countsEl.textContent = `${counts.docs} DOCS, ${counts.tasks} TASKS, ${counts.lotoItems} LOTO ITEMS, ${counts.contactsAndLinks} CONTACTS/LINKS, ${counts.tails} TAILS, ${counts.weatherAlerts} WEATHER ALERTS`;

      const reassureEl = mkDiv(
        "modal-message",
        "remove-pack-reassurance-copy",
        "PERSONAL ITEMS, WORK HISTORY & OPEN AIRCRAFT STAY UNTOUCHED"
      );

      const cancelBtn = makeModalBtn(
        "btn-remove-pack-cancel",
        "btn-secondary",
        "CANCEL",
        handle.close
      );
      const confirmBtn = makeModalBtn(
        "btn-remove-pack-confirm",
        "btn-primary",
        "REMOVE MASTER PACK"
      );
      const actionsEl = bindGuardedPrimaryPair(
        cancelBtn,
        confirmBtn,
        async () => {
          await removeInstalledMasterPack();
          handle.close();
          showToast("COMPANY MASTER PACK REMOVED", "info");
          return true;
        },
        (err) => {
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
          showToast(err instanceof Error ? err.message : "REMOVE MASTER PACK FAILED", "error");
        }
      );
      actionsEl.classList.add("lib-blind-reach-actions");
      bodyEl.append(countsEl, reassureEl, actionsEl);
    }
  });
}

export function openClearLocalStorageConfirmModal(options: {
  readonly onExportBackupFirst: () => Promise<void> | void;
  readonly onPurgeStorage: () => Promise<void>;
}): void {
  const certCardsCount = getCertificationCards().length;
  openCustomModal({
    id: "clear-local-storage-modal",
    title: "CLEAR LOCAL STORAGE",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const msgEl = mkDiv("modal-message");
      msgEl.appendChild(document.createTextNode("ERASE "));
      appendAtomicCommaList(msgEl, [
        "ALL LOCAL PHOTOS",
        "DOCUMENTS",
        "TASKS",
        "CERT CARDS",
        "ETOPS MEMORY",
        "AND SETTINGS"
      ]);
      appendNonDanglingText(msgEl, " ON THIS DEVICE?");

      const countsGrid = mkDiv("clear-storage-counts-grid slashed-nums");
      for (const [lbl, val] of [
        ["DOCS", String(getAllDocuments().length)],
        ["TASKS", String(getAllTaskTemplates().length)],
        ["CERT CARDS", String(certCardsCount)],
        ["CREW ACCESS", isCrewUnlocked() ? "ACTIVE" : "NONE"]
      ] as const) {
        const cell = mkDiv("clear-storage-count-box");
        cell.append(
          mkSpan(
            val === "0" || val === "NONE"
              ? "clear-storage-count-val is-zero"
              : "clear-storage-count-val",
            val
          ),
          mkSpan("clear-storage-count-lbl", lbl)
        );
        countsGrid.appendChild(cell);
      }

      const exportFirstBtn = makeModalBtn(
        "btn-clear-modal-export-first",
        "btn-secondary btn-full",
        "SAVE BACKUP (.ZIP) FIRST",
        () => {
          void options.onExportBackupFirst();
        }
      );
      const cancelBtn = makeModalBtn(
        "btn-clear-modal-cancel",
        "btn-secondary",
        "CANCEL",
        handle.close
      );
      const eraseBtn = makeModalBtn("btn-clear-modal-erase", "btn-danger", "ERASE LOCAL STORAGE");
      const actionsEl = bindGuardedPrimaryPair(
        cancelBtn,
        eraseBtn,
        async () => {
          exportFirstBtn.disabled = true;
          await options.onPurgeStorage();
          handle.close();
          showToast("LOCAL STORAGE RESET COMPLETE", "info");
          return true;
        },
        () => {
          exportFirstBtn.disabled = false;
          eraseBtn.disabled = false;
          cancelBtn.disabled = false;
        }
      );
      bodyEl.append(msgEl, countsGrid, exportFirstBtn, actionsEl);
    }
  });
}
