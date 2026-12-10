import {
  createFourPartToolShell,
  createLabeledNumberField,
  createLabeledSelectField,
  parseStrictToolDecimal
} from "../tool-shell";

export type MixCalcMode = "target_total" | "given_part_a";
export type MixWeightUnit = "g" | "oz";

export interface MixRatioInput {
  readonly mode: MixCalcMode;
  readonly ratioA: number;
  readonly ratioB: number;
  readonly inputWeight: number;
  readonly unit: MixWeightUnit;
}

export interface MixRatioResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly partAWeight: number;
  readonly partBWeight: number;
  readonly totalWeight: number;
  readonly cumulativeScaleTarget: number;
  readonly actionReadout: string;
  readonly equation: string;
  readonly substituted: string;
}

export const COMMON_MIX_PRESETS: readonly {
  readonly label: string;
  readonly a: number;
  readonly b: number;
}[] = [
  { label: "100:10", a: 100, b: 10 },
  { label: "100:12", a: 100, b: 12 },
  { label: "1:1", a: 1, b: 1 },
  { label: "2:1", a: 2, b: 1 },
  { label: "4:1", a: 4, b: 1 },
  { label: "10:1", a: 10, b: 1 }
];

function formatActionPartWeight(weight: number, unit: MixWeightUnit): string {
  if (weight < 0.5) return weight.toFixed(3);
  if (unit === "oz" || weight < 10) return weight.toFixed(2);
  return weight.toFixed(1);
}

