import {
  mergeCautionBiasedCowls,
  mergeDeletedIds,
  mergeSanitizedLotoAndNotes,
  rebaseAndMergeWorkerTimers,
  sanitizeAndMergeSyncedDoors,
  type StoredDeletedIds,
  type StoredSyncedDoor,
  type ValidatedWorkerAircraftPatch
} from "./do-crew-room-merge";
import type { StoredAircraftTimer, StoredItemAttribution } from "./do-crew-room-sanitizers";
import {
  LIVE_BOARD_INACTIVITY_MS,
  normalizeWorkerStationIcao,
  type LiveBoardAircraftRecord,
  type WorkerAircraftArea,
  type WorkerAircraftBoardStatus
} from "./types";

export interface RoomMetaRecord {
  readonly groupId: string;
  readonly roomId: string;
  readonly station: string;
}

export interface StoredCrewContributor {
  readonly deviceId: string;
  readonly name: string;
  readonly seenAt: number;
}

export interface StoredAircraftState extends Record<string, unknown> {
  readonly turnId?: string;
  readonly turnEpoch?: number;
  readonly turnOpenedAt?: number;
  readonly createdByDeviceId?: string;
  readonly turnParticipants?: readonly string[];
  readonly prunedEmpty?: boolean;
  readonly closedTurnIds?: readonly string[];
  readonly tail?: string;
  readonly stationIcao?: string;
  readonly fleet?: string;
  readonly etops?: boolean;
  readonly area?: WorkerAircraftArea;
  readonly boardStatus?: WorkerAircraftBoardStatus;
  readonly statusReason?: string;
  readonly statusUpdatedBy?: string;
  readonly statusUpdatedAt?: number;
  readonly flight?: string;
  readonly arrivalStation?: string;
  readonly gate?: string;
  readonly ron?: string;
  readonly eta?: string;
  readonly status?: string;
  readonly timers?: readonly StoredAircraftTimer[];
  readonly loto?: readonly Record<string, unknown>[];
  readonly cowlDoorStates?: Readonly<Record<string, "open" | "latched">>;
  readonly cowlDoorMeta?: Readonly<Record<string, StoredItemAttribution>>;
  readonly openedHistory?: readonly string[];
  readonly syncedDoors?: readonly StoredSyncedDoor[];
  readonly notes?: readonly Record<string, unknown>[];
  readonly deletedIds?: StoredDeletedIds;
  readonly closed?: boolean;
  readonly closedBy?: string;
  readonly closedAt?: number;
  readonly lastActionAt?: number;
  readonly crewContributors?: readonly StoredCrewContributor[];
  readonly updatedAt?: number;
}

export interface ActiveSocketActor {
  readonly deviceId: string;
  readonly name: string;
}

export function upsertTurnParticipants(
  existing: readonly string[] | undefined,
  deviceIdRaw: string
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of existing ?? []) {
    const clean = String(item ?? "")
      .trim()
      .slice(0, 48);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  const nextDev = deviceIdRaw.trim().slice(0, 48);
  if (nextDev && !seen.has(nextDev)) {
    seen.add(nextDev);
    out.push(nextDev);
  }
  return out.slice(-120);
}

export function sanitizeWorkerBoardArea(raw: unknown): WorkerAircraftArea {
  return String(raw ?? "")
    .trim()
    .toUpperCase() === "HGR"
    ? "HGR"
    : "LINE";
}

export function sanitizeWorkerBoardStatus(raw: unknown): WorkerAircraftBoardStatus {
  const up = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (up === "OTS") return "OTS";
  if (up === "HELP") return "HELP";
  return "GREEN";
}

export function sanitizeWorkerStatusReason(
  raw: unknown,
  boardStatus: WorkerAircraftBoardStatus
): string {
  if (boardStatus === "GREEN") return "";
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ")
    .slice(0, 20)
    .trim();
}

