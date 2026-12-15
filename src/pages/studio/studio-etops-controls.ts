import {
  detectStudioTaskDoorFleetMismatch,
  getLiveStudioCowlDoorPickerOptions
} from "@pages/studio/studio-loto-modals";
import {
  buildStudioLabeledField,
  buildStudioReorderButtons
} from "@pages/studio/studio-tabs-view";
import type {
  ValidatedPackLotoConfig,
  ValidatedPackTaskEntry
} from "@pages/studio/studio-schemas";
import {
  formatEtopsScopeG2Label,
  normalizeItemEtopsScope,
  resolveTaskEtopsSignificant,
  type EtopsMode,
  type EtopsScopeValue,
  type EtopsSignificantOverrideMode
} from "@shared/lib/etops-rules";
import { makeId } from "@shared/lib/format";
import { createStatusSilhouette } from "@shared/ui/icons";
import { showToast, TOAST_NOTICE_MS } from "@shared/ui/toast-modal";

export function moveStudioArrayItem<T>(
  arr: readonly T[],
  index: number,
  delta: -1 | 1
): T[] {
  const target = index + delta;
  if (index < 0 || index >= arr.length || target < 0 || target >= arr.length) {
    return [...arr];
  }
  const copy = [...arr];
  const tmp = copy[index]!;
  copy[index] = copy[target]!;
  copy[target] = tmp;
  return copy;
}

export function makeStudioStepDeleteBtn(
  label: string,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-secondary btn-icon-sq";
  btn.textContent = "✕";
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", onClick);
  return btn;
}

export function formatStudioItemEtopsMetaSuffix(
  etopsMode: EtopsMode,
  isGeneralNonFleet: boolean,
  etopsScope?: EtopsScopeValue
): string {
  if (etopsMode !== "by_tail" || isGeneralNonFleet) return "";
  const label = formatEtopsScopeG2Label(etopsScope);
  return label ? ` • ${label}` : "";
}

export interface StudioEtopsScopeControlOptions {
  readonly idPrefix: string;
  readonly currentScope?: EtopsScopeValue;
  readonly onChange: (nextScope: EtopsScopeValue) => void;
}

export function buildStudioEtopsScopeChipsEl(
  options: StudioEtopsScopeControlOptions
): HTMLElement {
  const norm = normalizeItemEtopsScope(options.currentScope);
  const wrap = document.createElement("div");
  wrap.id = `${options.idPrefix}-etops-scope-group`;
  wrap.className = "studio-chip-row";
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "ETOPS APPLICABILITY");

  const etopsBtn = document.createElement("button");
  etopsBtn.type = "button";
  etopsBtn.id = `btn-${options.idPrefix}-scope-etops`;
  etopsBtn.className = norm.etops
    ? "studio-choice-chip active"
    : "studio-choice-chip";
  etopsBtn.textContent = "ETOPS";
  etopsBtn.setAttribute("aria-pressed", String(norm.etops));
  etopsBtn.addEventListener("click", () => {
    if (norm.etops && !norm.nonEtops) {
      showToast(
        "KEEP AT LEAST ONE OF ETOPS OR NON-ETOPS SELECTED",
        "info",
        TOAST_NOTICE_MS
      );
      return;
    }
    options.onChange({ etops: !norm.etops, nonEtops: norm.nonEtops });
  });

  const nonEtopsBtn = document.createElement("button");
  nonEtopsBtn.type = "button";
  nonEtopsBtn.id = `btn-${options.idPrefix}-scope-non-etops`;
  nonEtopsBtn.className = norm.nonEtops
    ? "studio-choice-chip active"
    : "studio-choice-chip";
  nonEtopsBtn.textContent = "NON-ETOPS";
  nonEtopsBtn.setAttribute("aria-pressed", String(norm.nonEtops));
  nonEtopsBtn.addEventListener("click", () => {
    if (norm.nonEtops && !norm.etops) {
      showToast(
        "KEEP AT LEAST ONE OF ETOPS OR NON-ETOPS SELECTED",
        "info",
        TOAST_NOTICE_MS
      );
      return;
    }
    options.onChange({ etops: norm.etops, nonEtops: !norm.nonEtops });
  });

  const summary = document.createElement("span");
  summary.className = "studio-stat-readout";
  summary.textContent =
    norm.etops && norm.nonEtops
      ? "APPLIES TO ETOPS & NON-ETOPS TAILS"
      : norm.etops
        ? "ETOPS TAILS ONLY"
        : "NON-ETOPS TAILS ONLY";

  wrap.append(etopsBtn, nonEtopsBtn, summary);
  return wrap;
}

