import {
  cleanMechanicCallsign,
  mergeRemoteAircraftSnapshot,
  normalizeAircraftArea,
  normalizeAircraftBoardStatus,
  sanitizeAircraftStatusReason,
  sanitizeAircraftTimers,
  sanitizeCowlDoorMetaMap,
  type AircraftLotoItem,
  type AircraftSyncedSnapshot,
  type AircraftTabRecord,
  type CowlDoorState
} from "@entities/aircraft/model";
import { normalizeAircraftLaunchTail } from "@entities/aircraft/store-helpers";
import type { ChecklistNoteItem } from "@entities/home-workspace/store";
import { LIMITS } from "@shared/config/constants";
import { normalizeFleetCode, sortFleetCodes, type DoorCardDefinition } from "@shared/config/fleets";
import { makeId, normalizeStation3, toIcaoStation } from "@shared/lib/format";

export type AircraftConflictResolution = "keep_both" | "replace_tabs";

export interface PlannedAircraftRestore {
  readonly nextTabs: readonly AircraftTabRecord[];
  readonly requiresConfirm: boolean;
  readonly conflictReasons: readonly string[];
  readonly autoMergedTails: readonly string[];
  readonly shouldPurgeAcPhotos: boolean;
}

const MAX_CLOCK_SKEW_MS = 60_000;

function sanitizeAttribution(
  obj: Record<string, unknown>,
  nowMs: number
): {
  readonly updatedBy?: string;
  readonly updatedAt?: number;
  readonly openedBy?: string;
} {
  const updatedBy = cleanMechanicCallsign(String(obj.updatedBy ?? ""));
  const openedBy = cleanMechanicCallsign(String(obj.openedBy ?? ""));
  const rawTs = Number(obj.updatedAt);
  const updatedAt =
    Number.isFinite(rawTs) && rawTs > 0
      ? Math.min(nowMs + MAX_CLOCK_SKEW_MS, Math.floor(rawTs))
      : undefined;
  return {
    ...(updatedBy ? { updatedBy } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(openedBy ? { openedBy } : {})
  };
}

function sanitizeLotoItems(raw: unknown, nowMs: number): AircraftLotoItem[] {
  if (!Array.isArray(raw)) return [];
  const out: AircraftLotoItem[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (out.length >= 120) break;
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = String(obj.id ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 64);
    if (!id || seen.has(id)) continue;

    const location = String(obj.location ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 32);
    const description = String(obj.description ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 80);
    const panel = String(obj.panel ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 24);
    const gridRow = String(obj.gridRow ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 12);
    const gridCol = String(obj.gridCol ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 12);
    const gridLoc = String(obj.gridLoc ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 16);
    if (!location && !description && !panel && !gridLoc) continue;

    const customOut: Record<string, string> = {};
    if (obj.custom && typeof obj.custom === "object" && !Array.isArray(obj.custom)) {
      let cCount = 0;
      for (const [ck, cv] of Object.entries(obj.custom as Record<string, unknown>)) {
        if (cCount >= 16) break;
        const cleanK = ck.trim().toUpperCase().slice(0, 32);
        const cleanV = String(cv ?? "")
          .trim()
          .toUpperCase()
          .slice(0, 48);
        if (cleanK && cleanV) {
          customOut[cleanK] = cleanV;
          cCount += 1;
        }
      }
    }

    const createdNum = Number(obj.createdAt);
    const attr = sanitizeAttribution(obj, nowMs);
    const isEtopsSig = obj.etopsSignificant === true || customOut._ETOPS_SIG === "1";
    seen.add(id);
    out.push({
      id,
      type:
        String(obj.type ?? "cb")
          .trim()
          .replace(/[^A-Za-z0-9_-]/g, "")
          .slice(0, 32) || "cb",
      location,
      description: description || location,
      ...(panel ? { panel } : {}),
      ...(gridRow ? { gridRow } : {}),
      ...(gridCol ? { gridCol } : {}),
      ...(gridLoc ? { gridLoc } : {}),
      custom: customOut,
      ...(isEtopsSig ? { etopsSignificant: true } : {}),
      done: Boolean(obj.done),
      pulledBy: cleanMechanicCallsign(String(obj.pulledBy ?? "")),
      verifiedBy: cleanMechanicCallsign(String(obj.verifiedBy ?? "")),
      createdAt: Number.isFinite(createdNum) && createdNum > 0 ? Math.floor(createdNum) : nowMs,
      ...attr
    });
  }
  return out;
}

function sanitizeNoteItems(raw: unknown, nowMs: number): ChecklistNoteItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ChecklistNoteItem[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (out.length >= 120) break;
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = String(obj.id ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 64);
    const text = String(obj.text ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 400);
    if (!id || !text || seen.has(id)) continue;

    const createdNum = Number(obj.createdAt);
    const doneAtNum = Number(obj.doneAt);
    const attr = sanitizeAttribution(obj, nowMs);
    seen.add(id);
    out.push({
      id,
      text,
      done: Boolean(obj.done),
      by: cleanMechanicCallsign(String(obj.by ?? "")) || "MECH",
      doneBy: cleanMechanicCallsign(String(obj.doneBy ?? "")),
      createdAt: Number.isFinite(createdNum) && createdNum > 0 ? Math.floor(createdNum) : nowMs,
      doneAt: Number.isFinite(doneAtNum) && doneAtNum > 0 ? Math.floor(doneAtNum) : 0,
      ...attr
    });
  }
  return out;
}

