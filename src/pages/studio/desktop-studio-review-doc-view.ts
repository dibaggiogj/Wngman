import type { LinkedCardToken } from "@features/doc-viewer/viewer-modal";
import type {
  NormalizedStudioDocSnap,
  StudioComparablePackSnapshot
} from "@pages/studio/studio-diff-engine";
import {
  getPrewarmedStudioCardTokenizer,
  prewarmStudioCardTokenizer
} from "@pages/studio/studio-docs-folders";
import { mountStudioReviewBinaryCompare } from "@pages/studio/studio-review-binary";
import {
  appendAlignedOrderedSection,
  appendSplitChipSetRow,
  appendSplitFieldRow,
  formatEtopsScopeReadout
} from "@pages/studio/studio-review-doc-task-view";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { formatByteSize } from "@shared/lib/format";

function extractDetectedCardChips(
  body: string,
  tokenize: (raw: string) => LinkedCardToken[]
): string[] {
  if (!body.trim()) return [];
  const seen = new Set<string>();
  const chips: string[] = [];
  for (const tok of tokenize(body)) {
    if (tok.kind === "phone") {
      const label = `PHONE: ${tok.display}`;
      if (!seen.has(label)) {
        seen.add(label);
        chips.push(label);
      }
    } else if (tok.kind === "url") {
      const label = `HTTPS: ${tok.label} (${tok.host})`;
      if (!seen.has(label)) {
        seen.add(label);
        chips.push(label);
      }
    }
  }
  return chips;
}

function shortShaLabel(sha: string): string {
  return sha ? sha.slice(0, 12).toUpperCase() : "IN-MEMORY";
}

