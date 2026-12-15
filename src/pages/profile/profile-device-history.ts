import {
  clearWorkHistoryShiftRecaps,
  formatElapsedShiftDuration,
  getShiftRecapByHistoryId,
  type WorkHistoryShiftRecap
} from "@entities/profile/shift-recaps";
import {
  clearWorkHistory,
  getHomeStation3,
  getWorkHistoryGroupedByDate,
  type WorkHistoryEntry
} from "@entities/profile/store";
import { tagOptionalWorkTipBlock } from "@entities/profile/work-tips";
import {
  loadPermanentPermissionGuideSteps,
  queryPassiveMediaPermissions,
  runExplicitMicCameraPrecheck,
  type DevicePermissionSnapshot
} from "@features/device-guides/device-guides";
import { createCollapsibleProfileCard } from "@pages/profile/profile-card-lock";
import {
  formatIsoDateTime24,
  formatTime24,
  getStationTimezone
} from "@shared/lib/format";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import { setTwoDisplayHeading } from "@shared/ui/two-display-text";

export function createPermissionsCard(): {
  readonly cardEl: HTMLElement;
  readonly refreshPassive: () => void;
  readonly syncLockState: () => void;
} {
  const shell = createCollapsibleProfileCard({
    cardId: "permissions",
    title: "DEVICE PERMISSIONS",
    disclosureMode: "chevron"
  });

  const statusRow = document.createElement("div");
  statusRow.className = "perm-status-row";

  const micPill = document.createElement("span");
  micPill.className = "perm-pill perm-prompt";
  const camPill = document.createElement("span");
  camPill.className = "perm-pill perm-prompt";
  statusRow.append(micPill, camPill);

  const checkBtn = document.createElement("button");
  checkBtn.type = "button";
  checkBtn.className = "btn-secondary btn-full";
  checkBtn.textContent = "PRE-CHECK MIC & CAMERA";

  const permGuideWrap = document.createElement("div");
  permGuideWrap.className = "perm-guide-tip-wrap";
  permGuideWrap.style.display = "flex";
  permGuideWrap.style.flexDirection = "column";
  permGuideWrap.style.gap = "8px";

  const guideHead = document.createElement("div");
  guideHead.className = "doc-bucket-head";

  const stepsWrap = document.createElement("div");
  stepsWrap.className = "guide-steps-list";

  permGuideWrap.append(guideHead, stepsWrap);
  tagOptionalWorkTipBlock(permGuideWrap, { appendFooter: true });

  const populateGuideSteps = (): void => {
    void loadPermanentPermissionGuideSteps()
      .then((guideInfo) => {
        setTwoDisplayHeading(
          guideHead,
          guideInfo.osPrimary,
          guideInfo.osSecondary,
          " "
        );
        stepsWrap.innerHTML = "";
        guideInfo.steps.forEach((step, idx) => {
          const row = document.createElement("div");
          row.className = "guide-step";
          const num = document.createElement("span");
          num.className = "guide-step-num";
          num.textContent = String(idx + 1);
          const txt = document.createElement("span");
          txt.textContent = step;
          row.append(num, txt);
          stepsWrap.appendChild(row);
        });
      })
      .catch(() => {});
  };
  populateGuideSteps();

  shell.bodyEl.append(statusRow, checkBtn, permGuideWrap);

  const applySnap = (snap: DevicePermissionSnapshot): void => {
    micPill.className = `perm-pill perm-${snap.mic}`;
    micPill.textContent = `MIC: ${snap.mic.toUpperCase()}`;
    camPill.className = `perm-pill perm-${snap.camera}`;
    camPill.textContent = `CAMERA: ${snap.camera.toUpperCase()}`;
  };

  checkBtn.addEventListener("click", () => {
    checkBtn.disabled = true;
    void runExplicitMicCameraPrecheck()
      .then(applySnap)
      .finally(() => {
        checkBtn.disabled = false;
      });
  });

  const refreshPassive = (): void => {
    shell.syncState(false);
    populateGuideSteps();
    void queryPassiveMediaPermissions().then(applySnap);
  };

  return {
    cardEl: shell.cardEl,
    refreshPassive,
    syncLockState: () => shell.syncState(false)
  };
}

export function formatLocalHistoryWindowDisplay(
  openedAtMs: number,
  closedAtMs: number,
  stationRaw = "",
  asciiArrow = false
): string {
  const tz = getStationTimezone(stationRaw || getHomeStation3());
  const openFull = formatIsoDateTime24(openedAtMs, tz);
  const closeFull = formatIsoDateTime24(closedAtMs, tz);
  const sameLocalDay = openFull.slice(0, 10) === closeFull.slice(0, 10);
  const closePart = sameLocalDay ? formatTime24(closedAtMs, tz) : closeFull;
  const arrow = asciiArrow ? "->" : "→";
  const dur = formatElapsedShiftDuration(openedAtMs, closedAtMs);
  return `${openFull} ${arrow} ${closePart} (${dur})`;
}

