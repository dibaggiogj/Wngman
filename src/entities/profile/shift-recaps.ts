import { IDB_STORES, LIMITS } from "@shared/config/constants";
import { onAppEvent } from "@shared/lib/events";
import { broadcastTabStoreMutation } from "@shared/lib/tab-sync";
import { idbDelete, idbGet, idbPut } from "@shared/storage/idb";

export const WORK_HISTORY_RECAPS_IDB_KEY = "work_history_recaps_v1" as const;

export interface ShiftRecapChecklistLine {
  readonly text: string;
  readonly done: boolean;
}

/**
 * Strictly text-only device-local shift closeout recap.
 * Explicitly omits photos, flight/gate/RON/ETA fields, LOTO items, and cowl/door lists,
 * and is never synced to the cloud or included in `.json` / `.zip` backups.
 */
export interface WorkHistoryShiftRecap {
  readonly historyId: string;
  readonly tail: string;
  readonly fleet: string;
  readonly area: "LINE" | "HGR";
  readonly openedAt: number;
  readonly closedAt: number;
  readonly checklist: readonly ShiftRecapChecklistLine[];
}

interface StoredWorkHistoryRecapsRecord {
  readonly key: typeof WORK_HISTORY_RECAPS_IDB_KEY;
  readonly byHistoryId: Readonly<Record<string, WorkHistoryShiftRecap>>;
  readonly updatedAt: number;
}

export interface ShiftRecapAircraftSource {
  readonly tail: string;
  readonly fleet?: string;
  readonly area?: string;
  readonly createdAt?: number;
  readonly notes?: readonly {
    readonly text?: string;
    readonly done?: boolean;
  }[];
}

let recapsMap = new Map<string, WorkHistoryShiftRecap>();

onAppEvent("storage_reset_pre_teardown", () => {
  recapsMap = new Map();
});

function sanitizeRecapEntry(
  raw: unknown,
  fallbackId = ""
): WorkHistoryShiftRecap | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const historyId = String(obj.historyId ?? fallbackId).trim().slice(0, 80);
  const tail = String(obj.tail ?? "").trim().toUpperCase().slice(0, 16);
  if (!historyId || !tail) return null;

  const closedNum = Number(obj.closedAt);
  if (!Number.isFinite(closedNum) || closedNum <= 0) return null;
  const closedAt = Math.floor(closedNum);

  const openedNum = Number(obj.openedAt);
  const openedAt =
    Number.isFinite(openedNum) && openedNum > 0
      ? Math.min(closedAt, Math.floor(openedNum))
      : closedAt;

  const fleet =
    String(obj.fleet ?? "").trim().toUpperCase().slice(0, 32) || "UNSPECIFIED";
  const area: "LINE" | "HGR" = obj.area === "HGR" ? "HGR" : "LINE";

  const checklist: ShiftRecapChecklistLine[] = [];
  if (Array.isArray(obj.checklist)) {
    for (const item of obj.checklist) {
      if (checklist.length >= 120) break;
      if (!item || typeof item !== "object") continue;
      const lineObj = item as { readonly text?: unknown; readonly done?: unknown };
      const text = String(lineObj.text ?? "").trim().toUpperCase().slice(0, 400);
      if (!text) continue;
      checklist.push({ text, done: Boolean(lineObj.done) });
    }
  }

  return {
    historyId,
    tail,
    fleet,
    area,
    openedAt,
    closedAt,
    checklist
  };
}

export function buildShiftRecapFromAircraft(
  historyId: string,
  source: ShiftRecapAircraftSource,
  closedAtMs = Date.now()
): WorkHistoryShiftRecap {
  const closedAt =
    Number.isFinite(closedAtMs) && closedAtMs > 0
      ? Math.floor(closedAtMs)
      : Date.now();
  const openedRaw = Number(source.createdAt);
  const openedAt =
    Number.isFinite(openedRaw) && openedRaw > 0
      ? Math.min(closedAt, Math.floor(openedRaw))
      : closedAt;

  const checklist: ShiftRecapChecklistLine[] = [];
  for (const n of source.notes ?? []) {
    if (checklist.length >= 120) break;
    const text = String(n?.text ?? "").trim().toUpperCase().slice(0, 400);
    if (!text) continue;
    checklist.push({ text, done: Boolean(n?.done) });
  }

  return {
    historyId: historyId.trim(),
    tail: source.tail.trim().toUpperCase().slice(0, 16),
    fleet: (source.fleet ?? "").trim().toUpperCase().slice(0, 32) || "UNSPECIFIED",
    area: source.area === "HGR" ? "HGR" : "LINE",
    openedAt,
    closedAt,
    checklist
  };
}

async function persistRecapsMap(): Promise<void> {
  if (recapsMap.size === 0) {
    await idbDelete(IDB_STORES.PROFILE_PREFS, WORK_HISTORY_RECAPS_IDB_KEY);
    return;
  }
  const byHistoryId: Record<string, WorkHistoryShiftRecap> = {};
  for (const [k, v] of recapsMap.entries()) {
    byHistoryId[k] = v;
  }
  const record: StoredWorkHistoryRecapsRecord = {
    key: WORK_HISTORY_RECAPS_IDB_KEY,
    byHistoryId,
    updatedAt: Date.now()
  };
  await idbPut(IDB_STORES.PROFILE_PREFS, record);
}

