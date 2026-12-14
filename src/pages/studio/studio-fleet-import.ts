import { normalizeAircraftLaunchTail } from "@entities/aircraft/store-helpers";
import {
  dedupeAndSortFleetRoster,
  type ValidatedFleetRosterEntry
} from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import { buildStudioLabeledField } from "@pages/studio/studio-tabs-view";
import { ALL_KNOWN_FLEETS, normalizeFleetCode } from "@shared/config/fleets";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { createStatusSilhouette } from "@shared/ui/icons";
import {
  openCustomModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

export interface ParsedBulkFleetRosterRow {
  readonly lineNumber: number;
  readonly rawLine: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly duplicateCollapsed?: boolean;
  readonly entry?: ValidatedFleetRosterEntry;
}

export interface ParsedBulkFleetRosterResult {
  readonly rows: readonly ParsedBulkFleetRosterRow[];
  readonly validEntries: readonly ValidatedFleetRosterEntry[];
  readonly errorCount: number;
  readonly duplicateCount: number;
}

function splitCsvOrTsvFleetCells(line: string): string[] {
  if (line.includes("\t")) {
    return line
      .split("\t")
      .map((c) => c.trim().replace(/^"(.*)"$/, "$1").trim());
  }
  const cells: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === "," && !inQuotes) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function isOptionalFleetHeaderRow(cells: readonly string[]): boolean {
  const c0 = (cells[0] ?? "").trim().toUpperCase();
  const c1 = (cells[1] ?? "").trim().toUpperCase();
  const c2 = (cells[2] ?? "").trim().toUpperCase();
  const firstIsHeader =
    c0 === "TAIL" ||
    c0 === "TAIL #" ||
    c0 === "TAIL NUMBER" ||
    c0 === "REGISTRATION" ||
    c0 === "REG" ||
    c0 === "AIRCRAFT";
  const secondOrThirdIsHeader =
    c1 === "NOSE" ||
    c1 === "NOSE #" ||
    c1 === "SHIP" ||
    c1 === "SHIP #" ||
    c1 === "FLEET" ||
    c1 === "FLEET TYPE" ||
    c2 === "FLEET" ||
    c2 === "FLEET TYPE" ||
    c2 === "MODEL";
  return firstIsHeader && secondOrThirdIsHeader;
}

function parseEtopsBooleanCell(
  rawCell: string
):
  | { readonly ok: true; readonly etops: boolean }
  | { readonly ok: false; readonly error: string } {
  const upper = rawCell.trim().toUpperCase();
  if (
    upper === "" ||
    upper === "N" ||
    upper === "NO" ||
    upper === "FALSE" ||
    upper === "0" ||
    upper === "NON-ETOPS" ||
    upper === "NONE"
  ) {
    return { ok: true, etops: false };
  }
  if (
    upper === "Y" ||
    upper === "YES" ||
    upper === "TRUE" ||
    upper === "1" ||
    upper === "ETOPS"
  ) {
    return { ok: true, etops: true };
  }
  return {
    ok: false,
    error: `INVALID ETOPS VALUE "${rawCell.trim()}" (USE YES/NO, Y/N, TRUE/FALSE, 1/0, ETOPS, OR BLANK)`
  };
}

export function parseBulkFleetRosterPaste(
  rawText: string
): ParsedBulkFleetRosterResult {
  const lines = rawText.replace(/\r\n?/g, "\n").split("\n");
  const rawRows: ParsedBulkFleetRosterRow[] = [];
  let nonEmptyIdx = 0;

  lines.forEach((rawLine, idx) => {
    if (!rawLine.trim()) return;
    const cells = splitCsvOrTsvFleetCells(rawLine);
    nonEmptyIdx += 1;
    if (nonEmptyIdx === 1 && isOptionalFleetHeaderRow(cells)) {
      return;
    }
    const lineNumber = idx + 1;
    const rawTail = (cells[0] ?? "").trim();
    if (!rawTail) {
      rawRows.push({
        lineNumber,
        rawLine,
        ok: false,
        error: "MISSING TAIL NUMBER"
      });
      return;
    }
    const tail = normalizeAircraftLaunchTail(rawTail);
    if (!tail || !/^[A-Z0-9][A-Z0-9-]{1,11}$/.test(tail)) {
      rawRows.push({
        lineNumber,
        rawLine,
        ok: false,
        error: `INVALID TAIL NUMBER "${rawTail}"`
      });
      return;
    }

    let rawNose = "";
    let rawFleet = "";
    let rawEtops = "";
    if (
      cells.length === 2 &&
      ALL_KNOWN_FLEETS.includes(normalizeFleetCode(cells[1] ?? ""))
    ) {
      rawFleet = cells[1] ?? "";
    } else {
      rawNose = (cells[1] ?? "").trim().toUpperCase();
      rawFleet = (cells[2] ?? "").trim();
      rawEtops = (cells[3] ?? "").trim();
    }

    if (rawNose && !/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(rawNose)) {
      rawRows.push({
        lineNumber,
        rawLine,
        ok: false,
        error: `INVALID NOSE NUMBER "${rawNose}"`
      });
      return;
    }

    if (!rawFleet) {
      rawRows.push({
        lineNumber,
        rawLine,
        ok: false,
        error: "MISSING FLEET TYPE"
      });
      return;
    }
    const fleet = normalizeFleetCode(rawFleet);
    if (!fleet || !ALL_KNOWN_FLEETS.includes(fleet)) {
      rawRows.push({
        lineNumber,
        rawLine,
        ok: false,
        error: `UNKNOWN FLEET TYPE "${rawFleet}"`
      });
      return;
    }

    const etopsRes = parseEtopsBooleanCell(rawEtops);
    if (!etopsRes.ok) {
      rawRows.push({
        lineNumber,
        rawLine,
        ok: false,
        error: etopsRes.error
      });
      return;
    }

    rawRows.push({
      lineNumber,
      rawLine,
      ok: true,
      entry: {
        tail,
        ...(rawNose ? { nose: rawNose } : {}),
        fleet,
        etops: etopsRes.etops
      }
    });
  });

  // Collapse duplicate normalized tails (later row wins)
  const lastRowIdxByTail = new Map<string, number>();
  rawRows.forEach((r, i) => {
    if (r.ok && r.entry) {
      lastRowIdxByTail.set(r.entry.tail, i);
    }
  });

  let duplicateCount = 0;
  const rows: ParsedBulkFleetRosterRow[] = rawRows.map((r, i) => {
    if (r.ok && r.entry && lastRowIdxByTail.get(r.entry.tail) !== i) {
      duplicateCount += 1;
      return { ...r, duplicateCollapsed: true };
    }
    return r;
  });

  const validEntries = dedupeAndSortFleetRoster(
    rows
      .filter(
        (
          r
        ): r is ParsedBulkFleetRosterRow & {
          readonly entry: ValidatedFleetRosterEntry;
        } => Boolean(r.ok && r.entry && !r.duplicateCollapsed)
      )
      .map((r) => r.entry)
  );
  const errorCount = rows.filter((r) => !r.ok).length;

  return {
    rows,
    validEntries,
    errorCount,
    duplicateCount
  };
}

export function openStudioBulkFleetImportModal(
  pack: StudioWorkspacePack
): void {
  openCustomModal({
    id: "modal_studio_bulk_fleet",
    title: "BULK IMPORT TAIL ROSTER",
    size: "lg",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const etopsEnabled = pack.etopsConfig.mode === "by_tail";
      const formatHint = document.createElement("div");
      formatHint.id = "studio-fleet-bulk-format-hint";
      formatHint.className = "studio-stat-readout";
      formatHint.textContent = etopsEnabled
        ? "COLUMNS: TAIL, NOSE # (OPTIONAL), FLEET, ETOPS (YES/NO OR BLANK)"
        : "COLUMNS: TAIL, NOSE # (OPTIONAL), FLEET";

      const pasteArea = document.createElement("textarea");
      pasteArea.id = "inp-studio-fleet-bulk-paste";
      pasteArea.rows = 7;
      pasteArea.className = "sentence-case";
      pasteArea.placeholder = etopsEnabled
        ? "N8712M, 8712, 737-800, YES\nC-FGDT, 3501, 737-MAX 8, Y\nN963AN, 963, 737-800, NO"
        : "N8712M, 8712, 737-800\nC-FGDT, 3501, 737-MAX 8\nN963AN, 963, 737-800";

      const statusReadout = document.createElement("div");
      statusReadout.id = "studio-fleet-bulk-status";
      statusReadout.className = "studio-stat-readout slashed-nums";
      statusReadout.textContent = "0 ROWS PARSED";

      const previewList = document.createElement("div");
      previewList.id = "studio-fleet-bulk-preview";
      previewList.className = "studio-bulk-preview-list";

      const guard = attachClass2BDirtyGuard(
        handle,
        () => pasteArea.value.trim().length > 0
      );

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.id = "btn-studio-fleet-bulk-confirm";
      confirmBtn.className = "btn-primary";
      confirmBtn.disabled = true;
      confirmBtn.textContent = "IMPORT AIRCRAFT";

      let currentResult: ParsedBulkFleetRosterResult = {
        rows: [],
        validEntries: [],
        errorCount: 0,
        duplicateCount: 0
      };

      const refreshPreview = (): void => {
        previewList.textContent = "";
        currentResult = parseBulkFleetRosterPaste(pasteArea.value);
        const { rows, validEntries, errorCount, duplicateCount } =
          currentResult;
        const dupText =
          duplicateCount > 0 ? ` • ${duplicateCount} DUPLICATE(S) COLLAPSED` : "";
        statusReadout.textContent = `${validEntries.length} VALID • ${errorCount} ERROR(S)${dupText}`;
        confirmBtn.disabled = validEntries.length === 0 || errorCount > 0;

        for (const row of rows) {
          const item = document.createElement("div");
          item.className = row.ok
            ? "studio-bulk-row"
            : "studio-bulk-row has-error";
          if (row.ok && row.entry) {
            const p = document.createElement("span");
            p.className = "studio-row-primary slashed-nums";
            const nosePart = row.entry.nose ? ` • NOSE ${row.entry.nose}` : "";
            const etopsPart =
              etopsEnabled && row.entry.etops ? " • ETOPS" : "";
            const dupNote = row.duplicateCollapsed
              ? " (SUPERSEDED BY LATER DUPLICATE)"
              : "";
            p.textContent = `LINE ${row.lineNumber}: ${row.entry.tail}${nosePart} • ${row.entry.fleet}${etopsPart}${dupNote}`;
            item.appendChild(p);
          } else {
            const errSpan = document.createElement("span");
            errSpan.className = "studio-inline-error-flag";
            errSpan.append(
              createStatusSilhouette("warning"),
              document.createTextNode(
                `LINE ${row.lineNumber}: ${row.error ?? "INVALID ROW"}`
              )
            );
            const rawSpan = document.createElement("span");
            rawSpan.className = "studio-row-meta sentence-case";
            rawSpan.textContent = row.rawLine.slice(0, 120);
            item.append(errSpan, rawSpan);
          }
          previewList.appendChild(item);
        }
      };

      pasteArea.addEventListener("input", refreshPreview);

      confirmBtn.addEventListener("click", () => {
        if (
          currentResult.validEntries.length === 0 ||
          currentResult.errorCount > 0
        ) {
          showToast("FIX INVALID ROWS BEFORE IMPORTING", "error", TOAST_NOTICE_MS);
          return;
        }
        pack.fleetRoster = dedupeAndSortFleetRoster([
          ...pack.fleetRoster,
          ...currentResult.validEntries
        ]);
        guard.closeCleanly();
        commitStudioPackMutation();
        showToast(
          `IMPORTED ${currentResult.validEntries.length} AIRCRAFT`,
          "success"
        );
      });

      const actions = document.createElement("div");
      actions.className = "modal-actions studio-modal-blind-reach";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "btn-studio-fleet-bulk-cancel";
      cancelBtn.className = "btn-secondary";
      cancelBtn.textContent = "CANCEL";
      cancelBtn.addEventListener("click", guard.requestClose);
      actions.append(cancelBtn, confirmBtn);

      bodyEl.append(
        formatHint,
        buildStudioLabeledField(
          "CSV OR TAB-SEPARATED TAIL ROSTER",
          pasteArea.id,
          pasteArea
        ),
        statusReadout,
        previewList,
        actions
      );
    }
  });
}
