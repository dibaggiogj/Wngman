import { getAllDocuments } from "@entities/docs/store";
import {
  computeStorageHealthIndicator,
  formatLastBackupDaysAgo,
  getCachedStorageEnvironment,
  getStorageHealthRecord,
  probeStorageEnvironment,
  setSoftGateBypassed,
  shouldShowInstallSoftGate
} from "@entities/profile/storage-health";
import {
  getCertificationCards,
  getProfile,
  isCrewUnlocked,
  isProfileUnlocked,
  readCertificationWalletImage
} from "@entities/profile/store";
import { getAllTaskTemplates } from "@entities/tasks/store";
import {
  openInstallAppModal,
  purgeAllLocalDeviceStorage
} from "@features/device-guides/device-guides";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { formatByteSize } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  appendNonDanglingText,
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

function countConfiguredCertCards(): number {
  return getCertificationCards().filter(
    (c) => !c.isBuiltIn || Boolean(c.expDate || c.hasFront || c.hasBack)
  ).length;
}

export function openClearLocalStorageConfirmModal(options: {
  readonly onExportBackupFirst: () => Promise<void> | void;
}): void {
  const docsCount = getAllDocuments().length;
  const tasksCount = getAllTaskTemplates().length;
  const certCardsCount = countConfiguredCertCards();
  const crewActive = isCrewUnlocked();

  openCustomModal({
    id: "clear-local-storage-modal",
    title: "CLEAR LOCAL STORAGE",
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const msgEl = document.createElement("div");
      msgEl.className = "modal-message";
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

      const countsGrid = document.createElement("div");
      countsGrid.className = "clear-storage-counts-grid slashed-nums";

      const items: readonly [string, string][] = [
        ["DOCS", String(docsCount)],
        ["TASKS", String(tasksCount)],
        ["CERT CARDS", String(certCardsCount)],
        ["CREW ACCESS", crewActive ? "ACTIVE" : "NONE"]
      ];
      for (const [lbl, val] of items) {
        const cell = document.createElement("div");
        cell.className = "clear-storage-count-box";
        const valSpan = document.createElement("span");
        valSpan.className = "clear-storage-count-val";
        valSpan.textContent = val;
        const lblSpan = document.createElement("span");
        lblSpan.className = "clear-storage-count-lbl";
        lblSpan.textContent = lbl;
        cell.append(valSpan, lblSpan);
        countsGrid.appendChild(cell);
      }

      const exportFirstBtn = document.createElement("button");
      exportFirstBtn.type = "button";
      exportFirstBtn.id = "btn-clear-modal-export-first";
      exportFirstBtn.className = "btn-secondary btn-full";
      exportFirstBtn.textContent = "EXPORT FULL BACKUP FIRST";
      exportFirstBtn.addEventListener("click", () => {
        void options.onExportBackupFirst();
      });

      const actionsEl = document.createElement("div");
      actionsEl.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "btn-clear-modal-cancel";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const eraseBtn = document.createElement("button");
      eraseBtn.type = "button";
      eraseBtn.id = "btn-clear-modal-erase";
      eraseBtn.className = "btn-danger";
      eraseBtn.textContent = "ERASE LOCAL STORAGE";
      let erasing = false;
      eraseBtn.addEventListener("click", () => {
        if (erasing) return;
        erasing = true;
        eraseBtn.disabled = true;
        cancelBtn.disabled = true;
        exportFirstBtn.disabled = true;
        void (async () => {
          try {
            await purgeAllLocalDeviceStorage();
            handle.close();
            showToast("LOCAL STORAGE RESET COMPLETE", "info");
          } finally {
            erasing = false;
          }
        })();
      });

      actionsEl.append(cancelBtn, eraseBtn);
      bodyEl.append(msgEl, countsGrid, exportFirstBtn, actionsEl);
    }
  });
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

  const restoreBtn = document.createElement("button");
  restoreBtn.type = "button";
  restoreBtn.id = "btn-blank-profile-restore";
  restoreBtn.className = "btn-primary btn-full";
  restoreBtn.textContent = "RESTORE FROM BACKUP (.ZIP / .JSON)";
  restoreBtn.addEventListener("click", () => {
    void loadLazyChunk("BACKUP_RESTORE_FLOW", () =>
      import("@features/backup-io/backup-modals")
    )
      .then((m) => m.openGuidedBackupRestoreFlow())
      .catch(() => {
        showToast("BACKUP RESTORE UNAVAILABLE", "error");
      });
  });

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

  const headRow = document.createElement("div");
  headRow.className = "unified-backup-head";
  const headLbl = document.createElement("span");
  headLbl.className = "unified-backup-title";
  headLbl.textContent = "FULL BACKUP (.ZIP)";
  headRow.appendChild(headLbl);

  const certToggleRow = document.createElement("label");
  certToggleRow.className = "backup-cert-toggle-row";
  const certChk = document.createElement("input");
  certChk.type = "checkbox";
  certChk.id = "chk-backup-include-cert-photos";
  certChk.checked = false;
  const certTxt = document.createElement("span");
  certTxt.textContent = "INCLUDE CERT WALLET PHOTOS";
  certToggleRow.append(certChk, certTxt);

  const saveZipBtn = document.createElement("button");
  saveZipBtn.type = "button";
  saveZipBtn.id = "btn-save-full-backup-zip";
  saveZipBtn.className = "btn-primary btn-full slashed-nums";
  saveZipBtn.textContent = "SAVE BACKUP (.ZIP)";

  const tipEl = document.createElement("div");
  tipEl.className = "unified-backup-tip";
  setNonDanglingText(
    tipEl,
    "SAVE TO THE SAME FOLDER AND TAP REPLACE TO KEEP JUST ONE COPY."
  );

  const restoreBtn = document.createElement("button");
  restoreBtn.type = "button";
  restoreBtn.id = "btn-workspace-restore-backup";
  restoreBtn.className = "btn-secondary btn-full";
  restoreBtn.textContent = "RESTORE FROM BACKUP (.ZIP / .JSON)";
  restoreBtn.addEventListener("click", () => {
    void loadLazyChunk("BACKUP_RESTORE_FLOW", () =>
      import("@features/backup-io/backup-modals")
    )
      .then((m) => m.openGuidedBackupRestoreFlow())
      .catch(() => {
        showToast("BACKUP RESTORE UNAVAILABLE", "error");
      });
  });

  let estSeq = 0;
  const refreshEstimate = (): void => {
    estSeq += 1;
    const seq = estSeq;
    const includeCertPhotos = certChk.checked;
    void (async () => {
      let total = 16_384;
      for (const doc of getAllDocuments()) {
        total +=
          doc.kind === "card"
            ? doc.cardBody.length * 2 + 512
            : Math.max(0, doc.fileSize || 0);
      }
      if (includeCertPhotos) {
        for (const card of getProfile().certifications) {
          for (const side of ["front", "back"] as const) {
            const hasSide = side === "front" ? card.hasFront : card.hasBack;
            if (!hasSide) continue;
            const blob = await readCertificationWalletImage(card.id, side);
            if (blob) total += blob.size;
          }
        }
      }
      if (seq !== estSeq || !saveZipBtn.isConnected) return;
      saveZipBtn.textContent = `SAVE BACKUP (.ZIP • ${formatByteSize(total)})`;
    })().catch(() => {
      if (seq === estSeq) saveZipBtn.textContent = "SAVE BACKUP (.ZIP)";
    });
  };

  certChk.addEventListener("change", refreshEstimate);

  let exporting = false;
  saveZipBtn.addEventListener("click", () => {
    if (exporting) return;
    exporting = true;
    saveZipBtn.disabled = true;
    const gestureStartedAtMs = Date.now();
    void loadLazyChunk("BACKUP_EXPORT_ZIP", () =>
      import("@features/backup-io/backup-io")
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

  wrapEl.append(headRow, certToggleRow, saveZipBtn, tipEl, restoreBtn);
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
      showToast("HOLD 0.7S TO OPEN CLEAR STORAGE CONFIRMATION", "info");
    },
    onComplete: () => {
      openClearLocalStorageConfirmModal(options);
    }
  });

  return wipeBtn;
}