export interface StudioTaskEtopsSignificantControlOptions {
  readonly ata: string;
  readonly etopsAtaChapters: readonly string[];
  readonly etopsScope?: EtopsScopeValue;
  readonly override?: EtopsSignificantOverrideMode;
  readonly onChange: (nextOverride: EtopsSignificantOverrideMode) => void;
}

export function buildStudioTaskEtopsSignificantControlEl(
  options: StudioTaskEtopsSignificantControlOptions
): HTMLElement | null {
  const scope = normalizeItemEtopsScope(options.etopsScope);
  if (!scope.etops) {
    return null;
  }

  const resolved = resolveTaskEtopsSignificant({
    etopsScope: scope,
    etopsSignificantOverride: options.override,
    ata: options.ata,
    etopsAtaChapters: options.etopsAtaChapters
  });

  const box = document.createElement("div");
  box.id = "studio-task-etops-significant-box";
  box.className = "studio-etops-sig-control";

  const topRow = document.createElement("div");
  topRow.className = "studio-etops-sig-head";

  const title = document.createElement("span");
  title.className = "studio-section-title";
  title.textContent = "ETOPS SIGNIFICANT";

  const autoStatus = document.createElement("span");
  autoStatus.id = "studio-task-etops-sig-status";
  autoStatus.className = resolved.effective
    ? "studio-inline-caution-notice slashed-nums"
    : "studio-stat-readout slashed-nums";
  const autoText = resolved.autoMatchedAta
    ? `AUTO: YES (ATA ${resolved.autoMatchedAta})`
    : "AUTO: NO";
  autoStatus.textContent =
    resolved.override === "auto"
      ? autoText
      : `${autoText} • OVERRIDE: ${resolved.override.toUpperCase()}`;

  topRow.append(title, autoStatus);

  const segBar = document.createElement("div");
  segBar.className = "studio-chip-row";
  segBar.setAttribute("role", "group");
  segBar.setAttribute("aria-label", "ETOPS SIGNIFICANT MODE");

  for (const mode of ["auto", "on", "off"] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `btn-studio-task-etops-sig-${mode}`;
    btn.className =
      resolved.override === mode
        ? "studio-choice-chip active"
        : "studio-choice-chip";
    btn.textContent = mode.toUpperCase();
    btn.setAttribute("aria-pressed", String(resolved.override === mode));
    btn.addEventListener("click", () => {
      if (resolved.override === mode) return;
      options.onChange(mode);
    });
    segBar.appendChild(btn);
  }

  box.append(topRow, segBar);
  return box;
}

