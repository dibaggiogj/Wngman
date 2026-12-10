import { errorJson, jsonResponse, type WorkerEnv } from "./types";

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
