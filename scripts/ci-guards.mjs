import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const THIS_FILE = import.meta.url.startsWith("file:")
  ? fileURLToPath(import.meta.url)
  : "";
const ROOT = THIS_FILE ? dirname(dirname(THIS_FILE)) : process.cwd();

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
const LINE_CAP_EXEMPT_PATHS = new Set([
  "scripts/build-faa-registry.mjs",
  "src/shared/config/constants.ts",
  "src/shared/config/fleets.ts",
  "src/features/voice-dictation/dictionary.ts"
]);

// Constructed dynamically so this guard script never contains banned literal tokens
const FORBIDDEN_LEGACY_TOKEN_RE = new RegExp(
  [
    "w" + "ngman",
    "w" + "ingman",
    "W" + "NG(?:CREW|DOC|LOTO|TASK|FMT|CALC|MAN)",
    "\\bW" + "NG-"
  ].join("|"),
  "i"
);
const DOWNLOCK_TOKEN_RE = /\b(downlock)(hud)?\b/gi;
const FORBIDDEN_LEGAL_SYMBOLS_RE = /[\u00A9\u00AE]/;

export function findForbiddenLegacyBrandMatch(text) {
  const match = FORBIDDEN_LEGACY_TOKEN_RE.exec(text);
  return match ? match[0] : null;
}

