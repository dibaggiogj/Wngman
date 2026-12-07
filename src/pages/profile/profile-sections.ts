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
  updateProfile,
  type CertificationCardRecord,
  type WalletCardSide
} from "@entities/profile/store";
import { openWalletCardScannerModal } from "@features/camera-media/camera-modal";
import { openPhotoViewerModal } from "@features/camera-media/photo-viewer";
import { createCollapsibleProfileCard } from "@pages/profile/profile-card-lock";
import {
  formatCarrierSummaryLabel,
  PUBLIC_US_CARRIERS
} from "@shared/config/carriers";
import {
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  type OemFleetGroup
} from "@shared/config/fleets";
import { recordDiagnosticError } from "@shared/lib/diagnostics";
import { createUiIcon, setButtonIcon } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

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

export function createMyFleetsCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
} {
  const expandedOems = new Set<string>(["BOEING"]);
  let carrierDropdownOpen = false;
  const shell = createCollapsibleProfileCard({
    cardId: "fleets",
    title: "MY FLEETS",
    canLock: () =>
      getProfile().myFleets.fleets.length > 0
        ? { ok: true }
        : { ok: false, error: "SELECT AT LEAST ONE FLEET BEFORE LOCKING" }
  });

  const catGrid = document.createElement("div");
  catGrid.className = "fleet-cat-grid";

  const commBtn = document.createElement("button");
  commBtn.type = "button";
  commBtn.className = "fleet-cat-btn";
  commBtn.textContent = "COMMERCIAL";

  const gaBtn = document.createElement("button");
  gaBtn.type = "button";
  gaBtn.className = "fleet-cat-btn";
  gaBtn.textContent = "GENERAL AVIATION";

  catGrid.append(commBtn, gaBtn);

  const accHost = document.createElement("div");
  accHost.className = "oem-accordion-list";

  const carrierWrap = document.createElement("div");
  carrierWrap.className = "field-group";
  const carrierLbl = document.createElement("label");
  carrierLbl.textContent = "CARRIER FILTER (OPTIONAL)";

  const carrierAcc = document.createElement("div");
  carrierAcc.className = "oem-accordion";
  const carrierHeadBtn = document.createElement("button");
  carrierHeadBtn.type = "button";
  carrierHeadBtn.className = "oem-acc-head";
  carrierHeadBtn.id = "btn-carrier-filter-dropdown";
  const carrierHeadLeft = document.createElement("span");
  const carrierHeadRight = document.createElement("span");
  carrierHeadBtn.append(carrierHeadLeft, carrierHeadRight);

  const carrierBody = document.createElement("div");
  carrierBody.className = "oem-acc-body hidden";

  carrierHeadBtn.addEventListener("click", () => {
    carrierDropdownOpen = !carrierDropdownOpen;
    refresh();
  });

  carrierAcc.append(carrierHeadBtn, carrierBody);
  carrierWrap.append(carrierLbl, carrierAcc);

  shell.bodyEl.append(catGrid, accHost, carrierWrap);

  const toggleFleetCode = (fleet: string): void => {
    const prof = getProfile();
    const set = new Set(prof.myFleets.fleets);
    if (set.has(fleet)) set.delete(fleet);
    else set.add(fleet);
    void updateProfile({
      myFleets: {
        ...prof.myFleets,
        fleets: Array.from(set)
      }
    });
  };

  commBtn.addEventListener("click", () => {
    const cur = getProfile().myFleets;
    const nextComm = !cur.commercialEnabled;
    void updateProfile({
      myFleets: {
        ...cur,
        commercialEnabled: nextComm,
        gaEnabled: !nextComm && !cur.gaEnabled ? true : cur.gaEnabled
      }
    });
  });

  gaBtn.addEventListener("click", () => {
    const cur = getProfile().myFleets;
    const nextGa = !cur.gaEnabled;
    void updateProfile({
      myFleets: {
        ...cur,
        gaEnabled: nextGa,
        commercialEnabled:
          !nextGa && !cur.commercialEnabled ? true : cur.commercialEnabled
      }
    });
  });

  const renderGroupAccordion = (
    group: OemFleetGroup,
    selectedSet: ReadonlySet<string>
  ): HTMLElement => {
    const acc = document.createElement("div");
    acc.className = "oem-accordion";
    const isOpen = expandedOems.has(group.id);
    const activeCount = group.fleets.filter((f) => selectedSet.has(f)).length;

    const headBtn = document.createElement("button");
    headBtn.type = "button";
    headBtn.className = "oem-acc-head";
    const leftSpan = document.createElement("span");
    setNonDanglingText(
      leftSpan,
      activeCount > 0 ? `${group.label} (${activeCount})` : group.label
    );
    if (activeCount > 0) leftSpan.style.color = "var(--accent)";
    const rightSpan = document.createElement("span");
    rightSpan.textContent = isOpen ? "▴" : "▾";
    headBtn.append(leftSpan, rightSpan);

    const body = document.createElement("div");
    body.className = isOpen ? "oem-acc-body" : "oem-acc-body hidden";

    for (const fl of group.fleets) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = selectedSet.has(fl)
        ? "fleet-toggle-chip active"
        : "fleet-toggle-chip";
      chip.textContent = fl;
      chip.addEventListener("click", () => toggleFleetCode(fl));
      body.appendChild(chip);
    }

    headBtn.addEventListener("click", () => {
      if (expandedOems.has(group.id)) expandedOems.delete(group.id);
      else expandedOems.add(group.id);
      refresh();
    });

    acc.append(headBtn, body);
    return acc;
  };

  const refresh = (): void => {
    const mf = getProfile().myFleets;
    shell.syncState(mf.fleets.length === 0);

    commBtn.classList.toggle("active", mf.commercialEnabled);
    gaBtn.classList.toggle("active", mf.gaEnabled);
    const selectedSet = new Set(mf.fleets);

    accHost.innerHTML = "";
    if (mf.commercialEnabled) {
      for (const grp of COMMERCIAL_OEM_GROUPS) {
        if (grp.id === "OTHER_COMMERCIAL") {
          const isOtherActive = selectedSet.has("OTHER COMMERCIAL");
          const otherBtn = document.createElement("button");
          otherBtn.type = "button";
          otherBtn.id = "btn-oem-other-commercial";
          otherBtn.className = isOtherActive
            ? "oem-direct-toggle-btn active"
            : "oem-direct-toggle-btn";
          otherBtn.setAttribute("aria-pressed", isOtherActive ? "true" : "false");
          otherBtn.textContent = "OTHER COMMERCIAL";
          otherBtn.addEventListener("click", () =>
            toggleFleetCode("OTHER COMMERCIAL")
          );
          accHost.appendChild(otherBtn);
        } else {
          accHost.appendChild(renderGroupAccordion(grp, selectedSet));
        }
      }
    }
    if (mf.gaEnabled) {
      for (const grp of GA_OEM_GROUPS) {
        accHost.appendChild(renderGroupAccordion(grp, selectedSet));
      }
    }

    const activeCarriers = getProfile().carrierFilter;
    const activeCarrierSet = new Set(activeCarriers);
    setNonDanglingText(carrierHeadLeft, formatCarrierSummaryLabel(activeCarriers));
    carrierHeadLeft.style.color = activeCarriers.length > 0 ? "var(--accent)" : "";
    carrierHeadRight.textContent = carrierDropdownOpen ? "▴" : "▾";
    carrierBody.className = carrierDropdownOpen
      ? "oem-acc-body carrier-filter-body"
      : "oem-acc-body carrier-filter-body hidden";
    carrierBody.innerHTML = "";

    const allCarriersChip = document.createElement("button");
    allCarriersChip.type = "button";
    allCarriersChip.id = "btn-carrier-all";
    allCarriersChip.className =
      activeCarriers.length === 0
        ? "fleet-toggle-chip carrier-all-row-chip active"
        : "fleet-toggle-chip carrier-all-row-chip";
    allCarriersChip.textContent = "ALL CARRIERS";
    allCarriersChip.addEventListener("click", () => {
      void updateProfile({ carrierFilter: [] });
    });
    carrierBody.appendChild(allCarriersChip);

    for (const c of PUBLIC_US_CARRIERS) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = activeCarrierSet.has(c.code)
        ? "fleet-toggle-chip active"
        : "fleet-toggle-chip";
      chip.textContent = c.label;
      chip.addEventListener("click", () => {
        const next = new Set(getProfile().carrierFilter);
        if (next.has(c.code)) next.delete(c.code);
        else next.add(c.code);
        void updateProfile({ carrierFilter: Array.from(next) });
      });
      carrierBody.appendChild(chip);
    }
  };

  return { cardEl: shell.cardEl, refresh };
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
  countLabel.className = "cert-wallet-count tabular-nums";

  const addCardBtn = document.createElement("button");
  addCardBtn.type = "button";
  addCardBtn.id = "btn-cert-add-card";
  addCardBtn.className = "btn-secondary cert-add-card-btn";
  addCardBtn.textContent = "+ ADD CARD";

  topBar.append(countLabel, addCardBtn);

  // Built-in default RUN / TAXI sub-card (always visible, non-deletable)
  const runTaxiBox = document.createElement("div");
  runTaxiBox.className = "cert-wallet-subcard is-built-in";
  runTaxiBox.dataset.certId = BUILT_IN_RUN_TAXI_CARD_ID;

  const rtLbl = document.createElement("label");
  rtLbl.className = "cert-subcard-label";
  rtLbl.textContent = "RUN / TAXI";

  const inputRow = document.createElement("div");
  inputRow.className = "run-taxi-input-row";

  const dateInput = document.createElement("input");
  dateInput.type = "text";
  dateInput.placeholder = "OPTIONAL — LOCAL ONLY";
  dateInput.autocomplete = "off";

  const inlineStatusEl = document.createElement("span");
  inlineStatusEl.className = "run-taxi-inline-status hidden";
  inlineStatusEl.id = "run-taxi-inline-status";
  inlineStatusEl.setAttribute("role", "status");
  const flagIcon = createUiIcon("flag", { filled: true });
  const statusTextSpan = document.createElement("span");
  statusTextSpan.className = "run-taxi-status-text";
  inlineStatusEl.append(flagIcon, statusTextSpan);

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

  runTaxiBox.append(rtLbl, inputRow, rtThumbsRow);

  // Collapsible ADDITIONAL CARDS (N) ▾ toggle + list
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
    void import("@pages/profile/certifications-modal")
      .then(({ openCertificationCardModal }) => {
        openCertificationCardModal({ existingCard });
      })
      .catch(() => {
        recordDiagnosticError("LAZY", "CERT_MODAL_CHUNK_ERR");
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
      dateInput.placeholder = "OPTIONAL — LOCAL ONLY";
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
    openWalletCardScannerModal({
      sideLabel,
      cardLabel: card.label,
      onCapture: async (captured) => {
        await saveCertificationWalletImage(card.id, targetSide, captured.blob);
        showToast(`SAVED ${card.label} ${sideLabel} ON THIS DEVICE`, "success");
      }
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

    const slug = card.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    btn.addEventListener("click", () => {
      openPhotoViewerModal({
        title: `${card.label} CARD — ${labelText}`,
        fileBaseName: `${slug || "cert"}-${side}`,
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
    textSpan: HTMLElement,
    cardLabel: string,
    expDate: string
  ): void => {
    const st = computeCertificationStatus(expDate);
    if (st.state === "none") {
      badgeEl.className = "run-taxi-inline-status hidden";
      textSpan.textContent = "";
      badgeEl.removeAttribute("aria-label");
      badgeEl.removeAttribute("title");
      return;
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
    const statusFlag = createUiIcon("flag", { filled: true });
    const statusWord = document.createElement("span");
    statusWord.className = "run-taxi-status-text";
    statusBadge.append(statusFlag, statusWord);
    applyExpiryStatusBadge(statusBadge, statusWord, card.label, card.expDate);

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
          confirmLabel: "DELETE",
          cancelLabel: "CANCEL",
          tone: "danger"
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
      expMeta.className = "cert-subcard-exp tabular-nums";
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
        dateInput.placeholder = "OPTIONAL — LOCAL ONLY";
      }
    }

    rtCamBtn.classList.toggle("hidden", rtCard.hasFront && rtCard.hasBack);
    applyExpiryStatusBadge(
      inlineStatusEl,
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
    additionalToggleChev.textContent = additionalExpanded ? "▴" : "▾";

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
