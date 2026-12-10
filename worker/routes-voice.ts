import { z } from "zod";
import { checkEdgeRateLimit, timingSafeEqualStrings } from "./auth";
import {
  buildScopedDoRoomId,
  errorJson,
  getCrewRoomStub,
  jsonResponse,
  normalizeWorkerStationIcao,
  type WorkerEnv
} from "./types";

export interface VoiceProxyActor {
  readonly actorKey: string;
  readonly groupId: string;
  readonly deviceId: string;
}

interface SanitizedSdp {
  readonly type: "offer" | "answer";
  readonly sdp: string;
}

interface TurnIceServerEntry {
  readonly urls: string | readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

const HANGAR_TLS_TURN_URL = "turns:turn.cloudflare.com:443?transport=tcp";
const NON_AUDIO_MEDIA_LINE_RE = /^\s*m=(?!audio\b)[a-z0-9_-]+/im;

const SfuLocalTrackSchema = z
  .object({
    location: z.literal("local"),
    mid: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{1,32}$/),
    trackName: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{2,64}$/)
  })
  .strict();

const SfuRemoteTrackSchema = z
  .object({
    location: z.literal("remote"),
    sessionId: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{6,128}$/),
    trackName: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{2,64}$/)
  })
  .strict();

const SfuNewTracksArraySchema = z
  .array(z.discriminatedUnion("location", [SfuLocalTrackSchema, SfuRemoteTrackSchema]))
  .min(1)
  .max(32);

const SfuCloseTracksArraySchema = z
  .array(
    z
      .object({
        mid: z
          .string()
          .trim()
          .regex(/^[a-zA-Z0-9_-]{1,32}$/)
      })
      .strict()
  )
  .min(1)
  .max(32);

function sanitizeSessionDescription(
  raw: unknown
): { readonly ok: true; readonly value: SanitizedSdp | null } | { readonly ok: false; readonly code: string; readonly error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "object") {
    return { ok: false, code: "BAD_REQUEST", error: "INVALID SDP PAYLOAD" };
  }
  const obj = raw as { type?: unknown; sdp?: unknown };
  const t = String(obj.type ?? "").toLowerCase();
  if (t !== "offer" && t !== "answer") {
    return { ok: false, code: "BAD_REQUEST", error: "INVALID SDP TYPE" };
  }
  if (typeof obj.sdp !== "string" || obj.sdp.length < 10 || obj.sdp.length > 65_536) {
    return { ok: false, code: "BAD_REQUEST", error: "INVALID SDP LENGTH" };
  }
  if (NON_AUDIO_MEDIA_LINE_RE.test(obj.sdp)) {
    return {
      ok: false,
      code: "AUDIO_ONLY_SDP_REQUIRED",
      error: "NON-AUDIO WEBRTC MEDIA LINES FORBIDDEN"
    };
  }
  return { ok: true, value: { type: t, sdp: obj.sdp } };
}

