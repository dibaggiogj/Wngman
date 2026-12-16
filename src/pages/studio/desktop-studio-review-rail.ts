import { copyStudioPlainTextToClipboard } from "@pages/studio/studio-changes-modals";
import type {
  StudioComputedReviewDiff,
  StudioReviewChangeKind,
  StudioReviewDiffItem,
  StudioReviewSectionId
} from "@pages/studio/studio-diff-engine";
import { STUDIO_AUDIT_ETOPS_BADGE_TOOLTIP } from "@pages/studio/studio-review-diff-view";
import {
  STUDIO_REVIEW_SECTION_ORDER,
  formatStudioReviewQaSummaryText,
  formatStudioReviewSectionLabel,
  printStudioReviewQaReport,
  type StudioQaSummaryModel
} from "@pages/studio/studio-review-print";
import { isStudioReviewItemReviewed } from "@pages/studio/studio-state";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { createStatusSilhouette } from "@shared/ui/icons";

export type ReviewStatusFilter = "all" | StudioReviewChangeKind | "unreviewed";
export type ReviewSectionFilter = "all" | StudioReviewSectionId;

export interface BuildStudioReviewQueueRailOptions {
  readonly diff: StudioComputedReviewDiff;
  readonly filteredItems: readonly StudioReviewDiffItem[];
  readonly reviewedTotal: number;
  readonly activeIndex: number;
  readonly selectedReviewItemId: string | null;
  readonly activeSectionFilter: ReviewSectionFilter;
  readonly activeStatusFilter: ReviewStatusFilter;
  readonly qaModel: StudioQaSummaryModel;
  readonly onChangeSectionFilter: (next: ReviewSectionFilter) => void;
  readonly onChangeStatusFilter: (next: ReviewStatusFilter) => void;
  readonly onClearFilters: () => void;
  readonly onStepByDelta: (delta: -1 | 1) => void;
  readonly onSelectItem: (itemId: string) => void;
}

function createReviewHorizChevronSvg(dir: "left" | "right"): SVGSVGElement {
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
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", dir === "left" ? "m15 18-6-6 6-6" : "m9 6 6 6-6 6");
  svg.appendChild(p);
  return svg;
}

