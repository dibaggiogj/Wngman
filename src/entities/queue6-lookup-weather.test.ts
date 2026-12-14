import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  initAircraftStore,
  openOrFocusAircraftTab
} from "@entities/aircraft/store";
import {
  getKnownTail,
  initKnownTailsStore,
  resolveTailMetadata,
  saveKnownTailPreferences,
  searchTailsUnified,
  seedCommercialPackForTests
} from "@entities/known-tails/store";
import { computeRunTaxiStatus } from "@entities/profile/store";
import {
  formatSustainedWindValue,
  formatWindGustValue
} from "@entities/weather/store";
import { parseTailOrNoseInput } from "@shared/lib/format";

describe("Queue #6 — Unified Tail/Nose Lookup, Weather Wind/Gust Split & Run/Taxi Status", () => {
  beforeEach(async () => {
    await initKnownTailsStore();
    await initAircraftStore();
    seedCommercialPackForTests({
      N8918Q: {
        mfr: "BOEING",
        model: "737-8 MAX",
        fleet: "737-MAX 8",
        cat: "COMMERCIAL",
        reg: "WN"
      },
      N891SW: {
        mfr: "BOEING",
        model: "737-800",
        fleet: "737-800",
        cat: "COMMERCIAL",
        reg: "TRUST"
      },
      N891AA: {
        mfr: "BOEING",
        model: "737-800",
        fleet: "737-800",
        cat: "COMMERCIAL",
        reg: "AA"
      },
      N891DL: {
        mfr: "AIRBUS",
        model: "A321",
        fleet: "A321",
        cat: "COMMERCIAL",
        reg: "DL"
      }
    });
  });

  it("Q6.4: resolves 891, N891, 8918, N8918, 8918Q, and N8918Q consistently with 3-tier Carrier Filter ranking", async () => {
    const myFleets = ["737-800", "737-MAX 8"];

    // 1. Bare 3-digit "891" and "N891" return identical 3-tier ranked results
    let hidden891 = 0;
    const res891 = await searchTailsUnified("891", myFleets, false, {
      carrierFilter: ["WN"],
      onHiddenCarrierCount: (c) => {
        hidden891 = c;
      }
    });
    let hiddenN891 = 0;
    const resN891 = await searchTailsUnified("N891", myFleets, false, {
      carrierFilter: ["WN"],
      onHiddenCarrierCount: (c) => {
        hiddenN891 = c;
      }
    });

    expect(res891.map((m) => m.tail)).toEqual(["N8918Q", "N891SW"]);
    expect(resN891.map((m) => m.tail)).toEqual(["N8918Q", "N891SW"]);
    expect(res891[0]?.tier).toBe(1);
    expect(res891[1]?.tier).toBe(2);
    expect(res891[1]?.isLeasedTrust).toBe(true);
    expect(hidden891).toBe(2);
    expect(hiddenN891).toBe(2);

    // SHOW ALL CARRIERS reveals Tier 3 carriers below Tier 1 & Tier 2
    const all891 = await searchTailsUnified("N891", myFleets, false, {
      carrierFilter: ["WN"],
      showAllCarriers: true
    });
    expect(all891.map((m) => m.tail)).toEqual([
      "N8918Q",
      "N891SW",
      "N891AA",
      "N891DL"
    ]);

    // 2. 4-digit "8918" and "N8918" resolve identically
    const res8918 = await searchTailsUnified("8918", myFleets, false, {
      carrierFilter: ["WN"]
    });
    const resN8918 = await searchTailsUnified("N8918", myFleets, false, {
      carrierFilter: ["WN"]
    });
    expect(res8918.map((m) => m.tail)).toEqual(["N8918Q"]);
    expect(resN8918.map((m) => m.tail)).toEqual(["N8918Q"]);

    // 3. Alphanumeric "8918Q" and "N8918Q" resolve identically
    const res8918Q = await searchTailsUnified("8918Q", myFleets, false, {
      carrierFilter: ["WN"]
    });
    const resN8918Q = await searchTailsUnified("N8918Q", myFleets, false, {
      carrierFilter: ["WN"]
    });
    expect(res8918Q.map((m) => m.tail)).toEqual(["N8918Q"]);
    expect(resN8918Q.map((m) => m.tail)).toEqual(["N8918Q"]);

    // 4. Local known_tails always surface in Tier 1 even if carrier differs
    await saveKnownTailPreferences("N891AA", { etops: true });
    const withKnown = await searchTailsUnified("N891", myFleets, false, {
      carrierFilter: ["WN"]
    });
    expect(withKnown.map((m) => m.tail)).toEqual(["N8918Q", "N891AA", "N891SW"]);
  });

  it("Q6.4: launches unlisted US tails and foreign registrations cleanly without bogus N prefixes", async () => {
    expect(parseTailOrNoseInput("C-FGDT")).toEqual({
      kind: "tail",
      normalized: "C-FGDT"
    });
    expect(parseTailOrNoseInput("JA808A")).toEqual({
      kind: "tail",
      normalized: "JA808A"
    });
    expect(parseTailOrNoseInput("8918Q")).toEqual({
      kind: "tail",
      normalized: "N8918Q"
    });

    const foreignTab = await openOrFocusAircraftTab("c-fgdt", {
      autoFetchFlight: false
    });
    expect(foreignTab.ok).toBe(true);
    expect(foreignTab.aircraft?.tail).toBe("C-FGDT");

    // Q20.3 + Q34.2: digit-leading hyphenated foreign registrations (including iPadOS en-dash/em-dash/curly quotes) normalize to ASCII "-" and never gain a bogus leading N
    for (const [rawReg, expected] of [
      ["9v-sma", "9V-SMA"],
      ["9V\u2013SMA", "9V-SMA"],
      ["C\u2014FGDT", "C-FGDT"],
      ["\u201c4x\u2212eca\u201d", "4X-ECA"],
      ["9H-QAA", "9H-QAA"]
    ] as const) {
      expect(parseTailOrNoseInput(rawReg)).toEqual({
        kind: "tail",
        normalized: expected
      });
      await saveKnownTailPreferences(rawReg, { etops: true });
      expect(getKnownTail(rawReg)?.tail).toBe(expected);
      const tab = await openOrFocusAircraftTab(rawReg, { autoFetchFlight: false });
      expect(tab.ok).toBe(true);
      expect(tab.aircraft?.tail).toBe(expected);
    }
  });

  it("Q20.3: does not latch commercialPackCache to {} when initial offline load fails", async () => {
    seedCommercialPackForTests(null);
    let isOffline = true;
    let packCalls = 0;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes("commercial-pack.json")) {
          packCalls += 1;
        }
        if (isOffline) {
          throw new Error("OFFLINE_BOOT_ERR");
        }
        return new Response(
          JSON.stringify({
            version: 1,
            generatedAt: "2026-12-01T00:00:00Z",
            tails: {
              N777UA: {
                mfr: "BOEING",
                model: "777-222",
                fleet: "777-200",
                cat: "COMMERCIAL"
              }
            }
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" }
          }
        );
      });

    try {
      const offlineMeta = await resolveTailMetadata("N777UA");
      expect(offlineMeta.fleet).toBe("");

      isOffline = false;
      const recoveredMeta = await resolveTailMetadata("N777UA");
      expect(recoveredMeta.fleet).toBe("777-200");
      expect(packCalls).toBe(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("Q6.5: formats sustained WIND vs. GUST without G-shorthand and preserves KT, Math.round MPH, CALM, VRB, NONE, and --", () => {
    // Sustained WIND
    expect(formatSustainedWindValue(null, "KT", false)).toBe("--");
    expect(formatSustainedWindValue(null, "MPH", false)).toBe("--");
    expect(formatSustainedWindValue(0, "KT", false)).toBe("CALM");
    expect(formatSustainedWindValue(0, "MPH", true)).toBe("CALM");
    expect(formatSustainedWindValue(10, "KT", false)).toBe("10 KT");
    expect(formatSustainedWindValue(10, "MPH", false)).toBe("12 MPH");
    expect(formatSustainedWindValue(6, "KT", true)).toBe("VRB 6 KT");
    expect(formatSustainedWindValue(6, "MPH", true)).toBe("VRB 7 MPH");
    expect(formatSustainedWindValue(10, "KT", false)).not.toContain("G");

    // GUST
    expect(formatWindGustValue(null, null, "KT", false)).toBe("--");
    expect(formatWindGustValue(null, null, "KT", true)).toBe("--");
    expect(formatWindGustValue(null, null, "MPH", true)).toBe("--");
    expect(formatWindGustValue(null, 10, "KT", true)).toBe("NONE");
    expect(formatWindGustValue(0, 10, "MPH", true)).toBe("NONE");
    expect(formatWindGustValue(10, 12, "KT", true)).toBe("NONE");
    expect(formatWindGustValue(22, 12, "KT", true)).toBe("22 KT");
    expect(formatWindGustValue(22, 12, "MPH", true)).toBe("25 MPH");
  });

  it("Q6.10: computes RUN / TAXI CURRENT, EXPIRING (<=30d), EXPIRED, and none states accurately", () => {
    const baseNow = Date.parse("2026-12-06T12:00:00Z");
    expect(computeRunTaxiStatus("", baseNow).state).toBe("none");
    expect(computeRunTaxiStatus("2027-03-15", baseNow).state).toBe("valid");
    expect(computeRunTaxiStatus("2026-12-20", baseNow).state).toBe("expiring");
    expect(computeRunTaxiStatus("2026-11-30", baseNow).state).toBe("expired");
  });
});
