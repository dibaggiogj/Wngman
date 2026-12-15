import {
  createEtopsSignificantBannerEl,
  syncEtopsSignificantBannerEl
} from "@entities/aircraft/etops-significant";
import {
  getCowlsButtonVisual,
  getLotoButtonVisual,
  normalizeAircraftArea,
  normalizeAircraftBoardStatus
} from "@entities/aircraft/model";
import {
  addAircraftNote,
  addAircraftPhoto,
  clearAircraftNotepadAndPhotos,
  deleteAircraftPhoto,
  getActiveAircraft,
  readAircraftPhotoBlob,
  refreshAircraftFlightData,
  stageAircraftPhotoDeleteWithUndo,
  toggleAircraftArea,
  toggleAircraftEtops,
  toggleAircraftNote,
  updateAircraftFields,
  updateAircraftPhotoBlob
} from "@entities/aircraft/store";
import {
  getEtopsControlVisibility,
  onCompanyPackPrefsChange
} from "@entities/profile/company-pack-prefs";
import {
  getHomeStation3,
  getHomeStationIcao,
  isCrewUnlocked
} from "@entities/profile/store";
import { getAircraftCommsVisualState } from "@features/crew-comms/ac-sync";
import { openAircraftCommsRoom } from "@features/crew-comms/comms-client";
import { openMechanicAppGuidePreview } from "@features/device-guides/device-guides";
import { createAircraftOverviewToolbar } from "@pages/aircraft/overview-toolbar";
import { createOverviewBottomUtilityBar } from "@pages/aircraft/remove-rail-modal";
import { createNotepadPhotosWidget } from "@pages/shared/notepad-widget";
import { HOLD_CONFIRM_MS } from "@shared/config/constants";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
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
import { flushPendingGlobalUndo } from "@shared/ui/undo-toast";