export function buildStudioReviewQueueRail(
  options: BuildStudioReviewQueueRailOptions
): HTMLElement {
  const {
    diff,
    filteredItems,
    reviewedTotal,
    activeIndex,
    selectedReviewItemId,
    activeSectionFilter,
    activeStatusFilter,
    qaModel,
    onChangeSectionFilter,
    onChangeStatusFilter,
    onClearFilters,
    onStepByDelta,
    onSelectItem
  } = options;

  const rail = studioEl(
    "aside",
    "studio-review-queue-rail",
    undefined,
    "studio-review-queue-rail"
  );

  const g2Summary = studioEl("div", "studio-review-g2-summary");
  g2Summary.append(
    studioEl(
      "div",
      "studio-stat-readout slashed-nums",
      `+${diff.addedCount} ADDED • ~${diff.modifiedCount} MODIFIED • -${diff.retiredCount} RETIRED`,
      "studio-review-counts-readout"
    ),
    studioEl(
      "div",
      "studio-stat-readout slashed-nums",
      `REVIEWED: ${reviewedTotal} / ${diff.items.length}`,
      "studio-review-progress-readout"
    )
  );
  rail.appendChild(g2Summary);

  // Compact SECTION <select> dropdown showing exact per-section item counts
  const sectionCounts = new Map<StudioReviewSectionId, number>();
  for (const sec of STUDIO_REVIEW_SECTION_ORDER) sectionCounts.set(sec, 0);
  for (const it of diff.items) {
    sectionCounts.set(it.section, (sectionCounts.get(it.section) ?? 0) + 1);
  }

  const sectionSelect = studioEl(
    "select",
    "slashed-nums",
    undefined,
    "sel-studio-review-section"
  );
  sectionSelect.setAttribute("aria-label", "PACK SECTION FILTER");
  const allOpt = studioEl(
    "option",
    undefined,
    `ALL SECTIONS (${diff.items.length})`
  );
  allOpt.value = "all";
  sectionSelect.appendChild(allOpt);
  for (const sec of STUDIO_REVIEW_SECTION_ORDER) {
    const lbl = formatStudioReviewSectionLabel(sec, diff.etopsEnabledAnywhere);
    const cnt = sectionCounts.get(sec) ?? 0;
    const opt = studioEl("option", undefined, `${lbl} (${cnt})`);
    opt.value = sec;
    sectionSelect.appendChild(opt);
  }
  sectionSelect.value = activeSectionFilter;
  sectionSelect.addEventListener("change", () => {
    const nextSec = sectionSelect.value as ReviewSectionFilter;
    if (activeSectionFilter === nextSec) return;
    onChangeSectionFilter(nextSec);
  });
  rail.appendChild(sectionSelect);

  // Single non-wrapping status filter row: ALL | ADDED | MODIFIED | RETIRED + compact UNREVIEWED chip
  const statusBar = studioEl(
    "div",
    "studio-review-status-row",
    undefined,
    "studio-review-status-filters"
  );
  statusBar.setAttribute("role", "group");
  statusBar.setAttribute("aria-label", "CHANGE STATUS FILTER");
  for (const [id, lbl] of [
    ["all", "ALL"],
    ["added", "ADDED"],
    ["modified", "MODIFIED"],
    ["retired", "RETIRED"],
    ["unreviewed", "UNREVIEWED"]
  ] as const) {
    const chip = studioBtn(
      lbl,
      activeStatusFilter === id
        ? "studio-review-filter-chip active"
        : "studio-review-filter-chip",
      () => {
        if (activeStatusFilter === id) return;
        onChangeStatusFilter(id);
      }
    );
    chip.dataset.reviewStatusFilter = id;
    statusBar.appendChild(chip);
  }
  rail.appendChild(statusBar);

  // Clean 50/50 < PREV | NEXT > stepping buttons (single MARK REVIEWED lives exclusively in inspector header)
  const stepperBar = studioEl("div", "studio-review-stepper-bar");
  const prevBtn = studioBtn(
    "",
    "btn-secondary btn-xs btn-with-icon",
    () => onStepByDelta(-1),
    "btn-studio-review-prev"
  );
  prevBtn.disabled = activeIndex <= 0;
  prevBtn.append(
    createReviewHorizChevronSvg("left"),
    document.createTextNode("PREV")
  );

  const nextBtn = studioBtn(
    "",
    "btn-secondary btn-xs btn-with-icon",
    () => onStepByDelta(1),
    "btn-studio-review-next"
  );
  nextBtn.disabled = activeIndex < 0 || activeIndex >= filteredItems.length - 1;
  nextBtn.append(
    document.createTextNode("NEXT"),
    createReviewHorizChevronSvg("right")
  );
  stepperBar.append(prevBtn, nextBtn);
  rail.appendChild(stepperBar);

  const queueList = studioEl(
    "div",
    "studio-review-queue-list",
    undefined,
    "studio-review-queue-list"
  );
  if (diff.items.length === 0) {
    queueList.appendChild(
      studioEl("div", "empty-note", "NO CHANGES DETECTED", "studio-review-empty-clean")
    );
  } else if (filteredItems.length === 0) {
    const emptyFilterWrap = studioEl("div", "studio-detail-pane");
    emptyFilterWrap.append(
      studioEl("div", "empty-note", "NO ITEMS MATCH FILTERS", "studio-review-empty-filtered"),
      studioBtn(
        "CLEAR FILTERS",
        "btn-secondary btn-xs",
        onClearFilters,
        "btn-studio-review-clear-filters"
      )
    );
    queueList.appendChild(emptyFilterWrap);
  } else {
    for (const item of filteredItems) {
      const isSelected = item.id === selectedReviewItemId;
      const isRev = isStudioReviewItemReviewed(item.id, item.reviewFingerprint);
      const row = studioBtn(
        "",
        isSelected ? "studio-review-queue-row active" : "studio-review-queue-row",
        () => {
          if (selectedReviewItemId === item.id) return;
          onSelectItem(item.id);
        }
      );
      row.dataset.reviewItemId = item.id;
      const prefix = studioEl(
        "span",
        `studio-review-sym is-${item.change}`,
        item.change === "added" ? "+" : item.change === "modified" ? "~" : "-"
      );
      const stack = studioEl("div", "studio-row-stack");
      const titleSpan = studioEl("span", "studio-row-primary", item.title);
      titleSpan.title = item.title;
      const metaSpan = studioEl("span", "studio-row-meta slashed-nums", item.meta);
      if (item.meta) metaSpan.title = item.meta;
      stack.append(titleSpan, metaSpan);

      const flags = studioEl("span", "studio-review-queue-flags");
      if (diff.etopsEnabledAnywhere && item.etopsChanged) {
        const ep = studioEl("span", "studio-review-etops-pill");
        ep.title = STUDIO_AUDIT_ETOPS_BADGE_TOOLTIP;
        ep.append(createStatusSilhouette("caution"), document.createTextNode("ETOPS"));
        flags.appendChild(ep);
      }
      if (isRev) {
        const vm = studioEl("span", "studio-review-verified-mark");
        vm.setAttribute("title", "REVIEWED");
        vm.appendChild(createStatusSilhouette("verified"));
        flags.appendChild(vm);
      }
      row.append(prefix, stack, flags);
      queueList.appendChild(row);
    }
  }
  rail.appendChild(queueList);

  // Bottom-pinned COPY QA SUMMARY | PRINT QA REPORT outside scrolling queueList (0 nested scrollbars)
  const qaActions = studioEl("div", "studio-review-qa-actions");
  qaActions.append(
    studioBtn(
      "COPY QA SUMMARY",
      "btn-secondary btn-xs",
      () => {
        void copyStudioPlainTextToClipboard(
          formatStudioReviewQaSummaryText(qaModel),
          "QA SUMMARY COPIED TO CLIPBOARD"
        );
      },
      "btn-studio-review-copy-summary"
    ),
    studioBtn(
      "PRINT QA REPORT",
      "btn-secondary btn-xs",
      () => {
        printStudioReviewQaReport(qaModel);
      },
      "btn-studio-review-print-report"
    )
  );
  rail.appendChild(qaActions);

  return rail;
}
