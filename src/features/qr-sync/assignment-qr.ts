import { deflateSync, inflateSync } from "fflate";
import {
  decodeBase45,
  encodeBase45,
  isQrAlphanumeric
} from "@features/qr-sync/base45";
import { getQrAlphanumericMaxChars } from "@features/qr-sync/qr-encoder";

export type BoardColumnRole =
  | "ac"
  | "check"
  | "gate"
  | "ron"
  | "eta"
  | "mechanics"
  | "items"
  | "req"
  | "ignore";

export interface AssignmentRow {
  readonly acRaw: string;
  readonly check: string;
  readonly gate: string;
  readonly ron: string;
  readonly eta: string;
  readonly mechanics: string;
  readonly items: readonly string[];
}

export interface ParsedSpreadsheetBoard {
  readonly headers: readonly string[];
  readonly detectedRoles: readonly BoardColumnRole[];
  readonly effectiveRoles: readonly BoardColumnRole[];
  readonly rows: readonly AssignmentRow[];
}

export type DecodedAssignmentQr =
  | {
      readonly ok: true;
      readonly kind: "board_part";
      readonly partIndex: number;
      readonly totalParts: number;
      readonly batchId: string;
      readonly rows: readonly AssignmentRow[];
    }
  | {
      readonly ok: true;
      readonly kind: "tail_card";
      readonly row: AssignmentRow;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly redirectToast?: string;
    };

type WireTuple = readonly [
  string,
  string?,
  string?,
  string?,
  string?,
  string?,
  (readonly string[])?
];

const MAX_INFLATED_ASSIGNMENT_BYTES = 64 * 1024;
const MAX_BOARD_QR_VERSION = 25;
const ROLE_SUFFIX_TAGS = new Set([
  "PUPS",
  "LEAD",
  "LD",
  "TAXI",
  "RUN",
  "RII",
  "OJT",
  "TRN",
  "RELIEF",
  "BORO",
  "AV",
  "AVI",
  "SHEET",
  "STRUCT"
]);

function makeAlphaBatchId(): string {
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)]!;
  }
  return out;
}

function sanitizeAlphaBatchId(raw?: string): string {
  const clean = (raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .slice(0, 8);
  return clean.length >= 4 ? clean : makeAlphaBatchId();
}

function rowToWireTuple(row: AssignmentRow): WireTuple {
  const tuple: unknown[] = [
    row.acRaw.trim().toUpperCase(),
    row.check.trim().toUpperCase(),
    row.gate.trim().toUpperCase(),
    row.ron.trim().toUpperCase(),
    row.eta.trim().toUpperCase(),
    row.mechanics.trim().toUpperCase(),
    row.items.map((x) => x.trim().toUpperCase()).filter(Boolean)
  ];
  while (tuple.length > 1) {
    const tail = tuple[tuple.length - 1];
    if (tail === "" || (Array.isArray(tail) && tail.length === 0)) {
      tuple.pop();
    } else {
      break;
    }
  }
  return tuple as unknown as WireTuple;
}

function wireTupleToRow(raw: unknown): AssignmentRow | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const acRaw = String(raw[0] ?? "").trim().toUpperCase();
  if (!acRaw) return null;
  const itemsRaw = Array.isArray(raw[6]) ? raw[6] : [];
  return {
    acRaw,
    check: String(raw[1] ?? "").trim().toUpperCase(),
    gate: String(raw[2] ?? "").trim().toUpperCase(),
    ron: String(raw[3] ?? "").trim().toUpperCase(),
    eta: String(raw[4] ?? "").trim().toUpperCase(),
    mechanics: String(raw[5] ?? "").trim().toUpperCase(),
    items: itemsRaw
      .map((x) => String(x ?? "").trim().toUpperCase())
      .filter(Boolean)
  };
}

function deflateJsonToBase45(payload: unknown): string {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const compressed = deflateSync(jsonBytes, { level: 9 });
  return encodeBase45(compressed);
}

function inflateBase45ToJson(b45: string): unknown {
  const compressed = decodeBase45(b45);
  const inflated = inflateSync(compressed, {
    out: new Uint8Array(MAX_INFLATED_ASSIGNMENT_BYTES)
  });
  let end = inflated.length;
  while (end > 0 && inflated[end - 1] === 0) {
    end -= 1;
  }
  return JSON.parse(new TextDecoder().decode(inflated.subarray(0, end)));
}

