import { GlobalAdminDO } from "./do-admin";
import { CrewRoomDO } from "./do-crew-room";
import { StationHubDO } from "./do-station-hub";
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

export { CrewRoomDO, GlobalAdminDO, StationHubDO };

const MAX_JSON_BODY_BYTES = 65_536;

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: ExecutionContext
  ): Promise<Response> {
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
      const clHeader = Number(request.headers.get("Content-Length") ?? "0");
      if (clHeader > MAX_JSON_BODY_BYTES) {
        return errorJson(
          "REQUEST PAYLOAD EXCEEDS 64 KB LIMIT",
          "PAYLOAD_TOO_LARGE",
          413,
          request,
          env.APP_ENV
        );
      }
      const clonedBytes = await request.clone().arrayBuffer();
      if (clonedBytes.byteLength > MAX_JSON_BODY_BYTES) {
        return errorJson(
          "REQUEST PAYLOAD EXCEEDS 64 KB LIMIT",
          "PAYLOAD_TOO_LARGE",
          413,
          request,
          env.APP_ENV
        );
      }
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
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

      if (path.startsWith("/api/admin/")) {
        return await handleAdminRoutes(request, url, env);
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
    } catch {
      return errorJson(
        "INTERNAL EDGE PROXY ERROR",
        "INTERNAL_EDGE_ERROR",
        500,
        request,
        env.APP_ENV
      );
    }
  },

  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext
  ): Promise<void> {
    if (controller.cron === "0 8 * * 1") {
      ctx.waitUntil(runScheduledGridpointRefresh(env));
    }
  }
} satisfies ExportedHandler<WorkerEnv>;
