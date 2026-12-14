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

function lcEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (id) n.id = id;
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function lcBtn(
  className: string,
  label: string,
  onClick?: () => void,
  id?: string
): HTMLButtonElement {
  const b = lcEl("button", className, label || undefined, id);
  b.type = "button";
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

function lcField<T extends HTMLElement>(lblTxt: string, id: string, ctrl: T): HTMLDivElement {
  const grp = lcEl("div", "field-group");
  const lbl = lcEl("label", undefined, lblTxt);
  lbl.htmlFor = id;
  ctrl.id = id;
  grp.append(lbl, ctrl);
  return grp;
}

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
      const topTabs = lcEl("div", "mode-tabs");
      const itemsTabBtn = lcBtn("mode-tab-btn", "LOTO ITEMS", undefined, "tab-loto-cfg-items");
      const doorsTabBtn = lcBtn("mode-tab-btn", "COWLS / DOORS", undefined, "tab-loto-cfg-doors");
      topTabs.append(itemsTabBtn, doorsTabBtn);

      const ioRow = lcEl("div", "lib-io-bar loto-cfg-io-bar");
      ioRow.dataset.singleRow = "true";

      const shareQrBtn = lcBtn("btn-secondary btn-xs btn-with-icon", "", () => {
        void shareLotoConfigViaQrOrFile(getLotoConfig());
      });
      shareQrBtn.setAttribute("aria-label", "SHARE LOTO CONFIG QR");
      shareQrBtn.append(createUiIcon("share"), lcEl("span", undefined, "SHARE QR"));

      const scanQrBtn = lcBtn(
        "btn-secondary btn-xs btn-with-icon",
        "",
        () => {
          openQrScannerModal({
            title: "SCAN LOTO CONFIG QR",
            onDecoded: () => {
              syncActiveTailCustomDoors();
              renderContent();
            }
          });
        },
        "btn-loto-cfg-scan-qr"
      );
      scanQrBtn.setAttribute("aria-label", "SCAN CONFIG QR");
      scanQrBtn.append(createUiIcon("qrFinder"), lcEl("span", undefined, "SCAN QR"));
      ioRow.append(shareQrBtn, scanQrBtn);

      const contentWrap = lcEl("div");
      contentWrap.style.cssText = "display:flex;flex-direction:column;gap:12px";

      const renderItemsTab = (): void => {
        const cfg = getLotoConfig();

        const cbFormatCard = lcEl("div", "loto-cfg-section");
        const cbFormatToggle = lcEl("div", "cc-seg-2");
        cbFormatToggle.dataset.singleRow = "true";

        for (const [fmt, lbl, id] of [
          ["oem", "OEM FORMATS", "btn-cb-fmt-oem"],
          ["generic", "GENERIC FORMAT", "btn-cb-fmt-generic"]
        ] as const) {
          cbFormatToggle.appendChild(
            lcBtn(
              cfg.cbDisplayFormat === fmt ? "step-pill-btn active" : "step-pill-btn",
              lbl,
              () => {
                if (cfg.cbDisplayFormat === fmt) return;
                void setCbDisplayFormat(fmt).then(renderContent);
              },
              id
            )
          );
        }
        cbFormatCard.append(lcEl("h3", undefined, "C/B DISPLAY FORMAT"), cbFormatToggle);

        const typesCard = lcEl("div", "loto-cfg-section");
        typesCard.appendChild(lcEl("h3", undefined, "LOTO ACTION TYPES"));

        const typesList = lcEl("div", "doc-items-stack");
        for (const t of cfg.lotoTypes) {
          const row = lcEl("div", "doc-item-row");
          const left = lcEl("div");
          left.append(
            lcEl("div", "doc-item-title", t.label),
            lcEl("div", "doc-item-meta", t.category === "cb" ? "LISTS UNDER: C/B" : "LISTS UNDER: LOTO")
          );
          row.append(
            left,
            !t.isBuiltIn
              ? lcBtn("btn-secondary btn-xs", "DELETE", () => {
                  void removeLotoType(t.id).then(renderContent);
                })
              : lcEl("span", "toolbox-placement-tag", "DEFAULT")
          );
          typesList.appendChild(row);
        }
        typesCard.appendChild(typesList);

        const addTypeGrid = lcEl("div", "loto-form-grid loto-cfg-add-type-grid");
        const typeInput = lcEl("input");
        typeInput.type = "text";
        typeInput.placeholder = "E.G., HYD LOCK, COLLAR";
        typeInput.maxLength = 36;

        const catSelect = lcEl("select");
        for (const [v, t] of [
          ["device", "LOTO"],
          ["cb", "C/B"]
        ] as const) {
          const o = lcEl("option", undefined, t);
          o.value = v;
          catSelect.appendChild(o);
        }

        const addTypeBtn = lcBtn("btn-secondary", "+ ADD TYPE", () => {
          const val = typeInput.value.trim();
          if (!val) return;
          void addCustomLotoType(val, catSelect.value as LotoCategory).then(() => {
            typeInput.value = "";
            renderContent();
          });
        });
        addTypeGrid.append(
          lcField("TYPE LABEL", "inp-loto-cfg-new-type", typeInput),
          lcField("LISTS UNDER", "sel-loto-cfg-type-cat", catSelect),
          addTypeBtn
        );
        typesCard.appendChild(addTypeGrid);

        const fieldsCard = lcEl("div", "loto-cfg-section");
        fieldsCard.appendChild(lcEl("h3", undefined, "OPTIONAL CUSTOM LOTO FIELDS"));

        if (cfg.customFields.length > 0) {
          const fStack = lcEl("div", "doc-items-stack");
          for (const f of cfg.customFields) {
            const row = lcEl("div", "doc-item-row");
            row.append(
              lcEl("div", "doc-item-title", f.label),
              lcBtn("btn-secondary btn-xs", "DELETE", () => {
                void removeLotoCustomField(f.id).then(renderContent);
              })
            );
            fStack.appendChild(row);
          }
          fieldsCard.appendChild(fStack);
        }

        const addFieldRow = lcEl("div", "notepad-input-row loto-field-add-row");
        const fieldInput = lcEl("input");
        fieldInput.type = "text";
        fieldInput.placeholder = "FIELD NAME";
        fieldInput.maxLength = 28;
        const fieldGroup = lcField("CUSTOM FIELD LABEL", "inp-loto-custom-field", fieldInput);
        fieldGroup.style.flex = "1";
        const addFieldBtn = lcBtn("btn-secondary", "+ ADD FIELD", () => {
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
        const listCard = lcEl("div", "loto-cfg-section");
        listCard.appendChild(lcEl("h3", undefined, "ACTIVE DOOR / PANEL CARDS"));
        const doorStack = lcEl("div", "doc-items-stack");

        if (cfg.doorDefinitions.length === 0) {
          doorStack.appendChild(lcEl("div", "empty-note", "NO DOOR / ACCESS PANEL CARDS CONFIGURED"));
        } else {
          for (const d of cfg.doorDefinitions) {
            const row = lcEl("div", "doc-item-row");
            const info = lcEl("div");
            info.append(
              lcEl("div", "doc-item-title", d.label),
              lcEl("div", "doc-item-meta", d.allFleets ? "ALL FLEETS" : sortFleetCodes(d.fleets).join(" / "))
            );
            row.append(
              info,
              lcBtn("btn-secondary btn-xs", "DELETE", () => {
                void removeDoorDefinition(d.id).then(() => {
                  syncActiveTailCustomDoors();
                  renderContent();
                });
              })
            );
            doorStack.appendChild(row);
          }
        }
        listCard.appendChild(doorStack);

        const addDoorCard = lcEl("div", "loto-cfg-section");
        const labelInput = lcEl("input");
        labelInput.type = "text";
        labelInput.placeholder = "E.G., APU COWL DOOR, RADOME";
        labelInput.maxLength = 36;
        const doorLabelGroup = lcField("DOOR / PANEL LABEL", "inp-loto-door-label", labelInput);
        const fleetSelectorHost = lcEl("div", "loto-cfg-fleet-host");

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

        const addDoorBtn = lcBtn("btn-secondary", "", () => {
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
        setNonDanglingText(addDoorBtn, "+ ADD DOOR / PANEL");

        addDoorCard.append(
          lcEl("h3", undefined, "ADD DOOR / PANEL CARD"),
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
