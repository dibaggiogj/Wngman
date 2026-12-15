import { sanitizeReleaseNotesText } from "@pages/studio/studio-changelog";
import type {
  StudioComputedReviewDiff,
  StudioReviewDiffItem,
  StudioReviewSectionId
} from "@pages/studio/studio-diff-engine";
import { studioEl } from "@pages/studio/studio-tabs-view";

const QA_PRINT_SHEET_ID = "studio-qa-print-sheet";
const QA_PRINT_BODY_CLASS = "studio-printing-qa";

let qaPrintCleanupTimer: ReturnType<typeof setTimeout> | null = null;

const SECTION_ORDER: readonly StudioReviewSectionId[] = [
  "profile",
  "fleet",
  "docs",
  "tasks",
  "loto",
  "phone_links"
];

export function formatStudioReviewSectionLabel(
  section: StudioReviewSectionId,
  etopsEnabledAnywhere: boolean
): string {
  if (section === "profile") return "COMPANY PROFILE";
  if (section === "fleet") return etopsEnabledAnywhere ? "FLEET / ETOPS" : "FLEET";
  if (section === "docs") return "DOCUMENTS";
  if (section === "tasks") return "TASKS";
  if (section === "loto") return "LOTO CONFIG";
  return "PHONE & LINKS";
}

export interface StudioQaSummaryModel {
  readonly packName: string;
  readonly packId: string;
  readonly baselineLabel: string;
  readonly proposedVersion: string;
  readonly modeLabel: string;
  readonly releaseNotes?: string;
  readonly diff: StudioComputedReviewDiff;
  readonly isReviewedFn: (item: StudioReviewDiffItem) => boolean;
}

export function formatStudioReviewQaSummaryText(
  model: StudioQaSummaryModel
): string {
  const titleName = model.packName.trim() || "UNTITLED PACK";
  const verLabel = model.proposedVersion.trim()
    ? `V${model.proposedVersion.trim().toUpperCase()}`
    : "DRAFT";
  const total = model.diff.items.length;
  const reviewedCount = model.diff.items.filter(model.isReviewedFn).length;

  const lines: string[] = [
    `DOWNLOCK STUDIO — QA REVIEW SUMMARY`,
    `${titleName} (${model.packId}) — ${verLabel} (${model.baselineLabel})`,
    `MODE: ${model.modeLabel}`,
    `SUMMARY: +${model.diff.addedCount} ADDED • ~${model.diff.modifiedCount} MODIFIED • -${model.diff.retiredCount} RETIRED`,
    `QA SIGN-OFF: REVIEWED ${reviewedCount} / ${total}`
  ];

  const cleanNotes = sanitizeReleaseNotesText(model.releaseNotes);
  if (cleanNotes) {
    lines.push("", `RELEASE NOTES: ${cleanNotes}`);
  }

  if (total === 0) {
    lines.push("", "NO CHANGES DETECTED.");
    return lines.join("\n");
  }

  for (const sec of SECTION_ORDER) {
    const bucket = model.diff.items.filter((it) => it.section === sec);
    if (bucket.length === 0) continue;
    lines.push(
      "",
      `[${formatStudioReviewSectionLabel(sec, model.diff.etopsEnabledAnywhere)}]`
    );
    for (const item of bucket) {
      const check = model.isReviewedFn(item) ? "[X]" : "[ ]";
      const sym =
        item.change === "added" ? "+" : item.change === "modified" ? "~" : "-";
      const etopsTag =
        model.diff.etopsEnabledAnywhere && item.etopsChanged ? " [ETOPS]" : "";
      lines.push(
        `  ${check} ${sym} ${item.title}${item.meta ? ` (${item.meta})` : ""}${etopsTag}`
      );
    }
  }

  return lines.join("\n");
}

export function cleanupStudioReviewQaPrintSheet(): void {
  if (qaPrintCleanupTimer) {
    clearTimeout(qaPrintCleanupTimer);
    qaPrintCleanupTimer = null;
  }
  if (typeof document === "undefined") return;
  document.getElementById(QA_PRINT_SHEET_ID)?.remove();
  document.body?.classList.remove(QA_PRINT_BODY_CLASS);
}

