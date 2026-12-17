import {
  formatPortalUtcCompact,
  portalBtn,
  portalEl,
  portalField,
  portalInput,
  type PortalAuditEventDto,
  type PortalBootstrapResponse,
  type PortalPackReleasePolicy,
  type PortalUserRole,
  type PortalUserSessionInfo
} from "@pages/portal/portal-types";
import { apiFetchJson } from "@shared/lib/http";
import { handlePortalAuthFailure } from "@shared/lib/portal-session";
import { downloadBlobWithTtl } from "@shared/ui/file-share";
import { openConfirmModal, openCustomModal, showToast } from "@shared/ui/toast-modal";

function openPortalInviteLinkModal(email: string, inviteUrl: string, delivered: boolean): void {
  openCustomModal({
    id: "modal-portal-invite-link",
    title: "SINGLE-USE PORTAL INVITE LINK",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const note = portalEl(
        "div",
        "portal-meta-note",
        delivered
          ? `POSTMARK INVITE SENT TO ${email.toUpperCase()} • SINGLE-USE LINK:`
          : `SHARE SINGLE-USE INVITE LINK WITH ${email.toUpperCase()} (72H TTL):`
      );
      const urlIn = portalInput("portal-generated-invite-url", 512, "INVITE URL");
      urlIn.readOnly = true;
      urlIn.value = inviteUrl;
      const acts = portalEl("div", "modal-actions");
      acts.append(
        portalBtn("DONE", "btn-secondary", handle.close, "btn-portal-invite-done"),
        portalBtn(
          "COPY LINK",
          "btn-primary",
          () => {
            if (navigator.clipboard?.writeText) {
              void navigator.clipboard
                .writeText(inviteUrl)
                .then(() => showToast("INVITE LINK COPIED", "success"))
                .catch(() => showToast("CLIPBOARD UNAVAILABLE", "error"));
            }
          },
          "btn-portal-copy-invite-url"
        )
      );
      bodyEl.append(note, urlIn, acts);
    }
  });
}

function openTeamInviteModal(
  boot: PortalBootstrapResponse,
  onReload: () => void,
  onSessionExpired: () => void
): void {
  openCustomModal({
    id: "modal-portal-invite-member",
    title: "INVITE PORTAL TEAM MEMBER",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const emailIn = portalInput("inp-portal-team-email", 120, "NAME@AIRLINE.COM", "email");
      const roleSel = portalEl("select", undefined, undefined, "sel-portal-team-role");
      for (const r of ["STATION_ADMIN", "PACK_AUDITOR", "ORG_ADMIN"] as const) {
        const opt = portalEl("option", undefined, r);
        opt.value = r;
        roleSel.appendChild(opt);
      }
      const dispIn = portalInput("inp-portal-team-name", 80, "E.G., R. GOMEZ");
      const empIn = portalInput("inp-portal-team-emp", 32, "E.G., 44201");

      const selectedSpaces = new Set<string>(boot.spaces.map((s) => s.groupId));
      const spaceChips = portalEl("div", "portal-actions-row", undefined, "portal-team-space-chips");
      for (const sp of boot.spaces) {
        const chip = portalBtn(`${sp.label} (${sp.groupId})`, "portal-tab-btn active", () => {
          if (selectedSpaces.has(sp.groupId)) selectedSpaces.delete(sp.groupId);
          else selectedSpaces.add(sp.groupId);
          chip.classList.toggle("active", selectedSpaces.has(sp.groupId));
        });
        chip.dataset.spaceId = sp.groupId;
        spaceChips.appendChild(chip);
      }
      const spaceField = portalField("ASSIGNED STATIONS (STATION_ADMIN)", spaceChips);
      const syncRoleScopeVisibility = (): void => {
        spaceField.classList.toggle("hidden", roleSel.value !== "STATION_ADMIN");
      };
      roleSel.addEventListener("change", syncRoleScopeVisibility);
      syncRoleScopeVisibility();

      const acts = portalEl("div", "modal-actions");
      const cancelB = portalBtn("CANCEL", "btn-secondary", handle.close);
      const submitB = portalBtn(
        "ISSUE INVITE",
        "btn-primary",
        () => {
          const email = emailIn.value.trim();
          if (!email) {
            showToast("ENTER CORPORATE EMAIL", "error");
            return;
          }
          submitB.disabled = true;
          void apiFetchJson<{
            readonly ok: boolean;
            readonly inviteUrl: string;
            readonly emailDelivered: boolean;
          }>("/api/portal/users/invite", {
            method: "POST",
            auth: "portal",
            body: {
              email,
              role: roleSel.value as PortalUserRole,
              ...(dispIn.value.trim() ? { displayName: dispIn.value.trim() } : {}),
              ...(empIn.value.trim() ? { employeeNumber: empIn.value.trim() } : {}),
              ...(roleSel.value === "STATION_ADMIN"
                ? { assignedSpaceIds: [...selectedSpaces] }
                : {})
            },
            diagnosticScope: "PORTAL_TEAM_INVITE"
          })
            .then((res) => {
              handle.close();
              onReload();
              openPortalInviteLinkModal(email, res.inviteUrl, res.emailDelivered);
            })
            .catch((err: unknown) => {
              submitB.disabled = false;
              if (handlePortalAuthFailure(err)) {
                handle.close();
                onSessionExpired();
                return;
              }
              showToast(err instanceof Error ? err.message : "INVITE FAILED", "error");
            });
        },
        "btn-portal-team-invite-submit"
      );
      acts.append(cancelB, submitB);
      bodyEl.append(
        portalField("CORPORATE EMAIL", emailIn),
        portalField("LEAST-PRIVILEGE ROLE", roleSel),
        portalField("DISPLAY NAME", dispIn),
        portalField("EMPLOYEE # (OPTIONAL)", empIn),
        spaceField,
        acts
      );
    }
  });
}

