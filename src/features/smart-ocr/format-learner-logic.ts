import {
  parseOcrHomeBoard,
  sanitizeHomeBoardFormat,
  type HomeBoardColumnDef,
  type HomeBoardColumnRole,
  type HomeBoardFormatProfile
} from "@entities/loto-config/home-formats";
import {
  formatOcrLinesForLotoFormat,
  resolveStructuredCbFields,
  sanitizeCustomLotoFormat,
  type LotoFormatColumnDef,
  type LotoFormatColumnRole,
  type LotoFormatLayoutMode,
  type LotoFormatProfile
} from "@entities/loto-config/oem-formats";
import type { OcrResultPayload, OcrWordItem } from "@features/smart-ocr/ocr-engine";

export type LearnScope = "home" | "loto";

export type LearnHomeTagRole = HomeBoardColumnRole;

export type LearnLotoTagRole =
  | "panel_header"
  | "row"
  | "col"
  | "grid"
  | "id"
  | "name"
  | "action"
  | "skip";

export type LearnTagRole = LearnHomeTagRole | LearnLotoTagRole;

export interface RolePillSpec {
  readonly role: LearnTagRole;
  readonly label: string;
  readonly shortBadge: string;
}

export const HOME_ROLE_PILLS: readonly RolePillSpec[] = [
  { role: "ac", label: "TAIL / NOSE", shortBadge: "TAIL" },
  { role: "mechanics", label: "MECHANICS", shortBadge: "MECH" },
  { role: "gate", label: "GATE", shortBadge: "GATE" },
  { role: "eta", label: "TIME IN", shortBadge: "TIME" },
  { role: "check", label: "CHECK", shortBadge: "CHK" },
  { role: "items", label: "NOTES / MEL", shortBadge: "NOTES" },
  { role: "req", label: "REQ", shortBadge: "REQ" },
  { role: "ignore", label: "SKIP", shortBadge: "SKIP" }
];

export const LOTO_ROLE_PILLS: readonly RolePillSpec[] = [
  { role: "panel_header", label: "PANEL HEADER", shortBadge: "PANEL" },
  { role: "row", label: "ROW", shortBadge: "ROW" },
  { role: "col", label: "COL", shortBadge: "COL" },
  { role: "grid", label: "LOC", shortBadge: "LOC" },
  { role: "id", label: "COMPONENT ID", shortBadge: "ID" },
  { role: "name", label: "DESCRIPTION", shortBadge: "DESC" },
  { role: "action", label: "SWITCH / PIN / TAG", shortBadge: "DEVICE" },
  { role: "skip", label: "SKIP", shortBadge: "SKIP" }
];

export function getRolePillsForScope(scope: LearnScope): readonly RolePillSpec[] {
  return scope === "home" ? HOME_ROLE_PILLS : LOTO_ROLE_PILLS;
}

export function getShortBadgeForRole(scope: LearnScope, role: LearnTagRole): string {
  return (
    getRolePillsForScope(scope).find((p) => p.role === role)?.shortBadge ??
    role.toUpperCase()
  );
}

