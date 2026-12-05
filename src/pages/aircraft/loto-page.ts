import {
  computeAircraftSafetyCounts,
  type AircraftLotoItem
} from "@entities/aircraft/model";
import {
  addAircraftLotoItem,
  deleteAircraftLotoItem,
  getActiveAircraft,
  toggleAircraftLotoItem,
  verifyAllAircraftLoto
} from "@entities/aircraft/store";
import {
  getCustomFieldsForLotoType,
  getLotoConfig,
  getLotoTypeById
} from "@entities/loto-config/store";
import { getHomeStation3 } from "@entities/profile/store";
import { extractSmartLotoFromSpeech } from "@features/voice-dictation/dictionary";
import { bindHoldToDictate } from "@features/voice-dictation/hold-to-dictate";
import { renderTaskCardCbSection } from "@pages/aircraft/loto-cb-table";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { formatTime24, getStationTimezone } from "@shared/lib/format";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

function buildLotoRowElement(
  aircraftId: string,
  item: AircraftLotoItem,
  tz?: string
): HTMLElement {
  const rowWrap = document.createElement("div");
  rowWrap.className = "loto-row-wrap";

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "loto-del-x";
  delBtn.title = "DELETE MISTAKEN LOTO ITEM";
  delBtn.setAttribute("aria-label", `DELETE ${item.location} ${item.description}`);
  delBtn.textContent = "✕";
  delBtn.addEventListener("click", (ev: MouseEvent) => {
    ev.stopPropagation();
    void deleteAircraftLotoItem(aircraftId, item.id);
  });

  const cardBtn = document.createElement("button");
  cardBtn.type = "button";
  cardBtn.className = item.done ? "loto-card done" : "loto-card";

  const topLine = document.createElement("div");
  topLine.className = "loto-card-top";

  const titleSpan = document.createElement("span");
  titleSpan.className = "loto-card-title";
  const typeDef = getLotoTypeById(item.type);
  titleSpan.textContent = `${item.location} — ${item.description}`;

  const stateBadge = document.createElement("span");
  stateBadge.className = item.done
    ? "loto-state-badge verified"
    : "loto-state-badge open";
  stateBadge.textContent = item.done ? "VERIFIED" : "OPEN";

  topLine.append(titleSpan, stateBadge);
  cardBtn.appendChild(topLine);

  const showCompId = getLotoConfig().displayComponentId && Boolean(item.componentId);
  const customEntries = Object.entries(item.custom).filter(([, val]) => Boolean(val));
  if (showCompId || customEntries.length > 0) {
    const tagsRow = document.createElement("div");
    tagsRow.className = "loto-custom-tags";
    if (showCompId && item.componentId) {
      const compTag = document.createElement("span");
      compTag.className = "pill pill-amber";
      compTag.textContent = item.componentId;
      tagsRow.appendChild(compTag);
    }
    for (const [label, val] of customEntries) {
      const tag = document.createElement("span");
      tag.className = "loto-custom-tag";
      tag.textContent = `${label}: ${val}`;
      tagsRow.appendChild(tag);
    }
    cardBtn.appendChild(tagsRow);
  }

  const metaLine = document.createElement("div");
  metaLine.className = "note-meta";
  const timeStamp = formatTime24(item.updatedAt || item.createdAt, tz);
  if (item.done) {
    metaLine.textContent = `${typeDef.label} • VERIFIED BY ${item.verifiedBy || item.pulledBy} • ${timeStamp}`;
  } else {
    metaLine.textContent = `${typeDef.label} • PULLED BY ${item.pulledBy} • ${timeStamp}`;
  }
  cardBtn.appendChild(metaLine);

  cardBtn.addEventListener("click", () => {
    void toggleAircraftLotoItem(aircraftId, item.id);
  });

  rowWrap.append(delBtn, cardBtn);
  return rowWrap;
}

