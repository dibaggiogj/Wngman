import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  MockHibernatingSocket,
  TEST_CREW_CODE,
  createMockExecutionContext,
  createStatefulWorkerEnv,
  type InspectableExecutionContext
} from "./test-do-harness";
import type { LiveBoardAircraftRecord, WorkerEnv } from "./types";

class TestWebSocketPair {
  public 0: MockHibernatingSocket;
  public 1: MockHibernatingSocket;
  public constructor() {
    this[0] = new MockHibernatingSocket();
    this[1] = new MockHibernatingSocket();
  }
}

interface UnlockedCrewTokens {
  readonly crewToken: string;
  readonly inviteToken: string;
  readonly groupId: string;
}

const APP_ORIGIN = "https://downlockhud.app";

async function postJson(
  env: WorkerEnv,
  ctx: InspectableExecutionContext,
  path: string,
  body: unknown,
  crewToken?: string,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  const headers: Record<string, string> = {
    Origin: APP_ORIGIN,
    "Content-Type": "application/json",
    ...(crewToken ? { "X-DownLock-Crew-Token": crewToken } : {}),
    ...(extraHeaders ?? {})
  };
  return workerEntry.fetch(
    new Request(`${APP_ORIGIN}${path}`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body)
    }),
    env,
    ctx
  );
}

async function unlockCrewDevice(
  env: WorkerEnv,
  deviceId: string
): Promise<UnlockedCrewTokens> {
  const ctx = createMockExecutionContext();
  const res = await postJson(env, ctx, "/api/crew/unlock", {
    inviteCode: TEST_CREW_CODE,
    deviceId
  });
  expect(res.status).toBe(200);
  return (await res.json()) as UnlockedCrewTokens;
}

async function fetchLiveBoardTails(
  env: WorkerEnv,
  crewToken: string,
  station = "KDAL"
): Promise<readonly LiveBoardAircraftRecord[]> {
  const ctx = createMockExecutionContext();
  const res = await workerEntry.fetch(
    new Request(`${APP_ORIGIN}/api/aircraft/board?station=${station}`, {
      headers: { Origin: APP_ORIGIN, "X-DownLock-Crew-Token": crewToken }
    }),
    env,
    ctx
  );
  expect(res.status).toBe(200);
  const data = (await res.json()) as {
    readonly aircraft: readonly LiveBoardAircraftRecord[];
  };
  return data.aircraft;
}

