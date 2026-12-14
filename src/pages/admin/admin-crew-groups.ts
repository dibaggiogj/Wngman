import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import {
  formatDaysAgo,
  formatGraceRemaining,
  renderAdminGroupDetailView
} from "@pages/admin/admin-crew-group-detail";
import type { AdminCrewGroupItem } from "@pages/admin/admin-send-template";
import { apiFetchJson } from "@shared/lib/http";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

interface AdminGroupsResponse {
  readonly groups: readonly AdminCrewGroupItem[];
}

interface AdminGroupMutationResponse {
  readonly ok: boolean;
  readonly group: AdminCrewGroupItem;
}

function openCreateGroupModal(
  onCreated: (created: AdminCrewGroupItem) => void
): void {
  openCustomModal({
    title: "NEW CREW ACCESS GROUP",
    size: "sm",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const labelGroup = document.createElement("div");
      labelGroup.className = "field-group";
      const labelLbl = document.createElement("label");
      labelLbl.textContent = "PRIVATE ADMIN LABEL";
      const labelInput = document.createElement("input");
      labelInput.type = "text";
      labelInput.maxLength = 80;
      labelInput.placeholder = "E.G., CARRIER ALPHA LINE MX...";
      labelGroup.append(labelLbl, labelInput);

      const graceGroup = document.createElement("div");
      graceGroup.className = "field-group";
      const graceLbl = document.createElement("label");
      graceLbl.textContent = "GRACE PERIOD (DAYS, 0 = INSTANT KILL)";
      const graceInput = document.createElement("input");
      graceInput.type = "text";
      graceInput.inputMode = "numeric";
      graceInput.autocomplete = "off";
      graceInput.setAttribute("autocorrect", "off");
      graceInput.spellcheck = false;
      graceInput.value = "7";
      graceGroup.append(graceLbl, graceInput);

      const capGroup = document.createElement("div");
      capGroup.className = "field-group";
      const capLbl = document.createElement("label");
      capLbl.textContent = "HEADCOUNT LIMIT (0 = UNLIMITED)";
      const capInput = document.createElement("input");
      capInput.type = "text";
      capInput.inputMode = "numeric";
      capInput.autocomplete = "off";
      capInput.setAttribute("autocorrect", "off");
      capInput.spellcheck = false;
      capInput.value = "0";
      capGroup.append(capLbl, capInput);

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const createBtn = document.createElement("button");
      createBtn.type = "button";
      createBtn.className = "btn-primary";
      createBtn.textContent = "CREATE GROUP";
      createBtn.addEventListener("click", () => {
        const label = labelInput.value.trim();
        if (!label) {
          showToast("ENTER A PRIVATE GROUP LABEL", "error");
          return;
        }
        void (async () => {
          try {
            createBtn.disabled = true;
            const res = await apiFetchJson<AdminGroupMutationResponse>(
              "/api/admin/crew-groups",
              {
                method: "POST",
                auth: "admin",
                body: {
                  label,
                  graceDays: Math.max(0, Math.min(90, Number(graceInput.value) || 0)),
                  headcountLimit: Math.max(0, Number(capInput.value) || 0)
                },
                diagnosticScope: "ADMIN_GROUPS"
              }
            );
            handle.close();
            showToast("CREW ACCESS GROUP CREATED", "success");
            onCreated(res.group);
          } catch (err: unknown) {
            createBtn.disabled = false;
            if (!handleAdminAuthFailure(err)) {
              showToast(
                err instanceof Error ? err.message : "FAILED TO CREATE GROUP",
                "error"
              );
            }
          }
        })();
      });

      actions.append(cancelBtn, createBtn);
      bodyEl.append(labelGroup, graceGroup, capGroup, actions);
    }
  });
}

let groupsLoadSeq = 0;

