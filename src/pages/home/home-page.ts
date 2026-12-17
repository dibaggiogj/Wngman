import { openOrFocusAircraftTab } from "@entities/aircraft/store";
import {
  addHomeNote,
  addHomePhoto,
  clearHomeWorkspace,
  deleteHomePhoto,
  getHomeWorkspace,
  getSortedHomeNotes,
  readHomePhotoBlob,
  stageHomePhotoDeleteWithUndo,
  toggleHomeNote,
  updateHomePhotoBlob
} from "@entities/home-workspace/store";
import {
  isManagedCompanyRosterActive,
  normalizeUnifiedTailLookupPrefix,
  searchTailsUnified,
  type TailLookupMatch
} from "@entities/known-tails/store";
import {
  getCompanyFleetRoster,
  onCompanyPackPrefsChange
} from "@entities/profile/company-pack-prefs";
import {
  getActorStamp,
  getHomeStation3,
  getHomeStationIcao,
  getProfile
} from "@entities/profile/store";
import { createShiftBoardWidget } from "@pages/home/shift-board-widget";
import { createRiskBasedBackupStrip } from "@pages/shared/backup-nudge-strip";
import { createNotepadPhotosWidget } from "@pages/shared/notepad-widget";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { parseTailOrNoseInput } from "@shared/lib/format";
import {
  createDomBtn,
  createDomEl,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
import { setButtonIcon } from "@shared/ui/icons";
import { showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export function mountHomePage(container: HTMLElement): void {
  container.innerHTML = "";

  // 0. Collapsible Multi-Photo SHIFT BOARD Card (Top of HOME)
  const shiftBoardWidget = createShiftBoardWidget();

  // 1. Flat Level 0 Aircraft Tail / Nose # Live Lookup Entry Strip + Inline Flush-Right 737 (G-4 / G-5 v3.0)
  const launcherCard = createDomEl("div", "tail-launcher-card");
  const launcherHead = createDomEl("div", "tail-launcher-head");
  launcherHead.dataset.singleRow = "true";

  const dividerImg = createDomEl("img", "ac-plane-divider-img");
  dividerImg.src = "/b737-divider.png";
  dividerImg.alt = "";
  dividerImg.draggable = false;
  dividerImg.setAttribute("aria-hidden", "true");
  launcherHead.append(createDomEl("h2", undefined, "ADD AIRCRAFT"), dividerImg);

  const launcherRow = createDomEl("div", "nose-launcher-row");
  const tailInput = createDomEl("input", undefined, undefined, "home-tail-input");
  tailInput.type = "text";
  tailInput.placeholder = "E.G., 8918, N8918Q";
  setNonLoginAutofillOff(tailInput);
  tailInput.setAttribute("autocorrect", "off");
  tailInput.setAttribute("autocapitalize", "characters");
  tailInput.setAttribute("enterkeyhint", "go");
  tailInput.maxLength = 12;

  const addAcBtn = createDomBtn(
    "btn-primary btn-icon-sq",
    undefined,
    undefined,
    "btn-home-add-ac"
  );
  setButtonIcon(addAcBtn, "plus", "ADD AIRCRAFT");
  launcherRow.append(tailInput, addAcBtn);

  const matchHeadRow = createDomEl("div", "tail-match-head-row hidden");
  const matchStatusEl = createDomEl("div", "muted tail-match-status");
  matchStatusEl.style.fontSize = "0.74rem";
  matchStatusEl.style.fontWeight = "800";

  const showAllCarriersBtn = createDomBtn(
    "btn-secondary btn-xs hidden",
    undefined,
    undefined,
    "btn-home-show-all-carriers"
  );
  matchHeadRow.append(matchStatusEl, showAllCarriersBtn);

  const matchListEl = createDomEl("div", "tail-match-list hidden");
  launcherCard.append(launcherHead, launcherRow, matchHeadRow, matchListEl);

  // 2. Unified HOME NOTEPAD / PHOTOS Workspace
  const notepadWidget = createNotepadPhotosWidget({
    titlePrefix: "HOME",
    stationForClock: () => getHomeStation3(),
    getNotes: () => getSortedHomeNotes(),
    getPhotos: () => getHomeWorkspace().photos,
    onAddNote: async (text) => {
      await addHomeNote(text, getActorStamp());
    },
    onToggleNote: async (noteId) => {
      await toggleHomeNote(noteId, getActorStamp());
    },
    onCapturePhoto: async (captured) => {
      await addHomePhoto(
        captured.blob,
        captured.width,
        captured.height,
        captured.mimeType
      );
    },
    onLoadPhotoBlob: (photoId) => readHomePhotoBlob(photoId),
    onUpdatePhotoBlob: async (photoId, updated) => {
      await updateHomePhotoBlob(
        photoId,
        updated.blob,
        updated.width,
        updated.height,
        updated.mimeType
      );
    },
    getPhotoStampContext: (photo) => ({
      stationRaw: getHomeStationIcao() || getHomeStation3(),
      capturedAtMs: photo.capturedAt,
      createdAtMs: photo.createdAt
    }),
    onDeletePhoto: async (photoId) => {
      await deleteHomePhoto(photoId);
    },
    onStageUndoDeletePhoto: async (photoId) => {
      await stageHomePhotoDeleteWithUndo(photoId);
    },
    onClearAll: async () => {
      await clearHomeWorkspace();
    }
  });

  const backupStrip = createRiskBasedBackupStrip("home");

  container.append(
    backupStrip.stripEl,
    shiftBoardWidget.cardEl,
    launcherCard,
    notepadWidget.cardEl
  );

  let currentMatches: TailLookupMatch[] = [];
  let searchSeq = 0;
  let lastSearchedNose = "";
  let showAllCarriers = false;
  let hiddenCarrierCount = 0;

  const clearMatches = (): void => {
    currentMatches = [];
    hiddenCarrierCount = 0;
    matchHeadRow.classList.add("hidden");
    matchStatusEl.textContent = "";
    showAllCarriersBtn.classList.add("hidden");
    matchListEl.classList.add("hidden");
    matchListEl.innerHTML = "";
  };

  let isLaunchingTail = false;
  const launchAircraftTail = async (tail: string): Promise<void> => {
    if (isLaunchingTail) return;
    isLaunchingTail = true;
    try {
      const res = await openOrFocusAircraftTab(tail);
      if (!res.ok) {
        showToast(res.error ?? "COULD NOT ADD AIRCRAFT", "error");
        return;
      }
      tailInput.value = "";
      clearMatches();
      emitAppEvent("navigate", { page: "overview" });
    } finally {
      isLaunchingTail = false;
    }
  };

  const renderMatches = (
    targetPrefix: string,
    matches: readonly TailLookupMatch[]
  ): void => {
    matchListEl.innerHTML = "";
    const managedRosterActive = isManagedCompanyRosterActive();
    const filterActive =
      managedRosterActive || getProfile().carrierFilter.length > 0;
    const hasOtherCarrierRows = matches.some((m) => !m.isCompanyRoster);
    const canToggleCarriers = managedRosterActive
      ? hiddenCarrierCount > 0 || (showAllCarriers && hasOtherCarrierRows)
      : filterActive && (hiddenCarrierCount > 0 || showAllCarriers);

    showAllCarriersBtn.classList.toggle("hidden", !canToggleCarriers);
    if (canToggleCarriers) {
      showAllCarriersBtn.textContent = managedRosterActive
        ? showAllCarriers
          ? "HIDE OTHER CARRIERS"
          : `SHOW OTHER CARRIERS (+${hiddenCarrierCount})`
        : showAllCarriers
          ? "FILTER MY CARRIERS"
          : `SHOW ALL CARRIERS (+${hiddenCarrierCount})`;
    }

    if (matches.length === 0) {
      if (managedRosterActive && hiddenCarrierCount > 0) {
        setNonDanglingText(
          matchStatusEl,
          `0 COMPANY ROSTER MATCHES FOR ${targetPrefix}*`
        );
      } else if (filterActive && hiddenCarrierCount > 0) {
        setNonDanglingText(
          matchStatusEl,
          `0 MATCHES IN SELECTED CARRIER(S) FOR ${targetPrefix}*`
        );
      } else {
        setTwoDisplayHeading(
          matchStatusEl,
          `NO US REGISTRY MATCHES FOR ${targetPrefix}*`,
          "PRESS + TO ADD UNLISTED TAIL",
          " — "
        );
      }
      matchHeadRow.classList.remove("hidden");
      matchListEl.classList.add("hidden");
      return;
    }

    matchStatusEl.textContent = `SELECT MATCHING AIRCRAFT (${targetPrefix}*)`;
    matchHeadRow.classList.remove("hidden");
    matchListEl.classList.remove("hidden");

    const appendMatchRow = (m: TailLookupMatch): void => {
      const highlight = managedRosterActive
        ? Boolean(m.isCompanyRoster)
        : m.isMyFleet;
      const btn = createDomBtn(
        highlight ? "tail-match-btn my-fleet" : "tail-match-btn",
        undefined,
        () => {
          void launchAircraftTail(m.tail);
        }
      );

      let metaText: string;
      if (m.isCompanyRoster) {
        metaText = m.rosterNose
          ? `${m.fleet} • NOSE ${m.rosterNose}`
          : `${m.fleet} • COMPANY ROSTER`;
      } else {
        const detail = [m.mfr, m.model].filter(Boolean).join(" ").trim();
        const baseMeta =
          m.fleet && detail && detail !== m.fleet
            ? `${m.fleet} • ${detail}`
            : m.fleet || detail || "US REGISTRY";
        metaText =
          m.reg && m.reg !== "TRUST" ? `${baseMeta} • ${m.reg}` : baseMeta;
      }

      const leftCol = createDomEl("div");
      leftCol.append(
        createDomEl("div", "tail-match-tail", m.tail),
        createDomEl("div", "tail-match-meta", metaText)
      );

      const rightCol = createDomEl("div", "tail-match-badges");
      if (m.isCompanyRoster) {
        rightCol.appendChild(createDomEl("span", "pill", "COMPANY"));
      } else if (m.isLeasedTrust) {
        rightCol.appendChild(
          createDomEl("span", "pill pill-blue", "LEASED / TRUST")
        );
      }
      if (m.etopsRemembered) {
        rightCol.appendChild(createDomEl("span", "pill pill-amber", "ETOPS"));
      } else if (!managedRosterActive && m.isMyFleet && !m.isCompanyRoster) {
        rightCol.appendChild(createDomEl("span", "pill", "MY FLEET"));
      }

      btn.append(leftCol, rightCol);
      matchListEl.appendChild(btn);
    };

    if (managedRosterActive) {
      const companyMatches = matches.filter((m) => m.isCompanyRoster);
      const otherMatches = matches.filter((m) => !m.isCompanyRoster);
      for (const m of companyMatches) appendMatchRow(m);
      if (otherMatches.length > 0) {
        matchListEl.appendChild(
          createDomEl("div", "tail-match-group-head", "OTHER CARRIERS")
        );
        for (const m of otherMatches) appendMatchRow(m);
      }
      return;
    }

    for (const m of matches) {
      appendMatchRow(m);
    }
  };

  const runLiveInputLookup = (preserveShowAll = false): void => {
    const unified = normalizeUnifiedTailLookupPrefix(tailInput.value);
    const rawAlnum = tailInput.value
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    const hasRosterQuery =
      getCompanyFleetRoster().length > 0 && rawAlnum.length >= 3;
    if (!unified && !hasRosterQuery) {
      searchSeq += 1;
      lastSearchedNose = "";
      showAllCarriers = false;
      clearMatches();
      return;
    }

    const displayPrefix =
      unified?.targetPrefix ?? tailInput.value.trim().toUpperCase();
    if (!preserveShowAll && displayPrefix !== lastSearchedNose) {
      showAllCarriers = false;
    }
    lastSearchedNose = displayPrefix;

    searchSeq += 1;
    const reqId = searchSeq;
    const prof = getProfile();

    void (async () => {
      let latestHidden = 0;
      const matches = await searchTailsUnified(
        tailInput.value,
        prof.myFleets.fleets,
        prof.myFleets.gaEnabled,
        {
          carrierFilter: prof.carrierFilter,
          showAllCarriers,
          onHiddenCarrierCount: (cnt) => {
            latestHidden = cnt;
          }
        }
      );
      if (reqId !== searchSeq) return;
      hiddenCarrierCount = latestHidden;
      currentMatches = matches;
      renderMatches(displayPrefix, matches);
    })();
  };

  showAllCarriersBtn.addEventListener("click", () => {
    showAllCarriers = !showAllCarriers;
    runLiveInputLookup(true);
  });

  const handleSubmitTailInput = (): void => {
    const cleanRaw = tailInput.value.trim().toUpperCase();
    if (
      currentMatches.length === 1 &&
      currentMatches[0]?.isCompanyRoster &&
      currentMatches[0].rosterNose &&
      currentMatches[0].rosterNose === cleanRaw
    ) {
      void launchAircraftTail(currentMatches[0].tail);
      return;
    }
    const parsed = parseTailOrNoseInput(tailInput.value);
    if (parsed.kind === "tail") {
      void launchAircraftTail(parsed.normalized);
      return;
    }
    if (parsed.kind === "nose") {
      if (currentMatches.length === 1 && currentMatches[0]) {
        void launchAircraftTail(currentMatches[0].tail);
        return;
      }
      if (currentMatches.length > 1) {
        showToast("TAP YOUR EXACT TAIL NUMBER BELOW", "info");
        return;
      }
      showToast("ENTER FULL US N-NUMBER (E.G., N8712L)", "info");
      return;
    }
    showToast("ENTER A VALID TAIL NUMBER OR 3–4 DIGIT NOSE", "error");
  };

  tailInput.addEventListener("input", () => runLiveInputLookup(false));
  tailInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      handleSubmitTailInput();
    }
  });
  addAcBtn.addEventListener("click", handleSubmitTailInput);

  onAppEvent("home_workspace_changed", () => {
    shiftBoardWidget.refresh();
    notepadWidget.refresh();
  });

  onCompanyPackPrefsChange(() => {
    shiftBoardWidget.refresh();
    if (tailInput.value.trim()) {
      runLiveInputLookup();
    }
  });

  onAppEvent("profile_changed", () => {
    shiftBoardWidget.refresh();
    notepadWidget.refresh();
    if (tailInput.value.trim()) {
      runLiveInputLookup();
    }
  });

  shiftBoardWidget.refresh();
  notepadWidget.refresh();
}
