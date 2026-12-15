import { normalizeSmartInputText } from "@shared/lib/format";
import {
  createFourPartToolShell,
  createLabeledNumberField
} from "../tool-shell";

const STRICT_ELECTRICAL_VALUE_RE =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*([KM])?$/i;

export type ParsedElectricalToken =
  | { readonly state: "blank" }
  | { readonly state: "invalid" }
  | { readonly state: "ok"; readonly value: number };

/**
 * Strict full-string numeric parser supporting optional K (1,000) and M (1,000,000)
 * SI suffixes while rejecting trailing garbage ("100abc", "12..3").
 */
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

function fmtScalar(n: number): string {
  if (Math.abs(n) === 0) return "0";
  if (Number.isInteger(n)) return String(n);
  const raw = n.toFixed(4).replace(/\.?0+$/, "");
  if (raw.startsWith(".")) return `0${raw}`;
  if (raw.startsWith("-.")) return `-0${raw.slice(1)}`;
  return raw;
}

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

  const entries: readonly [string, number | null | undefined][] = [
    ["V", input.v],
    ["I", input.i],
    ["R", input.r],
    ["P", input.p]
  ];

  for (const [name, val] of entries) {
    if (val === null || val === undefined) continue;
    if (Number.isNaN(val) || !Number.isFinite(val)) {
      return {
        ok: false,
        error: `INVALID ${name} VALUE \u2014 ENTER NUMBER (SUPPORTS K / M SUFFIXES)`,
        v: 0, i: 0, r: 0, p: 0,
        equation: baseEq,
        substituted: `CHECK ${name} INPUT FORMAT`
      };
    }
    if (name === "R" && val === 0) {
      return {
        ok: false,
        error: "0 \u03a9 RESISTANCE IS A DEAD SHORT \u2014 ENTER POSITIVE R (> 0 \u03a9)",
        v: 0, i: 0, r: 0, p: 0,
        equation: baseEq,
        substituted: "R = 0 \u03a9 (DEAD SHORT BLOCKED)"
      };
    }
    if (val <= 0) {
      return {
        ok: false,
        error: `${name} MUST BE GREATER THAN 0`,
        v: 0, i: 0, r: 0, p: 0,
        equation: baseEq,
        substituted: `${name} MUST BE > 0`
      };
    }
  }

  const hasV = typeof input.v === "number" && Number.isFinite(input.v) && input.v > 0;
  const hasI = typeof input.i === "number" && Number.isFinite(input.i) && input.i > 0;
  const hasR = typeof input.r === "number" && Number.isFinite(input.r) && input.r > 0;
  const hasP = typeof input.p === "number" && Number.isFinite(input.p) && input.p > 0;

  const count = [hasV, hasI, hasR, hasP].filter(Boolean).length;
  if (count !== 2) {
    return {
      ok: false,
      error:
        count < 2
          ? "ENTER ANY 2 POSITIVE VALUES (V, I, R, OR P) TO SOLVE THE REMAINING 2"
          : "CLEAR EXTRA FIELDS SO EXACTLY 2 KNOWN VALUES ARE ENTERED",
      v: 0, i: 0, r: 0, p: 0,
      equation: baseEq,
      substituted: `CURRENTLY ${count} FIELD(S) ENTERED \u2014 ENTER EXACTLY 2`
    };
  }

  let v = input.v ?? 0;
  let i = input.i ?? 0;
  let r = input.r ?? 0;
  let p = input.p ?? 0;
  let eq = "";
  let sub = "";

  if (hasV && hasI) {
    r = v / i;
    p = v * i;
    eq = "R = V / I   |   P = V \u00d7 I";
    sub = `R = ${fmtScalar(v)} / ${fmtScalar(i)} = ${r.toFixed(3)} \u03a9   |   P = ${fmtScalar(v)} \u00d7 ${fmtScalar(i)} = ${p.toFixed(2)} W`;
  } else if (hasV && hasR) {
    i = v / r;
    p = (v * v) / r;
    eq = "I = V / R   |   P = V\u00b2 / R";
    sub = `I = ${fmtScalar(v)} / ${fmtScalar(r)} = ${i.toFixed(3)} A   |   P = ${fmtScalar(v)}\u00b2 / ${fmtScalar(r)} = ${p.toFixed(2)} W`;
  } else if (hasV && hasP) {
    i = p / v;
    r = (v * v) / p;
    eq = "I = P / V   |   R = V\u00b2 / P";
    sub = `I = ${fmtScalar(p)} / ${fmtScalar(v)} = ${i.toFixed(3)} A   |   R = ${fmtScalar(v)}\u00b2 / ${fmtScalar(p)} = ${r.toFixed(3)} \u03a9`;
  } else if (hasI && hasR) {
    v = i * r;
    p = i * i * r;
    eq = "V = I \u00d7 R   |   P = I\u00b2 \u00d7 R";
    sub = `V = ${fmtScalar(i)} \u00d7 ${fmtScalar(r)} = ${v.toFixed(2)} V   |   P = ${fmtScalar(i)}\u00b2 \u00d7 ${fmtScalar(r)} = ${p.toFixed(2)} W`;
  } else if (hasI && hasP) {
    v = p / i;
    r = p / (i * i);
    eq = "V = P / I   |   R = P / I\u00b2";
    sub = `V = ${fmtScalar(p)} / ${fmtScalar(i)} = ${v.toFixed(2)} V   |   R = ${fmtScalar(p)} / ${fmtScalar(i)}\u00b2 = ${r.toFixed(3)} \u03a9`;
  } else {
    v = Math.sqrt(p * r);
    i = Math.sqrt(p / r);
    eq = "V = \u221a(P \u00d7 R)   |   I = \u221a(P / R)";
    sub = `V = \u221a(${fmtScalar(p)} \u00d7 ${fmtScalar(r)}) = ${v.toFixed(2)} V   |   I = \u221a(${fmtScalar(p)} / ${fmtScalar(r)}) = ${i.toFixed(3)} A`;
  }

  return { ok: true, v, i, r, p, equation: eq, substituted: sub };
}