const BRAND_EXEMPT_PATHS = new Set([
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
  { re: /\b[a-z0-9-]+\.(?:pages|workers)\.dev\b/i, reason: "Hardcoded *.pages.dev or *.workers.dev hostname in client code is forbidden" },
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

function stripEscapesAndInterpolations(raw, quoteChar) {
  const noInterp = quoteChar === "`" ? raw.replace(/\$\{[^}]*\}/g, "") : raw;
  return noInterp.replace(/\\(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, "");
}

function isAllowedAllCapsDownLockLine(file, line) {
  if (file.rel === "public/manifest.webmanifest" || file.rel === "index.html") {
    return false;
  }
  if (line.includes("NOTEBOOK HANDOFF (COPY BACK TO DOWNLOCK HUD)")) {
    return true;
  }
  if (file.ext === ".md") {
    // In Markdown docs, allow ALL-CAPS DOWNLOCK only inside inline code spans (`...`)
    // or pure ALL-CAPS headings; forbid in mixed-case prose.
    const strippedBackticks = line.replace(/`[^`]*`/g, "");
    if (!/\bDOWNLOCK\b/.test(strippedBackticks)) return true;
    return !/[a-z]/.test(strippedBackticks);
  }
  // Allow uppercase token inside RegExp literals (e.g. /\b(?:PIN|DOWNLOCK)\b/)
  const regexRe = /\/((?:\\.|[^/\r\n])+)\/[gimsuy]*/g;
  let rm;
  while ((rm = regexRe.exec(line)) !== null) {
    const patternBody = rm[1] || "";
    if (!/\bDOWNLOCK\b/.test(patternBody)) continue;
    const strippedRegex = stripEscapesAndInterpolations(patternBody, "/");
    if (!/[a-z]/.test(strippedRegex)) {
      return true;
    }
  }
  // In TS/JS/MJS/TOML/YML, extract quoted/template string literals containing DOWNLOCK
  // and ensure the literal's static text (outside ${...} and \n escapes) has zero lowercase prose.
  const literalRe = /(["'`])((?:\\.|(?!\1).)*)\1/g;
  let matchedLiteral = false;
  let m;
  while ((m = literalRe.exec(line)) !== null) {
    const body = m[2] || "";
    if (!/\bDOWNLOCK\b/.test(body)) continue;
    matchedLiteral = true;
    const staticText = stripEscapesAndInterpolations(body, m[1]);
    if (/[a-z]/.test(staticText)) {
      return false;
    }
  }
  if (matchedLiteral) return true;
  return !/[a-z]/.test(line);
}

export function validateDownLockBrandLine(file, line, lineNum, violations) {
  DOWNLOCK_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = DOWNLOCK_TOKEN_RE.exec(line)) !== null) {
    const base = match[1] || "";
    const hud = match[2] || "";
    const full = match[0];

    // 1. Joined domain/hostname token (downlockhud / DOWNLOCKHUD)
    if (hud) {
      if (full !== "downlockhud" && full !== "DOWNLOCKHUD") {
        violations.push(
          `[BRAND CASING] ${file.rel}:${lineNum}: invalid joined casing "${full}" (use downlockhud.app or ALL-CAPS DOWNLOCKHUD.APP).`
        );
      }
      continue;
    }

    // 2. Exact "DownLock" display brand casing
    if (base === "DownLock") {
      const after = line.slice(match.index + full.length);
      const hudMatch = /^[ \t]+(hud)\b/i.exec(after);
      if (hudMatch && hudMatch[1] !== "HUD") {
        violations.push(
          `[BRAND CASING] ${file.rel}:${lineNum}: invalid HUD suffix "DownLock ${hudMatch[1]}" (use exact "DownLock HUD").`
        );
      }
      continue;
    }

    // 3. Lowercase internal identifier / filename slug or spoken landing-gear hardware noun ("gear downlock pin")
    if (base === "downlock") {
      const beforeSlice = line.slice(0, match.index);
      const beforeChar = match.index > 0 ? line[match.index - 1] : "";
      const afterSlice = line.slice(match.index + full.length);
      const afterChar = afterSlice[0] || "";
      const isSlugOrKey =
        beforeChar === "-" ||
        beforeChar === "_" ||
        beforeChar === "/" ||
        beforeChar === "." ||
        beforeChar === "=" ||
        afterChar === "-" ||
        afterChar === "_" ||
        afterChar === "/" ||
        afterChar === "." ||
        (beforeChar === '"' && afterChar === '"') ||
        (beforeChar === "`" && afterChar === "`");
      const isLandingGearHardwareNoun =
        /\bgear[ \t]+$/i.test(beforeSlice) ||
        /^[ \t]+(?:pin|pins|spring|actuator|bungee)\b/i.test(afterSlice);
      if ((!isSlugOrKey && !isLandingGearHardwareNoun) || /^[ \t]+(?:hud|app)\b/i.test(afterSlice)) {
        violations.push(
          `[BRAND CASING] ${file.rel}:${lineNum}: lowercase "${full}" is only allowed in internal storage/backup keys, file slugs, or landing-gear hardware nouns (use "DownLock" or "DownLock HUD").`
        );
      }
      continue;
    }

    // 4. ALL-CAPS UI / print / diagnostics / handoff literal ("DOWNLOCK" / "DOWNLOCK HUD")
    if (base === "DOWNLOCK") {
      if (!isAllowedAllCapsDownLockLine(file, line)) {
        violations.push(
          `[BRAND CASING] ${file.rel}:${lineNum}: ALL-CAPS "DOWNLOCK" is forbidden in titles, manifests, and mixed-case prose (use "DownLock" or "DownLock HUD").`
        );
      }
      continue;
    }

    // 5. Any other mixed-case typo ("Downlock", "DownLOck", "downLock", etc.)
    violations.push(
      `[BRAND CASING] ${file.rel}:${lineNum}: mistyped brand casing "${full}" (use exact "DownLock" or "DownLock HUD").`
    );
  }
}

const SLICE_RANK = {
  shared: 0,
  entities: 1,
  features: 2,
  pages: 3,
  app: 4
};

