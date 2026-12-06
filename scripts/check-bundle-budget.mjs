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
  lazyJsTotal: 95,
  cssTotal: 45,
  vendorMapChunk: 120,
  vendorQrZipChunk: 120,
  vendorPdfChunk: 220,
  vendorOcrChunk: 60,
  pdfWorker: 450,
  faaCommercialPack: 350
};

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

  const precacheMatch = /const PRECACHE_URLS = (\[[\s\S]*?\]);/.exec(swSource);
  if (precacheMatch && precacheMatch[1] && precacheMatch[1].includes('"/ocr/')) {
    failures.push('[SW PRECACHE] "/ocr/*" assets must NOT be included in cold-boot PRECACHE_URLS.');
  }

  let coreJsKb = 0;
  let lazyJsKb = 0;
  let lazyChunkCount = 0;
  let cssTotalKb = 0;

  if (existsSync(ASSETS_DIR)) {
    for (const file of readdirSync(ASSETS_DIR)) {
      const full = join(ASSETS_DIR, file);
      if (!statSync(full).isFile()) continue;
      const ext = extname(file).toLowerCase();
      const kb = gzipSizeKb(full);

      if (ext === ".css" || ext === ".js" || ext === ".mjs") {
        const expectedPrecacheUrl = `"/assets/${file}"`;
        if (!swSource.includes(expectedPrecacheUrl)) {
          failures.push(
            `[SW PRECACHE] Asset "/assets/${file}" is missing from dist/sw.js PRECACHE_URLS.`
          );
        }
      }

      if (ext === ".css") {
        cssTotalKb += kb;
      } else if (ext === ".js" || ext === ".mjs") {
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
        } else if (file.startsWith("vendor-ocr")) {
          if (kb > BUDGETS_GZIP_KB.vendorOcrChunk) {
            failures.push(
              `[BUDGET] ${file} is ${kb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.vendorOcrChunk} KB).`
            );
          }
        } else if (entryAssetFiles.has(file) || file.startsWith("opfs.worker")) {
          coreJsKb += kb;
        } else {
          lazyJsKb += kb;
          lazyChunkCount += 1;
        }
      }
    }
  }

  if (coreJsKb === 0) {
    failures.push("[BUDGET] Could not locate initial Core JS entry chunk in dist/index.html.");
  }
  if (coreJsKb > BUDGETS_GZIP_KB.coreJsTotal) {
    failures.push(
      `[BUDGET] Core initial JS is ${coreJsKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.coreJsTotal} KB).`
    );
  }
  if (lazyJsKb > BUDGETS_GZIP_KB.lazyJsTotal) {
    failures.push(
      `[BUDGET] Lazy on-demand JS chunks total ${lazyJsKb.toFixed(1)} KB gzipped (limit ${BUDGETS_GZIP_KB.lazyJsTotal} KB).`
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
    `MX Wngman Bundle Check: Core JS ${coreJsKb.toFixed(1)} KB gz | Lazy JS ${lazyJsKb.toFixed(1)} KB gz (${lazyChunkCount} chunks, all SW-precached) | CSS ${cssTotalKb.toFixed(1)} KB gz`
  );
}

const failures = [];
verifyPermissiveLicenses(failures);
verifyDistBudgets(failures);

if (failures.length > 0) {
  console.error(`\nMX Wngman Bundle & License Check FAILED (${failures.length} issue(s)):\n`);
  for (const f of failures) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}

console.log("MX Wngman Bundle & License Check PASSED.");