function makeButton(cls: string, label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = cls;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "SOLVES OHM'S LAW (ANY 2 OF V/I/R/P) FOR 28V DC & 115V AC AIRCRAFT CIRCUITS."
  );

  const toNullableNum = (raw: string): number | null => {
    const parsed = parseElectricalValue(raw);
    if (parsed.state === "blank") return null;
    if (parsed.state === "invalid") return Number.NaN;
    return parsed.value;
  };

  const grid1 = document.createElement("div");
  grid1.className = "tool-grid-2";
  const vF = createLabeledNumberField({
    id: "inp-elec-v",
    label: "VOLTAGE V (VOLTS)",
    initialValue: "28",
    placeholder: "LEAVE BLANK TO SOLVE",
    textInputMode: true
  });
  const iF = createLabeledNumberField({
    id: "inp-elec-i",
    label: "CURRENT I (AMPS)",
    initialValue: "5",
    placeholder: "LEAVE BLANK TO SOLVE",
    textInputMode: true
  });
  grid1.append(vF.wrapEl, iF.wrapEl);

  const grid2 = document.createElement("div");
  grid2.className = "tool-grid-2";
  const rF = createLabeledNumberField({
    id: "inp-elec-r",
    label: "RESISTANCE R (OHMS \u03a9 \u2014 K/M OK)",
    initialValue: "",
    placeholder: "LEAVE BLANK TO SOLVE",
    textInputMode: true
  });
  const pF = createLabeledNumberField({
    id: "inp-elec-p",
    label: "POWER P (WATTS)",
    initialValue: "",
    placeholder: "LEAVE BLANK TO SOLVE",
    textInputMode: true
  });
  grid2.append(rF.wrapEl, pF.wrapEl);

  const btn28 = makeButton("tool-chip-btn", "28V DC", () => {
    vF.inputEl.value = "28";
    recalcOhms();
  });
  const btn115 = makeButton("tool-chip-btn", "115V AC", () => {
    vF.inputEl.value = "115";
    recalcOhms();
  });
  const btnClear = makeButton("btn-secondary btn-xs", "CLEAR VALUES", () => {
    vF.inputEl.value = "";
    iF.inputEl.value = "";
    rF.inputEl.value = "";
    pF.inputEl.value = "";
    recalcOhms();
  });

  const chips = document.createElement("div");
  chips.className = "tool-chip-row";
  chips.append(btn28, btn115, btnClear);

  const recalcOhms = (): void => {
    const vNum = toNullableNum(vF.inputEl.value);
    btn28.classList.toggle("active", vNum === 28);
    btn115.classList.toggle("active", vNum === 115);

    const res = solveOhmsLaw({
      v: vNum,
      i: toNullableNum(iF.inputEl.value),
      r: toNullableNum(rF.inputEl.value),
      p: toNullableNum(pF.inputEl.value)
    });
    shell.setFormula(res.equation, res.substituted);
    if (!res.ok) {
      shell.setOutput({
        label: "OHM'S LAW (ENTER EXACTLY 2 VALUES)",
        primary: res.error ?? "ENTER ANY 2 VALUES",
        warning: true
      });
      return;
    }
    shell.setOutput({
      label: "SOLVED V / I / R / P",
      primary: `${res.v.toFixed(2)} V  \u2022  ${res.i.toFixed(3)} A`,
      secondary: [
        { label: "RESISTANCE (R)", value: `${res.r.toFixed(3)} \u03a9` },
        { label: "POWER (P)", value: `${res.p.toFixed(2)} W` }
      ]
    });
  };

  shell.inputsEl.append(grid1, chips, grid2);
  for (const el of [vF.inputEl, iF.inputEl, rF.inputEl, pF.inputEl]) {
    el.addEventListener("input", recalcOhms);
  }
  recalcOhms();
}
