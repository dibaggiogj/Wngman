import { makeId } from "@shared/lib/format";

export type HomeBoardColumnRole =
  | "ac"
  | "mechanics"
  | "gate"
  | "eta"
  | "check"
  | "items"
  | "req"
  | "ignore";

export interface HomeBoardColumnDef {
  readonly role: HomeBoardColumnRole;
  readonly header: string;
  readonly xStart?: number;
  readonly xEnd?: number;
}

export interface HomeBoardFormatProfile {
  readonly id: string;
  readonly name: string;
  readonly scope: "home";
  readonly columns: readonly HomeBoardColumnDef[];
  readonly headerKeywords: readonly string[];
  readonly updatedAt: number;
}

export interface HomeParsedBoardRow {
  readonly acRaw: string;
  readonly check: string;
  readonly gate: string;
  readonly ron: string;
  readonly eta: string;
  readonly mechanics: string;
  readonly items: readonly string[];
}

export interface OcrLineLike {
  readonly text: string;
  readonly tabbedText: string;
  readonly words: readonly {
    readonly text: string;
    readonly box: { readonly x0: number; readonly x1: number };
  }[];
}

const VALID_HOME_ROLES = new Set<HomeBoardColumnRole>([
  "ac",
  "mechanics",
  "gate",
  "eta",
  "check",
  "items",
  "req",
  "ignore"
]);

function roundBand(val: unknown): number | undefined {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0 || num > 1) return undefined;
  return Math.round(num * 1000) / 1000;
}

export function sanitizeHomeBoardFormat(
  raw: Partial<HomeBoardFormatProfile> & { readonly name?: string }
): HomeBoardFormatProfile | null {
  const name = String(raw?.name ?? "")
    .trim()
    .toUpperCase()
    .slice(0, 44);
  if (!name) return null;

  const idRaw = String(raw?.id ?? "").trim();
  const id = idRaw || makeId("hfmt");

  const columns: HomeBoardColumnDef[] = [];
  for (const col of raw?.columns ?? []) {
    const role = col?.role as HomeBoardColumnRole;
    if (!VALID_HOME_ROLES.has(role)) continue;
    const header = String(col?.header ?? role)
      .trim()
      .toUpperCase()
      .slice(0, 22);
    const xStart = roundBand(col?.xStart);
    const xEnd = roundBand(col?.xEnd);
    columns.push({
      role,
      header: header || role.toUpperCase(),
      ...(xStart !== undefined && xEnd !== undefined && xEnd >= xStart
        ? { xStart, xEnd }
        : {})
    });
  }

  if (!columns.some((c) => c.role === "ac")) {
    return null;
  }

  const headerKeywords = Array.isArray(raw?.headerKeywords)
    ? raw.headerKeywords
        .map((k) => String(k).trim().toUpperCase())
        .filter(Boolean)
        .slice(0, 14)
    : columns.map((c) => c.header).filter(Boolean);

  return {
    id,
    name,
    scope: "home",
    columns,
    headerKeywords,
    updatedAt: Number.isFinite(raw?.updatedAt) ? Number(raw.updatedAt) : Date.now()
  };
}

