import { afterEach, describe, expect, it, vi } from "vitest";
import { IDB_STORES } from "@shared/config/constants";
import { getFleetEngineSpec, normalizeFleetCode } from "@shared/config/fleets";
import {
  buildDiagnosticsReport,
  clearDiagnosticEvents,
  recordDiagnosticError
} from "@shared/lib/diagnostics";
import {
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
      engineLabels: ["#1 (LH) ENG", "#2 (RH) ENG"]
    });

    expect(getFleetEngineSpec("CESSNA 172")).toEqual({
      engineCount: 1,
      cowlMode: "SINGLE_ENGINE_COWL",
      engineLabels: ["ENGINE"]
    });

    expect(getFleetEngineSpec("747-400").engineCount).toBe(4);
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
});
