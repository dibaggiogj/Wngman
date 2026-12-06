import {
  ALL_OEM_GROUPS,
  normalizeManufacturerId
} from "@shared/config/fleets";
import { makeId } from "@shared/lib/format";

export type LotoFormatLayoutMode = "panel_grouped" | "inline_table";

export type LotoFormatColumnRole =
  | "panel"
  | "row"
  | "col"
  | "grid"
  | "id"
  | "name"
  | "action"
  | "skip";

export interface LotoFormatColumnDef {
  readonly role: LotoFormatColumnRole;
  readonly header: string;
  readonly xStart?: number;
  readonly xEnd?: number;
}

export interface LotoFormatParserHints {
  readonly panelHeaderStyle: "above_table" | "inline_column" | "either";
  readonly componentIdStyle: "parenthesized" | "column" | "either";
  readonly headerKeywords: readonly string[];
  readonly deviceKeywords?: readonly string[];
}

export interface LotoFormatProfile {
  readonly id: string;
  readonly name: string;
  readonly builtIn: boolean;
  readonly scope: "loto";
  readonly manufacturers: readonly string[];
  readonly layoutMode: LotoFormatLayoutMode;
  readonly panelGroupLabel?: string;
  readonly columns: readonly LotoFormatColumnDef[];
  readonly hints: LotoFormatParserHints;
  readonly updatedAt?: number;
}

export interface ResolvedCbCoordinates {
  readonly panel: string;
  readonly gridRow: string;
  readonly gridCol: string;
  readonly gridLoc: string;
  readonly canonicalLocation: string;
}

const DEDICATED_MFR_IDS = new Set<string>([
  "BOEING",
  "AIRBUS",
  "EMBRAER",
  "EMBRAER_GA",
  "CRJ",
  "BOMBARDIER_GA",
  "MD",
  "TURBOPROP_COMM"
]);

const GENERIC_MFR_IDS: readonly string[] = ALL_OEM_GROUPS.map((g) => g.id).filter(
  (id) => !DEDICATED_MFR_IDS.has(id)
);

