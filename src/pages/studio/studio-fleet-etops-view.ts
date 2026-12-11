import {
  DEFAULT_ETOPS_ATA_PRESET,
  normalizeEtopsAtaChapterCode,
  normalizeEtopsAtaChaptersList
} from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  updateStudioSelection,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { buildStudioLabeledField } from "@pages/studio/studio-tabs-view";
import { ATA_CHAPTERS } from "@shared/config/constants";
import { extractLeadingAtaChapterCodes } from "@shared/lib/etops-rules";
import {
  openConfirmModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

function buildStandardAtaGridCodes(
  activeChapters: readonly string[]
): string[] {
  const set = new Set<string>([...DEFAULT_ETOPS_ATA_PRESET, ...activeChapters]);
  for (const ch of ATA_CHAPTERS) {
    for (const code of extractLeadingAtaChapterCodes(ch)) {
      set.add(code);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export function renderStudioFleetEtopsSubTab(
  host: HTMLElement,
  pack: StudioWorkspacePack
): void {
  const modeSec = document.createElement("section");
  modeSec.id = "studio-etops-mode-section";
  modeSec.className = "studio-detail-pane";

  const modeHead = document.createElement("h2");
  modeHead.className = "studio-section-title";
  modeHead.textContent = "FLEET ETOPS MODE";

  const modeBar = document.createElement("div");
  modeBar.className = "studio-subtabs-bar";
  modeBar.setAttribute("role", "group");
  modeBar.setAttribute("aria-label", "ETOPS CONFIGURATION MODE");

  for (const [mode, btnId, label] of [
    ["none", "btn-studio-etops-mode-none", "NO ETOPS"],
    ["by_tail", "btn-studio-etops-mode-by-tail", "ETOPS BY TAIL NUMBER"]
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = btnId;
    btn.className =
      pack.etopsConfig.mode === mode
        ? "studio-subtab-btn active"
        : "studio-subtab-btn";
    btn.textContent = label;
    btn.setAttribute("aria-pressed", String(pack.etopsConfig.mode === mode));
    btn.addEventListener("click", () => {
      if (pack.etopsConfig.mode === mode) return;
      const nextChapters =
        mode === "by_tail" && pack.etopsConfig.etopsAtaChapters.length === 0
          ? [...DEFAULT_ETOPS_ATA_PRESET]
          : pack.etopsConfig.etopsAtaChapters;
      pack.etopsConfig = {
        mode,
        etopsAtaChapters: nextChapters
      };
      commitStudioPackMutation();
    });
    modeBar.appendChild(btn);
  }
  modeSec.append(modeHead, modeBar);

  if (pack.etopsConfig.mode === "none") {
    const noneNote = document.createElement("div");
    noneNote.id = "studio-etops-none-note";
    noneNote.className = "studio-g2-note";
    noneNote.textContent =
      "ETOPS CONTROLS HIDDEN IN STUDIO AND DEFAULT-HIDDEN ON MECHANIC AIRCRAFT OVERVIEW";
    modeSec.appendChild(noneNote);
    host.appendChild(modeSec);
    return;
  }

  // Roster ETOPS Summary + VIEW ETOPS TAILS CTA
  const totalTails = pack.fleetRoster.length;
  const flaggedEtops = pack.fleetRoster.filter((r) => r.etops).length;
  const summaryRow = document.createElement("div");
  summaryRow.className = "studio-detail-bar";

  const summaryReadout = document.createElement("span");
  summaryReadout.id = "studio-etops-roster-summary";
  summaryReadout.className = "studio-g2-note slashed-nums";
  summaryReadout.textContent = `${flaggedEtops} OF ${totalTails} ROSTER TAILS FLAGGED ETOPS`;

  const viewTailsBtn = document.createElement("button");
  viewTailsBtn.type = "button";
  viewTailsBtn.id = "btn-studio-view-etops-tails";
  viewTailsBtn.className = "btn-secondary btn-xs";
  viewTailsBtn.textContent = "VIEW ETOPS TAILS";
  viewTailsBtn.addEventListener("click", () => {
    updateStudioSelection({
      fleetSubTab: "roster",
      fleetRosterEtopsOnly: true
    });
  });

  summaryRow.append(summaryReadout, viewTailsBtn);
  modeSec.appendChild(summaryRow);
  host.appendChild(modeSec);

  // ETOPS ATA CHAPTERS Grid
  const ataSec = document.createElement("section");
  ataSec.id = "studio-etops-ata-section";
  ataSec.className = "studio-section";

  const ataHead = document.createElement("h2");
  ataHead.className = "studio-section-title";
  ataHead.textContent = `ETOPS ATA CHAPTERS (${pack.etopsConfig.etopsAtaChapters.length} ACTIVE)`;

  const presetNotice = document.createElement("div");
  presetNotice.id = "studio-etops-preset-notice";
  presetNotice.className = "studio-g2-note";
  presetNotice.textContent =
    "COMMON ETOPS ATA PRESET — EDIT TO MATCH OPERATOR ESSL / CMP";

  const activeSet = new Set(pack.etopsConfig.etopsAtaChapters);
  const allCodes = buildStandardAtaGridCodes(pack.etopsConfig.etopsAtaChapters);

  const chipGrid = document.createElement("div");
  chipGrid.id = "studio-etops-ata-grid";
  chipGrid.className = "studio-ata-chip-grid";

  for (const code of allCodes) {
    const isActive = activeSet.has(code);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = isActive
      ? "studio-choice-chip active slashed-nums"
      : "studio-choice-chip slashed-nums";
    chip.dataset.etopsAta = code;
    chip.textContent = `ATA ${code}`;
    chip.setAttribute("aria-pressed", String(isActive));
    chip.addEventListener("click", () => {
      const next = new Set(pack.etopsConfig.etopsAtaChapters);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      pack.etopsConfig = {
        ...pack.etopsConfig,
        etopsAtaChapters: normalizeEtopsAtaChaptersList(Array.from(next))
      };
      commitStudioPackMutation();
    });
    chipGrid.appendChild(chip);
  }

  const addAtaIn = document.createElement("input");
  addAtaIn.type = "text";
  addAtaIn.id = "inp-studio-add-etops-ata";
  addAtaIn.maxLength = 2;
  addAtaIn.inputMode = "numeric";
  addAtaIn.placeholder = "54";

  const addAtaBtn = document.createElement("button");
  addAtaBtn.type = "button";
  addAtaBtn.id = "btn-studio-add-etops-ata";
  addAtaBtn.className = "btn-secondary";
  addAtaBtn.textContent = "+ ADD ATA";
  addAtaBtn.addEventListener("click", () => {
    const code = normalizeEtopsAtaChapterCode(addAtaIn.value);
    if (!code) {
      showToast(
        "ENTER A 2-DIGIT ATA CHAPTER (01–99)",
        "error",
        TOAST_NOTICE_MS
      );
      return;
    }
    pack.etopsConfig = {
      ...pack.etopsConfig,
      etopsAtaChapters: normalizeEtopsAtaChaptersList([
        ...pack.etopsConfig.etopsAtaChapters,
        code
      ])
    };
    addAtaIn.value = "";
    commitStudioPackMutation();
    showToast(`ATA ${code} ENABLED FOR ETOPS`, "success");
  });

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.id = "btn-studio-reset-etops-preset";
  resetBtn.className = "btn-secondary";
  resetBtn.textContent = "RESET TO PRESET";
  resetBtn.addEventListener("click", () => {
    void openConfirmModal({
      title: "RESET ETOPS ATA PRESET",
      message:
        "RESET ETOPS ATA CHAPTERS TO THE STARTING PRESET? RE-CHECK AGAINST OPERATOR ESSL / CMP.",
      cancelLabel: "CANCEL",
      confirmLabel: "RESET PRESET",
      tone: "danger",
      closeOnBackdrop: false
    }).then((ok) => {
      if (!ok) return;
      pack.etopsConfig = {
        ...pack.etopsConfig,
        etopsAtaChapters: [...DEFAULT_ETOPS_ATA_PRESET]
      };
      commitStudioPackMutation();
      showToast("ETOPS ATA PRESET RESTORED", "info");
    });
  });

  const controlsRow = document.createElement("div");
  controlsRow.className = "studio-add-inline-grid";
  controlsRow.append(
    buildStudioLabeledField("CUSTOM 2-DIGIT ATA", addAtaIn.id, addAtaIn),
    addAtaBtn,
    resetBtn
  );

  ataSec.append(ataHead, presetNotice, chipGrid, controlsRow);
  host.appendChild(ataSec);
}
