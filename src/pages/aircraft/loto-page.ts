import {
  createEtopsSignificantBannerEl,
  createEtopsSignificantTagEl,
  isLotoItemEtopsSignificant,
  stripInternalLotoCustomEntries,
  syncEtopsSignificantBannerEl
} from "@entities/aircraft/etops-significant";
import {
  computeAircraftSafetyCounts,
  formatPassiveAttribution,
  summarizeOpenPeerAttribution,
  type AircraftLotoItem
} from "@entities/aircraft/model";
import {
  addAircraftLotoItem,
  getActiveAircraft,
  stageAircraftLotoDeleteWithUndo,
  toggleAircraftLotoItem,
  verifyAllAircraftLoto
} from "@entities/aircraft/store";
import {
  getCustomFieldsForLotoType,
  getLotoConfig,
  getLotoTypeById
} from "@entities/loto-config/store";
import {
  getActorStamp,
  getHomeStation3,
  isCrewUnlocked
} from "@entities/profile/store";
import { bindHoldToDictate } from "@features/voice-dictation/hold-to-dictate";
import type { renderTaskCardCbSection } from "@pages/aircraft/loto-cb-table";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createUiIcon, setDisclosureChevron } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

function buildLotoRowElement(
  aircraftId: string,
  item: AircraftLotoItem,
  crewUnlocked: boolean,
  aircraftIsEtops: boolean,
  stationRaw: string
): HTMLElement {
  const rowWrap = document.createElement("div");
  rowWrap.className = "loto-row-wrap";

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "loto-del-x";
  delBtn.title = "DELETE MISTAKEN LOTO ITEM";
  delBtn.setAttribute(
    "aria-label",
    item.location
      ? `DELETE ${item.location} ${item.description}`
      : `DELETE ${item.description}`
  );
  delBtn.textContent = "✕";
  delBtn.addEventListener("click", (ev: MouseEvent) => {
    ev.stopPropagation();
    void stageAircraftLotoDeleteWithUndo(aircraftId, item.id);
  });

  const cardBtn = document.createElement("button");
  cardBtn.type = "button";
  cardBtn.className = item.done ? "loto-card done" : "loto-card";

  const topLine = document.createElement("div");
  topLine.className = "loto-card-top";

  const locSpan = document.createElement("span");
  locSpan.className = "loto-card-loc slashed-nums";
  if (item.location) {
    setNonDanglingText(locSpan, item.location);
  }

  const typeDef = getLotoTypeById(item.type);
  const typePill = document.createElement("span");
  typePill.className = "pill loto-type-pill";
  typePill.textContent = typeDef.label;

  topLine.append(locSpan, typePill);

  const titleSpan = document.createElement("div");
  titleSpan.className = "loto-card-title";
  setNonDanglingText(titleSpan, item.description);
  cardBtn.append(topLine, titleSpan);

  const customEntries = stripInternalLotoCustomEntries(item.custom);
  const showItemEtopsSig =
    !item.done && aircraftIsEtops && isLotoItemEtopsSignificant(item);
  if (customEntries.length > 0 || showItemEtopsSig) {
    const tagsRow = document.createElement("div");
    tagsRow.className = "loto-custom-tags";
    if (showItemEtopsSig) {
      tagsRow.appendChild(createEtopsSignificantTagEl());
    }
    for (const [label, val] of customEntries) {
      const tag = document.createElement("span");
      tag.className = "loto-custom-tag";
      tag.textContent = `${label}: ${val}`;
      tagsRow.appendChild(tag);
    }
    cardBtn.appendChild(tagsRow);
  }

  const stamp = formatPassiveAttribution(item, {
    allowCrewName: crewUnlocked,
    stationRaw
  });
  const footerRow = document.createElement("div");
  footerRow.className = "loto-card-footer";

  const metaLine = document.createElement("span");
  metaLine.className = "item-passive-stamp loto-card-meta slashed-nums";
  metaLine.textContent = stamp;
  if (stamp) {
    metaLine.title = stamp;
  }

  const stateBadge = document.createElement("span");
  stateBadge.className = item.done
    ? "loto-state-badge verified"
    : "loto-state-badge open";
  stateBadge.textContent = item.done ? "VERIFIED" : "OPEN";

  footerRow.append(metaLine, stateBadge);
  cardBtn.appendChild(footerRow);

  cardBtn.addEventListener("click", () => {
    void toggleAircraftLotoItem(aircraftId, item.id);
  });

  rowWrap.append(delBtn, cardBtn);
  return rowWrap;
}

