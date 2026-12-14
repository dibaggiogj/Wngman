import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearEdgeRateLimitsForTests,
  computeTotpCode
} from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import { clearApiSettingsCacheForTests } from "./flight-settings-cache";
import workerEntry from "./index";
import {
  TEST_TOTP_BASE32,
  createStatefulWorkerEnv,
  installMockCloudflareEdgeCache,
  type MockEdgeCacheHandle
} from "./test-do-harness";
import type { AdminCrewGroupRecord, WorkerEnv } from "./types";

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
  }
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options?.body !== undefined) headers["Content-Type"] = "application/json";
  if (options?.crewToken) headers["X-DownLock-Crew-Token"] = options.crewToken;
  if (options?.adminToken) headers["X-DownLock-Admin-Token"] = options.adminToken;
  if (options?.deviceId) headers["X-DownLock-Device-Id"] = options.deviceId;
  if (options?.ip) headers["CF-Connecting-IP"] = options.ip;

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
  if (pending.length > 0) await Promise.allSettled(pending);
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

describe("Build Queue #14 — Q14.3 /api/flight Crew QR Edge Gate, 60s api-settings Cache & NAT-Safe Limits", () => {
  let edgeCacheMock: MockEdgeCacheHandle | null = null;

  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
    clearApiSettingsCacheForTests();
  });

  afterEach(() => {
    edgeCacheMock?.restore();
    edgeCacheMock = null;
    vi.restoreAllMocks();
  });

  it("enforces Crew QR edge gate ahead of cache/DO/upstream (0 burn on 401/403), 60s api-settings cache + Admin bust, NAT-safe limits, and public routes", async () => {
    let fakeNow = 1_780_100_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    edgeCacheMock = installMockCloudflareEdgeCache(() => fakeNow);

    const { env, stats } = await createStatefulWorkerEnv({
      aeroDataBoxApiKey: "test_adb_key_q14"
    });
    const adminToken = await loginOwnerAdmin(env);

    const gRes = await callWorker(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken,
      body: { label: "FLIGHT GATE GROUP", graceDays: 7 }
    });
    const grpV1 = (
      (await gRes.json()) as {
        group: AdminCrewGroupRecord & { crewToken: string };
      }
    ).group;
    const tokV1 = await unlockSessionToken(
      env,
      grpV1.crewToken,
      "dev_grace_flight"
    );

    const rot1Res = await callWorker(
      env,
      `/api/admin/crew-groups/${grpV1.groupId}/rotate`,
      { method: "POST", adminToken, body: { graceDays: 7 } }
    );
    const grpV2 = (
      (await rot1Res.json()) as {
        group: AdminCrewGroupRecord & { crewToken: string };
      }
    ).group;
    const tokV2 = await unlockSessionToken(
      env,
      grpV2.crewToken,
      "dev_flight_1"
    );
    const tokNoisy = await unlockSessionToken(
      env,
      grpV2.crewToken,
      "dev_noisy_ipad"
    );
    const tokQuiet = await unlockSessionToken(
      env,
      grpV2.crewToken,
      "dev_quiet_ipad"
    );

    const gSuspRes = await callWorker(env, "/api/admin/crew-groups", {
      method: "POST",
      adminToken,
      body: { label: "SUSPENDED GROUP", graceDays: 0 }
    });
    const grpSusp = (
      (await gSuspRes.json()) as {
        group: AdminCrewGroupRecord & { crewToken: string };
      }
    ).group;
    const tokSusp = await unlockSessionToken(
      env,
      grpSusp.crewToken,
      "dev_susp_1"
    );
    await callWorker(env, `/api/admin/crew-groups/${grpSusp.groupId}`, {
      method: "PUT",
      adminToken,
      body: { status: "SUSPENDED" }
    });

    // Warm 30s group-policy cache once
    await callWorker(env, "/api/room/status?station=KDAL", {
      crewToken: tokV2
    });

    const upstreamUrls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const u =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      upstreamUrls.push(u);
      if (u.includes("aviationweather.gov")) {
        return new Response(
          JSON.stringify([
            {
              icaoId: "KDAL",
              lat: 32.8471,
              lon: -96.8518,
              temp: 21,
              dewp: 10,
              wdir: 180,
              wspd: 8,
              wgst: 0,
              altim: 30.01,
              rawOb: "KDAL 081553Z 18008KT 10SM CLR 21/10 A3001"
            }
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("api.weather.gov")) {
        return new Response(
          JSON.stringify({ features: [], properties: { periods: [] } }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("tile.openstreetmap.org")) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "Content-Type": "image/png" }
        });
      }
      return new Response(
        JSON.stringify({
          arrivals: [
            {
              number: "WN 1420",
              status: "Expected",
              aircraft: { reg: "N8712L", model: "B738" },
              arrival: {
                airport: { icao: "KDAL" },
                gate: "C14",
                revisedTime: { utc: "2026-12-08T18:30:00Z" }
              }
            }
          ],
          departures: []
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    try {
      // (a) Rejected 401 & 403 -> ZERO GlobalAdminDO reads & ZERO upstream unit burn
      stats.adminDoRequests = 0;
      stats.apiSettingsReads = 0;
      upstreamUrls.length = 0;

      const missingRes = await callWorker(
        env,
        "/api/flight?tail=N8712L&station=KDAL"
      );
      expect(missingRes.status).toBe(401);
      expect(await missingRes.json()).toMatchObject({
        code: "CREW_ACCESS_REQUIRED"
      });

      const forgedRes = await callWorker(
        env,
        "/api/flight?tail=N8712L&station=KDAL",
        { crewToken: "dl_tampered.signature" }
      );
      expect(forgedRes.status).toBe(401);
      expect(await forgedRes.json()).toMatchObject({
        code: "CREW_ACCESS_REQUIRED"
      });

      const suspendedRes = await callWorker(
        env,
        "/api/flight?tail=N8712L&station=KDAL",
        { crewToken: tokSusp }
      );
      expect(suspendedRes.status).toBe(403);
      expect(await suspendedRes.json()).toMatchObject({
        code: "CREW_TOKEN_REVOKED"
      });

      expect(stats.adminDoRequests).toBe(0);
      expect(stats.apiSettingsReads).toBe(0);
      expect(upstreamUrls).toEqual([]);

      // (b) Active + in-window grace token acceptance + (d) 60s api-settings cache reuse
      const activeFlightRes = await callWorker(
        env,
        "/api/flight?tail=N8712L&station=KDAL",
        { crewToken: tokV2, deviceId: "dev_flight_1" }
      );
      expect(activeFlightRes.status).toBe(200);
      expect(await activeFlightRes.json()).toMatchObject({
        tail: "N8712L",
        flight: "WN1420",
        gate: "C14",
        fleet: "737-800"
      });
      expect(stats.apiSettingsReads).toBe(1);
      expect(upstreamUrls[0]).toContain("prod.api.market");

      fakeNow += 10_000;
      const graceFlightRes = await callWorker(
        env,
        "/api/flight?tail=N8712L&station=KDAL&force=1",
        { crewToken: tokV1, deviceId: "dev_grace_flight" }
      );
      expect(graceFlightRes.status).toBe(200);
      expect(stats.apiSettingsReads).toBe(1);

      // Instant bust on Admin PUT /api/admin/api-settings (provider -> RAPIDAPI)
      upstreamUrls.length = 0;
      const updateSettingsRes = await callWorker(
        env,
        "/api/admin/api-settings",
        {
          method: "PUT",
          adminToken,
          body: { provider: "RAPIDAPI", monthlyUnitCap: 12_000 }
        }
      );
      expect(updateSettingsRes.status).toBe(200);

      const postBustRes = await callWorker(
        env,
        "/api/flight?tail=N702WN&station=KDEN&force=1",
        { crewToken: tokV2, deviceId: "dev_flight_1" }
      );
      expect(postBustRes.status).toBe(200);
      expect(stats.apiSettingsReads).toBe(2);
      expect(upstreamUrls[0]).toContain("aerodatabox.p.rapidapi.com");

      // Ended grace rejected with 403 CREW_TOKEN_REVOKED and 0 upstream calls
      await callWorker(
        env,
        `/api/admin/crew-groups/${grpV1.groupId}/end-grace`,
        { method: "POST", adminToken }
      );
      await callWorker(env, "/api/room/status?station=KDAL", {
        crewToken: tokV2
      });
      upstreamUrls.length = 0;
      stats.apiSettingsReads = 0;
      const endedGraceFlight = await callWorker(
        env,
        "/api/flight?tail=N8712L&station=KDAL&force=1",
        { crewToken: tokV1, deviceId: "dev_grace_flight" }
      );
      expect(endedGraceFlight.status).toBe(403);
      expect(await endedGraceFlight.json()).toMatchObject({
        code: "CREW_TOKEN_REVOKED"
      });
      expect(stats.apiSettingsReads).toBe(0);
      expect(upstreamUrls).toEqual([]);

      // (c) NAT-safe groupId:deviceId rate limiting across shared airport IP
      let hit429 = false;
      for (let i = 0; i < 50; i++) {
        const r = await callWorker(
          env,
          "/api/flight?tail=N8712L&station=KDAL",
          {
            crewToken: tokNoisy,
            deviceId: "dev_noisy_ipad",
            ip: "198.51.100.75"
          }
        );
        if (r.status === 429) {
          hit429 = true;
          break;
        }
      }
      expect(hit429).toBe(true);

      const peerSameIpRes = await callWorker(
        env,
        "/api/flight?tail=N8712L&station=KDAL",
        {
          crewToken: tokQuiet,
          deviceId: "dev_quiet_ipad",
          ip: "198.51.100.75"
        }
      );
      expect(peerSameIpRes.status).toBe(200);

      // (e) Public routes stay 100% open without Crew token
      expect(
        (await callWorker(env, "/api/weather?station=KDAL&force=1")).status
      ).toBe(200);
      expect(
        (await callWorker(env, "/api/tiles/base/5/7/12.png")).status
      ).toBe(200);
      expect(
        (
          await callWorker(env, "/api/feedback", {
            method: "POST",
            body: {
              category: "FEEDBACK",
              station: "DAL",
              title: "PUBLIC CHECK",
              message: "NO CREW TOKEN REQUIRED"
            }
          })
        ).status
      ).toBe(200);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
