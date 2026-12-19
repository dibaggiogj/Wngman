import { computeMasterPackCanonicalContentHash } from "@pages/studio/studio-audit-approval";
import {
  buildStudioLabeledField,
  studioBtn,
  studioEl,
  studioTextInput
} from "@pages/studio/studio-tabs-view";
import { apiFetchJson } from "@shared/lib/http";
import {
  formatVolatilePortalAuditorLabel,
  getVolatilePortalSession,
  handlePortalAuthFailure,
  setVolatilePortalSession,
  type PortalOrgSessionInfo,
  type PortalUserSessionInfo,
  type VolatilePortalSessionSnapshot
} from "@shared/lib/portal-session";
import { openCustomModal } from "@shared/ui/toast-modal";

export interface PortalAuditSignHttpResponse {
  readonly ok: boolean;
  readonly orgId: string;
  readonly orgName: string;
  readonly keyId: string;
  readonly algorithm: "ECDSA-P256-SHA256";
  readonly signature: string | null;
  readonly signedAt: string;
  readonly auditedBy: string;
  readonly employeeNumber: string;
}

export function getActiveAuditorPortalSession(): VolatilePortalSessionSnapshot | null {
  const sess = getVolatilePortalSession();
  if (!sess) return null;
  if (sess.user.role !== "ORG_ADMIN" && sess.user.role !== "PACK_AUDITOR") {
    return null;
  }
  return sess;
}

export function openInlinePortalSignModal(onConnected: () => void): void {
  openCustomModal({
    id: "modal_studio_portal_login",
    title: "CONNECT ORG PORTAL (3FA)",
    size: "sm",
    closeOnBackdrop: true,
    render: (body, subHandle) => {
      const emailIn = studioTextInput("inp-studio-portal-email", 120, "AUDITOR@AIRLINE.COM");
      emailIn.type = "email";
      const passIn = studioTextInput("inp-studio-portal-pass", 200, "PORTAL PASSWORD");
      passIn.type = "password";
      const totpIn = studioTextInput("inp-studio-portal-totp", 6, "6-DIGIT TOTP");
      totpIn.inputMode = "numeric";
      const errEl = studioEl(
        "div",
        "studio-inline-error-flag hidden",
        "",
        "studio-portal-login-err"
      );
      const cancelB = studioBtn(
        "CANCEL",
        "btn-secondary",
        () => subHandle.close(),
        "btn-studio-portal-cancel"
      );
      const loginB = studioBtn(
        "SIGN IN",
        "btn-primary",
        () => {
          const email = emailIn.value.trim();
          const password = passIn.value;
          const totpCode = totpIn.value.trim();
          if (!email || !password || !/^\d{6}$/.test(totpCode)) {
            errEl.textContent = "ENTER CORPORATE EMAIL, PASSWORD & 6-DIGIT TOTP.";
            errEl.classList.remove("hidden");
            return;
          }
          loginB.disabled = true;
          void apiFetchJson<{
            readonly ok: boolean;
            readonly portalToken: string;
            readonly expiresAt: number;
            readonly user: PortalUserSessionInfo;
            readonly org: PortalOrgSessionInfo;
          }>("/api/portal/login", {
            method: "POST",
            auth: "public",
            body: { email, password, totpCode },
            diagnosticScope: "STUDIO_PORTAL_LOGIN"
          })
            .then((res) => {
              setVolatilePortalSession({
                portalToken: res.portalToken,
                expiresAt: res.expiresAt,
                user: res.user,
                org: res.org
              });
              subHandle.close();
              onConnected();
            })
            .catch((err: unknown) => {
              loginB.disabled = false;
              errEl.textContent = err instanceof Error ? err.message : "PORTAL SIGN-IN FAILED";
              errEl.classList.remove("hidden");
            });
        },
        "btn-studio-portal-submit"
      );
      const act = studioEl("div", "modal-actions");
      act.append(cancelB, loginB);
      const wrap = studioEl("div", "studio-detail-pane");
      wrap.append(
        buildStudioLabeledField("CORPORATE EMAIL", emailIn.id, emailIn),
        buildStudioLabeledField("PASSWORD", passIn.id, passIn),
        buildStudioLabeledField("6-DIGIT TOTP", totpIn.id, totpIn),
        errEl,
        act
      );
      body.appendChild(wrap);
    }
  });
}

export function buildStudioPortalSigningStatusBar(
  auditedByIn: HTMLInputElement,
  onSessionUpdated: () => void
): { readonly barEl: HTMLElement; readonly refresh: () => void } {
  const barEl = studioEl(
    "div",
    "studio-inline-actions slashed-nums",
    undefined,
    "studio-audit-portal-bar"
  );
  const refresh = (): void => {
    barEl.textContent = "";
    const sess = getVolatilePortalSession();
    const canSign = getActiveAuditorPortalSession();
    if (canSign) {
      if (!auditedByIn.value.trim()) {
        auditedByIn.value = formatVolatilePortalAuditorLabel(canSign.user);
      }
      const keyTag = canSign.org.trust.activeKey?.keyId ?? "ECDSA-P256";
      barEl.appendChild(
        studioEl(
          "span",
          "studio-g2-note slashed-nums",
          `ORG ECDSA SIGNING ACTIVE • ${canSign.org.name} (${keyTag}) • HASH-ONLY`,
          "studio-audit-portal-status"
        )
      );
      return;
    }
    barEl.append(
      studioEl(
        "span",
        "studio-g2-note",
        sess
          ? `SIGNED IN AS ${sess.user.role} (SIGNING REQUIRES PACK_AUDITOR OR ORG_ADMIN)`
          : "AIR-GAPPED LOCAL SHA-256 MODE",
        "studio-audit-portal-status"
      ),
      studioBtn(
        "CONNECT ORG PORTAL (OPTIONAL)",
        "btn-secondary btn-xs",
        () => {
          openInlinePortalSignModal(() => {
            refresh();
            onSessionUpdated();
          });
        },
        "btn-studio-audit-connect-portal"
      )
    );
  };
  refresh();
  return { barEl, refresh };
}

export async function requestPortalHashOnlyAuditSign(params: {
  readonly archiveBytes: Uint8Array;
  readonly packId: string;
  readonly version: string;
  readonly verdict: "PASS" | "FAIL";
  readonly findingsSummary?: string;
}): Promise<PortalAuditSignHttpResponse | null> {
  if (!getActiveAuditorPortalSession()) return null;
  const canonicalSha256 = await computeMasterPackCanonicalContentHash(params.archiveBytes);
  return apiFetchJson<PortalAuditSignHttpResponse>("/api/portal/audit-sign", {
    method: "POST",
    auth: "portal",
    body: {
      packId: params.packId,
      version: params.version,
      canonicalSha256,
      verdict: params.verdict,
      ...(params.findingsSummary ? { findingsSummary: params.findingsSummary } : {})
    },
    diagnosticScope: "PORTAL_AUDIT_SIGN"
  });
}

export { handlePortalAuthFailure };