describe("Build Queue #27 — Q27.2 POST /api/aircraft/leave, CrewRoomDO Detach & StationHubDO Ghost-Turn Pruning", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
  });

  it("enforces 400/401/403/429 guards, rejects crew_invite & ?token=, and pins deviceId from auth.payload.deviceId", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const creator = await unlockCrewDevice(env, "dev_creator_real");
    const spectator = await unlockCrewDevice(env, "dev_spectator_real");

    // 1. Disallowed cross-site Origin -> 403
    const badOriginRes = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      { tail: "N8918Q", station: "KDAL", turnId: "turn_sec_1" },
      creator.crewToken,
      { Origin: "https://evil.example.com" }
    );
    expect(badOriginRes.status).toBe(403);

    // 2. ?token= query parameter -> 401 CREW_QUERY_TOKEN_FORBIDDEN
    const queryTokRes = await postJson(
      env,
      ctx,
      `/api/aircraft/leave?token=${encodeURIComponent(creator.crewToken)}`,
      { tail: "N8918Q", station: "KDAL", turnId: "turn_sec_1" }
    );
    expect(queryTokRes.status).toBe(401);
    expect(await queryTokRes.json()).toMatchObject({
      code: "CREW_QUERY_TOKEN_FORBIDDEN"
    });

    // 3. crew_invite token -> 403 CREW_INVITE_NOT_SESSION
    const inviteRes = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      { tail: "N8918Q", station: "KDAL", turnId: "turn_sec_1" },
      creator.inviteToken
    );
    expect(inviteRes.status).toBe(403);
    expect(await inviteRes.json()).toMatchObject({
      code: "CREW_INVITE_NOT_SESSION"
    });

    // 4. Prototype pollution, unknown Zod keys, and cross-station roomId -> 400 / 403
    const protoRes = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      '{"tail":"N8918Q","station":"KDAL","turnId":"turn_1","__proto__":{"x":1}}',
      creator.crewToken
    );
    expect(protoRes.status).toBe(400);

    const unknownKeyRes = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      {
        tail: "N8918Q",
        station: "KDAL",
        turnId: "turn_1",
        unexpectedKey: true
      },
      creator.crewToken
    );
    expect(unknownKeyRes.status).toBe(400);

    const crossStationRes = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      {
        tail: "N8918Q",
        station: "KDAL",
        turnId: "turn_1",
        roomId: "ac:KHOU:N8918Q"
      },
      creator.crewToken
    );
    expect(crossStationRes.status).toBe(403);
    expect(await crossStationRes.json()).toMatchObject({
      code: "CROSS_STATION_FORBIDDEN"
    });

    // 5. Creator opens empty turn; spectator spoofs creator's deviceId in body & header -> MUST NOT prune creator's turn
    const joinRes = await postJson(
      env,
      ctx,
      "/api/aircraft/join",
      {
        station: "KDAL",
        tail: "N8918Q",
        actorName: "SMITH, J.",
        aircraft: { turnId: "turn_spoof_test", tail: "N8918Q", fleet: "737-800" }
      },
      creator.crewToken
    );
    expect(joinRes.status).toBe(200);

    const spoofedLeaveRes = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      {
        tail: "N8918Q",
        station: "KDAL",
        turnId: "turn_spoof_test",
        deviceId: "dev_creator_real",
        callsign: "JONES, M."
      },
      spectator.crewToken,
      { "X-DownLock-Device-Id": "dev_creator_real" }
    );
    expect(spoofedLeaveRes.status).toBe(200);
    expect(await spoofedLeaveRes.json()).toEqual({
      ok: true,
      action: "detached"
    });
    expect(
      (await fetchLiveBoardTails(env, creator.crewToken)).map((r) => r.tail)
    ).toContain("N8918Q");

    // 6. Rate-limit guard (429 after 120 ac-sync calls/min for actorKey)
    let hit429 = false;
    for (let i = 0; i < 125; i += 1) {
      const r = await postJson(
        env,
        ctx,
        "/api/aircraft/leave",
        { tail: "N8918Q", station: "KDAL", turnId: "turn_spoof_test" },
        spectator.crewToken
      );
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });

  it("auto-prunes empty sole-creator GREEN turns off LIVE BOARD without ac_closed broadcast, while keeping multi-peer turns live with opaque mbr_* peer_left_turn", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair =
      TestWebSocketPair;
    const { env, roomsByName } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const creator = await unlockCrewDevice(env, "dev_creator_1");
    const spectator = await unlockCrewDevice(env, "dev_spectator_2");

    // 1. Sole creator opens untouched typo tail N8918Q -> appears on LIVE BOARD -> leaves -> pruned_empty_turn
    await postJson(
      env,
      ctx,
      "/api/aircraft/join",
      {
        station: "KDAL",
        tail: "N8918Q",
        actorName: "SMITH, J.",
        aircraft: { turnId: "turn_typo_1", tail: "N8918Q", fleet: "737-800" }
      },
      creator.crewToken
    );
    await ctx.flushWaitUntil();
    expect(
      (await fetchLiveBoardTails(env, creator.crewToken)).map((r) => r.tail)
    ).toContain("N8918Q");

    const pruneRes = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      { tail: "N8918Q", station: "KDAL", turnId: "turn_typo_1" },
      creator.crewToken
    );
    await ctx.flushWaitUntil();
    expect(pruneRes.status).toBe(200);
    expect(await pruneRes.json()).toEqual({
      ok: true,
      action: "pruned_empty_turn"
    });
    expect(
      (await fetchLiveBoardTails(env, creator.crewToken)).map((r) => r.tail)
    ).not.toContain("N8918Q");

    // 2. Creator opens N737SW with live WebSocket, spectator joins & leaves -> detached + opaque peer_left_turn
    await postJson(
      env,
      ctx,
      "/api/aircraft/join",
      {
        station: "KDAL",
        tail: "N737SW",
        actorName: "SMITH, J.",
        aircraft: { turnId: "turn_shared_1", tail: "N737SW", fleet: "737-800" }
      },
      creator.crewToken
    );

    const ticketRes = await postJson(
      env,
      ctx,
      "/api/room/ws-ticket",
      {
        station: "KDAL",
        roomId: "ac:KDAL:N737SW",
        clientId: "cli_creator",
        name: "SMITH, J.",
        inView: true
      },
      creator.crewToken
    );
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    const wsRes = await workerEntry.fetch(
      new Request(
        `${APP_ORIGIN}/api/room/ws?station=KDAL&roomId=ac:KDAL:N737SW&ticket=${encodeURIComponent(ticket)}`,
        { headers: { Origin: APP_ORIGIN, Upgrade: "websocket" } }
      ),
      env,
      ctx
    );
    expect(wsRes.status).toBe(101);
    const sharedRoom = roomsByName.get(`ac:${creator.groupId}:KDAL:N737SW`)!;
    const creatorServerSock = sharedRoom.inspect.getSockets()[0]!;

    await postJson(
      env,
      ctx,
      "/api/aircraft/join",
      {
        station: "KDAL",
        tail: "N737SW",
        actorName: "JONES, M.",
        aircraft: { turnId: "turn_shared_1", tail: "N737SW", fleet: "737-800" }
      },
      spectator.crewToken
    );

    const specLeaveRes = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      { tail: "N737SW", station: "KDAL", turnId: "turn_shared_1" },
      spectator.crewToken
    );
    await ctx.flushWaitUntil();
    expect(await specLeaveRes.json()).toEqual({
      ok: true,
      action: "detached"
    });
    expect(
      (await fetchLiveBoardTails(env, creator.crewToken)).map((r) => r.tail)
    ).toContain("N737SW");

    const parsedFrames = creatorServerSock.sentMessages.map(
      (raw) => JSON.parse(raw) as Record<string, unknown>
    );
    const peerLeftFrame = parsedFrames.find(
      (f) => f.type === "peer_left_turn"
    );
    expect(peerLeftFrame).toBeDefined();
    expect(String(peerLeftFrame!.memberId)).toMatch(/^mbr_[0-9a-f]{16}$/);
    expect(JSON.stringify(peerLeftFrame)).not.toContain("dev_spectator_2");
    expect(parsedFrames.some((f) => f.type === "ac_closed")).toBe(false);
  });

  it("never prunes turns with open LOTO, open Cowls, OTS/HELP status, or Shift Chat, handles stale turnId as noop_stale, guards StationHubDO /aircraft-remove, and re-attaches cleanly via GET /api/aircraft/sync", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair =
      TestWebSocketPair;
    const { env, hubsByName, roomsByName } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const mech = await unlockCrewDevice(env, "dev_solo_mech");

    const cases: {
      readonly tail: string;
      readonly turnId: string;
      readonly patch: Record<string, unknown>;
      readonly addChat?: boolean;
    }[] = [
      {
        tail: "N101AA",
        turnId: "turn_loto",
        patch: {
          turnId: "turn_loto",
          loto: [
            {
              id: "l1",
              type: "cb",
              location: "P18-2 B5",
              description: "WX RADAR",
              done: false,
              createdAt: Date.now()
            }
          ]
        }
      },
      {
        tail: "N202BB",
        turnId: "turn_cowl",
        patch: {
          turnId: "turn_cowl",
          cowlDoorStates: { eng_1_fan: "open" }
        }
      },
      {
        tail: "N303CC",
        turnId: "turn_ots",
        patch: {
          turnId: "turn_ots",
          boardStatus: "OTS",
          statusReason: "IDG FAULT"
        }
      },
      {
        tail: "N404DD",
        turnId: "turn_help",
        patch: {
          turnId: "turn_help",
          boardStatus: "HELP",
          statusReason: "NEED TORQUE WRENCH"
        }
      },
      {
        tail: "N505EE",
        turnId: "turn_chat",
        patch: { turnId: "turn_chat" },
        addChat: true
      }
    ];

    for (const c of cases) {
      await postJson(
        env,
        ctx,
        "/api/aircraft/join",
        {
          station: "KDAL",
          tail: c.tail,
          actorName: "SMITH, J.",
          aircraft: { tail: c.tail, fleet: "737-800", ...c.patch }
        },
        mech.crewToken
      );

      if (c.addChat) {
        const tRes = await postJson(
          env,
          ctx,
          "/api/room/ws-ticket",
          {
            station: "KDAL",
            roomId: `ac:KDAL:${c.tail}`,
            clientId: "cli_chat",
            name: "SMITH, J.",
            inView: true
          },
          mech.crewToken
        );
        const { ticket } = (await tRes.json()) as { ticket: string };
        await workerEntry.fetch(
          new Request(
            `${APP_ORIGIN}/api/room/ws?station=KDAL&roomId=ac:KDAL:${c.tail}&ticket=${encodeURIComponent(ticket)}`,
            { headers: { Origin: APP_ORIGIN, Upgrade: "websocket" } }
          ),
          env,
          ctx
        );
        const room = roomsByName.get(`ac:${mech.groupId}:KDAL:${c.tail}`)!;
        const serverSock = room.inspect.state.getWebSockets()[0]!;
        await room.do.webSocketMessage(
          serverSock,
          JSON.stringify({ type: "chat", text: "STARTING BORESCOPE SETUP" })
        );
        await room.do.webSocketClose(serverSock);
      }

      const leaveRes = await postJson(
        env,
        ctx,
        "/api/aircraft/leave",
        { tail: c.tail, station: "KDAL", turnId: c.turnId },
        mech.crewToken
      );
      await ctx.flushWaitUntil();
      expect(await leaveRes.json(), `case ${c.tail}`).toEqual({
        ok: true,
        action: "detached"
      });
    }

    const boardTails = (await fetchLiveBoardTails(env, mech.crewToken)).map(
      (r) => r.tail
    );
    for (const c of cases) {
      expect(boardTails).toContain(c.tail);
    }

    // Re-attach Invariant: GET /api/aircraft/sync hydrates live turnId + open items and re-adds caller to turnParticipants
    const syncRes = await workerEntry.fetch(
      new Request(`${APP_ORIGIN}/api/aircraft/sync?station=KDAL&tail=N202BB`, {
        headers: { Origin: APP_ORIGIN, "X-DownLock-Crew-Token": mech.crewToken }
      }),
      env,
      ctx
    );
    expect(syncRes.status).toBe(200);
    const syncedData = (await syncRes.json()) as {
      aircraft: {
        turnId: string;
        cowlDoorStates: Record<string, string>;
        turnParticipants: string[];
      };
    };
    expect(syncedData.aircraft.turnId).toBe("turn_cowl");
    expect(syncedData.aircraft.cowlDoorStates.eng_1_fan).toBe("open");
    expect(syncedData.aircraft.turnParticipants).toContain("dev_solo_mech");

    // Stale turnId on /api/aircraft/leave -> noop_stale (live turn untouched)
    const staleLeave = await postJson(
      env,
      ctx,
      "/api/aircraft/leave",
      { tail: "N202BB", station: "KDAL", turnId: "turn_old_stale" },
      mech.crewToken
    );
    expect(await staleLeave.json()).toEqual({
      ok: true,
      action: "noop_stale"
    });

    // Direct StationHubDO /aircraft-remove rejects mismatched station and mismatched turnId
    const hub = hubsByName.get(`hub:${mech.groupId}:KDAL`)!;
    const badStationRemove = await hub.fetch(
      new Request("https://internal/aircraft-remove", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Expected-Tail": "N202BB",
          "X-Internal-Expected-Station": "KDAL"
        },
        body: JSON.stringify({
          tail: "N202BB",
          station: "KHOU",
          turnId: "turn_cowl"
        })
      })
    );
    expect(badStationRemove.status).toBe(400);

    const staleHubRemove = await hub.fetch(
      new Request("https://internal/aircraft-remove", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Expected-Tail": "N202BB",
          "X-Internal-Expected-Station": "KDAL"
        },
        body: JSON.stringify({
          tail: "N202BB",
          station: "KDAL",
          turnId: "turn_wrong"
        })
      })
    );
    expect(staleHubRemove.status).toBe(200);
    expect(await staleHubRemove.json()).toMatchObject({
      ok: true,
      ignoredStaleTurn: true
    });
    expect(
      (await fetchLiveBoardTails(env, mech.crewToken)).map((r) => r.tail)
    ).toContain("N202BB");
  });
});
