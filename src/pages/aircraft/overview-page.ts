import {
  getCowlsButtonVisual,
  getLotoButtonVisual
} from "@entities/aircraft/model";
import {
  addAircraftNote,
  addAircraftPhoto,
  clearAircraftNotepadAndPhotos,
  deleteAircraftPhoto,
  getActiveAircraft,
  readAircraftPhotoBlob,
  stageAircraftPhotoDeleteWithUndo,
  toggleAircraftNote,
  updateAircraftPhotoBlob
} from "@entities/aircraft/store";
import { onCompanyPackPrefsChange } from "@entities/profile/company-pack-prefs";
import {
  getHomeStation3,
  getHomeStationIcao,
  isCrewUnlocked
} from "@entities/profile/store";
import { getAircraftCommsVisualState } from "@features/crew-comms/ac-sync";
import { openAircraftCommsRoom } from "@features/crew-comms/comms-client";
import {
  createOverviewTopFlightBlock,
  setOverviewButtonLabel
} from "@pages/aircraft/overview-flight-strip";
import { createAircraftOverviewToolbar } from "@pages/aircraft/overview-toolbar";
import { createOverviewBottomUtilityBar } from "@pages/aircraft/remove-rail-modal";
import { createNotepadPhotosWidget } from "@pages/shared/notepad-widget";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { createDomBtn, createDomEl } from "@shared/ui/dom";
import { createStatusSilhouette } from "@shared/ui/icons";
import { flushPendingGlobalUndo } from "@shared/ui/undo-toast";

export function mountOverviewPage(container: HTMLElement): void {
  container.innerHTML = "";

  // 1. Identity & Flight Info Block (G-5 Unboxed Canvas Section)
  const flightBlock = createOverviewTopFlightBlock();

  // 3. Symmetric 2x2 Action Grid Above Full-Width CREW COMMS
  const actionGrid = createDomEl("div", "ac-action-grid");

  const cowlsBtn = createDomBtn("ac-action-btn", "COWLS / DOORS");
  const quickRefBtn = createDomBtn("ac-action-btn", "QUICK REF");
  const lotoBtn = createDomBtn("ac-action-btn", "LOTO • CLEAR");
  const tasksBtn = createDomBtn("ac-action-btn ac-tasks-btn", "TASKS");
  const commsBtn = createDomBtn(
    "ac-action-btn btn-comms-ac sync-offline",
    "CREW COMMS"
  );

  actionGrid.append(cowlsBtn, quickRefBtn, lotoBtn, tasksBtn, commsBtn);

  // 3b. Unlabeled Fixed (Non-Scrolling) TOOL BAR & TOOL BAG Card
  const overviewToolbar = createAircraftOverviewToolbar();

  // 4. Tail-Scoped NOTEPAD / PHOTOS Widget
  const notepadWidget = createNotepadPhotosWidget({
    titlePrefix: "AIRCRAFT",
    stationForClock: () =>
      getActiveAircraft()?.arrivalStation || getHomeStation3(),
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
  const bottomUtilityBar = createOverviewBottomUtilityBar(
    setOverviewButtonLabel
  );

  container.append(
    flightBlock.infoCard,
    actionGrid,
    overviewToolbar.cardEl,
    notepadWidget.cardEl,
    bottomUtilityBar.rowEl
  );

  let renderedAircraftId = "";

  const renderOverview = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    flightBlock.syncFlightBlock(ac, renderedAircraftId);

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
    if (
      commsVis.tone === "sync-live" &&
      /\b[1-9]\d*\s+ACTIVE\b/.test(commsVis.label)
    ) {
      const commsDot = createDomEl("span", "ac-comms-active-dot");
      commsDot.appendChild(createStatusSilhouette("comms"));
      commsBtn.prepend(commsDot);
    }

    bottomUtilityBar.refresh(ac);

    renderedAircraftId = ac.id;
    overviewToolbar.refresh();
    notepadWidget.refresh();
  };

  cowlsBtn.addEventListener("click", () => {
    void flushPendingGlobalUndo().finally(() => {
      emitAppEvent("navigate", { page: "cowls" });
    });
  });
  quickRefBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "quickref" })
  );
  lotoBtn.addEventListener("click", () => {
    void flushPendingGlobalUndo().finally(() => {
      emitAppEvent("navigate", { page: "loto" });
    });
  });
  tasksBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "routines" })
  );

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
