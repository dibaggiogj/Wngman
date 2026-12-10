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

/**
 * Shared OEM C/B hyphen normalizer used across manual entry and voice dictation.
 */
export function normalizeCbPanelHyphens(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\b(SPDA)\s*-\s*(\d{1,2})\b/g, "$1$2")
    .replace(/\b([PEJ]\d{1,3}|CBP|ECB|SSPC)\s*-\s*(\d{1,3}[A-Z]?)\b/g, "$1-$2")
    .replace(/\s+/g, " ");
}

/**
 * Shared Airbus single-digit column zero-padder ("3" -> "03" -> "A03").
 */
export function padAirbusGridColumn(
  colRaw: string,
  isAirbusContext: boolean
): string {
  const col = colRaw.trim().toUpperCase();
  return isAirbusContext && /^\d$/.test(col) ? `0${col}` : col;
}

const STRUCTURED_PANEL_SUFFIX_RE =
  /(?:^|\s)(?:[PEJ]\d{1,3}(?:-\d{1,2}[A-Z]?)?|\d{2,4}VU|CBP-?\d+|SPDA\d+|(?:LEFT|RIGHT|LH|RH)\s+(?:AC|DC)(?:\s+BUS)?|(?:115V|28V)\s+(?:AC|DC)(?:\s+BUS)?|(?:AC|DC|ESSENTIAL|AVIONICS)\s+BUS(?:\s+\d)?)$/;

export function isStructuredCbPanelPrefix(prefixRaw: string): boolean {
  const p = normalizeCbPanelHyphens(prefixRaw);
  if (!p) return false;
  return STRUCTURED_PANEL_SUFFIX_RE.test(p);
}

const NON_ROW_TWO_LETTER_TOKENS = new Set([
  "AC",
  "DC",
  "NO",
  "LH",
  "RH",
  "ID"
]);

export function isCbGridCoordinateToken(
  tokRaw: string,
  precedingPanelOrZone?: string
): boolean {
  const tok = tokRaw.trim().toUpperCase();
  if (!tok || /^\d+$/.test(tok) || /^\d+VU$/.test(tok)) {
    return false;
  }
  // Exclude explicit zone-prefixed Boeing/MD panel tokens ("FLT DECK P6", "OVERHEAD P5")
  if (/^[PEJ]\d{1,3}$/.test(tok)) {
    if (
      precedingPanelOrZone !== undefined &&
      !isStructuredCbPanelPrefix(precedingPanelOrZone)
    ) {
      return false;
    }
  }
  return (
    /^[A-Z]{1,2}-?\d{1,3}[A-Z]?$/.test(tok) ||
    /^\d{1,2}-?[A-Z]{1,2}-?\d{1,3}[A-Z]?$/.test(tok) ||
    /^\d{1,2}-?[A-Z]$/.test(tok) ||
    /^(?:ECB|SSPC)-?\d{1,3}[A-Z]?$/.test(tok)
  );
}

