import { checkEdgeRateLimit } from "./auth";
import {
  WORKER_USER_AGENT,
  buildCorsHeaders,
  buildEnvCacheUrl,
  errorJson,
  jsonResponse,
  normalizeAppEnv,
  type WorkerEnv
} from "./types";

export const ALLOWED_NEXRAD_LAYERS = new Set<string>([
  "nexrad-n0q-900913-m50m",
  "nexrad-n0q-900913-m45m",
  "nexrad-n0q-900913-m40m",
  "nexrad-n0q-900913-m35m",
  "nexrad-n0q-900913-m30m",
  "nexrad-n0q-900913-m25m",
  "nexrad-n0q-900913-m20m",
  "nexrad-n0q-900913-m15m",
  "nexrad-n0q-900913-m10m",
  "nexrad-n0q-900913-m05m",
  "nexrad-n0q-900913"
]);

export function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

export async function fetchTimed(
  url: string,
  headers: Readonly<Record<string, string>>,
  timeoutMs = 8_000
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function handleTileProxyRoute(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (
    !checkEdgeRateLimit(`tile-ip:${ip}`, 360, 60_000) ||
    !checkEdgeRateLimit(`tile-global:${normalizeAppEnv(env.APP_ENV)}`, 3_000, 60_000)
  ) {
    return errorJson(
      "TILE RATE LIMIT EXCEEDED",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const baseMatch = url.pathname.match(
    /^\/api\/tiles\/base\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/
  );
  const nexradMatch = url.pathname.match(
    /^\/api\/tiles\/nexrad\/([a-z0-9-]+)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/
  );

  let upstreamUrl = "";
  let ttlSec = 120;

  if (baseMatch) {
    const z = Number(baseMatch[1]);
    const x = Number(baseMatch[2]);
    const y = Number(baseMatch[3]);
    const maxTile = 1 << z;
    // Clamp base map tiles strictly to z <= 12 to prevent OSM tile scraping
    if (z < 0 || z > 12 || x >= maxTile || y >= maxTile) {
      return errorJson(
        "INVALID TILE COORDS",
        "INVALID_TILE_PARAMS",
        400,
        request,
        env.APP_ENV
      );
    }
    upstreamUrl = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
    ttlSec = 604_800;
  } else if (nexradMatch) {
    const layer = nexradMatch[1]!;
    const z = Number(nexradMatch[2]);
    const x = Number(nexradMatch[3]);
    const y = Number(nexradMatch[4]);
    const maxTile = 1 << z;
    if (!ALLOWED_NEXRAD_LAYERS.has(layer) || z < 0 || z > 12 || x >= maxTile || y >= maxTile) {
      return errorJson(
        "INVALID RADAR TILE",
        "INVALID_TILE_PARAMS",
        400,
        request,
        env.APP_ENV
      );
    }
    upstreamUrl = `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/${layer}/${z}/${x}/${y}.png`;
    ttlSec = layer === "nexrad-n0q-900913" ? 90 : 300;
  } else {
    return errorJson("INVALID TILE PATH", "INVALID_TILE_PARAMS", 400, request, env.APP_ENV);
  }

  const staleTtlSec = Math.max(ttlSec * 4, 86_400);
  const edgeCache = getEdgeCache();
  const cacheKeyReq = new Request(buildEnvCacheUrl(env.APP_ENV, `tiles/v2${url.pathname}`));
  const staleKeyReq = new Request(
    buildEnvCacheUrl(env.APP_ENV, `tiles-stale/v2${url.pathname}`)
  );

  if (edgeCache) {
    const cachedTile = await edgeCache.match(cacheKeyReq);
    if (cachedTile) {
      return new Response(cachedTile.body, {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": `public, max-age=${ttlSec}, stale-if-error=${staleTtlSec}`,
          ...buildCorsHeaders(request, env.APP_ENV)
        }
      });
    }
  }

  const upRes = await fetchTimed(upstreamUrl, {
    "User-Agent": WORKER_USER_AGENT,
    Accept: "image/png,image/*;q=0.8"
  });

  const ct = (upRes?.headers.get("content-type") ?? "").toLowerCase();
  if (!upRes || !upRes.ok || !ct.startsWith("image/")) {
    if (edgeCache) {
      const staleTile = await edgeCache.match(staleKeyReq);
      if (staleTile) {
        return new Response(staleTile.body, {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=30",
            ...buildCorsHeaders(request, env.APP_ENV)
          }
        });
      }
    }
    return errorJson("UPSTREAM TILE UNAVAILABLE", "TILE_UPSTREAM_ERR", 502, request, env.APP_ENV);
  }

  const pngBytes = await upRes.arrayBuffer();
  if (edgeCache) {
    ctx.waitUntil(
      Promise.all([
        edgeCache.put(
          cacheKeyReq,
          new Response(pngBytes.slice(0), {
            headers: {
              "Content-Type": "image/png",
              "Cache-Control": `public, max-age=${ttlSec}`
            }
          })
        ),
        edgeCache.put(
          staleKeyReq,
          new Response(pngBytes.slice(0), {
            headers: {
              "Content-Type": "image/png",
              "Cache-Control": `public, max-age=${staleTtlSec}`
            }
          })
        )
      ]).catch(() => {})
    );
  }

  return new Response(pngBytes, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": `public, max-age=${ttlSec}, stale-if-error=${staleTtlSec}`,
      ...buildCorsHeaders(request, env.APP_ENV)
    }
  });
}

