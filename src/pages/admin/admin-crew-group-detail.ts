import { renderQrToCanvas } from "@features/qr-sync/qr-encoder";
import { openCrewInviteQrModal } from "@features/qr-sync/qr-modals";
import { encodeCrewInviteQrPayload } from "@features/qr-sync/qr-payloads";
import { handleAdminAuthFailure } from "@pages/admin/admin-auth";
import {
  formatUtcTimestampCompact,
  openSendGroupToContactsModal,
  type AdminCrewGroupItem,
  type AdminCrewGroupStatus
} from "@pages/admin/admin-send-template";
import { apiFetchJson } from "@shared/lib/http";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

interface AdminGroupMutationResponse {
  readonly ok: boolean;
  readonly group: AdminCrewGroupItem;
}

const HEADCOUNT_PRESETS = [75, 250, 1000, 3500, 0] as const;

export function formatDaysAgo(rotatedAtMs: number, nowMs = Date.now()): string {
  const days = Math.max(0, Math.floor((nowMs - rotatedAtMs) / 86_400_000));
  return `${days}D AGO`;
}

export function formatGraceRemaining(expiresAtMs: number, nowMs = Date.now()): string {
  const diffMs = Math.max(0, expiresAtMs - nowMs);
  const days = Math.floor(diffMs / 86_400_000);
  const hours = Math.floor((diffMs % 86_400_000) / 3_600_000);
  return `${days}D ${hours}H`;
}

