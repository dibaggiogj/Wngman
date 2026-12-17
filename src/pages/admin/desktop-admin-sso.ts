import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import { apiFetchJson } from "@shared/lib/http";
import type { PortalOrgSessionInfo } from "@shared/lib/portal-session";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

export interface AdminOrgSsoSummary {
  readonly enabled: boolean;
  readonly enforceSso: boolean;
  readonly verifiedDomains: readonly string[];
  readonly issuerUrl: string;
  readonly hasClientSecret: boolean;
  readonly secretExpiresAt: number;
  readonly lastTestedAt: number;
  readonly updatedAt: number;
}

function formatSecretExpiryNote(secretExpiresAt: number): string {
  if (!secretExpiresAt || !Number.isFinite(secretExpiresAt) || secretExpiresAt <= 0) {
    return "";
  }
  const ymd = new Date(secretExpiresAt).toISOString().slice(0, 10);
  const remDays = Math.ceil((secretExpiresAt - Date.now()) / 86_400_000);
  if (remDays <= 0) return ` • SECRET EXPIRED (${ymd})`;
  if (remDays <= 30) return ` • SECRET EXPIRES IN ${remDays}D (${ymd})`;
  return ` • SECRET EXP ${ymd}`;
}

export function renderAdminOrgSsoBreakGlassRow(
  org: PortalOrgSessionInfo,
  sso: AdminOrgSsoSummary | undefined,
  onReload: () => void
): HTMLElement {
  const row = createDomEl("div", "admin-list-item");
  row.dataset.ssoOrgId = org.orgId;

  const top = createDomEl("div", "admin-item-head");
  const modeLabel = sso?.enabled
    ? sso.enforceSso
      ? "SSO: ENFORCED (3FA BLOCKED)"
      : "SSO: ENABLED (3FA ALLOWED)"
    : "SSO: DISABLED";
  const domText =
    sso && sso.verifiedDomains.length > 0
      ? `DOMAINS: ${sso.verifiedDomains.map((d) => d.toUpperCase()).join(", ")}`
      : "DOMAINS: NONE";
  const expiryText = sso?.hasClientSecret ? formatSecretExpiryNote(sso.secretExpiresAt) : "";

  top.append(
    createDomEl("span", "slashed-nums", `${modeLabel} • ${domText}${expiryText}`)
  );
  row.appendChild(top);

  if (sso?.enforceSso) {
    const acts = createDomEl("div", "admin-item-actions");
    const breakBtn = createDomBtn("btn-danger-sm", "DISABLE ENFORCE SSO", () => {
      void openConfirmModal({
        message: `EMERGENCY BREAK-GLASS: DISABLE ENFORCE SSO FOR ${org.name}? PASSWORD + 6-DIGIT TOTP SIGN-IN WILL BE RESTORED IMMEDIATELY WHILE VERIFIED DOMAINS & OIDC CONFIG STAY INTACT.`,
        confirmLabel: "DISABLE ENFORCE SSO",
        cancelLabel: "CANCEL",
        tone: "danger"
      }).then((confirmed) => {
        if (!confirmed) return;
        breakBtn.disabled = true;
        void apiFetchJson(`/api/admin/orgs/${org.orgId}/sso-break-glass`, {
          method: "POST",
          auth: "admin",
          body: {},
          diagnosticScope: "ADMIN_ORGS_SSO_BREAKGLASS"
        })
          .then(() => {
            showToast("ENFORCE SSO DISABLED — 3FA RESTORED", "success");
            onReload();
          })
          .catch((e: unknown) => {
            breakBtn.disabled = false;
            if (!handleAdminAuthFailure(e)) {
              showToast(e instanceof Error ? e.message : "BREAK-GLASS FAILED", "error");
            }
          });
      });
    });
    breakBtn.dataset.action = "sso-break-glass-disable";
    acts.appendChild(breakBtn);
    row.appendChild(acts);
  }

  return row;
}