export function autoGuessWordRoles(
  ocr: OcrResultPayload,
  scope: LearnScope,
  profileLastName = ""
): Map<string, LearnTagRole> {
  const tags = new Map<string, LearnTagRole>();
  const cleanLast = profileLastName.trim().toUpperCase().replace(/[^A-Z]/g, "");

  if (scope === "home") {
    const assignedRoles = new Set<LearnHomeTagRole>();
    for (const line of ocr.lines.slice(0, 6)) {
      for (let i = 0; i < line.words.length; i++) {
        const wd = line.words[i]!;
        const u = wd.text.trim().toUpperCase().replace(/^[:#|-]+|[:#|-]+$/g, "");
        if (!u) continue;
        const nextU = (line.words[i + 1]?.text ?? "").trim().toUpperCase();

        if (!assignedRoles.has("ac") && /^(?:A\/C|ACFT|TAIL|NOSE|SHIP)$/.test(u)) {
          tags.set(wd.id, "ac");
          assignedRoles.add("ac");
        } else if (!assignedRoles.has("gate") && /^(?:GATE|GT|BAY|RON|SPOT)$/.test(u)) {
          tags.set(wd.id, "gate");
          assignedRoles.add("gate");
        } else if (
          !assignedRoles.has("eta") &&
          (/^(?:ETA|STA|ARR|SKED)$/.test(u) || (u === "TIME" && nextU === "IN"))
        ) {
          tags.set(wd.id, "eta");
          assignedRoles.add("eta");
        } else if (!assignedRoles.has("check") && /^(?:CHECK|CHK|PKG|SVC)$/.test(u)) {
          tags.set(wd.id, "check");
          assignedRoles.add("check");
        } else if (
          !assignedRoles.has("mechanics") &&
          /^(?:MECHANICS|MECHANIC|MECH|CREW|TECHS|AMT|ASSIGNED)$/.test(u)
        ) {
          tags.set(wd.id, "mechanics");
          assignedRoles.add("mechanics");
        } else if (!assignedRoles.has("req") && /^(?:REQ|REQD)$/.test(u)) {
          tags.set(wd.id, "req");
          assignedRoles.add("req");
        } else if (
          !assignedRoles.has("items") &&
          /^(?:NOTES|NOTE|MEL|LOG|LOG\/MEL|ITEMS|REMARKS|WORK)$/.test(u)
        ) {
          tags.set(wd.id, "items");
          assignedRoles.add("items");
        }
      }
    }

    if (!assignedRoles.has("mechanics") && cleanLast.length >= 2) {
      for (const wd of ocr.words) {
        const alpha = wd.text.toUpperCase().replace(/[^A-Z]/g, "");
        if (alpha === cleanLast) {
          tags.set(wd.id, "mechanics");
          assignedRoles.add("mechanics");
          break;
        }
      }
    }
    return tags;
  }

  // LOTO Scope auto-guess
  const assignedLoto = new Set<LearnLotoTagRole>();
  for (const line of ocr.lines.slice(0, 8)) {
    const isSinglePanelLine =
      line.words.length <= 3 &&
      /^(?:P\d{1,3}(?:-\d{1,2})?|\d{2,4}VU(?:-\d{1,3})?|CBP-?\d|ICC-?\d|PANEL)$/i.test(
        line.words[0]?.text.trim() ?? ""
      );
    if (isSinglePanelLine && !assignedLoto.has("panel_header") && line.words[0]) {
      tags.set(line.words[0].id, "panel_header");
      assignedLoto.add("panel_header");
      continue;
    }

    for (const wd of line.words) {
      const u = wd.text.trim().toUpperCase().replace(/^[:#|-]+|[:#|-]+$/g, "");
      if (!u) continue;
      if (!assignedLoto.has("panel_header") && /^(?:PANEL|BUS|CBP)$/.test(u)) {
        tags.set(wd.id, "panel_header");
        assignedLoto.add("panel_header");
      } else if (!assignedLoto.has("row") && u === "ROW") {
        tags.set(wd.id, "row");
        assignedLoto.add("row");
      } else if (!assignedLoto.has("col") && u === "COL") {
        tags.set(wd.id, "col");
        assignedLoto.add("col");
      } else if (!assignedLoto.has("grid") && /^(?:LOC|GRID|ECB)$/.test(u)) {
        tags.set(wd.id, "grid");
        assignedLoto.add("grid");
      } else if (
        !assignedLoto.has("id") &&
        /^(?:NUMBER|FIN|EIN|ID|CB\s*#)$/.test(u)
      ) {
        tags.set(wd.id, "id");
        assignedLoto.add("id");
      } else if (
        !assignedLoto.has("name") &&
        /^(?:NAME|DESCRIPTION|DESIGNATION|NOMENCLATURE)$/.test(u)
      ) {
        tags.set(wd.id, "name");
        assignedLoto.add("name");
      }
    }
  }
  return tags;
}

interface TaggedBoxEntry<R extends string> {
  readonly word: OcrWordItem;
  readonly role: R;
}

function computeBandBounds<R extends string>(
  entries: readonly TaggedBoxEntry<R>[]
): {
  readonly xStart: number;
  readonly xEnd: number;
  readonly xCenter: number;
  readonly yCenter: number;
  readonly headerLabel: string;
} {
  let minX = 1;
  let maxX = 0;
  let sumY = 0;
  for (const e of entries) {
    minX = Math.min(minX, e.word.box.x0);
    maxX = Math.max(maxX, e.word.box.x1);
    sumY += (e.word.box.y0 + e.word.box.y1) / 2;
  }
  const pad = 0.03;
  const xStart = Math.max(0, Math.round((minX - pad) * 1000) / 1000);
  const xEnd = Math.min(1, Math.round((maxX + pad) * 1000) / 1000);
  const headerLabel = entries[0]?.word.text.trim().toUpperCase().slice(0, 20) || "";
  return {
    xStart,
    xEnd,
    xCenter: (xStart + xEnd) / 2,
    yCenter: sumY / Math.max(1, entries.length),
    headerLabel
  };
}

export function buildLearnedHomeBlueprint(params: {
  readonly id?: string;
  readonly name: string;
  readonly ocr: OcrResultPayload;
  readonly tags: ReadonlyMap<string, LearnTagRole>;
}): HomeBoardFormatProfile | null {
  const byRole = new Map<LearnHomeTagRole, TaggedBoxEntry<LearnHomeTagRole>[]>();
  const skipEntries: TaggedBoxEntry<LearnHomeTagRole>[] = [];
  const wordById = new Map(params.ocr.words.map((w) => [w.id, w]));

  for (const [wordId, rawRole] of params.tags.entries()) {
    const word = wordById.get(wordId);
    if (!word) continue;
    const role = rawRole as LearnHomeTagRole;
    if (role === "ignore") {
      skipEntries.push({ word, role });
      continue;
    }
    const list = byRole.get(role) ?? [];
    list.push({ word, role });
    byRole.set(role, list);
  }

  const sortableCols: {
    readonly xCenter: number;
    readonly def: HomeBoardColumnDef;
  }[] = [];

  for (const [role, entries] of byRole.entries()) {
    const band = computeBandBounds(entries);
    sortableCols.push({
      xCenter: band.xCenter,
      def: {
        role,
        header: band.headerLabel || role.toUpperCase(),
        xStart: band.xStart,
        xEnd: band.xEnd
      }
    });
  }

  for (const skip of skipEntries) {
    const band = computeBandBounds([skip]);
    sortableCols.push({
      xCenter: band.xCenter,
      def: {
        role: "ignore",
        header: "SKIP",
        xStart: band.xStart,
        xEnd: band.xEnd
      }
    });
  }

  sortableCols.sort((a, b) => a.xCenter - b.xCenter);
  const columns = sortableCols.map((c) => c.def);

  return sanitizeHomeBoardFormat({
    id: params.id,
    name: params.name,
    scope: "home",
    columns,
    headerKeywords: columns
      .filter((c) => c.role !== "ignore")
      .map((c) => c.header)
  });
}

export function buildLearnedLotoBlueprint(params: {
  readonly id?: string;
  readonly name: string;
  readonly manufacturers: readonly string[];
  readonly ocr: OcrResultPayload;
  readonly tags: ReadonlyMap<string, LearnTagRole>;
}): LotoFormatProfile | null {
  const wordById = new Map(params.ocr.words.map((w) => [w.id, w]));
  const panelEntries: TaggedBoxEntry<LearnLotoTagRole>[] = [];
  const skipEntries: TaggedBoxEntry<LearnLotoTagRole>[] = [];
  const colRoleMap = new Map<
    Exclude<LearnLotoTagRole, "panel_header" | "skip">,
    TaggedBoxEntry<LearnLotoTagRole>[]
  >();

  for (const [wordId, rawRole] of params.tags.entries()) {
    const word = wordById.get(wordId);
    if (!word) continue;
    const role = rawRole as LearnLotoTagRole;
    if (role === "panel_header") {
      panelEntries.push({ word, role });
    } else if (role === "skip") {
      skipEntries.push({ word, role });
    } else {
      const list = colRoleMap.get(role) ?? [];
      list.push({ word, role });
      colRoleMap.set(role, list);
    }
  }

  const sortableCols: {
    readonly xCenter: number;
    readonly yCenter: number;
    readonly def: LotoFormatColumnDef;
  }[] = [];

  for (const [role, entries] of colRoleMap.entries()) {
    const band = computeBandBounds(entries);
    const mappedRole: LotoFormatColumnRole = role;
    sortableCols.push({
      xCenter: band.xCenter,
      yCenter: band.yCenter,
      def: {
        role: mappedRole,
        header: band.headerLabel || role.toUpperCase(),
        xStart: band.xStart,
        xEnd: band.xEnd
      }
    });
  }

  for (const skip of skipEntries) {
    const band = computeBandBounds([skip]);
    sortableCols.push({
      xCenter: band.xCenter,
      yCenter: band.yCenter,
      def: {
        role: "skip",
        header: "SKIP",
        xStart: band.xStart,
        xEnd: band.xEnd
      }
    });
  }

  let layoutMode: LotoFormatLayoutMode = "panel_grouped";
  let panelGroupLabel = "PANEL";

  if (panelEntries.length > 0) {
    const pBand = computeBandBounds(panelEntries);
    const avgColY =
      sortableCols.length > 0
        ? sortableCols.reduce((s, c) => s + c.yCenter, 0) / sortableCols.length
        : pBand.yCenter;
    const isInlineWithHeaderRow =
      sortableCols.length > 0 && Math.abs(pBand.yCenter - avgColY) <= 0.035;

    if (isInlineWithHeaderRow) {
      layoutMode = "inline_table";
      sortableCols.push({
        xCenter: pBand.xCenter,
        yCenter: pBand.yCenter,
        def: {
          role: "panel",
          header: pBand.headerLabel || "PANEL",
          xStart: pBand.xStart,
          xEnd: pBand.xEnd
        }
      });
    } else {
      layoutMode = "panel_grouped";
      panelGroupLabel = pBand.headerLabel || "PANEL";
    }
  }

  sortableCols.sort((a, b) => a.xCenter - b.xCenter);
  const columns = sortableCols.map((c) => c.def);

  const deviceKeywords = (colRoleMap.get("action") ?? [])
    .map((e) => e.word.text.trim().toUpperCase())
    .filter((t) => t.length >= 2);

  return sanitizeCustomLotoFormat({
    id: params.id,
    name: params.name,
    manufacturers: params.manufacturers,
    layoutMode,
    panelGroupLabel,
    columns,
    hints: {
      panelHeaderStyle:
        layoutMode === "inline_table" ? "inline_column" : "above_table",
      componentIdStyle: columns.some((c) => c.role === "id") ? "column" : "either",
      headerKeywords: columns
        .filter((c) => c.role !== "skip")
        .map((c) => c.header),
      ...(deviceKeywords.length > 0 ? { deviceKeywords } : {})
    }
  });
}

export function computeLiveLearnerPreview(params: {
  readonly scope: LearnScope;
  readonly ocr: OcrResultPayload;
  readonly tags: ReadonlyMap<string, LearnTagRole>;
}): readonly string[] {
  if (params.scope === "home") {
    const draft = buildLearnedHomeBlueprint({
      name: "PREVIEW",
      ocr: params.ocr,
      tags: params.tags
    });
    if (!draft) {
      return ["TAG 'TAIL / NOSE' AND AT LEAST ONE BOARD COLUMN TO PREVIEW ROWS"];
    }
    const parsed = parseOcrHomeBoard(
      { lines: params.ocr.lines, rawText: params.ocr.structuredText },
      { formatId: draft.id, savedFormats: [draft] }
    );
    if (parsed.rows.length === 0) {
      return ["NO DATA ROWS MATCHED YET — TAP COLUMN HEADERS OR DATA CELLS ABOVE"];
    }
    return parsed.rows.slice(0, 3).map((r) => {
      const parts = [
        `A/C ${r.acRaw}`,
        r.gate ? `GATE ${r.gate}` : "",
        r.eta ? `IN ${r.eta}` : "",
        r.check ? `CHK ${r.check}` : "",
        r.mechanics ? `MECH: ${r.mechanics}` : "",
        r.items.length > 0 ? r.items.join("; ") : ""
      ].filter(Boolean);
      return parts.join(" • ");
    });
  }

  const draft = buildLearnedLotoBlueprint({
    name: "PREVIEW",
    manufacturers: [],
    ocr: params.ocr,
    tags: params.tags
  });
  if (!draft) {
    return ["TAG 'DESCRIPTION' + COORDINATE COLUMNS TO PREVIEW PARSED LOTO ROWS"];
  }

  const formatted = formatOcrLinesForLotoFormat(params.ocr.lines, draft);
  const lines = formatted.split("\n").map((l) => l.trim()).filter(Boolean);
  const previews: string[] = [];
  let activePanel = "PANEL";

  for (const line of lines) {
    const cols = line
      .split(/\t+|\s{2,}/)
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    if (cols.length === 1 && /^(?:P\d|\d{2,4}VU|CBP|ICC)/.test(cols[0]!)) {
      activePanel = cols[0]!;
      continue;
    }
    if (cols.length < Math.max(2, draft.columns.length)) continue;
    const kwSet = new Set(draft.hints.headerKeywords);
    if (cols.filter((c) => kwSet.has(c)).length >= 2) continue;

    let panel = activePanel;
    let row = "";
    let col = "";
    let grid = "";
    let compId = "";
    let desc = "";
    let actionLabel = "C/B";

    for (let i = 0; i < draft.columns.length && i < cols.length; i++) {
      const def = draft.columns[i]!;
      const val = cols[i]!;
      if (def.role === "panel") panel = val;
      else if (def.role === "row") row = val;
      else if (def.role === "col") col = val;
      else if (def.role === "grid") grid = val;
      else if (def.role === "id") compId = val;
      else if (def.role === "name") desc = val;
      else if (def.role === "action") actionLabel = val;
    }

    if (!desc) continue;
    const resolved = resolveStructuredCbFields({
      location: panel,
      panel,
      gridRow: row,
      gridCol: col,
      gridLoc: grid
    });
    previews.push(
      `${actionLabel}: ${resolved.canonicalLocation} — ${desc}${compId ? ` [${compId}]` : ""}`
    );
    if (previews.length >= 3) break;
  }

  return previews.length > 0
    ? previews
    : ["BLUEPRINT READY — TAP ADDITIONAL HEADER OR ROW BOXES TO REFINE PREVIEW"];
}
