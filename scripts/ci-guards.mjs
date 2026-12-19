import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkBannedNumericAndSearchInputs,
  checkClientFetchAndInnerHtmlGuards,
  checkComponentCssZeroHardcodedColors,
  checkDownwardSliceAndWorkerIsolation,
  checkNoGlobalContextMenuListeners,
  checkNoMechanicVendorJargon,
  checkPublicHeadersSecurityBaseline,
  checkStylesheetCircularButtonGuard,
  checkStylesheetHoverAndFocusHygiene,
  checkZeroOsEmojisInAppChrome,
  lexCodeAndStripComments,
  stripCodeCommentsPreservingLiterals
} from "./ci-guards-code-css.mjs";

export {
  checkBannedNumericAndSearchInputs,
  checkClientFetchAndInnerHtmlGuards,
  checkComponentCssZeroHardcodedColors,
  checkNoGlobalContextMenuListeners,
  checkNoMechanicVendorJargon,
  checkStylesheetCircularButtonGuard,
  checkStylesheetHoverAndFocusHygiene,
  stripCodeCommentsPreservingLiterals
};

const THIS_FILE = import.meta.url.startsWith("file:") ? fileURLToPath(import.meta.url) : "";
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

const LINE_CAP_EXTENSIONS = new Set([".ts", ".mjs"]);
export const WARN_LINES = 650;
export const MAX_LINES = 1000;
const LINE_CAP_EXEMPT_PATHS = new Set([
  "scripts/build-faa-registry.mjs",
  "src/shared/config/constants.ts",
  "src/shared/config/fleets.ts",
  "src/features/voice-dictation/dictionary.ts"
]);

export function checkProductionFileLineCap(file, content, violations, warnings = []) {
  if (!LINE_CAP_EXTENSIONS.has(file.ext)) return;
  if (
    file.rel.endsWith(".test.ts") ||
    file.rel.endsWith(".spec.ts") ||
    file.rel.startsWith("worker/__tests__/") ||
    LINE_CAP_EXEMPT_PATHS.has(file.rel)
  ) {
    return;
  }
  const lines = countLines(content);
  if (lines > MAX_LINES) {
    violations.push(
      `[FILE SIZE] ${file.rel}: ${lines} lines exceeds ${MAX_LINES}-line hard ceiling.`
    );
  } else if (lines > WARN_LINES) {
    warnings.push(
      `[FILE SIZE WARN] ${file.rel}: ${lines} lines exceeds ${WARN_LINES}-line warning threshold (hard ceiling: ${MAX_LINES}).`
    );
  }
}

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

// Constructed dynamically so this guard script never contains personal email or handle literals
const FORBIDDEN_PERSONAL_GMAIL_RE = new RegExp(
  [
    "@" + "(?:g" + "mail|google" + "mail)\\.com\\b",
    "\\b" + "swa" + "mech" + "wn\\b",
    "\\b" + "dibag" + "gio" + "gj\\b"
  ].join("|"),
  "i"
);

const WORKER_BANNED_TEST_LITERAL_RE =
  /__tests__|test-do-harness|mock-oidc-idp|node-sqlite-storage|\.test\.(?:ts|js)\b/;
const WORKER_BANNED_TEST_IMPORT_TOKEN_RE =
  /(?:^|\/)(?:__tests__|mock-oidc-idp|test-do-harness|node-sqlite-storage)(?:\/|\.ts|\.js|$)|\.test(?:\.ts|\.js)?$/;

function decodeLiteralTokenText(tok) {
  let raw = tok.value || "";
  if (tok.type === "string") {
    const q = raw[0];
    if ((q === '"' || q === "'") && raw.length >= 2 && raw[raw.length - 1] === q) {
      raw = raw.slice(1, -1);
    } else if (q === '"' || q === "'") {
      raw = raw.slice(1);
    }
  } else if (tok.type === "template_head" || tok.type === "template_middle") {
    if (raw.startsWith("`")) raw = raw.slice(1);
    if (raw.endsWith("${")) raw = raw.slice(0, -2);
  } else if (tok.type === "template_static" || tok.type === "template_tail") {
    if (raw.startsWith("`")) raw = raw.slice(1);
    if (raw.endsWith("`")) raw = raw.slice(0, -1);
  }
  return raw
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\([^ux0-9\r\n])/g, "$1");
}

