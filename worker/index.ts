import { GlobalAdminDO } from "./do-admin";
import { CrewRoomDO } from "./do-crew-room";
import { CrewSpaceDO } from "./do-crew-space";
import { StationHubDO } from "./do-station-hub";
import {
  emitWorkerErrorLog,
  observeHttpResponseIfError,
  resolveObservedRequestId
} from "./observability";
import {
  handleAdminRoutes,
  handlePublicFeedbackRoute
} from "./routes-admin-feedback";
import {
  handleCommsAndVoiceRoutes,
  handleCrewCheckinRoute,
  handleCrewUnlockRoute
} from "./routes-comms";
import { handleFlightLookupRoute } from "./routes-flight";
import { handlePassRoutes } from "./routes-passes";
import { handlePortalRoutes } from "./routes-portal";
import { handleCrewSpacesRoutes } from "./routes-spaces";
import {
  handleFaaShardRoute,
  handleTileProxyRoute,
  handleWeatherRoute,
  runScheduledGridpointRefresh
} from "./routes-weather-tiles";
import {
  WORKER_VERSION,
  buildCorsHeaders,
  errorJson,
  isAllowedOrigin,
  jsonResponse,
  type WorkerEnv
} from "./types";

export { CrewRoomDO, CrewSpaceDO, GlobalAdminDO, StationHubDO };

const MAX_JSON_BODY_BYTES = 65_536;

async function enforceStreamingBodyCap(
  request: Request,
  maxBytes: number
): Promise<{ readonly ok: true; readonly request: Request } | { readonly ok: false }> {
  const clHeader = Number(request.headers.get("Content-Length") ?? "0");
  if (clHeader > maxBytes) {
    return { ok: false };
  }
  if (!request.body) {
    return { ok: true, request };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false };
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Stream already closed or cancelled
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const nextReq = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: merged
  });
  return { ok: true, request: nextReq };
}

async function dispatchHttpRequest(
  initialRequest: Request,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  let request = initialRequest;
  const origin = request.headers.get("Origin");
  if (origin && !isAllowedOrigin(origin, env.APP_ENV)) {
    return errorJson(
      "ORIGIN NOT ALLOWED",
      "FORBIDDEN_ORIGIN",
      403,
      null,
      env.APP_ENV
    );
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildCorsHeaders(request, env.APP_ENV)
    });
  }

  if (request.method === "POST" || request.method === "PUT") {
    const capped = await enforceStreamingBodyCap(request, MAX_JSON_BODY_BYTES);
    if (!capped.ok) {
      return errorJson(
        "REQUEST PAYLOAD EXCEEDS 64 KB LIMIT",
        "PAYLOAD_TOO_LARGE",
        413,
        request,
        env.APP_ENV
      );
    }
    request = capped.request;
  }

  const url = new URL(request.url);
  const reqHost = url.hostname.toLowerCase();
  if (
    reqHost === "downlockhud.com" ||
    reqHost === "www.downlockhud.com" ||
    reqHost === "www.downlockhud.app"
  ) {
    return new Response(null, {
      status: 308,
      headers: {
        Location: `https://downlockhud.app${url.pathname}${url.search}`,
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/api/health" && request.method === "GET") {
    return jsonResponse(
      {
        ok: true,
        service: "downlock-hud-api",
        version: WORKER_VERSION
      },
      200,
      request,
      env.APP_ENV
    );
  }

  if (path === "/api/flight" && request.method === "GET") {
    return await handleFlightLookupRoute(request, url, env, ctx);
  }

  if (path === "/api/weather" && request.method === "GET") {
    return await handleWeatherRoute(request, url, env, ctx);
  }

  if (path.startsWith("/api/tiles/") && request.method === "GET") {
    return await handleTileProxyRoute(request, url, env, ctx);
  }

  if (path.startsWith("/api/faa-shard/") && request.method === "GET") {
    return await handleFaaShardRoute(request, url, env, ctx);
  }

  if (path === "/api/feedback") {
    return await handlePublicFeedbackRoute(request, env);
  }

  if (path === "/api/crew/unlock" && request.method === "POST") {
    return await handleCrewUnlockRoute(request, env);
  }

  if (path === "/api/crew/checkin" && request.method === "POST") {
    return await handleCrewCheckinRoute(request, url, env, ctx);
  }

  if (path.startsWith("/api/pass/")) {
    return await handlePassRoutes(request, url, env);
  }

  if (path.startsWith("/api/spaces/")) {
    return await handleCrewSpacesRoutes(request, url, env);
  }

  if (path.startsWith("/api/admin/")) {
    return await handleAdminRoutes(request, url, env);
  }

  if (path.startsWith("/api/portal/")) {
    return await handlePortalRoutes(request, url, env);
  }

  if (
    path.startsWith("/api/room/") ||
    path.startsWith("/api/lobbies/") ||
    path.startsWith("/api/aircraft/") ||
    path.startsWith("/api/voice/")
  ) {
    return await handleCommsAndVoiceRoutes(request, url, env, ctx);
  }

  return errorJson(
    "API ROUTE NOT FOUND",
    "ROUTE_NOT_FOUND",
    404,
    request,
    env.APP_ENV
  );
}

export default {
  async fetch(
    initialRequest: Request,
    env: WorkerEnv,
    ctx: ExecutionContext
  ): Promise<Response> {
    const startedAt = Date.now();
    const requestId = resolveObservedRequestId(initialRequest);
    let response: Response;
    try {
      response = await dispatchHttpRequest(initialRequest, env, ctx);
    } catch {
      response = errorJson(
        "INTERNAL EDGE PROXY ERROR",
        "INTERNAL_EDGE_ERROR",
        500,
        initialRequest,
        env.APP_ENV
      );
    }
    return observeHttpResponseIfError(
      initialRequest,
      response,
      startedAt,
      requestId
    );
  },

  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext
  ): Promise<void> {
    if (controller.cron === "0 8 * * 1") {
      const startedAt = Date.now();
      ctx.waitUntil(
        runScheduledGridpointRefresh(env).catch((err: unknown) => {
          emitWorkerErrorLog({
            route: "scheduled:gridpoint_refresh",
            status: 500,
            errorCode: "SCHEDULED_REFRESH_FAILED",
            elapsedMs: Date.now() - startedAt,
            doClass: null,
            requestId: resolveObservedRequestId(null)
          });
          throw err;
        })
      );
    }
  }
} satisfies ExportedHandler<WorkerEnv>;