export function renderPortalTeamTab(params: {
  readonly host: HTMLElement;
  readonly boot: PortalBootstrapResponse;
  readonly onReload: () => void;
  readonly onSessionExpired: () => void;
}): void {
  const { host, boot, onReload, onSessionExpired } = params;
  host.textContent = "";

  const activeOrgAdminCount = boot.team.filter(
    (u) => u.role === "ORG_ADMIN" && u.status === "ACTIVE"
  ).length;
  if (activeOrgAdminCount < 2) {
    host.appendChild(
      portalEl(
        "div",
        "portal-banner-caution",
        "RECOMMENDED: MAINTAIN AT LEAST 2 ACTIVE ORG_ADMINS FOR CONTINUITY & EMERGENCY COVERAGE.",
        "portal-two-admin-banner"
      )
    );
  }

  const card = portalEl("div", "portal-card");
  const head = portalEl("div", "portal-card-head");
  head.append(
    portalEl("h3", "portal-card-title", "DELEGATED TEAM & LEAST-PRIVILEGE ROLES"),
    portalBtn(
      "+ INVITE TEAM MEMBER",
      "btn-primary",
      () => openTeamInviteModal(boot, onReload, onSessionExpired),
      "btn-portal-invite-member"
    )
  );
  card.appendChild(head);

  const list = portalEl("div", "portal-list", undefined, "portal-team-list");
  const updateMember = (u: PortalUserSessionInfo, body: Record<string, unknown>): void => {
    void apiFetchJson(`/api/portal/users/${u.userId}`, {
      method: "PUT",
      auth: "portal",
      body,
      diagnosticScope: "PORTAL_USER_UPDATE"
    })
      .then(() => {
        showToast("TEAM MEMBER UPDATED", "success");
        onReload();
      })
      .catch((err: unknown) => {
        if (handlePortalAuthFailure(err)) {
          onSessionExpired();
          return;
        }
        showToast(err instanceof Error ? err.message : "UPDATE FAILED", "error");
      });
  };

  for (const u of boot.team) {
    const row = portalEl("div", "portal-list-row");
    row.dataset.userId = u.userId;
    const identity = u.displayName
      ? `${u.email} (${u.displayName}${u.employeeNumber ? ` • EMP #${u.employeeNumber}` : ""})`
      : u.email;
    const scopeStr =
      u.role === "STATION_ADMIN"
        ? ` • STATIONS: ${u.assignedSpaceIds.join(", ") || "NONE"}`
        : "";
    const info = portalEl(
      "div",
      "slashed-nums",
      `${identity} — ${u.role} (${u.status})${scopeStr}`
    );

    const acts = portalEl("div", "portal-actions-row");
    if (u.status !== "INVITED") {
      const nextStatus = u.status === "DISABLED" ? "ACTIVE" : "DISABLED";
      const toggleBtn = portalBtn(
        u.status === "DISABLED" ? "ENABLE USER" : "DISABLE USER",
        u.status === "DISABLED" ? "btn-secondary btn-xs" : "btn-danger-sm",
        () => updateMember(u, { status: nextStatus })
      );
      toggleBtn.dataset.action = "toggle-user-status";
      toggleBtn.disabled = boot.org.billingHold;
      acts.appendChild(toggleBtn);
    }
    row.append(info, acts);
    list.appendChild(row);
  }
  card.appendChild(list);
  host.appendChild(card);
}