export function cleanCrewShortName(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/\.+$/g, "")
    .replace(/[^A-Z0-9 /'-]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 22)
    .trim();
}

export function upsertCrewContributors(
  existing: readonly StoredCrewContributor[] | undefined,
  actorDeviceIdRaw: string,
  actorNameRaw: string,
  nowMs: number
): readonly StoredCrewContributor[] {
  const deviceId = actorDeviceIdRaw.trim().slice(0, 48);
  const cleanName = cleanCrewShortName(actorNameRaw);
  const map = new Map<string, StoredCrewContributor>();

  for (const item of existing ?? []) {
    if (!item?.deviceId) continue;
    map.set(item.deviceId, {
      deviceId: item.deviceId,
      name: cleanCrewShortName(item.name),
      seenAt: Number(item.seenAt) || 0
    });
  }
  if (deviceId) {
    const prev = map.get(deviceId);
    const resolvedName =
      cleanName && cleanName !== "MECH" ? cleanName : prev?.name || cleanName || "MECH";
    map.set(deviceId, { deviceId, name: resolvedName, seenAt: nowMs });
  }
  return Array.from(map.values())
    .sort((a, b) => a.seenAt - b.seenAt)
    .slice(-24);
}

export function upgradeOpenTurnState(
  state: StoredAircraftState | null,
  nowMs = Date.now()
): { readonly state: StoredAircraftState | null; readonly upgraded: boolean } {
  if (!state || !state.tail || state.closed) return { state, upgraded: false };
  const existingTurn = typeof state.turnId === "string" ? state.turnId.trim() : "";
  const hasLastAction = typeof state.lastActionAt === "number" && state.lastActionAt > 0;
  if (existingTurn && hasLastAction) return { state, upgraded: false };
  const fallbackTs = Number(state.updatedAt) || nowMs;
  return {
    upgraded: true,
    state: {
      ...state,
      turnId: existingTurn || `turn_leg_${state.tail}_${fallbackTs}`,
      area: sanitizeWorkerBoardArea(state.area),
      boardStatus: sanitizeWorkerBoardStatus(state.boardStatus),
      lastActionAt: hasLastAction ? state.lastActionAt : fallbackTs
    }
  };
}

function mergeOpenedHistory(
  currentRaw: unknown,
  incoming: readonly string[] | undefined,
  resetForNewTurn: boolean
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const ingest = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item !== "string") continue;
      const clean = item.trim().toUpperCase().slice(0, 80);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
      if (out.length >= 64) break;
    }
  };
  if (!resetForNewTurn) ingest(currentRaw);
  ingest(incoming);
  return out;
}

