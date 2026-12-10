import {
  checkEdgeRateLimit,
  isRateBucketExhausted,
  recordRateBucketFailure,
  signWngmanToken,
  verifyCrewRequest,
  verifyWngmanToken
} from "./auth";
import {
  CrewCheckinBodySchema,
  CrewUnlockBodySchema,
  getCachedGroupPolicyMap,
  shouldThrottleDeviceCheckin,
  unpackCrewInviteQrToken,
  type RedeemUnlockResult
} from "./crew-groups";
import { handleVoiceProxySubroutes } from "./routes-voice";
import {
  buildEnvCacheUrl,
  buildLiveBoardEdgeCacheUrl,
  buildScopedDoRoomId,
  errorJson,
  getAdminDoStub,
  getCrewRoomStub,
  getStationHubStub,
  isAllowedOrigin,
  jsonResponse,
  normalizeAppEnv,
  normalizeWorkerAircraftTail,
  normalizeWorkerStationIcao,
  type WorkerEnv
} from "./types";

const UNLOCK_FAIL_MAX = 5;
const UNLOCK_COARSE_IP_FAIL_MAX = 40;
const UNLOCK_LOCKOUT_MS = 15 * 60 * 1000;

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

function sanitizeTailParam(raw: string): string {
  return normalizeWorkerAircraftTail(raw);
}