export function splitGridRowAndCol(
  gridRaw: string,
  isAirbusContext = false
): {
  readonly gridRow: string;
  readonly gridCol: string;
  readonly gridLoc: string;
} {
  const clean = normalizeCbPanelHyphens(gridRaw);
  if (!clean) return { gridRow: "", gridCol: "", gridLoc: "" };

  const ecbMatch = /^(ECB|SSPC)[\s-]*(\d{1,3}[A-Z]?)$/.exec(clean);
  if (ecbMatch) {
    const joined = clean.includes("-") || clean.includes(" ")
      ? `${ecbMatch[1]!}-${ecbMatch[2]!}`
      : clean;
    return { gridRow: "", gridCol: "", gridLoc: joined };
  }

  const crjThreePart = /^(\d{1,2})[\s-]+([A-Z]{1,2})[\s-]+(\d{1,3}[A-Z]?)$/.exec(clean);
  if (crjThreePart) {
    return {
      gridRow: "",
      gridCol: "",
      gridLoc: `${crjThreePart[1]!}${crjThreePart[2]!}${crjThreePart[3]!}`
    };
  }

  const alphaNum = /^([A-Z]{1,2})[\s-]*(\d{1,3}[A-Z]?)$/.exec(clean);
  if (alphaNum) {
    const col = padAirbusGridColumn(alphaNum[2]!, isAirbusContext);
    return {
      gridRow: alphaNum[1]!,
      gridCol: col,
      gridLoc: `${alphaNum[1]!}${col}`
    };
  }

  const numAlpha = /^(\d{1,2})[\s-]*([A-Z])$/.exec(clean);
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
  readonly manufacturerId?: string;
}): ResolvedCbCoordinates {
  const rawLoc = normalizeCbPanelHyphens(input.location);
  let panel = normalizeCbPanelHyphens(input.panel ?? "");
  let gridRow = (input.gridRow ?? "").trim().toUpperCase();
  let gridCol = (input.gridCol ?? "").trim().toUpperCase();
  let gridLoc = normalizeCbPanelHyphens(input.gridLoc ?? "");
  const isAirbusMfr =
    normalizeManufacturerId(input.manufacturerId ?? "") === "AIRBUS";

  if (!panel && !gridLoc && rawLoc) {
    const bulletParts = rawLoc.split(/\s*•\s*/);
    if (bulletParts.length >= 2) {
      panel = bulletParts[0]!.trim();
      gridLoc = bulletParts.slice(1).join(" ").trim();
    } else {
      const spaceTokens = rawLoc.split(/\s+/).filter(Boolean);
      const n = spaceTokens.length;
      const lastTok = spaceTokens[n - 1] ?? "";
      const prevTok = spaceTokens[n - 2] ?? "";
      const prev2Tok = spaceTokens[n - 3] ?? "";

      if (
        n >= 4 &&
        /^\d{1,2}$/.test(prev2Tok) &&
        /^[A-Z]{1,2}$/.test(prevTok) &&
        /^\d{1,3}[A-Z]?$/.test(lastTok) &&
        isStructuredCbPanelPrefix(spaceTokens.slice(0, -3).join(" "))
      ) {
        panel = spaceTokens.slice(0, -3).join(" ");
        gridLoc = `${prev2Tok}${prevTok}${lastTok}`;
      } else if (
        n >= 3 &&
        /^(?:ECB|SSPC)$/.test(prevTok) &&
        /^\d{1,3}[A-Z]?$/.test(lastTok)
      ) {
        panel = spaceTokens.slice(0, -2).join(" ");
        gridLoc = `${prevTok}-${lastTok}`;
      } else if (
        n >= 3 &&
        /^[A-Z]{1,2}$/.test(prevTok) &&
        !NON_ROW_TWO_LETTER_TOKENS.has(prevTok) &&
        /^\d{1,3}[A-Z]?$/.test(lastTok) &&
        !(
          /^[PEJ]$/.test(prevTok) &&
          !isStructuredCbPanelPrefix(spaceTokens.slice(0, -2).join(" "))
        )
      ) {
        panel = spaceTokens.slice(0, -2).join(" ");
        gridLoc = `${prevTok} ${lastTok}`;
      } else if (
        n >= 3 &&
        /^\d{1,2}$/.test(prevTok) &&
        /^[A-Z]$/.test(lastTok) &&
        lastTok !== "V" &&
        isStructuredCbPanelPrefix(spaceTokens.slice(0, -2).join(" "))
      ) {
        panel = spaceTokens.slice(0, -2).join(" ");
        gridLoc = `${prevTok} ${lastTok}`;
      } else if (
        n >= 2 &&
        isCbGridCoordinateToken(lastTok, spaceTokens.slice(0, -1).join(" "))
      ) {
        panel = spaceTokens.slice(0, -1).join(" ");
        gridLoc = lastTok;
      } else if (n === 1 && rawLoc.includes("/")) {
        const lastSlash = rawLoc.lastIndexOf("/");
        const leftPart = rawLoc.slice(0, lastSlash).trim();
        const rightPart = rawLoc.slice(lastSlash + 1).trim();
        if (leftPart && isCbGridCoordinateToken(rightPart, leftPart)) {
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
    const split = splitGridRowAndCol(gridLoc, isAirbusMfr);
    if (!gridRow) gridRow = split.gridRow;
    if (!gridCol) gridCol = split.gridCol;
    gridLoc = split.gridLoc;
  } else if (!gridLoc && (gridRow || gridCol)) {
    const paddedCol = padAirbusGridColumn(gridCol, isAirbusMfr);
    gridCol = paddedCol;
    gridLoc = `${gridRow}${paddedCol}`;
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
