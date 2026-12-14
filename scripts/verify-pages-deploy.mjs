import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const THIS_FILE = import.meta.url.startsWith("file:")
  ? fileURLToPath(import.meta.url)
  : "";
const ROOT = THIS_FILE ? dirname(dirname(THIS_FILE)) : process.cwd();
const DEFAULT_DIST_SW_PATH = join(ROOT, "dist", "sw.js");

const JS_CONTENT_TYPE_RE = /(?:application|text)\/javascript/i;
const CSS_CONTENT_TYPE_RE = /text\/css/i;
const HTML_CONTENT_TYPE_RE = /text\/html/i;
const ASSET_VERIFY_BATCH_SIZE = 6;
const DEFAULT_BACKOFF_DELAYS_MS = [2_000, 4_000, 6_000, 8_000, 10_000, 10_000, 10_000];
const DEFAULT_TIMEOUT_MS = 10_000;
const MISSING_ASSET_PROBE_PATH = "/assets/downlock-ci-404-probe.js";

export function extractSwPrecacheMetadata(swSource) {
  const nameMatch = /const\s+PRECACHE_NAME\s*=\s*"([^"]+)"/.exec(swSource);
  const urlsMatch = /const\s+PRECACHE_URLS\s*=\s*(\[[\s\S]*?\]);/.exec(swSource);
  if (!nameMatch || !urlsMatch) {
    throw new Error("Unable to parse PRECACHE_NAME or PRECACHE_URLS from sw.js");
  }
  const precacheName = nameMatch[1];
  let precacheUrls;
  try {
    precacheUrls = JSON.parse(urlsMatch[1]);
  } catch {
    throw new Error("Invalid JSON array in PRECACHE_URLS inside sw.js");
  }
  if (!Array.isArray(precacheUrls) || precacheUrls.length === 0) {
    throw new Error("PRECACHE_URLS in sw.js is empty");
  }
  const assetUrls = precacheUrls.filter(
    (u) => typeof u === "string" && u.startsWith("/assets/")
  );
  if (assetUrls.length === 0) {
    throw new Error("No /assets/* entries found in sw.js PRECACHE_URLS");
  }
  return { precacheName, precacheUrls, assetUrls };
}

async function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      cache: "no-store",
      headers: {
        "Cache-Control": "no-cache",
        Pragma: "no-cache"
      },
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

function assertExpectedAssetContentType(assetPath, contentType) {
  if (HTML_CONTENT_TYPE_RE.test(contentType)) {
    throw new Error(
      `HTML fallback poisoning detected on ${assetPath} (Content-Type: "${contentType}")`
    );
  }
  if (assetPath.endsWith(".js") || assetPath.endsWith(".mjs")) {
    if (!JS_CONTENT_TYPE_RE.test(contentType)) {
      throw new Error(
        `Unexpected JS Content-Type on ${assetPath}: "${contentType}"`
      );
    }
    return;
  }
  if (assetPath.endsWith(".css")) {
    if (!CSS_CONTENT_TYPE_RE.test(contentType)) {
      throw new Error(
        `Unexpected CSS Content-Type on ${assetPath}: "${contentType}"`
      );
    }
  }
}