export function computeMixRatioWeights(input: MixRatioInput): MixRatioResult {
  const { mode, ratioA, ratioB, inputWeight, unit } = input;
  const eq =
    mode === "target_total"
      ? "W_A = W_total × A / (A + B)   |   W_B = W_total × B / (A + B)"
      : "W_B = W_A × (B / A)   |   W_total = W_A + W_B";

  if (
    !Number.isFinite(ratioA) ||
    ratioA <= 0 ||
    !Number.isFinite(ratioB) ||
    ratioB <= 0
  ) {
    return {
      ok: false,
      error: "PART A AND PART B RATIO PARTS MUST BOTH BE GREATER THAN 0",
      partAWeight: 0,
      partBWeight: 0,
      totalWeight: 0,
      cumulativeScaleTarget: 0,
      actionReadout: "",
      equation: eq,
      substituted: "ENTER POSITIVE A : B RATIO PARTS"
    };
  }

  if (!Number.isFinite(inputWeight) || inputWeight <= 0) {
    return {
      ok: false,
      error: "ENTER A POSITIVE WEIGHT VALUE",
      partAWeight: 0,
      partBWeight: 0,
      totalWeight: 0,
      cumulativeScaleTarget: 0,
      actionReadout: "",
      equation: eq,
      substituted: "AWAITING POSITIVE WEIGHT INPUT"
    };
  }

  let partAWeight: number;
  let partBWeight: number;
  let totalWeight: number;
  let substituted: string;

  if (mode === "target_total") {
    const sum = ratioA + ratioB;
    totalWeight = inputWeight;
    partAWeight = (totalWeight * ratioA) / sum;
    partBWeight = (totalWeight * ratioB) / sum;
    const fmtIn = formatActionPartWeight(totalWeight, unit);
    const fmtA = formatActionPartWeight(partAWeight, unit);
    const fmtB = formatActionPartWeight(partBWeight, unit);
    substituted = `W_A = ${fmtIn}${unit} × ${ratioA} / (${ratioA} + ${ratioB}) = ${fmtA}${unit}   |   W_B = ${fmtIn}${unit} × ${ratioB} / ${sum} = ${fmtB}${unit}`;
  } else {
    partAWeight = inputWeight;
    partBWeight = partAWeight * (ratioB / ratioA);
    totalWeight = partAWeight + partBWeight;
    const fmtA = formatActionPartWeight(partAWeight, unit);
    const fmtB = formatActionPartWeight(partBWeight, unit);
    const fmtTot = formatActionPartWeight(totalWeight, unit);
    substituted = `W_B = ${fmtA}${unit} × (${ratioB} / ${ratioA}) = ${fmtB}${unit}   |   W_total = ${fmtA}${unit} + ${fmtB}${unit} = ${fmtTot}${unit}`;
  }

  const actionReadout = `WEIGH ${formatActionPartWeight(partAWeight, unit)}${unit} PART A + ${formatActionPartWeight(partBWeight, unit)}${unit} PART B`;

  return {
    ok: true,
    partAWeight,
    partBWeight,
    totalWeight,
    cumulativeScaleTarget: totalWeight,
    actionReadout,
    equation: eq,
    substituted
  };
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "CALCULATES EXACT PART A BASE & PART B ACCELERATOR WEIGHTS FOR TWO-PART SEALANT, PAINT & POTTING COMPOUNDS.",
    "BY WEIGHT ONLY — VERIFY PRODUCT TDS"
  );

  let mode: MixCalcMode = "target_total";

  const modeTabs = document.createElement("div");
  modeTabs.className = "mode-tabs";
  const totalModeBtn = document.createElement("button");
  totalModeBtn.type = "button";
  totalModeBtn.className = "mode-tab-btn active";
  totalModeBtn.textContent = "TARGET TOTAL WEIGHT";
  const partAModeBtn = document.createElement("button");
  partAModeBtn.type = "button";
  partAModeBtn.className = "mode-tab-btn";
  partAModeBtn.textContent = "GIVEN PART A → ADD PART B";
  modeTabs.append(totalModeBtn, partAModeBtn);

  const presetChips = document.createElement("div");
  presetChips.className = "tool-chip-row";
  const presetBtns: HTMLButtonElement[] = [];

  const ratioRow = document.createElement("div");
  ratioRow.className = "tool-grid-2";
  const ratioAField = createLabeledNumberField({
    id: "inp-tool-mix-a",
    label: "PART A RATIO (BASE BY WEIGHT)",
    initialValue: "100",
    min: "0"
  });
  const ratioBField = createLabeledNumberField({
    id: "inp-tool-mix-b",
    label: "PART B RATIO (CURING AGENT BY WEIGHT)",
    initialValue: "10",
    min: "0"
  });
  ratioRow.append(ratioAField.wrapEl, ratioBField.wrapEl);

  for (const preset of COMMON_MIX_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      preset.a === 100 && preset.b === 10
        ? "tool-chip-btn active"
        : "tool-chip-btn";
    btn.textContent = preset.label;
    btn.addEventListener("click", () => {
      ratioAField.inputEl.value = String(preset.a);
      ratioBField.inputEl.value = String(preset.b);
      recalc();
    });
    presetBtns.push(btn);
    presetChips.appendChild(btn);
  }

  const weightRow = document.createElement("div");
  weightRow.className = "tool-grid-2";
  const weightField = createLabeledNumberField({
    id: "inp-tool-mix-weight",
    label: "TARGET TOTAL MIX WEIGHT",
    initialValue: "55",
    min: "0"
  });
  const weightLabelEl = weightField.wrapEl.querySelector("label")!;
  const unitField = createLabeledSelectField<MixWeightUnit>({
    id: "sel-tool-mix-unit",
    label: "SCALE WEIGHT UNIT",
    options: [
      { value: "g", label: "GRAMS (g)" },
      { value: "oz", label: "OUNCES (oz)" }
    ],
    initialValue: "g"
  });
  weightRow.append(weightField.wrapEl, unitField.wrapEl);

  shell.inputsEl.append(modeTabs, presetChips, ratioRow, weightRow);

  const recalc = (): void => {
    const rA = parseStrictToolDecimal(ratioAField.inputEl.value);
    const rB = parseStrictToolDecimal(ratioBField.inputEl.value);
    const w = parseStrictToolDecimal(weightField.inputEl.value);
    const u = unitField.selectEl.value as MixWeightUnit;

    COMMON_MIX_PRESETS.forEach((p, idx) => {
      presetBtns[idx]?.classList.toggle(
        "active",
        Math.abs(rA - p.a) < 1e-6 && Math.abs(rB - p.b) < 1e-6
      );
    });

    const res = computeMixRatioWeights({
      mode,
      ratioA: rA,
      ratioB: rB,
      inputWeight: w,
      unit: u
    });

    shell.setFormula(res.equation, res.substituted);

    if (!res.ok) {
      shell.setOutput({
        label: "MIX WEIGHT ACTION",
        primary: res.error ?? "CHECK RATIO & WEIGHT INPUTS",
        warning: true
      });
      return;
    }

    shell.setOutput({
      label: `MIX RATIO ${rA}:${rB} BY WEIGHT`,
      primary: res.actionReadout,
      secondary: [
        {
          label: "PART A (BASE)",
          value: `${formatActionPartWeight(res.partAWeight, u)} ${u}`
        },
        {
          label: "PART B (ADD)",
          value: `${formatActionPartWeight(res.partBWeight, u)} ${u}`
        },
        {
          label: "CUMULATIVE SCALE (A+B)",
          value: `${formatActionPartWeight(res.totalWeight, u)} ${u}`
        }
      ]
    });
  };

  totalModeBtn.addEventListener("click", () => {
    mode = "target_total";
    totalModeBtn.classList.add("active");
    partAModeBtn.classList.remove("active");
    weightLabelEl.textContent = "TARGET TOTAL MIX WEIGHT";
    recalc();
  });

  partAModeBtn.addEventListener("click", () => {
    mode = "given_part_a";
    partAModeBtn.classList.add("active");
    totalModeBtn.classList.remove("active");
    weightLabelEl.textContent = "POURED PART A WEIGHT IN CUP";
    recalc();
  });

  for (const el of [
    ratioAField.inputEl,
    ratioBField.inputEl,
    weightField.inputEl,
    unitField.selectEl
  ]) {
    el.addEventListener("input", recalc);
    el.addEventListener("change", recalc);
  }

  recalc();
}