export const BUILT_IN_LOTO_FORMATS: readonly LotoFormatProfile[] = [
  {
    id: "fmt_boeing_default",
    name: "BOEING DEFAULT",
    builtIn: true,
    scope: "loto",
    manufacturers: ["BOEING"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "PANEL",
    columns: [
      { role: "row", header: "ROW" },
      { role: "col", header: "COL" },
      { role: "id", header: "NUMBER" },
      { role: "name", header: "NAME" }
    ],
    hints: {
      panelHeaderStyle: "above_table",
      componentIdStyle: "either",
      headerKeywords: ["ROW", "COL", "NUMBER", "NAME"]
    }
  },
  {
    id: "fmt_airbus_default",
    name: "AIRBUS DEFAULT",
    builtIn: true,
    scope: "loto",
    manufacturers: ["AIRBUS"],
    layoutMode: "inline_table",
    columns: [
      { role: "panel", header: "PANEL" },
      { role: "name", header: "DESIGNATION" },
      { role: "id", header: "FIN" },
      { role: "grid", header: "LOC" }
    ],
    hints: {
      panelHeaderStyle: "either",
      componentIdStyle: "either",
      headerKeywords: ["PANEL", "DESIGNATION", "FIN", "LOC"]
    }
  },
  {
    id: "fmt_embraer_default",
    name: "EMBRAER DEFAULT",
    builtIn: true,
    scope: "loto",
    manufacturers: ["EMBRAER", "EMBRAER_GA"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "BUS / PANEL",
    columns: [
      { role: "id", header: "ID" },
      { role: "grid", header: "GRID / ECB" },
      { role: "name", header: "NAME" }
    ],
    hints: {
      panelHeaderStyle: "either",
      componentIdStyle: "either",
      headerKeywords: ["BUS", "PANEL", "ECB", "GRID", "ID", "NAME"]
    }
  },
  {
    id: "fmt_crj_bombardier_default",
    name: "CRJ / BOMBARDIER DEFAULT",
    builtIn: true,
    scope: "loto",
    manufacturers: ["CRJ", "BOMBARDIER_GA"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "CBP / PANEL",
    columns: [
      { role: "grid", header: "GRID" },
      { role: "id", header: "ID" },
      { role: "name", header: "NAME" }
    ],
    hints: {
      panelHeaderStyle: "either",
      componentIdStyle: "either",
      headerKeywords: ["CBP", "PANEL", "GRID", "NAME"]
    }
  },
  {
    id: "fmt_md_douglas_default",
    name: "MD / DOUGLAS DEFAULT",
    builtIn: true,
    scope: "loto",
    manufacturers: ["MD"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "PANEL",
    columns: [
      { role: "row", header: "ROW" },
      { role: "col", header: "COL" },
      { role: "id", header: "ID" },
      { role: "name", header: "NAME" }
    ],
    hints: {
      panelHeaderStyle: "either",
      componentIdStyle: "either",
      headerKeywords: ["PANEL", "ROW", "COL", "NAME"]
    }
  },
  {
    id: "fmt_turboprop_default",
    name: "ATR / DE HAVILLAND DEFAULT",
    builtIn: true,
    scope: "loto",
    manufacturers: ["TURBOPROP_COMM"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "BUS / PANEL",
    columns: [
      { role: "grid", header: "GRID" },
      { role: "id", header: "ID" },
      { role: "name", header: "NAME" }
    ],
    hints: {
      panelHeaderStyle: "either",
      componentIdStyle: "either",
      headerKeywords: ["BUS", "PANEL", "GRID", "NAME"]
    }
  },
  {
    id: "fmt_generic_default",
    name: "GENERIC DEFAULT",
    builtIn: true,
    scope: "loto",
    manufacturers: GENERIC_MFR_IDS,
    layoutMode: "inline_table",
    columns: [
      { role: "panel", header: "LOCATION" },
      { role: "id", header: "ID" },
      { role: "name", header: "DESCRIPTION" }
    ],
    hints: {
      panelHeaderStyle: "either",
      componentIdStyle: "either",
      headerKeywords: ["LOCATION", "ID", "DESCRIPTION"]
    }
  }
];

export const GENERIC_DEFAULT_LOTO_FORMAT: LotoFormatProfile =
  BUILT_IN_LOTO_FORMATS[BUILT_IN_LOTO_FORMATS.length - 1]!;

const VALID_COLUMN_ROLES = new Set<LotoFormatColumnRole>([
  "panel",
  "row",
  "col",
  "grid",
  "id",
  "name",
  "action",
  "skip"
]);

export function getBuiltInDefaultFormatForManufacturer(
  mfrIdRaw: string
): LotoFormatProfile {
  const mfrId = normalizeManufacturerId(mfrIdRaw);
  if (!mfrId) return GENERIC_DEFAULT_LOTO_FORMAT;
  return (
    BUILT_IN_LOTO_FORMATS.find((f) => f.manufacturers.includes(mfrId)) ??
    GENERIC_DEFAULT_LOTO_FORMAT
  );
}

export function getFormatComponentIdHeader(format: LotoFormatProfile): string {
  return format.columns.find((c) => c.role === "id")?.header || "ID";
}

export function splitGridRowAndCol(gridRaw: string): {
  readonly gridRow: string;
  readonly gridCol: string;
  readonly gridLoc: string;
} {
  const clean = gridRaw.trim().toUpperCase();
  if (!clean) return { gridRow: "", gridCol: "", gridLoc: "" };
  const alphaNum = /^([A-Z]{1,2})-?(\d{1,3}[A-Z]?)$/.exec(clean);
  if (alphaNum && !clean.startsWith("ECB")) {
    return {
      gridRow: alphaNum[1]!,
      gridCol: alphaNum[2]!,
      gridLoc: `${alphaNum[1]!}${alphaNum[2]!}`
    };
  }
  return { gridRow: "", gridCol: "", gridLoc: clean };
}

export function resolveStructuredCbFields(input: {
  readonly location: string;
  readonly panel?: string;
  readonly gridRow?: string;
  readonly gridCol?: string;
  readonly gridLoc?: string;
}): ResolvedCbCoordinates {
  const rawLoc = input.location.trim().toUpperCase();
  let panel = (input.panel ?? "").trim().toUpperCase();
  let gridRow = (input.gridRow ?? "").trim().toUpperCase();
  let gridCol = (input.gridCol ?? "").trim().toUpperCase();
  let gridLoc = (input.gridLoc ?? "").trim().toUpperCase();

  if (!panel && !gridLoc && rawLoc) {
    const bulletParts = rawLoc.split(/\s*•\s*/);
    if (bulletParts.length >= 2) {
      panel = bulletParts[0]!.trim();
      gridLoc = bulletParts.slice(1).join(" ").trim();
    } else {
      const spaceTokens = rawLoc.split(/\s+/).filter(Boolean);
      const lastTok = spaceTokens[spaceTokens.length - 1] ?? "";
      if (
        spaceTokens.length >= 2 &&
        (/^[A-Z]{1,2}\d{1,3}$/.test(lastTok) || /^ECB-?\d{1,3}$/.test(lastTok))
      ) {
        panel = spaceTokens.slice(0, -1).join(" ");
        gridLoc = lastTok;
      } else {
        panel = rawLoc;
      }
    }
  }

  if (gridLoc && (!gridRow || !gridCol)) {
    const split = splitGridRowAndCol(gridLoc);
    if (!gridRow) gridRow = split.gridRow;
    if (!gridCol) gridCol = split.gridCol;
  } else if (!gridLoc && (gridRow || gridCol)) {
    gridLoc = `${gridRow}${gridCol}`;
  }

  const canonicalLocation =
    panel && gridLoc
      ? `${panel} • ${gridLoc}`
      : panel || gridLoc || rawLoc || "GENERAL";

  return {
    panel,
    gridRow,
    gridCol,
    gridLoc,
    canonicalLocation
  };
}

export function sanitizeCustomLotoFormat(
  raw: Partial<LotoFormatProfile> & { readonly name?: string }
): LotoFormatProfile | null {
  const name = String(raw?.name ?? "")
    .trim()
    .toUpperCase()
    .slice(0, 44);
  if (!name) return null;

  const idRaw = String(raw?.id ?? "").trim();
  const isBuiltInCollision = BUILT_IN_LOTO_FORMATS.some((b) => b.id === idRaw);
  const id = !idRaw || isBuiltInCollision ? makeId("lfmt") : idRaw;

  const mfrSet = new Set<string>();
  for (const m of raw?.manufacturers ?? []) {
    const norm = normalizeManufacturerId(String(m));
    if (norm) mfrSet.add(norm);
  }

  const layoutMode: LotoFormatLayoutMode =
    raw?.layoutMode === "inline_table" ? "inline_table" : "panel_grouped";

  const columns: LotoFormatColumnDef[] = [];
  for (const col of raw?.columns ?? []) {
    const role = col?.role as LotoFormatColumnRole;
    if (!VALID_COLUMN_ROLES.has(role)) continue;
    if (role !== "skip" && columns.some((c) => c.role === role)) continue;
    const header = String(col?.header ?? role)
      .trim()
      .toUpperCase()
      .slice(0, 20);
    const xStart =
      typeof col?.xStart === "number" && Number.isFinite(col.xStart)
        ? Math.max(0, Math.min(1, Math.round(col.xStart * 1000) / 1000))
        : undefined;
    const xEnd =
      typeof col?.xEnd === "number" && Number.isFinite(col.xEnd)
        ? Math.max(0, Math.min(1, Math.round(col.xEnd * 1000) / 1000))
        : undefined;
    columns.push({
      role,
      header: header || role.toUpperCase(),
      ...(xStart !== undefined && xEnd !== undefined && xEnd >= xStart
        ? { xStart, xEnd }
        : {})
    });
  }

  if (!columns.some((c) => c.role === "name")) {
    columns.push({ role: "name", header: "NAME" });
  }

  const panelGroupLabel = String(raw?.panelGroupLabel ?? "PANEL")
    .trim()
    .toUpperCase()
    .slice(0, 20);

  const deviceKeywords = Array.isArray(raw?.hints?.deviceKeywords)
    ? raw.hints.deviceKeywords
        .map((k) => String(k).trim().toUpperCase())
        .filter(Boolean)
        .slice(0, 12)
    : undefined;

  return {
    id,
    name,
    builtIn: false,
    scope: "loto",
    manufacturers: Array.from(mfrSet),
    layoutMode,
    panelGroupLabel: panelGroupLabel || "PANEL",
    columns,
    hints: {
      panelHeaderStyle:
        raw?.hints?.panelHeaderStyle === "above_table" ||
        raw?.hints?.panelHeaderStyle === "inline_column"
          ? raw.hints.panelHeaderStyle
          : "either",
      componentIdStyle:
        raw?.hints?.componentIdStyle === "parenthesized" ||
        raw?.hints?.componentIdStyle === "column"
          ? raw.hints.componentIdStyle
          : "either",
      headerKeywords: Array.isArray(raw?.hints?.headerKeywords)
        ? raw.hints.headerKeywords
            .map((k) => String(k).trim().toUpperCase())
            .filter(Boolean)
            .slice(0, 12)
        : columns.filter((c) => c.role !== "skip").map((c) => c.header),
      ...(deviceKeywords && deviceKeywords.length > 0 ? { deviceKeywords } : {})
    },
    updatedAt: Number.isFinite(raw?.updatedAt) ? Number(raw.updatedAt) : Date.now()
  };
}

export function formatOcrLinesForLotoFormat(
  lines: readonly {
    readonly text: string;
    readonly tabbedText: string;
    readonly words: readonly {
      readonly text: string;
      readonly box: { readonly x0: number; readonly x1: number };
    }[];
  }[],
  format?: LotoFormatProfile
): string {
  if (lines.length === 0) return "";
  const hasSpatialBands =
    Boolean(format) &&
    !format!.builtIn &&
    format!.columns.length >= 2 &&
    format!.columns.every((c) => c.xStart !== undefined && c.xEnd !== undefined);

  if (!hasSpatialBands || !format) {
    return lines.map((l) => l.tabbedText || l.text).join("\n");
  }

  const colBounds = format.columns.map((col, i) => {
    const prev = i > 0 ? format.columns[i - 1] : undefined;
    const next = i < format.columns.length - 1 ? format.columns[i + 1] : undefined;
    const left = prev ? ((prev.xEnd ?? 0) + (col.xStart ?? 0)) / 2 : 0;
    const right = next ? ((col.xEnd ?? 1) + (next.xStart ?? 1)) / 2 : 1;
    return { left, right };
  });

  return lines
    .map((ln) => {
      if (ln.words.length < 2) return ln.tabbedText || ln.text;
      const buckets = format.columns.map(() => [] as string[]);
      let assigned = 0;
      for (const wd of ln.words) {
        const cx = (wd.box.x0 + wd.box.x1) / 2;
        let idx = colBounds.findIndex((b) => cx >= b.left && cx <= b.right);
        if (idx === -1) {
          idx = cx < 0.5 ? 0 : format.columns.length - 1;
        }
        buckets[idx]!.push(wd.text.trim());
        assigned += 1;
      }
      const nonEmptyBuckets = buckets.filter((b) => b.length > 0).length;
      if (assigned >= 2 && nonEmptyBuckets >= 2) {
        return buckets
          .map((b) => b.join(" ").trim())
          .filter(Boolean)
          .join("\t");
      }
      return ln.tabbedText || ln.text;
    })
    .join("\n");
}
