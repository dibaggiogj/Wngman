import {
  createFourPartToolShell,
  createLabeledNumberField,
  createLabeledSelectField
} from "../tool-shell";

export type ElectricalMode = "ohms_law" | "parallel_r" | "wire_drop";

// Standard Copper Resistivity @ 20°C (68°F): 10.371 Ω·cmil/ft
export const COPPER_RESISTIVITY_OHM_CMIL_PER_FT = 10.371;

export interface AwgWireSpec {
  readonly awg: string;
  readonly label: string;
  readonly cmil: number;
}

/**
 * Explicit heavy-to-fine AWG order so 00 [2/0] and 0 [1/0] never sort after AWG 24
 * due to JavaScript integer-key object iteration rules.
 */
export const ORDERED_AWG_SPECS: readonly AwgWireSpec[] = (
  [
    ["00", "00 [2/0]", 133100],
    ["0", "0 [1/0]", 105500],
    ["2", "2", 66360],
    ["4", "4", 41740],
    ["6", "6", 26240],
    ["8", "8", 16510],
    ["10", "10", 10380],
    ["12", "12", 6530],
    ["14", "14", 4107],
    ["16", "16", 2583],
    ["18", "18", 1624],
    ["20", "20", 1022],
    ["22", "22", 642],
    ["24", "24", 404]
  ] as const
).map(([awg, tag, cmil]) => ({
  awg,
  label: `AWG ${tag} (${cmil} CMIL)`,
  cmil
}));

export const AWG_CIRCULAR_MILS: Readonly<Record<string, number>> =
  Object.fromEntries(ORDERED_AWG_SPECS.map((s) => [s.awg, s.cmil]));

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
  const cleaned = raw.trim().replace(/\u2212/g, "-");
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
  return n.toFixed(4).replace(/\.?0+$/, "");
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
  const baseEq = "V = I × R   |   P = V × I = I² × R = V² / R";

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
        error: `INVALID ${name} VALUE — ENTER NUMBER (SUPPORTS K / M SUFFIXES)`,
        v: 0, i: 0, r: 0, p: 0,
        equation: baseEq,
        substituted: `CHECK ${name} INPUT FORMAT`
      };
    }
    if (name === "R" && val === 0) {
      return {
        ok: false,
        error: "0 Ω RESISTANCE IS A DEAD SHORT — ENTER POSITIVE R (> 0 Ω)",
        v: 0, i: 0, r: 0, p: 0,
        equation: baseEq,
        substituted: "R = 0 Ω (DEAD SHORT BLOCKED)"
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
      substituted: `CURRENTLY ${count} FIELD(S) ENTERED — ENTER EXACTLY 2`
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
    eq = "R = V / I   |   P = V × I";
    sub = `R = ${fmtScalar(v)} / ${fmtScalar(i)} = ${r.toFixed(3)} Ω   |   P = ${fmtScalar(v)} × ${fmtScalar(i)} = ${p.toFixed(2)} W`;
  } else if (hasV && hasR) {
    i = v / r;
    p = (v * v) / r;
    eq = "I = V / R   |   P = V² / R";
    sub = `I = ${fmtScalar(v)} / ${fmtScalar(r)} = ${i.toFixed(3)} A   |   P = ${fmtScalar(v)}² / ${fmtScalar(r)} = ${p.toFixed(2)} W`;
  } else if (hasV && hasP) {
    i = p / v;
    r = (v * v) / p;
    eq = "I = P / V   |   R = V² / P";
    sub = `I = ${fmtScalar(p)} / ${fmtScalar(v)} = ${i.toFixed(3)} A   |   R = ${fmtScalar(v)}² / ${fmtScalar(p)} = ${r.toFixed(3)} Ω`;
  } else if (hasI && hasR) {
    v = i * r;
    p = i * i * r;
    eq = "V = I × R   |   P = I² × R";
    sub = `V = ${fmtScalar(i)} × ${fmtScalar(r)} = ${v.toFixed(2)} V   |   P = ${fmtScalar(i)}² × ${fmtScalar(r)} = ${p.toFixed(2)} W`;
  } else if (hasI && hasP) {
    v = p / i;
    r = p / (i * i);
    eq = "V = P / I   |   R = P / I²";
    sub = `V = ${fmtScalar(p)} / ${fmtScalar(i)} = ${v.toFixed(2)} V   |   R = ${fmtScalar(p)} / ${fmtScalar(i)}² = ${r.toFixed(3)} Ω`;
  } else {
    v = Math.sqrt(p * r);
    i = Math.sqrt(p / r);
    eq = "V = √(P × R)   |   I = √(P / R)";
    sub = `V = √(${fmtScalar(p)} × ${fmtScalar(r)}) = ${v.toFixed(2)} V   |   I = √(${fmtScalar(p)} / ${fmtScalar(r)}) = ${i.toFixed(3)} A`;
  }

  return { ok: true, v, i, r, p, equation: eq, substituted: sub };
}