export function buildStudioReviewQaPrintDom(
  hostEl: HTMLElement,
  model: StudioQaSummaryModel
): void {
  hostEl.textContent = "";
  const titleName = model.packName.trim() || "UNTITLED PACK";
  const verLabel = model.proposedVersion.trim()
    ? `V${model.proposedVersion.trim().toUpperCase()}`
    : "DRAFT";
  const total = model.diff.items.length;
  const reviewedCount = model.diff.items.filter(model.isReviewedFn).length;

  const head = studioEl("div", "studio-qa-print-head");
  head.append(
    studioEl("h2", "studio-qa-print-title", "DOWNLOCK STUDIO — PACK QA SIGN-OFF REPORT"),
    studioEl(
      "div",
      "studio-qa-print-meta slashed-nums",
      `${titleName} (${model.packId}) • ${verLabel} • ${model.baselineLabel} • ${model.modeLabel}`
    ),
    studioEl(
      "div",
      "studio-qa-print-meta slashed-nums",
      `+${model.diff.addedCount} ADDED • ~${model.diff.modifiedCount} MODIFIED • -${model.diff.retiredCount} RETIRED • REVIEWED: ${reviewedCount} / ${total}`
    )
  );
  hostEl.appendChild(head);

  const cleanNotes = sanitizeReleaseNotesText(model.releaseNotes);
  if (cleanNotes) {
    hostEl.appendChild(
      studioEl("p", "studio-qa-print-notes", `RELEASE NOTES: ${cleanNotes}`)
    );
  }

  if (total === 0) {
    hostEl.appendChild(
      studioEl("div", "studio-qa-print-empty", "NO CHANGES DETECTED AGAINST BASELINE.")
    );
  } else {
    for (const sec of SECTION_ORDER) {
      const bucket = model.diff.items.filter((it) => it.section === sec);
      if (bucket.length === 0) continue;
      const secWrap = studioEl("section", "studio-qa-print-sec");
      secWrap.appendChild(
        studioEl(
          "h3",
          "studio-qa-print-sec-title slashed-nums",
          `${formatStudioReviewSectionLabel(sec, model.diff.etopsEnabledAnywhere)} (${bucket.length})`
        )
      );
      for (const item of bucket) {
        const check = model.isReviewedFn(item) ? "[✓]" : "[ ]";
        const sym =
          item.change === "added"
            ? "+ ADDED"
            : item.change === "modified"
              ? "~ MODIFIED"
              : "- RETIRED";
        const etopsTag =
          model.diff.etopsEnabledAnywhere && item.etopsChanged
            ? " • ETOPS CHANGE"
            : "";
        const row = studioEl(
          "div",
          "studio-qa-print-row slashed-nums",
          `${check} ${sym} — ${item.title}${item.meta ? ` (${item.meta})` : ""}${etopsTag}`
        );
        secWrap.appendChild(row);
      }
      hostEl.appendChild(secWrap);
    }
  }

  const signOff = studioEl(
    "div",
    "studio-qa-print-signoff",
    "REVIEWER NAME / SIGNATURE: ____________________________    DATE (UTC): ________________"
  );
  hostEl.appendChild(signOff);
}

export function printStudioReviewQaReport(model: StudioQaSummaryModel): boolean {
  cleanupStudioReviewQaPrintSheet();
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }

  const sheet = document.createElement("div");
  sheet.id = QA_PRINT_SHEET_ID;
  sheet.className = "studio-qa-print-sheet";
  buildStudioReviewQaPrintDom(sheet, model);

  document.body.appendChild(sheet);
  document.body.classList.add(QA_PRINT_BODY_CLASS);

  const onAfterPrint = (): void => {
    window.removeEventListener("afterprint", onAfterPrint);
    cleanupStudioReviewQaPrintSheet();
  };
  window.addEventListener("afterprint", onAfterPrint, { once: true });
  if (typeof window.print === "function") {
    window.print();
  }
  qaPrintCleanupTimer = setTimeout(() => {
    window.removeEventListener("afterprint", onAfterPrint);
    cleanupStudioReviewQaPrintSheet();
  }, 1200);
  return true;
}
