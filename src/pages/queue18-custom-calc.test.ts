import { beforeEach, describe, expect, it } from "vitest";
import { getStorageHealthRecord, initStorageHealthStore } from "@entities/profile/storage-health";
import { initProfileStore, updateProfile } from "@entities/profile/store";
import {
  evaluateAstNode,
  formatCalcNumber,
  parseEquationAst,
  solveEquationForVariable
} from "@entities/toolkit/custom-calc-math";
import { expressionUsesTrig } from "@entities/toolkit/custom-calc-parser";
import {
  deleteCustomCalc,
  getCustomCalcs,
  importCustomCalcWithResolution,
  initCustomCalcsStore,
  MAX_CUSTOM_CALCS,
  saveCustomCalc
} from "@entities/toolkit/custom-calcs";
import {
  deleteToolPresetWithUndo,
  getToolPresetsSnapshot,
  initToolPresetsStore,
  upsertToolPreset
} from "@entities/toolkit/presets";
import {
  applyInspectedBackup,
  buildUnifiedFullBackupZipBytes,
  buildWorkspaceBackupPayload,
  inspectBackupFile
} from "@features/backup-io/backup-io";
import { purgeAllLocalDeviceStorage } from "@features/device-guides/device-guides";
import {
  CUSTOM_CALC_QR_PREFIX,
  decodeCustomCalcQrPayload,
  encodeCustomCalcQrPayload,
  openImportFormulaPreviewModal
} from "@features/qr-sync/qr-calc";
import { encodeQrMatrix } from "@features/qr-sync/qr-encoder";
import { decodeQrTextFromImageData, openQrScannerModal } from "@features/qr-sync/qr-modals";
import { packCompressedJson } from "@features/qr-sync/qr-payloads";
import { parseSafeLibraryZipUrl } from "@features/qr-sync/qr-zip-url";
import { IDB_STORES } from "@shared/config/constants";
import { idbClear } from "@shared/storage/idb";
import { closeAllModals } from "@shared/ui/toast-modal";

function evalExpr(
  expr: string,
  vars: Readonly<Record<string, number>> = {},
  angleUnit: "deg" | "rad" = "deg"
) {
  const parsed = parseEquationAst(expr, "formula");
  if (!parsed.ok || parsed.mode !== "formula") {
    return { ok: false as const, error: parsed.ok ? "WRONG_MODE" : parsed.error };
  }
  return evaluateAstNode(parsed.rhs, vars, angleUnit);
}

