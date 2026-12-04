import {
  checkEdgeRateLimit,
  signWngmanToken,
  timingSafeEqualStrings,
  verifyCrewRequest
} from "./auth";
import {
  errorJson,
  getAdminDoStub,
  getCrewRoomStub,
  getStationHubStub,
  jsonResponse,
  normalizeWorkerStationIcao,
  type WorkerEnv
} from "./types";

interface InviteMetaResponse {
  readonly version: number;
  readonly rotatedAt: string;
}

interface SanitizedSdp {
  readonly type: "offer" | "answer";
  readonly sdp: string;
}

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

async function getActiveInviteVersion(env: WorkerEnv): Promise<number> {
  try {
    const stub = getAdminDoStub(env);
    const res = await stub.fetch("https://internal/invite-version");
    if (!res.ok) return 1;
    const data = (await res.json()) as Partial<InviteMetaResponse>;
    return typeof data.version === "number" && data.version >= 1
      ? data.version
      : 1;
  } catch {
    return 1;
  }
}

function isRoomIdOwnedByStation(roomId: string, stationIcao: string): boolean {
  if (!roomId || stationIcao.length !== 4) return false;
  return (
    roomId.startsWith(`lobby:${stationIcao}:`) ||
    roomId.startsWith(`ac:${stationIcao}:`)
  );
}