function sanitizeCowlStates(raw: unknown): Readonly<Record<string, CowlDoorState>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, CowlDoorState> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 64) break;
    const cleanKey = k
      .trim()
      .replace(/[^A-Za-z0-9_:-]/g, "")
      .slice(0, 48);
    if (!cleanKey) continue;
    if (v === "open" || v === "latched" || v === "untouched") {
      out[cleanKey] = v;
      count += 1;
    }
  }
  return out;
}

function sanitizeSyncedDoors(raw: unknown): DoorCardDefinition[] {
  if (!Array.isArray(raw)) return [];
  const out: DoorCardDefinition[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= 32) break;
    if (!item || typeof item !== "object") continue;
    const d = item as Record<string, unknown>;
    const id = String(d.id ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 48);
    const label = String(d.label ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 36);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const allFleets = Boolean(d.allFleets);
    const fleets = Array.isArray(d.fleets) ? sortFleetCodes(d.fleets.map((f) => String(f))) : [];
    out.push({
      id,
      label,
      allFleets: allFleets || fleets.length === 0,
      fleets: allFleets ? [] : fleets,
      isBuiltIn: false
    });
  }
  return out;
}

export function sanitizeImportedAircraftSnapshot(
  raw: unknown,
  nowMs = Date.now()
): AircraftSyncedSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const tail = normalizeAircraftLaunchTail(String(obj.tail ?? ""));
  if (!tail || tail.length > 10) return null;
  if (tail.startsWith("N") && !/^N[1-9][0-9A-Z]{1,8}$/.test(tail)) return null;

  const stationIcao = toIcaoStation(String(obj.stationIcao ?? "")) || "KDAL";
  const arrivalStation =
    normalizeStation3(String(obj.arrivalStation ?? "")) || normalizeStation3(stationIcao);
  const boardStatus = normalizeAircraftBoardStatus(obj.boardStatus as string);
  const statusReason = sanitizeAircraftStatusReason(String(obj.statusReason ?? ""), boardStatus);
  const turnId =
    typeof obj.turnId === "string"
      ? obj.turnId
          .trim()
          .replace(/[^A-Za-z0-9_:-]/g, "")
          .slice(0, 64)
      : "";
  const updatedNum = Number(obj.updatedAt);
  const updatedAt =
    Number.isFinite(updatedNum) && updatedNum > 0
      ? Math.min(nowMs + MAX_CLOCK_SKEW_MS, Math.floor(updatedNum))
      : nowMs;
  const lastActionNum = Number(obj.lastActionAt);
  const statusUpdatedNum = Number(obj.statusUpdatedAt);

  const openedHistory = Array.isArray(obj.openedHistory)
    ? Array.from(
        new Set(
          obj.openedHistory
            .map((x) =>
              String(x ?? "")
                .trim()
                .replace(/[^A-Za-z0-9_:-]/g, "")
                .slice(0, 48)
            )
            .filter(Boolean)
        )
      ).slice(0, 64)
    : [];

  return {
    ...(turnId ? { turnId } : {}),
    tail,
    stationIcao,
    fleet: normalizeFleetCode(String(obj.fleet ?? "")),
    etops: Boolean(obj.etops),
    area: normalizeAircraftArea(obj.area as string),
    boardStatus,
    statusReason,
    statusUpdatedBy: cleanMechanicCallsign(String(obj.statusUpdatedBy ?? "")),
    statusUpdatedAt:
      Number.isFinite(statusUpdatedNum) && statusUpdatedNum > 0 ? Math.floor(statusUpdatedNum) : 0,
    flight: String(obj.flight ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 16),
    arrivalStation,
    gate: String(obj.gate ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 10),
    ron: String(obj.ron ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 16),
    eta: String(obj.eta ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 12),
    status: String(obj.status ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 32),
    timers: sanitizeAircraftTimers(obj.timers as never),
    loto: sanitizeLotoItems(obj.loto, nowMs),
    cowlDoorStates: sanitizeCowlStates(obj.cowlDoorStates),
    cowlDoorMeta: sanitizeCowlDoorMetaMap(obj.cowlDoorMeta as never),
    openedHistory,
    syncedDoors: sanitizeSyncedDoors(obj.syncedDoors),
    notes: sanitizeNoteItems(obj.notes, nowMs),
    lastActionAt:
      Number.isFinite(lastActionNum) && lastActionNum > 0 ? Math.floor(lastActionNum) : updatedAt,
    updatedAt
  };
}

