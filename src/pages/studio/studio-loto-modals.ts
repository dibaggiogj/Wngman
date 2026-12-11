import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  DEFAULT_LOTO_TYPES,
  getCowlAndDoorCardsForFleet,
  type LotoActionTypeDef,
  type LotoCategory
} from "@entities/loto-config/store";
import type {
  ValidatedPackLotoConfig,
  ValidatedPackTaskEntry
} from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  renderStudioCanonicalFleetsSelector
} from "@pages/studio/studio-tabs-view";
import { sortFleetCodes } from "@shared/config/fleets";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import {
  openCustomModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

export interface StudioCowlDoorOption {
  readonly cardId: string;
  readonly label: string;
  readonly optionText: string;
}

const REPRESENTATIVE_ENGINE_FLEETS = [
  "737-800",
  "MD-11",
  "747-8",
  "ATR 72",
  "CESSNA 172"
] as const;

export function getLiveStudioLotoActionTypes(
  lotoConfig: ValidatedPackLotoConfig
): LotoActionTypeDef[] {
  const seen = new Set<string>(DEFAULT_LOTO_TYPES.map((t) => t.id));
  const custom: LotoActionTypeDef[] = [];
  for (const ct of lotoConfig.customTypes) {
    if (seen.has(ct.id)) continue;
    seen.add(ct.id);
    custom.push({
      id: ct.id,
      label: ct.label,
      category: ct.category,
      isBuiltIn: false
    });
  }
  return [...DEFAULT_LOTO_TYPES, ...custom];
}

export function getLiveStudioCowlDoorPickerOptions(
  lotoConfig: ValidatedPackLotoConfig
): StudioCowlDoorOption[] {
  const out: StudioCowlDoorOption[] = [];
  const seenIds = new Set<string>();
  for (const repFleet of REPRESENTATIVE_ENGINE_FLEETS) {
    for (const card of getCowlAndDoorCardsForFleet(repFleet)) {
      if (card.section !== "ENGINES" || seenIds.has(card.id)) continue;
      seenIds.add(card.id);
      out.push({
        cardId: card.id,
        label: card.fullLabel,
        optionText: `${card.fullLabel} (BUILT-IN ENGINE COWL)`
      });
    }
  }
  for (const door of lotoConfig.customDoors) {
    if (seenIds.has(door.id)) continue;
    seenIds.add(door.id);
    const scope = door.allFleets
      ? "ALL FLEETS"
      : sortFleetCodes(door.fleets).join(" / ");
    out.push({
      cardId: door.id,
      label: door.label,
      optionText: `${door.label} (${scope})`
    });
  }
  return out;
}

export function detectStudioTaskDoorFleetMismatch(
  task: Pick<ValidatedPackTaskEntry, "allFleets" | "fleets">,
  cardId: string,
  customDoors: ValidatedPackLotoConfig["customDoors"]
): string | null {
  const customDoor = customDoors.find((d) => d.id === cardId);
  if (customDoor) {
    if (customDoor.allFleets) return null;
    const doorFleets = sortFleetCodes(customDoor.fleets);
    if (task.allFleets) {
      return `FLEET MISMATCH: "${customDoor.label}" APPLIES TO ${doorFleets.join(" / ")} ONLY (TASK IS ALL FLEETS)`;
    }
    const missing = sortFleetCodes(task.fleets).filter(
      (fl) => !doorFleets.includes(fl)
    );
    if (missing.length > 0) {
      return `FLEET MISMATCH: "${customDoor.label}" APPLIES TO ${doorFleets.join(" / ")} (NOT ${missing.join(" / ")})`;
    }
    return null;
  }

  if (cardId.startsWith("eng_") && !task.allFleets && task.fleets.length > 0) {
    const missing = sortFleetCodes(task.fleets).filter(
      (fl) => !getCowlAndDoorCardsForFleet(fl).some((c) => c.id === cardId)
    );
    if (missing.length > 0) {
      return `FLEET MISMATCH: ENGINE COWL DOES NOT MATCH ${missing.join(" / ")}`;
    }
  }
  return null;
}

export function openEditLotoTypeModal(
  pack: StudioWorkspacePack,
  item: StudioWorkspacePack["lotoConfig"]["customTypes"][number]
): void {
  openCustomModal({
    id: "modal_studio_edit_loto_type",
    title: "EDIT LOTO ACTION TYPE",
    size: "sm",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const labelIn = document.createElement("input");
      labelIn.type = "text";
      labelIn.id = "inp-studio-edit-loto-type-label";
      labelIn.maxLength = 36;
      labelIn.placeholder = "HYD LOCK OR COLLAR";
      labelIn.value = item.label;

      const catSel = document.createElement("select");
      catSel.id = "sel-studio-edit-loto-type-cat";
      for (const [val, txt] of [
        ["device", "LOTO"],
        ["cb", "C/B"]
      ] as const) {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = txt;
        catSel.appendChild(opt);
      }
      catSel.value = item.category;

      const baseSig = `${item.label}|${item.category}`;
      const guard = attachClass2BDirtyGuard(
        handle,
        () => `${labelIn.value.trim().toUpperCase()}|${catSel.value}` !== baseSig
      );

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "btn-studio-save-loto-type";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE TYPE";
      saveBtn.addEventListener("click", () => {
        const clean = sanitizeUpperTitleField(labelIn.value, 36);
        if (!clean) {
          showToast("ENTER A TYPE LABEL", "error", TOAST_NOTICE_MS);
          return;
        }
        const dup = [...DEFAULT_LOTO_TYPES, ...pack.lotoConfig.customTypes].some(
          (t) => t.id !== item.id && t.label === clean
        );
        if (dup) {
          showToast("ACTION TYPE ALREADY EXISTS", "error", TOAST_NOTICE_MS);
          return;
        }
        pack.lotoConfig = {
          ...pack.lotoConfig,
          customTypes: pack.lotoConfig.customTypes.map((t) =>
            t.id === item.id
              ? { ...t, label: clean, category: catSel.value as LotoCategory }
              : t
          )
        };
        guard.closeCleanly();
        commitStudioPackMutation();
        showToast("ACTION TYPE UPDATED", "success");
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(
        buildStudioLabeledField(
          "TYPE LABEL",
          "inp-studio-edit-loto-type-label",
          labelIn
        ),
        buildStudioLabeledField(
          "LISTS UNDER",
          "sel-studio-edit-loto-type-cat",
          catSel
        ),
        actions
      );
    }
  });
}

export function openEditLotoFieldModal(
  pack: StudioWorkspacePack,
  field: StudioWorkspacePack["lotoConfig"]["customFields"][number]
): void {
  openCustomModal({
    id: "modal_studio_edit_loto_field",
    title: "EDIT CUSTOM FIELD",
    size: "sm",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const labelIn = document.createElement("input");
      labelIn.type = "text";
      labelIn.id = "inp-studio-edit-loto-field-label";
      labelIn.maxLength = 28;
      labelIn.placeholder = "SEAL OR TAG NUMBER";
      labelIn.value = field.label;

      const phIn = document.createElement("input");
      phIn.type = "text";
      phIn.id = "inp-studio-edit-loto-field-ph";
      phIn.maxLength = 40;
      phIn.placeholder = "EXPECTED ENTRY FORMAT";
      phIn.value = field.placeholder;

      const baseSig = `${field.label}|${field.placeholder}`;
      const guard = attachClass2BDirtyGuard(
        handle,
        () =>
          `${labelIn.value.trim().toUpperCase()}|${phIn.value.trim().toUpperCase()}` !==
          baseSig
      );

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "btn-studio-save-loto-field";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE FIELD";
      saveBtn.addEventListener("click", () => {
        const clean = sanitizeUpperTitleField(labelIn.value, 28);
        if (!clean) {
          showToast("ENTER A CUSTOM FIELD LABEL", "error", TOAST_NOTICE_MS);
          return;
        }
        const ph = sanitizeUpperTitleField(phIn.value, 40) || clean;
        pack.lotoConfig = {
          ...pack.lotoConfig,
          customFields: pack.lotoConfig.customFields.map((f) =>
            f.id === field.id ? { ...f, label: clean, placeholder: ph } : f
          )
        };
        guard.closeCleanly();
        commitStudioPackMutation();
        showToast("CUSTOM FIELD UPDATED", "success");
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(
        buildStudioLabeledField(
          "FIELD LABEL",
          "inp-studio-edit-loto-field-label",
          labelIn
        ),
        buildStudioLabeledField(
          "PLACEHOLDER (OPTIONAL)",
          "inp-studio-edit-loto-field-ph",
          phIn
        ),
        actions
      );
    }
  });
}

export function openEditLotoDoorModal(
  pack: StudioWorkspacePack,
  door: StudioWorkspacePack["lotoConfig"]["customDoors"][number]
): void {
  let editAll = door.allFleets;
  let editFleets = [...door.fleets];

  openCustomModal({
    id: "modal_studio_edit_loto_door",
    title: "EDIT DOOR / PANEL",
    size: "md",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const labelIn = document.createElement("input");
      labelIn.type = "text";
      labelIn.id = "inp-studio-edit-loto-door-label";
      labelIn.maxLength = 36;
      labelIn.placeholder = "APU ACCESS DOOR OR RADOME";
      labelIn.value = door.label;

      const fleetHost = document.createElement("div");
      const mountFleets = (): void => {
        renderStudioCanonicalFleetsSelector({
          hostEl: fleetHost,
          idPrefix: "edit-door-eff",
          allowGeneralNonFleet: false,
          isGeneralNonFleet: editAll,
          selectedFleets: editFleets,
          onChange: (next) => {
            editAll = next.isGeneralNonFleet;
            editFleets = sortFleetCodes(next.fleets);
            mountFleets();
          }
        });
      };
      mountFleets();

      const baseSig = JSON.stringify([
        door.label,
        door.allFleets,
        sortFleetCodes(door.fleets)
      ]);
      const guard = attachClass2BDirtyGuard(
        handle,
        () =>
          JSON.stringify([
            labelIn.value.trim().toUpperCase(),
            editAll,
            sortFleetCodes(editFleets)
          ]) !== baseSig
      );

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "btn-studio-save-loto-door";
      saveBtn.className = "btn-primary";
      saveBtn.textContent = "SAVE DOOR";
      saveBtn.addEventListener("click", () => {
        const clean = sanitizeUpperTitleField(labelIn.value, 36);
        if (!clean) {
          showToast("ENTER A DOOR OR PANEL LABEL", "error", TOAST_NOTICE_MS);
          return;
        }
        if (!editAll && editFleets.length === 0) {
          showToast(
            "SELECT ALL FLEETS OR AT LEAST ONE FLEET",
            "error",
            TOAST_NOTICE_MS
          );
          return;
        }
        pack.lotoConfig = {
          ...pack.lotoConfig,
          customDoors: pack.lotoConfig.customDoors.map((d) =>
            d.id === door.id
              ? {
                  ...d,
                  label: clean,
                  allFleets: editAll,
                  fleets: editAll ? [] : sortFleetCodes(editFleets)
                }
              : d
          )
        };
        guard.closeCleanly();
        commitStudioPackMutation();
        showToast("DOOR / PANEL UPDATED", "success");
      });

      actions.append(cancelBtn, saveBtn);
      bodyEl.append(
        buildStudioLabeledField(
          "DOOR / PANEL LABEL",
          "inp-studio-edit-loto-door-label",
          labelIn
        ),
        buildStudioLabeledField(
          "FLEET EFFECTIVITY",
          "edit-door-eff-group",
          fleetHost
        ),
        actions
      );
    }
  });
}
