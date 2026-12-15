import "@shared/styles/studio-review.css";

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
import { renderStudioReviewEntityInspector } from "@pages/studio/studio-review-diff-view";
import {
  cleanupStudioReviewQaPrintSheet,
  formatStudioReviewQaSummaryText,
  printStudioReviewQaReport,
  type StudioQaSummaryModel
} from "@pages/studio/studio-review-print";
import {
  countStudioReviewedDiffItems,
  enterStudioStandaloneAuditMode,
  exitStudioStandaloneAuditMode,
  getEffectiveStudioReviewBaseline,
  getStudioCompareOverride,
  getStudioReleaseNotesDraft,
  getStudioState,
  isStudioReviewItemReviewed,
  setStudioAuditZipSlot,
  setStudioCompareOverride,
  swapStudioAuditZipSlots,
  toggleStudioReviewItemReviewed,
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

function formatAuditSlotMeta(slot: StudioAuditZipSlot | null): string {
  if (!slot) return "NO .ZIP LOADED";
  const snap = slot.snapshot;
  const datePart = snap.compiledAt ? ` • ${snap.compiledAt.slice(0, 10)}` : "";
  return `${slot.fileName} • ${snap.packName || "UNTITLED"} • V${snap.version.toUpperCase()}${datePart}`;
}

async function pickValidatedPass1ZipSlot(): Promise<StudioAuditZipSlot | null> {
  const file = await pickLocalFile(".zip,application/zip");
  if (!file) return null;
  const bytes = await readBlobBytesCompat(file);
  const pass1 = extractPass1ComparableBaselineFromZipBytes(bytes);
  return { fileName: file.name, snapshot: pass1.snapshot };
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
  const { paneHost, auditMode, pack, statReadout } = options;
  teardownActiveStudioReviewInspector();

  const root = studioEl("div", "studio-review-root", undefined, "studio-review-workbench");
  const state = getStudioState();

  let baselineSnap: StudioComparablePackSnapshot | null = null;
  let proposedSnap: StudioComparablePackSnapshot | null = null;
  let baselineLabel = "INITIAL RELEASE";
  let packNameLabel = "UNTITLED PACK";
  let packIdLabel = "company-pack";

  if (auditMode) {
    const baseSlot = state.audit.baseSlot;
    const propSlot = state.audit.proposedSlot;
    baselineSnap = baseSlot?.snapshot ?? null;
    proposedSnap = propSlot?.snapshot ?? null;
    baselineLabel = baseSlot
      ? `VS ${baseSlot.fileName.toUpperCase()} (V${baseSlot.snapshot.version.toUpperCase()})`
      : "NO BASE .ZIP";
    packNameLabel = propSlot?.snapshot.packName || baseSlot?.snapshot.packName || "STANDALONE AUDIT";
    packIdLabel = propSlot?.snapshot.packId || baseSlot?.snapshot.packId || "audit-pack";

    const modeBar = studioEl("div", "studio-review-mode-bar", undefined, "studio-audit-topbar");
    const leftCluster = studioEl("div", "studio-inline-actions");
    const badge = studioEl("span", "studio-audit-badge", undefined, "studio-audit-readonly-badge");
    badge.append(createStatusSilhouette("caution"), document.createTextNode("AUDIT MODE — READ ONLY"));
    leftCluster.append(
      badge,
      studioEl("span", "studio-g2-note", "ZERO AUTHORING MUTATIONS • ZERO STORAGE WRITES")
    );

    const rightCluster = studioEl("div", "studio-inline-actions");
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
    swapBtn.append(createUiIcon("unitSwap"), document.createTextNode("SWAP"));

    const exitBtn = studioBtn(
      "EXIT AUDIT",
      "btn-secondary",
      () => {
        teardownActiveStudioReviewInspector();
        exitStudioStandaloneAuditMode();
      },
      "btn-studio-audit-exit"
    );
    rightCluster.append(swapBtn, exitBtn);
    modeBar.append(leftCluster, rightCluster);
    root.appendChild(modeBar);

    const pickersGrid = studioEl("div", "studio-audit-pickers-grid");
    const makeSlotBox = (
      which: "base" | "proposed",
      heading: string,
      slot: StudioAuditZipSlot | null,
      btnId: string
    ): HTMLElement => {
      const box = studioEl("div", "studio-audit-slot", undefined, `studio-audit-slot-${which}`);
      const info = studioEl("div", "studio-audit-slot-info");
      info.append(
        studioEl("span", "studio-stat-readout", heading),
        studioEl("span", "studio-row-meta slashed-nums", formatAuditSlotMeta(slot))
      );
      const btn = studioBtn(
        "",
        "btn-secondary btn-with-icon",
        () => {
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
        },
        btnId
      );
      btn.append(createUiIcon("archive"), document.createTextNode(slot ? "CHANGE .ZIP" : "LOAD .ZIP"));
      box.append(info, btn);
      return box;
    };

    pickersGrid.append(
      makeSlotBox("base", "BASE .ZIP (ORIGINAL)", baseSlot, "btn-studio-audit-pick-base"),
      studioEl("span", "studio-stat-readout", "→"),
      makeSlotBox("proposed", "PROPOSED .ZIP (REVISED)", propSlot, "btn-studio-audit-pick-proposed")
    );
    root.appendChild(pickersGrid);

    if (!baseSlot || !propSlot || !proposedSnap) {
      root.appendChild(
        studioEl(
          "div",
          "empty-note",
          "LOAD BASE .ZIP & PROPOSED .ZIP TO BEGIN AUDIT",
          "studio-review-empty-audit"
        )
      );
      paneHost.appendChild(root);
      return;
    }
  } else if (pack) {
    const override = getStudioCompareOverride();
    baselineSnap = getEffectiveStudioReviewBaseline(pack);
    proposedSnap = snapshotFromStudioPack(pack);
    baselineLabel = override
      ? `VS ${override.fileName.toUpperCase()} (V${override.snapshot.version.toUpperCase()})`
      : pack.autoBaseline
        ? `VS V${pack.autoBaseline.version.toUpperCase()}`
        : baselineSnap
          ? `VS FOLDER SNAPSHOT (V${baselineSnap.version.toUpperCase()})`
          : "INITIAL RELEASE";
    packNameLabel = pack.packName || "UNTITLED PACK";
    packIdLabel = pack.packId;

    const modeBar = studioEl("div", "studio-review-mode-bar", undefined, "studio-review-authoring-bar");
    const baseReadout = studioEl(
      "span",
      "studio-stat-readout slashed-nums",
      `BASELINE: ${baselineLabel}`,
      "studio-review-baseline-readout"
    );
    const barActions = studioEl("div", "studio-inline-actions");
    barActions.appendChild(
      studioBtn(
        "COMPARE AGAINST .ZIP",
        "btn-secondary btn-xs",
        () => {
          void pickValidatedPass1ZipSlot()
            .then((picked) => {
              if (!picked) return;
              runActiveReviewBinaryTeardown();
              setStudioCompareOverride(picked);
              showToast(`COMPARING AGAINST V${picked.snapshot.version.toUpperCase()}`, "info");
            })
            .catch((err: unknown) => {
              showToast(
                err instanceof Error ? err.message : "INVALID BASELINE .ZIP",
                "error",
                TOAST_NOTICE_MS
              );
            });
        },
        "btn-studio-compare-zip"
      )
    );

    if (override) {
      barActions.appendChild(
        studioBtn(
          "RESET BASELINE",
          "btn-secondary btn-xs",
          () => {
            runActiveReviewBinaryTeardown();
            setStudioCompareOverride(null);
          },
          "btn-studio-reset-baseline"
        )
      );
    }

    barActions.appendChild(
      studioBtn(
        "COMPARE TWO .ZIPS (READ-ONLY)",
        "btn-secondary btn-xs",
        () => {
          teardownActiveStudioReviewInspector();
          enterStudioStandaloneAuditMode();
        },
        "btn-studio-enter-audit-mode"
      )
    );
    modeBar.append(baseReadout, barActions);
    root.appendChild(modeBar);
  }

  if (!proposedSnap) {
    paneHost.appendChild(root);
    return;
  }

  const diff = computeStudioReviewDiff(proposedSnap, baselineSnap);
  const reviewedTotal = countStudioReviewedDiffItems(diff.items, auditMode);
  if (statReadout) {
    statReadout.textContent = `${baselineLabel} • +${diff.addedCount} ADDED • ~${diff.modifiedCount} MODIFIED • -${diff.retiredCount} RETIRED • REVIEWED: ${reviewedTotal} / ${diff.items.length}`;
  }

  const filteredItems = diff.items.filter((item) => {
    if (activeStatusFilter === "unreviewed") {
      if (isStudioReviewItemReviewed(item.id, item.reviewFingerprint, auditMode)) return false;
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

  const qaModel: StudioQaSummaryModel = {
    packName: packNameLabel,
    packId: packIdLabel,
    baselineLabel,
    proposedVersion: proposedSnap.version,
    modeLabel: auditMode ? "AUDIT MODE — READ ONLY (.ZIP VS .ZIP)" : "AUTHORING WORKSPACE",
    ...(auditMode ? {} : { releaseNotes: getStudioReleaseNotesDraft() }),
    diff,
    isReviewedFn: (it) => isStudioReviewItemReviewed(it.id, it.reviewFingerprint, auditMode)
  };

  const grid = studioEl("div", "studio-review-grid");
  const rail = studioEl("aside", "studio-review-queue-rail", undefined, "studio-review-queue-rail");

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

  const rerenderInPlace = (): void => {
    paneHost.textContent = "";
    if (statReadout?.parentElement) paneHost.appendChild(statReadout.parentElement);
    mountStudioReviewWorkbench(options);
  };

  const statusBar = studioEl("div", "studio-review-filter-bar", undefined, "studio-review-status-filters");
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
      activeStatusFilter === id ? "studio-review-filter-chip active" : "studio-review-filter-chip",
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

  const fleetChipLabel = diff.etopsEnabledAnywhere ? "FLEET / ETOPS" : "FLEET";
  const sectionBar = studioEl("div", "studio-review-filter-bar", undefined, "studio-review-section-filters");
  sectionBar.setAttribute("role", "group");
  sectionBar.setAttribute("aria-label", "PACK SECTION FILTER");
  for (const [id, lbl] of [
    ["all", "ALL"],
    ["profile", "PROFILE"],
    ["fleet", fleetChipLabel],
    ["docs", "DOCS"],
    ["tasks", "TASKS"],
    ["loto", "LOTO"],
    ["phone_links", "PHONE & LINKS"]
  ] as const) {
    const chip = studioBtn(
      lbl,
      activeSectionFilter === id ? "studio-review-filter-chip active" : "studio-review-filter-chip",
      () => {
        if (activeSectionFilter === id) return;
        runActiveReviewBinaryTeardown();
        activeSectionFilter = id;
        rerenderInPlace();
      }
    );
    chip.dataset.reviewSectionFilter = id;
    sectionBar.appendChild(chip);
  }
  rail.appendChild(sectionBar);

  const stepByDelta = (delta: -1 | 1): void => {
    if (filteredItems.length <= 1 || activeIndex < 0) return;
    const nextIdx = activeIndex + delta;
    if (nextIdx < 0 || nextIdx >= filteredItems.length) return;
    runActiveReviewBinaryTeardown();
    selectedReviewItemId = filteredItems[nextIdx]!.id;
    rerenderInPlace();
  };

  const stepperBar = studioEl("div", "studio-review-stepper-bar");
  const prevBtn = studioBtn("", "btn-secondary btn-xs btn-with-icon", () => stepByDelta(-1), "btn-studio-review-prev");
  prevBtn.disabled = activeIndex <= 0;
  prevBtn.append(createReviewHorizChevronSvg("left"), document.createTextNode("PREV"));

  const nextBtn = studioBtn("", "btn-secondary btn-xs btn-with-icon", () => stepByDelta(1), "btn-studio-review-next");
  nextBtn.disabled = activeIndex < 0 || activeIndex >= filteredItems.length - 1;
  nextBtn.append(document.createTextNode("NEXT"), createReviewHorizChevronSvg("right"));
  stepperBar.append(prevBtn, nextBtn);

  if (activeItem) {
    const isRev = isStudioReviewItemReviewed(activeItem.id, activeItem.reviewFingerprint, auditMode);
    const railMarkBtn = studioBtn(
      "",
      isRev ? "btn-success btn-xs btn-with-icon" : "btn-secondary btn-xs btn-with-icon",
      () => {
        toggleStudioReviewItemReviewed(activeItem.id, activeItem.reviewFingerprint, auditMode);
      },
      "btn-studio-review-mark-reviewed"
    );
    if (isRev) {
      railMarkBtn.append(createStatusSilhouette("verified"), document.createTextNode("REVIEWED"));
    } else {
      railMarkBtn.textContent = "MARK REVIEWED";
    }
    stepperBar.appendChild(railMarkBtn);
  }
  rail.appendChild(stepperBar);

  const queueList = studioEl("div", "studio-review-queue-list", undefined, "studio-review-queue-list");
  if (diff.items.length === 0) {
    queueList.appendChild(studioEl("div", "empty-note", "NO CHANGES DETECTED", "studio-review-empty-clean"));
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
      const isRev = isStudioReviewItemReviewed(item.id, item.reviewFingerprint, auditMode);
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
      stack.append(
        studioEl("span", "studio-row-primary", item.title),
        studioEl("span", "studio-row-meta slashed-nums", item.meta)
      );
      const flags = studioEl("span", "studio-review-queue-flags");
      if (diff.etopsEnabledAnywhere && item.etopsChanged) {
        const ep = studioEl("span", "studio-review-etops-pill");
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

  const inspectorHost = studioEl("section", "studio-review-inspector-pane", undefined, "studio-review-inspector-pane");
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
      auditMode,
      pack,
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
  if (typeof window !== "undefined") window.addEventListener("keydown", activeKeyHandler);

  grid.append(rail, inspectorHost);
  root.appendChild(grid);
  paneHost.appendChild(root);
}
