import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import type { AdminCrewGroupItem } from "@pages/admin/admin-send-template";
import {
  renderAdminOrgSsoBreakGlassRow,
  type AdminOrgSsoSummary
} from "@pages/admin/desktop-admin-sso";
import { apiFetchJson } from "@shared/lib/http";
import type {
  PortalOrgSessionInfo,
  PortalPackReleasePolicy,
  PortalUserRole,
  PortalUserSessionInfo
} from "@shared/lib/portal-session";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

interface AdminOrgBundle {
  readonly org: PortalOrgSessionInfo;
  readonly users: readonly PortalUserSessionInfo[];
  readonly sso?: AdminOrgSsoSummary;
}

interface AdminOrgsGetResponse {
  readonly orgs: readonly AdminOrgBundle[];
  readonly groups: readonly AdminCrewGroupItem[];
}

interface AdminOrgCreateResponse {
  readonly ok: boolean;
  readonly org: PortalOrgSessionInfo;
  readonly users: readonly PortalUserSessionInfo[];
  readonly inviteUrl?: string;
  readonly emailDelivered?: boolean;
}

interface AdminInviteOrResetResponse {
  readonly ok: boolean;
  readonly user: PortalUserSessionInfo;
  readonly inviteUrl?: string;
  readonly emailDelivered?: boolean;
}

function showSingleUseInviteLinkModal(
  title: string,
  email: string,
  inviteUrl: string,
  emailDelivered?: boolean
): void {
  openCustomModal({
    id: "modal-admin-org-invite-link",
    title,
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const note = createDomEl(
        "div",
        "empty-note",
        emailDelivered
          ? `POSTMARK INVITE DELIVERED TO ${email.toUpperCase()} • SINGLE-USE LINK (72H TTL):`
          : `SINGLE-USE PORTAL INVITE LINK FOR ${email.toUpperCase()} (72H TTL):`
      );
      const urlIn = document.createElement("input");
      urlIn.type = "text";
      urlIn.id = "admin-org-invite-url";
      urlIn.readOnly = true;
      urlIn.value = inviteUrl;

      const actions = createDomEl("div", "modal-actions");
      const closeBtn = createDomBtn("btn-secondary", "DONE", handle.close, "btn-close-admin-org-invite");
      const copyBtn = createDomBtn(
        "btn-primary",
        "COPY INVITE LINK",
        () => {
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard
              .writeText(inviteUrl)
              .then(() => showToast("PORTAL INVITE LINK COPIED", "success"))
              .catch(() => showToast("CLIPBOARD UNAVAILABLE", "error"));
          }
        },
        "btn-copy-admin-org-invite"
      );
      actions.append(closeBtn, copyBtn);
      bodyEl.append(note, urlIn, actions);
    }
  });
}

function makeLabeledField(label: string, control: HTMLElement): HTMLElement {
  const wrap = createDomEl("div", "field-group");
  const lbl = createDomEl("label", undefined, label);
  wrap.append(lbl, control);
  return wrap;
}

