import type { AircraftConflictResolution } from "@entities/aircraft/aircraft-restore";
import { isCrewUnlocked, isProfileUnlocked } from "@entities/profile/store";
import type { TaskConflictResolution } from "@entities/tasks/store";
import {
  applyCompanyPackRestore,
  applyInspectedBackup,
  computeCompanyPackDiffPreview,
  inspectBackupFile,
  pickLocalFile,
  type BackupRestoreOptions,
  type BackupRestoreSummary,
  type CompanyPackInstallResult,
  type CompanyPackTaskConflictResolution,
  type InspectedBackupPackage
} from "@features/backup-io/backup-io";
import { emitAppEvent } from "@shared/lib/events";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export * from "@features/backup-io/backup-io";

function makeModalBtn(
  id: string | undefined,
  className: string,
  label: string,
  onClick?: () => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  if (id) btn.id = id;
  btn.className = className;
  btn.textContent = label;
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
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
        const msg = document.createElement("div");
        msg.className = "modal-message";
        cfg.renderMessage(msg);

        const actions = document.createElement("div");
        actions.className = "modal-actions";
        const mk = (id: string | undefined, cls: string, txt: string, val: T | "cancel") => {
          const b = document.createElement("button");
          b.type = "button";
          if (id) b.id = id;
          b.className = cls;
          b.textContent = txt;
          b.addEventListener("click", () => finish(val, handle.close));
          return b;
        };
        actions.append(
          mk(cfg.cancelId, "btn-secondary", "CANCEL", "cancel"),
          mk(cfg.primaryId, "btn-primary", cfg.primaryLabel, cfg.primaryValue),
          mk(cfg.dangerId, "btn-danger", cfg.dangerLabel, cfg.dangerValue)
        );
        bodyEl.append(msg, actions);
      }
    });
  });
}

export function openTaskRestoreConflictModal(
  conflictingTitles: readonly string[]
): Promise<TaskConflictResolution | "cancel"> {
  return openThreeChoiceConflictModal({
    modalId: "backup-task-conflict-modal",
    title: "MODIFIED LOCAL TASKS FOUND",
    renderMessage: (msg) => {
      msg.appendChild(
        document.createTextNode(
          `${conflictingTitles.length} LOCAL TASK(S) DIFFER FROM THIS BACKUP: `
        )
      );
      appendAtomicCommaList(msg, conflictingTitles.slice(0, 5));
    },
    primaryId: "btn-task-conflict-keep-both",
    primaryLabel: "KEEP BOTH",
    primaryValue: "keep_both",
    dangerId: "btn-task-conflict-overwrite",
    dangerLabel: "OVERWRITE TASKS",
    dangerValue: "overwrite"
  });
}

