import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".wrangler",
  "coverage",
  "playwright-report",
  "test-results",
  "blob-report"
]);

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".json",
  ".webmanifest",
  ".toml",
  ".yml",
  ".yaml",
  ".md",
  ".svg",
  ".txt"
]);

const LINE_CAP_EXTENSIONS = new Set([".ts", ".js", ".mjs", ".css", ".html"]);
const MAX_LINES = 700;

// Constructed dynamically so this guard script never contains the banned literal token
const FORBIDDEN_BRAND_RE = new RegExp("W" + "Ngman", "g");
const BRAND_EXEMPT_PATHS = new Set([
  "docs/AI_RULES.md",
  "scripts/ci-guards.mjs",
  "package-lock.json"
]);

const FORBIDDEN_CLIENT_PATTERNS = [
  { re: /cdn\.jsdelivr\.net/i, reason: "External jsDelivr CDN URL is forbidden" },
  { re: /unpkg\.com/i, reason: "External unpkg CDN URL is forbidden" },
  { re: /cdnjs\.cloudflare\.com/i, reason: "External cdnjs URL is forbidden" },
  { re: /fonts\.googleapis\.com|fonts\.gstatic\.com/i, reason: "External Google Fonts URL is forbidden" },
  { re: /accounts\.google\.com|oauth2\.googleapis\.com|www\.googleapis\.com/i, reason: "Google OAuth/API URL is forbidden" },
  { re: /tile\.openstreetmap\.org/i, reason: "Direct OpenStreetMap tile URL is forbidden (use /api/tiles/base)" },
  { re: /mesonet\.agron\.iastate\.edu/i, reason: "Direct Mesonet NEXRAD URL is forbidden (use /api/tiles/nexrad)" },
  { re: /aviationweather\.gov|api\.weather\.gov/i, reason: "Direct weather API URL in client code is forbidden (use /api/weather)" },
  { re: /(?:https?:\/\/[^\s"'`]*(?:aerodatabox|flightaware|rapidapi|magicapi|api\.market)|aerodatabox\.p\.rapidapi\.com|aeroapi\.flightaware\.com)/i, reason: "Direct flight API URL in client code is forbidden (use /api/flight)" },
  { re: /\.[a-z0-9-]+\.pages\.dev\b|wngman\.pages\.dev\b/i, reason: "Hardcoded *.pages.dev hostname in client code is forbidden" },
  { re: /\.[a-z0-9-]+\.workers\.dev\b/i, reason: "Hardcoded *.workers.dev hostname in client code is forbidden" },
  { re: /<(?:script|link)\b[^>]+(?:src|href)\s*=\s*["']https?:\/\//i, reason: "External <script> or <link> tag is forbidden" },
  { re: /wasm-unsafe-eval/i, reason: "CSP 'wasm-unsafe-eval' is forbidden (enforce strict script-src 'self')" }
];

function toPosix(filePath) {
  return filePath.split(sep).join("/");
}

function countLines(content) {
  if (!content.length) return 0;
  const normalized = content.endsWith("\r\n")
    ? content.slice(0, -2)
    : content.endsWith("\n")
      ? content.slice(0, -1)
      : content;
  return normalized.split(/\r?\n/).length;
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = toPosix(relative(ROOT, full));
    if (rel === "public/vendor" || rel === "public/faa") continue;
    const st = statSync(full);
    if (st.isDirectory()) {
      if (!IGNORED_DIRS.has(entry)) walkFiles(full, out);
    } else if (st.isFile()) {
      out.push({ full, rel, ext: extname(entry).toLowerCase() });
    }
  }
  return out;
}

function checkSiblingFeatureImports(file, content, violations) {
  if (!file.rel.startsWith("src/features/") || file.ext !== ".ts") return;
  const parts = file.rel.split("/");
  const currentSlice = parts[2];
  if (!currentSlice) return;

  const importRe = /(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  let match;
  while ((match = importRe.exec(content)) !== null) {
    const spec = match[1] || match[2] || "";
    if (!spec) continue;

    if (spec.startsWith("@features/")) {
      const targetSlice = spec.slice("@features/".length).split("/")[0];
      if (targetSlice && targetSlice !== currentSlice) {
        violations.push(
          `[SLICE ISOLATION] ${file.rel}: feature "${currentSlice}" cannot import sibling feature "${targetSlice}" (${spec}).`
        );
      }
      continue;
    }

    if (spec.startsWith(".")) {
      const resolved = toPosix(relative(ROOT, resolve(join(file.full, ".."), spec)));
      if (resolved.startsWith("src/features/")) {
        const targetSlice = resolved.split("/")[2];
        if (targetSlice && targetSlice !== currentSlice) {
          violations.push(
            `[SLICE ISOLATION] ${file.rel}: feature "${currentSlice}" cannot relatively import sibling feature "${targetSlice}" (${spec}).`
          );
        }
      }
    }
  }
}

function runGuards() {
  const files = walkFiles(ROOT);
  const violations = [];

  for (const file of files) {
    if (FORBIDDEN_BRAND_RE.test(file.rel)) {
      violations.push(`[BRAND CASING] ${file.rel}: filename contains forbidden legacy casing.`);
    }
    FORBIDDEN_BRAND_RE.lastIndex = 0;

    if (!TEXT_EXTENSIONS.has(file.ext)) continue;
    const content = readFileSync(file.full, "utf8");

    // 1. Brand Casing Guard
    if (!BRAND_EXEMPT_PATHS.has(file.rel)) {
      if (FORBIDDEN_BRAND_RE.test(content)) {
        violations.push(
          `[BRAND CASING] ${file.rel}: contains forbidden legacy uppercase-N spelling (use Wngman or MX Wngman).`
        );
      }
      FORBIDDEN_BRAND_RE.lastIndex = 0;
    }

    // 2. 700-Line Hard Ceiling Guard
    if (LINE_CAP_EXTENSIONS.has(file.ext)) {
      const lines = countLines(content);
      if (lines > MAX_LINES) {
        violations.push(`[FILE SIZE] ${file.rel}: ${lines} lines exceeds ${MAX_LINES}-line hard ceiling.`);
      }
    }

    // 3. Client Zero-CDN, Zero-OAuth & Dev-Hostname Guard
    const isClientAsset =
      file.rel === "index.html" ||
      (file.rel.startsWith("src/") && !file.rel.endsWith(".test.ts")) ||
      file.rel.startsWith("public/");

    if (isClientAsset) {
      for (const rule of FORBIDDEN_CLIENT_PATTERNS) {
        if (rule.re.test(content)) {
          violations.push(`[CLIENT IT GUARD] ${file.rel}: ${rule.reason}.`);
        }
      }
    }

    // 4. Sibling Feature Slice Import Guard
    checkSiblingFeatureImports(file, content, violations);
  }

  if (violations.length > 0) {
    console.error(`\nMX Wngman CI Guards FAILED (${violations.length} violation(s)):\n`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(`MX Wngman CI Guards PASSED (${files.length} files verified).`);
}

runGuards();
