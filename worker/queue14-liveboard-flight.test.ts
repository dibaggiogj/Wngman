import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearEdgeRateLimitsForTests,
  computeTotpCode
} from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  MockHibernatingSocket,
  TEST_CREW_CODE,
  TEST_TOTP_BASE32,
  createStatefulWorkerEnv,
  installMockCloudflareEdgeCache,
  type MockEdgeCacheHandle
} from "./test-do-harness";
import {
  LIVE_BOARD_INACTIVITY_MS,
  buildLiveBoardEdgeCacheUrl,
  type AdminCrewGroupRecord,
  type LiveBoardAircraftRecord,
  type WorkerEnv
} from "./types";

async function callWorker(
  env: WorkerEnv,
  path: string,
  options?: {
    method?: string;
    body?: unknown;
    crewToken?: string;
    adminToken?: string;
    deviceId?: string;
    ip?: string;
    origin?: string;
  }
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options?.crewToken) {
    headers["X-DownLock-Crew-Token"] = options.crewToken;
  }
  if (options?.adminToken) {
    headers["X-DownLock-Admin-Token"] = options.adminToken;
  }
  if (options?.deviceId) {
    headers["X-DownLock-Device-Id"] = options.deviceId;
  }
  if (options?.ip) {
    headers["CF-Connecting-IP"] = options.ip;
  }
  if (options?.origin) {
    headers["Origin"] = options.origin;
  }
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>): void => {
      pending.push(p);
    },
    passThroughOnException: (): void => {},
    props: {}
  } as unknown as ExecutionContext;

  const res = await workerEntry.fetch(
    new Request(`https://downlockhud.app${path}`, {
      method: options?.method ?? "GET",
      headers,
      ...(options?.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {})
    }),
    env,
    ctx
  );
  if (pending.length > 0) {
    await Promise.allSettled(pending);
  }
  return res;
}

async function loginOwnerAdmin(env: WorkerEnv): Promise<string> {
  const validTotp = await computeTotpCode(
    TEST_TOTP_BASE32,
    Math.floor(Date.now() / 30_000)
  );
  const res = await callWorker(env, "/api/admin/login", {
    method: "POST",
    body: {
      email: "swamechwn@gmail.com",
      password: "StrongLastPass!2026",
      totpCode: validTotp
    }
  });
  return ((await res.json()) as { adminToken: string }).adminToken;
}

async function unlockSessionToken(
  env: WorkerEnv,
  qrPayload: string,
  deviceId: string
): Promise<string> {
  const res = await callWorker(env, "/api/crew/unlock", {
    method: "POST",
    body: { qrPayload, deviceId }
  });
  return ((await res.json()) as { crewToken: string }).crewToken;
}