function sanitizeSfuSessionId(raw: unknown): string {
  const id = String(raw ?? "").trim();
  return /^[a-zA-Z0-9_-]{6,128}$/.test(id) ? id : "";
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

export async function signSfuSessionProof(
  secret: string,
  actorKey: string,
  sessionId: string
): Promise<string> {
  const cleanSecret = secret.trim();
  if (cleanSecret.length < 16 || !actorKey || !sessionId) return "";
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(cleanSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(`sfu:${actorKey}:${sessionId}`)
  );
  return bytesToHex(new Uint8Array(sig));
}

export async function verifySfuSessionProof(
  secret: string,
  actorKey: string,
  sessionId: string,
  providedProof: unknown
): Promise<boolean> {
  const candidate = String(providedProof ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(candidate)) return false;
  const expected = await signSfuSessionProof(secret, actorKey, sessionId);
  if (!expected) return false;
  return timingSafeEqualStrings(candidate, expected);
}

export function normalizeHangarTurnIceServers(
  rawIceServers: unknown
): TurnIceServerEntry[] {
  const entries = Array.isArray(rawIceServers)
    ? rawIceServers
    : rawIceServers && typeof rawIceServers === "object"
      ? [rawIceServers]
      : [];

  const normalized: TurnIceServerEntry[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as {
      urls?: unknown;
      username?: unknown;
      credential?: unknown;
    };
    const rawUrls = Array.isArray(item.urls)
      ? item.urls
      : typeof item.urls === "string"
        ? [item.urls]
        : [];
    const username =
      typeof item.username === "string" ? item.username.trim() : "";
    const credential =
      typeof item.credential === "string" ? item.credential.trim() : "";

    const tls443Urls = new Set<string>();
    for (const u of rawUrls) {
      if (typeof u !== "string") continue;
      const trimmed = u.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (
        lower.includes(":3478") ||
        lower.includes(":5349") ||
        lower.includes("transport=udp") ||
        lower.startsWith("stun:")
      ) {
        continue;
      }
      if (lower.startsWith("turns:") && lower.includes(":443")) {
        tls443Urls.add(trimmed);
      }
    }

    if (username && credential) {
      tls443Urls.add(HANGAR_TLS_TURN_URL);
      normalized.push({
        urls: Array.from(tls443Urls),
        username,
        credential
      });
    } else if (tls443Urls.size > 0) {
      normalized.push({ urls: Array.from(tls443Urls) });
    }
  }
  return normalized;
}

async function fetchRtcUpstream(
  url: string,
  init: RequestInit,
  timeoutMs = 8_000
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyRoomVoiceMembershipAndTracks(
  env: WorkerEnv,
  actor: VoiceProxyActor,
  rawStation: unknown,
  rawRoomId: unknown,
  remoteTracks: readonly { readonly sessionId: string; readonly trackName: string }[]
): Promise<{ readonly ok: true } | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }> {
  const station = normalizeWorkerStationIcao(String(rawStation ?? ""));
  const roomId = String(rawRoomId ?? "").trim();
  const scoped = buildScopedDoRoomId(actor.groupId, station, roomId);
  if (!scoped) {
    return {
      ok: false,
      status: 400,
      code: "BAD_REQUEST",
      error: "VALID VOICE ROOM CONTEXT REQUIRED"
    };
  }
  const stub = getCrewRoomStub(env, scoped.doRoomId);
  const doRes = await stub.fetch("https://internal/verify-voice-tracks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      callerDeviceId: actor.deviceId,
      tracks: remoteTracks
    })
  });
  if (!doRes.ok) {
    const errBody = (await doRes.json().catch(() => ({}))) as {
      code?: string;
      error?: string;
    };
    return {
      ok: false,
      status: doRes.status || 403,
      code:
        typeof errBody.code === "string" ? errBody.code : "SFU_TRACK_FORBIDDEN",
      error:
        typeof errBody.error === "string"
          ? errBody.error
          : "VOICE ROOM AUTHORIZATION FAILED"
    };
  }
  return { ok: true };
}

async function relaySfuResponse(
  up: Response | null,
  request: Request,
  appEnv?: string,
  extraOkFields?: Readonly<Record<string, unknown>>
): Promise<Response> {
  if (!up) {
    return errorJson("SFU TIMEOUT", "SFU_TIMEOUT", 504, request, appEnv);
  }
  const ct = (up.headers.get("content-type") ?? "").toLowerCase();
  const payload = ct.includes("application/json")
    ? ((await up.json().catch(() => ({}))) as Record<string, unknown>)
    : {};
  if (!up.ok) {
    const safeCode =
      up.status === 404
        ? "SFU_SESSION_NOT_FOUND"
        : up.status === 400
          ? "SFU_BAD_REQUEST"
          : `SFU_HTTP_${up.status}`;
    return errorJson(
      "VOICE CHANNEL REQUEST FAILED",
      safeCode,
      up.status >= 400 && up.status < 600 ? up.status : 502,
      request,
      appEnv
    );
  }
  return jsonResponse(
    extraOkFields ? { ...payload, ...extraOkFields } : payload,
    200,
    request,
    appEnv
  );
}

