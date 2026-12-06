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
  openDocumentEditorModal,
  renderFleetSelectorSection
} from "@pages/library/doc-editor-modal";
import { sortFleetCodes } from "@shared/config/fleets";
import { makeId } from "@shared/lib/format";
import { openCustomModal, showToast } from "@shared/ui/toast-modal";

export { openDocumentEditorModal };

export function openTaskTemplateEditorModal(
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
    title: existing ? "EDIT PERSONAL TASK TEMPLATE" : "NEW PERSONAL TASK TEMPLATE",
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const titleGroup = document.createElement("div");
      titleGroup.className = "field-group";
      const titleLbl = document.createElement("label");
      titleLbl.textContent = "TASK TEMPLATE TITLE";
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
      stepBody.className = "card";

      const refreshFleetUi = (): void => {
        renderFleetSelectorSection({
          container: effHost,
          allLabel: "ALL FLEETS",
          isAllSelected: allFleets,
          selectedFleets,
          onToggleAll: () => {
            allFleets = !allFleets;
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
        cowlTabBtn.textContent = `COWLS / DOORS (${cowlSteps.length})`;
        noteTabBtn.textContent = `NOTE (${noteSteps.length})`;

        lotoTabBtn.classList.toggle("active", activeStepTab === "loto");
        cowlTabBtn.classList.toggle("active", activeStepTab === "cowls");
        noteTabBtn.classList.toggle("active", activeStepTab === "note");
        stepBody.innerHTML = "";

        if (activeStepTab === "loto") {
          const cfg = getLotoConfig();
          const pasteToolbar = document.createElement("div");
          pasteToolbar.className = "card-head-row";
          const pasteHint = document.createElement("span");
          pasteHint.className = "muted";
          pasteHint.style.fontSize = "0.72rem";
          pasteHint.style.fontWeight = "800";
          pasteHint.textContent = "ADD MANUALLY, PASTE, OR SCAN AMM / TASK CARD:";

          const applyImportedSteps = ({
            lotoItems,
            cowlItems,
            noteItems
          }: {
            readonly lotoItems: readonly {
              readonly type: string;
              readonly location: string;
              readonly description: string;
              readonly componentId?: string;
              readonly panel?: string;
              readonly gridRow?: string;
              readonly gridCol?: string;
              readonly gridLoc?: string;
            }[];
            readonly cowlItems: readonly {
              readonly cardId: string;
              readonly label: string;
              readonly engineIndex?: number;
              readonly cowlRole?: "fan" | "fan_core" | "single";
            }[];
            readonly noteItems: readonly string[];
          }): void => {
            for (const item of lotoItems) {
              lotoSteps = [
                ...lotoSteps,
                {
                  id: makeId("tloto"),
                  type: item.type,
                  location: item.location,
                  description: item.description,
                  ...(item.componentId ? { componentId: item.componentId } : {}),
                  ...(item.panel ? { panel: item.panel } : {}),
                  ...(item.gridRow ? { gridRow: item.gridRow } : {}),
                  ...(item.gridCol ? { gridCol: item.gridCol } : {}),
                  ...(item.gridLoc ? { gridLoc: item.gridLoc } : {}),
                  custom: {}
                }
              ];
            }
            for (const c of cowlItems) {
              if (c.cowlRole === "fan_core" && c.engineIndex) {
                const peerFanId = `eng_${c.engineIndex}_fan`;
                cowlSteps = cowlSteps.filter((ex) => ex.cardId !== peerFanId);
              }
              if (c.cowlRole === "fan" && c.engineIndex) {
                const peerCoreId = `eng_${c.engineIndex}_core`;
                if (cowlSteps.some((ex) => ex.cardId === peerCoreId)) continue;
              }
              if (!cowlSteps.some((ex) => ex.cardId === c.cardId)) {
                cowlSteps = [
                  ...cowlSteps,
                  { id: makeId("tcowl"), cardId: c.cardId, label: c.label }
                ];
              }
            }
            for (const noteText of noteItems) {
              if (!noteSteps.some((n) => n.text === noteText)) {
                noteSteps = [...noteSteps, { id: makeId("tnote"), text: noteText }];
              }
            }
            renderStepPanel();
          };

          const openFormatsShortcut = (): void => {
            void import("@pages/aircraft/loto-config-modal").then(
              ({ openLotoConfigModal }) => openLotoConfigModal("formats")
            );
          };

          const smartBtnsWrap = document.createElement("div");
          smartBtnsWrap.className = "loto-smart-btn-pair";

          const scanTaskLotoBtn = document.createElement("button");
          scanTaskLotoBtn.type = "button";
          scanTaskLotoBtn.className = "btn-secondary btn-xs";
          scanTaskLotoBtn.id = "btn-task-builder-scan-loto";
          scanTaskLotoBtn.textContent = "SCAN LOTO";
          scanTaskLotoBtn.addEventListener("click", () => {
            const orderedFleets = allFleets ? [] : sortFleetCodes(selectedFleets);
            const previewFleet = orderedFleets[0] ?? "737-800";
            void import("@pages/shared/loto-smart-scan").then(
              ({ openLotoSmartScanner }) => {
                openLotoSmartScanner({
                  mode: "task_builder",
                  fleet: allFleets ? undefined : previewFleet,
                  fleets: orderedFleets,
                  existingLoto: lotoSteps,
                  onOpenFormatsConfig: openFormatsShortcut,
                  onConfirm: applyImportedSteps
                });
              }
            );
          });

          const pasteTaskLotoBtn = document.createElement("button");
          pasteTaskLotoBtn.type = "button";
          pasteTaskLotoBtn.className = "btn-primary btn-xs";
          pasteTaskLotoBtn.id = "btn-task-builder-paste-loto";
          pasteTaskLotoBtn.textContent = "PASTE LOTO";
          pasteTaskLotoBtn.addEventListener("click", () => {
            const orderedFleets = allFleets ? [] : sortFleetCodes(selectedFleets);
            const previewFleet = orderedFleets[0] ?? "737-800";
            void import("@features/loto-paste/paste-loto-modal").then(
              ({ openPasteLotoModal }) => {
                openPasteLotoModal({
                  mode: "task_builder",
                  fleet: allFleets ? undefined : previewFleet,
                  fleets: orderedFleets,
                  existingLoto: lotoSteps,
                  onOpenFormatsConfig: openFormatsShortcut,
                  onConfirm: applyImportedSteps
                });
              }
            );
          });

          smartBtnsWrap.append(scanTaskLotoBtn, pasteTaskLotoBtn);
          pasteToolbar.append(pasteHint, smartBtnsWrap);
          stepBody.appendChild(pasteToolbar);

          for (const step of lotoSteps) {
            const row = document.createElement("div");
            row.className = "doc-item-row";
            const info = document.createElement("div");
            info.className = "doc-item-title-line";
            const typeBadge = document.createElement("span");
            typeBadge.className = "pill loto-type-pill";
            typeBadge.textContent = getLotoTypeById(step.type).label;
            const txtSpan = document.createElement("span");
            txtSpan.textContent = `${step.location} — ${step.description}`;
            txtSpan.style.fontWeight = "800";
            info.append(typeBadge, txtSpan);
            if (cfg.displayComponentId && step.componentId) {
              const compPill = document.createElement("span");
              compPill.className = "pill pill-amber";
              compPill.textContent = step.componentId;
              info.appendChild(compPill);
            }
            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "btn-danger-sm";
            rmBtn.textContent = "✕";
            rmBtn.addEventListener("click", () => {
              lotoSteps = lotoSteps.filter((s) => s.id !== step.id);
              renderStepPanel();
            });
            row.append(info, rmBtn);
            stepBody.appendChild(row);
          }

          const typeSel = document.createElement("select");
          for (const t of cfg.lotoTypes) {
            const opt = document.createElement("option");
            opt.value = t.id;
            opt.textContent = t.label;
            typeSel.appendChild(opt);
          }
          const locIn = document.createElement("input");
          locIn.type = "text";
          locIn.placeholder = "PANEL / LOCATION (E.G., P6-2)...";
          locIn.maxLength = 32;

          const descIn = document.createElement("input");
          descIn.type = "text";
          descIn.placeholder = "DESCRIPTION (E.G., GEN 1 CTRL)...";
          descIn.maxLength = 80;

          const compIn = document.createElement("input");
          compIn.type = "text";
          compIn.placeholder = "COMPONENT ID (OPTIONAL, E.G., C00276)...";
          compIn.maxLength = 24;
          compIn.className = cfg.displayComponentId ? "" : "hidden";

          const customHost = document.createElement("div");
          customHost.className = "loto-custom-fields-wrap";
          const customRefs = new Map<string, HTMLInputElement>();

          const syncCustomInputs = (): void => {
            customHost.innerHTML = "";
            customRefs.clear();
            for (const f of getCustomFieldsForLotoType(typeSel.value)) {
              const inp = document.createElement("input");
              inp.type = "text";
              inp.placeholder = f.placeholder || f.label;
              inp.maxLength = 48;
              customHost.appendChild(inp);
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
            const cleanComp = cfg.displayComponentId
              ? compIn.value.trim().toUpperCase()
              : "";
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
                ...(cleanComp ? { componentId: cleanComp } : {}),
                ...(coords?.panel ? { panel: coords.panel } : {}),
                ...(coords?.gridRow ? { gridRow: coords.gridRow } : {}),
                ...(coords?.gridCol ? { gridCol: coords.gridCol } : {}),
                ...(coords?.gridLoc ? { gridLoc: coords.gridLoc } : {}),
                custom: customObj
              }
            ];
            locIn.value = "";
            descIn.value = "";
            compIn.value = "";
            renderStepPanel();
          });
          stepBody.append(typeSel, locIn, descIn, compIn, customHost, addBtn);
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
            chip.textContent = card.fullLabel;
            chip.addEventListener("click", () => {
              cowlSteps = active
                ? cowlSteps.filter((c) => c.cardId !== card.id)
                : [...cowlSteps, { id: makeId("tcowl"), cardId: card.id, label: card.fullLabel }];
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
          rmBtn.className = "btn-danger-sm";
          rmBtn.textContent = "✕";
          rmBtn.addEventListener("click", () => {
            noteSteps = noteSteps.filter((x) => x.id !== n.id);
            renderStepPanel();
          });
          row.append(txt, rmBtn);
          stepBody.appendChild(row);
        }

        const noteArea = document.createElement("textarea");
        noteArea.rows = 3;
        noteArea.maxLength = 400;
        noteArea.placeholder = "TYPE CHECKLIST NOTE STEP (MULTI-LINE TEXT STAYS TOGETHER AS ONE CHECKABLE ROW)...";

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
        stepBody.append(noteArea, addNoteBtn);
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

      const actions = document.createElement("div");
      actions.className = "modal-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", handle.close);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE TEMPLATE";
      saveBtn.addEventListener("click", () => {
        if (!titleInput.value.trim()) {
          showToast("ENTER A TASK TEMPLATE TITLE", "error");
          return;
        }
        if (lotoSteps.length === 0 && cowlSteps.length === 0 && noteSteps.length === 0) {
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
            handle.close();
            showToast(`SAVED TEMPLATE: ${saved.title}`, "success");
          }
        })();
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(titleGroup, ataGroup, effGroup, stepPillBar, stepBody, actions);
      refreshFleetUi();
      renderStepPanel();
    }
  });
}
