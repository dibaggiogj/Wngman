import { getActiveAircraft, setAircraftFleet } from "@entities/aircraft/store";
import {
  addCustomDoorDefinition,
  addCustomLotoType,
  addLotoCustomField,
  getLotoConfig,
  removeDoorDefinition,
  removeLotoCustomField,
  removeLotoType,
  resetAllLotoConfigToDefault,
  resetDoorDefinitionsToDefault,
  resetLotoItemsConfigToDefault,
  setDisplayComponentId,
  type LotoCategory
} from "@entities/loto-config/store";
import { getProfile } from "@entities/profile/store";
import {
  openQrScannerModal,
  shareLotoConfigViaQrOrFile
} from "@features/qr-sync/qr-modals";
import { renderLotoFormatsTab } from "@pages/aircraft/loto-formats-tab";
import { ALL_KNOWN_FLEETS, sortFleetCodes } from "@shared/config/fleets";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";

export type LotoConfigTab = "items" | "doors" | "formats";

function syncActiveTailCustomDoors(): void {
  const ac = getActiveAircraft();
  if (ac && ac.fleet) {
    void setAircraftFleet(ac.id, ac.fleet);
  }
}

export function openLotoConfigModal(initialTab: LotoConfigTab = "items"): void {
  let activeTab: LotoConfigTab = initialTab;
  let doorAllFleets = false;
  const formatsTabState = { showAllManufacturers: false };
  const selectedDoorFleets = new Set<string>();

  const activeAc = getActiveAircraft();
  if (activeAc?.fleet) {
    selectedDoorFleets.add(activeAc.fleet);
  }

  openCustomModal({
    title: "LOTO & COWLS / DOORS CONFIG",
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const topTabs = document.createElement("div");
      topTabs.className = "step-pill-3";

      const itemsTabBtn = document.createElement("button");
      itemsTabBtn.type = "button";
      itemsTabBtn.className = "step-pill-btn";
      itemsTabBtn.id = "tab-loto-cfg-items";
      itemsTabBtn.textContent = "LOTO ITEMS";

      const doorsTabBtn = document.createElement("button");
      doorsTabBtn.type = "button";
      doorsTabBtn.className = "step-pill-btn";
      doorsTabBtn.id = "tab-loto-cfg-doors";
      doorsTabBtn.textContent = "COWLS / DOORS";

      const formatsTabBtn = document.createElement("button");
      formatsTabBtn.type = "button";
      formatsTabBtn.className = "step-pill-btn";
      formatsTabBtn.id = "tab-loto-cfg-formats";
      formatsTabBtn.textContent = "LOTO FORMATS";

      topTabs.append(itemsTabBtn, doorsTabBtn, formatsTabBtn);

      const ioRow = document.createElement("div");
      ioRow.className = "lib-io-bar";

      const shareQrBtn = document.createElement("button");
      shareQrBtn.type = "button";
      shareQrBtn.className = "btn-secondary btn-xs";
      shareQrBtn.textContent = "QR / SHARE CONFIG";
      shareQrBtn.addEventListener("click", () => {
        void shareLotoConfigViaQrOrFile(getLotoConfig());
      });

      const scanQrBtn = document.createElement("button");
      scanQrBtn.type = "button";
      scanQrBtn.className = "btn-secondary btn-xs";
      scanQrBtn.id = "btn-loto-cfg-scan-qr";
      scanQrBtn.textContent = "SCAN CONFIG / FORMAT QR";
      scanQrBtn.addEventListener("click", () => {
        openQrScannerModal({
          title: "SCAN LOTO CONFIG OR FORMAT QR",
          onDecoded: (decoded) => {
            syncActiveTailCustomDoors();
            if (decoded.kind === "loto_format" || decoded.kind === "home_format") {
              activeTab = "formats";
            }
            renderContent();
          }
        });
      });

      const resetAllBtn = document.createElement("button");
      resetAllBtn.type = "button";
      resetAllBtn.className = "btn-danger-sm";
      resetAllBtn.id = "btn-loto-cfg-reset-all";
      resetAllBtn.textContent = "RESET ALL";
      resetAllBtn.addEventListener("click", () => {
        void (async () => {
          const ok = await openConfirmModal({
            message:
              "RESET ALL LOTO ITEMS, CUSTOM DOORS, AND C/B FORMATS TO OEM DEFAULTS?",
            confirmLabel: "RESET ALL",
            cancelLabel: "CANCEL",
            tone: "danger"
          });
          if (!ok) return;
          await resetAllLotoConfigToDefault();
          syncActiveTailCustomDoors();
          showToast("ALL LOTO & FORMAT SETTINGS RESET TO DEFAULTS", "info");
          renderContent();
        })();
      });

      ioRow.append(shareQrBtn, scanQrBtn, resetAllBtn);

      const contentWrap = document.createElement("div");
      contentWrap.style.display = "flex";
      contentWrap.style.flexDirection = "column";
      contentWrap.style.gap = "12px";

      const renderItemsTab = (): void => {
        const cfg = getLotoConfig();

        const compToggleRow = document.createElement("label");
        compToggleRow.className = "loto-toggle-check-row";
        const compCheck = document.createElement("input");
        compCheck.type = "checkbox";
        compCheck.id = "chk-loto-display-comp-id";
        compCheck.checked = cfg.displayComponentId;
        compCheck.addEventListener("change", () => {
          void setDisplayComponentId(compCheck.checked).then(renderContent);
        });
        const compCopy = document.createElement("span");
        compCopy.textContent = "DISPLAY COMPONENT ID (E.G., C00276)";
        compToggleRow.append(compCheck, compCopy);

        const typesCard = document.createElement("div");
        typesCard.className = "card";
        const typesHead = document.createElement("h3");
        typesHead.textContent = "LOTO ACTION TYPES";
        typesCard.appendChild(typesHead);

        const typesList = document.createElement("div");
        typesList.className = "doc-items-stack";
        for (const t of cfg.lotoTypes) {
          const row = document.createElement("div");
          row.className = "doc-item-row";

          const left = document.createElement("div");
          const lbl = document.createElement("div");
          lbl.className = "doc-item-title";
          lbl.textContent = t.label;
          const cat = document.createElement("div");
          cat.className = "doc-item-meta";
          cat.textContent =
            t.category === "cb"
              ? "LISTS UNDER: C/B"
              : "LISTS UNDER: LOTO";
          left.append(lbl, cat);
          row.appendChild(left);

          if (!t.isBuiltIn) {
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btn-danger-sm";
            delBtn.textContent = "DELETE";
            delBtn.addEventListener("click", () => {
              void removeLotoType(t.id).then(renderContent);
            });
            row.appendChild(delBtn);
          } else {
            const badge = document.createElement("span");
            badge.className = "pill";
            badge.textContent = "DEFAULT";
            row.appendChild(badge);
          }
          typesList.appendChild(row);
        }
        typesCard.appendChild(typesList);

        const addTypeGrid = document.createElement("div");
        addTypeGrid.className = "loto-form-grid";
        const typeInput = document.createElement("input");
        typeInput.type = "text";
        typeInput.placeholder = "NEW LOTO TYPE LABEL...";
        typeInput.maxLength = 36;

        const catSelect = document.createElement("select");
        const optDev = document.createElement("option");
        optDev.value = "device";
        optDev.textContent = "LOTO";
        const optCb = document.createElement("option");
        optCb.value = "cb";
        optCb.textContent = "C/B";
        catSelect.append(optDev, optCb);

        const addTypeBtn = document.createElement("button");
        addTypeBtn.type = "button";
        addTypeBtn.className = "btn-primary";
        addTypeBtn.textContent = "+ ADD TYPE";
        addTypeBtn.addEventListener("click", () => {
          const val = typeInput.value.trim();
          if (!val) return;
          void addCustomLotoType(val, catSelect.value as LotoCategory).then(() => {
            typeInput.value = "";
            renderContent();
          });
        });
        addTypeGrid.append(typeInput, catSelect, addTypeBtn);
        typesCard.appendChild(addTypeGrid);

        // Optional Custom Fields (e.g., GRID / ROW-COL, TAG / LOCK # — zero AMM fields)
        const fieldsCard = document.createElement("div");
        fieldsCard.className = "card";
        const fieldsHead = document.createElement("h3");
        fieldsHead.textContent = "OPTIONAL CUSTOM LOTO FIELDS";
        fieldsCard.appendChild(fieldsHead);

        const presetRow = document.createElement("div");
        presetRow.className = "fleet-pill-row";
        for (const preset of ["GRID / ROW-COL", "TAG / LOCK #"]) {
          if (cfg.customFields.some((f) => f.label === preset)) continue;
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "btn-secondary btn-xs";
          chip.textContent = `+ ${preset}`;
          chip.addEventListener("click", () => {
            void addLotoCustomField({ label: preset }).then(renderContent);
          });
          presetRow.appendChild(chip);
        }
        if (presetRow.childElementCount > 0) {
          fieldsCard.appendChild(presetRow);
        }

        if (cfg.customFields.length > 0) {
          const fStack = document.createElement("div");
          fStack.className = "doc-items-stack";
          for (const f of cfg.customFields) {
            const row = document.createElement("div");
            row.className = "doc-item-row";
            const nameEl = document.createElement("div");
            nameEl.className = "doc-item-title";
            nameEl.textContent = f.label;
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btn-danger-sm";
            delBtn.textContent = "DELETE";
            delBtn.addEventListener("click", () => {
              void removeLotoCustomField(f.id).then(renderContent);
            });
            row.append(nameEl, delBtn);
            fStack.appendChild(row);
          }
          fieldsCard.appendChild(fStack);
        }

        const addFieldRow = document.createElement("div");
        addFieldRow.className = "notepad-input-row loto-field-add-row";
        const fieldInput = document.createElement("input");
        fieldInput.type = "text";
        fieldInput.placeholder = "CUSTOM FIELD NAME (E.G., COLLAR #)...";
        fieldInput.maxLength = 28;
        const addFieldBtn = document.createElement("button");
        addFieldBtn.type = "button";
        addFieldBtn.className = "btn-primary";
        addFieldBtn.textContent = "+ ADD FIELD";
        addFieldBtn.addEventListener("click", () => {
          if (!fieldInput.value.trim()) return;
          void addLotoCustomField({ label: fieldInput.value }).then(() => {
            fieldInput.value = "";
            renderContent();
          });
        });
        addFieldRow.append(fieldInput, addFieldBtn);
        fieldsCard.appendChild(addFieldRow);

        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "btn-danger";
        resetBtn.textContent = "RESET LOTO ITEMS TO DEFAULTS";
        resetBtn.addEventListener("click", () => {
          void (async () => {
            const ok = await openConfirmModal({
              message: "RESTORE DEFAULT LOTO TYPES AND CLEAR CUSTOM FIELDS?",
              confirmLabel: "RESET",
              cancelLabel: "CANCEL",
              tone: "danger"
            });
            if (!ok) return;
            await resetLotoItemsConfigToDefault();
            showToast("LOTO ITEMS RESET TO DEFAULTS", "info");
            renderContent();
          })();
        });

        contentWrap.append(compToggleRow, typesCard, fieldsCard, resetBtn);
      };

      const renderDoorsTab = (): void => {
        const cfg = getLotoConfig();
        const prof = getProfile();

        const listCard = document.createElement("div");
        listCard.className = "card";
        const listHead = document.createElement("h3");
        listHead.textContent = "ACTIVE FLEET DOOR & ACCESS PANEL CARDS";
        listCard.appendChild(listHead);

        const doorStack = document.createElement("div");
        doorStack.className = "doc-items-stack";

        if (cfg.doorDefinitions.length === 0) {
          const empty = document.createElement("div");
          empty.className = "empty-note";
          empty.textContent = "NO DOOR / ACCESS PANEL CARDS CONFIGURED";
          doorStack.appendChild(empty);
        } else {
          for (const d of cfg.doorDefinitions) {
            const row = document.createElement("div");
            row.className = "doc-item-row";
            const info = document.createElement("div");
            const title = document.createElement("div");
            title.className = "doc-item-title";
            title.textContent = d.label;
            const meta = document.createElement("div");
            meta.className = "doc-item-meta";
            meta.textContent = d.allFleets
              ? "ALL FLEETS"
              : sortFleetCodes(d.fleets).join(" / ");
            info.append(title, meta);

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btn-danger-sm";
            delBtn.textContent = "DELETE";
            delBtn.addEventListener("click", () => {
              void removeDoorDefinition(d.id).then(() => {
                syncActiveTailCustomDoors();
                renderContent();
              });
            });
            row.append(info, delBtn);
            doorStack.appendChild(row);
          }
        }
        listCard.appendChild(doorStack);

        const addDoorCard = document.createElement("div");
        addDoorCard.className = "card";
        const addHead = document.createElement("h3");
        addHead.textContent = "ADD FLEET-SCOPED DOOR / PANEL CARD";

        const labelInput = document.createElement("input");
        labelInput.type = "text";
        labelInput.placeholder = "DOOR / PANEL NAME (E.G., APU COWL DOOR, RADOME)...";
        labelInput.maxLength = 36;

        const fleetChipsRow = document.createElement("div");
        fleetChipsRow.className = "fleet-pill-row";

        const allChip = document.createElement("button");
        allChip.type = "button";
        allChip.className = doorAllFleets
          ? "fleet-toggle-chip active"
          : "fleet-toggle-chip";
        allChip.textContent = "ALL FLEETS";
        allChip.addEventListener("click", () => {
          doorAllFleets = !doorAllFleets;
          renderContent();
        });
        fleetChipsRow.appendChild(allChip);

        const candidateFleets = sortFleetCodes([
          ...prof.myFleets.fleets,
          ...(activeAc?.fleet ? [activeAc.fleet] : []),
          ...selectedDoorFleets
        ]);

        for (const fl of candidateFleets) {
          const chip = document.createElement("button");
          chip.type = "button";
          const isLit = !doorAllFleets && selectedDoorFleets.has(fl);
          chip.className = isLit
            ? "fleet-toggle-chip active"
            : "fleet-toggle-chip";
          chip.textContent = fl;
          chip.disabled = doorAllFleets;
          chip.addEventListener("click", () => {
            if (selectedDoorFleets.has(fl)) selectedDoorFleets.delete(fl);
            else selectedDoorFleets.add(fl);
            renderContent();
          });
          fleetChipsRow.appendChild(chip);
        }

        const otherSelect = document.createElement("select");
        otherSelect.disabled = doorAllFleets;
        const placeholderOpt = document.createElement("option");
        placeholderOpt.value = "";
        placeholderOpt.textContent = "+ ADD ANOTHER FLEET TO CARD...";
        otherSelect.appendChild(placeholderOpt);
        for (const fl of ALL_KNOWN_FLEETS) {
          if (candidateFleets.includes(fl)) continue;
          const opt = document.createElement("option");
          opt.value = fl;
          opt.textContent = fl;
          otherSelect.appendChild(opt);
        }
        otherSelect.addEventListener("change", () => {
          if (otherSelect.value) {
            selectedDoorFleets.add(otherSelect.value);
            renderContent();
          }
        });

        const addDoorBtn = document.createElement("button");
        addDoorBtn.type = "button";
        addDoorBtn.className = "btn-primary";
        addDoorBtn.textContent = "+ ADD COWL / DOOR CARD";
        addDoorBtn.addEventListener("click", () => {
          const lbl = labelInput.value.trim();
          if (!lbl) {
            showToast("ENTER A DOOR OR PANEL LABEL", "error");
            return;
          }
          if (!doorAllFleets && selectedDoorFleets.size === 0) {
            showToast("SELECT ALL FLEETS OR AT LEAST ONE FLEET", "error");
            return;
          }
          void addCustomDoorDefinition({
            label: lbl,
            allFleets: doorAllFleets,
            fleets: Array.from(selectedDoorFleets)
          }).then((created) => {
            if (created) {
              labelInput.value = "";
              syncActiveTailCustomDoors();
              showToast(`ADDED ${created.label}`, "success");
              renderContent();
            }
          });
        });

        addDoorCard.append(
          addHead,
          labelInput,
          fleetChipsRow,
          otherSelect,
          addDoorBtn
        );

        const resetDoorsBtn = document.createElement("button");
        resetDoorsBtn.type = "button";
        resetDoorsBtn.className = "btn-danger";
        resetDoorsBtn.textContent = "RESET DOORS TO 737 E/E DEFAULTS";
        resetDoorsBtn.addEventListener("click", () => {
          void (async () => {
            const ok = await openConfirmModal({
              message: "RESTORE DEFAULT 737 FWD & MAIN E/E DOORS AND REMOVE CUSTOM CARDS?",
              confirmLabel: "RESET",
              cancelLabel: "CANCEL",
              tone: "danger"
            });
            if (!ok) return;
            await resetDoorDefinitionsToDefault();
            syncActiveTailCustomDoors();
            showToast("DOOR CARDS RESET TO DEFAULTS", "info");
            renderContent();
          })();
        });

        contentWrap.append(listCard, addDoorCard, resetDoorsBtn);
      };

      const renderContent = (): void => {
        itemsTabBtn.classList.toggle("active", activeTab === "items");
        doorsTabBtn.classList.toggle("active", activeTab === "doors");
        formatsTabBtn.classList.toggle("active", activeTab === "formats");
        contentWrap.innerHTML = "";
        if (activeTab === "items") renderItemsTab();
        else if (activeTab === "doors") renderDoorsTab();
        else renderLotoFormatsTab(contentWrap, formatsTabState, renderContent);
      };

      itemsTabBtn.addEventListener("click", () => {
        activeTab = "items";
        renderContent();
      });
      doorsTabBtn.addEventListener("click", () => {
        activeTab = "doors";
        renderContent();
      });
      formatsTabBtn.addEventListener("click", () => {
        activeTab = "formats";
        renderContent();
      });

      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-secondary btn-full";
      doneBtn.textContent = "DONE";
      doneBtn.addEventListener("click", handle.close);

      bodyEl.append(topTabs, ioRow, contentWrap, doneBtn);
      renderContent();
    }
  });
}
