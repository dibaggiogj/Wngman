import {
  CREW_ROOM_POLICY_CHECK_MS,
  MAX_ROOM_VOICE_PEERS,
  MAX_WS_FRAME_BYTES,
  STALE_AC_RETENTION_MS,
  errorJson,
  getStationHubStub,
  jsonResponse,
  type WorkerEnv
} from "./types";

export interface SocketAttachment {
  groupId: string;
  tokenVersion: number;
  roomId: string;
  station: string;
  clientId: string;
  deviceId: string;
  memberId?: string;
  name: string;
  inView: boolean;
  superseded: boolean;
  voiceJoined: boolean;
  talking: boolean;
  hotMic: boolean;
  sfuSessionId: string;
  audioTrackName: string;
}

export interface RosterMemberPayload {
  readonly clientId: string;
  readonly deviceId?: string;
  readonly memberId?: string;
  readonly name: string;
  readonly voiceJoined: boolean;
  readonly talking: boolean;
  readonly hotMic: boolean;
  readonly sfuSessionId: string;
  readonly audioTrackName: string;
}

interface VerifyVoiceTrackPair {
  readonly sessionId: string;
  readonly trackName: string;
}

const MAX_REVOKE_CLOSE_MIDS = 25;
const WS_CONTROL_WINDOW_MS = 10_000;
const WS_CONTROL_MAX_FRAMES = 60;
const WS_CONTROL_MAX_BUCKETS = 512;

export function checkWsFrameGuard(
  buckets: Map<string, number[]>,
  socketKey: string,
  rawMessage: string,
  nowMs: number
): { readonly ok: true } | { readonly ok: false; readonly code: "FRAME_TOO_LARGE" | "RATE_LIMITED" } {
  if (
    rawMessage.length > MAX_WS_FRAME_BYTES ||
    new TextEncoder().encode(rawMessage).byteLength > MAX_WS_FRAME_BYTES
  ) {
    return { ok: false, code: "FRAME_TOO_LARGE" };
  }
  const cutoff = nowMs - WS_CONTROL_WINDOW_MS;
  const existing = (buckets.get(socketKey) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= WS_CONTROL_MAX_FRAMES) {
    buckets.set(socketKey, existing);
    return { ok: false, code: "RATE_LIMITED" };
  }
  if (!buckets.has(socketKey) && buckets.size >= WS_CONTROL_MAX_BUCKETS) {
    const firstKey = buckets.keys().next().value;
    if (firstKey) buckets.delete(firstKey);
  }
  existing.push(nowMs);
  buckets.set(socketKey, existing);
  return { ok: true };
}

export function buildRosterFromSockets(sockets: readonly WebSocket[]): RosterMemberPayload[] {
  const list: RosterMemberPayload[] = [];
  for (const ws of sockets) {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !att.clientId || att.superseded) continue;
    if (!att.inView && !att.voiceJoined) continue;
    list.push({
      clientId: att.clientId,
      ...(att.memberId ? { memberId: att.memberId } : { deviceId: att.deviceId || att.clientId }),
      name: att.name || "MECH",
      voiceJoined: Boolean(att.voiceJoined),
      talking: Boolean(att.talking && att.voiceJoined),
      hotMic: Boolean(att.hotMic && att.voiceJoined),
      sfuSessionId: att.voiceJoined ? att.sfuSessionId : "",
      audioTrackName: att.voiceJoined ? att.audioTrackName : ""
    });
  }
  return list;
}

export function countUniqueSocketDevices(sockets: readonly WebSocket[]): number {
  const devices = new Set<string>();
  for (const ws of sockets) {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || att.superseded) continue;
    devices.add(att.deviceId || att.clientId);
  }
  return devices.size;
}

