import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import {
  DEFAULT_LOTO_TYPES,
  type LotoCategory
} from "@entities/loto-config/store";
import {
  openEditLotoDoorModal,
  openEditLotoFieldModal,
  openEditLotoTypeModal
} from "@pages/studio/studio-loto-modals";
import {
  buildStudioLotoConfigQrPayload,
  openStudioInContextQrModal
} from "@pages/studio/studio-qr-export";
import {
  commitStudioPackMutation,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  buildStudioOrphanFleetBadgeEl,
  findOrphanFleetsForPack,
  renderStudioCanonicalFleetsSelector
} from "@pages/studio/studio-tabs-view";
import { sortFleetCodes } from "@shared/config/fleets";
import { makeId } from "@shared/lib/format";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

let draftDoorAllFleets = true;
let draftDoorFleets: string[] = [];

function buildRowActionPair(
  onEdit: () => void,
  onDelete: () => void
): HTMLDivElement {
  const tools = document.createElement("div");
  tools.className = "studio-row-tools";
  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "btn-secondary btn-xs";
  editBtn.textContent = "EDIT";
  editBtn.addEventListener("click", onEdit);
  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "btn-secondary btn-xs";
  delBtn.textContent = "DELETE";
  delBtn.addEventListener("click", onDelete);
  tools.append(editBtn, delBtn);
  return tools;
}

