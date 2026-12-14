import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  TEST_CREW_CODE,
  createStatefulWorkerEnv,
  installMockCloudflareEdgeCache,
  type MockEdgeCacheHandle
} from "./test-do-harness";
import { LIVE_BOARD_INACTIVITY_MS, type WorkerEnv } from "./types";

async function callWorker(
  env: WorkerEnv,
  path: string,
  options?: {
    method?: string;
    body?: unknown;
    crewToken?: string;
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

async function unlockCrewDevice(
  env: WorkerEnv,
  deviceId: string
): Promise<string> {
  const res = await callWorker(env, "/api/crew/unlock", {
    method: "POST",
    body: { inviteCode: TEST_CREW_CODE, deviceId }
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { crewToken: string };
  return data.crewToken;
}

describe("Build Queue #15 — CrewRoomDO Timers, Passive Attribution Sanitization & Negative Guards", () => {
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

  it("Q15.1 & Q15.2: syncs & sanitizes timers[] (5-cap, sorted endsAt), preserves { openedBy, updatedBy, updatedAt } + legacy zero-updatedAt items, bumps LIVE BOARD lastActionAt on add/delete, and clears timers on closeout", async () => {
    let fakeNow = Date.UTC(2026, 11, 8, 4, 0, 0);
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    edgeCacheMock = installMockCloudflareEdgeCache(() => fakeNow);
    const { env } = await createStatefulWorkerEnv();

    const tokenSmith = await unlockCrewDevice(env, "dev_smith_15");
    const tokenJones = await unlockCrewDevice(env, "dev_jones_15");

    // 1. Smith joins N737SW with 6 timers (capped to 5 & sorted) + attributed LOTO/Cowls/Notes + 1 legacy LOTO missing updatedAt
    const sixTimers = [6, 5, 4, 3, 2, 1].map((idx) => ({
      id: `tmr_${idx}`,
      label: `  cure timer ${idx}  `,
      endsAt: fakeNow + idx * 600_000,
      durationSec: idx * 600,
      createdBy: "smith j..."
    }));

    const joinRes = await callWorker(env, "/api/aircraft/join", {
      method: "POST",
      crewToken: tokenSmith,
      deviceId: "dev_smith_15",
      body: {
        roomId: "ac:KDAL:N737SW",
        station: "KDAL",
        tail: "N737SW",
        actorName: "SMITH J.",
        deviceId: "dev_smith_15",
        aircraft: {
          turnId: "turn_q15_1",
          tail: "N737SW",
          stationIcao: "KDAL",
          fleet: "737-800",
          timers: sixTimers,
          cowlDoorStates: { eng1_fan_core: "open" },
          cowlDoorMeta: {
            eng1_fan_core: {
              openedBy: "smith j.",
              updatedBy: "smith j.",
              updatedAt: fakeNow
            }
          },
          loto: [
            {
              id: "loto_new",
              type: "cb",
              location: "P18-2 B5",
              description: "WX RADAR",
              custom: {},
              done: false,
              pulledBy: "SMITH J.",
              verifiedBy: "",
              createdAt: fakeNow,
              openedBy: "smith j.",
              updatedBy: "smith j.",
              updatedAt: fakeNow
            },
            {
              id: "loto_legacy",
              type: "pin",
              location: "NOSE GEAR",
              description: "LEGACY PIN",
              custom: {},
              done: false,
              pulledBy: "LEGACY",
              verifiedBy: "",
              createdAt: fakeNow - 50_000,
              updatedAt: 0
            }
          ],
          notes: [
            {
              id: "note_1",
              text: "B2 SEALANT ON #1 PYLON",
              done: false,
              by: "SMITH J.",
              doneBy: "",
              createdAt: fakeNow,
              doneAt: 0,
              openedBy: "smith j.",
              updatedBy: "smith j.",
              updatedAt: fakeNow
            }
          ]
        }
      }
    });
    expect(joinRes.status).toBe(200);
    const joinedData = (await joinRes.json()) as {
      aircraft: {
        timers: { id: string; label: string; createdBy: string }[];
        cowlDoorMeta: Record<string, { openedBy?: string; updatedBy?: string; updatedAt?: number }>;
        loto: Record<string, unknown>[];
        notes: Record<string, unknown>[];
      };
    };

    expect(joinedData.aircraft.timers).toHaveLength(5);
    expect(joinedData.aircraft.timers.map((t) => t.id)).toEqual([
      "tmr_1",
      "tmr_2",
      "tmr_3",
      "tmr_4",
      "tmr_5"
    ]);
    expect(joinedData.aircraft.timers[0]?.createdBy).toBe("SMITH J");
    expect(joinedData.aircraft.cowlDoorMeta.eng1_fan_core).toEqual({
      openedBy: "SMITH J",
      updatedBy: "SMITH J",
      updatedAt: fakeNow
    });

    // Legacy item with updatedAt: 0 must NOT carry a bogus 0 / 1970 updatedAt
    const legacyStored = joinedData.aircraft.loto.find((l) => l.id === "loto_legacy")!;
    expect(legacyStored.updatedAt).toBeUndefined();

    // 2. Advance 6 hours + 5 minutes (past LIVE_BOARD_INACTIVITY_MS) -> committed timer delete by Jones bumps lastActionAt & restores tail to LIVE BOARD
    fakeNow += LIVE_BOARD_INACTIVITY_MS + 5 * 60_000;

    const prunedBoardRes = await callWorker(
      env,
      "/api/aircraft/board?station=KDAL",
      { crewToken: tokenJones, deviceId: "dev_jones_15" }
    );
    const prunedBoard = (await prunedBoardRes.json()) as { aircraft: unknown[] };
    expect(prunedBoard.aircraft).toHaveLength(0);

    const updateRes = await callWorker(env, "/api/aircraft/update", {
      method: "POST",
      crewToken: tokenJones,
      deviceId: "dev_jones_15",
      body: {
        roomId: "ac:KDAL:N737SW",
        station: "KDAL",
        tail: "N737SW",
        actorName: "JONES M.",
        deviceId: "dev_jones_15",
        bumpAction: true,
        patch: {
          turnId: "turn_q15_1",
          timers: joinedData.aircraft.timers.slice(1),
          loto: joinedData.aircraft.loto.map((item) => ({
            ...item,
            done: true,
            verifiedBy: "JONES M.",
            updatedAt: fakeNow
          })),
          cowlDoorStates: { eng1_fan_core: "latched" },
          cowlDoorMeta: {
            eng1_fan_core: {
              openedBy: "SMITH J",
              updatedBy: "JONES M.",
              updatedAt: fakeNow
            }
          }
        }
      }
    });
    expect(updateRes.status).toBe(200);
    const updatedData = (await updateRes.json()) as {
      aircraft: {
        timers: { id: string }[];
        lastActionAt: number;
        cowlDoorMeta: Record<string, { openedBy?: string; updatedBy?: string; updatedAt?: number }>;
      };
    };
    expect(updatedData.aircraft.timers).toHaveLength(4);
    expect(updatedData.aircraft.lastActionAt).toBe(fakeNow);
    expect(updatedData.aircraft.cowlDoorMeta.eng1_fan_core).toEqual({
      openedBy: "SMITH J",
      updatedBy: "JONES M",
      updatedAt: fakeNow
    });

    const restoredBoardRes = await callWorker(
      env,
      "/api/aircraft/board?station=KDAL",
      { crewToken: tokenJones, deviceId: "dev_jones_15" }
    );
    const restoredBoard = (await restoredBoardRes.json()) as {
      aircraft: { tail: string }[];
    };
    expect(restoredBoard.aircraft.map((a) => a.tail)).toEqual(["N737SW"]);

    // 3. Closeout clears timers[] on CrewRoomDO
    const closeRes = await callWorker(env, "/api/aircraft/close", {
      method: "POST",
      crewToken: tokenJones,
      deviceId: "dev_jones_15",
      body: {
        roomId: "ac:KDAL:N737SW",
        station: "KDAL",
        tail: "N737SW",
        turnId: "turn_q15_1",
        actorName: "JONES M",
        deviceId: "dev_jones_15"
      }
    });
    expect(closeRes.status).toBe(200);
    const closedPayload = (await closeRes.json()) as {
      aircraft: { closed: boolean; timers: unknown[] };
    };
    expect(closedPayload.aircraft.closed).toBe(true);
    expect(closedPayload.aircraft.timers).toEqual([]);
  });

  it("enforces negative 400 / 401 / 403 / 429 security guards on /api/aircraft/update", async () => {
    const { env } = await createStatefulWorkerEnv();
    const token = await unlockCrewDevice(env, "dev_sec_15");

    // 403 Bad Origin
    const badOrigin = await callWorker(env, "/api/aircraft/update", {
      method: "POST",
      origin: "https://evil.example.com",
      crewToken: token,
      body: { station: "KDAL", tail: "N737SW" }
    });
    expect(badOrigin.status).toBe(403);

    // 401 Missing Crew Token
    const noAuth = await callWorker(env, "/api/aircraft/update", {
      method: "POST",
      body: { station: "KDAL", tail: "N737SW" }
    });
    expect(noAuth.status).toBe(401);

    // 400 Invalid Station / Tail
    const badParams = await callWorker(env, "/api/aircraft/update", {
      method: "POST",
      crewToken: token,
      deviceId: "dev_sec_15",
      body: { station: "X", tail: "" }
    });
    expect(badParams.status).toBe(400);

    // 403 Cross-Station roomId spoofing
    const crossStation = await callWorker(env, "/api/aircraft/update", {
      method: "POST",
      crewToken: token,
      deviceId: "dev_sec_15",
      body: {
        roomId: "ac:KMDW:N737SW",
        station: "KDAL",
        tail: "N737SW",
        patch: { timers: [] }
      }
    });
    expect(crossStation.status).toBe(403);

    // 429 NAT-safe deviceId rate limit (120 req/min on ac-sync bucket)
    const floodToken = await unlockCrewDevice(env, "dev_flood_15");
    let hit429 = false;
    for (let i = 0; i < 125; i += 1) {
      const res = await callWorker(env, "/api/aircraft/sync?station=KDAL&tail=N737SW", {
        crewToken: floodToken
      });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });
});
