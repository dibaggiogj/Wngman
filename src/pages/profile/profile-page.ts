import {
  getHomeStation3,
  getProfile,
  isIdentityComplete,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import {
  getWorkScreenTipsMode,
  onWorkScreenTipsChange,
  setWorkScreenTipsMode
} from "@entities/profile/work-tips";
import {
  openInstallAppModal,
  openPrivacyAndArchitectureModal,
  openSplitScreenGuideModal
} from "@features/device-guides/device-guides";
import {
  isAdminSessionUnlocked,
  openOwnerUnlockModal
} from "@pages/admin/admin-auth";
import { createCollapsibleProfileCard } from "@pages/profile/profile-card-lock";
import { createCertificationsCard } from "@pages/profile/profile-certifications-card";
import {
  createPermissionsCard,
  createWorkHistoryCard
} from "@pages/profile/profile-device-history";
import { createMyFleetsCard } from "@pages/profile/profile-sections";
import {
  createBlankProfileQuickRestoreCard,
  createHardenedClearStorageButton,
  createInstallSoftGateCard,
  createStorageHealthIndicatorEl,
  createUnifiedWorkspaceBackupControls
} from "@pages/profile/profile-storage-ui";
import {
  APP_BUILD_DATE,
  APP_VERSION,
  COMMON_STATIONS_3,
  LIMITS
} from "@shared/config/constants";
import { copyDiagnosticsToClipboard } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { detectDevicePlatform, normalizeStation3 } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { pickLocalFile } from "@shared/ui/file-share";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export function mountProfilePage(container: HTMLElement): void {
  container.innerHTML = "";

  // 1. Mandatory 4-Item Unlock Gate Banner (2-line dash-free on mobile portrait when unlocked)
  const gateBanner = document.createElement("div");
  gateBanner.className = "profile-gate-banner";
  const gateLine1 = document.createElement("span");
  gateLine1.className = "profile-gate-line1";
  const gateSep = document.createElement("span");
  gateSep.className = "profile-gate-sep hidden";
  gateSep.textContent = " — ";
  const gateLine2 = document.createElement("span");
  gateLine2.className = "profile-gate-line2 hidden";
  gateBanner.append(gateLine1, gateSep, gateLine2);

  // 2. Mechanic Identity & Station Card (Collapsible + 1.5s Padlock)
  const idShell = createCollapsibleProfileCard({
    cardId: "identity",
    title: "MECHANIC IDENTITY & STATION",
    titlePrimary: "MECHANIC IDENTITY",
    titleSecondary: "STATION",
    titleConnector: " & ",
    canLock: () =>
      isIdentityComplete(getProfile())
        ? { ok: true }
        : {
            ok: false,
            error: "COMPLETE LAST NAME, INITIAL & STATION BEFORE LOCKING"
          }
  });

  const nameRow = document.createElement("div");
  nameRow.className = "profile-name-row";

  const lastGroup = document.createElement("div");
  lastGroup.className = "field-group";
  const lastLbl = document.createElement("label");
  lastLbl.htmlFor = "prof-last-name";
  lastLbl.textContent = "LAST NAME";
  const lastInput = document.createElement("input");
  lastInput.type = "text";
  lastInput.id = "prof-last-name";
  lastInput.placeholder = "E.G., SMITH";
  lastInput.maxLength = 32;
  lastInput.autocomplete = "off";
  lastInput.setAttribute("autocorrect", "off");
  lastInput.setAttribute("autocapitalize", "characters");
  lastInput.setAttribute("enterkeyhint", "next");
  lastGroup.append(lastLbl, lastInput);

  const initGroup = document.createElement("div");
  initGroup.className = "field-group";
  const initLbl = document.createElement("label");
  initLbl.htmlFor = "prof-first-initial";
  initLbl.textContent = "INITIAL";
  const initInput = document.createElement("input");
  initInput.type = "text";
  initInput.id = "prof-first-initial";
  initInput.placeholder = "J";
  initInput.maxLength = 1;
  initInput.autocomplete = "off";
  initInput.setAttribute("autocorrect", "off");
  initInput.setAttribute("autocapitalize", "characters");
  initInput.setAttribute("enterkeyhint", "next");
  initGroup.append(initLbl, initInput);

  nameRow.append(lastGroup, initGroup);

  const staGroup = document.createElement("div");
  staGroup.className = "field-group";
  const staLbl = document.createElement("label");
  staLbl.htmlFor = "prof-station";
  staLbl.textContent = "STATION";
  const staInput = document.createElement("input");
  staInput.type = "text";
  staInput.id = "prof-station";
  staInput.setAttribute("list", "wngman-stations-datalist");
  staInput.placeholder = "E.G., DAL, DEN, ANC, HNL...";
  staInput.maxLength = 4;
  staInput.autocomplete = "off";
  staInput.setAttribute("autocorrect", "off");
  staInput.setAttribute("autocapitalize", "characters");
  staInput.setAttribute("enterkeyhint", "done");

  const datalist = document.createElement("datalist");
  datalist.id = "wngman-stations-datalist";
  for (const code of COMMON_STATIONS_3) {
    const opt = document.createElement("option");
    opt.value = code;
    datalist.appendChild(opt);
  }
  staGroup.append(staLbl, staInput, datalist);

  idShell.bodyEl.append(nameRow, staGroup);

  // 2b. Expandable CERTIFICATIONS Wallet Card (Default RUN / TAXI + up to 7 additional cards)
  const certificationsSection = createCertificationsCard();

  // 3. MY FLEETS Card (Collapsible + Red Border When Empty)
  const myFleetsSection = createMyFleetsCard();

  // 4. Display & App Experience Card (Collapsible + 1.5s Padlock)
  const displayShell = createCollapsibleProfileCard({
    cardId: "display",
    title: "DISPLAY & APP EXPERIENCE",
    titlePrimary: "DISPLAY",
    titleSecondary: "APP EXPERIENCE",
    titleConnector: " & "
  });

  const modePair = document.createElement("div");
  modePair.className = "profile-action-pair";

  const installBtn = document.createElement("button");
  installBtn.type = "button";
  installBtn.className = "btn-primary";
  installBtn.id = "btn-prof-install-app";
  installBtn.textContent = "INSTALL FULL SCREEN APP";
  installBtn.addEventListener("click", openInstallAppModal);

  const splitBtn = document.createElement("button");
  splitBtn.type = "button";
  splitBtn.className = "btn-secondary";
  splitBtn.textContent = "TRY SPLIT SCREEN MODE";
  splitBtn.addEventListener("click", openSplitScreenGuideModal);

  modePair.append(installBtn, splitBtn);

  const themeSwitcherRow = document.createElement("div");
  themeSwitcherRow.className = "step-pill-3 theme-switcher-row";
  themeSwitcherRow.dataset.singleRow = "true";
  themeSwitcherRow.setAttribute("role", "group");
  themeSwitcherRow.setAttribute("aria-label", "APP COLOR THEME");

  const darkThemeBtn = document.createElement("button");
  darkThemeBtn.type = "button";
  darkThemeBtn.id = "btn-theme-dark";
  darkThemeBtn.className = "step-pill-btn";
  darkThemeBtn.textContent = "DARK";
  darkThemeBtn.addEventListener("click", () => {
    void updateProfile({ theme: "dark" });
  });

  const lightThemeBtn = document.createElement("button");
  lightThemeBtn.type = "button";
  lightThemeBtn.id = "btn-theme-light";
  lightThemeBtn.className = "step-pill-btn";
  lightThemeBtn.textContent = "LIGHT";
  lightThemeBtn.addEventListener("click", () => {
    void updateProfile({ theme: "light" });
  });

  const redThemeBtn = document.createElement("button");
  redThemeBtn.type = "button";
  redThemeBtn.id = "btn-theme-red";
  redThemeBtn.className = "step-pill-btn";
  redThemeBtn.textContent = "RED";
  redThemeBtn.addEventListener("click", () => {
    void updateProfile({ theme: "red" });
  });

  themeSwitcherRow.append(darkThemeBtn, lightThemeBtn, redThemeBtn);

  const railIconsBtn = document.createElement("button");
  railIconsBtn.type = "button";
  railIconsBtn.className = "btn-secondary btn-full";
  railIconsBtn.addEventListener("click", () => {
    void updateProfile({ railIconsOnly: !getProfile().railIconsOnly });
  });

  const scaleBox = document.createElement("div");
  scaleBox.className = "ui-scale-box";
  const scaleHead = document.createElement("div");
  scaleHead.className = "ui-scale-head";
  const scaleLbl = document.createElement("label");
  scaleLbl.htmlFor = "prof-ui-scale";
  scaleLbl.textContent = "UI SCALE";
  const scaleMeta = document.createElement("div");
  scaleMeta.className = "ui-scale-meta";
  const scaleValSpan = document.createElement("span");
  scaleValSpan.className = "pill pill-amber";
  const scaleResetBtn = document.createElement("button");
  scaleResetBtn.type = "button";
  scaleResetBtn.className = "btn-secondary btn-xs";
  scaleResetBtn.textContent = "RESET";
  scaleResetBtn.addEventListener("click", () => {
    void updateProfile({ uiScale: LIMITS.UI_SCALE_DEFAULT });
  });
  scaleMeta.append(scaleValSpan, scaleResetBtn);
  scaleHead.append(scaleLbl, scaleMeta);

  const scaleSlider = document.createElement("input");
  scaleSlider.type = "range";
  scaleSlider.id = "prof-ui-scale";
  scaleSlider.min = String(LIMITS.UI_SCALE_MIN);
  scaleSlider.max = String(LIMITS.UI_SCALE_MAX);
  scaleSlider.step = String(LIMITS.UI_SCALE_STEP);
  let scaleDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  const flushPendingScale = (): void => {
    if (scaleDebounceTimer !== null) {
      clearTimeout(scaleDebounceTimer);
      scaleDebounceTimer = null;
      void updateProfile({ uiScale: Number(scaleSlider.value) });
    }
  };
  scaleSlider.addEventListener("input", () => {
    const val = Number(scaleSlider.value);
    scaleValSpan.textContent = `${val}%`;
    document.documentElement.style.setProperty(
      "--ui-scale",
      (val / 100).toFixed(2)
    );
    if (scaleDebounceTimer !== null) clearTimeout(scaleDebounceTimer);
    scaleDebounceTimer = setTimeout(() => {
      scaleDebounceTimer = null;
      void updateProfile({ uiScale: val });
    }, 150);
  });
  scaleSlider.addEventListener("change", flushPendingScale);
  scaleSlider.addEventListener("blur", flushPendingScale);
  scaleBox.append(scaleHead, scaleSlider);

  // Standard #5: WORK SCREEN TIPS: SHOW | HIDE Segmented Pill (0 edits to profile/store.ts)
  const workTipsBox = document.createElement("div");
  workTipsBox.className = "work-tips-box";
  workTipsBox.id = "profile-work-tips-box";
  const workTipsLbl = document.createElement("div");
  workTipsLbl.className = "work-tips-label";
  workTipsLbl.textContent = "WORK SCREEN TIPS";

  const workTipsSeg = document.createElement("div");
  workTipsSeg.className = "mode-tabs";
  workTipsSeg.dataset.singleRow = "true";
  workTipsSeg.setAttribute("role", "group");
  workTipsSeg.setAttribute("aria-label", "WORK SCREEN TIPS");

  const tipsShowBtn = document.createElement("button");
  tipsShowBtn.type = "button";
  tipsShowBtn.id = "btn-work-tips-show";
  tipsShowBtn.className = "mode-tab-btn";
  tipsShowBtn.textContent = "SHOW";
  tipsShowBtn.addEventListener("click", () => {
    void setWorkScreenTipsMode("show");
  });

  const tipsHideBtn = document.createElement("button");
  tipsHideBtn.type = "button";
  tipsHideBtn.id = "btn-work-tips-hide";
  tipsHideBtn.className = "mode-tab-btn";
  tipsHideBtn.textContent = "HIDE";
  tipsHideBtn.addEventListener("click", () => {
    void setWorkScreenTipsMode("hide");
  });

  workTipsSeg.append(tipsShowBtn, tipsHideBtn);
  workTipsBox.append(workTipsLbl, workTipsSeg);

  const supportRow = document.createElement("div");
  supportRow.className = "profile-stack-pair";

  const feedbackBtn = document.createElement("button");
  feedbackBtn.type = "button";
  feedbackBtn.className = "btn-secondary btn-full";
  feedbackBtn.textContent = "FEEDBACK & SUPPORT";
  feedbackBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "feedback" })
  );

  const openAdminBtn = document.createElement("button");
  openAdminBtn.type = "button";
  openAdminBtn.className = "btn-primary btn-full hidden";
  openAdminBtn.textContent = "OPEN OWNER ADMIN PANEL";
  openAdminBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "admin" })
  );

  supportRow.append(feedbackBtn, openAdminBtn);
  displayShell.bodyEl.append(
    modePair,
    themeSwitcherRow,
    railIconsBtn,
    scaleBox,
    workTipsBox,
    supportRow
  );

  // 5. Device Permissions Card
  const permsSection = createPermissionsCard();

  // 6. Workspace Backup, Privacy & Diagnostics Card
  const dataShell = createCollapsibleProfileCard({
    cardId: "workspace",
    title: "LOCAL WORKSPACE, PRIVACY & DIAGNOSTICS",
    titlePrimary: "LOCAL WORKSPACE",
    titleSecondary: "PRIVACY & DIAGNOSTICS",
    titleConnector: ", "
  });

  const softGateSection = createInstallSoftGateCard({
    onFocusFirstInput: () => {
      if (idShell.bodyEl.classList.contains("hidden")) {
        idShell.cardEl.querySelector<HTMLButtonElement>(".profile-card-head")?.click();
      }
      lastInput.focus();
    }
  });

  const quickRestoreCard = createBlankProfileQuickRestoreCard();
  const storageHealthLine = createStorageHealthIndicatorEl();
  const unifiedBackupControls = createUnifiedWorkspaceBackupControls();

  const ioPair = document.createElement("div");
  ioPair.className = "profile-action-pair";

  const expBtn = document.createElement("button");
  expBtn.type = "button";
  expBtn.className = "btn-secondary";
  expBtn.textContent = "EXPORT WORKSPACE";
  expBtn.addEventListener("click", () => {
    void loadLazyChunk("BACKUP_EXPORT_JSON", () =>
      import("@features/backup-io/backup-io")
    )
      .then((m) => m.exportWorkspaceJsonBackup())
      .catch(() => {
        showToast("BACKUP MODULE UNAVAILABLE", "error");
      });
  });

  const impBtn = document.createElement("button");
  impBtn.type = "button";
  impBtn.className = "btn-secondary";
  impBtn.textContent = "IMPORT WORKSPACE";
  impBtn.addEventListener("click", () => {
    void (async () => {
      const file = await pickLocalFile(".json,application/json");
      if (!file) return;
      try {
        const [ioMod, modals] = await Promise.all([
          loadLazyChunk("BACKUP_IMPORT_JSON", () =>
            import("@features/backup-io/backup-io")
          ),
          loadLazyChunk("BACKUP_MODALS", () =>
            import("@features/backup-io/backup-modals")
          )
        ]);
        await ioMod.importWorkspaceJsonBackup(
          file,
          modals.createInteractiveBackupRestoreOptions()
        );
        showToast("WORKSPACE RESTORED ON THIS DEVICE", "success");
      } catch (err: unknown) {
        showToast(
          err instanceof Error ? err.message : "WORKSPACE IMPORT FAILED",
          "error"
        );
      }
    })();
  });
  ioPair.append(expBtn, impBtn);

  const diagPair = document.createElement("div");
  diagPair.className = "profile-action-pair";

  const privBtn = document.createElement("button");
  privBtn.type = "button";
  privBtn.className = "btn-secondary";
  privBtn.textContent = "PRIVACY & HOW IT WORKS";
  privBtn.addEventListener("click", openPrivacyAndArchitectureModal);

  const diagBtn = document.createElement("button");
  diagBtn.type = "button";
  diagBtn.className = "btn-secondary";
  diagBtn.textContent = "COPY DIAGNOSTICS";
  diagBtn.addEventListener("click", () => {
    void (async () => {
      const res = await copyDiagnosticsToClipboard();
      if (res.ok) {
        showToast("SANITIZED DIAGNOSTICS COPIED", "success");
      } else {
        openCustomModal({
          title: "DIAGNOSTICS REPORT",
          size: "md",
          render: (bodyEl) => {
            const pre = document.createElement("pre");
            pre.className = "doc-card-pre";
            pre.textContent = res.report;
            bodyEl.appendChild(pre);
          }
        });
      }
    })();
  });
  diagPair.append(privBtn, diagBtn);

  const wipeBtn = createHardenedClearStorageButton({
    onExportBackupFirst: async () => {
      const gestureStartedAtMs = Date.now();
      const mod = await loadLazyChunk("BACKUP_EXPORT_ZIP", () =>
        import("@features/backup-io/backup-io")
      );
      await mod.exportUnifiedFullBackupZip({
        includeCertPhotos: true,
        gestureStartedAtMs
      });
    }
  });

  dataShell.bodyEl.append(
    storageHealthLine.lineEl,
    unifiedBackupControls.wrapEl,
    ioPair,
    diagPair,
    wipeBtn
  );

  // 7. 30-Day Collapsed Date-Accordion Work History Card
  const historySection = createWorkHistoryCard();

  // 8. Discreet 5-Tap Version Footer (Owner Admin 3FA Trigger)
  const versionFooter = document.createElement("button");
  versionFooter.type = "button";
  versionFooter.className = "profile-version-footer";
  versionFooter.textContent = `DOWNLOCK HUD™ V${APP_VERSION} • BUILD ${APP_BUILD_DATE}`;

  let tapCount = 0;
  let tapResetTimer: ReturnType<typeof setTimeout> | null = null;
  versionFooter.addEventListener("click", () => {
    tapCount += 1;
    if (tapResetTimer) clearTimeout(tapResetTimer);
    if (tapCount >= 5) {
      tapCount = 0;
      if (isAdminSessionUnlocked()) {
        emitAppEvent("navigate", { page: "admin" });
      } else {
        openOwnerUnlockModal(() => {
          emitAppEvent("navigate", { page: "admin" });
        });
      }
      return;
    }
    tapResetTimer = setTimeout(() => {
      tapCount = 0;
    }, 2_200);
  });

  container.append(
    gateBanner,
    softGateSection.rootEl,
    idShell.cardEl,
    certificationsSection.cardEl,
    myFleetsSection.cardEl,
    quickRestoreCard.cardEl,
    displayShell.cardEl,
    permsSection.cardEl,
    dataShell.cardEl,
    historySection.cardEl,
    versionFooter
  );

  let identityDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingIdentityPatch: {
    lastName?: string;
    firstInitial?: string;
    station?: string;
  } | null = null;

  const flushPendingIdentity = (): void => {
    if (identityDebounceTimer !== null) {
      clearTimeout(identityDebounceTimer);
      identityDebounceTimer = null;
    }
    if (pendingIdentityPatch) {
      const patch = pendingIdentityPatch;
      pendingIdentityPatch = null;
      void updateProfile(patch);
    }
  };

  const queueIdentityPatch = (patch: {
    lastName?: string;
    firstInitial?: string;
    station?: string;
  }): void => {
    pendingIdentityPatch = { ...(pendingIdentityPatch ?? {}), ...patch };
    if (identityDebounceTimer !== null) clearTimeout(identityDebounceTimer);
    identityDebounceTimer = setTimeout(() => {
      flushPendingIdentity();
    }, 140);
  };

  lastInput.addEventListener("input", () => {
    queueIdentityPatch({ lastName: lastInput.value });
  });
  lastInput.addEventListener("blur", flushPendingIdentity);
  lastInput.addEventListener("change", flushPendingIdentity);

  initInput.addEventListener("input", () => {
    queueIdentityPatch({ firstInitial: initInput.value });
  });
  initInput.addEventListener("blur", flushPendingIdentity);
  initInput.addEventListener("change", flushPendingIdentity);

  staInput.addEventListener("input", () => {
    const clean = staInput.value.trim().toUpperCase().replace(/[^A-Z]/g, "");
    if (clean.length >= 3) {
      queueIdentityPatch({ station: clean });
    } else if (clean.length === 0) {
      queueIdentityPatch({ station: "" });
    }
  });
  staInput.addEventListener("change", flushPendingIdentity);
  staInput.addEventListener("blur", () => {
    flushPendingIdentity();
    staInput.value = getHomeStation3();
  });

  const refreshProfileUi = (): void => {
    const prof = getProfile();
    const unlocked = isProfileUnlocked(prof);

    const lastMissing = !prof.lastName.trim();
    const initMissing = !/^[A-Z]$/.test(prof.firstInitial.trim().toUpperCase());
    const staMissing = normalizeStation3(prof.station).length !== 3;
    const fleetsMissing = prof.myFleets.fleets.length === 0;

    lastInput.classList.toggle("input-req-missing", lastMissing);
    initInput.classList.toggle("input-req-missing", initMissing);
    staInput.classList.toggle("input-req-missing", staMissing);

    idShell.syncState(lastMissing || initMissing || staMissing);
    certificationsSection.syncLockState();
    displayShell.syncState(false);
    permsSection.syncLockState();
    dataShell.syncState(false);
    historySection.syncLockState();

    if (unlocked) {
      gateBanner.className = "profile-gate-banner is-complete";
      gateBanner.removeAttribute("style");
      gateLine1.textContent = "✓ PROFILE COMPLETE";
      gateSep.classList.remove("hidden");
      gateLine2.textContent = "ALL WORKSPACE TABS UNLOCKED";
      gateLine2.classList.remove("hidden");
    } else {
      const missing: string[] = [];
      if (lastMissing) missing.push("LAST NAME");
      if (initMissing) missing.push("INITIAL");
      if (staMissing) missing.push("STATION");
      if (fleetsMissing) missing.push("MY FLEETS");

      gateBanner.className = "profile-gate-banner";
      gateBanner.removeAttribute("style");
      setTwoDisplayHeading(
        gateLine1,
        "COMPLETE REQUIRED SETUP TO UNLOCK APP",
        missing.join(" • "),
        ": "
      );
      gateSep.classList.add("hidden");
      gateLine2.textContent = "";
      gateLine2.classList.add("hidden");
    }

    const standalone = detectDevicePlatform().isStandalone;
    installBtn.classList.toggle("hidden", standalone);
    modePair.classList.toggle("single-col", standalone);

    if (document.activeElement !== lastInput) lastInput.value = prof.lastName;
    if (document.activeElement !== initInput) initInput.value = prof.firstInitial;
    if (document.activeElement !== staInput) staInput.value = getHomeStation3(prof);

    for (const [btn, mode] of [
      [darkThemeBtn, "dark"],
      [lightThemeBtn, "light"],
      [redThemeBtn, "red"]
    ] as const) {
      const isActive = prof.theme === mode;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    }
    railIconsBtn.textContent = prof.railIconsOnly
      ? "LEFT RAIL: TEXT"
      : "LEFT RAIL: ICONS";
    scaleValSpan.textContent = `${prof.uiScale}%`;
    scaleSlider.value = String(prof.uiScale);

    const tipsMode = getWorkScreenTipsMode();
    tipsShowBtn.classList.toggle("active", tipsMode === "show");
    tipsShowBtn.setAttribute("aria-pressed", String(tipsMode === "show"));
    tipsHideBtn.classList.toggle("active", tipsMode === "hide");
    tipsHideBtn.setAttribute("aria-pressed", String(tipsMode === "hide"));

    openAdminBtn.classList.toggle("hidden", !isAdminSessionUnlocked());

    softGateSection.refresh();
    quickRestoreCard.refresh();
    storageHealthLine.refresh(false);
    certificationsSection.refresh();
    myFleetsSection.refresh();
  };

  onWorkScreenTipsChange(() => {
    const tipsMode = getWorkScreenTipsMode();
    tipsShowBtn.classList.toggle("active", tipsMode === "show");
    tipsShowBtn.setAttribute("aria-pressed", String(tipsMode === "show"));
    tipsHideBtn.classList.toggle("active", tipsMode === "hide");
    tipsHideBtn.setAttribute("aria-pressed", String(tipsMode === "hide"));
  });
  onAppEvent("profile_changed", refreshProfileUi);
  onAppEvent("storage_health_changed", () => {
    softGateSection.refresh();
    storageHealthLine.refresh(false);
  });
  onAppEvent("library_changed", () => {
    storageHealthLine.refresh(true);
    unifiedBackupControls.refreshEstimate();
  });
  onAppEvent("pwa_install_available", refreshProfileUi);
  onAppEvent("admin_session_changed", refreshProfileUi);
  onAppEvent("aircraft_changed", ({ reason }) => {
    if (reason === "closed_out" || reason === "remote_closeout" || reason === "imported") {
      historySection.refresh(false);
    }
  });
  onAppEvent("navigate", ({ page }) => {
    flushPendingIdentity();
    flushPendingScale();
    if (page === "profile") {
      refreshProfileUi();
      storageHealthLine.refresh(true);
      unifiedBackupControls.refreshEstimate();
      permsSection.refreshPassive();
      historySection.refresh(true);
    }
  });

  refreshProfileUi();
  storageHealthLine.refresh(true);
  unifiedBackupControls.refreshEstimate();
  permsSection.refreshPassive();
  historySection.refresh(true);
}
