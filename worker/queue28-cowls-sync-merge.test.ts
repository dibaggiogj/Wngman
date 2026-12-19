import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  MockHibernatingSocket,
  TEST_CREW_CODE,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./__tests__/helpers/test-do-harness";
import type { WorkerEnv } from "./types";

class TestWebSocketPair {
  public 0: MockHibernatingSocket;
  public 1: MockHibernatingSocket;
  public constructor() {
    this[0] = new MockHibernatingSocket();
    this[1] = new MockHibernatingSocket();
  }
}

async function unlockToken(env: WorkerEnv, deviceId: string): Promise<string> {
  const ctx = createMockExecutionContext();
  const res = await workerEntry.fetch(
    new Request("https://downlockhud.app/api/crew/unlock", {
      method: "POST",
      headers: {
        Origin: "https://downlockhud.app",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ inviteCode: TEST_CREW_CODE, deviceId })
    }),
    env,
    ctx
  );
  const data = (await res.json()) as { crewToken: string };
  return data.crewToken;
}

describe("Build Queue #28 (Q28.1) — CrewRoomDO Per-Key Cowl Merge, opId Sanitization & cowlDoorMeta.etopsSignificant", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
  });

  it("merges concurrent #1 ENG / #2 ENG /update bursts per-key without dropping absent open cowls, clears coupled fan peers via tombstones, and echoes sanitized opId on WS ac_update", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = TestWebSocketPair;
    const baseNow = 1_790_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(baseNow);

    const { env, roomsByName } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const tokenA = await unlockToken(env, "dev_q28_mech_a");
    const tokenB = await unlockToken(env, "dev_q28_mech_b");

    const headersA = {
      Origin: "https://downlockhud.app",
      "Content-Type": "application/json",
      "X-DownLock-Crew-Token": tokenA
    };
    const headersB = {
      Origin: "https://downlockhud.app",
      "Content-Type": "application/json",
      "X-DownLock-Crew-Token": tokenB
    };

    // 1. Join turn on N8918Q with #1 ENG FAN COWLS open and an opId
    const joinRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N8918Q",
          opId: "acop_join_0001",
          actorName: "SMITH J.",
          aircraft: {
            turnId: "turn_q28_1",
            fleet: "737-800",
            cowlDoorStates: { eng_1_fan: "open" },
            cowlDoorMeta: {
              eng_1_fan: {
                openedBy: "SMITH J",
                updatedBy: "SMITH J",
                updatedAt: baseNow - 2_000
              }
            }
          }
        })
      }),
      env,
      ctx
    );
    expect(joinRes.status).toBe(200);
    const joinJson = (await joinRes.json()) as {
      reopened?: boolean;
      aircraft: { cowlDoorStates: Record<string, string> };
    };
    expect(joinJson.reopened).toBe(true);
    expect(joinJson.aircraft.cowlDoorStates).toEqual({ eng_1_fan: "open" });

    // Connect a room WebSocket watcher for Mechanic A to verify ac_update opId echoes
    const ticketRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/ws-ticket", {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          station: "KDAL",
          roomId: "ac:KDAL:N8918Q",
          clientId: "wcli_q28_1",
          name: "SMITH J",
          inView: false
        })
      }),
      env,
      ctx
    );
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    const wsRes = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/room/ws?station=KDAL&roomId=ac:KDAL:N8918Q&ticket=${encodeURIComponent(ticket)}`,
        { headers: { Origin: "https://downlockhud.app", Upgrade: "websocket" } }
      ),
      env,
      ctx
    );
    expect(wsRes.status).toBe(101);
    const roomEntry = Array.from(roomsByName.values()).find(
      (r) => r.inspect.getSockets().length > 0
    );
    expect(roomEntry).toBeDefined();
    const serverSock = roomEntry!.inspect.getSockets()[0]!;

    // 2. Concurrent burst: Peer B opens #2 ENG WITHOUT eng_1_fan in patch.cowlDoorStates (absent key MUST NOT drop #1 ENG!),
    // while Peer A upgrades #1 ENG from eng_1_fan -> eng_1_core with deletedIds.cowls.eng_1_fan tombstone!
    const [resB, resA] = await Promise.all([
      workerEntry.fetch(
        new Request("https://downlockhud.app/api/aircraft/update", {
          method: "POST",
          headers: headersB,
          body: JSON.stringify({
            station: "KDAL",
            tail: "N8918Q",
            opId: "acop_peerb_eng2",
            actorName: "JONES M.",
            patch: {
              turnId: "turn_q28_1",
              cowlDoorStates: { eng_2_fan: "open" },
              cowlDoorMeta: {
                eng_2_fan: {
                  openedBy: "JONES M",
                  updatedBy: "JONES M",
                  updatedAt: baseNow - 1_000
                }
              },
              deletedIds: { loto: [], timers: [], notes: [], cowls: {} }
            }
          })
        }),
        env,
        ctx
      ),
      workerEntry.fetch(
        new Request("https://downlockhud.app/api/aircraft/update", {
          method: "POST",
          headers: headersA,
          body: JSON.stringify({
            station: "KDAL",
            tail: "N8918Q",
            opId: "acop_peera_eng1_core",
            actorName: "SMITH J.",
            patch: {
              turnId: "turn_q28_1",
              cowlDoorStates: { eng_1_core: "open" },
              cowlDoorMeta: {
                eng_1_core: {
                  openedBy: "SMITH J",
                  updatedBy: "SMITH J",
                  updatedAt: baseNow
                }
              },
              deletedIds: {
                loto: [],
                timers: [],
                notes: [],
                cowls: { eng_1_fan: baseNow }
              }
            }
          })
        }),
        env,
        ctx
      )
    ]);

    expect(resB.status).toBe(200);
    expect(resA.status).toBe(200);

    // 3. Stale out-of-order packet trying to re-send old eng_1_fan (updatedAt < tombstone) or untouched eng_2_fan without timestamp MUST NOT lose open states
    const staleRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: headersB,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N8918Q",
          opId: "acop_stale_packet",
          actorName: "JONES M.",
          patch: {
            turnId: "turn_q28_1",
            cowlDoorStates: {
              eng_1_fan: "open",
              eng_2_fan: "untouched"
            },
            cowlDoorMeta: {
              eng_1_fan: {
                openedBy: "SMITH J",
                updatedBy: "SMITH J",
                updatedAt: baseNow - 2_000
              }
            }
          }
        })
      }),
      env,
      ctx
    );
    expect(staleRes.status).toBe(200);
    const finalJson = (await staleRes.json()) as {
      aircraft: {
        cowlDoorStates: Record<string, string>;
        cowlDoorMeta: Record<string, { openedBy?: string; updatedBy?: string; updatedAt?: number }>;
      };
    };

    expect(finalJson.aircraft.cowlDoorStates).toEqual({
      eng_1_core: "open",
      eng_2_fan: "open"
    });
    expect(finalJson.aircraft.cowlDoorMeta.eng_1_core?.openedBy).toBe("SMITH J");
    expect(finalJson.aircraft.cowlDoorMeta.eng_2_fan?.openedBy).toBe("JONES M");

    const wsMessages = serverSock.sentMessages
      .filter((raw) => raw !== "pong")
      .map((raw) => JSON.parse(raw) as Record<string, unknown>);
    const echoedOpIds = wsMessages.filter((m) => m.type === "ac_update").map((m) => m.opId);
    expect(echoedOpIds).toContain("acop_peerb_eng2");
    expect(echoedOpIds).toContain("acop_peera_eng1_core");
    serverSock.close();
  });

  it("syncs cowlDoorMeta.etopsSignificant across peers while open, strips non-boolean values, and auto-clears etopsSignificant on latched or reset", async () => {
    const baseNow = 1_791_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(baseNow);

    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const tokenA = await unlockToken(env, "dev_q28_etops_a");
    const tokenB = await unlockToken(env, "dev_q28_etops_b");

    const headersA = {
      Origin: "https://downlockhud.app",
      "Content-Type": "application/json",
      "X-DownLock-Crew-Token": tokenA
    };
    const headersB = {
      Origin: "https://downlockhud.app",
      "Content-Type": "application/json",
      "X-DownLock-Crew-Token": tokenB
    };

    await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N801ET",
          actorName: "SMITH J.",
          aircraft: {
            turnId: "turn_etops_1",
            fleet: "737-800",
            etops: true,
            cowlDoorStates: { eng_1_core: "open", eng_2_fan: "open" },
            cowlDoorMeta: {
              eng_1_core: {
                openedBy: "SMITH J",
                updatedBy: "SMITH J",
                updatedAt: baseNow,
                etopsSignificant: true
              },
              eng_2_fan: {
                openedBy: "SMITH J",
                updatedBy: "SMITH J",
                updatedAt: baseNow,
                etopsSignificant: "yes_spoofed"
              }
            }
          }
        })
      }),
      env,
      ctx
    );

    // Peer B pulls via GET /api/aircraft/sync -> receives native etopsSignificant: true on eng_1_core only!
    const syncRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/sync?station=KDAL&tail=N801ET", {
        headers: {
          Origin: "https://downlockhud.app",
          "X-DownLock-Crew-Token": tokenB
        }
      }),
      env,
      ctx
    );
    expect(syncRes.status).toBe(200);
    const syncData = (await syncRes.json()) as {
      aircraft: { cowlDoorMeta: Record<string, { etopsSignificant?: boolean }> };
    };
    expect(syncData.aircraft.cowlDoorMeta.eng_1_core?.etopsSignificant).toBe(true);
    expect(syncData.aircraft.cowlDoorMeta.eng_2_fan?.etopsSignificant).toBeUndefined();

    // Latching eng_1_core auto-clears etopsSignificant on CrewRoomDO
    const latchRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: headersB,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N801ET",
          actorName: "JONES M.",
          patch: {
            turnId: "turn_etops_1",
            cowlDoorStates: { eng_1_core: "latched" },
            cowlDoorMeta: {
              eng_1_core: {
                openedBy: "SMITH J",
                updatedBy: "JONES M",
                updatedAt: baseNow + 1_000,
                etopsSignificant: true
              }
            }
          }
        })
      }),
      env,
      ctx
    );
    expect(latchRes.status).toBe(200);
    const latchData = (await latchRes.json()) as {
      aircraft: {
        cowlDoorStates: Record<string, string>;
        cowlDoorMeta: Record<string, { etopsSignificant?: boolean }>;
      };
    };
    expect(latchData.aircraft.cowlDoorStates.eng_1_core).toBe("latched");
    expect(latchData.aircraft.cowlDoorMeta.eng_1_core?.etopsSignificant).toBeUndefined();
  });

  it("enforces negative 400 (malformed/oversize/deviceId-leaking opId), 403 (bad origin / cross-station), and 429 (rate limit) guards", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const myDeviceId = "dev_q28_sec_guard";
    const token = await unlockToken(env, myDeviceId);
    const validHeaders = {
      Origin: "https://downlockhud.app",
      "Content-Type": "application/json",
      "X-DownLock-Crew-Token": token
    };

    // 400: Malformed opId with special characters
    const badCharsRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: validHeaders,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N8918Q",
          opId: "bad<script>op",
          patch: { turnId: "t1" }
        })
      }),
      env,
      ctx
    );
    expect(badCharsRes.status).toBe(400);
    expect(((await badCharsRes.json()) as { code: string }).code).toBe("INVALID_OP_ID");

    // 400: opId equal to raw deviceId (zero deviceId leakage guard)
    const rawDevRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: validHeaders,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N8918Q",
          opId: myDeviceId,
          aircraft: { turnId: "t1" }
        })
      }),
      env,
      ctx
    );
    expect(rawDevRes.status).toBe(400);

    // 403: Disallowed Origin & Cross-station roomId mismatch
    const badOriginRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: { ...validHeaders, Origin: "https://evil.example.com" },
        body: JSON.stringify({ station: "KDAL", tail: "N8918Q", patch: { turnId: "t1" } })
      }),
      env,
      ctx
    );
    expect(badOriginRes.status).toBe(403);

    const crossStationRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: validHeaders,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N8918Q",
          roomId: "ac:KMDW:N8918Q",
          patch: { turnId: "t1" }
        })
      }),
      env,
      ctx
    );
    expect(crossStationRes.status).toBe(403);

    // 429: Exceed 120 req/min ac-sync rate limit
    let hit429 = false;
    for (let i = 0; i < 125; i += 1) {
      const r = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/aircraft/sync?station=KDAL&tail=N8918Q", {
          headers: validHeaders
        }),
        env,
        ctx
      );
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);
  });
});
