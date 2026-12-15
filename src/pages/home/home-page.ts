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

  // 1. Flat Level 0 Aircraft Tail / Nose # Live Lookup Entry Strip + Inline Flush-Right 737 (G-4 / G-5 v2.4.1)
  const launcherCard = document.createElement("div");
  launcherCard.className = "tail-launcher-card dl-full-bleed dl-home-spine";

  const launcherHead = document.createElement("div");
  launcherHead.className = "tail-launcher-head";
  launcherHead.dataset.singleRow = "true";

  const launcherTitle = document.createElement("h2");
  launcherTitle.textContent = "ADD AIRCRAFT";

  const dividerImg = document.createElement("img");
  dividerImg.src = "/b737-divider.png";
  dividerImg.alt = "";
  dividerImg.draggable = false;
  dividerImg.setAttribute("aria-hidden", "true");
  dividerImg.className = "ac-plane-divider-img";

  launcherHead.append(launcherTitle, dividerImg);

  const launcherRow = document.createElement("div");
  launcherRow.className = "nose-launcher-row";

  const tailInput = document.createElement("input");
  tailInput.type = "text";
  tailInput.id = "home-tail-input";
  tailInput.placeholder = "E.G., 8918, N8918Q";
  tailInput.autocomplete = "off";
  tailInput.setAttribute("autocorrect", "off");
  tailInput.setAttribute("autocapitalize", "characters");
  tailInput.setAttribute("enterkeyhint", "go");
  tailInput.maxLength = 12;

  const addAcBtn = document.createElement("button");
  addAcBtn.type = "button";
  addAcBtn.className = "btn-primary btn-icon-sq";
  addAcBtn.id = "btn-home-add-ac";
  setButtonIcon(addAcBtn, "plus", "ADD AIRCRAFT");

  launcherRow.append(tailInput, addAcBtn);

  const matchHeadRow = document.createElement("div");
  matchHeadRow.className = "tail-match-head-row hidden";

  const matchStatusEl = document.createElement("div");
  matchStatusEl.className = "muted tail-match-status";
  matchStatusEl.style.fontSize = "0.74rem";
  matchStatusEl.style.fontWeight = "800";

  const showAllCarriersBtn = document.createElement("button");
  showAllCarriersBtn.type = "button";
  showAllCarriersBtn.className = "btn-secondary btn-xs hidden";
  showAllCarriersBtn.id = "btn-home-show-all-carriers";

  matchHeadRow.append(matchStatusEl, showAllCarriersBtn);

  const matchListEl = document.createElement("div");
  matchListEl.className = "tail-match-list hidden";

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
    const filterActive = getProfile().carrierFilter.length > 0;
    const canToggleCarriers = filterActive && (hiddenCarrierCount > 0 || showAllCarriers);

    showAllCarriersBtn.classList.toggle("hidden", !canToggleCarriers);
    if (canToggleCarriers) {
      showAllCarriersBtn.textContent = showAllCarriers
        ? "FILTER MY CARRIERS"
        : `SHOW ALL CARRIERS (+${hiddenCarrierCount})`;
    }

    if (matches.length === 0) {
      if (filterActive && hiddenCarrierCount > 0) {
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

    for (const m of matches) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = m.isMyFleet ? "tail-match-btn my-fleet" : "tail-match-btn";

      const leftCol = document.createElement("div");
      const tailSpan = document.createElement("div");
      tailSpan.className = "tail-match-tail";
      tailSpan.textContent = m.tail;

      const metaSpan = document.createElement("div");
      metaSpan.className = "tail-match-meta";
      if (m.isCompanyRoster) {
        metaSpan.textContent = m.rosterNose
          ? `${m.fleet} • NOSE ${m.rosterNose}`
          : `${m.fleet} • COMPANY ROSTER`;
      } else {
        const detail = [m.mfr, m.model].filter(Boolean).join(" ").trim();
        const baseMeta =
          m.fleet && detail && detail !== m.fleet
            ? `${m.fleet} • ${detail}`
            : m.fleet || detail || "US REGISTRY";
        metaSpan.textContent =
          m.reg && m.reg !== "TRUST" ? `${baseMeta} • ${m.reg}` : baseMeta;
      }
      leftCol.append(tailSpan, metaSpan);

      const rightCol = document.createElement("div");
      rightCol.className = "tail-match-badges";
      if (m.isCompanyRoster) {
        const rosterPill = document.createElement("span");
        rosterPill.className = "pill";
        rosterPill.textContent = "ROSTER";
        rightCol.appendChild(rosterPill);
      } else if (m.isLeasedTrust) {
        const trustPill = document.createElement("span");
        trustPill.className = "pill pill-blue";
        trustPill.textContent = "LEASED / TRUST";
        rightCol.appendChild(trustPill);
      }
      if (m.etopsRemembered) {
        const pill = document.createElement("span");
        pill.className = "pill pill-amber";
        pill.textContent = "ETOPS";
        rightCol.appendChild(pill);
      } else if (m.isMyFleet && !m.isCompanyRoster) {
        const pill = document.createElement("span");
        pill.className = "pill";
        pill.textContent = "MY FLEET";
        rightCol.appendChild(pill);
      }

      btn.append(leftCol, rightCol);
      btn.addEventListener("click", () => {
        void launchAircraftTail(m.tail);
      });
      matchListEl.appendChild(btn);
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