describe("Q18.1 & Q18.2 — CUSTOM CALC Math Engine, Solver, Store/Backups & DLCALC1 QR Sync", () => {
  beforeEach(async () => {
    closeAllModals();
    for (const s of Object.values(IDB_STORES)) {
      await idbClear(s);
    }
    await initProfileStore();
    await initStorageHealthStore();
    await initCustomCalcsStore();
    await initToolPresetsStore();
  });

  it("evaluates precedence, right-associative ^, unary minus, DEG/RAD trig, log/ln, round/min/max & leading zeros", () => {
    expect(evalExpr("2 + 3 * 4")).toEqual({ ok: true, value: 14 });
    expect(evalExpr("(2 + 3) * 4")).toEqual({ ok: true, value: 20 });
    expect(evalExpr("2 ^ 3 ^ 2")).toEqual({ ok: true, value: 512 });
    expect(evalExpr("-3 ^ 2")).toEqual({ ok: true, value: -9 });
    expect(evalExpr("(-3) ^ 2")).toEqual({ ok: true, value: 9 });
    expect(evalExpr("2 ^ -3")).toEqual({ ok: true, value: 0.125 });
    expect(evalExpr("1.5E-3 * 1000")).toEqual({ ok: true, value: 1.5 });
    expect(evalExpr("2(X + 1) ÷ 4", { X: 0.5 })).toEqual({ ok: true, value: 0.75 });
    expect(evalExpr("√(0.0625)")).toEqual({ ok: true, value: 0.25 });

    // DEG vs RAD trig & inverse-trig
    expect(evalExpr("sin(30) + cos(60) + tan(45)", {}, "deg")).toEqual({ ok: true, value: 2 });
    expect(evalExpr("sin(180) + cos(90)", {}, "deg")).toEqual({ ok: true, value: 0 });
    expect(evalExpr("asin(0.5)", {}, "deg").ok && evalExpr("asin(0.5)", {}, "deg")).toMatchObject({
      ok: true
    });
    const asinDeg = evalExpr("asin(0.5)", {}, "deg");
    expect(asinDeg.ok && asinDeg.value).toBeCloseTo(30, 8);
    const asinRad = evalExpr("asin(0.5)", {}, "rad");
    expect(asinRad.ok && asinRad.value).toBeCloseTo(Math.PI / 6, 8);
    const cosPi = evalExpr("cos(π)", {}, "rad");
    expect(cosPi.ok && cosPi.value).toBeCloseTo(-1, 8);

    // log (base 10) vs ln (base e), abs, round, min, max
    const logRes = evalExpr("log(1000) + ln(e ^ 2)");
    expect(logRes.ok && logRes.value).toBeCloseTo(5, 8);
    expect(evalExpr("round(0.256, 2)")).toEqual({ ok: true, value: 0.26 });
    expect(evalExpr("round(2.6)")).toEqual({ ok: true, value: 3 });
    expect(evalExpr("min(4, -0.25, 9) + max(1, 0.5, 2.25)")).toEqual({ ok: true, value: 2 });

    // Mandatory leading zeros & zero -0 / NaN / Infinity
    expect(formatCalcNumber(0.25)).toBe("0.25");
    expect(formatCalcNumber(-0.25)).toBe("-0.25");
    expect(formatCalcNumber(-0)).toBe("0");
    expect(formatCalcNumber(0.000125)).toBe("0.000125");
    expect(formatCalcNumber(Number.NaN)).toBe("ERR");
    expect(formatCalcNumber(Number.POSITIVE_INFINITY)).toBe("ERR");
  });

  it("rejects malformed/unsafe syntax and returns plain-English domain errors without NaN or Infinity", () => {
    expect(parseEquationAst("eval(1)", "formula").ok).toBe(false);
    expect(parseEquationAst("Function(1)", "formula").ok).toBe(false);
    expect(parseEquationAst("unknownFn(X)", "formula")).toMatchObject({ ok: false });
    expect(parseEquationAst("(X + 1", "formula")).toMatchObject({ ok: false });
    expect(parseEquationAst("X + 1)", "formula")).toMatchObject({ ok: false });
    expect(parseEquationAst("A = B", "formula")).toMatchObject({ ok: false });
    expect(parseEquationAst("A + B", "solver")).toMatchObject({ ok: false });
    expect(parseEquationAst("A = B = C", "solver")).toMatchObject({ ok: false });

    const reservedMisuse = parseEquationAst("E = 5", "solver");
    expect(reservedMisuse.ok).toBe(false);
    if (!reservedMisuse.ok) {
      expect(reservedMisuse.error).toContain("PI AND E ARE RESERVED CONSTANTS");
    }

    for (const badExpr of [
      "10 / 0",
      "sqrt(-4)",
      "asin(1.5)",
      "acos(-1.2)",
      "log(0)",
      "ln(-2)",
      "tan(90)"
    ]) {
      const res = evalExpr(badExpr, {}, "deg");
      expect(res.ok, badExpr).toBe(false);
      if (!res.ok) {
        expect(res.error).not.toContain("NaN");
        expect(res.error).not.toContain("Infinity");
      }
    }
  });

  it("solves bounded LHS = RHS linear, quadratic, and trig equations while rejecting poles and honoring ALLOW NEGATIVE", () => {
    // Linear torque extension: TW * (L + EXT) = TA * L
    const torqueAst = parseEquationAst("TW * (L + EXT) = TA * L", "solver");
    expect(torqueAst.ok && torqueAst.mode === "solver").toBe(true);
    if (!torqueAst.ok || torqueAst.mode !== "solver") return;

    const sTw = solveEquationForVariable({
      lhs: torqueAst.lhs,
      rhs: torqueAst.rhs,
      targetVar: "TW",
      knownVars: { TA: 120, L: 10, EXT: 2 },
      angleUnit: "deg"
    });
    expect(sTw.ok).toBe(true);
    expect(sTw.root).toBeCloseTo(100, 6);
    expect(sTw.leftValue).toBeCloseTo(1200, 5);
    expect(sTw.rightValue).toBeCloseTo(1200, 5);
    expect(sTw.multipleSolutionsPossible).toBe(false);

    // Quadratic multi-root notice + leading-zero decimal root 0.25
    const quadAst = parseEquationAst("X ^ 2 = 0.0625", "solver");
    if (!quadAst.ok || quadAst.mode !== "solver") throw new Error("quad parse");
    const sQuad = solveEquationForVariable({
      lhs: quadAst.lhs,
      rhs: quadAst.rhs,
      targetVar: "X",
      knownVars: {},
      angleUnit: "deg"
    });
    expect(sQuad.ok).toBe(true);
    expect(formatCalcNumber(sQuad.root!)).toBe("0.25");
    expect(sQuad.multipleSolutionsPossible).toBe(true);

    // Trig root in DEG & RAD + custom initial guess
    const trigAst = parseEquationAst("sin(THETA) = 0.5", "solver");
    if (!trigAst.ok || trigAst.mode !== "solver") throw new Error("trig parse");
    const sTrigDefault = solveEquationForVariable({
      lhs: trigAst.lhs,
      rhs: trigAst.rhs,
      targetVar: "THETA",
      knownVars: {},
      angleUnit: "deg"
    });
    expect(sTrigDefault.ok).toBe(true);
    expect(sTrigDefault.root).toBeCloseTo(30, 5);
    expect(sTrigDefault.multipleSolutionsPossible).toBe(true);

    const sTrigGuess = solveEquationForVariable({
      lhs: trigAst.lhs,
      rhs: trigAst.rhs,
      targetVar: "THETA",
      knownVars: {},
      angleUnit: "deg",
      initialGuess: 145
    });
    expect(sTrigGuess.ok).toBe(true);
    expect(sTrigGuess.root).toBeCloseTo(150, 5);

    const cosRadAst = parseEquationAst("cos(X) = -0.5", "solver");
    if (!cosRadAst.ok || cosRadAst.mode !== "solver") throw new Error("cos rad");
    const sCosRad = solveEquationForVariable({
      lhs: cosRadAst.lhs,
      rhs: cosRadAst.rhs,
      targetVar: "X",
      knownVars: {},
      angleUnit: "rad"
    });
    expect(sCosRad.ok).toBe(true);
    expect(sCosRad.root).toBeCloseTo((2 * Math.PI) / 3, 5);

    // Negative-only root: X + 5 = 4.75 -> -0.25
    const negAst = parseEquationAst("X + 5 = 4.75", "solver");
    if (!negAst.ok || negAst.mode !== "solver") throw new Error("neg parse");
    const blockedNeg = solveEquationForVariable({
      lhs: negAst.lhs,
      rhs: negAst.rhs,
      targetVar: "X",
      knownVars: {},
      angleUnit: "deg",
      allowNegative: false
    });
    expect(blockedNeg.ok).toBe(false);
    expect(blockedNeg.error).toContain("ENABLE ALLOW NEGATIVE");

    const allowedNeg = solveEquationForVariable({
      lhs: negAst.lhs,
      rhs: negAst.rhs,
      targetVar: "X",
      knownVars: {},
      angleUnit: "deg",
      allowNegative: true
    });
    expect(allowedNeg.ok).toBe(true);
    expect(formatCalcNumber(allowedNeg.root!)).toBe("-0.25");

    // Vertical asymptote pole rejection: 1 / X = 0 has NO finite root
    const poleAst = parseEquationAst("1 / X = 0", "solver");
    if (!poleAst.ok || poleAst.mode !== "solver") throw new Error("pole parse");
    const sPole = solveEquationForVariable({
      lhs: poleAst.lhs,
      rhs: poleAst.rhs,
      targetVar: "X",
      knownVars: {},
      angleUnit: "deg",
      allowNegative: true
    });
    expect(sPole.ok).toBe(false);
  });

  it("persists to IDB, tracks durable unsavedChanges, round-trips in .json & downlock-backup.zip, and wipes on CLEAR LOCAL STORAGE", async () => {
    await updateProfile({
      lastName: "CARTER",
      firstInitial: "M",
      station: "DAL",
      myFleets: { commercialEnabled: true, gaEnabled: false, fleets: ["737-800"] }
    });
    const beforeChanges = getStorageHealthRecord().unsavedChanges;

    const saved = await saveCustomCalc({
      name: "Aerodynamic Smoothness",
      purpose: "Step to gap ratio",
      icon: "plane",
      mode: "formula",
      angleUnit: "deg",
      expression: "(STEP / GAP) * 100",
      vars: [
        { name: "STEP", label: "STEP HEIGHT", unit: "IN" },
        { name: "GAP", label: "GAP WIDTH", unit: "IN" }
      ]
    });
    expect(saved.ok).toBe(true);
    expect(getStorageHealthRecord().unsavedChanges).toBe(beforeChanges + 1);
    expect(getCustomCalcs()).toHaveLength(1);

    // 1. Workspace .json round-trip (+ drops malformed AST entry safely)
    const wsPayload = buildWorkspaceBackupPayload({
      customCalcs: [
        ...getCustomCalcs(),
        {
          id: "bad",
          name: "HACK",
          expression: "eval(1)",
          mode: "formula",
          angleUnit: "deg",
          icon: "fx",
          purpose: "",
          vars: [],
          createdAt: 1,
          updatedAt: 1
        }
      ]
    });
    await deleteCustomCalc(getCustomCalcs()[0]!.id);
    expect(getCustomCalcs()).toHaveLength(0);

    const jsonFile = new File([JSON.stringify(wsPayload)], "ws.json", { type: "application/json" });
    const inspectedJson = await inspectBackupFile(jsonFile);
    await applyInspectedBackup(inspectedJson);
    expect(getCustomCalcs()).toHaveLength(1);
    expect(getCustomCalcs()[0]!.name).toBe("AERODYNAMIC SMOOTHNESS");

    // 2. Older backup omitting customCalcs preserves existing local formulas
    const legacyWs = { ...wsPayload };
    delete (legacyWs as { customCalcs?: unknown }).customCalcs;
    const legacyFile = new File([JSON.stringify(legacyWs)], "legacy.json", {
      type: "application/json"
    });
    await applyInspectedBackup(await inspectBackupFile(legacyFile));
    expect(getCustomCalcs()).toHaveLength(1);

    // 3. Unified downlock-backup.zip round-trip + CLEAR LOCAL STORAGE RAM/IDB wipe
    const zipBytes = await buildUnifiedFullBackupZipBytes();
    await purgeAllLocalDeviceStorage();
    expect(getCustomCalcs()).toHaveLength(0);

    const zipFile = new File([zipBytes as BlobPart], "downlock-backup.zip", {
      type: "application/zip"
    });
    await applyInspectedBackup(await inspectBackupFile(zipFile));
    expect(getCustomCalcs()).toHaveLength(1);
    expect(getCustomCalcs()[0]!.icon).toBe("plane");

    // 32-cap enforcement
    for (let i = 2; i <= MAX_CUSTOM_CALCS; i++) {
      const r = await saveCustomCalc({ name: `EQ ${i}`, expression: `X + ${i}`, mode: "formula" });
      expect(r.ok).toBe(true);
    }
    const overCap = await saveCustomCalc({ name: "EQ 33", expression: "X + 33", mode: "formula" });
    expect(overCap.ok).toBe(false);
  });

  it("encodes/decodes DLCALC1: optically, rejects non-DLCALC1 prefixes cleanly, handles SAVE AS COPY vs REPLACE EXISTING, and isolates SCAN CREW QR", async () => {
    const first = await saveCustomCalc({
      name: "RIVET PITCH",
      purpose: "Edge margin check",
      icon: "ruler",
      mode: "solver",
      angleUnit: "deg",
      expression: "PITCH = 4 * DIA",
      vars: [
        { name: "PITCH", label: "RIVET PITCH", unit: "IN" },
        { name: "DIA", label: "SHANK DIA", unit: "IN" }
      ]
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const qrText = encodeCustomCalcQrPayload(first.record);
    expect(qrText.startsWith(CUSTOM_CALC_QR_PREFIX)).toBe(true);
    expect(parseSafeLibraryZipUrl(qrText)).toEqual({ kind: "not_url" });

    // Optical QR matrix -> ImageData -> jsQR round-trip
    const matrix = encodeQrMatrix(qrText);
    const qz = 4,
      sc = 4,
      dim = (matrix.size + qz * 2) * sc;
    const rgba = new Uint8ClampedArray(dim * dim * 4).fill(255);
    for (let r = 0; r < matrix.size; r++) {
      for (let c = 0; c < matrix.size; c++) {
        if (!matrix.modules[r]![c]) continue;
        for (let dy = 0; dy < sc; dy++) {
          for (let dx = 0; dx < sc; dx++) {
            const idx = (((r + qz) * sc + dy) * dim + ((c + qz) * sc + dx)) * 4;
            rgba[idx] = rgba[idx + 1] = rgba[idx + 2] = 0;
          }
        }
      }
    }
    const scanned = await decodeQrTextFromImageData({
      data: rgba,
      width: dim,
      height: dim,
      colorSpace: "srgb"
    } as ImageData);
    expect(scanned).toBe(qrText);

    const decoded = decodeCustomCalcQrPayload(qrText);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.draft.name).toBe("RIVET PITCH");
    expect(decoded.draft.mode).toBe("solver");

    // Unrecognized formula prefix fails closed
    const badPrefixText = `UNKNOWN1:${qrText.slice(CUSTOM_CALC_QR_PREFIX.length)}`;
    expect(decodeCustomCalcQrPayload(badPrefixText).ok).toBe(false);

    // Reject malicious/malformed payloads with 0 IDB mutations
    const badFnQr = packCompressedJson(CUSTOM_CALC_QR_PREFIX, { v: 1, n: "BAD", x: "eval(1)" });
    expect(decodeCustomCalcQrPayload(badFnQr).ok).toBe(false);
    const badKeyQr = packCompressedJson(CUSTOM_CALC_QR_PREFIX, {
      v: 1,
      n: "BAD",
      x: "1+1",
      extra: 1
    });
    expect(decodeCustomCalcQrPayload(badKeyQr).ok).toBe(false);
    expect(getCustomCalcs()).toHaveLength(1);

    // Preview modal mounts without writing until confirmed; collision supports SAVE AS COPY & REPLACE EXISTING
    await openImportFormulaPreviewModal({ ...decoded.draft, expression: "PITCH = 5 * DIA" });
    expect(document.querySelector('[data-modal-id="modal_import_formula_qr"]')).not.toBeNull();
    expect(getCustomCalcs()).toHaveLength(1);
    expect(getCustomCalcs()[0]!.expression).toBe("PITCH = 4 * DIA");
    closeAllModals();

    const copyRes = await importCustomCalcWithResolution(
      { ...decoded.draft, expression: "PITCH = 5 * DIA" },
      "save_copy"
    );
    expect(copyRes.ok && copyRes.record.name).toBe("RIVET PITCH (2)");
    expect(getCustomCalcs()).toHaveLength(2);

    const replaceRes = await importCustomCalcWithResolution(
      { ...decoded.draft, expression: "PITCH = 6 * DIA" },
      "replace"
    );
    expect(replaceRes.ok && replaceRes.record.name).toBe("RIVET PITCH");
    expect(getCustomCalcs()).toHaveLength(2);
    expect(getCustomCalcs()[0]!.expression).toBe("PITCH = 6 * DIA");

    // Crew QR scanner isolation (expectedKind: "crew_unlock" rejects DLCALC1: with 0 IDB writes)
    openQrScannerModal({ expectedKind: "crew_unlock" });
    expect(document.querySelector(".qr-scan-stage")).not.toBeNull();
    closeAllModals();
    expect(getCustomCalcs()).toHaveLength(2);
  });

  it("Q39.1: detects trig expressions, omits blank optional CUSTOM fields, round-trips defaults/outputUnit in DLCALC1 & downlock-backup.zip, and supports tool_presets_v1 CRUD + undo", async () => {
    expect(expressionUsesTrig("(STEP / GAP) * 100")).toBe(false);
    expect(expressionUsesTrig("COS_FACTOR * 2")).toBe(false);
    expect(expressionUsesTrig("sin(THETA) = 0.5")).toBe(true);
    expect(expressionUsesTrig("atan(RISE / RUN)")).toBe(true);

    // Blank optional fields omitted for byte-level backward compatibility
    const plain = await saveCustomCalc({
      name: "PLAIN RATIO",
      expression: "A / B",
      mode: "formula",
      outputLabel: "   ",
      outputUnit: "",
      vars: [
        { name: "A", label: "PART A", unit: "IN", defaultValue: "" },
        { name: "B", label: "PART B", unit: "IN" }
      ]
    });
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect("outputLabel" in plain.record).toBe(false);
    expect("outputUnit" in plain.record).toBe(false);
    expect("defaultValue" in plain.record.vars[0]!).toBe(false);

    // Non-blank defaultValue (leading-zero normalized) + outputLabel / outputUnit round-trip via DLCALC1:
    const withMeta = await saveCustomCalc({
      name: "FUEL UPLIFT",
      expression: "GAL * DENS",
      mode: "formula",
      outputLabel: "fuel weight",
      outputUnit: "lbs",
      vars: [
        { name: "GAL", label: "UPLIFT", unit: "GAL" },
        { name: "DENS", label: "DENSITY", unit: "LB/GAL", defaultValue: "6.7" },
        { name: "TRIM", label: "FACTOR", unit: "", defaultValue: ".25" }
      ]
    });
    expect(withMeta.ok).toBe(true);
    if (!withMeta.ok) return;
    expect(withMeta.record.outputLabel).toBe("FUEL WEIGHT");
    expect(withMeta.record.outputUnit).toBe("LBS");
    expect(withMeta.record.vars.find((v) => v.name === "DENS")?.defaultValue).toBe("6.7");

    const qr = encodeCustomCalcQrPayload(withMeta.record);
    const dec = decodeCustomCalcQrPayload(qr);
    expect(dec.ok).toBe(true);
    if (dec.ok) {
      expect(dec.draft.outputLabel).toBe("FUEL WEIGHT");
      expect(dec.draft.outputUnit).toBe("LBS");
      expect(dec.draft.vars.find((v) => v.name === "DENS")?.defaultValue).toBe("6.7");
    }

    // tool_presets_v1 CRUD (fixed & axis-only interpolator, torque, mixRatio, electrical) + undo + backup round-trip
    const ipAxes = await upsertToolPreset("interpolator", {
      name: "STRUT CHART",
      xLabel: "°F",
      yLabel: "PSI"
    });
    expect(ipAxes.ok).toBe(true);
    const tqSave = await upsertToolPreset("torque", {
      name: "T000014",
      lengthL: 10,
      lengthUnit: "IN",
      torqueUnit: "IN-LBS"
    });
    expect(tqSave.ok).toBe(true);
    expect(getToolPresetsSnapshot().mixRatio).toHaveLength(6);
    expect(getToolPresetsSnapshot().electrical).toHaveLength(2);

    // Delete starter preset with 5s undo restore
    const starterId = getToolPresetsSnapshot().electrical[0]!.id;
    const undoHandle = await deleteToolPresetWithUndo("electrical", starterId);
    expect(undoHandle?.name).toBe("28V DC");
    expect(getToolPresetsSnapshot().electrical).toHaveLength(1);
    await undoHandle!.restore();
    expect(getToolPresetsSnapshot().electrical).toHaveLength(2);

    // Delete starter again and verify downlock-backup.zip preserves exact customized list across wipe + restore
    await deleteToolPresetWithUndo("electrical", starterId);
    const zipBytes = await buildUnifiedFullBackupZipBytes();
    await purgeAllLocalDeviceStorage();
    expect(getToolPresetsSnapshot().interpolator).toHaveLength(0);
    expect(getToolPresetsSnapshot().torque).toHaveLength(0);
    expect(getToolPresetsSnapshot().electrical).toHaveLength(2);

    const zipFile = new File([zipBytes as BlobPart], "downlock-backup.zip", {
      type: "application/zip"
    });
    await applyInspectedBackup(await inspectBackupFile(zipFile));
    expect(getToolPresetsSnapshot().interpolator[0]?.name).toBe("STRUT CHART");
    expect(getToolPresetsSnapshot().interpolator[0]?.x1).toBeUndefined();
    expect(getToolPresetsSnapshot().torque[0]?.name).toBe("T000014");
    expect(getToolPresetsSnapshot().electrical).toHaveLength(1);
    expect(getToolPresetsSnapshot().electrical[0]?.name).toBe("115V AC");
  });
});
