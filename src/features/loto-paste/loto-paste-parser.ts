import {
  splitGridRowAndCol,
  type LotoFormatProfile
} from "@entities/loto-config/oem-formats";
import {
  getActiveFormatForManufacturer,
  getCowlAndDoorCardsForFleet,
  type LotoCategory
} from "@entities/loto-config/store";
import {
  detectStandalonePanelHeader,
  extractComponentId,
  getCandidateFormatsInfo,
  isCustomTableHeaderLine,
  PANEL_TOKEN_RE,
  PROSE_VERB_START_RE,
  resolveCandidateFormats,
  tryParseCbRow
} from "@features/loto-paste/loto-paste-cb";

export interface ParsedPasteLotoItem {
  readonly type: "cb" | "pin" | "switch" | "collar";
  readonly category: LotoCategory;
  readonly location: string;
  readonly description: string;
  readonly componentId?: string;
  readonly panel?: string;
  readonly gridRow?: string;
  readonly gridCol?: string;
  readonly gridLoc?: string;
}

export interface ParsedPasteCowlItem {
  readonly cardId: string;
  readonly label: string;
  readonly engineIndex?: number;
  readonly cowlRole?: "fan" | "fan_core" | "single";
}

export interface ParsedLotoPasteResult {
  readonly lotoItems: readonly ParsedPasteLotoItem[];
  readonly cowlItems: readonly ParsedPasteCowlItem[];
  readonly noteItems: readonly string[];
  readonly hasRestoreWarning: boolean;
  readonly matchedFormatId?: string;
  readonly matchedFormatName?: string;
}

export interface ParseLotoPasteOptions {
  readonly mode?: "loto_status" | "task_builder";
  readonly fleet?: string;
  readonly fleets?: readonly string[];
  readonly formatId?: string;
}

const RESTORE_WARN_RE =
  /\b(?:REMOVE\s+(?:THE\s+)?(?:DO\s+NOT\s+OPERATE|SAFETY\s+TAG\w*|WARNING\s+TAG\w*|SAFETY\s+PIN\w*|LOCK\s+PIN\w*|DOWNLOCK\s+PIN\w*|DEACTIVATION\s+PIN\w*|COLLAR\w*)|CLOSE\s+(?:THESE|THE|ALL)\s+CIRCUIT\s+BREAKER\w*|JOB\s+CLOSE[-\s]?UP|PUT\s+THE\s+AIRPLANE\s+BACK)\b/i;

const STEP_START_RE =
  /^\s*(?:\([a-zA-Z0-9]{1,3}\)|\d{1,2}[.)]|[A-Z][.)]|SUBTASK\b|TASK\b)/i;

const CALLOUT_START_RE = /^\s*(?:WARNING|CAUTION|NOTE)\s*(?::|-|$)/i;

const TABLE_HEADER_RE =
  /^(?:PANEL|BUS(?:\s*\/\s*PANEL)?|CBP(?:\s*\/\s*PANEL)?|ROW|GRID|CB|LOCATION|COL|NUMBER|FIN|EIN|ID|DESIGNATION)\b.*\b(?:NAME|NOMENCLATURE|DESCRIPTION|DESIGNATION|LOC|GRID(?:\s*\/\s*ECB)?|CIRCUIT\s+BREAKER|SYSTEM)\b$/i;

function cleanStepPrefix(line: string): string {
  return line
    .replace(/^\s*(?:\([a-zA-Z0-9]{1,3}\)|\d{1,2}[.)]|[A-Z][.)]|[-•*])\s*/, "")
    .trim();
}

