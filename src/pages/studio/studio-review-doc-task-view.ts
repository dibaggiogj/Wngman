import type { LinkedCardToken } from "@features/doc-viewer/viewer-modal";
import {
  alignOrderedItemsLcs,
  type NormalizedStudioDocSnap,
  type NormalizedStudioTaskLotoStepSnap,
  type NormalizedStudioTaskSnap,
  type StudioComparablePackSnapshot
} from "@pages/studio/studio-diff-engine";
import {
  getPrewarmedStudioCardTokenizer,
  prewarmStudioCardTokenizer
} from "@pages/studio/studio-docs-folders";
import { mountStudioReviewBinaryCompare } from "@pages/studio/studio-review-binary";
import { studioBtn, studioEl } from "@pages/studio/studio-tabs-view";
import { formatByteSize } from "@shared/lib/format";

export type DiffCellVisualState = "unchanged" | "modified" | "added" | "removed" | "spacer";

export function buildDiffSpacerCell(label: string): HTMLElement {
  const cell = studioEl("div", "studio-review-cell is-spacer");
  cell.appendChild(studioEl("span", "studio-review-spacer-text", label));
  return cell;
}

export function buildDiffValueCell(params: {
  readonly label: string;
  readonly value: string | HTMLElement;
  readonly state: Exclude<DiffCellVisualState, "spacer">;
  readonly numeric?: boolean;
}): HTMLElement {
  const { label, value, state, numeric } = params;
  const cell = studioEl("div", state === "unchanged" ? "studio-review-cell" : `studio-review-cell is-${state}`);
  const top = studioEl("div", "studio-review-cell-top");
  top.appendChild(
    studioEl("span", numeric ? "studio-review-field-label slashed-nums" : "studio-review-field-label", label)
  );
  if (state !== "unchanged") {
    const cue = state === "modified" ? "~ MODIFIED" : state === "added" ? "+ ADDED" : "- REMOVED";
    top.appendChild(studioEl("span", `studio-review-cue-badge is-${state}`, cue));
  }
  cell.appendChild(top);
  cell.appendChild(
    typeof value === "string"
      ? studioEl("div", numeric ? "studio-review-field-val slashed-nums" : "studio-review-field-val", value)
      : value
  );
  return cell;
}

export function appendSplitFieldRow(params: {
  readonly host: HTMLElement;
  readonly label: string;
  readonly leftValue: string | null;
  readonly rightValue: string | null;
  readonly changedOnly: boolean;
  readonly compareLeft?: string | null;
  readonly compareRight?: string | null;
  readonly numeric?: boolean;
  readonly forceModified?: boolean;
}): boolean {
  const { host, label, leftValue, rightValue, changedOnly, compareLeft, compareRight, numeric, forceModified } = params;
  const hasLeft = leftValue !== null;
  const hasRight = rightValue !== null;
  if (!hasLeft && !hasRight) return false;

  const normL = compareLeft !== undefined ? compareLeft : leftValue;
  const normR = compareRight !== undefined ? compareRight : rightValue;
  const isUnchanged = hasLeft && hasRight && !forceModified && normL === normR;
  if (isUnchanged && changedOnly) return false;

  const numOpt = numeric ? { numeric: true as const } : {};
  const row = studioEl("div", "studio-review-split-row");
  if (hasLeft && hasRight) {
    const st = isUnchanged ? "unchanged" : "modified";
    row.append(
      buildDiffValueCell({ label, value: leftValue, state: st, ...numOpt }),
      buildDiffValueCell({ label, value: rightValue, state: st, ...numOpt })
    );
  } else if (!hasLeft && hasRight) {
    row.append(
      buildDiffSpacerCell("— NOT IN BASELINE —"),
      buildDiffValueCell({ label, value: rightValue, state: "added", ...numOpt })
    );
  } else if (hasLeft && !hasRight) {
    row.append(
      buildDiffValueCell({ label, value: leftValue, state: "removed", ...numOpt }),
      buildDiffSpacerCell("— REMOVED —")
    );
  }
  host.appendChild(row);
  return true;
}

