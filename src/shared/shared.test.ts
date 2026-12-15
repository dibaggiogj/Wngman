import { inflateSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import pkgJson from "../../package.json";
import indexHtmlRaw from "../../index.html?raw";
import manifestRaw from "../../public/manifest.webmanifest?raw";
import publicHeadersRaw from "../../public/_headers?raw";
import themeInitRaw from "../../public/theme-init.js?raw";
import {
  APP_NAME,
  APP_SHORT_NAME,
  IDB_NAME,
  IDB_STORES,
  LIMITS
} from "@shared/config/constants";
import {
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  getFleetEngineSpec,
  normalizeFleetCode,
  sortFleetCodes
} from "@shared/config/fleets";
import {
  APP_BUILD_ID,
  clearDiagnosticEvents,
  getDiagnosticBreadcrumbs,
  getDiagnosticEvents,
  recordDiagnosticError,
  scrubDiagnosticText
} from "@shared/lib/diagnostics";
import {
  formatDualClock,
  formatUtcDateMmDd,
  normalizeStation3,
  parseTailOrNoseInput,
  toIcaoStation
} from "@shared/lib/format";
import {
  ApiError,
  apiFetchJson,
  registerAuthTokenProviders
} from "@shared/lib/http";
import { idbClear, idbGet, idbPut } from "@shared/storage/idb";
import {
  clearOutgoingTabAircraftOpsForTests,
  recordOutgoingTabAircraftOp,
  shouldSuppressOwnTabAircraftEcho,
  TAB_CLIENT_ID
} from "@shared/lib/tab-sync";
import { createTorchToggleController } from "@shared/lib/torch";
import {
  closeAllModals,
  openConfirmModal,
  openCustomModal
} from "@shared/ui/toast-modal";
import {
  canonicalizeOpfsPath,
  deleteLocalPrefix,
  readLocalBinary,
  resetOpfsClientForTests,
  writeLocalBinary
} from "@shared/storage/opfs";

describe("shared station, tail, and fleet normalizers", () => {
  it("converts 3-letter and 4-letter US/AK/HI/PR station codes accurately", () => {
    expect(normalizeStation3("kdal")).toBe("DAL");
    expect(normalizeStation3("PANC")).toBe("ANC");
    expect(normalizeStation3("PHNL")).toBe("HNL");
    expect(normalizeStation3("TJSJ")).toBe("SJU");

    expect(toIcaoStation("dal")).toBe("KDAL");
    expect(toIcaoStation("ANC")).toBe("PANC");
    expect(toIcaoStation("HNL")).toBe("PHNL");
    expect(toIcaoStation("SJU")).toBe("TJSJ");
  });

  it("Q13.5: computes RAIL CLOCK MM/DD strictly in UTC and rolls over cleanly at 00:00Z independent of local station date", () => {
    // 2026-12-07 23:59:59Z -> still 12/07 UTC (17:59 CST in DAL)
    const beforeMidnightZ = Date.UTC(2026, 11, 7, 23, 59, 59);
    expect(formatUtcDateMmDd(beforeMidnightZ)).toBe("12/07");
    expect(formatDualClock(beforeMidnightZ, "DAL")).toEqual({
      utcDate: "12/07",
      utcTime: "23:59Z",
      localTime: "17:59",
      stationDisplay: "DAL"
    });

    // 2026-12-08 00:00:00Z -> rolls over immediately to 12/08 UTC even though DAL local time is still 18:00 on 12/07!
    const atMidnightZ = Date.UTC(2026, 11, 8, 0, 0, 0);
    expect(formatUtcDateMmDd(atMidnightZ)).toBe("12/08");
    expect(formatDualClock(atMidnightZ, "DAL")).toEqual({
      utcDate: "12/08",
      utcTime: "00:00Z",
      localTime: "18:00",
      stationDisplay: "DAL"
    });

    // Year rollover: 2026-12-31 23:59Z -> 2027-01-01 00:00Z
    expect(formatDualClock(Date.UTC(2026, 11, 31, 23, 59, 0), "ANC").utcDate).toBe("12/31");
    expect(formatDualClock(Date.UTC(2027, 0, 1, 0, 0, 0), "ANC")).toMatchObject({
      utcDate: "01/01",
      utcTime: "00:00Z",
      stationDisplay: "ANC"
    });
  });

  it("distinguishes 3-4 digit nose prefixes from full N-numbers and invalid strings", () => {
    expect(parseTailOrNoseInput("963")).toEqual({
      kind: "nose",
      normalized: "963"
    });
    expect(parseTailOrNoseInput("8712")).toEqual({
      kind: "nose",
      normalized: "8712"
    });
    expect(parseTailOrNoseInput("n8712l")).toEqual({
      kind: "tail",
      normalized: "N8712L"
    });
    expect(parseTailOrNoseInput("737SW")).toEqual({
      kind: "tail",
      normalized: "N737SW"
    });
    expect(parseTailOrNoseInput("INVALID-TAIL-99999")).toEqual({
      kind: "invalid",
      normalized: "INVALIDTAIL99999"
    });
  });

  it("maps FAA customer codes to canonical fleets and cowl engine configurations", () => {
    expect(normalizeFleetCode("737-824")).toBe("737-800");
    expect(normalizeFleetCode("737-8")).toBe("737-MAX 8");
    expect(normalizeFleetCode("B38M")).toBe("737-MAX 8");

    expect(getFleetEngineSpec("737-800")).toEqual({
      engineCount: 2,
      cowlMode: "TURBOFAN_PAIR",
      engineLabels: ["#1 ENG", "#2 ENG"]
    });

    expect(getFleetEngineSpec("MD-11")).toEqual({
      engineCount: 3,
      cowlMode: "TURBOFAN_PAIR",
      engineLabels: ["#1 ENG", "#2 ENG", "#3 ENG"]
    });

    expect(getFleetEngineSpec("747-400")).toEqual({
      engineCount: 4,
      cowlMode: "TURBOFAN_PAIR",
      engineLabels: ["#1 ENG", "#2 ENG", "#3 ENG", "#4 ENG"]
    });

    expect(getFleetEngineSpec("CESSNA 172")).toEqual({
      engineCount: 1,
      cowlMode: "SINGLE_ENGINE_COWL",
      engineLabels: ["ENGINE"]
    });
  });

  it("sorts OEM manufacturers A-Z (OTHER last) and models by prefix + ascending series", () => {
    expect(COMMERCIAL_OEM_GROUPS.map((g) => g.label)).toEqual([
      "AIRBUS",
      "ATR / DE HAVILLAND / SAAB",
      "BOEING",
      "CRJ / BOMBARDIER REGIONAL",
      "EMBRAER",
      "MD / DOUGLAS",
      "OTHER COMMERCIAL"
    ]);
    expect(GA_OEM_GROUPS[GA_OEM_GROUPS.length - 1]?.label).toBe(
      "OTHER GENERAL AVIATION"
    );

    const boeing = COMMERCIAL_OEM_GROUPS.find((g) => g.id === "BOEING")!;
    expect(boeing.fleets.slice(0, 11)).toEqual([
      "717-200",
      "737-CLASSIC",
      "737-700",
      "737-800",
      "737-900",
      "737-MAX 7",
      "737-MAX 8",
      "737-MAX 9",
      "737-MAX 10",
      "747-400",
      "747-8"
    ]);

    const md = COMMERCIAL_OEM_GROUPS.find((g) => g.id === "MD")!;
    expect(md.fleets).toEqual(["DC-10", "MD-11", "MD-80"]);

    const airbus = COMMERCIAL_OEM_GROUPS.find((g) => g.id === "AIRBUS")!;
    expect(airbus.fleets.slice(0, 6)).toEqual([
      "A220-100",
      "A220-300",
      "A300",
      "A319",
      "A320",
      "A321"
    ]);

    expect(
      sortFleetCodes([
        "MD-80",
        "OTHER COMMERCIAL",
        "737-800",
        "A320",
        "737-CLASSIC"
      ])
    ).toEqual([
      "A320",
      "737-CLASSIC",
      "737-800",
      "MD-80",
      "OTHER COMMERCIAL"
    ]);
    expect(LIMITS.UI_SCALE_MIN).toBe(80);
    expect(LIMITS.UI_SCALE_MAX).toBe(120);
  });

  it("renders confirmation prompts without headers and toggles camera torch capability safely", async () => {
    const confirmPromise = openConfirmModal({
      message: "DELETE PHOTO?",
      confirmLabel: "DELETE",
      cancelLabel: "CANCEL",
      tone: "danger"
    });
    expect(document.querySelector(".modal-head")).toBeNull();
    expect(document.querySelector(".modal-close-x")).toBeNull();
    (
      Array.from(document.querySelectorAll(".modal-actions button")).find(
        (b) => b.textContent === "CANCEL"
      ) as HTMLButtonElement
    ).click();
    expect(await confirmPromise).toBe(false);

    const custom = openCustomModal({
      title: "FULL INFO MODAL",
      render: () => {}
    });
    expect(document.querySelector(".modal-head")).not.toBeNull();
    custom.close();
    closeAllModals();

    const torchCtrl = createTorchToggleController();
    expect(torchCtrl.buttonEl.classList.contains("hidden")).toBe(true);

    let appliedTorch: boolean | null = null;
    const mockTrack = {
      readyState: "live",
      getCapabilities: () => ({ torch: true }),
      applyConstraints: vi.fn(async (c: { advanced?: Array<{ torch?: boolean }> }) => {
        appliedTorch = c.advanced?.[0]?.torch ?? null;
      })
    } as unknown as MediaStreamTrack;
    const mockStream = {
      getVideoTracks: () => [mockTrack]
    } as unknown as MediaStream;

    torchCtrl.attachStream(mockStream);
    expect(torchCtrl.buttonEl.classList.contains("hidden")).toBe(false);
    torchCtrl.buttonEl.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(appliedTorch).toBe(true);
    expect(torchCtrl.buttonEl.classList.contains("is-on")).toBe(true);
    expect(torchCtrl.buttonEl.getAttribute("aria-pressed")).toBe("true");

    torchCtrl.reset();
    expect(torchCtrl.buttonEl.classList.contains("hidden")).toBe(true);
    expect(torchCtrl.buttonEl.classList.contains("is-on")).toBe(false);
  });
});

describe("single-origin HTTP client security and captive-portal guards", () => {
  afterEach(() => {
    registerAuthTokenProviders({});
    clearDiagnosticEvents();
    vi.restoreAllMocks();
  });

  it("blocks external URLs and non-/api paths before issuing network requests", async () => {
    await expect(
      apiFetchJson("https://evil.example.com/api/weather")
    ).rejects.toMatchObject({ code: "EXTERNAL_URL_FORBIDDEN" });

    await expect(apiFetchJson("/manifest.webmanifest")).rejects.toMatchObject({
      code: "NON_API_PATH_FORBIDDEN"
    });
  });

  it("fails closed when a crew-gated route is called without a Crew token", async () => {
    registerAuthTokenProviders({ getCrewToken: () => null });
    await expect(
      apiFetchJson("/api/room/status?station=KDAL", { auth: "crew" })
    ).rejects.toMatchObject({
      code: "CREW_TOKEN_MISSING",
      status: 401
    });
  });

  it("rejects captive-portal HTML login pages disguised as HTTP 200 responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html><body>Hotel Wi-Fi Login</body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" }
      })
    );

    await expect(
      apiFetchJson("/api/weather?station=KDAL")
    ).rejects.toBeInstanceOf(ApiError);

    const events = getDiagnosticEvents();
    expect(events.some((e) => e.code === "CAPTIVE_PORTAL_HTML")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("Hotel Wi-Fi");
    expect(
      getDiagnosticBreadcrumbs().some((b) =>
        b.event.includes("HTTP:GET /api/weather -> 200")
      )
    ).toBe(true);
  });
});