export function renderAdminGroupDetailView(params: {
  readonly host: HTMLElement;
  readonly group: AdminCrewGroupItem;
  readonly now: number;
  readonly onBack: () => void;
  readonly onGroupMutated: (updated: AdminCrewGroupItem, archived?: boolean) => void;
}): void {
  const { host, group, now, onBack, onGroupMutated } = params;

  const backRow = document.createElement("div");
  backRow.className = "admin-btn-row";
  const allGroupsBtn = document.createElement("button");
  allGroupsBtn.type = "button";
  allGroupsBtn.className = "btn-secondary";
  allGroupsBtn.textContent = "← ALL GROUPS";
  allGroupsBtn.addEventListener("click", onBack);
  backRow.appendChild(allGroupsBtn);
  host.appendChild(backRow);

  // 1. Top QR & Status Card
  const statusCard = document.createElement("div");
  statusCard.className = "admin-card";
  const topFlex = document.createElement("div");
  topFlex.className = "admin-group-top-grid";

  const qrThumbBtn = document.createElement("button");
  qrThumbBtn.type = "button";
  qrThumbBtn.className = "admin-qr-thumb-btn";
  qrThumbBtn.title = "EXPAND & PRINT CREW QR";
  qrThumbBtn.setAttribute("aria-label", "EXPAND CREW ACCESS QR");
  const thumbCanvas = document.createElement("canvas");
  renderQrToCanvas(
    encodeCrewInviteQrPayload(group.crewToken, "", group.groupId),
    thumbCanvas,
    132
  );
  const thumbHint = document.createElement("span");
  thumbHint.className = "admin-qr-thumb-hint";
  thumbHint.textContent = "TAP TO EXPAND / PRINT";
  qrThumbBtn.append(thumbCanvas, thumbHint);
  qrThumbBtn.addEventListener("click", () => {
    openCrewInviteQrModal(group.crewToken, "", {
      revNumber: group.activeVersion,
      backupCode: group.backupCode,
      groupId: group.groupId
    });
  });

  const statsCol = document.createElement("div");
  statsCol.style.display = "flex";
  statsCol.style.flexDirection = "column";
  statsCol.style.gap = "8px";
  statsCol.style.flex = "1 1 240px";

  const groupTitle = document.createElement("h2");
  setTwoDisplayHeading(groupTitle, group.label, `(${group.status})`, " ");

  const metaGrid = document.createElement("div");
  metaGrid.className = "admin-stat-grid";

  const makeBox = (lbl: string, val: string): HTMLElement => {
    const b = document.createElement("div");
    b.className = "admin-stat-box";
    const l = document.createElement("div");
    l.className = "admin-stat-label";
    l.textContent = lbl;
    const v = document.createElement("div");
    v.className = "admin-stat-val";
    v.textContent = val;
    b.append(l, v);
    return b;
  };

  metaGrid.append(
    makeBox("ACTIVE REVISION", `REV #${group.activeVersion}`),
    makeBox(
      "LAST ROTATED",
      `${formatUtcTimestampCompact(group.rotatedAt)} (${formatDaysAgo(group.rotatedAt, now)})`
    ),
    makeBox(
      "ACTIVE (30D)",
      group.headcountLimit > 0
        ? `${group.activeDevices30d} / ${group.headcountLimit}`
        : `${group.activeDevices30d} / UNLIMITED`
    )
  );

  const backupRow = document.createElement("div");
  backupRow.className = "admin-backup-code-bar";
  const backupText = document.createElement("span");
  backupText.textContent = `BACKUP TEXT CODE: ${group.backupCode}`;
  const copyCodeBtn = document.createElement("button");
  copyCodeBtn.type = "button";
  copyCodeBtn.className = "btn-secondary btn-xs";
  copyCodeBtn.textContent = "COPY";
  copyCodeBtn.addEventListener("click", () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      showToast("CLIPBOARD UNAVAILABLE", "error");
      return;
    }
    void navigator.clipboard
      .writeText(group.backupCode)
      .then(() => showToast("COPIED BACKUP TEXT CODE", "success"))
      .catch(() => showToast("CLIPBOARD UNAVAILABLE", "error"));
  });
  backupRow.append(backupText, copyCodeBtn);
  statsCol.append(groupTitle, metaGrid, backupRow);

  const graceActive =
    group.graceVersion !== null &&
    group.graceExpiresAt !== null &&
    group.graceExpiresAt > now;

  if (graceActive) {
    const graceBar = document.createElement("div");
    graceBar.className = "crew-grace-banner";
    const gCopy = document.createElement("span");
    setTwoDisplayHeading(
      gCopy,
      `REV ${group.graceVersion} GRACE ACTIVE`,
      `EXPIRES IN ${formatGraceRemaining(group.graceExpiresAt!, now)}`,
      " — "
    );
    const endGraceBtn = document.createElement("button");
    endGraceBtn.type = "button";
    endGraceBtn.className = "btn-danger-sm";
    endGraceBtn.textContent = "END GRACE NOW";
    endGraceBtn.addEventListener("click", () => {
      void (async () => {
        const ok = await openConfirmModal({
          message: `END REV ${group.graceVersion} GRACE IMMEDIATELY AND EJECT UNROTATED DEVICES?`,
          confirmLabel: "END GRACE NOW",
          cancelLabel: "CANCEL",
          tone: "danger"
        });
        if (!ok) return;
        const res = await apiFetchJson<AdminGroupMutationResponse>(
          `/api/admin/crew-groups/${encodeURIComponent(group.groupId)}/end-grace`,
          { method: "POST", auth: "admin", diagnosticScope: "ADMIN_GROUPS" }
        );
        showToast("GRACE PERIOD ENDED IMMEDIATELY", "info");
        onGroupMutated(res.group);
      })();
    });
    graceBar.append(gCopy, endGraceBtn);
    statsCol.appendChild(graceBar);
  }

  topFlex.append(qrThumbBtn, statsCol);
  statusCard.appendChild(topFlex);

  // 2. Settings Form Card
  const formCard = document.createElement("div");
  formCard.className = "admin-card";
  const formHead = document.createElement("h2");
  setTwoDisplayHeading(formHead, "GROUP SETTINGS", "ACCESS POLICY", " & ");

  const formGrid = document.createElement("div");
  formGrid.className = "admin-form-grid";

  const wrapField = (lblText: string, control: HTMLElement): HTMLElement => {
    const fg = document.createElement("div");
    fg.className = "field-group";
    const lbl = document.createElement("label");
    lbl.textContent = lblText;
    fg.append(lbl, control);
    return fg;
  };

  const labelIn = document.createElement("input");
  labelIn.type = "text";
  labelIn.maxLength = 80;
  labelIn.value = group.label;

  const graceIn = document.createElement("input");
  graceIn.type = "text";
  graceIn.inputMode = "numeric";
  graceIn.autocomplete = "off";
  graceIn.setAttribute("autocorrect", "off");
  graceIn.spellcheck = false;
  graceIn.value = String(group.graceDays);

  const codeIn = document.createElement("input");
  codeIn.type = "text";
  codeIn.maxLength = 36;
  codeIn.value = group.backupCode;

  const statusSel = document.createElement("select");
  for (const st of ["ACTIVE", "SUSPENDED"] as const) {
    const opt = document.createElement("option");
    opt.value = st;
    opt.textContent = `STATUS: ${st}`;
    statusSel.appendChild(opt);
  }
  statusSel.value = group.status === "SUSPENDED" ? "SUSPENDED" : "ACTIVE";

  formGrid.append(
    wrapField("GROUP LABEL (ADMIN PRIVATE)", labelIn),
    wrapField("GRACE PERIOD (DAYS, 0 = INSTANT)", graceIn),
    wrapField("BACKUP TEXT CODE (MIN 8 CHARS)", codeIn),
    wrapField("GROUP STATUS", statusSel)
  );

  const capWrap = document.createElement("div");
  capWrap.className = "field-group";
  const capLbl = document.createElement("label");
  capLbl.textContent = "HEADCOUNT LIMIT (0 = UNLIMITED)";
  const capIn = document.createElement("input");
  capIn.type = "text";
  capIn.inputMode = "numeric";
  capIn.autocomplete = "off";
  capIn.setAttribute("autocorrect", "off");
  capIn.spellcheck = false;
  capIn.value = String(group.headcountLimit);

  const presetRow = document.createElement("div");
  presetRow.className = "admin-btn-row";
  for (const preset of HEADCOUNT_PRESETS) {
    const pBtn = document.createElement("button");
    pBtn.type = "button";
    pBtn.className = "btn-secondary btn-xs";
    pBtn.textContent = preset === 0 ? "0 (UNLIMITED)" : String(preset);
    pBtn.addEventListener("click", () => {
      capIn.value = String(preset);
    });
    presetRow.appendChild(pBtn);
  }
  capWrap.append(capLbl, capIn, presetRow);

  let blockOverLimit = group.blockOverLimit;
  const blockToggleBtn = document.createElement("button");
  blockToggleBtn.type = "button";
  const syncBlockBtn = (): void => {
    blockToggleBtn.className = blockOverLimit
      ? "btn-danger btn-full"
      : "btn-secondary btn-full";
    blockToggleBtn.textContent = `BLOCK NEW SCANS WHEN OVER LIMIT: ${blockOverLimit ? "ON" : "OFF"}`;
  };
  syncBlockBtn();
  blockToggleBtn.addEventListener("click", () => {
    blockOverLimit = !blockOverLimit;
    syncBlockBtn();
  });

  const contactsState = [...group.contacts];
  const contactsWrap = document.createElement("div");
  contactsWrap.className = "field-group";
  const contactsLbl = document.createElement("label");
  contactsLbl.textContent = "AUTHORIZED CONTACTS (ADMIN PRIVATE)";
  const contactsListEl = document.createElement("div");
  contactsListEl.className = "admin-list";

  const renderContactRows = (): void => {
    contactsListEl.innerHTML = "";
    for (const email of contactsState) {
      const row = document.createElement("div");
      row.className = "admin-contact-row";
      const span = document.createElement("span");
      span.textContent = email;
      const remBtn = document.createElement("button");
      remBtn.type = "button";
      remBtn.className = "btn-danger-sm";
      remBtn.textContent = "✕";
      remBtn.setAttribute("aria-label", `REMOVE ${email}`);
      remBtn.addEventListener("click", () => {
        const idx = contactsState.indexOf(email);
        if (idx >= 0) contactsState.splice(idx, 1);
        renderContactRows();
      });
      row.append(span, remBtn);
      contactsListEl.appendChild(row);
    }
  };
  renderContactRows();

  const addContactRow = document.createElement("div");
  addContactRow.className = "lobby-search-row";
  const emailIn = document.createElement("input");
  emailIn.type = "email";
  emailIn.placeholder = "ADD AUTHORIZED CONTACT EMAIL...";
  const addEmailBtn = document.createElement("button");
  addEmailBtn.type = "button";
  addEmailBtn.className = "btn-secondary";
  addEmailBtn.textContent = "+ ADD CONTACT";
  addEmailBtn.addEventListener("click", () => {
    const candidate = emailIn.value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
      showToast("ENTER A VALID EMAIL ADDRESS", "error");
      return;
    }
    if (!contactsState.includes(candidate)) {
      contactsState.push(candidate);
      renderContactRows();
    }
    emailIn.value = "";
  });
  addContactRow.append(emailIn, addEmailBtn);
  contactsWrap.append(contactsLbl, contactsListEl, addContactRow);

  const notesGroup = document.createElement("div");
  notesGroup.className = "field-group";
  const notesLbl = document.createElement("label");
  notesLbl.textContent = "NOTES (ADMIN PRIVATE)";
  const notesIn = document.createElement("textarea");
  notesIn.rows = 3;
  notesIn.maxLength = 1000;
  notesIn.placeholder = "PRIVATE ADMIN NOTES...";
  notesIn.value = group.notes;
  notesGroup.append(notesLbl, notesIn);

  const saveBar = document.createElement("div");
  saveBar.className = "admin-btn-row";

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "btn-primary";
  saveBtn.textContent = "SAVE GROUP";
  saveBtn.addEventListener("click", () => {
    void (async () => {
      try {
        saveBtn.disabled = true;
        const nextStatus: AdminCrewGroupStatus =
          statusSel.value === "SUSPENDED" ? "SUSPENDED" : "ACTIVE";
        const res = await apiFetchJson<AdminGroupMutationResponse>(
          `/api/admin/crew-groups/${encodeURIComponent(group.groupId)}`,
          {
            method: "PUT",
            auth: "admin",
            body: {
              label: labelIn.value.trim(),
              graceDays: Math.max(0, Math.min(90, Number(graceIn.value) || 0)),
              backupCode: codeIn.value.trim(),
              contacts: contactsState,
              headcountLimit: Math.max(0, Number(capIn.value) || 0),
              blockOverLimit,
              status: nextStatus,
              notes: notesIn.value.trim()
            },
            diagnosticScope: "ADMIN_GROUPS"
          }
        );
        showToast("GROUP SETTINGS SAVED", "success");
        onGroupMutated(res.group);
      } catch (err: unknown) {
        if (!handleAdminAuthFailure(err)) {
          showToast(
            err instanceof Error ? err.message : "SAVE GROUP FAILED",
            "error"
          );
        }
      } finally {
        saveBtn.disabled = false;
      }
    })();
  });

  if (!group.isDefault) {
    const archBtn = document.createElement("button");
    archBtn.type = "button";
    archBtn.className = "btn-secondary";
    archBtn.textContent =
      group.status === "ARCHIVED" ? "RESTORE ACTIVE" : "ARCHIVE";
    archBtn.addEventListener("click", () => {
      void (async () => {
        const targetSt: AdminCrewGroupStatus =
          group.status === "ARCHIVED" ? "ACTIVE" : "ARCHIVED";
        if (targetSt === "ARCHIVED") {
          const ok = await openConfirmModal({
            message: "ARCHIVE THIS GROUP AND REVOKE ITS CREW ACCESS?",
            confirmLabel: "ARCHIVE",
            cancelLabel: "CANCEL",
            tone: "danger"
          });
          if (!ok) return;
        }
        const res = await apiFetchJson<AdminGroupMutationResponse>(
          `/api/admin/crew-groups/${encodeURIComponent(group.groupId)}`,
          {
            method: "PUT",
            auth: "admin",
            body: { status: targetSt },
            diagnosticScope: "ADMIN_GROUPS"
          }
        );
        showToast(`GROUP ${targetSt}`, "info");
        onGroupMutated(res.group, targetSt === "ARCHIVED");
      })();
    });
    saveBar.append(saveBtn, archBtn);
  } else {
    saveBar.appendChild(saveBtn);
  }

  formCard.append(
    formHead,
    formGrid,
    capWrap,
    blockToggleBtn,
    contactsWrap,
    notesGroup,
    saveBar
  );

  // 3. Actions Bar Card (ROTATE CODE & SEND TO CONTACTS)
  const actionsCard = document.createElement("div");
  actionsCard.className = "admin-card";
  const actHead = document.createElement("h2");
  setTwoDisplayHeading(actHead, "ROTATION", "CONTACT DISTRIBUTION", " & ");

  const actRow = document.createElement("div");
  actRow.className = "admin-btn-row";

  const rotateBtn = document.createElement("button");
  rotateBtn.type = "button";
  rotateBtn.className = "btn-danger";
  rotateBtn.textContent = "ROTATE CODE";
  rotateBtn.addEventListener("click", () => {
    void (async () => {
      const effectiveGrace = Math.max(0, Math.min(90, Number(graceIn.value) || 0));
      const ok = await openConfirmModal({
        ...(graceActive
          ? {
              flashingWarningText: `REV ${group.graceVersion} GRACE IS STILL ACTIVE — ROTATING NOW WILL END REV ${group.graceVersion} ACCESS`
            }
          : {}),
        message:
          effectiveGrace > 0
            ? `ROTATE TO REV #${group.activeVersion + 1} WITH ${effectiveGrace}-DAY GRACE FOR REV #${group.activeVersion} AND GENERATE A NEW BACKUP TEXT CODE?`
            : `EMERGENCY 0-DAY ROTATE TO REV #${group.activeVersion + 1}? ALL CURRENT DEVICES & BACKUP CODES WILL BE CUT OFF IMMEDIATELY.`,
        confirmLabel: "ROTATE CODE",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;

      try {
        const res = await apiFetchJson<AdminGroupMutationResponse>(
          `/api/admin/crew-groups/${encodeURIComponent(group.groupId)}/rotate`,
          {
            method: "POST",
            auth: "admin",
            body: { graceDays: effectiveGrace },
            diagnosticScope: "ADMIN_GROUPS"
          }
        );
        showToast(`ROTATED TO REV #${res.group.activeVersion}`, "success");
        onGroupMutated(res.group);
      } catch (err: unknown) {
        if (!handleAdminAuthFailure(err)) showToast("ROTATION FAILED", "error");
      }
    })();
  });

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "btn-primary";
  sendBtn.textContent = "SEND TO CONTACTS";
  sendBtn.addEventListener("click", () => {
    void openSendGroupToContactsModal(group);
  });

  actRow.append(rotateBtn, sendBtn);
  actionsCard.append(actHead, actRow);

  host.append(statusCard, formCard, actionsCard);
}
