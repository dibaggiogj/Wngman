import "@shared/styles/studio-review.css";

import {
  buildStudioReviewQueueRail,
  type ReviewSectionFilter,
  type ReviewStatusFilter
} from "@pages/studio/desktop-studio-review-rail";
import {
  buildStudioAuditOutcomeStripEl,
  openStudioCompleteAuditModal
} from "@pages/studio/studio-audit-modal";
import {
  extractPass1ComparableBaselineFromZipBytes,
  snapshotFromStudioPack
} from "@pages/studio/studio-changelog";
import {
  computeStudioReviewDiff,
  type StudioComparablePackSnapshot
} from "@pages/studio/studio-diff-engine";
import { releaseStudioSnapshotBinaries } from "@pages/studio/studio-diff-snapshot";
import { loadStudioPackFromZipBytes } from "@pages/studio/studio-fs";
import { renderStudioReviewEntityInspector } from "@pages/studio/studio-review-diff-view";
import {
  cleanupStudioReviewQaPrintSheet,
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
import { createUiIcon } from "@shared/ui/icons";
import { showToast, TOAST_NOTICE_MS } from "@shared/ui/toast-modal";

let activeStatusFilter: ReviewStatusFilter = "all";
let activeSectionFilter: ReviewSectionFilter = "all";
let selectedReviewItemId: string | null = null;
let activeBinaryTeardown: (() => void) | null = null;
let activeKeyHandler: ((ev: KeyboardEvent) => void) | null = null;

function runActiveReviewBinaryTeardown(): void {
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

function formatCompactSlotButtonText(
  which: "base" | "proposed",
  slot: StudioAuditZipSlot | null
): string {
  const prefix = which === "base" ? "BASE" : "PROPOSED";
  if (!slot) {
    return which === "base" ? "BASE: NONE (V1.0)" : "PROPOSED: LOAD .ZIP";
  }
  return `${prefix}: V${slot.snapshot.version.toUpperCase()} • ${slot.fileName}`;
}

async function pickValidatedPass1ZipSlot(): Promise<StudioAuditZipSlot | null> {
  const file = await pickLocalFile(".zip,application/zip");
  if (!file) return null;
  const bytes = await readBlobBytesCompat(file);
  const pass1 = extractPass1ComparableBaselineFromZipBytes(bytes);
  return { fileName: file.name, snapshot: pass1.snapshot, archiveBytes: bytes };
}

async function launchAuditPreviewAsMechanicInVolatileRam(
  propSlot: StudioAuditZipSlot
): Promise<void> {
  const archiveBytes = propSlot.archiveBytes ?? propSlot.snapshot.binaryHolder.archiveBytes;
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
      hydrated.documents = hydrated.documents.map((d) => ({ ...d, binaryBytes: null }));
    }
  });
}

export interface MountStudioReviewOptions {
  readonly paneHost: HTMLElement;
  readonly auditMode: boolean;
  readonly pack: StudioWorkspacePack | null;
  readonly statReadout?: HTMLElement | null;
}