describe("IndexedDB known_tails persistence and OPFS fallback binary lifecycle", () => {
  afterEach(async () => {
    resetOpfsClientForTests();
    await idbClear(IDB_STORES.KNOWN_TAILS);
    await idbClear(IDB_STORES.OPFS_FALLBACK);
  });

  it("persists and recalls local per-tail ETOPS records in IndexedDB", async () => {
    const record = {
      tail: "N8712L",
      etops: true,
      fleetOverride: "737-800",
      updatedAt: 1_700_000_000_000
    };
    await idbPut(IDB_STORES.KNOWN_TAILS, record);
    const loaded = await idbGet<typeof record>(IDB_STORES.KNOWN_TAILS, "N8712L");
    expect(loaded).toEqual(record);
  });

  it("blocks path traversal and round-trips local photo binaries cleanly", async () => {
    expect(() => canonicalizeOpfsPath("../secret.txt")).toThrow(
      "INVALID_OPFS_PATH_SEGMENT"
    );
    expect(canonicalizeOpfsPath("ac-photos/ac_1/p1.webp")).toBe(
      "downlock/ac-photos/ac_1/p1.webp"
    );

    const sample = new Uint8Array([10, 20, 30, 40]);
    await writeLocalBinary("ac-photos/ac_1/p1.webp", sample);

    const out = await readLocalBinary("ac-photos/ac_1/p1.webp");
    expect(out).not.toBeNull();
    expect(Array.from(new Uint8Array(out ?? new ArrayBuffer(0)))).toEqual([
      10, 20, 30, 40
    ]);

    await deleteLocalPrefix("ac-photos/ac_1");
    const afterPurge = await readLocalBinary("ac-photos/ac_1/p1.webp");
    expect(afterPurge).toBeNull();
  });

  it("strips unsafe characters and scrubs PII/tokens/tails from diagnostics error codes", () => {
    clearDiagnosticEvents();
    recordDiagnosticError("weather fetch", "bad token: secret@gmail.com", 403);
    const events = getDiagnosticEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.scope).toBe("WEATHER_FETCH");
    expect(events[0]?.code).toContain("[REDACTED]");
    expect(events[0]?.code).not.toContain("GMAIL");
    expect(events[0]?.status).toBe(403);
    expect(
      scrubDiagnosticText("Bearer dl_secret123 tail N8918Q user@corp.com")
    ).toBe("[REDACTED] tail [REDACTED] [REDACTED]");
  });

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
    expect(indexHtmlRaw).toContain(
      '<meta name="apple-mobile-web-app-title" content="DownLock" />'
    );
    expect(indexHtmlRaw).not.toMatch(/[\u00A9\u00AE]/);

    expect(APP_BUILD_ID).toMatch(/^2\.0\.0\+([0-9a-f]{7}|dev)$/);

    // Verify monochrome 192x192 DL placeholder PNG has valid PNG header/IHDR, zero amber pixels, and renders D + L strokes
    const prepModPath = "../../scripts/prepare-static-assets.mjs";
    const { buildMonogramPng } = (await import(
      /* @vite-ignore */ prepModPath
    )) as { buildMonogramPng: (size: number) => Uint8Array };

    const png192 = new Uint8Array(buildMonogramPng(192));
    const view = new DataView(
      png192.buffer,
      png192.byteOffset,
      png192.byteLength
    );
    expect(Array.from(png192.subarray(0, 8))).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10
    ]);
    expect(view.getUint32(16, false)).toBe(192);
    expect(view.getUint32(20, false)).toBe(192);

    const idatOff = 8 + 4 + 4 + 13 + 4;
    const idatLen = view.getUint32(idatOff, false);
    // Strip 2-byte zlib header + 4-byte Adler32 trailer for raw DEFLATE inflateSync
    const rawScanlines = inflateSync(
      png192.subarray(idatOff + 8 + 2, idatOff + 8 + idatLen - 4)
    );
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
      { rel: "docs/sample.md", ext: ".md", line: "Welcome to " + "DOWNLOCK" + " HUD docs." },
      { rel: "public/manifest.webmanifest", ext: ".webmanifest", line: '"name": "' + "DOWNLOCK" + ' HUD"' }
    ];
    for (const s of badSamples) {
      const errs: string[] = [];
      validateDownLockBrandLine({ rel: s.rel, ext: s.ext }, s.line, 1, errs);
      expect(errs.length).toBeGreaterThan(0);
    }

    const goodSamples = [
      { rel: "src/sample.ts", ext: ".ts", line: 'export const APP_NAME = "DownLock HUD";' },
      { rel: "src/sample.ts", ext: ".ts", line: 'export const SHORT = "DownLock";' },
      { rel: "src/sample.ts", ext: ".ts", line: 'const hdr = "' + "DOWNLOCK" + ' HUD — CREW ACCESS QR";' },
      { rel: "src/sample.ts", ext: ".ts", line: 'const schema = "downlock_workspace_v2";' },
      { rel: "worker/types.ts", ext: ".ts", line: 'const url = "https://downlockhud.app";' },
      { rel: "src/features/voice-dictation/dictionary.ts", ext: ".ts", line: 'const phrase = "verify gear downlock pin and downlock spring";' },
      { rel: "docs/sample.md", ext: ".md", line: "NOTEBOOK HANDOFF (COPY BACK TO DOWNLOCK HUD)" }
    ];
    for (const s of goodSamples) {
      const errs: string[] = [];
      validateDownLockBrandLine({ rel: s.rel, ext: s.ext }, s.line, 1, errs);
      expect(errs).toEqual([]);
    }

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
    const passResult = await verifyPagesDeployIntegrity(
      "https://staging.downlockhud.app",
      {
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
      }
    );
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
