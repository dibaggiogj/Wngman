import { sanitizeUpperTitleField } from "@entities/docs/phone-links-validators";
import { validateFlyerPackDownloadUrl } from "@pages/studio/studio-flyer-print";
import { DEFAULT_ETOPS_ATA_PRESET } from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  slugifyStudioPackId,
  updateStudioSelection,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { buildStudioLabeledField } from "@pages/studio/studio-tabs-view";
import {
  getCarrierOptionByCode,
  PUBLIC_US_CARRIERS
} from "@shared/config/carriers";
import {
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  sortFleetCodes,
  type FleetCategory
} from "@shared/config/fleets";
import {
  createStatusSilhouette,
  setDisclosureChevron
} from "@shared/ui/icons";

let profileActiveCat: FleetCategory = "COMMERCIAL";
const profileExpandedOems = new Set<string>(["BOEING", "AIRBUS"]);

export function formatStudioCompanyProfileStatText(
  pack: StudioWorkspacePack
): string {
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
  let rawUrlDraft = pack.packDownloadUrl ?? "";

  const syncStat = (): void => {
    statReadout.textContent = formatStudioCompanyProfileStatText(pack);
  };
  syncStat();

  const metaSec = document.createElement("section");
  metaSec.id = "studio-company-meta-section";
  metaSec.className = "studio-detail-pane";

  const metaHead = document.createElement("h2");
  metaHead.className = "studio-section-title";
  metaHead.textContent = "PACK IDENTITY & DISTRIBUTION URL";

  const packNameIn = document.createElement("input");
  packNameIn.type = "text";
  packNameIn.id = "inp-studio-profile-pack-name";
  packNameIn.maxLength = 80;
  packNameIn.autocomplete = "off";
  packNameIn.placeholder = "COMPANY MASTER PACK";
  packNameIn.value = pack.packName;

  const packIdIn = document.createElement("input");
  packIdIn.type = "text";
  packIdIn.id = "inp-studio-profile-pack-id";
  packIdIn.maxLength = 48;
  packIdIn.autocomplete = "off";
  packIdIn.placeholder = "COMPANY-MASTER-PACK";
  packIdIn.value = pack.packId;

  const versionIn = document.createElement("input");
  versionIn.type = "text";
  versionIn.id = "inp-studio-profile-version";
  versionIn.maxLength = 32;
  versionIn.autocomplete = "off";
  versionIn.placeholder = "YYYY.MM.DD";
  versionIn.value = pack.version;

  const packUrlIn = document.createElement("input");
  packUrlIn.type = "url";
  packUrlIn.id = "inp-studio-profile-pack-url";
  packUrlIn.maxLength = 512;
  packUrlIn.autocomplete = "off";
  packUrlIn.placeholder = "https://packs.example.com/downlock-pack.zip";
  packUrlIn.value = rawUrlDraft;

  const packUrlErr = document.createElement("div");
  packUrlErr.id = "studio-profile-pack-url-error";

  const syncUrlValidation = (): void => {
    packUrlErr.textContent = "";
    const checked = validateFlyerPackDownloadUrl(rawUrlDraft);
    if (!checked.ok) {
      const flag = document.createElement("span");
      flag.className = "studio-inline-error-flag";
      flag.append(
        createStatusSilhouette("warning"),
        document.createTextNode(checked.error)
      );
      packUrlErr.appendChild(flag);
    }
  };

  packNameIn.addEventListener("input", () => {
    const cleaned = sanitizeUpperTitleField(packNameIn.value, 80);
    if (!cleaned) return;
    pack.packName = cleaned;
    const headerName = document.getElementById(
      "inp-studio-pack-name"
    ) as HTMLInputElement | null;
    if (headerName) headerName.value = cleaned;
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

  versionIn.addEventListener("input", () => {
    const trimmed = versionIn.value.trim();
    if (!trimmed) return;
    pack.version = trimmed;
    commitStudioPackMutation({ silentRender: true });
  });

  packUrlIn.addEventListener("input", () => {
    rawUrlDraft = packUrlIn.value.trim();
    const checked = validateFlyerPackDownloadUrl(rawUrlDraft);
    if (checked.ok) {
      if (checked.isBlank) {
        delete pack.packDownloadUrl;
      } else {
        pack.packDownloadUrl = checked.href;
      }
      commitStudioPackMutation({ silentRender: true });
    }
    syncUrlValidation();
  });
  syncUrlValidation();

  const idRow = document.createElement("div");
  idRow.className = "studio-field-row-3";
  idRow.append(
    buildStudioLabeledField("PACK NAME", packNameIn.id, packNameIn),
    buildStudioLabeledField("PACK ID", packIdIn.id, packIdIn),
    buildStudioLabeledField("VERSION", versionIn.id, versionIn)
  );

  metaSec.append(
    metaHead,
    idRow,
    buildStudioLabeledField(
      "PACK DOWNLOAD URL (OPTIONAL HTTPS .ZIP)",
      packUrlIn.id,
      packUrlIn
    ),
    packUrlErr
  );
  paneHost.appendChild(metaSec);

  // ETOPS Master Toggle (Consolidated Single Source of Truth)
  const etopsSec = document.createElement("section");
  etopsSec.id = "studio-company-etops-section";
  etopsSec.className = "studio-section";
  const etopsHead = document.createElement("h2");
  etopsHead.className = "studio-section-title";
  etopsHead.textContent = "ETOPS CONFIGURATION";

  const etopsBar = document.createElement("div");
  etopsBar.id = "studio-profile-etops-toggle";
  etopsBar.className = "studio-subtabs-bar";
  etopsBar.setAttribute("role", "group");
  etopsBar.setAttribute("aria-label", "ETOPS MASTER TOGGLE");

  for (const [mode, btnId, label] of [
    ["none", "btn-studio-profile-etops-disabled", "ETOPS DISABLED"],
    ["by_tail", "btn-studio-profile-etops-enabled", "ETOPS ENABLED"]
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = btnId;
    const isActive = pack.etopsConfig.mode === mode;
    btn.className = isActive ? "studio-subtab-btn active" : "studio-subtab-btn";
    btn.textContent = label;
    btn.setAttribute("aria-pressed", String(isActive));
    btn.addEventListener("click", () => {
      if (pack.etopsConfig.mode === mode) return;
      const nextChapters =
        mode === "by_tail" && pack.etopsConfig.etopsAtaChapters.length === 0
          ? [...DEFAULT_ETOPS_ATA_PRESET]
          : pack.etopsConfig.etopsAtaChapters;
      pack.etopsConfig = {
        mode,
        etopsAtaChapters: nextChapters
      };
      if (mode === "none") {
        updateStudioSelection(
          { fleetSubTab: "roster", fleetRosterEtopsOnly: false },
          true
        );
      }
      commitStudioPackMutation();
    });
    etopsBar.appendChild(btn);
  }

  const etopsHint = document.createElement("p");
  etopsHint.id = "studio-profile-etops-hint";
  etopsHint.className = "studio-g2-note";
  etopsHint.textContent =
    "DISABLING ETOPS HIDES ETOPS CONTROLS ACROSS STUDIO AND DEFAULTS MECHANIC ETOPS CONTROL TO HIDE.";

  etopsSec.append(etopsHead, etopsBar, etopsHint);
  paneHost.appendChild(etopsSec);

  // Carrier Filter (Optional)
  const carrierSec = document.createElement("section");
  carrierSec.id = "studio-company-carrier-section";
  carrierSec.className = "studio-section";
  const carrierHead = document.createElement("h2");
  carrierHead.className = "studio-section-title";
  carrierHead.textContent = "CARRIER FILTER (OPTIONAL)";

  const carrierNote = document.createElement("p");
  carrierNote.className = "studio-g2-note";
  carrierNote.textContent =
    "PRE-FILLS MECHANIC PROFILE CARRIER FILTER FOR PRIORITY-2 OFFLINE FAA NOSE LOOKUP FALLBACK.";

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
    buildStudioLabeledField(
      "PRIORITY-2 FAA CARRIER FILTER",
      carrierSel.id,
      carrierSel
    )
  );
  paneHost.appendChild(carrierSec);

  // Operated Fleets (MY FLEETS) — Single Full-Catalog Picker
  const fleetsSec = document.createElement("section");
  fleetsSec.id = "studio-company-fleets-section";
  fleetsSec.className = "studio-section";

  const fleetsBar = document.createElement("div");
  fleetsBar.className = "studio-detail-bar";
  const fleetsHead = document.createElement("h2");
  fleetsHead.className = "studio-section-title";
  fleetsHead.textContent = "OPERATED FLEETS (MY FLEETS)";

  const clearFleetsBtn = document.createElement("button");
  clearFleetsBtn.type = "button";
  clearFleetsBtn.id = "btn-studio-clear-company-fleets";
  clearFleetsBtn.className = "btn-secondary btn-xs";
  clearFleetsBtn.textContent = "CLEAR SELECTION";
  clearFleetsBtn.disabled = pack.companyProfile.companyFleets.length === 0;
  clearFleetsBtn.addEventListener("click", () => {
    if (pack.companyProfile.companyFleets.length === 0) return;
    pack.companyProfile = {
      ...pack.companyProfile,
      companyFleets: []
    };
    commitStudioPackMutation();
  });
  fleetsBar.append(fleetsHead, clearFleetsBtn);

  const fleetsNote = document.createElement("p");
  fleetsNote.className = "studio-g2-note";
  fleetsNote.textContent =
    "PRE-FILLS MECHANIC MY FLEETS ON PACK INSTALL AND STRICTLY SCOPES FLEET PICKERS ACROSS FLEET, DOCUMENTS, TASKS, LOTO CONFIG, AND PREVIEW AS MECHANIC.";

  const catBar = document.createElement("div");
  catBar.className = "studio-subtabs-bar";
  for (const [cat, lbl] of [
    ["COMMERCIAL", "COMMERCIAL"],
    ["GA", "GENERAL AVIATION"]
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `btn-studio-profile-cat-${cat.toLowerCase()}`;
    btn.className =
      profileActiveCat === cat
        ? "studio-subtab-btn active"
        : "studio-subtab-btn";
    btn.textContent = lbl;
    btn.addEventListener("click", () => {
      profileActiveCat = cat;
      paneHost.textContent = "";
      renderStudioCompanyProfileTab(paneHost, pack, statReadout);
    });
    catBar.appendChild(btn);
  }

  const selectedSet = new Set(pack.companyProfile.companyFleets);
  const groups =
    profileActiveCat === "COMMERCIAL" ? COMMERCIAL_OEM_GROUPS : GA_OEM_GROUPS;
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
    lblSpan.textContent =
      activeCount > 0 ? `${grp.label} (${activeCount})` : grp.label;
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
        chip.className = isChecked
          ? "studio-choice-chip active"
          : "studio-choice-chip";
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

  const disclosureSec = document.createElement("div");
  disclosureSec.id = "studio-profile-mechanic-disclosure";
  disclosureSec.className = "studio-g2-note";
  disclosureSec.textContent =
    "MECHANIC-OWNED ON DEVICE: LAST NAME, FIRST INITIAL, STATION, LINE / HGR, AND TOOL BAR REMAIN PRIVATE TO EACH MECHANIC AND ARE NEVER EXPORTED IN COMPANY PACKS.";
  paneHost.appendChild(disclosureSec);
}
