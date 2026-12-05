import {
  getCowlAndDoorCardsForFleet,
  type LotoCategory
} from "@entities/loto-config/store";

export interface ParsedPasteLotoItem {
  readonly type: "cb" | "pin" | "switch" | "collar";
  readonly category: LotoCategory;
  readonly location: string;
  readonly description: string;
  readonly componentId?: string;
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
}

export interface ParseLotoPasteOptions {
  readonly mode?: "loto_status" | "task_builder";
  readonly fleet?: string;
}

const PANEL_TOKEN_RE =
  /^(?:P\d{1,3}(?:-\d{1,2})?|\d{2,4}VU|E\d(?:-\d)?|(?:CBP|JB|LCC|RCC|ICC)-\d|SPDA\d?)$/;

const GRID_COORD_RE = /^[A-Z]{1,2}\d{1,2}$/;

const RESTORE_WARN_RE =
  /\b(?:REMOVE\s+(?:THE\s+)?(?:DO\s+NOT\s+OPERATE|SAFETY\s+TAG\w*|WARNING\s+TAG\w*|SAFETY\s+PIN\w*|LOCK\s+PIN\w*|DOWNLOCK\s+PIN\w*|DEACTIVATION\s+PIN\w*|COLLAR\w*)|CLOSE\s+(?:THESE|THE|ALL)\s+CIRCUIT\s+BREAKER\w*|JOB\s+CLOSE[-\s]?UP|PUT\s+THE\s+AIRPLANE\s+BACK)\b/i;

const STEP_START_RE =
  /^\s*(?:\([a-zA-Z0-9]{1,3}\)|\d{1,2}[.)]|[A-Z][.)]|SUBTASK\b|TASK\b)/i;

const CALLOUT_START_RE = /^\s*(?:WARNING|CAUTION|NOTE)\s*(?::|-|$)/i;

const TABLE_HEADER_RE =
  /^(?:PANEL\s+)?(?:ROW|GRID|CB|LOCATION|COL|NUMBER|FIN|EIN)\b.*\b(?:NAME|NOMENCLATURE|DESCRIPTION|CIRCUIT\s+BREAKER|SYSTEM)\b$/i;

const PROSE_VERB_START_RE =
  /^(?:OPEN|CLOSE|INSTALL|REMOVE|MAKE\s+SURE|PUT|SET|PLACE|ATTACH|DO\s+THIS|IF\s+YOU|REFER\s+TO|OBEY|PREPARE|FOR\s+AIRPLANES|ON\s+THE|AT\s+THE|SUBTASK|TASK|ACCESS)\b/i;

function isValidComponentCode(candidate: string): boolean {
  const clean = candidate.trim().toUpperCase();
  if (clean.length < 3 || clean.length > 12) return false;
  if (!/^[A-Z0-9-]+$/.test(clean)) return false;
  if (!/[A-Z]/.test(clean) || !/\d/.test(clean)) return false;
  if (/(?:VAC|VDC|HZ|PSI|RPM|DEG|LBS|KGS|MIN|SEC)$/.test(clean)) return false;
  if (/^(?:ENG|APU|SYS|BUS|GEN|HYD|PACK|AC|DC)-?\d+$/.test(clean)) return false;
  return true;
}

