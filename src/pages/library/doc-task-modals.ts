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
      const titleGroup = document.createElement("div");
      titleGroup.className = "field-group";
      const titleLbl = document.createElement("label");
      titleLbl.textContent = "TASK TITLE";
      const titleInput = document.createElement("input");
      titleInput.type = "text";
      titleInput.maxLength = 72;
      titleInput.placeholder = "E.G., IDG OIL FILTER REPLACEMENT...";
      titleInput.value = existing?.title ?? "";
      titleGroup.append(titleLbl, titleInput);

      const ataGroup = document.createElement("div");
      ataGroup.className = "field-group";
      const ataLbl = document.createElement("label");
      ataLbl.textContent = "ATA CHAPTER";
      const ataSelect = buildAtaSelect(existing?.ataChapter ?? "GENERAL");
      ataGroup.append(ataLbl, ataSelect);

      const effGroup = document.createElement("div");
      effGroup.className = "field-group";
      const effLbl = document.createElement("label");
      effLbl.textContent = "FLEET EFFECTIVITY";
      const effHost = document.createElement("div");
      effHost.style.display = "flex";
      effHost.style.flexDirection = "column";
      effHost.style.gap = "8px";
      effGroup.append(effLbl, effHost);

      const stepPillBar = document.createElement("div");
      stepPillBar.className = "step-pill-3";
      const lotoTabBtn = document.createElement("button");
      lotoTabBtn.type = "button";
      lotoTabBtn.className = "step-pill-btn";
      const cowlTabBtn = document.createElement("button");
      cowlTabBtn.type = "button";
      cowlTabBtn.className = "step-pill-btn";
      const noteTabBtn = document.createElement("button");
      noteTabBtn.type = "button";
      noteTabBtn.className = "step-pill-btn";
      stepPillBar.append(lotoTabBtn, cowlTabBtn, noteTabBtn);

      const stepBody = document.createElement("div");
      stepBody.className = "task-step-section";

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
            const row = document.createElement("div");
            row.className = "doc-item-row";
            const info = document.createElement("div");
            info.className = "doc-item-title-line";
            const typeBadge = document.createElement("span");
            typeBadge.className = "pill loto-type-pill";
            typeBadge.textContent = getLotoTypeById(step.type).label;
            const txtSpan = document.createElement("span");
            setTwoDisplayHeading(txtSpan, step.location, step.description, " — ");
            txtSpan.style.fontWeight = "800";
            info.append(typeBadge, txtSpan);
            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "loto-del-x";
            rmBtn.textContent = "✕";
            rmBtn.addEventListener("click", () => {
              lotoSteps = lotoSteps.filter((s) => s.id !== step.id);
              renderStepPanel();
            });
            row.append(info, rmBtn);
            stepBody.appendChild(row);
          }

          const makeStepField = <T extends HTMLElement>(
            lblText: string,
            ctrlId: string,
            ctrl: T
          ): HTMLDivElement => {
            const grp = document.createElement("div");
            grp.className = "field-group";
            const lbl = document.createElement("label");
            lbl.htmlFor = ctrlId;
            lbl.textContent = lblText;
            ctrl.id = ctrlId;
            grp.append(lbl, ctrl);
            return grp;
          };

          const typeSel = document.createElement("select");
          for (const t of cfg.lotoTypes) {
            const opt = document.createElement("option");
            opt.value = t.id;
            opt.textContent = t.label;
            typeSel.appendChild(opt);
          }
          const locIn = document.createElement("input");
          locIn.type = "text";
          locIn.placeholder = "E.G., P18-2 B5 OR 49VU A03";
          locIn.maxLength = 32;

          const descIn = document.createElement("input");
          descIn.type = "text";
          descIn.placeholder = "E.G., GEN 1 CTRL";
          descIn.maxLength = 80;

          const customHost = document.createElement("div");
          customHost.className = "loto-custom-fields-wrap";
          const customRefs = new Map<string, HTMLInputElement>();

          const syncCustomInputs = (): void => {
            const isCb = getLotoTypeById(typeSel.value).category === "cb";
            locIn.placeholder = isCb
              ? "E.G., P18-2 B5 OR 49VU A03"
              : "E.G., FLT DECK, LH ENG";
            customHost.innerHTML = "";
            customRefs.clear();
            let cIdx = 0;
            for (const f of getCustomFieldsForLotoType(typeSel.value)) {
              cIdx += 1;
              const inp = document.createElement("input");
              inp.type = "text";
              inp.placeholder = f.placeholder || f.label;
              inp.maxLength = 48;
              customHost.appendChild(
                makeStepField(f.label, `inp-task-loto-custom-${cIdx}`, inp)
              );
              customRefs.set(f.label, inp);
            }
          };
          typeSel.addEventListener("change", syncCustomInputs);
          syncCustomInputs();

          const addBtn = document.createElement("button");
          addBtn.type = "button";
          addBtn.className = "btn-secondary";
          addBtn.textContent = "+ ADD LOTO STEP";
          addBtn.addEventListener("click", () => {
            if (!locIn.value.trim() && !descIn.value.trim()) {
              showToast("ENTER LOTO LOCATION OR DESCRIPTION", "error");
              return;
            }
            const customObj: Record<string, string> = {};
            for (const [k, inp] of customRefs.entries()) {
              if (inp.value.trim()) customObj[k] = inp.value.trim().toUpperCase();
            }
            const cleanLoc = locIn.value.trim().toUpperCase() || "GENERAL";
            const typeDef = getLotoTypeById(typeSel.value);
            const coords =
              typeDef.category === "cb"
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
            makeStepField("LOTO TYPE", "sel-task-loto-type", typeSel),
            makeStepField("PANEL / LOCATION", "inp-task-loto-loc", locIn),
            makeStepField("DESCRIPTION", "inp-task-loto-desc", descIn),
            customHost,
            addBtn
          );
          return;
        }

        if (activeStepTab === "cowls") {
          const previewFleet = allFleets
            ? "737-800"
            : sortFleetCodes(selectedFleets)[0] ?? "737-800";
          const hint = document.createElement("div");
          hint.className = "muted";
          hint.style.fontSize = "0.74rem";
          hint.style.fontWeight = "800";
          hint.textContent =
            "TAP ANY COWL OR DOOR CARD BELOW TO MARK IT OPEN AUTOMATICALLY WHEN THIS TASK LOADS:";
          stepBody.appendChild(hint);

          const chipGrid = document.createElement("div");
          chipGrid.className = "fleet-pill-row";
          for (const card of getCowlAndDoorCardsForFleet(previewFleet)) {
            const active = cowlSteps.some((c) => c.cardId === card.id);
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = active ? "fleet-toggle-chip active" : "fleet-toggle-chip";
            setNonDanglingText(chip, card.fullLabel);
            chip.addEventListener("click", () => {
              cowlSteps = active
                ? cowlSteps.filter((c) => c.cardId !== card.id)
                : [
                    ...cowlSteps,
                    { id: makeId("tcowl"), cardId: card.id, label: card.fullLabel }
                  ];
              renderStepPanel();
            });
            chipGrid.appendChild(chip);
          }
          stepBody.appendChild(chipGrid);
          return;
        }

        for (const n of noteSteps) {
          const row = document.createElement("div");
          row.className = "doc-item-row";
          const txt = document.createElement("div");
          txt.style.whiteSpace = "pre-wrap";
          txt.style.fontWeight = "800";
          txt.textContent = n.text;
          const rmBtn = document.createElement("button");
          rmBtn.type = "button";
          rmBtn.className = "loto-del-x";
          rmBtn.textContent = "✕";
          rmBtn.addEventListener("click", () => {
            noteSteps = noteSteps.filter((x) => x.id !== n.id);
            renderStepPanel();
          });
          row.append(txt, rmBtn);
          stepBody.appendChild(row);
        }

        const noteGroup = document.createElement("div");
        noteGroup.className = "field-group";
        const noteLbl = document.createElement("label");
        noteLbl.htmlFor = "inp-task-note-step";
        noteLbl.textContent = "CHECKLIST NOTE";
        const noteArea = document.createElement("textarea");
        noteArea.id = "inp-task-note-step";
        noteArea.rows = 3;
        noteArea.maxLength = 400;
        noteArea.placeholder =
          "TYPE CHECKLIST NOTE STEP (MULTI-LINE TEXT STAYS TOGETHER AS ONE CHECKABLE ROW)...";
        noteGroup.append(noteLbl, noteArea);

        const addNoteBtn = document.createElement("button");
        addNoteBtn.type = "button";
        addNoteBtn.className = "btn-secondary";
        addNoteBtn.textContent = "+ ADD NOTE STEP";
        addNoteBtn.addEventListener("click", () => {
          const clean = noteArea.value.replace(/\r\n/g, "\n").trim().toUpperCase();
          if (!clean) return;
          noteSteps = [...noteSteps, { id: makeId("tnote"), text: clean }];
          noteArea.value = "";
          renderStepPanel();
        });
        stepBody.append(noteGroup, addNoteBtn);
      };

      lotoTabBtn.addEventListener("click", () => {
        activeStepTab = "loto";
        renderStepPanel();
      });
      cowlTabBtn.addEventListener("click", () => {
        activeStepTab = "cowls";
        renderStepPanel();
      });
      noteTabBtn.addEventListener("click", () => {
        activeStepTab = "note";
        renderStepPanel();
      });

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

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE TASK";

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