export function encodeAssignmentBoardQrs(
  rows: readonly AssignmentRow[],
  batchIdRaw?: string
): readonly string[] {
  if (rows.length === 0) return [];
  const batchId = sanitizeAlphaBatchId(batchIdRaw);
  const v25MaxChars = getQrAlphanumericMaxChars(MAX_BOARD_QR_VERSION);
  const tuples = rows.map(rowToWireTuple);

  for (let totalParts = 1; totalParts <= Math.max(1, tuples.length); totalParts++) {
    const qrs: string[] = [];
    let fitsAll = true;

    for (let p = 0; p < totalParts; p++) {
      const start = Math.floor((p * tuples.length) / totalParts);
      const end = Math.floor(((p + 1) * tuples.length) / totalParts);
      const slice = tuples.slice(start, end);
      const body = deflateJsonToBase45({ v: 1, r: slice });
      const qr = `WNGASSN1:${p + 1}/${totalParts}:${batchId}:${body}`;
      if (!isQrAlphanumeric(qr) || qr.length > v25MaxChars) {
        fitsAll = false;
        break;
      }
      qrs.push(qr);
    }

    if (fitsAll) {
      return qrs;
    }
  }

  throw new Error("BOARD EXCEEDS QR CAPACITY — REDUCE PASTED ROWS");
}

export function encodeTailCardQr(row: AssignmentRow): string {
  const body = deflateJsonToBase45({ v: 1, a: rowToWireTuple(row) });
  const qr = `WNGTAIL1:${body}`;
  if (!isQrAlphanumeric(qr)) {
    throw new Error("NON_ALPHANUMERIC_TAIL_QR");
  }
  return qr;
}

export function decodeAssignmentQrText(rawScanned: string): DecodedAssignmentQr {
  const trimmed = rawScanned.trim();
  if (!trimmed) {
    return { ok: false, error: "EMPTY QR CODE" };
  }

  if (trimmed.startsWith("WNGTASK2:") || trimmed.startsWith("WNGMAN1:")) {
    return {
      ok: false,
      error: "TASK QR DETECTED — SCAN IN LIBRARY",
      redirectToast: "TASK QR DETECTED — SCAN IN LIBRARY"
    };
  }
  if (trimmed.startsWith("WNGDOC2:") || trimmed.startsWith("WNGDOC1:")) {
    return {
      ok: false,
      error: "DOCUMENT QR DETECTED — SCAN IN LIBRARY",
      redirectToast: "DOCUMENT QR DETECTED — SCAN IN LIBRARY"
    };
  }
  if (trimmed.startsWith("WNGLOTO2:")) {
    return {
      ok: false,
      error: "LOTO CONFIG QR DETECTED — SCAN IN LIBRARY",
      redirectToast: "LOTO CONFIG QR DETECTED — SCAN IN LIBRARY"
    };
  }
  if (trimmed.startsWith("WNGFMT1:")) {
    return {
      ok: false,
      error: "LOTO FORMAT QR DETECTED — SCAN IN LIBRARY OR LOTO CONFIG",
      redirectToast: "LOTO FORMAT QR DETECTED — SCAN IN LIBRARY OR LOTO CONFIG"
    };
  }
  if (trimmed.startsWith("WNGCREW2:")) {
    return {
      ok: false,
      error: "CREW ACCESS QR DETECTED — SCAN IN LOBBIES",
      redirectToast: "CREW ACCESS QR DETECTED — SCAN IN LOBBIES"
    };
  }

  try {
    if (trimmed.startsWith("WNGASSN1:")) {
      const rest = trimmed.slice("WNGASSN1:".length);
      const headerMatch = /^(\d{1,2})\/(\d{1,2}):([0-9A-Z]{4,10}):([\s\S]+)$/.exec(rest);
      if (!headerMatch) {
        return { ok: false, error: "INVALID ASSIGNMENT BOARD QR HEADER" };
      }
      const partIndex = Number.parseInt(headerMatch[1]!, 10);
      const totalParts = Number.parseInt(headerMatch[2]!, 10);
      const batchId = headerMatch[3]!;
      const b45 = headerMatch[4]!;
      if (partIndex < 1 || totalParts < 1 || partIndex > totalParts) {
        return { ok: false, error: "INVALID BOARD PART NUMBER" };
      }

      const parsed = inflateBase45ToJson(b45) as { r?: unknown };
      const rawRows = Array.isArray(parsed?.r) ? parsed.r : [];
      const rows = rawRows
        .map(wireTupleToRow)
        .filter((r): r is AssignmentRow => r !== null);
      if (rows.length === 0) {
        return { ok: false, error: "EMPTY ASSIGNMENT BOARD QR" };
      }
      return {
        ok: true,
        kind: "board_part",
        partIndex,
        totalParts,
        batchId,
        rows
      };
    }

    if (trimmed.startsWith("WNGTAIL1:")) {
      const b45 = trimmed.slice("WNGTAIL1:".length);
      const parsed = inflateBase45ToJson(b45) as { a?: unknown };
      const row = wireTupleToRow(parsed?.a);
      if (!row) {
        return { ok: false, error: "INVALID AIRCRAFT CARD QR" };
      }
      return { ok: true, kind: "tail_card", row };
    }

    return { ok: false, error: "SCAN AN MX WNGMAN ASSIGNMENT QR CODE" };
  } catch {
    return { ok: false, error: "CORRUPTED OR UNREADABLE ASSIGNMENT QR" };
  }
}

