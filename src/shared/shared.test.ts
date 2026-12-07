import { afterEach, describe, expect, it, vi } from "vitest";
import pkgJson from "../../package.json";
import indexHtmlRaw from "../../index.html?raw";
import publicHeadersRaw from "../../public/_headers?raw";
import themeInitRaw from "../../public/theme-init.js?raw";
import { IDB_STORES, LIMITS } from "@shared/config/constants";
import {
  COMMERCIAL_OEM_GROUPS,
  GA_OEM_GROUPS,
  getFleetEngineSpec,
  normalizeFleetCode,
  sortFleetCodes
} from "@shared/config/fleets";
import {
  buildDiagnosticsReport,
  clearDiagnosticEvents,
  recordDiagnosticError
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

    const report = await buildDiagnosticsReport();
    expect(report).toContain("CAPTIVE_PORTAL_HTML");
    expect(report).not.toContain("Hotel Wi-Fi");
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
      "wngman/ac-photos/ac_1/p1.webp"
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

  it("strips unsafe characters from diagnostics error codes", async () => {
    clearDiagnosticEvents();
    recordDiagnosticError("weather fetch", "bad token: secret@gmail.com", 403);
    const report = await buildDiagnosticsReport();
    expect(report).toContain("WEATHER_FETCH:BAD_TOKEN:_SECRET_GMAIL_COM(403)");
  });

  it("enforces strict script-src 'self' CSP in public/_headers and zero OCR runtime dependencies", () => {
    expect(publicHeadersRaw).toContain("script-src 'self';");
    expect(publicHeadersRaw).not.toContain("wasm-unsafe-eval");
    expect(publicHeadersRaw).not.toContain("/ocr/*");

    const deps = Object.keys(pkgJson.dependencies ?? {});
    expect(deps).not.toContain("tesseract.js");
    expect(deps).not.toContain("@tesseract.js-data/eng");

    // Pre-paint theme initializer uses external /theme-init.js with zero inline <script>
    expect(indexHtmlRaw).toContain('<script src="/theme-init.js"></script>');
    expect(indexHtmlRaw.match(/<script\b/gi)).toHaveLength(2);
    expect(themeInitRaw).toContain('"red"');
    expect(themeInitRaw).toContain("#000000");
  });
});
