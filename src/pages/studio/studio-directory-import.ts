import {
  buildSafeTelHref,
  formatPhoneDisplay,
  MAX_LINK_TITLE_LEN,
  MAX_PHONE_NAME_LEN,
  normalizeAndValidateQuickLinkUrl,
  PERSONAL_PHONE_LINK_CATEGORY,
  sanitizeProseDescription,
  sanitizeUpperTitleField
} from "@entities/docs/phone-links-validators";
import { normalizeCompanyCategoryName } from "@features/backup-io/pack-schemas";
import type {
  ValidatedPackLinkEntry,
  ValidatedPackPhoneEntry
} from "@pages/studio/studio-schemas";
import {
  commitStudioPackMutation,
  type StudioWorkspacePack
} from "@pages/studio/studio-state";
import {
  buildStudioLabeledField,
  studioBtn,
  studioEl
} from "@pages/studio/studio-tabs-view";
import { makeId, toIcaoStation } from "@shared/lib/format";
import { attachClass2BDirtyGuard } from "@shared/ui/class2b-guard";
import { createStatusSilhouette } from "@shared/ui/icons";
import {
  openCustomModal,
  showToast,
  TOAST_NOTICE_MS
} from "@shared/ui/toast-modal";

export interface ParsedBulkPhoneRow {
  readonly lineNumber: number;
  readonly rawLine: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly entry?: ValidatedPackPhoneEntry;
}

export interface ParsedBulkLinkRow {
  readonly lineNumber: number;
  readonly rawLine: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly entry?: ValidatedPackLinkEntry;
}

