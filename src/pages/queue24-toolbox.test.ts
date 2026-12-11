import { beforeEach, describe, expect, it } from "vitest";
import {
  isCbGridCoordinateToken,
  normalizeCbPanelHyphens,
  padAirbusGridColumn,
  resolveStructuredCbFields,
  splitGridRowAndCol
} from "@entities/loto-config/oem-formats";
import { initLotoConfigStore } from "@entities/loto-config/store";
import { computeDensityAltitude } from "@features/toolkit/tools/density-alt";
import {
  inspectDrillOrFractionQuery,
  lookupDrillOrFraction
} from "@features/toolkit/tools/drill-frac";
import {
  computeParallelResistance,
  ORDERED_AWG_SPECS,
  parseElectricalValue,
  solveOhmsLaw
} from "@features/toolkit/tools/electrical";
import {
  AN_BOLT_SPECS,
  decodeAnLengthDash,
  getAnBoltSpec
} from "@features/toolkit/tools/hardware";
import { computeMixRatioWeights } from "@features/toolkit/tools/mix-ratio";
import { computeTorqueExtension } from "@features/toolkit/tools/torque";
import { extractSmartLotoFromSpeech } from "@features/voice-dictation/dictionary";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";

describe("Q24.3 / Q24.4 — Offline TOOL BOX Aerospace Math, Strict Parsers & LOTO OEM C/B Hardening", () => {
  beforeEach(async () => {
    for (const storeName of Object.values(IDB_STORES)) {
      await idbClear(storeName);
    }
    await initLotoConfigStore();
  });

  it("HARDWARE: preserves verified AN9 = 7/8\", removes non-existent AN11/13/15, fixes AN12/14/16, accepts '-10', and rejects decimal '10.5'", () => {
    expect(getAnBoltSpec(9)?.hexWrenchFraction).toBe("7/8\"");
    expect(getAnBoltSpec(11)).toBeUndefined();
    expect(getAnBoltSpec(13)).toBeUndefined();
    expect(getAnBoltSpec(15)).toBeUndefined();
    expect(AN_BOLT_SPECS.map((s) => s.dash)).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16
    ]);

    expect(getAnBoltSpec(12)?.hexWrenchFraction).toBe("1-1/16\"");
    expect(getAnBoltSpec(14)?.hexWrenchFraction).toBe("1-1/4\"");
    expect(getAnBoltSpec(16)?.hexWrenchFraction).toBe("1-7/16\"");

    const leadingDash = decodeAnLengthDash("-10");
    expect(leadingDash.valid).toBe(true);
    expect(leadingDash.dashCode).toBe(10);
    expect(leadingDash.decimalIn).toBeCloseTo(1.0, 4);

    expect(decodeAnLengthDash("10.5").valid).toBe(false);
    expect(decodeAnLengthDash("-10.5").valid).toBe(false);
    expect(decodeAnLengthDash(10.5).valid).toBe(false);
    expect(decodeAnLengthDash("10A").valid).toBe(false);
  });

  it("MIX RATIO: uses adaptive precision (>= .toFixed(2) for oz or < 10; .toFixed(3) for < 0.5) so small batches never print 0.0oz", () => {
    const microOz = computeMixRatioWeights({
      mode: "target_total",
      ratioA: 100,
      ratioB: 10,
      inputWeight: 0.5,
      unit: "oz"
    });
    expect(microOz.ok).toBe(true);
    expect(microOz.actionReadout).toBe(
      "WEIGH 0.455oz PART A + 0.045oz PART B"
    );
    expect(microOz.actionReadout).not.toContain("0.0oz");

    const twoOz = computeMixRatioWeights({
      mode: "target_total",
      ratioA: 100,
      ratioB: 10,
      inputWeight: 2,
      unit: "oz"
    });
    expect(twoOz.actionReadout).toBe("WEIGH 1.82oz PART A + 0.182oz PART B");
  });

  it("DRILL / FRAC: parses '3/16 IN', rejects mixed fractions & trailing garbage, formats leading zeros, and hints ambiguous 1.0–1.5 zone", () => {
    const fracWithIn = lookupDrillOrFraction("3/16 IN");
    expect(fracWithIn?.targetIn).toBeCloseTo(0.1875, 5);
    expect(fracWithIn?.exactMatch?.label).toBe("3/16\"");

    const leadingZeroDec = lookupDrillOrFraction(".125");
    expect(leadingZeroDec?.queryNormalized).toBe("0.125\"");
    expect(leadingZeroDec?.exactMatch?.label).toBe("1/8\"");

    const mixed = inspectDrillOrFractionQuery("1 1/4");
    expect(mixed.result).toBeNull();
    expect(mixed.error).toContain("MIXED FRACTIONS");

    expect(lookupDrillOrFraction("3/16 ABC")).toBeNull();
    expect(lookupDrillOrFraction("0.25 XYZ")).toBeNull();

    const ambiguous = inspectDrillOrFractionQuery("1.25");
    expect(ambiguous.result).toBeNull();
    expect(ambiguous.error).toContain("APPEND IN");
    expect(lookupDrillOrFraction("1.25 MM")?.targetIn).toBeCloseTo(
      1.25 / 25.4,
      5
    );
  });

  it("ELECTRICAL: supports K/M SI suffixes, rejects invalid tokens, flags 0-ohm dead shorts, and orders AWG 00 [2/0] first", () => {
    expect(parseElectricalValue("2.2k")).toEqual({ state: "ok", value: 2200 });
    expect(parseElectricalValue("1.5M")).toEqual({
      state: "ok",
      value: 1_500_000
    });
    expect(parseElectricalValue("100abc")).toEqual({ state: "invalid" });

    const deadShortOhms = solveOhmsLaw({ v: 28, r: 0 });
    expect(deadShortOhms.ok).toBe(false);
    expect(deadShortOhms.error).toContain("0 Ω");

    const deadShortPar = computeParallelResistance([100, 0]);
    expect(deadShortPar.ok).toBe(false);
    expect(deadShortPar.error).toContain("0 Ω");

    expect(ORDERED_AWG_SPECS[0]?.awg).toBe("00");
    expect(ORDERED_AWG_SPECS[1]?.awg).toBe("0");
    expect(ORDERED_AWG_SPECS[2]?.awg).toBe("2");
    expect(ORDERED_AWG_SPECS[ORDERED_AWG_SPECS.length - 1]?.awg).toBe("24");
  });

  it("DENSITY ALT & TORQUE: enforces altimeter plausibility bounds with unit-mismatch hints and flags extreme 180° torque lever ratios", () => {
    const hpaInInhg = computeDensityAltitude({
      fieldElevationFt: 600,
      altimeter: 1013.25,
      altimeterUnit: "INHG",
      oat: 15,
      oatUnit: "C"
    });
    expect(hpaInInhg.ok).toBe(false);
    expect(hpaInInhg.error).toContain("SWITCH UNIT TO HPA");

    const inhgInHpa = computeDensityAltitude({
      fieldElevationFt: 600,
      altimeter: 29.92,
      altimeterUnit: "HPA",
      oat: 15,
      oatUnit: "C"
    });
    expect(inhgInHpa.ok).toBe(false);
    expect(inhgInHpa.error).toContain("SWITCH UNIT TO INHG");

    const extreme180 = computeTorqueExtension({
      mode: "set_wrench",
      torqueValue: 100,
      torqueUnit: "IN-LBS",
      wrenchLengthL: 10,
      extensionLengthE: 6,
      lengthUnit: "IN",
      angleDeg: 180
    });
    expect(extreme180.ok).toBe(true);
    expect(extreme180.ratioFactor).toBeCloseTo(2.5, 4);
    expect(extreme180.warning).toBe(true);
    expect(extreme180.extremeRatioWarning).toContain("EXTREME LEVER RATIO");
  });

  it("LOTO Voice & OEM C/B Parsers: Pass 1 before named buses, CBP before CHARLIE BRAVO, P6-5 -> P6/5B fallback, filler strip, spoken numbers & zone-panel guard", () => {
    const pass1Wins = extractSmartLotoFromSpeech(
      "left AC P6-1 B2 fuel boost pump",
      { fleet: "737-800" }
    );
    expect(pass1Wins.panel).toBe("P6-1");
    expect(pass1Wins.gridLoc).toBe("B2");

    const cbpBeforeCb = extractSmartLotoFromSpeech(
      "charlie bravo papa 2 5 echo 5 left boost pump",
      { fleet: "CRJ-700" }
    );
    expect(cbpBeforeCb.panel).toBe("CBP-2");
    expect(cbpBeforeCb.gridLoc).toBe("5E5");

    const bayFallback = extractSmartLotoFromSpeech(
      "P6 5 bravo standby power",
      { fleet: "737-800" }
    );
    expect(bayFallback.panel).toBe("P6");
    expect(bayFallback.gridLoc).toBe("5B");
    expect(bayFallback.description).toBe("STANDBY POWER");

    const fillerStripped = extractSmartLotoFromSpeech(
      "P18-2 row bravo column 5 weather radar",
      { fleet: "737-800" }
    );
    expect(fillerStripped.panel).toBe("P18-2");
    expect(fillerStripped.gridLoc).toBe("B5");
    expect(fillerStripped.description).toBe("WEATHER RADAR");

    const spoken2000 = extractSmartLotoFromSpeech(
      "two thousand VU alpha one two cabin light",
      { fleet: "A320" }
    );
    expect(spoken2000.panel).toBe("2000VU");
    expect(spoken2000.gridLoc).toBe("A12");

    const spoken106 = extractSmartLotoFromSpeech(
      "one oh six VU delta 4 galley fan",
      { fleet: "A321" }
    );
    expect(spoken106.panel).toBe("106VU");
    expect(spoken106.gridLoc).toBe("D04");

    const spokenP36 = extractSmartLotoFromSpeech(
      "P thirty six charlie 3 cargo heat",
      { fleet: "767-300" }
    );
    expect(spokenP36.panel).toBe("P36");
    expect(spokenP36.gridLoc).toBe("C3");

    // Named-bus safety exclusions (no false C/B on PIN/TAG/SWITCH/VALVE or bare AVIONICS)
    const avionicsPin = extractSmartLotoFromSpeech("avionics bay pin installed");
    expect(avionicsPin.type).toBe("pin");
    expect(avionicsPin.panel).toBeUndefined();

    const dcSwitch = extractSmartLotoFromSpeech("left DC bus tie switch");
    expect(dcSwitch.type).toBe("switch");
    expect(dcSwitch.panel).toBeUndefined();

    const bareAvionics = extractSmartLotoFromSpeech("avionics cooling fan");
    expect(bareAvionics.panel).toBeUndefined();

    // oem-formats.ts space-separated row+col & zone-prefixed panel guards
    expect(resolveStructuredCbFields({ location: "P18-2 B 5" })).toEqual({
      panel: "P18-2",
      gridRow: "B",
      gridCol: "5",
      gridLoc: "B5",
      canonicalLocation: "P18-2 • B5"
    });
    expect(resolveStructuredCbFields({ location: "49VU A 03" })).toEqual({
      panel: "49VU",
      gridRow: "A",
      gridCol: "03",
      gridLoc: "A03",
      canonicalLocation: "49VU • A03"
    });
    expect(splitGridRowAndCol("B 5")).toEqual({
      gridRow: "B",
      gridCol: "5",
      gridLoc: "B5"
    });
    expect(isCbGridCoordinateToken("P6", "FLT DECK")).toBe(false);
    expect(isCbGridCoordinateToken("P5", "OVERHEAD")).toBe(false);
    expect(resolveStructuredCbFields({ location: "FLT DECK P6" }).gridLoc).toBe("");
    expect(resolveStructuredCbFields({ location: "OVERHEAD P5" }).gridLoc).toBe("");
    expect(normalizeCbPanelHyphens("p18 - 2")).toBe("P18-2");
    expect(padAirbusGridColumn("3", true)).toBe("03");
  });
});
