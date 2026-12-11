import { renderStudioDirectoryTab } from "@pages/studio/studio-directory-tab";
import { renderStudioDocumentsTab } from "@pages/studio/studio-docs-tab";
import { renderStudioFleetTab } from "@pages/studio/studio-fleet-tab";
import { renderStudioLotoConfigTab } from "@pages/studio/studio-loto-tab";
import { renderStudioCompanyProfileTab } from "@pages/studio/studio-profile-tab";
import { renderStudioPublishTab } from "@pages/studio/studio-publish-tab";
import {
  getStudioState,
  setStudioVolatileTheme,
  type StudioTabId,
  type StudioThemeMode,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { renderStudioTasksTab } from "@pages/studio/studio-tasks-tab";
import { ATA_CHAPTERS } from "@shared/config/constants";
import {
  ALL_KNOWN_FLEETS,
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  sortFleetCodes,
  type FleetCategory
} from "@shared/config/fleets";
import {
  setButtonIcon,
  setDisclosureChevron
} from "@shared/ui/icons";

export const STUDIO_TABS: readonly {
  readonly id: StudioTabId;
  readonly btnId: string;
  readonly label: string;
}[] = [
  {
    id: "company_profile",
    btnId: "btn-studio-tab-company-profile",
    label: "COMPANY PROFILE"
  },
  { id: "fleet", btnId: "btn-studio-tab-fleet", label: "FLEET" },
  { id: "documents", btnId: "btn-studio-tab-documents", label: "DOCUMENTS" },
  { id: "tasks", btnId: "btn-studio-tab-tasks", label: "TASKS" },
  { id: "loto", btnId: "btn-studio-tab-loto", label: "LOTO CONFIG" },
  {
    id: "phone_links",
    btnId: "btn-studio-tab-phone-links",
    label: "PHONE & LINKS"
  },
  { id: "publish", btnId: "btn-studio-tab-publish", label: "PUBLISH" }
];

const expandedOemsByPrefix = new Map<string, Set<string>>();
const activeCatByPrefix = new Map<string, FleetCategory>();
const showAllFleetsByPrefix = new Map<string, boolean>();

export function buildThemeSwitchEl(activeTheme: StudioThemeMode): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "studio-theme-switch";
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "STUDIO THEME");

  for (const mode of ["dark", "light"] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `btn-studio-theme-${mode}`;
    btn.className =
      activeTheme === mode ? "studio-theme-btn active" : "studio-theme-btn";
    btn.textContent = mode.toUpperCase();
    btn.setAttribute("aria-pressed", String(activeTheme === mode));
    btn.addEventListener("click", () => {
      setStudioVolatileTheme(mode);
    });
    wrap.appendChild(btn);
  }
  return wrap;
}

export function buildBrandLogoEl(): HTMLElement {
  const logoWrap = document.createElement("div");
  logoWrap.className = "studio-brand-logo";
  const darkImg = document.createElement("img");
  darkImg.src = "/logo-dark.jpg";
  darkImg.alt = "DownLock HUD";
  darkImg.className = "brand-logo-img brand-logo-dark";
  const lightImg = document.createElement("img");
  lightImg.src = "/logo-light.jpg";
  lightImg.alt = "DownLock HUD";
  lightImg.className = "brand-logo-img brand-logo-light";
  logoWrap.append(darkImg, lightImg);
  return logoWrap;
}

export function buildStudioLabeledField<T extends HTMLElement>(
  labelText: string,
  controlId: string,
  control: T
): HTMLDivElement {
  const wrap = document.createElement("div");
  wrap.className = "field-group";
  const lbl = document.createElement("label");
  lbl.htmlFor = controlId;
  lbl.textContent = labelText;
  wrap.append(lbl, control);
  return wrap;
}

export function buildStudioAtaSelect(
  id: string,
  currentAta: string
): HTMLSelectElement {
  const select = document.createElement("select");
  select.id = id;
  const cleanCurrent = currentAta.trim().toUpperCase() || "GENERAL";
  const chapters = ATA_CHAPTERS.includes(cleanCurrent)
    ? ATA_CHAPTERS
    : [cleanCurrent, ...ATA_CHAPTERS];
  for (const ch of chapters) {
    const opt = document.createElement("option");
    opt.value = ch;
    opt.textContent = ch;
    select.appendChild(opt);
  }
  select.value = cleanCurrent;
  return select;
}

