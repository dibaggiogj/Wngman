import "@shared/styles/portal.css";

import { renderPortalAuthView } from "@pages/portal/portal-auth-view";
import { renderPortalSpacesTab } from "@pages/portal/portal-spaces-tab";
import { renderPortalSsoTab } from "@pages/portal/portal-sso-tab";
import {
  renderPortalAuditLogTab,
  renderPortalGovernanceTab,
  renderPortalTeamTab
} from "@pages/portal/portal-team-gov-tabs";
import {
  enterPortalVolatileTheme,
  exitPortalVolatileTheme,
  getPortalVolatileTheme,
  portalBtn,
  portalEl,
  reassertPortalVolatileTheme,
  setPortalVolatileTheme,
  type PortalBootstrapResponse,
  type PortalTabId,
  type PortalThemeMode
} from "@pages/portal/portal-types";
import { apiFetchJson } from "@shared/lib/http";
import {
  clearVolatilePortalSession,
  getVolatilePortalSession,
  handlePortalAuthFailure,
  setVolatilePortalSession
} from "@shared/lib/portal-session";
import { showToast } from "@shared/ui/toast-modal";

export interface PortalPageController {
  unmount(): void;
}

export interface MountPortalPageOptions {
  readonly hostEl: HTMLElement;
  readonly onExitToMechanicApp: () => void;
}

function resolveAllowedTabsForRole(role: string): PortalTabId[] {
  if (role === "ORG_ADMIN") return ["spaces", "team", "governance", "sso", "audit"];
  if (role === "STATION_ADMIN") return ["spaces", "audit"];
  return ["governance", "audit"];
}