export function mountStudioReviewWorkbench(options: MountStudioReviewOptions): void {
  const { paneHost, pack, statReadout } = options;
  teardownActiveStudioReviewInspector();

  const root = studioEl("div", "studio-review-root", undefined, "studio-review-workbench");
  const state = getStudioState();

  const baseSlot = state.audit.baseSlot;
  const propSlot = state.audit.proposedSlot;
  const baselineSnap: StudioComparablePackSnapshot | null = baseSlot?.snapshot ?? null;
  const proposedSnap: StudioComparablePackSnapshot | null =
    propSlot?.snapshot ?? (pack ? snapshotFromStudioPack(pack) : null);

  const baselineLabel = baseSlot
    ? `VS ${baseSlot.fileName.toUpperCase()} (V${baseSlot.snapshot.version.toUpperCase()})`
    : "INITIAL V1.0 RELEASE (NO BASE .ZIP)";
  const packNameLabel =
    proposedSnap?.packName || baseSlot?.snapshot.packName || pack?.packName || "UNTITLED PACK";
  const packIdLabel =
    proposedSnap?.packId || baseSlot?.snapshot.packId || pack?.packId || "company-pack";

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
  basePickBtn.append(
    createUiIcon("archive"),
    studioEl(
      "span",
      "studio-audit-slot-pill-text slashed-nums",
      formatCompactSlotButtonText("base", baseSlot)
    )
  );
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
  propPickBtn.append(
    createUiIcon("archive"),
    studioEl(
      "span",
      "studio-audit-slot-pill-text slashed-nums",
      formatCompactSlotButtonText("proposed", propSlot)
    )
  );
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
      void launchAuditPreviewAsMechanicInVolatileRam(propSlot).catch((err: unknown) => {
        showToast(
          err instanceof Error ? err.message : "UNABLE TO PREVIEW .ZIP",
          "error",
          TOAST_NOTICE_MS
        );
      });
    },
    "btn-studio-audit-preview-mechanic"
  );
  if (!propSlot) previewMechBtn.setAttribute("aria-disabled", "true");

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
  if (!propSlot || !proposedSnap) completeAuditBtn.setAttribute("aria-disabled", "true");

  actionsCluster.append(previewMechBtn, completeAuditBtn);
  topBar.append(slotsCluster, actionsCluster);
  root.appendChild(topBar);

  if (!propSlot || !proposedSnap) {
    const landing = studioEl(
      "section",
      "studio-landing-panel",
      undefined,
      "studio-audit-landing-panel"
    );
    const note = studioEl(
      "p",
      "studio-prose-sub",
      "Load a Proposed Master Pack .zip to audit in volatile memory. Optionally load a prior Base .zip to inspect revision diffs, or audit a brand-new v1.0 pack with no Base .zip where every item appears as + ADDED.",
      "studio-review-empty-audit"
    );
    const btnRow = studioEl("div", "studio-landing-actions");
    const loadPropLandingBtn = studioBtn(
      "",
      "btn-primary btn-with-icon",
      () => handlePickSlot("proposed"),
      "btn-studio-audit-landing-proposed"
    );
    loadPropLandingBtn.append(
      createUiIcon("archive"),
      document.createTextNode("LOAD PROPOSED .ZIP")
    );
    const loadBaseLandingBtn = studioBtn(
      "",
      "btn-secondary btn-with-icon",
      () => handlePickSlot("base"),
      "btn-studio-audit-landing-base"
    );
    loadBaseLandingBtn.append(
      createUiIcon("archive"),
      document.createTextNode("LOAD OPTIONAL BASE .ZIP")
    );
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
  if (outcomeStrip) root.appendChild(outcomeStrip);

  const filteredItems = diff.items.filter((item) => {
    if (activeStatusFilter === "unreviewed") {
      if (isStudioReviewItemReviewed(item.id, item.reviewFingerprint)) return false;
    } else if (activeStatusFilter !== "all" && item.change !== activeStatusFilter) {
      return false;
    }
    if (activeSectionFilter !== "all" && item.section !== activeSectionFilter) return false;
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

  const stepByDelta = (delta: -1 | 1): void => {
    if (filteredItems.length <= 1 || activeIndex < 0) return;
    const nextIdx = activeIndex + delta;
    if (nextIdx < 0 || nextIdx >= filteredItems.length) return;
    runActiveReviewBinaryTeardown();
    selectedReviewItemId = filteredItems[nextIdx]!.id;
    rerenderInPlace();
  };

  const grid = studioEl("div", "studio-review-grid");
  const rail = buildStudioReviewQueueRail({
    diff,
    filteredItems,
    reviewedTotal,
    activeIndex,
    selectedReviewItemId,
    activeSectionFilter,
    activeStatusFilter,
    qaModel,
    onChangeSectionFilter: (nextSec) => {
      runActiveReviewBinaryTeardown();
      activeSectionFilter = nextSec;
      rerenderInPlace();
    },
    onChangeStatusFilter: (nextStatus) => {
      runActiveReviewBinaryTeardown();
      activeStatusFilter = nextStatus;
      rerenderInPlace();
    },
    onClearFilters: () => {
      activeStatusFilter = "all";
      activeSectionFilter = "all";
      rerenderInPlace();
    },
    onStepByDelta: stepByDelta,
    onSelectItem: (itemId) => {
      runActiveReviewBinaryTeardown();
      selectedReviewItemId = itemId;
      rerenderInPlace();
    }
  });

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