export function mergeStoredAircraftSnapshot(params: {
  readonly current: StoredAircraftState;
  readonly patch: ValidatedWorkerAircraftPatch;
  readonly pinnedTail?: string;
  readonly pinnedStationIcao?: string;
  readonly priorTurnEpoch?: number;
  readonly priorClosedTurnIds?: readonly string[];
  readonly actorDeviceId?: string;
  readonly actorName?: string;
  readonly bumpAction: boolean;
  readonly isInitialCreate?: boolean;
  readonly nowMs?: number;
}): StoredAircraftState {
  const now = params.nowMs ?? Date.now();
  const { current, patch } = params;
  const isFreshTurn = Boolean(params.isInitialCreate);

  const resolvedTail = (params.pinnedTail || current.tail || patch.tail || "")
    .trim()
    .toUpperCase()
    .slice(0, 12);
  const resolvedStationIcao =
    normalizeWorkerStationIcao(
      params.pinnedStationIcao || current.stationIcao || patch.stationIcao || ""
    ) || "KDAL";

  const rawFlightStatus = (patch.status !== undefined ? patch.status : String(current.status ?? ""))
    .trim()
    .toUpperCase()
    .slice(0, 48);
  const cleanFlightStatus = rawFlightStatus.includes("LOOKING UP")
    ? String(current.status ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 48)
    : rawFlightStatus;

  const patchTurn = typeof patch.turnId === "string" ? patch.turnId.trim().slice(0, 64) : "";
  const curTurn = typeof current.turnId === "string" ? current.turnId.trim().slice(0, 64) : "";
  const resolvedTurnId = isFreshTurn
    ? patchTurn || `turn_${now}_${crypto.randomUUID().slice(0, 6)}`
    : curTurn || patchTurn || `turn_${now}_${crypto.randomUUID().slice(0, 6)}`;

  const prevEpoch = Math.max(0, Number(params.priorTurnEpoch ?? current.turnEpoch) || 0);
  const turnEpoch = isFreshTurn ? prevEpoch + 1 : Math.max(1, prevEpoch);
  const closedTurnIds = (params.priorClosedTurnIds ?? current.closedTurnIds ?? []).slice(-16);

  const area = sanitizeWorkerBoardArea(patch.area !== undefined ? patch.area : current.area);
  const boardStatus = sanitizeWorkerBoardStatus(
    patch.boardStatus !== undefined ? patch.boardStatus : current.boardStatus
  );
  const statusReason = sanitizeWorkerStatusReason(
    patch.statusReason !== undefined ? patch.statusReason : (current.statusReason ?? ""),
    boardStatus
  );

  const statusChanged =
    patch.boardStatus !== undefined &&
    (boardStatus !== sanitizeWorkerBoardStatus(current.boardStatus) ||
      statusReason !== (current.statusReason ?? ""));
  const statusUpdatedBy =
    typeof patch.statusUpdatedBy === "string"
      ? cleanCrewShortName(patch.statusUpdatedBy)
      : statusChanged
        ? cleanCrewShortName(params.actorName ?? "")
        : cleanCrewShortName(current.statusUpdatedBy ?? "");
  const statusUpdatedAt =
    typeof patch.statusUpdatedAt === "number" && patch.statusUpdatedAt > 0
      ? Math.min(now, Math.floor(patch.statusUpdatedAt))
      : statusChanged
        ? now
        : Number(current.statusUpdatedAt) || 0;

  let lastActionAt: number;
  if (params.bumpAction) {
    lastActionAt = now;
  } else if (isFreshTurn) {
    const incAct = Number(patch.lastActionAt);
    lastActionAt = Number.isFinite(incAct) && incAct > 0 ? Math.min(now, Math.floor(incAct)) : now;
  } else {
    lastActionAt =
      (typeof current.lastActionAt === "number" && current.lastActionAt > 0
        ? current.lastActionAt
        : Number(current.updatedAt)) || now;
  }

  const deletedIds = mergeDeletedIds(
    isFreshTurn ? undefined : current.deletedIds,
    patch.deletedIds,
    now
  );
  const { loto, notes } = mergeSanitizedLotoAndNotes({
    currentLotoRaw: isFreshTurn ? [] : current.loto,
    incomingLotoRaw: patch.loto,
    currentNotesRaw: isFreshTurn ? [] : current.notes,
    incomingNotesRaw: patch.notes,
    deletedIds,
    nowMs: now
  });
  const { cowlDoorStates, cowlDoorMeta } = mergeCautionBiasedCowls({
    currentStatesRaw: isFreshTurn ? {} : current.cowlDoorStates,
    currentMetaRaw: isFreshTurn ? {} : current.cowlDoorMeta,
    incomingStates: patch.cowlDoorStates,
    incomingMetaRaw: patch.cowlDoorMeta,
    cowlTombstones: deletedIds.cowls,
    nowMs: now
  });
  const timers = rebaseAndMergeWorkerTimers({
    currentTimersRaw: isFreshTurn ? [] : current.timers,
    incomingTimersRaw: patch.timers,
    hasOutboxDeletedIds: patch.deletedIds !== undefined,
    deletedTimerIds: new Set(deletedIds.timers),
    clientNowMs: patch.clientNowMs,
    nowMs: now
  });
  const pickStr = (inc: string | undefined, curVal: unknown, maxLen: number): string =>
    (inc !== undefined ? inc : String(curVal ?? "")).trim().toUpperCase().slice(0, maxLen);
  const cleanActorDevice = (params.actorDeviceId ?? "").trim().slice(0, 48);
  const createdByDeviceId = isFreshTurn
    ? cleanActorDevice || undefined
    : current.createdByDeviceId || cleanActorDevice || undefined;
  const turnOpenedAt = isFreshTurn ? now : Number(current.turnOpenedAt) || lastActionAt;
  const turnParticipants = upsertTurnParticipants(
    isFreshTurn ? [] : current.turnParticipants,
    cleanActorDevice
  );

  return {
    turnId: resolvedTurnId,
    turnEpoch,
    turnOpenedAt,
    ...(createdByDeviceId ? { createdByDeviceId } : {}),
    turnParticipants,
    ...(closedTurnIds.length > 0 ? { closedTurnIds } : {}),
    tail: resolvedTail,
    stationIcao: resolvedStationIcao,
    fleet: pickStr(patch.fleet, isFreshTurn ? "" : current.fleet, 24),
    etops:
      patch.etops !== undefined
        ? Boolean(patch.etops)
        : isFreshTurn
          ? false
          : Boolean(current.etops),
    area,
    boardStatus,
    statusReason,
    statusUpdatedBy,
    statusUpdatedAt,
    flight: pickStr(patch.flight, isFreshTurn ? "" : current.flight, 16),
    arrivalStation: pickStr(patch.arrivalStation, isFreshTurn ? "" : current.arrivalStation, 8),
    gate: pickStr(patch.gate, isFreshTurn ? "" : current.gate, 10),
    ron: pickStr(patch.ron, isFreshTurn ? "" : current.ron, 16),
    eta: pickStr(patch.eta, isFreshTurn ? "" : current.eta, 12),
    status: cleanFlightStatus,
    timers,
    loto,
    cowlDoorStates,
    cowlDoorMeta,
    openedHistory: mergeOpenedHistory(current.openedHistory, patch.openedHistory, isFreshTurn),
    syncedDoors: sanitizeAndMergeSyncedDoors(
      isFreshTurn ? [] : current.syncedDoors,
      patch.syncedDoors
    ),
    notes,
    deletedIds,
    closed: false,
    lastActionAt,
    crewContributors: upsertCrewContributors(
      isFreshTurn ? [] : current.crewContributors,
      params.actorDeviceId ?? "",
      params.actorName ?? "",
      now
    ),
    updatedAt: params.bumpAction ? now : Number(current.updatedAt) || now
  };
}

