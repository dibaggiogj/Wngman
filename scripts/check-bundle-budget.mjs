import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST_DIR = join(ROOT, "dist");
const ASSETS_DIR = join(DIST_DIR, "assets");

const ALLOWED_LICENSES = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD"
]);

const BUDGETS_GZIP_KB = {
  coreJsTotal: 120,
  lazyJsTotal: 204,
  desktopRouteJsTotal: 99,
  portalRouteJsTotal: 14,
  portalCssTotal: 3,
  cssTotal: 50,
  vendorMapChunk: 120,
  vendorQrZipChunk: 120,
  vendorPdfChunk: 220,
  pdfWorker: 450,
  faaCommercialPack: 350
};

const REQUIRED_PRECACHED_SHELL_ASSETS = [
  { distRel: "index.html", precacheUrl: "/index.html" },
  { distRel: "manifest.webmanifest", precacheUrl: "/manifest.webmanifest" },
  { distRel: "theme-init.js", precacheUrl: "/theme-init.js" },
  { distRel: "vendor/pdf.worker.min.mjs", precacheUrl: "/vendor/pdf.worker.min.mjs" },
  { distRel: "faa/commercial-pack.json", precacheUrl: "/faa/commercial-pack.json" }
];

function gzipSizeKb(filePath) {
  const raw = readFileSync(filePath);
  const gz = gzipSync(raw, { level: 9 });
  return gz.length / 1024;
}

function extractEntryAssetFiles(indexHtml) {
  const entrySet = new Set();
  const assetRe = /(?:src|href)=["']\/?assets\/([^"'?#]+)["']/gi;
  let match = assetRe.exec(indexHtml);
  while (match) {
    if (match[1]) entrySet.add(match[1]);
    match = assetRe.exec(indexHtml);
  }
  return entrySet;
}

function verifyPermissiveLicenses(failures) {
  const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const prodDeps = Object.keys(rootPkg.dependencies || {});

  for (const dep of prodDeps) {
    const depPkgPath = join(ROOT, "node_modules", dep, "package.json");
    if (!existsSync(depPkgPath)) {
      failures.push(`[LICENSE] Missing installed package metadata for "${dep}".`);
      continue;
    }
    const depPkg = JSON.parse(readFileSync(depPkgPath, "utf8"));
    const license = String(depPkg.license || "").trim();
    if (!ALLOWED_LICENSES.has(license)) {
      failures.push(
        `[LICENSE] Dependency "${dep}" uses "${license || "UNKNOWN"}" (allowed: ${Array.from(ALLOWED_LICENSES).join(", ")}).`
      );
    }
  }
}

