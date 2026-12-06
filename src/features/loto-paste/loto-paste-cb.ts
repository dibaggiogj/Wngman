import {
  BUILT_IN_LOTO_FORMATS,
  type LotoFormatProfile
} from "@entities/loto-config/oem-formats";
import {
  getActiveFormatForManufacturer,
  getAllLotoFormats,
  getFormatsForManufacturer,
  getLotoConfig,
  getLotoFormatById
} from "@entities/loto-config/store";
import { getFleetManufacturerId } from "@shared/config/fleets";

export interface ParsedCbRowInternal {
  readonly panel: string;
  readonly grid: string;
  readonly description: string;
  readonly componentId?: string;
  readonly itemType?: "cb" | "pin" | "switch" | "collar";
  readonly matchedFormat?: LotoFormatProfile;
}

export const PANEL_TOKEN_RE =
  /^(?:P\d{1,3}(?:-\d{1,2})?|\d{2,4}VU(?:-\d{1,3})?|E\d(?:-\d)?|(?:CBP|CB|JB|LCC|RCC|ICC|LICC|RICC|SPDA|EPDC|DCMP|ACMP)-?\d{1,2}[A-Z]?|(?:LH|RH|LEFT|RIGHT|MAIN|ESS|STBY|HOT|FWD|AFT)-(?:BUS|CB|CBP))$/;

const NAMED_BUS_HEADER_RE =
  /^(?:(?:LEFT|RIGHT|LH|RH|MAIN|ESS|ESSENTIAL|STBY|STANDBY|HOT|BATT|BATTERY|FWD|AFT|OVERHEAD|AVIONICS|AC|DC|GEN|\d)\s+){1,3}(?:BUS|CB\s+PANEL|CBP)$/;

const GRID_COORD_RE = /^[A-Z]{1,2}\d{1,3}$/;
const GRID_OR_ECB_RE = /^(?:[A-Z]{1,2}\d{1,3}|ECB-?\d{1,3})$/;

export const PROSE_VERB_START_RE =
  /^(?:OPEN|CLOSE|INSTALL|REMOVE|MAKE\s+SURE|PUT|SET|PLACE|ATTACH|DO\s+THIS|IF\s+YOU|REFER\s+TO|OBEY|PREPARE|FOR\s+AIRPLANES|ON\s+THE|AT\s+THE|SUBTASK|TASK|ACCESS)\b/i;

export function isValidComponentCode(candidate: string): boolean {
  const clean = candidate.trim().toUpperCase();
  if (clean.length < 3 || clean.length > 12) return false;
  if (!/^[A-Z0-9-]+$/.test(clean)) return false;
  if (!/[A-Z]/.test(clean) || !/\d/.test(clean)) return false;
  if (/(?:VAC|VDC|HZ|PSI|RPM|DEG|LBS|KGS|MIN|SEC)$/.test(clean)) return false;
  if (/^(?:ENG|APU|SYS|BUS|GEN|HYD|PACK|AC|DC)-?\d+$/.test(clean)) return false;
  return true;
}

export function extractComponentId(rawDesc: string): {
  readonly description: string;
  readonly componentId?: string;
} {
  let foundId = "";
  const cleaned = rawDesc
    .replace(/\(([A-Za-z0-9-]{3,12})\)/g, (full, inner: string) => {
      if (!foundId && isValidComponentCode(inner)) {
        foundId = inner.trim().toUpperCase();
        return " ";
      }
      return full;
    })
    .replace(/\s+/g, " ")
    .trim();

  return foundId
    ? { description: cleaned, componentId: foundId }
    : { description: cleaned };
}