function extractStepDevices(stepTextRaw: string): ParsedPasteLotoItem[] {
  const out: ParsedPasteLotoItem[] = [];
  const upper = stepTextRaw.toUpperCase().replace(/\s+/g, " ").trim();
  if (!upper || RESTORE_WARN_RE.test(upper)) return out;

  if (/\b(?:PIN|PINS|SLEEVE|LOCKOUT)\b/.test(upper) && /\b(?:INSTALL|ENGAGE|INSERT|PUT)\b/.test(upper)) {
    const partMatch = /\b(SPL-\d{3,6}|GSE-\d{3,6}|T\/R\s+PIN)\b/.exec(upper);
    let loc = "AIRCRAFT";
    if (/\bTHRUST\s+REVERSER|\bT\/R\b/.test(upper)) loc = "THRUST REVERSER";
    else if (/\bLANDING\s+GEAR|\bDOWNLOCK|\bMAIN\s+GEAR|\bNOSE\s+GEAR/.test(upper)) loc = "LANDING GEAR";
    else if (/\bFLAP|\bSLAT|\bSPOILER|\bFLT\s+CONTROL/.test(upper)) loc = "FLT CONTROLS";

    const pinKind = /\bDOWNLOCK\s+PIN/.test(upper)
      ? "DOWNLOCK PIN"
      : /\bDEACTIVATION\s+PIN/.test(upper)
        ? "DEACTIVATION PIN"
        : "SAFETY / LOCK PIN";
    const desc = partMatch ? `${pinKind} (${partMatch[1]})` : `INSTALL ${pinKind}`;
    out.push({ type: "pin", category: "device", location: loc, description: desc });
  }

  const panelInStep = /\b(P\d{1,3}(?:-\d{1,2})?|\d{2,4}VU)\b/.exec(upper)?.[1] ?? "";
  const switchMatch =
    /(?:PUT|SET|PLACE|MAKE\s+SURE|MOVE)\s+THE\s+([A-Z0-9/#\s-]{3,44}?)\s+(SWITCH|LEVER|VALVE|CONTROL\s+SWITCH|SHUTOFF\s+VALVE)\s+(?:TO|IN|IS\s+IN)\s+(?:THE\s+)?(OFF|CLOSED|ISOLATE|CUTOFF|DISARMED|SHUT\s*OFF|DEACTIVATED)\b/.exec(
      upper
    ) ??
    /\bCLOSE\s+THE\s+([A-Z0-9/#\s-]{3,40}?)\s+(ISOLATION\s+VALVE|SHUTOFF\s+VALVE|BLEED\s+VALVE|VALVE)\b/.exec(
      upper
    );

  if (switchMatch) {
    const subj = switchMatch[1]!.trim().replace(/\s+/g, " ");
    const kind = switchMatch[2]!.trim();
    const state = (switchMatch[3] ?? "CLOSED").trim();
    const loc =
      panelInStep ||
      (/\bENG(?:INE)?\s*1\b/.test(subj)
        ? "ENG 1"
        : /\bENG(?:INE)?\s*2\b/.test(subj)
          ? "ENG 2"
          : "FLT DECK");
    out.push({
      type: "switch",
      category: "device",
      location: loc,
      description: `${subj} ${kind} — ${state}`.slice(0, 80)
    });
  }

  if (/\b(?:DO\s+NOT\s+OPERATE|STD-\d{3,5}|WARNING\s+TAG|SAFETY\s+COLLAR|CB\s+COLLAR)\b/.test(upper)) {
    const stdMatch = /\b(STD-\d{3,5})\b/.exec(upper);
    const onCircuitBreakers = /\bCIRCUIT\s+BREAKER/.test(upper);
    if (!onCircuitBreakers || Boolean(stdMatch)) {
      const targetMatch = /\bTO\s+THE\s+([A-Z0-9/#\s-]{3,34}?)(?:\s+ON\b|[.,;]|$)/.exec(upper);
      const loc =
        panelInStep ||
        (onCircuitBreakers
          ? "CB PANEL"
          : targetMatch?.[1]?.trim().slice(0, 28) || "FLT DECK");
      const tagLabel = /\bCOLLAR/.test(upper)
        ? "SAFETY COLLAR"
        : "DO NOT OPERATE TAG";
      const desc = stdMatch ? `${tagLabel} (${stdMatch[1]})` : tagLabel;
      out.push({
        type: "collar",
        category: "device",
        location: loc,
        description: desc
      });
    }
  }

  return out;
}

function detectAccessPanelsAndCowls(
  lines: readonly string[],
  fleetRaw: string
): {
  readonly cowlItems: ParsedPasteCowlItem[];
  readonly noteItems: string[];
} {
  const fleetCards = getCowlAndDoorCardsForFleet(fleetRaw || "737-800");
  const doorCards = fleetCards.filter((c) => c.section === "DOORS");
  const engFlags = new Map<number, { fan: boolean; core: boolean }>();
  const matchedDoorIds = new Set<string>();
  const cowlItems: ParsedPasteCowlItem[] = [];
  const noteItems: string[] = [];

  const markEng = (engNum: number, kind: "fan" | "core"): void => {
    const cur = engFlags.get(engNum) ?? { fan: false, core: false };
    if (kind === "fan") cur.fan = true;
    else cur.core = true;
    engFlags.set(engNum, cur);
  };

  for (const rawLine of lines) {
    const u = rawLine.toUpperCase().replace(/\s+/g, " ").trim();
    if (!u || CALLOUT_START_RE.test(u)) continue;

    const isCowlMention =
      /\b(?:FAN\s+COWL|THRUST\s+REVERSER\s+(?:COWL|HALF|HALVES|SLEEVE)|CORE\s+COWL)\b/.test(u) ||
      /\b(?:711[A-Z]{1,2}|712[A-Z]{1,2}|781[A-Z]{1,2}|782[A-Z]{1,2}|411[A-Z]|421[A-Z])\b/.test(u);

    if (isCowlMention) {
      const engNums: number[] = [];
      if (/\b(?:ENG(?:INE)?\s*1|LEFT\s+ENG|#1\s+ENG|711|781|411)\b/.test(u)) engNums.push(1);
      if (/\b(?:ENG(?:INE)?\s*2|RIGHT\s+ENG|#2\s+ENG|712|782|421)\b/.test(u)) engNums.push(2);
      if (engNums.length === 0) engNums.push(1);

      const isCoreOrTr = /\b(?:THRUST\s+REVERSER|CORE\s+COWL|781|782)\b/.test(u);
      const isFan = /\b(?:FAN\s+COWL|711|712|411|421)\b/.test(u);

      for (const eng of engNums) {
        if (isCoreOrTr) markEng(eng, "core");
        if (isFan) markEng(eng, "fan");
      }
      continue;
    }

    const doorRowMatch =
      /^(\d{3}[A-Z]{1,3})\s+([A-Z0-9/\s-]{4,48}?(?:DOOR|PANEL|COWL|HATCH)[A-Z0-9/\s-]*)$/.exec(
        cleanStepPrefix(u)
      ) ??
      /\b((?:APU\s+COWL|FWD\s+E\/E|MAIN\s+E\/E|AFT\s+CARGO|FWD\s+CARGO|RADOME)\s+(?:ACCESS\s+)?DOOR)\b/.exec(
        u
      );

    if (doorRowMatch) {
      const fullDoorText =
        doorRowMatch.length >= 3 && doorRowMatch[2]
          ? `${doorRowMatch[1]} ${doorRowMatch[2]}`.replace(/\s+/g, " ").trim()
          : doorRowMatch[1]!.replace(/\s+/g, " ").trim();

      const strippedDoorText = fullDoorText
        .replace(/^\d{3}[A-Z]+\s+/, "")
        .replace(/\bACCESS\s+/g, "")
        .trim();
      const matchedDoor = doorCards.find((dc) => {
        const dl = dc.title.toUpperCase().replace(/\bACCESS\s+/g, "").trim();
        return (
          fullDoorText.includes(dl) ||
          strippedDoorText.includes(dl) ||
          dl.includes(strippedDoorText)
        );
      });

      if (matchedDoor) {
        if (!matchedDoorIds.has(matchedDoor.id)) {
          matchedDoorIds.add(matchedDoor.id);
          cowlItems.push({ cardId: matchedDoor.id, label: matchedDoor.fullLabel });
        }
      } else {
        const noteStr = `ACCESS PANEL: ${fullDoorText}`;
        if (!noteItems.includes(noteStr)) {
          noteItems.push(noteStr);
        }
      }
    }
  }

  for (const [engNum, flags] of Array.from(engFlags.entries()).sort((a, b) => a[0] - b[0])) {
    const singleCard = fleetCards.find(
      (c) => c.engineIndex === engNum && c.cowlRole === "single"
    );
    if (singleCard) {
      cowlItems.unshift({
        cardId: singleCard.id,
        label: singleCard.fullLabel,
        engineIndex: engNum,
        cowlRole: "single"
      });
      continue;
    }

    const targetRole = flags.core ? "fan_core" : "fan";
    const resolved = fleetCards.find(
      (c) => c.engineIndex === engNum && c.cowlRole === targetRole
    );
    if (resolved) {
      cowlItems.push({
        cardId: resolved.id,
        label: resolved.fullLabel,
        engineIndex: engNum,
        cowlRole: targetRole
      });
    }
  }

  return { cowlItems, noteItems };
}

export function normalizeLotoDuplicateKey(location: string, description: string): string {
  const loc = location.trim().toUpperCase().replace(/\s+/g, " ");
  const desc = description.trim().toUpperCase().replace(/\s+/g, " ");
  return `${loc}||${desc}`;
}

export function getCandidateFormatsForPaste(
  options: Pick<ParseLotoPasteOptions, "fleet" | "fleets">
): {
  readonly linkedFormats: readonly LotoFormatProfile[];
  readonly allFormats: readonly LotoFormatProfile[];
  readonly defaultAutoLabel: string;
} {
  return getCandidateFormatsInfo(options);
}

export function parseSmartLotoPaste(
  rawText: string,
  options: ParseLotoPasteOptions = {}
): ParsedLotoPasteResult {
  const { formats: candidateFormats, mfrIds, explicitFormat } =
    resolveCandidateFormats(options);
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.trim()) {
    const fallbackFmt =
      explicitFormat ??
      (mfrIds.length > 0 ? getActiveFormatForManufacturer(mfrIds[0]!) : undefined);
    return {
      lotoItems: [],
      cowlItems: [],
      noteItems: [],
      hasRestoreWarning: false,
      ...(fallbackFmt
        ? { matchedFormatId: fallbackFmt.id, matchedFormatName: fallbackFmt.name }
        : {})
    };
  }

  const rawLines = normalized.split("\n");
  const cleanLines: string[] = [];
  let inCallout = false;
  let hasRestoreWarning = false;

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      inCallout = false;
      continue;
    }
    if (CALLOUT_START_RE.test(trimmed)) {
      inCallout = true;
      continue;
    }
    if (inCallout) {
      const upper = trimmed.toUpperCase();
      if (
        STEP_START_RE.test(trimmed) ||
        TABLE_HEADER_RE.test(upper) ||
        isCustomTableHeaderLine(upper, candidateFormats) !== null ||
        detectStandalonePanelHeader(upper) !== null ||
        PANEL_TOKEN_RE.test(upper.split(/\s+/)[0] ?? "")
      ) {
        inCallout = false;
      } else {
        continue;
      }
    }

    if (RESTORE_WARN_RE.test(trimmed)) {
      hasRestoreWarning = true;
    }
    cleanLines.push(trimmed);
  }

  const lotoItems: ParsedPasteLotoItem[] = [];
  const seenKeys = new Set<string>();
  let activePanel = "";
  let lastCbIndex = -1;
  let detectedFormat: LotoFormatProfile | undefined = explicitFormat;

  for (const line of cleanLines) {
    const upper = line.toUpperCase().replace(/\s+/g, " ").trim();
    const headerFmt = isCustomTableHeaderLine(line.toUpperCase(), candidateFormats);
    if (headerFmt || TABLE_HEADER_RE.test(upper)) {
      if (headerFmt && !detectedFormat) {
        detectedFormat = headerFmt;
      }
      lastCbIndex = -1;
      continue;
    }

    const panelHdr = detectStandalonePanelHeader(upper);
    if (panelHdr) {
      activePanel = panelHdr;
      lastCbIndex = -1;
      continue;
    }

    const cbRow = tryParseCbRow(
      line.toUpperCase(),
      activePanel,
      candidateFormats,
      mfrIds,
      explicitFormat?.id
    );
    if (cbRow) {
      activePanel = cbRow.panel;
      if (cbRow.matchedFormat && !detectedFormat) {
        detectedFormat = cbRow.matchedFormat;
      }
      const split = splitGridRowAndCol(cbRow.grid);
      const gridLoc = split.gridLoc || cbRow.grid;
      const location =
        cbRow.panel && gridLoc
          ? `${cbRow.panel} • ${gridLoc}`
          : cbRow.panel || gridLoc;
      const key = normalizeLotoDuplicateKey(location, cbRow.description);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        const resolvedType = cbRow.itemType ?? "cb";
        lotoItems.push({
          type: resolvedType,
          category: resolvedType === "cb" ? "cb" : "device",
          location: location || "AIRCRAFT",
          description: cbRow.description,
          ...(cbRow.componentId ? { componentId: cbRow.componentId } : {}),
          ...(resolvedType === "cb" && cbRow.panel ? { panel: cbRow.panel } : {}),
          ...(resolvedType === "cb" && split.gridRow ? { gridRow: split.gridRow } : {}),
          ...(resolvedType === "cb" && split.gridCol ? { gridCol: split.gridCol } : {}),
          ...(resolvedType === "cb" && gridLoc ? { gridLoc } : {})
        });
        lastCbIndex = resolvedType === "cb" ? lotoItems.length - 1 : -1;
      }
      continue;
    }

    if (
      activePanel &&
      lastCbIndex !== -1 &&
      !STEP_START_RE.test(line) &&
      !PROSE_VERB_START_RE.test(upper) &&
      upper.length <= 44 &&
      !/^\d{3}[A-Z]{1,3}\s+/.test(upper)
    ) {
      const prev = lotoItems[lastCbIndex]!;
      const contExtracted = extractComponentId(upper);
      const mergedDesc = [prev.description, contExtracted.description]
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
      const mergedComp = prev.componentId || contExtracted.componentId;

      seenKeys.delete(normalizeLotoDuplicateKey(prev.location, prev.description));
      const updatedItem: ParsedPasteLotoItem = {
        ...prev,
        description: mergedDesc,
        ...(mergedComp ? { componentId: mergedComp } : {})
      };
      lotoItems[lastCbIndex] = updatedItem;
      seenKeys.add(normalizeLotoDuplicateKey(updatedItem.location, updatedItem.description));
      continue;
    }

    lastCbIndex = -1;
    const stepDevices = extractStepDevices(cleanStepPrefix(line));
    for (const dev of stepDevices) {
      const key = normalizeLotoDuplicateKey(dev.location, dev.description);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        lotoItems.push(dev);
      }
    }
  }

  if (!detectedFormat && mfrIds.length > 0) {
    detectedFormat = getActiveFormatForManufacturer(mfrIds[0]!);
  }

  let cowlItems: ParsedPasteCowlItem[] = [];
  let noteItems: string[] = [];
  if (options.mode === "task_builder") {
    const primaryFleet = options.fleet || options.fleets?.[0] || "737-800";
    const detected = detectAccessPanelsAndCowls(cleanLines, primaryFleet);
    cowlItems = detected.cowlItems;
    noteItems = detected.noteItems;
  }

  return {
    lotoItems,
    cowlItems,
    noteItems,
    hasRestoreWarning,
    ...(detectedFormat
      ? {
          matchedFormatId: detectedFormat.id,
          matchedFormatName: detectedFormat.name
        }
      : {})
  };
}
