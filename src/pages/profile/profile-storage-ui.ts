import {
  getInstalledCompanyPackSummary,
  onCompanyPackPrefsChange
} from "@entities/profile/company-pack-prefs";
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
import {
  openInstallAppModal,
  purgeAllLocalDeviceStorage
} from "@features/device-guides/device-guides";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { pickLocalFile } from "@shared/ui/file-share";
import { bindHoldAction } from "@shared/ui/hold-action";
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function mkProfEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (id) n.id = id;
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

export function mkProfBtn(
  className: string,
  label: string,
  onClick?: () => void,
  id?: string
): HTMLButtonElement {
  const b = mkProfEl("button", className, label || undefined, id);
  b.type = "button";
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

const loadBackupModals = (tag: string) =>
  loadLazyChunk(tag, () => import("@features/backup-io/backup-modals"));

export function launchProfileFileRestore(
  accept = ".zip,.json,application/zip,application/json",
  errMsg = "BACKUP RESTORE UNAVAILABLE"
): void {
  void (async () => {
    const file = await pickLocalFile(accept);
    if (!file) return;
    try {
      const m = await loadBackupModals("BACKUP_RESTORE_FLOW");
      await m.openGuidedBackupRestoreFlow(accept, file);
    } catch {
      showToast(errMsg, "error");
    }
  })();
}

export function createInstallSoftGateCard(options: {
  readonly onFocusFirstInput?: () => void;
}): {
  readonly rootEl: HTMLElement;
  readonly refresh: () => void;
} {
  const rootEl = mkProfEl(
    "div",
    "card profile-soft-gate-card hidden",
    undefined,
    "profile-install-soft-gate"
  );
  const privateWarnEl = mkProfEl(
    "div",
    "profile-private-session-banner hidden",
    undefined,
    "profile-private-session-warning"
  );
  privateWarnEl.setAttribute("role", "alert");
  setNonDanglingText(
    privateWarnEl,
    "TEMPORARY / PRIVATE SESSION — PRIVATE TABS WIPE LOCAL PHOTOS, PDFS, AND SETTINGS WHEN CLOSED. SWITCH TO A NORMAL WINDOW OR INSTALL BEFORE SETUP."
  );

  const gateBox = mkProfEl("div", "profile-soft-gate-body");
  const headRow = mkProfEl("div", "profile-soft-gate-head");
  const titleEl = mkProfEl("h2");
  setTwoDisplayHeading(titleEl, "INSTALL FULL SCREEN APP FIRST", "DOWNLOCK HUD", " — ");
  headRow.append(createUiIcon("save"), titleEl);

  const copyEl = mkProfEl("div", "profile-soft-gate-copy", undefined, "profile-soft-gate-copy");
  const actionsEl = mkProfEl("div", "profile-soft-gate-actions");
  const installBtn = mkProfBtn(
    "btn-primary btn-full",
    "INSTALL FULL SCREEN APP",
    openInstallAppModal,
    "btn-soft-gate-install"
  );
  const bypassBtn = mkProfBtn(
    "btn-secondary btn-full",
    "",
    () => {
      void setSoftGateBypassed(true).then(() => options.onFocusFirstInput?.());
    },
    "btn-soft-gate-bypass"
  );
  setNonDanglingText(bypassBtn, "COMPANY IPAD BLOCKS INSTALL? CONTINUE IN BROWSER TAB");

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
    setNonDanglingText(
      copyEl,
      isApple && env.browser !== "safari"
        ? "OPEN IN SAFARI TO INSTALL — APPLE WIPES UNINSTALLED BROWSER TABS AFTER 7 DAYS IDLE. OPEN DOWNLOCKHUD.APP IN SAFARI AND TAP SHARE -> ADD TO HOME SCREEN FIRST."
        : isApple
          ? "APPLE SAFARI WIPES UNINSTALLED BROWSER TABS AFTER 7 DAYS OF INACTIVITY. ADD DOWNLOCK HUD TO YOUR HOME SCREEN FIRST FOR PROTECTED OFFLINE STORAGE."
          : env.browser === "samsung"
            ? "INSTALL DOWNLOCK HUD FROM SAMSUNG INTERNET (MENU -> ADD PAGE TO -> HOME SCREEN) FOR A SINGLE APP ICON AND PROTECTED OFFLINE STORAGE."
            : "INSTALL DOWNLOCK HUD TO YOUR HOME SCREEN FOR A SINGLE FULL-SCREEN APP ICON AND PROTECTED OFFLINE STORAGE."
    );
  };

  return { rootEl, refresh };
}