export function splitTaskLines(rawText: string): string[] {
  return rawText
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((line) =>
      line
        .replace(/^\s*(?:[-•*▪▸]+|\d+[.)])\s*/, "")
        .trim()
        .toUpperCase()
    )
    .filter(Boolean);
}

export function buildAssignmentNoteLines(row: AssignmentRow): string[] {
  const out: string[] = [];
  if (row.check) {
    const chk = row.check.trim().toUpperCase();
    out.push(chk.startsWith("CHECK") ? chk : `CHECK: ${chk}`);
  }
  for (const item of row.items) {
    const clean = item.trim().toUpperCase();
    if (clean) out.push(clean);
  }
  return out;
}

export function normalizeChecklistNoteKey(text: string): string {
  return text.trim().toUpperCase().replace(/\s+/g, " ");
}

function parseDelimitedGrid(rawText: string): string[][] {
  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.trim()) return [];

  const tabCount = (normalized.match(/\t/g) ?? []).length;
  const commaCount = (normalized.match(/,/g) ?? []).length;
  const delimiter = tabCount >= 1 || commaCount === 0 ? "\t" : ",";

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    if (ch === '"') {
      if (inQuotes && normalized[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      currentRow.push(cell.trim());
      cell = "";
    } else if (ch === "\n" && !inQuotes) {
      currentRow.push(cell.trim());
      if (currentRow.some((c) => c.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  currentRow.push(cell.trim());
  if (currentRow.some((c) => c.length > 0)) {
    rows.push(currentRow);
  }
  return rows;
}

function detectHeaderRole(headerRaw: string): BoardColumnRole | null {
  const h = headerRaw.trim().toUpperCase().replace(/\s+/g, " ");
  if (!h) return null;
  if (/^(?:A\/C|ACFT|AIRCRAFT|TAIL|TAIL\s*#|NOSE|NOSE\s*#|SHIP|FIN|REG)$/.test(h)) {
    return "ac";
  }
  if (/\b(?:A\/C|TAIL|NOSE|ACFT)\b/.test(h)) return "ac";
  if (/\b(?:CHECK|CHK|PKG|PACKAGE|SVC)\b/.test(h)) return "check";
  if (/\b(?:BAY|HANGAR|HGR|RON|SPOT|TRACK|DOCK)\b/.test(h)) return "ron";
  if (/\b(?:GATE|GT|STAND)\b/.test(h)) return "gate";
  if (/\b(?:TIME\s*IN|ETA|STA|ARR|IN\s*TIME|ON\s*GATE|SKED)\b|^IN$/.test(h)) {
    return "eta";
  }
  if (/\b(?:MECH|MECHANIC|MECHANICS|TECH|TECHS|CREW|ASSIGNED|AMT|NAME)\b/.test(h)) {
    return "mechanics";
  }
  if (/\b(?:REQ|REQD|PARTS|TOOL|SPECIAL\s*REQ)\b/.test(h)) return "req";
  if (/\b(?:LOG|MEL|CDL|SPECIAL|ITEM|ITEMS|TASK|TASKS|WORK|REMARK|NOTE|DISCREP)\b/.test(h)) {
    return "items";
  }
  return null;
}

function looksLikeTailOrNoseCell(val: string): boolean {
  const clean = val.trim().toUpperCase().replace(/[\s-]+/g, "");
  return /^\d{3,4}$/.test(clean) || /^N?[1-9]\d{0,3}[A-Z]{0,2}$/.test(clean);
}

export function parseBoardSpreadsheet(
  rawText: string,
  overrides: Readonly<Record<number, BoardColumnRole>> = {},
  defaultLocationField: "gate" | "ron" = "gate"
): ParsedSpreadsheetBoard {
  const grid = parseDelimitedGrid(rawText);
  if (grid.length === 0) {
    return { headers: [], detectedRoles: [], effectiveRoles: [], rows: [] };
  }

  const maxCols = grid.reduce((m, r) => Math.max(m, r.length), 0);
  const firstRow = grid[0]!;
  const headerMatches = firstRow.map((c) => detectHeaderRole(c));
  const hasHeaderRow = headerMatches.filter((r) => r !== null).length >= 2 ||
    (headerMatches[0] === "ac" && grid.length > 1);

  const headers: string[] = [];
  const detectedRoles: BoardColumnRole[] = [];

  for (let col = 0; col < maxCols; col++) {
    const lbl = hasHeaderRow
      ? (firstRow[col]?.trim().toUpperCase() || `COL ${col + 1}`)
      : `COL ${col + 1}`;
    headers.push(lbl);

    const fromHeader = hasHeaderRow ? headerMatches[col] : null;
    if (fromHeader) {
      detectedRoles.push(
        fromHeader === "gate" && defaultLocationField === "ron" ? "ron" : fromHeader
      );
    } else if (!hasHeaderRow && col === 0) {
      detectedRoles.push("ac");
    } else if (!hasHeaderRow && col === 1) {
      detectedRoles.push(defaultLocationField);
    } else if (!hasHeaderRow && col === 2) {
      detectedRoles.push("mechanics");
    } else if (!hasHeaderRow && col >= 3) {
      detectedRoles.push("items");
    } else {
      detectedRoles.push("ignore");
    }
  }

  if (!detectedRoles.includes("ac")) {
    const sampleRows = grid.slice(hasHeaderRow ? 1 : 0, 6);
    for (let col = 0; col < maxCols; col++) {
      if (sampleRows.some((r) => looksLikeTailOrNoseCell(r[col] ?? ""))) {
        detectedRoles[col] = "ac";
        break;
      }
    }
  }

  const effectiveRoles = detectedRoles.map((role, idx) => overrides[idx] ?? role);
  const dataRows = hasHeaderRow ? grid.slice(1) : grid;
  const outRows: AssignmentRow[] = [];

  for (const cells of dataRows) {
    let acRaw = "";
    let check = "";
    let gate = "";
    let ron = "";
    let eta = "";
    const mechParts: string[] = [];
    const itemLines: string[] = [];
    const reqParts: string[] = [];

    for (let c = 0; c < effectiveRoles.length; c++) {
      const val = (cells[c] ?? "").trim();
      if (!val) continue;
      const role = effectiveRoles[c]!;
      if (role === "ac" && !acRaw) {
        acRaw = val.toUpperCase().replace(/^SHIP\s+/i, "").trim();
      } else if (role === "check") {
        check = check ? `${check} / ${val.toUpperCase()}` : val.toUpperCase();
      } else if (role === "gate") {
        gate = gate ? `${gate}/${val.toUpperCase()}` : val.toUpperCase();
      } else if (role === "ron") {
        ron = ron ? `${ron}/${val.toUpperCase()}` : val.toUpperCase();
      } else if (role === "eta" && !eta) {
        eta = val.toUpperCase();
      } else if (role === "mechanics") {
        mechParts.push(val.toUpperCase());
      } else if (role === "items") {
        itemLines.push(...splitTaskLines(val));
      } else if (role === "req") {
        reqParts.push(...splitTaskLines(val));
      }
    }

    for (const rq of reqParts) {
      itemLines.push(rq.startsWith("REQ:") ? rq : `REQ: ${rq}`);
    }

    if (!acRaw || acRaw === "A/C" || acRaw === "TAIL" || acRaw === "TOTAL") {
      continue;
    }

    outRows.push({
      acRaw,
      check,
      gate,
      ron,
      eta,
      mechanics: mechParts.join(" ").replace(/\s+/g, " ").trim(),
      items: itemLines
    });
  }

  return { headers, detectedRoles, effectiveRoles, rows: outRows };
}

export function parseHangarCardsInput(rawText: string): AssignmentRow[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  if (trimmed.includes("\t")) {
    return [...parseBoardSpreadsheet(trimmed, {}, "ron").rows];
  }

  const blocks = trimmed
    .replace(/\r\n/g, "\n")
    .split(/\n\s*(?:---+|\n)\s*\n*/)
    .map((b) => b.trim())
    .filter(Boolean);

  const cards: AssignmentRow[] = [];
  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    let acRaw = "";
    let gate = "";
    let ron = "";
    let eta = "";
    let mechanics = "";
    const items: string[] = [];

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx]!;
      const upper = line.toUpperCase();

      if (idx === 0 && upper.includes("|")) {
        const parts = upper.split("|").map((p) => p.trim()).filter(Boolean);
        if (parts[0]) acRaw = parts[0].replace(/^(?:TAIL|A\/C|NOSE)\s*:\s*/, "");
        if (parts[1]) ron = parts[1].replace(/^(?:BAY|RON|GATE)\s*:\s*/, "");
        if (parts[2]) mechanics = parts[2].replace(/^(?:MECH|MECHANICS|CREW)\s*:\s*/, "");
        continue;
      }

      const kvMatch = /^(TAIL|A\/C|NOSE|BAY|HANGAR|RON|GATE|ETA|TIME\s*IN|MECH|MECHANICS|CREW)\s*:\s*(.+)$/i.exec(line);
      if (kvMatch) {
        const key = kvMatch[1]!.toUpperCase();
        const val = kvMatch[2]!.trim().toUpperCase();
        if (key === "TAIL" || key === "A/C" || key === "NOSE") acRaw = val;
        else if (key === "GATE") gate = val;
        else if (key === "BAY" || key === "HANGAR" || key === "RON") ron = val;
        else if (key === "ETA" || key.startsWith("TIME")) eta = val;
        else mechanics = val;
        continue;
      }

      if (idx === 0 && !acRaw && looksLikeTailOrNoseCell(upper.split(/\s+/)[0] ?? "")) {
        const headTokens = upper.split(/\s+/);
        acRaw = headTokens[0]!;
        if (headTokens.length > 1) {
          ron = headTokens.slice(1).join(" ");
        }
        continue;
      }

      items.push(...splitTaskLines(line));
    }

    if (acRaw) {
      cards.push({ acRaw, check: "", gate, ron, eta, mechanics, items });
    }
  }

  return cards;
}

function cleanNameAlpha(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z]/g, "");
}

