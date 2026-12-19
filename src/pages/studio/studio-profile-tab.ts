import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import { DEFAULT_ETOPS_ATA_PRESET } from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  slugifyStudioPackId,
  updateStudioSelection,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  studioBtn,
  studioEl,
  studioTextInput
} from "@pages/studio/studio-tabs-view";
import { getCarrierOptionByCode, PUBLIC_US_CARRIERS } from "@shared/config/carriers";
import {
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  sortFleetCodes,
  type FleetCategory
} from "@shared/config/fleets";
import { setDisclosureChevron } from "@shared/ui/icons";

let profileActiveCat: FleetCategory = "COMMERCIAL";
const profileExpandedOems = new Set<string>(["BOEING", "AIRBUS"]);

export function formatStudioCompanyProfileStatText(pack: StudioWorkspacePack): string {
  const fleetsCount = pack.companyProfile.companyFleets.length;
  const carrierOpt = pack.companyProfile.carrierFilter
    ? getCarrierOptionByCode(pack.companyProfile.carrierFilter)
    : undefined;
  const carrierText = carrierOpt ? carrierOpt.label : "ALL CARRIERS";
  const base = `OPERATED FLEETS: ${
    fleetsCount === 0 ? "NONE SELECTED" : `${fleetsCount} SELECTED`
  } • CARRIER FILTER: ${carrierText}`;
  if (pack.etopsConfig.mode === "by_tail") {
    const etopsTails = pack.fleetRoster.filter((r) => r.etops).length;
    return `${base} • ETOPS ENABLED (${etopsTails} TAILS • ${pack.etopsConfig.etopsAtaChapters.length} ATA)`;
  }
  return base;
}

