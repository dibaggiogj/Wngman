import {
  getAdminSessionEmail,
  isAdminSessionUnlocked,
  logoutAdminSession,
  openOwnerUnlockModal
} from "@pages/admin/admin-auth";
import type {
  AdminFeedbackFilterState,
  AdminTabId,
  fetchAndApplyAdminSummaryBadges as FetchSummaryBadgesFn,
  renderAdminActiveTabPanel as RenderActiveTabFn
} from "@pages/admin/desktop-admin-panels";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

interface AdminDesktopPanelsModule {
  readonly fetchAndApplyAdminSummaryBadges: typeof FetchSummaryBadgesFn;
  readonly renderAdminActiveTabPanel: typeof RenderActiveTabFn;
}

let cachedAdminPanels: AdminDesktopPanelsModule | null = null;
let adminPanelsPromise: Promise<AdminDesktopPanelsModule> | null = null;

function loadAdminDesktopPanels(): Promise<AdminDesktopPanelsModule> {
  if (cachedAdminPanels) return Promise.resolve(cachedAdminPanels);
  if (!adminPanelsPromise) {
    adminPanelsPromise = loadLazyChunk("ADMIN_PANELS_CHUNK_ERR", () =>
      import("@pages/admin/desktop-admin-panels")
    )
      .then((mod) => {
        cachedAdminPanels = mod;
        return mod;
      })
      .catch((err: unknown) => {
        adminPanelsPromise = null;
        throw err;
      });
  }
  return adminPanelsPromise;
}

