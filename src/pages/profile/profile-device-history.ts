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
import { createDomBtn, createDomEl } from "@shared/ui/dom";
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

  const statusRow = createDomEl("div", "perm-status-row");
  const micPill = createDomEl("span", "perm-pill perm-prompt");
  const camPill = createDomEl("span", "perm-pill perm-prompt");
  statusRow.append(micPill, camPill);

  const checkBtn = createDomBtn(
    "btn-secondary btn-full",
    "PRE-CHECK MIC & CAMERA"
  );

  const permGuideWrap = createDomEl("div", "perm-guide-tip-wrap");
  permGuideWrap.style.display = "flex";
  permGuideWrap.style.flexDirection = "column";
  permGuideWrap.style.gap = "8px";

  const guideHead = createDomEl("div", "doc-bucket-head");
  const stepsWrap = createDomEl("div", "guide-steps-list");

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
          const row = createDomEl("div", "guide-step");
          row.append(
            createDomEl("span", "guide-step-num", String(idx + 1)),
            createDomEl("span", undefined, step)
          );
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
  const row = createDomEl("div", "history-recap-row");
  row.append(
    createDomEl("span", "history-recap-label", label),
    createDomEl(
      "span",
      slashed ? "history-recap-val slashed-nums" : "history-recap-val",
      value
    )
  );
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
      const actions = createDomEl("div", "modal-actions");
      actions.appendChild(createDomBtn("btn-secondary", "CLOSE", handle.close));
      bodyEl.append(
        createDomEl("pre", "doc-card-pre slashed-nums", plainText),
        actions
      );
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

  const actionsBar = createDomEl("div", "history-actions-bar");
  const clearBtn = createDomBtn(
    "btn-secondary btn-xs",
    "CLEAR HISTORY",
    () => {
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
    }
  );
  actionsBar.appendChild(clearBtn);

  const listEl = createDomEl("div", "history-accordion-list");
  shell.bodyEl.append(actionsBar, listEl);

  const buildEntryAccordionEl = (entry: WorkHistoryEntry): HTMLElement => {
    const recap = getShiftRecapByHistoryId(entry.id);
    const isEntryOpen = expandedEntryIds.has(entry.id);

    const itemWrap = createDomEl(
      "div",
      isEntryOpen ? "history-entry-card is-open" : "history-entry-card"
    );
    itemWrap.dataset.historyId = entry.id;

    const headBtn = createDomBtn(
      "history-entry-head history-tail-chip",
      undefined,
      () => {
        if (expandedEntryIds.has(entry.id)) expandedEntryIds.delete(entry.id);
        else expandedEntryIds.add(entry.id);
        refresh(false);
      }
    );
    headBtn.setAttribute("aria-expanded", String(isEntryOpen));

    const leftLead = createDomEl("span", "history-entry-lead");
    leftLead.append(
      createUiIcon(isEntryOpen ? "chevronUp" : "chevronDown"),
      createDomEl(
        "span",
        "history-entry-tail",
        `${entry.tail} • ${entry.station}`
      )
    );

    const entryTz = getStationTimezone(entry.station || getHomeStation3());
    headBtn.append(
      leftLead,
      createDomEl(
        "span",
        "history-entry-meta slashed-nums",
        recap
          ? `${recap.area} • ${formatTime24(recap.closedAt, entryTz)}`
          : formatTime24(entry.closedAt, entryTz)
      )
    );

    const recapBody = createDomEl(
      "div",
      isEntryOpen ? "history-recap-body" : "history-recap-body hidden"
    );

    const fieldsGrid = createDomEl("div", "history-recap-fields");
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

    const checklistBox = createDomEl("div", "history-recap-checklist");
    checklistBox.appendChild(
      createDomEl("div", "history-recap-label", "NOTEPAD CHECKLIST")
    );

    if (!recap || recap.checklist.length === 0) {
      checklistBox.appendChild(
        createDomEl("div", "history-recap-empty", "NONE")
      );
    } else {
      const ul = createDomEl("div", "history-recap-notes");
      for (const note of recap.checklist) {
        ul.appendChild(
          createDomEl(
            "div",
            note.done ? "history-recap-note is-done" : "history-recap-note",
            `${note.done ? "[x]" : "[ ]"} ${note.text}`
          )
        );
      }
      checklistBox.appendChild(ul);
    }

    const actionsRow = createDomEl("div", "history-recap-actions");
    actionsRow.appendChild(
      createDomBtn(
        "btn-secondary history-recap-copy-btn",
        "COPY",
        () => {
          const plain = formatLocalShiftRecapPlainText(entry, recap);
          void copyRecapPlainTextWithFallback(entry.tail, plain);
        },
        undefined,
        `COPY ${entry.tail} SHIFT RECAP`
      )
    );

    recapBody.append(fieldsGrid, checklistBox, actionsRow);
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
      listEl.appendChild(
        createDomEl(
          "div",
          "empty-note",
          "NO CLOSED-OUT AIRCRAFT IN THE LAST 30 DAYS"
        )
      );
      return;
    }

    for (const grp of groups) {
      const box = createDomEl("div", "history-date-group");
      const isOpen = expandedDates.has(grp.dateKey);

      const dateHead = createDomBtn(
        "history-date-head slashed-nums",
        undefined,
        () => {
          if (expandedDates.has(grp.dateKey)) expandedDates.delete(grp.dateKey);
          else expandedDates.add(grp.dateKey);
          refresh(false);
        }
      );
      dateHead.setAttribute("aria-expanded", String(isOpen));

      const left = createDomEl("span", "history-date-lead");
      left.append(
        createUiIcon(isOpen ? "chevronUp" : "chevronDown"),
        createDomEl("span", undefined, grp.dateKey)
      );

      dateHead.append(
        left,
        createDomEl(
          "span",
          "toolbox-placement-tag slashed-nums",
          `${grp.entries.length} A/C`
        )
      );

      const body = createDomEl(
        "div",
        isOpen ? "history-date-body" : "history-date-body hidden"
      );
      for (const entry of grp.entries) {
        body.appendChild(buildEntryAccordionEl(entry));
      }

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
