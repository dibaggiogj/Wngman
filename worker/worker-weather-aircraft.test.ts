import { beforeEach, describe, expect, it } from "vitest";
import { clearEdgeRateLimitsForTests } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  clearWeatherRouteCachesForTests,
  normalizeMetarWeatherConditions,
  parseNwsWindSpeedKt,
  parseWeatherApiForecastPayload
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

  it("combines NOAA/AWC METAR + WeatherAPI.com 12h hourly forecast (q=metar:<ICAO> + lat,lon fallback, zero NWS calls, attribution flag, and unset-key degradation)", async () => {
    const { env: baseEnv } = await createStatefulWorkerEnv();
    const env = {
      ...baseEnv,
      WEATHERAPI_API_KEY: "wxapi_secret_unit_key_do_not_leak",
      WEATHERAPI_ATTRIBUTION_ENABLED: "true"
    };
    const ctx = createMockExecutionContext();

    for (let mph = 0; mph <= 60; mph++) {
      const kt = parseNwsWindSpeedKt(`${mph} mph`);
      expect(Math.round(kt * 1.15078)).toBe(mph);
    }

    // Condition normalizer Edge Case #3: FZFG / 1147 -> FOG / LOW VISIBILITY; FZRA / 1198 -> FREEZING PRECIP
    expect(normalizeMetarWeatherConditions({ wxString: "FZFG BR", rawOb: "" })).toEqual([
      "FOG / LOW VISIBILITY"
    ]);
    expect(normalizeMetarWeatherConditions({ wxString: "-FZRA SN", rawOb: "" })).toEqual([
      "FREEZING PRECIP",
      "SNOW / SLEET"
    ]);
    const sampleParsed = parseWeatherApiForecastPayload(
      {
        current: {
          temp_c: -1,
          dewpoint_c: -1.5,
          humidity: 96,
          wind_mph: 10,
          gust_mph: 18,
          condition: { code: 1147, text: "Freezing fog" }
        },
        forecast: {
          forecastday: [
            {
              hour: [
                {
                  time_epoch: 1800003600,
                  time: "2027-01-15 13:00",
                  temp_c: -2,
                  dewpoint_c: -2.5,
                  humidity: 95,
                  wind_mph: 14,
                  gust_mph: 25,
                  chance_of_rain: 80,
                  condition: { code: 1198, text: "Light freezing rain" }
                }
              ]
            }
          ]
        }
      },
      1800000000 * 1000
    );
    expect(sampleParsed?.current?.conditionCodes).toEqual(["FOG / LOW VISIBILITY"]);
    expect(sampleParsed?.hourly[0]?.conditionCodes).toEqual(["FREEZING PRECIP"]);

    const seenUrls: string[] = [];
    let forceMetarQuery400 = false;
    let forceAwcOutage = false;
    const baseEpochSec = Math.floor(Date.now() / 3_600_000) * 3600;

    const buildWeatherApiHours = () =>
      Array.from({ length: 14 }, (_, idx) => ({
        time_epoch: baseEpochSec + idx * 3600,
        time: `2026-12-06 ${String((12 + idx) % 24).padStart(2, "0")}:00`,
        temp_c: 20 - idx * 0.5,
        dewpoint_c: 18 - idx * 0.5,
        humidity: 82,
        wind_mph: 11 + idx,
        gust_mph: idx % 2 === 0 ? 24 + idx : 11 + idx,
        wind_dir: "SSW",
        chance_of_rain: idx === 2 ? 75 : 15,
        chance_of_snow: 0,
        condition:
          idx === 2
            ? { code: 1273, text: "Patchy light rain with thunder" }
            : { code: 1000, text: "Clear" }
      }));

    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        seenUrls.push(url);
        if (url.includes("aviationweather.gov/api/data/metar")) {
          if (forceAwcOutage) {
            return new Response("AWC unavailable", { status: 503 });
          }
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
                wxString: "-TSRA",
                rawOb: "KDAL 061853Z VRB06G18KT 5SM -TSRA 22/12 A2998"
              }
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("api.weatherapi.com/v1/forecast.json")) {
          if (forceMetarQuery400 && url.includes("q=metar%3A")) {
            return new Response(JSON.stringify({ error: { code: 1006 } }), {
              status: 400,
              headers: { "Content-Type": "application/json" }
            });
          }
          return new Response(
            JSON.stringify({
              current: {
                temp_c: 19.5,
                dewpoint_c: 15.0,
                humidity: 75,
                wind_mph: 14,
                gust_mph: 26,
                wind_degree: 200,
                wind_dir: "SSW",
                pressure_in: 30.02,
                condition: { code: 1183, text: "Light rain" }
              },
              forecast: {
                forecastday: [{ hour: buildWeatherApiHours() }]
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("unexpected upstream", { status: 500 });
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
      const rawText = await wxRes.clone().text();
      expect(rawText).not.toContain("wxapi_secret_unit_key_do_not_leak");

      const payload = (await wxRes.json()) as {
        tempC: number | null;
        dewPointC: number | null;
        windDirDeg: number | null;
        windVariable: boolean;
        windSpeedKt: number;
        windGustKt: number;
        conditionCodes: string[];
        attributionEnabled: boolean;
        hourly: {
          tempC: number;
          dewPointC: number | null;
          humidityPct: number | null;
          windSpeedKt: number;
          windGustKt: number | null;
          conditionCodes: string[];
        }[];
      };
      expect(payload.tempC).toBe(22);
      expect(payload.dewPointC).toBe(12);
      expect(payload.windVariable).toBe(true);
      expect(payload.windDirDeg).toBeNull();
      expect(payload.windSpeedKt).toBe(6);
      expect(payload.windGustKt).toBe(18);
      expect(payload.conditionCodes).toEqual([
        "THUNDERSTORM / LIGHTNING",
        "RAIN / SHOWERS"
      ]);
      expect(payload.attributionEnabled).toBe(true);
      expect(payload.hourly).toHaveLength(12);
      expect(payload.hourly[0]?.windSpeedKt).toBeCloseTo(9.5587, 3);
      expect(Math.round((payload.hourly[0]?.windSpeedKt ?? 0) * 1.15078)).toBe(11);
      expect(payload.hourly[0]?.dewPointC).toBe(18);
      expect(payload.hourly[0]?.humidityPct).toBe(82);
      expect(payload.hourly[0]?.windGustKt).toBeGreaterThan(20);
      expect(payload.hourly[1]?.windGustKt).toBeNull();
      expect(payload.hourly[2]?.conditionCodes).toEqual([
        "THUNDERSTORM / LIGHTNING",
        "RAIN / SHOWERS"
      ]);
      expect(seenUrls.some((u) => u.includes("q=metar%3AKDAL"))).toBe(true);
      expect(seenUrls.some((u) => u.includes("api.weather.gov"))).toBe(false);
      expect(seenUrls.some((u) => u.includes("open-meteo"))).toBe(false);

      // Coordinate fallback when q=metar:<ICAO> fails + ?icao= alias + attribution toggle OFF
      seenUrls.length = 0;
      forceMetarQuery400 = true;
      const envNoAttr = { ...env, WEATHERAPI_ATTRIBUTION_ENABLED: "false" };
      clearWeatherRouteCachesForTests();
      const coordFallbackRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?icao=EGLL&force=1"),
        envNoAttr,
        ctx
      );
      expect(coordFallbackRes.status).toBe(200);
      const coordPayload = (await coordFallbackRes.json()) as {
        station: string;
        attributionEnabled: boolean;
        hourly: unknown[];
      };
      expect(coordPayload.station).toBe("EGLL");
      expect(coordPayload.attributionEnabled).toBe(false);
      expect(coordPayload.hourly).toHaveLength(12);
      expect(seenUrls.some((u) => u.includes("q=32.8471%2C-96.8518"))).toBe(true);

      // AWC outage falls back cleanly to WeatherAPI current telemetry
      forceMetarQuery400 = false;
      forceAwcOutage = true;
      clearWeatherRouteCachesForTests();
      const awcDownRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?icao=CYYZ&force=1"),
        envNoAttr,
        ctx
      );
      expect(awcDownRes.status).toBe(200);
      const awcDownJson = (await awcDownRes.json()) as {
        tempC: number | null;
        dewPointC: number | null;
        conditionCodes: string[];
      };
      expect(awcDownJson.tempC).toBe(19.5);
      expect(awcDownJson.dewPointC).toBe(15);
      expect(awcDownJson.conditionCodes).toEqual(["RAIN / SHOWERS"]);

      // Unset WEATHERAPI_API_KEY degrades cleanly to AWC-only without crashing
      forceAwcOutage = false;
      clearWeatherRouteCachesForTests();
      const awcOnlyRes = await workerEntry.fetch(
        new Request("https://downlockhud.app/api/weather?icao=KMDW&force=1"),
        baseEnv,
        ctx
      );
      expect(awcOnlyRes.status).toBe(200);
      const awcOnlyJson = (await awcOnlyRes.json()) as {
        tempC: number | null;
        hourly: unknown[];
      };
      expect(awcOnlyJson.tempC).toBe(22);
      expect(awcOnlyJson.hourly).toEqual([]);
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
