import {
  createEtopsSignificantBannerEl,
  createEtopsSignificantTagEl,
  syncEtopsSignificantBannerEl
} from "@entities/aircraft/etops-significant";
import {
  computeAircraftSafetyCounts,
  formatPassiveAttribution,
  getResolvedAircraftCowlCards,
  summarizeAircraftOpenCowlPeers,
  type EffectiveCowlCardView
} from "@entities/aircraft/model";
import {
  getActiveAircraft,
  stageAircraftCowlResetWithUndo,
  tapAircraftCowlDoorCard,
  verifyAllAircraftCowlsDoors
} from "@entities/aircraft/store";
import {
  getActorStamp,
  getHomeStation3,
  isCrewUnlocked
} from "@entities/profile/store";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createUiIcon } from "@shared/ui/icons";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

function createCowlDoorCardNode(
  aircraftId: string,
  view: EffectiveCowlCardView,
  crewUnlocked: boolean,
  aircraftIsEtops: boolean,
  stationRaw: string
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "cowl-card-wrap";

  const cardBtn = document.createElement("button");
  cardBtn.type = "button";
  cardBtn.className = "cowl-card";

  if (view.lockedByCore) {
    cardBtn.classList.add("state-locked");
  } else if (view.state === "open") {
    cardBtn.classList.add("state-open");
  } else if (view.state === "latched") {
    cardBtn.classList.add("state-latched");
  }

  if (view.card.groupLabel) {
    const sub = document.createElement("span");
    sub.className = "cowl-card-sub";
    setNonDanglingText(sub, view.card.groupLabel);
    cardBtn.appendChild(sub);
  }

  const title = document.createElement("span");
  title.className = "cowl-card-title";
  setNonDanglingText(title, view.card.title);

  const stateSpan = document.createElement("span");
  stateSpan.className = "cowl-card-state";
  if (view.lockedByCore) {
    setNonDanglingText(stateSpan, "LOCKED BY FAN / CORE COWLS");
  } else if (view.state === "open") {
    setNonDanglingText(stateSpan, "OPEN / UNLATCHED");
  } else if (view.state === "latched") {
    setNonDanglingText(stateSpan, "CLOSED & LATCHED ✓");
  } else {
    stateSpan.textContent = "CLOSED";
  }

  cardBtn.append(title, stateSpan);

  if (
    !view.lockedByCore &&
    view.state === "open" &&
    aircraftIsEtops &&
    Boolean(view.attribution?.etopsSignificant)
  ) {
    cardBtn.appendChild(createEtopsSignificantTagEl("cowl-etops-sig-tag"));
  }

  if (!view.lockedByCore && view.state !== "untouched") {
    const stamp = formatPassiveAttribution(view.attribution, {
      allowCrewName: crewUnlocked,
      stationRaw
    });
    if (stamp) {
      const stampEl = document.createElement("span");
      stampEl.className = "cowl-card-stamp slashed-nums";
      stampEl.textContent = stamp;
      stampEl.title = stamp;
      cardBtn.appendChild(stampEl);
    }
  }

  cardBtn.addEventListener("click", () => {
    void (async () => {
      const res = await tapAircraftCowlDoorCard(aircraftId, view.card.id);
      if (res.lockedMessage) {
        showToast(res.lockedMessage, "info");
      }
    })();
  });

  wrap.appendChild(cardBtn);

  if (!view.lockedByCore && view.state !== "untouched") {
    const resetX = document.createElement("button");
    resetX.type = "button";
    resetX.className = "cowl-reset-x cowl-reset-btn";
    resetX.title = "RESET ACCIDENTAL TAP";
    resetX.setAttribute("aria-label", `RESET ${view.card.fullLabel}`);
    const badge = document.createElement("span");
    badge.className = "cowl-reset-x-badge";
    badge.textContent = "✕";
    resetX.appendChild(badge);
    resetX.addEventListener("click", (ev: MouseEvent) => {
      ev.stopPropagation();
      void stageAircraftCowlResetWithUndo(aircraftId, view.card.id);
    });
    wrap.appendChild(resetX);
  }

  return wrap;
}