export function createStorageHealthIndicatorEl(): {
  readonly lineEl: HTMLElement;
  readonly refresh: (probeAsync?: boolean) => void;
} {
  const lineEl = mkProfEl(
    "div",
    "storage-health-line tone-neutral",
    undefined,
    "profile-storage-health-line"
  );
  lineEl.setAttribute("role", "status");

  const leadWrap = mkProfEl("div", "storage-health-lead");
  const labelEl = mkProfEl("span", "storage-health-status");
  leadWrap.append(createUiIcon("save"), labelEl);

  const metaEl = mkProfEl("span", "storage-health-meta slashed-nums");
  lineEl.append(leadWrap, metaEl);

  const applySnapshot = (): void => {
    const env = getCachedStorageEnvironment();
    const rec = getStorageHealthRecord();
    const ind = computeStorageHealthIndicator(env, rec);

    lineEl.className = `storage-health-line tone-${ind.tone}`;
    lineEl.dataset.healthTone = ind.tone;
    setNonDanglingText(labelEl, ind.label);

    const parts: string[] = [];
    if (env.usedMb !== "UNKNOWN") parts.push(`${env.usedMb} MB`);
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

  return {
    lineEl,
    refresh: (probeAsync = false) => {
      applySnapshot();
      if (probeAsync) {
        void probeStorageEnvironment().then(() => {
          if (lineEl.isConnected) applySnapshot();
        });
      }
    }
  };
}

export function createBlankProfileQuickRestoreCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
} {
  const cardEl = mkProfEl(
    "div",
    "card profile-quick-restore-card hidden",
    undefined,
    "profile-quick-restore-card"
  );
  const head = mkProfEl("h2");
  setTwoDisplayHeading(head, "ALREADY HAVE A BACKUP?", "1-TAP RESTORE", " — ");

  const stepsEl = mkProfEl("div", "guide-steps-list");
  for (const [idx, stepText] of [
    [1, "TAP RESTORE FROM BACKUP BELOW"],
    [2, "PICK DOWNLOCK-BACKUP.ZIP FROM FILES"],
    [3, "EVERYTHING LOADS AUTOMATICALLY"]
  ] as const) {
    const row = mkProfEl("div", "guide-step");
    const copy = mkProfEl("span");
    setNonDanglingText(copy, stepText);
    row.append(mkProfEl("span", "guide-step-num slashed-nums", String(idx)), copy);
    stepsEl.appendChild(row);
  }

  cardEl.append(
    head,
    stepsEl,
    mkProfBtn(
      "btn-primary btn-full",
      "RESTORE FROM BACKUP (.ZIP)",
      () => launchProfileFileRestore(),
      "btn-blank-profile-restore"
    )
  );
  return {
    cardEl,
    refresh: () => cardEl.classList.toggle("hidden", isProfileUnlocked())
  };
}

export function createUnifiedWorkspaceBackupControls(): {
  readonly wrapEl: HTMLElement;
  readonly refreshEstimate: () => void;
} {
  const wrapEl = mkProfEl("div", "unified-backup-box");
  const certToggleRow = mkProfEl("label", "backup-cert-toggle-row");
  const certChk = mkProfEl("input", undefined, undefined, "chk-backup-include-cert-photos");
  certChk.type = "checkbox";
  certChk.checked = false;
  certToggleRow.append(certChk, mkProfEl("span", undefined, "INCLUDE CERT WALLET PHOTOS"));

  const backupPair = mkProfEl("div", "profile-action-pair");
  const saveZipBtn = mkProfBtn("btn-primary", "SAVE BACKUP (.ZIP)", undefined, "btn-save-full-backup-zip");
  const restoreBtn = mkProfBtn(
    "btn-secondary",
    "RESTORE FROM BACKUP (.ZIP)",
    () => launchProfileFileRestore(),
    "btn-workspace-restore-backup"
  );
  backupPair.append(saveZipBtn, restoreBtn);

  const tipEl = mkProfEl("div", "unified-backup-tip");
  setNonDanglingText(tipEl, "SAVE TO THE SAME FOLDER AND TAP REPLACE TO KEEP JUST ONE COPY.");

  let exporting = false;
  saveZipBtn.addEventListener("click", () => {
    if (exporting) return;
    exporting = true;
    saveZipBtn.disabled = true;
    const gestureStartedAtMs = Date.now();
    void loadBackupModals("BACKUP_EXPORT_ZIP")
      .then((m) =>
        m.exportUnifiedFullBackupZip({
          includeCertPhotos: certChk.checked,
          gestureStartedAtMs
        })
      )
      .catch(() => showToast("BACKUP EXPORT UNAVAILABLE", "error"))
      .finally(() => {
        exporting = false;
        saveZipBtn.disabled = false;
      });
  });

  wrapEl.append(certToggleRow, backupPair, tipEl);
  return { wrapEl, refreshEstimate: () => {} };
}

