import {
  BUILT_IN_RUN_TAXI_CARD_ID,
  computeCertificationStatus,
  deleteCertificationWalletImage,
  deleteCustomCertificationCard,
  getCertificationCards,
  getProfile,
  MAX_CERTIFICATION_CARDS,
  readCertificationWalletImage,
  saveCertificationWalletImage,
  updateCertificationCardMeta,
  type CertificationCardRecord,
  type WalletCardSide
} from "@entities/profile/store";
import { openPhotoViewerModal } from "@features/camera-media/photo-viewer";
import { createCollapsibleProfileCard } from "@pages/profile/profile-card-lock";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import {
  createStatusSilhouette,
  setButtonIcon,
  setDisclosureChevron
} from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

function createCameraSvgIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"
  );
  const circle = document.createElementNS(ns, "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "13");
  circle.setAttribute("r", "3.5");
  svg.append(path, circle);
  return svg;
}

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

  const topBar = document.createElement("div");
  topBar.className = "cert-wallet-top-bar";
  topBar.dataset.singleRow = "true";

  const countLabel = document.createElement("span");
  countLabel.className = "cert-wallet-count slashed-nums";

  const addCardBtn = document.createElement("button");
  addCardBtn.type = "button";
  addCardBtn.id = "btn-cert-add-card";
  addCardBtn.className = "btn-secondary cert-add-card-btn";
  addCardBtn.textContent = "+ ADD CARD";

  topBar.append(countLabel, addCardBtn);

  const runTaxiBox = document.createElement("div");
  runTaxiBox.className = "cert-wallet-subcard is-built-in";
  runTaxiBox.dataset.certId = BUILT_IN_RUN_TAXI_CARD_ID;

  const rtLbl = document.createElement("div");
  rtLbl.className = "cert-subcard-label";
  rtLbl.textContent = "RUN / TAXI";

  const rtExpSubLbl = document.createElement("label");
  rtExpSubLbl.htmlFor = "inp-run-taxi-exp";
  rtExpSubLbl.className = "cert-exp-sublabel";
  rtExpSubLbl.textContent = "EXPIRATION DATE (OPTIONAL)";

  const inputRow = document.createElement("div");
  inputRow.className = "run-taxi-input-row";

  const dateInput = document.createElement("input");
  dateInput.id = "inp-run-taxi-exp";
  dateInput.type = "text";
  dateInput.placeholder = "TAP TO SET EXPIRATION DATE";
  dateInput.autocomplete = "off";

  const inlineStatusEl = document.createElement("span");
  inlineStatusEl.className = "run-taxi-inline-status hidden";
  inlineStatusEl.id = "run-taxi-inline-status";
  inlineStatusEl.setAttribute("role", "status");
  const flagIconHost = document.createElement("span");
  flagIconHost.className = "cert-status-silhouette";
  const statusTextSpan = document.createElement("span");
  statusTextSpan.className = "run-taxi-status-text";
  inlineStatusEl.append(flagIconHost, statusTextSpan);

  const rtCamBtn = document.createElement("button");
  rtCamBtn.type = "button";
  rtCamBtn.className = "btn-notepad-cam";
  rtCamBtn.title = "SCAN RUN / TAXI WALLET CARD";
  rtCamBtn.setAttribute("aria-label", "SCAN RUN / TAXI CARD");
  rtCamBtn.appendChild(createCameraSvgIcon());

  inputRow.append(dateInput, inlineStatusEl, rtCamBtn);

  const rtThumbsRow = document.createElement("div");
  rtThumbsRow.className = "wallet-thumbs-row";
  rtThumbsRow.dataset.singleRow = "true";

  runTaxiBox.append(rtLbl, rtExpSubLbl, inputRow, rtThumbsRow);

  const additionalToggleBtn = document.createElement("button");
  additionalToggleBtn.type = "button";
  additionalToggleBtn.id = "btn-cert-additional-toggle";
  additionalToggleBtn.className = "oem-acc-head cert-additional-toggle-btn hidden";
  const additionalToggleLeft = document.createElement("span");
  const additionalToggleChev = document.createElement("span");
  additionalToggleBtn.append(additionalToggleLeft, additionalToggleChev);

  const additionalListEl = document.createElement("div");
  additionalListEl.className = "cert-additional-list hidden";
  additionalListEl.id = "cert-additional-list";

  shell.bodyEl.append(topBar, runTaxiBox, additionalToggleBtn, additionalListEl);

  const launchLazyCertModal = (existingCard?: CertificationCardRecord): void => {
    void loadLazyChunk("CERT_MODAL_CHUNK_ERR", () =>
      import("@pages/profile/certifications-modal")
    )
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
    const withPicker = dateInput as HTMLInputElement & { showPicker?: () => void };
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

  const openScannerForCard = (card: CertificationCardRecord): void => {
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
            await saveCertificationWalletImage(card.id, targetSide, captured.blob);
            showToast(`SAVED ${card.label} ${sideLabel} ON THIS DEVICE`, "success");
          }
        });
      })
      .catch(() => {
        showToast("CAMERA MODULE UNAVAILABLE", "error");
      });
  };

  rtCamBtn.addEventListener("click", () => {
    const rtCard = getCertificationCards()[0];
    if (rtCard) openScannerForCard(rtCard);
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
    const thumbCard = document.createElement("div");
    thumbCard.className = "wallet-thumb-card";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wallet-thumb-btn";
    btn.setAttribute("aria-label", `VIEW ${card.label} ${labelText}`);

    const img = document.createElement("img");
    img.alt = `${card.label} ${labelText}`;
    btn.appendChild(img);

    const sideLbl = document.createElement("div");
    sideLbl.className = "wallet-thumb-label";
    sideLbl.textContent = labelText;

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
    if (st.state === "expired") {
      iconHost.appendChild(
        createStatusSilhouette("warning", { cutoutBang: true })
      );
    } else if (st.state === "expiring") {
      iconHost.appendChild(createStatusSilhouette("caution"));
    } else {
      iconHost.appendChild(createStatusSilhouette("verified"));
    }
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

  const renderCustomCard = (
    card: CertificationCardRecord,
    seq: number
  ): HTMLElement => {
    const sub = document.createElement("div");
    sub.className = "cert-wallet-subcard";
    sub.dataset.certId = card.id;

    const head = document.createElement("div");
    head.className = "cert-subcard-head";
    head.dataset.singleRow = "true";

    const titleWrap = document.createElement("div");
    titleWrap.className = "cert-subcard-title-wrap";

    const titleSpan = document.createElement("span");
    titleSpan.className = "cert-subcard-title";
    titleSpan.textContent = card.label;

    const statusBadge = document.createElement("span");
    statusBadge.className = "run-taxi-inline-status hidden";
    statusBadge.setAttribute("role", "status");
    const statusIconHost = document.createElement("span");
    statusIconHost.className = "cert-status-silhouette";
    const statusWord = document.createElement("span");
    statusWord.className = "run-taxi-status-text";
    statusBadge.append(statusIconHost, statusWord);
    applyExpiryStatusBadge(
      statusBadge,
      statusIconHost,
      statusWord,
      card.label,
      card.expDate
    );

    titleWrap.append(titleSpan, statusBadge);

    const actions = document.createElement("div");
    actions.className = "cert-subcard-actions";

    if (!(card.hasFront && card.hasBack)) {
      const camBtn = document.createElement("button");
      camBtn.type = "button";
      camBtn.className = "btn-notepad-cam";
      camBtn.title = `SCAN ${card.label} CARD`;
      camBtn.setAttribute("aria-label", `SCAN ${card.label} CARD`);
      camBtn.appendChild(createCameraSvgIcon());
      camBtn.addEventListener("click", () => openScannerForCard(card));
      actions.appendChild(camBtn);
    }

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn-secondary btn-icon-sq cert-edit-btn";
    setButtonIcon(editBtn, "pen", `EDIT ${card.label} CARD`);
    editBtn.addEventListener("click", () => launchLazyCertModal(card));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "loto-del-x cert-del-btn";
    delBtn.textContent = "✕";
    delBtn.title = `DELETE ${card.label} CARD`;
    delBtn.setAttribute("aria-label", `DELETE ${card.label} CARD`);
    delBtn.addEventListener("click", () => {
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

    actions.append(editBtn, delBtn);
    head.append(titleWrap, actions);
    sub.appendChild(head);

    if (card.expDate) {
      const expMeta = document.createElement("div");
      expMeta.className = "cert-subcard-exp slashed-nums";
      expMeta.textContent = `EXP ${card.expDate}`;
      sub.appendChild(expMeta);
    }

    const thumbs = document.createElement("div");
    thumbs.className = "wallet-thumbs-row";
    thumbs.dataset.singleRow = "true";
    if (card.hasFront) appendSideThumb(thumbs, card, "front", "FRONT", seq);
    if (card.hasBack) appendSideThumb(thumbs, card, "back", "BACK", seq);
    sub.appendChild(thumbs);

    return sub;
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

    additionalListEl.classList.toggle("hidden", !additionalExpanded);
    additionalListEl.innerHTML = "";
    if (additionalExpanded) {
      for (const extra of extraCards) {
        additionalListEl.appendChild(renderCustomCard(extra, seq));
      }
    }
  };

  return {
    cardEl: shell.cardEl,
    refresh,
    syncLockState: () => shell.syncState(false)
  };
}