async function runSingleIntegrityAttempt(origin, options) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const expectedPrecacheName = options.expectedPrecacheName ?? null;

  // 1. Verify /sw.js returns 200, JavaScript Content-Type, no-store Cache-Control, and expected build hash
  const swRes = await fetchWithTimeout(fetchImpl, `${origin}/sw.js`, timeoutMs);
  if (swRes.status !== 200) {
    throw new Error(`/sw.js returned HTTP ${swRes.status} (expected 200)`);
  }
  const swCt = swRes.headers.get("content-type") ?? "";
  if (HTML_CONTENT_TYPE_RE.test(swCt) || !JS_CONTENT_TYPE_RE.test(swCt)) {
    throw new Error(`/sw.js returned invalid Content-Type "${swCt}"`);
  }
  const swCc = swRes.headers.get("cache-control") ?? "";
  if (!/\bno-store\b/i.test(swCc)) {
    throw new Error(
      `/sw.js Cache-Control "${swCc}" is missing mandatory "no-store"`
    );
  }

  const swText = await swRes.text();
  const { precacheName, assetUrls } = extractSwPrecacheMetadata(swText);
  if (expectedPrecacheName && precacheName !== expectedPrecacheName) {
    throw new Error(
      `Edge /sw.js PRECACHE_NAME "${precacheName}" does not yet match deployed "${expectedPrecacheName}"`
    );
  }

  // 2. Verify every hashed /assets/* entry in PRECACHE_URLS returns 200 with JS/CSS Content-Type (never text/html)
  for (let i = 0; i < assetUrls.length; i += ASSET_VERIFY_BATCH_SIZE) {
    const batch = assetUrls.slice(i, i + ASSET_VERIFY_BATCH_SIZE);
    await Promise.all(
      batch.map(async (assetPath) => {
        const res = await fetchWithTimeout(
          fetchImpl,
          `${origin}${assetPath}`,
          timeoutMs
        );
        if (res.status !== 200) {
          throw new Error(
            `${assetPath} returned HTTP ${res.status} (expected 200)`
          );
        }
        const ct = res.headers.get("content-type") ?? "";
        assertExpectedAssetContentType(assetPath, ct);
        await res.arrayBuffer();
      })
    );
  }

  // 3. Verify guaranteed-missing /assets/downlock-ci-404-probe.js returns true HTTP 404 (never 200 OK text/html SPA fallback)
  const probeUrl = `${origin}${MISSING_ASSET_PROBE_PATH}`;
  const probeRes = await fetchWithTimeout(fetchImpl, probeUrl, timeoutMs);
  const probeCt = probeRes.headers.get("content-type") ?? "";
  if (probeRes.status === 200 && HTML_CONTENT_TYPE_RE.test(probeCt)) {
    throw new Error(
      `${MISSING_ASSET_PROBE_PATH} returned 200 OK text/html SPA fallback (missing 404.html protection!)`
    );
  }
  if (probeRes.status !== 404) {
    throw new Error(
      `${MISSING_ASSET_PROBE_PATH} returned HTTP ${probeRes.status} (expected 404)`
    );
  }

  return {
    origin,
    precacheName,
    verifiedAssetCount: assetUrls.length
  };
}

export async function verifyPagesDeployIntegrity(rawBaseUrl, options = {}) {
  const parsed = new URL(rawBaseUrl);
  if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(`Refusing non-HTTPS deploy target: ${rawBaseUrl}`);
  }
  const origin = parsed.origin;
  const delays = options.backoffDelaysMs ?? DEFAULT_BACKOFF_DELAYS_MS;
  const maxAttempts = delays.length + 1;
  const sleepFn =
    options.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const logFn = options.logFn ?? (() => {});

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const summary = await runSingleIntegrityAttempt(origin, options);
      logFn(
        `DownLock HUD Pages Integrity Check PASSED on attempt ${attempt}/${maxAttempts}: ${summary.origin} (${summary.precacheName}, ${summary.verifiedAssetCount} /assets/* verified, 404 probe HTTP 404).`
      );
      return { ...summary, attempts: attempt };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < maxAttempts) {
        const waitMs = delays[attempt - 1] ?? 5_000;
        logFn(
          `Pages integrity attempt ${attempt}/${maxAttempts} pending propagation (${lastError.message}); retrying in ${waitMs}ms...`
        );
        await sleepFn(waitMs);
      }
    }
  }

  throw new Error(
    `DownLock HUD Pages Integrity Check FAILED after ${maxAttempts} attempts for ${origin}: ${lastError?.message ?? "Unknown error"}`
  );
}

const isCliEntry =
  Boolean(THIS_FILE) &&
  Boolean(process.argv[1]) &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isCliEntry) {
  const targetUrl = process.argv[2];
  if (!targetUrl) {
    process.stderr.write(
      "Usage: node scripts/verify-pages-deploy.mjs <https://staging.downlockhud.app>\n"
    );
    process.exit(1);
  }

  let expectedPrecacheName = null;
  const distSwPath = process.env.DOWNLOCK_DIST_SW_PATH || DEFAULT_DIST_SW_PATH;
  if (existsSync(distSwPath)) {
    const localMeta = extractSwPrecacheMetadata(readFileSync(distSwPath, "utf8"));
    expectedPrecacheName = localMeta.precacheName;
  }

  verifyPagesDeployIntegrity(targetUrl, {
    expectedPrecacheName,
    logFn: (msg) => process.stdout.write(`${msg}\n`)
  }).catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
