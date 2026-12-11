import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import { resolveStructuredCbFields } from "@entities/loto-config/oem-formats";
import {
  detectStudioTaskDoorFleetMismatch,
  getLiveStudioCowlDoorPickerOptions,
  getLiveStudioLotoActionTypes,
  type StudioCowlDoorOption
} from "@pages/studio/studio-loto-modals";
import {
  buildStudioTaskQrPayload,
  openStudioInContextQrModal
} from "@pages/studio/studio-qr-export";
import type { ValidatedPackTaskEntry } from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  getStudioState,
  updateStudioSelection,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioAtaSelect,
  buildStudioLabeledField,
  buildStudioReorderButtons,
  renderStudioCanonicalFleetsSelector
} from "@pages/studio/studio-tabs-view";
import { sortFleetCodes } from "@shared/config/fleets";
import { makeId } from "@shared/lib/format";
import { createStatusSilhouette, createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

export {
  detectStudioTaskDoorFleetMismatch,
  getLiveStudioCowlDoorPickerOptions,
  getLiveStudioLotoActionTypes,
  type StudioCowlDoorOption
};

function moveArrayItem<T>(arr: readonly T[], index: number, delta: -1 | 1): T[] {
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

function makeStepDeleteBtn(label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-secondary btn-icon-sq";
  btn.textContent = "✕";
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", onClick);
  return btn;
}

export function formatStudioTasksStatText(pack: StudioWorkspacePack): string {
  const lotoCount = pack.tasks.reduce((s, t) => s + t.lotoSteps.length, 0);
  const cowlCount = pack.tasks.reduce((s, t) => s + t.cowlSteps.length, 0);
  const noteCount = pack.tasks.reduce((s, t) => s + t.noteSteps.length, 0);
  return `${pack.tasks.length} TASKS • ${lotoCount} LOTO STEPS • ${cowlCount} COWL / DOOR STEPS • ${noteCount} NOTE STEPS`;
}

export function renderStudioTasksTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statReadout: HTMLElement
): void {
  const syncStat = (): void => {
    statReadout.textContent = formatStudioTasksStatText(pack);
  };
  syncStat();

  const sel = getStudioState().selection;
  const selectedTask =
    pack.tasks.find((t) => t.packItemId === sel.selectedTaskId) ??
    pack.tasks[0] ??
    null;

  const grid = document.createElement("div");
  grid.className = "studio-workbench-grid";
  const master = document.createElement("div");
  master.className = "studio-master-pane";

  const actionBar = document.createElement("div");
  actionBar.className = "studio-action-bar";
  const newTaskBtn = document.createElement("button");
  newTaskBtn.type = "button";
  newTaskBtn.id = "btn-studio-new-task";
  newTaskBtn.className = "btn-primary btn-with-icon";
  newTaskBtn.append(createUiIcon("plus"), document.createTextNode("+ NEW TASK"));
  newTaskBtn.addEventListener("click", () => {
    const id = makeId("tsk_item").slice(0, 96);
    const created: ValidatedPackTaskEntry = {
      packItemId: id,
      title: "NEW LOTO TASK",
      ata: "GENERAL",
      fleets: [],
      allFleets: true,
      lotoSteps: [],
      cowlSteps: [],
      noteSteps: []
    };
    pack.tasks = [...pack.tasks, created];
    updateStudioSelection({ selectedTaskId: created.packItemId }, true);
    commitStudioPackMutation();
    showToast("TASK CREATED", "success");
  });
  actionBar.appendChild(newTaskBtn);
  master.appendChild(actionBar);

  const taskList = document.createElement("div");
  taskList.id = "studio-tasks-list";
  taskList.className = "studio-divided-list";
  const rowTitleSpans = new Map<string, HTMLElement>();

  if (pack.tasks.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent = "NO TASKS LOADED IN THIS PACK";
    taskList.appendChild(empty);
  } else {
    for (const task of pack.tasks) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        selectedTask?.packItemId === task.packItemId
          ? "studio-select-row active"
          : "studio-select-row";
      btn.dataset.taskId = task.packItemId;

      const left = document.createElement("span");
      left.className = "studio-row-primary";
      left.textContent = task.title;
      rowTitleSpans.set(task.packItemId, left);

      const scope = task.allFleets
        ? "ALL FLEETS"
        : task.fleets.join(" / ") || "ALL FLEETS";
      const right = document.createElement("span");
      right.className = "studio-row-meta slashed-nums";
      right.textContent = `${task.ata} • ${scope} • ${task.lotoSteps.length}L / ${task.cowlSteps.length}C / ${task.noteSteps.length}N`;

      btn.append(left, right);
      btn.addEventListener("click", () => {
        updateStudioSelection({ selectedTaskId: task.packItemId });
      });
      taskList.appendChild(btn);
    }
  }
  master.appendChild(taskList);

  const detail = document.createElement("div");
  detail.id = "studio-task-detail-pane";
  detail.className = "studio-detail-pane";

  if (!selectedTask) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent = "SELECT A TASK OR CREATE A NEW TASK";
    detail.appendChild(empty);
    grid.append(master, detail);
    paneHost.appendChild(grid);
    return;
  }

  const updateTask = (
    mutator: (cur: ValidatedPackTaskEntry) => ValidatedPackTaskEntry,
    silentRender = false
  ): ValidatedPackTaskEntry => {
    let updated = selectedTask;
    pack.tasks = pack.tasks.map((t) => {
      if (t.packItemId !== selectedTask.packItemId) return t;
      updated = mutator(t);
      return updated;
    });
    syncStat();
    commitStudioPackMutation({ silentRender });
    return updated;
  };

  const detailBar = document.createElement("div");
  detailBar.className = "studio-detail-bar";
  const stepReadout = document.createElement("span");
  stepReadout.className = "studio-stat-readout";
  stepReadout.textContent = `${selectedTask.lotoSteps.length} LOTO • ${selectedTask.cowlSteps.length} COWL / DOOR • ${selectedTask.noteSteps.length} NOTE`;

  const detailActions = document.createElement("div");
  detailActions.className = "studio-inline-actions";

  const dupBtn = document.createElement("button");
  dupBtn.type = "button";
  dupBtn.id = "btn-studio-task-duplicate";
  dupBtn.className = "btn-secondary";
  dupBtn.textContent = "DUPLICATE";
  dupBtn.addEventListener("click", () => {
    const latest =
      pack.tasks.find((t) => t.packItemId === selectedTask.packItemId) ??
      selectedTask;
    const copyId = makeId("tsk_copy").slice(0, 96);
    const cloned: ValidatedPackTaskEntry = {
      ...latest,
      packItemId: copyId,
      title: `${latest.title} COPY`.slice(0, 72),
      fleets: [...latest.fleets],
      lotoSteps: latest.lotoSteps.map((s) => ({ ...s, id: makeId("tloto") })),
      cowlSteps: latest.cowlSteps.map((c) => ({ ...c, id: makeId("tcowl") })),
      noteSteps: latest.noteSteps.map((n) => ({ ...n, id: makeId("tnote") }))
    };
    pack.tasks = [...pack.tasks, cloned];
    updateStudioSelection({ selectedTaskId: cloned.packItemId }, true);
    commitStudioPackMutation();
    showToast("TASK DUPLICATED", "success");
  });

  const qrBtn = document.createElement("button");
  qrBtn.type = "button";
  qrBtn.id = "btn-studio-task-export-qr";
  qrBtn.className = "btn-secondary btn-with-icon";
  qrBtn.append(createUiIcon("qrFinder"), document.createTextNode("EXPORT QR"));
  qrBtn.addEventListener("click", () => {
    const latest =
      pack.tasks.find((t) => t.packItemId === selectedTask.packItemId) ??
      selectedTask;
    openStudioInContextQrModal({
      modalId: "modal_studio_task_qr",
      title: latest.title,
      subtitle: "SCAN IN DOWNLOCK HUD LIBRARY TO IMPORT TASK",
      result: buildStudioTaskQrPayload(latest)
    });
  });

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.id = "btn-studio-task-delete";
  delBtn.className = "btn-danger";
  delBtn.textContent = "DELETE TASK";
  delBtn.addEventListener("click", () => {
    const latest =
      pack.tasks.find((t) => t.packItemId === selectedTask.packItemId) ??
      selectedTask;
    void openConfirmModal({
      title: "DELETE TASK",
      message: `DELETE TASK "${latest.title}" FROM THIS PACK?`,
      cancelLabel: "CANCEL",
      confirmLabel: "DELETE TASK",
      tone: "danger",
      closeOnBackdrop: false
    }).then((ok) => {
      if (!ok) return;
      pack.tasks = pack.tasks.filter((t) => t.packItemId !== latest.packItemId);
      updateStudioSelection(
        { selectedTaskId: pack.tasks[0]?.packItemId ?? null },
        true
      );
      commitStudioPackMutation();
      showToast("TASK DELETED", "info");
    });
  });

  detailActions.append(dupBtn, qrBtn, delBtn);
  detailBar.append(stepReadout, detailActions);
  detail.appendChild(detailBar);

  const titleIn = document.createElement("input");
  titleIn.type = "text";
  titleIn.id = "inp-studio-task-title";
  titleIn.maxLength = 72;
  titleIn.placeholder = "HYDRAULIC PUMP ISOLATION";
  titleIn.value = selectedTask.title;
  titleIn.addEventListener("input", () => {
    const clean =
      sanitizeUpperTitleField(titleIn.value, 72) || selectedTask.title;
    const updated = updateTask((t) => ({ ...t, title: clean }), true);
    const span = rowTitleSpans.get(updated.packItemId);
    if (span) span.textContent = updated.title;
  });

  const ataSel = buildStudioAtaSelect("sel-studio-task-ata", selectedTask.ata);
  ataSel.addEventListener("change", () => {
    updateTask((t) => ({ ...t, ata: ataSel.value }));
  });

  const topMetaRow = document.createElement("div");
  topMetaRow.className = "studio-field-row-2";
  topMetaRow.append(
    buildStudioLabeledField("TASK TITLE", "inp-studio-task-title", titleIn),
    buildStudioLabeledField("ATA CHAPTER", "sel-studio-task-ata", ataSel)
  );

  const fleetHost = document.createElement("div");
  renderStudioCanonicalFleetsSelector({
    hostEl: fleetHost,
    idPrefix: "task-eff",
    allowGeneralNonFleet: false,
    isGeneralNonFleet: selectedTask.allFleets,
    selectedFleets: selectedTask.fleets,
    onChange: (next) => {
      const nextFleets = sortFleetCodes(next.fleets);
      const nextAll = next.isGeneralNonFleet || nextFleets.length === 0;
      updateTask((t) => ({
        ...t,
        allFleets: nextAll,
        fleets: nextAll ? [] : nextFleets
      }));
    }
  });
  detail.append(
    topMetaRow,
    buildStudioLabeledField("FLEET EFFECTIVITY", "task-eff-group", fleetHost)
  );

  // 1. LOTO STEPS
  const liveTypes = getLiveStudioLotoActionTypes(pack.lotoConfig);
  const typeById = new Map(liveTypes.map((t) => [t.id, t]));
  const lotoSec = document.createElement("div");
  lotoSec.className = "studio-section";
  const lotoHead = document.createElement("h3");
  lotoHead.className = "studio-section-title";
  lotoHead.textContent = `LOTO STEPS (${selectedTask.lotoSteps.length})`;
  lotoSec.appendChild(lotoHead);

  if (selectedTask.lotoSteps.length > 0) {
    const list = document.createElement("div");
    list.id = "studio-task-loto-steps";
    list.className = "studio-divided-list";
    selectedTask.lotoSteps.forEach((step, idx) => {
      const row = document.createElement("div");
      row.className = "studio-list-row";
      row.dataset.lotoStepIndex = String(idx);
      const typeLabel =
        typeById.get(step.type)?.label ?? step.type.toUpperCase();
      const customPairs = Object.entries(step.custom ?? {})
        .map(([k, v]) => `${k}: ${v}`)
        .join(" • ");
      const left = document.createElement("div");
      left.className = "studio-row-stack";
      const p = document.createElement("span");
      p.className = "studio-row-primary slashed-nums";
      p.textContent = `[${typeLabel}] ${step.location} — ${step.description}`;
      left.appendChild(p);
      if (customPairs) {
        const m = document.createElement("span");
        m.className = "studio-row-meta";
        m.textContent = customPairs;
        left.appendChild(m);
      }
      const tools = document.createElement("div");
      tools.className = "studio-row-tools";
      tools.append(
        buildStudioReorderButtons({
          index: idx,
          total: selectedTask.lotoSteps.length,
          itemLabel: `LOTO STEP ${idx + 1}`,
          idPrefix: `btn-studio-loto-step-${idx}`,
          onMove: (delta) => {
            updateTask((t) => ({
              ...t,
              lotoSteps: moveArrayItem(t.lotoSteps, idx, delta)
            }));
          }
        }),
        makeStepDeleteBtn(`DELETE LOTO STEP ${idx + 1}`, () => {
          updateTask((t) => ({
            ...t,
            lotoSteps: t.lotoSteps.filter((_, i) => i !== idx)
          }));
        })
      );
      row.append(left, tools);
      list.appendChild(row);
    });
    lotoSec.appendChild(list);
  }

  const lotoTypeSel = document.createElement("select");
  lotoTypeSel.id = "sel-studio-task-loto-type";
  for (const lt of liveTypes) {
    const opt = document.createElement("option");
    opt.value = lt.id;
    opt.textContent = lt.label;
    lotoTypeSel.appendChild(opt);
  }
  const lotoLocIn = document.createElement("input");
  lotoLocIn.type = "text";
  lotoLocIn.id = "inp-studio-task-loto-loc";
  lotoLocIn.maxLength = 32;
  lotoLocIn.placeholder = "PANEL & GRID OR ZONE";
  const lotoDescIn = document.createElement("input");
  lotoDescIn.type = "text";
  lotoDescIn.id = "inp-studio-task-loto-desc";
  lotoDescIn.maxLength = 80;
  lotoDescIn.placeholder = "BREAKER OR ISOLATION ACTION";

  const customFieldInputs = new Map<string, HTMLInputElement>();
  const customFieldsGrid = document.createElement("div");
  customFieldsGrid.className = "studio-field-row-2";
  pack.lotoConfig.customFields.forEach((cf, idx) => {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.maxLength = 48;
    inp.placeholder = cf.placeholder || cf.label;
    const id = `inp-studio-task-cf-${idx}`;
    inp.id = id;
    customFieldInputs.set(cf.label, inp);
    customFieldsGrid.appendChild(buildStudioLabeledField(cf.label, id, inp));
  });

  const addLotoBtn = document.createElement("button");
  addLotoBtn.type = "button";
  addLotoBtn.id = "btn-studio-add-loto-step";
  addLotoBtn.className = "btn-secondary";
  addLotoBtn.textContent = "+ ADD LOTO STEP";
  addLotoBtn.addEventListener("click", () => {
    const rawLoc = sanitizeUpperTitleField(lotoLocIn.value, 32);
    const rawDesc = sanitizeUpperTitleField(lotoDescIn.value, 80);
    if (!rawLoc && !rawDesc) {
      showToast(
        "ENTER LOCATION / PANEL OR NOMENCLATURE",
        "error",
        TOAST_NOTICE_MS
      );
      return;
    }
    const chosenType = typeById.get(lotoTypeSel.value) ?? liveTypes[0]!;
    const coords =
      chosenType.category === "cb"
        ? resolveStructuredCbFields({ location: rawLoc || "GENERAL" })
        : null;
    const customObj: Record<string, string> = {};
    for (const [label, inp] of customFieldInputs.entries()) {
      const val = sanitizeUpperTitleField(inp.value, 48);
      if (val) customObj[label] = val;
    }
    updateTask((t) => ({
      ...t,
      lotoSteps: [
        ...t.lotoSteps,
        {
          id: makeId("tloto"),
          type: chosenType.id,
          location: (coords ? coords.canonicalLocation : rawLoc) || "GENERAL",
          description: rawDesc || rawLoc || "ISOLATE",
          ...(coords?.panel ? { panel: coords.panel } : {}),
          ...(coords?.gridRow ? { gridRow: coords.gridRow } : {}),
          ...(coords?.gridCol ? { gridCol: coords.gridCol } : {}),
          ...(coords?.gridLoc ? { gridLoc: coords.gridLoc } : {}),
          custom: customObj
        }
      ]
    }));
  });

  const lotoAddRow = document.createElement("div");
  lotoAddRow.className = "studio-field-row-3";
  lotoAddRow.append(
    buildStudioLabeledField(
      "ACTION TYPE",
      "sel-studio-task-loto-type",
      lotoTypeSel
    ),
    buildStudioLabeledField(
      "LOCATION / PANEL",
      "inp-studio-task-loto-loc",
      lotoLocIn
    ),
    buildStudioLabeledField(
      "NOMENCLATURE / ACTION",
      "inp-studio-task-loto-desc",
      lotoDescIn
    )
  );
  lotoSec.appendChild(lotoAddRow);
  if (pack.lotoConfig.customFields.length > 0) {
    lotoSec.appendChild(customFieldsGrid);
  }
  lotoSec.appendChild(addLotoBtn);
  detail.appendChild(lotoSec);

  // 2. COWL / DOOR STEPS
  const doorOptions = getLiveStudioCowlDoorPickerOptions(pack.lotoConfig);
  const cowlSec = document.createElement("div");
  cowlSec.className = "studio-section";
  const cowlHead = document.createElement("h3");
  cowlHead.className = "studio-section-title";
  cowlHead.textContent = `COWL / DOOR STEPS (${selectedTask.cowlSteps.length})`;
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
        pack.lotoConfig.customDoors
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
              cowlSteps: moveArrayItem(t.cowlSteps, idx, delta)
            }));
          }
        }),
        makeStepDeleteBtn(`DELETE COWL STEP ${idx + 1}`, () => {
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
  for (const optDef of doorOptions) {
    const opt = document.createElement("option");
    opt.value = optDef.cardId;
    opt.textContent = optDef.optionText;
    doorSel.appendChild(opt);
  }
  const pickerMismatchBanner = document.createElement("div");
  pickerMismatchBanner.id = "studio-task-door-mismatch-preview";
  pickerMismatchBanner.className = "studio-fleet-mismatch-flag hidden";
  const syncPickerMismatch = (): void => {
    const warnText = detectStudioTaskDoorFleetMismatch(
      selectedTask,
      doorSel.value,
      pack.lotoConfig.customDoors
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
  detail.appendChild(cowlSec);

  // 3. NOTE STEPS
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
              noteSteps: moveArrayItem(t.noteSteps, idx, delta)
            }));
          }
        }),
        makeStepDeleteBtn(`DELETE NOTE STEP ${idx + 1}`, () => {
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
  detail.appendChild(noteSec);

  grid.append(master, detail);
  paneHost.appendChild(grid);
}