export async function handleFaaShardRoute(
  request: Request,
  url: URL,
  env: WorkerEnv,
  ctx: ExecutionContext
): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "local";
  if (
    !checkEdgeRateLimit(`shard-ip:${ip}`, 60, 60_000) ||
    !checkEdgeRateLimit(`shard-global:${normalizeAppEnv(env.APP_ENV)}`, 600, 60_000)
  ) {
    return errorJson(
      "FAA SHARD RATE LIMIT EXCEEDED",
      "RATE_LIMITED",
      429,
      request,
      env.APP_ENV
    );
  }

  const match = url.pathname.match(/^\/api\/faa-shard\/([A-Za-z0-9_]{2})$/);
  if (!match?.[1]) {
    return errorJson(
      "INVALID FAA SHARD PREFIX",
      "INVALID_SHARD_PREFIX",
      400,
      request,
      env.APP_ENV
    );
  }

  const prefix = match[1].toUpperCase();
  const edgeCache = getEdgeCache();
  const cacheReq = new Request(buildEnvCacheUrl(env.APP_ENV, `faa-shard/v3/${prefix}`));

  if (edgeCache) {
    const hit = await edgeCache.match(cacheReq);
    if (hit) {
      return jsonResponse(await hit.json(), 200, request, env.APP_ENV, {
        "Cache-Control": "public, max-age=86400"
      });
    }
  }

  const assetUrl = `${url.origin}/faa/shards/${prefix}.json`;
  const assetRes = await fetchTimed(assetUrl, { Accept: "application/json" }, 5_000);
  const ct = (assetRes?.headers.get("content-type") ?? "").toLowerCase();

  if (!assetRes || !assetRes.ok || !ct.includes("application/json")) {
    const status = assetRes?.status === 404 ? 404 : 502;
    return errorJson(
      "FAA SHARD UNAVAILABLE",
      "FAA_SHARD_UNAVAILABLE",
      status,
      request,
      env.APP_ENV
    );
  }

  const payload = (await assetRes.json().catch(() => null)) as unknown;
  if (!payload || typeof payload !== "object") {
    return errorJson(
      "INVALID FAA SHARD JSON",
      "FAA_SHARD_UNAVAILABLE",
      502,
      request,
      env.APP_ENV
    );
  }

  if (edgeCache) {
    ctx.waitUntil(
      edgeCache
        .put(
          cacheReq,
          new Response(JSON.stringify(payload), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=86400"
            }
          })
        )
        .catch(() => {})
    );
  }

  return jsonResponse(payload, 200, request, env.APP_ENV, {
    "Cache-Control": "public, max-age=86400"
  });
}
