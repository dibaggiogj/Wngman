import {
  createEtopsSignificantBannerEl,
  syncEtopsSignificantBannerEl
} from "@entities/aircraft/etops-significant";
import {
  normalizeAircraftArea,
  normalizeAircraftBoardStatus,
  type AircraftTabRecord
} from "@entities/aircraft/model";
import {
  getActiveAircraft,
  refreshAircraftFlightData,
  toggleAircraftArea,
  toggleAircraftEtops,
  updateAircraftFields
} from "@entities/aircraft/store";
import { getEtopsControlVisibility } from "@entities/profile/company-pack-prefs";
import { getHomeStation3, isCrewUnlocked } from "@entities/profile/store";
import { openMechanicAppGuidePreview } from "@features/device-guides/device-guides";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import { bindHoldAction } from "@shared/ui/hold-action";
import {
  createStatusSilhouette,
  createUiIcon,
  setButtonIcon
} from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function setOverviewButtonLabel(
  btn: HTMLButtonElement,
  label: string
): void {
  for (const sep of [" — ", " & ", " • ", ": "] as const) {
    const idx = label.indexOf(sep);
    if (idx !== -1) {
      setTwoDisplayHeading(
        btn,
        label.slice(0, idx),
        label.slice(idx + sep.length),
        sep
      );
      return;
    }
  }
  setNonDanglingText(btn, label);
}

let fleetPickerInFlight = false;
function launchLazyFleetPicker(aircraftId: string, currentFleet: string): void {
  if (fleetPickerInFlight) return;
  fleetPickerInFlight = true;
  void loadLazyChunk("AC_FLEET_MODAL_CHUNK_ERR", () =>
    import("@pages/aircraft/aircraft-status-modal")
  )
    .then(({ openAircraftFleetPickerModal }) => {
      openAircraftFleetPickerModal(aircraftId, currentFleet);
    })
    .catch(() => {})
    .finally(() => {
      fleetPickerInFlight = false;
    });
}

let statusModalInFlight = false;
function launchLazyAircraftStatusModal(aircraftId: string): void {
  if (statusModalInFlight) return;
  statusModalInFlight = true;
  void loadLazyChunk("AC_STATUS_MODAL_CHUNK_ERR", () =>
    import("@pages/aircraft/aircraft-status-modal")
  )
    .then(({ openAircraftStatusModal }) => {
      openAircraftStatusModal(aircraftId);
    })
    .catch(() => {})
    .finally(() => {
      statusModalInFlight = false;
    });
}

function makeLabeledInput(
  label: string,
  placeholder: string,
  readOnly = false,
  extraWrapClass = ""
): { readonly wrap: HTMLElement; readonly input: HTMLInputElement } {
  const wrap = createDomEl(
    "div",
    extraWrapClass ? `field-group ${extraWrapClass}` : "field-group"
  );
  const lbl = createDomEl("label", undefined, label);
  const input = createDomEl("input");
  input.type = "text";
  input.placeholder = placeholder;
  setNonLoginAutofillOff(input);
  if (!readOnly) {
    input.setAttribute("autocorrect", "off");
    input.setAttribute("autocapitalize", "characters");
    input.setAttribute("enterkeyhint", "done");
  }
  input.readOnly = readOnly;
  wrap.append(lbl, input);
  return { wrap, input };
}

export interface OverviewTopFlightBlockHandle {
  readonly infoCard: HTMLElement;
  readonly syncFlightBlock: (
    ac: AircraftTabRecord,
    renderedAircraftId: string
  ) => void;
}