function splitCsvOrTsvCells(line: string): string[] {
  if (line.includes("\t")) {
    return line.split("\t").map((c) => c.trim().replace(/^"(.*)"$/, "$1").trim());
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

function isOptionalHeaderRow(
  cells: readonly string[],
  kind: "phone" | "links"
): boolean {
  const c0 = (cells[0] ?? "").trim().toUpperCase();
  const c1 = (cells[1] ?? "").trim().toUpperCase();
  if (kind === "phone") {
    return (
      (c0 === "NAME" || c0 === "CONTACT" || c0 === "TITLE") &&
      (c1 === "NUMBER" || c1 === "PHONE" || c1 === "PHONE NUMBER")
    );
  }
  return (
    (c0 === "TITLE" || c0 === "NAME" || c0 === "LABEL") &&
    (c1 === "URL" || c1 === "LINK" || c1 === "HTTPS URL")
  );
}

function parseStationsCell(
  rawCell: string
): { readonly ok: true; readonly stations: string[] } | { readonly ok: false; readonly error: string } {
  const trimmed = rawCell.trim().toUpperCase();
  if (!trimmed || trimmed === "ALL" || trimmed === "ALL STATIONS") {
    return { ok: true, stations: ["ALL"] };
  }
  const tokens = trimmed
    .split(/[\s;/|,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.includes("ALL")) {
    return { ok: true, stations: ["ALL"] };
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (!/^[A-Z0-9]{3,4}$/.test(tok)) {
      return { ok: false, error: `INVALID STATION CODE "${tok}"` };
    }
    const icao = toIcaoStation(tok);
    if (icao.length !== 4 || !/^[A-Z0-9]{4}$/.test(icao)) {
      return { ok: false, error: `INVALID STATION ICAO "${tok}"` };
    }
    if (!seen.has(icao)) {
      seen.add(icao);
      out.push(icao);
    }
  }
  return out.length > 0
    ? { ok: true, stations: out }
    : { ok: true, stations: ["ALL"] };
}

function resolveRowCategory(
  rawCat: string,
  allowedCategories: readonly string[]
): { readonly ok: true; readonly category: string } | { readonly ok: false; readonly error: string } {
  const fallback = allowedCategories[0] ?? "STATION";
  if (!rawCat.trim()) {
    return { ok: true, category: fallback };
  }
  const upper = rawCat.trim().toUpperCase();
  if (upper === PERSONAL_PHONE_LINK_CATEGORY || upper === "ALL") {
    return {
      ok: false,
      error: `CATEGORY "${upper}" IS RESERVED — USE A COMPANY CATEGORY`
    };
  }
  const norm = normalizeCompanyCategoryName(rawCat);
  if (!norm) {
    return { ok: false, error: "INVALID CATEGORY NAME" };
  }
  return { ok: true, category: norm };
}

function parseBulkRowsGeneric<TEntry>(
  rawText: string,
  kind: "phone" | "links",
  allowedCategories: readonly string[],
  buildEntry: (
    cells: readonly string[],
    category: string,
    stations: string[],
    description: string
  ) => { readonly ok: true; readonly entry: TEntry } | { readonly ok: false; readonly error: string }
): {
  readonly lineNumber: number;
  readonly rawLine: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly entry?: TEntry;
}[] {
  const lines = rawText.replace(/\r\n?/g, "\n").split("\n");
  const out: {
    readonly lineNumber: number;
    readonly rawLine: string;
    readonly ok: boolean;
    readonly error?: string;
    readonly entry?: TEntry;
  }[] = [];
  let nonEmptyIdx = 0;

  lines.forEach((rawLine, idx) => {
    if (!rawLine.trim()) return;
    const cells = splitCsvOrTsvCells(rawLine);
    nonEmptyIdx += 1;
    if (nonEmptyIdx === 1 && isOptionalHeaderRow(cells, kind)) return;
    const lineNumber = idx + 1;
    const catRes = resolveRowCategory(cells[2] ?? "", allowedCategories);
    if (!catRes.ok) {
      out.push({ lineNumber, rawLine, ok: false, error: catRes.error });
      return;
    }
    const staRes = parseStationsCell(cells[3] ?? "");
    if (!staRes.ok) {
      out.push({ lineNumber, rawLine, ok: false, error: staRes.error });
      return;
    }
    const built = buildEntry(
      cells,
      catRes.category,
      staRes.stations,
      sanitizeProseDescription(cells[4] ?? "")
    );
    out.push(
      built.ok
        ? { lineNumber, rawLine, ok: true, entry: built.entry }
        : { lineNumber, rawLine, ok: false, error: built.error }
    );
  });
  return out;
}

export function parseBulkPhonePaste(
  rawText: string,
  allowedCategories: readonly string[]
): ParsedBulkPhoneRow[] {
  return parseBulkRowsGeneric<ValidatedPackPhoneEntry>(
    rawText,
    "phone",
    allowedCategories,
    (cells, category, stations, description) => {
      const name = sanitizeUpperTitleField(cells[0] ?? "", MAX_PHONE_NAME_LEN);
      if (!name) return { ok: false, error: "MISSING CONTACT NAME" };
      const number = formatPhoneDisplay(cells[1] ?? "");
      if (!number || !buildSafeTelHref(number)) {
        return { ok: false, error: "INVALID PHONE NUMBER" };
      }
      return {
        ok: true,
        entry: {
          packItemId: makeId("phn").slice(0, 96),
          name,
          number,
          category,
          stations,
          description
        }
      };
    }
  );
}

export function parseBulkLinksPaste(
  rawText: string,
  allowedCategories: readonly string[]
): ParsedBulkLinkRow[] {
  return parseBulkRowsGeneric<ValidatedPackLinkEntry>(
    rawText,
    "links",
    allowedCategories,
    (cells, category, stations, description) => {
      const title = sanitizeUpperTitleField(cells[0] ?? "", MAX_LINK_TITLE_LEN);
      if (!title) return { ok: false, error: "MISSING LINK TITLE" };
      const urlCheck = normalizeAndValidateQuickLinkUrl(cells[1] ?? "");
      if (!urlCheck.ok) return { ok: false, error: urlCheck.error };
      return {
        ok: true,
        entry: {
          packItemId: makeId("lnk").slice(0, 96),
          title,
          url: urlCheck.url,
          category,
          stations,
          description
        }
      };
    }
  );
}

export function openStudioBulkDirectoryImportModal(
  pack: StudioWorkspacePack,
  kind: "phone" | "links"
): void {
  const isPhone = kind === "phone";

  openCustomModal({
    id: isPhone ? "modal_studio_bulk_phone" : "modal_studio_bulk_links",
    title: isPhone ? "BULK IMPORT PHONE BOOK" : "BULK IMPORT HTTPS LINKS",
    size: "lg",
    closeOnBackdrop: false,
    closeOnEscape: false,
    closeOnBack: false,
    render: (bodyEl, handle) => {
      const formatHint = document.createElement("div");
      formatHint.className = "studio-stat-readout";
      formatHint.textContent = isPhone
        ? "COLUMNS: NAME, NUMBER, CATEGORY, STATION(S), DESCRIPTION"
        : "COLUMNS: TITLE, HTTPS URL, CATEGORY, STATION(S), DESCRIPTION";

      const pasteArea = document.createElement("textarea");
      pasteArea.id = "inp-studio-bulk-paste";
      pasteArea.rows = 6;
      pasteArea.className = "sentence-case";
      pasteArea.placeholder = isPhone
        ? "LINE CONTROL, (800) 555-0199, STATION, KDFW, 24/7 DESK"
        : "REGULATORY PORTAL, https://drs.faa.gov, COMPANY, ALL, AD & MMEL";

      const statusReadout = document.createElement("div");
      statusReadout.id = "studio-bulk-status-readout";
      statusReadout.className = "studio-stat-readout";
      statusReadout.textContent = "0 ROWS PARSED";

      const previewList = document.createElement("div");
      previewList.id = "studio-bulk-preview-list";
      previewList.className = "studio-bulk-preview-list";

      const guard = attachClass2BDirtyGuard(
        handle,
        () => pasteArea.value.trim().length > 0
      );

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.id = "btn-studio-bulk-confirm";
      confirmBtn.className = "btn-primary";
      confirmBtn.disabled = true;
      confirmBtn.textContent = isPhone ? "IMPORT CONTACTS" : "IMPORT LINKS";

      let validEntries: (ValidatedPackPhoneEntry | ValidatedPackLinkEntry)[] = [];

      const refreshPreview = (): void => {
        previewList.textContent = "";
        const rows: readonly (ParsedBulkPhoneRow | ParsedBulkLinkRow)[] = isPhone
          ? parseBulkPhonePaste(pasteArea.value, pack.categories)
          : parseBulkLinksPaste(pasteArea.value, pack.categories);
        const errCount = rows.filter((r) => !r.ok).length;
        validEntries = rows
          .map((r) => r.entry)
          .filter((e): e is ValidatedPackPhoneEntry | ValidatedPackLinkEntry =>
            Boolean(e)
          );
        const noun = isPhone ? "CONTACT" : "LINK";
        statusReadout.textContent = `${validEntries.length} VALID • ${errCount} ERROR(S)`;
        confirmBtn.disabled = validEntries.length === 0 || errCount > 0;
        confirmBtn.textContent =
          validEntries.length > 0
            ? `IMPORT ${validEntries.length} ${noun}(S)`
            : `IMPORT ${noun}S`;

        for (const row of rows) {
          const item = studioEl(
            "div",
            row.ok ? "studio-bulk-row" : "studio-bulk-row has-error"
          );
          if (row.ok && row.entry) {
            if ("number" in row.entry) {
              item.append(
                studioEl(
                  "span",
                  "studio-row-primary slashed-nums",
                  `LINE ${row.lineNumber}: ${row.entry.name} • ${row.entry.number}`
                ),
                studioEl(
                  "span",
                  "studio-row-meta",
                  `${row.entry.category} • ${row.entry.stations.join(", ")}`
                )
              );
            } else {
              item.append(
                studioEl(
                  "span",
                  "studio-row-primary",
                  `LINE ${row.lineNumber}: ${row.entry.title}`
                ),
                studioEl(
                  "span",
                  "studio-row-meta sentence-case",
                  `${row.entry.url} • ${row.entry.category} • ${row.entry.stations.join(", ")}`
                )
              );
            }
          } else {
            const errSpan = studioEl("span", "studio-inline-error-flag");
            errSpan.append(
              createStatusSilhouette("warning"),
              document.createTextNode(
                `LINE ${row.lineNumber}: ${row.error ?? "INVALID ROW"}`
              )
            );
            item.append(
              errSpan,
              studioEl("span", "studio-row-meta sentence-case", row.rawLine.slice(0, 120))
            );
          }
          previewList.appendChild(item);
        }
      };

      pasteArea.addEventListener("input", refreshPreview);

      confirmBtn.addEventListener("click", () => {
        if (validEntries.length === 0) {
          showToast("NO VALID ROWS TO IMPORT", "error", TOAST_NOTICE_MS);
          return;
        }
        for (const it of validEntries) {
          if (!pack.categories.includes(it.category) && pack.categories.length < 24) {
            pack.categories = [...pack.categories, it.category];
          }
          for (const st of it.stations) {
            if (st !== "ALL" && !pack.stations.includes(st) && pack.stations.length < 200) {
              pack.stations = [...pack.stations, st];
            }
          }
        }
        if (isPhone) {
          pack.phoneBook = [
            ...pack.phoneBook,
            ...(validEntries as ValidatedPackPhoneEntry[])
          ];
        } else {
          pack.links = [...pack.links, ...(validEntries as ValidatedPackLinkEntry[])];
        }
        guard.closeCleanly();
        commitStudioPackMutation();
        showToast(
          `IMPORTED ${validEntries.length} ${isPhone ? "CONTACT" : "LINK"}(S)`,
          "success"
        );
      });

      const actions = studioEl("div", "modal-actions studio-modal-blind-reach");
      actions.append(
        studioBtn("CANCEL", "btn-secondary", guard.requestClose, "btn-studio-bulk-cancel"),
        confirmBtn
      );

      bodyEl.append(
        formatHint,
        buildStudioLabeledField(
          "CSV OR TAB-SEPARATED PASTE",
          "inp-studio-bulk-paste",
          pasteArea
        ),
        statusReadout,
        previewList,
        actions
      );
    }
  });
}
