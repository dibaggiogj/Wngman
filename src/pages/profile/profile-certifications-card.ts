import {
  BUILT_IN_RUN_TAXI_CARD_ID,
  computeCertificationStatus,
  deleteCertificationWalletImage,
  getCertificationCards,
  getProfile,
  MAX_CERTIFICATION_CARDS,
  readCertificationWalletImage,
  updateCertificationCardMeta,
  type CertificationCardRecord,
  type WalletCardSide
} from "@entities/profile/store";
import { openPhotoViewerModal } from "@features/camera-media/photo-viewer";
import { createCollapsibleProfileCard } from "@pages/profile/profile-card-lock";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import {
  createStatusSilhouette,
  setButtonIcon,
  setDisclosureChevron
} from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";

export function createCertificationsCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
  readonly syncLockState: () => void;
} {
  let activeThumbUrls: string[] = [];
  let additionalExpanded = false;
  let renderSeq = 0;

  const shell = createCollapsibleProfileCard({
    cardId: "certifications",
    title: "CERTIFICATIONS"
  });

  const topBar = createDomEl("div", "cert-wallet-top-bar");
  topBar.dataset.singleRow = "true";

  const countLabel = createDomEl("span", "cert-wallet-count slashed-nums");
  const addCardBtn = createDomBtn(
    "btn-secondary cert-add-card-btn",
    "+ ADD CARD"
  );
  addCardBtn.id = "btn-cert-add-card";
  topBar.append(countLabel, addCardBtn);

  const runTaxiBox = createDomEl("div", "cert-wallet-subcard is-built-in");
  runTaxiBox.dataset.certId = BUILT_IN_RUN_TAXI_CARD_ID;

  const rtLbl = createDomEl("div", "cert-subcard-label", "RUN / TAXI");
  const rtExpSubLbl = createDomEl(
    "label",
    "cert-exp-sublabel",
    "EXPIRATION DATE (OPTIONAL)"
  );
  rtExpSubLbl.htmlFor = "inp-run-taxi-exp";

  const inputRow = createDomEl("div", "run-taxi-input-row");
  const dateInput = createDomEl("input");
  dateInput.id = "inp-run-taxi-exp";
  dateInput.type = "text";
  dateInput.placeholder = "TAP TO SET EXPIRATION DATE";
  setNonLoginAutofillOff(dateInput);

  const inlineStatusEl = createDomEl("span", "run-taxi-inline-status hidden");
  inlineStatusEl.id = "run-taxi-inline-status";
  inlineStatusEl.setAttribute("role", "status");
  const flagIconHost = createDomEl("span", "cert-status-silhouette");
  const statusTextSpan = createDomEl("span", "run-taxi-status-text");
  inlineStatusEl.append(flagIconHost, statusTextSpan);

  const rtCamBtn = createDomBtn("btn-notepad-cam");
  setButtonIcon(rtCamBtn, "camera", "SCAN RUN / TAXI CARD", {
    title: "SCAN RUN / TAXI WALLET CARD"
  });

  inputRow.append(dateInput, inlineStatusEl, rtCamBtn);

  const rtThumbsRow = createDomEl("div", "wallet-thumbs-row");
  rtThumbsRow.dataset.singleRow = "true";
  runTaxiBox.append(rtLbl, rtExpSubLbl, inputRow, rtThumbsRow);

  const additionalToggleBtn = createDomBtn(
    "oem-acc-head cert-additional-toggle-btn hidden"
  );
  additionalToggleBtn.id = "btn-cert-additional-toggle";
  const additionalToggleLeft = createDomEl("span");
  const additionalToggleChev = createDomEl("span");
  additionalToggleBtn.append(additionalToggleLeft, additionalToggleChev);

  const additionalListEl = createDomEl("div", "cert-additional-list hidden");
  additionalListEl.id = "cert-additional-list";

  shell.bodyEl.append(
    topBar,
    runTaxiBox,
    additionalToggleBtn,
    additionalListEl
  );

  const loadCertModalModule = () =>
    loadLazyChunk("CERT_MODAL_CHUNK_ERR", () =>
      import("@pages/profile/certifications-modal")
    );

  const launchLazyCertModal = (existingCard?: CertificationCardRecord): void => {
    void loadCertModalModule()
      .then(({ openCertificationCardModal }) => {
        openCertificationCardModal({ existingCard });
      })
      .catch(() => {
        showToast("CERTIFICATION EDITOR UNAVAILABLE", "error");
      });
  };

  addCardBtn.addEventListener("click", () => {
    const cards = getCertificationCards();
    if (cards.length >= MAX_CERTIFICATION_CARDS) {
      showToast(
        `MAXIMUM ${MAX_CERTIFICATION_CARDS} CERTIFICATION CARDS REACHED`,
        "info"
      );
      return;
    }
    launchLazyCertModal();
  });

  additionalToggleBtn.addEventListener("click", () => {
    additionalExpanded = !additionalExpanded;
    refresh();
  });

  const switchToDatePickerMode = (): void => {
    if (dateInput.type !== "date") {
      dateInput.type = "date";
      const cur = getProfile().runTaxiExp;
      if (cur) dateInput.value = cur;
    }
    const withPicker = dateInput as HTMLInputElement & {
      showPicker?: () => void;
    };
    if (typeof withPicker.showPicker === "function") {
      try {
        withPicker.showPicker();
      } catch {
        // Ignore if browser requires focus-only picker trigger
      }
    }
  };

  dateInput.addEventListener("pointerdown", () => {
    if (dateInput.type !== "date") {
      dateInput.type = "date";
      const cur = getProfile().runTaxiExp;
      if (cur) dateInput.value = cur;
    }
  });
  dateInput.addEventListener("focus", switchToDatePickerMode);
  dateInput.addEventListener("blur", () => {
    if (!dateInput.value.trim()) {
      dateInput.type = "text";
      dateInput.placeholder = "TAP TO SET EXPIRATION DATE";
    }
  });
  dateInput.addEventListener("change", () => {
    void updateCertificationCardMeta(BUILT_IN_RUN_TAXI_CARD_ID, {
      expDate: dateInput.value
    });
  });

  rtCamBtn.addEventListener("click", () => {
    const rtCard = getCertificationCards()[0];
    if (!rtCard) return;
    void loadCertModalModule()
      .then(({ openWalletScannerForCertificationCard }) => {
        openWalletScannerForCertificationCard(rtCard);
      })
      .catch(() => {
        showToast("CAMERA MODULE UNAVAILABLE", "error");
      });
  });

  const revokeThumbUrls = (): void => {
    for (const u of activeThumbUrls) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // Ignore already-revoked URL
      }
    }
    activeThumbUrls = [];
  };

  const appendSideThumb = (
    hostRow: HTMLElement,
    card: CertificationCardRecord,
    side: WalletCardSide,
    labelText: string,
    seq: number
  ): void => {
    const thumbCard = createDomEl("div", "wallet-thumb-card");
    const btn = createDomBtn("wallet-thumb-btn");
    btn.setAttribute("aria-label", `VIEW ${card.label} ${labelText}`);

    const img = createDomEl("img");
    img.alt = `${card.label} ${labelText}`;
    img.draggable = false;
    btn.appendChild(img);

    const sideLbl = createDomEl("div", "wallet-thumb-label", labelText);
    const slug = card.label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    btn.addEventListener("click", () => {
      openPhotoViewerModal({
        title: `${card.label} CARD — ${labelText}`,
        fileBaseName: `${slug || "cert"}-${side}`,
        requireConfirmDelete: true,
        confirmDeleteMessage: `DELETE ${card.label} ${labelText} CARD IMAGE?`,
        loadBlob: () => readCertificationWalletImage(card.id, side),
        onDelete: async () => {
          await deleteCertificationWalletImage(card.id, side);
        }
      });
    });

    thumbCard.append(btn, sideLbl);
    hostRow.appendChild(thumbCard);

    void readCertificationWalletImage(card.id, side).then((blob) => {
      if (seq !== renderSeq || !blob || !img.isConnected) return;
      const objUrl = URL.createObjectURL(blob);
      activeThumbUrls.push(objUrl);
      img.src = objUrl;
    });
  };

  const applyExpiryStatusBadge = (
    badgeEl: HTMLElement,
    iconHost: HTMLElement,
    textSpan: HTMLElement,
    cardLabel: string,
    expDate: string
  ): void => {
    const st = computeCertificationStatus(expDate);
    iconHost.innerHTML = "";
    if (st.state === "none") {
      badgeEl.className = "run-taxi-inline-status hidden";
      textSpan.textContent = "";
      badgeEl.removeAttribute("aria-label");
      badgeEl.removeAttribute("title");
      return;
    }
    iconHost.appendChild(
      st.state === "expired"
        ? createStatusSilhouette("warning", { cutoutBang: true })
        : st.state === "expiring"
          ? createStatusSilhouette("caution")
          : createStatusSilhouette("verified")
    );
    const statusWord =
      st.state === "valid"
        ? "CURRENT"
        : st.state === "expiring"
          ? "EXPIRING"
          : "EXPIRED";
    const accessibleLabel = `${cardLabel} STATUS: ${statusWord}`;
    badgeEl.className = `run-taxi-inline-status ${st.state}`;
    textSpan.textContent = statusWord;
    badgeEl.setAttribute("aria-label", accessibleLabel);
    badgeEl.title = `${accessibleLabel} (${expDate})`;
  };

  const refresh = (): void => {
    renderSeq += 1;
    const seq = renderSeq;
    shell.syncState(false);

    const cards = getCertificationCards();
    const rtCard = cards[0]!;
    const extraCards = cards.slice(1);
    const atCap = cards.length >= MAX_CERTIFICATION_CARDS;

    countLabel.textContent = `${cards.length} / ${MAX_CERTIFICATION_CARDS} CARDS`;
    addCardBtn.disabled = atCap;
    addCardBtn.textContent = atCap ? "MAX 8 CARDS" : "+ ADD CARD";

    if (document.activeElement !== dateInput) {
      if (rtCard.expDate) {
        dateInput.type = "date";
        dateInput.value = rtCard.expDate;
      } else {
        dateInput.type = "text";
        dateInput.value = "";
        dateInput.placeholder = "TAP TO SET EXPIRATION DATE";
      }
    }

    rtCamBtn.classList.toggle("hidden", rtCard.hasFront && rtCard.hasBack);
    applyExpiryStatusBadge(
      inlineStatusEl,
      flagIconHost,
      statusTextSpan,
      "RUN / TAXI",
      rtCard.expDate
    );

    revokeThumbUrls();
    rtThumbsRow.innerHTML = "";
    if (rtCard.hasFront) appendSideThumb(rtThumbsRow, rtCard, "front", "FRONT", seq);
    if (rtCard.hasBack) appendSideThumb(rtThumbsRow, rtCard, "back", "BACK", seq);

    if (extraCards.length === 0) {
      additionalExpanded = false;
      additionalToggleBtn.classList.add("hidden");
      additionalListEl.classList.add("hidden");
      additionalListEl.innerHTML = "";
      return;
    }

    additionalToggleBtn.classList.remove("hidden");
    additionalToggleBtn.setAttribute("aria-expanded", String(additionalExpanded));
    additionalToggleLeft.textContent = `ADDITIONAL CARDS (${extraCards.length})`;
    setDisclosureChevron(additionalToggleChev, additionalExpanded);

    if (!additionalExpanded) {
      additionalListEl.classList.add("hidden");
      additionalListEl.innerHTML = "";
      return;
    }

    void loadCertModalModule()
      .then(({ renderAdditionalCertificationCards }) => {
        if (seq !== renderSeq || !additionalExpanded) return;
        additionalListEl.innerHTML = "";
        renderAdditionalCertificationCards(additionalListEl, {
          cards: extraCards,
          seq,
          appendSideThumb,
          applyExpiryStatusBadge,
          onOpenEditModal: launchLazyCertModal
        });
        additionalListEl.classList.remove("hidden");
      })
      .catch(() => {
        showToast("CERTIFICATION EDITOR UNAVAILABLE", "error");
      });
  };

  return {
    cardEl: shell.cardEl,
    refresh,
    syncLockState: () => shell.syncState(false)
  };
}
