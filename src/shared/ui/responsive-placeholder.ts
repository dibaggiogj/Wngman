const MOBILE_MEDIA_QUERY = "(max-width: 640px)";

const EXACT_COMPACT_MAP: Readonly<Record<string, string>> = {
  "ENTER TAIL (N8712L) OR 3–4 DIGIT NOSE...": "TAIL (N8712L) OR NOSE #",
  "TYPE A NOTE OR HOLD VOICE TO ADD...": "TYPE SHIFT NOTE...",
  "TYPE CREW MESSAGE...": "CREW MESSAGE...",
  "E.G., DAL, DEN, ANC, HNL...": "3-LETTER STA (E.G., DAL)",
  "E.G., P6-2, FLT DECK, LH ENG...": "E.G., P6-2, FLT DECK",
  "BREAKER / VALVE / LOCKOUT ITEM...": "BREAKER / VALVE / ITEM",
  "OR ENTER CREW INVITE CODE...": "CREW INVITE CODE",
  "SEARCH LOCAL DOCUMENTS...": "SEARCH DOCUMENTS...",
  "SEARCH TASK TEMPLATES...": "SEARCH TEMPLATES...",
  "SEARCH PERSONAL TASKS...": "SEARCH TASKS...",
  "SEARCH FLEET QUICK REF DOCS...": "SEARCH QUICK REF...",
  "SHORT SUMMARY OF THE ISSUE...": "ISSUE SUMMARY...",
  "E.G., NEW CALCULATOR OR WORKFLOW ENHANCEMENT...": "FEATURE IDEA TITLE...",
  "E.G., 737-800 TIRE PRESSURE LIMITS...": "E.G., 737 TIRE PRESSURES",
  "OPTIONAL CONTEXT NOTE...": "OPTIONAL NOTE...",
  "E.G., IDG OIL FILTER REPLACEMENT...": "E.G., IDG OIL FILTER",
  "PANEL / LOCATION (E.G., P6-2)...": "LOCATION (E.G., P6-2)",
  "DESCRIPTION (E.G., GEN 1 CTRL)...": "DESC (E.G., GEN 1 CTRL)",
  "NEW LOTO TYPE LABEL...": "NEW LOTO TYPE...",
  "CUSTOM FIELD NAME (E.G., COLLAR #)...": "FIELD NAME (E.G., COLLAR #)",
  "DOOR / PANEL NAME (E.G., APU COWL DOOR, RADOME)...": "DOOR / PANEL (E.G., RADOME)",
  "MONTHLY UNIT CAP (4800)": "MONTHLY CAP (4800)",
  "FIDS CACHE MINUTES (15)": "FIDS CACHE MIN (15)",
  "TAIL CACHE MINUTES (5)": "TAIL CACHE MIN (5)",
  "AMOUNT USD (E.G., 5.00)": "AMOUNT USD (5.00)"
};

let initialized = false;
let syncingAttr = false;

function toCompactPlaceholder(fullText: string): string {
  const trimmed = fullText.trim();
  const exact = EXACT_COMPACT_MAP[trimmed];
  if (exact) return exact;

  const lobbyMatch = /^SEARCH OR CREATE ([A-Z0-9-]+) LOBBY/i.exec(trimmed);
  if (lobbyMatch?.[1]) {
    return `SEARCH / CREATE ${lobbyMatch[1].toUpperCase()} LOBBY`;
  }

  if (/^VENDOR\s*\(/i.test(trimmed)) {
    return "VENDOR NAME...";
  }

  return fullText;
}

function syncInputPlaceholder(input: HTMLInputElement, compactMode: boolean): void {
  const currentAttr = input.getAttribute("placeholder");
  if (!currentAttr) return;

  const savedFull = input.dataset.phFull;
  let canonicalFull = savedFull ?? currentAttr;

  if (
    savedFull &&
    currentAttr !== savedFull &&
    currentAttr !== toCompactPlaceholder(savedFull)
  ) {
    canonicalFull = currentAttr;
  }

  if (input.dataset.phFull !== canonicalFull) {
    input.dataset.phFull = canonicalFull;
  }

  const desired = compactMode ? toCompactPlaceholder(canonicalFull) : canonicalFull;
  if (currentAttr !== desired) {
    syncingAttr = true;
    try {
      input.setAttribute("placeholder", desired);
    } finally {
      syncingAttr = false;
    }
  }
}

function syncAllInputsInSubtree(root: ParentNode, compactMode: boolean): void {
  if (root instanceof HTMLInputElement) {
    syncInputPlaceholder(root, compactMode);
  }
  const inputs = root.querySelectorAll("input[placeholder]");
  inputs.forEach((node) => {
    if (node instanceof HTMLInputElement) {
      syncInputPlaceholder(node, compactMode);
    }
  });
}

export function initResponsivePlaceholders(): void {
  if (
    initialized ||
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return;
  }
  initialized = true;

  const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
  const applyAll = (): void => {
    if (document.body) {
      syncAllInputsInSubtree(document.body, mql.matches);
    }
  };

  applyAll();

  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", applyAll);
  }

  if (typeof MutationObserver !== "undefined" && document.body) {
    const observer = new MutationObserver((mutations) => {
      if (syncingAttr) return;
      const compact = mql.matches;
      for (const m of mutations) {
        if (m.type === "attributes" && m.target instanceof HTMLInputElement) {
          syncInputPlaceholder(m.target, compact);
        } else if (m.type === "childList") {
          m.addedNodes.forEach((added) => {
            if (added instanceof HTMLElement) {
              syncAllInputsInSubtree(added, compact);
            }
          });
        }
      }
    });

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["placeholder"]
    });
  }
}
