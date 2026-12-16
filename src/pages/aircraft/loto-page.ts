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
import {
  createDomBtn,
  createDomEl,
  createDomFieldGroup,
  setNonLoginAutofillOff
} from "@shared/ui/dom";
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
  const rowWrap = createDomEl("div", "loto-row-wrap");

  const delBtn = createDomBtn(
    "loto-del-x",
    "✕",
    undefined,
    undefined,
    item.location
      ? `DELETE ${item.location} ${item.description}`
      : `DELETE ${item.description}`
  );
  delBtn.title = "DELETE MISTAKEN LOTO ITEM";
  delBtn.addEventListener("click", (ev: MouseEvent) => {
    ev.stopPropagation();
    void stageAircraftLotoDeleteWithUndo(aircraftId, item.id);
  });

  const cardBtn = createDomBtn(
    item.done ? "loto-card done" : "loto-card",
    undefined,
    () => {
      void toggleAircraftLotoItem(aircraftId, item.id);
    }
  );

  const topLine = createDomEl("div", "loto-card-top");
  const locSpan = createDomEl("span", "loto-card-loc slashed-nums");
  if (item.location) setNonDanglingText(locSpan, item.location);

  topLine.append(
    locSpan,
    createDomEl("span", "pill loto-type-pill", getLotoTypeById(item.type).label)
  );

  const titleSpan = createDomEl("div", "loto-card-title");
  setNonDanglingText(titleSpan, item.description);
  cardBtn.append(topLine, titleSpan);

  const customEntries = stripInternalLotoCustomEntries(item.custom);
  const showItemEtopsSig =
    !item.done && aircraftIsEtops && isLotoItemEtopsSignificant(item);
  if (customEntries.length > 0 || showItemEtopsSig) {
    const tagsRow = createDomEl("div", "loto-custom-tags");
    if (showItemEtopsSig) tagsRow.appendChild(createEtopsSignificantTagEl());
    for (const [label, val] of customEntries) {
      tagsRow.appendChild(
        createDomEl("span", "loto-custom-tag", `${label}: ${val}`)
      );
    }
    cardBtn.appendChild(tagsRow);
  }

  const stamp = formatPassiveAttribution(item, {
    allowCrewName: crewUnlocked,
    stationRaw
  });
  const footerRow = createDomEl("div", "loto-card-footer");
  const metaLine = createDomEl(
    "span",
    "item-passive-stamp loto-card-meta slashed-nums",
    stamp
  );
  if (stamp) metaLine.title = stamp;

  footerRow.append(
    metaLine,
    createDomEl(
      "span",
      item.done ? "loto-state-badge verified" : "loto-state-badge open",
      item.done ? "VERIFIED" : "OPEN"
    )
  );
  cardBtn.appendChild(footerRow);

  rowWrap.append(delBtn, cardBtn);
  return rowWrap;
}

