import {
  sanitizeWorkerAircraftTimers,
  sanitizeWorkerCowlDoorMeta,
  sanitizeWorkerLotoList,
  sanitizeWorkerNotesList,
  type StoredAircraftTimer,
  type StoredItemAttribution
} from "./do-crew-room-sanitizers";
import {
  LIVE_BOARD_INACTIVITY_MS,
  jsonResponse,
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
  readonly tail?: string;
  readonly stationIcao?: string;
  readonly fleet?: string;
  readonly area?: WorkerAircraftArea;
  readonly boardStatus?: WorkerAircraftBoardStatus;
  readonly statusReason?: string;
  readonly statusUpdatedBy?: string;
  readonly statusUpdatedAt?: number;
  readonly flight?: string;
  readonly gate?: string;
  readonly ron?: string;
  readonly eta?: string;
  readonly status?: string;
  readonly timers?: readonly StoredAircraftTimer[];
  readonly cowlDoorMeta?: Readonly<Record<string, StoredItemAttribution>>;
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

export function sanitizeWorkerBoardArea(raw: unknown): WorkerAircraftArea {
  return String(raw ?? "").trim().toUpperCase() === "HGR" ? "HGR" : "LINE";
}

export function sanitizeWorkerBoardStatus(
  raw: unknown
): WorkerAircraftBoardStatus {
  const up = String(raw ?? "").trim().toUpperCase();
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
      cleanName && cleanName !== "MECH"
        ? cleanName
        : prev?.name || cleanName || "MECH";
    map.set(deviceId, {
      deviceId,
      name: resolvedName,
      seenAt: nowMs
    });
  }

  return Array.from(map.values())
    .sort((a, b) => a.seenAt - b.seenAt)
    .slice(-24);
}