function detectGenericHeaderRole(headerRaw: string): HomeBoardColumnRole | null {
  const h = headerRaw.trim().toUpperCase().replace(/\s+/g, " ");
  if (!h) return null;
  if (/^(?:A\/C|ACFT|AIRCRAFT|TAIL|TAIL\s*#|NOSE|NOSE\s*#|SHIP|FIN|REG)$/.test(h)) {
    return "ac";
  }
  if (/\b(?:A\/C|TAIL|NOSE|ACFT|SHIP)\b/.test(h)) return "ac";
  if (/\b(?:CHECK|CHK|PKG|PACKAGE|SVC)\b/.test(h)) return "check";
  if (/\b(?:GATE|GT|STAND|BAY|HANGAR|HGR|RON|SPOT|TRACK|DOCK)\b/.test(h)) {
    return "gate";
  }
  if (/\b(?:TIME\s*IN|ETA|STA|ARR|IN\s*TIME|ON\s*GATE|SKED)\b|^IN$/.test(h)) {
    return "eta";
  }
  if (/\b(?:MECH|MECHANIC|MECHANICS|TECH|TECHS|CREW|ASSIGNED|AMT|NAME)\b/.test(h)) {
    return "mechanics";
  }
  if (/\b(?:REQ|REQD|PARTS|TOOL|SPECIAL\s*REQ)\b/.test(h)) return "req";
  if (/\b(?:LOG|MEL|CDL|SPECIAL|ITEM|ITEMS|TASK|TASKS|WORK|REMARK|NOTE|NOTES|DISCREP)\b/.test(h)) {
    return "items";
  }
  return null;
}

export function looksLikeAircraftIdentifier(raw: string): boolean {
  const clean = raw
    .trim()
    .toUpperCase()
    .replace(/^SHIP\s+/i, "")
    .replace(/[\s-]+/g, "");
  if (!clean || /^(?:A\/C|TAIL|NOSE|GATE|TOTAL|CHECK|DATE|PAGE)$/.test(clean)) {
    return false;
  }
  return /^\d{3,4}$/.test(clean) || /^N[1-9]\d{0,4}[A-Z]{0,2}$/.test(clean);
}

function splitItemParts(val: string): string[] {
  return val
    .split(/[;\n]+/)
    .map((s) => s.replace(/^\s*[-•*]+\s*/, "").trim().toUpperCase())
    .filter(Boolean);
}

function isHeaderLineForKeywords(
  cells: readonly string[],
  keywords: readonly string[]
): boolean {
  const upperCells = cells.map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (upperCells.length === 0) return false;
  if (upperCells.some((c) => looksLikeAircraftIdentifier(c))) return false;
  const kwSet = new Set(keywords.map((k) => k.toUpperCase()));
  let hits = 0;
  for (const c of upperCells) {
    if (kwSet.has(c) || detectGenericHeaderRole(c) !== null) {
      hits += 1;
    }
  }
  return hits >= 2;
}

function mapCellsToRow(
  cells: readonly string[],
  roles: readonly HomeBoardColumnRole[]
): HomeParsedBoardRow | null {
  let acRaw = "";
  let check = "";
  let gate = "";
  let eta = "";
  const mechParts: string[] = [];
  const items: string[] = [];
  const reqParts: string[] = [];

  for (let i = 0; i < roles.length; i++) {
    const val = (cells[i] ?? "").trim();
    if (!val) continue;
    const role = roles[i]!;
    if (role === "ac" && !acRaw) {
      const cleaned = val
        .toUpperCase()
        .replace(/^(?:SHIP|TAIL|NOSE|A\/C)\s*[:#-]?\s*/i, "")
        .trim();
      const firstTok = cleaned.split(/\s+/)[0] ?? "";
      if (looksLikeAircraftIdentifier(firstTok)) {
        acRaw = firstTok;
      }
    } else if (role === "check") {
      check = check ? `${check} / ${val.toUpperCase()}` : val.toUpperCase();
    } else if (role === "gate") {
      gate = gate ? `${gate}/${val.toUpperCase()}` : val.toUpperCase();
    } else if (role === "eta" && !eta) {
      eta = val.toUpperCase();
    } else if (role === "mechanics") {
      mechParts.push(val.toUpperCase());
    } else if (role === "items") {
      items.push(...splitItemParts(val));
    } else if (role === "req") {
      reqParts.push(...splitItemParts(val));
    }
  }

  for (const r of reqParts) {
    items.push(r.startsWith("REQ:") ? r : `REQ: ${r}`);
  }

  if (!acRaw || !looksLikeAircraftIdentifier(acRaw)) return null;

  return {
    acRaw,
    check,
    gate,
    ron: "",
    eta,
    mechanics: mechParts.join(" ").replace(/\s+/g, " ").trim(),
    items
  };
}

function parseLinesWithSpecificHomeFormat(
  lines: readonly OcrLineLike[],
  format: HomeBoardFormatProfile
): HomeParsedBoardRow[] {
  const hasSpatialBands = format.columns.every(
    (c) => c.xStart !== undefined && c.xEnd !== undefined
  );
  const roles = format.columns.map((c) => c.role);
  const out: HomeParsedBoardRow[] = [];

  const colBounds = format.columns.map((col, i) => {
    const prev = i > 0 ? format.columns[i - 1] : undefined;
    const next = i < format.columns.length - 1 ? format.columns[i + 1] : undefined;
    const left = prev ? ((prev.xEnd ?? 0) + (col.xStart ?? 0)) / 2 : 0;
    const right = next ? ((col.xEnd ?? 1) + (next.xStart ?? 1)) / 2 : 1;
    return { left, right };
  });

  for (const ln of lines) {
    let cells: string[];

    if (hasSpatialBands && ln.words.length > 0) {
      const buckets = format.columns.map(() => [] as string[]);
      for (const wd of ln.words) {
        const cx = (wd.box.x0 + wd.box.x1) / 2;
        let idx = colBounds.findIndex((b) => cx >= b.left && cx <= b.right);
        if (idx === -1) {
          idx = cx < 0.5 ? 0 : format.columns.length - 1;
        }
        buckets[idx]!.push(wd.text.trim());
      }
      cells = buckets.map((b) => b.join(" ").trim());
    } else {
      cells = ln.tabbedText
        .split(/\t+|\s{2,}|\s*\|\s*/)
        .map((c) => c.trim());
    }

    if (isHeaderLineForKeywords(cells, format.headerKeywords)) {
      continue;
    }

    const row = mapCellsToRow(cells, roles);
    if (row) {
      out.push(row);
    }
  }

  return out;
}

export function parseGenericOcrHomeBoard(
  lines: readonly OcrLineLike[],
  rawText: string
): HomeParsedBoardRow[] {
  const rawRows: string[][] =
    lines.length > 0
      ? lines.map((l) =>
          l.tabbedText
            .split(/\t+|\s{2,}|\s*\|\s*/)
            .map((c) => c.trim())
            .filter(Boolean)
        )
      : rawText
          .replace(/\r\n/g, "\n")
          .split("\n")
          .map((l) =>
            l
              .split(/\t+|\s{2,}|\s*\|\s*/)
              .map((c) => c.trim())
              .filter(Boolean)
          );

  const nonEmpty = rawRows.filter((r) => r.length > 0);
  if (nonEmpty.length === 0) return [];

  let headerIdx = -1;
  let detectedRoles: HomeBoardColumnRole[] = [];

  for (let i = 0; i < Math.min(4, nonEmpty.length); i++) {
    const row = nonEmpty[i]!;
    const roles = row.map((c) => detectGenericHeaderRole(c));
    if (roles.filter((r) => r !== null).length >= 2) {
      headerIdx = i;
      detectedRoles = roles.map((r) => r ?? "ignore");
      break;
    }
  }

  const out: HomeParsedBoardRow[] = [];
  const startRow = headerIdx !== -1 ? headerIdx + 1 : 0;

  for (let r = startRow; r < nonEmpty.length; r++) {
    const cells = nonEmpty[r]!;
    if (detectedRoles.length > 0 && cells.length >= 2) {
      const paddedRoles = [...detectedRoles];
      while (paddedRoles.length < cells.length) {
        paddedRoles.push("items");
      }
      const mapped = mapCellsToRow(cells, paddedRoles);
      if (mapped) {
        out.push(mapped);
        continue;
      }
    }

    // Fallback token scan for freeform whiteboard lines (e.g. "N8712L C14 2310 SMITH MEL 21-31")
    const tokens = cells.join(" ").split(/\s+/).filter(Boolean);
    const acIdx = tokens.findIndex((t) => looksLikeAircraftIdentifier(t));
    if (acIdx === -1) continue;
    const acRaw = tokens[acIdx]!.toUpperCase();
    const after = tokens.slice(acIdx + 1);
    let gate = "";
    let eta = "";
    const rest: string[] = [];

    for (const tok of after) {
      const u = tok.toUpperCase();
      if (!gate && /^(?:[A-G]\d{1,2}[A-Z]?|GATE\d+|BAY\d+|HGR\d*)$/.test(u)) {
        gate = u.replace(/^GATE/, "");
      } else if (!eta && /^\d{1,2}:?\d{2}$/.test(u)) {
        eta = u;
      } else {
        rest.push(u);
      }
    }

    out.push({
      acRaw,
      check: "",
      gate,
      ron: "",
      eta,
      mechanics: rest.slice(0, 2).join(" "),
      items: rest.length > 2 ? [rest.slice(2).join(" ")] : []
    });
  }

  return out;
}

export function parseOcrHomeBoard(
  input: {
    readonly lines: readonly OcrLineLike[];
    readonly rawText: string;
  },
  options: {
    readonly formatId?: string;
    readonly savedFormats: readonly HomeBoardFormatProfile[];
  }
): {
  readonly rows: readonly HomeParsedBoardRow[];
  readonly matchedFormatId: string;
  readonly matchedFormatName: string;
} {
  const fmtId = options.formatId || "auto";

  if (fmtId !== "auto" && fmtId !== "generic") {
    const explicit = options.savedFormats.find((f) => f.id === fmtId);
    if (explicit) {
      return {
        rows: parseLinesWithSpecificHomeFormat(input.lines, explicit),
        matchedFormatId: explicit.id,
        matchedFormatName: explicit.name
      };
    }
  }

  if (fmtId === "auto" && options.savedFormats.length > 0) {
    const upperFull = input.rawText.toUpperCase();
    let bestFmt: HomeBoardFormatProfile | null = null;
    let bestRows: HomeParsedBoardRow[] = [];
    let bestScore = -1;

    for (const fmt of options.savedFormats) {
      const rows = parseLinesWithSpecificHomeFormat(input.lines, fmt);
      if (rows.length === 0) continue;
      const kwHits = fmt.headerKeywords.filter((kw) => upperFull.includes(kw)).length;
      const score = rows.length * 10 + kwHits * 4;
      if (score > bestScore) {
        bestScore = score;
        bestFmt = fmt;
        bestRows = rows;
      }
    }

    if (bestFmt && bestRows.length > 0) {
      return {
        rows: bestRows,
        matchedFormatId: bestFmt.id,
        matchedFormatName: bestFmt.name
      };
    }
  }

  return {
    rows: parseGenericOcrHomeBoard(input.lines, input.rawText),
    matchedFormatId: "generic",
    matchedFormatName: "GENERIC BOARD"
  };
}