function setOverviewButtonLabel(btn: HTMLButtonElement, label: string): void {
  const dashIdx = label.indexOf(" — ");
  if (dashIdx !== -1) {
    setTwoDisplayHeading(
      btn,
      label.slice(0, dashIdx),
      label.slice(dashIdx + 3),
      " — "
    );
    return;
  }
  const ampIdx = label.indexOf(" & ");
  if (ampIdx !== -1) {
    setTwoDisplayHeading(
      btn,
      label.slice(0, ampIdx),
      label.slice(ampIdx + 3),
      " & "
    );
    return;
  }
  const colonIdx = label.indexOf(": ");
  if (colonIdx !== -1) {
    setTwoDisplayHeading(
      btn,
      label.slice(0, colonIdx),
      label.slice(colonIdx + 2),
      ": "
    );
    return;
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
  const wrap = document.createElement("div");
  wrap.className = extraWrapClass ? `field-group ${extraWrapClass}` : "field-group";
  const lbl = document.createElement("label");
  lbl.textContent = label;
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  input.autocomplete = "off";
  if (!readOnly) {
    input.setAttribute("autocorrect", "off");
    input.setAttribute("autocapitalize", "characters");
    input.setAttribute("enterkeyhint", "done");
  }
  input.readOnly = readOnly;
  wrap.append(lbl, input);
  return { wrap, input };
}

export function mountOverviewPage(container: HTMLElement): void {
  container.innerHTML = "";

  // 1. Identity & Flight Info Block (G-5 Unboxed Canvas Section)
  const infoCard = document.createElement("div");
  infoCard.className = "ac-top-flight-block";

  const idBox = document.createElement("div");
  idBox.className = "ac-identity-box";

  const primaryGroup = document.createElement("div");
  primaryGroup.className = "ac-identity-primary";

  const tailEl = document.createElement("span");
  tailEl.className = "ac-identity-tail";
  tailEl.textContent = "---";

  const fleetBtn = document.createElement("button");
  fleetBtn.type = "button";
  fleetBtn.className = "ac-identity-fleet is-unset";
  fleetBtn.id = "btn-ac-identity-fleet";
  fleetBtn.setAttribute("aria-label", "SET AIRCRAFT FLEET");

  primaryGroup.append(tailEl, fleetBtn);

  const rightFlags = document.createElement("div");
  rightFlags.className = "ac-identity-flags";
  rightFlags.dataset.singleRow = "true";

  const etopsBtn = document.createElement("button");
  etopsBtn.type = "button";
  etopsBtn.className = "etops-flag";
  etopsBtn.textContent = "NON-ETOPS";

  const areaBtn = document.createElement("button");
  areaBtn.type = "button";
  areaBtn.className = "ac-area-flag";
  areaBtn.id = "btn-ac-area-flag";
  areaBtn.textContent = "LINE";
  areaBtn.setAttribute("aria-label", "AIRCRAFT AREA: LINE — TAP TO TOGGLE HGR");

  const boardStatusBtn = document.createElement("button");
  boardStatusBtn.type = "button";
  boardStatusBtn.className = "ac-board-status-btn is-green";
  boardStatusBtn.id = "btn-ac-board-status";

  const statusHoldFill = document.createElement("span");
  statusHoldFill.className = "ac-status-hold-fill";

  const statusBtnLabel = document.createElement("span");
  statusBtnLabel.className = "ac-status-btn-label";
  statusBtnLabel.textContent = "STATUS";

  boardStatusBtn.append(statusHoldFill, statusBtnLabel);
  rightFlags.append(etopsBtn, areaBtn, boardStatusBtn);

  const overviewGuideBtn = document.createElement("button");
  overviewGuideBtn.type = "button";
  overviewGuideBtn.className = "btn-help-q ac-identity-guide-btn";
  overviewGuideBtn.id = "btn-overview-guide";
  setButtonIcon(overviewGuideBtn, "helpQuestion", "AIRCRAFT OVERVIEW GUIDE");
  overviewGuideBtn.addEventListener("click", () => {
    openMechanicAppGuidePreview("overview");
  });

  idBox.append(primaryGroup, rightFlags, overviewGuideBtn);

  const infoGrid = document.createElement("div");
  infoGrid.className = "ac-info-grid";

  const rowOneGroup = document.createElement("div");
  rowOneGroup.className = "ac-flight-row-primary";
  const flightField = makeLabeledInput("FLIGHT #", "---", false, "ac-field-flight");
  const staField = makeLabeledInput("STA", "---", true, "ac-field-sta");
  const gateField = makeLabeledInput("GATE", "---", false, "ac-field-gate");
  const gateRonArrow = document.createElement("span");
  gateRonArrow.className = "ac-gate-ron-arrow";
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

  const rowTwoGroup = document.createElement("div");
  rowTwoGroup.className = "ac-flight-row-secondary";
  const etaField = makeLabeledInput("ETA", "HH:MM", false, "ac-field-eta");
  const statusField = makeLabeledInput("STATUS", "MANUAL", true, "ac-field-status");

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "btn-icon-refresh";
  setButtonIcon(refreshBtn, "refresh", "REFRESH FLIGHT DATA");

  rowTwoGroup.append(etaField.wrap, statusField.wrap, refreshBtn);
  infoGrid.append(rowOneGroup, rowTwoGroup);

  const flightCrewHintEl = document.createElement("div");
  flightCrewHintEl.className = "ac-flight-crew-hint hidden";
  flightCrewHintEl.id = "ac-flight-crew-hint";
  flightCrewHintEl.dataset.workTip = "true";
  setTwoDisplayHeading(
    flightCrewHintEl,
    "LIVE FLIGHT FEED",
    "UNLOCK WITH CREW QR",
    " — "
  );

  const flightPlaneRow = document.createElement("div");
  flightPlaneRow.className = "ac-flight-plane-row";

  const flightFreshnessEl = document.createElement("div");
  flightFreshnessEl.className = "ac-flight-freshness hidden";
  flightFreshnessEl.id = "ac-flight-freshness";

  const dividerImg = document.createElement("img");
  dividerImg.src = "/b737-divider.png";
  dividerImg.alt = "";
  dividerImg.draggable = false;
  dividerImg.setAttribute("aria-hidden", "true");
  dividerImg.className = "ac-plane-divider-img";

  flightPlaneRow.append(flightFreshnessEl, dividerImg);

  const remoteClosedBannerEl = document.createElement("div");
  remoteClosedBannerEl.className = "ac-remote-closed-banner hidden";
  remoteClosedBannerEl.id = "ac-remote-closed-banner";
  remoteClosedBannerEl.setAttribute("role", "status");
  const remoteClosedTextEl = document.createElement("span");
  remoteClosedBannerEl.append(createStatusSilhouette("caution"), remoteClosedTextEl);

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

  // 3. Symmetric 2x2 Action Grid Above Full-Width CREW COMMS
  const actionGrid = document.createElement("div");
  actionGrid.className = "ac-action-grid";

  const cowlsBtn = document.createElement("button");
  cowlsBtn.type = "button";
  cowlsBtn.className = "ac-action-btn";
  cowlsBtn.textContent = "COWLS / DOORS";

  const quickRefBtn = document.createElement("button");
  quickRefBtn.type = "button";
  quickRefBtn.className = "ac-action-btn";
  quickRefBtn.textContent = "QUICK REF";

  const lotoBtn = document.createElement("button");
  lotoBtn.type = "button";
  lotoBtn.className = "ac-action-btn";
  lotoBtn.textContent = "LOTO: CLEAR";

  const tasksBtn = document.createElement("button");
  tasksBtn.type = "button";
  tasksBtn.className = "ac-action-btn ac-tasks-btn";
  tasksBtn.textContent = "TASKS";

  const commsBtn = document.createElement("button");
  commsBtn.type = "button";
  commsBtn.className = "ac-action-btn btn-comms-ac sync-offline";
  commsBtn.textContent = "CREW COMMS";

  actionGrid.append(cowlsBtn, quickRefBtn, lotoBtn, tasksBtn, commsBtn);

  // 3b. Unlabeled Fixed (Non-Scrolling) TOOL BAR & TOOL BAG Card (between CREW COMMS and NOTEPAD / PHOTOS)
  const overviewToolbar = createAircraftOverviewToolbar();

  // 4. Tail-Scoped NOTEPAD / PHOTOS Widget
  const notepadWidget = createNotepadPhotosWidget({
    titlePrefix: "AIRCRAFT",
    stationForClock: () => getActiveAircraft()?.arrivalStation || getHomeStation3(),
    getNotes: () => getActiveAircraft()?.notes ?? [],
    getPhotos: () => getActiveAircraft()?.photos ?? [],
    isSharedCrewNotes: () => {
      const ac = getActiveAircraft();
      return ac ? getAircraftCommsVisualState(ac).tone === "sync-live" : false;
    },
    allowCrewAttribution: () => isCrewUnlocked(),
    onAddNote: async (text) => {
      await flushPendingGlobalUndo();
      const ac = getActiveAircraft();
      if (ac) await addAircraftNote(ac.id, text);
    },
    onToggleNote: async (noteId) => {
      await flushPendingGlobalUndo();
      const ac = getActiveAircraft();
      if (ac) await toggleAircraftNote(ac.id, noteId);
    },
    onCapturePhoto: async (captured) => {
      const ac = getActiveAircraft();
      if (ac) {
        await addAircraftPhoto(
          ac.id,
          captured.blob,
          captured.width,
          captured.height,
          captured.mimeType
        );
      }
    },
    onLoadPhotoBlob: (photoId) => {
      const ac = getActiveAircraft();
      return ac ? readAircraftPhotoBlob(ac.id, photoId) : Promise.resolve(null);
    },
    onUpdatePhotoBlob: async (photoId, updated) => {
      const ac = getActiveAircraft();
      if (ac) {
        await updateAircraftPhotoBlob(
          ac.id,
          photoId,
          updated.blob,
          updated.width,
          updated.height,
          updated.mimeType
        );
      }
    },
    getPhotoStampContext: (photo) => {
      const ac = getActiveAircraft();
      return {
        tail: ac?.tail,
        stationRaw:
          ac?.arrivalStation || ac?.stationIcao || getHomeStationIcao(),
        capturedAtMs: photo.capturedAt,
        createdAtMs: photo.createdAt
      };
    },
    onDeletePhoto: async (photoId) => {
      const ac = getActiveAircraft();
      if (ac) await deleteAircraftPhoto(ac.id, photoId);
    },
    onStageUndoDeletePhoto: async (photoId) => {
      const ac = getActiveAircraft();
      if (ac) await stageAircraftPhotoDeleteWithUndo(ac.id, photoId);
    },
    onClearAll: async () => {
      const ac = getActiveAircraft();
      if (ac) await clearAircraftNotepadAndPhotos(ac.id);
    }
  });

  // 5. Bottom Utility Zone (REMOVE FROM RAIL + Safety-Gated CLOSE OUT & ARCHIVE LOCALLY)
  const bottomUtilityBar = createOverviewBottomUtilityBar(setOverviewButtonLabel);

  container.append(
    infoCard,
    actionGrid,
    overviewToolbar.cardEl,
    notepadWidget.cardEl,
    bottomUtilityBar.rowEl
  );

  let renderedAircraftId = "";

  const syncInputValueSafely = (input: HTMLInputElement, nextVal: string): void => {
    if (document.activeElement !== input || renderedAircraftId !== getActiveAircraft()?.id) {
      input.value = nextVal;
    }
  };

  const renderOverview = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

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
      const stationTz = getStationTimezone(ac.arrivalStation || getHomeStation3());
      flightFreshnessEl.textContent = `FLIGHT UPDATED ${formatTime24(ac.flightFetchedAt, stationTz)}`;
      flightFreshnessEl.classList.toggle("is-stale", isFlightStale);
      flightFreshnessEl.classList.remove("hidden");
    } else {
      flightFreshnessEl.textContent = "";
      flightFreshnessEl.classList.remove("is-stale");
      flightFreshnessEl.classList.add("hidden");
    }

    if (ac.remoteClosedBy) {
      setTwoDisplayHeading(remoteClosedTextEl, `CLOSED BY ${ac.remoteClosedBy}`, "YOU HAVE OPEN ITEMS", " — ");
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

    const cowlVis = getCowlsButtonVisual(ac);
    setOverviewButtonLabel(cowlsBtn, cowlVis.label);
    if (cowlVis.state === "open") {
      cowlsBtn.prepend(createStatusSilhouette("warning"));
    }
    cowlsBtn.className =
      cowlVis.state === "open"
        ? "ac-action-btn status-open"
        : cowlVis.state === "verified"
          ? "ac-action-btn status-verified"
          : "ac-action-btn";

    const lotoVis = getLotoButtonVisual(ac);
    setOverviewButtonLabel(lotoBtn, lotoVis.label);
    if (lotoVis.state === "open") {
      lotoBtn.prepend(createStatusSilhouette("warning"));
    }
    lotoBtn.className =
      lotoVis.state === "open"
        ? "ac-action-btn status-open"
        : lotoVis.state === "verified"
          ? "ac-action-btn status-verified"
          : "ac-action-btn";

    const commsVis = getAircraftCommsVisualState(ac);
    commsBtn.className = `ac-action-btn btn-comms-ac ${commsVis.tone}`;
    setOverviewButtonLabel(commsBtn, commsVis.label);
    if (commsVis.tone === "sync-live" && /\b[1-9]\d*\s+ACTIVE\b/.test(commsVis.label)) {
      const commsDot = document.createElement("span");
      commsDot.className = "ac-comms-active-dot";
      commsDot.appendChild(createStatusSilhouette("comms"));
      commsBtn.prepend(commsDot);
    }

    bottomUtilityBar.refresh(ac);

    renderedAircraftId = ac.id;
    overviewToolbar.refresh();
    notepadWidget.refresh();
  };

  let lastStatusHoldHintAt = 0;

  etopsBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (ac) void toggleAircraftEtops(ac.id);
  });

  areaBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    void toggleAircraftArea(ac.id).then((nextArea) => {
      if (nextArea) {
        showToast(`${ac.tail} MOVED TO ${nextArea}`, "info");
      }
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

  flightField.input.addEventListener("input", () => {
    const ac = getActiveAircraft();
    if (ac) void updateAircraftFields(ac.id, { flight: flightField.input.value });
  });
  gateField.input.addEventListener("input", () => {
    const ac = getActiveAircraft();
    if (ac) void updateAircraftFields(ac.id, { gate: gateField.input.value });
  });
  ronField.input.addEventListener("input", () => {
    const ac = getActiveAircraft();
    if (ac) void updateAircraftFields(ac.id, { ron: ronField.input.value });
  });
  etaField.input.addEventListener("input", () => {
    const ac = getActiveAircraft();
    if (ac) void updateAircraftFields(ac.id, { eta: etaField.input.value });
  });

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
        showToast("FLIGHT LOOKUP OFFLINE — USING MANUAL / CACHED FIELDS", "info");
      }
    })();
  });

  cowlsBtn.addEventListener("click", () => {
    void flushPendingGlobalUndo().finally(() => {
      emitAppEvent("navigate", { page: "cowls" });
    });
  });
  quickRefBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "quickref" }));
  lotoBtn.addEventListener("click", () => {
    void flushPendingGlobalUndo().finally(() => {
      emitAppEvent("navigate", { page: "loto" });
    });
  });
  tasksBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "routines" }));

  commsBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (ac) openAircraftCommsRoom(ac);
  });

  onCompanyPackPrefsChange(renderOverview);
  onAppEvent("aircraft_changed", renderOverview);
  onAppEvent("comms_room_changed", renderOverview);
  onAppEvent("profile_changed", renderOverview);
  if (typeof window !== "undefined") {
    window.addEventListener("online", renderOverview);
    window.addEventListener("offline", renderOverview);
  }

  renderOverview();
}
