import { openOrFocusAircraftTab } from "@entities/aircraft/store";
import {
  addHomeNote,
  addHomePhoto,
  clearHomeWorkspace,
  deleteHomePhoto,
  getHomeWorkspace,
  getSortedHomeNotes,
  readHomePhotoBlob,
  toggleHomeNote
} from "@entities/home-workspace/store";
import {
  searchTailsByNosePrefix,
  type TailLookupMatch
} from "@entities/known-tails/store";
import {
  getActorStamp,
  getHomeStation3,
  getProfile
} from "@entities/profile/store";
import type { AssignmentRow } from "@features/qr-sync/assignment-qr";
import { openQrScannerModal } from "@features/qr-sync/qr-modals";
import { createNotepadPhotosWidget } from "@pages/shared/notepad-widget";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { parseTailOrNoseInput } from "@shared/lib/format";
import { showToast } from "@shared/ui/toast-modal";

function createQrScanSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const paths = [
    "M3 7V5a2 2 0 0 1 2-2h2",
    "M17 3h2a2 2 0 0 1 2 2v2",
    "M21 17v2a2 2 0 0 1-2 2h-2",
    "M7 21H5a2 2 0 0 1-2-2v-2",
    "M7 7h3v3H7z",
    "M14 7h3v3h-3z",
    "M7 14h3v3H7z",
    "M14 14h3v3h-3z"
  ];
  for (const d of paths) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

function openHomeAssignmentScanner(): void {
  let pendingBatchId = "";
  let pendingTotalParts = 0;
  const collectedParts = new Map<number, readonly AssignmentRow[]>();

  openQrScannerModal({
    title: "SCAN SHIFT ASSIGNMENT QR",
    rawHandler: async (rawText, controls) => {
      const [{ decodeAssignmentQrText }, { openAssignmentConfirmModal }] =
        await Promise.all([
          import("@features/qr-sync/assignment-qr"),
          import("@pages/home/assignment-confirm-modal")
        ]);
      const decoded = decodeAssignmentQrText(rawText);
      if (!decoded.ok) {
        if (decoded.redirectToast) {
          controls.closeScanner();
          showToast(decoded.redirectToast, "info");
          return true;
        }
        controls.setStatus(decoded.error);
        showToast(decoded.error, "error");
        return false;
      }

      if (decoded.kind === "tail_card") {
        controls.closeScanner();
        await openAssignmentConfirmModal([decoded.row], "HANGAR RON CARD");
        return true;
      }

      if (decoded.totalParts === 1) {
        controls.closeScanner();
        await openAssignmentConfirmModal(decoded.rows, "SHIFT ASSIGNMENT BOARD");
        return true;
      }

      if (pendingBatchId !== decoded.batchId || pendingTotalParts !== decoded.totalParts) {
        pendingBatchId = decoded.batchId;
        pendingTotalParts = decoded.totalParts;
        collectedParts.clear();
      }
      collectedParts.set(decoded.partIndex, decoded.rows);

      if (collectedParts.size >= decoded.totalParts) {
        const merged: AssignmentRow[] = [];
        for (let p = 1; p <= decoded.totalParts; p++) {
          const partRows = collectedParts.get(p);
          if (partRows) merged.push(...partRows);
        }
        controls.closeScanner();
        await openAssignmentConfirmModal(
          merged,
          `SHIFT ASSIGNMENT BOARD (${merged.length} A/C)`
        );
        return true;
      }

      const missingParts: number[] = [];
      for (let p = 1; p <= decoded.totalParts; p++) {
        if (!collectedParts.has(p)) missingParts.push(p);
      }
      const nextPart = missingParts[0] ?? 2;
      controls.setStatus(
        `✓ PART ${decoded.partIndex} OF ${decoded.totalParts} SCANNED — NOW SCAN PART ${nextPart} OF ${decoded.totalParts}`
      );
      controls.setExtraAction(`LOAD PART ${decoded.partIndex} ONLY`, () => {
        const partialRows: AssignmentRow[] = [];
        for (const rows of collectedParts.values()) partialRows.push(...rows);
        controls.closeScanner();
        void openAssignmentConfirmModal(partialRows, "PARTIAL ASSIGNMENT BOARD");
      });
      showToast(
        `PART ${decoded.partIndex}/${decoded.totalParts} CAPTURED — ALIGN PART ${nextPart}`,
        "info"
      );
      return false;
    }
  });
}

