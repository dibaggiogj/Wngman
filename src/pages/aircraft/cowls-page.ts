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
import { createDomBtn, createDomEl } from "@shared/ui/dom";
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
  const wrap = createDomEl("div", "cowl-card-wrap");

  const stateCls = view.lockedByCore
    ? " state-locked"
    : view.state === "open"
      ? " state-open"
      : view.state === "latched"
        ? " state-latched"
        : "";
  const cardBtn = createDomBtn(`cowl-card${stateCls}`, undefined, () => {
    void (async () => {
      const res = await tapAircraftCowlDoorCard(aircraftId, view.card.id);
      if (res.lockedMessage) showToast(res.lockedMessage, "info");
    })();
  });

  if (view.card.groupLabel) {
    const sub = createDomEl("span", "cowl-card-sub");
    setNonDanglingText(sub, view.card.groupLabel);
    cardBtn.appendChild(sub);
  }

  const title = createDomEl("span", "cowl-card-title");
  setNonDanglingText(title, view.card.title);

  const stateSpan = createDomEl("span", "cowl-card-state");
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
      const stampEl = createDomEl(
        "span",
        "cowl-card-stamp slashed-nums",
        stamp
      );
      stampEl.title = stamp;
      cardBtn.appendChild(stampEl);
    }
  }

  wrap.appendChild(cardBtn);

  if (!view.lockedByCore && view.state !== "untouched") {
    const resetX = createDomBtn(
      "cowl-reset-x cowl-reset-btn",
      undefined,
      undefined,
      undefined,
      `RESET ${view.card.fullLabel}`
    );
    resetX.title = "RESET ACCIDENTAL TAP";
    resetX.appendChild(createDomEl("span", "cowl-reset-x-badge", "✕"));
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
      void loadLazyChunk("COWLS_CONFIG_MODAL", () =>
        import("@pages/aircraft/loto-config-modal")
      )
        .then(({ openLotoConfigModal }) => openLotoConfigModal("doors"))
        .catch(() => showToast("CONFIG MODULE UNAVAILABLE", "error"));
    },
    undefined,
    "DOOR & PANEL CONFIG"
  );
  cfgBtn.title = "DOOR & PANEL CONFIG";
  cfgBtn.append(
    createUiIcon("gear"),
    createDomEl("span", "subpage-cfg-label", "CONFIG")
  );

  topBar.append(
    backBtn,
    createDomEl("span", "subpage-quiet-title", "COWLS / DOORS"),
    cfgBtn
  );

  const etopsSigBannerEl = createEtopsSignificantBannerEl(
    "cowls-etops-significant"
  );

  const sectionsHost = createDomEl("div");
  sectionsHost.style.display = "flex";
  sectionsHost.style.flexDirection = "column";
  sectionsHost.style.gap = "10px";

  const verifyAllBtn = createDomBtn("btn-success btn-full");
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

    sectionsHost.innerHTML = "";

    const appendCowlSection = (
      secCards: readonly EffectiveCowlCardView[],
      heading: string,
      nonDangling: boolean
    ): void => {
      if (secCards.length === 0) return;
      const lbl = createDomEl("div", "cowl-section-label");
      if (nonDangling) setNonDanglingText(lbl, heading);
      else lbl.textContent = heading;
      const grid = createDomEl("div", "cowl-grid");
      for (const view of secCards) {
        grid.appendChild(
          createCowlDoorCardNode(
            ac.id,
            view,
            crewUnlocked,
            ac.etops,
            stationRaw
          )
        );
      }
      sectionsHost.append(lbl, grid);
    };

    appendCowlSection(
      cards.filter((c) => c.card.section === "UNLISTED"),
      "UNLISTED / PREVIOUS FLEET",
      true
    );
    appendCowlSection(
      cards.filter((c) => c.card.section === "ENGINES"),
      "ENGINE COWLS",
      false
    );
    appendCowlSection(
      cards.filter((c) => c.card.section === "DOORS"),
      "DOORS & ACCESS PANELS",
      true
    );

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
