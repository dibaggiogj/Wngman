import { join, relative, resolve, sep } from "node:path";

const SLICE_RANK = {
  shared: 0,
  entities: 1,
  features: 2,
  pages: 3,
  app: 4
};

// Approved monochrome UI, mathematical, and typographic non-ASCII glyphs (Standard #4).
// Any other non-ASCII glyph or OS emoji in index.html or src/**/*.ts (non-test) fails CI.
const APPROVED_CLIENT_GLYPHS = new Set([
  "✓", "✕", "←", "→", "↑", "↓", "↔", "↩", "•", "—", "–", "−",
  "×", "÷", "±", "°", "Ω", "Δ", "Σ", "π", "ρ", "θ", "√", "≈",
  "≤", "≥", "∈", "≡", "⋮", "⋯", "²", "³", "₁", "₂", "…", "›",
  "»", "™", "·"
]);

const COMPONENT_CSS_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/g;

function toPosix(filePath) {
  return filePath.split(sep).join("/");
}

function resolveImportTargetLayer(rootDir, file, rawSpec) {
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
    const resolved = toPosix(relative(rootDir, resolve(join(file.full, ".."), spec)));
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

export function checkDownwardSliceAndWorkerIsolation(rootDir, file, content, violations) {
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
    const target = resolveImportTargetLayer(rootDir, file, spec);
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

export function checkClientFetchAndInnerHtmlGuards(file, content, violations) {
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

export function checkPublicHeadersSecurityBaseline(file, content, violations) {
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

export function checkComponentCssZeroHardcodedColors(file, content, violations) {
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

export function checkZeroOsEmojisInAppChrome(file, content, violations) {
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
