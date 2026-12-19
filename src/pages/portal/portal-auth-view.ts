import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import {
  extractPortalHashQueryParam,
  extractPortalInviteTokenFromHash,
  portalBtn,
  portalEl,
  portalField,
  portalInput,
  type PortalOrgSessionInfo,
  type PortalUserSessionInfo
} from "@pages/portal/portal-types";
import { apiFetchJson } from "@shared/lib/http";
import { setVolatilePortalSession } from "@shared/lib/portal-session";
import { showToast } from "@shared/ui/toast-modal";

interface PortalAuthSuccessResponse {
  readonly ok: boolean;
  readonly portalToken: string;
  readonly expiresAt: number;
  readonly user: PortalUserSessionInfo;
  readonly org: PortalOrgSessionInfo;
}

interface PortalHrdDiscoverResponse {
  readonly ok: boolean;
  readonly mode: "password_totp" | "sso_optional" | "sso_required";
  readonly ssoRequired: boolean;
  readonly orgId?: string;
  readonly ssoLoginPath?: string;
}

interface PortalInviteInspectResponse {
  readonly ok: boolean;
  readonly user: PortalUserSessionInfo;
  readonly orgName: string;
  readonly totpSecretBase32: string;
  readonly otpauthUri: string;
}

const SSO_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  PORTAL_USER_NOT_INVITED:
    "YOUR CORPORATE ACCOUNT IS NOT INVITED TO THIS AIRLINE PORTAL — CONTACT YOUR ORG_ADMIN.",
  OIDC_SUBJECT_MISMATCH: "SSO DIRECTORY IDENTITY CHANGED FOR THIS EMAIL — CONTACT YOUR ORG_ADMIN.",
  OIDC_DOMAIN_UNVERIFIED: "YOUR CORPORATE EMAIL DOMAIN IS NOT DNS-VERIFIED FOR THIS ORGANIZATION.",
  OIDC_STATE_INVALID: "SSO TRANSACTION EXPIRED OR INVALID — START SIGN-IN AGAIN.",
  OIDC_IDP_DENIED: "COMPANY IDENTITY PROVIDER DENIED OR CANCELLED SIGN-IN.",
  PORTAL_USER_DISABLED: "YOUR PORTAL ACCOUNT IS CURRENTLY DISABLED."
};

function scrubPortalQueryFromHash(): void {
  if (typeof history !== "undefined" && typeof location !== "undefined") {
    if (location.hash.includes("?")) {
      history.replaceState(history.state, "", `${location.pathname}${location.search}#portal`);
    }
  }
}