export function formatLocalShiftRecapPlainText(
  fallbackEntry: {
    readonly tail: string;
    readonly closedAt: number;
    readonly station?: string;
  },
  recap?: WorkHistoryShiftRecap
): string {
  const stationRaw = fallbackEntry.station || getHomeStation3();
  const tz = getStationTimezone(stationRaw);
  if (!recap) {
    return [
      `TAIL: ${fallbackEntry.tail.trim().toUpperCase()}`,
      "FLEET: ---",
      "LINE / HGR: ---",
      `OPENED AT / CLOSED AT: --- -> ${formatIsoDateTime24(fallbackEntry.closedAt, tz)}`,
      "NOTEPAD CHECKLIST: NONE"
    ].join("\n");
  }

  const lines = [
    `TAIL: ${recap.tail}`,
    `FLEET: ${recap.fleet}`,
    `LINE / HGR: ${recap.area}`,
    `OPENED AT / CLOSED AT: ${formatLocalHistoryWindowDisplay(recap.openedAt, recap.closedAt, stationRaw, true)}`
  ];
  if (recap.checklist.length === 0) {
    lines.push("NOTEPAD CHECKLIST: NONE");
  } else {
    lines.push("NOTEPAD CHECKLIST:");
    for (const item of recap.checklist) {
      lines.push(`${item.done ? "[x]" : "[ ]"} ${item.text}`);
    }
  }
  return lines.join("\n");
}

function createRecapFieldRow(
  label: string,
  value: string,
  slashed = false
): HTMLElement {
  const row = document.createElement("div");
  row.className = "history-recap-row";

  const lbl = document.createElement("span");
  lbl.className = "history-recap-label";
  lbl.textContent = label;

  const val = document.createElement("span");
  val.className = slashed
    ? "history-recap-val slashed-nums"
    : "history-recap-val";
  val.textContent = value;

  row.append(lbl, val);
  return row;
}

async function copyRecapPlainTextWithFallback(
  tail: string,
  plainText: string
): Promise<void> {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(plainText);
      showToast("SHIFT RECAP COPIED", "success");
      return;
    }
  } catch {
    // Fall through to selectable modal preview when clipboard is blocked
  }

  openCustomModal({
    title: `${tail} SHIFT RECAP`,
    size: "sm",
    render: (bodyEl, handle) => {
      const pre = document.createElement("pre");
      pre.className = "doc-card-pre slashed-nums";
      pre.textContent = plainText;

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn-secondary";
      closeBtn.textContent = "CLOSE";
      closeBtn.addEventListener("click", handle.close);
      actions.appendChild(closeBtn);
      bodyEl.append(pre, actions);
    }
  });
}

