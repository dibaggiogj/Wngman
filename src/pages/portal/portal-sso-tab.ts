import {
  formatPortalUtcCompact,
  portalBtn,
  portalEl,
  portalField,
  portalInput,
  type PortalBootstrapResponse,
  type PortalSsoConfigDto,
  type PortalUserRole
} from "@pages/portal/portal-types";
import { apiFetchJson } from "@shared/lib/http";
import { handlePortalAuthFailure } from "@shared/lib/portal-session";
import { showToast } from "@shared/ui/toast-modal";

const THIRTY_DAYS_MS = 30 * 86_400_000;

function toUtcDateInputString(epochMs: number): string {
  if (!epochMs || !Number.isFinite(epochMs) || epochMs <= 0) return "";
  return new Date(epochMs).toISOString().slice(0, 10);
}

function parseUtcDateInputMs(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return 0;
  const ms = Date.parse(`${trimmed}T23:59:59.000Z`);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function defaultEmptySsoConfig(orgId: string): PortalSsoConfigDto {
  return {
    orgId,
    enabled: false,
    enforceSso: false,
    verifiedDomains: [],
    pendingDomains: [],
    issuerUrl: "",
    clientId: "",
    hasClientSecret: false,
    secretExpiresAt: 0,
    roleGroupMap: {},
    lastTestedAt: 0,
    updatedAt: 0
  };
}

export function renderPortalSsoTab(params: {
  readonly host: HTMLElement;
  readonly boot: PortalBootstrapResponse;
  readonly onReload: () => void;
  readonly onSessionExpired: () => void;
}): void {
  const { host, boot, onReload, onSessionExpired } = params;
  host.textContent = "";
  if (boot.user.role !== "ORG_ADMIN") {
    host.appendChild(portalEl("div", "portal-card", "ORG_ADMIN ROLE REQUIRED FOR ENTERPRISE SSO."));
    return;
  }

  let ssoState: PortalSsoConfigDto = boot.sso ?? defaultEmptySsoConfig(boot.org.orgId);
  let draftEnabled = ssoState.enabled;
  let draftEnforce = ssoState.enforceSso;
  const draftGroupMap: Record<string, PortalUserRole> = { ...ssoState.roleGroupMap };
  const isHold = boot.org.billingHold;

  const onApiErr = (err: unknown, fallback: string, btn?: HTMLButtonElement): void => {
    if (btn) btn.disabled = false;
    if (handlePortalAuthFailure(err)) {
      onSessionExpired();
      return;
    }
    showToast(err instanceof Error ? err.message : fallback, "error");
  };

  const renderBody = (): void => {
    host.textContent = "";
    const now = Date.now();

    if (ssoState.hasClientSecret && ssoState.secretExpiresAt > 0) {
      const remMs = ssoState.secretExpiresAt - now;
      if (remMs <= 0) {
        host.appendChild(
          portalEl(
            "div",
            "portal-banner-danger slashed-nums",
            `CLIENT SECRET EXPIRED ON ${toUtcDateInputString(ssoState.secretExpiresAt)} — ROTATE SECRET IN YOUR IDP & SAVE IMMEDIATELY.`,
            "portal-sso-secret-expiry-banner"
          )
        );
      } else if (remMs <= THIRTY_DAYS_MS) {
        const days = Math.max(1, Math.ceil(remMs / 86_400_000));
        host.appendChild(
          portalEl(
            "div",
            "portal-banner-caution slashed-nums",
            `CLIENT SECRET EXPIRES IN ${days} DAY${days > 1 ? "S" : ""} (${toUtcDateInputString(ssoState.secretExpiresAt)}) — ROTATE BEFORE EXPIRATION.`,
            "portal-sso-secret-expiry-banner"
          )
        );
      }
    }

    // 1. Domain Verification Card
    const domCard = portalEl("div", "portal-card", undefined, "portal-sso-domains-card");
    domCard.append(
      portalEl("h3", "portal-card-title", "1. CORPORATE DOMAIN OWNERSHIP (DNS TXT)"),
      portalEl(
        "div",
        "portal-meta-note",
        "PUBLISH THE _DOWNLOCK-VERIFY.<DOMAIN> DNS TXT RECORD BEFORE ENABLING HOME REALM DISCOVERY OR OIDC SIGN-IN."
      )
    );

    const domList = portalEl("div", "portal-list", undefined, "portal-sso-domains-list");
    for (const vd of ssoState.verifiedDomains) {
      const row = portalEl("div", "portal-list-row slashed-nums");
      row.dataset.verifiedDomain = vd;
      const left = portalEl("div", "portal-actions-row");
      left.append(
        portalEl("span", undefined, vd.toUpperCase()),
        portalEl("span", "portal-pill-verified", "VERIFIED ✓")
      );
      const rmBtn = portalBtn("REMOVE DOMAIN", "btn-danger-sm", () => {
        rmBtn.disabled = true;
        void apiFetchJson<{ readonly sso: PortalSsoConfigDto }>("/api/portal/sso/domains/remove", {
          method: "POST",
          auth: "portal",
          body: { domain: vd },
          diagnosticScope: "PORTAL_SSO_DOMAIN_REMOVE"
        })
          .then((res) => {
            ssoState = res.sso;
            draftEnabled = ssoState.enabled;
            draftEnforce = ssoState.enforceSso;
            showToast(`REMOVED ${vd.toUpperCase()}`, "info");
            onReload();
          })
          .catch((e: unknown) => onApiErr(e, "REMOVE DOMAIN FAILED", rmBtn));
      });
      rmBtn.disabled = isHold;
      row.append(left, rmBtn);
      domList.appendChild(row);
    }

    for (const pd of ssoState.pendingDomains) {
      const row = portalEl("div", "portal-list-row slashed-nums");
      row.dataset.pendingDomain = pd.domain;
      const infoCol = portalEl("div", "portal-list");
      infoCol.append(
        portalEl("div", undefined, `${pd.domain.toUpperCase()} • PENDING DNS TXT`),
        portalEl("div", "portal-meta-note", `HOST: ${pd.txtHost}`),
        portalEl("div", "portal-meta-note", `VALUE: ${pd.txtValue}`)
      );
      const acts = portalEl("div", "portal-actions-row");
      const copyBtn = portalBtn("COPY TXT", "btn-secondary btn-xs", () => {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard
            .writeText(pd.txtValue)
            .then(() => showToast("DNS TXT TOKEN COPIED", "success"))
            .catch(() => showToast("CLIPBOARD UNAVAILABLE", "error"));
        }
      });
      const verifyBtn = portalBtn("VERIFY DOMAIN", "btn-primary", () => {
        verifyBtn.disabled = true;
        void apiFetchJson<{ readonly sso: PortalSsoConfigDto }>("/api/portal/sso/domains/verify", {
          method: "POST",
          auth: "portal",
          body: { domain: pd.domain },
          diagnosticScope: "PORTAL_SSO_DOMAIN_VERIFY"
        })
          .then((res) => {
            ssoState = res.sso;
            showToast(`DOMAIN ${pd.domain.toUpperCase()} VERIFIED`, "success");
            onReload();
          })
          .catch((e: unknown) => onApiErr(e, "DNS TXT VERIFICATION FAILED", verifyBtn));
      });
      verifyBtn.dataset.action = "verify-domain";
      verifyBtn.disabled = isHold;
      const dropBtn = portalBtn("REMOVE", "btn-secondary btn-xs", () => {
        dropBtn.disabled = true;
        void apiFetchJson<{ readonly sso: PortalSsoConfigDto }>("/api/portal/sso/domains/remove", {
          method: "POST",
          auth: "portal",
          body: { domain: pd.domain },
          diagnosticScope: "PORTAL_SSO_DOMAIN_REMOVE"
        })
          .then((res) => {
            ssoState = res.sso;
            renderBody();
          })
          .catch((e: unknown) => onApiErr(e, "REMOVE CHALLENGE FAILED", dropBtn));
      });
      dropBtn.disabled = isHold;
      acts.append(copyBtn, verifyBtn, dropBtn);
      row.append(infoCol, acts);
      domList.appendChild(row);
    }
    domCard.appendChild(domList);

    const domIn = portalInput("inp-portal-sso-domain", 253, "E.G., AIRLINE.COM");
    const addDomBtn = portalBtn(
      "GENERATE DNS TXT CHALLENGE",
      "btn-secondary",
      () => {
        const domain = domIn.value.trim().toLowerCase();
        if (!domain) {
          showToast("ENTER A CORPORATE DOMAIN", "error");
          return;
        }
        addDomBtn.disabled = true;
        void apiFetchJson<{ readonly sso: PortalSsoConfigDto }>(
          "/api/portal/sso/domains/challenge",
          {
            method: "POST",
            auth: "portal",
            body: { domain },
            diagnosticScope: "PORTAL_SSO_DOMAIN_CHALLENGE"
          }
        )
          .then((res) => {
            ssoState = res.sso;
            showToast("DNS TXT CHALLENGE GENERATED", "success");
            renderBody();
          })
          .catch((e: unknown) => onApiErr(e, "DOMAIN CHALLENGE FAILED", addDomBtn));
      },
      "btn-portal-sso-add-domain"
    );
    addDomBtn.disabled = isHold;
    domCard.append(portalField("ADD CORPORATE DOMAIN", domIn), addDomBtn);

    // 2. OIDC Provider Configuration Card
    const cfgCard = portalEl("div", "portal-card", undefined, "portal-sso-config-card");
    cfgCard.append(
      portalEl("h3", "portal-card-title", "2. OIDC IDENTITY PROVIDER (ENTRA ID / OKTA / PING)"),
      portalEl(
        "div",
        "portal-meta-note",
        "AUTHORIZATION CODE + PKCE (S256) • RESPONSE_MODE=QUERY • ASYMMETRIC RS256 / ES256 ONLY • INVITE-FIRST ACCESS"
      )
    );

    const cbOrigin = typeof location !== "undefined" ? location.origin : "https://downlockhud.app";
    const cbIn = portalInput("inp-portal-sso-callback-uri", 256, "CALLBACK URI");
    cbIn.readOnly = true;
    cbIn.value = `${cbOrigin}/api/portal/auth/sso/callback`;

    const issuerIn = portalInput(
      "inp-portal-sso-issuer",
      512,
      "HTTPS://LOGIN.MICROSOFTONLINE.COM/<TENANT-UUID>/V2.0"
    );
    issuerIn.value = ssoState.issuerUrl;

    const clientIdIn = portalInput("inp-portal-sso-client-id", 256, "APPLICATION (CLIENT) ID");
    clientIdIn.value = ssoState.clientId;

    const secretIn = portalInput(
      "inp-portal-sso-client-secret",
      512,
      ssoState.hasClientSecret
        ? "SAVED AT REST (LEAVE BLANK TO KEEP CURRENT SECRET)"
        : "PASTE OIDC CLIENT SECRET",
      "password"
    );

    const expIn = portalEl("input", undefined, undefined, "inp-portal-sso-secret-expires");
    expIn.type = "date";
    expIn.value = toUtcDateInputString(ssoState.secretExpiresAt);

    const testNote = portalEl(
      "div",
      "portal-meta-note slashed-nums",
      ssoState.lastTestedAt > 0
        ? `LAST VERIFIED CONNECTION: ${formatPortalUtcCompact(ssoState.lastTestedAt)}`
        : "CONNECTION NOT TESTED YET — RUN TEST CONNECTION BEFORE ENABLING SSO.",
      "portal-sso-test-status"
    );

    const testBtn = portalBtn(
      "TEST CONNECTION BEFORE SAVING",
      "btn-secondary",
      () => {
        const issuerUrl = issuerIn.value.trim();
        const clientId = clientIdIn.value.trim();
        const clientSecret = secretIn.value;
        if (!issuerUrl || !clientId) {
          showToast("ENTER ISSUER URL AND CLIENT ID", "error");
          return;
        }
        testBtn.disabled = true;
        void apiFetchJson<{
          readonly ok: boolean;
          readonly jwksKeyCount: number;
          readonly sso: PortalSsoConfigDto;
        }>("/api/portal/sso/test-connection", {
          method: "POST",
          auth: "portal",
          body: {
            issuerUrl,
            clientId,
            ...(clientSecret ? { clientSecret } : {})
          },
          diagnosticScope: "PORTAL_SSO_TEST"
        })
          .then((res) => {
            ssoState = {
              ...res.sso,
              secretExpiresAt: parseUtcDateInputMs(expIn.value) || res.sso.secretExpiresAt
            };
            testBtn.disabled = isHold;
            testNote.textContent = `LAST VERIFIED CONNECTION: ${formatPortalUtcCompact(ssoState.lastTestedAt)}`;
            if (ssoState.hasClientSecret) {
              secretIn.placeholder = "SAVED AT REST (LEAVE BLANK TO KEEP CURRENT SECRET)";
            }
            showToast(
              `OIDC VERIFIED (${res.jwksKeyCount} SIGNING KEY${res.jwksKeyCount > 1 ? "S" : ""})`,
              "success"
            );
          })
          .catch((e: unknown) => onApiErr(e, "OIDC CONNECTION TEST FAILED", testBtn));
      },
      "btn-portal-sso-test-connection"
    );
    testBtn.disabled = isHold;

    const toggleRow = portalEl("div", "portal-actions-row");
    const enableBtn = portalBtn(
      draftEnabled ? "ENABLE SSO: ON" : "ENABLE SSO: OFF",
      `portal-tab-btn${draftEnabled ? " active" : ""}`,
      () => {
        draftEnabled = !draftEnabled;
        if (!draftEnabled) draftEnforce = false;
        syncToggleUi();
      },
      "btn-portal-sso-toggle-enabled"
    );
    const enforceBtn = portalBtn(
      draftEnforce ? "ENFORCE SSO: ON" : "ENFORCE SSO: OFF",
      `portal-tab-btn${draftEnforce ? " active" : ""}`,
      () => {
        if (!draftEnabled) return;
        draftEnforce = !draftEnforce;
        syncToggleUi();
      },
      "btn-portal-sso-toggle-enforce"
    );
    const syncToggleUi = (): void => {
      enableBtn.textContent = draftEnabled ? "ENABLE SSO: ON" : "ENABLE SSO: OFF";
      enableBtn.classList.toggle("active", draftEnabled);
      enforceBtn.textContent = draftEnforce ? "ENFORCE SSO: ON" : "ENFORCE SSO: OFF";
      enforceBtn.classList.toggle("active", draftEnforce);
      enforceBtn.disabled = isHold || !draftEnabled;
    };
    enableBtn.disabled = isHold;
    syncToggleUi();
    toggleRow.append(enableBtn, enforceBtn);

    // Optional Immutable Group-GUID -> Role Mapping
    const groupSection = portalEl("div", "portal-list", undefined, "portal-sso-group-map-section");
    groupSection.appendChild(
      portalEl(
        "div",
        "portal-meta-note",
        "OPTIONAL IMMUTABLE DIRECTORY GROUP GUID / ID -> PORTAL ROLE MAPPING:"
      )
    );
    const groupEntriesHost = portalEl("div", "portal-list", undefined, "portal-sso-group-map-list");
    const renderGroupEntries = (): void => {
      groupEntriesHost.textContent = "";
      for (const [guid, role] of Object.entries(draftGroupMap)) {
        const gRow = portalEl("div", "portal-list-row slashed-nums");
        gRow.append(
          portalEl("span", undefined, `${guid} -> ${role}`),
          portalBtn("REMOVE", "btn-secondary btn-xs", () => {
            delete draftGroupMap[guid];
            renderGroupEntries();
          })
        );
        groupEntriesHost.appendChild(gRow);
      }
    };
    renderGroupEntries();

    const guidIn = portalInput("inp-portal-sso-group-guid", 128, "IMMUTABLE GROUP GUID / ID");
    const roleSel = portalEl("select", undefined, undefined, "sel-portal-sso-group-role");
    for (const r of ["ORG_ADMIN", "PACK_AUDITOR", "STATION_ADMIN"] as const) {
      const opt = portalEl("option", undefined, r);
      opt.value = r;
      roleSel.appendChild(opt);
    }
    const addMapBtn = portalBtn(
      "+ ADD GROUP MAP",
      "btn-secondary btn-xs",
      () => {
        const gid = guidIn.value.trim();
        if (!/^[A-Za-z0-9._:-]{2,128}$/.test(gid)) {
          showToast("USE AN IMMUTABLE GROUP GUID / ID (NO SPACES)", "error");
          return;
        }
        draftGroupMap[gid] = roleSel.value as PortalUserRole;
        guidIn.value = "";
        renderGroupEntries();
      },
      "btn-portal-sso-add-group-map"
    );
    addMapBtn.disabled = isHold;
    const addMapRow = portalEl("div", "portal-actions-row");
    addMapRow.append(guidIn, roleSel, addMapBtn);
    groupSection.append(groupEntriesHost, addMapRow);

    const saveBtn = portalBtn(
      "SAVE SSO CONFIGURATION",
      "btn-primary",
      () => {
        saveBtn.disabled = true;
        const secretVal = secretIn.value;
        void apiFetchJson<{ readonly sso: PortalSsoConfigDto }>("/api/portal/sso/config", {
          method: "PUT",
          auth: "portal",
          body: {
            issuerUrl: issuerIn.value.trim(),
            clientId: clientIdIn.value.trim(),
            ...(secretVal ? { clientSecret: secretVal } : {}),
            secretExpiresAt: parseUtcDateInputMs(expIn.value),
            enabled: draftEnabled,
            enforceSso: draftEnforce,
            roleGroupMap: { ...draftGroupMap }
          },
          diagnosticScope: "PORTAL_SSO_SAVE"
        })
          .then((res) => {
            ssoState = res.sso;
            showToast("ENTERPRISE SSO CONFIGURATION SAVED", "success");
            onReload();
          })
          .catch((e: unknown) => onApiErr(e, "SAVE SSO CONFIGURATION FAILED", saveBtn));
      },
      "btn-portal-sso-save"
    );
    saveBtn.disabled = isHold;

    cfgCard.append(
      portalField("REDIRECT URI (PASTE IN YOUR IDP)", cbIn),
      portalField("OIDC ISSUER URL (HTTPS)", issuerIn),
      portalField("CLIENT ID", clientIdIn),
      portalField("CLIENT SECRET (AES-256-GCM ENCRYPTED AT REST)", secretIn),
      portalField("CLIENT SECRET EXPIRES ON (OPTIONAL)", expIn),
      testNote,
      testBtn,
      toggleRow,
      groupSection,
      saveBtn
    );

    host.append(domCard, cfgCard);
  };

  renderBody();
}