export function mountAdminPage(container: HTMLElement): void {
  container.innerHTML = "";
  let activeTab: AdminTabId = "feedback";
  const fbFilters: AdminFeedbackFilterState = {
    category: "ALL",
    status: "ALL"
  };
  let viewRenderSeq = 0;
  let summarySeq = 0;

  const header = document.createElement("div");
  header.className = "page-header";

  const titleCol = document.createElement("div");
  const titleEl = document.createElement("h1");
  titleEl.textContent = "OWNER ADMIN PANEL";
  const emailSub = document.createElement("div");
  emailSub.className = "muted";
  emailSub.style.fontSize = "0.74rem";
  emailSub.style.fontWeight = "800";
  titleCol.append(titleEl, emailSub);

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions";

  const lockBtn = document.createElement("button");
  lockBtn.type = "button";
  lockBtn.className = "btn-danger-sm";
  lockBtn.textContent = "LOCK ADMIN";
  lockBtn.addEventListener("click", () => {
    void logoutAdminSession().finally(() => {
      showToast("ADMIN SESSION LOCKED", "info");
      emitAppEvent("navigate", { page: "profile", pushHistory: false });
    });
  });

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-secondary";
  backBtn.textContent = "← PROFILE";
  backBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "profile" })
  );

  headerActions.append(lockBtn, backBtn);
  header.append(titleCol, headerActions);

  const tabBar = document.createElement("div");
  tabBar.className = "admin-tab-bar";

  const fbTabBtn = document.createElement("button");
  fbTabBtn.type = "button";
  fbTabBtn.id = "admin-tab-feedback";
  fbTabBtn.className = "admin-tab-btn active";
  const fbTabLbl = document.createElement("span");
  fbTabLbl.textContent = "FEEDBACK INBOX";
  const fbBadge = document.createElement("span");
  fbBadge.className = "admin-badge hidden";
  fbTabBtn.append(fbTabLbl, fbBadge);

  const flightTabBtn = document.createElement("button");
  flightTabBtn.type = "button";
  flightTabBtn.id = "admin-tab-flight";
  flightTabBtn.className = "admin-tab-btn";
  setTwoDisplayHeading(flightTabBtn, "FLIGHT API", "QUOTA", " & ");

  const costsTabBtn = document.createElement("button");
  costsTabBtn.type = "button";
  costsTabBtn.id = "admin-tab-costs";
  costsTabBtn.className = "admin-tab-btn";
  const costsTabLbl = document.createElement("span");
  costsTabLbl.textContent = "COSTS LEDGER";
  const costsBadge = document.createElement("span");
  costsBadge.className = "admin-badge hidden";
  costsTabBtn.append(costsTabLbl, costsBadge);

  const crewTabBtn = document.createElement("button");
  crewTabBtn.type = "button";
  crewTabBtn.id = "admin-tab-crew";
  crewTabBtn.className = "admin-tab-btn";
  setTwoDisplayHeading(crewTabBtn, "CREW QR", "SECURITY", " & ");

  tabBar.append(fbTabBtn, flightTabBtn, costsTabBtn, crewTabBtn);

  const bodyHost = document.createElement("div");
  bodyHost.style.display = "flex";
  bodyHost.style.flexDirection = "column";
  bodyHost.style.gap = "12px";

  container.append(header, tabBar, bodyHost);

  const refreshSummaryBadges = (): void => {
    if (!isAdminSessionUnlocked()) return;
    if (
      !cachedAdminPanels &&
      typeof navigator !== "undefined" &&
      navigator.onLine === false
    ) {
      return;
    }
    summarySeq += 1;
    const reqSeq = summarySeq;
    void loadAdminDesktopPanels()
      .then((panels) => {
        panels.fetchAndApplyAdminSummaryBadges({
          fbBadge,
          costsBadge,
          isCurrentSummaryReq: () => reqSeq === summarySeq
        });
      })
      .catch(() => {
        // Offline / desktop chunk unavailable — summary badges stay hidden
      });
  };

  const renderAdminView = (): void => {
    const unlocked = isAdminSessionUnlocked();
    lockBtn.classList.toggle("hidden", !unlocked);
    tabBar.classList.toggle("hidden", !unlocked);
    if (unlocked) {
      emailSub.textContent = `AUTHENTICATED OWNER: ${getAdminSessionEmail().toUpperCase()}`;
    } else {
      setTwoDisplayHeading(
        emailSub,
        "LOCKED",
        "3-FACTOR VERIFICATION REQUIRED",
        " — "
      );
    }

    if (!unlocked) {
      bodyHost.innerHTML = "";
      const lockedCard = document.createElement("div");
      lockedCard.className = "admin-card";
      const msg = document.createElement("div");
      msg.textContent =
        "UNLOCK WITH YOUR OWNER EMAIL, LASTPASS PASSWORD, AND GOOGLE AUTHENTICATOR 6-DIGIT TOTP CODE.";
      msg.style.fontWeight = "800";
      const unlockBtn = document.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "btn-primary";
      unlockBtn.textContent = "UNLOCK OWNER ADMIN";
      unlockBtn.addEventListener("click", () => {
        openOwnerUnlockModal(() => renderAdminView());
      });
      lockedCard.append(msg, unlockBtn);
      bodyHost.appendChild(lockedCard);
      return;
    }

    fbTabBtn.classList.toggle("active", activeTab === "feedback");
    flightTabBtn.classList.toggle("active", activeTab === "flight");
    costsTabBtn.classList.toggle("active", activeTab === "costs");
    crewTabBtn.classList.toggle("active", activeTab === "crew");

    viewRenderSeq += 1;
    const seq = viewRenderSeq;
    const isStillActive = (): boolean => seq === viewRenderSeq;

    if (
      !cachedAdminPanels &&
      typeof navigator !== "undefined" &&
      navigator.onLine === false
    ) {
      bodyHost.innerHTML = `<div class="admin-error">CONNECT TO INTERNET TO LOAD OWNER ADMIN DATA</div>`;
      return;
    }

    refreshSummaryBadges();
    void loadAdminDesktopPanels()
      .then((panels) => {
        if (!isStillActive()) return;
        return panels.renderAdminActiveTabPanel({
          activeTab,
          bodyHost,
          filters: fbFilters,
          isStillActive,
          onRefreshSummary: refreshSummaryBadges,
          onReloadFeedback: () => {
            if (activeTab === "feedback") {
              renderAdminView();
            }
          }
        });
      })
      .catch(() => {
        if (!isStillActive()) return;
        bodyHost.innerHTML = `<div class="admin-error">UNABLE TO LOAD OWNER ADMIN DATA</div>`;
      });
  };

  fbTabBtn.addEventListener("click", () => {
    activeTab = "feedback";
    renderAdminView();
  });
  flightTabBtn.addEventListener("click", () => {
    activeTab = "flight";
    renderAdminView();
  });
  costsTabBtn.addEventListener("click", () => {
    activeTab = "costs";
    renderAdminView();
  });
  crewTabBtn.addEventListener("click", () => {
    activeTab = "crew";
    renderAdminView();
  });

  onAppEvent("admin_session_changed", () => {
    if (!container.classList.contains("hidden")) {
      renderAdminView();
    }
  });

  onAppEvent("navigate", ({ page }) => {
    if (page === "admin") {
      renderAdminView();
    }
  });

  if (!container.classList.contains("hidden")) {
    renderAdminView();
  }
}