function resolveImportTargetLayer(file, rawSpec) {
  const spec = rawSpec.replace(/\$\{[^}]*\}/g, "__dyn__");
  if (spec.startsWith("@shared/")) return { domain: "src", layer: "shared" };
  if (spec.startsWith("@entities/")) return { domain: "src", layer: "entities" };
  if (spec.startsWith("@features/")) {
    return {
      domain: "src",
      layer: "features",
      featureSlice: spec.slice("@features/".length).split("/")[0] || ""
    };
  }
  if (spec.startsWith("@pages/")) return { domain: "src", layer: "pages" };
  if (spec.startsWith("@app/")) return { domain: "src", layer: "app" };
  if (spec.startsWith(".")) {
    const resolved = toPosix(relative(ROOT, resolve(join(file.full, ".."), spec)));
    if (resolved.startsWith("worker/") || resolved === "worker") {
      return { domain: "worker", layer: "worker" };
    }
    if (resolved.startsWith("src/")) {
      const parts = resolved.split("/");
      const layer = parts[1] || "";
      return {
        domain: "src",
        layer,
        featureSlice: layer === "features" ? parts[2] || "" : ""
      };
    }
  }
  if (/(?:^|\/)worker(?:\/|$)/.test(spec)) {
    return { domain: "worker", layer: "worker" };
  }
  if (/(?:^|\/)src\/(shared|entities|features|pages|app)(?:\/|$)/.test(spec)) {
    const m = /(?:^|\/)src\/(shared|entities|features|pages|app)(?:\/([^/]+))?/.exec(spec);
    return {
      domain: "src",
      layer: m ? m[1] : "",
      featureSlice: m && m[1] === "features" ? m[2] || "" : ""
    };
  }
  return null;
}

function checkDownwardSliceAndWorkerIsolation(file, content, violations) {
  if (file.ext !== ".ts") return;
  const isSrc = file.rel.startsWith("src/");
  const isWorker = file.rel.startsWith("worker/");
  if (!isSrc && !isWorker) return;

  const currentLayer = isSrc ? file.rel.split("/")[1] || "" : "worker";
  const currentFeatureSlice =
    isSrc && currentLayer === "features" ? file.rel.split("/")[2] || "" : "";

  const importRe =
    /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?(["'`])((?:\\.|(?!\1).)*)\1|\bimport\s*\(\s*(["'`])((?:\\.|(?!\3).)*)\3\s*\)/g;
  let match;
  while ((match = importRe.exec(content)) !== null) {
    const spec = (match[2] || match[4] || "").trim();
    if (!spec) continue;
    const target = resolveImportTargetLayer(file, spec);
    if (!target) continue;

    if (
      isSrc &&
      target.domain === "worker" &&
      file.rel !== "src/shared/queue25-contract-parity.test.ts"
    ) {
      violations.push(
        `[WORKER ISOLATION] ${file.rel}: client module cannot import worker module (${spec}).`
      );
      continue;
    }
    if (isWorker && target.domain === "src") {
      violations.push(
        `[WORKER ISOLATION] ${file.rel}: worker module cannot import browser src module (${spec}).`
      );
      continue;
    }
    if (isSrc && target.domain === "src") {
      const fromRank = SLICE_RANK[currentLayer];
      const toRank = SLICE_RANK[target.layer];
      if (fromRank !== undefined && toRank !== undefined && toRank > fromRank) {
        violations.push(
          `[DOWNWARD IMPORTS] ${file.rel}: layer "${currentLayer}" cannot import upward layer "${target.layer}" (${spec}).`
        );
      }
      if (
        currentLayer === "features" &&
        target.layer === "features" &&
        currentFeatureSlice &&
        target.featureSlice &&
        target.featureSlice !== currentFeatureSlice
      ) {
        violations.push(
          `[SLICE ISOLATION] ${file.rel}: feature "${currentFeatureSlice}" cannot import sibling feature "${target.featureSlice}" (${spec}).`
        );
      }
    }
  }
}

function checkClientFetchAndInnerHtmlGuards(file, content, violations) {
  if (
    !file.rel.startsWith("src/") ||
    file.ext !== ".ts" ||
    file.rel.endsWith(".test.ts")
  ) {
    return;
  }
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\r\n]*/g, "");

  if (file.rel !== "src/shared/lib/http.ts") {
    const rawFetchRe = /(?:^|[^.\w$])(?:globalThis\.|window\.)?fetch\s*\(/g;
    if (rawFetchRe.test(stripped)) {
      violations.push(
        `[HTTP WRAPPER GUARD] ${file.rel}: raw fetch() is forbidden outside src/shared/lib/http.ts (use apiFetchJson / apiFetchRaw).`
      );
    }
  }

  const innerHtmlTemplateRe = /\.innerHTML\s*\+?=\s*`(?:\\.|[^`])*?\$\{/g;
  if (innerHtmlTemplateRe.test(stripped)) {
    violations.push(
      `[XSS INNERHTML GUARD] ${file.rel}: template interpolation (\${...}) inside .innerHTML is forbidden (use DOM APIs and textContent).`
    );
  }
}

