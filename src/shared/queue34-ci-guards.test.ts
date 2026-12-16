import { describe, expect, it } from "vitest";

interface GuardFileDescriptor {
  readonly rel: string;
  readonly ext: string;
}

interface CiGuardsQ34Exports {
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
});