function openCreateOrgModal(
  groups: readonly AdminCrewGroupItem[],
  onCreated: () => void
): void {
  openCustomModal({
    id: "modal-admin-create-org",
    title: "NEW AIRLINE ORGANIZATION",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const nameIn = document.createElement("input");
      nameIn.type = "text";
      nameIn.id = "inp-admin-org-name";
      nameIn.maxLength = 80;
      nameIn.placeholder = "E.G., SOUTHWEST TECHOPS";

      const policySel = document.createElement("select");
      policySel.id = "sel-admin-org-policy";
      for (const p of ["STRICT_QA_AUDIT", "STREAMLINED"] as const) {
        const opt = document.createElement("option");
        opt.value = p;
        opt.textContent =
          p === "STRICT_QA_AUDIT"
            ? "STRICT QA AUDIT (REQUIRE SIGNED PACKS)"
            : "STREAMLINED (SIGNATURE OPTIONAL)";
        policySel.appendChild(opt);
      }

      const selectedSpaces = new Set<string>();
      const spaceBoxWrap = createDomEl("div", "admin-btn-row", undefined, "admin-org-space-checkboxes");
      const assignable = groups.filter((g) => g.status !== "ARCHIVED");
      if (assignable.length === 0) {
        spaceBoxWrap.appendChild(createDomEl("span", "muted", "NO OFFICIAL CREW GROUPS CREATED YET"));
      } else {
        for (const grp of assignable) {
          const chip = createDomBtn(
            "mode-tab-btn",
            `${grp.label} (${grp.groupId})`,
            () => {
              if (selectedSpaces.has(grp.groupId)) selectedSpaces.delete(grp.groupId);
              else selectedSpaces.add(grp.groupId);
              chip.classList.toggle("active", selectedSpaces.has(grp.groupId));
            }
          );
          chip.dataset.spaceId = grp.groupId;
          spaceBoxWrap.appendChild(chip);
        }
      }

      const emailIn = document.createElement("input");
      emailIn.type = "email";
      emailIn.id = "inp-admin-org-init-email";
      emailIn.maxLength = 120;
      emailIn.placeholder = "OPTIONAL INITIAL ORG_ADMIN CORPORATE EMAIL";

      const dispIn = document.createElement("input");
      dispIn.type = "text";
      dispIn.id = "inp-admin-org-init-name";
      dispIn.maxLength = 80;
      dispIn.placeholder = "OPTIONAL DISPLAY NAME (E.G., M. VANCE)";

      const empIn = document.createElement("input");
      empIn.type = "text";
      empIn.id = "inp-admin-org-init-emp";
      empIn.maxLength = 32;
      empIn.placeholder = "OPTIONAL EMPLOYEE # (E.G., 88412)";

      const actions = createDomEl("div", "modal-actions");
      const cancelBtn = createDomBtn("btn-secondary", "CANCEL", handle.close);
      const createBtn = createDomBtn(
        "btn-primary",
        "PROVISION ORG",
        () => {
          const name = nameIn.value.trim();
          if (name.length < 2) {
            showToast("ENTER AN ORGANIZATION NAME", "error");
            return;
          }
          createBtn.disabled = true;
          const initialAdminEmail = emailIn.value.trim();
          void apiFetchJson<AdminOrgCreateResponse>("/api/admin/orgs", {
            method: "POST",
            auth: "admin",
            body: {
              name,
              packReleasePolicy: policySel.value as PortalPackReleasePolicy,
              spaceIds: [...selectedSpaces],
              ...(initialAdminEmail ? { initialAdminEmail } : {}),
              ...(dispIn.value.trim() ? { initialAdminDisplayName: dispIn.value.trim() } : {}),
              ...(empIn.value.trim() ? { initialAdminEmployeeNumber: empIn.value.trim() } : {})
            },
            diagnosticScope: "ADMIN_ORGS_CREATE"
          })
            .then((res) => {
              handle.close();
              showToast("ORGANIZATION PROVISIONED", "success");
              onCreated();
              if (res.inviteUrl && initialAdminEmail) {
                showSingleUseInviteLinkModal(
                  "INITIAL ORG_ADMIN INVITE",
                  initialAdminEmail,
                  res.inviteUrl,
                  res.emailDelivered
                );
              }
            })
            .catch((err: unknown) => {
              createBtn.disabled = false;
              if (!handleAdminAuthFailure(err)) {
                showToast(err instanceof Error ? err.message : "CREATE ORG FAILED", "error");
              }
            });
        },
        "btn-admin-org-submit"
      );

      actions.append(cancelBtn, createBtn);
      bodyEl.append(
        makeLabeledField("ORGANIZATION NAME", nameIn),
        makeLabeledField("PACK RELEASE POLICY", policySel),
        makeLabeledField("ASSIGN OFFICIAL CREW GROUPS", spaceBoxWrap),
        makeLabeledField("INITIAL ORG_ADMIN EMAIL (OPTIONAL)", emailIn),
        makeLabeledField("INITIAL ORG_ADMIN NAME (OPTIONAL)", dispIn),
        makeLabeledField("INITIAL ORG_ADMIN EMPLOYEE # (OPTIONAL)", empIn),
        actions
      );
    }
  });
}