export function renderStudioLotoConfigTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statStrip: HTMLElement,
  statReadout: HTMLElement
): void {
  const cfg = pack.lotoConfig;
  statReadout.textContent = `C/B FORMAT: ${cfg.cbFormatMode.toUpperCase()} • ${cfg.customTypes.length} CUSTOM TYPES • ${cfg.customFields.length} CUSTOM FIELDS • ${cfg.customDoors.length} CUSTOM DOORS`;

  const qrBtn = document.createElement("button");
  qrBtn.type = "button";
  qrBtn.id = "btn-studio-loto-export-qr";
  qrBtn.className = "btn-secondary btn-with-icon";
  qrBtn.append(createUiIcon("qrFinder"), document.createTextNode("EXPORT QR"));
  qrBtn.addEventListener("click", () => {
    openStudioInContextQrModal({
      modalId: "modal_studio_loto_qr",
      title: "LOTO & DOOR CONFIG",
      subtitle: "SCAN IN DOWNLOCK HUD TO MERGE CUSTOM LOTO & DOOR SETTINGS",
      result: buildStudioLotoConfigQrPayload(pack.lotoConfig)
    });
  });
  statStrip.appendChild(qrBtn);

  // 1. OEM FORMATS | GENERIC FORMAT
  const fmtSec = document.createElement("section");
  fmtSec.className = "studio-section";
  const fmtHead = document.createElement("h2");
  fmtHead.className = "studio-section-title";
  fmtHead.textContent = "CIRCUIT BREAKER TABLE FORMAT";

  const fmtBar = document.createElement("div");
  fmtBar.className = "studio-subtabs-bar";
  fmtBar.setAttribute("role", "group");
  fmtBar.setAttribute("aria-label", "CIRCUIT BREAKER TABLE FORMAT");
  for (const [mode, label] of [
    ["oem", "OEM FORMATS"],
    ["generic", "GENERIC FORMAT"]
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `btn-studio-cb-fmt-${mode}`;
    btn.className =
      cfg.cbFormatMode === mode ? "studio-subtab-btn active" : "studio-subtab-btn";
    btn.textContent = label;
    btn.setAttribute("aria-pressed", String(cfg.cbFormatMode === mode));
    btn.addEventListener("click", () => {
      if (pack.lotoConfig.cbFormatMode === mode) return;
      pack.lotoConfig = { ...pack.lotoConfig, cbFormatMode: mode };
      commitStudioPackMutation();
    });
    fmtBar.appendChild(btn);
  }
  fmtSec.append(fmtHead, fmtBar);
  paneHost.appendChild(fmtSec);

  // 2. LOTO ACTION TYPES
  const typesSec = document.createElement("section");
  typesSec.className = "studio-section";
  const typesHead = document.createElement("h2");
  typesHead.className = "studio-section-title";
  typesHead.textContent = "LOTO ACTION TYPES";
  const typesList = document.createElement("div");
  typesList.id = "studio-loto-types-list";
  typesList.className = "studio-divided-list";

  for (const bt of DEFAULT_LOTO_TYPES) {
    const row = document.createElement("div");
    row.className = "studio-list-row";
    const left = document.createElement("span");
    left.className = "studio-row-primary";
    left.textContent = bt.label;
    const right = document.createElement("span");
    right.className = "studio-row-meta";
    right.textContent = `LISTS UNDER: ${bt.category === "cb" ? "C/B" : "LOTO"} • BUILT-IN`;
    row.append(left, right);
    typesList.appendChild(row);
  }

  for (const ct of cfg.customTypes) {
    const row = document.createElement("div");
    row.className = "studio-list-row";
    row.dataset.customTypeId = ct.id;
    const left = document.createElement("div");
    left.className = "studio-row-stack";
    const title = document.createElement("span");
    title.className = "studio-row-primary";
    title.textContent = ct.label;
    const meta = document.createElement("span");
    meta.className = "studio-row-meta";
    meta.textContent = `LISTS UNDER: ${ct.category === "cb" ? "C/B" : "LOTO"}`;
    left.append(title, meta);

    row.append(
      left,
      buildRowActionPair(
        () => openEditLotoTypeModal(pack, ct),
        () => {
          const refCount = pack.tasks.reduce(
            (n, t) => n + t.lotoSteps.filter((s) => s.type === ct.id).length,
            0
          );
          const suffix =
            refCount > 0 ? ` (${refCount} TASK STEP(S) USE THIS TYPE)` : "";
          void openConfirmModal({
            title: "DELETE ACTION TYPE",
            message: `DELETE CUSTOM ACTION TYPE "${ct.label}"${suffix}?`,
            cancelLabel: "CANCEL",
            confirmLabel: "DELETE TYPE",
            tone: "danger",
            closeOnBackdrop: false
          }).then((ok) => {
            if (!ok) return;
            pack.lotoConfig = {
              ...pack.lotoConfig,
              customTypes: pack.lotoConfig.customTypes.filter(
                (x) => x.id !== ct.id
              )
            };
            commitStudioPackMutation();
            showToast("ACTION TYPE DELETED", "info");
          });
        }
      )
    );
    typesList.appendChild(row);
  }

  const typeLabelIn = document.createElement("input");
  typeLabelIn.type = "text";
  typeLabelIn.id = "inp-studio-loto-type-label";
  typeLabelIn.maxLength = 36;
  typeLabelIn.placeholder = "HYD LOCK OR COLLAR";

  const typeCatSel = document.createElement("select");
  typeCatSel.id = "sel-studio-loto-type-cat";
  for (const [val, txt] of [
    ["device", "LOTO"],
    ["cb", "C/B"]
  ] as const) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = txt;
    typeCatSel.appendChild(opt);
  }

  const addTypeBtn = document.createElement("button");
  addTypeBtn.type = "button";
  addTypeBtn.id = "btn-studio-add-loto-type";
  addTypeBtn.className = "btn-secondary";
  addTypeBtn.textContent = "+ ADD TYPE";
  addTypeBtn.addEventListener("click", () => {
    const clean = sanitizeUpperTitleField(typeLabelIn.value, 36);
    if (!clean) {
      showToast("ENTER A TYPE LABEL", "error", TOAST_NOTICE_MS);
      return;
    }
    const dup = [...DEFAULT_LOTO_TYPES, ...pack.lotoConfig.customTypes].some(
      (t) => t.label === clean
    );
    if (dup) {
      showToast("ACTION TYPE ALREADY EXISTS", "error", TOAST_NOTICE_MS);
      return;
    }
    pack.lotoConfig = {
      ...pack.lotoConfig,
      customTypes: [
        ...pack.lotoConfig.customTypes,
        {
          id: makeId("ltype"),
          label: clean,
          category: typeCatSel.value as LotoCategory,
          isBuiltIn: false
        }
      ]
    };
    typeLabelIn.value = "";
    commitStudioPackMutation();
    showToast(`ADDED TYPE: ${clean}`, "success");
  });

  const addTypeRow = document.createElement("div");
  addTypeRow.className = "studio-add-inline-grid";
  addTypeRow.append(
    buildStudioLabeledField(
      "TYPE LABEL",
      "inp-studio-loto-type-label",
      typeLabelIn
    ),
    buildStudioLabeledField("LISTS UNDER", "sel-studio-loto-type-cat", typeCatSel),
    addTypeBtn
  );
  typesSec.append(typesHead, typesList, addTypeRow);
  paneHost.appendChild(typesSec);

  // 3. CUSTOM LOTO FIELDS
  const fieldsSec = document.createElement("section");
  fieldsSec.className = "studio-section";
  const fieldsHead = document.createElement("h2");
  fieldsHead.className = "studio-section-title";
  fieldsHead.textContent = "CUSTOM LOTO FIELDS";
  fieldsSec.appendChild(fieldsHead);

  if (cfg.customFields.length > 0) {
    const fieldsList = document.createElement("div");
    fieldsList.id = "studio-loto-fields-list";
    fieldsList.className = "studio-divided-list";
    for (const cf of cfg.customFields) {
      const row = document.createElement("div");
      row.className = "studio-list-row";
      const left = document.createElement("div");
      left.className = "studio-row-stack";
      const t = document.createElement("span");
      t.className = "studio-row-primary";
      t.textContent = cf.label;
      const m = document.createElement("span");
      m.className = "studio-row-meta";
      m.textContent = `FORMAT HINT: ${cf.placeholder}`;
      left.append(t, m);
      row.append(
        left,
        buildRowActionPair(
          () => openEditLotoFieldModal(pack, cf),
          () => {
            void openConfirmModal({
              title: "DELETE CUSTOM FIELD",
              message: `DELETE CUSTOM FIELD "${cf.label}"?`,
              cancelLabel: "CANCEL",
              confirmLabel: "DELETE FIELD",
              tone: "danger",
              closeOnBackdrop: false
            }).then((ok) => {
              if (!ok) return;
              pack.lotoConfig = {
                ...pack.lotoConfig,
                customFields: pack.lotoConfig.customFields.filter(
                  (x) => x.id !== cf.id
                )
              };
              commitStudioPackMutation();
              showToast("CUSTOM FIELD DELETED", "info");
            });
          }
        )
      );
      fieldsList.appendChild(row);
    }
    fieldsSec.appendChild(fieldsList);
  }

  const fieldLabelIn = document.createElement("input");
  fieldLabelIn.type = "text";
  fieldLabelIn.id = "inp-studio-loto-field-label";
  fieldLabelIn.maxLength = 28;
  fieldLabelIn.placeholder = "SEAL OR TAG NUMBER";
  const fieldPhIn = document.createElement("input");
  fieldPhIn.type = "text";
  fieldPhIn.id = "inp-studio-loto-field-ph";
  fieldPhIn.maxLength = 40;
  fieldPhIn.placeholder = "EXPECTED ENTRY FORMAT";

  const addFieldBtn = document.createElement("button");
  addFieldBtn.type = "button";
  addFieldBtn.id = "btn-studio-add-loto-field";
  addFieldBtn.className = "btn-secondary";
  addFieldBtn.textContent = "+ ADD FIELD";
  addFieldBtn.addEventListener("click", () => {
    const clean = sanitizeUpperTitleField(fieldLabelIn.value, 28);
    if (!clean) {
      showToast("ENTER A CUSTOM FIELD LABEL", "error", TOAST_NOTICE_MS);
      return;
    }
    if (pack.lotoConfig.customFields.some((f) => f.label === clean)) {
      showToast("CUSTOM FIELD ALREADY EXISTS", "error", TOAST_NOTICE_MS);
      return;
    }
    const ph = sanitizeUpperTitleField(fieldPhIn.value, 40) || clean;
    pack.lotoConfig = {
      ...pack.lotoConfig,
      customFields: [
        ...pack.lotoConfig.customFields,
        { id: makeId("lfield"), label: clean, placeholder: ph, appliesToTypes: [] }
      ]
    };
    fieldLabelIn.value = "";
    fieldPhIn.value = "";
    commitStudioPackMutation();
    showToast(`ADDED FIELD: ${clean}`, "success");
  });

  const addFieldRow = document.createElement("div");
  addFieldRow.className = "studio-add-inline-grid";
  addFieldRow.append(
    buildStudioLabeledField(
      "FIELD LABEL",
      "inp-studio-loto-field-label",
      fieldLabelIn
    ),
    buildStudioLabeledField(
      "PLACEHOLDER (OPTIONAL)",
      "inp-studio-loto-field-ph",
      fieldPhIn
    ),
    addFieldBtn
  );
  fieldsSec.appendChild(addFieldRow);
  paneHost.appendChild(fieldsSec);

  // 4. DOORS / PANELS
  const doorsSec = document.createElement("section");
  doorsSec.className = "studio-section";
  const doorsHead = document.createElement("h2");
  doorsHead.className = "studio-section-title";
  doorsHead.textContent = "DOORS / PANELS";
  const doorsList = document.createElement("div");
  doorsList.id = "studio-loto-doors-list";
  doorsList.className = "studio-divided-list";

  if (cfg.customDoors.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.textContent = "NO CUSTOM DOORS OR ACCESS PANELS CONFIGURED";
    doorsList.appendChild(empty);
  } else {
    for (const cd of cfg.customDoors) {
      const row = document.createElement("div");
      row.className = "studio-list-row";
      row.dataset.customDoorId = cd.id;
      const left = document.createElement("div");
      left.className = "studio-row-stack";
      const t = document.createElement("span");
      t.className = "studio-row-primary";
      t.textContent = cd.label;
      const m = document.createElement("span");
      m.className = "studio-row-meta";
      m.textContent = cd.allFleets
        ? "ALL FLEETS"
        : sortFleetCodes(cd.fleets).join(" / ");
      left.append(t, m);
      const orphanEl = buildStudioOrphanFleetBadgeEl(
        findOrphanFleetsForPack(pack, cd.allFleets, cd.fleets)
      );
      if (orphanEl) left.appendChild(orphanEl);
      row.append(
        left,
        buildRowActionPair(
          () => openEditLotoDoorModal(pack, cd),
          () => {
            void openConfirmModal({
              title: "DELETE DOOR / PANEL",
              message: `DELETE CUSTOM DOOR / PANEL "${cd.label}"?`,
              cancelLabel: "CANCEL",
              confirmLabel: "DELETE DOOR",
              tone: "danger",
              closeOnBackdrop: false
            }).then((ok) => {
              if (!ok) return;
              pack.lotoConfig = {
                ...pack.lotoConfig,
                customDoors: pack.lotoConfig.customDoors.filter(
                  (x) => x.id !== cd.id
                )
              };
              commitStudioPackMutation();
              showToast("DOOR / PANEL DELETED", "info");
            });
          }
        )
      );
      doorsList.appendChild(row);
    }
  }

  const doorLabelIn = document.createElement("input");
  doorLabelIn.type = "text";
  doorLabelIn.id = "inp-studio-loto-door-label";
  doorLabelIn.maxLength = 36;
  doorLabelIn.placeholder = "APU ACCESS DOOR OR RADOME";

  const doorFleetsHost = document.createElement("div");
  const mountDraftDoorFleets = (): void => {
    renderStudioCanonicalFleetsSelector({
      hostEl: doorFleetsHost,
      idPrefix: "new-door-eff",
      allowGeneralNonFleet: false,
      isGeneralNonFleet: draftDoorAllFleets,
      selectedFleets: draftDoorFleets,
      onChange: (next) => {
        draftDoorAllFleets = next.isGeneralNonFleet;
        draftDoorFleets = sortFleetCodes(next.fleets);
        mountDraftDoorFleets();
      }
    });
  };
  mountDraftDoorFleets();

  const addDoorBtn = document.createElement("button");
  addDoorBtn.type = "button";
  addDoorBtn.id = "btn-studio-add-loto-door";
  addDoorBtn.className = "btn-secondary";
  addDoorBtn.textContent = "+ ADD DOOR / PANEL";
  addDoorBtn.addEventListener("click", () => {
    const clean = sanitizeUpperTitleField(doorLabelIn.value, 36);
    if (!clean) {
      showToast("ENTER A DOOR OR PANEL LABEL", "error", TOAST_NOTICE_MS);
      return;
    }
    if (!draftDoorAllFleets && draftDoorFleets.length === 0) {
      showToast(
        "SELECT ALL FLEETS OR AT LEAST ONE FLEET",
        "error",
        TOAST_NOTICE_MS
      );
      return;
    }
    pack.lotoConfig = {
      ...pack.lotoConfig,
      customDoors: [
        ...pack.lotoConfig.customDoors,
        {
          id: makeId("door"),
          label: clean,
          allFleets: draftDoorAllFleets,
          fleets: draftDoorAllFleets ? [] : sortFleetCodes(draftDoorFleets),
          isBuiltIn: false
        }
      ]
    };
    doorLabelIn.value = "";
    commitStudioPackMutation();
    showToast(`ADDED DOOR: ${clean}`, "success");
  });

  doorsSec.append(
    doorsHead,
    doorsList,
    buildStudioLabeledField(
      "DOOR / PANEL LABEL",
      "inp-studio-loto-door-label",
      doorLabelIn
    ),
    buildStudioLabeledField(
      "FLEET EFFECTIVITY",
      "new-door-eff-group",
      doorFleetsHost
    ),
    addDoorBtn
  );
  paneHost.appendChild(doorsSec);
}