export function buildStudioReorderButtons(options: {
  readonly index: number;
  readonly total: number;
  readonly itemLabel: string;
  readonly idPrefix?: string;
  readonly onMove: (delta: -1 | 1) => void;
}): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "studio-reorder-slots";

  const isFirst = options.index === 0;
  const upBtn = document.createElement("button");
  upBtn.type = "button";
  if (options.idPrefix) upBtn.id = `${options.idPrefix}-up`;
  upBtn.className = isFirst
    ? "btn-secondary btn-icon-sq is-boundary-hidden"
    : "btn-secondary btn-icon-sq";
  setButtonIcon(upBtn, "chevronUp", `MOVE ${options.itemLabel} UP`);
  if (isFirst) {
    upBtn.disabled = true;
    upBtn.tabIndex = -1;
    upBtn.setAttribute("aria-hidden", "true");
  }
  upBtn.addEventListener("click", () => options.onMove(-1));

  const isLast = options.index >= options.total - 1;
  const downBtn = document.createElement("button");
  downBtn.type = "button";
  if (options.idPrefix) downBtn.id = `${options.idPrefix}-down`;
  downBtn.className = isLast
    ? "btn-secondary btn-icon-sq is-boundary-hidden"
    : "btn-secondary btn-icon-sq";
  setButtonIcon(downBtn, "chevronDown", `MOVE ${options.itemLabel} DOWN`);
  if (isLast) {
    downBtn.disabled = true;
    downBtn.tabIndex = -1;
    downBtn.setAttribute("aria-hidden", "true");
  }
  downBtn.addEventListener("click", () => options.onMove(1));

  wrap.append(upBtn, downBtn);
  return wrap;
}

export interface StudioFleetSelectorOptions {
  readonly hostEl: HTMLElement;
  readonly idPrefix: string;
  readonly allowGeneralNonFleet: boolean;
  readonly isGeneralNonFleet: boolean;
  readonly selectedFleets: readonly string[];
  readonly onChange: (next: {
    readonly isGeneralNonFleet: boolean;
    readonly fleets: readonly string[];
  }) => void;
}

