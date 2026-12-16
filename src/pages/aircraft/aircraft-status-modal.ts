import {
  buildCloseoutBlockedLabel,
  buildCloseoutCowlWarning,
  computeAircraftSafetyCounts,
  normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason,
  type AircraftBoardStatus,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import {
  closeOutAircraftTab,
  detachAircraftTab,
  getActiveAircraft,
  getAircraftById,
  getOpenAircraftTabs,
  setAircraftBoardStatus,
  setAircraftFleet
} from "@entities/aircraft/store";
import type { RailRemovePolicyResult } from "@entities/aircraft/store-helpers";
import { getProfile } from "@entities/profile/store";
import { ALL_OEM_GROUPS, sortFleetCodes } from "@shared/config/fleets";
import { emitAppEvent } from "@shared/lib/events";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import {
  createStatusSilhouette,
  setDisclosureChevron
} from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  setNonDanglingText
} from "@shared/ui/two-display-text";
import { flushPendingGlobalUndo } from "@shared/ui/undo-toast";

export function openAircraftStatusModal(aircraftId: string): void {
  const ac = getAircraftById(aircraftId);
  if (!ac) return;

  let selectedStatus: AircraftBoardStatus = normalizeAircraftBoardStatus(
    ac.boardStatus
  );
  let draftReason = sanitizeAircraftStatusReason(
    ac.statusReason,
    selectedStatus
  );

  const baselineStatus = selectedStatus;
  const baselineReason = draftReason;

  openCustomModal({
    id: "modal-aircraft-status",
    title: `AIRCRAFT STATUS — ${ac.tail}`,
    titlePrimary: "AIRCRAFT STATUS",
    titleSecondary: ac.tail,
    titleConnector: " — ",
    size: "sm",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const guard = attachClass2BDirtyGuard(
        handle,
        () =>
          selectedStatus !== baselineStatus ||
          sanitizeAircraftStatusReason(draftReason, selectedStatus) !==
            baselineReason
      );
      const choicesGrid = createDomEl("div", "ac-status-modal-choices");

      const choiceDefs: readonly {
        readonly status: AircraftBoardStatus;
        readonly label: string;
        readonly cls: string;
      }[] = [
        { status: "GREEN", label: "NORMAL", cls: "is-green" },
        { status: "HELP", label: "HELP", cls: "is-help" },
        { status: "OTS", label: "OTS", cls: "is-ots" }
      ];

      const statusButtons = new Map<AircraftBoardStatus, HTMLButtonElement>();
      for (const def of choiceDefs) {
        const btn = createDomBtn(`ac-status-choice-btn ${def.cls}`);
        btn.dataset.statusChoice = def.status;
        setNonDanglingText(btn, def.label);
        btn.prepend(
          createStatusSilhouette(
            def.status === "OTS"
              ? "warning"
              : def.status === "HELP"
                ? "caution"
                : "verified"
          )
        );
        statusButtons.set(def.status, btn);
        choicesGrid.appendChild(btn);
      }

      const reasonSection = createDomEl("div", "ac-status-reason-section");
      const noteWrap = createDomEl("div", "field-group");
      const noteLabel = createDomEl("label", undefined, "REASON (OPTIONAL)");
      noteLabel.htmlFor = "inp-ac-status-reason";

      const noteInput = createDomEl("input", "ac-status-reason-input");
      noteInput.type = "text";
      noteInput.id = "inp-ac-status-reason";
      noteInput.maxLength = 20;
      noteInput.autocomplete = "off";
      noteInput.setAttribute("autocapitalize", "sentences");
      noteInput.placeholder = "E.G., WAITING ON PART";
      noteInput.value = draftReason;
      noteWrap.append(noteLabel, noteInput);
      reasonSection.appendChild(noteWrap);

      const actionsRow = createDomEl("div", "ac-status-modal-actions");
      actionsRow.dataset.singleRow = "true";

      const cancelBtn = createDomBtn("btn-secondary", "CANCEL");
      cancelBtn.id = "btn-ac-status-cancel";
      const saveBtn = createDomBtn("btn-primary", "SAVE STATUS");
      saveBtn.id = "btn-ac-status-save";

      actionsRow.append(cancelBtn, saveBtn);
      bodyEl.append(choicesGrid, reasonSection, actionsRow);

      const syncUi = (): void => {
        const isGreen = selectedStatus === "GREEN";
        for (const [st, btn] of statusButtons.entries()) {
          const active = st === selectedStatus;
          btn.classList.toggle("active", active);
          btn.setAttribute("aria-pressed", String(active));
        }
        reasonSection.classList.toggle("is-disabled", isGreen);
        noteInput.disabled = isGreen;
        if (isGreen) {
          draftReason = "";
          noteInput.value = "";
        }
      };

      for (const [st, btn] of statusButtons.entries()) {
        btn.addEventListener("click", () => {
          selectedStatus = st;
          if (st === "GREEN") {
            draftReason = "";
            noteInput.value = "";
          }
          syncUi();
        });
      }

      noteInput.addEventListener("input", () => {
        if (selectedStatus === "GREEN") {
          noteInput.value = "";
          draftReason = "";
          return;
        }
        const cleaned = noteInput.value.slice(0, 20);
        if (noteInput.value !== cleaned) noteInput.value = cleaned;
        draftReason = cleaned;
        syncUi();
      });

      noteInput.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          saveBtn.click();
        }
      });

      cancelBtn.addEventListener("click", () => {
        guard.requestClose();
      });

      saveBtn.addEventListener("click", () => {
        const finalReason = sanitizeAircraftStatusReason(
          draftReason,
          selectedStatus
        );
        void setAircraftBoardStatus(
          aircraftId,
          selectedStatus,
          finalReason
        ).then(() => {
          const suffix = finalReason ? ` • ${finalReason}` : "";
          showToast(
            `${ac.tail} STATUS: ${selectedStatus}${suffix}`,
            selectedStatus === "OTS"
              ? "error"
              : selectedStatus === "HELP"
                ? "info"
                : "success"
          );
          guard.closeCleanly();
        });
      });

      syncUi();
    }
  });
}

