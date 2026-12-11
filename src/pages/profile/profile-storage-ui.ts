import {
  computeStorageHealthIndicator,
  formatLastBackupDaysAgo,
  getCachedStorageEnvironment,
  getStorageHealthRecord,
  probeStorageEnvironment,
  setSoftGateBypassed,
  shouldShowInstallSoftGate
} from "@entities/profile/storage-health";
import { isProfileUnlocked } from "@entities/profile/store";
import { openInstallAppModal } from "@features/device-guides/device-guides";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { pickLocalFile } from "@shared/ui/file-share";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function createInstallSoftGateCard(options: {
  readonly onFocusFirstInput?: () => void;
}): {
  readonly rootEl: HTMLElement;
  readonly refresh: () => void;
} {
  const rootEl = document.createElement("div");
  rootEl.id = "profile-install-soft-gate";
  rootEl.className = "card profile-soft-gate-card hidden";

  const privateWarnEl = document.createElement("div");
  privateWarnEl.id = "profile-private-session-warning";
  privateWarnEl.className = "profile-private-session-banner hidden";
  privateWarnEl.setAttribute("role", "alert");
  setNonDanglingText(
    privateWarnEl,
    "TEMPORARY / PRIVATE SESSION — PRIVATE TABS WIPE LOCAL PHOTOS, PDFS, AND SETTINGS WHEN CLOSED. SWITCH TO A NORMAL WINDOW OR INSTALL BEFORE SETUP."
  );

  const gateBox = document.createElement("div");
  gateBox.className = "profile-soft-gate-body";

  const headRow = document.createElement("div");
  headRow.className = "profile-soft-gate-head";
  const headIcon = createUiIcon("save");
  const titleEl = document.createElement("h2");
  setTwoDisplayHeading(
    titleEl,
    "INSTALL FULL SCREEN APP FIRST",
    "DOWNLOCK HUD",
    " — "
  );
  headRow.append(headIcon, titleEl);

  const copyEl = document.createElement("div");
  copyEl.id = "profile-soft-gate-copy";
  copyEl.className = "profile-soft-gate-copy";

  const actionsEl = document.createElement("div");
  actionsEl.className = "profile-soft-gate-actions";

  const installBtn = document.createElement("button");
  installBtn.type = "button";
  installBtn.id = "btn-soft-gate-install";
  installBtn.className = "btn-primary btn-full";
  installBtn.textContent = "INSTALL FULL SCREEN APP";
  installBtn.addEventListener("click", openInstallAppModal);

  const bypassBtn = document.createElement("button");
  bypassBtn.type = "button";
  bypassBtn.id = "btn-soft-gate-bypass";
  bypassBtn.className = "btn-secondary btn-full";
  setNonDanglingText(
    bypassBtn,
    "COMPANY IPAD BLOCKS INSTALL? CONTINUE IN BROWSER TAB"
  );
  bypassBtn.addEventListener("click", () => {
    void setSoftGateBypassed(true).then(() => {
      options.onFocusFirstInput?.();
    });
  });

  actionsEl.append(installBtn, bypassBtn);
  gateBox.append(headRow, copyEl, actionsEl);
  rootEl.append(privateWarnEl, gateBox);

  const refresh = (): void => {
    const env = getCachedStorageEnvironment();
    const showSoftGate = shouldShowInstallSoftGate(env);
    const showPrivateOnSetup = env.isLikelyPrivateMode && !isProfileUnlocked();

    privateWarnEl.classList.toggle("hidden", !showPrivateOnSetup);
    gateBox.classList.toggle("hidden", !showSoftGate);
    rootEl.classList.toggle("hidden", !showSoftGate && !showPrivateOnSetup);

    if (!showSoftGate) return;

    const isApple = env.platform.isIos || env.platform.isIpad;
    if (isApple && env.browser !== "safari") {
      setNonDanglingText(
        copyEl,
        "OPEN IN SAFARI TO INSTALL — APPLE WIPES UNINSTALLED BROWSER TABS AFTER 7 DAYS IDLE. OPEN DOWNLOCKHUD.APP IN SAFARI AND TAP SHARE -> ADD TO HOME SCREEN FIRST."
      );
    } else if (isApple) {
      setNonDanglingText(
        copyEl,
        "APPLE SAFARI WIPES UNINSTALLED BROWSER TABS AFTER 7 DAYS OF INACTIVITY. ADD DOWNLOCK HUD TO YOUR HOME SCREEN FIRST FOR PROTECTED OFFLINE STORAGE."
      );
    } else if (env.browser === "samsung") {
      setNonDanglingText(
        copyEl,
        "INSTALL DOWNLOCK HUD FROM SAMSUNG INTERNET (MENU -> ADD PAGE TO -> HOME SCREEN) FOR A SINGLE APP ICON AND PROTECTED OFFLINE STORAGE."
      );
    } else {
      setNonDanglingText(
        copyEl,
        "INSTALL DOWNLOCK HUD TO YOUR HOME SCREEN FOR A SINGLE FULL-SCREEN APP ICON AND PROTECTED OFFLINE STORAGE."
      );
    }
  };

  return { rootEl, refresh };
}