export async function renderAdminCrewGroupsSubTab(
  host: HTMLElement,
  isStillActive: () => boolean = () => true
): Promise<void> {
  let groups: AdminCrewGroupItem[] = [];
  let selectedGroupId: string | null = null;
  let showArchived = false;

  const loadAllGroups = async (): Promise<boolean> => {
    groupsLoadSeq += 1;
    const seq = groupsLoadSeq;
    host.innerHTML = `<div class="empty-note">LOADING CREW GROUPS...</div>`;
    try {
      const res = await apiFetchJson<AdminGroupsResponse>(
        "/api/admin/crew-groups",
        { auth: "admin", diagnosticScope: "ADMIN_GROUPS" }
      );
      if (seq !== groupsLoadSeq || !isStillActive()) return false;
      groups = [...(res.groups ?? [])];
      return true;
    } catch (err: unknown) {
      if (seq !== groupsLoadSeq || !isStillActive()) return false;
      if (!handleAdminAuthFailure(err)) {
        host.innerHTML = `<div class="admin-error">UNABLE TO LOAD CREW GROUPS</div>`;
      }
      return false;
    }
  };

  const replaceGroupInState = (updated: AdminCrewGroupItem): void => {
    const idx = groups.findIndex((g) => g.groupId === updated.groupId);
    if (idx >= 0) groups[idx] = updated;
    else groups.push(updated);
  };

  const renderView = (): void => {
    host.innerHTML = "";
    const now = Date.now();

    if (selectedGroupId) {
      const group = groups.find((g) => g.groupId === selectedGroupId);
      if (group) {
        renderAdminGroupDetailView({
          host,
          group,
          now,
          onBack: () => {
            selectedGroupId = null;
            renderView();
          },
          onGroupMutated: (updated, archived) => {
            replaceGroupInState(updated);
            if (archived) selectedGroupId = null;
            renderView();
          }
        });
        return;
      }
      selectedGroupId = null;
    }

    const topBar = document.createElement("div");
    topBar.className = "admin-btn-row";
    topBar.style.justifyContent = "space-between";

    const newGroupBtn = document.createElement("button");
    newGroupBtn.type = "button";
    newGroupBtn.className = "btn-primary";
    newGroupBtn.id = "btn-admin-new-group";
    newGroupBtn.textContent = "+ NEW GROUP";
    newGroupBtn.addEventListener("click", () => {
      openCreateGroupModal((created) => {
        replaceGroupInState(created);
        selectedGroupId = created.groupId;
        renderView();
      });
    });

    const showArchBtn = document.createElement("button");
    showArchBtn.type = "button";
    showArchBtn.className = showArchived
      ? "btn-secondary active-chip"
      : "btn-secondary";
    showArchBtn.textContent = showArchived ? "HIDE ARCHIVED" : "SHOW ARCHIVED";
    showArchBtn.addEventListener("click", () => {
      showArchived = !showArchived;
      renderView();
    });

    topBar.append(newGroupBtn, showArchBtn);
    host.appendChild(topBar);

    const visibleGroups = groups.filter(
      (g) => showArchived || g.status !== "ARCHIVED"
    );
    const list = document.createElement("div");
    list.className = "admin-list";

    if (visibleGroups.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "NO CREW GROUPS TO DISPLAY";
      list.appendChild(empty);
    } else {
      for (const g of visibleGroups) {
        const rowBtn = document.createElement("button");
        rowBtn.type = "button";
        rowBtn.className = "admin-group-row-btn";

        const headLine = document.createElement("div");
        headLine.className = "admin-item-head";

        const titleSpan = document.createElement("span");
        titleSpan.className = "admin-item-title";
        titleSpan.textContent = g.label;

        const badgesWrap = document.createElement("div");
        badgesWrap.className = "admin-group-badges";

        if (g.status === "SUSPENDED") {
          const susp = document.createElement("span");
          susp.className = "pill pill-red";
          susp.textContent = "SUSPENDED";
          badgesWrap.appendChild(susp);
        } else if (g.status === "ARCHIVED") {
          const arch = document.createElement("span");
          arch.className = "pill";
          arch.textContent = "ARCHIVED";
          badgesWrap.appendChild(arch);
        }

        if (g.graceVersion !== null && g.graceExpiresAt && g.graceExpiresAt > now) {
          const gracePill = document.createElement("span");
          gracePill.className = "pill pill-amber";
          gracePill.textContent = `REV ${g.graceVersion} EXPIRES IN ${formatGraceRemaining(g.graceExpiresAt, now)}`;
          badgesWrap.appendChild(gracePill);
        }

        headLine.append(titleSpan, badgesWrap);

        const metaLine = document.createElement("div");
        metaLine.className = "lobby-card-meta";

        const revSpan = document.createElement("span");
        revSpan.textContent = `REV #${g.activeVersion} • ${formatDaysAgo(g.rotatedAt, now)}`;

        const capLabel =
          g.headcountLimit > 0
            ? `ACTIVE (30D): ${g.activeDevices30d} / ${g.headcountLimit}`
            : `ACTIVE (30D): ${g.activeDevices30d} / UNLIMITED`;
        const capSpan = document.createElement("span");
        capSpan.textContent = capLabel;
        if (g.headcountLimit > 0 && g.activeDevices30d >= g.headcountLimit) {
          capSpan.className = g.blockOverLimit ? "text-danger" : "text-amber";
        }

        metaLine.append(revSpan, capSpan);
        rowBtn.append(headLine, metaLine);
        rowBtn.addEventListener("click", () => {
          selectedGroupId = g.groupId;
          renderView();
        });
        list.appendChild(rowBtn);
      }
    }
    host.appendChild(list);
  };

  if (await loadAllGroups()) {
    renderView();
  }
}
