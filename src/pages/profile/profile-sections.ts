import {
  getProfile,
  updateProfile
} from "@entities/profile/store";
import { createCollapsibleProfileCard } from "@pages/profile/profile-card-lock";
import {
  formatCarrierSummaryLabel,
  PUBLIC_US_CARRIERS
} from "@shared/config/carriers";
import {
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  type OemFleetGroup
} from "@shared/config/fleets";
import { createUiIcon, setDisclosureChevron } from "@shared/ui/icons";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export function createMyFleetsCard(): {
  readonly cardEl: HTMLElement;
  readonly refresh: () => void;
} {
  const expandedOems = new Set<string>(["BOEING"]);
  let carrierDropdownOpen = false;
  const shell = createCollapsibleProfileCard({
    cardId: "fleets",
    title: "MY FLEETS",
    canLock: () =>
      getProfile().myFleets.fleets.length > 0
        ? { ok: true }
        : { ok: false, error: "SELECT AT LEAST ONE FLEET BEFORE LOCKING" }
  });

  const catGrid = document.createElement("div");
  catGrid.className = "fleet-cat-grid";

  const commBtn = document.createElement("button");
  commBtn.type = "button";
  commBtn.className = "fleet-cat-btn";
  commBtn.textContent = "COMMERCIAL";

  const gaBtn = document.createElement("button");
  gaBtn.type = "button";
  gaBtn.className = "fleet-cat-btn";
  gaBtn.textContent = "GENERAL AVIATION";

  catGrid.append(commBtn, gaBtn);

  const accHost = document.createElement("div");
  accHost.className = "oem-accordion-list";

  const carrierWrap = document.createElement("div");
  carrierWrap.className = "field-group";
  const carrierLbl = document.createElement("label");
  carrierLbl.textContent = "CARRIER FILTER (OPTIONAL)";

  const carrierAcc = document.createElement("div");
  carrierAcc.className = "oem-accordion";
  const carrierHeadBtn = document.createElement("button");
  carrierHeadBtn.type = "button";
  carrierHeadBtn.className = "oem-acc-head";
  carrierHeadBtn.id = "btn-carrier-filter-dropdown";
  const carrierHeadLeft = document.createElement("span");
  const carrierHeadRight = document.createElement("span");
  carrierHeadBtn.append(carrierHeadLeft, carrierHeadRight);

  const carrierBody = document.createElement("div");
  carrierBody.className = "oem-acc-body hidden";

  carrierHeadBtn.addEventListener("click", () => {
    carrierDropdownOpen = !carrierDropdownOpen;
    refresh();
  });

  carrierAcc.append(carrierHeadBtn, carrierBody);
  carrierWrap.append(carrierLbl, carrierAcc);

  shell.bodyEl.append(catGrid, accHost, carrierWrap);

  const toggleFleetCode = (fleet: string): void => {
    const prof = getProfile();
    const set = new Set(prof.myFleets.fleets);
    if (set.has(fleet)) set.delete(fleet);
    else set.add(fleet);
    void updateProfile({
      myFleets: {
        ...prof.myFleets,
        fleets: Array.from(set)
      }
    });
  };

  commBtn.addEventListener("click", () => {
    const cur = getProfile().myFleets;
    const nextComm = !cur.commercialEnabled;
    void updateProfile({
      myFleets: {
        ...cur,
        commercialEnabled: nextComm,
        gaEnabled: !nextComm && !cur.gaEnabled ? true : cur.gaEnabled
      }
    });
  });

  gaBtn.addEventListener("click", () => {
    const cur = getProfile().myFleets;
    const nextGa = !cur.gaEnabled;
    void updateProfile({
      myFleets: {
        ...cur,
        gaEnabled: nextGa,
        commercialEnabled:
          !nextGa && !cur.commercialEnabled ? true : cur.commercialEnabled
      }
    });
  });

  const renderGroupAccordion = (
    group: OemFleetGroup,
    selectedSet: ReadonlySet<string>
  ): HTMLElement => {
    const acc = document.createElement("div");
    acc.className = "oem-accordion";
    const isOpen = expandedOems.has(group.id);
    const activeCount = group.fleets.filter((f) => selectedSet.has(f)).length;

    const headBtn = document.createElement("button");
    headBtn.type = "button";
    headBtn.className = "oem-acc-head";
    const leftSpan = document.createElement("span");
    setNonDanglingText(
      leftSpan,
      activeCount > 0 ? `${group.label} (${activeCount})` : group.label
    );
    if (activeCount > 0) leftSpan.style.color = "var(--accent-ink)";
    const rightSpan = document.createElement("span");
    setDisclosureChevron(rightSpan, isOpen);
    headBtn.append(leftSpan, rightSpan);

    const body = document.createElement("div");
    body.className = isOpen ? "oem-acc-body" : "oem-acc-body hidden";

    for (const fl of group.fleets) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = selectedSet.has(fl)
        ? "fleet-toggle-chip active"
        : "fleet-toggle-chip";
      chip.textContent = fl;
      chip.addEventListener("click", () => toggleFleetCode(fl));
      body.appendChild(chip);
    }

    headBtn.addEventListener("click", () => {
      if (expandedOems.has(group.id)) expandedOems.delete(group.id);
      else expandedOems.add(group.id);
      refresh();
    });

    acc.append(headBtn, body);
    return acc;
  };

  const commGroupsHost = document.createElement("div");
  commGroupsHost.style.display = "contents";

  const otherCommBtn = document.createElement("button");
  otherCommBtn.type = "button";
  otherCommBtn.id = "btn-oem-other-commercial";
  otherCommBtn.className = "oem-direct-toggle-btn";
  const otherCommLabel = document.createElement("span");
  otherCommLabel.textContent = "OTHER COMMERCIAL";
  const otherCommRight = document.createElement("span");
  otherCommRight.className = "oem-acc-right";
  otherCommBtn.append(otherCommLabel, otherCommRight);
  otherCommBtn.addEventListener("click", () =>
    toggleFleetCode("OTHER COMMERCIAL")
  );

  const gaGroupsHost = document.createElement("div");
  gaGroupsHost.style.display = "contents";

  accHost.append(commGroupsHost, otherCommBtn, gaGroupsHost);

  const refresh = (): void => {
    const mf = getProfile().myFleets;
    shell.syncState(mf.fleets.length === 0);

    commBtn.classList.toggle("active", mf.commercialEnabled);
    gaBtn.classList.toggle("active", mf.gaEnabled);
    const selectedSet = new Set(mf.fleets);

    commGroupsHost.innerHTML = "";
    if (mf.commercialEnabled) {
      for (const grp of COMMERCIAL_OEM_GROUPS) {
        if (grp.id !== "OTHER_COMMERCIAL") {
          commGroupsHost.appendChild(renderGroupAccordion(grp, selectedSet));
        }
      }
      const isOtherActive = selectedSet.has("OTHER COMMERCIAL");
      otherCommBtn.className = isOtherActive
        ? "oem-direct-toggle-btn active"
        : "oem-direct-toggle-btn";
      otherCommBtn.setAttribute("aria-pressed", isOtherActive ? "true" : "false");
      otherCommRight.innerHTML = "";
      if (isOtherActive) {
        otherCommRight.appendChild(createUiIcon("check"));
      }
    } else {
      otherCommBtn.className = "oem-direct-toggle-btn hidden";
    }

    gaGroupsHost.innerHTML = "";
    if (mf.gaEnabled) {
      for (const grp of GA_OEM_GROUPS) {
        gaGroupsHost.appendChild(renderGroupAccordion(grp, selectedSet));
      }
    }

    const activeCarriers = getProfile().carrierFilter;
    const activeCarrierSet = new Set(activeCarriers);
    setNonDanglingText(carrierHeadLeft, formatCarrierSummaryLabel(activeCarriers));
    carrierHeadLeft.style.color = activeCarriers.length > 0 ? "var(--accent-ink)" : "";
    setDisclosureChevron(carrierHeadRight, carrierDropdownOpen);
    carrierBody.className = carrierDropdownOpen
      ? "oem-acc-body carrier-filter-body"
      : "oem-acc-body carrier-filter-body hidden";
    carrierBody.innerHTML = "";

    const allCarriersChip = document.createElement("button");
    allCarriersChip.type = "button";
    allCarriersChip.id = "btn-carrier-all";
    allCarriersChip.className =
      activeCarriers.length === 0
        ? "fleet-toggle-chip carrier-all-row-chip active"
        : "fleet-toggle-chip carrier-all-row-chip";
    allCarriersChip.textContent = "ALL CARRIERS";
    allCarriersChip.addEventListener("click", () => {
      void updateProfile({ carrierFilter: [] });
    });
    carrierBody.appendChild(allCarriersChip);

    for (const c of PUBLIC_US_CARRIERS) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = activeCarrierSet.has(c.code)
        ? "fleet-toggle-chip active"
        : "fleet-toggle-chip";
      chip.textContent = c.label;
      chip.addEventListener("click", () => {
        const next = new Set(getProfile().carrierFilter);
        if (next.has(c.code)) next.delete(c.code);
        else next.add(c.code);
        void updateProfile({ carrierFilter: Array.from(next) });
      });
      carrierBody.appendChild(chip);
    }
  };

  return { cardEl: shell.cardEl, refresh };
}