export function createOverviewTopFlightBlock(): OverviewTopFlightBlockHandle {
  const infoCard = createDomEl("div", "ac-top-flight-block");
  const idBox = createDomEl("div", "ac-identity-box");
  const primaryGroup = createDomEl("div", "ac-identity-primary");

  const tailEl = createDomEl("span", "ac-identity-tail", "---");
  const fleetBtn = createDomBtn("ac-identity-fleet is-unset");
  fleetBtn.id = "btn-ac-identity-fleet";
  fleetBtn.setAttribute("aria-label", "SET AIRCRAFT FLEET");
  primaryGroup.append(tailEl, fleetBtn);

  const rightFlags = createDomEl("div", "ac-identity-flags");
  rightFlags.dataset.singleRow = "true";

  const etopsBtn = createDomBtn("etops-flag", "NON-ETOPS");
  const areaBtn = createDomBtn("ac-area-flag", "LINE");
  areaBtn.id = "btn-ac-area-flag";
  areaBtn.setAttribute(
    "aria-label",
    "AIRCRAFT AREA: LINE — TAP TO TOGGLE HGR"
  );

  const boardStatusBtn = createDomBtn("ac-board-status-btn is-green");
  boardStatusBtn.id = "btn-ac-board-status";
  const statusHoldFill = createDomEl("span", "ac-status-hold-fill");
  const statusBtnLabel = createDomEl("span", "ac-status-btn-label", "STATUS");
  boardStatusBtn.append(statusHoldFill, statusBtnLabel);
  rightFlags.append(etopsBtn, areaBtn, boardStatusBtn);

  const overviewGuideBtn = createDomBtn(
    "btn-help-q ac-identity-guide-btn",
    undefined,
    () => openMechanicAppGuidePreview("overview")
  );
  overviewGuideBtn.id = "btn-overview-guide";
  setButtonIcon(overviewGuideBtn, "helpQuestion", "AIRCRAFT OVERVIEW GUIDE");

  idBox.append(primaryGroup, rightFlags, overviewGuideBtn);

  const infoGrid = createDomEl("div", "ac-info-grid");
  const rowOneGroup = createDomEl("div", "ac-flight-row-primary");
  const flightField = makeLabeledInput(
    "FLIGHT #",
    "---",
    false,
    "ac-field-flight"
  );
  const staField = makeLabeledInput("STA", "---", true, "ac-field-sta");
  const gateField = makeLabeledInput("GATE", "---", false, "ac-field-gate");
  const gateRonArrow = createDomEl("span", "ac-gate-ron-arrow");
  gateRonArrow.setAttribute("aria-hidden", "true");
  gateRonArrow.appendChild(
    createUiIcon("arrowRight", { className: "gate-ron-arrow-svg" })
  );
  gateField.wrap.firstElementChild?.appendChild(gateRonArrow);
  const ronField = makeLabeledInput("RON", "---", false, "ac-field-ron");
  rowOneGroup.append(
    flightField.wrap,
    staField.wrap,
    gateField.wrap,
    ronField.wrap
  );

  const rowTwoGroup = createDomEl("div", "ac-flight-row-secondary");
  const etaField = makeLabeledInput("ETA", "HH:MM", false, "ac-field-eta");
  const statusField = makeLabeledInput(
    "STATUS",
    "MANUAL",
    true,
    "ac-field-status"
  );

  const refreshBtn = createDomBtn("btn-icon-refresh");
  setButtonIcon(refreshBtn, "refresh", "REFRESH FLIGHT DATA");
  rowTwoGroup.append(etaField.wrap, statusField.wrap, refreshBtn);
  infoGrid.append(rowOneGroup, rowTwoGroup);

  const flightCrewHintEl = createDomEl("div", "ac-flight-crew-hint hidden");
  flightCrewHintEl.id = "ac-flight-crew-hint";
  flightCrewHintEl.dataset.workTip = "true";
  setTwoDisplayHeading(
    flightCrewHintEl,
    "LIVE FLIGHT FEED",
    "UNLOCK WITH CREW QR",
    " — "
  );

  const flightPlaneRow = createDomEl("div", "ac-flight-plane-row");
  const flightFreshnessEl = createDomEl("div", "ac-flight-freshness hidden");
  flightFreshnessEl.id = "ac-flight-freshness";

  const dividerImg = createDomEl("img", "ac-plane-divider-img");
  dividerImg.src = "/b737-divider.png";
  dividerImg.alt = "";
  dividerImg.draggable = false;
  dividerImg.setAttribute("aria-hidden", "true");
  flightPlaneRow.append(flightFreshnessEl, dividerImg);

  const remoteClosedBannerEl = createDomEl(
    "div",
    "ac-remote-closed-banner hidden"
  );
  remoteClosedBannerEl.id = "ac-remote-closed-banner";
  remoteClosedBannerEl.setAttribute("role", "status");
  const remoteClosedTextEl = createDomEl("span");
  remoteClosedBannerEl.append(
    createStatusSilhouette("caution"),
    remoteClosedTextEl
  );

  const etopsSigBannerEl = createEtopsSignificantBannerEl(
    "ac-overview-etops-significant"
  );

  infoCard.append(
    idBox,
    etopsSigBannerEl,
    infoGrid,
    flightCrewHintEl,
    remoteClosedBannerEl,
    flightPlaneRow
  );

  let lastStatusHoldHintAt = 0;

  etopsBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (ac) void toggleAircraftEtops(ac.id);
  });

  areaBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    void toggleAircraftArea(ac.id).then((nextArea) => {
      if (nextArea) showToast(`${ac.tail} MOVED TO ${nextArea}`, "info");
    });
  });

  bindHoldAction({
    button: boardStatusBtn,
    holdMs: HOLD_CONFIRM_MS,
    fillEl: statusHoldFill,
    canStart: () => Boolean(getActiveAircraft()),
    onShortRelease: () => {
      if (Date.now() - lastStatusHoldHintAt > 1800) {
        lastStatusHoldHintAt = Date.now();
        showToast("PRESS & HOLD TO CHANGE STATUS", "info");
      }
    },
    onComplete: () => {
      const ac = getActiveAircraft();
      if (ac) launchLazyAircraftStatusModal(ac.id);
    }
  });

  fleetBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (ac) launchLazyFleetPicker(ac.id, ac.fleet);
  });

  for (const [inp, key] of [
    [flightField.input, "flight"],
    [gateField.input, "gate"],
    [ronField.input, "ron"],
    [etaField.input, "eta"]
  ] as const) {
    inp.addEventListener("input", () => {
      const ac = getActiveAircraft();
      if (ac) void updateAircraftFields(ac.id, { [key]: inp.value });
    });
  }

  refreshBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    if (!isCrewUnlocked()) {
      showToast("CREW QR REQUIRED FOR LIVE FLIGHT DATA", "info");
      return;
    }
    void (async () => {
      const res = await refreshAircraftFlightData(ac.id, true);
      if (res.ok) {
        showToast("FLIGHT DATA UPDATED", "success");
      } else if (res.crewLocked) {
        showToast("CREW QR REQUIRED FOR LIVE FLIGHT DATA", "info");
      } else if (res.revoked) {
        showToast("CREW ACCESS ROTATED — USING MANUAL FLIGHT ENTRY", "error");
      } else {
        showToast(
          "FLIGHT LOOKUP OFFLINE — USING MANUAL / CACHED FIELDS",
          "info"
        );
      }
    })();
  });

  const syncFlightBlock = (
    ac: AircraftTabRecord,
    renderedAircraftId: string
  ): void => {
    const syncInputValueSafely = (
      input: HTMLInputElement,
      nextVal: string
    ): void => {
      if (document.activeElement !== input || renderedAircraftId !== ac.id) {
        input.value = nextVal;
      }
    };

    tailEl.textContent = ac.tail;
    const hasActiveEtopsSig = syncEtopsSignificantBannerEl(etopsSigBannerEl, ac);
    const hideEtopsChip =
      getEtopsControlVisibility() === "hide" && !ac.etops && !hasActiveEtopsSig;
    etopsBtn.textContent = ac.etops ? "ETOPS" : "NON-ETOPS";
    etopsBtn.classList.toggle("is-etops", ac.etops);
    etopsBtn.classList.toggle("hidden", hideEtopsChip);

    const hasMatchedFleet = Boolean(ac.fleet && ac.fleet.trim().length > 0);
    fleetBtn.innerHTML = "";
    if (hasMatchedFleet) {
      fleetBtn.textContent = ac.fleet;
    } else {
      fleetBtn.append(
        document.createTextNode("SET FLEET"),
        createUiIcon("chevronDown", { className: "ui-disclosure-chevron" })
      );
    }
    fleetBtn.classList.toggle("is-matched", hasMatchedFleet);
    fleetBtn.classList.toggle("is-unset", !hasMatchedFleet);
    fleetBtn.setAttribute(
      "aria-label",
      hasMatchedFleet
        ? `AIRCRAFT FLEET ${ac.fleet} — TAP TO CHANGE`
        : "SET AIRCRAFT FLEET"
    );
    fleetBtn.title = hasMatchedFleet
      ? `FLEET: ${ac.fleet} — TAP TO CHANGE`
      : "SET AIRCRAFT FLEET";

    const resolvedArea = normalizeAircraftArea(ac.area);
    areaBtn.textContent = resolvedArea;
    areaBtn.classList.toggle("is-hgr", resolvedArea === "HGR");
    areaBtn.setAttribute(
      "aria-label",
      `AIRCRAFT AREA: ${resolvedArea} — TAP TO SWITCH TO ${resolvedArea === "HGR" ? "LINE" : "HGR"}`
    );

    const resolvedBoardStatus = normalizeAircraftBoardStatus(ac.boardStatus);
    statusBtnLabel.innerHTML = "";
    if (resolvedBoardStatus === "OTS") {
      statusBtnLabel.append(createStatusSilhouette("warning"), "OTS");
    } else if (resolvedBoardStatus === "HELP") {
      statusBtnLabel.append(createStatusSilhouette("caution"), "HELP");
    } else {
      statusBtnLabel.textContent = "STATUS";
    }
    boardStatusBtn.classList.toggle("is-green", resolvedBoardStatus === "GREEN");
    boardStatusBtn.classList.toggle("is-help", resolvedBoardStatus === "HELP");
    boardStatusBtn.classList.toggle("is-ots", resolvedBoardStatus === "OTS");
    const statusDesc = ac.statusReason
      ? `${resolvedBoardStatus} (${ac.statusReason})`
      : resolvedBoardStatus;
    boardStatusBtn.setAttribute(
      "aria-label",
      `AIRCRAFT STATUS ${statusDesc} — HOLD TO CHANGE`
    );
    boardStatusBtn.title = `STATUS: ${statusDesc} — HOLD TO CHANGE`;

    const crewUnlocked = isCrewUnlocked();
    flightCrewHintEl.classList.toggle("hidden", crewUnlocked);

    if (ac.flightFetchedAt && ac.flightFetchedAt > 0) {
      const isFlightStale = Date.now() - ac.flightFetchedAt > 60 * 60_000;
      const stationTz = getStationTimezone(
        ac.arrivalStation || getHomeStation3()
      );
      flightFreshnessEl.textContent = `FLIGHT UPDATED ${formatTime24(ac.flightFetchedAt, stationTz)}`;
      flightFreshnessEl.classList.toggle("is-stale", isFlightStale);
      flightFreshnessEl.classList.remove("hidden");
    } else {
      flightFreshnessEl.textContent = "";
      flightFreshnessEl.classList.remove("is-stale");
      flightFreshnessEl.classList.add("hidden");
    }

    if (ac.remoteClosedBy) {
      setTwoDisplayHeading(
        remoteClosedTextEl,
        `CLOSED BY ${ac.remoteClosedBy}`,
        "YOU HAVE OPEN ITEMS",
        " — "
      );
      remoteClosedBannerEl.classList.remove("hidden");
    } else {
      remoteClosedTextEl.textContent = "";
      remoteClosedBannerEl.classList.add("hidden");
    }

    syncInputValueSafely(flightField.input, ac.flight);
    staField.input.value = ac.arrivalStation || getHomeStation3() || "---";
    syncInputValueSafely(gateField.input, ac.gate);
    syncInputValueSafely(ronField.input, ac.ron);
    syncInputValueSafely(etaField.input, ac.eta);
    statusField.input.value = ac.lookingUp
      ? "LOOKING UP..."
      : ac.status || (crewUnlocked ? "READY" : "MANUAL");

    refreshBtn.classList.toggle("spinning", ac.lookingUp);
    refreshBtn.disabled = ac.lookingUp;
  };

  return { infoCard, syncFlightBlock };
}
