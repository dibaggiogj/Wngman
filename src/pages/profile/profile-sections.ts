import {
  computeRunTaxiStatus,
  deleteRunTaxiWalletImage,
  getProfile,
  readRunTaxiWalletImage,
  saveRunTaxiWalletImage,
  updateProfile,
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
import { createUiIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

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

export function createRunTaxiSection(): {
  readonly wrapEl: HTMLElement;
  readonly refresh: () => void;
} {
  let activeThumbUrls: string[] = [];
  const wrapEl = document.createElement("div");
  wrapEl.className = "field-group";

  const lbl = document.createElement("label");
  setTwoDisplayHeading(lbl, "RUN / TAXI EXPIRATION", "WALLET CARD", " & ");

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

  const camBtn = document.createElement("button");
  camBtn.type = "button";
  camBtn.className = "btn-notepad-cam";
  camBtn.title = "SCAN RUN / TAXI WALLET CARD";
  camBtn.setAttribute("aria-label", "SCAN RUN / TAXI CARD");
  camBtn.appendChild(createCameraSvgIcon());

  inputRow.append(dateInput, inlineStatusEl, camBtn);

  const thumbsRow = document.createElement("div");
  thumbsRow.className = "wallet-thumbs-row";
  thumbsRow.dataset.singleRow = "true";

  wrapEl.append(lbl, inputRow, thumbsRow);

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
      dateInput.placeholder = "OPTIONAL — LOCAL ONLY";
    }
  });

  dateInput.addEventListener("change", () => {
    void updateProfile({ runTaxiExp: dateInput.value });
  });

  camBtn.addEventListener("click", () => {
    const prof = getProfile();
    const targetSide: WalletCardSide = !prof.hasRunTaxiFront ? "front" : "back";
    const sideLabel = targetSide === "front" ? "FRONT" : "BACK";
    openWalletCardScannerModal({
      sideLabel,
      onCapture: async (captured) => {
        await saveRunTaxiWalletImage(targetSide, captured.blob);
        showToast(`SAVED RUN / TAXI ${sideLabel} ON THIS DEVICE`, "success");
      }
    });
  });

  const revokeThumbUrls = (): void => {
    for (const u of activeThumbUrls) {
      URL.revokeObjectURL(u);
    }
    activeThumbUrls = [];
  };

  const appendSideThumb = (side: WalletCardSide, labelText: string): void => {
    const card = document.createElement("div");
    card.className = "wallet-thumb-card";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wallet-thumb-btn";
    btn.setAttribute("aria-label", `VIEW RUN / TAXI ${labelText}`);

    const img = document.createElement("img");
    img.alt = `RUN / TAXI ${labelText}`;
    btn.appendChild(img);

    const sideLbl = document.createElement("div");
    sideLbl.className = "wallet-thumb-label";
    sideLbl.textContent = labelText;

    btn.addEventListener("click", () => {
      openPhotoViewerModal({
        title: `RUN / TAXI CARD — ${labelText}`,
        fileBaseName: `run-taxi-${side}`,
        confirmDeleteMessage: `DELETE RUN / TAXI ${labelText} CARD IMAGE?`,
        loadBlob: () => readRunTaxiWalletImage(side),
        onDelete: async () => {
          await deleteRunTaxiWalletImage(side);
        }
      });
    });

    card.append(btn, sideLbl);
    thumbsRow.appendChild(card);

    void readRunTaxiWalletImage(side).then((blob) => {
      if (!blob || !img.isConnected) return;
      const objUrl = URL.createObjectURL(blob);
      activeThumbUrls.push(objUrl);
      img.src = objUrl;
    });
  };

  const refresh = (): void => {
    const prof = getProfile();
    if (document.activeElement !== dateInput) {
      if (prof.runTaxiExp) {
        dateInput.type = "date";
        dateInput.value = prof.runTaxiExp;
      } else {
        dateInput.type = "text";
        dateInput.value = "";
        dateInput.placeholder = "OPTIONAL — LOCAL ONLY";
      }
    }

    camBtn.classList.toggle(
      "hidden",
      prof.hasRunTaxiFront && prof.hasRunTaxiBack
    );

    const st = computeRunTaxiStatus(prof.runTaxiExp);
    if (st.state === "none") {
      inlineStatusEl.className = "run-taxi-inline-status hidden";
      statusTextSpan.textContent = "";
      inlineStatusEl.removeAttribute("aria-label");
      inlineStatusEl.removeAttribute("title");
    } else {
      const statusWord =
        st.state === "valid"
          ? "CURRENT"
          : st.state === "expiring"
            ? "EXPIRING"
            : "EXPIRED";
      const accessibleLabel = `RUN / TAXI STATUS: ${statusWord}`;
      inlineStatusEl.className = `run-taxi-inline-status ${st.state}`;
      statusTextSpan.textContent = statusWord;
      inlineStatusEl.setAttribute("aria-label", accessibleLabel);
      inlineStatusEl.title = `${accessibleLabel} (${prof.runTaxiExp})`;
    }

    revokeThumbUrls();
    thumbsRow.innerHTML = "";
    if (prof.hasRunTaxiFront) appendSideThumb("front", "FRONT");
    if (prof.hasRunTaxiBack) appendSideThumb("back", "BACK");
  };

  return { wrapEl, refresh };
}