describe("Build Queue #14 — StationHubDO LIVE BOARD Rollup, 3s Edge Cache & 6h Edit-Only Prune", () => {
  let edgeCacheMock: MockEdgeCacheHandle | null = null;

  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  afterEach(() => {
    edgeCacheMock?.restore();
    edgeCacheMock = null;
    vi.restoreAllMocks();
  });

  it("Q14.1: enforces 400/401/403/429 guards, multi-group KDAL isolation, grace token access, and proxy-safe 3s Edge Cache headers", async () => {
    let fakeNow = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    edgeCacheMock = installMockCloudflareEdgeCache(() => fakeNow);

    const { env, stats } = await createStatefulWorkerEnv();
    const adminToken = await loginOwnerAdmin(env);

    // 1. Negative Origin (403), missing token (401), forged token (403), invalid station (400)
    const badOrigin = await callWorker(env, "/api/aircraft/board?station=KDAL", {
      origin: "https://attacker.example.com"
    });
    expect(badOrigin.status).toBe(403);

    const unauth = await callWorker(env, "/api/aircraft/board?station=KDAL");
    expect(unauth.status).toBe(401);

    const forged = await callWorker(env, "/api/aircraft/board?station=KDAL", {
      crewToken: "dl_forged.invalid"
    });
    expect(forged.status).toBe(403);

    // Create Group A & Group B at KDAL
    const gARes = await callWorker(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken,
      body: { label: "CARRIER ALPHA", graceDays: 7 }
    });
    const groupA = (
      (await gARes.json()) as {
        group: AdminCrewGroupRecord & { crewToken: string };
      }
    ).group;

    const gBRes = await callWorker(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken,
      body: { label: "CARRIER BRAVO", graceDays: 7 }
    });
    const groupB = (
      (await gBRes.json()) as {
        group: AdminCrewGroupRecord & { crewToken: string };
      }
    ).group;

    const tokAV1 = await unlockSessionToken(env, groupA.crewToken, "dev_grace_a");
    const tokAV1Second = await unlockSessionToken(env, groupA.crewToken, "dev_a2");
    const tokBV1 = await unlockSessionToken(env, groupB.crewToken, "dev_b1");
    const tokBSpam1 = await unlockSessionToken(env, groupB.crewToken, "dev_spam_1");
    const tokBClean2 = await unlockSessionToken(env, groupB.crewToken, "dev_clean_2");

    const badStation = await callWorker(env, "/api/aircraft/board?station=X", {
      crewToken: tokAV1
    });
    expect(badStation.status).toBe(400);

    // Group A adds N702WN (HGR, OTS • PARTS) & N1004WN (LINE, HELP • TUG / GSE) at KDAL
    await callWorker(env, "/api/aircraft/join", {
      method: "POST",
      crewToken: tokAV1,
      body: {
        station: "KDAL",
        tail: "N702WN",
        actorName: "BROWN J.",
        deviceId: "dev_a1",
        aircraft: {
          tail: "N702WN",
          turnId: "turn_702",
          stationIcao: "KDAL",
          fleet: "737-700",
          area: "HGR",
          boardStatus: "OTS",
          statusReason: "PARTS",
          statusUpdatedBy: "BROWN J",
          statusUpdatedAt: fakeNow,
          gate: "HGR2",
          lastActionAt: fakeNow
        }
      }
    });

    await callWorker(env, "/api/aircraft/join", {
      method: "POST",
      crewToken: tokAV1Second,
      body: {
        station: "KDAL",
        tail: "N1004WN",
        actorName: "JONES M.",
        deviceId: "dev_a2",
        aircraft: {
          tail: "N1004WN",
          turnId: "turn_1004",
          stationIcao: "KDAL",
          fleet: "737-800",
          area: "LINE",
          boardStatus: "HELP",
          statusReason: "TUG / GSE",
          gate: "C14",
          eta: "18:40",
          lastActionAt: fakeNow
        }
      }
    });

    // Rotate Group A with 7-day grace -> tokAV1 becomes an in-window graceVersion token
    const rotARes = await callWorker(
      env,
      `/api/admin/crew-groups/${groupA.groupId}/rotate`,
      { method: "POST", adminToken, body: { graceDays: 7 } }
    );
    const groupAV2 = (
      (await rotARes.json()) as {
        group: AdminCrewGroupRecord & { crewToken: string };
      }
    ).group;
    const tokAV2 = await unlockSessionToken(env, groupAV2.crewToken, "dev_a1");

    // 2. Read LIVE BOARD with active v2 token -> hits StationHubDO once & populates 3s synthetic cache
    stats.hubLiveBoardReads = 0;
    const boardA1 = await callWorker(env, "/api/aircraft/board?station=KDAL", {
      crewToken: tokAV2,
      deviceId: "dev_a1"
    });
    expect(boardA1.status).toBe(200);
    // Client HTTP response MUST be private, no-store (never cached by shared airport proxy)
    expect(boardA1.headers.get("Cache-Control")).toBe("private, no-store");

    // Synthetic internal edge cache entry MUST carry public, max-age=3 keyed to Group A + KDAL
    const cacheUrlA = buildLiveBoardEdgeCacheUrl(groupA.groupId, "KDAL");
    expect(edgeCacheMock.entries.get(cacheUrlA)?.headers["cache-control"]).toBe(
      "public, max-age=3"
    );

    const jsonA1 = (await boardA1.json()) as {
      aircraft: LiveBoardAircraftRecord[];
      isGrace: boolean;
      cached: boolean;
    };
    expect(jsonA1.isGrace).toBe(false);
    expect(jsonA1.cached).toBe(false);
    expect(jsonA1.aircraft).toHaveLength(2);
    expect(stats.hubLiveBoardReads).toBe(1);

    // 3. In-window graceVersion token (tokAV1) reads within 3s -> served from 3s Edge Cache with caller's isGrace: true!
    fakeNow += 1_500;
    const boardAGrace = await callWorker(
      env,
      "/api/aircraft/board?station=KDAL",
      { crewToken: tokAV1, deviceId: "dev_grace_a" }
    );
    expect(boardAGrace.status).toBe(200);
    expect(boardAGrace.headers.get("Cache-Control")).toBe("private, no-store");
    const jsonAGrace = (await boardAGrace.json()) as {
      aircraft: LiveBoardAircraftRecord[];
      isGrace: boolean;
      cached: boolean;
    };
    expect(jsonAGrace.cached).toBe(true);
    expect(jsonAGrace.isGrace).toBe(true);
    expect(jsonAGrace.aircraft).toHaveLength(2);
    expect(stats.hubLiveBoardReads).toBe(1);

    // 4. Group B at the exact same airport (KDAL) sees ZERO of Group A's aircraft
    const boardB = await callWorker(env, "/api/aircraft/board?station=KDAL", {
      crewToken: tokBV1,
      deviceId: "dev_b1"
    });
    expect(boardB.status).toBe(200);
    const jsonB = (await boardB.json()) as {
      aircraft: LiveBoardAircraftRecord[];
    };
    expect(jsonB.aircraft).toEqual([]);

    // 5. After >3s, Group A cache expires and re-reads StationHubDO (2 Group A reads + 1 Group B read = 3 total)
    fakeNow += 2_000;
    await callWorker(env, "/api/aircraft/board?station=KDAL", {
      crewToken: tokAV2,
      deviceId: "dev_a1"
    });
    expect(stats.hubLiveBoardReads).toBe(3);

    await callWorker(
      env,
      `/api/admin/crew-groups/${groupA.groupId}/end-grace`,
      { method: "POST", adminToken }
    );
    const revokedGrace = await callWorker(
      env,
      "/api/aircraft/board?station=KDAL",
      { crewToken: tokAV1, deviceId: "dev_grace_a" }
    );
    expect(revokedGrace.status).toBe(403);

    // 6. NAT-safe rate limit (> 180/min per groupId:deviceId returns 429 without blocking sibling device on same IP)
    let hit429 = false;
    for (let i = 0; i < 185; i++) {
      const r = await callWorker(env, "/api/aircraft/board?station=KDAL", {
        crewToken: tokBSpam1,
        deviceId: "dev_spam_1",
        ip: "198.51.100.50"
      });
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    const siblingOnSameIp = await callWorker(
      env,
      "/api/aircraft/board?station=KDAL",
      {
        crewToken: tokBClean2,
        deviceId: "dev_clean_2",
        ip: "198.51.100.50"
      }
    );
    expect(siblingOnSameIp.status).toBe(200);
  });

  it("Q14.1: enforces unified 6-hour edit-only inactivity auto-prune (passive sync/heartbeat never bumps freshness; real edit or chat restores; closeout removes immediately)", async () => {
    let fakeNow = 1_780_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    edgeCacheMock = installMockCloudflareEdgeCache(() => fakeNow);

    const { env, roomsByName } = await createStatefulWorkerEnv();
    const unlockRes = await callWorker(env, "/api/crew/unlock", {
      method: "POST",
      body: { inviteCode: TEST_CREW_CODE, deviceId: "dev_mech_1" }
    });
    const { crewToken, groupId } = (await unlockRes.json()) as {
      crewToken: string;
      groupId: string;
    };

    // T = 0h: Mechanic 1 adds N8712L on LINE
    await callWorker(env, "/api/aircraft/join", {
      method: "POST",
      crewToken,
      body: {
        station: "KDAL",
        tail: "N8712L",
        actorName: "SMITH J.",
        deviceId: "dev_mech_1",
        aircraft: {
          tail: "N8712L",
          turnId: "turn_1",
          stationIcao: "KDAL",
          fleet: "737-800",
          area: "LINE",
          boardStatus: "GREEN",
          lastActionAt: fakeNow
        }
      }
    });

    // T = +3h: Passive /sync, second mechanic /join, and WebSocket ping/view_state/voice_state occur
    fakeNow += 3 * 60 * 60 * 1000;
    await callWorker(env, "/api/aircraft/sync?station=KDAL&tail=N8712L", {
      crewToken,
      deviceId: "dev_mech_1"
    });
    const unlockPeer2Res = await callWorker(env, "/api/crew/unlock", {
      method: "POST",
      body: { inviteCode: TEST_CREW_CODE, deviceId: "dev_mech_2" }
    });
    const { crewToken: crewToken2 } = (await unlockPeer2Res.json()) as {
      crewToken: string;
    };

    const joinPeerRes = await callWorker(env, "/api/aircraft/join", {
      method: "POST",
      crewToken: crewToken2,
      body: {
        station: "KDAL",
        tail: "N8712L",
        actorName: "JONES M.",
        deviceId: "dev_mech_2",
        aircraft: {
          tail: "N8712L",
          turnId: "turn_1",
          stationIcao: "KDAL",
          lastActionAt: fakeNow
        }
      }
    });
    const peerAc = (
      (await joinPeerRes.json()) as { aircraft: { lastActionAt: number } }
    ).aircraft;
    // Existing turn's lastActionAt MUST still equal T = 0h (not T = +3h)!
    expect(peerAc.lastActionAt).toBe(1_780_000_000_000);

    // Simulate WebSocket ping, view_state, and voice_state on CrewRoomDO
    const roomEntry = roomsByName.get(`ac:${groupId}:KDAL:N8712L`)!;
    const mockWs = new MockHibernatingSocket();
    mockWs.serializeAttachment({
      groupId,
      tokenVersion: 1,
      roomId: "ac:KDAL:N8712L",
      station: "KDAL",
      clientId: "cli_1",
      deviceId: "dev_mech_1",
      name: "SMITH J",
      inView: false,
      superseded: false,
      voiceJoined: false,
      talking: false,
      hotMic: false,
      sfuSessionId: "",
      audioTrackName: ""
    });
    roomEntry.inspect.state.acceptWebSocket(mockWs as unknown as WebSocket);
    await roomEntry.do.webSocketMessage(mockWs as unknown as WebSocket, "ping");
    await roomEntry.do.webSocketMessage(
      mockWs as unknown as WebSocket,
      JSON.stringify({ type: "view_state", inView: true })
    );
    await roomEntry.do.webSocketMessage(
      mockWs as unknown as WebSocket,
      JSON.stringify({ type: "voice_state", voiceJoined: true })
    );

    // At T = +5h59m, N8712L is still visible on LIVE BOARD with both crew names
    fakeNow = 1_780_000_000_000 + LIVE_BOARD_INACTIVITY_MS - 60_000;
    const boardAt5h59 = (await (
      await callWorker(env, "/api/aircraft/board?station=KDAL", { crewToken })
    ).json()) as { aircraft: LiveBoardAircraftRecord[] };
    expect(boardAt5h59.aircraft).toHaveLength(1);
    expect(boardAt5h59.aircraft[0]?.crewNames).toEqual(["SMITH J", "JONES M"]);
    expect(boardAt5h59.aircraft[0]?.crewCount).toBe(2);

    // At T = +6h01m (even though passive /join & WS activity happened at +3h!), N8712L auto-prunes!
    fakeNow = 1_780_000_000_000 + LIVE_BOARD_INACTIVITY_MS + 60_000;
    const boardAt6h01 = (await (
      await callWorker(env, "/api/aircraft/board?station=KDAL", { crewToken })
    ).json()) as { aircraft: LiveBoardAircraftRecord[] };
    expect(boardAt6h01.aircraft).toEqual([]);

    // Real mechanic edit (toggling LINE -> HGR & HELP • AVIONICS) bumps lastActionAt and immediately restores N8712L!
    await callWorker(env, "/api/aircraft/update", {
      method: "POST",
      crewToken,
      body: {
        station: "KDAL",
        tail: "N8712L",
        actorName: "JONES M.",
        deviceId: "dev_mech_2",
        bumpAction: true,
        patch: {
          turnId: "turn_1",
          area: "HGR",
          boardStatus: "HELP",
          statusReason: "AVIONICS"
        }
      }
    });

    const restoredBoard = (await (
      await callWorker(env, "/api/aircraft/board?station=KDAL", { crewToken })
    ).json()) as { aircraft: LiveBoardAircraftRecord[] };
    expect(restoredBoard.aircraft).toHaveLength(1);
    expect(restoredBoard.aircraft[0]).toMatchObject({
      tail: "N8712L",
      area: "HGR",
      status: "HELP",
      statusReason: "AVIONICS",
      statusUpdatedBy: "JONES M",
      lastActionAt: fakeNow
    });

    // Advance +5h, then send an aircraft room chat -> refreshes lastActionAt so it stays alive past the old +6h mark
    fakeNow += 5 * 60 * 60 * 1000;
    await roomEntry.do.webSocketMessage(
      mockWs as unknown as WebSocket,
      JSON.stringify({ type: "chat", text: " waiting on avionics box " })
    );
    fakeNow += 2 * 60 * 60 * 1000;
    const stillAliveAfterChat = (await (
      await callWorker(env, "/api/aircraft/board?station=KDAL", { crewToken })
    ).json()) as { aircraft: LiveBoardAircraftRecord[] };
    expect(stillAliveAfterChat.aircraft).toHaveLength(1);

    // Closeout removes N8712L from LIVE BOARD immediately
    await callWorker(env, "/api/aircraft/close", {
      method: "POST",
      crewToken,
      body: {
        station: "KDAL",
        tail: "N8712L",
        turnId: "turn_1",
        actorName: "SMITH J.",
        deviceId: "dev_mech_1"
      }
    });
    const afterCloseBoard = (await (
      await callWorker(env, "/api/aircraft/board?station=KDAL", { crewToken })
    ).json()) as { aircraft: LiveBoardAircraftRecord[] };
    expect(afterCloseBoard.aircraft).toEqual([]);
  });
});