export function renderStudioCanonicalFleetsSelector(
  options: StudioFleetSelectorOptions
): void {
  const { hostEl, idPrefix, allowGeneralNonFleet, isGeneralNonFleet } = options;
  hostEl.textContent = "";
  hostEl.className = "studio-fleet-selector";

  let expandedSet = expandedOemsByPrefix.get(idPrefix);
  if (!expandedSet) {
    expandedSet = new Set<string>(["BOEING"]);
    expandedOemsByPrefix.set(idPrefix, expandedSet);
  }
  const companyFleets =
    getStudioState().pack?.companyProfile.companyFleets ?? [];
  const companySet = new Set<string>(companyFleets);
  const selectedSet = new Set<string>(sortFleetCodes(options.selectedFleets));
  const hasOutsideSelected =
    companySet.size > 0 &&
    Array.from(selectedSet).some((fl) => !companySet.has(fl));
  const showAllOverride = showAllFleetsByPrefix.get(idPrefix) ?? false;
  const isScopedToCompany = companySet.size > 0 && !showAllOverride;
  const visibleAllowedSet = isScopedToCompany
    ? new Set<string>([...companyFleets, ...selectedSet])
    : null;
  const allScopeTargetFleets =
    companyFleets.length > 0 && isScopedToCompany
      ? [...companyFleets]
      : [...ALL_KNOWN_FLEETS];

  let activeCat = activeCatByPrefix.get(idPrefix) ?? "COMMERCIAL";
  if (isScopedToCompany && !activeCatByPrefix.has(idPrefix)) {
    const hasComm = COMMERCIAL_OEM_GROUPS.some((g) =>
      g.fleets.some((f) => visibleAllowedSet?.has(f))
    );
    const hasGa = GA_OEM_GROUPS.some((g) =>
      g.fleets.some((f) => visibleAllowedSet?.has(f))
    );
    if (!hasComm && hasGa) activeCat = "GA";
  }

  const isAllCanonical =
    !isGeneralNonFleet &&
    (selectedSet.size >= ALL_KNOWN_FLEETS.length ||
      (isScopedToCompany &&
        companyFleets.length > 0 &&
        companyFleets.every((f) => selectedSet.has(f)) &&
        !hasOutsideSelected));

  const scopeRow = document.createElement("div");
  scopeRow.className = "studio-chip-row";

  if (allowGeneralNonFleet) {
    const genBtn = document.createElement("button");
    genBtn.type = "button";
    genBtn.id = `btn-${idPrefix}-general`;
    genBtn.className = isGeneralNonFleet
      ? "studio-choice-chip active"
      : "studio-choice-chip";
    genBtn.textContent = "GENERAL (NON-FLEET)";
    genBtn.addEventListener("click", () => {
      options.onChange({ isGeneralNonFleet: true, fleets: [] });
    });

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.id = `btn-${idPrefix}-all-fleets`;
    allBtn.className = isAllCanonical
      ? "studio-choice-chip active"
      : "studio-choice-chip";
    allBtn.textContent = "ALL FLEETS";
    allBtn.addEventListener("click", () => {
      options.onChange({
        isGeneralNonFleet: false,
        fleets: allScopeTargetFleets
      });
    });
    scopeRow.append(genBtn, allBtn);
  } else {
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.id = `btn-${idPrefix}-all-fleets`;
    allBtn.className = isGeneralNonFleet
      ? "studio-choice-chip active"
      : "studio-choice-chip";
    allBtn.textContent = "ALL FLEETS";
    allBtn.addEventListener("click", () => {
      options.onChange({ isGeneralNonFleet: !isGeneralNonFleet, fleets: [] });
    });
    scopeRow.appendChild(allBtn);
  }

  if (companyFleets.length > 0) {
    const fallbackBtn = document.createElement("button");
    fallbackBtn.type = "button";
    fallbackBtn.id = `btn-${idPrefix}-show-all-fleets`;
    fallbackBtn.className = "btn-secondary btn-xs";
    fallbackBtn.textContent = showAllOverride
      ? "SCOPE TO OPERATED FLEETS"
      : "SHOW ALL FLEETS";
    fallbackBtn.addEventListener("click", () => {
      showAllFleetsByPrefix.set(idPrefix, !showAllOverride);
      renderStudioCanonicalFleetsSelector(options);
    });
    scopeRow.appendChild(fallbackBtn);
  }

  const countReadout = document.createElement("span");
  countReadout.className = "studio-stat-readout";
  countReadout.textContent = isGeneralNonFleet
    ? allowGeneralNonFleet
      ? "LIBRARY ONLY (GENERAL)"
      : "APPLIES TO ALL FLEETS"
    : isAllCanonical && !isScopedToCompany
      ? `ALL ${ALL_KNOWN_FLEETS.length} FLEETS`
      : `${selectedSet.size} FLEET(S) SELECTED`;
  scopeRow.appendChild(countReadout);
  hostEl.appendChild(scopeRow);

  if (hasOutsideSelected && isScopedToCompany) {
    const outsideNote = document.createElement("div");
    outsideNote.className = "studio-g2-note";
    outsideNote.textContent =
      "ITEM REFERENCES FLEET OUTSIDE OPERATED FLEETS — TAP SHOW ALL FLEETS FOR FULL CATALOG.";
    hostEl.appendChild(outsideNote);
  }

  const catBar = document.createElement("div");
  catBar.className = "studio-subtabs-bar";
  for (const [cat, lbl] of [
    ["COMMERCIAL", "COMMERCIAL"],
    ["GA", "GENERAL AVIATION"]
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      activeCat === cat ? "studio-subtab-btn active" : "studio-subtab-btn";
    btn.textContent = lbl;
    btn.addEventListener("click", () => {
      activeCatByPrefix.set(idPrefix, cat);
      renderStudioCanonicalFleetsSelector(options);
    });
    catBar.appendChild(btn);
  }
  hostEl.appendChild(catBar);

  const rawGroups =
    activeCat === "COMMERCIAL" ? COMMERCIAL_OEM_GROUPS : GA_OEM_GROUPS;
  const groups = visibleAllowedSet
    ? rawGroups
        .map((g) => ({
          ...g,
          fleets: g.fleets.filter((fl) => visibleAllowedSet.has(fl))
        }))
        .filter((g) => g.fleets.length > 0)
    : rawGroups;
  const accWrap = document.createElement("div");
  accWrap.className = "studio-divided-list";

  for (const grp of groups) {
    const isOpen = isScopedToCompany || expandedSet.has(grp.id);
    const activeInGroup = isGeneralNonFleet
      ? 0
      : grp.fleets.filter((fl) => selectedSet.has(fl)).length;

    const headBtn = document.createElement("button");
    headBtn.type = "button";
    headBtn.className = "studio-oem-head-btn";
    const lblSpan = document.createElement("span");
    lblSpan.className =
      activeInGroup > 0
        ? "studio-oem-label has-selected slashed-nums"
        : "studio-oem-label slashed-nums";
    lblSpan.textContent =
      activeInGroup > 0 ? `${grp.label} (${activeInGroup})` : grp.label;
    const chevSpan = document.createElement("span");
    setDisclosureChevron(chevSpan, isOpen);
    headBtn.append(lblSpan, chevSpan);
    headBtn.addEventListener("click", () => {
      if (expandedSet.has(grp.id)) expandedSet.delete(grp.id);
      else expandedSet.add(grp.id);
      renderStudioCanonicalFleetsSelector(options);
    });
    accWrap.appendChild(headBtn);

    if (isOpen) {
      const chipsWrap = document.createElement("div");
      chipsWrap.className = "studio-oem-chips";
      for (const fl of grp.fleets) {
        const isChecked = !isGeneralNonFleet && selectedSet.has(fl);
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = isChecked
          ? "studio-choice-chip active"
          : "studio-choice-chip";
        chip.textContent = fl;
        chip.setAttribute("aria-pressed", String(isChecked));
        chip.addEventListener("click", () => {
          if (isGeneralNonFleet || selectedSet.size >= ALL_KNOWN_FLEETS.length) {
            options.onChange({ isGeneralNonFleet: false, fleets: [fl] });
            return;
          }
          const next = new Set(selectedSet);
          if (next.has(fl)) next.delete(fl);
          else next.add(fl);
          if (next.size === 0) {
            options.onChange({ isGeneralNonFleet: true, fleets: [] });
            return;
          }
          options.onChange({
            isGeneralNonFleet: false,
            fleets: Array.from(next)
          });
        });
        chipsWrap.appendChild(chip);
      }
      accWrap.appendChild(chipsWrap);
    }
  }
  hostEl.appendChild(accWrap);
}

export function renderActiveStudioTabPane(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  activeTab: StudioTabId
): void {
  paneHost.textContent = "";
  const statStrip = document.createElement("div");
  statStrip.className = "studio-stat-strip";
  const statReadout = document.createElement("div");
  statReadout.className = "studio-stat-readout";
  statStrip.appendChild(statReadout);
  paneHost.appendChild(statStrip);

  if (activeTab === "company_profile") {
    renderStudioCompanyProfileTab(paneHost, pack, statReadout);
    return;
  }
  if (activeTab === "fleet") {
    renderStudioFleetTab(paneHost, pack, statReadout);
    return;
  }
  if (activeTab === "documents") {
    renderStudioDocumentsTab(paneHost, pack, statReadout);
    return;
  }
  if (activeTab === "tasks") {
    renderStudioTasksTab(paneHost, pack, statReadout);
    return;
  }
  if (activeTab === "loto") {
    renderStudioLotoConfigTab(paneHost, pack, statStrip, statReadout);
    return;
  }
  if (activeTab === "phone_links") {
    renderStudioDirectoryTab(paneHost, pack, statReadout);
    return;
  }
  renderStudioPublishTab(paneHost, pack, statReadout);
}
