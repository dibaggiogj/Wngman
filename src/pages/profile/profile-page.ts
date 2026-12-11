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
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  isCompactDisplayViewport,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function mountProfilePage(container: HTMLElement): void {
  container.innerHTML = "";

  // 1. Mandatory 4-Item Unlock Gate Banner (Hidden visually once unlocked per P-2; DOM text preserved)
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

  // 2. Identity & Station Card (Collapsible + 700ms Padlock — P-4)
  const idShell = createCollapsibleProfileCard({
    cardId: "identity",
    title: "IDENTITY & STATION",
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
  staInput.placeholder = "E.G., DAL, DEN, ANC";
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

  // 2b. Expandable CERTIFICATIONS Wallet Card
  const certificationsSection = createCertificationsCard();

  // 3. MY FLEETS Card
  const myFleetsSection = createMyFleetsCard();

  // 4. Display & Experience Card (Collapsible + 700ms Padlock — P-4 / P-6)
  const displayShell = createCollapsibleProfileCard({
    cardId: "display",
    title: "DISPLAY & EXPERIENCE"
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
  splitBtn.id = "btn-profile-split-guide";
  splitBtn.textContent = "TRY SPLIT SCREEN MODE";
  splitBtn.addEventListener("click", openSplitScreenGuideModal);

  modePair.append(installBtn, splitBtn);

  const themeBox = document.createElement("div");
  themeBox.className = "work-tips-box";
  const themeLbl = document.createElement("div");
  themeLbl.className = "work-tips-label";
  themeLbl.textContent = "COLOR THEME";

  const themeSwitcherRow = document.createElement("div");
  themeSwitcherRow.className = "theme-switcher-grid theme-switcher-row";
  themeSwitcherRow.dataset.singleRow = "true";
  themeSwitcherRow.setAttribute("role", "group");
  themeSwitcherRow.setAttribute("aria-label", "APP COLOR THEME");

  const selectTheme = (theme: "dark" | "light" | "red"): void => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme =
      theme === "light" ? "only light" : "only dark";
    void updateProfile({ theme });
  };

  const darkThemeBtn = document.createElement("button");
  darkThemeBtn.type = "button";
  darkThemeBtn.id = "btn-theme-dark";
  darkThemeBtn.className = "step-pill-btn";
  darkThemeBtn.textContent = "DARK";
  darkThemeBtn.addEventListener("click", () => selectTheme("dark"));

  const lightThemeBtn = document.createElement("button");
  lightThemeBtn.type = "button";
  lightThemeBtn.id = "btn-theme-light";
  lightThemeBtn.className = "step-pill-btn";
  lightThemeBtn.textContent = "LIGHT";
  lightThemeBtn.addEventListener("click", () => selectTheme("light"));

  const redThemeBtn = document.createElement("button");
  redThemeBtn.type = "button";
  redThemeBtn.id = "btn-theme-red";
  redThemeBtn.className = "step-pill-btn";
  redThemeBtn.textContent = "RED";
  redThemeBtn.addEventListener("click", () => selectTheme("red"));

  themeSwitcherRow.append(darkThemeBtn, lightThemeBtn, redThemeBtn);
  themeBox.append(themeLbl, themeSwitcherRow);

  // P-6: LEFT RAIL: ICONS | TEXT Segmented Choice
  const leftRailBox = document.createElement("div");
  leftRailBox.className = "work-tips-box";
  leftRailBox.id = "profile-left-rail-box";
  const leftRailLbl = document.createElement("div");
  leftRailLbl.className = "work-tips-label";
  leftRailLbl.textContent = "LEFT RAIL";

  const leftRailSeg = document.createElement("div");
  leftRailSeg.className = "cc-seg-2";
  leftRailSeg.dataset.singleRow = "true";
  leftRailSeg.setAttribute("role", "group");
  leftRailSeg.setAttribute("aria-label", "LEFT RAIL");

  const railIconsBtn = document.createElement("button");
  railIconsBtn.type = "button";
  railIconsBtn.id = "btn-rail-mode-icons";
  railIconsBtn.className = "step-pill-btn";
  railIconsBtn.textContent = "ICONS";
  railIconsBtn.addEventListener("click", () => {
    if (!getProfile().railIconsOnly) {
      void updateProfile({ railIconsOnly: true });
    }
  });

  const railTextBtn = document.createElement("button");
  railTextBtn.type = "button";
  railTextBtn.id = "btn-rail-mode-text";
  railTextBtn.className = "step-pill-btn";
  railTextBtn.textContent = "TEXT";
  railTextBtn.addEventListener("click", () => {
    if (getProfile().railIconsOnly) {
      void updateProfile({ railIconsOnly: false });
    }
  });

  leftRailSeg.append(railIconsBtn, railTextBtn);
  leftRailBox.append(leftRailLbl, leftRailSeg);

  // Borderless UI SCALE Box & Borderless 100% Scale Readout (G-2 / G-5)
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
  scaleValSpan.className = "ui-scale-readout tabular-nums";
  scaleValSpan.id = "prof-ui-scale-readout";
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

  // P-6: WORK SCREEN TIPS: SHOW | HIDE Segmented Choice
  const workTipsBox = document.createElement("div");
  workTipsBox.className = "work-tips-box";
  workTipsBox.id = "profile-work-tips-box";
  const workTipsLbl = document.createElement("div");
  workTipsLbl.className = "work-tips-label";
  workTipsLbl.textContent = "WORK SCREEN TIPS";

  const workTipsSeg = document.createElement("div");
  workTipsSeg.className = "cc-seg-2";
  workTipsSeg.dataset.singleRow = "true";
  workTipsSeg.setAttribute("role", "group");
  workTipsSeg.setAttribute("aria-label", "WORK SCREEN TIPS");

  const tipsShowBtn = document.createElement("button");
  tipsShowBtn.type = "button";
  tipsShowBtn.id = "btn-work-tips-show";
  tipsShowBtn.className = "step-pill-btn";
  tipsShowBtn.textContent = "SHOW";
  tipsShowBtn.addEventListener("click", () => {
    void setWorkScreenTipsMode("show");
  });

  const tipsHideBtn = document.createElement("button");
  tipsHideBtn.type = "button";
  tipsHideBtn.id = "btn-work-tips-hide";
  tipsHideBtn.className = "step-pill-btn";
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
    themeBox,
    leftRailBox,
    scaleBox,
    workTipsBox,
    supportRow
  );

  // 5. Device Permissions Card (1-Tap Chevron — P-3)
  const permsSection = createPermissionsCard();

  // 6. Backup & Storage Card (Clean-Slate .ZIP-Only v1.0 — P-1 / P-4)
  const dataShell = createCollapsibleProfileCard({
    cardId: "workspace",
    title: "BACKUP & STORAGE"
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
        import("@features/backup-io/backup-modals")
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
    diagPair,
    wipeBtn
  );

  // 7. 30-Day Collapsed Date-Accordion Work History Card (1-Tap Chevron — P-3)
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

    // Keep live color-scheme lock synced with DARK / LIGHT / RED (WS-1)
    if (typeof document !== "undefined") {
      document.documentElement.style.colorScheme =
        prof.theme === "light" ? "only light" : "only dark";
    }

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
      gateBanner.className = "profile-gate-banner is-complete hidden";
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
    const compact = isCompactDisplayViewport();
    installBtn.classList.toggle("hidden", standalone);
    modePair.classList.toggle("hidden", standalone && compact);
    modePair.classList.toggle("single-col", standalone || compact);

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

    railIconsBtn.classList.toggle("active", prof.railIconsOnly);
    railIconsBtn.setAttribute("aria-pressed", String(prof.railIconsOnly));
    railTextBtn.classList.toggle("active", !prof.railIconsOnly);
    railTextBtn.setAttribute("aria-pressed", String(!prof.railIconsOnly));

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

  if (typeof window !== "undefined") {
    window.addEventListener("resize", () => {
      const standalone = detectDevicePlatform().isStandalone;
      const compact = isCompactDisplayViewport();
      modePair.classList.toggle("hidden", standalone && compact);
      modePair.classList.toggle("single-col", standalone || compact);
    });
  }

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