export function resolveCandidateFormats(options: {
  readonly fleet?: string;
  readonly fleets?: readonly string[];
  readonly formatId?: string;
}): {
  readonly formats: readonly LotoFormatProfile[];
  readonly mfrIds: readonly string[];
  readonly explicitFormat?: LotoFormatProfile;
} {
  const fleetInputs = [
    ...(options.fleet ? [options.fleet] : []),
    ...(options.fleets ?? [])
  ];
  const mfrSet = new Set<string>();
  for (const fl of fleetInputs) {
    const mfr = getFleetManufacturerId(fl);
    if (mfr) mfrSet.add(mfr);
  }
  const mfrIds = Array.from(mfrSet);

  const seen = new Set<string>();
  const ordered: LotoFormatProfile[] = [];
  const pushFmt = (fmt: LotoFormatProfile | undefined): void => {
    if (!fmt || seen.has(fmt.id)) return;
    seen.add(fmt.id);
    ordered.push(fmt);
  };

  const explicitFormat =
    options.formatId && options.formatId !== "auto"
      ? getLotoFormatById(options.formatId)
      : undefined;
  if (explicitFormat) {
    pushFmt(explicitFormat);
  }

  for (const mfr of mfrIds) {
    pushFmt(getActiveFormatForManufacturer(mfr));
    for (const linked of getFormatsForManufacturer(mfr)) {
      pushFmt(linked);
    }
  }

  for (const custom of getLotoConfig().customFormats) {
    pushFmt(custom);
  }
  for (const builtIn of BUILT_IN_LOTO_FORMATS) {
    pushFmt(builtIn);
  }

  return { formats: ordered, mfrIds, explicitFormat };
}

export function getCandidateFormatsInfo(options: {
  readonly fleet?: string;
  readonly fleets?: readonly string[];
}): {
  readonly linkedFormats: readonly LotoFormatProfile[];
  readonly allFormats: readonly LotoFormatProfile[];
  readonly defaultAutoLabel: string;
} {
  const { mfrIds } = resolveCandidateFormats(options);
  const allFormats = getAllLotoFormats();
  if (mfrIds.length === 0) {
    return {
      linkedFormats: allFormats,
      allFormats,
      defaultAutoLabel: "ALL OEM + CUSTOM"
    };
  }
  const seen = new Set<string>();
  const linked: LotoFormatProfile[] = [];
  for (const mfr of mfrIds) {
    for (const fmt of getFormatsForManufacturer(mfr)) {
      if (!seen.has(fmt.id)) {
        seen.add(fmt.id);
        linked.push(fmt);
      }
    }
  }
  const primaryActive = getActiveFormatForManufacturer(mfrIds[0]!);
  return {
    linkedFormats: linked,
    allFormats,
    defaultAutoLabel:
      mfrIds.length === 1 ? primaryActive.name : `${mfrIds.length} OEM PROFILES`
  };
}

