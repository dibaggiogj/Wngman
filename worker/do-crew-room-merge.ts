import { z } from "zod";
import {
  cleanWorkerCallsign,
  sanitizeWorkerAircraftTimers,
  sanitizeWorkerCowlDoorMeta,
  sanitizeWorkerLotoList,
  sanitizeWorkerNotesList,
  type StoredAircraftTimer,
  type StoredItemAttribution
} from "./do-crew-room-sanitizers";

export const MAX_STORED_AC_STATE_BYTES = 96_000;
const MAX_TOMBSTONES_PER_BUCKET = 128;
const TIMER_CLOCK_SKEW_REBASE_THRESHOLD_MS = 15_000;
const MAX_REBASE_SKEW_MS = 24 * 3_600 * 1_000;

const FORBIDDEN_PROTO_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype"
]);

export function isForbiddenProtoKey(key: string): boolean {
  return FORBIDDEN_PROTO_KEYS.has(key);
}

export function hasForbiddenPrototypeKey(raw: unknown, depth = 0): boolean {
  if (depth > 14 || !raw || typeof raw !== "object") return false;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (hasForbiddenPrototypeKey(item, depth + 1)) return true;
    }
    return false;
  }
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
    const val = (raw as Record<string, unknown>)[key];
    if (hasForbiddenPrototypeKey(val, depth + 1)) return true;
  }
  return false;
}

export interface StoredDeletedIds {
  readonly loto: readonly string[];
  readonly timers: readonly string[];
  readonly notes: readonly string[];
  readonly cowls: Readonly<Record<string, number>>;
}

export interface StoredSyncedDoor {
  readonly id: string;
  readonly label: string;
  readonly groupLabel?: string;
  readonly fleets: readonly string[];
  readonly allFleets: boolean;
  readonly isBuiltIn?: boolean;
}

const CowlDoorStateEnum = z.enum(["untouched", "open", "latched"]);

export const SafeAircraftOpIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

export function parseValidatedAircraftOpId(
  raw: unknown,
  actorDeviceId = ""
):
  | { readonly ok: true; readonly opId: string | undefined }
  | { readonly ok: false; readonly code: "INVALID_OP_ID"; readonly error: string } {
  if (raw === undefined) return { ok: true, opId: undefined };
  const parsed = SafeAircraftOpIdSchema.safeParse(raw);
  const cleanDevice = actorDeviceId.trim();
  if (!parsed.success || (cleanDevice && parsed.data === cleanDevice)) {
    return {
      ok: false,
      code: "INVALID_OP_ID",
      error: "INVALID AIRCRAFT OP ID"
    };
  }
  return { ok: true, opId: parsed.data };
}

const DeletedIdsInputSchema = z
  .object({
    loto: z.array(z.string().max(64)).max(256).optional(),
    timers: z.array(z.string().max(64)).max(128).optional(),
    notes: z.array(z.string().max(64)).max(256).optional(),
    cowls: z
      .union([
        z.array(z.string().max(48)).max(128),
        z.record(z.string().max(48), z.number().finite().nonnegative())
      ])
      .optional()
  })
  .strip();

const SyncedDoorInputSchema = z
  .object({
    id: z.string().trim().min(1).max(48),
    label: z.string().trim().min(1).max(48),
    groupLabel: z.string().trim().max(48).optional(),
    fleets: z.array(z.string().trim().max(24)).max(64).optional(),
    allFleets: z.boolean().optional(),
    isBuiltIn: z.boolean().optional()
  })
  .strip();