function buildChipListEl(
  chips: readonly string[],
  otherSet: ReadonlySet<string> | null,
  diffPolarity: "added" | "removed" | "compare_left" | "compare_right" | "unchanged",
  emptyFallback: string
): HTMLElement {
  const wrap = studioEl("div", "studio-chip-row");
  if (chips.length === 0) {
    wrap.appendChild(studioEl("span", "studio-review-field-val", emptyFallback));
    return wrap;
  }
  for (const ch of chips) {
    let cls = "studio-review-eff-chip slashed-nums";
    let text = ch;
    if (diffPolarity === "added") {
      cls += " is-added";
      text = `+ ${ch}`;
    } else if (diffPolarity === "removed") {
      cls += " is-removed";
      text = `- ${ch}`;
    } else if (diffPolarity === "compare_left" && otherSet && !otherSet.has(ch)) {
      cls += " is-removed";
      text = `- ${ch}`;
    } else if (diffPolarity === "compare_right" && otherSet && !otherSet.has(ch)) {
      cls += " is-added";
      text = `+ ${ch}`;
    }
    wrap.appendChild(studioEl("span", cls, text));
  }
  return wrap;
}

export function appendSplitChipSetRow(params: {
  readonly host: HTMLElement;
  readonly label: string;
  readonly leftChips: readonly string[] | null;
  readonly rightChips: readonly string[] | null;
  readonly changedOnly: boolean;
  readonly emptyLabel?: string;
}): boolean {
  const { host, label, leftChips, rightChips, changedOnly, emptyLabel = "NONE" } = params;
  const hasLeft = leftChips !== null;
  const hasRight = rightChips !== null;
  if (!hasLeft && !hasRight) return false;

  const isSame =
    hasLeft &&
    hasRight &&
    leftChips.length === rightChips.length &&
    leftChips.every((v, idx) => v === rightChips[idx]);
  if (isSame && changedOnly) return false;

  const row = studioEl("div", "studio-review-split-row");
  if (hasLeft && hasRight) {
    if (isSame) {
      row.append(
        buildDiffValueCell({ label, value: buildChipListEl(leftChips, null, "unchanged", emptyLabel), state: "unchanged" }),
        buildDiffValueCell({ label, value: buildChipListEl(rightChips, null, "unchanged", emptyLabel), state: "unchanged" })
      );
    } else {
      const leftSet = new Set(leftChips);
      const rightSet = new Set(rightChips);
      row.append(
        buildDiffValueCell({ label, value: buildChipListEl(leftChips, rightSet, "compare_left", emptyLabel), state: "modified" }),
        buildDiffValueCell({ label, value: buildChipListEl(rightChips, leftSet, "compare_right", emptyLabel), state: "modified" })
      );
    }
  } else if (!hasLeft && hasRight) {
    row.append(
      buildDiffSpacerCell("— NOT IN BASELINE —"),
      buildDiffValueCell({ label, value: buildChipListEl(rightChips, null, "added", emptyLabel), state: "added" })
    );
  } else if (hasLeft && !hasRight) {
    row.append(
      buildDiffValueCell({ label, value: buildChipListEl(leftChips, null, "removed", emptyLabel), state: "removed" }),
      buildDiffSpacerCell("— REMOVED —")
    );
  }
  host.appendChild(row);
  return true;
}

export function formatEtopsScopeReadout(
  scope: { readonly etops: boolean; readonly nonEtops: boolean },
  isGeneral = false
): string {
  if (isGeneral) return "ALL TAILS (GENERAL)";
  if (scope.etops && scope.nonEtops) return "ALL TAILS (ETOPS & NON-ETOPS)";
  if (scope.etops) return "ETOPS TAILS ONLY";
  if (scope.nonEtops) return "NON-ETOPS TAILS ONLY";
  return "UNASSIGNED";
}

