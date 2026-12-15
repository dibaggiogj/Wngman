import { renderStudioDirectoryTab } from "@pages/studio/studio-directory-tab";
import { renderStudioDocumentsTab } from "@pages/studio/studio-docs-tab";
import { renderStudioFleetTab } from "@pages/studio/studio-fleet-tab";
import { renderStudioLotoConfigTab } from "@pages/studio/studio-loto-tab";
import { renderStudioCompanyProfileTab } from "@pages/studio/studio-profile-tab";
import { renderStudioPublishTab } from "@pages/studio/studio-publish-tab";
import {
  getStudioState,
  setStudioActiveTab,
  setStudioVolatileTheme,
  type StudioTabId,
  type StudioThemeMode,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { renderStudioTasksTab } from "@pages/studio/studio-tasks-tab";
import type * as StudioReviewNamespace from "@pages/studio/desktop-studio-review";
import type { MountStudioReviewOptions } from "@pages/studio/desktop-studio-review";
import { ATA_CHAPTERS } from "@shared/config/constants";
import { ALL_KNOWN_FLEETS, sortFleetCodes } from "@shared/config/fleets";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createStatusSilhouette, setButtonIcon } from "@shared/ui/icons";
import { closeAllModals } from "@shared/ui/toast-modal";

type StudioReviewModule = typeof StudioReviewNamespace;
let cachedReviewMod: StudioReviewModule | null = null;
let reviewPrewarmPromise: Promise<StudioReviewModule> | null = null;

export function prewarmStudioReviewWorkbench(): Promise<StudioReviewModule> {
  if (cachedReviewMod) return Promise.resolve(cachedReviewMod);
  if (reviewPrewarmPromise) return reviewPrewarmPromise;
  reviewPrewarmPromise = loadLazyChunk("DESKTOP_STUDIO_REVIEW", () =>
    import("@pages/studio/desktop-studio-review")
  ).then((mod) => {
    cachedReviewMod = mod;
    return mod;
  });
  return reviewPrewarmPromise;
}

export function teardownLazyStudioReviewWorkbench(): void {
  cachedReviewMod?.teardownActiveStudioReviewInspector();
}

export function renderLazyStudioReviewWorkbench(
  options: MountStudioReviewOptions
): void {
  if (cachedReviewMod) {
    cachedReviewMod.mountStudioReviewWorkbench(options);
    return;
  }
  const loading = document.createElement("div");
  loading.className = "studio-g2-note";
  loading.textContent = "LOADING REVIEW WORKBENCH...";
  options.paneHost.appendChild(loading);
  void prewarmStudioReviewWorkbench()
    .then((mod) => {
      if (!options.paneHost.isConnected) return;
      loading.remove();
      mod.mountStudioReviewWorkbench(options);
    })
    .catch(() => {
      loading.textContent = "UNABLE TO LOAD REVIEW WORKBENCH";
    });
}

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
  { id: "review", btnId: "btn-studio-tab-review", label: "REVIEW" },
  { id: "publish", btnId: "btn-studio-tab-publish", label: "PUBLISH" }
];

export function createStudioFolderPlusIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ui-svg-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of [
    "M3 6.5A1.5 1.5 0 0 1 4.5 5h4.3l2.1 2.2h8.6A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-12Z",
    "M12 11v5",
    "M9.5 13.5h5"
  ]) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

export function studioEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  id?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (id) el.id = id;
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function studioBtn(
  label: string,
  className: string,
  onClick: () => void,
  id?: string
): HTMLButtonElement {
  const btn = studioEl("button", className, label, id);
  btn.type = "button";
  btn.addEventListener("click", onClick);
  return btn;
}

export function studioTextInput(
  id: string,
  maxLength: number,
  placeholder: string,
  value = ""
): HTMLInputElement {
  const inp = studioEl("input", undefined, undefined, id);
  inp.type = "text";
  inp.maxLength = maxLength;
  inp.placeholder = placeholder;
  inp.value = value;
  return inp;
}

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

export function findOrphanFleetsForPack(
  pack: StudioWorkspacePack,
  isAllOrGeneral: boolean,
  fleets: readonly string[]
): string[] {
  if (isAllOrGeneral || fleets.length >= ALL_KNOWN_FLEETS.length) return [];
  const operatedSet = new Set(pack.companyProfile.companyFleets);
  return sortFleetCodes(fleets).filter((fl) => !operatedSet.has(fl));
}

export function buildStudioOrphanFleetBadgeEl(
  orphanFleets: readonly string[]
): HTMLElement | null {
  if (orphanFleets.length === 0) return null;
  const badge = document.createElement("span");
  badge.className = "studio-orphan-fleet-badge slashed-nums";
  badge.append(
    createStatusSilhouette("caution"),
    document.createTextNode(
      `${orphanFleets.join(", ")} • NOT IN OPERATED FLEETS`
    )
  );
  return badge;
}

export function buildEmptyOperatedFleetsHintEl(
  btnId: string
): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "studio-empty-fleets-hint";
  const note = document.createElement("span");
  note.className = "studio-g2-note";
  note.textContent = "NO OPERATED FLEETS CONFIGURED — ";
  const jump = document.createElement("button");
  jump.type = "button";
  jump.id = btnId;
  jump.className = "studio-inline-jump-link";
  jump.textContent = "Select operated fleets in COMPANY PROFILE";
  jump.addEventListener("click", () => {
    closeAllModals();
    setStudioActiveTab("company_profile");
  });
  row.append(note, jump);
  return row;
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