function toNewAircraftTabRecord(
  snap: AircraftSyncedSnapshot,
  createdAt: number
): AircraftTabRecord {
  return {
    ...snap,
    id: makeId("ac"),
    turnId: snap.turnId && snap.turnId.length > 0 ? snap.turnId : makeId("turn"),
    timers: snap.timers ?? [],
    cowlDoorMeta: snap.cowlDoorMeta ?? {},
    photos: [],
    undoStack: [],
    lookingUp: false,
    hasUnreadComms: false,
    createdAt
  };
}

export function planAircraftTabsRestore(
  rawSnapshots: readonly unknown[],
  existingTabs: readonly AircraftTabRecord[],
  resolution: AircraftConflictResolution = "keep_both",
  nowMs = Date.now()
): PlannedAircraftRestore {
  const sanitizedIncoming: AircraftSyncedSnapshot[] = [];
  const seenIncomingTails = new Set<string>();
  for (const raw of rawSnapshots) {
    const clean = sanitizeImportedAircraftSnapshot(raw, nowMs);
    if (!clean || seenIncomingTails.has(clean.tail)) continue;
    seenIncomingTails.add(clean.tail);
    sanitizedIncoming.push(clean);
  }

  if (existingTabs.length === 0) {
    return {
      nextTabs: sanitizedIncoming
        .slice(0, LIMITS.MAX_OPEN_AIRCRAFT)
        .map((s, idx) => toNewAircraftTabRecord(s, nowMs + idx)),
      requiresConfirm: false,
      conflictReasons: [],
      autoMergedTails: [],
      shouldPurgeAcPhotos: false
    };
  }

  const existingByTail = new Map<string, AircraftTabRecord>();
  for (const tab of existingTabs) existingByTail.set(tab.tail, tab);

  const conflictReasons: string[] = [];
  const autoMergedTails: string[] = [];
  let unmatchedIncomingCount = 0;

  for (const inc of sanitizedIncoming) {
    const live = existingByTail.get(inc.tail);
    if (!live) {
      unmatchedIncomingCount += 1;
      continue;
    }
    const liveTurn = (live.turnId ?? "").trim();
    const incTurn = (inc.turnId ?? "").trim();
    if (liveTurn && incTurn && liveTurn === incTurn) {
      autoMergedTails.push(inc.tail);
    } else {
      conflictReasons.push(`${inc.tail} HAS A DIFFERENT LIVE TURN OPEN`);
    }
  }

  for (const live of existingTabs) {
    if (!seenIncomingTails.has(live.tail)) {
      conflictReasons.push(`LIVE TAB ${live.tail} IS CURRENTLY OPEN ON THIS DEVICE`);
    }
  }

  if (existingTabs.length + unmatchedIncomingCount > LIMITS.MAX_OPEN_AIRCRAFT) {
    conflictReasons.push(`COMBINED TABS EXCEED ${LIMITS.MAX_OPEN_AIRCRAFT}-AIRCRAFT LIMIT`);
  }

  const requiresConfirm = conflictReasons.length > 0 && sanitizedIncoming.length > 0;

  if (resolution === "replace_tabs") {
    return {
      nextTabs: sanitizedIncoming
        .slice(0, LIMITS.MAX_OPEN_AIRCRAFT)
        .map((s, idx) => toNewAircraftTabRecord(s, nowMs + idx)),
      requiresConfirm,
      conflictReasons,
      autoMergedTails,
      shouldPurgeAcPhotos: existingTabs.length > 0
    };
  }

  // Non-destructive "keep_both": auto-merge exact tail + turnId matches, preserve live tabs,
  // and append non-colliding incoming tabs up to MAX_OPEN_AIRCRAFT (6).
  const mergedTabs: AircraftTabRecord[] = existingTabs.map((live) => {
    const inc = sanitizedIncoming.find((s) => s.tail === live.tail);
    if (!inc) return live;
    const liveTurn = (live.turnId ?? "").trim();
    const incTurn = (inc.turnId ?? "").trim();
    if (liveTurn && incTurn && liveTurn === incTurn) {
      return mergeRemoteAircraftSnapshot(live, inc);
    }
    return live;
  });

  let idxOffset = 0;
  for (const inc of sanitizedIncoming) {
    if (mergedTabs.length >= LIMITS.MAX_OPEN_AIRCRAFT) break;
    if (existingByTail.has(inc.tail)) continue;
    mergedTabs.push(toNewAircraftTabRecord(inc, nowMs + 100 + idxOffset));
    idxOffset += 1;
  }

  return {
    nextTabs: mergedTabs,
    requiresConfirm,
    conflictReasons,
    autoMergedTails,
    shouldPurgeAcPhotos: false
  };
}
