import {
  addAircraftNote,
  getAircraftById,
  getOpenAircraftTabs,
  openOrFocusAircraftTab,
  updateAircraftFields
} from "@entities/aircraft/store";
import {
  searchTailsByNosePrefix,
  type TailLookupMatch
} from "@entities/known-tails/store";
import {
  parseOcrHomeBoard,
  type OcrLineLike
} from "@entities/loto-config/home-formats";
import { getAllHomeBoardFormats } from "@entities/loto-config/store";
import { getProfile } from "@entities/profile/store";
import {
  buildAssignmentNoteLines,
  doesMechanicCellMatchProfile,
  normalizeChecklistNoteKey,
  type AssignmentRow
} from "@features/qr-sync/assignment-qr";
import { LIMITS } from "@shared/config/constants";
import { emitAppEvent } from "@shared/lib/events";
import { parseTailOrNoseInput } from "@shared/lib/format";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

interface ResolvedAssignmentEntry {
  readonly index: number;
  readonly row: AssignmentRow;
  readonly matchedMechanic: boolean;
  readonly noseCandidates: readonly TailLookupMatch[];
  selectedTail: string;
  checked: boolean;
}

async function buildResolvedEntries(
  rows: readonly AssignmentRow[]
): Promise<ResolvedAssignmentEntry[]> {
  const prof = getProfile();
  const entries: ResolvedAssignmentEntry[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const matched = doesMechanicCellMatchProfile(
      row.mechanics,
      prof.lastName,
      prof.firstInitial
    );
    const parsedAc = parseTailOrNoseInput(row.acRaw);

    let candidates: TailLookupMatch[] = [];
    let defaultTail = "";

    if (parsedAc.kind === "tail") {
      defaultTail = parsedAc.normalized;
    } else if (parsedAc.kind === "nose") {
      candidates = await searchTailsByNosePrefix(
        parsedAc.normalized,
        prof.myFleets.fleets,
        prof.myFleets.gaEnabled,
        { carrierFilter: prof.carrierFilter, showAllCarriers: false }
      );
      if (candidates.length === 0 && prof.carrierFilter.length > 0) {
        candidates = await searchTailsByNosePrefix(
          parsedAc.normalized,
          prof.myFleets.fleets,
          prof.myFleets.gaEnabled,
          { carrierFilter: prof.carrierFilter, showAllCarriers: true }
        );
      }
      if (candidates.length === 1 && candidates[0]) {
        defaultTail = candidates[0].tail;
      } else if (candidates.length > 1) {
        const tier1Hits = candidates.filter((c) => (c.tier ?? 1) === 1);
        defaultTail =
          tier1Hits.length === 1 && tier1Hits[0]
            ? tier1Hits[0].tail
            : (candidates[0]?.tail ?? "");
      } else {
        defaultTail = `N${parsedAc.normalized}`;
      }
    } else {
      const fallbackClean = row.acRaw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      defaultTail = fallbackClean
        ? fallbackClean.startsWith("N")
          ? fallbackClean
          : `N${fallbackClean}`
        : "";
    }

    entries.push({
      index: i,
      row,
      matchedMechanic: matched,
      noseCandidates: candidates,
      selectedTail: defaultTail,
      checked: rows.length === 1 ? true : matched
    });
  }

  return entries;
}

export interface AssignmentOcrSession {
  readonly ocrResult: {
    readonly lines: readonly OcrLineLike[];
    readonly structuredText: string;
  };
  readonly initialFormatId: string;
}

