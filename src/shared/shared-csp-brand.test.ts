import { inflateSync } from "fflate";
import { describe, expect, it } from "vitest";
import pkgJson from "../../package.json";
import indexHtmlRaw from "../../index.html?raw";
import manifestRaw from "../../public/manifest.webmanifest?raw";
import publicHeadersRaw from "../../public/_headers?raw";
import themeInitRaw from "../../public/theme-init.js?raw";
import {
  APP_NAME,
  APP_SHORT_NAME,
  APP_VERSION,
  IDB_NAME,
  WHATS_NEW_RELEASES
} from "@shared/config/constants";
import { APP_BUILD_ID } from "@shared/lib/diagnostics";
import {
  clearOutgoingTabAircraftOpsForTests,
  recordOutgoingTabAircraftOp,
  shouldSuppressOwnTabAircraftEcho,
  TAB_CLIENT_ID
} from "@shared/lib/tab-sync";

describe("CSP headers, DownLock HUD brand cutover, and Split-View tab sync guards", () => {
  it("enforces strict script-src 'self' CSP, downlockhud.app-only WebSocket connect-src, and /404.html no-store in public/_headers with zero OCR runtime dependencies", () => {
    expect(publicHeadersRaw).toContain("script-src 'self';");
    expect(publicHeadersRaw).toContain(
      "connect-src 'self' wss://downlockhud.app wss://staging.downlockhud.app;"
    );
    expect(publicHeadersRaw).toContain(
      "/404.html\n  Cache-Control: no-cache, no-store, must-revalidate"
    );
    expect(publicHeadersRaw).not.toContain("pages.dev");
    expect(publicHeadersRaw).not.toContain("workers.dev");
    expect(publicHeadersRaw).not.toContain("wasm-unsafe-eval");
    expect(publicHeadersRaw).not.toContain("/ocr/*");

    const deps = Object.keys(pkgJson.dependencies ?? {});
    expect(deps).not.toContain("tesseract.js");
    expect(deps).not.toContain("@tesseract.js-data/eng");

    // Pre-paint theme initializer uses external /theme-init.js with zero inline <script>
    expect(indexHtmlRaw).toContain('<script src="/theme-init.js"></script>');
    expect(indexHtmlRaw.match(/<script\b/gi)).toHaveLength(2);
    expect(themeInitRaw).toContain('"stealth"');
    expect(themeInitRaw).toContain('stored === "red"');
    expect(themeInitRaw).toContain('localStorage.setItem("downlock_theme_v1", "stealth")');
    expect(themeInitRaw).toContain("#000000");
  });

  it("Q26.1 / Q30.1: enforces DownLock HUD brand cutover, manifest metadata, monochrome DL icons, clean-slate v1.0 keys, and CI brand casing guard", async () => {
    expect(APP_NAME).toBe("DownLock HUD");
    expect(APP_SHORT_NAME).toBe("DownLock");
    expect(IDB_NAME).toBe("downlock_db_v1");
    expect(themeInitRaw).toContain('localStorage.getItem("downlock_theme_v1")');

    const manifest = JSON.parse(manifestRaw) as {
      name: string;
      short_name: string;
      description: string;
    };
    expect(manifest.name).toBe("DownLock HUD");
    expect(manifest.short_name).toBe("DownLock");
    expect(manifest.short_name.length).toBe(8);
    expect(manifest.description).toContain("DownLock HUD");

    expect(indexHtmlRaw).toContain("<title>DownLock HUD</title>");
    expect(indexHtmlRaw).toContain('<meta name="apple-mobile-web-app-title" content="DownLock" />');
    expect(indexHtmlRaw).not.toMatch(/[\u00A9\u00AE]/);

    expect(pkgJson.version).toBe("0.9.0");
    expect(APP_VERSION).toBe(pkgJson.version);
    expect(WHATS_NEW_RELEASES[0]?.version).toBe(pkgJson.version);
    expect(APP_BUILD_ID).toMatch(/^0\.9\.0\+([0-9a-f]{7}|dev)$/);

    // Verify monochrome 192x192 DL placeholder PNG has valid PNG header/IHDR, zero amber pixels, and renders D + L strokes
    const prepModPath = "../../scripts/prepare-static-assets.mjs";
    const { buildMonogramPng } = (await import(/* @vite-ignore */ prepModPath)) as {
      buildMonogramPng: (size: number) => Uint8Array;
    };

    const png192 = new Uint8Array(buildMonogramPng(192));
    const view = new DataView(png192.buffer, png192.byteOffset, png192.byteLength);
    expect(Array.from(png192.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(view.getUint32(16, false)).toBe(192);
    expect(view.getUint32(20, false)).toBe(192);

    const idatOff = 8 + 4 + 4 + 13 + 4;
    const idatLen = view.getUint32(idatOff, false);
    // Strip 2-byte zlib header + 4-byte Adler32 trailer for raw DEFLATE inflateSync
    const rawScanlines = inflateSync(png192.subarray(idatOff + 8 + 2, idatOff + 8 + idatLen - 4));
    const stride = 1 + 192 * 3;
    let leftBrightPixels = 0;
    let rightBrightPixels = 0;
    let nonMonochromePixels = 0;
    for (let y = 0; y < 192; y++) {
      const rowOff = y * stride + 1;
      for (let x = 0; x < 192; x++) {
        const px = rowOff + x * 3;
        const r = rawScanlines[px]!;
        const g = rawScanlines[px + 1]!;
        const b = rawScanlines[px + 2]!;
        // Strictly cool monochrome slate-to-white ramp (never warm amber r > b)
        if (r > g || g > b) nonMonochromePixels += 1;
        if (r >= 220 && g >= 220 && b >= 220) {
          if (x < 104) leftBrightPixels += 1;
          else rightBrightPixels += 1;
        }
      }
    }
    expect(nonMonochromePixels).toBe(0);
    expect(leftBrightPixels).toBeGreaterThan(400);
    expect(rightBrightPixels).toBeGreaterThan(250);

    // Verify CI Brand Casing Guard & Repo-Wide Legacy Token Ban reject mistyped/legacy variants while allowing valid forms & aviation hardware nouns
    const guardModPath = "../../scripts/ci-guards.mjs";
    const { findForbiddenLegacyBrandMatch, validateDownLockBrandLine } = (await import(
      /* @vite-ignore */ guardModPath
    )) as {
      findForbiddenLegacyBrandMatch: (text: string) => string | null;
      validateDownLockBrandLine: (
        file: { readonly rel: string; readonly ext: string },
        line: string,
        lineNum: number,
        violations: string[]
      ) => void;
    };

    for (const banned of [
      "wng" + "man",
      "MX " + "Wng" + "man",
      "w" + "ingman",
      "WNG" + "CREW2:Z:abc",
      "WNG" + "DOC2:Z:abc",
      "WNG" + "LOTO2:Z:abc",
      "WNG" + "TASK2:Z:abc",
      "WNG" + "CALC1:J:abc",
      "WNG" + "FMT1",
      "WNG" + "-4829-KILO"
    ]) {
      expect(findForbiddenLegacyBrandMatch(banned)).not.toBeNull();
    }

    for (const allowedClean of [
      "teardownGate",
      "lastKnownGoodPolicyByEnv",
      "verify main gear downlock pin and downlock actuator",
      "DownLock HUD",
      "DL-4829-KILO",
      "DLCREW1:Z:abc"
    ]) {
      expect(findForbiddenLegacyBrandMatch(allowedClean)).toBeNull();
    }
    const badSamples = [
      { rel: "src/sample.ts", ext: ".ts", line: 'const a = "' + "Down" + 'lock";' },
      { rel: "src/sample.ts", ext: ".ts", line: 'const b = "' + "Down" + 'LOck HUD";' },
      { rel: "src/sample.ts", ext: ".ts", line: 'const c = "DownLock ' + "Hud" + '";' },
      {
        rel: "src/sample.ts",
        ext: ".ts",
        line: 'const d = "Welcome to ' + "DOWNLOCK" + ' HUD app.";'
      },
      { rel: "public/404.html", ext: ".html", line: "<title>404 — " + "DOWNLOCK" + " HUD</title>" },
      {
        rel: "public/manifest.webmanifest",
        ext: ".webmanifest",
        line: '"name": "' + "DOWNLOCK" + ' HUD"'
      }
    ];
    for (const s of badSamples) {
      const errs: string[] = [];
      validateDownLockBrandLine({ rel: s.rel, ext: s.ext }, s.line, 1, errs);
      expect(errs.length).toBeGreaterThan(0);
    }

    const goodSamples = [
      { rel: "src/sample.ts", ext: ".ts", line: 'export const APP_NAME = "DownLock HUD";' },
      { rel: "src/sample.ts", ext: ".ts", line: 'export const SHORT = "DownLock";' },
      {
        rel: "src/sample.ts",
        ext: ".ts",
        line: 'const hdr = "' + "DOWNLOCK" + ' HUD — CREW ACCESS QR";'
      },
      { rel: "src/sample.ts", ext: ".ts", line: 'const schema = "downlock_workspace_v2";' },
      { rel: "worker/types.ts", ext: ".ts", line: 'const url = "https://downlockhud.app";' },
      {
        rel: "src/features/voice-dictation/dictionary.ts",
        ext: ".ts",
        line: 'const phrase = "verify gear downlock pin and downlock spring";'
      },
      {
        rel: "public/404.html",
        ext: ".html",
        line: '<div class="wordmark">' + "DOWNLOCK" + "</div>"
      },
      {
        rel: "docs/sample.md",
        ext: ".md",
        line: "Welcome to " + "DOWNLOCK" + " HUD and " + "down" + "lock prose notes."
      },
      { rel: "docs/sample.md", ext: ".md", line: "NOTEBOOK HANDOFF (COPY BACK TO DOWNLOCK HUD)" }
    ];
    for (const s of goodSamples) {
      const errs: string[] = [];
      validateDownLockBrandLine({ rel: s.rel, ext: s.ext }, s.line, 1, errs);
      expect(errs).toEqual([]);
    }
    expect(
      findForbiddenLegacyBrandMatch("docs/sample.md legacy " + "wng" + "man prose")
    ).not.toBeNull();

    // Verify Post-Deploy Pages Integrity Smoke Check (retry backoff on stale edge hash + fail-closed HTML fallback rejection)
    const verifyModPath = "../../scripts/verify-pages-deploy.mjs";
    const { extractSwPrecacheMetadata, verifyPagesDeployIntegrity } = (await import(
      /* @vite-ignore */ verifyModPath
    )) as {
      extractSwPrecacheMetadata: (swSource: string) => {
        precacheName: string;
        assetUrls: string[];
      };
      verifyPagesDeployIntegrity: (
        baseUrl: string,
        options: {
          expectedPrecacheName?: string;
          backoffDelaysMs?: number[];
          sleepFn?: (ms: number) => Promise<void>;
          fetchImpl?: (url: string) => Promise<Response>;
        }
      ) => Promise<{ attempts: number; verifiedAssetCount: number }>;
    };

    const sampleSwNew = [
      'const PRECACHE_NAME = "downlock-precache-v1-aabbcc112233";',
      'const PRECACHE_URLS = ["/index.html", "/assets/index-111.js", "/assets/index-222.css"];'
    ].join("\n");
    const sampleSwStale = sampleSwNew.replace("aabbcc112233", "000000stale0");
    expect(extractSwPrecacheMetadata(sampleSwNew)).toMatchObject({
      precacheName: "downlock-precache-v1-aabbcc112233",
      assetUrls: ["/assets/index-111.js", "/assets/index-222.css"]
    });

    let swCallCount = 0;
    const passResult = await verifyPagesDeployIntegrity("https://staging.downlockhud.app", {
      expectedPrecacheName: "downlock-precache-v1-aabbcc112233",
      backoffDelaysMs: [1, 1],
      sleepFn: async () => {},
      fetchImpl: async (url) => {
        if (url.endsWith("/sw.js")) {
          swCallCount += 1;
          return new Response(swCallCount === 1 ? sampleSwStale : sampleSwNew, {
            status: 200,
            headers: {
              "Content-Type": "application/javascript; charset=utf-8",
              "Cache-Control": "no-cache, no-store, must-revalidate"
            }
          });
        }
        if (url.endsWith("/assets/index-111.js")) {
          return new Response("export {};", {
            status: 200,
            headers: { "Content-Type": "text/javascript" }
          });
        }
        if (url.endsWith("/assets/index-222.css")) {
          return new Response("body{}", {
            status: 200,
            headers: { "Content-Type": "text/css" }
          });
        }
        return new Response("Not Found", {
          status: 404,
          headers: { "Content-Type": "text/html" }
        });
      }
    });
    expect(passResult).toMatchObject({ attempts: 2, verifiedAssetCount: 2 });

    await expect(
      verifyPagesDeployIntegrity("https://staging.downlockhud.app", {
        backoffDelaysMs: [],
        fetchImpl: async (url) => {
          if (url.endsWith("/sw.js")) {
            return new Response(sampleSwNew, {
              status: 200,
              headers: {
                "Content-Type": "application/javascript",
                "Cache-Control": "no-store"
              }
            });
          }
          // Simulate poisoned 200 OK text/html SPA fallback on /assets/*
          return new Response("<!doctype html>", {
            status: 200,
            headers: { "Content-Type": "text/html" }
          });
        }
      })
    ).rejects.toThrow(/HTML fallback poisoning/i);
  });

  it("Q20.2: suppresses own-tab outgoing aircraft socket echoes while allowing Split-View sibling tabs sharing deviceId to apply server broadcasts", () => {
    clearOutgoingTabAircraftOpsForTests();
    const sharedDeviceId = "dev_ipad_split_view";

    // Tab 2 (which did NOT record an outgoing op) MUST NOT suppress a broadcast carrying sharedDeviceId
    expect(
      shouldSuppressOwnTabAircraftEcho({
        senderDeviceId: sharedDeviceId,
        myDeviceId: sharedDeviceId,
        tail: "N8712L",
        stationIcao: "KDAL",
        kind: "update"
      })
    ).toBe(false);

    // Tab 1 records an outgoing update op -> suppresses its own single echo once, then allows subsequent updates
    recordOutgoingTabAircraftOp({
      tail: "N8712L",
      stationIcao: "KDAL",
      kind: "update"
    });
    expect(
      shouldSuppressOwnTabAircraftEcho({
        senderDeviceId: sharedDeviceId,
        myDeviceId: sharedDeviceId,
        tail: "N8712L",
        stationIcao: "KDAL",
        kind: "update"
      })
    ).toBe(true);
    expect(
      shouldSuppressOwnTabAircraftEcho({
        senderDeviceId: sharedDeviceId,
        myDeviceId: sharedDeviceId,
        tail: "N8712L",
        stationIcao: "KDAL",
        kind: "update"
      })
    ).toBe(false);

    // Explicit per-tab clientId matching suppresses own TAB_CLIENT_ID and passes sibling tab IDs
    expect(
      shouldSuppressOwnTabAircraftEcho({
        myDeviceId: sharedDeviceId,
        senderClientId: TAB_CLIENT_ID,
        tail: "N8712L",
        stationIcao: "KDAL",
        kind: "update"
      })
    ).toBe(true);
    expect(
      shouldSuppressOwnTabAircraftEcho({
        myDeviceId: sharedDeviceId,
        senderClientId: "tab_sibling_split_2",
        tail: "N8712L",
        stationIcao: "KDAL",
        kind: "update"
      })
    ).toBe(false);
  });
});