function sanitizeTailParam(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const withN = clean.startsWith("N") ? clean : clean ? `N${clean}` : "";
  if (!/^N[1-9][0-9A-Z]{0,4}$/.test(withN) || withN.length < 2) {
    return "";
  }
  return withN;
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

export async function handleCrewUnlockRoute(
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (!checkEdgeRateLimit(`crew-unlock:${ip}`, 10, 60_000)) {
    return errorJson(
      "TOO MANY UNLOCK ATTEMPTS — WAIT 1 MINUTE",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const expectedCode = (env.CREW_INVITE_CODE ?? "").trim();
  const jwtSecret = (env.JWT_SECRET ?? "").trim();
  if (!expectedCode || jwtSecret.length < 16) {
    return errorJson(
      "CREW INVITE NOT CONFIGURED",
      "AUTH_UNCONFIGURED",
      503,
      request,
      env.APP_ENV
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    inviteCode?: unknown;
    deviceId?: unknown;
  };
  const submitted = String(body.inviteCode ?? "").trim();
  if (!submitted || !timingSafeEqualStrings(submitted, expectedCode)) {
    return errorJson(
      "INVALID CREW INVITE CODE",
      "CREW_ACCESS_DENIED",
      403,
      request,
      env.APP_ENV
    );
  }

  const version = await getActiveInviteVersion(env);
  const deviceId = String(body.deviceId ?? "").trim().slice(0, 48);
  const crewToken = await signWngmanToken(
    {
      role: "crew",
      v: version,
      ...(deviceId ? { deviceId } : {}),
      iat: Date.now()
    },
    jwtSecret
  );

  return jsonResponse({ ok: true, crewToken }, 200, request, env.APP_ENV);
}

export async function handleCommsAndVoiceRoutes(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const inviteVersion = await getActiveInviteVersion(env);
  const auth = await verifyCrewRequest(request, url, env, inviteVersion);
  if (!auth.ok) {
    return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
  }

  const path = url.pathname.replace(/\/+$/, "");

  // 1. StationHub Status Polling (3-second edge cache per station + room set)
  if (path === "/api/room/status" && request.method === "GET") {
    const station = normalizeWorkerStationIcao(
      url.searchParams.get("station") ?? ""
    );
    if (station.length !== 4) {
      return errorJson("INVALID STATION", "INVALID_STATION", 400, request, env.APP_ENV);
    }

    const rawRooms = (url.searchParams.get("rooms") ?? "")
      .split(",")
      .map((r) => r.trim())
      .filter((r) => isRoomIdOwnedByStation(r, station))
      .slice(0, 30)
      .sort();

    const edgeCache = getEdgeCache();
    const cacheKey = new Request(
      `https://cache.wngman.internal/hub-status/v2/${station}?r=${encodeURIComponent(rawRooms.join(","))}`
    );

    if (edgeCache) {
      const hit = await edgeCache.match(cacheKey);
      if (hit) {
        return jsonResponse(await hit.json(), 200, request, env.APP_ENV);
      }
    }

    const hub = getStationHubStub(env, station);
    const hubRes = await hub.fetch(
      `https://internal/status?rooms=${encodeURIComponent(rawRooms.join(","))}`
    );
    const data: unknown = await hubRes.json();

    if (edgeCache && hubRes.ok) {
      ctx.waitUntil(
        edgeCache.put(
          cacheKey,
          new Response(JSON.stringify(data), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=3"
            }
          })
        )
      );
    }
    return jsonResponse(data, hubRes.status, request, env.APP_ENV);
  }

  // 2. Station-Scoped Custom Lobby Creation
  if (path === "/api/lobbies/create" && request.method === "POST") {
    const ip = request.headers.get("CF-Connecting-IP") ?? "local";
    if (!checkEdgeRateLimit(`lobby-create:${ip}`, 15, 60_000)) {
      return errorJson("LOBBY RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }

    const body = (await request.json().catch(() => ({}))) as {
      station?: unknown;
      lobbyName?: unknown;
    };
    const station = normalizeWorkerStationIcao(String(body.station ?? ""));
    if (station.length !== 4) {
      return errorJson("INVALID STATION", "INVALID_STATION", 400, request, env.APP_ENV);
    }

    const hub = getStationHubStub(env, station);
    const hubRes = await hub.fetch("https://internal/create-lobby", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        station,
        lobbyName: String(body.lobbyName ?? "")
      })
    });
    const resData: unknown = await hubRes.json();
    return jsonResponse(resData, hubRes.status, request, env.APP_ENV);
  }

  // 3. Station-Isolated WebSocket Upgrade (/api/room/ws)
  if (path === "/api/room/ws" && request.method === "GET") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return errorJson("WEBSOCKET UPGRADE REQUIRED", "BAD_UPGRADE", 426, request, env.APP_ENV);
    }
    const station = normalizeWorkerStationIcao(
      url.searchParams.get("station") ?? ""
    );
    const roomId = (url.searchParams.get("roomId") ?? "").trim();
    if (!isRoomIdOwnedByStation(roomId, station)) {
      return errorJson(
        "STATION ROOM MISMATCH",
        "CROSS_STATION_FORBIDDEN",
        403,
        request,
        env.APP_ENV
      );
    }

    const doUrl = new URL("https://internal/ws");
    url.searchParams.forEach((v, k) => {
      if (k !== "token") doUrl.searchParams.set(k, v);
    });
    doUrl.searchParams.set("station", station);
    doUrl.searchParams.set("roomId", roomId);

    const stub = getCrewRoomStub(env, roomId);
    return stub.fetch(
      new Request(doUrl.toString(), {
        method: "GET",
        headers: request.headers
      })
    );
  }

  // 4. Shared Aircraft Sync Routes (/api/aircraft/*)
  if (path === "/api/aircraft/sync" && request.method === "GET") {
    const station = normalizeWorkerStationIcao(
      url.searchParams.get("station") ?? ""
    );
    const tail = sanitizeTailParam(url.searchParams.get("tail") ?? "");
    if (station.length !== 4 || !tail) {
      return errorJson("INVALID AIRCRAFT SYNC PARAMS", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const roomId = `ac:${station}:${tail}`;
    const stub = getCrewRoomStub(env, roomId);
    const doRes = await stub.fetch("https://internal/sync");
    return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
  }

  if (
    (path === "/api/aircraft/join" ||
      path === "/api/aircraft/update" ||
      path === "/api/aircraft/close") &&
    request.method === "POST"
  ) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const station = normalizeWorkerStationIcao(String(body.station ?? ""));
    const tail = sanitizeTailParam(String(body.tail ?? ""));
    if (station.length !== 4 || !tail) {
      return errorJson("INVALID AIRCRAFT PARAMS", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const canonicalRoomId = `ac:${station}:${tail}`;
    if (body.roomId && String(body.roomId) !== canonicalRoomId) {
      return errorJson("CROSS-STATION SYNC FORBIDDEN", "CROSS_STATION_FORBIDDEN", 403, request, env.APP_ENV);
    }

    const actionSlug = path.slice("/api/aircraft".length);
    const stub = getCrewRoomStub(env, canonicalRoomId);
    const doRes = await stub.fetch(`https://internal${actionSlug}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, roomId: canonicalRoomId, station, tail })
    });
    return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
  }

  // 5. Cloudflare TURN & Realtime SFU Voice Proxy (/api/voice/*)
  if (path.startsWith("/api/voice/")) {
    const ip = request.headers.get("CF-Connecting-IP") ?? "local";
    if (!checkEdgeRateLimit(`voice:${ip}`, 80, 60_000)) {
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
    const authOnlyHeaders = {
      Authorization: `Bearer ${realtimeAppToken}`
    };
    const authJsonHeaders = {
      ...authOnlyHeaders,
      "Content-Type": "application/json"
    };
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    if (path === "/api/voice/sfu/session" && request.method === "POST") {
      const sd = sanitizeSessionDescription(body.sessionDescription);
      const up = await fetchRtcUpstream(
        `${sfuBase}/sessions/new`,
        sd
          ? {
              method: "POST",
              headers: authJsonHeaders,
              body: JSON.stringify({ sessionDescription: sd })
            }
          : {
              method: "POST",
              headers: authOnlyHeaders
            }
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
          body: JSON.stringify({
            tracks,
            ...(sd ? { sessionDescription: sd } : {})
          })
        }
      );
      return relaySfuResponse(up, request, env.APP_ENV);
    }

    if (
      path === "/api/voice/sfu/renegotiate" &&
      (request.method === "PUT" || request.method === "POST")
    ) {
      const sd = sanitizeSessionDescription(body.sessionDescription);
      if (!sd) {
        return errorJson("MISSING SDP", "BAD_REQUEST", 400, request, env.APP_ENV);
      }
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
  }

  return errorJson("ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