export function renderStudioReviewDocBody(params: {
  readonly host: HTMLElement;
  readonly leftDoc: NormalizedStudioDocSnap | null;
  readonly rightDoc: NormalizedStudioDocSnap | null;
  readonly showItemEtops: boolean;
  readonly changedOnly: boolean;
  readonly baselineSnap: StudioComparablePackSnapshot | null;
  readonly proposedSnap: StudioComparablePackSnapshot;
  readonly leftColLabel: string;
  readonly rightColLabel: string;
  readonly registerBinaryTeardown: (fn: (() => void) | null) => void;
}): number {
  const {
    host,
    leftDoc,
    rightDoc,
    showItemEtops,
    changedOnly,
    baselineSnap,
    proposedSnap,
    leftColLabel,
    rightColLabel,
    registerBinaryTeardown
  } = params;
  const refDoc = rightDoc ?? leftDoc;
  if (!refDoc) return 0;

  let count = 0;
  const kindLabel = (d: NormalizedStudioDocSnap | null): string | null =>
    !d ? null : d.kind === "card" ? "QUICK REF CARD" : d.kind === "pdf" ? "PDF DOCUMENT" : "IMAGE";
  const effChips = (d: NormalizedStudioDocSnap | null): readonly string[] | null =>
    !d ? null : d.allFleets || d.fleets.length === 0 ? ["GENERAL (ALL FLEETS)"] : d.fleets;

  const addDocRow = (
    label: string,
    leftValue: string | null,
    rightValue: string | null,
    numeric = false,
    compareLeft?: string | null,
    compareRight?: string | null,
    forceModified = false
  ): void => {
    if (
      appendSplitFieldRow({
        host,
        label,
        leftValue,
        rightValue,
        changedOnly,
        ...(numeric ? { numeric: true } : {}),
        ...(compareLeft !== undefined ? { compareLeft } : {}),
        ...(compareRight !== undefined ? { compareRight } : {}),
        ...(forceModified ? { forceModified: true } : {})
      })
    ) {
      count += 1;
    }
  };

  addDocRow("DOCUMENT TYPE", kindLabel(leftDoc), kindLabel(rightDoc));
  addDocRow("TITLE", leftDoc?.title ?? null, rightDoc?.title ?? null);
  addDocRow("FOLDER", leftDoc?.folderTrail ?? null, rightDoc?.folderTrail ?? null);
  addDocRow("ATA CHAPTER", leftDoc?.ata ?? null, rightDoc?.ata ?? null, true);
  if (
    appendSplitChipSetRow({
      host,
      label: "FLEET EFFECTIVITY",
      leftChips: effChips(leftDoc),
      rightChips: effChips(rightDoc),
      changedOnly
    })
  ) {
    count += 1;
  }
  addDocRow(
    "PIN TO TOP",
    leftDoc ? (leftDoc.pinned ? "PINNED TO TOP" : "STANDARD") : null,
    rightDoc ? (rightDoc.pinned ? "PINNED TO TOP" : "STANDARD") : null
  );
  if (showItemEtops) {
    addDocRow(
      "ETOPS SCOPE",
      leftDoc ? formatEtopsScopeReadout(leftDoc.etopsScope, leftDoc.allFleets) : null,
      rightDoc ? formatEtopsScopeReadout(rightDoc.etopsScope, rightDoc.allFleets) : null
    );
  }
  addDocRow(
    "NOTES",
    leftDoc ? leftDoc.notes || "NONE" : null,
    rightDoc ? rightDoc.notes || "NONE" : null
  );

  if (refDoc.kind === "card") {
    const splitLines = (d: NormalizedStudioDocSnap | null): string[] =>
      !d || !d.cardBody ? [] : d.cardBody.split("\n");
    count += appendAlignedOrderedSection({
      host,
      groupTitle: "CARD BODY",
      leftExists: Boolean(leftDoc),
      rightExists: Boolean(rightDoc),
      leftItems: splitLines(leftDoc),
      rightItems: splitLines(rightDoc),
      changedOnly,
      exactKeyFn: (ln) => ln,
      pairIdentityFn: () => true,
      formatItem: (ln) => ln || " ",
      rowPrefix: "LINE"
    });

    const chipHost = studioEl(
      "div",
      "studio-detail-pane",
      undefined,
      "studio-review-card-chips-host"
    );
    const renderChipsWith = (tokenize: (raw: string) => LinkedCardToken[]): boolean => {
      chipHost.textContent = "";
      return appendSplitChipSetRow({
        host: chipHost,
        label: "PHONE & LINK CHIPS",
        leftChips: leftDoc ? extractDetectedCardChips(leftDoc.cardBody, tokenize) : null,
        rightChips: rightDoc ? extractDetectedCardChips(rightDoc.cardBody, tokenize) : null,
        changedOnly,
        emptyLabel: "NO DETECTED PHONE OR HTTPS CHIPS"
      });
    };
    const syncTokenizer = getPrewarmedStudioCardTokenizer();
    if (syncTokenizer) {
      if (renderChipsWith(syncTokenizer)) {
        host.appendChild(chipHost);
        count += 1;
      }
    } else {
      host.appendChild(chipHost);
      void prewarmStudioCardTokenizer().then((tok) => {
        if (chipHost.isConnected) renderChipsWith(tok);
      });
    }
    return count;
  }

  // Binary PDF / Image: Metadata-First with Zero Eager Decompression
  addDocRow("FILE NAME", leftDoc?.fileName ?? null, rightDoc?.fileName ?? null, true);
  addDocRow(
    "FILE SIZE",
    leftDoc ? formatByteSize(leftDoc.fileSize) : null,
    rightDoc ? formatByteSize(rightDoc.fileSize) : null,
    true,
    leftDoc ? String(leftDoc.fileSize) : null,
    rightDoc ? String(rightDoc.fileSize) : null
  );

  const bothExist = Boolean(leftDoc && rightDoc);
  const binaryReplaced = Boolean(leftDoc && rightDoc && leftDoc.contentKey !== rightDoc.contentKey);
  const leftShaStatus = !leftDoc
    ? null
    : bothExist
      ? `${binaryReplaced ? "FILE REPLACED" : "FILE UNCHANGED"} • SHA-256 ${shortShaLabel(leftDoc.sha256)}`
      : `RETIRED BINARY • SHA-256 ${shortShaLabel(leftDoc.sha256)}`;
  const rightShaStatus = !rightDoc
    ? null
    : bothExist
      ? `${binaryReplaced ? "FILE REPLACED" : "FILE UNCHANGED"} • SHA-256 ${shortShaLabel(rightDoc.sha256)}`
      : `ADDED BINARY • SHA-256 ${shortShaLabel(rightDoc.sha256)}`;

  addDocRow(
    "BINARY PAYLOAD (PASS-1 SHA-256)",
    leftShaStatus,
    rightShaStatus,
    true,
    leftDoc?.contentKey ?? null,
    rightDoc?.contentKey ?? null,
    binaryReplaced
  );

  const binKind: "pdf" | "image" = refDoc.kind === "pdf" ? "pdf" : "image";
  const isDualCompare = bothExist && binaryReplaced;
  const actionLabel = isDualCompare
    ? binKind === "pdf"
      ? "COMPARE PDF PAGES"
      : "COMPARE IMAGES"
    : binKind === "pdf"
      ? "PREVIEW PDF"
      : "PREVIEW IMAGE";
  const actionBtnId = isDualCompare
    ? binKind === "pdf"
      ? "btn-studio-review-compare-pdf"
      : "btn-studio-review-compare-images"
    : binKind === "pdf"
      ? "btn-studio-review-preview-pdf"
      : "btn-studio-review-preview-image";

  const actionBar = studioEl(
    "div",
    "studio-inline-actions",
    undefined,
    "studio-review-binary-action-bar"
  );
  const stageHost = studioEl(
    "div",
    "studio-detail-pane",
    undefined,
    "studio-review-binary-stage-host"
  );
  const launchBtn = studioBtn(
    actionLabel,
    isDualCompare ? "btn-primary" : "btn-secondary",
    () => {
      launchBtn.disabled = true;
      const handle = mountStudioReviewBinaryCompare({
        hostEl: stageHost,
        docId: refDoc.packItemId,
        kind: binKind,
        mode: isDualCompare ? "compare" : "preview_single",
        baselineSnap,
        proposedSnap,
        leftColLabel,
        rightColLabel,
        onClose: () => {
          registerBinaryTeardown(null);
          launchBtn.disabled = false;
        }
      });
      registerBinaryTeardown(() => {
        handle.destroy();
        launchBtn.disabled = false;
      });
    },
    actionBtnId
  );
  actionBar.append(
    launchBtn,
    studioEl(
      "span",
      "studio-g2-note",
      isDualCompare
        ? "LAZY RAM EXTRACT — ONLY THIS DOCUMENT PAIR UNPACKS ON DEMAND"
        : "METADATA-FIRST — BINARY STAYS COMPRESSED UNTIL PREVIEWED"
    )
  );
  host.append(actionBar, stageHost);
  return Math.max(1, count);
}