export function renderStudioTaskNoteStepsSection(
  selectedTask: ValidatedPackTaskEntry,
  updateTask: (
    mutator: (cur: ValidatedPackTaskEntry) => ValidatedPackTaskEntry
  ) => void
): HTMLElement {
  const noteSec = document.createElement("div");
  noteSec.className = "studio-section";
  const noteHead = document.createElement("h3");
  noteHead.className = "studio-section-title";
  noteHead.textContent = `NOTES (${selectedTask.noteSteps.length})`;
  noteSec.appendChild(noteHead);

  if (selectedTask.noteSteps.length > 0) {
    const list = document.createElement("div");
    list.id = "studio-task-note-steps";
    list.className = "studio-divided-list";
    selectedTask.noteSteps.forEach((note, idx) => {
      const row = document.createElement("div");
      row.className = "studio-list-row";
      row.dataset.noteStepIndex = String(idx);
      const left = document.createElement("span");
      left.className = "studio-row-primary";
      left.textContent = note.text;
      const tools = document.createElement("div");
      tools.className = "studio-row-tools";
      tools.append(
        buildStudioReorderButtons({
          index: idx,
          total: selectedTask.noteSteps.length,
          itemLabel: `NOTE STEP ${idx + 1}`,
          idPrefix: `btn-studio-note-step-${idx}`,
          onMove: (delta) => {
            updateTask((t) => ({
              ...t,
              noteSteps: moveStudioArrayItem(t.noteSteps, idx, delta)
            }));
          }
        }),
        makeStudioStepDeleteBtn(`DELETE NOTE STEP ${idx + 1}`, () => {
          updateTask((t) => ({
            ...t,
            noteSteps: t.noteSteps.filter((_, i) => i !== idx)
          }));
        })
      );
      row.append(left, tools);
      list.appendChild(row);
    });
    noteSec.appendChild(list);
  }

  const noteArea = document.createElement("textarea");
  noteArea.id = "inp-studio-task-note";
  noteArea.rows = 2;
  noteArea.maxLength = 400;
  noteArea.placeholder = "SAFETY, REFERENCE, OR VERIFICATION NOTE";
  const addNoteBtn = document.createElement("button");
  addNoteBtn.type = "button";
  addNoteBtn.id = "btn-studio-add-note-step";
  addNoteBtn.className = "btn-secondary";
  addNoteBtn.textContent = "+ ADD NOTE";
  addNoteBtn.addEventListener("click", () => {
    const clean = noteArea.value.replace(/\r\n/g, "\n").trim().toUpperCase();
    if (!clean) {
      showToast("ENTER NOTE TEXT", "error", TOAST_NOTICE_MS);
      return;
    }
    updateTask((t) => ({
      ...t,
      noteSteps: [
        ...t.noteSteps,
        { id: makeId("tnote"), text: clean.slice(0, 400) }
      ]
    }));
  });

  noteSec.append(
    buildStudioLabeledField("MECHANIC NOTE", "inp-studio-task-note", noteArea),
    addNoteBtn
  );
  return noteSec;
}