export function checkZeroPersonalGmailLiterals(file, content, violations) {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = FORBIDDEN_PERSONAL_GMAIL_RE.exec(lines[i] || "");
    if (match) {
      violations.push(
        `[PERSONAL GMAIL BAN] ${file.rel}:${i + 1}: personal Gmail or founder handle literal "${match[0]}" is forbidden (use RFC 2606 @downlock.test / @*.example fixtures; bare "gmail.com" domain blocklist strings remain permitted).`
      );
    }
  }
}

export function checkWorkerProductionNoTestImports(rootDir, file, content, violations) {
  if (
    !file.rel.startsWith("worker/") ||
    file.ext !== ".ts" ||
    file.rel.endsWith(".test.ts") ||
    file.rel.startsWith("worker/__tests__/")
  ) {
    return;
  }
  const { tokens } = lexCodeAndStripComments(content);
  const flaggedLines = new Set();

  for (const tok of tokens) {
    if (tok.type !== "string" && !tok.type.startsWith("template_")) continue;
    const decoded = decodeLiteralTokenText(tok).trim();
    if (!decoded) continue;
    const normalized = decoded.replace(/\\/g, "/");
    let resolvedRel = "";
    if (tok.type === "string" && normalized.startsWith(".") && file.full) {
      resolvedRel = toPosix(relative(rootDir, resolve(join(file.full, ".."), normalized)));
    }
    if (
      WORKER_BANNED_TEST_LITERAL_RE.test(normalized) ||
      (resolvedRel && WORKER_BANNED_TEST_IMPORT_TOKEN_RE.test(resolvedRel))
    ) {
      if (!flaggedLines.has(tok.line)) {
        flaggedLines.add(tok.line);
        violations.push(
          `[WORKER TEST ISOLATION] ${file.rel}:${tok.line}: production worker module cannot import or reference test helper or __tests__ module (${tok.value}).`
        );
      }
    }
  }
}

export function findForbiddenLegacyBrandMatch(text) {
  const match = FORBIDDEN_LEGACY_TOKEN_RE.exec(text);
  return match ? match[0] : null;
}

const BRAND_EXEMPT_PATHS = new Set(["scripts/ci-guards.mjs", "package-lock.json"]);