export function openAircraftFleetPickerModal(
  aircraftId: string,
  currentFleet: string
): void {
  const prof = getProfile();
  const myFleets = sortFleetCodes(prof.myFleets.fleets);
  const myFleetSet = new Set(myFleets);

  openCustomModal({
    title: "SELECT AIRCRAFT FLEET",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const bindSelectFleet = (btn: HTMLButtonElement, fleet: string): void => {
        btn.addEventListener("click", () => {
          void setAircraftFleet(aircraftId, fleet).then((res) => {
            if (!res.ok) {
              showToast(res.error ?? "CANNOT CHANGE FLEET", "error");
              return;
            }
            handle.close();
          });
        });
      };

      if (myFleets.length > 0) {
        bodyEl.appendChild(createDomEl("div", "doc-bucket-head", "MY FLEETS"));
        const myRow = createDomEl("div", "fleet-pill-row");
        for (const fleet of myFleets) {
          const btn = createDomBtn(
            fleet === currentFleet ? "fleet-pill-btn active" : "fleet-pill-btn",
            fleet
          );
          bindSelectFleet(btn, fleet);
          myRow.appendChild(btn);
        }
        bodyEl.appendChild(myRow);
      }

      bodyEl.appendChild(
        createDomEl("div", "doc-bucket-head", "ALL OTHER FLEETS")
      );
      const accList = createDomEl("div", "oem-accordion-list");

      for (const group of ALL_OEM_GROUPS) {
        if (group.category === "GA" && !prof.myFleets.gaEnabled) continue;
        const remaining = group.fleets.filter((f) => !myFleetSet.has(f));
        if (remaining.length === 0) continue;

        const acc = createDomEl("div", "oem-accordion");
        const headBtn = createDomBtn("oem-acc-head");
        const labelSpan = createDomEl("span");
        setNonDanglingText(labelSpan, group.label);
        const chevSpan = createDomEl("span");
        setDisclosureChevron(chevSpan, false);
        headBtn.append(labelSpan, chevSpan);

        const body = createDomEl("div", "oem-acc-body hidden");
        for (const fleet of remaining) {
          const chip = createDomBtn(
            fleet === currentFleet
              ? "fleet-toggle-chip active"
              : "fleet-toggle-chip",
            fleet
          );
          bindSelectFleet(chip, fleet);
          body.appendChild(chip);
        }

        headBtn.addEventListener("click", () => {
          const nextOpen = body.classList.toggle("hidden") === false;
          setDisclosureChevron(chevSpan, nextOpen);
        });

        acc.append(headBtn, body);
        accList.appendChild(acc);
      }

      bodyEl.appendChild(accList);
    }
  });
}