export function upgradeOpenTurnState(
  state: StoredAircraftState | null,
  nowMs = Date.now()
): { readonly state: StoredAircraftState | null; readonly upgraded: boolean } {
  if (!state || !state.tail || state.closed) {
    return { state, upgraded: false };
  }
  const existingTurn =
    typeof state.turnId === "string" ? state.turnId.trim() : "";
  const hasLastAction =
    typeof state.lastActionAt === "number" && state.lastActionAt > 0;
  if (existingTurn && hasLastAction) {
    return { state, upgraded: false };
  }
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

export function mergeStoredAircraftSnapshot(params: {
  readonly current: StoredAircraftState;
  readonly patch: Record<string, unknown>;
  readonly actorDeviceId?: string;
  readonly actorName?: string;
  readonly bumpAction: boolean;
  readonly isInitialCreate?: boolean;
  readonly nowMs?: number;
}): StoredAircraftState {
  const now = params.nowMs ?? Date.now();
  const { current, patch } = params;

  const rawFlightStatus =
    patch.status !== undefined
      ? String(patch.status ?? "")
      : String(current.status ?? "");
  const cleanFlightStatus = rawFlightStatus.toUpperCase().includes("LOOKING UP")
    ? String(current.status ?? "")
    : rawFlightStatus;

  const patchTurn =
    typeof patch.turnId === "string" ? patch.turnId.trim().slice(0, 64) : "";
  const curTurn =
    typeof current.turnId === "string"
      ? current.turnId.trim().slice(0, 64)
      : "";
  const resolvedTurnId =
    patchTurn ||
    curTurn ||
    `turn_${now}_${crypto.randomUUID().slice(0, 6)}`;
  const isNewTurn = Boolean(curTurn && patchTurn && curTurn !== patchTurn);

  const area =
    patch.area !== undefined
      ? sanitizeWorkerBoardArea(patch.area)
      : sanitizeWorkerBoardArea(current.area);

  const boardStatus =
    patch.boardStatus !== undefined
      ? sanitizeWorkerBoardStatus(patch.boardStatus)
      : sanitizeWorkerBoardStatus(current.boardStatus);

  const rawReason =
    patch.statusReason !== undefined
      ? patch.statusReason
      : current.statusReason ?? "";
  const statusReason = sanitizeWorkerStatusReason(rawReason, boardStatus);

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
  } else if (params.isInitialCreate) {
    const incomingActionAt = Number(patch.lastActionAt);
    lastActionAt =
      Number.isFinite(incomingActionAt) && incomingActionAt > 0
        ? Math.min(now, Math.floor(incomingActionAt))
        : now;
  } else {
    lastActionAt =
      (typeof current.lastActionAt === "number" && current.lastActionAt > 0
        ? current.lastActionAt
        : Number(current.updatedAt)) || now;
  }

  const baseContributors =
    params.isInitialCreate || isNewTurn ? [] : current.crewContributors;
  const crewContributors = upsertCrewContributors(
    baseContributors,
    params.actorDeviceId ?? "",
    params.actorName ?? "",
    now
  );

  const sanitizedTimers =
    patch.timers !== undefined
      ? sanitizeWorkerAircraftTimers(patch.timers, now)
      : params.isInitialCreate || isNewTurn
        ? []
        : sanitizeWorkerAircraftTimers(current.timers, now);

  const sanitizedCowlDoorMeta =
    patch.cowlDoorMeta !== undefined
      ? sanitizeWorkerCowlDoorMeta(patch.cowlDoorMeta, now)
      : params.isInitialCreate || isNewTurn
        ? {}
        : sanitizeWorkerCowlDoorMeta(current.cowlDoorMeta, now);

  const sanitizedLotoPatch =
    patch.loto !== undefined
      ? { loto: sanitizeWorkerLotoList(patch.loto, now) }
      : {};
  const sanitizedNotesPatch =
    patch.notes !== undefined
      ? { notes: sanitizeWorkerNotesList(patch.notes, now) }
      : {};

  return {
    ...current,
    ...patch,
    ...sanitizedLotoPatch,
    ...sanitizedNotesPatch,
    timers: sanitizedTimers,
    cowlDoorMeta: sanitizedCowlDoorMeta,
    turnId: resolvedTurnId,
    area,
    boardStatus,
    statusReason,
    statusUpdatedBy,
    statusUpdatedAt,
    status: cleanFlightStatus,
    closed: false,
    lastActionAt,
    crewContributors,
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
  if (lastActionAt <= 0 || lastActionAt < nowMs - LIVE_BOARD_INACTIVITY_MS) {
    return null;
  }

  const tail = String(state.tail).trim().toUpperCase().slice(0, 12);
  if (!tail) return null;

  const stationIcao =
    normalizeWorkerStationIcao(
      String(state.stationIcao || fallbackStationIcao)
    ) || "KDAL";
  const boardStatus = sanitizeWorkerBoardStatus(state.boardStatus);
  const statusReason = sanitizeWorkerStatusReason(
    state.statusReason,
    boardStatus
  );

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

  const namedList = Array.from(byDevice.values()).filter(
    (n) => Boolean(n) && n !== "MECH"
  );
  const fallbackList =
    namedList.length > 0
      ? namedList
      : Array.from(byDevice.values()).filter(Boolean);

  return {
    tail,
    turnId: String(state.turnId ?? "").trim().slice(0, 64),
    stationIcao,
    fleet: String(state.fleet ?? "").trim().toUpperCase().slice(0, 24),
    area: sanitizeWorkerBoardArea(state.area),
    status: boardStatus,
    statusReason,
    statusUpdatedBy: cleanCrewShortName(state.statusUpdatedBy ?? ""),
    statusUpdatedAt: Math.max(0, Number(state.statusUpdatedAt) || 0),
    flight: String(state.flight ?? "").trim().toUpperCase().slice(0, 16),
    gate: String(state.gate ?? "").trim().toUpperCase().slice(0, 10),
    ron: String(state.ron ?? "").trim().toUpperCase().slice(0, 16),
    eta: String(state.eta ?? "").trim().toUpperCase().slice(0, 12),
    crewNames: fallbackList.slice(0, 12),
    crewCount: Math.max(1, byDevice.size),
    lastActionAt
  };
}

export interface CrewRoomAircraftHttpHost {
  readonly getAcState: () => StoredAircraftState;
  readonly getAcStateOrNull: () => StoredAircraftState | null;
  readonly setAcState: (state: StoredAircraftState) => void;
  readonly getRoomMeta: () => RoomMetaRecord | null;
  readonly setRoomMeta: (meta: RoomMetaRecord) => void;
  readonly ensureOpenTurnState: (
    state: StoredAircraftState | null
  ) => StoredAircraftState | null;
  readonly countConnectedDevices: () => number;
  readonly activeSocketCount: () => number;
  readonly broadcastJson: (payload: unknown) => void;
  readonly syncLiveBoard: (
    groupId: string,
    station: string,
    acState: StoredAircraftState | null,
    nowMs: number
  ) => Promise<void>;
  readonly removeLiveBoard: (
    groupId: string,
    station: string,
    tail: string,
    turnId: string
  ) => Promise<void>;
  readonly scheduleRoomAlarm: (nowMs?: number) => Promise<void>;
  readonly setCloseAlarm: (whenMs: number) => Promise<void>;
}

export async function handleCrewRoomAircraftHttp(
  path: string,
  request: Request,
  host: CrewRoomAircraftHttpHost
): Promise<Response | null> {
  if (path === "/join" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      groupId?: string;
      roomId?: string;
      station?: string;
      actorName?: string;
      deviceId?: string;
      aircraft?: Record<string, unknown>;
    };
    const now = Date.now();
    const groupId = String(body.groupId ?? "DEFAULT").trim().toUpperCase();
    const station = String(body.station ?? "").trim().toUpperCase();
    const cur = host.getAcState();
    const reopenedOrCreated = !cur.tail || Boolean(cur.closed);

    const next: StoredAircraftState = !reopenedOrCreated
      ? (() => {
          const ensured = host.ensureOpenTurnState(cur) ?? cur;
          return {
            ...ensured,
            crewContributors: upsertCrewContributors(
              ensured.crewContributors,
              String(body.deviceId ?? ""),
              String(body.actorName ?? ""),
              now
            )
          };
        })()
      : mergeStoredAircraftSnapshot({
          current: {},
          patch: body.aircraft ?? {},
          actorDeviceId: String(body.deviceId ?? ""),
          actorName: String(body.actorName ?? ""),
          bumpAction: false,
          isInitialCreate: true,
          nowMs: now
        });

    host.setAcState(next);
    if (body.roomId && station) {
      host.setRoomMeta({ groupId, roomId: body.roomId, station });
    }
    if (reopenedOrCreated) {
      host.broadcastJson({
        type: "ac_update",
        aircraft: next,
        senderDeviceId: String(body.deviceId ?? "")
      });
    }
    await host.syncLiveBoard(
      groupId,
      station || String(next.stationIcao ?? ""),
      next,
      now
    );
    await host.scheduleRoomAlarm(now);
    return jsonResponse({
      aircraft: next,
      crewCount: Math.max(1, host.countConnectedDevices())
    });
  }

  if (path === "/sync" && request.method === "GET") {
    const ac = host.ensureOpenTurnState(host.getAcStateOrNull());
    return jsonResponse({
      aircraft: ac,
      crewCount: Math.max(1, host.countConnectedDevices())
    });
  }

  if (path === "/update" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      groupId?: string;
      roomId?: string;
      station?: string;
      actorName?: string;
      deviceId?: string;
      bumpAction?: boolean;
      patch?: Record<string, unknown>;
    };
    const now = Date.now();
    const cur = host.getAcState();
    if (cur.closed) {
      const patchTurn =
        typeof body.patch?.turnId === "string" ? body.patch.turnId.trim() : "";
      const curTurn = typeof cur.turnId === "string" ? cur.turnId.trim() : "";
      if (!patchTurn || (curTurn && patchTurn === curTurn)) {
        return jsonResponse({ aircraft: cur, closed: true });
      }
    }
    const baseState = cur.closed ? {} : (host.ensureOpenTurnState(cur) ?? cur);
    const next = mergeStoredAircraftSnapshot({
      current: baseState,
      patch: body.patch ?? {},
      actorDeviceId: String(body.deviceId ?? ""),
      actorName: String(body.actorName ?? ""),
      bumpAction: body.bumpAction !== false,
      isInitialCreate: Boolean(cur.closed || !cur.tail),
      nowMs: now
    });
    host.setAcState(next);

    const meta = host.getRoomMeta();
    const groupId = String(body.groupId || meta?.groupId || "DEFAULT")
      .trim()
      .toUpperCase();
    const station = String(
      body.station || meta?.station || next.stationIcao || ""
    )
      .trim()
      .toUpperCase();
    if (body.roomId && station) {
      host.setRoomMeta({ groupId, roomId: body.roomId, station });
    }

    host.broadcastJson({
      type: "ac_update",
      aircraft: next,
      senderDeviceId: String(body.deviceId ?? "")
    });
    await host.syncLiveBoard(groupId, station, next, now);
    await host.scheduleRoomAlarm(now);
    return jsonResponse({ aircraft: next });
  }

  if (path === "/close" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      groupId?: string;
      station?: string;
      tail?: string;
      actorName?: string;
      deviceId?: string;
      turnId?: string;
    };
    const cur = host.getAcState();
    const reqTurn =
      typeof body.turnId === "string" ? body.turnId.trim().slice(0, 64) : "";
    const curTurn =
      typeof cur.turnId === "string" ? cur.turnId.trim().slice(0, 64) : "";
    if (!cur.closed && reqTurn && curTurn && reqTurn !== curTurn) {
      return jsonResponse({ ok: true, ignoredStaleTurn: true, aircraft: cur });
    }

    const resolvedTurn = curTurn || reqTurn;
    const closedState: StoredAircraftState = {
      ...cur,
      ...(resolvedTurn ? { turnId: resolvedTurn } : {}),
      timers: [],
      closed: true,
      closedBy: String(body.actorName ?? "CREW").toUpperCase().slice(0, 32),
      closedAt: Date.now()
    };
    host.setAcState(closedState);

    const meta = host.getRoomMeta();
    const groupId = String(body.groupId || meta?.groupId || "DEFAULT")
      .trim()
      .toUpperCase();
    const station = String(
      body.station || meta?.station || cur.stationIcao || ""
    )
      .trim()
      .toUpperCase();
    const tail = String(body.tail || cur.tail || "").trim().toUpperCase();
    await host.removeLiveBoard(groupId, station, tail, resolvedTurn);

    host.broadcastJson({
      type: "ac_closed",
      turnId: closedState.turnId ?? "",
      closedAt: closedState.closedAt,
      closedBy: closedState.closedBy,
      senderDeviceId: String(body.deviceId ?? "")
    });
    if (host.activeSocketCount() === 0) {
      await host.setCloseAlarm(Date.now() + 10 * 60 * 1000);
    } else {
      await host.scheduleRoomAlarm();
    }
    return jsonResponse({ ok: true, aircraft: closedState });
  }

  return null;
}