export function mountCowlsPage(container: HTMLElement): void {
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
  pageTitle.textContent = "COWLS / DOORS";

  const cfgBtn = document.createElement("button");
  cfgBtn.type = "button";
  cfgBtn.className = "btn-secondary btn-with-icon subpage-cfg-btn";
  cfgBtn.setAttribute("aria-label", "DOOR & PANEL CONFIG");
  cfgBtn.title = "DOOR & PANEL CONFIG";
  const cfgLabel = document.createElement("span");
  cfgLabel.className = "subpage-cfg-label";
  cfgLabel.textContent = "CONFIG";
  cfgBtn.append(createUiIcon("gear"), cfgLabel);
  cfgBtn.addEventListener("click", () => {
    void loadLazyChunk("COWLS_CONFIG_MODAL", () =>
      import("@pages/aircraft/loto-config-modal")
    )
      .then(({ openLotoConfigModal }) => openLotoConfigModal("doors"))
      .catch(() => showToast("CONFIG MODULE UNAVAILABLE", "error"));
  });

  topBar.append(backBtn, pageTitle, cfgBtn);

  const etopsSigBannerEl = createEtopsSignificantBannerEl(
    "cowls-etops-significant"
  );

  const sectionsHost = document.createElement("div");
  sectionsHost.style.display = "flex";
  sectionsHost.style.flexDirection = "column";
  sectionsHost.style.gap = "10px";

  const verifyAllBtn = document.createElement("button");
  verifyAllBtn.type = "button";
  verifyAllBtn.className = "btn-success btn-full";
  setNonDanglingText(verifyAllBtn, "VERIFY ALL COWLS / DOORS LATCHED");

  container.append(topBar, etopsSigBannerEl, sectionsHost, verifyAllBtn);

  const renderCowls = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    backTail.textContent = ac.tail;
    backBtn.setAttribute("aria-label", `BACK TO ${ac.tail} OVERVIEW`);
    backBtn.title = `BACK TO ${ac.tail}`;
    syncEtopsSignificantBannerEl(etopsSigBannerEl, ac);

    const crewUnlocked = isCrewUnlocked();
    const stationRaw = ac.arrivalStation || getHomeStation3();
    const cards = getResolvedAircraftCowlCards(ac);
    const engineCards = cards.filter((c) => c.card.section === "ENGINES");
    const doorCards = cards.filter((c) => c.card.section === "DOORS");
    const unlistedCards = cards.filter((c) => c.card.section === "UNLISTED");

    sectionsHost.innerHTML = "";

    if (unlistedCards.length > 0) {
      const unlistedLbl = document.createElement("div");
      unlistedLbl.className = "cowl-section-label";
      setNonDanglingText(unlistedLbl, "UNLISTED / PREVIOUS FLEET");
      const unlistedGrid = document.createElement("div");
      unlistedGrid.className = "cowl-grid";
      for (const view of unlistedCards) {
        unlistedGrid.appendChild(
          createCowlDoorCardNode(ac.id, view, crewUnlocked, ac.etops, stationRaw)
        );
      }
      sectionsHost.append(unlistedLbl, unlistedGrid);
    }

    if (engineCards.length > 0) {
      const engLbl = document.createElement("div");
      engLbl.className = "cowl-section-label";
      engLbl.textContent = "ENGINE COWLS";
      const engGrid = document.createElement("div");
      engGrid.className = "cowl-grid";
      for (const view of engineCards) {
        engGrid.appendChild(
          createCowlDoorCardNode(ac.id, view, crewUnlocked, ac.etops, stationRaw)
        );
      }
      sectionsHost.append(engLbl, engGrid);
    }

    if (doorCards.length > 0) {
      const doorLbl = document.createElement("div");
      doorLbl.className = "cowl-section-label";
      setNonDanglingText(doorLbl, "DOORS & ACCESS PANELS");
      const doorGrid = document.createElement("div");
      doorGrid.className = "cowl-grid";
      for (const view of doorCards) {
        doorGrid.appendChild(
          createCowlDoorCardNode(ac.id, view, crewUnlocked, ac.etops, stationRaw)
        );
      }
      sectionsHost.append(doorLbl, doorGrid);
    }

    const { openCowlCount } = computeAircraftSafetyCounts(ac);
    verifyAllBtn.disabled = openCowlCount === 0;
  };

  verifyAllBtn.addEventListener("click", () => {
    const ac = getActiveAircraft();
    if (!ac) return;
    void (async () => {
      const peerSummary = summarizeAircraftOpenCowlPeers(ac, getActorStamp());
      if (peerSummary.openCount <= 0) return;
      const noun =
        peerSummary.openCount === 1 ? "COWL / DOOR" : "COWLS & DOORS";
      const peerLine =
        peerSummary.peerOpenCount > 0
          ? `\n(${peerSummary.peerOpenCount} OPENED BY ${
              peerSummary.peerNames.length === 1
                ? peerSummary.peerNames[0]!
                : "CREW"
            })`
          : "";
      const ok = await openConfirmModal({
        message: `VERIFY ALL ${peerSummary.openCount} OPEN ${noun} LATCHED?${peerLine}`,
        confirmLabel: "VERIFY ALL",
        cancelLabel: "CANCEL",
        tone: "success"
      });
      if (!ok || getActiveAircraft()?.id !== ac.id) return;
      await verifyAllAircraftCowlsDoors(ac.id);
      showToast("ALL COWLS & DOORS LATCHED ✓", "success");
      emitAppEvent("navigate", { page: "overview" });
    })();
  });

  onAppEvent("aircraft_changed", renderCowls);
  onAppEvent("library_changed", renderCowls);
  onAppEvent("profile_changed", renderCowls);
  onAppEvent("crew_group_switched", renderCowls);

  renderCowls();
}