export async function handleVoiceProxySubroutes(
  request: Request,
  path: string,
  actor: VoiceProxyActor,
  env: WorkerEnv
): Promise<Response> {
  if (!checkEdgeRateLimit(`voice:${actor.actorKey}`, 80, 60_000)) {
    return errorJson(
      "VOICE RATE LIMIT EXCEEDED",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  if (path === "/api/voice/turn" && request.method === "POST") {
    if (
      !checkEdgeRateLimit(`turn-dev:${actor.actorKey}`, 12, 10 * 60_000) ||
      !checkEdgeRateLimit(`turn-grp:${actor.groupId}`, 120, 10 * 60_000)
    ) {
      return errorJson(
        "VOICE RELAY RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }

    const roomCheck = await verifyRoomVoiceMembershipAndTracks(
      env,
      actor,
      body.station,
      body.roomId,
      []
    );
    if (!roomCheck.ok) {
      return errorJson(
        roomCheck.error,
        roomCheck.code === "VOICE_CALLER_NOT_IN_ROOM"
          ? "TURN_ROOM_REQUIRED"
          : roomCheck.code,
        roomCheck.status,
        request,
        env.APP_ENV
      );
    }

    const turnTokenId = (env.TURN_TOKEN_ID ?? "").trim();
    const turnApiToken = (env.TURN_API_TOKEN ?? "")
      .trim()
      .replace(/^Bearer\s+/i, "");

    if (!turnTokenId || !turnApiToken) {
      return jsonResponse({ iceServers: [] }, 200, request, env.APP_ENV);
    }
    const turnRes = await fetchRtcUpstream(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(
        turnTokenId
      )}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${turnApiToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ ttl: 900 })
      }
    );
    const turnCt = (turnRes?.headers.get("content-type") ?? "").toLowerCase();
    if (!turnRes || !turnRes.ok || !turnCt.includes("application/json")) {
      return jsonResponse({ iceServers: [] }, 200, request, env.APP_ENV);
    }
    const turnPayload = (await turnRes.json().catch(() => null)) as {
      iceServers?: unknown;
    } | null;
    const iceServers = normalizeHangarTurnIceServers(turnPayload?.iceServers);
    return jsonResponse({ iceServers }, 200, request, env.APP_ENV);
  }

  const realtimeAppId = (env.REALTIME_APP_ID ?? "").trim();
  const realtimeAppToken = (env.REALTIME_APP_TOKEN ?? "")
    .trim()
    .replace(/^Bearer\s+/i, "");
  const jwtSecret = (env.JWT_SECRET ?? "").trim();

  if (!realtimeAppId || !realtimeAppToken || jwtSecret.length < 16) {
    return errorJson(
      "VOICE SERVICE UNAVAILABLE",
      "SFU_UNCONFIGURED",
      503,
      request,
      env.APP_ENV
    );
  }

  const sfuBase = `https://rtc.live.cloudflare.com/v1/apps/${encodeURIComponent(
    realtimeAppId
  )}`;
  const authOnlyHeaders = { Authorization: `Bearer ${realtimeAppToken}` };
  const authJsonHeaders = {
    ...authOnlyHeaders,
    "Content-Type": "application/json"
  };

  if (path === "/api/voice/sfu/session" && request.method === "POST") {
    const parsedSd = sanitizeSessionDescription(body.sessionDescription);
    if (!parsedSd.ok) {
      return errorJson(
        parsedSd.error,
        parsedSd.code,
        400,
        request,
        env.APP_ENV
      );
    }
    const up = await fetchRtcUpstream(
      `${sfuBase}/sessions/new`,
      parsedSd.value
        ? {
            method: "POST",
            headers: authJsonHeaders,
            body: JSON.stringify({ sessionDescription: parsedSd.value })
          }
        : { method: "POST", headers: authOnlyHeaders }
    );
    if (!up || !up.ok) {
      return relaySfuResponse(up, request, env.APP_ENV);
    }
    const ct = (up.headers.get("content-type") ?? "").toLowerCase();
    const payload = ct.includes("application/json")
      ? ((await up.json().catch(() => ({}))) as Record<string, unknown>)
      : {};
    const mintedSessionId = sanitizeSfuSessionId(payload.sessionId);
    if (!mintedSessionId) {
      return errorJson(
        "VOICE SESSION CREATE FAILED",
        "SFU_BAD_UPSTREAM",
        502,
        request,
        env.APP_ENV
      );
    }
    const sessionProof = await signSfuSessionProof(
      jwtSecret,
      actor.actorKey,
      mintedSessionId
    );
    return jsonResponse(
      {
        sessionId: mintedSessionId,
        sessionProof,
        ...(payload.sessionDescription
          ? { sessionDescription: payload.sessionDescription }
          : {})
      },
      200,
      request,
      env.APP_ENV
    );
  }

  const sessionId = sanitizeSfuSessionId(body.sessionId);
  if (!sessionId) {
    return errorJson(
      "INVALID SFU SESSION ID",
      "BAD_REQUEST",
      400,
      request,
      env.APP_ENV
    );
  }

  const proofOk = await verifySfuSessionProof(
    jwtSecret,
    actor.actorKey,
    sessionId,
    body.sessionProof
  );
  if (!proofOk) {
    return errorJson(
      "SFU SESSION OWNERSHIP INVALID",
      "SFU_SESSION_FORBIDDEN",
      403,
      request,
      env.APP_ENV
    );
  }

  if (path === "/api/voice/sfu/tracks/new" && request.method === "POST") {
    const parsedSd = sanitizeSessionDescription(body.sessionDescription);
    if (!parsedSd.ok) {
      return errorJson(
        parsedSd.error,
        parsedSd.code,
        400,
        request,
        env.APP_ENV
      );
    }
    const parsedTracks = SfuNewTracksArraySchema.safeParse(body.tracks);
    if (!parsedTracks.success) {
      return errorJson(
        "INVALID SFU TRACK DESCRIPTORS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }
    const tracks = parsedTracks.data;
    const remoteTracks = tracks.filter(
      (t): t is z.infer<typeof SfuRemoteTrackSchema> => t.location === "remote"
    );
    if (remoteTracks.length > 0) {
      const rosterCheck = await verifyRoomVoiceMembershipAndTracks(
        env,
        actor,
        body.station,
        body.roomId,
        remoteTracks.map((t) => ({
          sessionId: t.sessionId,
          trackName: t.trackName
        }))
      );
      if (!rosterCheck.ok) {
        return errorJson(
          rosterCheck.error,
          rosterCheck.code,
          rosterCheck.status,
          request,
          env.APP_ENV
        );
      }
    }

    const up = await fetchRtcUpstream(
      `${sfuBase}/sessions/${encodeURIComponent(sessionId)}/tracks/new`,
      {
        method: "POST",
        headers: authJsonHeaders,
        body: JSON.stringify({
          tracks,
          ...(parsedSd.value ? { sessionDescription: parsedSd.value } : {})
        })
      }
    );
    return relaySfuResponse(up, request, env.APP_ENV);
  }

  if (
    path === "/api/voice/sfu/renegotiate" &&
    (request.method === "PUT" || request.method === "POST")
  ) {
    const parsedSd = sanitizeSessionDescription(body.sessionDescription);
    if (!parsedSd.ok || !parsedSd.value) {
      return errorJson(
        parsedSd.ok ? "MISSING SDP" : parsedSd.error,
        parsedSd.ok ? "BAD_REQUEST" : parsedSd.code,
        400,
        request,
        env.APP_ENV
      );
    }
    const up = await fetchRtcUpstream(
      `${sfuBase}/sessions/${encodeURIComponent(sessionId)}/renegotiate`,
      {
        method: "PUT",
        headers: authJsonHeaders,
        body: JSON.stringify({ sessionDescription: parsedSd.value })
      }
    );
    return relaySfuResponse(up, request, env.APP_ENV);
  }

  if (
    path === "/api/voice/sfu/tracks/close" &&
    (request.method === "PUT" || request.method === "POST")
  ) {
    const parsedSd = sanitizeSessionDescription(body.sessionDescription);
    if (!parsedSd.ok) {
      return errorJson(
        parsedSd.error,
        parsedSd.code,
        400,
        request,
        env.APP_ENV
      );
    }
    const parsedTracks = SfuCloseTracksArraySchema.safeParse(body.tracks);
    if (!parsedTracks.success) {
      return errorJson(
        "INVALID SFU CLOSE TRACKS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }
    const up = await fetchRtcUpstream(
      `${sfuBase}/sessions/${encodeURIComponent(sessionId)}/tracks/close`,
      {
        method: "PUT",
        headers: authJsonHeaders,
        body: JSON.stringify({
          tracks: parsedTracks.data,
          force: Boolean(body.force),
          ...(parsedSd.value ? { sessionDescription: parsedSd.value } : {})
        })
      }
    );
    return relaySfuResponse(up, request, env.APP_ENV);
  }

  return errorJson("ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