export function renderPortalGovernanceTab(params: {
  readonly host: HTMLElement;
  readonly boot: PortalBootstrapResponse;
  readonly onReload: () => void;
  readonly onSessionExpired: () => void;
}): void {
  const { host, boot, onReload, onSessionExpired } = params;
  host.textContent = "";
  const isOrgAdmin = boot.user.role === "ORG_ADMIN";
  const isHold = boot.org.billingHold;

  const policyCard = portalEl("div", "portal-card", undefined, "portal-governance-card");
  policyCard.append(
    portalEl("h3", "portal-card-title", "MASTER PACK RELEASE POLICY & ECDSA P-256 TRUST"),
    portalEl(
      "div",
      "portal-meta-note",
      "HASH-ONLY SIGNING: ONLY CANONICAL SHA-256 DIGESTS TRANSIT /API/PORTAL/AUDIT-SIGN. MECHANIC IPADS VERIFY SIGNATURES 100% OFFLINE."
    )
  );

  const setPolicy = (packReleasePolicy: PortalPackReleasePolicy): void => {
    if (!isOrgAdmin || isHold || boot.org.packReleasePolicy === packReleasePolicy) return;
    void apiFetchJson("/api/portal/governance", {
      method: "PUT",
      auth: "portal",
      body: { packReleasePolicy },
      diagnosticScope: "PORTAL_GOVERNANCE_POLICY"
    })
      .then(() => {
        showToast(`POLICY SET TO ${packReleasePolicy}`, "success");
        onReload();
      })
      .catch((err: unknown) => {
        if (handlePortalAuthFailure(err)) {
          onSessionExpired();
          return;
        }
        showToast(err instanceof Error ? err.message : "POLICY UPDATE FAILED", "error");
      });
  };

  const policyRow = portalEl("div", "portal-actions-row");
  const strictBtn = portalBtn(
    "STRICT QA AUDIT (REQUIRE SIGNED PACKS)",
    `portal-tab-btn${boot.org.packReleasePolicy === "STRICT_QA_AUDIT" ? " active" : ""}`,
    () => setPolicy("STRICT_QA_AUDIT"),
    "btn-portal-policy-strict"
  );
  const streamBtn = portalBtn(
    "STREAMLINED (SIGNATURE OPTIONAL)",
    `portal-tab-btn${boot.org.packReleasePolicy === "STREAMLINED" ? " active" : ""}`,
    () => setPolicy("STREAMLINED"),
    "btn-portal-policy-streamlined"
  );
  strictBtn.disabled = !isOrgAdmin || isHold;
  streamBtn.disabled = !isOrgAdmin || isHold;
  policyRow.append(strictBtn, streamBtn);

  const activeKey = boot.org.trust.activeKey;
  const keyInfo = portalEl(
    "div",
    "portal-list-row slashed-nums",
    `ACTIVE ECDSA P-256 KEY: ${activeKey ? `${activeKey.keyId} (CREATED ${formatPortalUtcCompact(activeKey.createdAt)})` : "NONE"}`,
    "portal-active-key-id"
  );
  const retiredText =
    boot.org.trust.retiredKeys.length > 0
      ? `RETIRED VERIFICATION KEYS (PUBLIC ONLY): ${boot.org.trust.retiredKeys.map((k) => k.keyId).join(", ")}`
      : "RETIRED VERIFICATION KEYS: NONE";
  const retiredInfo = portalEl(
    "div",
    "portal-meta-note slashed-nums",
    retiredText,
    "portal-retired-keys-list"
  );

  const govActions = portalEl("div", "portal-actions-row");
  const openStudioBtn = portalBtn(
    "OPEN STUDIO AUDIT WORKBENCH (SAME TAB)",
    "btn-primary",
    () => {
      location.hash = "#studio";
    },
    "btn-portal-open-studio"
  );
  govActions.appendChild(openStudioBtn);

  if (isOrgAdmin) {
    const rotKeyBtn = portalBtn(
      "ROTATE ECDSA SIGNING KEY",
      "btn-secondary",
      () => {
        void openConfirmModal({
          message:
            "ROTATE ACTIVE ORG ECDSA P-256 SIGNING KEY? EXISTING SIGNED PACKS REMAIN VALID VIA RETIRED PUBLIC KEY.",
          confirmLabel: "ROTATE KEY",
          cancelLabel: "CANCEL",
          tone: "primary"
        }).then((ok) => {
          if (!ok) return;
          rotKeyBtn.disabled = true;
          void apiFetchJson("/api/portal/keys/rotate", {
            method: "POST",
            auth: "portal",
            body: {},
            diagnosticScope: "PORTAL_KEY_ROTATE"
          })
            .then(() => {
              showToast("SIGNING KEY ROTATED", "success");
              onReload();
            })
            .catch((err: unknown) => {
              rotKeyBtn.disabled = false;
              if (handlePortalAuthFailure(err)) {
                onSessionExpired();
                return;
              }
              showToast(err instanceof Error ? err.message : "ROTATE FAILED", "error");
            });
        });
      },
      "btn-portal-rotate-key"
    );
    rotKeyBtn.disabled = isHold;
    govActions.appendChild(rotKeyBtn);
  }

  policyCard.append(policyRow, keyInfo, retiredInfo, govActions);

  const billingCard = portalEl(
    "div",
    "portal-card portal-card-recessed",
    undefined,
    "portal-billing-placeholder"
  );
  billingCard.append(
    portalEl("h3", "portal-card-title", "MANAGE BILLING & DEVICE CAPS"),
    portalEl(
      "div",
      "portal-meta-note",
      "SELF-SERVE STRIPE BILLING PORTAL IS RESERVED FOR BUILD QUEUE #23. CONTACT DOWNLOCK HUD SUPPORT FOR SEAT CAP ADJUSTMENTS."
    )
  );

  host.append(policyCard, billingCard);
}