export function openAircraftRestoreConflictModal(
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

export function openCompanyPackTaskConflictModal(
  conflictingTitles: readonly string[]
): Promise<CompanyPackTaskConflictResolution | "cancel"> {
  return openThreeChoiceConflictModal({
    modalId: "company-pack-task-conflict-modal",
    title: "MODIFIED LOCAL TASKS FOUND",
    renderMessage: (msg) => {
      msg.appendChild(
        document.createTextNode(
          `${conflictingTitles.length} LOCALLY EDITED TASK(S) DIFFER FROM THIS PACK: `
        )
      );
      appendAtomicCommaList(msg, conflictingTitles.slice(0, 5));
    },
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

export function openDamagedBackupErrorModal(errorMessage: string): void {
  openCustomModal({
    id: "backup-damaged-error-modal",
    title: "UNABLE TO READ BACKUP FILE",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const errBox = document.createElement("div");
      errBox.className = "admin-error";
      setNonDanglingText(errBox, errorMessage);

      const guide = document.createElement("div");
      guide.className = "modal-message";
      setNonDanglingText(
        guide,
        "PICK DOWNLOCK-BACKUP.ZIP OR A DOWNLOCK HUD WORKSPACE .JSON FILE. NOTHING ON THIS DEVICE WAS CHANGED."
      );

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-secondary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);

      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.id = "btn-backup-error-pick-again";
      retryBtn.className = "btn-primary";
      retryBtn.textContent = "PICK ANOTHER FILE";
      retryBtn.addEventListener("click", () => {
        handle.close();
        void openGuidedBackupRestoreFlow();
      });

      actions.append(closeBtn, retryBtn);
      bodyEl.append(errBox, guide, actions);
    }
  });
}

export async function openCompanyPackPreviewModal(
  pkg: InspectedBackupPackage
): Promise<BackupRestoreSummary | null> {
  if (!pkg.companyPack) return null;
  const companyPack = pkg.companyPack;
  const diff = await computeCompanyPackDiffPreview(companyPack);
  const verClean = diff.version.trim();
  const verLabel = /^[vV]/.test(verClean) ? verClean.toUpperCase() : `V${verClean.toUpperCase()}`;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (
      res: BackupRestoreSummary | null,
      closeFn?: () => void
    ): void => {
      if (settled) return;
      settled = true;
      closeFn?.();
      resolve(res);
    };

    openCustomModal({
      id: "company-pack-preview-modal",
      title: "COMPANY PACK PREVIEW",
      size: "md",
      closeOnBackdrop: false,
      onClose: () => finish(null),
      render: (bodyEl, handle) => {
        const renderPreviewStage = (): void => {
          bodyEl.textContent = "";

          const headBanner = document.createElement("div");
          headBanner.id = "company-pack-preview-header";
          headBanner.className = "backup-preview-summary slashed-nums";
          setTwoDisplayHeading(headBanner, diff.packName, verLabel, " • ");

          const p = diff.profilePreview;
          const profileBanner = document.createElement("div");
          profileBanner.id = "company-pack-preview-profile";
          profileBanner.className = "backup-preview-summary slashed-nums";
          const fleetsLabel =
            p.operatedFleets.length > 0 ? p.operatedFleets.join(", ") : "NONE";
          const etopsLabel =
            p.etopsMode === "by_tail"
              ? `ETOPS BY TAIL NUMBER (${p.etopsTailCount} FLAGGED)`
              : "NO ETOPS";
          setNonDanglingText(
            profileBanner,
            `OPERATED FLEETS: ${fleetsLabel} • CARRIER FILTER: ${p.carrierDisplayLabel} • FLEET ROSTER: ${p.fleetRosterCount} ${p.fleetRosterCount === 1 ? "TAIL" : "TAILS"} • ETOPS: ${etopsLabel}`
          );

          const deltaBanner = document.createElement("div");
          deltaBanner.id = "company-pack-preview-delta";
          deltaBanner.className = "backup-preview-file-meta slashed-nums";
          if (p.v2DeltaNotice) {
            setNonDanglingText(deltaBanner, p.v2DeltaNotice);
          }

          const diffBanner = document.createElement("div");
          diffBanner.id = "company-pack-preview-diff";
          diffBanner.className = "backup-preview-summary slashed-nums";
          setNonDanglingText(
            diffBanner,
            `+${diff.newCount} NEW • ~${diff.updatedCount} UPDATED • -${diff.retiredCount} RETIRED COMPANY ITEMS • ${diff.personalUntouchedCount} PERSONAL ITEMS UNTOUCHED`
          );

          const fileNote = document.createElement("div");
          fileNote.id = "company-pack-preview-meta";
          fileNote.className = "backup-preview-file-meta slashed-nums";
          setNonDanglingText(
            fileNote,
            `FILE: ${pkg.fileName.toUpperCase()} • ${diff.activeDocsCount} DOCS • ${diff.activeTasksCount} TASKS • ${diff.activePhonesCount} PHONE • ${diff.activeLinksCount} LINKS`
          );

          const actions = document.createElement("div");
          actions.className = "modal-actions";
          const cancelBtn = makeModalBtn(
            "btn-company-pack-cancel",
            "btn-secondary",
            "CANCEL",
            () => finish(null, handle.close)
          );
          const installBtn = makeModalBtn(
            "btn-company-pack-install",
            "btn-primary",
            "INSTALL PACK",
            () => {
              installBtn.disabled = true;
              cancelBtn.disabled = true;
              void (async () => {
                try {
                  const res = await applyCompanyPackRestore(companyPack, {
                    resolveCompanyPackTaskConflict: openCompanyPackTaskConflictModal
                  });
                  if (res.cancelled) {
                    installBtn.disabled = false;
                    cancelBtn.disabled = false;
                    return;
                  }
                  renderCompletionStage(res);
                } catch (err: unknown) {
                  handle.close();
                  openDamagedBackupErrorModal(
                    err instanceof Error ? err.message : "COMPANY PACK INSTALL FAILED"
                  );
                }
              })();
            }
          );

          actions.append(cancelBtn, installBtn);
          bodyEl.append(headBanner, profileBanner);
          if (p.v2DeltaNotice) {
            bodyEl.appendChild(deltaBanner);
          }
          bodyEl.append(diffBanner, fileNote, actions);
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

          const completeBanner = document.createElement("div");
          completeBanner.id = "company-pack-complete-banner";
          completeBanner.className = "backup-complete-banner slashed-nums";
          setTwoDisplayHeading(
            completeBanner,
            `PACK INSTALLED: ${res.packName}`,
            `+${res.newCount} NEW • ~${res.updatedCount} UPDATED • -${res.retiredCount} RETIRED`,
            " — "
          );

          const actions = document.createElement("div");
          actions.className = "modal-actions";
          actions.appendChild(
            makeModalBtn("btn-company-pack-done", "btn-secondary", "DONE", () =>
              finish(summary, handle.close)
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
    });
  });
}

export function openBackupPreviewModal(
  pkg: InspectedBackupPackage
): Promise<BackupRestoreSummary | null> {
  if (pkg.kind === "company_pack_zip") {
    return openCompanyPackPreviewModal(pkg);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (
      res: BackupRestoreSummary | null,
      closeFn?: () => void
    ): void => {
      if (settled) return;
      settled = true;
      closeFn?.();
      resolve(res);
    };

    openCustomModal({
      id: "backup-preview-modal",
      title: "BACKUP PREVIEW",
      size: "md",
      closeOnBackdrop: false,
      onClose: () => finish(null),
      render: (bodyEl, handle) => {
        const renderPreviewStage = (): void => {
          bodyEl.innerHTML = "";

          const summaryBanner = document.createElement("div");
          summaryBanner.id = "backup-preview-summary";
          summaryBanner.className = "backup-preview-summary slashed-nums";
          setNonDanglingText(
            summaryBanner,
            `PROFILE: ${pkg.profileSummary} • ${pkg.docsCount} DOCS • ${pkg.tasksCount} TASKS • ${pkg.certCardsCount} CERT CARDS`
          );

          const fileNote = document.createElement("div");
          fileNote.className = "backup-preview-file-meta slashed-nums";
          setNonDanglingText(
            fileNote,
            pkg.walletPhotosCount > 0
              ? `FILE: ${pkg.fileName.toUpperCase()} • INCLUDES ${pkg.walletPhotosCount} CERT WALLET PHOTO(S)`
              : `FILE: ${pkg.fileName.toUpperCase()}`
          );

          const actions = document.createElement("div");
          actions.className = "modal-actions";

          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.id = "btn-backup-preview-cancel";
          cancelBtn.className = "btn-secondary";
          cancelBtn.textContent = "CANCEL";
          cancelBtn.addEventListener("click", () => finish(null, handle.close));

          const restoreBtn = document.createElement("button");
          restoreBtn.type = "button";
          restoreBtn.id = "btn-restore-my-workspace";
          restoreBtn.className = "btn-primary";
          restoreBtn.textContent = "RESTORE MY WORKSPACE";

          restoreBtn.addEventListener("click", () => {
            restoreBtn.disabled = true;
            cancelBtn.disabled = true;
            void (async () => {
              try {
                const res = await applyInspectedBackup(
                  pkg,
                  createInteractiveBackupRestoreOptions()
                );
                if (res.cancelled) {
                  restoreBtn.disabled = false;
                  cancelBtn.disabled = false;
                  return;
                }
                if (isProfileUnlocked()) {
                  emitAppEvent("navigate", { page: "home" });
                }
                renderCompletionStage(res);
              } catch (err: unknown) {
                handle.close();
                openDamagedBackupErrorModal(
                  err instanceof Error ? err.message : "BACKUP RESTORE FAILED"
                );
              }
            })();
          });

          actions.append(cancelBtn, restoreBtn);
          bodyEl.append(summaryBanner, fileNote, actions);
        };

        const renderCompletionStage = (res: BackupRestoreSummary): void => {
          bodyEl.innerHTML = "";

          const completeBanner = document.createElement("div");
          completeBanner.id = "backup-restore-complete-banner";
          completeBanner.className = "backup-complete-banner slashed-nums";
          setTwoDisplayHeading(
            completeBanner,
            "WORKSPACE RESTORED",
            `${res.docsImported} DOCS • ${res.tasksImported} TASKS • ${res.certCardsCount} CERT CARDS`,
            " — "
          );

          const actions = document.createElement("div");
          actions.className = "modal-actions";

          const goHomeBtn = makeModalBtn(
            "btn-post-restore-go-home",
            "btn-primary",
            isProfileUnlocked() ? "DONE — GO TO HOME" : "DONE",
            () => {
              if (isProfileUnlocked()) {
                emitAppEvent("navigate", { page: "home" });
              }
              finish(res, handle.close);
            }
          );

          if (!isCrewUnlocked()) {
            const crewBtn = makeModalBtn(
              "btn-post-restore-crew-access",
              "btn-secondary",
              "RESTORE CREW / PASS ACCESS",
              () => {
                finish(res, handle.close);
                launchPostRestoreCrewHandoff();
              }
            );
            actions.append(crewBtn, goHomeBtn);
          } else {
            actions.appendChild(goHomeBtn);
          }

          bodyEl.append(completeBanner, actions);
        };

        renderPreviewStage();
      }
    });
  });
}

export async function openGuidedBackupRestoreFlow(
  accept = ".zip,.json,application/zip,application/json",
  prePickedFile?: File | null
): Promise<BackupRestoreSummary | null> {
  const file =
    prePickedFile !== undefined ? prePickedFile : await pickLocalFile(accept);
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
