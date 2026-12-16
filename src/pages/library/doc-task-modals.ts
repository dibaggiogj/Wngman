import { resolveStructuredCbFields } from "@entities/loto-config/oem-formats";
import {
  getCowlAndDoorCardsForFleet,
  getCustomFieldsForLotoType,
  getLotoConfig,
  getLotoTypeById
} from "@entities/loto-config/store";
import { getProfile } from "@entities/profile/store";
import {
  saveTaskTemplate,
  type TaskCowlDoorStep,
  type TaskLotoStep,
  type TaskNoteStep,
  type TaskTemplateRecord
} from "@entities/tasks/store";
import {
  buildAtaSelect,
  computeInitialExpandedOems,
  makeLibBtn,
  makeLibEl,
  makeLibFieldGroup,
  openDocumentEditorModal,
  type DocumentEditorModalOptions
} from "@pages/library/doc-editor-modal";
import { renderMultiFleetManufacturerSelector } from "@pages/shared/fleet-manufacturer-tabs";
import { sortFleetCodes } from "@shared/config/fleets";
import { makeId } from "@shared/lib/format";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";
import {
  setNonDanglingText,
  setTwoDisplayHeading
} from "@shared/ui/two-display-text";

export { openDocumentEditorModal, type DocumentEditorModalOptions };