export function createStorageHealthIndicatorEl(): {
  readonly lineEl: HTMLElement;
  readonly refresh: (probeAsync?: boolean) => void;
} {
  const lineEl = document.createElement("div");
  lineEl.id = "profile-storage-health-line";
  lineEl.className = "storage-health-line tone-neutral";
  lineEl.setAttribute("role", "status");

  const leadWrap = document.createElement("div");
  leadWrap.className = "storage-health-lead";
  const iconEl = createUiIcon("save");
  const labelEl = document.createElement("span");
  labelEl.className = "storage-health-status";
  leadWrap.append(iconEl, labelEl);

  const metaEl = document.createElement("span");
  metaEl.className = "storage-health-meta slashed-nums";

  lineEl.append(leadWrap, metaEl);

  const applySnapshot = (): void => {
    const env = getCachedStorageEnvironment();
    const rec = getStorageHealthRecord();
    const ind = computeStorageHealthIndicator(env, rec);

    lineEl.className = `storage-health-line tone-${ind.tone}`;
    lineEl.dataset.healthTone = ind.tone;
    setNonDanglingText(labelEl, ind.label);

    const parts: string[] = [];
    if (env.usedMb !== "UNKNOWN") {
      parts.push(`${env.usedMb} MB`);
    }
    const backupDays = formatLastBackupDaysAgo(rec.lastBackupAt);
    parts.push(
      backupDays === "NEVER"
        ? "NO BACKUP YET"
        : backupDays === "0"
          ? "BACKUP TODAY"
          : `BACKUP ${backupDays}D AGO`
    );
    metaEl.textContent = parts.join(" • ");
    lineEl.title = ind.detail;
  };

  const refresh = (probeAsync = false): void => {
    applySnapshot();
    if (probeAsync) {
      void probeStorageEnvironment().then(() => {
        if (lineEl.isConnected) applySnapshot();
      });
    }
  };

  return { lineEl, refresh };
}

export function createBlankProfileQuickRestoreCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
} {
  const cardEl = document.createElement("div");
  cardEl.id = "profile-quick-restore-card";
  cardEl.className = "card profile-quick-restore-card hidden";

  const head = document.createElement("h2");
  setTwoDisplayHeading(
    head,
    "ALREADY HAVE A BACKUP?",
    "1-TAP RESTORE",
    " — "
  );

  const stepsEl = document.createElement("div");
  stepsEl.className = "guide-steps-list";
  for (const [idx, stepText] of [
    [1, "TAP RESTORE FROM BACKUP BELOW"],
    [2, "PICK DOWNLOCK-BACKUP.ZIP FROM FILES"],
    [3, "EVERYTHING LOADS AUTOMATICALLY"]
  ] as const) {
    const row = document.createElement("div");
    row.className = "guide-step";
    const num = document.createElement("span");
    num.className = "guide-step-num slashed-nums";
    num.textContent = String(idx);
    const copy = document.createElement("span");
    setNonDanglingText(copy, stepText);
    row.append(num, copy);
    stepsEl.appendChild(row);
  }

  const launchDirectFileRestore = (): void => {
    void (async () => {
      const file = await pickLocalFile(
        ".zip,.json,application/zip,application/json"
      );
      if (!file) return;
      try {
        const m = await loadLazyChunk("BACKUP_RESTORE_FLOW", () =>
          import("@features/backup-io/backup-modals")
        );
        await m.openGuidedBackupRestoreFlow(undefined, file);
      } catch {
        showToast("BACKUP RESTORE UNAVAILABLE", "error");
      }
    })();
  };

  const restoreBtn = document.createElement("button");
  restoreBtn.type = "button";
  restoreBtn.id = "btn-blank-profile-restore";
  restoreBtn.className = "btn-primary btn-full";
  restoreBtn.textContent = "RESTORE FROM BACKUP (.ZIP)";
  restoreBtn.addEventListener("click", launchDirectFileRestore);

  cardEl.append(head, stepsEl, restoreBtn);

  const refresh = (): void => {
    cardEl.classList.toggle("hidden", isProfileUnlocked());
  };

  return { cardEl, refresh };
}

