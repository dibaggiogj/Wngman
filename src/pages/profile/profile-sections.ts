import { getProfile, updateProfile } from "@entities/profile/store";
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
import {
  createDomBtn,
  createDomEl,
  createDomFieldGroup
} from "@shared/ui/dom";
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

  const catGrid = createDomEl("div", "fleet-cat-grid");
  const commBtn = createDomBtn("fleet-cat-btn", "COMMERCIAL");
  const gaBtn = createDomBtn("fleet-cat-btn", "GENERAL AVIATION");
  catGrid.append(commBtn, gaBtn);

  const accHost = createDomEl("div", "oem-accordion-list");

  const carrierAcc = createDomEl("div", "oem-accordion");
  const carrierHeadBtn = createDomBtn(
    "oem-acc-head",
    undefined,
    () => {
      carrierDropdownOpen = !carrierDropdownOpen;
      refresh();
    },
    "btn-carrier-filter-dropdown"
  );
  const carrierHeadLeft = createDomEl("span");
  const carrierHeadRight = createDomEl("span");
  carrierHeadBtn.append(carrierHeadLeft, carrierHeadRight);

  const carrierBody = createDomEl("div", "oem-acc-body hidden");
  carrierAcc.append(carrierHeadBtn, carrierBody);
  const carrierWrap = createDomFieldGroup(
    "CARRIER FILTER (OPTIONAL)",
    carrierAcc
  );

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
    const acc = createDomEl("div", "oem-accordion");
    const isOpen = expandedOems.has(group.id);
    const activeCount = group.fleets.filter((f) => selectedSet.has(f)).length;

    const headBtn = createDomBtn("oem-acc-head", undefined, () => {
      if (expandedOems.has(group.id)) expandedOems.delete(group.id);
      else expandedOems.add(group.id);
      refresh();
    });
    const leftSpan = createDomEl("span");
    setNonDanglingText(
      leftSpan,
      activeCount > 0 ? `${group.label} (${activeCount})` : group.label
    );
    if (activeCount > 0) leftSpan.style.color = "var(--accent-ink)";
    const rightSpan = createDomEl("span");
    setDisclosureChevron(rightSpan, isOpen);
    headBtn.append(leftSpan, rightSpan);

    const body = createDomEl(
      "div",
      isOpen ? "oem-acc-body" : "oem-acc-body hidden"
    );
    for (const fl of group.fleets) {
      body.appendChild(
        createDomBtn(
          selectedSet.has(fl) ? "fleet-toggle-chip active" : "fleet-toggle-chip",
          fl,
          () => toggleFleetCode(fl)
        )
      );
    }

    acc.append(headBtn, body);
    return acc;
  };

  const commGroupsHost = createDomEl("div");
  commGroupsHost.style.display = "contents";

  const otherCommBtn = createDomBtn(
    "oem-direct-toggle-btn",
    undefined,
    () => toggleFleetCode("OTHER COMMERCIAL"),
    "btn-oem-other-commercial"
  );
  const otherCommRight = createDomEl("span", "oem-acc-right");
  otherCommBtn.append(
    createDomEl("span", undefined, "OTHER COMMERCIAL"),
    otherCommRight
  );

  const gaGroupsHost = createDomEl("div");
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
      otherCommBtn.setAttribute(
        "aria-pressed",
        isOtherActive ? "true" : "false"
      );
      otherCommRight.innerHTML = "";
      if (isOtherActive) otherCommRight.appendChild(createUiIcon("check"));
      otherCommRight.appendChild(
        createDomEl(
          "span",
          isOtherActive ? "pill pill-amber" : "pill",
          isOtherActive ? "SELECTED" : "OFF"
        )
      );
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
    setNonDanglingText(
      carrierHeadLeft,
      formatCarrierSummaryLabel(activeCarriers)
    );
    carrierHeadLeft.style.color =
      activeCarriers.length > 0 ? "var(--accent-ink)" : "";
    setDisclosureChevron(carrierHeadRight, carrierDropdownOpen);
    carrierBody.className = carrierDropdownOpen
      ? "oem-acc-body carrier-filter-body"
      : "oem-acc-body carrier-filter-body hidden";
    carrierBody.innerHTML = "";

    carrierBody.appendChild(
      createDomBtn(
        activeCarriers.length === 0
          ? "fleet-toggle-chip carrier-all-row-chip active"
          : "fleet-toggle-chip carrier-all-row-chip",
        "ALL CARRIERS",
        () => {
          void updateProfile({ carrierFilter: [] });
        },
        "btn-carrier-all"
      )
    );

    for (const c of PUBLIC_US_CARRIERS) {
      carrierBody.appendChild(
        createDomBtn(
          activeCarrierSet.has(c.code)
            ? "fleet-toggle-chip active"
            : "fleet-toggle-chip",
          c.label,
          () => {
            const next = new Set(getProfile().carrierFilter);
            if (next.has(c.code)) next.delete(c.code);
            else next.add(c.code);
            void updateProfile({ carrierFilter: Array.from(next) });
          }
        )
      );
    }
  };

  return { cardEl: shell.cardEl, refresh };
}