function openOwnerInviteUserModal(
  org: PortalOrgSessionInfo,
  onInvited: () => void
): void {
  openCustomModal({
    id: "modal-admin-org-invite-user",
    title: `INVITE PORTAL USER — ${org.name}`,
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const emailIn = document.createElement("input");
      emailIn.type = "email";
      emailIn.id = "inp-admin-invite-email";
      emailIn.maxLength = 120;
      emailIn.placeholder = "ADMIN@AIRLINE.COM";

      const roleSel = document.createElement("select");
      roleSel.id = "sel-admin-invite-role";
      for (const r of ["ORG_ADMIN", "STATION_ADMIN", "PACK_AUDITOR"] as const) {
        const opt = document.createElement("option");
        opt.value = r;
        opt.textContent = r;
        roleSel.appendChild(opt);
      }

      const dispIn = document.createElement("input");
      dispIn.type = "text";
      dispIn.id = "inp-admin-invite-name";
      dispIn.maxLength = 80;
      dispIn.placeholder = "DISPLAY NAME (E.G., J. MERCER)";

      const empIn = document.createElement("input");
      empIn.type = "text";
      empIn.id = "inp-admin-invite-emp";
      empIn.maxLength = 32;
      empIn.placeholder = "EMPLOYEE #";

      const actions = createDomEl("div", "modal-actions");
      const cancelB = createDomBtn("btn-secondary", "CANCEL", handle.close);
      const sendB = createDomBtn(
        "btn-primary",
        "SEND INVITE",
        () => {
          const email = emailIn.value.trim();
          if (!email) {
            showToast("ENTER CORPORATE EMAIL", "error");
            return;
          }
          sendB.disabled = true;
          void apiFetchJson<AdminInviteOrResetResponse>(
            `/api/admin/orgs/${org.orgId}/invite`,
            {
              method: "POST",
              auth: "admin",
              body: {
                email,
                role: roleSel.value as PortalUserRole,
                ...(dispIn.value.trim() ? { displayName: dispIn.value.trim() } : {}),
                ...(empIn.value.trim() ? { employeeNumber: empIn.value.trim() } : {}),
                assignedSpaceIds: [...org.spaceIds]
              },
              diagnosticScope: "ADMIN_ORGS_INVITE"
            }
          )
            .then((res) => {
              handle.close();
              onInvited();
              if (res.inviteUrl) {
                showSingleUseInviteLinkModal(
                  "PORTAL INVITE ISSUED",
                  email,
                  res.inviteUrl,
                  res.emailDelivered
                );
              }
            })
            .catch((err: unknown) => {
              sendB.disabled = false;
              if (!handleAdminAuthFailure(err)) {
                showToast(err instanceof Error ? err.message : "INVITE FAILED", "error");
              }
            });
        },
        "btn-admin-send-invite"
      );
      actions.append(cancelB, sendB);
      bodyEl.append(
        makeLabeledField("CORPORATE EMAIL", emailIn),
        makeLabeledField("PORTAL ROLE", roleSel),
        makeLabeledField("DISPLAY NAME", dispIn),
        makeLabeledField("EMPLOYEE #", empIn),
        actions
      );
    }
  });
}

let orgsLoadSeq = 0;

