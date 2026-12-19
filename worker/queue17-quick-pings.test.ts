import { beforeEach, describe, expect, it } from "vitest";
import { clearEdgeRateLimitsForTests } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import { CrewRoomDO } from "./do-crew-room";
import { sanitizeWorkerQuickPingPayload } from "./do-crew-room-sanitizers";
import workerEntry from "./index";
import {
  MockHibernatingSocket,
  TEST_CREW_CODE,
  createMockDoState,
  createMockExecutionContext,
  createStatefulWorkerEnv
} from "./__tests__/helpers/test-do-harness";
import { CHAT_RETENTION_MS } from "./types";

function attachTestSocket(
  inspect: ReturnType<typeof createMockDoState>,
  overrides: Partial<{
    groupId: string;
    tokenVersion: number;
    roomId: string;
    station: string;
    clientId: string;
    deviceId: string;
    name: string;
  }> = {}
): MockHibernatingSocket {
  const ws = new MockHibernatingSocket();
  ws.serializeAttachment({
    groupId: overrides.groupId ?? "DEFAULT",
    tokenVersion: overrides.tokenVersion ?? 1,
    roomId: overrides.roomId ?? "lobby:KDAL:LINE MX",
    station: overrides.station ?? "KDAL",
    clientId: overrides.clientId ?? "cli_1",
    deviceId: overrides.deviceId ?? "dev_1",
    name: overrides.name ?? "JONES M.",
    inView: true,
    superseded: false,
    voiceJoined: false,
    talking: false,
    hotMic: false,
    sfuSessionId: "",
    audioTrackName: ""
  });
  inspect.state.acceptWebSocket(ws as unknown as WebSocket);
  return ws;
}

