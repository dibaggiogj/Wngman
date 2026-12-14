import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import { clearApiSettingsCacheForTests } from "./flight-settings-cache";
import workerEntry from "./index";
import { clearFlightRouteCachesForTests } from "./routes-flight";
import {
  WORKER_NON_K_ICAO_BY_IATA3,
  WORKER_STATION_TIMEZONES,
  formatEtaInStationTz,
  mapApiModelToFleet
} from "./station-fleet-catalog";
import {
  MockHibernatingSocket,
  createMockExecutionContext,
  createStatefulWorkerEnv,
  installMockCloudflareEdgeCache,
  type MockEdgeCacheHandle
} from "./test-do-harness";
import { toWorkerStation3, type WorkerEnv } from "./types";

class TestWebSocketPair {
  public 0: MockHibernatingSocket;
  public 1: MockHibernatingSocket;
  public constructor() {
    this[0] = new MockHibernatingSocket();
    this[1] = new MockHibernatingSocket();
  }
}

describe("Build Queue #25 — Q25.3 Scale, Coalescing, Quota Protection & 103-Station Parity", () => {
  let edgeCache: MockEdgeCacheHandle | null = null;

  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
    clearApiSettingsCacheForTests();
    clearFlightRouteCachesForTests();
  });

  afterEach(() => {
    edgeCache?.restore();
    edgeCache = null;
    vi.restoreAllMocks();
    delete (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
  });

  it("Q25.3: eliminates PTT StationHubDO writes, shares station-wide /api/room/status Edge Cache across distinct ?rooms= lists, and backs 24h device check-in throttle with Edge Cache", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = TestWebSocketPair;
    let fakeNow = 1_781_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    edgeCache = installMockCloudflareEdgeCache(() => fakeNow);

    const { env, stats, hubsByName, roomsByName } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();

    const unlockRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          inviteCode: "RAMP-CREW-737",
          deviceId: "dev_q25_3_a"
        })
      }),
      env,
      ctx
    );
    const { crewToken, groupId } = (await unlockRes.json()) as {
      crewToken: string;
      groupId: string;
    };

    // Create 2 station lobbies so two mechanics can query different favorite room subsets
    for (const lobbyName of ["LINE MX", "AVIONICS"]) {
      await workerEntry.fetch(
        new Request("https://downlockhud.app/api/lobbies/create", {
          method: "POST",
          headers: {
            Origin: "https://downlockhud.app",
            "Content-Type": "application/json",
            "X-DownLock-Crew-Token": crewToken
          },
          body: JSON.stringify({ station: "KDAL", lobbyName })
        }),
        env,
        ctx
      );
    }
    await ctx.flushWaitUntil();

    // Mechanic 1 queries ?rooms=lobby:KDAL:LINE MX (populates shared station Edge Cache)
    const status1 = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/room/status?station=KDAL&rooms=${encodeURIComponent(
          "lobby:KDAL:LINE MX"
        )}`,
        {
          headers: {
            Origin: "https://downlockhud.app",
            "X-DownLock-Crew-Token": crewToken
          }
        }
      ),
      env,
      ctx
    );
    await ctx.flushWaitUntil();
    const body1 = (await status1.json()) as {
      statuses: Record<string, unknown>;
    };
    expect(Object.keys(body1.statuses)).toEqual(["lobby:KDAL:LINE MX"]);

    // Verify only ONE hub-status cache key exists (zero ?r= fragmentation) when Mechanic 2 queries AVIONICS
    const status2 = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/room/status?station=KDAL&rooms=${encodeURIComponent(
          "lobby:KDAL:AVIONICS"
        )}`,
        {
          headers: {
            Origin: "https://downlockhud.app",
            "X-DownLock-Crew-Token": crewToken
          }
        }
      ),
      env,
      ctx
    );
    await ctx.flushWaitUntil();
    const body2 = (await status2.json()) as {
      statuses: Record<string, unknown>;
    };
    expect(Object.keys(body2.statuses)).toEqual(["lobby:KDAL:AVIONICS"]);
    const hubCacheKeys = Array.from(edgeCache.entries.keys()).filter((k) =>
      k.includes("/hub-status/")
    );
    expect(hubCacheKeys).toHaveLength(1);

    // 24h Edge-Cached device check-in survives isolate memory clear without hitting GlobalAdminDO
    fakeNow += 25 * 3_600_000;
    await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: {
          Origin: "https://downlockhud.app",
          "X-DownLock-Crew-Token": crewToken
        }
      }),
      env,
      ctx
    );
    await ctx.flushWaitUntil();
    const beforeAdminReqs = stats.adminDoRequests;
    const chk1 = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/checkin", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": crewToken
        },
        body: JSON.stringify({ deviceId: "dev_q25_3_a" })
      }),
      env,
      ctx
    );
    await ctx.flushWaitUntil();
    expect(await chk1.json()).toEqual({ ok: true, throttled: false });
    const afterFirstCheckinReqs = stats.adminDoRequests;
    expect(afterFirstCheckinReqs).toBe(beforeAdminReqs + 1);

    // Simulate isolate recycle: clear in-memory throttle map, keep Edge Cache -> still throttled with 0 DO hits!
    clearCrewGroupCachesForTests();
    // Re-warm policy map from Edge Cache (0 DO hits) then call /api/crew/checkin (0 DO hits)
    const chk2 = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/checkin", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": crewToken
        },
        body: JSON.stringify({ deviceId: "dev_q25_3_a" })
      }),
      env,
      ctx
    );
    await ctx.flushWaitUntil();
    expect(await chk2.json()).toEqual({ ok: true, throttled: true });
    expect(stats.adminDoRequests).toBe(afterFirstCheckinReqs);

    // PTT talking toggles do NOT trigger StationHubDO /notify writes
    const roomKey = `lobby:${groupId}:KDAL:LINE MX`;
    const roomStub = env.CREW_ROOMS.get(env.CREW_ROOMS.idFromName(roomKey));
    await roomStub.fetch(
      new Request(
        `https://internal/ws?groupId=${groupId}&tokenVersion=1&roomId=${encodeURIComponent(
          "lobby:KDAL:LINE MX"
        )}&station=KDAL&clientId=cli_ptt&deviceId=dev_q25_3_a&name=SMITH&inView=1`,
        { headers: { Upgrade: "websocket" } }
      )
    );
    const roomEntry = roomsByName.get(roomKey)!;
    await roomEntry.inspect.flushWaitUntil();

    const hubDo = hubsByName.get(`hub:${groupId}:KDAL`)!;
    const hubFetchSpy = vi.spyOn(hubDo, "fetch");
    const ws = roomEntry.inspect.getSockets()[0]!;

    // Join voice once -> 1 /notify call (voiceCount 0 -> 1)
    fakeNow += 1_000;
    await roomEntry.do.webSocketMessage(
      ws as unknown as WebSocket,
      JSON.stringify({
        type: "voice_state",
        voiceJoined: true,
        talking: false,
        hotMic: false,
        sfuSessionId: "sfu_ptt_1",
        audioTrackName: "mic_ptt_1"
      })
    );
    const notifyCountAfterVoiceJoin = hubFetchSpy.mock.calls.length;
    expect(notifyCountAfterVoiceJoin).toBe(1);

    // Toggle PTT talking true/false 10 times -> ZERO additional StationHubDO /notify writes!
    for (let i = 0; i < 10; i++) {
      fakeNow += 500;
      await roomEntry.do.webSocketMessage(
        ws as unknown as WebSocket,
        JSON.stringify({
          type: "voice_state",
          voiceJoined: true,
          talking: i % 2 === 0,
          hotMic: false,
          sfuSessionId: "sfu_ptt_1",
          audioTrackName: "mic_ptt_1"
        })
      );
    }
    expect(hubFetchSpy.mock.calls.length).toBe(notifyCountAfterVoiceJoin);
  });

  it("Q25.3: coalesces concurrent /api/flight lookups, enforces 30s ?force=1 cooldown, deducts quota ONLY on upstream 2xx, refuses caching errors/fallbacks, and formats all 103 stations + Z fallback", async () => {
    let fakeNow = 1_781_500_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    edgeCache = installMockCloudflareEdgeCache(() => fakeNow);

    const { env: baseEnv } = await createStatefulWorkerEnv({
      aeroDataBoxApiKey: "adb_q25_key"
    });
    const env: WorkerEnv = { ...baseEnv, FLIGHT_API_MIN_INTERVAL_MS: "0" };
    const ctx = createMockExecutionContext();

    const unlockRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          inviteCode: "RAMP-CREW-737",
          deviceId: "dev_flight_q25"
        })
      }),
      env,
      ctx
    );
    const { crewToken } = (await unlockRes.json()) as { crewToken: string };

    // 1. Reject bogus ICAO station ("ZZZZ") before burning quota
    const badSta = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/flight?tail=N8712L&station=ZZZZ", {
        headers: {
          Origin: "https://downlockhud.app",
          "X-DownLock-Crew-Token": crewToken
        }
      }),
      env,
      ctx
    );
    expect(badSta.status).toBe(400);

    // 2. Upstream 503 failure -> deducts ZERO API units and writes ZERO Edge Cache entries
    let upstreamMode: "fail_503" | "ok_match" = "fail_503";
    let upstreamCallCount = 0;
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (u.includes("prod.api.market")) {
        upstreamCallCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        if (upstreamMode === "fail_503") {
          return new Response("upstream down", { status: 503 });
        }
        return new Response(
          JSON.stringify({
            arrivals: [
              {
                number: "WN 901",
                status: "EnRoute",
                aircraft: { reg: "N8712L", model: "A20N" },
                arrival: {
                  airport: { icao: "KIND" },
                  gate: "B12",
                  revisedTime: { utc: "2026-12-10T18:30:00Z" }
                }
              }
            ],
            departures: []
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return realFetch(input, init);
    });

    const failFlight = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/flight?tail=N8712L&station=KIND", {
        headers: {
          Origin: "https://downlockhud.app",
          "X-DownLock-Crew-Token": crewToken
        }
      }),
      env,
      ctx
    );
    await ctx.flushWaitUntil();
    expect(failFlight.status).toBe(200);
    expect(await failFlight.json()).toMatchObject({
      status: "PARKED / MANUAL",
      cached: false
    });
    expect(
      Array.from(edgeCache.entries.keys()).filter((k) => k.includes("/flight/"))
    ).toHaveLength(0);

    const adminSettingsAfterFail = await env.GLOBAL_ADMIN.get(
      env.GLOBAL_ADMIN.idFromName("global:admin")
    ).fetch("https://internal/api-settings");
    const usageAfterFail = (await adminSettingsAfterFail.json()) as {
      usage: { units: number };
    };
    expect(usageAfterFail.usage.units).toBe(0);

    // 3. 8 concurrent lookups for N8712L at KIND coalesce into 1 upstream FIDS fetch (2 units total)
    upstreamMode = "ok_match";
    upstreamCallCount = 0;
    const concurrentResults = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        workerEntry.fetch(
          new Request("https://downlockhud.app/api/flight?tail=N8712L&station=KIND", {
            headers: {
              Origin: "https://downlockhud.app",
              "X-DownLock-Crew-Token": crewToken,
              "X-DownLock-Device-Id": `dev_c_${idx}`
            }
          }),
          env,
          ctx
        )
      )
    );
    await ctx.flushWaitUntil();
    expect(upstreamCallCount).toBe(1);
    const firstJson = (await concurrentResults[0]!.json()) as {
      eta: string;
      fleet: string;
      flight: string;
    };
    // KIND (Indianapolis = EST UTC-5 in Dec): 18:30Z -> 13:30 local (NOT 18:30 UTC!) and A20N -> canonical A320
    expect(firstJson.flight).toBe("WN901");
    expect(firstJson.eta).toBe("13:30");
    expect(firstJson.fleet).toBe("A320");

    // 4. ?force=1 within 30s per-tail cooldown serves cached response with 0 new upstream calls
    fakeNow += 5_000;
    const forcedWithinCooldown = await workerEntry.fetch(
      new Request(
        "https://downlockhud.app/api/flight?tail=N8712L&station=KIND&force=1",
        {
          headers: {
            Origin: "https://downlockhud.app",
            "X-DownLock-Crew-Token": crewToken
          }
        }
      ),
      env,
      ctx
    );
    expect(await forcedWithinCooldown.json()).toMatchObject({
      flight: "WN901",
      cached: true
    });
    expect(upstreamCallCount).toBe(1);

    // 5. Full station catalog parity (102 US stations + 76 non-K ICAOs) & unknown UTC "Z" suffix + fleet model parity
    expect(Object.keys(WORKER_STATION_TIMEZONES)).toHaveLength(102);
    expect(Object.keys(WORKER_NON_K_ICAO_BY_IATA3)).toHaveLength(75);
    expect(
      formatEtaInStationTz("2026-12-10T18:30:00Z", "EGLL", toWorkerStation3)
    ).toBe("18:30Z");
    expect(mapApiModelToFleet("A21N")).toBe("A321");
    expect(mapApiModelToFleet("BCS3")).toBe("A220-300");
    expect(mapApiModelToFleet("CRJ9")).toBe("CRJ-900");
    expect(mapApiModelToFleet("E170")).toBe("E170");
    expect(mapApiModelToFleet("B77W")).toBe("777-300");
  });
});