export function buildLiveBoardRollupFromState(
  state: StoredAircraftState | null,
  fallbackStationIcao: string,
  socketActors: readonly ActiveSocketActor[],
  nowMs = Date.now()
): LiveBoardAircraftRecord | null {
  if (!state || !state.tail || state.closed) return null;
  const lastActionAt = Number(state.lastActionAt) || 0;
  if (lastActionAt <= 0 || lastActionAt < nowMs - LIVE_BOARD_INACTIVITY_MS) return null;

  const tail = String(state.tail).trim().toUpperCase().slice(0, 12);
  if (!tail) return null;

  const stationIcao =
    normalizeWorkerStationIcao(String(state.stationIcao || fallbackStationIcao)) || "KDAL";
  const boardStatus = sanitizeWorkerBoardStatus(state.boardStatus);
  const statusReason = sanitizeWorkerStatusReason(state.statusReason, boardStatus);

  const byDevice = new Map<string, string>();
  for (const c of state.crewContributors ?? []) {
    if (!c?.deviceId) continue;
    const clean = cleanCrewShortName(c.name);
    if (clean) byDevice.set(c.deviceId, clean);
  }
  for (const s of socketActors) {
    if (!s.deviceId) continue;
    const clean = cleanCrewShortName(s.name);
    const existing = byDevice.get(s.deviceId);
    if (!existing || (existing === "MECH" && clean && clean !== "MECH")) {
      byDevice.set(s.deviceId, clean || "MECH");
    }
  }
  const namedList = Array.from(byDevice.values()).filter((n) => Boolean(n) && n !== "MECH");
  const fallbackList =
    namedList.length > 0 ? namedList : Array.from(byDevice.values()).filter(Boolean);

  return {
    tail,
    turnId: String(state.turnId ?? "")
      .trim()
      .slice(0, 64),
    stationIcao,
    fleet: String(state.fleet ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 24),
    area: sanitizeWorkerBoardArea(state.area),
    status: boardStatus,
    statusReason,
    statusUpdatedBy: cleanCrewShortName(state.statusUpdatedBy ?? ""),
    statusUpdatedAt: Math.max(0, Number(state.statusUpdatedAt) || 0),
    flight: String(state.flight ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 16),
    gate: String(state.gate ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 10),
    ron: String(state.ron ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 16),
    eta: String(state.eta ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 12),
    crewNames: fallbackList.slice(0, 12),
    crewCount: Math.max(1, byDevice.size),
    lastActionAt
  };
}