export function createWorkHistoryCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: (resetCollapsed?: boolean) => void;
  readonly syncLockState: () => void;
} {
  const expandedDates = new Set<string>();
  const expandedEntryIds = new Set<string>();

  const shell = createCollapsibleProfileCard({
    cardId: "history",
    title: "LOCAL WORK HISTORY",
    disclosureMode: "chevron"
  });

  const actionsBar = document.createElement("div");
  actionsBar.className = "history-actions-bar";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn-secondary btn-xs";
  clearBtn.textContent = "CLEAR HISTORY";
  clearBtn.addEventListener("click", () => {
    void (async () => {
      const ok = await openConfirmModal({
        message: "CLEAR ALL 30-DAY LOCAL WORK HISTORY ON THIS DEVICE?",
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger",
        closeOnBackdrop: false
      });
      if (!ok) return;
      await Promise.all([clearWorkHistory(), clearWorkHistoryShiftRecaps()]);
      expandedDates.clear();
      expandedEntryIds.clear();
      refresh(false);
      showToast("WORK HISTORY CLEARED", "info");
    })();
  });
  actionsBar.appendChild(clearBtn);

  const listEl = document.createElement("div");
  listEl.className = "history-accordion-list";

  shell.bodyEl.append(actionsBar, listEl);

  const buildEntryAccordionEl = (entry: WorkHistoryEntry): HTMLElement => {
    const recap = getShiftRecapByHistoryId(entry.id);
    const isEntryOpen = expandedEntryIds.has(entry.id);

    const itemWrap = document.createElement("div");
    itemWrap.className = isEntryOpen
      ? "history-entry-card is-open"
      : "history-entry-card";
    itemWrap.dataset.historyId = entry.id;

    const headBtn = document.createElement("button");
    headBtn.type = "button";
    headBtn.className = "history-entry-head history-tail-chip";
    headBtn.setAttribute("aria-expanded", String(isEntryOpen));

    const leftLead = document.createElement("span");
    leftLead.className = "history-entry-lead";
    leftLead.appendChild(
      createUiIcon(isEntryOpen ? "chevronUp" : "chevronDown")
    );
    const tailTxt = document.createElement("span");
    tailTxt.className = "history-entry-tail";
    tailTxt.textContent = `${entry.tail} • ${entry.station}`;
    leftLead.appendChild(tailTxt);

    const entryTz = getStationTimezone(entry.station || getHomeStation3());
    const rightMeta = document.createElement("span");
    rightMeta.className = "history-entry-meta slashed-nums";
    rightMeta.textContent = recap
      ? `${recap.area} • ${formatTime24(recap.closedAt, entryTz)}`
      : formatTime24(entry.closedAt, entryTz);

    headBtn.append(leftLead, rightMeta);

    const recapBody = document.createElement("div");
    recapBody.className = isEntryOpen
      ? "history-recap-body"
      : "history-recap-body hidden";

    const fieldsGrid = document.createElement("div");
    fieldsGrid.className = "history-recap-fields";
    fieldsGrid.append(
      createRecapFieldRow("TAIL", recap?.tail ?? entry.tail, true),
      createRecapFieldRow("FLEET", recap?.fleet ?? "---"),
      createRecapFieldRow("LINE / HGR", recap?.area ?? "---"),
      createRecapFieldRow(
        "OPENED AT / CLOSED AT",
        recap
          ? formatLocalHistoryWindowDisplay(
              recap.openedAt,
              recap.closedAt,
              entry.station
            )
          : `--- → ${formatIsoDateTime24(entry.closedAt, entryTz)}`,
        true
      )
    );

    const checklistBox = document.createElement("div");
    checklistBox.className = "history-recap-checklist";
    const checklistLbl = document.createElement("div");
    checklistLbl.className = "history-recap-label";
    checklistLbl.textContent = "NOTEPAD CHECKLIST";
    checklistBox.appendChild(checklistLbl);

    if (!recap || recap.checklist.length === 0) {
      const noneEl = document.createElement("div");
      noneEl.className = "history-recap-empty";
      noneEl.textContent = "NONE";
      checklistBox.appendChild(noneEl);
    } else {
      const ul = document.createElement("div");
      ul.className = "history-recap-notes";
      for (const note of recap.checklist) {
        const line = document.createElement("div");
        line.className = note.done
          ? "history-recap-note is-done"
          : "history-recap-note";
        line.textContent = `${note.done ? "[x]" : "[ ]"} ${note.text}`;
        ul.appendChild(line);
      }
      checklistBox.appendChild(ul);
    }

    const actionsRow = document.createElement("div");
    actionsRow.className = "history-recap-actions";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn-secondary history-recap-copy-btn";
    copyBtn.textContent = "COPY";
    copyBtn.setAttribute("aria-label", `COPY ${entry.tail} SHIFT RECAP`);
    copyBtn.addEventListener("click", () => {
      const plain = formatLocalShiftRecapPlainText(entry, recap);
      void copyRecapPlainTextWithFallback(entry.tail, plain);
    });
    actionsRow.appendChild(copyBtn);

    recapBody.append(fieldsGrid, checklistBox, actionsRow);

    headBtn.addEventListener("click", () => {
      if (expandedEntryIds.has(entry.id)) expandedEntryIds.delete(entry.id);
      else expandedEntryIds.add(entry.id);
      refresh(false);
    });

    itemWrap.append(headBtn, recapBody);
    return itemWrap;
  };

  const refresh = (resetCollapsed = false): void => {
    shell.syncState(false);
    if (resetCollapsed) {
      expandedDates.clear();
      expandedEntryIds.clear();
    }
    const groups = getWorkHistoryGroupedByDate();
    actionsBar.classList.toggle("hidden", groups.length === 0);
    clearBtn.disabled = groups.length === 0;
    listEl.innerHTML = "";

    if (groups.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "NO CLOSED-OUT AIRCRAFT IN THE LAST 30 DAYS";
      listEl.appendChild(empty);
      return;
    }

    for (const grp of groups) {
      const box = document.createElement("div");
      box.className = "history-date-group";
      const isOpen = expandedDates.has(grp.dateKey);

      const dateHead = document.createElement("button");
      dateHead.type = "button";
      dateHead.className = "history-date-head slashed-nums";
      dateHead.setAttribute("aria-expanded", String(isOpen));

      const left = document.createElement("span");
      left.className = "history-date-lead";
      left.appendChild(createUiIcon(isOpen ? "chevronUp" : "chevronDown"));
      const dateTxt = document.createElement("span");
      dateTxt.textContent = grp.dateKey;
      left.appendChild(dateTxt);

      const right = document.createElement("span");
      right.className = "toolbox-placement-tag slashed-nums";
      right.textContent = `${grp.entries.length} A/C`;
      dateHead.append(left, right);

      const body = document.createElement("div");
      body.className = isOpen
        ? "history-date-body"
        : "history-date-body hidden";

      for (const entry of grp.entries) {
        body.appendChild(buildEntryAccordionEl(entry));
      }

      dateHead.addEventListener("click", () => {
        if (expandedDates.has(grp.dateKey)) expandedDates.delete(grp.dateKey);
        else expandedDates.add(grp.dateKey);
        refresh(false);
      });

      box.append(dateHead, body);
      listEl.appendChild(box);
    }
  };

  return {
    cardEl: shell.cardEl,
    refresh,
    syncLockState: () => shell.syncState(false)
  };
}