export function mountPortalPage(options: MountPortalPageOptions): PortalPageController {
  const { hostEl, onExitToMechanicApp } = options;
  let mounted = true;
  let renderSeq = 0;
  let activeTab: PortalTabId = "spaces";
  let cachedBoot: PortalBootstrapResponse | null = null;

  enterPortalVolatileTheme();
  document.body.classList.add("portal-mode-active");
  const prevDocTitle = document.title;
  document.title = "DownLock HUD — Airline Admin Portal";

  const onWindowFocus = (): void => {
    if (mounted) reassertPortalVolatileTheme();
  };
  const onVisChange = (): void => {
    if (mounted && document.visibilityState === "visible") {
      reassertPortalVolatileTheme();
    }
  };
  const onPortalHashChange = (): void => {
    if (
      mounted &&
      !getVolatilePortalSession() &&
      (location.hash.includes("sso=") ||
        location.hash.includes("sso_error=") ||
        location.hash.includes("invite="))
    ) {
      void refreshPortalWorkspace();
    }
  };
  window.addEventListener("focus", onWindowFocus);
  window.addEventListener("hashchange", onPortalHashChange);
  document.addEventListener("visibilitychange", onVisChange);

  hostEl.textContent = "";
  const root = portalEl("div", "portal-root", undefined, "portal-root");
  const header = portalEl("header", "portal-header");
  const bannerHost = portalEl("div");
  const tabsHost = portalEl("nav", "portal-tabs-bar", undefined, "portal-nav-tabs");
  tabsHost.setAttribute("aria-label", "PORTAL SECTIONS");
  const contentHost = portalEl("main", undefined, undefined, "portal-main-content");
  const flyerSheet = portalEl(
    "section",
    "portal-print-flyer-sheet",
    undefined,
    "portal-print-flyer-sheet"
  );

  root.append(header, bannerHost, tabsHost, contentHost, flyerSheet);
  hostEl.appendChild(root);

  const renderHeader = (): void => {
    header.textContent = "";
    const sess = getVolatilePortalSession();
    const left = portalEl("div", "portal-brand-cluster");
    left.append(
      portalEl("span", "portal-wordmark", "DOWNLOCK"),
      portalEl("span", "portal-surface-tag", "AIRLINE PORTAL")
    );
    if (sess) {
      left.appendChild(
        portalEl(
          "span",
          "portal-surface-tag slashed-nums",
          `${sess.org.name} • ${sess.user.role}`,
          "portal-session-badge"
        )
      );
    }

    const right = portalEl("div", "portal-header-controls");
    const themeGroup = portalEl("div", "portal-theme-group");
    const curTheme = getPortalVolatileTheme();
    for (const mode of ["dark", "light", "stealth"] as const satisfies readonly PortalThemeMode[]) {
      const tBtn = portalBtn(
        mode.toUpperCase(),
        `portal-theme-btn${curTheme === mode ? " active" : ""}`,
        () => {
          setPortalVolatileTheme(mode);
          renderHeader();
        },
        `btn-portal-theme-${mode}`
      );
      themeGroup.appendChild(tBtn);
    }
    right.appendChild(themeGroup);

    if (
      sess &&
      (sess.user.role === "ORG_ADMIN" || sess.user.role === "PACK_AUDITOR")
    ) {
      right.appendChild(
        portalBtn(
          "STUDIO AUDIT",
          "btn-secondary btn-xs",
          () => {
            location.hash = "#studio";
          },
          "btn-portal-header-studio"
        )
      );
    }

    if (sess) {
      right.appendChild(
        portalBtn(
          "SIGN OUT",
          "btn-secondary btn-xs",
          () => {
            void apiFetchJson("/api/portal/logout", {
              method: "POST",
              auth: "portal",
              body: {},
              diagnosticScope: "PORTAL_LOGOUT"
            }).catch(() => {});
            clearVolatilePortalSession();
            cachedBoot = null;
            showToast("PORTAL SESSION CLOSED", "info");
            void refreshPortalWorkspace();
          },
          "btn-portal-logout"
        )
      );
    }

    right.appendChild(
      portalBtn(
        "EXIT TO HUD",
        "btn-secondary btn-xs",
        onExitToMechanicApp,
        "btn-portal-exit-hud"
      )
    );

    header.append(left, right);
  };

  const renderActiveTabBody = (): void => {
    if (!cachedBoot || !mounted) return;
    const boot = cachedBoot;
    const allowedTabs = resolveAllowedTabsForRole(boot.user.role);
    if (!allowedTabs.includes(activeTab)) {
      activeTab = allowedTabs[0]!;
    }

    bannerHost.textContent = "";
    if (boot.org.billingHold) {
      bannerHost.appendChild(
        portalEl(
          "div",
          "portal-banner-danger",
          "ORGANIZATION ACCOUNT IS ON BILLING HOLD — READ-ONLY ACCESS UNTIL CLEARED BY SUPPORT.",
          "portal-billing-hold-banner"
        )
      );
    }

    tabsHost.textContent = "";
    tabsHost.classList.remove("hidden");
    const tabLabels: Record<PortalTabId, string> = {
      spaces: "CREW SPACES & QR",
      team: "TEAM & ROLES",
      governance: "PACK GOVERNANCE",
      sso: "ENTERPRISE SSO",
      audit: "AUDIT LOG"
    };
    for (const tabId of allowedTabs) {
      const btn = portalBtn(
        tabLabels[tabId],
        `portal-tab-btn${activeTab === tabId ? " active" : ""}`,
        () => {
          if (activeTab === tabId) return;
          activeTab = tabId;
          renderActiveTabBody();
        },
        `btn-portal-tab-${tabId}`
      );
      tabsHost.appendChild(btn);
    }

    renderSeq += 1;
    const seq = renderSeq;
    const isCurrent = (): boolean => mounted && seq === renderSeq;
    const onSessionExpired = (): void => {
      cachedBoot = null;
      showToast("PORTAL SESSION EXPIRED OR REVOKED", "error");
      void refreshPortalWorkspace();
    };
    const onReload = (): void => {
      void refreshPortalWorkspace();
    };

    if (activeTab === "spaces") {
      renderPortalSpacesTab({
        host: contentHost,
        flyerSheet,
        boot,
        onReload,
        onSessionExpired
      });
    } else if (activeTab === "team") {
      renderPortalTeamTab({
        host: contentHost,
        boot,
        onReload,
        onSessionExpired
      });
    } else if (activeTab === "governance") {
      renderPortalGovernanceTab({
        host: contentHost,
        boot,
        onReload,
        onSessionExpired
      });
    } else if (activeTab === "sso") {
      renderPortalSsoTab({
        host: contentHost,
        boot,
        onReload,
        onSessionExpired
      });
    } else {
      void renderPortalAuditLogTab({
        host: contentHost,
        boot,
        isCurrent,
        onSessionExpired
      });
    }
  };

  const refreshPortalWorkspace = async (): Promise<void> => {
    if (!mounted) return;
    renderHeader();
    const sess = getVolatilePortalSession();
    if (!sess) {
      bannerHost.textContent = "";
      tabsHost.textContent = "";
      tabsHost.classList.add("hidden");
      renderPortalAuthView({
        host: contentHost,
        onAuthenticated: () => {
          void refreshPortalWorkspace();
        }
      });
      return;
    }

    renderSeq += 1;
    const seq = renderSeq;
    try {
      const boot = await apiFetchJson<PortalBootstrapResponse>(
        "/api/portal/bootstrap",
        {
          auth: "portal",
          diagnosticScope: "PORTAL_BOOTSTRAP"
        }
      );
      if (!mounted || seq !== renderSeq) return;
      cachedBoot = boot;
      setVolatilePortalSession({
        portalToken: sess.portalToken,
        expiresAt: sess.expiresAt,
        user: boot.user,
        org: boot.org
      });
      renderHeader();
      renderActiveTabBody();
    } catch (err: unknown) {
      if (!mounted || seq !== renderSeq) return;
      if (handlePortalAuthFailure(err)) {
        cachedBoot = null;
        showToast("PORTAL SESSION REVOKED OR EXPIRED", "error");
        void refreshPortalWorkspace();
        return;
      }
      contentHost.textContent = "";
      contentHost.appendChild(
        portalEl(
          "div",
          "portal-banner-danger",
          err instanceof Error ? err.message : "UNABLE TO LOAD PORTAL WORKSPACE"
        )
      );
    }
  };

  void refreshPortalWorkspace();

  return {
    unmount(): void {
      if (!mounted) return;
      mounted = false;
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("hashchange", onPortalHashChange);
      document.removeEventListener("visibilitychange", onVisChange);
      document.body.classList.remove("portal-mode-active", "portal-printing-flyer");
      document.title = prevDocTitle;
      exitPortalVolatileTheme();
      hostEl.textContent = "";
    }
  };
}
