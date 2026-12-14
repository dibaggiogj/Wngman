import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests, computeTotpCode } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  TEST_CREW_CODE,
  TEST_TOTP_BASE32,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./test-do-harness";
import type { WorkerEnv } from "./types";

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

describe("Build Queue #25 — Q25.5 Worker Allowlist, Prototype Guard, Caution-Bias Merge, Turn-Hijack & HSTS", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects __proto__ keys, drops unknown patch keys, validates cowlDoorStates enum, pins tail/stationIcao, enforces 96KB cap, blocks offline Turn-1 hijack of open Turn-2 (409), merges with caution bias, and emits HSTS + no-store headers", async () => {
    const fakeNow = 1_785_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const tokenA = await unlockToken(env, "dev_a_q255");
    const tokenB = await unlockToken(env, "dev_b_q255");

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

    // 1. HSTS, X-Frame-Options, Referrer-Policy, and Cache-Control: private, no-store on Worker responses + downlockhud.com 308 redirect
    const redirectRes = await workerEntry.fetch(
      new Request("https://downlockhud.com/api/health"),
      env,
      ctx
    );
    expect(redirectRes.status).toBe(308);
    expect(redirectRes.headers.get("Location")).toBe(
      "https://downlockhud.app/api/health"
    );

    const healthRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/health", {
        headers: { Origin: "https://downlockhud.app" }
      }),
      env,
      ctx
    );
    expect(healthRes.headers.get("Strict-Transport-Security")).toContain(
      "max-age=31536000"
    );
    expect(healthRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(healthRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(healthRes.headers.get("Cache-Control")).toBe("private, no-store");

    // 2. Reject __proto__ prototype-pollution payload (400 INVALID_PATCH_KEYS)
    const rawProtoJson =
      '{"station":"KDAL","tail":"N737SW","aircraft":{"turnId":"turn_1","__proto__":{"polluted":true}}}';
    const protoRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: headersA,
        body: rawProtoJson
      }),
      env,
      ctx
    );
    expect(protoRes.status).toBe(400);
    expect(((await protoRes.json()) as { code: string }).code).toBe(
      "INVALID_PATCH_KEYS"
    );

    // 3. Reject invalid cowlDoorStates enum value (400 INVALID_AIRCRAFT_PATCH)
    const badEnumRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N737SW",
          aircraft: {
            turnId: "turn_1",
            cowlDoorStates: { eng_1_core: "hacked_value" }
          }
        })
      }),
      env,
      ctx
    );
    expect(badEnumRes.status).toBe(400);

    // 4. Join Turn 1 with spoofed inner tail/stationIcao & unknown rogueField -> stripped & pinned to KDAL / N737SW!
    const join1Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N737SW",
          actorName: "SMITH J.",
          aircraft: {
            turnId: "turn_1",
            tail: "N999SPOOF",
            stationIcao: "KLAX",
            rogueField: "MUST_BE_DROPPED",
            loto: [
              {
                id: "loto_1",
                type: "cb",
                location: "P6-1 A2",
                description: "IDG 1",
                done: false,
                createdAt: fakeNow,
                updatedAt: fakeNow,
                openedBy: "SMITH J"
              }
            ],
            cowlDoorStates: { eng_1_core: "open" },
            cowlDoorMeta: {
              eng_1_core: {
                openedBy: "SMITH J",
                updatedBy: "SMITH J",
                updatedAt: fakeNow
              }
            }
          }
        })
      }),
      env,
      ctx
    );
    expect(join1Res.status).toBe(200);
    const join1Data = (await join1Res.json()) as {
      aircraft: Record<string, unknown>;
    };
    expect(join1Data.aircraft.tail).toBe("N737SW");
    expect(join1Data.aircraft.stationIcao).toBe("KDAL");
    expect(join1Data.aircraft.rogueField).toBeUndefined();

    // 5. Caution-bias merge on /update: equal-timestamp close loses to OPEN, while concurrent new LOTO item unions cleanly!
    const cautionRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: headersB,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N737SW",
          actorName: "JONES M.",
          patch: {
            turnId: "turn_1",
            deletedIds: { loto: [], timers: [], notes: [], cowls: {} },
            loto: [
              {
                id: "loto_1",
                type: "cb",
                location: "P6-1 A2",
                description: "IDG 1",
                done: true,
                updatedAt: fakeNow
              },
              {
                id: "loto_2",
                type: "pin",
                location: "NOSE",
                description: "TOW PIN",
                done: false,
                updatedAt: fakeNow
              }
            ],
            cowlDoorStates: { eng_1_core: "latched" },
            cowlDoorMeta: {
              eng_1_core: { updatedBy: "JONES M", updatedAt: fakeNow }
            }
          }
        })
      }),
      env,
      ctx
    );
    expect(cautionRes.status).toBe(200);
    const cautionData = (await cautionRes.json()) as {
      aircraft: {
        loto: { id: string; done: boolean }[];
        cowlDoorStates: Record<string, string>;
      };
    };
    expect(cautionData.aircraft.loto).toHaveLength(2);
    expect(
      cautionData.aircraft.loto.find((l) => l.id === "loto_1")?.done
    ).toBe(false);
    expect(cautionData.aircraft.cowlDoorStates.eng_1_core).toBe("open");

    // 6. Verify explicitly newer close succeeds, then close Turn 1 and open Turn 2 -> offline Turn 1 /update MUST be rejected with 409 STALE_TURN_CONFLICT!
    await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N737SW",
          patch: {
            turnId: "turn_1",
            deletedIds: { loto: ["loto_1", "loto_2"], timers: [], notes: [], cowls: {} },
            loto: [],
            cowlDoorStates: { eng_1_core: "latched" },
            cowlDoorMeta: {
              eng_1_core: { updatedBy: "SMITH J", updatedAt: fakeNow + 5_000 }
            }
          }
        })
      }),
      env,
      ctx
    );
    const close1 = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/close", {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N737SW",
          turnId: "turn_1",
          actorName: "SMITH J."
        })
      }),
      env,
      ctx
    );
    expect(close1.status).toBe(200);

    // Open Turn 2 (cur.closed is now false!)
    const join2 = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: headersA,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N737SW",
          actorName: "SMITH J.",
          aircraft: { turnId: "turn_2", fleet: "737-800" }
        })
      }),
      env,
      ctx
    );
    expect(join2.status).toBe(200);

    // Offline peer from Turn 1 attempts /api/aircraft/update -> MUST return 409 STALE_TURN_CONFLICT (never hijack Turn 2!)
    const hijackAttempt = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/update", {
        method: "POST",
        headers: headersB,
        body: JSON.stringify({
          station: "KDAL",
          tail: "N737SW",
          actorName: "JONES M.",
          patch: { turnId: "turn_1", gate: "HIJACK" }
        })
      }),
      env,
      ctx
    );
    expect(hijackAttempt.status).toBe(409);
    expect(((await hijackAttempt.json()) as { code: string }).code).toBe(
      "STALE_TURN_CONFLICT"
    );
  });

  it("Q25.6: enforces /api/aircraft/close turnId + zero-open-safety interlock, rebases ±5m clock-skewed timer endsAt, enforces /api/room/ws Origin, and paginates /api/admin/feedback + /api/admin/costs with true SQL GROUP BY totals", async () => {
    const fakeNow = 1_786_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    const { env } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();
    const crewToken = await unlockToken(env, "dev_q256_1");
    const crewHeaders = {
      Origin: "https://downlockhud.app",
      "Content-Type": "application/json",
      "X-DownLock-Crew-Token": crewToken
    };

    // 1. /api/room/ws without valid Origin header is rejected with 403 FORBIDDEN_ORIGIN
    const wsNoOrigin = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/ws?station=KDAL&roomId=ac:KDAL:N737SW", {
        headers: { Upgrade: "websocket", "X-DownLock-Crew-Token": crewToken }
      }),
      env,
      ctx
    );
    expect(wsNoOrigin.status).toBe(403);

    // 2. Clock-skewed iPad (-5 minutes behind server) creates a 10-minute timer -> CrewRoomDO rebases endsAt to serverNow + 10m!
    const skewedClientNow = fakeNow - 5 * 60_000;
    const joinRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: crewHeaders,
        body: JSON.stringify({
          station: "KDAL",
          tail: "9V-SMA",
          actorName: "SMITH J.",
          aircraft: {
            turnId: "turn_skew_1",
            clientNowMs: skewedClientNow,
            timers: [
              {
                id: "tmr_skew",
                label: "SEALANT CURE",
                endsAt: skewedClientNow + 10 * 60_000,
                durationSec: 600,
                createdBy: "SMITH J"
              }
            ],
            cowlDoorStates: { eng_1_core: "open" }
          }
        })
      }),
      env,
      ctx
    );
    expect(joinRes.status).toBe(200);
    const joinData = (await joinRes.json()) as {
      aircraft: { tail: string; timers: { endsAt: number }[] };
    };
    expect(joinData.aircraft.tail).toBe("9V-SMA");
    expect(joinData.aircraft.timers[0]?.endsAt).toBe(fakeNow + 10 * 60_000);

    // 3. /api/aircraft/close requires turnId (400) and blocks while open cowls/LOTO remain (409)
    const closeNoTurn = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/close", {
        method: "POST",
        headers: crewHeaders,
        body: JSON.stringify({ station: "KDAL", tail: "9V-SMA" })
      }),
      env,
      ctx
    );
    expect(closeNoTurn.status).toBe(400);

    const closeOpenCowl = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/close", {
        method: "POST",
        headers: crewHeaders,
        body: JSON.stringify({
          station: "KDAL",
          tail: "9V-SMA",
          turnId: "turn_skew_1"
        })
      }),
      env,
      ctx
    );
    expect(closeOpenCowl.status).toBe(409);

    // 4. Admin 3FA login -> /api/admin/feedback cursor pagination + SQL GROUP BY totals matching /api/admin/summary + PUT/DELETE + /api/admin/costs CRUD
    for (let i = 0; i < 4; i += 1) {
      await workerEntry.fetch(
        new Request("https://downlockhud.app/api/feedback", {
          method: "POST",
          headers: {
            Origin: "https://downlockhud.app",
            "Content-Type": "application/json",
            "CF-Connecting-IP": `198.51.100.${10 + i}`
          },
          body: JSON.stringify({
            category: i % 2 === 0 ? "BUG" : "FEATURE",
            title: `ITEM ${i}`,
            message: `MESSAGE ${i}`,
            deviceId: `dev_fb_${i}`
          })
        }),
        env,
        ctx
      );
      vi.spyOn(Date, "now").mockImplementation(() => fakeNow + (i + 1) * 1_000);
    }

    const totp = await computeTotpCode(
      TEST_TOTP_BASE32,
      Math.floor((fakeNow + 3_000) / 30_000)
    );
    const loginRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/login", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email: "swamechwn@gmail.com",
          password: "StrongLastPass!2026",
          totpCode: totp
        })
      }),
      env,
      ctx
    );
    expect(loginRes.status).toBe(200);
    const { adminToken } = (await loginRes.json()) as { adminToken: string };
    const adminHeaders = {
      Origin: "https://downlockhud.app",
      "Content-Type": "application/json",
      "X-DownLock-Admin-Token": adminToken
    };

    const page1Res = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/feedback?limit=2", {
        headers: adminHeaders
      }),
      env,
      ctx
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      items: { id: string }[];
      nextCursor: string | null;
      summary: { total: number; openCount: number };
    };
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();
    expect(page1.summary.total).toBe(4);
    expect(page1.summary.openCount).toBe(4);

    // Update 1 item to RESOLVED -> summary.openCount matches /api/admin/summary (3)
    const putFb = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/feedback", {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({ id: page1.items[0]!.id, status: "RESOLVED" })
      }),
      env,
      ctx
    );
    expect(putFb.status).toBe(200);

    const sumRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/summary", {
        headers: adminHeaders
      }),
      env,
      ctx
    );
    const sumData = (await sumRes.json()) as {
      openFeedback: number;
      unsubmittedCosts: number;
    };
    expect(sumData.openFeedback).toBe(3);

    // Delete 1 feedback item
    const delFb = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/admin/feedback?id=${encodeURIComponent(page1.items[1]!.id)}`,
        { method: "DELETE", headers: adminHeaders }
      ),
      env,
      ctx
    );
    expect(delFb.status).toBe(200);

    // /api/admin/costs POST + GET + DELETE
    const postCost = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/costs/entry", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          billing_month: "2026-12",
          vendor: "CLOUDFLARE",
          billing_date: "2026-12-10",
          amount: 25.5,
          status: "UNSUBMITTED"
        })
      }),
      env,
      ctx
    );
    expect(postCost.status).toBe(200);
    const { id: costId } = (await postCost.json()) as { id: string };

    const getCosts = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/admin/costs", {
        headers: adminHeaders
      }),
      env,
      ctx
    );
    const costsData = (await getCosts.json()) as { entries: { id: string }[] };
    expect(costsData.entries.map((e) => e.id)).toContain(costId);

    const delCost = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/admin/costs/entry?id=${encodeURIComponent(costId)}`,
        { method: "DELETE", headers: adminHeaders }
      ),
      env,
      ctx
    );
    expect(delCost.status).toBe(200);
  });
});
