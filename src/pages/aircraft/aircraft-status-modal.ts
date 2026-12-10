import {
  BOARD_STATUS_PRESET_REASONS,
  normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason,
  type AircraftBoardStatus
} from "@entities/aircraft/model";
import {
  getAircraftById,
  setAircraftBoardStatus,
  setAircraftFleet
} from "@entities/aircraft/store";
import { getProfile } from "@entities/profile/store";
import { ALL_OEM_GROUPS, sortFleetCodes } from "@shared/config/fleets";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import {
  createStatusSilhouette,
  setDisclosureChevron
} from "@shared/ui/icons";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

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
      const choicesGrid = document.createElement("div");
      choicesGrid.className = "ac-status-modal-choices";

      const choiceDefs: readonly {
        readonly status: AircraftBoardStatus;
        readonly label: string;
        readonly cls: string;
      }[] = [
        { status: "GREEN", label: "GREEN / NORMAL", cls: "is-green" },
        { status: "HELP", label: "HELP", cls: "is-help" },
        { status: "OTS", label: "OTS", cls: "is-ots" }
      ];

      const statusButtons = new Map<AircraftBoardStatus, HTMLButtonElement>();
      for (const def of choiceDefs) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `ac-status-choice-btn ${def.cls}`;
        btn.dataset.statusChoice = def.status;
        setNonDanglingText(btn, def.label);
        if (def.status === "OTS") {
          btn.prepend(createStatusSilhouette("warning"));
        } else if (def.status === "HELP") {
          btn.prepend(createStatusSilhouette("caution"));
        } else {
          btn.prepend(createStatusSilhouette("verified"));
        }
        statusButtons.set(def.status, btn);
        choicesGrid.appendChild(btn);
      }

      const reasonSection = document.createElement("div");
      reasonSection.className = "ac-status-reason-section";

      const reasonLabel = document.createElement("div");
      reasonLabel.className = "doc-bucket-head";
      reasonLabel.textContent = "REASON / NEED (OPTIONAL)";

      const chipsRow = document.createElement("div");
      chipsRow.className = "ac-status-reason-chips";

      const chipButtons = new Map<string, HTMLButtonElement>();
      for (const preset of BOARD_STATUS_PRESET_REASONS) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "fleet-toggle-chip ac-status-reason-chip";
        chip.dataset.reasonPreset = preset;
        chip.textContent = preset;
        chipButtons.set(preset, chip);
        chipsRow.appendChild(chip);
      }

      const noteWrap = document.createElement("div");
      noteWrap.className = "field-group";
      const noteLabel = document.createElement("label");
      noteLabel.htmlFor = "inp-ac-status-reason";
      noteLabel.textContent = "CUSTOM NOTE (MAX 20 CHARS)";

      const noteInput = document.createElement("input");
      noteInput.type = "text";
      noteInput.id = "inp-ac-status-reason";
      noteInput.maxLength = 20;
      noteInput.autocomplete = "off";
      noteInput.placeholder = "OPTIONAL 20-CHAR REASON...";
      noteInput.value = draftReason;
      noteWrap.append(noteLabel, noteInput);

      reasonSection.append(reasonLabel, chipsRow, noteWrap);

      const actionsRow = document.createElement("div");
      actionsRow.className = "ac-status-modal-actions";
      actionsRow.dataset.singleRow = "true";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.id = "btn-ac-status-cancel";
      cancelBtn.textContent = "CANCEL";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.id = "btn-ac-status-save";
      saveBtn.textContent = "SAVE STATUS";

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
        const normalizedCurrent = draftReason.trim().toUpperCase();
        for (const [preset, chip] of chipButtons.entries()) {
          chip.disabled = isGreen;
          const active = !isGreen && normalizedCurrent === preset;
          chip.classList.toggle("active", active);
          chip.setAttribute("aria-pressed", String(active));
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

      for (const [preset, chip] of chipButtons.entries()) {
        chip.addEventListener("click", () => {
          if (selectedStatus === "GREEN") return;
          if (draftReason.trim().toUpperCase() === preset) {
            draftReason = "";
            noteInput.value = "";
          } else {
            draftReason = preset;
            noteInput.value = preset;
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
        const cleaned = noteInput.value.toUpperCase().slice(0, 20);
        if (noteInput.value !== cleaned) {
          noteInput.value = cleaned;
        }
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
      if (myFleets.length > 0) {
        const myHead = document.createElement("div");
        myHead.className = "doc-bucket-head";
        myHead.textContent = "MY FLEETS";
        bodyEl.appendChild(myHead);

        const myRow = document.createElement("div");
        myRow.className = "fleet-pill-row";
        for (const fleet of myFleets) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className =
            fleet === currentFleet ? "fleet-pill-btn active" : "fleet-pill-btn";
          btn.textContent = fleet;
          btn.addEventListener("click", () => {
            void setAircraftFleet(aircraftId, fleet).then((res) => {
              if (!res.ok) {
                showToast(res.error ?? "CANNOT CHANGE FLEET", "error");
                return;
              }
              handle.close();
            });
          });
          myRow.appendChild(btn);
        }
        bodyEl.appendChild(myRow);
      }

      const otherHead = document.createElement("div");
      otherHead.className = "doc-bucket-head";
      otherHead.textContent = "ALL OTHER FLEETS";
      bodyEl.appendChild(otherHead);

      const accList = document.createElement("div");
      accList.className = "oem-accordion-list";

      for (const group of ALL_OEM_GROUPS) {
        if (group.category === "GA" && !prof.myFleets.gaEnabled) {
          continue;
        }
        const remaining = group.fleets.filter((f) => !myFleetSet.has(f));
        if (remaining.length === 0) continue;

        const acc = document.createElement("div");
        acc.className = "oem-accordion";

        const headBtn = document.createElement("button");
        headBtn.type = "button";
        headBtn.className = "oem-acc-head";
        const labelSpan = document.createElement("span");
        setNonDanglingText(labelSpan, group.label);
        const chevSpan = document.createElement("span");
        setDisclosureChevron(chevSpan, false);
        headBtn.append(labelSpan, chevSpan);

        const body = document.createElement("div");
        body.className = "oem-acc-body hidden";

        for (const fleet of remaining) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className =
            fleet === currentFleet
              ? "fleet-toggle-chip active"
              : "fleet-toggle-chip";
          chip.textContent = fleet;
          chip.addEventListener("click", () => {
            void setAircraftFleet(aircraftId, fleet).then((res) => {
              if (!res.ok) {
                showToast(res.error ?? "CANNOT CHANGE FLEET", "error");
                return;
              }
              handle.close();
            });
          });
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