export function mountLotoPage(container: HTMLElement): void {
  container.innerHTML = "";

  const topBar = document.createElement("div");
  topBar.className = "subpage-top-bar";
  topBar.dataset.singleRow = "true";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-back-ov";
  const backArrow = document.createElement("span");
  backArrow.className = "btn-back-arrow";
  backArrow.setAttribute("aria-hidden", "true");
  backArrow.appendChild(createUiIcon("arrowLeft", { className: "back-arrow-svg" }));
  const backTail = document.createElement("span");
  backTail.className = "btn-back-tail";
  backTail.textContent = "AIRCRAFT";
  backBtn.append(backArrow, backTail);
  backBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "overview" })
  );

  const pageTitle = document.createElement("span");
  pageTitle.className = "subpage-quiet-title";
  pageTitle.textContent = "LOTO STATUS";

  const cfgBtn = document.createElement("button");
  cfgBtn.type = "button";
  cfgBtn.className = "btn-secondary btn-with-icon subpage-cfg-btn";
  cfgBtn.setAttribute("aria-label", "LOTO & COWLS CONFIG");
  cfgBtn.title = "LOTO & COWLS CONFIG";
  const cfgLabel = document.createElement("span");
  cfgLabel.className = "subpage-cfg-label";
  cfgLabel.textContent = "CONFIG";
  cfgBtn.append(createUiIcon("gear"), cfgLabel);
  cfgBtn.addEventListener("click", () => {
    void loadLazyChunk("LOTO_CONFIG_MODAL", () =>
      import("@pages/aircraft/loto-config-modal")
    )
      .then(({ openLotoConfigModal }) => openLotoConfigModal("items"))
      .catch(() => showToast("CONFIG MODULE UNAVAILABLE", "error"));
  });

  topBar.append(backBtn, pageTitle, cfgBtn);

  // Borderless Collapsible Single-Row [ ADD TO LOTO ] + Right-Aligned [ MIC ] (G-5)
  const formCard = document.createElement("div");
  formCard.className = "loto-entry-card is-collapsed";

  const entryTopBar = document.createElement("div");
  entryTopBar.className = "loto-entry-topbar";
  entryTopBar.dataset.singleRow = "true";

  const toggleFormBtn = document.createElement("button");
  toggleFormBtn.type = "button";
  toggleFormBtn.id = "btn-loto-form-toggle";
  toggleFormBtn.className = "btn-loto-form-toggle";
  toggleFormBtn.setAttribute("aria-expanded", "false");
  toggleFormBtn.setAttribute("aria-controls", "loto-entry-drawer");
  const toggleFormLabel = document.createElement("span");
  toggleFormLabel.textContent = "ADD TO LOTO";
  const toggleFormChevron = document.createElement("span");
  setDisclosureChevron(toggleFormChevron, false);
  toggleFormBtn.append(toggleFormLabel, toggleFormChevron);

  const voiceBtn = document.createElement("button");
  voiceBtn.type = "button";
  voiceBtn.id = "btn-loto-voice";
  voiceBtn.className = "btn-loto-mic";
  voiceBtn.title = "HOLD: VOICE TO LOTO";
  voiceBtn.setAttribute("aria-label", "HOLD: VOICE TO LOTO");
  voiceBtn.appendChild(createUiIcon("mic"));

  entryTopBar.append(toggleFormBtn, voiceBtn);

  const entryDrawer = document.createElement("div");
  entryDrawer.id = "loto-entry-drawer";
  entryDrawer.className = "loto-entry-drawer hidden";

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
  setNonDanglingText(locLabel, "PANEL / LOCATION");
  const locInput = document.createElement("input");
  locInput.type = "text";
  locInput.id = "loto-location-input";
  locInput.placeholder = "E.G., P18-2 B5 OR 49VU A03";
  locInput.maxLength = 32;
  locInput.autocomplete = "off";
  locInput.setAttribute("autocorrect", "off");
  locInput.setAttribute("autocapitalize", "characters");
  locInput.setAttribute("enterkeyhint", "done");
  locGroup.append(locLabel, locInput);

  const descGroup = document.createElement("div");
  descGroup.className = "field-group";
  const descLabel = document.createElement("label");
  descLabel.textContent = "DESCRIPTION";
  const descInput = document.createElement("input");
  descInput.type = "text";
  descInput.id = "loto-desc-input";
  descInput.placeholder = "E.G., WEATHER RADAR, FUEL VALVE";
  descInput.maxLength = 80;
  descInput.autocomplete = "off";
  descInput.setAttribute("autocapitalize", "characters");
  descInput.setAttribute("enterkeyhint", "done");
  descGroup.append(descLabel, descInput);

  formGrid.append(typeGroup, locGroup, descGroup);

  const customFieldsWrap = document.createElement("div");
  customFieldsWrap.className = "loto-custom-fields-wrap hidden";

  const addLotoBtn = document.createElement("button");
  addLotoBtn.type = "button";
  addLotoBtn.id = "btn-loto-save";
  addLotoBtn.className = "btn-primary btn-full";
  addLotoBtn.textContent = "SAVE TO LOTO";

  entryDrawer.append(formGrid, customFieldsWrap, addLotoBtn);
  formCard.append(entryTopBar, entryDrawer);

  let isFormExpanded = false;
  let lastRenderedAcId = "";
  const setFormExpanded = (expanded: boolean): void => {
    isFormExpanded = expanded;
    formCard.classList.toggle("is-collapsed", !expanded);
    entryDrawer.classList.toggle("hidden", !expanded);
    toggleFormBtn.setAttribute("aria-expanded", String(expanded));
    setDisclosureChevron(toggleFormChevron, expanded);
  };

  // Zero auto-focus on expand so touch soft keyboard never pops over LOTO TYPE
  toggleFormBtn.addEventListener("click", () => {
    setFormExpanded(!isFormExpanded);
  });

  const etopsSigBannerEl = createEtopsSignificantBannerEl(
    "loto-etops-significant"
  );

  // Grouped LOTO Lists Host
  const listsHost = document.createElement("div");
  listsHost.style.display = "flex";
  listsHost.style.flexDirection = "column";
  listsHost.style.gap = "10px";

  const verifyAllBtn = document.createElement("button");
  verifyAllBtn.type = "button";
  verifyAllBtn.className = "btn-success btn-full";
  verifyAllBtn.textContent = "VERIFY ALL LOTO RESTORED";

  container.append(topBar, etopsSigBannerEl, formCard, listsHost, verifyAllBtn);

  let customInputsMap = new Map<string, HTMLInputElement>();

  const renderCustomFieldInputs = (): void => {
    const selectedType = typeSelect.value || "cb";
    const isCb = getLotoTypeById(selectedType).category === "cb";
    locInput.placeholder = isCb
      ? "E.G., P18-2 B5 OR 49VU A03"
      : "E.G., FLT DECK, LH ENG";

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
    renderCustomFieldInputs();
  };

  typeSelect.addEventListener("change", renderCustomFieldInputs);

  let isSubmittingLoto = false;
  const handleAddLoto = async (): Promise<void> => {
    if (isSubmittingLoto) return;
    const ac = getActiveAircraft();
    if (!ac) return;
    if (!locInput.value.trim() && !descInput.value.trim()) {
      showToast("ENTER A PANEL / LOCATION OR DESCRIPTION", "error");
      return;
    }

    isSubmittingLoto = true;
    try {
      const customVals: Record<string, string> = {};
      for (const [lbl, inp] of customInputsMap.entries()) {
        const val = inp.value.trim();
        if (val) customVals[lbl] = val;
      }

      const created = await addAircraftLotoItem(ac.id, {
        type: typeSelect.value || "cb",
        location: locInput.value,
        description: descInput.value,
        custom: customVals
      });

      if (created) {
        locInput.value = "";
        descInput.value = "";
        for (const inp of customInputsMap.values()) inp.value = "";
        setFormExpanded(false);
        showToast("ADDED TO LOTO", "success");
      }
    } finally {
      isSubmittingLoto = false;
    }
  };

  addLotoBtn.addEventListener("click", () => {
    void handleAddLoto();
  });

  const onManualEnterSubmit = (ev: KeyboardEvent): void => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      void handleAddLoto();
    }
  };
  locInput.addEventListener("keydown", onManualEnterSubmit);
  descInput.addEventListener("keydown", onManualEnterSubmit);

  bindHoldToDictate({
    button: voiceBtn,
    idleLabel: "HOLD: VOICE TO LOTO",
    recordingLabel: "LISTENING...",
    iconOnly: true,
    context: "loto",
    reviewConfig: {
      mode: "loto",
      getFleet: () => getActiveAircraft()?.fleet ?? "",
      onConfirmLoto: (draft) => {
        const ac = getActiveAircraft();
        if (!ac) return;
        const combinedLoc = [draft.panel, draft.gridLoc]
          .filter(Boolean)
          .join(" ");
        if (!combinedLoc && !draft.description) return;
        void addAircraftLotoItem(ac.id, {
          type: draft.type,
          location: combinedLoc,
          ...(draft.panel && draft.gridLoc
            ? { panel: draft.panel, gridLoc: draft.gridLoc }
            : draft.gridLoc
              ? { gridLoc: draft.gridLoc }
              : {}),
          description: draft.description
        }).then((added) => {
          if (added) {
            showToast(
              added.location
                ? `VOICE LOTO ADDED: ${added.location}`
                : "VOICE LOTO ADDED",
              "success"
            );
          }
        });
      }
    }
  });

  verifyAllBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    void (async () => {
      const peerSummary = summarizeOpenPeerAttribution(
        ac.loto.map((i) => ({
          done: i.done,
          openedBy: i.openedBy || i.pulledBy
        })),
        getActorStamp()
      );
      if (peerSummary.openCount <= 0) return;
      const noun = peerSummary.openCount === 1 ? "ITEM" : "ITEMS";
      const peerLine =
        peerSummary.peerOpenCount > 0
          ? `\n(${peerSummary.peerOpenCount} OPENED BY ${
              peerSummary.peerNames.length === 1
                ? peerSummary.peerNames[0]!
                : "CREW"
            })`
          : "";
      const ok = await openConfirmModal({
        message: `VERIFY ALL ${peerSummary.openCount} OPEN LOTO ${noun} RESTORED?${peerLine}`,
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

  let cbRenderFn: typeof renderTaskCardCbSection | null = null;
  let cbLoadPromise: Promise<typeof renderTaskCardCbSection | null> | null =
    null;
  let lotoRenderSeq = 0;

  const ensureCbRenderer = (): Promise<
    typeof renderTaskCardCbSection | null
  > => {
    if (cbRenderFn) return Promise.resolve(cbRenderFn);
    if (!cbLoadPromise) {
      cbLoadPromise = loadLazyChunk("LOTO_CB_TABLE", () =>
        import("@pages/aircraft/loto-cb-table")
      )
        .then((mod) => {
          cbRenderFn = mod.renderTaskCardCbSection;
          return cbRenderFn;
        })
        .catch(() => {
          cbLoadPromise = null;
          return null;
        });
    }
    return cbLoadPromise;
  };

  const renderLotoLists = (): void => {
    lotoRenderSeq += 1;
    const seq = lotoRenderSeq;
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    if (ac.id !== lastRenderedAcId) {
      lastRenderedAcId = ac.id;
      setFormExpanded(false);
    }
    backTail.textContent = ac.tail;
    backBtn.setAttribute("aria-label", `BACK TO ${ac.tail} OVERVIEW`);
    backBtn.title = `BACK TO ${ac.tail}`;
    syncEtopsSignificantBannerEl(etopsSigBannerEl, ac);
    const crewUnlocked = isCrewUnlocked();
    const stationRaw = ac.arrivalStation || getHomeStation3();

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
        if (cbRenderFn) {
          listsHost.appendChild(cbRenderFn(ac, cbItems));
        } else {
          const cbSlot = document.createElement("div");
          listsHost.appendChild(cbSlot);
          void ensureCbRenderer().then((fn) => {
            if (seq === lotoRenderSeq && fn && cbSlot.isConnected) {
              cbSlot.replaceWith(fn(ac, cbItems));
            }
          });
        }
      }
      if (devItems.length > 0) {
        const devHead = document.createElement("div");
        devHead.className = "loto-group-title loto-group-title-lg loto-dev-group-head";
        devHead.textContent = `LOTO (${devItems.length})`;
        listsHost.appendChild(devHead);
        for (const item of devItems) {
          listsHost.appendChild(
            buildLotoRowElement(ac.id, item, crewUnlocked, ac.etops, stationRaw)
          );
        }
      }
    }

    const { openLotoCount } = computeAircraftSafetyCounts(ac);
    verifyAllBtn.disabled = openLotoCount === 0;
    verifyAllBtn.classList.toggle("hidden", openLotoCount === 0);
  };

  onAppEvent("navigate", ({ page }) => {
    if (page === "loto") {
      setFormExpanded(false);
      void ensureCbRenderer();
    }
  });
  onAppEvent("aircraft_changed", renderLotoLists);
  onAppEvent("profile_changed", renderLotoLists);
  onAppEvent("crew_group_switched", renderLotoLists);
  onAppEvent("library_changed", () => {
    syncTypeOptions();
    renderLotoLists();
  });

  syncTypeOptions();
  renderLotoLists();
}
