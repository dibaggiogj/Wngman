import { z } from "zod";
import { checkEdgeRateLimit } from "./auth";
import { hasForbiddenPrototypeKey } from "./do-crew-room-merge";
import {
  buildLiveBoardEdgeCacheUrl,
  buildScopedDoRoomId,
  errorJson,
  getCrewRoomStub,
  getStationHubStub,
  jsonResponse,
  normalizeWorkerAircraftTail,
  normalizeWorkerStationIcao,
  type WorkerEnv
} from "./types";

function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

export const LeaveAircraftBodySchema = z
  .object({
    tail: z
      .string()
      .trim()
      .min(2)
      .max(16)
      .refine((v) => normalizeWorkerAircraftTail(v).length >= 2, {
        message: "INVALID_TAIL"
      }),
    station: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3,4}$/, "INVALID_STATION")
      .refine((v) => normalizeWorkerStationIcao(v).length === 4, {
        message: "INVALID_STATION"
      }),
    turnId: z.string().trim().min(1).max(128),
    callsign: z.string().trim().max(32).optional(),
    actorName: z.string().trim().max(32).optional(),
    roomId: z.string().trim().max(96).optional(),
    // Accepted solely so spoofed body.deviceId is overwritten by verified auth.payload.deviceId
    deviceId: z.string().max(128).optional()
  })
  .strict();

export interface AuthenticatedAircraftRouteContext {
  readonly groupId: string;
  readonly actorDevice: string;
  readonly actorKey: string;
  readonly isGrace: boolean;
  readonly graceExpiresAt: number | null;
}

export async function handleAircraftSubroutes(
  request: Request,
  url: URL,
  path: string,
  authCtx: AuthenticatedAircraftRouteContext,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response | null> {
  if (path === "/api/aircraft/board" && request.method === "GET") {
    if (!checkEdgeRateLimit(`live-board:${authCtx.actorKey}`, 180, 60_000)) {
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

    const graceMeta = authCtx.isGrace
      ? { isGrace: true, graceExpiresAt: authCtx.graceExpiresAt }
      : { isGrace: false, graceExpiresAt: null };

    const edgeCache = getEdgeCache();
    const cacheKey = new Request(
      buildLiveBoardEdgeCacheUrl(authCtx.groupId, station, env.APP_ENV)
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

    const hub = getStationHubStub(env, authCtx.groupId, station);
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
    if (!checkEdgeRateLimit(`ac-sync:${authCtx.actorKey}`, 120, 60_000)) {
      return errorJson(
        "AIRCRAFT SYNC RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const station = normalizeWorkerStationIcao(
      url.searchParams.get("station") ?? ""
    );
    const tail = normalizeWorkerAircraftTail(
      url.searchParams.get("tail") ?? ""
    );
    if (station.length !== 4 || !tail) {
      return errorJson(
        "INVALID AIRCRAFT SYNC PARAMS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }
    const stub = getCrewRoomStub(
      env,
      `ac:${authCtx.groupId}:${station}:${tail}`
    );
    const doRes = await stub.fetch(
      `https://internal/sync?deviceId=${encodeURIComponent(authCtx.actorDevice)}`
    );
    return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
  }

  if (path === "/api/aircraft/leave" && request.method === "POST") {
    if (!checkEdgeRateLimit(`ac-sync:${authCtx.actorKey}`, 120, 60_000)) {
      return errorJson(
        "AIRCRAFT SYNC RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const rawBody = await request.json().catch(() => null);
    if (
      !rawBody ||
      typeof rawBody !== "object" ||
      Array.isArray(rawBody) ||
      hasForbiddenPrototypeKey(rawBody)
    ) {
      return errorJson(
        "INVALID AIRCRAFT LEAVE PAYLOAD",
        "INVALID_PATCH_KEYS",
        400,
        request,
        env.APP_ENV
      );
    }
    const parsed = LeaveAircraftBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return errorJson(
        "INVALID AIRCRAFT LEAVE PARAMS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }

    const station = normalizeWorkerStationIcao(parsed.data.station);
    const tail = normalizeWorkerAircraftTail(parsed.data.tail);
    const scoped = buildScopedDoRoomId(
      authCtx.groupId,
      station,
      `ac:${station}:${tail}`
    );
    if (!scoped) {
      return errorJson(
        "INVALID AIRCRAFT PARAMS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }
    if (parsed.data.roomId) {
      const checked = buildScopedDoRoomId(
        authCtx.groupId,
        station,
        parsed.data.roomId
      );
      if (!checked || checked.clientRoomId !== scoped.clientRoomId) {
        return errorJson(
          "CROSS-STATION SYNC FORBIDDEN",
          "CROSS_STATION_FORBIDDEN",
          403,
          request,
          env.APP_ENV
        );
      }
    }

    const callsign =
      (parsed.data.callsign || parsed.data.actorName || "MECH")
        .trim()
        .toUpperCase()
        .slice(0, 32) || "MECH";
    const stub = getCrewRoomStub(env, scoped.doRoomId);
    const doRes = await stub.fetch("https://internal/aircraft-leave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        groupId: authCtx.groupId,
        roomId: scoped.clientRoomId,
        tail,
        station,
        turnId: parsed.data.turnId,
        deviceId: authCtx.actorDevice,
        callsign
      })
    });

    const edgeCache = getEdgeCache();
    if (edgeCache && doRes.ok) {
      ctx.waitUntil(
        edgeCache
          .delete(
            new Request(
              buildLiveBoardEdgeCacheUrl(authCtx.groupId, station, env.APP_ENV)
            )
          )
          .catch(() => {})
      );
    }
    return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
  }

  if (
    (path === "/api/aircraft/join" ||
      path === "/api/aircraft/update" ||
      path === "/api/aircraft/close") &&
    request.method === "POST"
  ) {
    if (!checkEdgeRateLimit(`ac-sync:${authCtx.actorKey}`, 120, 60_000)) {
      return errorJson(
        "AIRCRAFT SYNC RATE LIMIT EXCEEDED",
        "RATE_LIMITED",
        429,
        request,
        env.APP_ENV
      );
    }
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const station = normalizeWorkerStationIcao(String(body.station ?? ""));
    const tail = normalizeWorkerAircraftTail(String(body.tail ?? ""));
    if (station.length !== 4 || !tail) {
      return errorJson(
        "INVALID AIRCRAFT PARAMS",
        "BAD_REQUEST",
        400,
        request,
        env.APP_ENV
      );
    }
    const canonicalClientRoomId = `ac:${station}:${tail}`;
    if (body.roomId) {
      const checked = buildScopedDoRoomId(
        authCtx.groupId,
        station,
        String(body.roomId)
      );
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
    const stub = getCrewRoomStub(
      env,
      `ac:${authCtx.groupId}:${station}:${tail}`
    );
    const doRes = await stub.fetch(`https://internal${actionSlug}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...body,
        groupId: authCtx.groupId,
        deviceId: authCtx.actorDevice,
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
              buildLiveBoardEdgeCacheUrl(authCtx.groupId, station, env.APP_ENV)
            )
          )
          .catch(() => {})
      );
    }
    return jsonResponse(await doRes.json(), doRes.status, request, env.APP_ENV);
  }

  return null;
}