export const WorkerAircraftPatchSchema = z
  .object({
    turnId: z.string().trim().max(64).optional(),
    tail: z.string().trim().max(16).optional(),
    stationIcao: z.string().trim().max(8).optional(),
    fleet: z.string().trim().max(24).optional(),
    etops: z.boolean().optional(),
    area: z.string().trim().max(8).optional(),
    boardStatus: z.string().trim().max(12).optional(),
    statusReason: z.string().max(32).optional(),
    statusUpdatedBy: z.string().max(32).optional(),
    statusUpdatedAt: z.number().finite().nonnegative().optional(),
    flight: z.string().max(24).optional(),
    arrivalStation: z.string().max(8).optional(),
    gate: z.string().max(16).optional(),
    ron: z.string().max(24).optional(),
    eta: z.string().max(24).optional(),
    status: z.string().max(48).optional(),
    timers: z.array(z.unknown()).max(16).optional(),
    loto: z.array(z.unknown()).max(160).optional(),
    cowlDoorStates: z.record(z.string().max(48), CowlDoorStateEnum).optional(),
    cowlDoorMeta: z.record(z.string().max(48), z.unknown()).optional(),
    openedHistory: z.array(z.string().max(80)).max(80).optional(),
    syncedDoors: z.array(SyncedDoorInputSchema).max(64).optional(),
    notes: z.array(z.unknown()).max(160).optional(),
    deletedIds: DeletedIdsInputSchema.optional(),
    clientNowMs: z.number().finite().positive().optional(),
    lastActionAt: z.number().finite().nonnegative().optional(),
    updatedAt: z.number().finite().nonnegative().optional()
  })
  .strip();

export type ValidatedWorkerAircraftPatch = z.infer<
  typeof WorkerAircraftPatchSchema
>;

export function parseValidatedAircraftPatch(raw: unknown):
  | { readonly ok: true; readonly data: ValidatedWorkerAircraftPatch }
  | {
      readonly ok: false;
      readonly code: "INVALID_PATCH_KEYS" | "INVALID_AIRCRAFT_PATCH";
      readonly error: string;
    } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      code: "INVALID_AIRCRAFT_PATCH",
      error: "AIRCRAFT PATCH MUST BE A JSON OBJECT"
    };
  }
  if (hasForbiddenPrototypeKey(raw)) {
    return {
      ok: false,
      code: "INVALID_PATCH_KEYS",
      error: "FORBIDDEN PROTOTYPE KEY IN AIRCRAFT PATCH"
    };
  }
  const parsed = WorkerAircraftPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      code: "INVALID_AIRCRAFT_PATCH",
      error: "INVALID AIRCRAFT PATCH SCHEMA"
    };
  }
  return { ok: true, data: parsed.data };
}

export function exceedsStoredAcStateCap(state: unknown): boolean {
  const byteLen = new TextEncoder().encode(JSON.stringify(state)).byteLength;
  return byteLen > MAX_STORED_AC_STATE_BYTES;
}

function capIdArray(list: Iterable<string>): readonly string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const clean = String(raw ?? "").trim().slice(0, 64);
    if (!clean || isForbiddenProtoKey(clean) || seen.has(clean)) continue;
    seen.add(clean);
    unique.push(clean);
  }
  return unique.slice(-MAX_TOMBSTONES_PER_BUCKET);
}

export function mergeDeletedIds(
  current: StoredDeletedIds | undefined,
  incoming: ValidatedWorkerAircraftPatch["deletedIds"],
  nowMs: number
): StoredDeletedIds {
  const base: StoredDeletedIds = current ?? {
    loto: [],
    timers: [],
    notes: [],
    cowls: {}
  };
  if (!incoming) return base;

  const cowlOut: Record<string, number> = {};
  for (const [k, ts] of Object.entries(base.cowls ?? {})) {
    if (!isForbiddenProtoKey(k) && typeof ts === "number" && ts > 0) {
      cowlOut[k] = ts;
    }
  }
  if (Array.isArray(incoming.cowls)) {
    for (const rawKey of incoming.cowls) {
      const clean = rawKey.trim().replace(/[^A-Za-z0-9_:-]/g, "").slice(0, 48);
      if (clean && !isForbiddenProtoKey(clean)) {
        cowlOut[clean] = Math.max(cowlOut[clean] ?? 0, nowMs);
      }
    }
  } else if (incoming.cowls && typeof incoming.cowls === "object") {
    for (const [rawKey, rawTs] of Object.entries(incoming.cowls)) {
      const clean = rawKey.trim().replace(/[^A-Za-z0-9_:-]/g, "").slice(0, 48);
      if (clean && !isForbiddenProtoKey(clean) && Number.isFinite(rawTs)) {
        cowlOut[clean] = Math.max(
          cowlOut[clean] ?? 0,
          Math.min(nowMs + 60_000, Math.floor(rawTs))
        );
      }
    }
  }
  const trimmedCowls: Record<string, number> = {};
  for (const [k, ts] of Object.entries(cowlOut)
    .sort((a, b) => a[1] - b[1])
    .slice(-MAX_TOMBSTONES_PER_BUCKET)) {
    trimmedCowls[k] = ts;
  }

  return {
    loto: capIdArray([...(base.loto ?? []), ...(incoming.loto ?? [])]),
    timers: capIdArray([...(base.timers ?? []), ...(incoming.timers ?? [])]),
    notes: capIdArray([...(base.notes ?? []), ...(incoming.notes ?? [])]),
    cowls: trimmedCowls
  };
}

