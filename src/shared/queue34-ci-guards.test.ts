import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

interface GuardFileDescriptor {
  readonly rel: string;
  readonly ext: string;
}

interface CiGuardsQ34Exports {
  readonly WARN_LINES: number;
  readonly MAX_LINES: number;
  readonly checkProductionFileLineCap: (
    file: GuardFileDescriptor,
    content: string,
    violations: string[],
    warnings?: string[]
  ) => void;
  readonly checkClientFetchAndInnerHtmlGuards: (
    file: GuardFileDescriptor,
    content: string,
    violations: string[]
  ) => void;
  readonly checkComponentCssZeroHardcodedColors: (
    file: GuardFileDescriptor,
    content: string,
    violations: string[]
  ) => void;
  readonly checkBannedNumericAndSearchInputs: (
    file: GuardFileDescriptor,
    content: string,
    violations: string[]
  ) => void;
  readonly checkStylesheetHoverAndFocusHygiene: (
    file: GuardFileDescriptor,
    content: string,
    violations: string[]
  ) => void;
  readonly checkNoGlobalContextMenuListeners: (
    file: GuardFileDescriptor,
    content: string,
    violations: string[]
  ) => void;
  readonly checkStylesheetCircularButtonGuard: (
    file: GuardFileDescriptor,
    content: string,
    violations: string[]
  ) => void;
  readonly checkNoMechanicVendorJargon: (
    file: GuardFileDescriptor,
    content: string,
    violations: string[]
  ) => void;
}

async function loadCiGuards(): Promise<CiGuardsQ34Exports> {
  const ciGuardsPath = "../../scripts/ci-guards.mjs";
  return (await import(/* @vite-ignore */ ciGuardsPath)) as CiGuardsQ34Exports;
}

