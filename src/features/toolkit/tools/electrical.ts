import {
  createFourPartToolShell,
  createLabeledNumberField,
  createLabeledSelectField
} from "../tool-shell";

export type ElectricalMode = "ohms_law" | "parallel_r" | "wire_drop";

// Standard Copper Resistivity @ 20°C (68°F): 10.371 Ω·cmil/ft
export const COPPER_RESISTIVITY_OHM_CMIL_PER_FT = 10.371;

export const AWG_CIRCULAR_MILS: Readonly<Record<string, number>> = {
  "24": 404, "22": 642, "20": 1022, "18": 1624, "16": 2583, "14": 4107,
  "12": 6530, "10": 10380, "8": 16510, "6": 26240, "4": 41740, "2": 66360,
  "0": 105500, "00": 133100
};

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
      equation: "V = I × R   |   P = V × I = I² × R = V² / R",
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
    sub = `R = ${v} / ${i} = ${r.toFixed(3)} Ω   |   P = ${v} × ${i} = ${p.toFixed(2)} W`;
  } else if (hasV && hasR) {
    i = v / r;
    p = (v * v) / r;
    eq = "I = V / R   |   P = V² / R";
    sub = `I = ${v} / ${r} = ${i.toFixed(3)} A   |   P = ${v}² / ${r} = ${p.toFixed(2)} W`;
  } else if (hasV && hasP) {
    i = p / v;
    r = (v * v) / p;
    eq = "I = P / V   |   R = V² / P";
    sub = `I = ${p} / ${v} = ${i.toFixed(3)} A   |   R = ${v}² / ${p} = ${r.toFixed(3)} Ω`;
  } else if (hasI && hasR) {
    v = i * r;
    p = i * i * r;
    eq = "V = I × R   |   P = I² × R";
    sub = `V = ${i} × ${r} = ${v.toFixed(2)} V   |   P = ${i}² × ${r} = ${p.toFixed(2)} W`;
  } else if (hasI && hasP) {
    v = p / i;
    r = p / (i * i);
    eq = "V = P / I   |   R = P / I²";
    sub = `V = ${p} / ${i} = ${v.toFixed(2)} V   |   R = ${p} / ${i}² = ${r.toFixed(3)} Ω`;
  } else {
    v = Math.sqrt(p * r);
    i = Math.sqrt(p / r);
    eq = "V = √(P × R)   |   I = √(P / R)";
    sub = `V = √(${p} × ${r}) = ${v.toFixed(2)} V   |   I = √(${p} / ${r}) = ${i.toFixed(3)} A`;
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
  const valid = resistorsOhms.filter((r) => Number.isFinite(r) && r > 0);
  if (valid.length < 2) {
    return {
      ok: false,
      error: "ENTER AT LEAST 2 POSITIVE RESISTOR VALUES (Ω)",
      equivalentOhms: 0,
      equation: "R_eq = 1 / (1/R₁ + 1/R₂ + …)",
      substituted: "AWAITING ≥ 2 POSITIVE RESISTORS"
    };
  }
  const eqOhms = 1 / valid.reduce((acc, r) => acc + 1 / r, 0);
  const terms = valid.map((r) => `1/${r}`).join(" + ");
  return {
    ok: true,
    equivalentOhms: eqOhms,
    equation: "R_eq = 1 / (1/R₁ + 1/R₂ + …)",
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
    substituted: `R_2way = (2 × ${oneWayFeet} ft × 10.371) / ${cmil} cmil = ${loopResistanceOhms.toFixed(4)} Ω   |   V_drop = ${currentAmps} A × ${loopResistanceOhms.toFixed(4)} Ω = ${voltageDrop.toFixed(3)} V (${dropPercent.toFixed(2)}%)`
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

  const renderActiveMode = (): void => {
    ohmsTab.classList.toggle("active", mode === "ohms_law");
    parTab.classList.toggle("active", mode === "parallel_r");
    dropTab.classList.toggle("active", mode === "wire_drop");
    formHost.innerHTML = "";

    if (mode === "ohms_law") {
      const grid1 = document.createElement("div");
      grid1.className = "tool-grid-2";
      const vF = createLabeledNumberField({
        id: "inp-elec-v", label: "VOLTAGE V (VOLTS)", initialValue: "28", placeholder: "LEAVE BLANK TO SOLVE"
      });
      const iF = createLabeledNumberField({
        id: "inp-elec-i", label: "CURRENT I (AMPS)", initialValue: "5", placeholder: "LEAVE BLANK TO SOLVE"
      });
      grid1.append(vF.wrapEl, iF.wrapEl);

      const grid2 = document.createElement("div");
      grid2.className = "tool-grid-2";
      const rF = createLabeledNumberField({
        id: "inp-elec-r", label: "RESISTANCE R (OHMS Ω)", initialValue: "", placeholder: "LEAVE BLANK TO SOLVE"
      });
      const pF = createLabeledNumberField({
        id: "inp-elec-p", label: "POWER P (WATTS)", initialValue: "", placeholder: "LEAVE BLANK TO SOLVE"
      });
      grid2.append(rF.wrapEl, pF.wrapEl);

      const recalcOhms = (): void => {
        const parseOpt = (raw: string): number | null => {
          if (!raw.trim()) return null;
          const n = Number.parseFloat(raw);
          return Number.isFinite(n) ? n : null;
        };
        const res = solveOhmsLaw({
          v: parseOpt(vF.inputEl.value),
          i: parseOpt(iF.inputEl.value),
          r: parseOpt(rF.inputEl.value),
          p: parseOpt(pF.inputEl.value)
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
      lbl.textContent = "PARALLEL RESISTORS IN OHMS (COMMA OR SPACE SEPARATED)";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.id = "inp-elec-parallel";
      inp.value = "100, 100, 50";
      inp.placeholder = "E.G., 120, 240, 240";
      grp.append(lbl, inp);
      formHost.appendChild(grp);

      const recalcPar = (): void => {
        const nums = inp.value.split(/[\s,;]+/).filter(Boolean).map((t) => Number.parseFloat(t));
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
      id: "inp-wire-v", label: "SYSTEM VOLTAGE (V DC)", initialValue: "28"
    });
    const awgSel = createLabeledSelectField<string>({
      id: "sel-wire-awg",
      label: "COPPER WIRE GAUGE (AWG)",
      options: Object.keys(AWG_CIRCULAR_MILS).map((k) => ({
        value: k,
        label: `AWG ${k} (${AWG_CIRCULAR_MILS[k]} CMIL)`
      })),
      initialValue: "20"
    });
    row1.append(sysV.wrapEl, awgSel.wrapEl);

    const row2 = document.createElement("div");
    row2.className = "tool-grid-2";
    const lenFt = createLabeledNumberField({
      id: "inp-wire-ft", label: "ONE-WAY WIRE LENGTH (FT)", initialValue: "25"
    });
    const amps = createLabeledNumberField({
      id: "inp-wire-amps", label: "LOAD CURRENT (AMPS)", initialValue: "5"
    });
    row2.append(lenFt.wrapEl, amps.wrapEl);
    formHost.append(row1, row2);

    const recalcWire = (): void => {
      const res = computeTwoWayDcWireDrop({
        systemVolts: Number.parseFloat(sysV.inputEl.value),
        oneWayFeet: Number.parseFloat(lenFt.inputEl.value),
        currentAmps: Number.parseFloat(amps.inputEl.value),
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
