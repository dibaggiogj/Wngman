import type { RoomMetaRecord, StoredAircraftState } from "./do-crew-room-helpers";
import { hasForbiddenPrototypeKey } from "./do-crew-room-merge";
import { errorJson, jsonResponse } from "./types";

export function upsertTurnParticipants(
  existing: readonly string[] | undefined,
  deviceIdRaw: string
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of existing ?? []) {
    const clean = String(item ?? "").trim().slice(0, 48);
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

export interface CrewRoomLeaveHost {
  readonly getAcStateOrNull: () => StoredAircraftState | null;
  readonly setAcState: (state: StoredAircraftState) => void;
  readonly getRoomMeta: () => RoomMetaRecord | null;
  readonly ensureOpenTurnState: (
    state: StoredAircraftState | null
  ) => StoredAircraftState | null;
  readonly getSocketDeviceIds: () => readonly string[];
  readonly activeSocketCount: () => number;
  readonly countTurnChatMessages: (turnOpenedAtMs: number) => number;
  readonly computeMemberId: (
    groupId: string,
    roomId: string,
    deviceId: string
  ) => string;
  readonly broadcastJson: (payload: unknown) => void;
  readonly removeLiveBoard: (
    groupId: string,
    station: string,
    tail: string,
    turnId: string
  ) => Promise<void>;
  readonly notifyStationHubIfChanged: (
    groupId: string,
    roomId: string,
    station: string
  ) => Promise<void>;
  readonly scheduleRoomAlarm: (nowMs?: number) => Promise<void>;
  readonly setCloseAlarm: (whenMs: number) => Promise<void>;
}

export async function handleCrewRoomAircraftLeave(
  request: Request,
  host: CrewRoomLeaveHost
): Promise<Response> {
  const rawBody = await request.json().catch(() => null);
  if (
    !rawBody ||
    typeof rawBody !== "object" ||
    Array.isArray(rawBody) ||
    hasForbiddenPrototypeKey(rawBody)
  ) {
    return errorJson("INVALID LEAVE PAYLOAD", "INVALID_PATCH_KEYS", 400);
  }

  const body = rawBody as {
    readonly groupId?: unknown;
    readonly roomId?: unknown;
    readonly station?: unknown;
    readonly tail?: unknown;
    readonly turnId?: unknown;
    readonly deviceId?: unknown;
    readonly callsign?: unknown;
  };

  const reqTurn = String(body.turnId ?? "").trim().slice(0, 128);
  const leavingDeviceId = String(body.deviceId ?? "").trim().slice(0, 48);
  if (!reqTurn || !leavingDeviceId) {
    return errorJson("INVALID LEAVE PARAMS", "BAD_REQUEST", 400);
  }

  // 1. Missing, already closed, or stale turnId -> noop_stale
  const rawCur = host.getAcStateOrNull();
  if (!rawCur || !rawCur.tail || rawCur.closed === true) {
    return jsonResponse({ ok: true, action: "noop_stale" });
  }
  const cur = host.ensureOpenTurnState(rawCur) ?? rawCur;
  const curTurn = String(cur.turnId ?? "").trim();
  if (!curTurn || curTurn !== reqTurn) {
    return jsonResponse({ ok: true, action: "noop_stale" });
  }

  // 2. Remove leavingDeviceId from turnParticipants & compute otherActiveDevices
  const seededParticipants: readonly string[] = Array.isArray(
    cur.turnParticipants
  )
    ? cur.turnParticipants
    : (cur.crewContributors ?? []).map((c) => c.deviceId);

  const remainingParticipants = seededParticipants
    .map((d) => String(d ?? "").trim().slice(0, 48))
    .filter((d) => Boolean(d) && d !== leavingDeviceId);

  const otherActiveDevices = new Set<string>(remainingParticipants);
  for (const sockDev of host.getSocketDeviceIds()) {
    const cleanSockDev = sockDev.trim().slice(0, 48);
    if (cleanSockDev && cleanSockDev !== leavingDeviceId) {
      otherActiveDevices.add(cleanSockDev);
    }
  }

  const meta = host.getRoomMeta();
  const groupId = String(body.groupId || meta?.groupId || "DEFAULT")
    .trim()
    .toUpperCase();
  const station = String(
    body.station || meta?.station || cur.stationIcao || ""
  )
    .trim()
    .toUpperCase();
  const tail = String(body.tail || cur.tail || "")
    .trim()
    .toUpperCase();
  const roomId = String(
    body.roomId || meta?.roomId || `ac:${station}:${tail}`
  ).trim();

  // 3. Ghost-Turn Auto-Prune Evaluation (ALL 8 conditions MUST be true)
  const zeroOtherDevices = otherActiveDevices.size === 0;
  const zeroLoto = (cur.loto?.length ?? 0) === 0;
  const zeroCowls = Object.keys(cur.cowlDoorStates ?? {}).length === 0;
  const zeroTimers = (cur.timers?.length ?? 0) === 0;
  const zeroNotes = (cur.notes?.length ?? 0) === 0;
  const nominalBoardStatus = !cur.boardStatus || cur.boardStatus === "GREEN";
  const currentTurnChatMessageCount = host.countTurnChatMessages(
    Number(cur.turnOpenedAt) || 0
  );
  const zeroTurnChat = currentTurnChatMessageCount === 0;
  const soleCreatorMatch =
    !cur.createdByDeviceId || cur.createdByDeviceId === leavingDeviceId;

  const shouldPruneEmptyTurn =
    zeroOtherDevices &&
    zeroLoto &&
    zeroCowls &&
    zeroTimers &&
    zeroNotes &&
    nominalBoardStatus &&
    zeroTurnChat &&
    soleCreatorMatch;

  const now = Date.now();

  // 4. Branch A — Ghost-Turn Auto-Prune (Empty Accidental / Typo Tail)
  if (shouldPruneEmptyTurn) {
    const nextClosedHistory = Array.from(
      new Set([...(cur.closedTurnIds ?? []), curTurn])
    ).slice(-16);
    const prunedState: StoredAircraftState = {
      ...cur,
      turnParticipants: [],
      ...(nextClosedHistory.length > 0
        ? { closedTurnIds: nextClosedHistory }
        : {}),
      closed: true,
      prunedEmpty: true,
      closedAt: now
    };
    host.setAcState(prunedState);
    await host.removeLiveBoard(groupId, station, tail, curTurn);

    if (host.activeSocketCount() === 0) {
      await host.setCloseAlarm(now + 10 * 60 * 1000);
    } else {
      await host.scheduleRoomAlarm(now);
    }
    return jsonResponse({ ok: true, action: "pruned_empty_turn" });
  }

  // 5. Branch B — Standard Detach (Active Crew Turn OR Any Logged Safety/Status/Chat Data)
  const detachedState: StoredAircraftState = {
    ...cur,
    closed: false,
    turnParticipants: remainingParticipants
  };
  host.setAcState(detachedState);
  await host.notifyStationHubIfChanged(groupId, roomId, station);

  if (host.activeSocketCount() > 0) {
    const memberId = host.computeMemberId(groupId, roomId, leavingDeviceId);
    host.broadcastJson({ type: "peer_left_turn", memberId });
  }
  await host.scheduleRoomAlarm(now);
  return jsonResponse({ ok: true, action: "detached" });
}
