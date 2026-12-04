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
import { createNotepadPhotosWidget } from "@pages/shared/notepad-widget";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { parseTailOrNoseInput } from "@shared/lib/format";
import { showToast } from "@shared/ui/toast-modal";

export function mountHomePage(container: HTMLElement): void {
  container.innerHTML = "";

  // 1. Aircraft Tail / 3-4 Digit Nose Prefix Launcher Card
  const launcherCard = document.createElement("div");
  launcherCard.className = "card";

  const launcherTitle = document.createElement("h2");
  launcherTitle.textContent = "ADD AIRCRAFT BY TAIL NUMBER";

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

  const matchStatusEl = document.createElement("div");
  matchStatusEl.className = "muted hidden";
  matchStatusEl.style.fontSize = "0.74rem";
  matchStatusEl.style.fontWeight = "800";

  const matchListEl = document.createElement("div");
  matchListEl.className = "tail-match-list hidden";

  launcherCard.append(launcherTitle, launcherRow, matchStatusEl, matchListEl);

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

  const clearMatches = (): void => {
    currentMatches = [];
    matchStatusEl.classList.add("hidden");
    matchStatusEl.textContent = "";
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
    if (matches.length === 0) {
      matchStatusEl.textContent = `NO US REGISTRY MATCHES FOR N${noseDigits}* — ENTER FULL TAIL NUMBER`;
      matchStatusEl.classList.remove("hidden");
      matchListEl.classList.add("hidden");
      return;
    }

    matchStatusEl.textContent = `SELECT MATCHING AIRCRAFT FOR NOSE ${noseDigits}:`;
    matchStatusEl.classList.remove("hidden");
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
      metaSpan.textContent =
        m.fleet && detail && detail !== m.fleet
          ? `${m.fleet} • ${detail}`
          : m.fleet || detail || "US REGISTRY";
      leftCol.append(tailSpan, metaSpan);

      const rightCol = document.createElement("div");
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

  const runLiveInputLookup = (): void => {
    const parsed = parseTailOrNoseInput(tailInput.value);
    if (parsed.kind !== "nose") {
      searchSeq += 1;
      clearMatches();
      return;
    }

    searchSeq += 1;
    const reqId = searchSeq;
    const prof = getProfile();

    void (async () => {
      const matches = await searchTailsByNosePrefix(
        parsed.normalized,
        prof.myFleets.fleets,
        prof.myFleets.gaEnabled
      );
      if (reqId !== searchSeq) return;
      currentMatches = matches;
      renderMatches(parsed.normalized, matches);
    })();
  };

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

  tailInput.addEventListener("input", runLiveInputLookup);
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
