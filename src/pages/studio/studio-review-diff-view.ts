import type {
  StudioComparablePackSnapshot,
  StudioComputedReviewDiff,
  StudioReviewDiffItem
} from "@pages/studio/studio-diff-engine";
import {
  appendAlignedOrderedSection,
  appendSplitChipSetRow,
  appendSplitFieldRow,
  renderStudioReviewDocBody,
  renderStudioReviewTaskBody
} from "@pages/studio/studio-review-doc-task-view";
import { formatStudioReviewSectionLabel } from "@pages/studio/studio-review-print";
import {
  isStudioReviewItemReviewed,
  setStudioActiveTab,
  toggleStudioReviewItemReviewed,
  updateStudioSelection,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { getCarrierOptionByCode } from "@shared/config/carriers";
import { createStatusSilhouette } from "@shared/ui/icons";

function focusStudioItemFromDiff(pack: StudioWorkspacePack, itemId: string): void {
  const [prefix, rawKey = ""] = itemId.split(":", 2);
  let sel = "";
  if (prefix === "profile") {
    setStudioActiveTab("company_profile");
    sel = rawKey === "etops" || rawKey === "etops_ata" ? "#btn-studio-profile-etops-enabled" : "#inp-studio-profile-pack-name";
  } else if (prefix === "fleet" && rawKey === "etops_ata") {
    updateStudioSelection({ fleetSubTab: "etops" }, true);
    setStudioActiveTab("fleet");
    sel = "#btn-studio-fleet-subtab-etops";
  } else if (prefix === "folder") {
    const fld = pack.folders.find((f) => f.packItemId === rawKey);
    updateStudioSelection({ selectedFolderId: fld?.id ?? null }, true);
    setStudioActiveTab("documents");
  } else if (prefix === "doc") {
    const doc = pack.documents.find((d) => d.packItemId === rawKey);
    updateStudioSelection({ selectedFolderId: doc?.folderId ?? null, selectedDocId: doc?.packItemId ?? rawKey }, true);
    setStudioActiveTab("documents");
    sel = `[data-doc-id="${rawKey}"]`;
  } else if (prefix === "task") {
    updateStudioSelection({ selectedTaskId: rawKey }, true);
    setStudioActiveTab("tasks");
    sel = `[data-task-id="${rawKey}"]`;
  } else if (prefix === "tail") {
    updateStudioSelection({ fleetSubTab: "roster", fleetRosterSearch: rawKey, fleetRosterFleetFilter: "ALL", fleetRosterEtopsOnly: false }, true);
    setStudioActiveTab("fleet");
    sel = `[data-roster-tail="${rawKey}"]`;
  } else if (prefix === "loto" || prefix === "ltype" || prefix === "lfield" || prefix === "ldoor") {
    setStudioActiveTab("loto");
    sel = prefix === "ldoor" ? `[data-custom-door-id="${rawKey}"]` : prefix === "ltype" ? `[data-custom-type-id="${rawKey}"]` : "#btn-studio-cb-fmt-oem";
  } else if (prefix === "dir" && rawKey === "config") {
    updateStudioSelection({ directorySubTab: "config" }, true);
    setStudioActiveTab("phone_links");
    sel = "#inp-studio-new-station";
  } else if (prefix === "phone" || prefix === "link") {
    updateStudioSelection({ directorySubTab: prefix === "phone" ? "phone" : "links", directoryStationFilter: "ALL", directoryCategoryFilter: "ALL" }, true);
    setStudioActiveTab("phone_links");
    sel = prefix === "phone" ? `[data-phone-id="${rawKey}"] button` : `[data-link-id="${rawKey}"] button`;
  }
  if (sel && typeof window !== "undefined") {
    window.setTimeout(() => {
      const target = document.querySelector<HTMLElement>(sel);
      target?.scrollIntoView?.({ block: "nearest" });
      target?.focus?.({ preventScroll: true });
    }, 0);
  }
}

export type StudioInspectorFieldsMode = "all" | "changed";

let activeInspectorFieldsMode: StudioInspectorFieldsMode = "all";

export function resetStudioReviewInspectorFieldsMode(): void {
  activeInspectorFieldsMode = "all";
}

export interface RenderStudioReviewInspectorOptions {
  readonly hostEl: HTMLElement;
  readonly item: StudioReviewDiffItem;
  readonly diff: StudioComputedReviewDiff;
  readonly baselineSnap: StudioComparablePackSnapshot | null;
  readonly proposedSnap: StudioComparablePackSnapshot;
  readonly auditMode: boolean;
  readonly pack: StudioWorkspacePack | null;
  readonly onBeforeNavigateOut: () => void;
  readonly registerBinaryTeardown: (fn: (() => void) | null) => void;
}

function formatCarrierReadout(code: string | null): string {
  if (!code) return "NONE (ALL CARRIERS)";
  return getCarrierOptionByCode(code)?.label ?? code;
}

function renderAlignedCategoriesAndStations(params: {
  readonly host: HTMLElement;
  readonly baselineSnap: StudioComparablePackSnapshot | null;
  readonly proposedSnap: StudioComparablePackSnapshot;
  readonly changedOnly: boolean;
}): number {
  const { host, baselineSnap, proposedSnap, changedOnly } = params;
  let count = appendAlignedOrderedSection({
    host,
    groupTitle: "COMPANY CATEGORIES",
    leftExists: Boolean(baselineSnap),
    rightExists: true,
    leftItems: baselineSnap ? baselineSnap.categories : [],
    rightItems: proposedSnap.categories,
    changedOnly,
    exactKeyFn: (c) => c,
    pairIdentityFn: () => true,
    formatItem: (c) => c,
    rowPrefix: "CATEGORY"
  });

  const leftStations = new Set(baselineSnap ? baselineSnap.stations : []);
  const rightStations = new Set(proposedSnap.stations);
  const allStations = Array.from(new Set([...leftStations, ...rightStations])).sort((a, b) =>
    a.localeCompare(b)
  );

  const stWrap = studioEl("div", "studio-detail-pane");
  let stRows = 0;
  if (allStations.length === 0) {
    if (
      !changedOnly &&
      appendSplitFieldRow({
        host: stWrap,
        label: "STATIONS",
        leftValue: baselineSnap ? "NONE" : null,
        rightValue: "NONE",
        changedOnly
      })
    ) {
      stRows += 1;
    }
  } else {
    for (const code of allStations) {
      if (
        appendSplitFieldRow({
          host: stWrap,
          label: `STATION ${code}`,
          leftValue: leftStations.has(code) ? code : null,
          rightValue: rightStations.has(code) ? code : null,
          changedOnly,
          numeric: true
        })
      ) {
        stRows += 1;
      }
    }
  }
  if (stRows > 0) {
    host.appendChild(studioEl("h4", "studio-review-group-title", "COMPANY STATIONS"));
    while (stWrap.firstChild) host.appendChild(stWrap.firstChild);
    count += stRows;
  }
  return count;
}

export function renderStudioReviewEntityInspector(
  options: RenderStudioReviewInspectorOptions
): void {
  const {
    hostEl,
    item,
    diff,
    baselineSnap,
    proposedSnap,
    auditMode,
    pack,
    onBeforeNavigateOut,
    registerBinaryTeardown
  } = options;
  hostEl.textContent = "";

  const changedOnly = activeInspectorFieldsMode === "changed";
  const showItemEtops =
    proposedSnap.etopsMode === "by_tail" &&
    (!baselineSnap || baselineSnap.etopsMode === "by_tail");

  const leftColLabel = baselineSnap
    ? `ORIGINAL — BASELINE (V${baselineSnap.version.toUpperCase()})`
    : "ORIGINAL — BASELINE (INITIAL RELEASE)";
  const rightColLabel = `PROPOSED — REVISED (V${proposedSnap.version.toUpperCase()})`;

  const head = studioEl("div", "studio-review-inspector-head");
  const top = studioEl("div", "studio-review-inspector-top");
  const titleCol = studioEl("div", "studio-review-inspector-title-col");
  const eyebrow = studioEl(
    "span",
    "studio-stat-readout",
    formatStudioReviewSectionLabel(item.section, diff.etopsEnabledAnywhere)
  );
  const titleRow = studioEl("div", "studio-review-inspector-title-row");
  const sym = studioEl(
    "span",
    `studio-review-sym is-${item.change}`,
    item.change === "added"
      ? "+ ADDED"
      : item.change === "modified"
        ? "~ MODIFIED"
        : "- RETIRED"
  );
  titleRow.append(
    sym,
    studioEl("h3", "studio-review-inspector-title", item.title)
  );
  if (diff.etopsEnabledAnywhere && item.etopsChanged) {
    const etopsBadge = studioEl(
      "span",
      "studio-review-etops-pill",
      undefined,
      "studio-review-inspector-etops-badge"
    );
    etopsBadge.append(
      createStatusSilhouette("caution"),
      document.createTextNode("ETOPS CHANGE")
    );
    titleRow.appendChild(etopsBadge);
  }
  titleCol.append(eyebrow, titleRow);

  const ctrls = studioEl("div", "studio-inline-actions");
  const fieldsToggle = studioEl(
    "div",
    "studio-review-filter-bar",
    undefined,
    "studio-review-fields-toggle"
  );
  fieldsToggle.setAttribute("role", "group");
  fieldsToggle.setAttribute("aria-label", "FIELD DISPLAY FILTER");

  const setFieldsMode = (nextMode: StudioInspectorFieldsMode): void => {
    if (activeInspectorFieldsMode === nextMode) return;
    onBeforeNavigateOut();
    activeInspectorFieldsMode = nextMode;
    renderStudioReviewEntityInspector(options);
  };

  const allFieldsBtn = studioBtn(
    "ALL FIELDS",
    !changedOnly
      ? "studio-review-filter-chip active"
      : "studio-review-filter-chip",
    () => setFieldsMode("all"),
    "btn-studio-review-fields-all"
  );
  const changedFieldsBtn = studioBtn(
    "CHANGED ONLY",
    changedOnly
      ? "studio-review-filter-chip active"
      : "studio-review-filter-chip",
    () => setFieldsMode("changed"),
    "btn-studio-review-fields-changed"
  );
  fieldsToggle.append(allFieldsBtn, changedFieldsBtn);
  ctrls.appendChild(fieldsToggle);

  const reviewed = isStudioReviewItemReviewed(
    item.id,
    item.reviewFingerprint,
    auditMode
  );
  const markBtn = studioBtn(
    "",
    reviewed ? "btn-success btn-with-icon" : "btn-secondary btn-with-icon",
    () => {
      toggleStudioReviewItemReviewed(item.id, item.reviewFingerprint, auditMode);
    },
    "btn-studio-review-inspector-mark"
  );
  if (reviewed) {
    markBtn.append(
      createStatusSilhouette("verified"),
      document.createTextNode("REVIEWED")
    );
  } else {
    markBtn.textContent = "MARK REVIEWED";
  }
  ctrls.appendChild(markBtn);

  if (!auditMode && pack && item.change !== "retired") {
    ctrls.appendChild(
      studioBtn(
        "OPEN IN TAB",
        "btn-secondary",
        () => {
          onBeforeNavigateOut();
          focusStudioItemFromDiff(pack, item.jumpId);
        },
        "btn-studio-review-open-in-tab"
      )
    );
  }

  top.append(titleCol, ctrls);
  head.appendChild(top);

  if (item.change === "retired") {
    const retiredBanner = studioEl(
      "div",
      "studio-review-retired-banner",
      undefined,
      "studio-review-retired-callout"
    );
    retiredBanner.append(
      createStatusSilhouette("warning"),
      document.createTextNode(
        "RETIRED — RE-IMPORTING THIS PACK RETIRES THIS COMPANY ITEM ON MECHANIC IPADS (PERSONAL ITEMS REMAIN UNTOUCHED)."
      )
    );
    head.appendChild(retiredBanner);
  }
  hostEl.appendChild(head);

  const colsHead = studioEl(
    "div",
    "studio-review-split-cols-head",
    undefined,
    "studio-review-split-cols-head"
  );
  colsHead.append(
    studioEl("div", "studio-review-col-head-cell slashed-nums", leftColLabel),
    studioEl("div", "studio-review-col-head-cell slashed-nums", rightColLabel)
  );
  hostEl.appendChild(colsHead);

  const bodyHost = studioEl("div", "studio-detail-pane", undefined, "studio-review-split-body");
  let visibleRows = 0;
  const field = (
    label: string,
    leftValue: string | null,
    rightValue: string | null,
    numeric = false,
    compareLeft?: string | null,
    compareRight?: string | null
  ): void => {
    if (
      appendSplitFieldRow({
        host: bodyHost,
        label,
        leftValue,
        rightValue,
        changedOnly,
        ...(numeric ? { numeric: true } : {}),
        ...(compareLeft !== undefined ? { compareLeft } : {}),
        ...(compareRight !== undefined ? { compareRight } : {})
      })
    ) {
      visibleRows += 1;
    }
  };
  const chips = (
    label: string,
    leftChips: readonly string[] | null,
    rightChips: readonly string[] | null,
    emptyLabel?: string
  ): void => {
    if (
      appendSplitChipSetRow({
        host: bodyHost,
        label,
        leftChips,
        rightChips,
        changedOnly,
        ...(emptyLabel ? { emptyLabel } : {})
      })
    ) {
      visibleRows += 1;
    }
  };

  switch (item.entityKind) {
    case "company_profile": {
      field("PACK NAME", baselineSnap ? baselineSnap.packName || "UNTITLED" : null, proposedSnap.packName || "UNTITLED");
      field("PACK ID", baselineSnap ? baselineSnap.packId : null, proposedSnap.packId, true);
      field("VERSION", baselineSnap ? `V${baselineSnap.version.toUpperCase()}` : null, `V${proposedSnap.version.toUpperCase()}`, true);
      chips("OPERATED FLEETS", baselineSnap ? baselineSnap.companyFleets : null, proposedSnap.companyFleets, "NONE SELECTED");
      field(
        "CARRIER FILTER",
        baselineSnap ? formatCarrierReadout(baselineSnap.carrierFilter) : null,
        formatCarrierReadout(proposedSnap.carrierFilter),
        false,
        baselineSnap ? (baselineSnap.carrierFilter ?? "") : null,
        proposedSnap.carrierFilter ?? ""
      );
      field("PACK DOWNLOAD URL", baselineSnap ? (baselineSnap.packDownloadUrl ?? "NONE") : null, proposedSnap.packDownloadUrl ?? "NONE");
      if (diff.etopsEnabledAnywhere) {
        field(
          "ETOPS CONFIGURATION",
          baselineSnap ? (baselineSnap.etopsMode === "by_tail" ? "ETOPS ENABLED (BY TAIL)" : "ETOPS DISABLED") : null,
          proposedSnap.etopsMode === "by_tail" ? "ETOPS ENABLED (BY TAIL)" : "ETOPS DISABLED"
        );
      }
      break;
    }

    case "tail": {
      const l = baselineSnap?.rosterMap.get(item.entityKey) ?? null;
      const r = proposedSnap.rosterMap.get(item.entityKey) ?? null;
      field("TAIL NUMBER", l?.tail ?? null, r?.tail ?? null, true);
      field("NOSE #", l ? (l.nose || "NONE") : null, r ? (r.nose || "NONE") : null, true);
      field("FLEET TYPE", l?.fleet ?? null, r?.fleet ?? null, true);
      if (showItemEtops) {
        field("ETOPS STATUS", l ? (l.etops ? "ETOPS QUALIFIED" : "NON-ETOPS") : null, r ? (r.etops ? "ETOPS QUALIFIED" : "NON-ETOPS") : null);
      }
      break;
    }

    case "etops_ata": {
      const leftSet = new Set(baselineSnap?.etopsAtaChapters ?? []);
      const rightSet = new Set(proposedSnap.etopsAtaChapters);
      for (const ch of Array.from(new Set([...leftSet, ...rightSet])).sort((a, b) => a.localeCompare(b))) {
        field(`ATA ${ch}`, leftSet.has(ch) ? `ATA ${ch} — ETOPS SIGNIFICANT` : null, rightSet.has(ch) ? `ATA ${ch} — ETOPS SIGNIFICANT` : null, true);
      }
      break;
    }

    case "folder": {
      const l = baselineSnap?.foldersMap.get(item.entityKey) ?? null;
      const r = proposedSnap.foldersMap.get(item.entityKey) ?? null;
      field("FOLDER NAME", l?.name ?? null, r?.name ?? null);
      field("FOLDER TRAIL", l?.trail ?? null, r?.trail ?? null);
      break;
    }

    case "doc": {
      visibleRows += renderStudioReviewDocBody({
        host: bodyHost,
        leftDoc: baselineSnap?.docsMap.get(item.entityKey) ?? null,
        rightDoc: proposedSnap.docsMap.get(item.entityKey) ?? null,
        showItemEtops,
        changedOnly,
        baselineSnap,
        proposedSnap,
        leftColLabel,
        rightColLabel,
        registerBinaryTeardown
      });
      break;
    }

    case "task": {
      visibleRows += renderStudioReviewTaskBody({
        host: bodyHost,
        leftTask: baselineSnap?.tasksMap.get(item.entityKey) ?? null,
        rightTask: proposedSnap.tasksMap.get(item.entityKey) ?? null,
        showItemEtops,
        changedOnly
      });
      break;
    }

    case "loto_cb_fmt": {
      const fmtLabel = (m: "oem" | "generic"): string => (m === "oem" ? "OEM PANEL / ROW / COL" : "GENERIC LOCATION");
      field("CIRCUIT BREAKER DISPLAY MODE", baselineSnap ? fmtLabel(baselineSnap.cbFormatMode) : null, fmtLabel(proposedSnap.cbFormatMode));
      break;
    }

    case "loto_type": {
      const l = baselineSnap?.lotoTypesMap.get(item.entityKey) ?? null;
      const r = proposedSnap.lotoTypesMap.get(item.entityKey) ?? null;
      field("ACTION TYPE LABEL", l?.label ?? null, r?.label ?? null);
      field("CATEGORY", l ? l.category.toUpperCase() : null, r ? r.category.toUpperCase() : null);
      break;
    }

    case "loto_field": {
      const l = baselineSnap?.lotoFieldsMap.get(item.entityKey) ?? null;
      const r = proposedSnap.lotoFieldsMap.get(item.entityKey) ?? null;
      field("CUSTOM FIELD LABEL", l?.label ?? null, r?.label ?? null);
      field("PLACEHOLDER", l?.placeholder ?? null, r?.placeholder ?? null);
      break;
    }

    case "loto_door": {
      const l = baselineSnap?.lotoDoorsMap.get(item.entityKey) ?? null;
      const r = proposedSnap.lotoDoorsMap.get(item.entityKey) ?? null;
      const eff = (d: typeof l): readonly string[] | null =>
        !d ? null : d.allFleets || d.fleets.length === 0 ? ["ALL FLEETS"] : d.fleets;
      field("DOOR / PANEL LABEL", l?.label ?? null, r?.label ?? null);
      chips("FLEET EFFECTIVITY", eff(l), eff(r));
      break;
    }

    case "phone": {
      const l = baselineSnap?.phonesMap.get(item.entityKey) ?? null;
      const r = proposedSnap.phonesMap.get(item.entityKey) ?? null;
      field("CONTACT NAME", l?.name ?? null, r?.name ?? null);
      field("PHONE NUMBER", l?.number ?? null, r?.number ?? null, true);
      field("CATEGORY", l?.category ?? null, r?.category ?? null);
      chips("STATIONS", l ? l.stations : null, r ? r.stations : null);
      field("DESCRIPTION", l ? (l.description || "NONE") : null, r ? (r.description || "NONE") : null);
      break;
    }

    case "link": {
      const l = baselineSnap?.linksMap.get(item.entityKey) ?? null;
      const r = proposedSnap.linksMap.get(item.entityKey) ?? null;
      field("LINK TITLE", l?.title ?? null, r?.title ?? null);
      field("HTTPS URL", l?.url ?? null, r?.url ?? null);
      field("CATEGORY", l?.category ?? null, r?.category ?? null);
      chips("STATIONS", l ? l.stations : null, r ? r.stations : null);
      field("DESCRIPTION", l ? (l.description || "NONE") : null, r ? (r.description || "NONE") : null);
      break;
    }

    case "dir_config": {
      visibleRows += renderAlignedCategoriesAndStations({ host: bodyHost, baselineSnap, proposedSnap, changedOnly });
      break;
    }
  }

  if (visibleRows === 0) {
    bodyHost.appendChild(
      studioEl(
        "div",
        "empty-note",
        "NO CHANGED FIELDS IN THIS FILTER — SELECT ALL FIELDS TO VIEW FULL ITEM CONTEXT.",
        "studio-review-changed-only-empty"
      )
    );
  }

  hostEl.appendChild(bodyHost);
}
