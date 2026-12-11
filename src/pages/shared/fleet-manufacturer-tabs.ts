import { getProfile } from "@entities/profile/store";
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

export function renderMultiFleetManufacturerSelector(
  options: MultiFleetManufacturerSelectorOptions
): void {
  const { container, isAllSelected, selectedFleets, expandedOems } = options;
  container.innerHTML = "";

  const topRow = document.createElement("div");
  topRow.className = "fleet-pill-row";

  const allChip = document.createElement("button");
  allChip.type = "button";
  allChip.className = isAllSelected
    ? "fleet-toggle-chip active"
    : "fleet-toggle-chip";
  allChip.textContent = options.allLabel;
  allChip.addEventListener("click", () => {
    options.onSetAllSelected(!isAllSelected);
  });
  topRow.appendChild(allChip);
  container.appendChild(topRow);

  const groups = groupActiveFleetsByManufacturer(getProfile().myFleets.fleets);

  if (groups.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted";
    empty.style.fontSize = "0.74rem";
    empty.style.fontWeight = "800";
    empty.textContent = "SELECT FLEETS IN PROFILE → MY FLEETS";
    container.appendChild(empty);
    return;
  }

  const accList = document.createElement("div");
  accList.className = "oem-accordion-list";

  for (const grp of groups) {
    const activeCount = isAllSelected
      ? 0
      : grp.fleets.filter((fl) => selectedFleets.has(fl)).length;
    const isOpen = expandedOems.has(grp.id);

    const acc = document.createElement("div");
    acc.className = "oem-accordion";

    const headBtn = document.createElement("button");
    headBtn.type = "button";
    headBtn.className = "oem-acc-head";
    const leftSpan = document.createElement("span");
    setNonDanglingText(
      leftSpan,
      activeCount > 0 ? `${grp.label} (${activeCount})` : grp.label
    );
    if (activeCount > 0) leftSpan.style.color = "var(--accent-ink)";

    const rightSpan = document.createElement("span");
    setDisclosureChevron(rightSpan, isOpen);
    headBtn.append(leftSpan, rightSpan);

    const body = document.createElement("div");
    body.className = isOpen ? "oem-acc-body" : "oem-acc-body hidden";

    for (const fl of grp.fleets) {
      const chip = document.createElement("button");
      chip.type = "button";
      const isLit = !isAllSelected && selectedFleets.has(fl);
      chip.className = isLit ? "fleet-toggle-chip active" : "fleet-toggle-chip";
      chip.textContent = fl;
      chip.addEventListener("click", () => {
        if (isAllSelected) {
          selectedFleets.clear();
          selectedFleets.add(fl);
          options.onSetAllSelected(false);
          return;
        }
        if (selectedFleets.has(fl)) selectedFleets.delete(fl);
        else selectedFleets.add(fl);
        options.onRefresh();
      });
      body.appendChild(chip);
    }

    headBtn.addEventListener("click", () => {
      if (expandedOems.has(grp.id)) expandedOems.delete(grp.id);
      else expandedOems.add(grp.id);
      options.onRefresh();
    });

    acc.append(headBtn, body);
    accList.appendChild(acc);
  }

  container.appendChild(accList);
}

export interface LibraryDocFleetFilterOptions {
  readonly container: HTMLElement;
  readonly activePill: string;
  readonly expandedOems: Set<string>;
  readonly onSelectPill: (nextPill: string) => void;
  readonly onRefresh: () => void;
}

export function renderLibraryDocFleetFilterTabs(
  options: LibraryDocFleetFilterOptions
): void {
  const { container, activePill, expandedOems } = options;
  container.innerHTML = "";

  const groups = groupActiveFleetsByManufacturer(getProfile().myFleets.fleets);

  const validFleetSet = new Set<string>(groups.flatMap((g) => g.fleets));
  const resolvedPill =
    activePill === "ALL" || activePill === "GENERAL" || validFleetSet.has(activePill)
      ? activePill
      : "ALL";

  const topRow = document.createElement("div");
  topRow.className = "docs-filter-row";

  for (const topLabel of ["ALL", "GENERAL"] as const) {
    const pBtn = document.createElement("button");
    pBtn.type = "button";
    pBtn.className =
      resolvedPill === topLabel ? "doc-filter-pill active" : "doc-filter-pill";
    pBtn.textContent = topLabel;
    pBtn.addEventListener("click", () => {
      options.onSelectPill(topLabel);
    });
    topRow.appendChild(pBtn);
  }
  container.appendChild(topRow);

  if (groups.length === 0) return;

  const accList = document.createElement("div");
  accList.className = "oem-accordion-list";

  for (const grp of groups) {
    const activeInGroup = grp.fleets.includes(resolvedPill) ? resolvedPill : "";
    const isOpen = expandedOems.has(grp.id);

    const acc = document.createElement("div");
    acc.className = "oem-accordion";

    const headBtn = document.createElement("button");
    headBtn.type = "button";
    headBtn.className = "oem-acc-head";
    const leftSpan = document.createElement("span");
    setNonDanglingText(
      leftSpan,
      activeInGroup ? `${grp.label} (${activeInGroup})` : grp.label
    );
    if (activeInGroup) leftSpan.style.color = "var(--accent-ink)";

    const rightSpan = document.createElement("span");
    setDisclosureChevron(rightSpan, isOpen);
    headBtn.append(leftSpan, rightSpan);

    const body = document.createElement("div");
    body.className = isOpen ? "oem-acc-body" : "oem-acc-body hidden";

    for (const fl of grp.fleets) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className =
        resolvedPill === fl ? "fleet-toggle-chip active" : "fleet-toggle-chip";
      chip.textContent = fl;
      chip.addEventListener("click", () => {
        options.onSelectPill(fl);
      });
      body.appendChild(chip);
    }

    headBtn.addEventListener("click", () => {
      if (expandedOems.has(grp.id)) expandedOems.delete(grp.id);
      else expandedOems.add(grp.id);
      options.onRefresh();
    });

    acc.append(headBtn, body);
    accList.appendChild(acc);
  }

  container.appendChild(accList);
}