const FORBIDDEN_CLIENT_PATTERNS = [
  { re: /cdn\.jsdelivr\.net/i, reason: "External jsDelivr CDN URL is forbidden" },
  { re: /unpkg\.com/i, reason: "External unpkg CDN URL is forbidden" },
  { re: /cdnjs\.cloudflare\.com/i, reason: "External cdnjs URL is forbidden" },
  {
    re: /fonts\.googleapis\.com|fonts\.gstatic\.com/i,
    reason: "External Google Fonts URL is forbidden"
  },
  {
    re: /accounts\.google\.com|oauth2\.googleapis\.com|www\.googleapis\.com/i,
    reason: "Google OAuth/API URL is forbidden"
  },
  {
    re: /tile\.openstreetmap\.org/i,
    reason: "Direct OpenStreetMap tile URL is forbidden (use /api/tiles/base)"
  },
  {
    re: /mesonet\.agron\.iastate\.edu/i,
    reason: "Direct Mesonet NEXRAD URL is forbidden (use /api/tiles/nexrad)"
  },
  {
    re: /aviationweather\.gov|api\.weather\.gov/i,
    reason: "Direct weather API URL in client code is forbidden (use /api/weather)"
  },
  {
    re: /(?:https?:\/\/[^\s"'`]*(?:aerodatabox|flightaware|rapidapi|magicapi|api\.market)|aerodatabox\.p\.rapidapi\.com|aeroapi\.flightaware\.com)/i,
    reason: "Direct flight API URL in client code is forbidden (use /api/flight)"
  },
  {
    re: /\b[a-z0-9-]+\.(?:pages|workers)\.dev\b/i,
    reason: "Hardcoded *.pages.dev or *.workers.dev hostname in client code is forbidden"
  },
  {
    re: /<(?:script|link)\b[^>]+(?:src|href)\s*=\s*["']https?:\/\//i,
    reason: "External <script> or <link> tag is forbidden"
  },
  {
    re: /wasm-unsafe-eval/i,
    reason: "CSP 'wasm-unsafe-eval' is forbidden (enforce strict script-src 'self')"
  }
];

function toPosix(filePath) {
  return filePath.split(sep).join("/");
}

export function countLines(content) {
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
  if (file.ext === ".html") {
    if (/<title\b/i.test(line)) return false;
    const visibleHtmlText = line.replace(/<[^>]*>/g, " ");
    return !/[a-z]/.test(visibleHtmlText);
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
  if (file.ext === ".md") return;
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
      if (
        (!isSlugOrKey && !isLandingGearHardwareNoun) ||
        /^[ \t]+(?:hud|app)\b/i.test(afterSlice)
      ) {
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

function runGuards() {
  const files = walkFiles(ROOT);
  const violations = [];
  const warnings = [];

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

    // 0b. Zero Personal Gmail / Founder Handle Literals (0 exemptions repo-wide; bare "gmail.com" domain blocklist strings permitted)
    checkZeroPersonalGmailLiterals(file, content, violations);

    // 1. Brand Casing & Pre-Pilot Legal Marking Guard (.md prose exempted; legacy token ban above remains 100% repo-wide)
    if (!BRAND_EXEMPT_PATHS.has(file.rel) && file.ext !== ".md") {
      const linesArr = content.split(/\r?\n/);
      for (let i = 0; i < linesArr.length; i++) {
        validateDownLockBrandLine(file, linesArr[i] || "", i + 1, violations);
      }
    }

    const isAppOrWorkerSource =
      file.rel === "index.html" ||
      file.rel.startsWith("public/") ||
      (file.rel.startsWith("src/") && !file.rel.endsWith(".test.ts")) ||
      (file.rel.startsWith("worker/") &&
        !file.rel.endsWith(".test.ts") &&
        !file.rel.startsWith("worker/__tests__/"));

    if (isAppOrWorkerSource && FORBIDDEN_LEGAL_SYMBOLS_RE.test(content)) {
      violations.push(
        `[LEGAL MARKING] ${file.rel}: contains forbidden pre-pilot © or ® symbol (use plain DownLock HUD or DownLock HUD™ only).`
      );
    }

    // 2. 650L Warning / 1000L Hard Ceiling on Production .ts & .mjs (.css, *.test.ts, *.spec.ts & static catalogs exempted)
    checkProductionFileLineCap(file, content, violations, warnings);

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

    // 4. Downward Slice, Sibling Feature, Worker Isolation & Production Worker Test-Helper Ban
    checkDownwardSliceAndWorkerIsolation(ROOT, file, content, violations);
    checkWorkerProductionNoTestImports(ROOT, file, content, violations);

    // 4b. Client HTTP Wrapper, XSS innerHTML & Edge Security Headers Guards
    checkClientFetchAndInnerHtmlGuards(file, content, violations);
    checkPublicHeadersSecurityBaseline(file, content, violations);

    // 5. Standard #8 Zero Hardcoded Hex/RGB/HSL Colors in Component CSS
    checkComponentCssZeroHardcodedColors(file, content, violations);

    // 6. Standard #4 Zero OS Emojis in App Chrome (allowing approved monochrome glyphs including ↩ U+21A9)
    checkZeroOsEmojisInAppChrome(file, content, violations);

    // 7. Standard #2, #4 & #7 v3.0 Guards (Banned number/search inputs, @media(hover:hover) + button:focus, 0 global contextmenu, 0 circular square buttons, 0 mechanic vendor/jargon copy)
    checkBannedNumericAndSearchInputs(file, content, violations);
    checkStylesheetHoverAndFocusHygiene(file, content, violations);
    checkNoGlobalContextMenuListeners(file, content, violations);
    checkStylesheetCircularButtonGuard(file, content, violations);
    checkNoMechanicVendorJargon(file, content, violations);
  }

  if (warnings.length > 0) {
    console.warn(
      `\nDownLock HUD CI Guards Advisory (${warnings.length} file-size warning(s) > ${WARN_LINES}L):`
    );
    for (const w of warnings) {
      console.warn(`  - ${w}`);
    }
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