export function mountHomePage(container: HTMLElement): void {
  container.innerHTML = "";

  // 1. Aircraft Tail / 3-4 Digit Nose Prefix Launcher Card
  const launcherCard = document.createElement("div");
  launcherCard.className = "card";

  const launcherHead = document.createElement("div");
  launcherHead.className = "home-launcher-head";

  const launcherTitle = document.createElement("h2");
  launcherTitle.textContent = "ADD AIRCRAFT BY TAIL NUMBER";

  const scanBoardBtn = document.createElement("button");
  scanBoardBtn.type = "button";
  scanBoardBtn.className = "btn-home-scan";
  scanBoardBtn.id = "btn-home-scan-qr";
  scanBoardBtn.title = "SCAN SHIFT ASSIGNMENT OR AIRCRAFT QR";
  scanBoardBtn.setAttribute("aria-label", "SCAN ASSIGNMENT QR");
  const scanLbl = document.createElement("span");
  scanLbl.textContent = "SCAN";
  scanBoardBtn.append(createQrScanSvg(), scanLbl);
  scanBoardBtn.addEventListener("click", openHomeAssignmentScanner);

  launcherHead.append(launcherTitle, scanBoardBtn);

  const launcherRow = document.createElement("div");
  launcherRow.className = "nose-launcher-row";

  const tailInput = document.createElement("input");
  tailInput.type = "text";
  tailInput.id = "home-tail-input";
  tailInput.placeholder = "ENTER TAIL (N8712L) OR 3–4 DIGIT NOSE...";
  tailInput.autocomplete = "off";
  tailInput.maxLength = 10;

  const addAcBtn = document.createElement("button");
  addAcBtn.type = "button";
  addAcBtn.className = "btn-primary";
  addAcBtn.id = "btn-home-add-ac";
  addAcBtn.textContent = "ADD A/C";

  launcherRow.append(tailInput, addAcBtn);

  const matchHeadRow = document.createElement("div");
  matchHeadRow.className = "tail-match-head-row hidden";

  const matchStatusEl = document.createElement("div");
  matchStatusEl.className = "muted";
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

  // 2. 737 Section Divider
  const dividerEl = document.createElement("div");
  dividerEl.className = "ac-plane-divider";
  dividerEl.setAttribute("aria-hidden", "true");

  const dividerImg = document.createElement("img");
  dividerImg.src = "/b737-divider.png";
  dividerImg.alt = "";
  dividerImg.className = "ac-plane-divider-img";
  dividerEl.appendChild(dividerImg);

  // 3. Unified HOME NOTEPAD / PHOTOS Card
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
    onDeletePhoto: async (photoId) => {
      await deleteHomePhoto(photoId);
    },
    onClearAll: async () => {
      await clearHomeWorkspace();
    }
  });

  container.append(launcherCard, dividerEl, notepadWidget.cardEl);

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

  const launchAircraftTail = async (tail: string): Promise<void> => {
    const res = await openOrFocusAircraftTab(tail);
    if (!res.ok) {
      showToast(res.error ?? "COULD NOT ADD AIRCRAFT", "error");
      return;
    }
    tailInput.value = "";
    clearMatches();
    emitAppEvent("navigate", { page: "overview" });
  };

  const renderMatches = (noseDigits: string, matches: readonly TailLookupMatch[]): void => {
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
      matchStatusEl.textContent =
        filterActive && hiddenCarrierCount > 0
          ? `0 MATCHES IN SELECTED CARRIER(S) FOR N${noseDigits}*`
          : `NO US REGISTRY MATCHES FOR N${noseDigits}* — ENTER FULL TAIL NUMBER`;
      matchHeadRow.classList.remove("hidden");
      matchListEl.classList.add("hidden");
      return;
    }

    matchStatusEl.textContent = `SELECT MATCHING AIRCRAFT FOR NOSE ${noseDigits}:`;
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
      const detail = [m.mfr, m.model].filter(Boolean).join(" ").trim();
      const baseMeta =
        m.fleet && detail && detail !== m.fleet
          ? `${m.fleet} • ${detail}`
          : m.fleet || detail || "US REGISTRY";
      metaSpan.textContent =
        m.reg && m.reg !== "TRUST" ? `${baseMeta} • ${m.reg}` : baseMeta;
      leftCol.append(tailSpan, metaSpan);

      const rightCol = document.createElement("div");
      rightCol.className = "tail-match-badges";
      if (m.isLeasedTrust) {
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
      } else if (m.isMyFleet) {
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
    const parsed = parseTailOrNoseInput(tailInput.value);
    if (parsed.kind !== "nose") {
      searchSeq += 1;
      lastSearchedNose = "";
      showAllCarriers = false;
      clearMatches();
      return;
    }

    if (!preserveShowAll && parsed.normalized !== lastSearchedNose) {
      showAllCarriers = false;
    }
    lastSearchedNose = parsed.normalized;

    searchSeq += 1;
    const reqId = searchSeq;
    const prof = getProfile();

    void (async () => {
      let latestHidden = 0;
      const matches = await searchTailsByNosePrefix(
        parsed.normalized,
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
      renderMatches(parsed.normalized, matches);
    })();
  };

  showAllCarriersBtn.addEventListener("click", () => {
    showAllCarriers = !showAllCarriers;
    runLiveInputLookup(true);
  });

  const handleSubmitTailInput = (): void => {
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
    notepadWidget.refresh();
  });

  onAppEvent("profile_changed", () => {
    notepadWidget.refresh();
    if (tailInput.value.trim()) {
      runLiveInputLookup();
    }
  });

  notepadWidget.refresh();
}
