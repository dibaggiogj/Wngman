import {
  computeAircraftSafetyCounts,
  getResolvedAircraftCowlCards,
  type EffectiveCowlCardView
} from "@entities/aircraft/model";
import {
  getActiveAircraft,
  resetAircraftCowlDoorCard,
  tapAircraftCowlDoorCard,
  verifyAllAircraftCowlsDoors
} from "@entities/aircraft/store";
import { emitAppEvent, onAppEvent } from "@shared/lib/events";
import { openConfirmModal, showToast } from "@shared/ui/toast-modal";

function createCowlDoorCardNode(
  aircraftId: string,
  view: EffectiveCowlCardView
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
    sub.textContent = view.card.groupLabel;
    cardBtn.appendChild(sub);
  }

  const title = document.createElement("span");
  title.className = "cowl-card-title";
  title.textContent = view.card.title;

  const stateSpan = document.createElement("span");
  stateSpan.className = "cowl-card-state";
  if (view.lockedByCore) {
    stateSpan.textContent = "LOCKED BY FAN / CORE COWLS";
  } else if (view.state === "open") {
    stateSpan.textContent = "OPEN / UNLATCHED";
  } else if (view.state === "latched") {
    stateSpan.textContent = "CLOSED & LATCHED ✓";
  } else {
    stateSpan.textContent = "CLOSED";
  }

  cardBtn.append(title, stateSpan);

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
    resetX.className = "cowl-reset-x";
    resetX.title = "RESET ACCIDENTAL TAP";
    resetX.setAttribute("aria-label", `RESET ${view.card.fullLabel}`);
    const badge = document.createElement("span");
    badge.className = "cowl-reset-x-badge";
    badge.textContent = "✕";
    resetX.appendChild(badge);
    resetX.addEventListener("click", (ev: MouseEvent) => {
      ev.stopPropagation();
      void resetAircraftCowlDoorCard(aircraftId, view.card.id);
    });
    wrap.appendChild(resetX);
  }

  return wrap;
}

export function mountCowlsPage(container: HTMLElement): void {
  container.innerHTML = "";

  const header = document.createElement("div");
  header.className = "page-header";

  const titleEl = document.createElement("h1");
  titleEl.textContent = "COWLS / DOORS";

  const actions = document.createElement("div");
  actions.className = "page-header-actions";

  const cfgBtn = document.createElement("button");
  cfgBtn.type = "button";
  cfgBtn.className = "btn-secondary";
  cfgBtn.textContent = "⚙ CONFIG";
  cfgBtn.addEventListener("click", () => {
    void import("@pages/aircraft/loto-config-modal").then(({ openLotoConfigModal }) =>
      openLotoConfigModal("doors")
    );
  });

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn-secondary";
  backBtn.textContent = "← AIRCRAFT";
  backBtn.addEventListener("click", () =>
    emitAppEvent("navigate", { page: "overview" })
  );

  actions.append(cfgBtn, backBtn);
  header.append(titleEl, actions);

  const fleetHintEl = document.createElement("div");
  fleetHintEl.className = "muted";
  fleetHintEl.style.fontSize = "0.76rem";
  fleetHintEl.style.fontWeight = "800";

  const sectionsHost = document.createElement("div");
  sectionsHost.style.display = "flex";
  sectionsHost.style.flexDirection = "column";
  sectionsHost.style.gap = "10px";

  const verifyAllBtn = document.createElement("button");
  verifyAllBtn.type = "button";
  verifyAllBtn.className = "btn-success btn-full";
  verifyAllBtn.textContent = "VERIFY ALL COWLS / DOORS LATCHED";

  container.append(header, fleetHintEl, sectionsHost, verifyAllBtn);

  const renderCowls = (): void => {
    const ac = getActiveAircraft();
    if (!ac) {
      if (!container.classList.contains("hidden")) {
        emitAppEvent("navigate", { page: "home", pushHistory: false });
      }
      return;
    }

    titleEl.textContent = `COWLS / DOORS — ${ac.tail}`;
    fleetHintEl.textContent = ac.fleet
      ? `FLEET: ${ac.fleet} • TAP CARD TO MARK OPEN / LATCHED (✕ RESETS ACCIDENTAL TAP)`
      : "FLEET NOT SET (DEFAULTING TO TWIN TURBOFAN) — SET FLEET ON OVERVIEW FOR EXACT DOORS";

    const cards = getResolvedAircraftCowlCards(ac);
    const engineCards = cards.filter((c) => c.card.section === "ENGINES");
    const doorCards = cards.filter((c) => c.card.section === "DOORS");

    sectionsHost.innerHTML = "";

    if (engineCards.length > 0) {
      const engLbl = document.createElement("div");
      engLbl.className = "cowl-section-label";
      engLbl.textContent = "ENGINE COWLS";
      const engGrid = document.createElement("div");
      engGrid.className = "cowl-grid";
      for (const view of engineCards) {
        engGrid.appendChild(createCowlDoorCardNode(ac.id, view));
      }
      sectionsHost.append(engLbl, engGrid);
    }

    if (doorCards.length > 0) {
      const doorLbl = document.createElement("div");
      doorLbl.className = "cowl-section-label";
      doorLbl.textContent = "DOORS & ACCESS PANELS";
      const doorGrid = document.createElement("div");
      doorGrid.className = "cowl-grid";
      for (const view of doorCards) {
        doorGrid.appendChild(createCowlDoorCardNode(ac.id, view));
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
      const ok = await openConfirmModal({
        message: "MARK ALL OPEN COWLS & DOORS CLOSED AND LATCHED?",
        confirmLabel: "VERIFY ALL",
        cancelLabel: "CANCEL",
        tone: "success"
      });
      if (!ok) return;
      await verifyAllAircraftCowlsDoors(ac.id);
      showToast("ALL COWLS & DOORS LATCHED ✓", "success");
      emitAppEvent("navigate", { page: "overview" });
    })();
  });

  onAppEvent("aircraft_changed", renderCowls);
  onAppEvent("library_changed", renderCowls);

  renderCowls();
}
