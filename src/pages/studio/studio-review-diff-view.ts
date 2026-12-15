import { focusStudioItemFromDiff } from "@pages/studio/studio-changes-modals";
import type {
  StudioComparablePackSnapshot,
  StudioComputedReviewDiff,
  StudioReviewDiffItem
} from "@pages/studio/studio-diff-engine";
import { formatStudioReviewSectionLabel } from "@pages/studio/studio-review-print";
import {
  isStudioReviewItemReviewed,
  toggleStudioReviewItemReviewed,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { createStatusSilhouette } from "@shared/ui/icons";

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

export function renderStudioReviewEntityInspector(
  options: RenderStudioReviewInspectorOptions
): void {
  const { hostEl, item, diff, auditMode, pack, onBeforeNavigateOut } = options;
  hostEl.textContent = "";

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

  hostEl.append(
    head,
    studioEl("div", "studio-row-meta slashed-nums", item.meta)
  );
}