describe("Q34.3 Permanent Static CI Guards (Standards v2.3 #2 & #7)", () => {
  it("1. checkBannedNumericAndSearchInputs: blocks type='number' and type='search' in non-test src/**/*.ts and index.html while ignoring comments", async () => {
    const { checkBannedNumericAndSearchInputs } = await loadCiGuards();
    const numType = ["num", "ber"].join("");
    const searchType = ["sea", "rch"].join("");

    const badTs: string[] = [];
    checkBannedNumericAndSearchInputs(
      { rel: "src/features/sample.ts", ext: ".ts" },
      [
        "// input.type = '" + numType + "' ignored in comment",
        `inp.type = "${numType}";`,
        `inp.setAttribute("type", "${searchType}");`
      ].join("\n"),
      badTs
    );
    expect(badTs).toHaveLength(2);
    expect(badTs[0]).toContain("[BANNED INPUT TYPE] src/features/sample.ts:2");
    expect(badTs[1]).toContain("[BANNED INPUT TYPE] src/features/sample.ts:3");

    const badHtml: string[] = [];
    checkBannedNumericAndSearchInputs(
      { rel: "index.html", ext: ".html" },
      `<!-- <input type="${numType}"> -->\n<input id="q" type="${searchType}">`,
      badHtml
    );
    expect(badHtml).toHaveLength(1);
    expect(badHtml[0]).toContain("[BANNED INPUT TYPE] index.html:2");

    const cleanTs: string[] = [];
    checkBannedNumericAndSearchInputs(
      { rel: "src/features/clean.ts", ext: ".ts" },
      'inp.type = "text";\ninp.inputMode = "decimal";',
      cleanTs
    );
    expect(cleanTs).toEqual([]);
  });

  it("2. checkStylesheetHoverAndFocusHygiene: enforces @media (hover: hover) brace-depth nesting, comma-split selectors, comment stripping, and button:focus-visible", async () => {
    const { checkStylesheetHoverAndFocusHygiene } = await loadCiGuards();
    const cssFile: GuardFileDescriptor = {
      rel: "src/shared/styles/workspace.css",
      ext: ".css"
    };

    const validViolations: string[] = [];
    checkStylesheetHoverAndFocusHygiene(
      cssFile,
      [
        "/* .commented-out:hover { color: var(--text); } button:focus { outline: none; } */",
        "button:focus:not(:focus-visible) { outline: none; }",
        "button:focus-visible { outline: 2px solid var(--accent); }",
        ".btn-a:active:not(:disabled) { transform: scale(0.97); }",
        "@media (hover: hover) {",
        "  .btn-a:hover:not(:disabled), .btn-b:hover { background-color: var(--surface-hover); }",
        "  @media (max-width: 700px) {",
        "    .btn-nested:hover { border-color: var(--accent); }",
        "  }",
        "}"
      ].join("\n"),
      validViolations
    );
    expect(validViolations).toEqual([]);

    const badViolations: string[] = [];
    checkStylesheetHoverAndFocusHygiene(
      cssFile,
      [
        ".base-btn, .ungated-btn:hover { color: var(--text); }",
        "@media (max-width: 700px) {",
        "  .width-only:hover { color: var(--accent-ink); }",
        "}",
        "@media (hover: none) and (pointer: coarse) {",
        "  .coarse-hover:hover { color: var(--accent-ink); }",
        "}",
        "button:focus { outline: 2px solid var(--accent); }",
        "button.primary:focus { outline: none; }"
      ].join("\n"),
      badViolations
    );
    expect(badViolations).toHaveLength(5);
    expect(badViolations[0]).toContain('selector ".ungated-btn:hover"');
    expect(badViolations[1]).toContain('selector ".width-only:hover"');
    expect(badViolations[2]).toContain('selector ".coarse-hover:hover"');
    expect(badViolations[3]).toContain('bare button:focus');
    expect(badViolations[4]).toContain('bare button:focus');
  });

  it("3. checkNoGlobalContextMenuListeners: blocks global window/document contextmenu listeners while allowing element-scoped listeners", async () => {
    const { checkNoGlobalContextMenuListeners } = await loadCiGuards();
    const tsFile: GuardFileDescriptor = {
      rel: "src/pages/comms/comms-page.ts",
      ext: ".ts"
    };
    const winGlobal = ["win" + "dow", 'addEventListener("contextmenu", fn)'].join(".");
    const docGlobal = ["docu" + "ment", "addEventListener('contextmenu', fn)"].join(".");

    const errs: string[] = [];
    checkNoGlobalContextMenuListeners(
      tsFile,
      [
        `// ${winGlobal} ignored inside comment`,
        'pttBtn.addEventListener("contextmenu", onPttContextMenu);',
        winGlobal,
        docGlobal
      ].join("\n"),
      errs
    );
    expect(errs).toHaveLength(2);
    expect(errs[0]).toContain("[GLOBAL CONTEXTMENU GUARD] src/pages/comms/comms-page.ts:3");
    expect(errs[1]).toContain("[GLOBAL CONTEXTMENU GUARD] src/pages/comms/comms-page.ts:4");
  });

  it("4. checkStylesheetCircularButtonGuard: blocks border-radius 50% / 9999px on square toolbar/icon buttons while allowlisting status dots and camera shutter", async () => {
    const { checkStylesheetCircularButtonGuard } = await loadCiGuards();
    const cssFile: GuardFileDescriptor = {
      rel: "src/shared/styles/workspace.css",
      ext: ".css"
    };

    const allowed: string[] = [];
    checkStylesheetCircularButtonGuard(
      cssFile,
      [
        "/* .btn-icon-refresh { border-radius: 50%; } */",
        ".rail-unread-dot, .live-board-et-dot, .dictation-hud-dot { border-radius: 50%; }",
        ".cam-shutter-btn { border-radius: 50%; }",
        ".quota-bar-track, .guide-live-pill { border-radius: 999px; }",
        ".btn-icon-refresh, .return-to-top-btn { border-radius: var(--radius-ctrl); }"
      ].join("\n"),
      allowed
    );
    expect(allowed).toEqual([]);

    const blocked: string[] = [];
    checkStylesheetCircularButtonGuard(
      cssFile,
      [
        ".btn-icon-refresh { border-radius: 50%; }",
        ".return-to-top-btn { border-radius: 999px; }",
        "@media (max-width: 480px) {",
        "  .cam-torch-btn, .cam-shutter-btn { border-radius: 9999px; }",
        "}"
      ].join("\n"),
      blocked
    );
    expect(blocked).toHaveLength(3);
    expect(blocked[0]).toContain('selector ".btn-icon-refresh"');
    expect(blocked[1]).toContain('selector ".return-to-top-btn"');
    expect(blocked[2]).toContain('selector ".cam-torch-btn"');
  });

  it("5. checkNoMechanicVendorJargon: blocks AIRDROP, LASTPASS, Google logins, OPFS, and CDN in mechanic UI copy while ignoring comments, @shared/storage/opfs imports, and /#admin", async () => {
    const { checkNoMechanicVendorJargon } = await loadCiGuards();
    const termAirdrop = ["AIR", "DROP"].join("");
    const termGoogle = ["Google", "logins"].join(" ");
    const termOpfs = ["OP", "FS"].join("");
    const termCdn = ["CD", "Ns"].join("");
    const termLastPass = ["LAST", "PASS"].join("");

    const clean: string[] = [];
    checkNoMechanicVendorJargon(
      { rel: "src/pages/library/library-page.ts", ext: ".ts" },
      [
        `import { readLocalBinary } from "@shared/storage/opfs";`,
        `// Internal ${termOpfs} & ${termAirdrop} comment ignored`,
        `const copy = "https://downlockhud.app uses zero third-party script hosts and zero cloud provider logins.";`
      ].join("\n"),
      clean
    );
    checkNoMechanicVendorJargon(
      { rel: "src/pages/admin/admin-page.ts", ext: ".ts" },
      `const adminHint = "${termLastPass}";`,
      clean
    );
    expect(clean).toEqual([]);

    const bad: string[] = [];
    checkNoMechanicVendorJargon(
      { rel: "src/features/device-guides/guide-modals.ts", ext: ".ts" },
      [
        `const a = "SHARE / ${termAirdrop}";`,
        `const b = \`https://downlockhud.app has zero ${termCdn} and zero ${termGoogle}.\`;`,
        `const c = "LOCAL ${termOpfs} PHOTOS";`
      ].join("\n"),
      bad
    );
    expect(bad.length).toBeGreaterThanOrEqual(3);
    expect(bad[0]).toContain("[MECHANIC JARGON GUARD]");
  });

  it("6. Q0.95-1.1: enforces 650L warn / 1000L hard error on production .ts/.mjs while exempting .css, *.test.ts, *.spec.ts, and static catalogs, and enrolls base-overlays.css under zero hardcoded colors", async () => {
    const {
      WARN_LINES,
      MAX_LINES,
      checkProductionFileLineCap,
      checkComponentCssZeroHardcodedColors
    } = await loadCiGuards();
    expect(WARN_LINES).toBe(650);
    expect(MAX_LINES).toBe(1000);

    const makeLines = (n: number): string =>
      Array.from({ length: n }, (_, i) => `const x${i} = ${i};`).join("\n");

    const v650: string[] = [];
    const w650: string[] = [];
    checkProductionFileLineCap(
      { rel: "src/features/ok.ts", ext: ".ts" },
      makeLines(650),
      v650,
      w650
    );
    expect(v650).toEqual([]);
    expect(w650).toEqual([]);

    const v651: string[] = [];
    const w651: string[] = [];
    checkProductionFileLineCap(
      { rel: "src/features/warn.ts", ext: ".ts" },
      makeLines(651),
      v651,
      w651
    );
    expect(v651).toEqual([]);
    expect(w651).toHaveLength(1);
    expect(w651[0]).toContain("650-line warning threshold");

    const v1001: string[] = [];
    const w1001: string[] = [];
    checkProductionFileLineCap(
      { rel: "scripts/oversize.mjs", ext: ".mjs" },
      makeLines(1001),
      v1001,
      w1001
    );
    expect(v1001).toHaveLength(1);
    expect(v1001[0]).toContain("1000-line hard ceiling");

    for (const exemptFile of [
      { rel: "src/shared/styles/base-overlays.css", ext: ".css" },
      { rel: "src/features/huge.test.ts", ext: ".ts" },
      { rel: "e2e/huge.spec.ts", ext: ".ts" },
      { rel: "src/shared/config/constants.ts", ext: ".ts" }
    ]) {
      const ve: string[] = [];
      const we: string[] = [];
      checkProductionFileLineCap(exemptFile, makeLines(1500), ve, we);
      expect(ve).toEqual([]);
      expect(we).toEqual([]);
    }

    const baseOverlaysRaw = readFileSync(
      resolve(process.cwd(), "src/shared/styles/base-overlays.css"),
      "utf8"
    );
    const baseOverlayViolations: string[] = [];
    checkComponentCssZeroHardcodedColors(
      { rel: "src/shared/styles/base-overlays.css", ext: ".css" },
      baseOverlaysRaw,
      baseOverlayViolations
    );
    expect(baseOverlayViolations).toEqual([]);
  });

  it("7. Q0.95-1.1: closes URL // comment-erasure, block-comment, multiline/nested template, concatenation, bracket, outerHTML, and insertAdjacentHTML bypasses, and verifies transitive non-dev lockfile licenses", async () => {
    const { checkClientFetchAndInnerHtmlGuards } = await loadCiGuards();
    const tsFile: GuardFileDescriptor = {
      rel: "src/pages/home/sample-view.ts",
      ext: ".ts"
    };

    const clean: string[] = [];
    checkClientFetchAndInnerHtmlGuards(
      tsFile,
      [
        "// el.innerHTML = `${ignoredInLineComment}`;",
        "/* el.innerHTML = rawVar; window.fetch('https://evil.example'); */",
        'el.innerHTML = "";',
        'host.innerHTML = `<div class="empty-note">LOADING...</div>`;'
      ].join("\n"),
      clean
    );
    expect(clean).toEqual([]);

    const bypassVectors = [
      'el.innerHTML = `<a href="https://downlockhud.app">${untrusted}</a>`;',
      "el./* split */innerHTML /* comment */ = `\n  <div>${\n    untrusted\n  }</div>\n`;",
      "el.innerHTML = `${fmt(`nested`)}${untrusted}`;",
      "el.innerHTML = rawHtmlVariable;",
      'el.innerHTML = "<div>" + untrusted + "</div>";',
      'el.innerHTML += "<span>append</span>";',
      'el["innerHTML"] = untrusted;',
      'el.outerHTML = "<div>replace</div>";',
      'el.insertAdjacentHTML("beforeend", untrusted);',
      'const u = "https://downlockhud.app"; window.fetch(u);'
    ];
    for (const snippet of bypassVectors) {
      const errs: string[] = [];
      checkClientFetchAndInnerHtmlGuards(tsFile, snippet, errs);
      expect(errs.length, `expected guard to catch: ${snippet}`).toBeGreaterThan(0);
    }

    const budgetModPath = "../../scripts/check-bundle-budget.mjs";
    const { isAllowedLicenseExpression, verifyPermissiveLicenses } = (await import(
      /* @vite-ignore */ budgetModPath
    )) as {
      isAllowedLicenseExpression: (lic: string) => boolean;
      verifyPermissiveLicenses: (
        failures: string[],
        rootDir?: string
      ) => { verifiedCount: number };
    };

    expect(isAllowedLicenseExpression("MIT")).toBe(true);
    expect(isAllowedLicenseExpression("OFL-1.1")).toBe(true);
    expect(isAllowedLicenseExpression("(MIT OR Apache-2.0)")).toBe(true);
    expect(isAllowedLicenseExpression("GPL-3.0-only")).toBe(false);
    expect(isAllowedLicenseExpression("(MIT AND GPL-3.0-only)")).toBe(false);

    const licFailures: string[] = [];
    const { verifiedCount } = verifyPermissiveLicenses(licFailures);
    expect(licFailures).toEqual([]);
    expect(verifiedCount).toBeGreaterThanOrEqual(5);
  });
});