export function computeParallelResistance(resistorsOhms: readonly number[]): {
  readonly ok: boolean;
  readonly error?: string;
  readonly equivalentOhms: number;
  readonly equation: string;
  readonly substituted: string;
} {
  const eq = "R_eq = 1 / (1/R₁ + 1/R₂ + …)";
  for (const r of resistorsOhms) {
    if (!Number.isFinite(r)) {
      return {
        ok: false,
        error: "INVALID RESISTOR TOKEN — ENTER OHMS (SUPPORTS K / M SUFFIXES)",
        equivalentOhms: 0,
        equation: eq,
        substituted: "CHECK RESISTOR LIST FORMAT"
      };
    }
    if (r === 0) {
      return {
        ok: false,
        error: "0 Ω PARALLEL BRANCH IS A DEAD SHORT (R_EQ = 0.000 Ω)",
        equivalentOhms: 0,
        equation: eq,
        substituted: "0 Ω BRANCH DETECTED — DEAD SHORT (0.000 Ω)"
      };
    }
    if (r < 0) {
      return {
        ok: false,
        error: "RESISTOR VALUES CANNOT BE NEGATIVE",
        equivalentOhms: 0,
        equation: eq,
        substituted: "ENTER POSITIVE RESISTORS (> 0 Ω)"
      };
    }
  }

  const valid = resistorsOhms.filter((r) => Number.isFinite(r) && r > 0);
  if (valid.length < 2) {
    return {
      ok: false,
      error: "ENTER AT LEAST 2 POSITIVE RESISTOR VALUES (Ω)",
      equivalentOhms: 0,
      equation: eq,
      substituted: "AWAITING ≥ 2 POSITIVE RESISTORS"
    };
  }
  const eqOhms = 1 / valid.reduce((acc, r) => acc + 1 / r, 0);
  const terms = valid.map((r) => `1/${fmtScalar(r)}`).join(" + ");
  return {
    ok: true,
    equivalentOhms: eqOhms,
    equation: eq,
    substituted: `R_eq = 1 / (${terms}) = ${eqOhms.toFixed(4)} Ω`
  };
}

export interface DcWireDropInput {
  readonly systemVolts: number;
  readonly oneWayFeet: number;
  readonly currentAmps: number;
  readonly awg: string;
}

export interface DcWireDropResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly circularMils: number;
  readonly loopResistanceOhms: number;
  readonly voltageDrop: number;
  readonly loadVoltage: number;
  readonly dropPercent: number;
  readonly equation: string;
  readonly substituted: string;
}

