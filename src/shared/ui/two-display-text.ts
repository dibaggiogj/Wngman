export const COMPACT_DISPLAY_MAX_PX = 700;

export function isCompactDisplayViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(`(max-width: ${COMPACT_DISPLAY_MAX_PX}px)`).matches;
  }
  return window.innerWidth <= COMPACT_DISPLAY_MAX_PX;
}

const CONNECTOR_TOKENS = new Set(["/", "&", "•", "-", "—"]);
const PREFIX_SYMBOLS = new Set(["+", "↩", "←"]);
const SUFFIX_SYMBOLS = new Set(["✓"]);
const MAX_INLINE_PAIR_LEN = 20;

function groupInlineNonDanglingTokens(line: string): string[] {
  const rawWords = line.split(" ").filter((w) => w.length > 0);
  if (rawWords.length <= 1) return rawWords;

  // Step 1: Bind tight prefix/suffix symbols and "#1 ENG".."#4 ENG" pairs
  const preGrouped: string[] = [];
  for (let i = 0; i < rawWords.length; i++) {
    let cur = rawWords[i]!;
    const next = rawWords[i + 1];

    if (PREFIX_SYMBOLS.has(cur) && next) {
      cur = `${cur} ${next}`;
      i += 1;
    } else if (/^#[1-4]$/.test(cur) && next === "ENG") {
      cur = `${cur} ${next}`;
      i += 1;
    } else if (cur.endsWith(":") && next && cur.length + 1 + next.length <= MAX_INLINE_PAIR_LEN) {
      cur = `${cur} ${next}`;
      i += 1;
    }

    const afterCur = rawWords[i + 1];
    if (afterCur && SUFFIX_SYMBOLS.has(afterCur)) {
      cur = `${cur} ${afterCur}`;
      i += 1;
    }

    preGrouped.push(cur);
  }

  // Step 2: Bind connector tokens ("/", "&", "•", "-", "—") so connectors never dangle
  const out: string[] = [];
  for (let i = 0; i < preGrouped.length; i++) {
    const cur = preGrouped[i]!;
    const op = preGrouped[i + 1];
    const rhs = preGrouped[i + 2];

    if (op && CONNECTOR_TOKENS.has(op) && rhs) {
      const combinedThree = `${cur} ${op} ${rhs}`;
      if (combinedThree.length <= MAX_INLINE_PAIR_LEN) {
        out.push(combinedThree);
        i += 2;
        continue;
      }
      out.push(cur);
      out.push(`${op} ${rhs}`);
      i += 2;
      continue;
    }

    if (CONNECTOR_TOKENS.has(cur) && op) {
      out.push(`${cur} ${op}`);
      i += 1;
      continue;
    }

    out.push(cur);
  }

  return out;
}

/**
 * Appends text while wrapping short slash/ampersand/unit/connector pairs in
 * `.u-nowrap` spans so connectors never dangle at line ends while preserving
 * 100% identical ASCII `el.textContent`.
 */
export function appendNonDanglingText(container: HTMLElement, text: string): void {
  if (!text) return;
  const lines = text.split("\n");

  lines.forEach((line, lineIdx) => {
    if (lineIdx > 0) {
      container.appendChild(document.createTextNode("\n"));
    }
    const trimmed = line.trim();
    if (!trimmed) {
      if (line.length > 0) {
        container.appendChild(document.createTextNode(line));
      }
      return;
    }

    if (lineIdx === 0 && container.childNodes.length > 0 && /^\s/.test(line)) {
      container.appendChild(document.createTextNode(" "));
    }

    const tokens = groupInlineNonDanglingTokens(trimmed);
    const needsInlineWrap =
      tokens.length > 1 && tokens.some((tok) => tok.includes(" "));
    const host: HTMLElement = needsInlineWrap
      ? (() => {
          const wrap = document.createElement("span");
          wrap.className = "nd-inline";
          container.appendChild(wrap);
          return wrap;
        })()
      : container;

    tokens.forEach((tok, tokIdx) => {
      if (tokIdx > 0) {
        host.appendChild(document.createTextNode(" "));
      }
      if (tok.includes(" ")) {
        const span = document.createElement("span");
        span.className = "u-nowrap";
        span.textContent = tok;
        host.appendChild(span);
      } else {
        host.appendChild(document.createTextNode(tok));
      }
    });

    if (lineIdx === lines.length - 1 && /\s$/.test(line)) {
      container.appendChild(document.createTextNode(" "));
    }
  });
}

export function setNonDanglingText(el: HTMLElement, text: string): void {
  el.textContent = "";
  appendNonDanglingText(el, text);
}

/**
 * Renders a semantic Two-Display heading:
 * - Wide (`> 700px`): `[primary][connector][secondary]` inline.
 * - Compact (`<= 700px`): `[connector]` hidden (`.td-head-sep`) and
 *   `[secondary]` stacked cleanly on line 2 (`.td-head-s`).
 * Preserves exact ASCII `el.textContent === primary + connector + secondary`.
 */
export function setTwoDisplayHeading(
  el: HTMLElement,
  primary: string,
  secondary: string,
  connector = " "
): void {
  el.textContent = "";

  const pSpan = document.createElement("span");
  pSpan.className = "td-head-p";
  appendNonDanglingText(pSpan, primary);

  const sepSpan = document.createElement("span");
  sepSpan.className = "td-head-sep";
  sepSpan.textContent = connector;

  const sSpan = document.createElement("span");
  sSpan.className = "td-head-s";
  appendNonDanglingText(sSpan, secondary);

  el.append(pSpan, sepSpan, sSpan);
}

/**
 * Appends a comma-separated list of dynamic identifiers where every item
 * (plus its trailing comma) is wrapped in `.atomic-modal-item` so individual
 * items never split mid-name across visual lines.
 */
export function appendAtomicCommaList(
  container: HTMLElement,
  items: readonly string[]
): void {
  items.forEach((item, idx) => {
    if (idx > 0) {
      container.appendChild(document.createTextNode(" "));
    }
    const span = document.createElement("span");
    span.className = "atomic-modal-item";
    span.textContent = idx < items.length - 1 ? `${item},` : item;
    container.appendChild(span);
  });
}