export function applySocketVoiceStateTransition(
  ws: WebSocket,
  att: SocketAttachment,
  msg: Record<string, unknown>,
  activeSockets: readonly WebSocket[]
): "applied" | "capped" {
  const wantsVoice = Boolean(msg.voiceJoined);
  if (wantsVoice && !att.voiceJoined) {
    const activeVoiceActors = new Set<string>();
    for (const peerWs of activeSockets) {
      if (peerWs === ws) continue;
      const peerAtt = peerWs.deserializeAttachment() as SocketAttachment | null;
      if (peerAtt && !peerAtt.superseded && peerAtt.voiceJoined) {
        activeVoiceActors.add(peerAtt.deviceId || peerAtt.clientId);
      }
    }
    const selfActor = att.deviceId || att.clientId;
    if (!activeVoiceActors.has(selfActor) && activeVoiceActors.size >= MAX_ROOM_VOICE_PEERS) {
      att.voiceJoined = false;
      att.talking = false;
      att.hotMic = false;
      att.sfuSessionId = "";
      att.audioTrackName = "";
      ws.serializeAttachment(att);
      try {
        ws.send(JSON.stringify({ type: "voice_cap_reached", maxVoice: MAX_ROOM_VOICE_PEERS }));
      } catch {
        // Ignore closed socket
      }
      return "capped";
    }
  }
  att.voiceJoined = wantsVoice;
  att.talking = Boolean(msg.talking && att.voiceJoined);
  att.hotMic = Boolean(msg.hotMic && att.voiceJoined);
  att.sfuSessionId = att.voiceJoined ? String(msg.sfuSessionId ?? "").slice(0, 96) : "";
  att.audioTrackName = att.voiceJoined ? String(msg.audioTrackName ?? "").slice(0, 64) : "";
  ws.serializeAttachment(att);
  return "applied";
}

export async function ensureCrewRoomAlarmScheduled(
  storage: DurableObjectStorage,
  activeSocketCount: number,
  nowMs = Date.now()
): Promise<void> {
  const existing = await storage.getAlarm();
  if (activeSocketCount > 0) {
    if (
      existing !== null &&
      existing > nowMs &&
      existing <= nowMs + CREW_ROOM_POLICY_CHECK_MS + 2_000
    ) {
      return;
    }
    const jitterMs = Math.floor(Math.random() * 1_500);
    await storage.setAlarm(nowMs + CREW_ROOM_POLICY_CHECK_MS + jitterMs);
    return;
  }
  const idleTarget = nowMs + STALE_AC_RETENTION_MS;
  if (
    existing !== null &&
    existing > nowMs + CREW_ROOM_POLICY_CHECK_MS + 5_000 &&
    Math.abs(existing - idleTarget) < 60_000
  ) {
    return;
  }
  await storage.setAlarm(idleTarget);
}

export interface HubChatMessageMeta {
  readonly lastMsgTs: number;
  readonly lastMsgId: string;
  readonly lastSenderDeviceId: string;
  readonly lastSenderName: string;
}

export class StationHubNotifyCoalescer {
  private lastSig = "";
  private lastAt = 0;
  private pending = false;

  private async postNow(
    env: WorkerEnv,
    groupId: string,
    roomId: string,
    station: string,
    voiceCount: number,
    crewCount: number,
    hotMicCount: number,
    msgMeta?: HubChatMessageMeta
  ): Promise<void> {
    this.lastSig = `${groupId}:${roomId}:${station}:${voiceCount}:${crewCount}:${hotMicCount}`;
    this.lastAt = Date.now();
    const hub = getStationHubStub(env, groupId, station);
    await hub
      .fetch("https://internal/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId,
          voiceCount,
          crewCount,
          hotMicCount,
          ...(msgMeta ?? {})
        })
      })
      .catch(() => {});
  }

  public async notify(params: {
    readonly ctx: DurableObjectState;
    readonly env: WorkerEnv;
    readonly groupId: string;
    readonly roomId: string;
    readonly station: string;
    readonly getCounts: () => {
      readonly voiceCount: number;
      readonly crewCount: number;
      readonly hotMicCount: number;
    };
    readonly msgMeta?: HubChatMessageMeta;
  }): Promise<void> {
    const { ctx, env, groupId, roomId, station, getCounts, msgMeta } = params;
    if (!groupId || !roomId || !station) return;
    const { voiceCount, crewCount, hotMicCount } = getCounts();
    const sig = `${groupId}:${roomId}:${station}:${voiceCount}:${crewCount}:${hotMicCount}`;

    if (msgMeta) {
      await this.postNow(env, groupId, roomId, station, voiceCount, crewCount, hotMicCount, msgMeta);
      return;
    }
    if (sig === this.lastSig) return;

    const elapsed = Date.now() - this.lastAt;
    if (elapsed >= 250 && !this.pending) {
      await this.postNow(env, groupId, roomId, station, voiceCount, crewCount, hotMicCount);
      return;
    }
    if (!this.pending) {
      this.pending = true;
      const waitMs = Math.max(40, 250 - elapsed);
      ctx.waitUntil(
        new Promise<void>((resolve) => setTimeout(resolve, waitMs)).then(async () => {
          this.pending = false;
          const next = getCounts();
          const nextSig = `${groupId}:${roomId}:${station}:${next.voiceCount}:${next.crewCount}:${next.hotMicCount}`;
          if (nextSig !== this.lastSig) {
            await this.postNow(
              env,
              groupId,
              roomId,
              station,
              next.voiceCount,
              next.crewCount,
              next.hotMicCount
            );
          }
        })
      );
    }
  }
}

