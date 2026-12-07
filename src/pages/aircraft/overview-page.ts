import {
  buildCloseoutBlockedLabel,
  buildCloseoutCowlWarning,
  computeAircraftSafetyCounts,
  getCowlsButtonVisual,
  getLotoButtonVisual
} from "@entities/aircraft/model";
import {
  addAircraftNote,
  addAircraftPhoto,
  clearAircraftNotepadAndPhotos,
  closeOutAircraftTab,
  deleteAircraftPhoto,
  getActiveAircraft,
  getOpenAircraftTabs,
  readAircraftPhotoBlob,
  refreshAircraftFlightData,
  setAircraftFleet,
  toggleAircraftEtops,
  toggleAircraftNote,
  undoLastAircraftTask,
  updateAircraftFields,
  updateAircraftPhotoBlob
} from "@entities/aircraft/store";
import {
  getHomeStation3,
  getHomeStationIcao,
  getProfile
} from "@entities/profile/store";
import { getAircraftCommsVisualState } from "@features/crew-comms/ac-sync";
import { openAircraftCommsRoom } from "@features/crew-comms/comms-client";
import { createAircraftOverviewToolbar } from "@pages/aircraft/overview-toolbar";
import { createNotepadPhotosWidget } from "@pages/shared/notepad-widget";
import { ALL_OEM_GROUPS, sortFleetCodes } from "@shared/config/fleets";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { setButtonIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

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

function openAircraftFleetPickerModal(
  aircraftId: string,
  currentFleet: string
): void {
  const prof = getProfile();
  const myFleets = sortFleetCodes(prof.myFleets.fleets);
  const myFleetSet = new Set(myFleets);

  openCustomModal({
    title: "SELECT AIRCRAFT FLEET",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      if (myFleets.length > 0) {
        const myHead = document.createElement("div");
        myHead.className = "doc-bucket-head";
        myHead.textContent = "MY FLEETS";
        bodyEl.appendChild(myHead);

        const myRow = document.createElement("div");
        myRow.className = "fleet-pill-row";
        for (const fleet of myFleets) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className =
            fleet === currentFleet ? "fleet-pill-btn active" : "fleet-pill-btn";
          btn.textContent = fleet;
          btn.addEventListener("click", () => {
            void setAircraftFleet(aircraftId, fleet);
            handle.close();
          });
          myRow.appendChild(btn);
        }
        bodyEl.appendChild(myRow);
      }

      const otherHead = document.createElement("div");
      otherHead.className = "doc-bucket-head";
      otherHead.textContent = "ALL OTHER FLEETS";
      bodyEl.appendChild(otherHead);

      const accList = document.createElement("div");
      accList.className = "oem-accordion-list";

      for (const group of ALL_OEM_GROUPS) {
        if (group.category === "GA" && !prof.myFleets.gaEnabled) {
          continue;
        }
        const remaining = group.fleets.filter((f) => !myFleetSet.has(f));
        if (remaining.length === 0) continue;

        const acc = document.createElement("div");
        acc.className = "oem-accordion";

        const headBtn = document.createElement("button");
        headBtn.type = "button";
        headBtn.className = "oem-acc-head";
        const labelSpan = document.createElement("span");
        setNonDanglingText(labelSpan, group.label);
        const chevSpan = document.createElement("span");
        chevSpan.textContent = "▾";
        headBtn.append(labelSpan, chevSpan);

        const body = document.createElement("div");
        body.className = "oem-acc-body hidden";

        for (const fleet of remaining) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className =
            fleet === currentFleet ? "fleet-toggle-chip active" : "fleet-toggle-chip";
          chip.textContent = fleet;
          chip.addEventListener("click", () => {
            void setAircraftFleet(aircraftId, fleet);
            handle.close();
          });
          body.appendChild(chip);
        }

        headBtn.addEventListener("click", () => {
          body.classList.toggle("hidden");
        });

        acc.append(headBtn, body);
        accList.appendChild(acc);
      }

      bodyEl.appendChild(accList);
    }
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
  input.readOnly = readOnly;
  wrap.append(lbl, input);
  return { wrap, input };
}