export async function handleCrewUnlockRoute(
  request: Request,
  env: WorkerEnv
): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  const coarseIpBucketKey = `crew-unlock-ip:${ip}`;
  if (isRateBucketExhausted(coarseIpBucketKey, UNLOCK_COARSE_IP_FAIL_MAX)) {
    return errorJson(
      "TOO MANY UNLOCK ATTEMPTS — WAIT 15 MINUTES",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const jwtSecret = (env.JWT_SECRET ?? "").trim();
  if (jwtSecret.length < 16) {
    return errorJson(
      "CREW INVITE NOT CONFIGURED",
      "AUTH_UNCONFIGURED",
      503,
      request,
      env.APP_ENV
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = CrewUnlockBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return errorJson("INVALID UNLOCK PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
  }

  const { inviteCode, qrPayload, deviceId, currentGroupId, confirmSwitch } = parsed.data;
  const cleanDeviceId = deviceId.trim().slice(0, 48);
  const failBucketKey = `crew-unlock-fail:${ip}:${cleanDeviceId}`;
  if (isRateBucketExhausted(failBucketKey, UNLOCK_FAIL_MAX)) {
    return errorJson(
      "TOO MANY UNLOCK ATTEMPTS — WAIT 15 MINUTES",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const candidateQr = (qrPayload ?? "").trim() || (inviteCode ?? "").trim();
  const isQrInput =
    Boolean(qrPayload?.trim()) ||
    candidateQr.startsWith("WNGCREW2:") ||
    candidateQr.startsWith("wng_");

  const adminStub = getAdminDoStub(env);
  let doPayload: Record<string, unknown>;
  let validSignedQr = false;

  if (isQrInput) {
    const innerToken = unpackCrewInviteQrToken(candidateQr);
    const verified = innerToken ? await verifyWngmanToken(innerToken, jwtSecret) : null;
    const expectedEnv = normalizeAppEnv(env.APP_ENV);
    if (
      !verified ||
      verified.role !== "crew" ||
      (verified.env && verified.env !== expectedEnv)
    ) {
      recordRateBucketFailure(failBucketKey, UNLOCK_LOCKOUT_MS);
      recordRateBucketFailure(coarseIpBucketKey, UNLOCK_LOCKOUT_MS);
      return errorJson("INVALID CREW INVITE QR", "CREW_TOKEN_INVALID", 403, request, env.APP_ENV);
    }
    if (verified.typ === "crew_session" || (!verified.typ && Boolean(verified.deviceId))) {
      return errorJson(
        "SESSION TOKEN CANNOT BE USED AS AN INVITE QR",
        "CREW_SESSION_NOT_INVITE",
        403,
        request,
        env.APP_ENV
      );
    }
    validSignedQr = true;
    doPayload = {
      mode: "qr",
      ...(verified.g ? { groupId: verified.g } : {}),
      tokenVersion: verified.v ?? 1,
      deviceId: cleanDeviceId,
      ...(currentGroupId ? { currentGroupId } : {}),
      ...(confirmSwitch !== undefined ? { confirmSwitch } : {})
    };
  } else {
    const submittedCode = (inviteCode ?? "").trim();
    if (!submittedCode) {
      return errorJson("ENTER A CREW INVITE CODE", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    doPayload = {
      mode: "code",
      backupCode: submittedCode,
      deviceId: cleanDeviceId,
      ...(currentGroupId ? { currentGroupId } : {}),
      ...(confirmSwitch !== undefined ? { confirmSwitch } : {})
    };
  }

  const doRes = await adminStub.fetch("https://internal/groups/unlock", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(doPayload)
  });
  const result = (await doRes.json()) as RedeemUnlockResult;

  if (!result.ok) {
    if (
      !validSignedQr &&
      (result.code === "CREW_ACCESS_DENIED" || result.code === "CREW_TOKEN_INVALID")
    ) {
      recordRateBucketFailure(failBucketKey, UNLOCK_LOCKOUT_MS);
      recordRateBucketFailure(coarseIpBucketKey, UNLOCK_LOCKOUT_MS);
    }
    return errorJson(result.error, result.code, result.status, request, env.APP_ENV);
  }

  if (result.requiresSwitchConfirm) {
    return jsonResponse(
      { ok: true, requiresSwitchConfirm: true, groupId: result.groupId },
      200,
      request,
      env.APP_ENV
    );
  }

  const now = Date.now();
  const safeEnv = normalizeAppEnv(env.APP_ENV);
  await shouldThrottleDeviceCheckin(result.groupId, cleanDeviceId, now, env.APP_ENV);

  const CREW_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const crewToken = await signWngmanToken(
    {
      role: "crew",
      typ: "crew_session",
      env: safeEnv,
      g: result.groupId,
      v: result.version,
      deviceId: cleanDeviceId,
      iat: now,
      exp: now + CREW_SESSION_TTL_MS
    },
    jwtSecret
  );
  const inviteToken = result.isGrace
    ? undefined
    : await signWngmanToken(
        {
          role: "crew",
          typ: "crew_invite",
          env: safeEnv,
          g: result.groupId,
          v: result.version,
          iat: now
        },
        jwtSecret
      );

  return jsonResponse(
    {
      ok: true,
      crewToken,
      ...(inviteToken ? { inviteToken } : {}),
      groupId: result.groupId,
      version: result.version,
      isGrace: result.isGrace,
      graceExpiresAt: result.graceExpiresAt
    },
    200,
    request,
    env.APP_ENV
  );
}

export async function handleCrewCheckinRoute(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx?: ExecutionContext
): Promise<Response> {
  const policyMap = await getCachedGroupPolicyMap(env);
  const auth = await verifyCrewRequest(request, url, env, policyMap);
  if (!auth.ok) {
    return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = CrewCheckinBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return errorJson("INVALID CHECKIN PAYLOAD", "BAD_REQUEST", 400, request, env.APP_ENV);
  }

  const deviceId = auth.payload.deviceId!.trim().slice(0, 48);
  const actorKey = `${auth.groupId}:${deviceId}`;
  if (!checkEdgeRateLimit(`crew-checkin:${actorKey}`, 10, 60_000)) {
    return errorJson("CHECKIN RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
  }

  if (
    await shouldThrottleDeviceCheckin(
      auth.groupId,
      deviceId,
      Date.now(),
      env.APP_ENV,
      ctx
    )
  ) {
    return jsonResponse({ ok: true, throttled: true }, 200, request, env.APP_ENV);
  }

  const adminStub = getAdminDoStub(env);
  const checkinWrite = adminStub
    .fetch("https://internal/groups/checkin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groupId: auth.groupId, deviceId })
    })
    .catch(() => {});
  if (ctx) {
    ctx.waitUntil(checkinWrite);
  } else {
    await checkinWrite;
  }
  return jsonResponse({ ok: true, throttled: false }, 200, request, env.APP_ENV);
}

export async function handleCommsAndVoiceRoutes(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "");

  // Group- & Station-Isolated WebSocket Upgrade via 30s Single-Use WS Ticket (/api/room/ws)
  if (path === "/api/room/ws" && request.method === "GET") {
    const wsOrigin = request.headers.get("Origin");
    if (!wsOrigin || !isAllowedOrigin(wsOrigin, env.APP_ENV)) {
      return errorJson(
        "VALID ORIGIN HEADER REQUIRED FOR WEBSOCKET",
        "FORBIDDEN_ORIGIN",
        403,
        null,
        env.APP_ENV
      );
    }
    if (url.searchParams.has("token")) {
      return errorJson(
        "QUERY TOKEN FORBIDDEN — USE WS TICKET",
        "CREW_QUERY_TOKEN_FORBIDDEN",
        401,
        request,
        env.APP_ENV
      );
    }
    const ticket = (url.searchParams.get("ticket") ?? "").trim();
    if (!ticket) {
      return errorJson(
        "SINGLE-USE WS TICKET REQUIRED",
        "WS_TICKET_REQUIRED",
        401,
        request,
        env.APP_ENV
      );
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return errorJson("WEBSOCKET UPGRADE REQUIRED", "BAD_UPGRADE", 426, request, env.APP_ENV);
    }
    const ip = request.headers.get("CF-Connecting-IP") ?? "local";
    if (!checkEdgeRateLimit(`ws-upgrade-ip:${ip}`, 60, 60_000)) {
      return errorJson("ROOM RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const ticketMatch = /^([A-Z0-9_-]{2,24})\.([0-9a-f]{32})$/i.exec(ticket);
    if (!ticketMatch) {
      return errorJson("INVALID WS TICKET", "INVALID_WS_TICKET", 403, request, env.APP_ENV);
    }
    const ticketGroupId = ticketMatch[1]!.toUpperCase();
    const station = normalizeWorkerStationIcao(url.searchParams.get("station") ?? "");
    const rawRoomId = (url.searchParams.get("roomId") ?? "").trim();
    const scoped = buildScopedDoRoomId(ticketGroupId, station, rawRoomId);
    if (!scoped) {
      return errorJson(
        "STATION ROOM MISMATCH",
        "CROSS_STATION_FORBIDDEN",
        403,
        request,
        env.APP_ENV
      );
    }
    const doUrl = new URL("https://internal/ws");
    doUrl.searchParams.set("ticket", ticket);
    doUrl.searchParams.set("station", station);
    doUrl.searchParams.set("roomId", scoped.clientRoomId);
    const stub = getCrewRoomStub(env, scoped.doRoomId);
    return stub.fetch(
      new Request(doUrl.toString(), { method: "GET", headers: request.headers })
    );
  }

  const policyMap = await getCachedGroupPolicyMap(env);
  const auth = await verifyCrewRequest(request, url, env, policyMap);
  if (!auth.ok) {
    return errorJson(auth.error, auth.code, auth.status, request, env.APP_ENV);
  }

  const actorDevice = auth.payload.deviceId!.trim().slice(0, 48);
  const actorKey = `${auth.groupId}:${actorDevice}`;

  // 1. StationHub Status Polling (3s edge cache keyed by groupId + station + rooms)
  if (path === "/api/room/status" && request.method === "GET") {
    if (!checkEdgeRateLimit(`room-status:${actorKey}`, 180, 60_000)) {
      return errorJson("STATUS RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const station = normalizeWorkerStationIcao(url.searchParams.get("station") ?? "");
    if (station.length !== 4) {
      return errorJson("INVALID STATION", "INVALID_STATION", 400, request, env.APP_ENV);
    }

    const rawRooms = (url.searchParams.get("rooms") ?? "")
      .split(",")
      .map((r) => buildScopedDoRoomId(auth.groupId, station, r.trim())?.clientRoomId ?? "")
      .filter(Boolean)
      .slice(0, 30)
      .sort();

    const graceMeta = auth.isGrace
      ? { isGrace: true, graceExpiresAt: auth.graceExpiresAt }
      : { isGrace: false, graceExpiresAt: null };

    const edgeCache = getEdgeCache();
    const cacheKey = new Request(
      buildEnvCacheUrl(
        env.APP_ENV,
        `hub-status/v4/${encodeURIComponent(auth.groupId)}/${station}`
      )
    );

    const filterStationHubPayload = (
      hubData: Record<string, unknown>
    ): Record<string, unknown> => {
      const allMap = (hubData.allRooms ?? hubData.statuses ?? {}) as Record<
        string,
        unknown
      >;
      const statuses: Record<string, unknown> = {};
      for (const roomId of rawRooms) {
        if (allMap[roomId] !== undefined) {
          statuses[roomId] = allMap[roomId];
        }
      }
      return {
        statuses,
        stationLobbies: Array.isArray(hubData.stationLobbies)
          ? hubData.stationLobbies
          : [],
        ...graceMeta
      };
    };

    if (edgeCache) {
      const hit = await edgeCache.match(cacheKey);
      if (hit) {
        const cachedHub = (await hit.json()) as Record<string, unknown>;
        return jsonResponse(
          filterStationHubPayload(cachedHub),
          200,
          request,
          env.APP_ENV
        );
      }
    }

    const hub = getStationHubStub(env, auth.groupId, station);
    const hubRes = await hub.fetch("https://internal/status");
    const data = (await hubRes.json()) as Record<string, unknown>;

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
    return jsonResponse(
      hubRes.ok ? filterStationHubPayload(data) : data,
      hubRes.status,
      request,
      env.APP_ENV
    );
  }

  // 2. Group- & Station-Scoped Custom Lobby Creation
  if (path === "/api/lobbies/create" && request.method === "POST") {
    if (!checkEdgeRateLimit(`lobby-create:${actorKey}`, 15, 60_000)) {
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

    const hub = getStationHubStub(env, auth.groupId, station);
    const hubRes = await hub.fetch("https://internal/create-lobby", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ station, lobbyName: String(body.lobbyName ?? "") })
    });
    const edgeCache = getEdgeCache();
    if (edgeCache && hubRes.ok) {
      ctx.waitUntil(
        edgeCache
          .delete(
            new Request(
              buildEnvCacheUrl(
                env.APP_ENV,
                `hub-status/v4/${encodeURIComponent(auth.groupId)}/${station}`
              )
            )
          )
          .catch(() => {})
      );
    }
    return jsonResponse(await hubRes.json(), hubRes.status, request, env.APP_ENV);
  }

  // 3. Header-Authenticated 30s Single-Use WS Ticket Minting (/api/room/ws-ticket)
  if (path === "/api/room/ws-ticket" && request.method === "POST") {
    if (!checkEdgeRateLimit(`ws-ticket:${actorKey}`, 60, 60_000)) {
      return errorJson("ROOM RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const station = normalizeWorkerStationIcao(String(body.station ?? ""));
    const rawRoomId = String(body.roomId ?? "").trim();
    const clientId = String(body.clientId ?? "").trim();
    if (clientId.length < 2) {
      return errorJson("CLIENT ID REQUIRED", "MISSING_CLIENT_ID", 400, request, env.APP_ENV);
    }
    const scoped = buildScopedDoRoomId(auth.groupId, station, rawRoomId);
    if (!scoped) {
      return errorJson(
        "STATION ROOM MISMATCH",
        "CROSS_STATION_FORBIDDEN",
        403,
        request,
        env.APP_ENV
      );
    }
    const stub = getCrewRoomStub(env, scoped.doRoomId);
    const doRes = await stub.fetch("https://internal/issue-ws-ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        groupId: auth.groupId,
        tokenVersion: auth.payload.v ?? 1,
        roomId: scoped.clientRoomId,
        station,
        clientId,
        deviceId: actorDevice,
        name: String(body.name ?? "MECH").trim().toUpperCase().slice(0, 32) || "MECH",
        inView: body.inView !== false
      })
    });
    return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
  }

  // 4. Shared Group-Isolated Aircraft Sync & LIVE BOARD Routes (/api/aircraft/*)
  if (path === "/api/aircraft/board" && request.method === "GET") {
    if (!checkEdgeRateLimit(`live-board:${actorKey}`, 180, 60_000)) {
      return errorJson(
        "LIVE BOARD RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const station = normalizeWorkerStationIcao(
      url.searchParams.get("station") ?? ""
    );
    if (station.length !== 4) {
      return errorJson(
        "INVALID STATION",
        "INVALID_STATION",
        400,
        request,
        env.APP_ENV
      );
    }

    const graceMeta = auth.isGrace
      ? { isGrace: true, graceExpiresAt: auth.graceExpiresAt }
      : { isGrace: false, graceExpiresAt: null };

    const edgeCache = getEdgeCache();
    const cacheKey = new Request(
      buildLiveBoardEdgeCacheUrl(auth.groupId, station, env.APP_ENV)
    );

    if (edgeCache) {
      const hit = await edgeCache.match(cacheKey);
      if (hit) {
        const cachedBoard = (await hit.json()) as Record<string, unknown>;
        return jsonResponse(
          { ...cachedBoard, ...graceMeta, cached: true },
          200,
          request,
          env.APP_ENV,
          { "Cache-Control": "private, no-store" }
        );
      }
    }

    const hub = getStationHubStub(env, auth.groupId, station);
    const hubRes = await hub.fetch("https://internal/live-board");
    const data = (await hubRes.json()) as Record<string, unknown>;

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

    return jsonResponse(
      hubRes.ok ? { ...data, ...graceMeta, cached: false } : data,
      hubRes.status,
      request,
      env.APP_ENV,
      { "Cache-Control": "private, no-store" }
    );
  }

  if (path === "/api/aircraft/sync" && request.method === "GET") {
    if (!checkEdgeRateLimit(`ac-sync:${actorKey}`, 120, 60_000)) {
      return errorJson("AIRCRAFT SYNC RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const station = normalizeWorkerStationIcao(url.searchParams.get("station") ?? "");
    const tail = sanitizeTailParam(url.searchParams.get("tail") ?? "");
    if (station.length !== 4 || !tail) {
      return errorJson("INVALID AIRCRAFT SYNC PARAMS", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const stub = getCrewRoomStub(env, `ac:${auth.groupId}:${station}:${tail}`);
    const doRes = await stub.fetch("https://internal/sync");
    return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
  }

  if (
    (path === "/api/aircraft/join" ||
      path === "/api/aircraft/update" ||
      path === "/api/aircraft/close") &&
    request.method === "POST"
  ) {
    if (!checkEdgeRateLimit(`ac-sync:${actorKey}`, 120, 60_000)) {
      return errorJson("AIRCRAFT SYNC RATE LIMIT EXCEEDED", "RATE_LIMITED", 429, request, env.APP_ENV);
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const station = normalizeWorkerStationIcao(String(body.station ?? ""));
    const tail = sanitizeTailParam(String(body.tail ?? ""));
    if (station.length !== 4 || !tail) {
      return errorJson("INVALID AIRCRAFT PARAMS", "BAD_REQUEST", 400, request, env.APP_ENV);
    }
    const canonicalClientRoomId = `ac:${station}:${tail}`;
    if (body.roomId) {
      const checked = buildScopedDoRoomId(auth.groupId, station, String(body.roomId));
      if (!checked || checked.clientRoomId !== canonicalClientRoomId) {
        return errorJson(
          "CROSS-STATION SYNC FORBIDDEN",
          "CROSS_STATION_FORBIDDEN",
          403,
          request,
          env.APP_ENV
        );
      }
    }

    const actionSlug = path.slice("/api/aircraft".length);
    const stub = getCrewRoomStub(env, `ac:${auth.groupId}:${station}:${tail}`);
    const doRes = await stub.fetch(`https://internal${actionSlug}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...body,
        groupId: auth.groupId,
        deviceId: actorDevice,
        roomId: canonicalClientRoomId,
        station,
        tail
      })
    });
    const edgeCache = getEdgeCache();
    if (edgeCache && doRes.ok) {
      ctx.waitUntil(
        edgeCache
          .delete(
            new Request(
              buildLiveBoardEdgeCacheUrl(auth.groupId, station, env.APP_ENV)
            )
          )
          .catch(() => {})
      );
    }
    return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
  }

  // 5. Cloudflare TURN & Realtime SFU Voice Proxy (/api/voice/*)
  if (path.startsWith("/api/voice/")) {
    return handleVoiceProxySubroutes(
      request,
      path,
      {
        actorKey,
        groupId: auth.groupId,
        deviceId: actorDevice
      },
      env
    );
  }

  return errorJson("ROUTE NOT FOUND", "NOT_FOUND", 404, request, env.APP_ENV);
}
