import {
  buildStudioLabeledField,
  buildStudioReorderButtons
} from "@pages/studio/studio-tabs-view";
import type { ValidatedPackTaskEntry } from "@pages/studio/studio-schemas";
import {
  formatEtopsScopeG2Label,
  normalizeItemEtopsScope,
  resolveTaskEtopsSignificant,
  type EtopsMode,
  type EtopsScopeValue,
  type EtopsSignificantOverrideMode
} from "@shared/lib/etops-rules";
import { makeId } from "@shared/lib/format";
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
  segBar.className = "studio-subtabs-bar";
  segBar.setAttribute("role", "group");
  segBar.setAttribute("aria-label", "ETOPS SIGNIFICANT MODE");

  for (const mode of ["auto", "on", "off"] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `btn-studio-task-etops-sig-${mode}`;
    btn.className =
      resolved.override === mode
        ? "studio-subtab-btn active"
        : "studio-subtab-btn";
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
  noteHead.textContent = `NOTE STEPS (${selectedTask.noteSteps.length})`;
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
  noteArea.placeholder = "PLAIN-TEXT SAFETY OR VERIFICATION NOTE";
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