export function openRemoveFromRailConfirmModal(
  ac: AircraftTabRecord,
  policy: RailRemovePolicyResult
): void {
  let submitting = false;
  const handleRef = openCustomModal({
    id: "modal_remove_from_rail_confirm",
    title: `REMOVE ${ac.tail} FROM RAIL?`,
    size: "sm",
    closeOnBackdrop: false,
    render: (bodyEl, handle) => {
      const stackEl = createDomEl("div", "remove-rail-modal-stack");
      const leadEl = createDomEl("div", "remove-rail-modal-lead");
      setNonDanglingText(
        leadEl,
        `THIS REMOVES ${ac.tail} FROM YOUR RAIL ONLY. IT DOES NOT CLOSE OUT THE AIRCRAFT.`
      );
      stackEl.appendChild(leadEl);

      const discardItems: string[] = [];
      for (const [n, label] of [
        [policy.localNoteCount, "NOTE"],
        [policy.localPhotoCount, "PHOTO"],
        [policy.activeTimerCount, "TIMER"]
      ] as const) {
        if (n > 0) discardItems.push(`${n} ${n === 1 ? label : `${label}S`}`);
      }
      if (discardItems.length > 0) {
        const discardEl = createDomEl("div", "remove-rail-modal-line is-caution");
        discardEl.appendChild(
          document.createTextNode("DISCARDS ON THIS DEVICE: ")
        );
        appendAtomicCommaList(discardEl, discardItems);
        stackEl.appendChild(discardEl);
      }

      const appendCautionLine = (text: string): void => {
        const lineEl = createDomEl("div", "remove-rail-modal-line is-caution");
        setNonDanglingText(lineEl, text);
        stackEl.appendChild(lineEl);
      };

      if (policy.isVoiceActiveOnTail) {
        appendCautionLine(`DISCONNECTS ACTIVE VOICE ON ${ac.tail}.`);
      }
      if (policy.hasOpenSafetyItem && policy.selfOpenedSafetyCount > 0) {
        const count = policy.openSafetyCount;
        appendCautionLine(
          count === 1
            ? "1 OPEN SAFETY ITEM REMAINS LIVE ON LIVE BOARD."
            : `${count} OPEN SAFETY ITEMS REMAIN LIVE ON LIVE BOARD.`
        );
      }
      if (policy.hasUnsyncedOutbox) {
        appendCautionLine(
          "UNSYNCED LOCAL EDITS ON THIS DEVICE WILL BE DISCARDED."
        );
      }

      const actionsEl = createDomEl("div", "modal-actions");
      const cancelBtn = createDomBtn("btn-secondary", "CANCEL", () => {
        if (!submitting) handle.close();
      });
      cancelBtn.id = "btn-remove-rail-cancel";

      const confirmBtn = createDomBtn("btn-danger");
      confirmBtn.id = "btn-remove-rail-confirm";
      setNonDanglingText(confirmBtn, "REMOVE FROM RAIL");
      confirmBtn.addEventListener("click", () => {
        if (submitting) return;
        submitting = true;
        handle.close();
        void (async () => {
          await flushPendingGlobalUndo(ac.id);
          const res = await detachAircraftTab(ac.id);
          if (!res.ok) {
            showToast(res.error ?? "COULD NOT REMOVE AIRCRAFT", "error");
            return;
          }
          emitAppEvent("navigate", { page: "home", pushHistory: false });
        })();
      });

      // Blind-Reach Spatial Polarity: Safe CANCEL Left | Explicit Verb Right
      actionsEl.append(cancelBtn, confirmBtn);
      bodyEl.append(stackEl, actionsEl);
    }
  });
  handleRef.overlayEl.classList.add("is-top-confirm");
}

export async function executeCloseoutAircraftConfirmFlow(
  ac: AircraftTabRecord
): Promise<void> {
  await flushPendingGlobalUndo(ac.id);
  const latest = getActiveAircraft();
  if (!latest || latest.id !== ac.id) return;
  if (computeAircraftSafetyCounts(latest).hasOpenSafetyItem) {
    showToast(buildCloseoutBlockedLabel(latest), "error");
    return;
  }
  const latestPhotoNote =
    latest.photos.length > 0
      ? `\n\nNOTE: ${latest.photos.length} LOCAL PHOTO(S) ATTACHED TO THIS AIRCRAFT WILL BE DELETED.`
      : "";
  const latestCowlWarn = buildCloseoutCowlWarning(latest.openedHistory);
  const ok = await openConfirmModal({
    flashingWarningText: latestCowlWarn || undefined,
    flashingWarningItems: latest.openedHistory,
    message: `ARCHIVE ${latest.tail} TO 30-DAY LOCAL WORK HISTORY AND CLOSE THIS TAB?${latestPhotoNote}`,
    confirmLabel: "CLOSE OUT",
    cancelLabel: "CANCEL",
    tone: "success"
  });
  if (!ok) return;
  const res = await closeOutAircraftTab(latest.id);
  if (!res.ok) {
    showToast(res.error ?? "CLOSE OUT BLOCKED", "error");
    return;
  }
  showToast(`${ac.tail} ARCHIVED TO WORK HISTORY`, "success");
  const remaining = getOpenAircraftTabs();
  emitAppEvent("navigate", {
    page: remaining.length > 0 ? "overview" : "home",
    pushHistory: false
  });
}