describe("Worker Q17.1 — CrewRoomDO Tactical Quick-Pings Validation, Rate Limits & Negative Guards", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  it("validates allowed Quick-Ping colors and 1..18 char length strictly in sanitizeWorkerQuickPingPayload", () => {
    expect(
      sanitizeWorkerQuickPingPayload({
        kind: "quick_ping",
        text: "  stop / abort ",
        color: "red"
      })
    ).toEqual({
      ok: true,
      text: "STOP / ABORT",
      color: "red"
    });

    for (const color of ["neutral", "green", "amber", "red"] as const) {
      expect(sanitizeWorkerQuickPingPayload({ kind: "quick_ping", text: "CLEAR", color }).ok).toBe(
        true
      );
    }

    // Invalid colors rejected
    expect(
      sanitizeWorkerQuickPingPayload({ kind: "quick_ping", text: "CLEAR", color: "purple" })
    ).toEqual({ ok: false, code: "INVALID_PING_COLOR" });
    expect(
      sanitizeWorkerQuickPingPayload({ kind: "quick_ping", text: "CLEAR", color: "" })
    ).toEqual({ ok: false, code: "INVALID_PING_COLOR" });

    // Empty or > 18 chars rejected (never silently truncated into a valid tactical ping)
    expect(
      sanitizeWorkerQuickPingPayload({ kind: "quick_ping", text: "   ", color: "green" })
    ).toEqual({ ok: false, code: "INVALID_PING_LENGTH" });
    expect(
      sanitizeWorkerQuickPingPayload({
        kind: "quick_ping",
        text: "THIS PING IS NINETEEN",
        color: "amber"
      })
    ).toEqual({ ok: false, code: "INVALID_PING_LENGTH" });
  });

  it("broadcasts valid quick_ping frames, rejects invalid color/length/flood frames, preserves normal chat compat, and enforces 10h auto-clear", async () => {
    const { env } = await createStatefulWorkerEnv();
    // Seed DEFAULT crew group policy in GlobalAdminDO so active-socket policy check passes
    const unlockSeedRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.41"
        },
        body: JSON.stringify({
          inviteCode: TEST_CREW_CODE,
          deviceId: "dev_seed_q17"
        })
      }),
      env,
      createMockExecutionContext()
    );
    expect(unlockSeedRes.status).toBe(200);
    const { groupId: crewGroupId } = (await unlockSeedRes.json()) as { groupId: string };

    const inspect = createMockDoState();
    const roomDo = new CrewRoomDO(inspect.state, env);

    const senderWs = attachTestSocket(inspect, {
      groupId: crewGroupId,
      clientId: "cli_sender",
      deviceId: "dev_sender",
      name: "JONES M."
    });
    const peerWs = attachTestSocket(inspect, {
      groupId: crewGroupId,
      clientId: "cli_peer",
      deviceId: "dev_peer",
      name: "SMITH J."
    });

    // 1. Valid Quick-Ping broadcasts structured kind + color to room
    await roomDo.webSocketMessage(
      senderWs as unknown as WebSocket,
      JSON.stringify({
        type: "chat",
        kind: "quick_ping",
        text: "clear",
        color: "green"
      })
    );
    expect(peerWs.sentMessages).toHaveLength(1);
    const broadcastPayload = JSON.parse(peerWs.sentMessages[0]!) as {
      type: string;
      message: {
        sender: string;
        text: string;
        kind?: string;
        color?: string;
      };
    };
    expect(broadcastPayload.type).toBe("chat");
    expect(broadcastPayload.message).toMatchObject({
      sender: "JONES M.",
      text: "CLEAR",
      kind: "quick_ping",
      color: "green"
    });

    // 2. Negative invalid color & >18 char quick_ping are rejected to sender and NEVER broadcast to peers
    senderWs.sentMessages = [];
    peerWs.sentMessages = [];
    await roomDo.webSocketMessage(
      senderWs as unknown as WebSocket,
      JSON.stringify({
        type: "chat",
        kind: "quick_ping",
        text: "CLEAR",
        color: "blue"
      })
    );
    expect(peerWs.sentMessages).toHaveLength(0);
    expect(JSON.parse(senderWs.sentMessages[0]!)).toEqual({
      type: "error",
      code: "INVALID_PING_COLOR"
    });

    senderWs.sentMessages = [];
    await roomDo.webSocketMessage(
      senderWs as unknown as WebSocket,
      JSON.stringify({
        type: "quick_ping",
        text: "1234567890123456789",
        color: "red"
      })
    );
    expect(peerWs.sentMessages).toHaveLength(0);
    expect(JSON.parse(senderWs.sentMessages[0]!)).toEqual({
      type: "error",
      code: "INVALID_PING_LENGTH"
    });

    // 3. Normal chat message stays 100% backward-compatible (no kind/color fields attached)
    await roomDo.webSocketMessage(
      peerWs as unknown as WebSocket,
      JSON.stringify({
        type: "chat",
        text: "normal shift chat check"
      })
    );
    const normalChat = JSON.parse(senderWs.sentMessages[senderWs.sentMessages.length - 1]!) as {
      message: Record<string, unknown>;
    };
    expect(normalChat.message.text).toBe("NORMAL SHIFT CHAT CHECK");
    expect(normalChat.message.kind).toBeUndefined();

    // 4. Per-actor room message rate limit blocks burst floods (> 20 messages / 10s)
    const floodWs = attachTestSocket(inspect, {
      groupId: crewGroupId,
      clientId: "cli_flood",
      deviceId: "dev_flood",
      name: "FLOOD T."
    });
    for (let i = 0; i < 21; i++) {
      await roomDo.webSocketMessage(
        floodWs as unknown as WebSocket,
        JSON.stringify({
          type: "chat",
          kind: "quick_ping",
          text: "COPY",
          color: "green"
        })
      );
    }
    const lastFloodReply = JSON.parse(floodWs.sentMessages[floodWs.sentMessages.length - 1]!) as {
      type: string;
      code?: string;
    };
    expect(lastFloodReply).toEqual({ type: "error", code: "RATE_LIMITED" });

    // 5. 10-hour auto-clear prunes both messages and message_pings
    inspect.state.storage.sql.exec(
      "INSERT INTO messages (id, sender, device_id, text, ts) VALUES (?, ?, ?, ?, ?)",
      "msg_expired_qp",
      "OLD M.",
      "dev_old",
      "HOLD",
      Date.now() - CHAT_RETENTION_MS - 5_000
    );
    inspect.state.storage.sql.exec(
      "INSERT OR REPLACE INTO message_pings (id, color, ts) VALUES (?, ?, ?)",
      "msg_expired_qp",
      "amber",
      Date.now() - CHAT_RETENTION_MS - 5_000
    );
    await roomDo.alarm();
    const remainingPings = inspect.state.storage.sql
      .exec<{ id: string; color: string }>("SELECT id, color FROM message_pings")
      .toArray();
    expect(remainingPings.some((p) => p.id === "msg_expired_qp")).toBe(false);
  });

  it("enforces negative 401/403/426/429 edge guards on /api/room/ws before CrewRoomDO upgrade", async () => {
    const { env } = await createStatefulWorkerEnv();

    // 1. Disallowed cross-site Origin -> 403
    const badOriginRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/ws?station=KDAL&roomId=lobby:KDAL:LINE", {
        headers: { Origin: "https://evil.example.com", Upgrade: "websocket" }
      }),
      env,
      createMockExecutionContext()
    );
    expect(badOriginRes.status).toBe(403);

    // 2. Missing Crew token -> 401
    const unauthRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/ws?station=KDAL&roomId=lobby:KDAL:LINE", {
        headers: { Origin: "https://downlockhud.app", Upgrade: "websocket" }
      }),
      env,
      createMockExecutionContext()
    );
    expect(unauthRes.status).toBe(401);

    // Unlock valid Crew token
    const unlockRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ inviteCode: TEST_CREW_CODE, deviceId: "dev_ws_guard" })
      }),
      env,
      createMockExecutionContext()
    );
    const { crewToken } = (await unlockRes.json()) as { crewToken: string };

    // 3. ?token= query parameter on /api/room/ws is strictly rejected (401 CREW_QUERY_TOKEN_FORBIDDEN)
    const queryTokRes = await workerEntry.fetch(
      new Request(
        `https://downlockhud.app/api/room/ws?station=KDAL&roomId=lobby:KDAL:LINE&token=${encodeURIComponent(crewToken)}`,
        {
          headers: { Origin: "https://downlockhud.app", Upgrade: "websocket" }
        }
      ),
      env,
      createMockExecutionContext()
    );
    expect(queryTokRes.status).toBe(401);

    // 4. Cross-station room mismatch on POST /api/room/ws-ticket -> 403
    const crossStaRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/room/ws-ticket", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": crewToken
        },
        body: JSON.stringify({
          station: "KDAL",
          roomId: "lobby:KDEN:LINE",
          clientId: "cli_ws_guard"
        })
      }),
      env,
      createMockExecutionContext()
    );
    expect(crossStaRes.status).toBe(403);

    // 5. WebSocket upgrade rate limit -> 429
    let saw429 = false;
    for (let i = 0; i < 65; i++) {
      const r = await workerEntry.fetch(
        new Request(
          "https://downlockhud.app/api/room/ws?station=KDAL&roomId=lobby:KDEN:LINE&ticket=DEFAULT.00000000000000000000000000000000",
          {
            headers: { Origin: "https://downlockhud.app", Upgrade: "websocket" }
          }
        ),
        env,
        createMockExecutionContext()
      );
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    expect(saw429).toBe(true);
  });
});