function chooseCautionBiasedRecord(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): Record<string, unknown> {
  const aDone = Boolean(a.done);
  const bDone = Boolean(b.done);
  const tsA = Number(a.updatedAt) || 0;
  const tsB = Number(b.updatedAt) || 0;

  let winner: Record<string, unknown>;
  let loser: Record<string, unknown>;

  if (aDone !== bDone) {
    const openItem = !aDone ? a : b;
    const closedItem = aDone ? a : b;
    const tsOpen = Number(openItem.updatedAt) || 0;
    const tsClosed = Number(closedItem.updatedAt) || 0;
    // Caution bias: OPEN (!done) wins unless the close is explicitly newer (tsClosed > tsOpen)
    if (tsClosed > 0 && tsClosed > tsOpen) {
      winner = closedItem;
      loser = openItem;
    } else {
      winner = openItem;
      loser = closedItem;
    }
  } else if (tsB >= tsA) {
    winner = b;
    loser = a;
  } else {
    winner = a;
    loser = b;
  }

  const preservedOpenedBy =
    cleanWorkerCallsign(winner.openedBy) || cleanWorkerCallsign(loser.openedBy);
  return preservedOpenedBy && !winner.openedBy
    ? { ...winner, openedBy: preservedOpenedBy }
    : winner;
}

export function mergeCautionBiasedList(
  currentRaw: unknown,
  incomingRaw: unknown,
  deletedSet: ReadonlySet<string>,
  sanitizer: (raw: unknown, nowMs: number) => readonly Record<string, unknown>[],
  nowMs: number
): readonly Record<string, unknown>[] {
  const curList = sanitizer(currentRaw, nowMs);
  if (incomingRaw === undefined) {
    return curList.filter((item) => !deletedSet.has(String(item.id)));
  }
  const incList = sanitizer(incomingRaw, nowMs);
  const byId = new Map<string, Record<string, unknown>>();
  const order: string[] = [];

  for (const item of curList) {
    const id = String(item.id);
    if (!id || deletedSet.has(id)) continue;
    byId.set(id, item);
    order.push(id);
  }
  for (const item of incList) {
    const id = String(item.id);
    if (!id || deletedSet.has(id)) continue;
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, item);
      order.push(id);
    } else {
      byId.set(id, chooseCautionBiasedRecord(existing, item));
    }
  }
  return order
    .map((id) => byId.get(id))
    .filter((v): v is Record<string, unknown> => Boolean(v))
    .slice(0, 120);
}

