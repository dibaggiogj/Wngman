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
import { createDomBtn, createDomEl } from "@shared/ui/dom";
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

  const header = createDomEl("div", "page-header");
  const titleCol = createDomEl("div");
  const emailSub = createDomEl("div", "muted");
  emailSub.style.fontSize = "0.74rem";
  emailSub.style.fontWeight = "800";
  titleCol.append(createDomEl("h1", undefined, "OWNER ADMIN PANEL"), emailSub);

  const headerActions = createDomEl("div", "page-header-actions");
  const lockBtn = createDomBtn("btn-danger-sm", "LOCK ADMIN", () => {
    void logoutAdminSession().finally(() => {
      showToast("ADMIN SESSION LOCKED", "info");
      emitAppEvent("navigate", { page: "profile", pushHistory: false });
    });
  });
  const backBtn = createDomBtn("btn-secondary", "← PROFILE", () =>
    emitAppEvent("navigate", { page: "profile" })
  );
  headerActions.append(lockBtn, backBtn);
  header.append(titleCol, headerActions);

  const tabBar = createDomEl("div", "admin-tab-bar");

  const makeTabWithBadge = (
    id: string,
    label: string,
    active = false
  ): { readonly btn: HTMLButtonElement; readonly badge: HTMLSpanElement } => {
    const btn = createDomBtn(
      active ? "admin-tab-btn active" : "admin-tab-btn",
      undefined,
      undefined,
      id
    );
    const badge = createDomEl("span", "admin-badge hidden");
    btn.append(createDomEl("span", undefined, label), badge);
    return { btn, badge };
  };

  const fbTab = makeTabWithBadge("admin-tab-feedback", "FEEDBACK INBOX", true);
  const fbTabBtn = fbTab.btn;
  const fbBadge = fbTab.badge;

  const flightTabBtn = createDomBtn(
    "admin-tab-btn",
    undefined,
    undefined,
    "admin-tab-flight"
  );
  setTwoDisplayHeading(flightTabBtn, "FLIGHT API", "QUOTA", " & ");

  const costsTab = makeTabWithBadge("admin-tab-costs", "COSTS LEDGER");
  const costsTabBtn = costsTab.btn;
  const costsBadge = costsTab.badge;

  const crewTabBtn = createDomBtn(
    "admin-tab-btn",
    undefined,
    undefined,
    "admin-tab-crew"
  );
  setTwoDisplayHeading(crewTabBtn, "CREW QR", "SECURITY", " & ");

  tabBar.append(fbTabBtn, flightTabBtn, costsTabBtn, crewTabBtn);

  const bodyHost = createDomEl("div");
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
      .catch(() => {});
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
      const lockedCard = createDomEl("div", "admin-card");
      const msg = createDomEl(
        "div",
        undefined,
        "UNLOCK WITH YOUR OWNER EMAIL, LASTPASS PASSWORD, AND GOOGLE AUTHENTICATOR 6-DIGIT TOTP CODE."
      );
      msg.style.fontWeight = "800";
      lockedCard.append(
        msg,
        createDomBtn("btn-primary", "UNLOCK OWNER ADMIN", () => {
          openOwnerUnlockModal(() => renderAdminView());
        })
      );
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
      bodyHost.innerHTML = "";
      bodyHost.appendChild(
        createDomEl(
          "div",
          "admin-error",
          "CONNECT TO INTERNET TO LOAD OWNER ADMIN DATA"
        )
      );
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
            if (activeTab === "feedback") renderAdminView();
          }
        });
      })
      .catch(() => {
        if (!isStillActive()) return;
        bodyHost.innerHTML = "";
        bodyHost.appendChild(
          createDomEl("div", "admin-error", "UNABLE TO LOAD OWNER ADMIN DATA")
        );
      });
  };

  for (const [btn, tab] of [
    [fbTabBtn, "feedback"],
    [flightTabBtn, "flight"],
    [costsTabBtn, "costs"],
    [crewTabBtn, "crew"]
  ] as const) {
    btn.addEventListener("click", () => {
      activeTab = tab;
      renderAdminView();
    });
  }

  onAppEvent("admin_session_changed", () => {
    if (!container.classList.contains("hidden")) renderAdminView();
  });

  onAppEvent("navigate", ({ page }) => {
    if (page === "admin") renderAdminView();
  });

  if (!container.classList.contains("hidden")) renderAdminView();
}
