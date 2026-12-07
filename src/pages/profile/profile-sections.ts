import {
  clearWorkHistory,
  computeRunTaxiStatus,
  deleteRunTaxiWalletImage,
  getProfile,
  getWorkHistoryGroupedByDate,
  readRunTaxiWalletImage,
  saveRunTaxiWalletImage,
  updateProfile,
  type WalletCardSide
} from "@entities/profile/store";
import { openWalletCardScannerModal } from "@features/camera-media/camera-modal";
import { openPhotoViewerModal } from "@features/camera-media/photo-viewer";
import {
  getPermanentPermissionGuideSteps,
  queryPassiveMediaPermissions,
  runExplicitMicCameraPrecheck,
  type DevicePermissionSnapshot
} from "@features/device-guides/device-guides";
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
    leftSpan.textContent =
      activeCount > 0 ? `${group.label} (${activeCount})` : group.label;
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
    carrierHeadLeft.textContent = formatCarrierSummaryLabel(activeCarriers);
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
  lbl.textContent = "RUN / TAXI EXPIRATION & WALLET CARD";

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

export function createPermissionsCard(): {
  readonly cardEl: HTMLElement;
  readonly refreshPassive: () => void;
  readonly syncLockState: () => void;
} {
  const shell = createCollapsibleProfileCard({
    cardId: "permissions",
    title: "DEVICE PERMISSIONS"
  });

  const statusRow = document.createElement("div");
  statusRow.className = "perm-status-row";

  const micPill = document.createElement("span");
  micPill.className = "perm-pill perm-prompt";
  const camPill = document.createElement("span");
  camPill.className = "perm-pill perm-prompt";
  statusRow.append(micPill, camPill);

  const quotaEl = document.createElement("div");
  quotaEl.className = "muted";
  quotaEl.style.fontSize = "0.74rem";
  quotaEl.style.fontWeight = "800";

  const checkBtn = document.createElement("button");
  checkBtn.type = "button";
  checkBtn.className = "btn-secondary btn-full";
  checkBtn.textContent = "PRE-CHECK MIC & CAMERA";

  const guideHead = document.createElement("div");
  guideHead.className = "doc-bucket-head";

  const stepsWrap = document.createElement("div");
  stepsWrap.className = "guide-steps-list";

  const populateGuideSteps = (): void => {
    const guideInfo = getPermanentPermissionGuideSteps();
    guideHead.textContent = guideInfo.osTitle;
    stepsWrap.innerHTML = "";
    guideInfo.steps.forEach((step, idx) => {
      const row = document.createElement("div");
      row.className = "guide-step";
      const num = document.createElement("span");
      num.className = "guide-step-num";
      num.textContent = String(idx + 1);
      const txt = document.createElement("span");
      txt.textContent = step;
      row.append(num, txt);
      stepsWrap.appendChild(row);
    });
  };
  populateGuideSteps();

  shell.bodyEl.append(statusRow, quotaEl, checkBtn, guideHead, stepsWrap);

  const applySnap = (snap: DevicePermissionSnapshot): void => {
    micPill.className = `perm-pill perm-${snap.mic}`;
    micPill.textContent = `MIC: ${snap.mic.toUpperCase()}`;
    camPill.className = `perm-pill perm-${snap.camera}`;
    camPill.textContent = `CAMERA: ${snap.camera.toUpperCase()}`;
    quotaEl.textContent = snap.storageQuotaLabel;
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

export function createWorkHistoryCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: (resetCollapsed?: boolean) => void;
  readonly syncLockState: () => void;
} {
  const expandedDates = new Set<string>();
  const shell = createCollapsibleProfileCard({
    cardId: "history",
    title: "LOCAL WORK HISTORY (30-DAY AUTO-PURGE)"
  });

  const actionsBar = document.createElement("div");
  actionsBar.className = "history-actions-bar";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn-danger-sm";
  clearBtn.textContent = "CLEAR HISTORY";
  clearBtn.addEventListener("click", () => {
    void (async () => {
      const ok = await openConfirmModal({
        message: "CLEAR ALL 30-DAY LOCAL WORK HISTORY ON THIS DEVICE?",
        confirmLabel: "DELETE",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;
      await clearWorkHistory();
      expandedDates.clear();
      refresh(false);
      showToast("WORK HISTORY CLEARED", "info");
    })();
  });
  actionsBar.appendChild(clearBtn);

  const listEl = document.createElement("div");
  listEl.className = "history-accordion-list";

  shell.bodyEl.append(actionsBar, listEl);

  const refresh = (resetCollapsed = false): void => {
    shell.syncState(false);
    if (resetCollapsed) expandedDates.clear();
    const groups = getWorkHistoryGroupedByDate();
    clearBtn.disabled = groups.length === 0;
    listEl.innerHTML = "";

    if (groups.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "NO CLOSED-OUT AIRCRAFT IN THE LAST 30 DAYS";
      listEl.appendChild(empty);
      return;
    }

    for (const grp of groups) {
      const box = document.createElement("div");
      box.className = "history-date-group";
      const isOpen = expandedDates.has(grp.dateKey);

      const dateHead = document.createElement("button");
      dateHead.type = "button";
      dateHead.className = "history-date-head";
      const left = document.createElement("span");
      left.textContent = `${isOpen ? "▾" : "▸"} ${grp.dateKey}`;
      const right = document.createElement("span");
      right.className = "pill";
      right.textContent = `${grp.entries.length} A/C`;
      dateHead.append(left, right);

      const body = document.createElement("div");
      body.className = isOpen
        ? "history-date-body"
        : "history-date-body hidden";

      for (const entry of grp.entries) {
        const chip = document.createElement("span");
        chip.className = "history-tail-chip";
        chip.textContent = `${entry.tail} • ${entry.station}`;
        body.appendChild(chip);
      }

      dateHead.addEventListener("click", () => {
        if (expandedDates.has(grp.dateKey)) expandedDates.delete(grp.dateKey);
        else expandedDates.add(grp.dateKey);
        refresh(false);
      });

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
