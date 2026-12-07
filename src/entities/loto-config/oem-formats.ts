import {
  ALL_OEM_GROUPS,
  normalizeManufacturerId
} from "@shared/config/fleets";

export type LotoFormatLayoutMode = "panel_grouped" | "inline_table";

export type LotoFormatColumnRole =
  | "panel"
  | "row"
  | "col"
  | "grid"
  | "name";

export interface LotoFormatColumnDef {
  readonly role: LotoFormatColumnRole;
  readonly header: string;
}

export interface LotoFormatProfile {
  readonly id: string;
  readonly name: string;
  readonly builtIn: true;
  readonly manufacturers: readonly string[];
  readonly layoutMode: LotoFormatLayoutMode;
  readonly panelGroupLabel?: string;
  readonly columns: readonly LotoFormatColumnDef[];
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
    manufacturers: ["BOEING"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "PANEL",
    columns: [
      { role: "row", header: "ROW" },
      { role: "col", header: "COL" },
      { role: "name", header: "NAME" }
    ]
  },
  {
    id: "fmt_airbus_default",
    name: "AIRBUS DEFAULT",
    builtIn: true,
    manufacturers: ["AIRBUS"],
    layoutMode: "inline_table",
    columns: [
      { role: "panel", header: "PANEL" },
      { role: "name", header: "DESIGNATION" },
      { role: "grid", header: "LOC" }
    ]
  },
  {
    id: "fmt_embraer_default",
    name: "EMBRAER DEFAULT",
    builtIn: true,
    manufacturers: ["EMBRAER", "EMBRAER_GA"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "BUS / PANEL",
    columns: [
      { role: "grid", header: "GRID / ECB" },
      { role: "name", header: "NAME" }
    ]
  },
  {
    id: "fmt_crj_bombardier_default",
    name: "CRJ / BOMBARDIER DEFAULT",
    builtIn: true,
    manufacturers: ["CRJ", "BOMBARDIER_GA"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "CBP / PANEL",
    columns: [
      { role: "grid", header: "GRID" },
      { role: "name", header: "NAME" }
    ]
  },
  {
    id: "fmt_md_douglas_default",
    name: "MD / DOUGLAS DEFAULT",
    builtIn: true,
    manufacturers: ["MD"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "PANEL",
    columns: [
      { role: "row", header: "ROW" },
      { role: "col", header: "COL" },
      { role: "name", header: "NAME" }
    ]
  },
  {
    id: "fmt_turboprop_default",
    name: "ATR / DE HAVILLAND DEFAULT",
    builtIn: true,
    manufacturers: ["TURBOPROP_COMM"],
    layoutMode: "panel_grouped",
    panelGroupLabel: "BUS / PANEL",
    columns: [
      { role: "grid", header: "GRID" },
      { role: "name", header: "NAME" }
    ]
  },
  {
    id: "fmt_generic_default",
    name: "GENERIC DEFAULT",
    builtIn: true,
    manufacturers: GENERIC_MFR_IDS,
    layoutMode: "inline_table",
    columns: [
      { role: "panel", header: "LOCATION" },
      { role: "name", header: "DESCRIPTION" }
    ]
  }
];

export const GENERIC_DEFAULT_LOTO_FORMAT: LotoFormatProfile =
  BUILT_IN_LOTO_FORMATS[BUILT_IN_LOTO_FORMATS.length - 1]!;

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

export function isCbGridCoordinateToken(tokRaw: string): boolean {
  const tok = tokRaw.trim().toUpperCase();
  if (!tok || /^\d+$/.test(tok) || /^\d+VU$/.test(tok)) {
    return false;
  }
  return (
    /^[A-Z]{1,2}-?\d{1,3}[A-Z]?$/.test(tok) ||
    /^\d{1,2}-?[A-Z]{1,2}-?\d{1,3}[A-Z]?$/.test(tok) ||
    /^\d{1,2}-?[A-Z]$/.test(tok) ||
    /^(?:ECB|SSPC)-?\d{1,3}[A-Z]?$/.test(tok)
  );
}

export function splitGridRowAndCol(gridRaw: string): {
  readonly gridRow: string;
  readonly gridCol: string;
  readonly gridLoc: string;
} {
  const clean = gridRaw.trim().toUpperCase();
  if (!clean) return { gridRow: "", gridCol: "", gridLoc: "" };
  if (/^(?:ECB|SSPC)-?\d{1,3}[A-Z]?$/.test(clean)) {
    return { gridRow: "", gridCol: "", gridLoc: clean };
  }
  const alphaNum = /^([A-Z]{1,2})-?(\d{1,3}[A-Z]?)$/.exec(clean);
  if (alphaNum) {
    return {
      gridRow: alphaNum[1]!,
      gridCol: alphaNum[2]!,
      gridLoc: `${alphaNum[1]!}${alphaNum[2]!}`
    };
  }
  const numAlpha = /^(\d{1,2})-?([A-Z])$/.exec(clean);
  if (numAlpha) {
    return {
      gridRow: numAlpha[1]!,
      gridCol: numAlpha[2]!,
      gridLoc: `${numAlpha[1]!}${numAlpha[2]!}`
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
      if (spaceTokens.length >= 2 && isCbGridCoordinateToken(lastTok)) {
        panel = spaceTokens.slice(0, -1).join(" ");
        gridLoc = lastTok;
      } else if (spaceTokens.length === 1 && rawLoc.includes("/")) {
        const lastSlash = rawLoc.lastIndexOf("/");
        const leftPart = rawLoc.slice(0, lastSlash).trim();
        const rightPart = rawLoc.slice(lastSlash + 1).trim();
        if (leftPart && isCbGridCoordinateToken(rightPart)) {
          panel = leftPart;
          gridLoc = rightPart;
        } else {
          panel = rawLoc;
        }
      } else {
        panel = rawLoc;
      }
    }
  }

  if (gridLoc && (!gridRow || !gridCol)) {
    const split = splitGridRowAndCol(gridLoc);
    if (!gridRow) gridRow = split.gridRow;
    if (!gridCol) gridCol = split.gridCol;
    gridLoc = split.gridLoc;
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