export function openTaskEditorModal(
  existing?: TaskTemplateRecord,
  initialDraft?: Partial<
    Pick<TaskTemplateRecord, "lotoSteps" | "cowlSteps" | "noteSteps">
  >
): void {
  let allFleets = existing ? existing.allFleets : false;
  const selectedFleets = new Set<string>(existing?.effectivity ?? []);
  if (!existing && selectedFleets.size === 0) {
    const first = getProfile().myFleets.fleets[0];
    if (first) selectedFleets.add(first);
    else allFleets = true;
  }

  const expandedOems = computeInitialExpandedOems(selectedFleets);

  let activeStepTab: "loto" | "cowls" | "note" = "loto";
  let lotoSteps: TaskLotoStep[] = [
    ...(existing?.lotoSteps ?? initialDraft?.lotoSteps ?? [])
  ];
  let cowlSteps: TaskCowlDoorStep[] = [
    ...(existing?.cowlSteps ?? initialDraft?.cowlSteps ?? [])
  ];
  let noteSteps: TaskNoteStep[] = [
    ...(existing?.noteSteps ?? initialDraft?.noteSteps ?? [])
  ];

  openCustomModal({
    title: existing ? "EDIT PERSONAL TASK" : "NEW PERSONAL TASK",
    size: "lg",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const titleInput = makeLibEl("input");
      titleInput.type = "text";
      titleInput.maxLength = 72;
      titleInput.placeholder = "E.G., IDG OIL FILTER REPLACEMENT...";
      titleInput.value = existing?.title ?? "";
      const titleGroup = makeLibFieldGroup("TASK TITLE", titleInput);

      const ataSelect = buildAtaSelect(existing?.ataChapter ?? "GENERAL");
      const ataGroup = makeLibFieldGroup("ATA CHAPTER", ataSelect);

      const effHost = makeLibEl("div");
      effHost.style.cssText = "display:flex;flex-direction:column;gap:8px";
      const effGroup = makeLibFieldGroup("FLEET EFFECTIVITY", effHost);

      const stepPillBar = makeLibEl("div", "step-pill-3");
      const lotoTabBtn = makeLibBtn("step-pill-btn", "");
      const cowlTabBtn = makeLibBtn("step-pill-btn", "");
      const noteTabBtn = makeLibBtn("step-pill-btn", "");
      stepPillBar.append(lotoTabBtn, cowlTabBtn, noteTabBtn);

      const stepBody = makeLibEl("div", "task-step-section");

      const refreshFleetUi = (): void => {
        renderMultiFleetManufacturerSelector({
          container: effHost,
          allLabel: "ALL FLEETS",
          isAllSelected: allFleets,
          selectedFleets,
          expandedOems,
          onSetAllSelected: (nextAll) => {
            allFleets = nextAll;
            refreshFleetUi();
            if (activeStepTab === "cowls") renderStepPanel();
          },
          onRefresh: () => {
            refreshFleetUi();
            if (activeStepTab === "cowls") renderStepPanel();
          }
        });
      };

      const renderStepPanel = (): void => {
        lotoTabBtn.textContent = `LOTO (${lotoSteps.length})`;
        setNonDanglingText(cowlTabBtn, `COWLS / DOORS (${cowlSteps.length})`);
        noteTabBtn.textContent = `NOTE (${noteSteps.length})`;

        lotoTabBtn.classList.toggle("active", activeStepTab === "loto");
        cowlTabBtn.classList.toggle("active", activeStepTab === "cowls");
        noteTabBtn.classList.toggle("active", activeStepTab === "note");
        stepBody.innerHTML = "";

        if (activeStepTab === "loto") {
          const cfg = getLotoConfig();

          for (const step of lotoSteps) {
            const row = makeLibEl("div", "doc-item-row");
            const info = makeLibEl("div", "doc-item-title-line");
            const txtSpan = makeLibEl("span");
            setTwoDisplayHeading(txtSpan, step.location, step.description, " — ");
            txtSpan.style.fontWeight = "800";
            info.append(
              makeLibEl("span", "pill loto-type-pill", getLotoTypeById(step.type).label),
              txtSpan
            );
            row.append(
              info,
              makeLibBtn("loto-del-x", "✕", () => {
                lotoSteps = lotoSteps.filter((s) => s.id !== step.id);
                renderStepPanel();
              })
            );
            stepBody.appendChild(row);
          }

          const typeSel = makeLibEl("select");
          for (const t of cfg.lotoTypes) {
            const opt = makeLibEl("option", undefined, t.label);
            opt.value = t.id;
            typeSel.appendChild(opt);
          }
          const locIn = makeLibEl("input");
          locIn.type = "text";
          locIn.maxLength = 32;

          const descIn = makeLibEl("input");
          descIn.type = "text";
          descIn.placeholder = "E.G., GEN 1 CTRL";
          descIn.maxLength = 80;

          const customHost = makeLibEl("div", "loto-custom-fields-wrap");
          const customRefs = new Map<string, HTMLInputElement>();

          const syncCustomInputs = (): void => {
            const isCb = getLotoTypeById(typeSel.value).category === "cb";
            locIn.placeholder = isCb ? "E.G., P18-2 B5 OR 49VU A03" : "E.G., FLT DECK, LH ENG";
            customHost.innerHTML = "";
            customRefs.clear();
            let cIdx = 0;
            for (const f of getCustomFieldsForLotoType(typeSel.value)) {
              cIdx += 1;
              const inp = makeLibEl("input");
              inp.type = "text";
              inp.placeholder = f.placeholder || f.label;
              inp.maxLength = 48;
              customHost.appendChild(makeLibFieldGroup(f.label, inp, `inp-task-loto-custom-${cIdx}`));
              customRefs.set(f.label, inp);
            }
          };
          typeSel.addEventListener("change", syncCustomInputs);
          syncCustomInputs();

          const addBtn = makeLibBtn("btn-secondary", "+ ADD LOTO STEP", () => {
            if (!locIn.value.trim() && !descIn.value.trim()) {
              showToast("ENTER LOTO LOCATION OR DESCRIPTION", "error");
              return;
            }
            const customObj: Record<string, string> = {};
            for (const [k, inp] of customRefs.entries()) {
              if (inp.value.trim()) customObj[k] = inp.value.trim().toUpperCase();
            }
            const cleanLoc = locIn.value.trim().toUpperCase() || "GENERAL";
            const coords =
              getLotoTypeById(typeSel.value).category === "cb"
                ? resolveStructuredCbFields({ location: cleanLoc })
                : null;
            lotoSteps = [
              ...lotoSteps,
              {
                id: makeId("tloto"),
                type: typeSel.value,
                location: coords ? coords.canonicalLocation : cleanLoc,
                description: (descIn.value.trim() || locIn.value.trim()).toUpperCase(),
                ...(coords?.panel ? { panel: coords.panel } : {}),
                ...(coords?.gridRow ? { gridRow: coords.gridRow } : {}),
                ...(coords?.gridCol ? { gridCol: coords.gridCol } : {}),
                ...(coords?.gridLoc ? { gridLoc: coords.gridLoc } : {}),
                custom: customObj
              }
            ];
            locIn.value = "";
            descIn.value = "";
            renderStepPanel();
          });
          stepBody.append(
            makeLibFieldGroup("LOTO TYPE", typeSel, "sel-task-loto-type"),
            makeLibFieldGroup("PANEL / LOCATION", locIn, "inp-task-loto-loc"),
            makeLibFieldGroup("DESCRIPTION", descIn, "inp-task-loto-desc"),
            customHost,
            addBtn
          );
          return;
        }

        if (activeStepTab === "cowls") {
          const previewFleet = allFleets ? "737-800" : sortFleetCodes(selectedFleets)[0] ?? "737-800";
          const hint = makeLibEl(
            "div",
            "muted",
            "TAP ANY COWL OR DOOR CARD BELOW TO MARK IT OPEN AUTOMATICALLY WHEN THIS TASK LOADS:"
          );
          hint.style.cssText = "font-size:0.74rem;font-weight:800";
          const chipGrid = makeLibEl("div", "fleet-pill-row");
          for (const card of getCowlAndDoorCardsForFleet(previewFleet)) {
            const active = cowlSteps.some((c) => c.cardId === card.id);
            const chip = makeLibBtn(
              active ? "fleet-toggle-chip active" : "fleet-toggle-chip",
              "",
              () => {
                cowlSteps = active
                  ? cowlSteps.filter((c) => c.cardId !== card.id)
                  : [...cowlSteps, { id: makeId("tcowl"), cardId: card.id, label: card.fullLabel }];
                renderStepPanel();
              }
            );
            setNonDanglingText(chip, card.fullLabel);
            chipGrid.appendChild(chip);
          }
          stepBody.append(hint, chipGrid);
          return;
        }

        for (const n of noteSteps) {
          const row = makeLibEl("div", "doc-item-row");
          const txt = makeLibEl("div", undefined, n.text);
          txt.style.cssText = "white-space:pre-wrap;font-weight:800";
          row.append(
            txt,
            makeLibBtn("loto-del-x", "✕", () => {
              noteSteps = noteSteps.filter((x) => x.id !== n.id);
              renderStepPanel();
            })
          );
          stepBody.appendChild(row);
        }

        const noteArea = makeLibEl("textarea");
        noteArea.rows = 3;
        noteArea.maxLength = 400;
        noteArea.placeholder =
          "TYPE CHECKLIST NOTE STEP (MULTI-LINE TEXT STAYS TOGETHER AS ONE CHECKABLE ROW)...";
        const noteGroup = makeLibFieldGroup("CHECKLIST NOTE", noteArea, "inp-task-note-step");

        const addNoteBtn = makeLibBtn("btn-secondary", "+ ADD NOTE STEP", () => {
          const clean = noteArea.value.replace(/\r\n/g, "\n").trim().toUpperCase();
          if (!clean) return;
          noteSteps = [...noteSteps, { id: makeId("tnote"), text: clean }];
          noteArea.value = "";
          renderStepPanel();
        });
        stepBody.append(noteGroup, addNoteBtn);
      };

      for (const [btn, tab] of [
        [lotoTabBtn, "loto"],
        [cowlTabBtn, "cowls"],
        [noteTabBtn, "note"]
      ] as const) {
        btn.addEventListener("click", () => {
          activeStepTab = tab;
          renderStepPanel();
        });
      }

      const computeTaskSig = (): string =>
        JSON.stringify({
          title: titleInput.value.trim(),
          ata: ataSelect.value,
          allFleets,
          fleets: sortFleetCodes(selectedFleets),
          lotoSteps,
          cowlSteps,
          noteSteps
        });

      const actions = makeLibEl("div", "modal-actions");
      const cancelBtn = makeLibBtn("btn-secondary", "CANCEL");
      const saveBtn = makeLibBtn("btn-primary", "SAVE TASK");

      refreshFleetUi();
      renderStepPanel();
      const baselineSig = computeTaskSig();
      const guard = attachClass2BDirtyGuard(
        handle,
        () => computeTaskSig() !== baselineSig
      );
      cancelBtn.addEventListener("click", guard.requestClose);

      saveBtn.addEventListener("click", () => {
        if (!titleInput.value.trim()) {
          showToast("ENTER A TASK TITLE", "error");
          return;
        }
        if (
          lotoSteps.length === 0 &&
          cowlSteps.length === 0 &&
          noteSteps.length === 0
        ) {
          showToast("ADD AT LEAST ONE LOTO, COWL/DOOR, OR NOTE STEP", "error");
          return;
        }
        void (async () => {
          const saved = await saveTaskTemplate({
            id: existing?.id,
            title: titleInput.value,
            ataChapter: ataSelect.value,
            allFleets,
            effectivity: sortFleetCodes(selectedFleets),
            lotoSteps,
            cowlSteps,
            noteSteps
          });
          if (saved) {
            guard.closeCleanly();
            showToast(`SAVED TASK: ${saved.title}`, "success");
          }
        })();
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(titleGroup, ataGroup, effGroup, stepPillBar, stepBody, actions);
    }
  });
}