export function mountOverviewPage(container: HTMLElement): void {
  container.innerHTML = "";

  // 1. Identity & Flight Info Card
  const infoCard = document.createElement("div");
  infoCard.className = "card";

  const idBox = document.createElement("div");
  idBox.className = "ac-identity-box";

  const tailEl = document.createElement("span");
  tailEl.className = "ac-identity-tail";
  tailEl.textContent = "---";

  const rightFlags = document.createElement("div");
  rightFlags.style.display = "inline-flex";
  rightFlags.style.gap = "6px";
  rightFlags.style.alignItems = "center";

  const etopsBtn = document.createElement("button");
  etopsBtn.type = "button";
  etopsBtn.className = "etops-flag";
  etopsBtn.textContent = "NON-ETOPS";

  const fleetBtn = document.createElement("button");
  fleetBtn.type = "button";
  fleetBtn.className = "ac-identity-fleet";
  fleetBtn.textContent = "SET FLEET ▾";

  rightFlags.append(etopsBtn, fleetBtn);
  idBox.append(tailEl, rightFlags);

  const infoGrid = document.createElement("div");
  infoGrid.className = "ac-info-grid";

  const rowOneGroup = document.createElement("div");
  rowOneGroup.className = "ac-flight-row-primary";
  const flightField = makeLabeledInput("FLIGHT #", "---", false, "ac-field-flight");
  const staField = makeLabeledInput("STA", "---", true, "ac-field-sta");
  const gateField = makeLabeledInput("GATE", "---", false, "ac-field-gate");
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
  infoCard.append(idBox, infoGrid);

  // 2. 737 Section Divider
  const dividerEl = document.createElement("div");
  dividerEl.className = "ac-plane-divider";
  dividerEl.setAttribute("aria-hidden", "true");
  const dividerImg = document.createElement("img");
  dividerImg.src = "/b737-divider.png";
  dividerImg.alt = "";
  dividerImg.className = "ac-plane-divider-img";
  dividerEl.appendChild(dividerImg);

  // 3. 5-Button Action Grid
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

  const tasksUndoCell = document.createElement("div");
  tasksUndoCell.className = "ac-tasks-undo-cell";

  const tasksBtn = document.createElement("button");
  tasksBtn.type = "button";
  tasksBtn.className = "ac-action-btn ac-tasks-btn";
  tasksBtn.textContent = "TASKS";

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "ac-action-btn btn-undo-ac";
  undoBtn.textContent = "↩ UNDO";

  tasksUndoCell.append(tasksBtn, undoBtn);

  const commsBtn = document.createElement("button");
  commsBtn.type = "button";
  commsBtn.className = "ac-action-btn btn-comms-ac sync-offline";
  commsBtn.textContent = "CREW COMMS";

  actionGrid.append(cowlsBtn, quickRefBtn, lotoBtn, tasksUndoCell, commsBtn);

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
    onAddNote: async (text) => {
      const ac = getActiveAircraft();
      if (ac) await addAircraftNote(ac.id, text);
    },
    onToggleNote: async (noteId) => {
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
    onClearAll: async () => {
      const ac = getActiveAircraft();
      if (ac) await clearAircraftNotepadAndPhotos(ac.id);
    }
  });

  // 5. Safety-Gated Closeout Button
  const closeoutBtn = document.createElement("button");
  closeoutBtn.type = "button";
  closeoutBtn.className = "btn-closeout btn-full";
  closeoutBtn.textContent = "CLOSE OUT & ARCHIVE LOCALLY";

  container.append(
    infoCard,
    dividerEl,
    actionGrid,
    overviewToolbar.cardEl,
    notepadWidget.cardEl,
    closeoutBtn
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
    etopsBtn.textContent = ac.etops ? "ETOPS" : "NON-ETOPS";
    etopsBtn.classList.toggle("is-etops", ac.etops);
    fleetBtn.textContent = ac.fleet ? `${ac.fleet} ▾` : "SET FLEET ▾";

    syncInputValueSafely(flightField.input, ac.flight);
    staField.input.value = ac.arrivalStation || getHomeStation3() || "---";
    syncInputValueSafely(gateField.input, ac.gate);
    syncInputValueSafely(ronField.input, ac.ron);
    syncInputValueSafely(etaField.input, ac.eta);
    statusField.input.value = ac.lookingUp
      ? "LOOKING UP..."
      : ac.status || "READY";

    refreshBtn.classList.toggle("spinning", ac.lookingUp);
    refreshBtn.disabled = ac.lookingUp;

    const cowlVis = getCowlsButtonVisual(ac);
    setOverviewButtonLabel(cowlsBtn, cowlVis.label);
    cowlsBtn.className =
      cowlVis.state === "open"
        ? "ac-action-btn status-open"
        : cowlVis.state === "verified"
          ? "ac-action-btn status-verified"
          : "ac-action-btn";

    const lotoVis = getLotoButtonVisual(ac);
    setOverviewButtonLabel(lotoBtn, lotoVis.label);
    lotoBtn.className =
      lotoVis.state === "open"
        ? "ac-action-btn status-open"
        : lotoVis.state === "verified"
          ? "ac-action-btn status-verified"
          : "ac-action-btn";

    undoBtn.disabled = ac.undoStack.length === 0;

    const commsVis = getAircraftCommsVisualState(ac);
    commsBtn.className = `ac-action-btn btn-comms-ac ${commsVis.tone}`;
    setOverviewButtonLabel(commsBtn, commsVis.label);

    const safety = computeAircraftSafetyCounts(ac);
    closeoutBtn.classList.toggle("blocked", safety.hasOpenSafetyItem);
    setOverviewButtonLabel(closeoutBtn, buildCloseoutBlockedLabel(ac));

    renderedAircraftId = ac.id;
    overviewToolbar.refresh();
    notepadWidget.refresh();
  };

  etopsBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (ac) void toggleAircraftEtops(ac.id);
  });

  fleetBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (ac) openAircraftFleetPickerModal(ac.id, ac.fleet);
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
    void (async () => {
      const res = await refreshAircraftFlightData(ac.id, true);
      if (res.ok) {
        showToast("FLIGHT DATA UPDATED", "success");
      } else {
        showToast("FLIGHT LOOKUP OFFLINE — USING MANUAL / CACHED FIELDS", "info");
      }
    })();
  });

  cowlsBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "cowls" }));
  quickRefBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "quickref" }));
  lotoBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "loto" }));
  tasksBtn.addEventListener("click", () => emitAppEvent("navigate", { page: "routines" }));

  undoBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    void (async () => {
      const title = await undoLastAircraftTask(ac.id);
      if (title) {
        showToast(`UNDID TASK: ${title}`, "info");
      }
    })();
  });

  commsBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (ac) openAircraftCommsRoom(ac);
  });

  closeoutBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    const safety = computeAircraftSafetyCounts(ac);
    if (safety.hasOpenSafetyItem) {
      showToast(buildCloseoutBlockedLabel(ac), "error");
      return;
    }

    const photoNote =
      ac.photos.length > 0
        ? `\n\nNOTE: ${ac.photos.length} LOCAL PHOTO(S) ATTACHED TO THIS AIRCRAFT WILL BE DELETED.`
        : "";
    const cowlWarn = buildCloseoutCowlWarning(ac.openedHistory);

    void (async () => {
      const ok = await openConfirmModal({
        flashingWarningText: cowlWarn || undefined,
        flashingWarningItems: ac.openedHistory,
        message: `ARCHIVE ${ac.tail} TO 30-DAY LOCAL WORK HISTORY AND CLOSE THIS TAB?${photoNote}`,
        confirmLabel: "CLOSE OUT",
        cancelLabel: "CANCEL",
        tone: "success"
      });
      if (!ok) return;
      const res = await closeOutAircraftTab(ac.id);
      if (!res.ok) {
        showToast(res.error ?? "CLOSE OUT BLOCKED", "error");
        return;
      }
      showToast(`${ac.tail} ARCHIVED TO WORK HISTORY`, "success");
      const remaining = getOpenAircraftTabs();
      emitAppEvent("navigate", {
        page: remaining.length > 0 ? "overview" : "home",
        pushHistory: false
      });
    })();
  });

  onAppEvent("aircraft_changed", renderOverview);
  onAppEvent("comms_room_changed", renderOverview);
  onAppEvent("profile_changed", renderOverview);

  renderOverview();
}