function formatTaskEtopsSignificantReadout(task: NormalizedStudioTaskSnap): string {
  if (task.etopsSignificantOverride === "on") return "ETOPS SIGNIFICANT (FORCED ON)";
  if (task.etopsSignificantOverride === "off") return "NOT ETOPS SIGNIFICANT (FORCED OFF)";
  if (task.effectiveEtopsSignificant) {
    return task.autoMatchedAta
      ? `ETOPS SIGNIFICANT (AUTO ATA ${task.autoMatchedAta})`
      : "ETOPS SIGNIFICANT (AUTO)";
  }
  return "STANDARD (NOT ETOPS SIGNIFICANT)";
}

function formatLotoStepText(step: NormalizedStudioTaskLotoStepSnap): string {
  const parts = [step.typeLabel];
  if (step.location) parts.push(step.location);
  if (step.description) parts.push(step.description);
  if (step.customSummary) parts.push(step.customSummary);
  return parts.join(" — ");
}

export function appendAlignedOrderedSection<T>(params: {
  readonly host: HTMLElement;
  readonly groupTitle: string;
  readonly leftExists: boolean;
  readonly rightExists: boolean;
  readonly leftItems: readonly T[];
  readonly rightItems: readonly T[];
  readonly changedOnly: boolean;
  readonly exactKeyFn: (item: T) => string;
  readonly pairIdentityFn?: (left: T, right: T) => boolean;
  readonly formatItem: (item: T) => string;
  readonly rowPrefix: string;
}): number {
  const {
    host,
    groupTitle,
    leftExists,
    rightExists,
    leftItems,
    rightItems,
    changedOnly,
    exactKeyFn,
    pairIdentityFn,
    formatItem,
    rowPrefix
  } = params;

  const sectionFrag = document.createDocumentFragment();
  sectionFrag.appendChild(studioEl("h4", "studio-review-group-title", groupTitle));
  let rendered = 0;

  if (leftItems.length === 0 && rightItems.length === 0) {
    if (!changedOnly && (leftExists || rightExists)) {
      const row = studioEl("div", "studio-review-split-row");
      row.append(
        leftExists
          ? buildDiffValueCell({ label: groupTitle, value: "NONE", state: "unchanged" })
          : buildDiffSpacerCell("— NOT IN BASELINE —"),
        rightExists
          ? buildDiffValueCell({ label: groupTitle, value: "NONE", state: "unchanged" })
          : buildDiffSpacerCell("— REMOVED —")
      );
      sectionFrag.appendChild(row);
      rendered += 1;
    }
  } else {
    const aligned = alignOrderedItemsLcs(leftItems, rightItems, exactKeyFn, pairIdentityFn);
    for (const entry of aligned) {
      if (entry.status === "unchanged" && changedOnly) continue;
      const row = studioEl("div", "studio-review-split-row");
      if (entry.status === "unchanged" || entry.status === "modified") {
        row.append(
          buildDiffValueCell({
            label: `${rowPrefix} ${entry.leftIndex + 1}`,
            value: formatItem(entry.left),
            state: entry.status,
            numeric: true
          }),
          buildDiffValueCell({
            label: `${rowPrefix} ${entry.rightIndex + 1}`,
            value: formatItem(entry.right),
            state: entry.status,
            numeric: true
          })
        );
      } else if (entry.status === "added") {
        row.append(
          buildDiffSpacerCell("— NOT IN BASELINE —"),
          buildDiffValueCell({
            label: `${rowPrefix} ${entry.rightIndex + 1}`,
            value: formatItem(entry.right),
            state: "added",
            numeric: true
          })
        );
      } else {
        row.append(
          buildDiffValueCell({
            label: `${rowPrefix} ${entry.leftIndex + 1}`,
            value: formatItem(entry.left),
            state: "removed",
            numeric: true
          }),
          buildDiffSpacerCell("— REMOVED —")
        );
      }
      sectionFrag.appendChild(row);
      rendered += 1;
    }
  }

  if (rendered > 0) host.appendChild(sectionFrag);
  return rendered;
}