/**
 * Flat `G-1` `OPERATED FLEETS` selector (`[ GENERAL (NON-FLEET) ]` on Docs +
 * `[ ALL FLEETS ]` + strictly `companyFleets[]` in canonical order, plus
 * inline `NOT IN OPERATED FLEETS` orphan preservation and empty-profile guard).
 */
export function renderStudioCanonicalFleetsSelector(
  options: StudioFleetSelectorOptions
): void {
  const { hostEl, idPrefix, allowGeneralNonFleet, isGeneralNonFleet } = options;
  hostEl.textContent = "";
  hostEl.className = "studio-fleet-selector";

  const companyFleets = sortFleetCodes(
    getStudioState().pack?.companyProfile.companyFleets ?? []
  );
  const companySet = new Set<string>(companyFleets);
  const rawSelected = sortFleetCodes(options.selectedFleets);

  const isGeneralDoc = allowGeneralNonFleet && isGeneralNonFleet;
  const isAllFleetsActive = allowGeneralNonFleet
    ? !isGeneralDoc && rawSelected.length >= ALL_KNOWN_FLEETS.length
    : isGeneralNonFleet;

  const explicitFleets =
    isGeneralDoc || isAllFleetsActive ? [] : rawSelected;
  const selectedOperatedSet = new Set(
    explicitFleets.filter((fl) => companySet.has(fl))
  );
  const orphanFleets = explicitFleets.filter((fl) => !companySet.has(fl));

  const applyAllFleetsFallback = (): void => {
    if (allowGeneralNonFleet) {
      options.onChange({
        isGeneralNonFleet: false,
        fleets: [...ALL_KNOWN_FLEETS]
      });
    } else {
      options.onChange({ isGeneralNonFleet: true, fleets: [] });
    }
  };

  const chipRow = document.createElement("div");
  chipRow.className = "studio-chip-row";
  chipRow.setAttribute("role", "group");
  chipRow.setAttribute("aria-label", "FLEET EFFECTIVITY");

  if (allowGeneralNonFleet) {
    const genBtn = document.createElement("button");
    genBtn.type = "button";
    genBtn.id = `btn-${idPrefix}-general`;
    genBtn.className = isGeneralDoc
      ? "studio-choice-chip active"
      : "studio-choice-chip";
    genBtn.textContent = "GENERAL (NON-FLEET)";
    genBtn.setAttribute("aria-pressed", String(isGeneralDoc));
    genBtn.addEventListener("click", () => {
      options.onChange({ isGeneralNonFleet: true, fleets: [] });
    });
    chipRow.appendChild(genBtn);
  }

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.id = `btn-${idPrefix}-all-fleets`;
  allBtn.className = isAllFleetsActive
    ? "studio-choice-chip active"
    : "studio-choice-chip";
  allBtn.textContent = "ALL FLEETS";
  allBtn.setAttribute("aria-pressed", String(isAllFleetsActive));
  allBtn.addEventListener("click", applyAllFleetsFallback);
  chipRow.appendChild(allBtn);

  for (const fl of companyFleets) {
    const isChecked = selectedOperatedSet.has(fl);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = isChecked
      ? "studio-choice-chip active slashed-nums"
      : "studio-choice-chip slashed-nums";
    chip.dataset.fleetChip = fl;
    chip.textContent = fl;
    chip.setAttribute("aria-pressed", String(isChecked));
    chip.addEventListener("click", () => {
      const next = new Set(selectedOperatedSet);
      if (next.has(fl)) next.delete(fl);
      else next.add(fl);
      const combined = sortFleetCodes([...Array.from(next), ...orphanFleets]);
      if (combined.length === 0) {
        applyAllFleetsFallback();
        return;
      }
      options.onChange({ isGeneralNonFleet: false, fleets: combined });
    });
    chipRow.appendChild(chip);
  }

  for (const orphanFl of orphanFleets) {
    const orphanChip = document.createElement("button");
    orphanChip.type = "button";
    orphanChip.className =
      "studio-choice-chip is-orphan-fleet active slashed-nums";
    orphanChip.dataset.orphanFleet = orphanFl;
    orphanChip.setAttribute("aria-pressed", "true");
    orphanChip.title = "NOT IN OPERATED FLEETS — CLICK TO CLEAR";
    orphanChip.append(
      createStatusSilhouette("caution"),
      document.createTextNode(`${orphanFl} • NOT IN OPERATED FLEETS ✕`)
    );
    orphanChip.addEventListener("click", () => {
      const remaining = explicitFleets.filter((x) => x !== orphanFl);
      if (remaining.length === 0) {
        applyAllFleetsFallback();
        return;
      }
      options.onChange({
        isGeneralNonFleet: false,
        fleets: sortFleetCodes(remaining)
      });
    });
    chipRow.appendChild(orphanChip);
  }

  hostEl.appendChild(chipRow);

  if (companyFleets.length === 0) {
    hostEl.appendChild(
      buildEmptyOperatedFleetsHintEl(`btn-${idPrefix}-jump-company-profile`)
    );
  }
}

export function renderActiveStudioTabPane(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  activeTab: StudioTabId
): void {
  if (activeTab !== "review") {
    teardownLazyStudioReviewWorkbench();
  }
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
  if (activeTab === "review") {
    renderLazyStudioReviewWorkbench({
      paneHost,
      auditMode: false,
      pack,
      statReadout
    });
    return;
  }
  renderStudioPublishTab(paneHost, pack, statReadout);
}
