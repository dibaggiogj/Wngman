import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEdgeRateLimitsForTests, signDownLockToken } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import workerEntry from "./index";
import {
  MockHibernatingSocket,
  TEST_CREW_CODE,
  TEST_JWT_SECRET,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./test-do-harness";

class TestWebSocketPair {
  public 0: MockHibernatingSocket;
  public 1: MockHibernatingSocket;
  public constructor() {
    this[0] = new MockHibernatingSocket();
    this[1] = new MockHibernatingSocket();
  }
}

describe("Build Queue #25 — Q25.7 Invite/Session Token Split, Pinned deviceId, Opaque Roster IDs & Single-Use WS Tickets", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
  });

  it("splits crew_invite vs crew_session tokens, rejects missing deviceId on /unlock, preserves legacy wall QRs on /unlock only, rejects ?token= everywhere, pins deviceId from session JWT, mints single-use 30s WS tickets, rejects empty clientId, and broadcasts opaque mbr_* roster IDs", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = TestWebSocketPair;
    let fakeNow = 1_788_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    const { env, roomsByName } = await createStatefulWorkerEnv();
    const ctx = createMockExecutionContext();

    // 1. /api/crew/unlock requires non-empty deviceId (>= 3 chars)
    const missingDevUnlock = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ inviteCode: TEST_CREW_CODE })
      }),
      env,
      ctx
    );
    expect(missingDevUnlock.status).toBe(400);

    // 2. Valid /api/crew/unlock returns BOTH crewToken (crew_session) and inviteToken (crew_invite)
    const unlockRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          inviteCode: TEST_CREW_CODE,
          deviceId: "dev_real_ipad_99"
        })
      }),
      env,
      ctx
    );
    expect(unlockRes.status).toBe(200);
    const unlocked = (await unlockRes.json()) as {
      crewToken: string;
      inviteToken: string;
      groupId: string;
    };
    expect(unlocked.crewToken).toMatch(/^dl_/);
    expect(unlocked.inviteToken).toMatch(/^dl_/);
    expect(unlocked.crewToken).not.toBe(unlocked.inviteToken);

    // 3. crew_invite token is REJECTED on operational Crew routes (403 CREW_INVITE_NOT_SESSION)
    const inviteOnStatus = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: {
          Origin: "https://downlockhud.app",
          "X-DownLock-Crew-Token": unlocked.inviteToken
        }
      }),
      env,
      ctx
    );
    expect(inviteOnStatus.status).toBe(403);
    expect(await inviteOnStatus.json()).toMatchObject({
      code: "CREW_INVITE_NOT_SESSION"
    });

    const inviteOnFlight = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/flight?tail=N8712L&station=KDAL", {
        headers: {
          Origin: "https://downlockhud.app",
          "X-DownLock-Crew-Token": unlocked.inviteToken
        }
      }),
      env,
      ctx
    );
    expect(inviteOnFlight.status).toBe(403);
    expect(await inviteOnFlight.json()).toMatchObject({
      code: "CREW_INVITE_NOT_SESSION"
    });

    // 4. crew_session token is REJECTED on /api/crew/unlock (403 CREW_SESSION_NOT_INVITE)
    const sessionOnUnlock = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          qrPayload: unlocked.crewToken,
          deviceId: "dev_other_ipad"
        })
      }),
      env,
      ctx
    );
    expect(sessionOnUnlock.status).toBe(403);
    expect(await sessionOnUnlock.json()).toMatchObject({
      code: "CREW_SESSION_NOT_INVITE"
    });

    // 5. Legacy pre-Q25 wall QR (typ === undefined && !deviceId) STILL unlocks via /api/crew/unlock only
    const legacyWallQrTok = await signDownLockToken(
      { role: "crew", g: unlocked.groupId, v: 1, iat: fakeNow },
      TEST_JWT_SECRET
    );
    const legacyWallOnStatus = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/status?station=KDAL", {
        headers: { "X-DownLock-Crew-Token": legacyWallQrTok }
      }),
      env,
      ctx
    );
    expect(legacyWallOnStatus.status).toBe(403);
    expect(await legacyWallOnStatus.json()).toMatchObject({
      code: "CREW_INVITE_NOT_SESSION"
    });

    const legacyWallOnUnlock = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          qrPayload: legacyWallQrTok,
          deviceId: "dev_from_legacy_wall_qr"
        })
      }),
      env,
      ctx
    );
    expect(legacyWallOnUnlock.status).toBe(200);

    // 6. ?token= query parameter is FORBIDDEN on /api/room/status, /api/flight, and /api/room/ws
    const queryOnStatus = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/room/status?station=KDAL&token=${encodeURIComponent(unlocked.crewToken)}`
      ),
      env,
      ctx
    );
    expect(queryOnStatus.status).toBe(401);
    expect(await queryOnStatus.json()).toMatchObject({
      code: "CREW_QUERY_TOKEN_FORBIDDEN"
    });

    const queryOnFlight = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/flight?tail=N8712L&station=KDAL&token=${encodeURIComponent(unlocked.crewToken)}`
      ),
      env,
      ctx
    );
    expect(queryOnFlight.status).toBe(401);
    expect(await queryOnFlight.json()).toMatchObject({
      code: "CREW_QUERY_TOKEN_FORBIDDEN"
    });

    // 7. Server-signed deviceId pinning ignores spoofed X-DownLock-Device-Id & body.deviceId on /api/aircraft/join
    const joinRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/aircraft/join", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": unlocked.crewToken,
          "X-DownLock-Device-Id": "spoofed_header_device"
        },
        body: JSON.stringify({
          station: "KDAL",
          tail: "N8712L",
          actorName: "SMITH J.",
          deviceId: "spoofed_body_device",
          aircraft: {
            tail: "N8712L",
            turnId: "turn_pin_1",
            stationIcao: "KDAL",
            fleet: "737-800"
          }
        })
      }),
      env,
      ctx
    );
    expect(joinRes.status).toBe(200);
    const joinedAc = (
      (await joinRes.json()) as {
        aircraft: { crewContributors: { deviceId: string }[] };
      }
    ).aircraft;
    expect(joinedAc.crewContributors.map((c) => c.deviceId)).toEqual([
      "dev_real_ipad_99"
    ]);

    // 8. Empty clientId rejected (400 MISSING_CLIENT_ID) & single-use 30s WS ticket minting + replay block + opaque mbr_* roster IDs
    const emptyClientTicket = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/ws-ticket", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": unlocked.crewToken
        },
        body: JSON.stringify({
          station: "KDAL",
          roomId: "ac:KDAL:N8712L",
          clientId: ""
        })
      }),
      env,
      ctx
    );
    expect(emptyClientTicket.status).toBe(400);
    expect(await emptyClientTicket.json()).toMatchObject({
      code: "MISSING_CLIENT_ID"
    });

    const ticketRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/ws-ticket", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": unlocked.crewToken
        },
        body: JSON.stringify({
          station: "KDAL",
          roomId: "ac:KDAL:N8712L",
          clientId: "ccli_alpha_1",
          name: "SMITH J",
          inView: true
        })
      }),
      env,
      ctx
    );
    expect(ticketRes.status).toBe(200);
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    expect(ticket).toMatch(/^[A-Z0-9_-]+\.[0-9a-f]{32}$/i);

    const wsUpgrade1 = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/room/ws?station=KDAL&roomId=ac:KDAL:N8712L&ticket=${encodeURIComponent(ticket)}`,
        {
          headers: {
            Origin: "https://downlockhud.app",
            Upgrade: "websocket"
          }
        }
      ),
      env,
      ctx
    );
    expect(wsUpgrade1.status).toBe(101);

    // Replaying the exact same single-use WS ticket MUST fail with 403 INVALID_WS_TICKET
    const wsReplay = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/room/ws?station=KDAL&roomId=ac:KDAL:N8712L&ticket=${encodeURIComponent(ticket)}`,
        {
          headers: {
            Origin: "https://downlockhud.app",
            Upgrade: "websocket"
          }
        }
      ),
      env,
      ctx
    );
    expect(wsReplay.status).toBe(403);

    // Expired WS ticket (> 30s) MUST fail with 403 INVALID_WS_TICKET
    const ticketRes2 = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/ws-ticket", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": unlocked.crewToken
        },
        body: JSON.stringify({
          station: "KDAL",
          roomId: "ac:KDAL:N8712L",
          clientId: "ccli_alpha_2",
          name: "SMITH J",
          inView: true
        })
      }),
      env,
      ctx
    );
    const { ticket: ticket2 } = (await ticketRes2.json()) as { ticket: string };
    fakeNow += 31_000;
    const wsExpired = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/room/ws?station=KDAL&roomId=ac:KDAL:N8712L&ticket=${encodeURIComponent(ticket2)}`,
        {
          headers: {
            Origin: "https://downlockhud.app",
            Upgrade: "websocket"
          }
        }
      ),
      env,
      ctx
    );
    expect(wsExpired.status).toBe(403);

    // Inspect init frame sent to accepted socket -> roster contains opaque mbr_* memberId and ZERO raw deviceId
    const roomInspect = roomsByName.get(
      `ac:${unlocked.groupId}:KDAL:N8712L`
    )!;
    const acceptedSocket = roomInspect.inspect.getSockets()[0]!;
    const initPayload = JSON.parse(acceptedSocket.sentMessages[0]!) as {
      selfMemberId: string;
      roster: Record<string, unknown>[];
    };
    expect(initPayload.selfMemberId).toMatch(/^mbr_[0-9a-f]{16}$/);
    expect(initPayload.roster).toHaveLength(1);
    expect(initPayload.roster[0]!.memberId).toBe(initPayload.selfMemberId);
    expect(initPayload.roster[0]!.deviceId).toBeUndefined();
    expect(JSON.stringify(initPayload.roster)).not.toContain("dev_real_ipad_99");
  });
});