export function renderStudioReviewTaskBody(params: {
  readonly host: HTMLElement;
  readonly leftTask: NormalizedStudioTaskSnap | null;
  readonly rightTask: NormalizedStudioTaskSnap | null;
  readonly showItemEtops: boolean;
  readonly changedOnly: boolean;
}): number {
  const { host, leftTask, rightTask, showItemEtops, changedOnly } = params;
  let count = 0;

  const effChips = (t: NormalizedStudioTaskSnap | null): readonly string[] | null =>
    !t ? null : t.allFleets || t.fleets.length === 0 ? ["ALL FLEETS"] : t.fleets;

  const addRow = (
    label: string,
    leftValue: string | null,
    rightValue: string | null,
    numeric = false,
    compareLeft?: string | null,
    compareRight?: string | null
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
        ...(compareRight !== undefined ? { compareRight } : {})
      })
    ) {
      count += 1;
    }
  };

  addRow("TITLE", leftTask?.title ?? null, rightTask?.title ?? null);
  addRow("ATA CHAPTER", leftTask?.ata ?? null, rightTask?.ata ?? null, true);
  if (appendSplitChipSetRow({ host, label: "FLEET EFFECTIVITY", leftChips: effChips(leftTask), rightChips: effChips(rightTask), changedOnly })) count += 1;

  if (showItemEtops) {
    addRow(
      "ETOPS SCOPE",
      leftTask ? formatEtopsScopeReadout(leftTask.etopsScope) : null,
      rightTask ? formatEtopsScopeReadout(rightTask.etopsScope) : null
    );
    addRow(
      "ETOPS SIGNIFICANT",
      leftTask ? formatTaskEtopsSignificantReadout(leftTask) : null,
      rightTask ? formatTaskEtopsSignificantReadout(rightTask) : null,
      true,
      leftTask ? `${leftTask.etopsSignificantOverride}:${leftTask.effectiveEtopsSignificant}` : null,
      rightTask ? `${rightTask.etopsSignificantOverride}:${rightTask.effectiveEtopsSignificant}` : null
    );
  }

  count += appendAlignedOrderedSection({
    host,
    groupTitle: "LOTO STEPS",
    leftExists: Boolean(leftTask),
    rightExists: Boolean(rightTask),
    leftItems: leftTask?.lotoSteps ?? [],
    rightItems: rightTask?.lotoSteps ?? [],
    changedOnly,
    exactKeyFn: (s) => s.key,
    pairIdentityFn: (l, r) =>
      l.typeId === r.typeId || (Boolean(l.location) && l.location === r.location),
    formatItem: formatLotoStepText,
    rowPrefix: "STEP"
  });

  count += appendAlignedOrderedSection({
    host,
    groupTitle: "COWLS / DOORS",
    leftExists: Boolean(leftTask),
    rightExists: Boolean(rightTask),
    leftItems: leftTask?.cowlSteps ?? [],
    rightItems: rightTask?.cowlSteps ?? [],
    changedOnly,
    exactKeyFn: (c) => `${c.cardId}|${c.label}`,
    pairIdentityFn: (l, r) => l.cardId === r.cardId,
    formatItem: (c) => c.label,
    rowPrefix: "DOOR"
  });

  count += appendAlignedOrderedSection({
    host,
    groupTitle: "NOTES",
    leftExists: Boolean(leftTask),
    rightExists: Boolean(rightTask),
    leftItems: leftTask?.noteSteps ?? [],
    rightItems: rightTask?.noteSteps ?? [],
    changedOnly,
    exactKeyFn: (n) => n.text,
    pairIdentityFn: () => true,
    formatItem: (n) => n.text,
    rowPrefix: "NOTE"
  });

  return count;
}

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
  if (appendSplitChipSetRow({ host, label: "FLEET EFFECTIVITY", leftChips: effChips(leftDoc), rightChips: effChips(rightDoc), changedOnly })) count += 1;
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
    leftDoc ? (leftDoc.notes || "NONE") : null,
    rightDoc ? (rightDoc.notes || "NONE") : null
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

    const chipHost = studioEl("div", "studio-detail-pane", undefined, "studio-review-card-chips-host");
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

  const actionBar = studioEl("div", "studio-inline-actions", undefined, "studio-review-binary-action-bar");
  const stageHost = studioEl("div", "studio-detail-pane", undefined, "studio-review-binary-stage-host");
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