export function createUnifiedWorkspaceBackupControls(): {
  readonly wrapEl: HTMLElement;
  readonly refreshEstimate: () => void;
} {
  const wrapEl = document.createElement("div");
  wrapEl.className = "unified-backup-box";

  const certToggleRow = document.createElement("label");
  certToggleRow.className = "backup-cert-toggle-row";
  const certChk = document.createElement("input");
  certChk.type = "checkbox";
  certChk.id = "chk-backup-include-cert-photos";
  certChk.checked = false;
  const certTxt = document.createElement("span");
  certTxt.textContent = "INCLUDE CERT WALLET PHOTOS";
  certToggleRow.append(certChk, certTxt);

  const backupPair = document.createElement("div");
  backupPair.className = "profile-action-pair";

  const saveZipBtn = document.createElement("button");
  saveZipBtn.type = "button";
  saveZipBtn.id = "btn-save-full-backup-zip";
  saveZipBtn.className = "btn-primary";
  saveZipBtn.textContent = "SAVE BACKUP (.ZIP)";

  const restoreBtn = document.createElement("button");
  restoreBtn.type = "button";
  restoreBtn.id = "btn-workspace-restore-backup";
  restoreBtn.className = "btn-secondary";
  restoreBtn.textContent = "RESTORE FROM BACKUP (.ZIP)";
  restoreBtn.addEventListener("click", () => {
    void (async () => {
      const file = await pickLocalFile(
        ".zip,.json,application/zip,application/json"
      );
      if (!file) return;
      try {
        const m = await loadLazyChunk("BACKUP_RESTORE_FLOW", () =>
          import("@features/backup-io/backup-modals")
        );
        await m.openGuidedBackupRestoreFlow(undefined, file);
      } catch {
        showToast("BACKUP RESTORE UNAVAILABLE", "error");
      }
    })();
  });

  backupPair.append(saveZipBtn, restoreBtn);

  const tipEl = document.createElement("div");
  tipEl.className = "unified-backup-tip";
  setNonDanglingText(
    tipEl,
    "SAVE TO THE SAME FOLDER AND TAP REPLACE TO KEEP JUST ONE COPY."
  );

  const refreshEstimate = (): void => {
    saveZipBtn.textContent = "SAVE BACKUP (.ZIP)";
  };

  let exporting = false;
  saveZipBtn.addEventListener("click", () => {
    if (exporting) return;
    exporting = true;
    saveZipBtn.disabled = true;
    const gestureStartedAtMs = Date.now();
    void loadLazyChunk("BACKUP_EXPORT_ZIP", () =>
      import("@features/backup-io/backup-modals")
    )
      .then((m) =>
        m.exportUnifiedFullBackupZip({
          includeCertPhotos: certChk.checked,
          gestureStartedAtMs
        })
      )
      .catch(() => {
        showToast("BACKUP EXPORT UNAVAILABLE", "error");
      })
      .finally(() => {
        exporting = false;
        saveZipBtn.disabled = false;
      });
  });

  wrapEl.append(certToggleRow, backupPair, tipEl);
  return { wrapEl, refreshEstimate };
}

export function createHardenedClearStorageButton(options: {
  readonly onExportBackupFirst: () => Promise<void> | void;
}): HTMLButtonElement {
  const wipeBtn = document.createElement("button");
  wipeBtn.type = "button";
  wipeBtn.id = "btn-clear-storage";
  wipeBtn.className = "btn-danger btn-full clear-storage-hold-btn";
  wipeBtn.setAttribute("aria-label", "PRESS & HOLD TO CLEAR LOCAL STORAGE");

  const fillEl = document.createElement("span");
  fillEl.className = "clear-storage-hold-fill";
  fillEl.setAttribute("aria-hidden", "true");

  const labelEl = document.createElement("span");
  labelEl.className = "clear-storage-hold-label";
  labelEl.textContent = "PRESS & HOLD TO CLEAR STORAGE";

  wipeBtn.append(fillEl, labelEl);

  bindHoldAction({
    button: wipeBtn,
    holdMs: HOLD_CONFIRM_MS,
    fillEl,
    onShortRelease: () => {
      showToast("PRESS & HOLD TO CLEAR STORAGE", "info");
    },
    onComplete: () => {
      void loadLazyChunk("CLEAR_STORAGE_MODAL", () =>
        import("@pages/profile/profile-clear-modal")
      )
        .then((m) => m.openClearLocalStorageConfirmModal(options))
        .catch(() => showToast("CLEAR STORAGE UNAVAILABLE", "error"));
    }
  });

  return wipeBtn;
}