export function isCustomTableHeaderLine(
  lineUpper: string,
  candidates: readonly LotoFormatProfile[]
): LotoFormatProfile | null {
  const cols = lineUpper
    .split(/\t+|\s{2,}|\s*\|\s*/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (cols.length < 2 || cols.length > 6) return null;

  for (const fmt of candidates) {
    const headers = fmt.columns.map((c) => c.header.toUpperCase());
    const hits = cols.filter((col) => headers.includes(col)).length;
    if (hits >= 2 && hits === cols.length) {
      return fmt;
    }
  }
  return null;
}

export function detectStandalonePanelHeader(lineUpper: string): string | null {
  const cleaned = lineUpper
    .replace(/^(?:BUS\s*\/\s*PANEL|CBP\s*\/\s*PANEL|PANEL)\s*[:#-]?\s*/, "")
    .replace(/\s*[:—-]\s*$/, "")
    .trim();
  if (!cleaned || PROSE_VERB_START_RE.test(cleaned)) return null;

  if (NAMED_BUS_HEADER_RE.test(cleaned)) {
    return cleaned.replace(/\s+/g, " ");
  }

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const first = tokens[0]!.replace(/[,:;]$/, "");
  if (!PANEL_TOKEN_RE.test(first)) return null;
  if (tokens.length === 1) return first;

  const second = tokens[1]!;
  const third = tokens[2] ?? "";
  const last = tokens[tokens.length - 1]!;
  if (GRID_OR_ECB_RE.test(second)) return null;
  if (/^[A-Z]{1,2}$/.test(second) && /^\d{1,3}$/.test(third)) return null;
  if (tokens.length >= 3 && GRID_OR_ECB_RE.test(last)) return null;
  if (isValidComponentCode(second.replace(/^\(|\)$/g, "")) && GRID_OR_ECB_RE.test(third)) {
    return null;
  }

  if (
    /\b(?:PANEL|BUS|CBP|LOAD\s+CONTROL|POWER|OVERHEAD|ELEC|CIRCUIT|LEFT|RIGHT|CTR|CENTER|FWD|AFT|CABIN|AVIONICS|BAY|COMPARTMENT)\b/.test(
      cleaned
    ) &&
    tokens.length <= 9
  ) {
    return first;
  }
  return null;
}

function tryParseByFormatColumns(
  cols: readonly string[],
  candidates: readonly LotoFormatProfile[],
  activePanel: string,
  explicitFormatId?: string
): ParsedCbRowInternal | null {
  if (cols.length < 2) return null;

  for (const fmt of candidates) {
    if (fmt.builtIn && fmt.id !== explicitFormatId) continue;

    const variants = [fmt.columns];
    const withoutId = fmt.columns.filter((c) => c.role !== "id");
    if (withoutId.length >= 2 && withoutId.length < fmt.columns.length) {
      variants.push(withoutId);
    }

    for (const colDefs of variants) {
      if (cols.length !== colDefs.length) continue;

      let panel = activePanel;
      let rowPart = "";
      let colPart = "";
      let gridPart = "";
      let compId = "";
      let descPart = "";
      let actionType: "cb" | "pin" | "switch" | "collar" = "cb";
      let hasActionCol = false;
      let valid = true;
      let anchors = 0;

      for (let i = 0; i < colDefs.length; i++) {
        const def = colDefs[i]!;
        const val = cols[i]!.trim();
        if (!val) {
          valid = false;
          break;
        }
        if (def.role === "skip") {
          continue;
        }
        if (def.role === "action") {
          const uAct = val.toUpperCase();
          if (/\b(?:PIN|SLEEVE|DOWNLOCK)\b/.test(uAct)) {
            actionType = "pin";
          } else if (/\b(?:SWITCH|SW|VALVE|VLV|LEVER)\b/.test(uAct)) {
            actionType = "switch";
          } else if (/\b(?:TAG|COLLAR|STD-\d+|DO\s+NOT)\b/.test(uAct)) {
            actionType = "collar";
          } else {
            actionType = "cb";
          }
          hasActionCol = true;
          anchors += 1;
          continue;
        }
        if (def.role === "panel") {
          const cleanP = val.replace(/[,:;]$/, "");
          if (PROSE_VERB_START_RE.test(cleanP) || cleanP.length > 24) {
            valid = false;
            break;
          }
          panel = cleanP;
          if (PANEL_TOKEN_RE.test(cleanP) || NAMED_BUS_HEADER_RE.test(cleanP)) {
            anchors += 1;
          }
        } else if (def.role === "row") {
          if (!/^[A-Z]{1,2}$/.test(val)) {
            valid = false;
            break;
          }
          rowPart = val;
        } else if (def.role === "col") {
          if (!/^\d{1,3}[A-Z]?$/.test(val)) {
            valid = false;
            break;
          }
          colPart = val;
        } else if (def.role === "grid") {
          if (!GRID_OR_ECB_RE.test(val)) {
            valid = false;
            break;
          }
          gridPart = val;
          anchors += 1;
        } else if (def.role === "id") {
          const cleanId = val.replace(/^\(|\)$/g, "");
          if (!isValidComponentCode(cleanId)) {
            valid = false;
            break;
          }
          compId = cleanId;
          anchors += 1;
        } else if (def.role === "name") {
          if (!/[A-Z]/.test(val) || val.length < 2) {
            valid = false;
            break;
          }
          descPart = val;
        }
      }

      if (rowPart && colPart) anchors += 1;
      if (!valid || (!panel && !hasActionCol) || !descPart || anchors === 0) continue;

      const grid = gridPart || `${rowPart}${colPart}`;
      const extracted = extractComponentId(descPart);
      const finalDesc = extracted.description.replace(/^[-•:]+\s*/, "").trim();
      if (!finalDesc) continue;

      return {
        panel: panel || "AIRCRAFT",
        grid,
        description: finalDesc.slice(0, 80),
        ...(compId || extracted.componentId
          ? { componentId: compId || extracted.componentId }
          : {}),
        ...(actionType !== "cb" ? { itemType: actionType } : {}),
        matchedFormat: fmt
      };
    }
  }
  return null;
}

function inferBuiltInFormatForRow(
  panel: string,
  grid: string,
  isTrailingLoc: boolean,
  mfrIds: readonly string[]
): LotoFormatProfile | undefined {
  if (isTrailingLoc || /^\d{2,4}VU/.test(panel)) {
    return getActiveFormatForManufacturer("AIRBUS");
  }
  if (/^ECB-?\d/.test(grid) || /^(?:ICC|LICC|RICC|SPDA)/.test(panel)) {
    return getActiveFormatForManufacturer("EMBRAER");
  }
  if (/^CBP/.test(panel)) {
    return getActiveFormatForManufacturer("CRJ");
  }
  if (/^P\d/.test(panel)) {
    if (mfrIds.includes("MD") && !mfrIds.includes("BOEING")) {
      return getActiveFormatForManufacturer("MD");
    }
    return getActiveFormatForManufacturer("BOEING");
  }
  if (mfrIds.length > 0) {
    return getActiveFormatForManufacturer(mfrIds[0]!);
  }
  return undefined;
}

export function tryParseCbRow(
  lineUpper: string,
  activePanel: string,
  candidates: readonly LotoFormatProfile[],
  mfrIds: readonly string[],
  explicitFormatId?: string
): ParsedCbRowInternal | null {
  const cols = lineUpper
    .split(/\t+|\s{2,}|\s*\|\s*/)
    .map((c) => c.trim())
    .filter(Boolean);

  const customMatch = tryParseByFormatColumns(
    cols,
    candidates,
    activePanel,
    explicitFormatId
  );
  if (customMatch) return customMatch;

  const tokens = lineUpper
    .replace(/\|/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length < 2) return null;

  let idx = 0;
  let rowPanel = activePanel;

  const maybePanel = tokens[0]!.replace(/[,:;]$/, "");
  if (PANEL_TOKEN_RE.test(maybePanel)) {
    rowPanel = maybePanel;
    idx = 1;
  }

  if (idx === 1 && activePanel && GRID_COORD_RE.test(maybePanel)) {
    const peek1 = tokens[1] ?? "";
    const peek2 = tokens[2] ?? "";
    const lastTok = tokens[tokens.length - 1] ?? "";
    const hasCoordAfter =
      GRID_OR_ECB_RE.test(peek1) ||
      (/^[A-Z]{1,2}$/.test(peek1) && /^\d{1,3}$/.test(peek2)) ||
      (tokens.length >= 3 && GRID_COORD_RE.test(lastTok)) ||
      (isValidComponentCode(peek1.replace(/^\(|\)$/g, "")) && GRID_OR_ECB_RE.test(peek2));
    if (!hasCoordAfter) {
      rowPanel = activePanel;
      idx = 0;
    }
  }

  if (!rowPanel) return null;

  const t1 = tokens[idx] ?? "";
  const t2 = tokens[idx + 1] ?? "";

  // 1. Airbus Inline Layout: PANEL | DESIGNATION | [FIN] | LOC
  const lastToken = tokens[tokens.length - 1] ?? "";
  if (
    tokens.length >= idx + 2 &&
    !GRID_OR_ECB_RE.test(t1) &&
    !(/^[A-Z]{1,2}$/.test(t1) && /^\d{1,3}$/.test(t2)) &&
    GRID_COORD_RE.test(lastToken)
  ) {
    let endIdx = tokens.length - 1;
    let finCode = "";
    const prevToken = (tokens[endIdx - 1] ?? "").replace(/^\(|\)$/g, "");
    if (endIdx - 1 > idx && isValidComponentCode(prevToken)) {
      finCode = prevToken;
      endIdx -= 1;
    }
    const midRaw = tokens.slice(idx, endIdx).join(" ").trim();
    if (midRaw && (!PROSE_VERB_START_RE.test(midRaw) || cols.length >= 2)) {
      const extracted = extractComponentId(midRaw);
      const finalDesc = extracted.description.replace(/^[-•:]+\s*/, "").trim();
      if (finalDesc) {
        const compId = finCode || extracted.componentId;
        return {
          panel: rowPanel,
          grid: lastToken,
          description: finalDesc.slice(0, 80),
          ...(compId ? { componentId: compId } : {}),
          matchedFormat: inferBuiltInFormatForRow(rowPanel, lastToken, true, mfrIds)
        };
      }
    }
  }

  // 2. Embraer / ID-First Layout: [PANEL] | ID | GRID/ECB | NAME
  const cleanT1 = t1.replace(/^\(|\)$/g, "");
  const isBreakerIdToken =
    /^(?:CB-?\d{2,5}|C\d{3,6}|\d{1,4}[A-Z]{1,3}\d?)$/.test(cleanT1) ||
    (!GRID_OR_ECB_RE.test(t1) && isValidComponentCode(cleanT1));
  if (
    tokens.length >= idx + 3 &&
    isBreakerIdToken &&
    GRID_OR_ECB_RE.test(t2)
  ) {
    const rawRest = tokens.slice(idx + 2).join(" ").trim();
    if (rawRest && (!PROSE_VERB_START_RE.test(rawRest) || cols.length >= 2)) {
      const extracted = extractComponentId(rawRest);
      const finalDesc = extracted.description.replace(/^[-•:]+\s*/, "").trim();
      if (finalDesc) {
        return {
          panel: rowPanel,
          grid: t2,
          description: finalDesc.slice(0, 80),
          componentId: cleanT1,
          matchedFormat: inferBuiltInFormatForRow(rowPanel, t2, false, mfrIds)
        };
      }
    }
  }

  // 3. Standard Grid-First Layout: [PANEL] | ROW COL / GRID | [ID] | NAME
  let grid = "";
  if (GRID_OR_ECB_RE.test(t1)) {
    grid = t1;
    idx += 1;
  } else if (/^[A-Z]{1,2}$/.test(t1) && /^\d{1,3}$/.test(t2)) {
    grid = `${t1}${t2}`;
    idx += 2;
  } else {
    return null;
  }

  let explicitCompId = "";
  const maybeComp = (tokens[idx] ?? "").replace(/^\(|\)$/g, "");
  if (
    tokens.length > idx + 1 &&
    (/^(?:C\d{3,6}|CB-?\d{2,5}|\d{1,4}[A-Z]{1,3}\d?)$/.test(maybeComp) ||
      (cols.length >= 3 && isValidComponentCode(maybeComp)))
  ) {
    explicitCompId = maybeComp;
    idx += 1;
  }

  const rawRest = tokens.slice(idx).join(" ").trim();
  if (!rawRest || (PROSE_VERB_START_RE.test(rawRest) && cols.length < 2)) {
    return null;
  }

  const extracted = extractComponentId(rawRest);
  const finalDesc = extracted.description.replace(/^[-•:]+\s*/, "").trim();
  if (!finalDesc) return null;

  const compId = explicitCompId || extracted.componentId;
  return {
    panel: rowPanel,
    grid,
    description: finalDesc.slice(0, 80),
    ...(compId ? { componentId: compId } : {}),
    matchedFormat: inferBuiltInFormatForRow(rowPanel, grid, false, mfrIds)
  };
}
