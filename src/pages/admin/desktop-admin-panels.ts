import {
  handleAdminAuthFailure,
  isAdminSessionUnlocked,
  storeUnlockedAdminSession
} from "@pages/admin/admin-auth";
import {
  renderAdminCostsTab,
  renderAdminCrewSecurityTab,
  renderAdminFlightQuotaTab
} from "@pages/admin/admin-tabs";
import {
  formatFeedbackItemForBugTriageMarkdown,
  renderAdminFeedbackInboxPanel,
  type AdminFeedbackItem
} from "@pages/admin/desktop-admin-feedback";
import { renderAdminOrgsPanel } from "@pages/admin/desktop-admin-orgs";
import { renderAdminTrialsPanel } from "@pages/admin/desktop-admin-trials";
import { apiFetchJson } from "@shared/lib/http";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import {
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";

export {
  formatFeedbackItemForBugTriageMarkdown,
  type AdminFeedbackItem
};

interface AdminLoginResponse {
  readonly ok: boolean;
  readonly adminToken: string;
  readonly email: string;
}

export type AdminTabId = "feedback" | "flight" | "costs" | "crew";

interface AdminSummaryResponse {
  readonly openFeedback: number;
  readonly unsubmittedCosts: number;
}

export interface AdminFeedbackFilterState {
  category: string;
  status: string;
}

export function fetchAndApplyAdminSummaryBadges(options: {
  readonly fbBadge: HTMLElement;
  readonly costsBadge: HTMLElement;
  readonly isCurrentSummaryReq: () => boolean;
}): void {
  if (!isAdminSessionUnlocked()) return;
  void apiFetchJson<AdminSummaryResponse>("/api/admin/summary", {
    auth: "admin",
    diagnosticScope: "ADMIN_SUMMARY"
  })
    .then((sum) => {
      if (!options.isCurrentSummaryReq()) return;
      options.fbBadge.textContent = String(sum.openFeedback);
      options.fbBadge.classList.toggle("hidden", !(sum.openFeedback > 0));
      options.costsBadge.textContent = String(sum.unsubmittedCosts);
      options.costsBadge.classList.toggle(
        "hidden",
        !(sum.unsubmittedCosts > 0)
      );
    })
    .catch((err: unknown) => {
      handleAdminAuthFailure(err);
    });
}

export async function renderAdminActiveTabPanel(options: {
  readonly activeTab: AdminTabId;
  readonly bodyHost: HTMLElement;
  readonly filters: AdminFeedbackFilterState;
  readonly isStillActive: () => boolean;
  readonly onRefreshSummary: () => void;
  readonly onReloadFeedback: () => void;
}): Promise<void> {
  if (options.activeTab === "feedback") {
    await renderAdminFeedbackInboxPanel(options);
    return;
  }
  if (options.activeTab === "flight") {
    await renderAdminFlightQuotaTab(options.bodyHost, options.isStillActive);
    return;
  }
  if (options.activeTab === "costs") {
    await renderAdminCostsTab(
      options.bodyHost,
      options.onRefreshSummary,
      options.isStillActive
    );
    return;
  }

  options.bodyHost.innerHTML = "";
  let crewPanelMode: "groups" | "trials" | "orgs" = "groups";
  let crewPanelSeq = 0;

  const modeBar = createDomEl("div", "admin-subtab-bar");
  const groupsModeBtn = createDomBtn(
    "mode-tab-btn active",
    "CREW GROUPS & QR",
    undefined,
    "btn-admin-mode-groups"
  );
  const trialsModeBtn = createDomBtn(
    "mode-tab-btn",
    "PASS & TRIALS",
    undefined,
    "btn-admin-mode-trials"
  );
  const orgsModeBtn = createDomBtn(
    "mode-tab-btn",
    "AIRLINE ORGS & PORTAL",
    undefined,
    "btn-admin-mode-orgs"
  );
  modeBar.append(groupsModeBtn, trialsModeBtn, orgsModeBtn);

  const subViewHost = createDomEl("div");
  subViewHost.style.display = "flex";
  subViewHost.style.flexDirection = "column";
  subViewHost.style.gap = "12px";

  options.bodyHost.append(modeBar, subViewHost);

  const syncCrewOrTrialsMode = async (): Promise<void> => {
    crewPanelSeq += 1;
    const expected = crewPanelSeq;
    const isModeActive = (): boolean =>
      options.isStillActive() && expected === crewPanelSeq;
    groupsModeBtn.classList.toggle("active", crewPanelMode === "groups");
    trialsModeBtn.classList.toggle("active", crewPanelMode === "trials");
    orgsModeBtn.classList.toggle("active", crewPanelMode === "orgs");
    if (crewPanelMode === "groups") {
      await renderAdminCrewSecurityTab(subViewHost, isModeActive);
    } else if (crewPanelMode === "trials") {
      await renderAdminTrialsPanel(subViewHost, isModeActive);
    } else {
      await renderAdminOrgsPanel(subViewHost, isModeActive);
    }
  };

  groupsModeBtn.addEventListener("click", () => {
    if (crewPanelMode === "groups") return;
    crewPanelMode = "groups";
    void syncCrewOrTrialsMode();
  });

  trialsModeBtn.addEventListener("click", () => {
    if (crewPanelMode === "trials") return;
    crewPanelMode = "trials";
    void syncCrewOrTrialsMode();
  });

  orgsModeBtn.addEventListener("click", () => {
    if (crewPanelMode === "orgs") return;
    crewPanelMode = "orgs";
    void syncCrewOrTrialsMode();
  });

  await syncCrewOrTrialsMode();
}

export function openOwnerUnlockModalImpl(onUnlocked?: () => void): void {
  openCustomModal({
    title: "OWNER ADMIN UNLOCK (3FA)",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const form = document.createElement("form");
      form.className = "fb-form-stack";

      const emailGroup = document.createElement("div");
      emailGroup.className = "field-group";
      const emailLbl = document.createElement("label");
      emailLbl.textContent = "OWNER EMAIL";
      const emailInput = document.createElement("input");
      emailInput.type = "email";
      emailInput.required = true;
      emailInput.autocomplete = "username";
      emailInput.placeholder = "OWNER EMAIL...";
      emailGroup.append(emailLbl, emailInput);

      const passGroup = document.createElement("div");
      passGroup.className = "field-group";
      const passLbl = document.createElement("label");
      passLbl.textContent = "ADMIN PASSWORD";
      const passInput = document.createElement("input");
      passInput.type = "password";
      passInput.required = true;
      passInput.autocomplete = "current-password";
      passInput.placeholder = "PASSWORD...";
      passGroup.append(passLbl, passInput);

      const totpGroup = document.createElement("div");
      totpGroup.className = "field-group";
      const totpLbl = document.createElement("label");
      totpLbl.textContent = "AUTHENTICATOR CODE (6-DIGIT)";
      const totpInput = document.createElement("input");
      totpInput.type = "text";
      totpInput.inputMode = "numeric";
      totpInput.pattern = "[0-9]*";
      totpInput.maxLength = 6;
      totpInput.required = true;
      totpInput.autocomplete = "one-time-code";
      totpInput.placeholder = "000000";
      totpGroup.append(totpLbl, totpInput);

      const errBox = document.createElement("div");
      errBox.className = "admin-error hidden";

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const submitBtn = document.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "btn-primary";
      submitBtn.textContent = "VERIFY & UNLOCK";

      actions.append(cancelBtn, submitBtn);
      form.append(emailGroup, passGroup, totpGroup, errBox, actions);
      bodyEl.appendChild(form);

      form.addEventListener("submit", (ev: SubmitEvent) => {
        ev.preventDefault();
        const email = emailInput.value.trim().toLowerCase();
        const password = passInput.value;
        const totpCode = totpInput.value.trim().replace(/\s+/g, "");

        if (!email || !password || !/^\d{6}$/.test(totpCode)) {
          errBox.textContent = "ENTER EMAIL, PASSWORD, AND 6-DIGIT TOTP CODE";
          errBox.classList.remove("hidden");
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = "VERIFYING...";
        errBox.classList.add("hidden");

        void (async () => {
          try {
            const res = await apiFetchJson<AdminLoginResponse>(
              "/api/admin/login",
              {
                method: "POST",
                auth: "public",
                body: { email, password, totpCode },
                diagnosticScope: "ADMIN_AUTH"
              }
            );
            if (!res.ok || !res.adminToken) {
              throw new Error("ADMIN VERIFICATION REJECTED");
            }
            storeUnlockedAdminSession(res.adminToken, res.email || email);
            handle.close();
            showToast("OWNER ADMIN UNLOCKED", "success");
            onUnlocked?.();
          } catch (err: unknown) {
            submitBtn.disabled = false;
            submitBtn.textContent = "VERIFY & UNLOCK";
            errBox.textContent =
              err instanceof Error
                ? err.message
                : "INVALID CREDENTIALS OR TOTP";
            errBox.classList.remove("hidden");
          }
        })();
      });
    }
  });
}