export function mergeCautionBiasedCowls(params: {
  readonly currentStatesRaw: unknown;
  readonly currentMetaRaw: unknown;
  readonly incomingStates:
    | Readonly<Record<string, "untouched" | "open" | "latched">>
    | undefined;
  readonly incomingMetaRaw: unknown;
  readonly cowlTombstones: Readonly<Record<string, number>>;
  readonly nowMs: number;
}): {
  readonly cowlDoorStates: Readonly<Record<string, "open" | "latched">>;
  readonly cowlDoorMeta: Readonly<Record<string, StoredItemAttribution>>;
} {
  const curMeta = sanitizeWorkerCowlDoorMeta(params.currentMetaRaw, params.nowMs);
  const incMeta =
    params.incomingMetaRaw !== undefined
      ? sanitizeWorkerCowlDoorMeta(params.incomingMetaRaw, params.nowMs)
      : {};

  const curStatesObj =
    params.currentStatesRaw &&
    typeof params.currentStatesRaw === "object" &&
    !Array.isArray(params.currentStatesRaw)
      ? (params.currentStatesRaw as Record<string, unknown>)
      : {};

  const allKeys = new Set<string>([
    ...Object.keys(curStatesObj),
    ...Object.keys(params.incomingStates ?? {})
  ]);

  const outStates: Record<string, "open" | "latched"> = {};
  const outMeta: Record<string, StoredItemAttribution> = {};

  for (const rawKey of allKeys) {
    const key = rawKey.trim().replace(/[^A-Za-z0-9_:-]/g, "").slice(0, 48);
    if (!key || isForbiddenProtoKey(key)) continue;

    const curS = curStatesObj[key];
    const incS = params.incomingStates?.[key];
    const aState: "untouched" | "open" | "latched" =
      curS === "open" || curS === "latched" ? curS : "untouched";
    const bState: "untouched" | "open" | "latched" | undefined = incS;

    const metaA = curMeta[key];
    const metaB = incMeta[key];
    const tsA = Number(metaA?.updatedAt) || 0;
    const tsB = Number(metaB?.updatedAt) || 0;

    let finalState: "untouched" | "open" | "latched" = aState;
    let finalMeta: StoredItemAttribution | undefined = metaA;

    if (bState !== undefined) {
      if (bState === "untouched") {
        // Explicit untouched clears only when incoming carries a strictly newer timestamp (or tombstone below)
        const canClear =
          aState === "untouched" ||
          (tsB > 0 && (aState === "open" ? tsB > tsA : tsB >= tsA));
        if (canClear) {
          finalState = "untouched";
          finalMeta = undefined;
        }
      } else if (aState === "untouched") {
        finalState = bState;
        finalMeta = metaB ?? metaA;
      } else if (aState !== bState) {
        // One is "open" and one is "latched" -> Caution bias: "open" wins unless "latched" is strictly newer
        const aIsOpen = aState === "open";
        const tsOpen = aIsOpen ? tsA : tsB;
        const tsLatched = aIsOpen ? tsB : tsA;
        if (tsLatched > 0 && tsLatched > tsOpen) {
          finalState = "latched";
          finalMeta = aIsOpen ? (metaB ?? metaA) : (metaA ?? metaB);
        } else {
          finalState = "open";
          finalMeta = aIsOpen ? (metaA ?? metaB) : (metaB ?? metaA);
        }
      } else {
        finalState = bState;
        finalMeta = tsB >= tsA ? (metaB ?? metaA) : (metaA ?? metaB);
      }
    }

    const resetAt = params.cowlTombstones[key] ?? 0;
    const finalTs = Number(finalMeta?.updatedAt) || 0;
    if (resetAt > 0 && finalTs <= resetAt) {
      continue;
    }

    if (finalState === "open" || finalState === "latched") {
      outStates[key] = finalState;
      const mergedOpenedBy =
        finalMeta?.openedBy || metaA?.openedBy || metaB?.openedBy;
      const etopsSignificant =
        finalState === "open" &&
        Boolean(
          finalMeta?.etopsSignificant ||
            (aState === "open" && metaA?.etopsSignificant) ||
            (bState === "open" && metaB?.etopsSignificant)
        );
      const { etopsSignificant: _dropSig, ...restFinalMeta } = finalMeta ?? {};
      void _dropSig;
      const cleanMeta: StoredItemAttribution = {
        ...restFinalMeta,
        ...(mergedOpenedBy ? { openedBy: mergedOpenedBy } : {}),
        ...(etopsSignificant ? { etopsSignificant: true } : {})
      };
      if (
        cleanMeta.openedBy ||
        cleanMeta.updatedBy ||
        cleanMeta.updatedAt !== undefined ||
        cleanMeta.etopsSignificant
      ) {
        outMeta[key] = cleanMeta;
      }
    }
  }

  return { cowlDoorStates: outStates, cowlDoorMeta: outMeta };
}

