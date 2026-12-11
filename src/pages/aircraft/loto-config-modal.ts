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
  setCbDisplayFormat,
  type LotoCategory
} from "@entities/loto-config/store";
import { getProfile } from "@entities/profile/store";
import {
  openQrScannerModal,
  shareLotoConfigViaQrOrFile
} from "@features/qr-sync/qr-modals";
import {
  groupActiveFleetsByManufacturer,
  renderMultiFleetManufacturerSelector
} from "@pages/shared/fleet-manufacturer-tabs";
import {
  getFleetManufacturerId,
  normalizeFleetCode,
  sortFleetCodes
} from "@shared/config/fleets";
import { createUiIcon } from "@shared/ui/icons";
import {
  openConfirmModal,
  openCustomModal,
  showToast
} from "@shared/ui/toast-modal";
import {
  appendAtomicCommaList,
  appendNonDanglingText,
  setNonDanglingText
} from "@shared/ui/two-display-text";

export type LotoConfigTab = "items" | "doors";

function syncActiveTailCustomDoors(): void {
  const ac = getActiveAircraft();
  if (ac && ac.fleet) {
    void setAircraftFleet(ac.id, ac.fleet);
  }
}

export function openLotoConfigModal(initialTab: LotoConfigTab = "items"): void {
  let activeTab: LotoConfigTab = initialTab;
  let doorAllFleets = false;
  const selectedDoorFleets = new Set<string>();
  const expandedDoorOems = new Set<string>();

  const myFleetsNorm = getProfile()
    .myFleets.fleets.map(normalizeFleetCode)
    .filter(Boolean);
  const myFleetSet = new Set<string>(myFleetsNorm);

  const activeAc = getActiveAircraft();
  const activeFleetNorm = activeAc?.fleet ? normalizeFleetCode(activeAc.fleet) : "";
  if (activeFleetNorm && myFleetSet.has(activeFleetNorm)) {
    selectedDoorFleets.add(activeFleetNorm);
    const mfr = getFleetManufacturerId(activeFleetNorm);
    if (mfr) expandedDoorOems.add(mfr);
  } else {
    const initialGroups = groupActiveFleetsByManufacturer(myFleetsNorm);
    if (initialGroups.length === 1 && initialGroups[0]) {
      expandedDoorOems.add(initialGroups[0].id);
    }
  }

  openCustomModal({
    title: "LOTO & COWLS CONFIG",
    size: "lg",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const topTabs = document.createElement("div");
      topTabs.className = "mode-tabs";

      const itemsTabBtn = document.createElement("button");
      itemsTabBtn.type = "button";
      itemsTabBtn.className = "mode-tab-btn";
      itemsTabBtn.id = "tab-loto-cfg-items";
      itemsTabBtn.textContent = "LOTO ITEMS";

      const doorsTabBtn = document.createElement("button");
      doorsTabBtn.type = "button";
      doorsTabBtn.className = "mode-tab-btn";
      doorsTabBtn.id = "tab-loto-cfg-doors";
      doorsTabBtn.textContent = "COWLS / DOORS";

      topTabs.append(itemsTabBtn, doorsTabBtn);

      const ioRow = document.createElement("div");
      ioRow.className = "lib-io-bar loto-cfg-io-bar";
      ioRow.dataset.singleRow = "true";

      const shareQrBtn = document.createElement("button");
      shareQrBtn.type = "button";
      shareQrBtn.className = "btn-secondary btn-xs btn-with-icon";
      shareQrBtn.setAttribute("aria-label", "SHARE LOTO CONFIG QR");
      const shareQrLbl = document.createElement("span");
      shareQrLbl.textContent = "SHARE QR";
      shareQrBtn.append(createUiIcon("share"), shareQrLbl);
      shareQrBtn.addEventListener("click", () => {
        void shareLotoConfigViaQrOrFile(getLotoConfig());
      });

      const scanQrBtn = document.createElement("button");
      scanQrBtn.type = "button";
      scanQrBtn.className = "btn-secondary btn-xs btn-with-icon";
      scanQrBtn.id = "btn-loto-cfg-scan-qr";
      scanQrBtn.setAttribute("aria-label", "SCAN CONFIG QR");
      const scanQrLbl = document.createElement("span");
      scanQrLbl.textContent = "SCAN QR";
      scanQrBtn.append(createUiIcon("qrFinder"), scanQrLbl);
      scanQrBtn.addEventListener("click", () => {
        openQrScannerModal({
          title: "SCAN LOTO CONFIG QR",
          onDecoded: () => {
            syncActiveTailCustomDoors();
            renderContent();
          }
        });
      });

      ioRow.append(shareQrBtn, scanQrBtn);

      const contentWrap = document.createElement("div");
      contentWrap.style.display = "flex";
      contentWrap.style.flexDirection = "column";
      contentWrap.style.gap = "12px";

      const renderItemsTab = (): void => {
        const cfg = getLotoConfig();

        const cbFormatCard = document.createElement("div");
        cbFormatCard.className = "loto-cfg-section";
        const cbFormatHead = document.createElement("h3");
        cbFormatHead.textContent = "C/B DISPLAY FORMAT";

        const cbFormatToggle = document.createElement("div");
        cbFormatToggle.className = "cc-seg-2";
        cbFormatToggle.dataset.singleRow = "true";

        const oemFmtBtn = document.createElement("button");
        oemFmtBtn.type = "button";
        oemFmtBtn.id = "btn-cb-fmt-oem";
        oemFmtBtn.className =
          cfg.cbDisplayFormat === "oem" ? "step-pill-btn active" : "step-pill-btn";
        oemFmtBtn.textContent = "OEM FORMATS";
        oemFmtBtn.addEventListener("click", () => {
          if (cfg.cbDisplayFormat === "oem") return;
          void setCbDisplayFormat("oem").then(renderContent);
        });

        const genFmtBtn = document.createElement("button");
        genFmtBtn.type = "button";
        genFmtBtn.id = "btn-cb-fmt-generic";
        genFmtBtn.className =
          cfg.cbDisplayFormat === "generic" ? "step-pill-btn active" : "step-pill-btn";
        genFmtBtn.textContent = "GENERIC FORMAT";
        genFmtBtn.addEventListener("click", () => {
          if (cfg.cbDisplayFormat === "generic") return;
          void setCbDisplayFormat("generic").then(renderContent);
        });

        cbFormatToggle.append(oemFmtBtn, genFmtBtn);
        cbFormatCard.append(cbFormatHead, cbFormatToggle);

        const typesCard = document.createElement("div");
        typesCard.className = "loto-cfg-section";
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
            delBtn.className = "btn-secondary btn-xs";
            delBtn.textContent = "DELETE";
            delBtn.addEventListener("click", () => {
              void removeLotoType(t.id).then(renderContent);
            });
            row.appendChild(delBtn);
          } else {
            const badge = document.createElement("span");
            badge.className = "toolbox-placement-tag";
            badge.textContent = "DEFAULT";
            row.appendChild(badge);
          }
          typesList.appendChild(row);
        }
        typesCard.appendChild(typesList);

        const addTypeGrid = document.createElement("div");
        addTypeGrid.className = "loto-form-grid loto-cfg-add-type-grid";

        const typeGroup = document.createElement("div");
        typeGroup.className = "field-group";
        const typeLbl = document.createElement("label");
        typeLbl.htmlFor = "inp-loto-cfg-new-type";
        typeLbl.textContent = "TYPE LABEL";
        const typeInput = document.createElement("input");
        typeInput.type = "text";
        typeInput.id = "inp-loto-cfg-new-type";
        typeInput.placeholder = "E.G., HYD LOCK, COLLAR";
        typeInput.maxLength = 36;
        typeGroup.append(typeLbl, typeInput);

        const catGroup = document.createElement("div");
        catGroup.className = "field-group";
        const catLbl = document.createElement("label");
        catLbl.htmlFor = "sel-loto-cfg-type-cat";
        catLbl.textContent = "LISTS UNDER";
        const catSelect = document.createElement("select");
        catSelect.id = "sel-loto-cfg-type-cat";
        const optDev = document.createElement("option");
        optDev.value = "device";
        optDev.textContent = "LOTO";
        const optCb = document.createElement("option");
        optCb.value = "cb";
        optCb.textContent = "C/B";
        catSelect.append(optDev, optCb);
        catGroup.append(catLbl, catSelect);

        const addTypeBtn = document.createElement("button");
        addTypeBtn.type = "button";
        addTypeBtn.className = "btn-secondary";
        addTypeBtn.textContent = "+ ADD TYPE";
        addTypeBtn.addEventListener("click", () => {
          const val = typeInput.value.trim();
          if (!val) return;
          void addCustomLotoType(val, catSelect.value as LotoCategory).then(() => {
            typeInput.value = "";
            renderContent();
          });
        });
        addTypeGrid.append(typeGroup, catGroup, addTypeBtn);
        typesCard.appendChild(addTypeGrid);

        const fieldsCard = document.createElement("div");
        fieldsCard.className = "loto-cfg-section";
        const fieldsHead = document.createElement("h3");
        fieldsHead.textContent = "OPTIONAL CUSTOM LOTO FIELDS";
        fieldsCard.appendChild(fieldsHead);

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
            delBtn.className = "btn-secondary btn-xs";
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
        const fieldGroup = document.createElement("div");
        fieldGroup.className = "field-group";
        fieldGroup.style.flex = "1";
        const fieldLbl = document.createElement("label");
        fieldLbl.htmlFor = "inp-loto-custom-field";
        fieldLbl.textContent = "CUSTOM FIELD LABEL";
        const fieldInput = document.createElement("input");
        fieldInput.type = "text";
        fieldInput.id = "inp-loto-custom-field";
        fieldInput.placeholder = "FIELD NAME";
        fieldInput.maxLength = 28;
        fieldGroup.append(fieldLbl, fieldInput);
        const addFieldBtn = document.createElement("button");
        addFieldBtn.type = "button";
        addFieldBtn.className = "btn-secondary";
        addFieldBtn.textContent = "+ ADD FIELD";
        addFieldBtn.addEventListener("click", () => {
          if (!fieldInput.value.trim()) return;
          void addLotoCustomField({ label: fieldInput.value }).then(() => {
            fieldInput.value = "";
            renderContent();
          });
        });
        addFieldRow.append(fieldGroup, addFieldBtn);
        fieldsCard.appendChild(addFieldRow);

        contentWrap.append(cbFormatCard, typesCard, fieldsCard);
      };

      const renderDoorsTab = (): void => {
        const cfg = getLotoConfig();

        const listCard = document.createElement("div");
        listCard.className = "loto-cfg-section";
        const listHead = document.createElement("h3");
        listHead.textContent = "ACTIVE DOOR / PANEL CARDS";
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
            delBtn.className = "btn-secondary btn-xs";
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
        addDoorCard.className = "loto-cfg-section";
        const addHead = document.createElement("h3");
        addHead.textContent = "ADD DOOR / PANEL CARD";

        const doorLabelGroup = document.createElement("div");
        doorLabelGroup.className = "field-group";
        const doorLabelLbl = document.createElement("label");
        doorLabelLbl.htmlFor = "inp-loto-door-label";
        doorLabelLbl.textContent = "DOOR / PANEL LABEL";
        const labelInput = document.createElement("input");
        labelInput.type = "text";
        labelInput.id = "inp-loto-door-label";
        labelInput.placeholder = "E.G., APU COWL DOOR, RADOME";
        labelInput.maxLength = 36;
        doorLabelGroup.append(doorLabelLbl, labelInput);

        const fleetSelectorHost = document.createElement("div");
        fleetSelectorHost.className = "loto-cfg-fleet-host";

        const renderDoorFleetsUi = (): void => {
          renderMultiFleetManufacturerSelector({
            container: fleetSelectorHost,
            allLabel: "ALL FLEETS",
            isAllSelected: doorAllFleets,
            selectedFleets: selectedDoorFleets,
            expandedOems: expandedDoorOems,
            onSetAllSelected: (nextAll) => {
              doorAllFleets = nextAll;
              renderDoorFleetsUi();
            },
            onRefresh: renderDoorFleetsUi
          });
        };
        renderDoorFleetsUi();

        const addDoorBtn = document.createElement("button");
        addDoorBtn.type = "button";
        addDoorBtn.className = "btn-secondary";
        setNonDanglingText(addDoorBtn, "+ ADD DOOR / PANEL");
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
          doorLabelGroup,
          fleetSelectorHost,
          addDoorBtn
        );

        contentWrap.append(listCard, addDoorCard);
      };

      const renderContent = (): void => {
        itemsTabBtn.classList.toggle("active", activeTab === "items");
        doorsTabBtn.classList.toggle("active", activeTab === "doors");
        contentWrap.innerHTML = "";
        if (activeTab === "items") renderItemsTab();
        else renderDoorsTab();
      };

      itemsTabBtn.addEventListener("click", () => {
        activeTab = "items";
        renderContent();
      });
      doorsTabBtn.addEventListener("click", () => {
        activeTab = "doors";
        renderContent();
      });

      const utilZone = document.createElement("div");
      utilZone.className = "loto-cfg-bottom-util";

      const resetAllBtn = document.createElement("button");
      resetAllBtn.type = "button";
      resetAllBtn.className = "btn-danger btn-full";
      resetAllBtn.id = "btn-loto-cfg-reset-all";
      resetAllBtn.textContent = "RESET TO DEFAULTS";
      resetAllBtn.addEventListener("click", () => {
        void (async () => {
          const ok = await openConfirmModal({
            message:
              "RESET ALL LOTO ITEMS, DISPLAY FORMAT, AND CUSTOM DOORS TO DEFAULTS?",
            renderMessage: (msgEl) => {
              msgEl.appendChild(document.createTextNode("RESET "));
              appendAtomicCommaList(msgEl, [
                "ALL LOTO ITEMS",
                "DISPLAY FORMAT",
                "AND CUSTOM DOORS"
              ]);
              appendNonDanglingText(msgEl, " TO DEFAULTS?");
            },
            confirmLabel: "RESET ALL",
            cancelLabel: "CANCEL",
            tone: "danger"
          });
          if (!ok) return;
          await resetAllLotoConfigToDefault();
          syncActiveTailCustomDoors();
          showToast("ALL LOTO & DOOR SETTINGS RESET TO DEFAULTS", "info");
          renderContent();
        })();
      });

      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-secondary btn-full";
      doneBtn.textContent = "DONE";
      doneBtn.addEventListener("click", handle.close);

      utilZone.append(resetAllBtn, doneBtn);
      bodyEl.append(topTabs, ioRow, contentWrap, utilZone);
      renderContent();
    }
  });
}
