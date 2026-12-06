import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getManifest } from "workbox-build";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST_DIR = join(ROOT, "dist");

if (!existsSync(DIST_DIR)) {
  console.error("MX Wngman SW build failed: dist/ directory not found. Run vite build first.");
  process.exit(1);
}

const { manifestEntries, count, size, warnings } = await getManifest({
  globDirectory: DIST_DIR,
  globPatterns: [
    "**/*.{html,js,mjs,css,json,webmanifest,png,jpg,svg,ico,woff2}"
  ],
  globIgnores: ["sw.js", "**/*.map", "faa/shards/**", "ocr/**"],
  maximumFileSizeToCacheInBytes: 6 * 1024 * 1024
});

for (const warning of warnings) {
  console.warn(`SW manifest warning: ${warning}`);
}

const hash = createHash("sha256")
  .update("v2-clean-redirect:" + JSON.stringify(manifestEntries))
  .digest("hex")
  .slice(0, 12);

const precacheUrls = Array.from(
  new Set(
    manifestEntries.map((entry) =>
      entry.url.startsWith("/") ? entry.url : `/${entry.url}`
    )
  )
).sort();

const swSource = `/* MX Wngman — Generated Single-Origin Offline Service Worker (${hash}) */
"use strict";

const PRECACHE_NAME = "wngman-precache-v2-${hash}";
const FAA_SHARD_CACHE = "wngman-faa-shards-v2";
const OCR_CACHE = "wngman-ocr-v1";
const PRECACHE_URLS = ${JSON.stringify(precacheUrls, null, 2)};

function isUnexpectedHtmlForAsset(pathname, contentType) {
  if (pathname.endsWith(".html") || pathname === "/") return false;
  return String(contentType || "").toLowerCase().includes("text/html");
}

async function sanitizeRedirectedResponse(res) {
  if (!res.redirected) return res;
  const body = await res.arrayBuffer();
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: new Headers(res.headers)
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PRECACHE_NAME);
      for (const url of PRECACHE_URLS) {
        const fetchTarget = url === "/index.html" ? "/" : url;
        const req = new Request(fetchTarget, { cache: "reload" });
        const rawRes = await fetch(req);
        if (!rawRes.ok) {
          throw new Error("Precache HTTP " + rawRes.status + " for " + url);
        }
        const ct = rawRes.headers.get("content-type") || "";
        if (isUnexpectedHtmlForAsset(url, ct)) {
          throw new Error("Captive portal HTML blocked during precache: " + url);
        }
        const cleanRes = await sanitizeRedirectedResponse(rawRes);
        await cache.put(url, cleanRes);
      }
      if (!self.registration.active) {
        await self.skipWaiting();
      }
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) =>
              key !== PRECACHE_NAME &&
              key !== FAA_SHARD_CACHE &&
              key !== OCR_CACHE
          )
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }

  if (data.type === "GET_SW_META" && event.ports && event.ports[0]) {
    event.ports[0].postMessage({
      cacheName: PRECACHE_NAME,
      buildHash: "${hash}",
      precacheCount: PRECACHE_URLS.length
    });
  }
});

async function handleFaaShardFetch(request) {
  const cache = await caches.open(FAA_SHARD_CACHE);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(request, { signal: controller.signal });
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (res.status === 200 && ct.includes("application/json")) {
      await cache.put(request, res.clone());
      return res;
    }
  } catch {
    // Fall back to cached shard below when offline or on ramp Lie-Fi
  } finally {
    clearTimeout(timer);
  }
  const cached = await cache.match(request);
  if (cached) return cached;
  return new Response(JSON.stringify({ error: "OFFLINE_SHARD_UNAVAILABLE" }), {
    status: 503,
    headers: { "Content-Type": "application/json" }
  });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/api/")) {
    if (url.pathname.startsWith("/api/faa-shard/")) {
      event.respondWith(handleFaaShardFetch(request));
    }
    return;
  }

  if (url.pathname.startsWith("/ocr/")) {
    event.respondWith(
      (async () => {
        const ocrCache = await caches.open(OCR_CACHE);
        const exact = await ocrCache.match(request);
        if (exact) return sanitizeRedirectedResponse(exact);
        const byPath = await ocrCache.match(url.pathname);
        if (byPath) return sanitizeRedirectedResponse(byPath);

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
          const netRes = await fetch(request, { signal: controller.signal });
          const ct = netRes.headers.get("content-type") || "";
          if (netRes.status === 200 && !isUnexpectedHtmlForAsset(url.pathname, ct)) {
            const cleanRes = await sanitizeRedirectedResponse(netRes);
            await ocrCache.put(url.pathname, cleanRes.clone());
            return cleanRes;
          }
          if (isUnexpectedHtmlForAsset(url.pathname, ct)) {
            return new Response("", { status: 502, statusText: "Captive Portal Blocked" });
          }
          return sanitizeRedirectedResponse(netRes);
        } catch {
          return new Response("", { status: 503, statusText: "OFFLINE_OCR_UNAVAILABLE" });
        } finally {
          clearTimeout(timer);
        }
      })()
    );
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(PRECACHE_NAME);
        const shell = await cache.match("/index.html");
        if (shell) {
          return sanitizeRedirectedResponse(shell);
        }
        const netNav = await fetch(url.pathname);
        return sanitizeRedirectedResponse(netNav);
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(PRECACHE_NAME);
      const exact = await cache.match(request);
      if (exact) return sanitizeRedirectedResponse(exact);
      const byPath = await cache.match(url.pathname);
      if (byPath) return sanitizeRedirectedResponse(byPath);

      const netRes = await fetch(request);
      const ct = netRes.headers.get("content-type") || "";
      if (isUnexpectedHtmlForAsset(url.pathname, ct)) {
        return new Response("", { status: 502, statusText: "Captive Portal Blocked" });
      }
      return sanitizeRedirectedResponse(netRes);
    })()
  );
});
`;

writeFileSync(join(DIST_DIR, "sw.js"), swSource, "utf8");
const kb = (size / 1024).toFixed(1);
console.log(`MX Wngman SW generated -> dist/sw.js (${count} precached files, ${kb} KB, hash ${hash}).`);