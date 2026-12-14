import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import workerEntry from "./index";
import { clearEdgeRateLimitsForTests } from "./auth";
import { clearCrewGroupCachesForTests } from "./crew-groups";
import {
  createMockExecutionContext,
  createStatefulWorkerEnv,
  MockHibernatingSocket
} from "./test-do-harness";
import {
  buildScopedDoRoomId,
  MAX_ROOM_SOCKETS,
  MAX_ROOM_VOICE_PEERS,
  MAX_STATION_BOARD_AIRCRAFT,
  MAX_STATION_CUSTOM_LOBBIES,
  type WorkerEnv
} from "./types";

class TestWebSocketPair {
  public 0: MockHibernatingSocket;
  public 1: MockHibernatingSocket;
  public constructor() {
    this[0] = new MockHibernatingSocket();
    this[1] = new MockHibernatingSocket();
  }
}

describe("Q25.1 SFU Session Proof, Roster-Bound Audio Track Pulls, Post-4403 Teardown & TURN TLS :443", () => {
  beforeEach(() => {
    clearEdgeRateLimitsForTests();
    clearCrewGroupCachesForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { WebSocketPair?: unknown }).WebSocketPair;
  });

  it("mints HMAC sessionProof, blocks cross-user SFU hijack, blocks non-audio SDP, restricts remote pulls to active CrewRoomDO roster, normalizes TURN TLS :443, and tears down SFU on 4403", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = TestWebSocketPair;
    const { env: baseEnv, roomsByName } = await createStatefulWorkerEnv();
    const env = Object.assign(baseEnv as unknown as Record<string, unknown>, {
      TURN_TOKEN_ID: "turn_key_1",
      TURN_API_TOKEN: "turn_secret_1",
      REALTIME_APP_ID: "rt_app_1",
      REALTIME_APP_TOKEN: "rt_tok_1"
    }) as unknown as WorkerEnv;
    const ctx = createMockExecutionContext();

    const sfuCloseCalls: { url: string; body: unknown }[] = [];
    let nextSfuId = 1;
    const realFetch = globalThis.fetch;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (url.includes("/turn/keys/")) {
        const reqBody = JSON.parse(String(init?.body ?? "{}")) as { ttl?: number };
        expect(reqBody.ttl).toBe(900);
        return new Response(
          JSON.stringify({
            iceServers: [
              { urls: "stun:stun.cloudflare.com:3478" },
              {
                urls: [
                  "stun:stun.cloudflare.com:3478",
                  "turn:turn.cloudflare.com:3478?transport=udp",
                  "turns:turn.cloudflare.com:5349?transport=tcp"
                ],
                username: "cf_turn_u",
                credential: "cf_turn_p"
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.endsWith("/sessions/new")) {
        return new Response(
          JSON.stringify({
            sessionId: `sfu_sess_${nextSfuId++}`,
            internalDebugSecret: "SHOULD_NOT_LEAK"
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.endsWith("/tracks/new")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          tracks: { trackName: string }[];
        };
        return new Response(
          JSON.stringify({
            tracks: parsed.tracks.map((t, i) => ({
              mid: String(i),
              trackName: t.trackName
            })),
            sessionDescription: {
              type: "answer",
              sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
            }
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.endsWith("/tracks/close")) {
        sfuCloseCalls.push({
          url,
          body: JSON.parse(String(init?.body ?? "{}"))
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (url.endsWith("/renegotiate")) {
        return new Response(
          JSON.stringify({
            errorCode: "UPSTREAM_RAW_INTERNAL",
            errorDescription: "SENSITIVE_UPSTREAM_STACK_TRACE",
            stack: "at cloudflare-internal"
          }),
          { status: 502, headers: { "Content-Type": "application/json" } }
        );
      }

      return realFetch(input, init);
    });

    // Unlock default group for Alpha and Bravo to obtain real device-scoped tokens & groupId
    const unlockAlphaRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          inviteCode: "RAMP-CREW-737",
          deviceId: "dev_alpha"
        })
      }),
      env,
      ctx
    );
    const unlockAlpha = (await unlockAlphaRes.json()) as {
      crewToken: string;
      groupId: string;
    };
    const unlockBravoRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/crew/unlock", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          inviteCode: "RAMP-CREW-737",
          deviceId: "dev_bravo"
        })
      }),
      env,
      ctx
    );
    const unlockBravo = (await unlockBravoRes.json()) as {
      crewToken: string;
      groupId: string;
    };

    const groupId = unlockAlpha.groupId;
    const tokAlpha = unlockAlpha.crewToken;
    const tokBravo = unlockBravo.crewToken;
    const roomId = "lobby:KDAL:LINE MX";

    // 1. /api/voice/turn BEFORE joining room -> 403 TURN_ROOM_REQUIRED
    const turnBeforeRoom = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/voice/turn", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": tokAlpha
        },
        body: JSON.stringify({ station: "KDAL", roomId })
      }),
      env,
      ctx
    );
    expect(turnBeforeRoom.status).toBe(403);
    const turnBeforeBody = (await turnBeforeRoom.json()) as { code: string };
    expect(turnBeforeBody.code).toBe("TURN_ROOM_REQUIRED");

    // 2. Connect Alpha & Bravo to CrewRoomDO directly via DO stub upgrade
    const roomKey = `lobby:${groupId}:KDAL:LINE MX`;
    const alphaWsRes = await env.CREW_ROOMS.get(
      env.CREW_ROOMS.idFromName(roomKey)
    ).fetch(
      new Request(
        `https://internal/ws?groupId=${groupId}&tokenVersion=1&roomId=${encodeURIComponent(
          roomId
        )}&station=KDAL&clientId=cli_alpha&deviceId=dev_alpha&name=ALPHA&inView=1`,
        { headers: { Upgrade: "websocket" } }
      )
    );
    expect(alphaWsRes.status).toBe(101);

    const bravoWsRes = await env.CREW_ROOMS.get(
      env.CREW_ROOMS.idFromName(roomKey)
    ).fetch(
      new Request(
        `https://internal/ws?groupId=${groupId}&tokenVersion=1&roomId=${encodeURIComponent(
          roomId
        )}&station=KDAL&clientId=cli_bravo&deviceId=dev_bravo&name=BRAVO&inView=1`,
        { headers: { Upgrade: "websocket" } }
      )
    );
    expect(bravoWsRes.status).toBe(101);

    // 3. /api/voice/turn AFTER room join -> 200 with port-443 TLS TURN only (zero :3478 UDP)
    const turnOk = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/voice/turn", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": tokAlpha
        },
        body: JSON.stringify({ station: "KDAL", roomId })
      }),
      env,
      ctx
    );
    expect(turnOk.status).toBe(200);
    const turnJson = (await turnOk.json()) as {
      iceServers: { urls: string[]; username?: string }[];
    };
    expect(turnJson.iceServers).toEqual([
      {
        urls: ["turns:turn.cloudflare.com:443?transport=tcp"],
        username: "cf_turn_u",
        credential: "cf_turn_p"
      }
    ]);

    // 4. Mint SFU sessions for Alpha and Bravo
    const sessAlphaRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/voice/sfu/session", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": tokAlpha
        },
        body: JSON.stringify({})
      }),
      env,
      ctx
    );
    const sessAlpha = (await sessAlphaRes.json()) as {
      sessionId: string;
      sessionProof: string;
      internalDebugSecret?: string;
    };
    expect(sessAlpha.sessionId).toBe("sfu_sess_1");
    expect(sessAlpha.sessionProof).toMatch(/^[0-9a-f]{64}$/);
    expect(sessAlpha.internalDebugSecret).toBeUndefined();

    // Bravo cannot close or hijack Alpha's SFU session
    const hijackClose = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/voice/sfu/tracks/close", {
        method: "PUT",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": tokBravo
        },
        body: JSON.stringify({
          sessionId: sessAlpha.sessionId,
          sessionProof: sessAlpha.sessionProof,
          tracks: [{ mid: "0" }],
          force: true
        })
      }),
      env,
      ctx
    );
    expect(hijackClose.status).toBe(403);
    expect(((await hijackClose.json()) as { code: string }).code).toBe(
      "SFU_SESSION_FORBIDDEN"
    );

    // 5. Reject non-audio video SDP on /tracks/new
    const videoSdpRes = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/voice/sfu/tracks/new", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": tokAlpha
        },
        body: JSON.stringify({
          sessionId: sessAlpha.sessionId,
          sessionProof: sessAlpha.sessionProof,
          sessionDescription: {
            type: "offer",
            sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n"
          },
          tracks: [{ location: "local", mid: "0", trackName: "mic_alpha" }]
        })
      }),
      env,
      ctx
    );
    expect(videoSdpRes.status).toBe(400);
    expect(((await videoSdpRes.json()) as { code: string }).code).toBe(
      "AUDIO_ONLY_SDP_REQUIRED"
    );

    // 6. Reject cross-room / unregistered remote track pull before Bravo announces voice_state
    const unregPull = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/voice/sfu/tracks/new", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": tokAlpha
        },
        body: JSON.stringify({
          sessionId: sessAlpha.sessionId,
          sessionProof: sessAlpha.sessionProof,
          station: "KDAL",
          roomId,
          tracks: [
            {
              location: "remote",
              sessionId: "sfu_other_room",
              trackName: "mic_secret"
            }
          ]
        })
      }),
      env,
      ctx
    );
    expect(unregPull.status).toBe(403);
    expect(((await unregPull.json()) as { code: string }).code).toBe(
      "SFU_TRACK_FORBIDDEN"
    );

    // Bravo registers active voice_state in CrewRoomDO -> Alpha's roster-bound pull succeeds!
    const roomEntry = roomsByName.get(roomKey)!;
    const sockets = roomEntry.inspect.getSockets();
    const bravoServerWs = sockets[1]!;
    await roomEntry.do.webSocketMessage(
      bravoServerWs as unknown as WebSocket,
      JSON.stringify({
        type: "voice_state",
        voiceJoined: true,
        talking: false,
        hotMic: false,
        sfuSessionId: "sfu_bravo_live",
        audioTrackName: "mic_bravo_1"
      })
    );

    const validPull = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/voice/sfu/tracks/new", {
        method: "POST",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": tokAlpha
        },
        body: JSON.stringify({
          sessionId: sessAlpha.sessionId,
          sessionProof: sessAlpha.sessionProof,
          station: "KDAL",
          roomId,
          tracks: [
            {
              location: "remote",
              sessionId: "sfu_bravo_live",
              trackName: "mic_bravo_1"
            }
          ]
        })
      }),
      env,
      ctx
    );
    expect(validPull.status).toBe(200);

    // 7. Sanitized upstream SFU failure strips raw error spread / stack
    const failReneg = await workerEntry.fetch(
      new Request("https://downlockhud.app/api/voice/sfu/renegotiate", {
        method: "PUT",
        headers: {
          Origin: "https://downlockhud.app",
          "Content-Type": "application/json",
          "X-DownLock-Crew-Token": tokAlpha
        },
        body: JSON.stringify({
          sessionId: sessAlpha.sessionId,
          sessionProof: sessAlpha.sessionProof,
          sessionDescription: {
            type: "answer",
            sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
          }
        })
      }),
      env,
      ctx
    );
    expect(failReneg.status).toBe(502);
    const failBody = (await failReneg.json()) as Record<string, unknown>;
    expect(failBody.stack).toBeUndefined();
    expect(failBody.errorDescription).toBeUndefined();

    // 8. Post-4403 socket revocation triggers server-side SFU tracks/close teardown
    sfuCloseCalls.length = 0;
    const badBravoAtt = bravoServerWs.deserializeAttachment() as {
      tokenVersion: number;
    };
    // Simulate group emergency rotation to version 2 (0-day grace) in GlobalAdminDO
    await env.GLOBAL_ADMIN.get(env.GLOBAL_ADMIN.idFromName("global:admin")).fetch(
      new Request(`https://internal/groups/${groupId}/rotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ graceDays: 0 })
      })
    );
    clearCrewGroupCachesForTests();
    expect(badBravoAtt.tokenVersion).toBe(1);
    // Advance past 30s policy cache TTL and fire CrewRoomDO alarm
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    await roomEntry.do.alarm();
    await new Promise((r) => setTimeout(r, 30));

    expect(bravoServerWs.closedCode).toBe(4403);
    expect(
      sfuCloseCalls.some((c) => c.url.includes("/sessions/sfu_bravo_live/tracks/close"))
    ).toBe(true);
  });

  it("Q25.2: enforces zero-wake WS frame handling, frame-size & rate guards, newest-120 Shift Chat ordering + 200-cap, 25-peer voice cap, 120-socket 4429 cap, and 50-lobby / 120-board StationHubDO caps", async () => {
    (globalThis as { WebSocketPair?: unknown }).WebSocketPair = TestWebSocketPair;
    const { env, stats, roomsByName } = await createStatefulWorkerEnv();
    const roomKey = "lobby:GRP_DEFAULT:KDAL:LINE MX";
    const roomId = "lobby:KDAL:LINE MX";
    const roomStub = env.CREW_ROOMS.get(env.CREW_ROOMS.idFromName(roomKey));

    // 1. buildScopedDoRoomId rejects malformed/oversized/1-char lobby labels
    expect(buildScopedDoRoomId("GRP_DEFAULT", "KDAL", "lobby:KDAL:A")).toBeNull();
    expect(buildScopedDoRoomId("GRP_DEFAULT", "KDAL", "lobby:KDAL:BAD!NAME")).toBeNull();
    expect(
      buildScopedDoRoomId("GRP_DEFAULT", "KDAL", `lobby:KDAL:${"X".repeat(25)}`)
    ).toBeNull();
    expect(buildScopedDoRoomId("GRP_DEFAULT", "KDAL", roomId)?.clientRoomId).toBe(
      roomId
    );

    // 2. Connect 26 peers; verify 25 join voice and 26th gets voice_cap_reached while chat stays live
    for (let i = 1; i <= MAX_ROOM_VOICE_PEERS + 1; i++) {
      const res = await roomStub.fetch(
        new Request(
          `https://internal/ws?groupId=GRP_DEFAULT&tokenVersion=1&roomId=${encodeURIComponent(
            roomId
          )}&station=KDAL&clientId=cli_${i}&deviceId=dev_${i}&name=TECH_${i}&inView=1`,
          { headers: { Upgrade: "websocket" } }
        )
      );
      expect(res.status).toBe(101);
    }

    const entry = roomsByName.get(roomKey)!;
    const activeSockets = entry.inspect.getSockets();
    const policyFetchesBeforeFrames = stats.policyMapFetches;

    // Oversized > 4096-byte WS frame is rejected before JSON.parse without waking GlobalAdminDO
    await entry.do.webSocketMessage(
      activeSockets[0]! as unknown as WebSocket,
      `{"type":"chat","text":"${"A".repeat(4200)}"}`
    );
    expect(
      activeSockets[0]!.sentMessages.some((m) => m.includes("FRAME_TOO_LARGE"))
    ).toBe(true);
    expect(stats.policyMapFetches).toBe(policyFetchesBeforeFrames);

    for (let i = 0; i < MAX_ROOM_VOICE_PEERS; i++) {
      await entry.do.webSocketMessage(
        activeSockets[i]! as unknown as WebSocket,
        JSON.stringify({
          type: "voice_state",
          voiceJoined: true,
          talking: false,
          hotMic: false,
          sfuSessionId: `sfu_${i}`,
          audioTrackName: `mic_${i}`
        })
      );
    }
    const peer26 = activeSockets[MAX_ROOM_VOICE_PEERS]!;
    peer26.sentMessages.length = 0;
    await entry.do.webSocketMessage(
      peer26 as unknown as WebSocket,
      JSON.stringify({
        type: "voice_state",
        voiceJoined: true,
        talking: false,
        hotMic: false,
        sfuSessionId: "sfu_26",
        audioTrackName: "mic_26"
      })
    );
    expect(
      peer26.sentMessages.some((m) => m.includes('"type":"voice_cap_reached"'))
    ).toBe(true);
    expect(peer26.closedCode).toBeNull();
    expect(stats.policyMapFetches).toBe(policyFetchesBeforeFrames);

    // 3. Shift Chat ordering & rolling cap: insert 150 messages across distinct sockets -> newest 120 (#31..#150) in ASC order
    let baseNow = Date.now();
    for (let m = 1; m <= 150; m++) {
      baseNow += 10;
      vi.spyOn(Date, "now").mockReturnValue(baseNow);
      const senderSocket = activeSockets[m % MAX_ROOM_VOICE_PEERS]!;
      await entry.do.webSocketMessage(
        senderSocket as unknown as WebSocket,
        JSON.stringify({ type: "chat", text: `MSG_${m}` })
      );
    }

    // Connect socket #27 to inspect init.messages
    await roomStub.fetch(
      new Request(
        `https://internal/ws?groupId=GRP_DEFAULT&tokenVersion=1&roomId=${encodeURIComponent(
          roomId
        )}&station=KDAL&clientId=cli_27&deviceId=dev_27&name=TECH_27&inView=1`,
        { headers: { Upgrade: "websocket" } }
      )
    );
    const sock27 = entry.inspect.getSockets()[26]!;
    const initPayload = JSON.parse(sock27.sentMessages[0]!) as {
      messages: { text: string }[];
    };
    expect(initPayload.messages).toHaveLength(120);
    expect(initPayload.messages[0]!.text).toBe("MSG_31");
    expect(initPayload.messages[119]!.text).toBe("MSG_150");

    // 4. Fill remaining sockets up to MAX_ROOM_SOCKETS (120); verify 121st socket closes with 4429
    for (let i = 28; i <= MAX_ROOM_SOCKETS; i++) {
      await roomStub.fetch(
        new Request(
          `https://internal/ws?groupId=GRP_DEFAULT&tokenVersion=1&roomId=${encodeURIComponent(
            roomId
          )}&station=KDAL&clientId=cli_${i}&deviceId=dev_${i}&name=TECH_${i}&inView=1`,
          { headers: { Upgrade: "websocket" } }
        )
      );
    }
    await roomStub.fetch(
      new Request(
        `https://internal/ws?groupId=GRP_DEFAULT&tokenVersion=1&roomId=${encodeURIComponent(
          roomId
        )}&station=KDAL&clientId=cli_overflow&deviceId=dev_overflow&name=OVERFLOW&inView=1`,
        { headers: { Upgrade: "websocket" } }
      )
    );
    const allRecordedSockets = entry.inspect.getSockets();
    const overflowSocket = allRecordedSockets[allRecordedSockets.length - 1]!;
    expect(overflowSocket.closedCode).toBe(4429);

    // 5. StationHubDO /notify enforces 50-lobby cap & /aircraft-upsert enforces 120-aircraft board cap
    const hubStub = env.STATION_HUBS.get(
      env.STATION_HUBS.idFromName("hub:GRP_DEFAULT:KHOU")
    );
    for (let l = 1; l <= MAX_STATION_CUSTOM_LOBBIES; l++) {
      const label = `BAY ${l}`;
      const notifyOk = await hubStub.fetch("https://internal/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: `lobby:KHOU:${label}`,
          lobbyName: label,
          crewCount: 1,
          voiceCount: 0
        })
      });
      expect(notifyOk.status).toBe(200);
    }
    const notify51 = await hubStub.fetch("https://internal/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        roomId: "lobby:KHOU:BAY 51",
        lobbyName: "BAY 51",
        crewCount: 1,
        voiceCount: 0
      })
    });
    expect(notify51.status).toBe(429);

    for (let a = 1; a <= MAX_STATION_BOARD_AIRCRAFT + 5; a++) {
      const upsertRes = await hubStub.fetch("https://internal/aircraft-upsert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tail: `N${1000 + a}W`,
          turnId: `t_${a}`,
          stationIcao: "KHOU",
          fleet: "737-800",
          area: "LINE",
          status: "GREEN",
          crewNames: ["SMITH J"],
          crewCount: 1,
          lastActionAt: baseNow - (200 - a) * 1000
        })
      });
      expect(upsertRes.status).toBe(200);
    }
    const boardRes = await hubStub.fetch("https://internal/live-board");
    const boardBody = (await boardRes.json()) as { aircraft: { tail: string }[] };
    expect(boardBody.aircraft).toHaveLength(MAX_STATION_BOARD_AIRCRAFT);
    expect(boardBody.aircraft.some((r) => r.tail === "N1001W")).toBe(false);
    expect(boardBody.aircraft[0]!.tail).toBe(`N${1000 + MAX_STATION_BOARD_AIRCRAFT + 5}W`);
  });
});