export async function renderPortalAuditLogTab(params: {
  readonly host: HTMLElement;
  readonly boot: PortalBootstrapResponse;
  readonly isCurrent: () => boolean;
  readonly onSessionExpired: () => void;
}): Promise<void> {
  const { host, boot, isCurrent, onSessionExpired } = params;
  host.textContent = "";
  host.appendChild(portalEl("div", "portal-card", "LOADING APPEND-ONLY AUDIT LOG..."));

  try {
    const res = await apiFetchJson<{
      readonly ok: boolean;
      readonly events: readonly PortalAuditEventDto[];
    }>("/api/portal/audit-log", {
      auth: "portal",
      diagnosticScope: "PORTAL_AUDIT_LOG"
    });
    if (!isCurrent()) return;

    host.textContent = "";
    const card = portalEl("div", "portal-card", undefined, "portal-audit-log-card");
    const head = portalEl("div", "portal-card-head");
    head.appendChild(
      portalEl(
        "h3",
        "portal-card-title",
        "APPEND-ONLY COMPLIANCE AUDIT LOG (18-MONTH RETENTION)"
      )
    );
    const acts = portalEl("div", "portal-actions-row");
    acts.append(
      portalBtn(
        "REFRESH",
        "btn-secondary btn-xs",
        () => {
          void renderPortalAuditLogTab(params);
        },
        "btn-portal-refresh-audit"
      ),
      portalBtn(
        "EXPORT CSV",
        "btn-primary",
        () => {
          void apiFetchJson<{ readonly csv?: string }>(
            "/api/portal/audit-log?format=csv",
            { auth: "portal", diagnosticScope: "PORTAL_AUDIT_CSV" }
          )
            .then((csvRes) => {
              if (!csvRes.csv) return;
              downloadBlobWithTtl(
                new Blob([csvRes.csv], { type: "text/csv;charset=utf-8" }),
                `downlock-org-audit-${boot.org.orgId.toLowerCase()}.csv`
              );
              showToast("EXPORTED COMPLIANCE AUDIT CSV", "success");
            })
            .catch((err: unknown) => {
              if (handlePortalAuthFailure(err)) {
                onSessionExpired();
                return;
              }
              showToast("CSV EXPORT FAILED", "error");
            });
        },
        "btn-portal-export-audit-csv"
      )
    );
    head.appendChild(acts);
    card.appendChild(head);

    const list = portalEl("div", "portal-list", undefined, "portal-audit-events-list");
    if (res.events.length === 0) {
      list.appendChild(portalEl("div", "portal-meta-note", "NO AUDIT EVENTS RECORDED YET."));
    } else {
      for (const ev of res.events) {
        const row = portalEl("div", "portal-list-row slashed-nums");
        row.append(
          portalEl(
            "span",
            undefined,
            `${formatPortalUtcCompact(ev.createdAt)} • ${ev.action} • ${ev.targetId}`
          ),
          portalEl(
            "span",
            "portal-meta-note",
            `${ev.actorEmail} (${ev.actorRole})`
          )
        );
        list.appendChild(row);
      }
    }
    card.appendChild(list);
    host.appendChild(card);
  } catch (err: unknown) {
    if (!isCurrent()) return;
    if (handlePortalAuthFailure(err)) {
      onSessionExpired();
      return;
    }
    host.textContent = "";
    host.appendChild(portalEl("div", "portal-banner-danger", "UNABLE TO LOAD AUDIT LOG"));
  }
}
