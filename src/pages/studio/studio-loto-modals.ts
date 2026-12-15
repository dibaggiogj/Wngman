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
  renderStudioCanonicalFleetsSelector,
  studioBtn,
  studioEl,
  studioTextInput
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
  readonly group: "ENGINE COWLS" | "CUSTOM DOORS / PANELS";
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
        optionText: card.fullLabel,
        group: "ENGINE COWLS"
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
      optionText: `${door.label} (${scope})`,
      group: "CUSTOM DOORS / PANELS"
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

function openClass2BEditModal(
  id: string,
  title: string,
  size: "sm" | "md",
  saveId: string,
  saveLabel: string,
  setup: (bodyEl: HTMLElement) => {
    readonly isDirty: () => boolean;
    readonly onSave: (closeCleanly: () => void) => void;
  }
): void {
  openCustomModal({
    id,
    title,
    size,
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const { isDirty, onSave } = setup(bodyEl);
      const guard = attachClass2BDirtyGuard(handle, isDirty);
      const actions = studioEl("div", "modal-actions studio-modal-blind-reach");
      actions.append(
        studioBtn("CANCEL", "btn-secondary", guard.requestClose),
        studioBtn(saveLabel, "btn-primary", () => onSave(guard.closeCleanly), saveId)
      );
      bodyEl.appendChild(actions);
    }
  });
}

export function openEditLotoTypeModal(
  pack: StudioWorkspacePack,
  item: StudioWorkspacePack["lotoConfig"]["customTypes"][number]
): void {
  openClass2BEditModal(
    "modal_studio_edit_loto_type",
    "EDIT LOTO ACTION TYPE",
    "sm",
    "btn-studio-save-loto-type",
    "SAVE TYPE",
    (bodyEl) => {
      const labelIn = studioTextInput(
        "inp-studio-edit-loto-type-label",
        36,
        "HYD LOCK OR COLLAR",
        item.label
      );
      const catSel = studioEl("select", undefined, undefined, "sel-studio-edit-loto-type-cat");
      for (const [val, txt] of [
        ["device", "LOTO"],
        ["cb", "C/B"]
      ] as const) {
        const opt = studioEl("option", undefined, txt);
        opt.value = val;
        catSel.appendChild(opt);
      }
      catSel.value = item.category;
      bodyEl.append(
        buildStudioLabeledField("TYPE LABEL", labelIn.id, labelIn),
        buildStudioLabeledField("LISTS UNDER", catSel.id, catSel)
      );
      const baseSig = `${item.label}|${item.category}`;
      return {
        isDirty: () => `${labelIn.value.trim().toUpperCase()}|${catSel.value}` !== baseSig,
        onSave: (closeCleanly) => {
          const clean = sanitizeUpperTitleField(labelIn.value, 36);
          if (!clean) {
            showToast("ENTER A TYPE LABEL", "error", TOAST_NOTICE_MS);
            return;
          }
          if (
            [...DEFAULT_LOTO_TYPES, ...pack.lotoConfig.customTypes].some(
              (t) => t.id !== item.id && t.label === clean
            )
          ) {
            showToast("ACTION TYPE ALREADY EXISTS", "error", TOAST_NOTICE_MS);
            return;
          }
          pack.lotoConfig = {
            ...pack.lotoConfig,
            customTypes: pack.lotoConfig.customTypes.map((t) =>
              t.id === item.id ? { ...t, label: clean, category: catSel.value as LotoCategory } : t
            )
          };
          closeCleanly();
          commitStudioPackMutation();
          showToast("ACTION TYPE UPDATED", "success");
        }
      };
    }
  );
}

export function openEditLotoFieldModal(
  pack: StudioWorkspacePack,
  field: StudioWorkspacePack["lotoConfig"]["customFields"][number]
): void {
  openClass2BEditModal(
    "modal_studio_edit_loto_field",
    "EDIT CUSTOM FIELD",
    "sm",
    "btn-studio-save-loto-field",
    "SAVE FIELD",
    (bodyEl) => {
      const labelIn = studioTextInput(
        "inp-studio-edit-loto-field-label",
        28,
        "SEAL OR TAG NUMBER",
        field.label
      );
      const phIn = studioTextInput(
        "inp-studio-edit-loto-field-ph",
        40,
        "EXPECTED ENTRY FORMAT",
        field.placeholder
      );
      bodyEl.append(
        buildStudioLabeledField("FIELD LABEL", labelIn.id, labelIn),
        buildStudioLabeledField("PLACEHOLDER (OPTIONAL)", phIn.id, phIn)
      );
      const baseSig = `${field.label}|${field.placeholder}`;
      return {
        isDirty: () =>
          `${labelIn.value.trim().toUpperCase()}|${phIn.value.trim().toUpperCase()}` !== baseSig,
        onSave: (closeCleanly) => {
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
          closeCleanly();
          commitStudioPackMutation();
          showToast("CUSTOM FIELD UPDATED", "success");
        }
      };
    }
  );
}

export function openEditLotoDoorModal(
  pack: StudioWorkspacePack,
  door: StudioWorkspacePack["lotoConfig"]["customDoors"][number]
): void {
  let editAll = door.allFleets;
  let editFleets = [...door.fleets];
  openClass2BEditModal(
    "modal_studio_edit_loto_door",
    "EDIT DOOR / PANEL",
    "md",
    "btn-studio-save-loto-door",
    "SAVE DOOR",
    (bodyEl) => {
      const labelIn = studioTextInput(
        "inp-studio-edit-loto-door-label",
        36,
        "APU ACCESS DOOR OR RADOME",
        door.label
      );
      const fleetHost = studioEl("div");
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
      bodyEl.append(
        buildStudioLabeledField("DOOR / PANEL LABEL", labelIn.id, labelIn),
        buildStudioLabeledField("FLEET EFFECTIVITY", "edit-door-eff-group", fleetHost)
      );
      const baseSig = JSON.stringify([door.label, door.allFleets, sortFleetCodes(door.fleets)]);
      return {
        isDirty: () =>
          JSON.stringify([labelIn.value.trim().toUpperCase(), editAll, sortFleetCodes(editFleets)]) !==
          baseSig,
        onSave: (closeCleanly) => {
          const clean = sanitizeUpperTitleField(labelIn.value, 36);
          if (!clean) {
            showToast("ENTER A DOOR OR PANEL LABEL", "error", TOAST_NOTICE_MS);
            return;
          }
          if (!editAll && editFleets.length === 0) {
            showToast("SELECT ALL FLEETS OR AT LEAST ONE FLEET", "error", TOAST_NOTICE_MS);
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
          closeCleanly();
          commitStudioPackMutation();
          showToast("DOOR / PANEL UPDATED", "success");
        }
      };
    }
  );
}