export function mountLotoPage(container: HTMLElement): void {
  container.innerHTML = "";

  const topBar = createDomEl("div", "subpage-top-bar");
  topBar.dataset.singleRow = "true";

  const backBtn = createDomBtn("btn-back-ov", undefined, () =>
    emitAppEvent("navigate", { page: "overview" })
  );
  const backArrow = createDomEl("span", "btn-back-arrow");
  backArrow.setAttribute("aria-hidden", "true");
  backArrow.appendChild(
    createUiIcon("arrowLeft", { className: "back-arrow-svg" })
  );
  const backTail = createDomEl("span", "btn-back-tail", "AIRCRAFT");
  backBtn.append(backArrow, backTail);

  const cfgBtn = createDomBtn(
    "btn-secondary btn-with-icon subpage-cfg-btn",
    undefined,
    () => {
      void loadLazyChunk("LOTO_CONFIG_MODAL", () =>
        import("@pages/aircraft/loto-config-modal")
      )
        .then(({ openLotoConfigModal }) => openLotoConfigModal("items"))
        .catch(() => showToast("CONFIG MODULE UNAVAILABLE", "error"));
    },
    undefined,
    "LOTO & COWLS CONFIG"
  );
  cfgBtn.title = "LOTO & COWLS CONFIG";
  cfgBtn.append(
    createUiIcon("gear"),
    createDomEl("span", "subpage-cfg-label", "CONFIG")
  );

  topBar.append(
    backBtn,
    createDomEl("span", "subpage-quiet-title", "LOTO STATUS"),
    cfgBtn
  );

  // Borderless Collapsible Single-Row [ ADD TO LOTO ] + Right-Aligned [ MIC ] (G-5)
  const formCard = createDomEl("div", "loto-entry-card is-collapsed");
  const entryTopBar = createDomEl("div", "loto-entry-topbar");
  entryTopBar.dataset.singleRow = "true";

  const toggleFormBtn = createDomBtn(
    "btn-loto-form-toggle",
    undefined,
    undefined,
    "btn-loto-form-toggle"
  );
  toggleFormBtn.setAttribute("aria-expanded", "false");
  toggleFormBtn.setAttribute("aria-controls", "loto-entry-drawer");
  const toggleFormChevron = createDomEl("span");
  setDisclosureChevron(toggleFormChevron, false);
  toggleFormBtn.append(
    createDomEl("span", undefined, "ADD TO LOTO"),
    toggleFormChevron
  );

  const voiceBtn = createDomBtn(
    "btn-loto-mic",
    undefined,
    undefined,
    "btn-loto-voice",
    "HOLD: VOICE TO LOTO"
  );
  voiceBtn.title = "HOLD: VOICE TO LOTO";
  voiceBtn.appendChild(createUiIcon("mic"));

  entryTopBar.append(toggleFormBtn, voiceBtn);

  const entryDrawer = createDomEl(
    "div",
    "loto-entry-drawer hidden",
    undefined,
    "loto-entry-drawer"
  );
  const formGrid = createDomEl("div", "loto-form-grid");

  const typeSelect = createDomEl("select");
  const typeGroup = createDomFieldGroup("LOTO TYPE", typeSelect);

  const locGroup = createDomEl("div", "field-group");
  const locLabel = createDomEl("label");
  setNonDanglingText(locLabel, "PANEL / LOCATION");
  const locInput = createDomEl("input", undefined, undefined, "loto-location-input");
  locInput.type = "text";
  locInput.placeholder = "E.G., P18-2 B5 OR 49VU A03";
  locInput.maxLength = 32;
  setNonLoginAutofillOff(locInput);
  locInput.setAttribute("autocorrect", "off");
  locInput.setAttribute("autocapitalize", "characters");
  locInput.setAttribute("enterkeyhint", "done");
  locGroup.append(locLabel, locInput);

  const descInput = createDomEl("input", undefined, undefined, "loto-desc-input");
  descInput.type = "text";
  descInput.placeholder = "E.G., WEATHER RADAR, FUEL VALVE";
  descInput.maxLength = 80;
  descInput.autocomplete = "off";
  descInput.setAttribute("autocapitalize", "characters");
  descInput.setAttribute("enterkeyhint", "done");
  const descGroup = createDomFieldGroup("DESCRIPTION", descInput);

  formGrid.append(typeGroup, locGroup, descGroup);

  const customFieldsWrap = createDomEl("div", "loto-custom-fields-wrap hidden");
  const addLotoBtn = createDomBtn(
    "btn-primary btn-full",
    "SAVE TO LOTO",
    undefined,
    "btn-loto-save"
  );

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

  toggleFormBtn.addEventListener("click", () => {
    setFormExpanded(!isFormExpanded);
  });

  const etopsSigBannerEl = createEtopsSignificantBannerEl(
    "loto-etops-significant"
  );

  const listsHost = createDomEl("div");
  listsHost.style.display = "flex";
  listsHost.style.flexDirection = "column";
  listsHost.style.gap = "10px";

  const verifyAllBtn = createDomBtn(
    "btn-success btn-full",
    "VERIFY ALL LOTO RESTORED"
  );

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
      const inp = createDomEl("input");
      inp.type = "text";
      inp.placeholder = f.placeholder || f.label;
      inp.maxLength = 48;
      customFieldsWrap.appendChild(createDomFieldGroup(f.label, inp));
      customInputsMap.set(f.label, inp);
    }
  };

  const syncTypeOptions = (): void => {
    const cfg = getLotoConfig();
    const prev = typeSelect.value;
    typeSelect.innerHTML = "";
    for (const t of cfg.lotoTypes) {
      const opt = createDomEl("option", undefined, t.label);
      opt.value = t.id;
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
      listsHost.appendChild(
        createDomEl(
          "div",
          "empty-note",
          "NO LOTO ITEMS LOGGED FOR THIS AIRCRAFT"
        )
      );
    } else {
      if (cbItems.length > 0) {
        if (cbRenderFn) {
          listsHost.appendChild(cbRenderFn(ac, cbItems));
        } else {
          const cbSlot = createDomEl("div");
          listsHost.appendChild(cbSlot);
          void ensureCbRenderer().then((fn) => {
            if (seq === lotoRenderSeq && fn && cbSlot.isConnected) {
              cbSlot.replaceWith(fn(ac, cbItems));
            }
          });
        }
      }
      if (devItems.length > 0) {
        listsHost.appendChild(
          createDomEl(
            "div",
            "loto-group-title loto-group-title-lg loto-dev-group-head",
            `LOTO (${devItems.length})`
          )
        );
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
