import {
  mergeStoredAircraftSnapshot,
  upsertCrewContributors,
  upsertTurnParticipants,
  type RoomMetaRecord,
  type StoredAircraftState
} from "./do-crew-room-helpers";
import { handleCrewRoomAircraftLeave } from "./do-crew-room-leave";
import {
  exceedsStoredAcStateCap,
  hasForbiddenPrototypeKey,
  parseValidatedAircraftOpId,
  parseValidatedAircraftPatch
} from "./do-crew-room-merge";
import { errorJson, jsonResponse } from "./types";

export interface CrewRoomAircraftHttpHost {
  readonly getAcState: () => StoredAircraftState;
  readonly getAcStateOrNull: () => StoredAircraftState | null;
  readonly setAcState: (state: StoredAircraftState) => void;
  readonly getRoomMeta: () => RoomMetaRecord | null;
  readonly setRoomMeta: (meta: RoomMetaRecord) => void;
  readonly ensureOpenTurnState: (state: StoredAircraftState | null) => StoredAircraftState | null;
  readonly countConnectedDevices: () => number;
  readonly getSocketDeviceIds: () => readonly string[];
  readonly activeSocketCount: () => number;
  readonly countTurnChatMessages: (turnOpenedAtMs: number) => number;
  readonly computeMemberId: (groupId: string, roomId: string, deviceId: string) => string;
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
  readonly notifyStationHubIfChanged: (
    groupId: string,
    roomId: string,
    station: string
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
    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object" || hasForbiddenPrototypeKey(rawBody)) {
      return errorJson("INVALID JOIN PAYLOAD", "INVALID_PATCH_KEYS", 400);
    }
    const body = rawBody as {
      groupId?: string;
      roomId?: string;
      station?: string;
      tail?: string;
      opId?: unknown;
      actorName?: string;
      deviceId?: string;
      aircraft?: unknown;
    };
    const parsedOp = parseValidatedAircraftOpId(body.opId, String(body.deviceId ?? ""));
    if (!parsedOp.ok) return errorJson(parsedOp.error, parsedOp.code, 400);
    const parsedAc = parseValidatedAircraftPatch(body.aircraft ?? {});
    if (!parsedAc.ok) return errorJson(parsedAc.error, parsedAc.code, 400);

    const now = Date.now();
    const groupId = String(body.groupId ?? "DEFAULT")
      .trim()
      .toUpperCase();
    const station = String(body.station ?? "")
      .trim()
      .toUpperCase();
    const pinnedTail = String(body.tail ?? "")
      .trim()
      .toUpperCase();
    const cur = host.getAcState();
    const reopenedOrCreated = !cur.tail || Boolean(cur.closed);

    const next: StoredAircraftState = !reopenedOrCreated
      ? (() => {
          const ensured = host.ensureOpenTurnState(cur) ?? cur;
          return {
            ...ensured,
            turnParticipants: upsertTurnParticipants(
              ensured.turnParticipants,
              String(body.deviceId ?? "")
            ),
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
          patch: parsedAc.data,
          pinnedTail,
          pinnedStationIcao: station,
          priorTurnEpoch: cur.turnEpoch,
          priorClosedTurnIds: cur.closedTurnIds,
          actorDeviceId: String(body.deviceId ?? ""),
          actorName: String(body.actorName ?? ""),
          bumpAction: false,
          isInitialCreate: true,
          nowMs: now
        });

    if (exceedsStoredAcStateCap(next)) {
      return errorJson("AIRCRAFT STATE PAYLOAD TOO LARGE", "AC_STATE_TOO_LARGE", 413);
    }
    host.setAcState(next);
    if (body.roomId && station) host.setRoomMeta({ groupId, roomId: body.roomId, station });
    if (reopenedOrCreated) {
      host.broadcastJson({
        type: "ac_update",
        aircraft: next,
        senderDeviceId: String(body.deviceId ?? ""),
        ...(parsedOp.opId ? { opId: parsedOp.opId } : {})
      });
    }
    await host.syncLiveBoard(groupId, station || String(next.stationIcao ?? ""), next, now);
    await host.scheduleRoomAlarm(now);
    return jsonResponse({
      aircraft: next,
      crewCount: Math.max(1, host.countConnectedDevices()),
      reopened: reopenedOrCreated
    });
  }

  if (path === "/sync" && request.method === "GET") {
    let ac = host.ensureOpenTurnState(host.getAcStateOrNull());
    const callerDeviceId = (new URL(request.url).searchParams.get("deviceId") ?? "")
      .trim()
      .slice(0, 48);
    if (ac && !ac.closed && ac.tail && callerDeviceId) {
      const nextParticipants = upsertTurnParticipants(ac.turnParticipants, callerDeviceId);
      if (nextParticipants.length !== (ac.turnParticipants?.length ?? 0)) {
        ac = { ...ac, turnParticipants: nextParticipants };
        host.setAcState(ac);
      }
    }
    return jsonResponse({ aircraft: ac, crewCount: Math.max(1, host.countConnectedDevices()) });
  }

  if (path === "/aircraft-leave" && request.method === "POST") {
    return handleCrewRoomAircraftLeave(request, host);
  }

