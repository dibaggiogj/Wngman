import {
  addCustomCertificationCard,
  CERTIFICATION_PRESETS,
  updateCertificationCardMeta,
  type CertificationCardRecord
} from "@entities/profile/store";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export interface OpenCertificationModalOptions {
  readonly existingCard?: CertificationCardRecord;
  readonly onSaved?: () => void;
}

export function openCertificationCardModal(
  options: OpenCertificationModalOptions = {}
): void {
  const editing = options.existingCard;

  openCustomModal({
    title: editing ? "EDIT CERTIFICATION CARD" : "ADD CERTIFICATION CARD",
    size: "md",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const labelGroup = document.createElement("div");
      labelGroup.className = "field-group";

      const labelLbl = document.createElement("label");
      labelLbl.htmlFor = "inp-cert-card-label";
      labelLbl.textContent = "CARD LABEL";

      const labelInput = document.createElement("input");
      labelInput.type = "text";
      labelInput.id = "inp-cert-card-label";
      labelInput.placeholder = "E.G., A&P LICENSE, SIDA BADGE...";
      labelInput.maxLength = 32;
      labelInput.autocomplete = "off";
      labelInput.value = editing?.label ?? "";

      labelGroup.append(labelLbl, labelInput);

      const presetsGroup = document.createElement("div");
      presetsGroup.className = "field-group";

      const presetsLbl = document.createElement("label");
      presetsLbl.textContent = "QUICK PRESETS (OPTIONAL)";

      const presetsRow = document.createElement("div");
      presetsRow.className = "cert-preset-chips";

      const syncActivePreset = (): void => {
        const current = labelInput.value.trim().toUpperCase();
        for (const chip of Array.from(
          presetsRow.querySelectorAll<HTMLButtonElement>("button")
        )) {
          chip.classList.toggle("active", chip.dataset.preset === current);
        }
      };

      for (const preset of CERTIFICATION_PRESETS) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "fleet-toggle-chip cert-preset-chip";
        chip.dataset.preset = preset;
        chip.textContent = preset;
        chip.addEventListener("click", () => {
          labelInput.value = preset;
          syncActivePreset();
        });
        presetsRow.appendChild(chip);
      }
      labelInput.addEventListener("input", syncActivePreset);
      presetsGroup.append(presetsLbl, presetsRow);

      const expGroup = document.createElement("div");
      expGroup.className = "field-group";

      const expLbl = document.createElement("label");
      expLbl.htmlFor = "inp-cert-card-exp";
      expLbl.textContent = "EXPIRATION DATE (OPTIONAL — BLANK IF NON-EXPIRING)";

      const expRow = document.createElement("div");
      expRow.className = "cert-exp-modal-row";

      const expInput = document.createElement("input");
      expInput.id = "inp-cert-card-exp";
      expInput.autocomplete = "off";
      if (editing?.expDate) {
        expInput.type = "date";
        expInput.value = editing.expDate;
      } else {
        expInput.type = "text";
        expInput.placeholder = "OPTIONAL — LEAVE BLANK FOR NO EXPIRY";
      }

      const clearExpBtn = document.createElement("button");
      clearExpBtn.type = "button";
      clearExpBtn.id = "btn-cert-clear-exp";
      clearExpBtn.className = editing?.expDate
        ? "btn-secondary btn-xs cert-clear-exp-btn"
        : "btn-secondary btn-xs cert-clear-exp-btn hidden";
      clearExpBtn.textContent = "CLEAR";

      const syncClearExpBtn = (): void => {
        clearExpBtn.classList.toggle("hidden", !expInput.value.trim());
      };

      expInput.addEventListener("pointerdown", () => {
        if (expInput.type !== "date") {
          expInput.type = "date";
        }
      });
      expInput.addEventListener("focus", () => {
        if (expInput.type !== "date") {
          expInput.type = "date";
        }
      });
      expInput.addEventListener("input", syncClearExpBtn);
      expInput.addEventListener("change", syncClearExpBtn);
      expInput.addEventListener("blur", () => {
        if (!expInput.value.trim()) {
          expInput.type = "text";
          expInput.placeholder = "OPTIONAL — LEAVE BLANK FOR NO EXPIRY";
        }
        syncClearExpBtn();
      });

      clearExpBtn.addEventListener("click", () => {
        expInput.value = "";
        expInput.type = "text";
        expInput.placeholder = "OPTIONAL — LEAVE BLANK FOR NO EXPIRY";
        syncClearExpBtn();
      });

      expRow.append(expInput, clearExpBtn);
      expGroup.append(expLbl, expRow);

      const localNote = document.createElement("div");
      localNote.className = "muted";
      localNote.style.fontSize = "0.72rem";
      localNote.style.fontWeight = "800";
      localNote.textContent =
        "STORED ON THIS DEVICE — CARD LABELS & DATES SYNC IN WORKSPACE .JSON; BADGE PHOTOS STAY STRICTLY IN LOCAL OPFS.";

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const baselineLabel = (editing?.label ?? "").trim();
      const baselineExp = (editing?.expDate ?? "").trim();
      const guard = attachClass2BDirtyGuard(
        handle,
        () =>
          labelInput.value.trim() !== baselineLabel ||
          expInput.value.trim() !== baselineExp
      );

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "btn-cert-modal-save";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = editing ? "SAVE CHANGES" : "ADD CARD";

      const submitForm = (): void => {
        const cleanLabel = labelInput.value.trim();
        if (!cleanLabel) {
          showToast("ENTER A CERTIFICATION CARD LABEL", "error");
          labelInput.focus();
          return;
        }
        const expVal = expInput.type === "date" ? expInput.value.trim() : expInput.value.trim();

        void (async () => {
          if (editing) {
            const res = await updateCertificationCardMeta(editing.id, {
              label: cleanLabel,
              expDate: expVal
            });
            if (!res.ok) {
              showToast(res.error ?? "COULD NOT UPDATE CARD", "error");
              return;
            }
            guard.closeCleanly();
            options.onSaved?.();
            showToast("CERTIFICATION CARD UPDATED", "success");
          } else {
            const res = await addCustomCertificationCard({
              label: cleanLabel,
              expDate: expVal
            });
            if (!res.ok) {
              showToast(res.error ?? "COULD NOT ADD CARD", "error");
              return;
            }
            guard.closeCleanly();
            options.onSaved?.();
            showToast(`ADDED ${res.card?.label ?? "CARD"}`, "success");
          }
        })();
      };

      saveBtn.addEventListener("click", submitForm);
      labelInput.addEventListener("keydown", (ev: KeyboardEvent) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          submitForm();
        }
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(labelGroup, presetsGroup, expGroup, localNote, actions);
      syncActivePreset();
    }
  });
}