export async function renderAdminOrgsPanel(
  host: HTMLElement,
  isStillActive: () => boolean
): Promise<void> {
  orgsLoadSeq += 1;
  const seq = orgsLoadSeq;
  host.textContent = "";
  host.appendChild(createDomEl("div", "empty-note", "LOADING AIRLINE ORGANIZATIONS..."));

  try {
    const data = await apiFetchJson<AdminOrgsGetResponse>("/api/admin/orgs", {
      auth: "admin",
      diagnosticScope: "ADMIN_ORGS_LIST"
    });
    if (seq !== orgsLoadSeq || !isStillActive()) return;

    const reload = (): void => {
      void renderAdminOrgsPanel(host, isStillActive);
    };

    host.textContent = "";
    const topBar = createDomEl("div", "admin-btn-row");
    topBar.append(
      createDomBtn(
        "btn-primary",
        "+ PROVISION AIRLINE ORG",
        () => openCreateOrgModal(data.groups, reload),
        "btn-admin-create-org"
      ),
      createDomBtn("btn-secondary", "REFRESH", reload, "btn-admin-refresh-orgs")
    );
    host.appendChild(topBar);

    if (data.orgs.length === 0) {
      host.appendChild(
        createDomEl(
          "div",
          "empty-note",
          "NO DELEGATED AIRLINE ORGANIZATIONS PROVISIONED YET."
        )
      );
      return;
    }

    const groupLabelById = new Map(data.groups.map((g) => [g.groupId, g.label]));

    for (const bundle of data.orgs) {
      const { org, users } = bundle;
      const card = createDomEl("div", "admin-card");
      card.dataset.orgId = org.orgId;

      const head = createDomEl("div", "admin-item-head");
      const title = createDomEl("span", "admin-item-title");
      const statusSuffix = org.billingHold
        ? `${org.status} • BILLING HOLD`
        : org.status;
      setTwoDisplayHeading(title, org.name, `(${statusSuffix})`, " ");
      const keyMeta = createDomEl(
        "span",
        "muted slashed-nums",
        `${org.orgId} • ${org.packReleasePolicy} • KEY ${org.trust.activeKey?.keyId ?? "NONE"}`
      );
      head.append(title, keyMeta);

      const spaceText =
        org.spaceIds.length > 0
          ? org.spaceIds
              .map((id) => `${groupLabelById.get(id) ?? id} (${id})`)
              .join(" • ")
          : "NO CREW GROUPS ASSIGNED";
      const spacesLine = createDomEl(
        "div",
        "muted slashed-nums",
        `ASSIGNED SPACES: ${spaceText}`
      );

      const actionRow = createDomEl("div", "admin-btn-row");
      const inviteBtn = createDomBtn("btn-secondary btn-xs", "+ INVITE USER", () =>
        openOwnerInviteUserModal(org, reload)
      );
      inviteBtn.dataset.action = "invite-org-user";

      const holdBtn = createDomBtn(
        "btn-secondary btn-xs",
        org.billingHold ? "CLEAR BILLING HOLD" : "SET BILLING HOLD",
        () => {
          void apiFetchJson(`/api/admin/orgs/${org.orgId}`, {
            method: "PUT",
            auth: "admin",
            body: { billingHold: !org.billingHold },
            diagnosticScope: "ADMIN_ORGS_HOLD"
          })
            .then(() => {
              showToast(
                org.billingHold ? "BILLING HOLD CLEARED" : "BILLING HOLD APPLIED",
                "success"
              );
              reload();
            })
            .catch((e: unknown) => {
              if (!handleAdminAuthFailure(e)) showToast("UPDATE FAILED", "error");
            });
        }
      );

      const suspBtn = createDomBtn(
        "btn-secondary btn-xs",
        org.status === "SUSPENDED" ? "ACTIVATE ORG" : "SUSPEND ORG",
        () => {
          const nextStatus = org.status === "SUSPENDED" ? "ACTIVE" : "SUSPENDED";
          void apiFetchJson(`/api/admin/orgs/${org.orgId}`, {
            method: "PUT",
            auth: "admin",
            body: { status: nextStatus },
            diagnosticScope: "ADMIN_ORGS_STATUS"
          })
            .then(() => {
              showToast(`ORG ${nextStatus}`, "success");
              reload();
            })
            .catch((e: unknown) => {
              if (!handleAdminAuthFailure(e)) showToast("STATUS UPDATE FAILED", "error");
            });
        }
      );

      const purgeBtn = createDomBtn("btn-danger-sm", "PURGE ORG", () => {
        void openConfirmModal({
          message: `PERMANENTLY OFFBOARD & PURGE ${org.name} (${org.orgId})? PORTAL USERS, KEYS & AUDIT LOGS WILL BE DELETED.`,
          confirmLabel: "PURGE ORG",
          cancelLabel: "CANCEL",
          tone: "danger"
        }).then((confirmed) => {
          if (!confirmed) return;
          void apiFetchJson(`/api/admin/orgs/${org.orgId}`, {
            method: "DELETE",
            auth: "admin",
            diagnosticScope: "ADMIN_ORGS_PURGE"
          })
            .then(() => {
              showToast("ORGANIZATION PURGED", "success");
              reload();
            })
            .catch((e: unknown) => {
              if (!handleAdminAuthFailure(e)) showToast("PURGE FAILED", "error");
            });
        });
      });

      actionRow.append(inviteBtn, holdBtn, suspBtn, purgeBtn);

      const userList = createDomEl("div", "admin-list");
      for (const u of users) {
        const uRow = createDomEl("div", "admin-list-item");
        const uTop = createDomEl("div", "admin-item-head");
        const idPart = u.displayName
          ? `${u.email} (${u.displayName}${u.employeeNumber ? ` #${u.employeeNumber}` : ""})`
          : u.email;
        uTop.append(
          createDomEl("span", "slashed-nums", idPart),
          createDomEl("span", "muted", `${u.role} • ${u.status}`)
        );
        const uActs = createDomEl("div", "admin-item-actions");
        const toggleUserBtn = createDomBtn(
          "btn-secondary btn-xs",
          u.status === "DISABLED" ? "ENABLE" : "DISABLE",
          () => {
            const action = u.status === "DISABLED" ? "ENABLE" : "DISABLE";
            void apiFetchJson(`/api/admin/orgs/${org.orgId}/users/${u.userId}/reset`, {
              method: "POST",
              auth: "admin",
              body: { action },
              diagnosticScope: "ADMIN_ORGS_BREAKGLASS"
            })
              .then(() => {
                showToast(`USER ${action}D`, "success");
                reload();
              })
              .catch((e: unknown) => {
                if (!handleAdminAuthFailure(e)) showToast("ACTION FAILED", "error");
              });
          }
        );
        const resetTotpBtn = createDomBtn("btn-secondary btn-xs", "RESET TOTP", () => {
          void apiFetchJson<AdminInviteOrResetResponse>(
            `/api/admin/orgs/${org.orgId}/users/${u.userId}/reset`,
            {
              method: "POST",
              auth: "admin",
              body: { action: "RESET_TOTP" },
              diagnosticScope: "ADMIN_ORGS_BREAKGLASS"
            }
          )
            .then((res) => {
              reload();
              if (res.inviteUrl) {
                showSingleUseInviteLinkModal(
                  "TOTP RESET RE-ENROLLMENT LINK",
                  u.email,
                  res.inviteUrl,
                  res.emailDelivered
                );
              }
            })
            .catch((e: unknown) => {
              if (!handleAdminAuthFailure(e)) showToast("RESET FAILED", "error");
            });
        });
        uActs.append(toggleUserBtn, resetTotpBtn);
        uRow.append(uTop, uActs);
        userList.appendChild(uRow);
      }

      const ssoRow = renderAdminOrgSsoBreakGlassRow(org, bundle.sso, reload);
      card.append(head, spacesLine, ssoRow, actionRow, userList);
      host.appendChild(card);
    }
  } catch (err: unknown) {
    if (seq !== orgsLoadSeq || !isStillActive()) return;
    if (handleAdminAuthFailure(err)) return;
    host.textContent = "";
    host.appendChild(createDomEl("div", "admin-error", "UNABLE TO LOAD AIRLINE ORGANIZATIONS"));
  }
}
