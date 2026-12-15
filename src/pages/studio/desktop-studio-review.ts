import "@shared/styles/studio-review.css";

import {
  buildStudioAuditOutcomeStripEl,
  openStudioCompleteAuditModal
} from "@pages/studio/studio-audit-modal";
import {
  extractPass1ComparableBaselineFromZipBytes,
  snapshotFromStudioPack
} from "@pages/studio/studio-changelog";
import { copyStudioPlainTextToClipboard } from "@pages/studio/studio-changes-modals";
import {
  computeStudioReviewDiff,
  type StudioComparablePackSnapshot,
  type StudioReviewChangeKind,
  type StudioReviewSectionId
} from "@pages/studio/studio-diff-engine";
import { releaseStudioSnapshotBinaries } from "@pages/studio/studio-diff-snapshot";
import { loadStudioPackFromZipBytes } from "@pages/studio/studio-fs";
import {
  renderStudioReviewEntityInspector,
  STUDIO_AUDIT_ETOPS_BADGE_TOOLTIP
} from "@pages/studio/studio-review-diff-view";
import {
  cleanupStudioReviewQaPrintSheet,
  formatStudioReviewQaSummaryText,
  formatStudioReviewSectionLabel,
  printStudioReviewQaReport,
  STUDIO_REVIEW_SECTION_ORDER,
  type StudioQaSummaryModel
} from "@pages/studio/studio-review-print";
import { openStudioPreviewAsMechanicModal } from "@pages/studio/studio-simulator-modal";
import {
  countStudioReviewedDiffItems,
  getStudioState,
  isStudioReviewItemReviewed,
  setStudioAuditZipSlot,
  swapStudioAuditZipSlots,
  type StudioAuditZipSlot,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { readBlobBytesCompat } from "@shared/lib/format";
import { pickLocalFile } from "@shared/ui/file-share";
import { createStatusSilhouette, createUiIcon } from "@shared/ui/icons";
import { showToast, TOAST_NOTICE_MS } from "@shared/ui/toast-modal";

type ReviewStatusFilter = "all" | StudioReviewChangeKind | "unreviewed";
type ReviewSectionFilter = "all" | StudioReviewSectionId;

let activeStatusFilter: ReviewStatusFilter = "all";
let activeSectionFilter: ReviewSectionFilter = "all";
let selectedReviewItemId: string | null = null;
let activeBinaryTeardown: (() => void) | null = null;
let activeKeyHandler: ((ev: KeyboardEvent) => void) | null = null;

export function runActiveReviewBinaryTeardown(): void {
  if (activeBinaryTeardown) {
    const fn = activeBinaryTeardown;
    activeBinaryTeardown = null;
    fn();
  }
}

export function teardownActiveStudioReviewInspector(): void {
  runActiveReviewBinaryTeardown();
  cleanupStudioReviewQaPrintSheet();
  if (activeKeyHandler && typeof window !== "undefined") {
    window.removeEventListener("keydown", activeKeyHandler);
    activeKeyHandler = null;
  }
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

function formatCompactSlotButtonText(
  which: "base" | "proposed",
  slot: StudioAuditZipSlot | null
): string {
  const prefix = which === "base" ? "BASE" : "PROPOSED";
  if (!slot) {
    return which === "base" ? "BASE: NONE (V1.0)" : "PROPOSED: LOAD .ZIP";
  }
  const ver = `V${slot.snapshot.version.toUpperCase()}`;
  return `${prefix}: ${ver} • ${slot.fileName}`;
}

async function pickValidatedPass1ZipSlot(): Promise<StudioAuditZipSlot | null> {
  const file = await pickLocalFile(".zip,application/zip");
  if (!file) return null;
  const bytes = await readBlobBytesCompat(file);
  const pass1 = extractPass1ComparableBaselineFromZipBytes(bytes);
  return {
    fileName: file.name,
    snapshot: pass1.snapshot,
    archiveBytes: bytes
  };
}

async function launchAuditPreviewAsMechanicInVolatileRam(
  propSlot: StudioAuditZipSlot
): Promise<void> {
  const archiveBytes =
    propSlot.archiveBytes ?? propSlot.snapshot.binaryHolder.archiveBytes;
  if (!archiveBytes) {
    showToast("RELOAD PROPOSED .ZIP TO PREVIEW AS MECHANIC", "error", TOAST_NOTICE_MS);
    return;
  }
  const hydrated = await loadStudioPackFromZipBytes(archiveBytes, propSlot.fileName);
  openStudioPreviewAsMechanicModal(hydrated, {
    readOnlyAudit: true,
    onCloseExtra: () => {
      releaseStudioSnapshotBinaries(hydrated.autoBaseline);
      releaseStudioSnapshotBinaries(hydrated.folderSessionBaseline);
      releaseStudioSnapshotBinaries(hydrated.previousBaseline);
      hydrated.documents = hydrated.documents.map((d) => ({
        ...d,
        binaryBytes: null
      }));
    }
  });
}

export interface MountStudioReviewOptions {
  readonly paneHost: HTMLElement;
  readonly auditMode: boolean;
  readonly pack: StudioWorkspacePack | null;
  readonly statReadout?: HTMLElement | null;
}

export function mountStudioReviewWorkbench(
  options: MountStudioReviewOptions
): void {
  const { paneHost, pack, statReadout } = options;
  teardownActiveStudioReviewInspector();

  const root = studioEl(
    "div",
    "studio-review-root",
    undefined,
    "studio-review-workbench"
  );
  const state = getStudioState();

  const baseSlot = state.audit.baseSlot;
  const propSlot = state.audit.proposedSlot;
  const baselineSnap: StudioComparablePackSnapshot | null =
    baseSlot?.snapshot ?? null;
  const proposedSnap: StudioComparablePackSnapshot | null =
    propSlot?.snapshot ?? (pack ? snapshotFromStudioPack(pack) : null);

  const baselineLabel = baseSlot
    ? `VS ${baseSlot.fileName.toUpperCase()} (V${baseSlot.snapshot.version.toUpperCase()})`
    : "INITIAL V1.0 RELEASE (NO BASE .ZIP)";
  const packNameLabel =
    proposedSnap?.packName ||
    baseSlot?.snapshot.packName ||
    pack?.packName ||
    "UNTITLED PACK";
  const packIdLabel =
    proposedSnap?.packId ||
    baseSlot?.snapshot.packId ||
    pack?.packId ||
    "company-pack";

  const handlePickSlot = (which: "base" | "proposed"): void => {
    void pickValidatedPass1ZipSlot()
      .then((picked) => {
        if (!picked) return;
        runActiveReviewBinaryTeardown();
        setStudioAuditZipSlot(which, picked);
        showToast(
          `LOADED ${which === "base" ? "BASE" : "PROPOSED"} V${picked.snapshot.version.toUpperCase()}`,
          "success"
        );
      })
      .catch((err: unknown) => {
        showToast(
          err instanceof Error ? err.message : "INVALID MASTER PACK .ZIP",
          "error",
          TOAST_NOTICE_MS
        );
      });
  };

  // Single-row de-cluttered AUDIT top bar (0 banner clutter, 0 multi-row wrap at 1280px & 1920px)
  const topBar = studioEl("div", "studio-audit-topbar", undefined, "studio-audit-topbar");
  const slotsCluster = studioEl("div", "studio-audit-slots-cluster");

  const basePickBtn = studioBtn(
    "",
    "btn-secondary btn-with-icon studio-audit-slot-btn",
    () => handlePickSlot("base"),
    "btn-studio-audit-pick-base"
  );
  basePickBtn.title = baseSlot
    ? `BASE: ${baseSlot.fileName} (V${baseSlot.snapshot.version.toUpperCase()}) — CLICK TO CHANGE`
    : "OPTIONAL BASE .ZIP — LOAD PRIOR RELEASE OR LEAVE EMPTY FOR V1.0 AUDIT";
  const baseTextSpan = studioEl(
    "span",
    "studio-audit-slot-pill-text slashed-nums",
    formatCompactSlotButtonText("base", baseSlot)
  );
  basePickBtn.append(createUiIcon("archive"), baseTextSpan);
  slotsCluster.appendChild(basePickBtn);

  if (baseSlot) {
    const clearBaseBtn = studioBtn(
      "✕",
      "btn-secondary btn-icon-sq",
      () => {
        runActiveReviewBinaryTeardown();
        setStudioAuditZipSlot("base", null);
      },
      "btn-studio-audit-clear-base"
    );
    clearBaseBtn.setAttribute("aria-label", "CLEAR BASE .ZIP");
    clearBaseBtn.title = "CLEAR BASE .ZIP (AUDIT AS BRAND-NEW PACK)";
    slotsCluster.appendChild(clearBaseBtn);
  }

  const swapBtn = studioBtn(
    "",
    "btn-secondary btn-with-icon",
    () => {
      runActiveReviewBinaryTeardown();
      swapStudioAuditZipSlots();
    },
    "btn-studio-audit-swap"
  );
  swapBtn.disabled = !baseSlot && !propSlot;
  if (swapBtn.disabled) swapBtn.setAttribute("aria-disabled", "true");
  swapBtn.append(createUiIcon("unitSwap"), document.createTextNode("SWAP"));

  const propPickBtn = studioBtn(
    "",
    "btn-secondary btn-with-icon studio-audit-slot-btn",
    () => handlePickSlot("proposed"),
    "btn-studio-audit-pick-proposed"
  );
  propPickBtn.title = propSlot
    ? `PROPOSED: ${propSlot.fileName} (V${propSlot.snapshot.version.toUpperCase()}) — CLICK TO CHANGE`
    : "LOAD PROPOSED MASTER PACK .ZIP TO AUDIT";
  const propTextSpan = studioEl(
    "span",
    "studio-audit-slot-pill-text slashed-nums",
    formatCompactSlotButtonText("proposed", propSlot)
  );
  propPickBtn.append(createUiIcon("archive"), propTextSpan);

  slotsCluster.append(swapBtn, propPickBtn);

  const actionsCluster = studioEl("div", "studio-audit-actions-cluster");
  const previewMechBtn = studioBtn(
    "PREVIEW AS MECHANIC",
    "btn-secondary",
    () => {
      if (!propSlot) {
        showToast("LOAD A PROPOSED .ZIP FIRST", "info", TOAST_NOTICE_MS);
        return;
      }
      void launchAuditPreviewAsMechanicInVolatileRam(propSlot).catch(
        (err: unknown) => {
          showToast(
            err instanceof Error ? err.message : "UNABLE TO PREVIEW .ZIP",
            "error",
            TOAST_NOTICE_MS
          );
        }
      );
    },
    "btn-studio-audit-preview-mechanic"
  );
  if (!propSlot) {
    previewMechBtn.setAttribute("aria-disabled", "true");
  }

  let diffForModalCount = 0;
  let reviewedForModalCount = 0;

  const completeAuditBtn = studioBtn(
    "COMPLETE AUDIT",
    "btn-primary",
    () => {
      if (!propSlot || !proposedSnap) {
        showToast("LOAD A PROPOSED .ZIP BEFORE COMPLETING AUDIT", "info", TOAST_NOTICE_MS);
        return;
      }
      openStudioCompleteAuditModal({
        proposedSlot: propSlot,
        proposedSnap,
        baselineLabel,
        packName: packNameLabel,
        packId: packIdLabel,
        totalCount: diffForModalCount,
        reviewedCount: reviewedForModalCount,
        activePack: pack,
        onBeforeCloseWorkbench: teardownActiveStudioReviewInspector
      });
    },
    "btn-studio-complete-audit"
  );
  if (!propSlot || !proposedSnap) {
    completeAuditBtn.setAttribute("aria-disabled", "true");
  }

  actionsCluster.append(previewMechBtn, completeAuditBtn);
  topBar.append(slotsCluster, actionsCluster);
  root.appendChild(topBar);

  if (!propSlot || !proposedSnap) {
    const landing = studioEl("section", "studio-landing-panel", undefined, "studio-audit-landing-panel");
    const note = studioEl(
      "p",
      "studio-prose-sub",
      "Load a Proposed Master Pack .zip to audit in volatile memory. Optionally load a prior Base .zip to inspect revision diffs, or audit a brand-new v1.0 pack with no Base .zip where every item appears as + ADDED.",
      "studio-review-empty-audit"
    );
    const btnRow = studioEl("div", "studio-landing-actions");
    const loadPropLandingBtn = studioBtn("", "btn-primary btn-with-icon", () => handlePickSlot("proposed"), "btn-studio-audit-landing-proposed");
    loadPropLandingBtn.append(createUiIcon("archive"), document.createTextNode("LOAD PROPOSED .ZIP"));
    const loadBaseLandingBtn = studioBtn("", "btn-secondary btn-with-icon", () => handlePickSlot("base"), "btn-studio-audit-landing-base");
    loadBaseLandingBtn.append(createUiIcon("archive"), document.createTextNode("LOAD OPTIONAL BASE .ZIP"));
    btnRow.append(loadPropLandingBtn, loadBaseLandingBtn);
    landing.append(note, btnRow);
    root.appendChild(landing);
    paneHost.appendChild(root);
    return;
  }

  const diff = computeStudioReviewDiff(proposedSnap, baselineSnap);
  const reviewedTotal = countStudioReviewedDiffItems(diff.items);
  diffForModalCount = diff.items.length;
  reviewedForModalCount = reviewedTotal;

  if (statReadout) {
    statReadout.textContent = `${baselineLabel} • +${diff.addedCount} ADDED • ~${diff.modifiedCount} MODIFIED • -${diff.retiredCount} RETIRED • REVIEWED: ${reviewedTotal} / ${diff.items.length}`;
  }

  const qaModel: StudioQaSummaryModel = {
    packName: packNameLabel,
    packId: packIdLabel,
    baselineLabel,
    proposedVersion: proposedSnap.version,
    modeLabel: "AUDIT — READ ONLY",
    diff,
    isReviewedFn: (it) => isStudioReviewItemReviewed(it.id, it.reviewFingerprint)
  };

  const outcomeStrip = buildStudioAuditOutcomeStripEl({
    qaModel,
    onGoToPublish: teardownActiveStudioReviewInspector
  });
  if (outcomeStrip) {
    root.appendChild(outcomeStrip);
  }

  const filteredItems = diff.items.filter((item) => {
    if (activeStatusFilter === "unreviewed") {
      if (isStudioReviewItemReviewed(item.id, item.reviewFingerprint)) return false;
    } else if (activeStatusFilter !== "all" && item.change !== activeStatusFilter) {
      return false;
    }
    if (activeSectionFilter !== "all" && item.section !== activeSectionFilter) {
      return false;
    }
    return true;
  });

  if (!selectedReviewItemId || !filteredItems.some((it) => it.id === selectedReviewItemId)) {
    selectedReviewItemId = filteredItems[0]?.id ?? null;
  }
  const activeIndex = filteredItems.findIndex((it) => it.id === selectedReviewItemId);
  const activeItem = activeIndex >= 0 ? (filteredItems[activeIndex] ?? null) : null;

  const rerenderInPlace = (): void => {
    paneHost.textContent = "";
    if (statReadout?.parentElement) paneHost.appendChild(statReadout.parentElement);
    mountStudioReviewWorkbench(options);
  };

  const grid = studioEl("div", "studio-review-grid");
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
    runActiveReviewBinaryTeardown();
    activeSectionFilter = nextSec;
    rerenderInPlace();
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
        runActiveReviewBinaryTeardown();
        activeStatusFilter = id;
        rerenderInPlace();
      }
    );
    chip.dataset.reviewStatusFilter = id;
    statusBar.appendChild(chip);
  }
  rail.appendChild(statusBar);

  const stepByDelta = (delta: -1 | 1): void => {
    if (filteredItems.length <= 1 || activeIndex < 0) return;
    const nextIdx = activeIndex + delta;
    if (nextIdx < 0 || nextIdx >= filteredItems.length) return;
    runActiveReviewBinaryTeardown();
    selectedReviewItemId = filteredItems[nextIdx]!.id;
    rerenderInPlace();
  };

  // Clean 50/50 < PREV | NEXT > stepping buttons (single MARK REVIEWED lives exclusively in inspector header)
  const stepperBar = studioEl("div", "studio-review-stepper-bar");
  const prevBtn = studioBtn(
    "",
    "btn-secondary btn-xs btn-with-icon",
    () => stepByDelta(-1),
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
    () => stepByDelta(1),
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
        () => {
          activeStatusFilter = "all";
          activeSectionFilter = "all";
          rerenderInPlace();
        },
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
          runActiveReviewBinaryTeardown();
          selectedReviewItemId = item.id;
          rerenderInPlace();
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

  const inspectorHost = studioEl(
    "section",
    "studio-review-inspector-pane",
    undefined,
    "studio-review-inspector-pane"
  );
  if (!activeItem) {
    inspectorHost.appendChild(
      studioEl(
        "div",
        "empty-note",
        diff.items.length === 0
          ? "NO CHANGES DETECTED BETWEEN BASELINE AND PROPOSED PACK."
          : "SELECT A CHANGED ITEM FROM THE QUEUE TO INSPECT."
      )
    );
  } else {
    renderStudioReviewEntityInspector({
      hostEl: inspectorHost,
      item: activeItem,
      diff,
      baselineSnap,
      proposedSnap,
      onBeforeNavigateOut: teardownActiveStudioReviewInspector,
      registerBinaryTeardown: (fn) => {
        activeBinaryTeardown = fn;
      }
    });
  }

  activeKeyHandler = (ev: KeyboardEvent): void => {
    if (ev.repeat || !root.isConnected) return;
    const tag = (ev.target as HTMLElement | null)?.tagName ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (document.querySelector(".modal-overlay")) return;
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      stepByDelta(-1);
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      stepByDelta(1);
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", activeKeyHandler);
  }

  grid.append(rail, inspectorHost);
  root.appendChild(grid);
  paneHost.appendChild(root);
}