function checkPublicHeadersSecurityBaseline(file, content, violations) {
  if (file.rel !== "public/_headers") return;
  if (!/Strict-Transport-Security\s*:/i.test(content)) {
    violations.push(
      "[EDGE HEADERS GUARD] public/_headers: missing mandatory Strict-Transport-Security header."
    );
  }
  if (!/Referrer-Policy\s*:/i.test(content)) {
    violations.push(
      "[EDGE HEADERS GUARD] public/_headers: missing mandatory Referrer-Policy header."
    );
  }
}

// Approved monochrome UI, mathematical, and typographic non-ASCII glyphs (Standard #4).
// Any other non-ASCII glyph or OS emoji in index.html or src/**/*.ts (non-test) fails CI.
const APPROVED_CLIENT_GLYPHS = new Set([
  "✓", "✕", "←", "→", "↑", "↓", "↔", "↩", "•", "—", "–", "−",
  "×", "÷", "±", "°", "Ω", "Δ", "Σ", "π", "ρ", "θ", "√", "≈",
  "≤", "≥", "∈", "≡", "⋮", "⋯", "²", "³", "₁", "₂", "…", "›",
  "»", "™", "·"
]);

const COMPONENT_CSS_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/g;

function checkComponentCssZeroHardcodedColors(file, content, violations) {
  if (
    !file.rel.startsWith("src/shared/styles/") ||
    file.ext !== ".css" ||
    file.rel === "src/shared/styles/tokens.css"
  ) {
    return;
  }
  const strippedComments = content.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\r\n]/g, " ")
  );
  const lines = strippedComments.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] || "";
    COMPONENT_CSS_COLOR_RE.lastIndex = 0;
    const match = COMPONENT_CSS_COLOR_RE.exec(line);
    if (match) {
      violations.push(
        `[CSS TOKEN GUARD] ${file.rel}:${i + 1}: hardcoded color "${match[0]}" in component stylesheet is forbidden (define semantic tokens in tokens.css).`
      );
    }
  }
}

function splitTopLevelSelectors(header) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if ((ch === ")" || ch === "]") && depth > 0) depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(header.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(header.slice(start));
  return parts;
}

export function checkBannedNumericAndSearchInputs(file, content, violations) {
  const isTarget =
    file.rel === "index.html" ||
    (file.rel.startsWith("src/") &&
      file.ext === ".ts" &&
      !file.rel.endsWith(".test.ts"));
  if (!isTarget) return;

  const stripped =
    file.ext === ".html"
      ? content.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\r\n]/g, " "))
      : content
          .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\r\n]/g, " "))
          .replace(/\/\/[^\r\n]*/g, "");

  const lines = stripped.split(/\r?\n/);
  const bannedAttrRe =
    /\btype\s*=\s*["'`](number|search)["'`]|\.setAttribute\(\s*["'`]type["'`]\s*,\s*["'`](number|search)["'`]\s*\)/i;
  for (let i = 0; i < lines.length; i++) {
    const m = bannedAttrRe.exec(lines[i] || "");
    if (m) {
      const kind = (m[1] || m[2] || "").toLowerCase();
      violations.push(
        `[BANNED INPUT TYPE] ${file.rel}:${i + 1}: input type="${kind}" is forbidden by Standard #2 v2.3 (use type="text" with explicit inputMode).`
      );
    }
  }
}

