import type { AircraftConflictResolution } from "@entities/aircraft/aircraft-restore";
import { isCrewUnlocked, isProfileUnlocked } from "@entities/profile/store";
import type { TaskConflictResolution } from "@entities/tasks/store";
import {
  applyInspectedBackup,
  inspectBackupFile,
  pickLocalFile,
  type BackupRestoreOptions,
  type BackupRestoreSummary,
  type InspectedBackupPackage
} from "@features/backup-io/backup-io";
import { emitAppEvent } from "@shared/lib/events";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function openTaskRestoreConflictModal(
  conflictingTitles: readonly string[]
): Promise<TaskConflictResolution | "cancel"> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (
      choice: TaskConflictResolution | "cancel",
      closeFn?: () => void
    ): void => {
      if (settled) return;
      settled = true;
      closeFn?.();
      resolve(choice);
    };

    openCustomModal({
      id: "backup-task-conflict-modal",
      title: "MODIFIED LOCAL TASKS FOUND",
      size: "sm",
      closeOnBackdrop: false,
      onClose: () => finish("cancel"),
      render: (bodyEl, handle) => {
        const msg = document.createElement("div");
        msg.className = "modal-message";
        msg.appendChild(
          document.createTextNode(
            `${conflictingTitles.length} LOCAL TASK(S) DIFFER FROM THIS BACKUP: `
          )
        );
        appendAtomicCommaList(msg, conflictingTitles.slice(0, 5));

        const actions = document.createElement("div");
        actions.className = "modal-actions";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn-secondary";
        cancelBtn.textContent = "CANCEL";
        cancelBtn.addEventListener("click", () => finish("cancel", handle.close));

        const keepBothBtn = document.createElement("button");
        keepBothBtn.type = "button";
        keepBothBtn.id = "btn-task-conflict-keep-both";
        keepBothBtn.className = "btn-primary";
        keepBothBtn.textContent = "KEEP BOTH";
        keepBothBtn.addEventListener("click", () =>
          finish("keep_both", handle.close)
        );

        const overwriteBtn = document.createElement("button");
        overwriteBtn.type = "button";
        overwriteBtn.id = "btn-task-conflict-overwrite";
        overwriteBtn.className = "btn-danger";
        overwriteBtn.textContent = "OVERWRITE TASKS";
        overwriteBtn.addEventListener("click", () =>
          finish("overwrite", handle.close)
        );

        actions.append(cancelBtn, keepBothBtn, overwriteBtn);
        bodyEl.append(msg, actions);
      }
    });
  });
}

export function openAircraftRestoreConflictModal(
  conflictReasons: readonly string[]
): Promise<AircraftConflictResolution | "cancel"> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (
      choice: AircraftConflictResolution | "cancel",
      closeFn?: () => void
    ): void => {
      if (settled) return;
      settled = true;
      closeFn?.();
      resolve(choice);
    };

    openCustomModal({
      id: "backup-aircraft-conflict-modal",
      title: "LIVE OPEN AIRCRAFT DETECTED",
      size: "sm",
      closeOnBackdrop: false,
      onClose: () => finish("cancel"),
      render: (bodyEl, handle) => {
        const msg = document.createElement("div");
        msg.className = "modal-message";
        setNonDanglingText(
          msg,
          `${conflictReasons[0] ?? "LIVE AIRCRAFT TABS ARE OPEN"}. KEEP BOTH PRESERVES LIVE TABS; REPLACE TABS OVERWRITES OPEN TABS.`
        );

        const actions = document.createElement("div");
        actions.className = "modal-actions";

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn-secondary";
        cancelBtn.textContent = "CANCEL";
        cancelBtn.addEventListener("click", () => finish("cancel", handle.close));

        const keepBothBtn = document.createElement("button");
        keepBothBtn.type = "button";
        keepBothBtn.id = "btn-ac-conflict-keep-both";
        keepBothBtn.className = "btn-primary";
        keepBothBtn.textContent = "KEEP BOTH";
        keepBothBtn.addEventListener("click", () =>
          finish("keep_both", handle.close)
        );

        const replaceBtn = document.createElement("button");
        replaceBtn.type = "button";
        replaceBtn.id = "btn-ac-conflict-replace";
        replaceBtn.className = "btn-danger";
        replaceBtn.textContent = "REPLACE TABS";
        replaceBtn.addEventListener("click", () =>
          finish("replace_tabs", handle.close)
        );

        actions.append(cancelBtn, keepBothBtn, replaceBtn);
        bodyEl.append(msg, actions);
      }
    });
  });
}

export function createInteractiveBackupRestoreOptions(): BackupRestoreOptions {
  return {
    resolveTaskConflict: openTaskRestoreConflictModal,
    resolveAircraftConflict: openAircraftRestoreConflictModal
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

export function openBackupPreviewModal(
  pkg: InspectedBackupPackage
): Promise<BackupRestoreSummary | null> {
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

          const goHomeBtn = document.createElement("button");
          goHomeBtn.type = "button";
          goHomeBtn.id = "btn-post-restore-go-home";
          goHomeBtn.className = "btn-primary";
          goHomeBtn.textContent = isProfileUnlocked()
            ? "DONE — GO TO HOME"
            : "DONE";
          goHomeBtn.addEventListener("click", () => {
            if (isProfileUnlocked()) {
              emitAppEvent("navigate", { page: "home" });
            }
            finish(res, handle.close);
          });

          if (!isCrewUnlocked()) {
            const crewBtn = document.createElement("button");
            crewBtn.type = "button";
            crewBtn.id = "btn-post-restore-crew-access";
            crewBtn.className = "btn-secondary";
            crewBtn.textContent = "RESTORE CREW / PASS ACCESS";
            crewBtn.addEventListener("click", () => {
              finish(res, handle.close);
              if (isProfileUnlocked()) {
                emitAppEvent("navigate", { page: "lobbies" });
                emitAppEvent("open_crew_access_handoff", {});
              } else {
                showToast("COMPLETE PROFILE FIELDS TO UNLOCK CREW LOBBIES", "info");
              }
            });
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