export function rebaseAndMergeWorkerTimers(params: {
  readonly currentTimersRaw: unknown;
  readonly incomingTimersRaw: unknown;
  readonly hasOutboxDeletedIds: boolean;
  readonly deletedTimerIds: ReadonlySet<string>;
  readonly clientNowMs: number | undefined;
  readonly nowMs: number;
}): readonly StoredAircraftTimer[] {
  const curTimers = sanitizeWorkerAircraftTimers(
    params.currentTimersRaw,
    params.nowMs
  ).filter((t) => !params.deletedTimerIds.has(t.id));

  if (params.incomingTimersRaw === undefined) {
    return curTimers;
  }

  const skewOffsetMs =
    typeof params.clientNowMs === "number" &&
    Number.isFinite(params.clientNowMs) &&
    Math.abs(params.nowMs - params.clientNowMs) >
      TIMER_CLOCK_SKEW_REBASE_THRESHOLD_MS &&
    Math.abs(params.nowMs - params.clientNowMs) <= MAX_REBASE_SKEW_MS
      ? Math.round(params.nowMs - params.clientNowMs)
      : 0;

  const curById = new Map(curTimers.map((t) => [t.id, t] as const));
  const preRebasedRaw = Array.isArray(params.incomingTimersRaw)
    ? params.incomingTimersRaw.map((raw) => {
        if (!raw || typeof raw !== "object" || skewOffsetMs === 0) return raw;
        const obj = raw as Record<string, unknown>;
        const id = String(obj.id ?? "").trim();
        if (id && curById.has(id)) return obj;
        const endsNum = Number(obj.endsAt);
        const durNum = Number(obj.durationSec);
        if (!Number.isFinite(endsNum) || !Number.isFinite(durNum) || durNum < 1) {
          return obj;
        }
        return {
          ...obj,
          endsAt: Math.min(
            params.nowMs + Math.floor(durNum) * 1_000,
            Math.round(endsNum + skewOffsetMs)
          )
        };
      })
    : [];

  const sanitizedIncoming = sanitizeWorkerAircraftTimers(
    preRebasedRaw,
    params.nowMs
  )
    .filter((t) => !params.deletedTimerIds.has(t.id))
    .map((t) => curById.get(t.id) ?? t);

  if (!params.hasOutboxDeletedIds) {
    return sanitizedIncoming;
  }

  const merged = new Map<string, StoredAircraftTimer>();
  for (const t of curTimers) merged.set(t.id, t);
  for (const t of sanitizedIncoming) {
    if (!merged.has(t.id)) merged.set(t.id, t);
  }
  return Array.from(merged.values())
    .sort((a, b) => a.endsAt - b.endsAt || a.id.localeCompare(b.id))
    .slice(0, 5);
}

export function sanitizeAndMergeSyncedDoors(
  currentRaw: unknown,
  incoming: ValidatedWorkerAircraftPatch["syncedDoors"]
): readonly StoredSyncedDoor[] {
  const byId = new Map<string, StoredSyncedDoor>();
  const ingest = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const obj = raw as Record<string, unknown>;
      const id = String(obj.id ?? "")
        .trim()
        .replace(/[^A-Za-z0-9_:-]/g, "")
        .slice(0, 48);
      const label = String(obj.label ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 48);
      if (!id || !label || isForbiddenProtoKey(id)) continue;
      const groupLabel = String(obj.groupLabel ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 48);
      const fleets = Array.isArray(obj.fleets)
        ? obj.fleets
            .filter((f): f is string => typeof f === "string")
            .map((f) => f.trim().toUpperCase().slice(0, 24))
            .filter(Boolean)
            .slice(0, 48)
        : [];
      byId.set(id, {
        id,
        label,
        ...(groupLabel ? { groupLabel } : {}),
        fleets,
        allFleets: Boolean(obj.allFleets),
        ...(obj.isBuiltIn !== undefined
          ? { isBuiltIn: Boolean(obj.isBuiltIn) }
          : {})
      });
      if (byId.size >= 48) break;
    }
  };
  ingest(currentRaw);
  ingest(incoming);
  return Array.from(byId.values()).slice(0, 48);
}

export function mergeSanitizedLotoAndNotes(params: {
  readonly currentLotoRaw: unknown;
  readonly incomingLotoRaw: unknown;
  readonly currentNotesRaw: unknown;
  readonly incomingNotesRaw: unknown;
  readonly deletedIds: StoredDeletedIds;
  readonly nowMs: number;
}): {
  readonly loto: readonly Record<string, unknown>[];
  readonly notes: readonly Record<string, unknown>[];
} {
  return {
    loto: mergeCautionBiasedList(
      params.currentLotoRaw,
      params.incomingLotoRaw,
      new Set(params.deletedIds.loto),
      sanitizeWorkerLotoList,
      params.nowMs
    ),
    notes: mergeCautionBiasedList(
      params.currentNotesRaw,
      params.incomingNotesRaw,
      new Set(params.deletedIds.notes),
      sanitizeWorkerNotesList,
      params.nowMs
    )
  };
}