export async function openAssignmentConfirmModal(
  rows: readonly AssignmentRow[],
  sourceLabel: string,
  ocrSession?: AssignmentOcrSession
): Promise<void> {
  if (rows.length === 0 && !ocrSession) return;
  let entries = await buildResolvedEntries(rows);
  let matchedEntries = entries.filter((e) => e.matchedMechanic);
  let otherEntries = entries.filter((e) => !e.matchedMechanic);
  let showAllBoard = matchedEntries.length === 0;
  let selectedFormatId = ocrSession?.initialFormatId || "auto";
  let matchedFormatName = "";

  openCustomModal({
    title: sourceLabel,
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const ocrFormatBar = document.createElement("div");
      ocrFormatBar.className = ocrSession
        ? "paste-format-bar"
        : "paste-format-bar hidden";

      const ocrFormatSelect = document.createElement("select");
      ocrFormatSelect.id = "sel-assign-ocr-format";
      ocrFormatSelect.className = "paste-format-select";
      ocrFormatSelect.setAttribute("aria-label", "ASSIGNMENT BOARD FORMAT");
      ocrFormatBar.appendChild(ocrFormatSelect);

      const emptyOcrNote = document.createElement("div");
      emptyOcrNote.className = "empty-note hidden";
      emptyOcrNote.id = "assign-ocr-empty-note";
      emptyOcrNote.textContent =
        "NO AIRCRAFT ROWS MATCHED SELECTED FORMAT — SWITCH FORMAT ABOVE";

      const capBanner = document.createElement("div");
      capBanner.className = "amber-warn-banner hidden";

      const matchedHost = document.createElement("div");
      matchedHost.className = "assign-confirm-list";

      const expandBtn = document.createElement("button");
      expandBtn.type = "button";
      expandBtn.className = "btn-secondary btn-full";

      const othersHost = document.createElement("div");
      othersHost.className = "assign-confirm-list";

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "btn-primary";

      actions.append(cancelBtn, confirmBtn);

      const computeTabCapStatus = (): {
        readonly selected: ResolvedAssignmentEntry[];
        readonly newUniqueTailsCount: number;
        readonly overCapBy: number;
        readonly openTailSet: ReadonlySet<string>;
      } => {
        const openTailSet = new Set(getOpenAircraftTabs().map((t) => t.tail));
        const selected = entries.filter(
          (e) => e.checked && e.selectedTail.trim().length >= 2
        );
        const newUnique = new Set<string>();
        for (const item of selected) {
          const norm = parseTailOrNoseInput(item.selectedTail);
          const tail = norm.kind === "tail" ? norm.normalized : item.selectedTail.trim().toUpperCase();
          if (tail && !openTailSet.has(tail)) {
            newUnique.add(tail);
          }
        }
        const remainingSlots = Math.max(0, LIMITS.MAX_OPEN_AIRCRAFT - openTailSet.size);
        const overCapBy = Math.max(0, newUnique.size - remainingSlots);
        return {
          selected,
          newUniqueTailsCount: newUnique.size,
          overCapBy,
          openTailSet
        };
      };

      const syncFooterAndCapBanner = (): void => {
        const st = computeTabCapStatus();
        if (st.overCapBy > 0) {
          capBanner.classList.remove("hidden");
          capBanner.textContent =
            `⚠ MAXIMUM ${LIMITS.MAX_OPEN_AIRCRAFT} OPEN AIRCRAFT TABS (${st.openTailSet.size} ALREADY OPEN) — UNCHECK ${st.overCapBy} NEW AIRCRAFT BEFORE ADDING`;
          confirmBtn.disabled = true;
        } else {
          capBanner.classList.add("hidden");
          confirmBtn.disabled = st.selected.length === 0;
        }
        confirmBtn.textContent =
          st.selected.length > 0
            ? `LOAD ${st.selected.length} AIRCRAFT`
            : "SELECT AIRCRAFT TO LOAD";
      };

      const buildEntryCard = (entry: ResolvedAssignmentEntry): HTMLElement => {
        const openTailSet = new Set(getOpenAircraftTabs().map((t) => t.tail));
        const card = document.createElement("div");
        card.className = entry.matchedMechanic
          ? "assign-row-card matched"
          : "assign-row-card";

        const checkLabel = document.createElement("label");
        checkLabel.className = "check-hit-box";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = entry.checked;
        checkbox.addEventListener("change", () => {
          entry.checked = checkbox.checked;
          syncFooterAndCapBanner();
        });
        checkLabel.appendChild(checkbox);

        const rowBody = document.createElement("div");
        rowBody.className = "assign-row-body";

        const topRow = document.createElement("div");
        topRow.className = "assign-row-top";

        const tailInline = document.createElement("div");
        tailInline.className = "assign-tail-inline";

        const badgeHost = document.createElement("div");
        badgeHost.className = "tail-match-badges";

        const syncOpenBadge = (): void => {
          badgeHost.innerHTML = "";
          if (entry.matchedMechanic) {
            const mp = document.createElement("span");
            mp.className = "pill pill-amber";
            mp.textContent = "ASSIGNED TO YOU";
            badgeHost.appendChild(mp);
          }
          const norm = parseTailOrNoseInput(entry.selectedTail);
          const checkTail = norm.kind === "tail" ? norm.normalized : entry.selectedTail.trim().toUpperCase();
          if (openTailSet.has(checkTail)) {
            const op = document.createElement("span");
            op.className = "pill pill-green";
            op.textContent = "ALREADY OPEN (MERGE NEW ITEMS)";
            badgeHost.appendChild(op);
          }
        };

        if (entry.noseCandidates.length > 1) {
          const noseTag = document.createElement("span");
          noseTag.className = "pill";
          noseTag.textContent = `NOSE ${entry.row.acRaw}`;

          const sel = document.createElement("select");
          for (const c of entry.noseCandidates) {
            const opt = document.createElement("option");
            opt.value = c.tail;
            opt.textContent = `${c.tail}${c.fleet ? ` (${c.fleet})` : ""}${c.isLeasedTrust ? " • TRUST" : ""}`;
            sel.appendChild(opt);
          }
          sel.value = entry.selectedTail;
          sel.addEventListener("change", () => {
            entry.selectedTail = sel.value;
            syncOpenBadge();
            syncFooterAndCapBanner();
          });
          tailInline.append(noseTag, sel);
        } else if (entry.noseCandidates.length === 0 && /^\d{3,4}$/.test(entry.row.acRaw.trim())) {
          const manualIn = document.createElement("input");
          manualIn.type = "text";
          manualIn.maxLength = 8;
          manualIn.value = entry.selectedTail;
          manualIn.placeholder = "ENTER FULL TAIL...";
          manualIn.addEventListener("input", () => {
            entry.selectedTail = manualIn.value.trim().toUpperCase();
            syncOpenBadge();
            syncFooterAndCapBanner();
          });
          tailInline.appendChild(manualIn);
        } else {
          const strongTail = document.createElement("span");
          strongTail.className = "tail-match-tail";
          strongTail.textContent = entry.selectedTail;
          tailInline.appendChild(strongTail);
        }

        syncOpenBadge();
        topRow.append(tailInline, badgeHost);

        const metaLine = document.createElement("div");
        metaLine.className = "doc-item-meta";
        const metaParts = [
          entry.row.gate ? `GATE ${entry.row.gate}` : "",
          entry.row.ron ? `RON ${entry.row.ron}` : "",
          entry.row.eta ? `ETA ${entry.row.eta}` : "",
          entry.row.mechanics ? `CREW: ${entry.row.mechanics}` : ""
        ].filter(Boolean);
        metaLine.textContent = metaParts.join(" • ") || "NO GATE / CREW LISTED";

        rowBody.append(topRow, metaLine);

        const noteLines = buildAssignmentNoteLines(entry.row);
        if (noteLines.length > 0) {
          const tasksPreview = document.createElement("div");
          tasksPreview.className = "note-meta";
          tasksPreview.style.color = "var(--text)";
          tasksPreview.textContent = noteLines.join(" • ");
          rowBody.appendChild(tasksPreview);
        }

        card.append(checkLabel, rowBody);
        return card;
      };

      const rebuildOcrFormatOptions = (): void => {
        if (!ocrSession) return;
        const savedFormats = getAllHomeBoardFormats();
        ocrFormatSelect.innerHTML = "";

        const autoOpt = document.createElement("option");
        autoOpt.value = "auto";
        autoOpt.textContent = matchedFormatName
          ? `FORMAT: AUTO (${matchedFormatName})`
          : "FORMAT: AUTO";
        ocrFormatSelect.appendChild(autoOpt);

        const genOpt = document.createElement("option");
        genOpt.value = "generic";
        genOpt.textContent = "FORMAT: GENERIC BOARD";
        ocrFormatSelect.appendChild(genOpt);

        for (const fmt of savedFormats) {
          const opt = document.createElement("option");
          opt.value = fmt.id;
          opt.textContent = `FORMAT: ${fmt.name}`;
          ocrFormatSelect.appendChild(opt);
        }

        const valid =
          selectedFormatId === "auto" ||
          selectedFormatId === "generic" ||
          savedFormats.some((f) => f.id === selectedFormatId);
        if (!valid) selectedFormatId = "auto";
        ocrFormatSelect.value = selectedFormatId;
      };

      const renderSections = (): void => {
        matchedHost.innerHTML = "";
        othersHost.innerHTML = "";
        emptyOcrNote.classList.toggle(
          "hidden",
          entries.length > 0 || !ocrSession
        );

        for (const e of matchedEntries) {
          matchedHost.appendChild(buildEntryCard(e));
        }

        if (otherEntries.length > 0) {
          expandBtn.classList.remove("hidden");
          expandBtn.textContent = showAllBoard
            ? `HIDE OTHER AIRCRAFT (${otherEntries.length})`
            : `SHOW ALL ${entries.length} AIRCRAFT ON BOARD (+${otherEntries.length})`;
          othersHost.classList.toggle("hidden", !showAllBoard);
          if (showAllBoard) {
            for (const e of otherEntries) {
              othersHost.appendChild(buildEntryCard(e));
            }
          }
        } else {
          expandBtn.classList.add("hidden");
          othersHost.classList.add("hidden");
        }

        syncFooterAndCapBanner();
      };

      ocrFormatSelect.addEventListener("change", () => {
        if (!ocrSession) return;
        selectedFormatId = ocrFormatSelect.value || "auto";
        const reparsed = parseOcrHomeBoard(
          {
            lines: ocrSession.ocrResult.lines,
            rawText: ocrSession.ocrResult.structuredText
          },
          {
            formatId: selectedFormatId,
            savedFormats: getAllHomeBoardFormats()
          }
        );
        matchedFormatName = reparsed.matchedFormatName;
        rebuildOcrFormatOptions();
        void buildResolvedEntries(reparsed.rows).then((nextEntries) => {
          entries = nextEntries;
          matchedEntries = entries.filter((e) => e.matchedMechanic);
          otherEntries = entries.filter((e) => !e.matchedMechanic);
          showAllBoard = matchedEntries.length === 0;
          renderSections();
        });
      });

      expandBtn.addEventListener("click", () => {
        showAllBoard = !showAllBoard;
        renderSections();
      });

      confirmBtn.addEventListener("click", () => {
        const st = computeTabCapStatus();
        if (st.overCapBy > 0 || st.selected.length === 0) return;

        confirmBtn.disabled = true;
        void (async () => {
          let loadedCount = 0;
          let addedNotesTotal = 0;

          for (const item of st.selected) {
            const parsedTail = parseTailOrNoseInput(item.selectedTail);
            const targetTail =
              parsedTail.kind === "tail"
                ? parsedTail.normalized
                : item.selectedTail.trim().toUpperCase();
            if (!targetTail || targetTail.length < 2) continue;

            const opened = await openOrFocusAircraftTab(targetTail, {
              autoFetchFlight: false
            });
            if (!opened.ok || !opened.aircraft) continue;
            loadedCount += 1;

            const acId = opened.aircraft.id;
            const currentAc = getAircraftById(acId);
            if (!currentAc) continue;

            // Populate GATE, RON, or ETA only when currently blank (never overwrite)
            const fieldPatch: { gate?: string; ron?: string; eta?: string } = {};
            if (!currentAc.gate.trim() && item.row.gate.trim()) {
              fieldPatch.gate = item.row.gate.trim();
            }
            if (!currentAc.ron.trim() && item.row.ron.trim()) {
              fieldPatch.ron = item.row.ron.trim();
            }
            if (!currentAc.eta.trim() && item.row.eta.trim()) {
              fieldPatch.eta = item.row.eta.trim();
            }
            if (Object.keys(fieldPatch).length > 0) {
              await updateAircraftFields(acId, fieldPatch);
            }

            // Route deduplicated checklist items through addAircraftNote so live Crew Sync broadcasts
            const latestAc = getAircraftById(acId);
            const existingKeys = new Set(
              (latestAc?.notes ?? []).map((n) => normalizeChecklistNoteKey(n.text))
            );
            for (const noteText of buildAssignmentNoteLines(item.row)) {
              const key = normalizeChecklistNoteKey(noteText);
              if (!key || existingKeys.has(key)) continue;
              existingKeys.add(key);
              const added = await addAircraftNote(acId, noteText);
              if (added) addedNotesTotal += 1;
            }
          }

          handle.close();
          if (loadedCount > 0) {
            showToast(
              `LOADED ${loadedCount} AIRCRAFT (${addedNotesTotal} NEW NOTE ITEM${addedNotesTotal === 1 ? "" : "S"})`,
              "success"
            );
            emitAppEvent("navigate", { page: "overview" });
          }
        })();
      });

      bodyEl.append(
        ocrFormatBar,
        emptyOcrNote,
        capBanner,
        matchedHost,
        expandBtn,
        othersHost,
        actions
      );
      rebuildOcrFormatOptions();
      renderSections();
    }
  });
}