export function computeTwoWayDcWireDrop(input: DcWireDropInput): DcWireDropResult {
  const { systemVolts, oneWayFeet, currentAmps, awg } = input;
  const cmil = AWG_CIRCULAR_MILS[awg] ?? 0;
  const eq =
    "R_2way = (2 × L_ft × ρ) / CM   |   V_drop = I × R_2way   [ρ = 10.371 Ω·cmil/ft Copper @ 20°C]";

  if (
    !cmil ||
    !Number.isFinite(systemVolts) || systemVolts <= 0 ||
    !Number.isFinite(oneWayFeet) || oneWayFeet <= 0 ||
    !Number.isFinite(currentAmps) || currentAmps < 0
  ) {
    return {
      ok: false,
      error: "ENTER POSITIVE VOLTAGE, ONE-WAY LENGTH (FT), CURRENT (A) & VALID AWG",
      circularMils: cmil,
      loopResistanceOhms: 0,
      voltageDrop: 0,
      loadVoltage: 0,
      dropPercent: 0,
      equation: eq,
      substituted: "AWAITING VALID WIRE DROP INPUTS"
    };
  }

  const loopResistanceOhms =
    (2 * oneWayFeet * COPPER_RESISTIVITY_OHM_CMIL_PER_FT) / cmil;
  const voltageDrop = currentAmps * loopResistanceOhms;
  const loadVoltage = Math.max(0, systemVolts - voltageDrop);
  const dropPercent = (voltageDrop / systemVolts) * 100;

  return {
    ok: true,
    circularMils: cmil,
    loopResistanceOhms,
    voltageDrop,
    loadVoltage,
    dropPercent,
    equation: eq,
    substituted: `R_2way = (2 × ${fmtScalar(oneWayFeet)} ft × 10.371) / ${cmil} cmil = ${loopResistanceOhms.toFixed(4)} Ω   |   V_drop = ${fmtScalar(currentAmps)} A × ${loopResistanceOhms.toFixed(4)} Ω = ${voltageDrop.toFixed(3)} V (${dropPercent.toFixed(2)}%)`
  };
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
    "SOLVES OHM'S LAW (ANY 2 OF V/I/R/P), PARALLEL RESISTORS & PURE-RESISTANCE 2-WAY DC COPPER WIRE DROP.",
    "PURE COPPER 20°C RESISTANCE FORMULA — VERIFY AMM FOR CIRCUIT LIMITS"
  );

  let mode: ElectricalMode = "ohms_law";

  const tabs = document.createElement("div");
  tabs.className = "mode-tabs mode-tabs-3";
  tabs.dataset.singleRow = "true";
  const ohmsTab = makeButton("mode-tab-btn active", "OHM'S LAW", () => {
    mode = "ohms_law";
    renderActiveMode();
  });
  const parTab = makeButton("mode-tab-btn", "PARALLEL R", () => {
    mode = "parallel_r";
    renderActiveMode();
  });
  const dropTab = makeButton("mode-tab-btn", "WIRE DROP", () => {
    mode = "wire_drop";
    renderActiveMode();
  });
  tabs.append(ohmsTab, parTab, dropTab);

  const formHost = document.createElement("div");
  formHost.className = "tool-inputs-section";
  shell.inputsEl.append(tabs, formHost);

  const toNullableNum = (raw: string): number | null => {
    const parsed = parseElectricalValue(raw);
    if (parsed.state === "blank") return null;
    if (parsed.state === "invalid") return Number.NaN;
    return parsed.value;
  };

  const renderActiveMode = (): void => {
    ohmsTab.classList.toggle("active", mode === "ohms_law");
    parTab.classList.toggle("active", mode === "parallel_r");
    dropTab.classList.toggle("active", mode === "wire_drop");
    formHost.innerHTML = "";

    if (mode === "ohms_law") {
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
        label: "RESISTANCE R (OHMS Ω — K/M OK)",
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

      const recalcOhms = (): void => {
        const res = solveOhmsLaw({
          v: toNullableNum(vF.inputEl.value),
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
          primary: `${res.v.toFixed(2)} V  •  ${res.i.toFixed(3)} A`,
          secondary: [
            { label: "RESISTANCE (R)", value: `${res.r.toFixed(3)} Ω` },
            { label: "POWER (P)", value: `${res.p.toFixed(2)} W` }
          ]
        });
      };

      const chips = document.createElement("div");
      chips.className = "tool-chip-row";
      chips.append(
        makeButton("tool-chip-btn", "28V DC", () => { vF.inputEl.value = "28"; recalcOhms(); }),
        makeButton("tool-chip-btn", "115V AC", () => { vF.inputEl.value = "115"; recalcOhms(); }),
        makeButton("btn-secondary btn-xs", "CLEAR VALUES", () => {
          vF.inputEl.value = ""; iF.inputEl.value = ""; rF.inputEl.value = ""; pF.inputEl.value = "";
          recalcOhms();
        })
      );

      formHost.append(chips, grid1, grid2);
      for (const el of [vF.inputEl, iF.inputEl, rF.inputEl, pF.inputEl]) {
        el.addEventListener("input", recalcOhms);
      }
      recalcOhms();
      return;
    }

    if (mode === "parallel_r") {
      const grp = document.createElement("div");
      grp.className = "field-group";
      const lbl = document.createElement("label");
      lbl.htmlFor = "inp-elec-parallel";
      lbl.textContent = "PARALLEL RESISTORS IN OHMS (COMMA / SPACE SEPARATED, K/M OK)";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.inputMode = "text";
      inp.id = "inp-elec-parallel";
      inp.value = "100, 100, 50";
      inp.placeholder = "E.G., 120, 2.2K, 2.2K";
      inp.autocomplete = "off";
      inp.autocapitalize = "characters";
      inp.setAttribute("autocorrect", "off");
      inp.spellcheck = false;
      grp.append(lbl, inp);
      formHost.appendChild(grp);

      const recalcPar = (): void => {
        const tokens = inp.value.split(/[\s,;]+/).filter(Boolean);
        const nums = tokens.map((t) => {
          const p = parseElectricalValue(t);
          return p.state === "ok" ? p.value : Number.NaN;
        });
        const res = computeParallelResistance(nums);
        shell.setFormula(res.equation, res.substituted);
        shell.setOutput(
          res.ok
            ? { label: "EQUIVALENT RESISTANCE (R_EQ)", primary: `${res.equivalentOhms.toFixed(3)} Ω` }
            : { label: "PARALLEL EQUIVALENT RESISTANCE", primary: res.error ?? "ENTER ≥ 2 RESISTORS", warning: true }
        );
      };
      inp.addEventListener("input", recalcPar);
      recalcPar();
      return;
    }

    const row1 = document.createElement("div");
    row1.className = "tool-grid-2";
    const sysV = createLabeledNumberField({
      id: "inp-wire-v",
      label: "SYSTEM VOLTAGE (V DC)",
      initialValue: "28",
      textInputMode: true
    });
    const awgSel = createLabeledSelectField<string>({
      id: "sel-wire-awg",
      label: "COPPER WIRE GAUGE (AWG)",
      options: ORDERED_AWG_SPECS.map((spec) => ({
        value: spec.awg,
        label: spec.label
      })),
      initialValue: "20"
    });
    row1.append(sysV.wrapEl, awgSel.wrapEl);

    const row2 = document.createElement("div");
    row2.className = "tool-grid-2";
    const lenFt = createLabeledNumberField({
      id: "inp-wire-ft",
      label: "ONE-WAY WIRE LENGTH (FT)",
      initialValue: "25",
      textInputMode: true
    });
    const amps = createLabeledNumberField({
      id: "inp-wire-amps",
      label: "LOAD CURRENT (AMPS)",
      initialValue: "5",
      textInputMode: true
    });
    row2.append(lenFt.wrapEl, amps.wrapEl);
    formHost.append(row1, row2);

    const recalcWire = (): void => {
      const pV = parseElectricalValue(sysV.inputEl.value);
      const pFt = parseElectricalValue(lenFt.inputEl.value);
      const pA = parseElectricalValue(amps.inputEl.value);
      const res = computeTwoWayDcWireDrop({
        systemVolts: pV.state === "ok" ? pV.value : Number.NaN,
        oneWayFeet: pFt.state === "ok" ? pFt.value : Number.NaN,
        currentAmps: pA.state === "ok" ? pA.value : Number.NaN,
        awg: awgSel.selectEl.value
      });
      shell.setFormula(res.equation, res.substituted);
      if (!res.ok) {
        shell.setOutput({ label: "2-WAY DC WIRE DROP", primary: res.error ?? "CHECK INPUTS", warning: true });
        return;
      }
      shell.setOutput({
        label: "2-WAY DC LOOP VOLTAGE DROP",
        primary: `${res.voltageDrop.toFixed(3)} V DROP (${res.dropPercent.toFixed(2)}%)`,
        secondary: [
          { label: "VOLTAGE AT LOAD", value: `${res.loadVoltage.toFixed(2)} V` },
          { label: "2-WAY LOOP R", value: `${res.loopResistanceOhms.toFixed(4)} Ω` },
          { label: "WIRE AREA", value: `${res.circularMils} CMIL` }
        ]
      });
    };

    for (const el of [sysV.inputEl, lenFt.inputEl, amps.inputEl, awgSel.selectEl]) {
      el.addEventListener("input", recalcWire);
      el.addEventListener("change", recalcWire);
    }
    recalcWire();
  };

  renderActiveMode();
}