  if (path === "/update" && request.method === "POST") {
    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object" || hasForbiddenPrototypeKey(rawBody)) {
      return errorJson("INVALID UPDATE PAYLOAD", "INVALID_PATCH_KEYS", 400);
    }
    const body = rawBody as {
      groupId?: string;
      roomId?: string;
      station?: string;
      tail?: string;
      opId?: unknown;
      actorName?: string;
      deviceId?: string;
      bumpAction?: boolean;
      patch?: unknown;
    };
    const parsedOp = parseValidatedAircraftOpId(body.opId, String(body.deviceId ?? ""));
    if (!parsedOp.ok) return errorJson(parsedOp.error, parsedOp.code, 400);
    const parsedPatch = parseValidatedAircraftPatch(body.patch ?? {});
    if (!parsedPatch.ok) return errorJson(parsedPatch.error, parsedPatch.code, 400);

    const now = Date.now();
    const cur = host.getAcState();
    const patchTurn = (parsedPatch.data.turnId ?? "").trim();
    const curTurn = typeof cur.turnId === "string" ? cur.turnId.trim() : "";
    const closedHistory = cur.closedTurnIds ?? [];

    if (cur.closed) {
      if (!patchTurn || (curTurn && patchTurn === curTurn) || closedHistory.includes(patchTurn)) {
        return jsonResponse({ aircraft: cur, closed: true });
      }
    } else if (cur.tail) {
      const ensured = host.ensureOpenTurnState(cur) ?? cur;
      const activeTurn = typeof ensured.turnId === "string" ? ensured.turnId.trim() : "";
      if (
        closedHistory.includes(patchTurn) ||
        (activeTurn && (!patchTurn || patchTurn !== activeTurn))
      ) {
        return jsonResponse(
          {
            error: "STALE OR MISMATCHED AIRCRAFT TURN",
            code: "STALE_TURN_CONFLICT",
            aircraft: ensured
          },
          409
        );
      }
    }

    const meta = host.getRoomMeta();
    const groupId = String(body.groupId || meta?.groupId || "DEFAULT")
      .trim()
      .toUpperCase();
    const station = String(body.station || meta?.station || cur.stationIcao || "")
      .trim()
      .toUpperCase();
    const pinnedTail = String(body.tail || cur.tail || "")
      .trim()
      .toUpperCase();

    const baseState = cur.closed ? {} : (host.ensureOpenTurnState(cur) ?? cur);
    const next = mergeStoredAircraftSnapshot({
      current: baseState,
      patch: parsedPatch.data,
      pinnedTail,
      pinnedStationIcao: station,
      priorTurnEpoch: cur.turnEpoch,
      priorClosedTurnIds: cur.closedTurnIds,
      actorDeviceId: String(body.deviceId ?? ""),
      actorName: String(body.actorName ?? ""),
      bumpAction: body.bumpAction !== false,
      isInitialCreate: Boolean(cur.closed || !cur.tail),
      nowMs: now
    });

    if (exceedsStoredAcStateCap(next)) {
      return errorJson("AIRCRAFT STATE PAYLOAD TOO LARGE", "AC_STATE_TOO_LARGE", 413);
    }
    host.setAcState(next);
    if (body.roomId && station) host.setRoomMeta({ groupId, roomId: body.roomId, station });

    host.broadcastJson({
      type: "ac_update",
      aircraft: next,
      senderDeviceId: String(body.deviceId ?? ""),
      ...(parsedOp.opId ? { opId: parsedOp.opId } : {})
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
    const reqTurn = typeof body.turnId === "string" ? body.turnId.trim().slice(0, 64) : "";
    if (!reqTurn) {
      return errorJson("TURN ID REQUIRED TO CLOSE AIRCRAFT", "MISSING_TURN_ID", 400);
    }
    const ensuredOpen = !cur.closed && cur.tail ? (host.ensureOpenTurnState(cur) ?? cur) : cur;
    const curTurn =
      typeof ensuredOpen.turnId === "string" ? ensuredOpen.turnId.trim().slice(0, 64) : "";
    if (!ensuredOpen.closed && curTurn && reqTurn !== curTurn) {
      return jsonResponse({ ok: true, ignoredStaleTurn: true, aircraft: ensuredOpen });
    }
    if (!ensuredOpen.closed && ensuredOpen.tail) {
      const openLoto = Array.isArray(ensuredOpen.loto)
        ? ensuredOpen.loto.some((item) => item && typeof item === "object" && !item.done)
        : false;
      const openCowls =
        ensuredOpen.cowlDoorStates && typeof ensuredOpen.cowlDoorStates === "object"
          ? Object.values(ensuredOpen.cowlDoorStates).some((st) => st === "open")
          : false;
      if (openLoto || openCowls) {
        return errorJson(
          "CLOSE OUT BLOCKED — RESOLVE OPEN LOTO OR COWLS / DOORS FIRST",
          "CLOSEOUT_SAFETY_BLOCKED",
          409
        );
      }
    }

    const resolvedTurn = curTurn || reqTurn;
    const nextClosedHistory = Array.from(
      new Set([...(cur.closedTurnIds ?? []), ...(resolvedTurn ? [resolvedTurn] : [])])
    ).slice(-16);

    const closedState: StoredAircraftState = {
      ...cur,
      ...(resolvedTurn ? { turnId: resolvedTurn } : {}),
      ...(nextClosedHistory.length > 0 ? { closedTurnIds: nextClosedHistory } : {}),
      timers: [],
      closed: true,
      closedBy: String(body.actorName ?? "CREW")
        .toUpperCase()
        .slice(0, 32),
      closedAt: Date.now()
    };
    host.setAcState(closedState);

    const meta = host.getRoomMeta();
    const groupId = String(body.groupId || meta?.groupId || "DEFAULT")
      .trim()
      .toUpperCase();
    const station = String(body.station || meta?.station || cur.stationIcao || "")
      .trim()
      .toUpperCase();
    const tail = String(body.tail || cur.tail || "")
      .trim()
      .toUpperCase();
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
