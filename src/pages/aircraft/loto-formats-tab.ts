import {
  addAircraftLotoItem,
  getActiveAircraft
} from "@entities/aircraft/store";
import {
  deleteCustomLotoFormat,
  getActiveFormatForManufacturer,
  getAllLotoFormats,
  getFormatsForManufacturer,
  getLotoConfig,
  resetLotoFormatsToDefault,
  setActiveFormatForManufacturer
} from "@entities/loto-config/store";
import { getProfile } from "@entities/profile/store";
import { shareLotoFormatViaQrOrFile } from "@features/qr-sync/qr-modals";
import { createOcrPrecacheWidget } from "@features/smart-ocr/ocr-cache";
import { buildHomeFormatsSectionCard } from "@pages/aircraft/home-formats-section";
import {
  formatColumnsSummary,
  openFormatEditorModal,
  openFormatPreviewModal,
  openRenameFormatModal,
  resolveDefaultMfrIds
} from "@pages/aircraft/loto-format-editor-modal";
import {
  ALL_OEM_GROUPS,
  getFleetManufacturerId,
  getManufacturerLabel
} from "@shared/config/fleets";
import { makeId } from "@shared/lib/format";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

export function renderLotoFormatsTab(
  container: HTMLElement,
  state: { showAllManufacturers: boolean },
  onRerender: () => void
): void {
  const smartOcrCard = document.createElement("div");
  smartOcrCard.className = "card";

  const smartHeadRow = document.createElement("div");
  smartHeadRow.className = "card-head-row";
  const smartHead = document.createElement("h3");
  smartHead.textContent = "SMART CAMERA OCR & FORMAT LEARNER";

  const smartBtnPair = document.createElement("div");
  smartBtnPair.className = "loto-smart-btn-pair";

  const scanLotoBtn = document.createElement("button");
  scanLotoBtn.type = "button";
  scanLotoBtn.className = "btn-primary btn-xs";
  scanLotoBtn.id = "btn-loto-cfg-scan-loto";
  scanLotoBtn.textContent = "SCAN LOTO";
  scanLotoBtn.addEventListener("click", () => {
    const activeAc = getActiveAircraft();
    void import("@pages/shared/loto-smart-scan").then(
      ({ openLotoSmartScanner }) => {
        if (activeAc) {
          openLotoSmartScanner({
            mode: "loto_status",
            fleet: activeAc.fleet,
            existingLoto: activeAc.loto,
            onConfirm: async ({ lotoItems }) => {
              let added = 0;
              for (const item of lotoItems) {
                const created = await addAircraftLotoItem(activeAc.id, {
                  type: item.type,
                  location: item.location,
                  description: item.description,
                  componentId: item.componentId,
                  panel: item.panel,
                  gridRow: item.gridRow,
                  gridCol: item.gridCol,
                  gridLoc: item.gridLoc
                });
                if (created) added += 1;
              }
              if (added > 0) {
                showToast(`SCANNED ${added} LOTO ITEM(S) TO ${activeAc.tail}`, "success");
              }
            }
          });
          return;
        }

        const myFleets = getProfile().myFleets.fleets;
        openLotoSmartScanner({
          mode: "task_builder",
          fleets: myFleets,
          fleet: myFleets[0],
          onConfirm: ({ lotoItems, cowlItems, noteItems }) => {
            void import("@pages/library/doc-task-modals").then(
              ({ openTaskTemplateEditorModal }) => {
                openTaskTemplateEditorModal(undefined, {
                  lotoSteps: lotoItems.map((item) => ({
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
                  })),
                  cowlSteps: cowlItems.map((c) => ({
                    id: makeId("tcowl"),
                    cardId: c.cardId,
                    label: c.label
                  })),
                  noteSteps: noteItems.map((text) => ({
                    id: makeId("tnote"),
                    text
                  }))
                });
              }
            );
          }
        });
      }
    );
  });

  const learnLotoBtn = document.createElement("button");
  learnLotoBtn.type = "button";
  learnLotoBtn.className = "btn-secondary btn-xs";
  learnLotoBtn.id = "btn-loto-cfg-learn-format";
  learnLotoBtn.textContent = "+ LEARN NEW FORMAT";
  learnLotoBtn.addEventListener("click", () => {
    const activeAc = getActiveAircraft();
    const activeMfr = activeAc?.fleet ? getFleetManufacturerId(activeAc.fleet) : "";
    const defaultMfrs = activeMfr ? [activeMfr] : resolveDefaultMfrIds().slice(0, 1);
    void import("@features/smart-ocr/learn-format-modal").then(
      ({ openLearnFormatModal }) => {
        openLearnFormatModal({
          scope: "loto",
          defaultMfrIds: defaultMfrs,
          onSaved: () => onRerender()
        });
      }
    );
  });

  smartBtnPair.append(scanLotoBtn, learnLotoBtn);
  smartHeadRow.append(smartHead, smartBtnPair);

  const ocrPrecacheWidget = createOcrPrecacheWidget({
    buttonId: "btn-loto-cfg-download-ocr"
  });
  smartOcrCard.append(smartHeadRow, ocrPrecacheWidget.element);

  const activeMfrCard = document.createElement("div");
  activeMfrCard.className = "card";

  const activeHeadRow = document.createElement("div");
  activeHeadRow.className = "card-head-row";
  const activeHead = document.createElement("h3");
  activeHead.textContent = "ACTIVE DISPLAY FORMAT BY MANUFACTURER";

  const showAllBtn = document.createElement("button");
  showAllBtn.type = "button";
  showAllBtn.className = "btn-secondary btn-xs";
  showAllBtn.id = "btn-toggle-all-mfr-formats";
  showAllBtn.textContent = state.showAllManufacturers
    ? "SHOW MY FLEETS"
    : "SHOW ALL MANUFACTURERS";
  showAllBtn.addEventListener("click", () => {
    state.showAllManufacturers = !state.showAllManufacturers;
    onRerender();
  });

  activeHeadRow.append(activeHead, showAllBtn);
  activeMfrCard.appendChild(activeHeadRow);

  const visibleMfrIds = state.showAllManufacturers
    ? ALL_OEM_GROUPS.map((g) => g.id)
    : resolveDefaultMfrIds();

  const mfrStack = document.createElement("div");
  mfrStack.className = "doc-items-stack";

  for (const mfrId of visibleMfrIds) {
    const row = document.createElement("div");
    row.className = "fmt-mfr-select-row";

    const lbl = document.createElement("div");
    lbl.className = "fmt-mfr-select-label";
    lbl.textContent = getManufacturerLabel(mfrId);

    const sel = document.createElement("select");
    sel.dataset.mfrFormatSelect = mfrId;
    sel.setAttribute("aria-label", `ACTIVE FORMAT FOR ${getManufacturerLabel(mfrId)}`);

    const options = getFormatsForManufacturer(mfrId);
    const activeFmt = getActiveFormatForManufacturer(mfrId);

    for (const optFmt of options) {
      const opt = document.createElement("option");
      opt.value = optFmt.id;
      opt.textContent = optFmt.name;
      sel.appendChild(opt);
    }
    sel.value = activeFmt.id;

    sel.addEventListener("change", () => {
      void setActiveFormatForManufacturer(mfrId, sel.value).then(() => {
        showToast(
          `${getManufacturerLabel(mfrId)} → ${sel.selectedOptions[0]?.textContent ?? ""}`,
          "info"
        );
        onRerender();
      });
    });

    row.append(lbl, sel);
    mfrStack.appendChild(row);
  }
  activeMfrCard.appendChild(mfrStack);

  const savedCard = document.createElement("div");
  savedCard.className = "card";

  const savedHeadRow = document.createElement("div");
  savedHeadRow.className = "card-head-row";
  const savedHead = document.createElement("h3");
  savedHead.textContent = "SAVED FORMATS";

  const newFmtBtn = document.createElement("button");
  newFmtBtn.type = "button";
  newFmtBtn.className = "btn-primary btn-xs";
  newFmtBtn.id = "btn-new-loto-format";
  newFmtBtn.textContent = "+ NEW FORMAT";
  newFmtBtn.addEventListener("click", () => {
    openFormatEditorModal({ mode: "create", onSaved: onRerender });
  });

  savedHeadRow.append(savedHead, newFmtBtn);
  savedCard.appendChild(savedHeadRow);

  const formatsStack = document.createElement("div");
  formatsStack.className = "doc-items-stack";

  const cfg = getLotoConfig();
  const activeIdsSet = new Set(Object.values(cfg.activeFormatsByMfr));

  for (const fmt of getAllLotoFormats()) {
    const row = document.createElement("div");
    row.className = "doc-item-row";

    const info = document.createElement("div");
    info.style.flex = "1 1 200px";
    info.style.minWidth = "0";

    const titleLine = document.createElement("div");
    titleLine.className = "doc-item-title-line";

    const title = document.createElement("span");
    title.className = "doc-item-title";
    title.textContent = fmt.name;

    const kindBadge = document.createElement("span");
    kindBadge.className = fmt.builtIn ? "pill" : "pill pill-amber";
    kindBadge.textContent = fmt.builtIn ? "OEM DEFAULT" : "CUSTOM";

    titleLine.append(title, kindBadge);

    if (!fmt.builtIn && activeIdsSet.has(fmt.id)) {
      const actPill = document.createElement("span");
      actPill.className = "pill pill-green";
      actPill.textContent = "ACTIVE";
      titleLine.appendChild(actPill);
    }

    const meta = document.createElement("div");
    meta.className = "doc-item-meta";
    const mfrSummary =
      fmt.manufacturers.length === 0
        ? "ALL MANUFACTURERS"
        : fmt.manufacturers.length > 3
          ? `${fmt.manufacturers.length} MANUFACTURERS`
          : fmt.manufacturers.map((m) => getManufacturerLabel(m)).join(" • ");
    meta.textContent = `${formatColumnsSummary(fmt)} — ${mfrSummary}`;

    info.append(titleLine, meta);

    const actions = document.createElement("div");
    actions.className = "doc-item-actions";

    if (fmt.builtIn) {
      const previewBtn = document.createElement("button");
      previewBtn.type = "button";
      previewBtn.className = "btn-secondary btn-xs";
      previewBtn.textContent = "PREVIEW";
      previewBtn.addEventListener("click", () => openFormatPreviewModal(fmt));

      const dupBtn = document.createElement("button");
      dupBtn.type = "button";
      dupBtn.className = "btn-secondary btn-xs";
      dupBtn.textContent = "DUPLICATE";
      dupBtn.addEventListener("click", () => {
        openFormatEditorModal({
          mode: "duplicate",
          source: fmt,
          onSaved: onRerender
        });
      });

      actions.append(previewBtn, dupBtn);
    } else {
      const renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "btn-secondary btn-xs";
      renameBtn.textContent = "RENAME";
      renameBtn.addEventListener("click", () => {
        openRenameFormatModal(fmt, onRerender);
      });

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "btn-secondary btn-xs";
      editBtn.textContent = "EDIT";
      editBtn.addEventListener("click", () => {
        openFormatEditorModal({
          mode: "edit",
          source: fmt,
          onSaved: onRerender
        });
      });

      const qrBtn = document.createElement("button");
      qrBtn.type = "button";
      qrBtn.className = "btn-secondary btn-xs";
      qrBtn.textContent = "QR SHARE";
      qrBtn.addEventListener("click", () => {
        void shareLotoFormatViaQrOrFile(fmt);
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-danger-sm";
      delBtn.textContent = "DELETE";
      delBtn.addEventListener("click", () => {
        void (async () => {
          const ok = await openConfirmModal({
            message: `DELETE CUSTOM FORMAT "${fmt.name}"?`,
            confirmLabel: "DELETE",
            cancelLabel: "CANCEL",
            tone: "danger"
          });
          if (!ok) return;
          await deleteCustomLotoFormat(fmt.id);
          showToast(`DELETED ${fmt.name}`, "info");
          onRerender();
        })();
      });

      actions.append(renameBtn, editBtn, qrBtn, delBtn);
    }

    row.append(info, actions);
    formatsStack.appendChild(row);
  }

  savedCard.appendChild(formatsStack);

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "btn-danger";
  resetBtn.textContent = "RESET FORMATS TO OEM DEFAULTS";
  resetBtn.addEventListener("click", () => {
    void (async () => {
      const ok = await openConfirmModal({
        message: "REMOVE ALL CUSTOM C/B FORMATS AND RESTORE BUILT-IN OEM DEFAULTS?",
        confirmLabel: "RESET",
        cancelLabel: "CANCEL",
        tone: "danger"
      });
      if (!ok) return;
      await resetLotoFormatsToDefault();
      showToast("C/B FORMATS RESET TO OEM DEFAULTS", "info");
      onRerender();
    })();
  });

  const homeFormatsCard = buildHomeFormatsSectionCard(onRerender);

  container.append(
    smartOcrCard,
    activeMfrCard,
    savedCard,
    homeFormatsCard,
    resetBtn
  );
}