export function checkStylesheetHoverAndFocusHygiene(file, content, violations) {
  if (!file.rel.startsWith("src/shared/styles/") || file.ext !== ".css") {
    return;
  }
  const stripped = content.replace(/\/\*[\s\S]*?\*\//g, (c) =>
    c.replace(/[^\r\n]/g, " ")
  );
  const blockStack = [];
  let headerBuf = "";
  let headerLine = 1;
  let lineNum = 1;
  let quote = "";

  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === "\n") {
      lineNum += 1;
    }
    if (quote) {
      if (ch === "\\" && i + 1 < stripped.length) {
        i += 1;
        if (stripped[i] === "\n") lineNum += 1;
      } else if (ch === quote) {
        quote = "";
      }
      headerBuf += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!headerBuf.trim()) headerLine = lineNum;
      quote = ch;
      headerBuf += ch;
      continue;
    }
    if (ch === "{") {
      const header = headerBuf.trim();
      const ruleLine = header ? headerLine : lineNum;
      headerBuf = "";
      if (header.startsWith("@")) {
        const isHoverMedia =
          /^@media\b/i.test(header) &&
          /\(\s*hover\s*:\s*hover\s*\)/i.test(header) &&
          !/\bnot\s*(?:\(\s*hover\s*:\s*hover\s*\)|\ball\b)/i.test(header);
        blockStack.push({ isHoverMedia });
      } else {
        const insideHover = blockStack.some((b) => b.isHoverMedia);
        for (const rawSel of splitTopLevelSelectors(header)) {
          const sel = rawSel.trim().replace(/\s+/g, " ");
          if (!sel) continue;
          if (!insideHover && /:hover\b/.test(sel)) {
            violations.push(
              `[CSS HOVER/FOCUS GUARD] ${file.rel}:${ruleLine}: selector "${sel}" uses :hover outside @media (hover: hover).`
            );
          }
          if (
            /\bbutton(?:[.#[][^\s>+~:]*)?:focus(?!-visible\b|-within\b|:not\(\s*:focus-visible\s*\))/.test(
              sel
            )
          ) {
            violations.push(
              `[CSS HOVER/FOCUS GUARD] ${file.rel}:${ruleLine}: selector "${sel}" uses bare button:focus without :focus-visible or :not(:focus-visible).`
            );
          }
        }
        blockStack.push({ isHoverMedia: false });
      }
      continue;
    }
    if (ch === "}") {
      headerBuf = "";
      if (blockStack.length > 0) blockStack.pop();
      continue;
    }
    if (ch === ";") {
      headerBuf = "";
      continue;
    }
    if (!headerBuf.trim() && !/\s/.test(ch)) {
      headerLine = lineNum;
    }
    headerBuf += ch;
  }
}

export function checkNoGlobalContextMenuListeners(file, content, violations) {
  if (!file.rel.startsWith("src/") || file.ext !== ".ts") return;
  const stripped = content
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\r\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, "");
  const lines = stripped.split(/\r?\n/);
  const globalCtxRe =
    /\b(?:window|document|globalThis)\.addEventListener\(\s*["'`]contextmenu["'`]/;
  for (let i = 0; i < lines.length; i++) {
    if (globalCtxRe.test(lines[i] || "")) {
      violations.push(
        `[GLOBAL CONTEXTMENU GUARD] ${file.rel}:${i + 1}: global window/document contextmenu listener is forbidden (scope contextmenu suppression strictly to trigger elements).`
      );
    }
  }
}

function checkZeroOsEmojisInAppChrome(file, content, violations) {
  const isChromeSource =
    file.rel === "index.html" ||
    (file.rel.startsWith("src/") &&
      file.ext === ".ts" &&
      !file.rel.endsWith(".test.ts"));
  if (!isChromeSource) return;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] || "";
    for (const ch of line) {
      const cp = ch.codePointAt(0) || 0;
      if (cp <= 127) continue;
      if (!APPROVED_CLIENT_GLYPHS.has(ch)) {
        violations.push(
          `[ZERO OS EMOJI GUARD] ${file.rel}:${i + 1}: unapproved glyph "${ch}" (U+${cp.toString(16).toUpperCase().padStart(4, "0")}) in app chrome (use monochrome 24x24 2px inline SVG from icons.ts / status-icons.ts).`
        );
      }
    }
  }
}