export async function pruneShiftRecaps30Days(
  nowMs = Date.now(),
  validHistoryIds?: ReadonlySet<string>
): Promise<void> {
  const cutoff = nowMs - LIMITS.WORK_HISTORY_RETENTION_MS;
  let mutated = false;
  for (const [id, rec] of Array.from(recapsMap.entries())) {
    if (
      rec.closedAt < cutoff ||
      (validHistoryIds !== undefined && !validHistoryIds.has(id))
    ) {
      recapsMap.delete(id);
      mutated = true;
    }
  }
  if (mutated) {
    await persistRecapsMap();
  }
}

export async function initShiftRecapsStore(nowMs = Date.now()): Promise<void> {
  const stored = await idbGet<Partial<StoredWorkHistoryRecapsRecord>>(
    IDB_STORES.PROFILE_PREFS,
    WORK_HISTORY_RECAPS_IDB_KEY
  );
  const next = new Map<string, WorkHistoryShiftRecap>();
  if (stored?.byHistoryId && typeof stored.byHistoryId === "object") {
    for (const [id, raw] of Object.entries(stored.byHistoryId)) {
      const clean = sanitizeRecapEntry(raw, id);
      if (clean) next.set(clean.historyId, clean);
    }
  }
  recapsMap = next;
  await pruneShiftRecaps30Days(nowMs);
}

export async function recordAircraftShiftRecap(
  historyId: string,
  source: ShiftRecapAircraftSource,
  closedAtMs = Date.now()
): Promise<WorkHistoryShiftRecap> {
  const recap = buildShiftRecapFromAircraft(historyId, source, closedAtMs);
  recapsMap.set(recap.historyId, recap);
  const cutoff =
    Math.max(Date.now(), recap.closedAt) - LIMITS.WORK_HISTORY_RETENTION_MS;
  for (const [id, r] of Array.from(recapsMap.entries())) {
    if (r.closedAt < cutoff) recapsMap.delete(id);
  }
  await persistRecapsMap();
  broadcastTabStoreMutation("profile");
  return recap;
}

export function getShiftRecapByHistoryId(
  historyId: string
): WorkHistoryShiftRecap | undefined {
  return recapsMap.get(historyId);
}

export async function clearWorkHistoryShiftRecaps(): Promise<void> {
  recapsMap.clear();
  await idbDelete(IDB_STORES.PROFILE_PREFS, WORK_HISTORY_RECAPS_IDB_KEY);
  broadcastTabStoreMutation("profile");
}

export function formatUtcDateTimeMinute(tsMs: number): string {
  const iso = new Date(Number.isFinite(tsMs) ? tsMs : 0).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
}

export function formatUtcTimeMinute(tsMs: number): string {
  const iso = new Date(Number.isFinite(tsMs) ? tsMs : 0).toISOString();
  return `${iso.slice(11, 16)}Z`;
}

export function formatElapsedShiftDuration(
  openedAtMs: number,
  closedAtMs: number
): string {
  const totalMinutes = Math.max(
    0,
    Math.floor((closedAtMs - openedAtMs) / 60_000)
  );
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
  const mm = String(totalMinutes % 60).padStart(2, "0");
  return `${hh}H ${mm}M`;
}

export function formatShiftWindowDisplay(
  openedAtMs: number,
  closedAtMs: number,
  asciiArrow = false
): string {
  const openFull = formatUtcDateTimeMinute(openedAtMs);
  const closeFull = formatUtcDateTimeMinute(closedAtMs);
  const sameUtcDay = openFull.slice(0, 10) === closeFull.slice(0, 10);
  const closePart = sameUtcDay ? formatUtcTimeMinute(closedAtMs) : closeFull;
  const arrow = asciiArrow ? "->" : "→";
  const dur = formatElapsedShiftDuration(openedAtMs, closedAtMs);
  return `${openFull} ${arrow} ${closePart} (${dur})`;
}

export function formatShiftRecapPlainText(
  fallbackEntry: {
    readonly tail: string;
    readonly closedAt: number;
  },
  recap?: WorkHistoryShiftRecap
): string {
  if (!recap) {
    return [
      `TAIL: ${fallbackEntry.tail.trim().toUpperCase()}`,
      "FLEET: ---",
      "LINE / HGR: ---",
      `OPENED AT / CLOSED AT: --- -> ${formatUtcDateTimeMinute(fallbackEntry.closedAt)}`,
      "NOTEPAD CHECKLIST: NONE"
    ].join("\n");
  }

  const lines = [
    `TAIL: ${recap.tail}`,
    `FLEET: ${recap.fleet}`,
    `LINE / HGR: ${recap.area}`,
    `OPENED AT / CLOSED AT: ${formatShiftWindowDisplay(recap.openedAt, recap.closedAt, true)}`
  ];

  if (recap.checklist.length === 0) {
    lines.push("NOTEPAD CHECKLIST: NONE");
  } else {
    lines.push("NOTEPAD CHECKLIST:");
    for (const item of recap.checklist) {
      lines.push(`${item.done ? "[x]" : "[ ]"} ${item.text}`);
    }
  }
  return lines.join("\n");
}