export function renderPortalAuthView(params: {
  readonly host: HTMLElement;
  readonly onAuthenticated: () => void;
}): void {
  const { host, onAuthenticated } = params;
  host.textContent = "";

  const currentHash = typeof location !== "undefined" ? location.hash : "";
  const initialInviteToken = extractPortalInviteTokenFromHash(currentHash);
  const initialSsoComplete = extractPortalHashQueryParam(currentHash, "sso") === "complete";
  const initialSsoError = extractPortalHashQueryParam(currentHash, "sso_error");

  let mode: "login" | "invite" = initialInviteToken ? "invite" : "login";
  let inspectedInvite: PortalInviteInspectResponse | null = null;
  let activeInviteToken = initialInviteToken;
  let hrdEmail = "";
  let hrdTtlHours = 4;
  let hrdResult: PortalHrdDiscoverResponse | null = null;
  let showOptional3faFallback = false;
  let initialBannerError = initialSsoError
    ? (SSO_ERROR_MESSAGES[initialSsoError] ?? `ENTERPRISE SSO SIGN-IN FAILED (${initialSsoError})`)
    : "";

  if (initialSsoComplete || initialSsoError) {
    scrubPortalQueryFromHash();
  }

  const shell = portalEl("div", "portal-auth-shell", undefined, "portal-auth-shell");
  const modeBar = portalEl("div", "portal-tabs-bar");
  const loginTabBtn = portalBtn(
    "PORTAL SIGN IN",
    "portal-tab-btn",
    () => {
      mode = "login";
      renderCard();
    },
    "btn-portal-auth-mode-login"
  );
  const inviteTabBtn = portalBtn(
    "ACCEPT INVITE & TOTP SETUP",
    "portal-tab-btn",
    () => {
      mode = "invite";
      renderCard();
    },
    "btn-portal-auth-mode-invite"
  );
  modeBar.append(loginTabBtn, inviteTabBtn);

  const card = portalEl("div", "portal-card");
  shell.append(modeBar, card);
  host.appendChild(shell);

  if (initialSsoComplete) {
    card.appendChild(
      portalEl(
        "div",
        "portal-meta-note",
        "COMPLETING ENTERPRISE SSO VOLATILE-RAM SESSION...",
        "portal-sso-exchanging-note"
      )
    );
    void apiFetchJson<PortalAuthSuccessResponse>("/api/portal/auth/sso/exchange", {
      method: "POST",
      auth: "public",
      body: {},
      diagnosticScope: "PORTAL_SSO_EXCHANGE"
    })
      .then((res) => {
        setVolatilePortalSession({
          portalToken: res.portalToken,
          expiresAt: res.expiresAt,
          user: res.user,
          org: res.org
        });
        showToast(`SIGNED IN VIA COMPANY SSO • ${res.org.name}`, "success");
        onAuthenticated();
      })
      .catch((err: unknown) => {
        initialBannerError =
          err instanceof Error ? err.message : "SSO SESSION HANDOFF EXPIRED — SIGN IN AGAIN";
        renderCard();
      });
    return;
  }

  const inspectToken = (token: string, errBox: HTMLElement): void => {
    const clean = token.trim();
    if (clean.length < 16) {
      errBox.textContent = "PASTE A VALID SINGLE-USE PORTAL INVITE TOKEN.";
      errBox.classList.remove("hidden");
      return;
    }
    errBox.classList.add("hidden");
    void apiFetchJson<PortalInviteInspectResponse>("/api/portal/invite/inspect", {
      method: "POST",
      auth: "public",
      body: { inviteToken: clean },
      diagnosticScope: "PORTAL_INVITE_INSPECT"
    })
      .then((res) => {
        activeInviteToken = clean;
        inspectedInvite = res;
        renderCard();
      })
      .catch((err: unknown) => {
        inspectedInvite = null;
        errBox.textContent =
          err instanceof Error ? err.message : "INVALID OR EXPIRED PORTAL INVITE";
        errBox.classList.remove("hidden");
      });
  };

  const renderLoginMode = (): void => {
    const title = portalEl("h2", "portal-card-title", "AIRLINE PORTAL SIGN IN");
    const sub = portalEl(
      "div",
      "portal-meta-note",
      "VOLATILE-RAM SESSION • ENTERPRISE OIDC SSO OR 3FA (PASSWORD + 6-DIGIT TOTP)"
    );

    const emailIn = portalInput("inp-portal-login-email", 120, "ADMIN@AIRLINE.COM", "email");
    emailIn.value = hrdEmail;
    emailIn.readOnly = Boolean(hrdResult);

    const ttlSel = portalEl("select", undefined, undefined, "sel-portal-login-ttl");
    for (const h of [1, 4, 8] as const) {
      const opt = portalEl("option", undefined, `${h} HOUR${h > 1 ? "S" : ""}`);
      opt.value = String(h);
      if (h === hrdTtlHours) opt.selected = true;
      ttlSel.appendChild(opt);
    }
    ttlSel.addEventListener("change", () => {
      hrdTtlHours = Number(ttlSel.value) || 4;
    });

    const errBox = portalEl(
      "div",
      `portal-banner-danger${initialBannerError ? "" : " hidden"}`,
      initialBannerError,
      "portal-login-error"
    );

    card.append(
      title,
      sub,
      portalField("CORPORATE EMAIL", emailIn),
      portalField("VOLATILE SESSION TTL", ttlSel)
    );

    if (!hrdResult) {
      let discovering = false;
      const runDiscovery = (): void => {
        if (discovering) return;
        const cleanEmail = emailIn.value.trim();
        if (!cleanEmail || !cleanEmail.includes("@")) {
          errBox.textContent = "ENTER YOUR CORPORATE EMAIL ADDRESS TO CONTINUE.";
          errBox.classList.remove("hidden");
          return;
        }
        discovering = true;
        initialBannerError = "";
        errBox.classList.add("hidden");
        continueBtn.disabled = true;
        void apiFetchJson<PortalHrdDiscoverResponse>("/api/portal/auth/discover", {
          method: "POST",
          auth: "public",
          body: { email: cleanEmail },
          diagnosticScope: "PORTAL_HRD_DISCOVER"
        })
          .then((res) => {
            hrdEmail = cleanEmail;
            hrdTtlHours = Number(ttlSel.value) || 4;
            hrdResult = res;
            showOptional3faFallback = res.mode === "password_totp";
            renderCard();
          })
          .catch((err: unknown) => {
            discovering = false;
            continueBtn.disabled = false;
            errBox.textContent = err instanceof Error ? err.message : "UNABLE TO VERIFY DOMAIN";
            errBox.classList.remove("hidden");
          });
      };

      const continueBtn = portalBtn(
        "CONTINUE",
        "btn-primary",
        runDiscovery,
        "btn-portal-hrd-continue"
      );
      emailIn.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter" && !ev.repeat) {
          ev.preventDefault();
          runDiscovery();
        }
      });
      card.append(errBox, continueBtn);
      return;
    }

    const changeEmailBtn = portalBtn(
      "CHANGE EMAIL",
      "btn-secondary btn-xs",
      () => {
        hrdResult = null;
        showOptional3faFallback = false;
        initialBannerError = "";
        renderCard();
      },
      "btn-portal-hrd-change-email"
    );
    card.appendChild(changeEmailBtn);

    if (
      hrdResult.ssoLoginPath &&
      (hrdResult.mode === "sso_required" || hrdResult.mode === "sso_optional")
    ) {
      const ssoPath = `${hrdResult.ssoLoginPath}&ttlHours=${encodeURIComponent(String(hrdTtlHours))}`;
      if (hrdResult.ssoRequired) {
        card.appendChild(
          portalEl(
            "div",
            "portal-banner-caution",
            "ENTERPRISE SSO IS ENFORCED FOR YOUR ORGANIZATION DOMAIN.",
            "portal-sso-enforced-notice"
          )
        );
      }
      const ssoBtn = portalBtn(
        "SIGN IN WITH COMPANY SSO",
        "btn-primary",
        () => {
          ssoBtn.disabled = true;
          window.location.assign(ssoPath);
        },
        "btn-portal-sso-launch"
      );
      card.appendChild(ssoBtn);

      if (!hrdResult.ssoRequired && !showOptional3faFallback) {
        card.appendChild(
          portalBtn(
            "USE PASSWORD + 6-DIGIT TOTP",
            "btn-secondary btn-xs",
            () => {
              showOptional3faFallback = true;
              renderCard();
            },
            "btn-portal-show-3fa-fallback"
          )
        );
      }
    }

    if (!hrdResult.ssoRequired && (hrdResult.mode === "password_totp" || showOptional3faFallback)) {
      const passIn = portalInput("inp-portal-login-password", 200, "PASSWORD", "password");
      const totpIn = portalInput("inp-portal-login-totp", 6, "6-DIGIT TOTP CODE");
      totpIn.inputMode = "numeric";

      const submitBtn = portalBtn(
        "SIGN IN",
        "btn-primary",
        () => {
          const email = emailIn.value.trim();
          const password = passIn.value;
          const totpCode = totpIn.value.trim();
          if (!email || !password || !/^\d{6}$/.test(totpCode)) {
            errBox.textContent = "ENTER CORPORATE EMAIL, PASSWORD & 6-DIGIT TOTP CODE.";
            errBox.classList.remove("hidden");
            return;
          }
          errBox.classList.add("hidden");
          submitBtn.disabled = true;
          void apiFetchJson<PortalAuthSuccessResponse>("/api/portal/login", {
            method: "POST",
            auth: "public",
            body: { email, password, totpCode, ttlHours: Number(ttlSel.value) || 4 },
            diagnosticScope: "PORTAL_LOGIN"
          })
            .then((res) => {
              setVolatilePortalSession({
                portalToken: res.portalToken,
                expiresAt: res.expiresAt,
                user: res.user,
                org: res.org
              });
              showToast(`SIGNED IN • ${res.org.name}`, "success");
              onAuthenticated();
            })
            .catch((err: unknown) => {
              submitBtn.disabled = false;
              errBox.textContent = err instanceof Error ? err.message : "PORTAL SIGN-IN FAILED";
              errBox.classList.remove("hidden");
            });
        },
        "btn-portal-login-submit"
      );

      card.append(
        portalField("PASSWORD", passIn),
        portalField("6-DIGIT TOTP CODE", totpIn),
        errBox,
        submitBtn
      );
      return;
    }

    card.appendChild(errBox);
  };

  const renderInviteMode = (): void => {
    const title = portalEl("h2", "portal-card-title", "ACCEPT SINGLE-USE PORTAL INVITE");
    const errBox = portalEl("div", "portal-banner-danger hidden", "", "portal-invite-error");

    if (!inspectedInvite) {
      const tokIn = portalInput(
        "inp-portal-invite-token",
        256,
        "PASTE SINGLE-USE INVITE TOKEN OR OPEN #portal?invite=..."
      );
      tokIn.value = activeInviteToken;
      const loadBtn = portalBtn(
        "VERIFY INVITE TOKEN",
        "btn-primary",
        () => inspectToken(tokIn.value, errBox),
        "btn-portal-inspect-invite"
      );
      card.append(title, portalField("SINGLE-USE INVITE TOKEN", tokIn), errBox, loadBtn);
      if (activeInviteToken) inspectToken(activeInviteToken, errBox);
      return;
    }

    const inv = inspectedInvite;
    const summary = portalEl(
      "div",
      "portal-banner-caution slashed-nums",
      `${inv.orgName} • ${inv.user.email.toUpperCase()} • ROLE: ${inv.user.role}`,
      "portal-invite-summary"
    );

    const qrWrap = portalEl("div", "portal-space-top");
    const qrFrame = portalEl("div", "portal-qr-frame");
    const canvas = document.createElement("canvas");
    canvas.id = "portal-invite-totp-qr";
    renderQrToCanvas(inv.otpauthUri, canvas, 156);
    qrFrame.appendChild(canvas);

    const keyCol = portalEl("div", "portal-list");
    const secretIn = portalInput("portal-invite-totp-secret", 128, "TOTP KEY");
    secretIn.readOnly = true;
    secretIn.value = inv.totpSecretBase32;
    const copyKeyBtn = portalBtn(
      "COPY TOTP KEY",
      "btn-secondary btn-xs",
      () => {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard
            .writeText(inv.totpSecretBase32)
            .then(() => showToast("TOTP SECRET COPIED", "success"))
            .catch(() => showToast("CLIPBOARD UNAVAILABLE", "error"));
        }
      },
      "btn-portal-copy-totp-key"
    );
    keyCol.append(
      portalEl(
        "div",
        "portal-meta-note",
        "1. SCAN QR IN AUTHENTICATOR APP OR ENTER BASE32 KEY MANUALLY:"
      ),
      secretIn,
      copyKeyBtn
    );
    qrWrap.append(qrFrame, keyCol);

    const nameIn = portalInput("inp-portal-accept-name", 80, "E.G., M. VANCE");
    nameIn.value = inv.user.displayName || "";
    const empIn = portalInput("inp-portal-accept-emp", 32, "E.G., 88412");
    empIn.value = inv.user.employeeNumber || "";
    const passIn = portalInput(
      "inp-portal-accept-password",
      200,
      "MINIMUM 12 CHARACTERS",
      "password"
    );
    const totpIn = portalInput("inp-portal-accept-totp", 6, "6-DIGIT CODE FROM AUTHENTICATOR");
    totpIn.inputMode = "numeric";

    const activateBtn = portalBtn(
      "ACTIVATE PORTAL ACCOUNT",
      "btn-primary",
      () => {
        const password = passIn.value;
        const totpCode = totpIn.value.trim();
        if (password.length < 12) {
          errBox.textContent = "PASSWORD MUST BE AT LEAST 12 CHARACTERS.";
          errBox.classList.remove("hidden");
          return;
        }
        if (!/^\d{6}$/.test(totpCode)) {
          errBox.textContent = "ENTER THE 6-DIGIT AUTHENTICATOR CODE.";
          errBox.classList.remove("hidden");
          return;
        }
        errBox.classList.add("hidden");
        activateBtn.disabled = true;
        void apiFetchJson<PortalAuthSuccessResponse>("/api/portal/invite/accept", {
          method: "POST",
          auth: "public",
          body: {
            inviteToken: activeInviteToken,
            password,
            totpCode,
            ...(nameIn.value.trim() ? { displayName: nameIn.value.trim() } : {}),
            ...(empIn.value.trim() ? { employeeNumber: empIn.value.trim() } : {})
          },
          diagnosticScope: "PORTAL_INVITE_ACCEPT"
        })
          .then((res) => {
            scrubPortalQueryFromHash();
            setVolatilePortalSession({
              portalToken: res.portalToken,
              expiresAt: res.expiresAt,
              user: res.user,
              org: res.org
            });
            showToast("PORTAL ACCOUNT ACTIVATED", "success");
            onAuthenticated();
          })
          .catch((err: unknown) => {
            activateBtn.disabled = false;
            errBox.textContent = err instanceof Error ? err.message : "INVITE ACCEPTANCE FAILED";
            errBox.classList.remove("hidden");
          });
      },
      "btn-portal-accept-submit"
    );

    card.append(
      title,
      summary,
      qrWrap,
      portalField("DISPLAY NAME", nameIn),
      portalField("EMPLOYEE # (OPTIONAL)", empIn),
      portalField("SET PORTAL PASSWORD (>= 12 CHARS)", passIn),
      portalField("VERIFY 6-DIGIT TOTP CODE", totpIn),
      errBox,
      activateBtn
    );
  };

  const renderCard = (): void => {
    loginTabBtn.classList.toggle("active", mode === "login");
    inviteTabBtn.classList.toggle("active", mode === "invite");
    card.textContent = "";
    if (mode === "login") renderLoginMode();
    else renderInviteMode();
  };

  renderCard();
}
