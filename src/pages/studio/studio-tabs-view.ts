import { copyStudioDiagnosticsToClipboard } from "@pages/studio/studio-diagnostics";
import { renderStudioDirectoryTab } from "@pages/studio/studio-directory-tab";
import { renderStudioDocumentsTab } from "@pages/studio/studio-docs-tab";
import { renderStudioFleetTab } from "@pages/studio/studio-fleet-tab";
import { renderStudioLotoConfigTab } from "@pages/studio/studio-loto-tab";
import { renderStudioPackageTab } from "@pages/studio/studio-package-tab";
import { renderStudioCompanyProfileTab } from "@pages/studio/studio-profile-tab";
import {
  getStudioRoleLockReason,
  getStudioState,
  isStudioRoleLocked,
  setStudioActiveRole,
  setStudioActiveTab,
  setStudioVolatileTheme,
  type StudioRoleId,
  type StudioTabId,
  type StudioThemeMode,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { renderStudioTasksTab } from "@pages/studio/studio-tasks-tab";
import { renderStudioWeatherAlertsTab } from "@pages/studio/studio-weather-alerts-tab";
import type * as StudioReviewNamespace from "@pages/studio/desktop-studio-review";
import type { MountStudioReviewOptions } from "@pages/studio/desktop-studio-review";
import { ATA_CHAPTERS } from "@shared/config/constants";
import { ALL_KNOWN_FLEETS, sortFleetCodes } from "@shared/config/fleets";
import { loadLazyChunk } from "@shared/lib/lazy-chunk";
import { createStatusSilhouette, setButtonIcon } from "@shared/ui/icons";
import {
  closeAllModals,
  openCustomModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";
import { setNonDanglingText } from "@shared/ui/two-display-text";

type StudioReviewModule = typeof StudioReviewNamespace;
let cachedReviewMod: StudioReviewModule | null = null;
let reviewPrewarmPromise: Promise<StudioReviewModule> | null = null;

export function prewarmStudioReviewWorkbench(): Promise<StudioReviewModule> {
  if (cachedReviewMod) return Promise.resolve(cachedReviewMod);
  if (reviewPrewarmPromise) return reviewPrewarmPromise;
  reviewPrewarmPromise = loadLazyChunk(
    "DESKTOP_STUDIO_REVIEW",
    () => import("@pages/studio/desktop-studio-review")
  ).then((mod) => {
    cachedReviewMod = mod;
    return mod;
  });
  return reviewPrewarmPromise;
}

export function teardownLazyStudioReviewWorkbench(): void {
  cachedReviewMod?.teardownActiveStudioReviewInspector();
}

export function renderLazyStudioReviewWorkbench(options: MountStudioReviewOptions): void {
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

export const STUDIO_ROLES: readonly {
  readonly id: StudioRoleId;
  readonly btnId: string;
  readonly label: string;
}[] = [
  { id: "create", btnId: "btn-studio-role-create", label: "CREATE" },
  { id: "audit", btnId: "btn-studio-role-audit", label: "AUDIT" },
  { id: "publish", btnId: "btn-studio-role-publish", label: "PUBLISH" }
];

export const STUDIO_TABS: readonly {
  readonly id: StudioTabId;
  readonly btnId: string;
  readonly label: string;
}[] = [
  { id: "company_profile", btnId: "btn-studio-tab-company-profile", label: "COMPANY PROFILE" },
  { id: "fleet", btnId: "btn-studio-tab-fleet", label: "FLEET" },
  { id: "documents", btnId: "btn-studio-tab-documents", label: "DOCUMENTS" },
  { id: "tasks", btnId: "btn-studio-tab-tasks", label: "TASKS" },
  { id: "loto", btnId: "btn-studio-tab-loto", label: "LOTO CONFIG" },
  { id: "phone_links", btnId: "btn-studio-tab-phone-links", label: "PHONE & LINKS" },
  { id: "weather_alerts", btnId: "btn-studio-tab-weather-alerts", label: "WEATHER ALERTS" },
  { id: "package", btnId: "btn-studio-tab-package", label: "PACKAGE" }
];

const STUDIO_GUIDE_PREVIEW_STEPS: readonly string[] = [
  "CREATE: Open a shared company folder, load an existing Master Pack .zip, or start a new pack across Company Profile, Fleet, Documents, Tasks, LOTO Config, Phone & Links, Weather Alerts, and Package in volatile memory.",
  "AUDIT: Step through every added, modified, or retired item in the split-pane QA workbench and sign off via Complete Audit to embed a tamper-evident canonical SHA-256 approval digest.",
  "PUBLISH: Verify the QA-approved .zip integrity in volatile memory and print or save a 1- or 2-step Breakroom Onboarding Flyer."
];

export function openStudioGuidePreviewModal(): void {
  openCustomModal({
    id: "modal_studio_guide_preview",
    title: "DOWNLOCK STUDIO GUIDE",
    size: "md",
    closeOnBackdrop: true,
    render: (bodyEl, handle) => {
      const notice = document.createElement("p");
      notice.className = "studio-prose-sub";
      setNonDanglingText(
        notice,
        "The full interactive DownLock Studio Guide with chapter navigation and interactive workbench schematics is coming soon."
      );
      const list = document.createElement("div");
      list.className = "guide-steps-list";
      STUDIO_GUIDE_PREVIEW_STEPS.forEach((stepText, idx) => {
        const row = document.createElement("div");
        row.className = "guide-step";
        const num = studioEl("span", "guide-step-num", String(idx + 1));
        const copy = document.createElement("span");
        setNonDanglingText(copy, stepText);
        row.append(num, copy);
        list.appendChild(row);
      });
      const actions = studioEl("div", "modal-actions");
      actions.appendChild(
        studioBtn("CLOSE", "btn-secondary", handle.close, "btn-studio-guide-close")
      );
      bodyEl.append(notice, list, actions);
    }
  });
}

export function buildStudioCopyDiagnosticsButtonEl(): HTMLButtonElement {
  return studioBtn(
    "COPY DIAGNOSTICS",
    "btn-secondary",
    () => {
      void copyStudioDiagnosticsToClipboard().then((res) => {
        if (res.ok) {
          showToast("STUDIO DIAGNOSTICS COPIED", "success");
          return;
        }
        openCustomModal({
          id: "modal_studio_diagnostics_report",
          title: "STUDIO DIAGNOSTICS",
          size: "md",
          closeOnBackdrop: true,
          render: (bodyEl, handle) => {
            const pre = studioEl("pre", "doc-card-pre", res.report);
            const actions = studioEl("div", "modal-actions");
            actions.appendChild(
              studioBtn("CLOSE", "btn-secondary", handle.close, "btn-studio-diag-close")
            );
            bodyEl.append(pre, actions);
          }
        });
      });
    },
    "btn-studio-copy-diagnostics"
  );
}

export function buildStudioGuideButtonEl(): HTMLButtonElement {
  const btn = studioBtn("", "btn-help-q", openStudioGuidePreviewModal, "btn-studio-guide");
  setButtonIcon(btn, "helpQuestion", "DOWNLOCK STUDIO GUIDE");
  return btn;
}

export function buildStudioRolesBarEl(activeRole: StudioRoleId): HTMLElement {
  const rolesBar = studioEl("nav", "studio-roles-bar", undefined, "studio-roles-bar");
  rolesBar.setAttribute("aria-label", "STUDIO ROLES");
  for (const role of STUDIO_ROLES) {
    const locked = isStudioRoleLocked(role.id);
    const isActive = activeRole === role.id;
    const btn = studioBtn(
      role.label,
      isActive ? "studio-role-btn active" : "studio-role-btn",
      () => {
        if (isStudioRoleLocked(role.id)) {
          showToast(getStudioRoleLockReason(role.id), "info", TOAST_NOTICE_MS);
          return;
        }
        if (role.id !== "audit") teardownLazyStudioReviewWorkbench();
        setStudioActiveRole(role.id);
      },
      role.btnId
    );
    btn.setAttribute("aria-selected", String(isActive));
    if (locked) {
      btn.setAttribute("aria-disabled", "true");
      btn.title = getStudioRoleLockReason(role.id);
    }
    rolesBar.appendChild(btn);
  }
  return rolesBar;
}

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
  const wrap = studioEl("div", "studio-theme-switch");
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "STUDIO THEME");
  for (const mode of ["dark", "light", "stealth"] as const) {
    const btn = studioBtn(
      mode.toUpperCase(),
      activeTheme === mode ? "studio-theme-btn active" : "studio-theme-btn",
      () => setStudioVolatileTheme(mode),
      `btn-studio-theme-${mode}`
    );
    btn.setAttribute("aria-pressed", String(activeTheme === mode));
    wrap.appendChild(btn);
  }
  return wrap;
}

export function buildStudioLabeledField<T extends HTMLElement>(
  labelText: string,
  controlId: string,
  control: T
): HTMLDivElement {
  const wrap = studioEl("div", "field-group");
  const lbl = studioEl("label", undefined, labelText);
  lbl.htmlFor = controlId;
  wrap.append(lbl, control);
  return wrap;
}

export function buildStudioAtaSelect(id: string, currentAta: string): HTMLSelectElement {
  const select = studioEl("select", undefined, undefined, id);
  const cleanCurrent = currentAta.trim().toUpperCase() || "GENERAL";
  const chapters = ATA_CHAPTERS.includes(cleanCurrent)
    ? ATA_CHAPTERS
    : [cleanCurrent, ...ATA_CHAPTERS];
  for (const ch of chapters) {
    select.appendChild(Object.assign(studioEl("option", undefined, ch), { value: ch }));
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
  const wrap = studioEl("div", "studio-reorder-slots");
  const makeDirBtn = (dir: -1 | 1, boundary: boolean): HTMLButtonElement => {
    const btn = studioBtn(
      "",
      boundary ? "btn-secondary btn-icon-sq is-boundary-hidden" : "btn-secondary btn-icon-sq",
      () => options.onMove(dir),
      options.idPrefix ? `${options.idPrefix}-${dir === -1 ? "up" : "down"}` : undefined
    );
    setButtonIcon(
      btn,
      dir === -1 ? "chevronUp" : "chevronDown",
      `MOVE ${options.itemLabel} ${dir === -1 ? "UP" : "DOWN"}`
    );
    if (boundary) {
      btn.disabled = true;
      btn.tabIndex = -1;
      btn.setAttribute("aria-hidden", "true");
    }
    return btn;
  };
  wrap.append(
    makeDirBtn(-1, options.index === 0),
    makeDirBtn(1, options.index >= options.total - 1)
  );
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

export function buildStudioOrphanFleetBadgeEl(orphanFleets: readonly string[]): HTMLElement | null {
  if (orphanFleets.length === 0) return null;
  const badge = studioEl("span", "studio-orphan-fleet-badge slashed-nums");
  badge.append(
    createStatusSilhouette("caution"),
    document.createTextNode(`${orphanFleets.join(", ")} • NOT IN OPERATED FLEETS`)
  );
  return badge;
}

export function buildEmptyOperatedFleetsHintEl(btnId: string): HTMLDivElement {
  const row = studioEl("div", "studio-empty-fleets-hint");
  row.append(
    studioEl("span", "studio-g2-note", "NO OPERATED FLEETS CONFIGURED — "),
    studioBtn(
      "Select operated fleets in COMPANY PROFILE",
      "studio-inline-jump-link",
      () => {
        closeAllModals();
        setStudioActiveTab("company_profile");
      },
      btnId
    )
  );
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

export function renderStudioCanonicalFleetsSelector(options: StudioFleetSelectorOptions): void {
  const { hostEl, idPrefix, allowGeneralNonFleet, isGeneralNonFleet } = options;
  hostEl.textContent = "";
  hostEl.className = "studio-fleet-selector";

  const companyFleets = sortFleetCodes(getStudioState().pack?.companyProfile.companyFleets ?? []);
  const companySet = new Set<string>(companyFleets);
  const rawSelected = sortFleetCodes(options.selectedFleets);

  const isGeneralDoc = allowGeneralNonFleet && isGeneralNonFleet;
  const isAllFleetsActive = allowGeneralNonFleet
    ? !isGeneralDoc && rawSelected.length >= ALL_KNOWN_FLEETS.length
    : isGeneralNonFleet;

  const explicitFleets = isGeneralDoc || isAllFleetsActive ? [] : rawSelected;
  const selectedOperatedSet = new Set(explicitFleets.filter((fl) => companySet.has(fl)));
  const orphanFleets = explicitFleets.filter((fl) => !companySet.has(fl));

  const applyAllFleetsFallback = (): void => {
    if (allowGeneralNonFleet) {
      options.onChange({ isGeneralNonFleet: false, fleets: [...ALL_KNOWN_FLEETS] });
    } else {
      options.onChange({ isGeneralNonFleet: true, fleets: [] });
    }
  };

  const chipRow = studioEl("div", "studio-chip-row");
  chipRow.setAttribute("role", "group");
  chipRow.setAttribute("aria-label", "FLEET EFFECTIVITY");

  if (allowGeneralNonFleet) {
    const genBtn = studioBtn(
      "GENERAL (NON-FLEET)",
      isGeneralDoc ? "studio-choice-chip active" : "studio-choice-chip",
      () => options.onChange({ isGeneralNonFleet: true, fleets: [] }),
      `btn-${idPrefix}-general`
    );
    genBtn.setAttribute("aria-pressed", String(isGeneralDoc));
    chipRow.appendChild(genBtn);
  }

  const allBtn = studioBtn(
    "ALL FLEETS",
    isAllFleetsActive ? "studio-choice-chip active" : "studio-choice-chip",
    applyAllFleetsFallback,
    `btn-${idPrefix}-all-fleets`
  );
  allBtn.setAttribute("aria-pressed", String(isAllFleetsActive));
  chipRow.appendChild(allBtn);

  for (const fl of companyFleets) {
    const isChecked = selectedOperatedSet.has(fl);
    const chip = studioBtn(
      fl,
      isChecked ? "studio-choice-chip active slashed-nums" : "studio-choice-chip slashed-nums",
      () => {
        const next = new Set(selectedOperatedSet);
        if (next.has(fl)) next.delete(fl);
        else next.add(fl);
        const combined = sortFleetCodes([...Array.from(next), ...orphanFleets]);
        if (combined.length === 0) {
          applyAllFleetsFallback();
          return;
        }
        options.onChange({ isGeneralNonFleet: false, fleets: combined });
      }
    );
    chip.dataset.fleetChip = fl;
    chip.setAttribute("aria-pressed", String(isChecked));
    chipRow.appendChild(chip);
  }

  for (const orphanFl of orphanFleets) {
    const orphanChip = studioBtn(
      "",
      "studio-choice-chip is-orphan-fleet active slashed-nums",
      () => {
        const remaining = explicitFleets.filter((x) => x !== orphanFl);
        if (remaining.length === 0) {
          applyAllFleetsFallback();
          return;
        }
        options.onChange({ isGeneralNonFleet: false, fleets: sortFleetCodes(remaining) });
      }
    );
    orphanChip.dataset.orphanFleet = orphanFl;
    orphanChip.setAttribute("aria-pressed", "true");
    orphanChip.title = "NOT IN OPERATED FLEETS — CLICK TO CLEAR";
    orphanChip.append(
      createStatusSilhouette("caution"),
      document.createTextNode(`${orphanFl} • NOT IN OPERATED FLEETS ✕`)
    );
    chipRow.appendChild(orphanChip);
  }

  hostEl.appendChild(chipRow);
  if (companyFleets.length === 0) {
    hostEl.appendChild(buildEmptyOperatedFleetsHintEl(`btn-${idPrefix}-jump-company-profile`));
  }
}

export function renderActiveStudioTabPane(
  paneHost: HTMLElement,
  pack: StudioWorkspacePack,
  activeTab: StudioTabId
): void {
  teardownLazyStudioReviewWorkbench();
  paneHost.textContent = "";
  const statStrip = studioEl("div", "studio-stat-strip");
  const statReadout = studioEl("div", "studio-stat-readout");
  statStrip.appendChild(statReadout);
  paneHost.appendChild(statStrip);

  if (activeTab === "company_profile")
    return void renderStudioCompanyProfileTab(paneHost, pack, statReadout);
  if (activeTab === "fleet") return void renderStudioFleetTab(paneHost, pack, statReadout);
  if (activeTab === "documents") return void renderStudioDocumentsTab(paneHost, pack, statReadout);
  if (activeTab === "tasks") return void renderStudioTasksTab(paneHost, pack, statReadout);
  if (activeTab === "loto")
    return void renderStudioLotoConfigTab(paneHost, pack, statStrip, statReadout);
  if (activeTab === "phone_links")
    return void renderStudioDirectoryTab(paneHost, pack, statReadout);
  if (activeTab === "weather_alerts")
    return void renderStudioWeatherAlertsTab(paneHost, pack, statReadout);
  renderStudioPackageTab(paneHost, pack, statReadout);
}