export function mountLotoPage(container: HTMLElement): void {
  container.innerHTML = "";

  const header = document.createElement("div");
  header.className = "page-header";

  const titleEl = document.createElement("h1");
  titleEl.textContent = "LOTO STATUS";

  const headerActions = document.createElement("div");
  headerActions.className = "page-header-actions";

  const pasteBtn = document.createElement("button");
  pasteBtn.type = "button";
  pasteBtn.className = "btn-primary";
  pasteBtn.id = "btn-loto-paste";
  pasteBtn.textContent = "PASTE LOTO";
  pasteBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    void import("@features/loto-paste/paste-loto-modal").then(({ openPasteLotoModal }) => {
      openPasteLotoModal({
        mode: "loto_status",
        fleet: ac.fleet,
        existingLoto: ac.loto,
        onOpenFormatsConfig: () => {
          void import("@pages/aircraft/loto-config-modal").then(
            ({ openLotoConfigModal }) => openLotoConfigModal("formats")
          );
        },
        onConfirm: async ({ lotoItems }) => {
          let added = 0;
          for (const item of lotoItems) {
            const res = await addAircraftLotoItem(ac.id, {
              type: item.type,
              location: item.location,
              description: item.description,
              componentId: item.componentId,
              panel: item.panel,
              gridRow: item.gridRow,
              gridCol: item.gridCol,
              gridLoc: item.gridLoc
            });
            if (res) added += 1;
          }
          if (added > 0) {
            showToast(`PASTED ${added} LOTO ITEM(S)`, "success");
          }
        }
      });
    });
  });

  const cfgBtn = document.createElement("button");
  cfgBtn.type = "button";
  cfgBtn.className = "btn-secondary";
  cfgBtn.textContent = "⚙ CONFIG";
  cfgBtn.addEventListener("click", () => {
    void import("@pages/aircraft/loto-config-modal").then(({ openLotoConfigModal }) =>
      openLotoConfigModal("items")
    );
  });

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-secondary";
  backBtn.textContent = "← AIRCRAFT";
  backBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "overview" })
  );

  headerActions.append(pasteBtn, cfgBtn, backBtn);
  header.append(titleEl, headerActions);

  // Entry Form Card
  const formCard = document.createElement("div");
  formCard.className = "card";

  const voiceBtn = document.createElement("button");
  voiceBtn.type = "button";
  voiceBtn.className = "voice-hold-btn";
  voiceBtn.textContent = "HOLD: VOICE → LOTO";

  const formGrid = document.createElement("div");
  formGrid.className = "loto-form-grid";

  const typeGroup = document.createElement("div");
  typeGroup.className = "field-group";
  const typeLabel = document.createElement("label");
  typeLabel.textContent = "LOTO TYPE";
  const typeSelect = document.createElement("select");
  typeGroup.append(typeLabel, typeSelect);

  const locGroup = document.createElement("div");
  locGroup.className = "field-group";
  const locLabel = document.createElement("label");
  locLabel.textContent = "PANEL / LOCATION";
  const locInput = document.createElement("input");
  locInput.type = "text";
  locInput.placeholder = "E.G., P6-2, FLT DECK, LH ENG...";
  locInput.maxLength = 32;
  locGroup.append(locLabel, locInput);

  const descGroup = document.createElement("div");
  descGroup.className = "field-group";
  const descLabel = document.createElement("label");
  descLabel.textContent = "DESCRIPTION";
  const descInput = document.createElement("input");
  descInput.type = "text";
  descInput.placeholder = "BREAKER / VALVE / LOCKOUT ITEM...";
  descInput.maxLength = 80;
  descGroup.append(descLabel, descInput);

  const compIdGroup = document.createElement("div");
  compIdGroup.className = "field-group hidden";
  const compIdLabel = document.createElement("label");
  compIdLabel.textContent = "COMPONENT ID";
  const compIdInput = document.createElement("input");
  compIdInput.type = "text";
  compIdInput.id = "loto-comp-id-input";
  compIdInput.placeholder = "OPTIONAL (E.G., C00276)...";
  compIdInput.maxLength = 24;
  compIdGroup.append(compIdLabel, compIdInput);

  formGrid.append(typeGroup, locGroup, descGroup, compIdGroup);

  const customFieldsWrap = document.createElement("div");
  customFieldsWrap.className = "loto-custom-fields-wrap hidden";

  const addLotoBtn = document.createElement("button");
  addLotoBtn.type = "button";
  addLotoBtn.className = "btn-primary btn-full";
  addLotoBtn.textContent = "ADD TO LOTO";

  formCard.append(voiceBtn, formGrid, customFieldsWrap, addLotoBtn);

  // Grouped LOTO Lists Host
  const listsHost = document.createElement("div");
  listsHost.style.display = "flex";
  listsHost.style.flexDirection = "column";
  listsHost.style.gap = "10px";

  const verifyAllBtn = document.createElement("button");
  verifyAllBtn.type = "button";
  verifyAllBtn.className = "btn-success btn-full";
  verifyAllBtn.textContent = "VERIFY ALL LOTO RESTORED";

  container.append(header, formCard, listsHost, verifyAllBtn);

  let customInputsMap = new Map<string, HTMLInputElement>();

  const renderCustomFieldInputs = (): void => {
    const selectedType = typeSelect.value || "cb";
    const fields = getCustomFieldsForLotoType(selectedType);
    customFieldsWrap.innerHTML = "";
    customInputsMap = new Map();

    if (fields.length === 0) {
      customFieldsWrap.classList.add("hidden");
      return;
    }

    customFieldsWrap.classList.remove("hidden");
    for (const f of fields) {
      const grp = document.createElement("div");
      grp.className = "field-group";
      const lbl = document.createElement("label");
      lbl.textContent = f.label;
      const inp = document.createElement("input");
      inp.type = "text";
      inp.placeholder = f.placeholder || f.label;
      inp.maxLength = 48;
      grp.append(lbl, inp);
      customFieldsWrap.appendChild(grp);
      customInputsMap.set(f.label, inp);
    }
  };

  const syncTypeOptions = (): void => {
    const cfg = getLotoConfig();
    const prev = typeSelect.value;
    typeSelect.innerHTML = "";
    for (const t of cfg.lotoTypes) {
      const opt = document.createElement("option");
      opt.value = t.id;
      opt.textContent = t.label;
      typeSelect.appendChild(opt);
    }
    if (prev && cfg.lotoTypes.some((t) => t.id === prev)) {
      typeSelect.value = prev;
    }
    compIdGroup.classList.toggle("hidden", !cfg.displayComponentId);
    renderCustomFieldInputs();
  };

  typeSelect.addEventListener("change", renderCustomFieldInputs);

  const handleAddLoto = async (): Promise<void> => {
    const ac = getActiveAircraft();
    if (!ac) return;
    if (!locInput.value.trim() && !descInput.value.trim()) {
      showToast("ENTER A PANEL / LOCATION OR DESCRIPTION", "error");
      return;
    }

    const customVals: Record<string, string> = {};
    for (const [lbl, inp] of customInputsMap.entries()) {
      const val = inp.value.trim();
      if (val) customVals[lbl] = val;
    }

    const created = await addAircraftLotoItem(ac.id, {
      type: typeSelect.value || "cb",
      location: locInput.value,
      description: descInput.value,
      componentId: getLotoConfig().displayComponentId ? compIdInput.value : undefined,
      custom: customVals
    });

    if (created) {
      locInput.value = "";
      descInput.value = "";
      compIdInput.value = "";
      for (const inp of customInputsMap.values()) inp.value = "";
      showToast("ADDED TO LOTO", "success");
    }
  };

  addLotoBtn.addEventListener("click", () => {
    void handleAddLoto();
  });

  descInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      void handleAddLoto();
    }
  });

  bindHoldToDictate({
    button: voiceBtn,
    idleLabel: "HOLD: VOICE → LOTO",
    context: "loto",
    onPartialTranscript: (partial) => {
      descInput.value = partial;
    },
    onFinalTranscript: (finalText) => {
      const ac = getActiveAircraft();
      if (!ac) return;
      const smart = extractSmartLotoFromSpeech(finalText);
      if (!smart.location && !smart.description) return;
      descInput.value = "";
      void addAircraftLotoItem(ac.id, {
        type: smart.type,
        location: smart.location,
        description: smart.description
      }).then((added) => {
        if (added) {
          showToast(`VOICE LOTO ADDED: ${added.location}`, "success");
        }
      });
    }
  });

  verifyAllBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    void (async () => {
      const ok = await openConfirmModal({
        message: "MARK ALL OPEN LOTO ITEMS RESTORED AND VERIFIED?",
        confirmLabel: "VERIFY ALL",
        cancelLabel: "CANCEL",
        tone: "success"
      });
      if (!ok) return;
      await verifyAllAircraftLoto(ac.id);
      showToast("ALL LOTO ITEMS VERIFIED ✓", "success");
      emitAppEvent("navigate", { page: "overview" });
    })();
  });

  const renderLotoLists = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    titleEl.textContent = `LOTO STATUS — ${ac.tail}`;
    const tz = getStationTimezone(ac.arrivalStation || getHomeStation3());

    const sorted = [...ac.loto].sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      return a.createdAt - b.createdAt;
    });

    const cbItems = sorted.filter(
      (item) => getLotoTypeById(item.type).category === "cb"
    );
    const devItems = sorted.filter(
      (item) => getLotoTypeById(item.type).category !== "cb"
    );

    listsHost.innerHTML = "";

    if (sorted.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "NO LOTO ITEMS LOGGED FOR THIS AIRCRAFT";
      listsHost.appendChild(empty);
    } else {
      if (cbItems.length > 0) {
        listsHost.appendChild(renderTaskCardCbSection(ac, cbItems, tz));
      }
      if (devItems.length > 0) {
        const devHead = document.createElement("div");
        devHead.className = "loto-group-title loto-group-title-lg";
        devHead.textContent = `LOTO (${devItems.length})`;
        listsHost.appendChild(devHead);
        for (const item of devItems) {
          listsHost.appendChild(buildLotoRowElement(ac.id, item, tz));
        }
      }
    }

    const { openLotoCount } = computeAircraftSafetyCounts(ac);
    verifyAllBtn.disabled = openLotoCount === 0;
  };

  onAppEvent("aircraft_changed", renderLotoLists);
  onAppEvent("library_changed", () => {
    syncTypeOptions();
    renderLotoLists();
  });

  syncTypeOptions();
  renderLotoLists();
}