export function renderStudioCompanyProfileTab(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  statReadout: HTMLElement
): void {
  const syncStat = (): void => {
    statReadout.textContent = formatStudioCompanyProfileStatText(pack);
  };
  syncStat();

  const metaSec = studioEl(
    "section",
    "studio-detail-pane",
    undefined,
    "studio-company-meta-section"
  );
  const metaHead = studioEl("h2", "studio-section-title", "PACK IDENTITY");
  const packNameIn = studioTextInput(
    "inp-studio-profile-pack-name",
    80,
    "COMPANY MASTER PACK",
    pack.packName
  );
  packNameIn.autocomplete = "off";
  const packIdIn = studioTextInput(
    "inp-studio-profile-pack-id",
    48,
    "COMPANY-MASTER-PACK",
    pack.packId
  );
  packIdIn.autocomplete = "off";

  packNameIn.addEventListener("input", () => {
    const cleaned = sanitizeUpperTitleField(packNameIn.value, 80);
    if (cleaned === pack.packName) return;
    pack.packName = cleaned;
    commitStudioPackMutation({ silentRender: true });
  });
  packNameIn.addEventListener("blur", () => {
    packNameIn.value = pack.packName;
  });

  packIdIn.addEventListener("change", () => {
    const slug = slugifyStudioPackId(packIdIn.value);
    packIdIn.value = slug;
    if (slug !== pack.packId) {
      pack.packId = slug;
      commitStudioPackMutation({ silentRender: true });
    }
  });

  const idRow = document.createElement("div");
  idRow.className = "studio-field-row-2";
  idRow.append(
    buildStudioLabeledField("PACK NAME", packNameIn.id, packNameIn),
    buildStudioLabeledField("PACK ID", packIdIn.id, packIdIn)
  );

  metaSec.append(metaHead, idRow);
  paneHost.appendChild(metaSec);

  const etopsSec = studioEl("section", "studio-section", undefined, "studio-company-etops-section");
  const etopsHead = studioEl("h2", "studio-section-title", "ETOPS CONFIGURATION");
  const etopsBar = studioEl("div", "studio-chip-row", undefined, "studio-profile-etops-toggle");
  etopsBar.setAttribute("role", "group");
  etopsBar.setAttribute("aria-label", "ETOPS MASTER TOGGLE");

  for (const [mode, btnId, label] of [
    ["none", "btn-studio-profile-etops-disabled", "ETOPS DISABLED"],
    ["by_tail", "btn-studio-profile-etops-enabled", "ETOPS ENABLED"]
  ] as const) {
    const isActive = pack.etopsConfig.mode === mode;
    const btn = studioBtn(
      label,
      isActive ? "studio-choice-chip active" : "studio-choice-chip",
      () => {
        if (pack.etopsConfig.mode === mode) return;
        const nextChapters =
          mode === "by_tail" && pack.etopsConfig.etopsAtaChapters.length === 0
            ? [...DEFAULT_ETOPS_ATA_PRESET]
            : pack.etopsConfig.etopsAtaChapters;
        pack.etopsConfig = { mode, etopsAtaChapters: nextChapters };
        if (mode === "none") {
          updateStudioSelection({ fleetSubTab: "roster", fleetRosterEtopsOnly: false }, true);
        }
        commitStudioPackMutation();
      },
      btnId
    );
    btn.setAttribute("aria-pressed", String(isActive));
    etopsBar.appendChild(btn);
  }

  const etopsHint = studioEl(
    "p",
    "studio-prose-sub",
    "Disabling ETOPS hides ETOPS controls across Studio and defaults mechanic ETOPS controls to hidden.",
    "studio-profile-etops-hint"
  );
  etopsSec.append(etopsHead, etopsBar, etopsHint);
  paneHost.appendChild(etopsSec);

  const carrierSec = studioEl(
    "section",
    "studio-section",
    undefined,
    "studio-company-carrier-section"
  );
  const carrierHead = studioEl("h2", "studio-section-title", "CARRIER FILTER (OPTIONAL)");
  const carrierNote = studioEl(
    "p",
    "studio-prose-sub",
    "Optional default airline for offline nose-number lookups."
  );

  const carrierSel = document.createElement("select");
  carrierSel.id = "sel-studio-carrier-filter";
  const allCarrierOpt = document.createElement("option");
  allCarrierOpt.value = "";
  allCarrierOpt.textContent = "ALL CARRIERS (NO FILTER)";
  carrierSel.appendChild(allCarrierOpt);
  for (const c of PUBLIC_US_CARRIERS) {
    const opt = document.createElement("option");
    opt.value = c.code;
    opt.textContent = c.label;
    carrierSel.appendChild(opt);
  }
  carrierSel.value = pack.companyProfile.carrierFilter ?? "";
  carrierSel.addEventListener("change", () => {
    pack.companyProfile = {
      ...pack.companyProfile,
      carrierFilter: carrierSel.value || null
    };
    syncStat();
    commitStudioPackMutation({ silentRender: true });
  });

  carrierSec.append(
    carrierHead,
    carrierNote,
    buildStudioLabeledField("CARRIER FILTER (OPTIONAL)", carrierSel.id, carrierSel)
  );
  paneHost.appendChild(carrierSec);

  const fleetsSec = studioEl(
    "section",
    "studio-section",
    undefined,
    "studio-company-fleets-section"
  );
  const fleetsBar = studioEl("div", "studio-detail-bar");
  fleetsBar.appendChild(studioEl("h2", "studio-section-title", "OPERATED FLEETS (MY FLEETS)"));

  if (pack.companyProfile.companyFleets.length > 0) {
    fleetsBar.appendChild(
      studioBtn(
        "CLEAR SELECTION",
        "btn-secondary btn-xs",
        () => {
          if (pack.companyProfile.companyFleets.length === 0) return;
          pack.companyProfile = { ...pack.companyProfile, companyFleets: [] };
          commitStudioPackMutation();
        },
        "btn-studio-clear-company-fleets"
      )
    );
  }

  const fleetsNote = studioEl(
    "p",
    "studio-prose-sub",
    "Pre-fills mechanic My Fleets on pack install and scopes fleet pickers across Fleet, Documents, Tasks, LOTO Config, and Preview as Mechanic."
  );

  const catBar = document.createElement("div");
  catBar.className = "studio-subtabs-bar";
  for (const [cat, lbl] of [
    ["COMMERCIAL", "COMMERCIAL"],
    ["GA", "GENERAL AVIATION"]
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `btn-studio-profile-cat-${cat.toLowerCase()}`;
    btn.className = profileActiveCat === cat ? "studio-subtab-btn active" : "studio-subtab-btn";
    btn.textContent = lbl;
    btn.addEventListener("click", () => {
      profileActiveCat = cat;
      paneHost.textContent = "";
      renderStudioCompanyProfileTab(paneHost, pack, statReadout);
    });
    catBar.appendChild(btn);
  }

  const selectedSet = new Set(pack.companyProfile.companyFleets);
  const groups = profileActiveCat === "COMMERCIAL" ? COMMERCIAL_OEM_GROUPS : GA_OEM_GROUPS;
  const accWrap = document.createElement("div");
  accWrap.id = "studio-company-fleets-picker";
  accWrap.className = "studio-divided-list";

  for (const grp of groups) {
    const isOpen = profileExpandedOems.has(grp.id);
    const activeCount = grp.fleets.filter((fl) => selectedSet.has(fl)).length;

    const headBtn = document.createElement("button");
    headBtn.type = "button";
    headBtn.className = "studio-oem-head-btn";
    headBtn.dataset.oemGroup = grp.id;
    const lblSpan = document.createElement("span");
    lblSpan.className =
      activeCount > 0
        ? "studio-oem-label has-selected slashed-nums"
        : "studio-oem-label slashed-nums";
    lblSpan.textContent = activeCount > 0 ? `${grp.label} (${activeCount})` : grp.label;
    const chevSpan = document.createElement("span");
    setDisclosureChevron(chevSpan, isOpen);
    headBtn.append(lblSpan, chevSpan);
    headBtn.addEventListener("click", () => {
      if (profileExpandedOems.has(grp.id)) profileExpandedOems.delete(grp.id);
      else profileExpandedOems.add(grp.id);
      paneHost.textContent = "";
      renderStudioCompanyProfileTab(paneHost, pack, statReadout);
    });
    accWrap.appendChild(headBtn);

    if (isOpen) {
      const chipsWrap = document.createElement("div");
      chipsWrap.className = "studio-oem-chips";
      for (const fl of grp.fleets) {
        const isChecked = selectedSet.has(fl);
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = isChecked ? "studio-choice-chip active" : "studio-choice-chip";
        chip.dataset.companyFleet = fl;
        chip.textContent = fl;
        chip.setAttribute("aria-pressed", String(isChecked));
        chip.addEventListener("click", () => {
          const next = new Set(pack.companyProfile.companyFleets);
          if (next.has(fl)) next.delete(fl);
          else next.add(fl);
          pack.companyProfile = {
            ...pack.companyProfile,
            companyFleets: sortFleetCodes(Array.from(next))
          };
          commitStudioPackMutation();
        });
        chipsWrap.appendChild(chip);
      }
      accWrap.appendChild(chipsWrap);
    }
  }

  fleetsSec.append(fleetsBar, fleetsNote, catBar, accWrap);
  paneHost.appendChild(fleetsSec);

  const disclosureSec = document.createElement("p");
  disclosureSec.id = "studio-profile-mechanic-disclosure";
  disclosureSec.className = "studio-prose-sub";
  disclosureSec.textContent =
    "Mechanic-owned on device: Last Name, First Initial, Station, Line / HGR, and Tool Bar remain private to each mechanic and are never exported in Company Packs.";
  paneHost.appendChild(disclosureSec);
}
