import { getCompanyEtopsPrefs } from "@entities/profile/company-pack-prefs";
import { getProfile } from "@entities/profile/store";
import { ATA_CHAPTERS } from "@shared/config/constants";
import {
  ALL_OEM_GROUPS,
  compareFleetModelNames,
  compareOemGroups,
  getFleetManufacturerId,
  normalizeFleetCode,
  type FleetCategory
} from "@shared/config/fleets";
import { setDisclosureChevron } from "@shared/ui/icons";
import { setNonDanglingText } from "@shared/ui/two-display-text";

export type LibrarySortMode = "ata" | "az" | "etops";
export type LibraryDocViewMode = "folders" | "ata" | "az" | "etops";

export function groupItemsByAta<T extends { readonly ataChapter: string }>(
  items: readonly T[]
): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = item.ataChapter || "GENERAL";
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  }
  return Array.from(map.keys())
    .sort((a, b) => {
      const ia = ATA_CHAPTERS.indexOf(a);
      const ib = ATA_CHAPTERS.indexOf(b);
      return ia !== -1 && ib !== -1 ? ia - ib : ia !== -1 ? -1 : ib !== -1 ? 1 : a.localeCompare(b);
    })
    .map((k) => [k, map.get(k) ?? []]);
}

export function formatSortToggleLabel(mode: LibrarySortMode): string {
  if (mode === "etops") return "SORT: ETOPS";
  return mode === "ata" ? "SORT: ATA" : "SORT: A-Z";
}

export function toggleLibrarySortMode(
  mode: LibrarySortMode,
  allowEtops = false
): LibrarySortMode {
  if (mode === "ata") return "az";
  if (mode === "az") return allowEtops ? "etops" : "ata";
  return "ata";
}

export function formatDocViewToggleLabel(mode: LibraryDocViewMode): string {
  if (mode === "folders") return "VIEW: FOLDERS";
  if (mode === "ata") return "VIEW: ATA";
  if (mode === "etops") return "SORT: ETOPS";
  return "VIEW: A–Z";
}

export function cycleLibraryDocViewMode(
  mode: LibraryDocViewMode,
  allowEtops = false
): LibraryDocViewMode {
  if (mode === "folders") return "ata";
  if (mode === "ata") return "az";
  if (mode === "az") return allowEtops ? "etops" : "folders";
  return "folders";
}

export function createDocViewModeToggleButton(
  getMode: () => LibraryDocViewMode,
  onCycle: (nextMode: LibraryDocViewMode) => void,
  options?: { readonly allowEtopsSort?: () => boolean }
): { readonly buttonEl: HTMLButtonElement; readonly syncLabel: () => void } {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-sort-amber";
  const syncLabel = (): void => {
    btn.textContent = formatDocViewToggleLabel(getMode());
  };
  syncLabel();
  btn.addEventListener("click", () => {
    const next = cycleLibraryDocViewMode(
      getMode(),
      Boolean(options?.allowEtopsSort?.())
    );
    onCycle(next);
  });
  return { buttonEl: btn, syncLabel };
}

export function createSortModeToggleButton(
  getMode: () => LibrarySortMode,
  onToggle: (nextMode: LibrarySortMode) => void,
  options?: { readonly allowEtopsSort?: () => boolean }
): { readonly buttonEl: HTMLButtonElement; readonly syncLabel: () => void } {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-sort-amber";
  const syncLabel = (): void => {
    btn.textContent = formatSortToggleLabel(getMode());
  };
  syncLabel();
  btn.addEventListener("click", () => {
    const next = toggleLibrarySortMode(
      getMode(),
      Boolean(options?.allowEtopsSort?.())
    );
    onToggle(next);
  });
  return { buttonEl: btn, syncLabel };
}

export interface ActiveManufacturerFleetGroup {
  readonly id: string;
  readonly label: string;
  readonly category: FleetCategory;
  readonly fleets: readonly string[];
}

export function groupActiveFleetsByManufacturer(
  myFleets: Iterable<string>
): ActiveManufacturerFleetGroup[] {
  const combined = new Set<string>();
  for (const raw of myFleets) {
    const norm = normalizeFleetCode(raw);
    if (norm) combined.add(norm);
  }

  if (combined.size === 0) return [];

  const buckets = new Map<string, string[]>();
  for (const fleet of combined) {
    const mfrId = getFleetManufacturerId(fleet) || "OTHER_COMMERCIAL";
    const arr = buckets.get(mfrId) ?? [];
    arr.push(fleet);
    buckets.set(mfrId, arr);
  }

  const out: ActiveManufacturerFleetGroup[] = [];
  for (const [mfrId, fleets] of buckets.entries()) {
    const oemDef = ALL_OEM_GROUPS.find((g) => g.id === mfrId);
    out.push({
      id: mfrId,
      label: oemDef?.label ?? "OTHER COMMERCIAL",
      category: oemDef?.category ?? "COMMERCIAL",
      fleets: [...fleets].sort(compareFleetModelNames)
    });
  }

  return out.sort(compareOemGroups);
}

export interface MultiFleetManufacturerSelectorOptions {
  readonly container: HTMLElement;
  readonly allLabel: string;
  readonly isAllSelected: boolean;
  readonly selectedFleets: Set<string>;
  readonly expandedOems: Set<string>;
  readonly onSetAllSelected: (nextAll: boolean) => void;
  readonly onRefresh: () => void;
}