export function renderStudioTaskCowlStepsSection(
  selectedTask: ValidatedPackTaskEntry,
  lotoConfig: ValidatedPackLotoConfig,
  updateTask: (
    mutator: (cur: ValidatedPackTaskEntry) => ValidatedPackTaskEntry
  ) => void
): HTMLElement {
  const doorOptions = getLiveStudioCowlDoorPickerOptions(lotoConfig);
  const cowlSec = document.createElement("div");
  cowlSec.className = "studio-section";
  const cowlHead = document.createElement("h3");
  cowlHead.className = "studio-section-title";
  cowlHead.textContent = `COWLS / DOORS (${selectedTask.cowlSteps.length})`;
  cowlSec.appendChild(cowlHead);

  if (selectedTask.cowlSteps.length > 0) {
    const list = document.createElement("div");
    list.id = "studio-task-cowl-steps";
    list.className = "studio-divided-list";
    selectedTask.cowlSteps.forEach((cowl, idx) => {
      const row = document.createElement("div");
      row.className = "studio-list-row";
      row.dataset.cowlStepIndex = String(idx);
      const left = document.createElement("div");
      left.className = "studio-row-stack";
      const p = document.createElement("span");
      p.className = "studio-row-primary";
      p.textContent = cowl.label;
      left.appendChild(p);

      const mismatch = detectStudioTaskDoorFleetMismatch(
        selectedTask,
        cowl.cardId,
        lotoConfig.customDoors
      );
      if (mismatch) {
        const warn = document.createElement("span");
        warn.className = "studio-fleet-mismatch-flag";
        warn.append(
          createStatusSilhouette("caution"),
          document.createTextNode(mismatch)
        );
        left.appendChild(warn);
      }

      const tools = document.createElement("div");
      tools.className = "studio-row-tools";
      tools.append(
        buildStudioReorderButtons({
          index: idx,
          total: selectedTask.cowlSteps.length,
          itemLabel: `COWL STEP ${idx + 1}`,
          idPrefix: `btn-studio-cowl-step-${idx}`,
          onMove: (delta) => {
            updateTask((t) => ({
              ...t,
              cowlSteps: moveStudioArrayItem(t.cowlSteps, idx, delta)
            }));
          }
        }),
        makeStudioStepDeleteBtn(`DELETE COWL STEP ${idx + 1}`, () => {
          updateTask((t) => ({
            ...t,
            cowlSteps: t.cowlSteps.filter((_, i) => i !== idx)
          }));
        })
      );
      row.append(left, tools);
      list.appendChild(row);
    });
    cowlSec.appendChild(list);
  }

  const doorSel = document.createElement("select");
  doorSel.id = "sel-studio-task-door-picker";
  const builtInGroup = document.createElement("optgroup");
  builtInGroup.label = "ENGINE COWLS";
  const customGroup = document.createElement("optgroup");
  customGroup.label = "CUSTOM DOORS / PANELS";
  for (const optDef of doorOptions) {
    const opt = document.createElement("option");
    opt.value = optDef.cardId;
    opt.textContent = optDef.optionText;
    if (optDef.group === "CUSTOM DOORS / PANELS") {
      customGroup.appendChild(opt);
    } else {
      builtInGroup.appendChild(opt);
    }
  }
  doorSel.appendChild(builtInGroup);
  if (customGroup.childElementCount > 0) {
    doorSel.appendChild(customGroup);
  }
  const pickerMismatchBanner = document.createElement("div");
  pickerMismatchBanner.id = "studio-task-door-mismatch-preview";
  pickerMismatchBanner.className = "studio-fleet-mismatch-flag hidden";
  const syncPickerMismatch = (): void => {
    const warnText = detectStudioTaskDoorFleetMismatch(
      selectedTask,
      doorSel.value,
      lotoConfig.customDoors
    );
    pickerMismatchBanner.textContent = "";
    pickerMismatchBanner.classList.toggle("hidden", !warnText);
    if (warnText) {
      pickerMismatchBanner.append(
        createStatusSilhouette("caution"),
        document.createTextNode(warnText)
      );
    }
  };
  doorSel.addEventListener("change", syncPickerMismatch);
  syncPickerMismatch();

  const addCowlBtn = document.createElement("button");
  addCowlBtn.type = "button";
  addCowlBtn.id = "btn-studio-add-cowl-step";
  addCowlBtn.className = "btn-secondary";
  addCowlBtn.textContent = "+ ADD COWL / DOOR";
  addCowlBtn.addEventListener("click", () => {
    const chosen = doorOptions.find((o) => o.cardId === doorSel.value);
    if (!chosen) return;
    if (selectedTask.cowlSteps.some((c) => c.cardId === chosen.cardId)) {
      showToast("COWL / DOOR ALREADY IN TASK", "error", TOAST_NOTICE_MS);
      return;
    }
    updateTask((t) => ({
      ...t,
      cowlSteps: [
        ...t.cowlSteps,
        { id: makeId("tcowl"), cardId: chosen.cardId, label: chosen.label }
      ]
    }));
  });

  const cowlAddRow = document.createElement("div");
  cowlAddRow.className = "studio-add-inline-grid";
  cowlAddRow.append(
    buildStudioLabeledField("COWL / DOOR", "sel-studio-task-door-picker", doorSel),
    addCowlBtn
  );
  cowlSec.append(cowlAddRow, pickerMismatchBanner);
  return cowlSec;
}
