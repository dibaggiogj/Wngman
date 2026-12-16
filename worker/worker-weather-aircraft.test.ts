import { beforeEach, describe, expect, it } from "vitest";
import { clearEdgeRateLimitsForTests } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  clearWeatherRouteCachesForTests,
  parseNwsWindSpeedKt
} from "./routes-weather-tiles";
import {
  TEST_CREW_CODE,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./test-do-harness";

describe("Cloudflare Worker Weather Proxy & Aircraft Turn Sync Guards", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
    clearWeatherRouteCachesForTests();
  });

  it("preserves unrounded NWS hourly wind knots (zero MPH->KT->MPH drift) and METAR VRB direction on /api/weather", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();

    for (let mph = 0; mph <= 60; mph++) {
      const kt = parseNwsWindSpeedKt(`${mph} mph`);
      expect(Math.round(kt * 1.15078)).toBe(mph);
    }

    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.includes("aviationweather.gov/api/data/metar")) {
          return new Response(
            JSON.stringify([
              {
                icaoId: "KDAL",
                lat: 32.8471,
                lon: -96.8518,
                temp: 22,
                dewp: 12,
                wdir: "VRB",
                wspd: 6,
                wgst: 18,
                altim: 29.98,
                rawOb: "KDAL 061853Z VRB06G18KT 10SM CLR 22/12 A2998"
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("api.weather.gov/alerts")) {
          return new Response(JSON.stringify({ features: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
        if (url.includes("api.weather.gov/points/")) {
          return new Response(
            JSON.stringify({
              properties: {
                forecastHourly: "https://api.weather.gov/gridpoints/FWD/85,107/forecast/hourly"
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/forecast/hourly")) {
          return new Response(
            JSON.stringify({
              properties: {
                periods: [
                  {
                    startTime: "2026-12-06T19:00:00-06:00",
                    temperature: 72,
                    temperatureUnit: "F",
                    windSpeed: "11 mph",
                    windDirection: "SSW",
                    probabilityOfPrecipitation: { value: 15 },
                    shortForecast: "Mostly Clear"
                  }
                ]
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("{}", {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      };

      const badSta = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?station=X"),
        env,
        ctx
      );
      expect(badSta.status).toBe(400);

      const badOrigin = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?station=KDAL", {
          headers: { Origin: "https://evil.example.com" }
        }),
        env,
        ctx
      );
      expect(badOrigin.status).toBe(403);

      const wxRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?station=KDAL&force=1"),
        env,
        ctx
      );
      expect(wxRes.status).toBe(200);
      const payload = (await wxRes.json()) as {
        windDirDeg: number | null;
        windVariable: boolean;
        windSpeedKt: number;
        windGustKt: number;
        hourly: { windSpeedKt: number }[];
      };
      expect(payload.windVariable).toBe(true);
      expect(payload.windDirDeg).toBeNull();
      expect(payload.windSpeedKt).toBe(6);
      expect(payload.windGustKt).toBe(18);
      expect(payload.hourly[0]?.windSpeedKt).toBeCloseTo(9.5587, 3);
      expect(Math.round((payload.hourly[0]?.windSpeedKt ?? 0) * 1.15078)).toBe(11);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("Q9.1: enforces /api/aircraft/* 400/403/429 guards, upgrades legacy missing-turnId state, and reopens closed tails cleanly without stale self-close", async () => {
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const unlockRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inviteCode: TEST_CREW_CODE,
          deviceId: "dev_mech_1"
        })
      }),
      env,
      ctx
    );
    const { crewToken } = (await unlockRes.json()) as { crewToken: string };
    const authHeaders = {
      "Content-Type": "application/json",
      "X-DownLock-Crew-Token": crewToken,
      Origin: "https://downlockhud.app"
    };

    // Negative 403 (unauthenticated / bad origin), 400 (invalid params), and cross-station 403
    const unauthRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/sync?station=KDAL&tail=N737SW"),
      env,
      ctx
    );
    expect(unauthRes.status).toBe(401);

    const badParamsRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ station: "X", tail: "" })
      }),
      env,
      ctx
    );
    expect(badParamsRes.status).toBe(400);

    const crossStaRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDEN:N737SW",
          station: "KDAL",
          tail: "N737SW",
          aircraft: { tail: "N737SW", stationIcao: "KDAL" }
        })
      }),
      env,
      ctx
    );
    expect(crossStaRes.status).toBe(403);

    // 1. Legacy pre-Q9.1 join without turnId auto-populates turnId
    const legacyJoinRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          deviceId: "dev_mech_1",
          aircraft: { tail: "N737SW", stationIcao: "KDAL", fleet: "737-800" }
        })
      }),
      env,
      ctx
    );
    expect(legacyJoinRes.status).toBe(200);
    const legacyJoinJson = (await legacyJoinRes.json()) as {
      aircraft: { turnId?: string; closed?: boolean };
    };
    const turn1Id = legacyJoinJson.aircraft.turnId ?? "";
    expect(turn1Id.length).toBeGreaterThan(4);
    expect(legacyJoinJson.aircraft.closed).toBe(false);

    // 2. Close turn 1 -> marks closed: true with turn1Id
    const close1Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/close", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          turnId: turn1Id,
          actorName: "SMITH J.",
          deviceId: "dev_mech_1"
        })
      }),
      env,
      ctx
    );
    expect(close1Res.status).toBe(200);
    const close1Json = (await close1Res.json()) as {
      aircraft: { closed?: boolean; turnId?: string };
    };
    expect(close1Json.aircraft.closed).toBe(true);
    expect(close1Json.aircraft.turnId).toBe(turn1Id);

    // Stale patch from turn 1 sees closed: true
    const staleUpdateRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          deviceId: "dev_peer_2",
          patch: { tail: "N737SW", turnId: turn1Id, gate: "A12" }
        })
      }),
      env,
      ctx
    );
    const staleUpdateJson = (await staleUpdateRes.json()) as { closed?: boolean };
    expect(staleUpdateJson.closed).toBe(true);

    // 3. Re-add N737SW (turn 2) via /join -> cleanly resets closed: false with turn_2
    const join2Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          deviceId: "dev_mech_1",
          aircraft: {
            tail: "N737SW",
            turnId: "turn_fresh_2",
            stationIcao: "KDAL",
            fleet: "737-800"
          }
        })
      }),
      env,
      ctx
    );
    const join2Json = (await join2Res.json()) as {
      aircraft: { closed?: boolean; turnId?: string };
    };
    expect(join2Json.aircraft.closed).toBe(false);
    expect(join2Json.aircraft.turnId).toBe("turn_fresh_2");

    // Delayed out-of-order /close from turn 1 is ignored and cannot close turn_fresh_2
    const delayedCloseRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/close", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          roomId: "ac:KDAL:N737SW",
          station: "KDAL",
          tail: "N737SW",
          turnId: turn1Id,
          actorName: "SMITH J.",
          deviceId: "dev_mech_1"
        })
      }),
      env,
      ctx
    );
    const delayedCloseJson = (await delayedCloseRes.json()) as {
      ignoredStaleTurn?: boolean;
      aircraft: { closed?: boolean; turnId?: string };
    };
    expect(delayedCloseJson.ignoredStaleTurn).toBe(true);
    expect(delayedCloseJson.aircraft.closed).toBe(false);
    expect(delayedCloseJson.aircraft.turnId).toBe("turn_fresh_2");

    // Negative 429 rate-limit guard on /api/aircraft/sync (>120/min per actorKey)
    let hit429 = false;
    for (let i = 0; i < 125; i++) {
      const r = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/aircraft/sync?station=KDAL&tail=N737SW", {
          headers: authHeaders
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