function mkFmBtn(cls: string, text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

function appendOemAccordionList(
  container: HTMLElement,
  groups: readonly ActiveManufacturerFleetGroup[],
  expandedOems: Set<string>,
  onRefresh: () => void,
  headTextOf: (grp: ActiveManufacturerFleetGroup) => { readonly label: string; readonly lit: boolean },
  isFleetLit: (fl: string) => boolean,
  onClickFleet: (fl: string) => void
): void {
  const accList = document.createElement("div");
  accList.className = "oem-accordion-list";
  for (const grp of groups) {
    const isOpen = expandedOems.has(grp.id);
    const acc = document.createElement("div");
    acc.className = "oem-accordion";
    const headInfo = headTextOf(grp);
    const headBtn = mkFmBtn("oem-acc-head", "", () => {
      if (expandedOems.has(grp.id)) expandedOems.delete(grp.id);
      else expandedOems.add(grp.id);
      onRefresh();
    });
    const leftSpan = document.createElement("span");
    setNonDanglingText(leftSpan, headInfo.label);
    if (headInfo.lit) leftSpan.style.color = "var(--accent-ink)";
    const rightSpan = document.createElement("span");
    setDisclosureChevron(rightSpan, isOpen);
    headBtn.append(leftSpan, rightSpan);

    const body = document.createElement("div");
    body.className = isOpen ? "oem-acc-body" : "oem-acc-body hidden";
    for (const fl of grp.fleets) {
      body.appendChild(
        mkFmBtn(isFleetLit(fl) ? "fleet-toggle-chip active" : "fleet-toggle-chip", fl, () =>
          onClickFleet(fl)
        )
      );
    }
    acc.append(headBtn, body);
    accList.appendChild(acc);
  }
  container.appendChild(accList);
}

export function renderMultiFleetManufacturerSelector(
  options: MultiFleetManufacturerSelectorOptions
): void {
  const { container, isAllSelected, selectedFleets, expandedOems } = options;
  container.innerHTML = "";

  const topRow = document.createElement("div");
  topRow.className = "fleet-pill-row";
  topRow.appendChild(
    mkFmBtn(
      isAllSelected ? "fleet-toggle-chip active" : "fleet-toggle-chip",
      options.allLabel,
      () => options.onSetAllSelected(!isAllSelected)
    )
  );
  container.appendChild(topRow);

  const groups = groupActiveFleetsByManufacturer(getProfile().myFleets.fleets);
  if (groups.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.style.cssText = "font-size:0.74rem;font-weight:800";
    empty.textContent = "SELECT FLEETS IN PROFILE → MY FLEETS";
    container.appendChild(empty);
    return;
  }

  appendOemAccordionList(
    container,
    groups,
    expandedOems,
    options.onRefresh,
    (grp) => {
      const cnt = isAllSelected ? 0 : grp.fleets.filter((fl) => selectedFleets.has(fl)).length;
      return { label: cnt > 0 ? `${grp.label} (${cnt})` : grp.label, lit: cnt > 0 };
    },
    (fl) => !isAllSelected && selectedFleets.has(fl),
    (fl) => {
      if (isAllSelected) {
        selectedFleets.clear();
        selectedFleets.add(fl);
        options.onSetAllSelected(false);
        return;
      }
      if (selectedFleets.has(fl)) selectedFleets.delete(fl);
      else selectedFleets.add(fl);
      options.onRefresh();
    }
  );
}

export function getLibraryFilterableFleets(): readonly string[] {
  const prefs = getCompanyEtopsPrefs();
  return prefs.activePackId !== null && prefs.companyFleets.length > 0
    ? prefs.companyFleets
    : getProfile().myFleets.fleets;
}

export interface LibraryFleetFilterOptions {
  readonly container: HTMLElement;
  readonly activePill: string;
  readonly expandedOems: Set<string>;
  readonly topPills?: readonly string[];
  readonly onSelectPill: (nextPill: string) => void;
  readonly onRefresh: () => void;
}

export type LibraryDocFleetFilterOptions = LibraryFleetFilterOptions;

export function renderLibraryFleetFilterTabs(
  options: LibraryFleetFilterOptions
): void {
  const { container, activePill, expandedOems } = options;
  const topPills = options.topPills ?? ["ALL", "GENERAL"];
  container.innerHTML = "";

  const groups = groupActiveFleetsByManufacturer(getLibraryFilterableFleets());
  const validFleetSet = new Set<string>(groups.flatMap((g) => g.fleets));
  const resolvedPill =
    topPills.includes(activePill) || validFleetSet.has(activePill)
      ? activePill
      : (topPills[0] ?? "ALL");

  const topRow = document.createElement("div");
  topRow.className = "docs-filter-row";
  for (const topLabel of topPills) {
    topRow.appendChild(
      mkFmBtn(
        resolvedPill === topLabel ? "doc-filter-pill active" : "doc-filter-pill",
        topLabel,
        () => options.onSelectPill(topLabel)
      )
    );
  }
  container.appendChild(topRow);
  if (groups.length === 0) return;

  appendOemAccordionList(
    container,
    groups,
    expandedOems,
    options.onRefresh,
    (grp) => {
      const hit = grp.fleets.includes(resolvedPill) ? resolvedPill : "";
      return { label: hit ? `${grp.label} (${hit})` : grp.label, lit: Boolean(hit) };
    },
    (fl) => resolvedPill === fl,
    (fl) => options.onSelectPill(fl)
  );
}

export const renderLibraryDocFleetFilterTabs = renderLibraryFleetFilterTabs;