function extractComponentId(rawDesc: string): {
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

function detectStandalonePanelHeader(lineUpper: string): string | null {
  const cleaned = lineUpper
    .replace(/^PANEL\s*[:#-]?\s*/, "")
    .replace(/\s*[:—-]\s*$/, "")
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const first = tokens[0]!.replace(/[,:;]$/, "");
  if (!PANEL_TOKEN_RE.test(first)) return null;
  if (tokens.length === 1) return first;

  // If followed immediately by a grid coord (e.g., "P6-2 A7 ..." or "P6-2 B 5 ..."), it's an inline CB row
  const second = tokens[1]!;
  const third = tokens[2] ?? "";
  if (GRID_COORD_RE.test(second)) return null;
  if (/^[A-Z]{1,2}$/.test(second) && /^\d{1,2}$/.test(third)) return null;

  if (
    /\b(?:PANEL|LOAD\s+CONTROL|POWER|OVERHEAD|ELEC|CIRCUIT|LEFT|RIGHT|CTR|CENTER|FWD|AFT|CABIN|AVIONICS|BAY|COMPARTMENT)\b/.test(
      cleaned
    ) &&
    tokens.length <= 9
  ) {
    return first;
  }
  return null;
}

function tryParseCbRow(
  lineUpper: string,
  activePanel: string
): {
  readonly panel: string;
  readonly grid: string;
  readonly description: string;
  readonly componentId?: string;
} | null {
  const cols = lineUpper
    .split(/\t+|\s{2,}/)
    .map((c) => c.trim())
    .filter(Boolean);
  const tokens = lineUpper.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;

  let idx = 0;
  let rowPanel = activePanel;

  const maybePanel = tokens[0]!.replace(/[,:;]$/, "");
  if (PANEL_TOKEN_RE.test(maybePanel)) {
    rowPanel = maybePanel;
    idx = 1;
  }

  if (!rowPanel) return null;

  let grid = "";
  const t1 = tokens[idx] ?? "";
  const t2 = tokens[idx + 1] ?? "";

  if (GRID_COORD_RE.test(t1)) {
    grid = t1;
    idx += 1;
  } else if (/^[A-Z]{1,2}$/.test(t1) && /^\d{1,2}$/.test(t2)) {
    grid = `${t1}${t2}`;
    idx += 2;
  } else {
    return null;
  }

  let explicitCompId = "";
  const maybeComp = (tokens[idx] ?? "").replace(/^\(|\)$/g, "");
  if (
    tokens.length > idx + 1 &&
    (/^C\d{4,6}$/.test(maybeComp) || /^\d{1,3}[A-Z]{2}\d?$/.test(maybeComp))
  ) {
    explicitCompId = maybeComp;
    idx += 1;
  }

  const rawRest = tokens.slice(idx).join(" ").trim();
  if (!rawRest) return null;

  // Guard against false-matching normal English sentences when activePanel is set
  if (PROSE_VERB_START_RE.test(rawRest) && cols.length < 2) {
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
    ...(compId ? { componentId: compId } : {})
  };
}

function cleanStepPrefix(line: string): string {
  return line
    .replace(/^\s*(?:\([a-zA-Z0-9]{1,3}\)|\d{1,2}[.)]|[A-Z][.)]|[-•*])\s*/, "")
    .trim();
}

function extractStepDevices(stepTextRaw: string): ParsedPasteLotoItem[] {
  const out: ParsedPasteLotoItem[] = [];
  const upper = stepTextRaw.toUpperCase().replace(/\s+/g, " ").trim();
  if (!upper || RESTORE_WARN_RE.test(upper)) return out;

  // 1. Safety / Lock / Downlock / Deactivation Pins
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

  // 2. Switches / Levers / Isolation Valves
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

  // 3. Warning Tags / Safety Collars (e.g., DO NOT OPERATE tag, STD-858)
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

    // Check numbered access panel / door table rows (e.g., "315A APU COWL DOOR", "119AL FWD E/E DOOR")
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

    // Coupled rule: if Core/T-R (or both Fan + Core/T-R) is detected, emit ONLY #X ENG FAN/CORE COWLS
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

export function parseSmartLotoPaste(
  rawText: string,
  options: ParseLotoPasteOptions = {}
): ParsedLotoPasteResult {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.trim()) {
    return { lotoItems: [], cowlItems: [], noteItems: [], hasRestoreWarning: false };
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

  for (const line of cleanLines) {
    const upper = line.toUpperCase().replace(/\s+/g, " ").trim();
    if (TABLE_HEADER_RE.test(upper)) {
      lastCbIndex = -1;
      continue;
    }

    const panelHdr = detectStandalonePanelHeader(upper);
    if (panelHdr) {
      activePanel = panelHdr;
      lastCbIndex = -1;
      continue;
    }

    const cbRow = tryParseCbRow(line.toUpperCase(), activePanel);
    if (cbRow) {
      activePanel = cbRow.panel;
      const location = `${cbRow.panel} • ${cbRow.grid}`;
      const key = normalizeLotoDuplicateKey(location, cbRow.description);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        lotoItems.push({
          type: "cb",
          category: "cb",
          location,
          description: cbRow.description,
          ...(cbRow.componentId ? { componentId: cbRow.componentId } : {})
        });
        lastCbIndex = lotoItems.length - 1;
      }
      continue;
    }

    // Wrapped multi-line CB nomenclature continuation (e.g., "ENGINE 1 THRUST REVERSER" + "CONT")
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

  let cowlItems: ParsedPasteCowlItem[] = [];
  let noteItems: string[] = [];
  if (options.mode === "task_builder") {
    const detected = detectAccessPanelsAndCowls(cleanLines, options.fleet ?? "737-800");
    cowlItems = detected.cowlItems;
    noteItems = detected.noteItems;
  }

  return {
    lotoItems,
    cowlItems,
    noteItems,
    hasRestoreWarning
  };
}