export function buildWebSocketUpgradeResponse(clientWs: WebSocket): Response {
  try {
    return new Response(null, { status: 101, webSocket: clientWs });
  } catch {
    const fallback = new Response(null, { status: 200 });
    Object.defineProperty(fallback, "status", { value: 101 });
    Object.defineProperty(fallback, "webSocket", { value: clientWs });
    return fallback;
  }
}

export async function handleVerifyVoiceTracksRequest(
  request: Request,
  activeAttachments: readonly SocketAttachment[]
): Promise<Response> {
  if (request.method !== "POST") {
    return errorJson("METHOD NOT ALLOWED", "METHOD_NOT_ALLOWED", 405);
  }
  const body = (await request.json().catch(() => null)) as {
    callerDeviceId?: unknown;
    tracks?: unknown;
  } | null;
  const callerDeviceId = String(body?.callerDeviceId ?? "").trim();
  if (!callerDeviceId) {
    return errorJson("MISSING CALLER DEVICE", "VOICE_CALLER_NOT_IN_ROOM", 403);
  }

  const callerPresent = activeAttachments.some(
    (att) =>
      !att.superseded &&
      (att.deviceId === callerDeviceId || att.clientId === callerDeviceId)
  );
  if (!callerPresent) {
    return errorJson(
      "VOICE ROOM CONNECTION REQUIRED",
      "VOICE_CALLER_NOT_IN_ROOM",
      403
    );
  }

  const rawTracks = Array.isArray(body?.tracks) ? body.tracks : [];
  if (rawTracks.length > 32) {
    return errorJson("TOO MANY VOICE TRACKS", "BAD_REQUEST", 400);
  }

  const rosterVoicePairs = new Set<string>();
  for (const att of activeAttachments) {
    if (att.superseded || !att.voiceJoined) continue;
    if (att.sfuSessionId && att.audioTrackName) {
      rosterVoicePairs.add(`${att.sfuSessionId}:${att.audioTrackName}`);
    }
  }

  for (const item of rawTracks) {
    const pair = item as Partial<VerifyVoiceTrackPair> | null;
    const sessionId = String(pair?.sessionId ?? "").trim();
    const trackName = String(pair?.trackName ?? "").trim();
    if (!sessionId || !trackName || !rosterVoicePairs.has(`${sessionId}:${trackName}`)) {
      return errorJson(
        "REMOTE VOICE TRACK NOT IN ACTIVE ROOM ROSTER",
        "SFU_TRACK_FORBIDDEN",
        403
      );
    }
  }

  return jsonResponse({ ok: true });
}

async function closeSfuTracksBatch(
  url: string,
  token: string,
  mids: readonly string[]
): Promise<void> {
  if (mids.length === 0) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        tracks: mids.map((mid) => ({ mid })),
        force: true
      }),
      signal: controller.signal
    });
  } catch {
    // Best-effort upstream teardown on socket revocation
  } finally {
    clearTimeout(timer);
  }
}

export async function teardownRevokedSfuSession(
  env: WorkerEnv,
  rawSessionId: string
): Promise<void> {
  const sessionId = rawSessionId.trim();
  if (!/^[a-zA-Z0-9_-]{6,128}$/.test(sessionId)) return;

  const realtimeAppId = (env.REALTIME_APP_ID ?? "").trim();
  const realtimeAppToken = (env.REALTIME_APP_TOKEN ?? "")
    .trim()
    .replace(/^Bearer\s+/i, "");
  if (!realtimeAppId || !realtimeAppToken) return;

  const closeUrl = `https://rtc.live.cloudflare.com/v1/apps/${encodeURIComponent(
    realtimeAppId
  )}/sessions/${encodeURIComponent(sessionId)}/tracks/close`;

  // Close published mic track ("0") first, then any pulled remote peer mids ("1".."25")
  await closeSfuTracksBatch(closeUrl, realtimeAppToken, ["0"]);
  const remoteMids = Array.from({ length: MAX_REVOKE_CLOSE_MIDS }, (_, idx) =>
    String(idx + 1)
  );
  await closeSfuTracksBatch(closeUrl, realtimeAppToken, remoteMids);
}
