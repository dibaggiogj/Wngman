import {
  addCustomCertificationCard,
  deleteCustomCertificationCard,
  saveCertificationWalletImage,
  updateCertificationCardMeta,
  type CertificationCardRecord,
  type WalletCardSide
} from "@entities/profile/store";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import { setButtonIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";

export interface OpenCertificationModalOptions {
  readonly existingCard?: CertificationCardRecord;
  readonly onSaved?: () => void;
}

export function openWalletScannerForCertificationCard(
  card: CertificationCardRecord
): void {
  const targetSide: WalletCardSide = !card.hasFront ? "front" : "back";
  const sideLabel = targetSide === "front" ? "FRONT" : "BACK";
  void loadLazyChunk("CAMERA_MODAL_CERT", () =>
    import("@features/camera-media/camera-modal")
  )
    .then(({ openWalletCardScannerModal }) => {
      openWalletCardScannerModal({
        sideLabel,
        cardLabel: card.label,
        onCapture: async (captured) => {
          await saveCertificationWalletImage(
            card.id,
            targetSide,
            captured.blob
          );
          showToast(
            `SAVED ${card.label} ${sideLabel} ON THIS DEVICE`,
            "success"
          );
        }
      });
    })
    .catch(() => {
      showToast("CAMERA MODULE UNAVAILABLE", "error");
    });
}

export function renderAdditionalCertificationCards(
  hostEl: HTMLElement,
  params: {
    readonly cards: readonly CertificationCardRecord[];
    readonly seq: number;
    readonly appendSideThumb: (
      hostRow: HTMLElement,
      card: CertificationCardRecord,
      side: WalletCardSide,
      labelText: string,
      seq: number
    ) => void;
    readonly applyExpiryStatusBadge: (
      badgeEl: HTMLElement,
      iconHost: HTMLElement,
      textSpan: HTMLElement,
      cardLabel: string,
      expDate: string
    ) => void;
    readonly onOpenEditModal: (card: CertificationCardRecord) => void;
  }
): void {
  for (const card of params.cards) {
    const sub = createDomEl("div", "cert-wallet-subcard");
    sub.dataset.certId = card.id;

    const head = createDomEl("div", "cert-subcard-head");
    head.dataset.singleRow = "true";

    const titleWrap = createDomEl("div", "cert-subcard-title-wrap");
    const titleSpan = createDomEl("span", "cert-subcard-title", card.label);

    const statusBadge = createDomEl("span", "run-taxi-inline-status hidden");
    statusBadge.setAttribute("role", "status");
    const statusIconHost = createDomEl("span", "cert-status-silhouette");
    const statusWord = createDomEl("span", "run-taxi-status-text");
    statusBadge.append(statusIconHost, statusWord);
    params.applyExpiryStatusBadge(
      statusBadge,
      statusIconHost,
      statusWord,
      card.label,
      card.expDate
    );

    titleWrap.append(titleSpan, statusBadge);

    const actions = createDomEl("div", "cert-subcard-actions");
    if (!(card.hasFront && card.hasBack)) {
      const camBtn = createDomBtn("btn-notepad-cam", undefined, () =>
        openWalletScannerForCertificationCard(card)
      );
      setButtonIcon(camBtn, "camera", `SCAN ${card.label} CARD`);
      actions.appendChild(camBtn);
    }

    const editBtn = createDomBtn(
      "btn-secondary btn-icon-sq cert-edit-btn",
      undefined,
      () => params.onOpenEditModal(card)
    );
    setButtonIcon(editBtn, "pen", `EDIT ${card.label} CARD`);

    const delBtn = createDomBtn("loto-del-x cert-del-btn", "✕", () => {
      void (async () => {
        const ok = await openConfirmModal({
          message: `DELETE ${card.label} CARD AND ANY SAVED BADGE PHOTOS ON THIS DEVICE?`,
          confirmLabel: "DELETE CARD",
          cancelLabel: "CANCEL",
          tone: "danger",
          closeOnBackdrop: false
        });
        if (!ok) return;
        const res = await deleteCustomCertificationCard(card.id);
        if (res.ok) {
          showToast(`${card.label} CARD DELETED`, "info");
        }
      })();
    });
    delBtn.title = `DELETE ${card.label} CARD`;
    delBtn.setAttribute("aria-label", `DELETE ${card.label} CARD`);

    actions.append(editBtn, delBtn);
    head.append(titleWrap, actions);
    sub.appendChild(head);

    if (card.expDate) {
      sub.appendChild(
        createDomEl(
          "div",
          "cert-subcard-exp slashed-nums",
          `EXP ${card.expDate}`
        )
      );
    }

    const thumbs = createDomEl("div", "wallet-thumbs-row");
    thumbs.dataset.singleRow = "true";
    if (card.hasFront) {
      params.appendSideThumb(thumbs, card, "front", "FRONT", params.seq);
    }
    if (card.hasBack) {
      params.appendSideThumb(thumbs, card, "back", "BACK", params.seq);
    }
    sub.appendChild(thumbs);

    hostEl.appendChild(sub);
  }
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
      const labelGroup = createDomEl("div", "field-group");
      const labelLbl = createDomEl("label", undefined, "CARD LABEL");
      labelLbl.htmlFor = "inp-cert-card-label";

      const labelInput = createDomEl("input", "cert-label-input");
      labelInput.type = "text";
      labelInput.id = "inp-cert-card-label";
      labelInput.placeholder = "E.G., B737 RUN / TAXI";
      labelInput.maxLength = 32;
      setNonLoginAutofillOff(labelInput);
      labelInput.value = editing?.label ?? "";
      labelGroup.append(labelLbl, labelInput);

      const expGroup = createDomEl("div", "field-group");
      const expLbl = createDomEl("label", undefined, "EXPIRATION DATE");
      expLbl.htmlFor = "inp-cert-card-exp";

      const expRow = createDomEl("div", "cert-exp-modal-row");
      const expInput = createDomEl("input", "cert-label-input");
      expInput.id = "inp-cert-card-exp";
      setNonLoginAutofillOff(expInput);
      if (editing?.expDate) {
        expInput.type = "date";
        expInput.value = editing.expDate;
      } else {
        expInput.type = "text";
        expInput.placeholder = "OPTIONAL — BLANK IF NON-EXPIRING";
      }

      const clearExpBtn = createDomBtn(
        editing?.expDate
          ? "btn-secondary btn-xs cert-clear-exp-btn"
          : "btn-secondary btn-xs cert-clear-exp-btn hidden",
        "CLEAR"
      );
      clearExpBtn.id = "btn-cert-clear-exp";

      const syncClearExpBtn = (): void => {
        clearExpBtn.classList.toggle("hidden", !expInput.value.trim());
      };

      const ensureDateMode = (): void => {
        if (expInput.type !== "date") expInput.type = "date";
      };
      expInput.addEventListener("pointerdown", ensureDateMode);
      expInput.addEventListener("focus", ensureDateMode);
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

      const localNote = createDomEl(
        "div",
        "muted sentence-case",
        "Stored on this device. Labels and dates always back up in .zip; card photos back up when Include Cert Wallet Photos is checked."
      );
      localNote.style.fontSize = "0.74rem";
      localNote.style.fontWeight = "700";

      const actions = createDomEl("div", "modal-actions");
      const baselineLabel = (editing?.label ?? "").trim();
      const baselineExp = (editing?.expDate ?? "").trim();
      const guard = attachClass2BDirtyGuard(
        handle,
        () =>
          labelInput.value.trim() !== baselineLabel ||
          expInput.value.trim() !== baselineExp
      );

      const cancelBtn = createDomBtn(
        "btn-secondary",
        "CANCEL",
        guard.requestClose
      );
      const saveBtn = createDomBtn(
        "btn-primary",
        editing ? "SAVE CHANGES" : "ADD CARD"
      );
      saveBtn.id = "btn-cert-modal-save";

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