function createHoldBtn(
  id: string,
  cls: string,
  aria: string,
  label: string,
  fillCls: string,
  shortMsg: string,
  onComplete: () => void
): HTMLButtonElement {
  const btn = mkProfBtn(`${cls} btn-full clear-storage-hold-btn`, "", undefined, id);
  btn.setAttribute("aria-label", aria);
  const fillEl = mkProfEl("span", fillCls);
  fillEl.setAttribute("aria-hidden", "true");
  btn.append(fillEl, mkProfEl("span", "clear-storage-hold-label", label));
  bindHoldAction({
    button: btn,
    holdMs: HOLD_CONFIRM_MS,
    fillEl,
    onShortRelease: () => showToast(shortMsg, "info"),
    onComplete
  });
  return btn;
}

export function createHardenedClearStorageButton(options: {
  readonly onExportBackupFirst: () => Promise<void> | void;
}): DocumentFragment {
  const frag = document.createDocumentFragment();
  const removePackBlockEl = mkProfEl(
    "div",
    "profile-remove-pack-block hidden",
    undefined,
    "profile-remove-pack-block"
  );
  const summaryLineEl = mkProfEl(
    "div",
    "work-tips-label slashed-nums sentence-case",
    undefined,
    "profile-installed-pack-summary"
  );
  const removePackBtn = createHoldBtn(
    "btn-remove-master-pack",
    "btn-secondary",
    "REMOVE MASTER PACK",
    "REMOVE MASTER PACK",
    "clear-storage-hold-fill is-neutral",
    "PRESS & HOLD TO REMOVE",
    () => {
      void loadBackupModals("REMOVE_MASTER_PACK_MODAL")
        .then((m) => m.openRemoveMasterPackConfirmModal())
        .catch(() => showToast("REMOVE MASTER PACK UNAVAILABLE", "error"));
    }
  );
  removePackBlockEl.append(summaryLineEl, removePackBtn);

  const syncRemovePackBlock = (): void => {
    const summary = getInstalledCompanyPackSummary();
    removePackBlockEl.classList.toggle("hidden", !summary);
    summaryLineEl.textContent = summary
      ? `INSTALLED PACK: ${summary.packName.toUpperCase()} • v${summary.version.replace(/^[vV]/, "") || "1.0"}`
      : "";
  };
  syncRemovePackBlock();
  onCompanyPackPrefsChange(syncRemovePackBlock);
  onAppEvent("library_changed", syncRemovePackBlock);

  const wipeBtn = createHoldBtn(
    "btn-clear-storage",
    "btn-danger",
    "PRESS & HOLD TO CLEAR LOCAL STORAGE",
    "PRESS & HOLD TO CLEAR STORAGE",
    "clear-storage-hold-fill",
    "PRESS & HOLD TO CLEAR STORAGE",
    () => {
      void loadBackupModals("CLEAR_STORAGE_MODAL")
        .then((m) =>
          m.openClearLocalStorageConfirmModal({
            onExportBackupFirst: options.onExportBackupFirst,
            onPurgeStorage: purgeAllLocalDeviceStorage
          })
        )
        .catch(() => showToast("CLEAR STORAGE UNAVAILABLE", "error"));
    }
  );

  frag.append(removePackBlockEl, wipeBtn);
  return frag;
}
