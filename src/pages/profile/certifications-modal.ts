import {
  addCustomCertificationCard,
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
      labelInput.className = "cert-label-input";
      labelInput.placeholder = "E.G., B737 RUN / TAXI";
      labelInput.maxLength = 32;
      labelInput.autocomplete = "off";
      labelInput.value = editing?.label ?? "";

      labelGroup.append(labelLbl, labelInput);

      const expGroup = document.createElement("div");
      expGroup.className = "field-group";

      const expLbl = document.createElement("label");
      expLbl.htmlFor = "inp-cert-card-exp";
      expLbl.textContent = "EXPIRATION DATE";

      const expRow = document.createElement("div");
      expRow.className = "cert-exp-modal-row";

      const expInput = document.createElement("input");
      expInput.id = "inp-cert-card-exp";
      expInput.className = "cert-label-input";
      expInput.autocomplete = "off";
      if (editing?.expDate) {
        expInput.type = "date";
        expInput.value = editing.expDate;
      } else {
        expInput.type = "text";
        expInput.placeholder = "OPTIONAL — BLANK IF NON-EXPIRING";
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
          expInput.placeholder = "OPTIONAL — BLANK IF NON-EXPIRING";
        }
        syncClearExpBtn();
      });

      clearExpBtn.addEventListener("click", () => {
        expInput.value = "";
        expInput.type = "text";
        expInput.placeholder = "OPTIONAL — BLANK IF NON-EXPIRING";
        syncClearExpBtn();
      });

      expRow.append(expInput, clearExpBtn);
      expGroup.append(expLbl, expRow);

      const localNote = document.createElement("div");
      localNote.className = "muted";
      localNote.style.fontSize = "0.72rem";
      localNote.style.fontWeight = "800";
      localNote.textContent =
        "STORED ON THIS DEVICE • LABELS & DATES ALWAYS BACK UP IN .ZIP; CARD PHOTOS BACK UP WHEN INCLUDE CERT WALLET PHOTOS IS CHECKED.";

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
        const expVal = expInput.value.trim();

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
      bodyEl.append(labelGroup, expGroup, localNote, actions);
    }
  });
}
