import type { ElectricalPreset } from "@entities/toolkit/presets";
import { normalizeSmartInputText } from "@shared/lib/format";
import type { ModalHandle } from "@shared/ui/toast-modal";
import {
  createFourPartToolShell,
  createSegmentedPillBar,
  createUnifiedPresetBar,
  numFld,
  pairEls
} from "../tool-shell";
import { formatLeadingZero } from "./calc-math";

const STRICT_ELECTRICAL_VALUE_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*([KM])?$/i;

export type ParsedElectricalToken =
  | { readonly state: "blank" }
  | { readonly state: "invalid" }
  | { readonly state: "ok"; readonly value: number };

export function parseElectricalValue(raw: string): ParsedElectricalToken {
  const cleaned = normalizeSmartInputText(raw).trim();
  if (!cleaned) return { state: "blank" };
  const match = STRICT_ELECTRICAL_VALUE_RE.exec(cleaned);
  if (!match) return { state: "invalid" };
  const base = Number(match[1]!);
  if (!Number.isFinite(base)) return { state: "invalid" };
  const suffix = (match[2] ?? "").toUpperCase();
  const mult = suffix === "M" ? 1_000_000 : suffix === "K" ? 1_000 : 1;
  const val = base * mult;
  return Number.isFinite(val) ? { state: "ok", value: val } : { state: "invalid" };
}

const fmtScalar = (n: number): string => formatLeadingZero(n, 4);
const fmtSolved = (n: number): string => formatLeadingZero(n, 2);

export interface OhmsLawInput {
  readonly v?: number | null;
  readonly i?: number | null;
  readonly r?: number | null;
  readonly p?: number | null;
}

export interface OhmsLawResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly v: number;
  readonly i: number;
  readonly r: number;
  readonly p: number;
  readonly equation: string;
  readonly substituted: string;
}

export function solveOhmsLaw(input: OhmsLawInput): OhmsLawResult {
  const baseEq = "V = I \u00d7 R   |   P = V \u00d7 I = I\u00b2 \u00d7 R = V\u00b2 / R";
  const fail = (error: string, substituted: string): OhmsLawResult => ({
    ok: false,
    error,
    v: 0,
    i: 0,
    r: 0,
    p: 0,
    equation: baseEq,
    substituted
  });

  const entries: readonly [string, number | null | undefined][] = [
    ["V", input.v],
    ["I", input.i],
    ["R", input.r],
    ["P", input.p]
  ];

  for (const [name, val] of entries) {
    if (val === null || val === undefined) continue;
    if (!Number.isFinite(val)) return fail(`INVALID ${name} VALUE`, `CHECK ${name}`);
    if (name === "R" && val === 0)
      return fail("0 \u03a9 DEAD SHORT \u2014 ENTER R > 0", "R = 0 \u03a9");
    if (val <= 0) return fail(`${name} MUST BE > 0`, `${name} > 0`);
  }

  const [hasV, hasI, hasR, hasP] = [input.v, input.i, input.r, input.p].map(
    (x) => typeof x === "number" && Number.isFinite(x) && x > 0
  );
  const count = [hasV, hasI, hasR, hasP].filter(Boolean).length;
  if (count !== 2) {
    return fail(
      count < 2 ? "ENTER ANY 2 POSITIVE VALUES" : "ENTER EXACTLY 2 VALUES",
      `${count} ENTERED`
    );
  }

  let v = input.v ?? 0;
  let i = input.i ?? 0;
  let r = input.r ?? 0;
  let p = input.p ?? 0;
  let eq = "";
  let sub = "";

  const f = fmtScalar;
  const subPair = (
    s1: string,
    lhs1: string,
    v1: number,
    u1: string,
    s2: string,
    lhs2: string,
    v2: number,
    u2: string
  ): string => `${s1} = ${lhs1} = ${f(v1)} ${u1}   |   ${s2} = ${lhs2} = ${f(v2)} ${u2}`;

  if (hasV && hasI) {
    r = v / i;
    p = v * i;
    eq = "R = V / I   |   P = V \u00d7 I";
    sub = subPair("R", `${f(v)} / ${f(i)}`, r, "\u03a9", "P", `${f(v)} \u00d7 ${f(i)}`, p, "W");
  } else if (hasV && hasR) {
    i = v / r;
    p = (v * v) / r;
    eq = "I = V / R   |   P = V\u00b2 / R";
    sub = subPair("I", `${f(v)} / ${f(r)}`, i, "A", "P", `${f(v)}\u00b2 / ${f(r)}`, p, "W");
  } else if (hasV && hasP) {
    i = p / v;
    r = (v * v) / p;
    eq = "I = P / V   |   R = V\u00b2 / P";
    sub = subPair("I", `${f(p)} / ${f(v)}`, i, "A", "R", `${f(v)}\u00b2 / ${f(p)}`, r, "\u03a9");
  } else if (hasI && hasR) {
    v = i * r;
    p = i * i * r;
    eq = "V = I \u00d7 R   |   P = I\u00b2 \u00d7 R";
    sub = subPair(
      "V",
      `${f(i)} \u00d7 ${f(r)}`,
      v,
      "V",
      "P",
      `${f(i)}\u00b2 \u00d7 ${f(r)}`,
      p,
      "W"
    );
  } else if (hasI && hasP) {
    v = p / i;
    r = p / (i * i);
    eq = "V = P / I   |   R = P / I\u00b2";
    sub = subPair("V", `${f(p)} / ${f(i)}`, v, "V", "R", `${f(p)} / ${f(i)}\u00b2`, r, "\u03a9");
  } else {
    v = Math.sqrt(p * r);
    i = Math.sqrt(p / r);
    eq = "V = \u221a(P \u00d7 R)   |   I = \u221a(P / R)";
    sub = subPair(
      "V",
      `\u221a(${f(p)} \u00d7 ${f(r)})`,
      v,
      "V",
      "I",
      `\u221a(${f(p)} / ${f(r)})`,
      i,
      "A"
    );
  }

  return { ok: true, v, i, r, p, equation: eq, substituted: sub };
}