function runGuards() {
  const files = walkFiles(ROOT);
  const violations = [];

  for (const file of files) {
    const badPathToken = findForbiddenLegacyBrandMatch(file.rel);
    if (badPathToken) {
      violations.push(
        `[LEGACY BRAND BAN] ${file.rel}: filename contains forbidden legacy token "${badPathToken}".`
      );
    }

    if (!TEXT_EXTENSIONS.has(file.ext) && file.rel !== "public/_headers") continue;
    const content = readFileSync(file.full, "utf8");

    if (file.rel !== "scripts/ci-guards.mjs") {
      const linesForLegacy = content.split(/\r?\n/);
      for (let i = 0; i < linesForLegacy.length; i++) {
        const badToken = findForbiddenLegacyBrandMatch(linesForLegacy[i] || "");
        if (badToken) {
          violations.push(
            `[LEGACY BRAND BAN] ${file.rel}:${i + 1}: contains forbidden legacy token "${badToken}" (use DownLock / DownLock HUD / DL* clean-slate identifiers).`
          );
        }
      }
    }

    // 1. Brand Casing & Pre-Pilot Legal Marking Guard
    if (!BRAND_EXEMPT_PATHS.has(file.rel)) {
      const linesArr = content.split(/\r?\n/);
      for (let i = 0; i < linesArr.length; i++) {
        validateDownLockBrandLine(file, linesArr[i] || "", i + 1, violations);
      }
    }

    const isAppOrWorkerSource =
      file.rel === "index.html" ||
      file.rel.startsWith("public/") ||
      (file.rel.startsWith("src/") && !file.rel.endsWith(".test.ts")) ||
      (file.rel.startsWith("worker/") && !file.rel.endsWith(".test.ts"));

    if (isAppOrWorkerSource && FORBIDDEN_LEGAL_SYMBOLS_RE.test(content)) {
      violations.push(
        `[LEGAL MARKING] ${file.rel}: contains forbidden pre-pilot © or ® symbol (use plain DownLock HUD or DownLock HUD™ only).`
      );
    }

    // 2. 700-Line Hard Ceiling Guard (static catalog files exempted per AI_RULES §2.4 & eslint.config.mjs)
    if (LINE_CAP_EXTENSIONS.has(file.ext) && !LINE_CAP_EXEMPT_PATHS.has(file.rel)) {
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

    // 4. Downward Slice, Sibling Feature & Worker Isolation (Static + Dynamic Imports)
    checkDownwardSliceAndWorkerIsolation(file, content, violations);

    // 4b. Client HTTP Wrapper, XSS innerHTML & Edge Security Headers Guards
    checkClientFetchAndInnerHtmlGuards(file, content, violations);
    checkPublicHeadersSecurityBaseline(file, content, violations);

    // 5. Standard #8 Zero Hardcoded Hex/RGB/HSL Colors in Component CSS
    checkComponentCssZeroHardcodedColors(file, content, violations);

    // 6. Standard #4 Zero OS Emojis in App Chrome (allowing approved monochrome glyphs including ↩ U+21A9)
    checkZeroOsEmojisInAppChrome(file, content, violations);

    // 7. Standard #2 & #7 v2.3 Guards (Banned number/search inputs, @media(hover:hover) + button:focus, 0 global contextmenu)
    checkBannedNumericAndSearchInputs(file, content, violations);
    checkStylesheetHoverAndFocusHygiene(file, content, violations);
    checkNoGlobalContextMenuListeners(file, content, violations);
  }

  if (violations.length > 0) {
    console.error(`\nDownLock HUD CI Guards FAILED (${violations.length} violation(s)):\n`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  console.log(`DownLock HUD CI Guards PASSED (${files.length} files verified).`);
}

if (THIS_FILE && process.argv[1] && resolve(process.argv[1]) === THIS_FILE) {
  runGuards();
}
