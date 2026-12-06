import { checkEdgeRateLimit } from "./auth";
import { errorJson, jsonResponse, type WorkerEnv } from "./types";

interface SanitizedSdp {
  readonly type: "offer" | "answer";
  readonly sdp: string;
}

function sanitizeSessionDescription(raw: unknown): SanitizedSdp | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as { type?: unknown; sdp?: unknown };
  const t = String(obj.type ?? "").toLowerCase();
  if (t !== "offer" && t !== "answer") return null;
  if (typeof obj.sdp !== "string" || obj.sdp.length < 10 || obj.sdp.length > 65_536) {
    return null;
  }
  return { type: t, sdp: obj.sdp };
}

function sanitizeSfuSessionId(raw: unknown): string {
  const id = String(raw ?? "").trim();
  return /^[a-zA-Z0-9_-]{6,128}$/.test(id) ? id : "";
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

async function relaySfuResponse(
  up: Response | null,
  request: Request,
  appEnv?: string
): Promise<Response> {
  if (!up) {
    return errorJson("SFU TIMEOUT", "SFU_TIMEOUT", 504, request, appEnv);
  }
  const payload = (await up.json().catch(() => ({}))) as Record<string, unknown>;
  if (!up.ok) {
    const desc =
      typeof payload.errorDescription === "string"
        ? payload.errorDescription
        : typeof payload.error === "string"
          ? payload.error
          : `SFU UPSTREAM HTTP ${up.status}`;
    const code =
      typeof payload.errorCode === "string"
        ? payload.errorCode
        : `SFU_HTTP_${up.status}`;
    return jsonResponse({ ...payload, error: desc, code }, up.status, request, appEnv);
  }
  return jsonResponse(payload, 200, request, appEnv);
}

export async function handleVoiceProxySubroutes(
  request: Request,
  path: string,
  actorKey: string,
  env: WorkerEnv
): Promise<Response> {
  if (!checkEdgeRateLimit(`voice:${actorKey}`, 80, 60_000)) {
    return errorJson("VOICE RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
  }

  const turnTokenId = (env.TURN_TOKEN_ID ?? "").trim();
  const turnApiToken = (env.TURN_API_TOKEN ?? "").trim().replace(/^Bearer\s+/i, "");

  if (path === "/api/voice/turn" && request.method === "POST") {
    if (!turnTokenId || !turnApiToken) {
      return jsonResponse(
        { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] },
        200,
        request,
        env.APP_ENV
      );
    }
    const turnRes = await fetchRtcUpstream(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(turnTokenId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${turnApiToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ ttl: 3600 })
      }
    );
    if (!turnRes || !turnRes.ok) {
      return jsonResponse(
        { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] },
        200,
        request,
        env.APP_ENV
      );
    }
    return jsonResponse(await turnRes.json(), 200, request, env.APP_ENV);
  }

  const realtimeAppId = (env.REALTIME_APP_ID ?? "").trim();
  const realtimeAppToken = (env.REALTIME_APP_TOKEN ?? "")
    .trim()
    .replace(/^Bearer\s+/i, "");

  if (!realtimeAppId || !realtimeAppToken) {
    return errorJson(
      "REALTIME SFU NOT CONFIGURED",
      "SFU_UNCONFIGURED",
      503,
      request,
      env.APP_ENV
    );
  }

  const sfuBase = `https://rtc.live.cloudflare.com/v1/apps/${encodeURIComponent(realtimeAppId)}`;
  const authOnlyHeaders = { Authorization: `Bearer ${realtimeAppToken}` };
  const authJsonHeaders = { ...authOnlyHeaders, "Content-Type": "application/json" };
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  if (path === "/api/voice/sfu/session" && request.method === "POST") {
    const sd = sanitizeSessionDescription(body.sessionDescription);
    const up = await fetchRtcUpstream(
      `${sfuBase}/sessions/new`,
      sd
        ? { method: "POST", headers: authJsonHeaders, body: JSON.stringify({ sessionDescription: sd }) }
        : { method: "POST", headers: authOnlyHeaders }
    );
    return relaySfuResponse(up, request, env.APP_ENV);
  }

  const sessionId = sanitizeSfuSessionId(body.sessionId);
  if (!sessionId) {
    return errorJson("INVALID SFU SESSION ID", "BAD_REQUEST", 400, request, env.APP_ENV);
  }

  if (path === "/api/voice/sfu/tracks/new" && request.method === "POST") {
    const sd = sanitizeSessionDescription(body.sessionDescription);
    const tracks = Array.isArray(body.tracks) ? body.tracks.slice(0, 32) : [];
    const up = await fetchRtcUpstream(
      `${sfuBase}/sessions/${encodeURIComponent(sessionId)}/tracks/new`,
      {
        method: "POST",
        headers: authJsonHeaders,
        body: JSON.stringify({ tracks, ...(sd ? { sessionDescription: sd } : {}) })
      }
    );
    return relaySfuResponse(up, request, env.APP_ENV);
  }

  if (
    path === "/api/voice/sfu/renegotiate" &&
    (request.method === "PUT" || request.method === "POST")
  ) {
    const sd = sanitizeSessionDescription(body.sessionDescription);
    if (!sd) return errorJson("MISSING SDP", "BAD_REQUEST", 400, request, env.APP_ENV);
    const up = await fetchRtcUpstream(
      `${sfuBase}/sessions/${encodeURIComponent(sessionId)}/renegotiate`,
      {
        method: "PUT",
        headers: authJsonHeaders,
        body: JSON.stringify({ sessionDescription: sd })
      }
    );
    return relaySfuResponse(up, request, env.APP_ENV);
  }

  if (
    path === "/api/voice/sfu/tracks/close" &&
    (request.method === "PUT" || request.method === "POST")
  ) {
    const sd = sanitizeSessionDescription(body.sessionDescription);
    const tracks = Array.isArray(body.tracks) ? body.tracks.slice(0, 32) : [];
    const up = await fetchRtcUpstream(
      `${sfuBase}/sessions/${encodeURIComponent(sessionId)}/tracks/close`,
      {
        method: "PUT",
        headers: authJsonHeaders,
        body: JSON.stringify({
          tracks,
          force: Boolean(body.force),
          ...(sd ? { sessionDescription: sd } : {})
        })
      }
    );
    return relaySfuResponse(up, request, env.APP_ENV);
  }

  return errorJson("ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