function verifyDistBudgets(failures) {
  const indexPath = join(DIST_DIR, "index.html");
  const swPath = join(DIST_DIR, "sw.js");
  if (!existsSync(indexPath)) {
    failures.push("[BUILD] dist/index.html is missing.");
    return;
  }
  if (!existsSync(swPath)) {
    failures.push("[BUILD] dist/sw.js is missing.");
    return;
  }

  const indexHtml = readFileSync(indexPath, "utf8");
  const swSource = readFileSync(swPath, "utf8");
  const entryAssetFiles = extractEntryAssetFiles(indexHtml);

  let coreJsKb = 0;
  let lazyJsKb = 0;
  let lazyChunkCount = 0;
  let desktopRouteJsKb = 0;
  let desktopChunkCount = 0;
  let portalRouteJsKb = 0;
  let portalChunkCount = 0;
  let portalCssKb = 0;
  let cssTotalKb = 0;

  if (existsSync(ASSETS_DIR)) {
    for (const file of readdirSync(ASSETS_DIR)) {
      const full = join(ASSETS_DIR, file);
      if (!statSync(full).isFile()) continue;
      const ext = extname(file).toLowerCase();
      const kb = gzipSizeKb(full);
      const isDesktopOnlyAsset = file.startsWith("desktop-");
      const isPortalOnlyAsset = file.startsWith("portal-");
      const isNonPrecachedRouteAsset = isDesktopOnlyAsset || isPortalOnlyAsset;

      if (ext === ".css" || ext === ".js" || ext === ".mjs") {
        const expectedPrecacheUrl = `"/assets/${file}"`;
        if (isNonPrecachedRouteAsset) {
          if (swSource.includes(expectedPrecacheUrl)) {
            failures.push(
              `[SW PRECACHE ISOLATION] Non-precached route asset "/assets/${file}" must NOT be in dist/sw.js PRECACHE_URLS.`
            );
          }
          if (entryAssetFiles.has(file)) {
            failures.push(
              `[BOOT PRELOAD] Non-precached route asset "${file}" (${kb.toFixed(1)} KB gz) is referenced in dist/index.html boot tags (expected 0 desktop-*/portal-* boot preloads).`
            );
          }
        } else if (!swSource.includes(expectedPrecacheUrl)) {
          failures.push(
            `[SW PRECACHE] Asset "/assets/${file}" is missing from dist/sw.js PRECACHE_URLS.`
          );
        }
      }

      if (ext === ".css") {
        if (isPortalOnlyAsset) {
          portalCssKb += kb;
        } else {
          cssTotalKb += kb;
        }
      } else if (ext === ".js" || ext === ".mjs") {
        if (isDesktopOnlyAsset) {
          desktopRouteJsKb += kb;
          desktopChunkCount += 1;
          continue;
        }
        if (isPortalOnlyAsset) {
          portalRouteJsKb += kb;
          portalChunkCount += 1;
          continue;
        }

        const chunkSource = readFileSync(full, "utf8");
        if (/(?:from|import)\s*["']\.\/(?:desktop|portal)-[^"']+["']/.test(chunkSource)) {
          failures.push(
            `[DESKTOP/PORTAL ISOLATION] SW-precached chunk "${file}" statically imports a desktop-*/portal-* chunk.`
          );
        }
        if (
          !file.startsWith("index-") &&
          !file.startsWith("admin-page-") &&
          /\b(?:desktop|portal)-[A-Za-z0-9_-]+\.(?:js|mjs)\b/.test(chunkSource)
        ) {
          failures.push(
            `[DESKTOP/PORTAL ISOLATION] Mechanic SW-precached chunk "${file}" references a desktop-*/portal-* chunk (keep shared schemas in mechanic-precached chunks).`
          );
        }

        const isBootEntryOrCoreWorker =
          entryAssetFiles.has(file) || file.startsWith("opfs.worker");

        // Unconditionally sum EVERY JS chunk referenced by dist/index.html (<script src> + <link rel="modulepreload">)
        // plus core OPFS worker into real cold-boot coreJsKb — regardless of vendor-* naming.
        if (isBootEntryOrCoreWorker) {
          coreJsKb += kb;
          if (file.startsWith("vendor-")) {
            failures.push(
              `[BOOT PRELOAD] Vendor chunk "${file}" (${kb.toFixed(1)} KB gz) is referenced in dist/index.html modulepreload/script tags (expected 0 vendor-* boot preloads).`
            );
          }
        }

        if (file.startsWith("vendor-pdf")) {
          if (kb > BUDGETS_GZIP_KB.vendorPdfChunk) {
            failures.push(
              `[BUDGET] ${file} is ${kb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.vendorPdfChunk} KB).`
            );
          }
        } else if (file.startsWith("vendor-map")) {
          if (kb > BUDGETS_GZIP_KB.vendorMapChunk) {
            failures.push(
              `[BUDGET] ${file} is ${kb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.vendorMapChunk} KB).`
            );
          }
        } else if (file.startsWith("vendor-qr-zip")) {
          if (kb > BUDGETS_GZIP_KB.vendorQrZipChunk) {
            failures.push(
              `[BUDGET] ${file} is ${kb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.vendorQrZipChunk} KB).`
            );
          }
        } else if (!isBootEntryOrCoreWorker) {
          lazyJsKb += kb;
          lazyChunkCount += 1;
        }
      }
    }
  }

  for (const reqAsset of REQUIRED_PRECACHED_SHELL_ASSETS) {
    const absPath = join(DIST_DIR, reqAsset.distRel);
    if (!existsSync(absPath)) {
      failures.push(
        `[BUILD] Required offline asset "dist/${reqAsset.distRel}" is missing.`
      );
      continue;
    }
    if (!swSource.includes(`"${reqAsset.precacheUrl}"`)) {
      failures.push(
        `[SW PRECACHE] Required offline asset "${reqAsset.precacheUrl}" is missing from dist/sw.js PRECACHE_URLS.`
      );
    }
  }

  if (existsSync(join(DIST_DIR, "vendor", "leaflet.css"))) {
    failures.push(
      "[BUILD] Duplicate unused dist/vendor/leaflet.css detected (Leaflet CSS must load strictly via lazy radar chunk)."
    );
  }

  if (coreJsKb === 0) {
    failures.push("[BUDGET] Could not locate initial Core JS entry chunk in dist/index.html.");
  }
  if (coreJsKb >= BUDGETS_GZIP_KB.coreJsTotal) {
    failures.push(
      `[BUDGET] Real cold-boot Core JS is ${coreJsKb.toFixed(1)} KB gzipped (must be strictly < ${BUDGETS_GZIP_KB.coreJsTotal}.0 KB).`
    );
  }
  if (lazyJsKb > BUDGETS_GZIP_KB.lazyJsTotal) {
    failures.push(
      `[BUDGET] Lazy on-demand JS chunks total ${lazyJsKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.lazyJsTotal} KB).`
    );
  }
  if (desktopRouteJsKb > BUDGETS_GZIP_KB.desktopRouteJsTotal) {
    failures.push(
      `[BUDGET] Desktop-only route JS chunks total ${desktopRouteJsKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.desktopRouteJsTotal} KB).`
    );
  }
  if (portalRouteJsKb > BUDGETS_GZIP_KB.portalRouteJsTotal) {
    failures.push(
      `[BUDGET] Portal-only route JS chunks total ${portalRouteJsKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.portalRouteJsTotal} KB).`
    );
  }
  if (portalCssKb > BUDGETS_GZIP_KB.portalCssTotal) {
    failures.push(
      `[BUDGET] Portal-only CSS totals ${portalCssKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.portalCssTotal} KB).`
    );
  }
  if (cssTotalKb > BUDGETS_GZIP_KB.cssTotal) {
    failures.push(
      `[BUDGET] Total CSS is ${cssTotalKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.cssTotal} KB).`
    );
  }

  const pdfWorkerPath = join(DIST_DIR, "vendor", "pdf.worker.min.mjs");
  if (existsSync(pdfWorkerPath)) {
    const workerKb = gzipSizeKb(pdfWorkerPath);
    if (workerKb > BUDGETS_GZIP_KB.pdfWorker) {
      failures.push(
        `[BUDGET] vendor/pdf.worker.min.mjs is ${workerKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.pdfWorker} KB).`
      );
    }
  }

  const faaPackPath = join(DIST_DIR, "faa", "commercial-pack.json");
  if (existsSync(faaPackPath)) {
    const faaKb = gzipSizeKb(faaPackPath);
    if (faaKb > BUDGETS_GZIP_KB.faaCommercialPack) {
      failures.push(
        `[BUDGET] faa/commercial-pack.json is ${faaKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.faaCommercialPack} KB).`
      );
    }
  }

  console.log(
    `DownLock HUD Bundle Check: Core JS ${coreJsKb.toFixed(1)} KB gz | Lazy JS ${lazyJsKb.toFixed(1)} KB gz (${lazyChunkCount} SW-precached chunks) | Desktop Route JS ${desktopRouteJsKb.toFixed(1)} KB gz (${desktopChunkCount} non-precached chunks) | Portal Route JS ${portalRouteJsKb.toFixed(1)} KB gz (${portalChunkCount} non-precached chunks) | Portal CSS ${portalCssKb.toFixed(1)} KB gz | Mechanic CSS ${cssTotalKb.toFixed(1)} KB gz`
  );
}

const failures = [];
verifyPermissiveLicenses(failures);
verifyDistBudgets(failures);

if (failures.length > 0) {
  console.error(`\nDownLock HUD Bundle & License Check FAILED (${failures.length} issue(s)):\n`);
  for (const f of failures) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}

console.log("DownLock HUD Bundle & License Check PASSED.");
