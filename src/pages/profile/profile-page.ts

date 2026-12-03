import {
  getHomeStation3,
  getProfile,
  isProfileUnlocked,
  updateProfile
} from "@entities/profile/store";
import {
  exportWorkspaceJsonBackup,
  importWorkspaceJsonBackup,
  pickLocalFile
} from "@features/backup-io/backup-io";
import {
  openInstallAppModal,
  openPrivacyAndArchitectureModal,
  openSplitScreenGuideModal,
  purgeAllLocalDeviceStorage
} from "@features/device-guides/device-guides";
import {
  isAdminSessionUnlocked,
  openOwnerUnlockModal
} from "@pages/admin/admin-auth";
import {
  createMyFleetsCard,
  createPermissionsCard,
  createRunTaxiSection,
  createWorkHistoryCard
} from "@pages/profile/profile-sections";
import {
  APP_BUILD_DATE,
  APP_VERSION,
  COMMON_STATIONS_3,
  LIMITS
} from "@shared/config/constants";
import { copyDiagnosticsToClipboard } from "@shared/lib/diagnostics";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { normalizeStation3 } from "@shared/lib/format";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";

export function mountProfilePage(container: HTMLElement): void {
  container.innerHTML = "";

  // 1. Mandatory 4-Item Unlock Gate Banner
  const gateBanner = document.createElement("div");
  gateBanner.className = "profile-gate-banner";

  // 2. Mechanic Identity & Station Card
  const idCard = document.createElement("div");
  idCard.className = "card";

  const idHead = document.createElement("h2");
  idHead.textContent = "MECHANIC IDENTITY & STATION";

  const nameRow = document.createElement("div");
  nameRow.className = "profile-name-row";

  const lastGroup = document.createElement("div");
  lastGroup.className = "field-group";
  const lastLbl = document.createElement("label");
  lastLbl.textContent = "LAST NAME (REQUIRED)";
  const lastInput = document.createElement("input");
  lastInput.type = "text";
  lastInput.id = "prof-last-name";
  lastInput.placeholder = "E.G., SMITH";
  lastInput.maxLength = 32;
  lastInput.autocomplete = "off";
  lastGroup.append(lastLbl, lastInput);

  const initGroup = document.createElement("div");
  initGroup.className = "field-group";
  const initLbl = document.createElement("label");
  initLbl.textContent = "INITIAL (REQ)";
  const initInput = document.createElement("input");
  initInput.type = "text";
  initInput.id = "prof-first-initial";
  initInput.placeholder = "J";
  initInput.maxLength = 1;
  initInput.autocomplete = "off";
  initGroup.append(initLbl, initInput);

  nameRow.append(lastGroup, initGroup);

  const staGroup = document.createElement("div");
  staGroup.className = "field-group";
  const staLbl = document.createElement("label");
  staLbl.textContent = "HOME STATION — 3-LETTER CODE (REQUIRED)";
  const staInput = document.createElement("input");
  staInput.type = "text";
  staInput.id = "prof-station";
  staInput.setAttribute("list", "wngman-stations-datalist");
  staInput.placeholder = "E.G., DAL, DEN, ANC, HNL...";
  staInput.maxLength = 4;
  staInput.autocomplete = "off";

  const datalist = document.createElement("datalist");
  datalist.id = "wngman-stations-datalist";
  for (const code of COMMON_STATIONS_3) {
    const opt = document.createElement("option");
    opt.value = code;
    datalist.appendChild(opt);
  }
  staGroup.append(staLbl, staInput, datalist);

  const runTaxiSection = createRunTaxiSection();
  idCard.append(idHead, nameRow, staGroup, runTaxiSection.wrapEl);

  // 3. MY FLEETS Card
  const myFleetsSection = createMyFleetsCard();

  // 4. Display, App Mode & Support Card
  const displayCard = document.createElement("div");
  displayCard.className = "card";
  const dispHead = document.createElement("h2");
  dispHead.textContent = "DISPLAY & APP EXPERIENCE";

  const modePair = document.createElement("div");
  modePair.className = "profile-action-pair";

  const installBtn = document.createElement("button");
  installBtn.type = "button";
  installBtn.className = "btn-primary";
  installBtn.textContent = "INSTALL FULL SCREEN APP";
  installBtn.addEventListener("click", openInstallAppModal);

  const splitBtn = document.createElement("button");
  splitBtn.type = "button";
  splitBtn.className = "btn-secondary";
  splitBtn.textContent = "TRY SPLIT SCREEN MODE";
  splitBtn.addEventListener("click", openSplitScreenGuideModal);

  modePair.append(installBtn, splitBtn);

  const themeRailPair = document.createElement("div");
  themeRailPair.className = "profile-action-pair";

  const themeBtn = document.createElement("button");
  themeBtn.type = "button";
  themeBtn.className = "btn-secondary";
  themeBtn.addEventListener("click", () => {
    const next = getProfile().theme === "dark" ? "light" : "dark";
    void updateProfile({ theme: next });
  });

  const railIconsBtn = document.createElement("button");
  railIconsBtn.type = "button";
  railIconsBtn.className = "btn-secondary";
  railIconsBtn.addEventListener("click", () => {
    void updateProfile({ railIconsOnly: !getProfile().railIconsOnly });
  });

  themeRailPair.append(themeBtn, railIconsBtn);

  const scaleBox = document.createElement("div");
  scaleBox.className = "ui-scale-box";
  const scaleHead = document.createElement("div");
  scaleHead.className = "ui-scale-head";
  const scaleLbl = document.createElement("label");
  scaleLbl.textContent = "UI SCALE (80% – 115%)";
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
  scaleSlider.min = String(LIMITS.UI_SCALE_MIN);
  scaleSlider.max = String(LIMITS.UI_SCALE_MAX);
  scaleSlider.step = String(LIMITS.UI_SCALE_STEP);
  scaleSlider.addEventListener("input", () => {
    void updateProfile({ uiScale: Number(scaleSlider.value) });
  });
  scaleBox.append(scaleHead, scaleSlider);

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
  displayCard.append(dispHead, modePair, themeRailPair, scaleBox, supportRow);

  // 5. Device Permissions Card
  const permsSection = createPermissionsCard();

  // 6. Workspace Backup, Privacy & Diagnostics Card
  const dataCard = document.createElement("div");
  dataCard.className = "card";
  const dataHead = document.createElement("h2");
  dataHead.textContent = "LOCAL WORKSPACE, PRIVACY & DIAGNOSTICS";

  const ioPair = document.createElement("div");
  ioPair.className = "profile-action-pair";

  const expBtn = document.createElement("button");
  expBtn.type = "button";
  expBtn.className = "btn-secondary";
  expBtn.textContent = "EXPORT WORKSPACE";
  expBtn.addEventListener("click", () => {
    void exportWorkspaceJsonBackup();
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
        await importWorkspaceJsonBackup(file);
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

  const wipeBtn = document.createElement("button");
  wipeBtn.type = "button";
  wipeBtn.className = "btn-danger btn-full";
  wipeBtn.textContent = "CLEAR LOCAL STORAGE";
  wipeBtn.addEventListener("click", () => {
    void (async () => {
      const ok = await openConfirmModal({
        title: "CLEAR ALL LOCAL STORAGE",
        message:
          "DELETE ALL LOCAL PHOTOS, DOCUMENTS, TASKS, ETOPS MEMORY, AND SETTINGS ON THIS DEVICE? EXPORT YOUR WORKSPACE & LIBRARY FIRST IF NEEDED.",
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;
      await purgeAllLocalDeviceStorage();
      showToast("LOCAL STORAGE RESET COMPLETE", "info");
    })();
  });

  dataCard.append(dataHead, ioPair, diagPair, wipeBtn);

  // 7. 30-Day Collapsed Date-Accordion Work History Card
  const historySection = createWorkHistoryCard();

  // 8. Discreet 5-Tap Version Footer (Owner Admin 3FA Trigger)
  const versionFooter = document.createElement("button");
  versionFooter.type = "button";
  versionFooter.className = "profile-version-footer";
  versionFooter.textContent = `MX WNGMAN V${APP_VERSION} • BUILD ${APP_BUILD_DATE}`;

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
    idCard,
    myFleetsSection.cardEl,
    displayCard,
    permsSection.cardEl,
    dataCard,
    historySection.cardEl,
    versionFooter
  );

  lastInput.addEventListener("input", () => {
    void updateProfile({ lastName: lastInput.value });
  });
  initInput.addEventListener("input", () => {
    void updateProfile({ firstInitial: initInput.value });
  });
  staInput.addEventListener("input", () => {
    const clean = staInput.value.trim().toUpperCase().replace(/[^A-Z]/g, "");
    if (clean.length >= 3) {
      void updateProfile({ station: clean });
    } else if (clean.length === 0) {
      void updateProfile({ station: "" });
    }
  });
  staInput.addEventListener("blur", () => {
    staInput.value = getHomeStation3();
  });

  const refreshProfileUi = (): void => {
    const prof = getProfile();
    const unlocked = isProfileUnlocked(prof);

    if (unlocked) {
      gateBanner.style.borderColor = "var(--green)";
      gateBanner.style.backgroundColor = "var(--green-soft)";
      gateBanner.style.color = "var(--green)";
      gateBanner.textContent =
        "✓ PROFILE COMPLETE — ALL WORKSPACE TABS UNLOCKED";
    } else {
      const missing: string[] = [];
      if (!prof.lastName.trim()) missing.push("LAST NAME");
      if (!/^[A-Z]$/.test(prof.firstInitial.trim())) missing.push("FIRST INITIAL");
      if (normalizeStation3(prof.station).length !== 3) missing.push("HOME STATION");
      if (prof.myFleets.fleets.length === 0) missing.push("MY FLEETS");

      gateBanner.style.borderColor = "var(--accent)";
      gateBanner.style.backgroundColor = "var(--accent-soft)";
      gateBanner.style.color = "var(--accent)";
      gateBanner.textContent = `COMPLETE REQUIRED SETUP TO UNLOCK APP: ${missing.join(" • ")}`;
    }

    if (document.activeElement !== lastInput) lastInput.value = prof.lastName;
    if (document.activeElement !== initInput) initInput.value = prof.firstInitial;
    if (document.activeElement !== staInput) staInput.value = getHomeStation3(prof);

    themeBtn.textContent =
      prof.theme === "dark" ? "SWITCH TO LIGHT MODE" : "SWITCH TO DARK MODE";
    railIconsBtn.textContent = prof.railIconsOnly
      ? "LEFT RAIL: ICONS ONLY (ON)"
      : "LEFT RAIL: ICONS ONLY (OFF)";
    scaleValSpan.textContent = `${prof.uiScale}%`;
    scaleSlider.value = String(prof.uiScale);

    openAdminBtn.classList.toggle("hidden", !isAdminSessionUnlocked());

    runTaxiSection.refresh();
    myFleetsSection.refresh();
  };

  onAppEvent("profile_changed", refreshProfileUi);
  onAppEvent("admin_session_changed", refreshProfileUi);
  onAppEvent("aircraft_changed", ({ reason }) => {
    if (reason === "closed_out" || reason === "remote_closeout" || reason === "imported") {
      historySection.refresh(false);
    }
  });
  onAppEvent("navigate", ({ page }) => {
    if (page === "profile") {
      refreshProfileUi();
      permsSection.refreshPassive();
      historySection.refresh(true);
    }
  });

  refreshProfileUi();
  permsSection.refreshPassive();
  historySection.refresh(true);
}