export function renderTool(bodyEl: HTMLElement, handle?: ModalHandle): () => void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "collapsed" });
  let activePresetId = "";

  const toNullableNum = (raw: string): number | null => {
    const parsed = parseElectricalValue(raw);
    return parsed.state === "blank" ? null : parsed.state === "invalid" ? Number.NaN : parsed.value;
  };

  const vF = numFld("inp-elec-v", "VOLTAGE (V)", "E.G. 28", "", true);
  const iF = numFld("inp-elec-i", "CURRENT (A)", "E.G. 5.4", "", true);
  const rF = numFld("inp-elec-r", "RESISTANCE (\u03a9)", "E.G. 4.7K", "", true);
  const pF = numFld("inp-elec-p", "POWER (W)", "E.G. 100", "", true);
  const varsGrid = pairEls("tool-pair-2", vF.wrapEl, iF.wrapEl, rF.wrapEl, pF.wrapEl);

  const presetBar = createUnifiedPresetBar({
    kind: "electrical",
    modalTitle: "VOLTAGE PRESET",
    clearBtnId: "btn-elec-clear",
    headerHandle: handle,
    isActive: (p) => {
      const vNum = toNullableNum(vF.inputEl.value);
      if (activePresetId) return p.id === activePresetId && vNum === p.voltage;
      return vNum !== null && Math.abs(vNum - p.voltage) < 1e-6;
    },
    onSelect: (p) => {
      activePresetId = p.id;
      vF.inputEl.value = fmtScalar(p.voltage);
      presetBar.refresh();
      recalcOhms();
    },
    onDeleted: (deletedId) => {
      if (activePresetId === deletedId) activePresetId = "";
    },
    onClear: () => {
      activePresetId = "";
      vF.inputEl.value = "";
      iF.inputEl.value = "";
      rF.inputEl.value = "";
      pF.inputEl.value = "";
      presetBar.refresh();
      recalcOhms();
    },
    renderEditorFields: (host, existing) => {
      let isAc = existing?.ac === true;
      const fName = numFld(
        "inp-preset-elec-name",
        "BUS / PRESET NAME",
        "E.G. 270V DC",
        existing?.name ?? "",
        true,
        32
      );
      const fVolt = numFld(
        "inp-preset-elec-v",
        "VOLTAGE (V)",
        "E.G. 28",
        existing ? fmtScalar(existing.voltage) : vF.inputEl.value
      );
      const acSeg = createSegmentedPillBar<"dc" | "ac">(
        [
          { value: "dc", label: "DC BUS", id: "btn-preset-elec-dc" },
          { value: "ac", label: "AC (PF = 1.0)", id: "btn-preset-elec-ac" }
        ],
        isAc ? "ac" : "dc",
        (next) => {
          isAc = next === "ac";
        }
      );
      host.append(fName.wrapEl, fVolt.wrapEl, acSeg.rowEl);
      return (): Omit<ElectricalPreset, "id"> | { readonly error: string } => {
        const name = fName.inputEl.value.trim();
        const v = toNullableNum(fVolt.inputEl.value);
        if (!name || v === null || !Number.isFinite(v) || v <= 0) {
          return { error: "ENTER PRESET NAME & POSITIVE VOLTAGE" };
        }
        return { name, voltage: v, ...(isAc ? { ac: true } : {}) };
      };
    }
  });

  const recalcOhms = (): void => {
    const vNum = toNullableNum(vF.inputEl.value);
    const iNum = toNullableNum(iF.inputEl.value);
    const rNum = toNullableNum(rF.inputEl.value);
    const pNum = toNullableNum(pF.inputEl.value);
    const vals = [vNum, iNum, rNum, pNum];
    const hasInvalidOrNonPos = vals.some((x) => x !== null && (!Number.isFinite(x) || x <= 0));
    const enteredCount = vals.filter((x) => x !== null && Number.isFinite(x) && x > 0).length;

    const activePreset = presetBar.getActivePreset();
    const acNote =
      activePreset?.ac || (vNum !== null && Math.abs(vNum - 115) < 1e-6)
        ? "   [RESISTIVE LOAD / PF = 1.0]"
        : "";

    const res = solveOhmsLaw({ v: vNum, i: iNum, r: rNum, p: pNum });
    shell.setFormula(`${res.equation}${acNote}`, res.substituted);

    if (!res.ok) {
      if (!hasInvalidOrNonPos && enteredCount < 2) {
        shell.setOutput({
          label: "ENTER ANY 2 VALUES",
          primary: "---",
          state: "idle"
        });
      } else {
        shell.setOutput({
          label: enteredCount >= 3 ? "3+ VALUES ENTERED" : "CHECK ELECTRICAL INPUT",
          primary: res.error ?? "ENTER EXACTLY 2 POSITIVE VALUES",
          state: "caution"
        });
      }
      return;
    }

    const knownParts: string[] = [];
    const solvedParts: string[] = [];
    const secondary: { readonly label: string; readonly value: string }[] = [];

    const specs: readonly [boolean, string, number, string][] = [
      [vNum !== null, "V", res.v, "V"],
      [iNum !== null, "I", res.i, "A"],
      [rNum !== null, "R", res.r, "\u03a9"],
      [pNum !== null, "P", res.p, "W"]
    ];
    for (const [isKnown, sym, val, unit] of specs) {
      if (isKnown) knownParts.push(`${fmtScalar(val)} ${unit}`);
      else solvedParts.push(`${sym} = ${fmtSolved(val)} ${unit}`);
    }

    if (res.i > 0 && res.i < 1) {
      secondary.push({ label: "CURRENT (MA)", value: `${fmtSolved(res.i * 1000)} MA` });
    }
    if (res.r >= 1_000_000) {
      secondary.push({
        label: "RESISTANCE (M\u03a9)",
        value: `${fmtSolved(res.r / 1_000_000)} M\u03a9`
      });
    } else if (res.r >= 1_000) {
      secondary.push({
        label: "RESISTANCE (K\u03a9)",
        value: `${fmtSolved(res.r / 1_000)} K\u03a9`
      });
    }

    shell.setOutput({
      label: `FROM ${knownParts.join(" \u2022 ")}`,
      primary: solvedParts.join(" \u2022 "),
      copyText: solvedParts.join(" | "),
      secondary
    });
  };

  shell.presetSlotEl.appendChild(presetBar.rootEl);
  shell.inputsEl.appendChild(varsGrid);
  vF.inputEl.addEventListener("input", () => {
    activePresetId = "";
    presetBar.refresh();
    recalcOhms();
  });
  for (const el of [iF.inputEl, rF.inputEl, pF.inputEl]) {
    el.addEventListener("input", recalcOhms);
  }
  recalcOhms();

  return () => presetBar.destroy();
}