export function doesMechanicCellMatchProfile(
  mechanicsCellRaw: string,
  profileLastNameRaw: string,
  profileFirstInitialRaw: string
): boolean {
  const targetLastFull = cleanNameAlpha(profileLastNameRaw);
  const targetLastHyphen = profileLastNameRaw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z-]/g, "");
  const targetInit = cleanNameAlpha(profileFirstInitialRaw).slice(0, 1);

  if (!targetLastFull) return false;

  // Normalize "K. BROWN" -> "K.BROWN" and "BROWN, K" -> "K.BROWN" prior to whitespace tokenization
  const preJoined = mechanicsCellRaw
    .toUpperCase()
    .replace(/\b([A-Z])\.\s+([A-Z]{2,})/g, "$1.$2")
    .replace(/\b([A-Z]{2,}),\s*([A-Z])\b/g, "$2.$1");

  const tokens = preJoined
    .split(/[,;/&\n|+]+|\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  for (const rawTok of tokens) {
    // Strip trailing shift/crew numbers like FULLER1, MORENO2
    const withoutShiftDigits = rawTok.replace(/\d+$/g, "");
    if (!withoutShiftDigits) continue;

    let explicitInit = "";
    let surnamePart = withoutShiftDigits;

    const initPrefixMatch = /^([A-Z])\.([A-Z][A-Z'-]*)$/.exec(withoutShiftDigits);
    if (initPrefixMatch) {
      explicitInit = initPrefixMatch[1]!;
      surnamePart = initPrefixMatch[2]!;
    }

    if (explicitInit && targetInit && explicitInit !== targetInit) {
      continue;
    }

    const cleanFullCandidate = cleanNameAlpha(surnamePart);
    const cleanHyphenCandidate = surnamePart.replace(/[^A-Z-]/g, "");
    if (
      cleanFullCandidate === targetLastFull ||
      (targetLastHyphen && cleanHyphenCandidate === targetLastHyphen)
    ) {
      return true;
    }

    if (cleanHyphenCandidate.includes("-")) {
      const segments = cleanHyphenCandidate.split("-").filter(Boolean);
      const primary = segments[0] ?? "";
      if (primary && cleanNameAlpha(primary) === targetLastFull) {
        return true;
      }
      for (let i = 1; i < segments.length; i++) {
        const seg = segments[i]!;
        if (!ROLE_SUFFIX_TAGS.has(seg) && cleanNameAlpha(seg) === targetLastFull) {
          return true;
        }
      }
    }
  }

  return false;
}
