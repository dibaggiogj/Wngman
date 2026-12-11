import {
  createFourPartToolShell,
  createLabeledNumberField,
  createLabeledSelectField
} from "../tool-shell";

export type TorqueMode = "set_wrench" | "check_applied";
export type TorqueUnit = "FT-LBS" | "IN-LBS" | "N·M";
export type TorqueLengthUnit = "IN" | "MM";

export interface TorqueCalcInput {
  readonly mode: TorqueMode;
  readonly torqueValue: number;
  readonly torqueUnit: TorqueUnit;
  readonly wrenchLengthL: number;
  readonly extensionLengthE: number;
  readonly lengthUnit: TorqueLengthUnit;
  readonly angleDeg: number;
}

export interface TorqueCalcResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly warning?: boolean;
  readonly extremeRatioWarning?: string;
  readonly outputTorque: number;
  readonly effectiveLength: number;
  readonly cosTheta: number;
  readonly ratioFactor: number;
  readonly equivalents: {
    readonly ftLbs: number;
    readonly inLbs: number;
    readonly nm: number;
  };
  readonly equation: string;
  readonly substituted: string;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function convertTorqueToFtLbs(val: number, unit: TorqueUnit): number {
  if (unit === "FT-LBS") return val;
  if (unit === "IN-LBS") return val / 12;
  return val / 1.35581795;
}

export function computeTorqueExtension(input: TorqueCalcInput): TorqueCalcResult {
  const {
    mode,
    torqueValue,
    torqueUnit,
    wrenchLengthL: L,
    extensionLengthE: E,
    lengthUnit,
    angleDeg
  } = input;

  const eq =
    mode === "set_wrench"
      ? "Tw = Ta × L / (L + E × cos(θ))   [FAA AC 43.13-1B]"
      : "Ta = Tw × (L + E × cos(θ)) / L   [FAA AC 43.13-1B]";

  if (!Number.isFinite(torqueValue) || torqueValue <= 0) {
    return {
      ok: false,
      error: "ENTER A POSITIVE TORQUE VALUE",
      outputTorque: 0,
      effectiveLength: 0,
      cosTheta: 1,
      ratioFactor: 0,
      equivalents: { ftLbs: 0, inLbs: 0, nm: 0 },
      equation: eq,
      substituted: "AWAITING POSITIVE TORQUE INPUT"
    };
  }

  if (!Number.isFinite(L) || L <= 0) {
    return {
      ok: false,
      error: "WRENCH DRIVE-TO-GRIP LENGTH L MUST BE GREATER THAN 0",
      outputTorque: 0,
      effectiveLength: 0,
      cosTheta: 1,
      ratioFactor: 0,
      equivalents: { ftLbs: 0, inLbs: 0, nm: 0 },
      equation: eq,
      substituted: "L MUST BE > 0"
    };
  }

  if (!Number.isFinite(E) || E < 0) {
    return {
      ok: false,
      error: "ADAPTER / CROWFOOT LENGTH E CANNOT BE NEGATIVE",
      outputTorque: 0,
      effectiveLength: 0,
      cosTheta: 1,
      ratioFactor: 0,
      equivalents: { ftLbs: 0, inLbs: 0, nm: 0 },
      equation: eq,
      substituted: "E MUST BE ≥ 0"
    };
  }

  if (!Number.isFinite(angleDeg) || angleDeg < 0 || angleDeg > 180) {
    return {
      ok: false,
      error: "OFFSET ANGLE θ MUST BE BETWEEN 0° AND 180°",
      outputTorque: 0,
      effectiveLength: 0,
      cosTheta: 1,
      ratioFactor: 0,
      equivalents: { ftLbs: 0, inLbs: 0, nm: 0 },
      equation: eq,
      substituted: "ENTER θ IN RANGE 0°..180°"
    };
  }

  const rad = (angleDeg * Math.PI) / 180;
  const cosTheta = Math.abs(angleDeg - 90) < 1e-9 ? 0 : Math.cos(rad);
  const effectiveLength = L + E * cosTheta;

  if (effectiveLength <= 1e-6) {
    return {
      ok: false,
      error:
        "UNSAFE GEOMETRY (L + E·COS(θ) ≤ 0) — AT 180°, WRENCH LENGTH L MUST EXCEED EXTENSION E",
      outputTorque: 0,
      effectiveLength,
      cosTheta,
      ratioFactor: 0,
      equivalents: { ftLbs: 0, inLbs: 0, nm: 0 },
      equation: eq,
      substituted: `L + E × cos(${angleDeg}°) = ${L.toFixed(2)} + ${E.toFixed(2)} × (${cosTheta.toFixed(4)}) = ${effectiveLength.toFixed(3)} ${lengthUnit} (≤ 0 BLOCKED)`
    };
  }

  const ratioFactor =
    mode === "set_wrench" ? L / effectiveLength : effectiveLength / L;
  const outputTorque = torqueValue * ratioFactor;
  const ftLbs = convertTorqueToFtLbs(outputTorque, torqueUnit);
  const isExtremeRatio = ratioFactor > 2 || ratioFactor < 0.5;
  const extremeRatioWarning = isExtremeRatio
    ? `EXTREME LEVER RATIO (${ratioFactor.toFixed(2)}×) — VERIFY WRENCH RANGE & ADAPTER GEOMETRY`
    : undefined;

  const substituted =
    mode === "set_wrench"
      ? `Tw = ${torqueValue.toFixed(2)} × ${L.toFixed(2)} / (${L.toFixed(2)} + ${E.toFixed(2)} × cos(${angleDeg}° [${cosTheta.toFixed(4)}])) = ${outputTorque.toFixed(2)} ${torqueUnit}`
      : `Ta = ${torqueValue.toFixed(2)} × (${L.toFixed(2)} + ${E.toFixed(2)} × cos(${angleDeg}° [${cosTheta.toFixed(4)}])) / ${L.toFixed(2)} = ${outputTorque.toFixed(2)} ${torqueUnit}`;

  return {
    ok: true,
    ...(isExtremeRatio
      ? { warning: true, extremeRatioWarning }
      : {}),
    outputTorque,
    effectiveLength,
    cosTheta,
    ratioFactor,
    equivalents: {
      ftLbs,
      inLbs: ftLbs * 12,
      nm: ftLbs * 1.35581795
    },
    equation: eq,
    substituted
  };
}

function createTorqueDiagramSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 416 112");
  svg.setAttribute("aria-label", "TORQUE WRENCH L, E, AND ANGLE THETA DIAGRAM");

  svg.innerHTML = `
    <line x1="36" y1="62" x2="226" y2="62" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>
    <rect x="28" y="54" width="34" height="16" rx="4" fill="var(--accent)" />
    <circle cx="226" cy="62" r="8" fill="var(--surface)" stroke="var(--accent)" stroke-width="3"/>
    <line x1="226" y1="62" x2="318" y2="62" stroke="var(--text-muted)" stroke-width="1.6" stroke-dasharray="4 3"/>
    <line x1="226" y1="62" x2="306" y2="30" stroke="var(--accent)" stroke-width="4" stroke-linecap="round"/>
    <circle cx="306" cy="30" r="7" fill="var(--accent)"/>
    <path d="M 262 62 A 36 36 0 0 0 259 49" fill="none" stroke="var(--accent)" stroke-width="2"/>
    <text x="271" y="55" fill="var(--accent)" font-size="12" font-weight="900">θ</text>
    <line x1="45" y1="88" x2="226" y2="88" stroke="var(--text-muted)" stroke-width="1.5"/>
    <line x1="45" y1="82" x2="45" y2="94" stroke="var(--text-muted)" stroke-width="1.5"/>
    <line x1="226" y1="82" x2="226" y2="94" stroke="var(--text-muted)" stroke-width="1.5"/>
    <text x="135" y="103" text-anchor="middle" fill="currentColor" font-size="11" font-weight="900">L (GRIP TO DRIVE)</text>
    <text x="268" y="21" text-anchor="middle" fill="var(--accent)" font-size="11" font-weight="900">E (ADAPTER)</text>
    <text x="322" y="34" fill="currentColor" font-size="10" font-weight="800">FASTENER</text>
  `;
  return svg;
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "CALCULATES TORQUE WRENCH DIAL SETTING (OR APPLIED FASTENER TORQUE) WHEN USING A CROWFOOT OR OFFSET ADAPTER."
  );

  let mode: TorqueMode = "set_wrench";

  // Mode selector
  const modeTabs = document.createElement("div");
  modeTabs.className = "mode-tabs";
  const setModeBtn = document.createElement("button");
  setModeBtn.type = "button";
  setModeBtn.className = "mode-tab-btn active";
  setModeBtn.textContent = "SET WRENCH (Tw)";
  const checkModeBtn = document.createElement("button");
  checkModeBtn.type = "button";
  checkModeBtn.className = "mode-tab-btn";
  checkModeBtn.textContent = "APPLIED CHECK (Ta)";
  modeTabs.append(setModeBtn, checkModeBtn);

  // Crisp inline SVG diagram marking L, E, and θ
  const diagramBox = document.createElement("div");
  diagramBox.className = "tool-svg-diagram";
  diagramBox.appendChild(createTorqueDiagramSvg());

  const torqueRow = document.createElement("div");
  torqueRow.className = "tool-grid-2";
  const torqueField = createLabeledNumberField({
    id: "inp-tool-torque-val",
    label: "TARGET FASTENER TORQUE (Ta)",
    initialValue: "100",
    min: "0"
  });
  const torqueValLabel = torqueField.wrapEl.querySelector("label")!;
  const torqueUnitField = createLabeledSelectField<TorqueUnit>({
    id: "sel-tool-torque-unit",
    label: "TORQUE UNIT",
    options: [
      { value: "IN-LBS", label: "IN-LBS" },
      { value: "FT-LBS", label: "FT-LBS" },
      { value: "N·M", label: "N·M" }
    ],
    initialValue: "IN-LBS"
  });
  torqueRow.append(torqueField.wrapEl, torqueUnitField.wrapEl);

  const lenRow = document.createElement("div");
  lenRow.className = "tool-grid-2";
  const lField = createLabeledNumberField({
    id: "inp-tool-torque-l",
    label: "WRENCH LENGTH L (DRIVE TO GRIP)",
    initialValue: "10",
    min: "0"
  });
  const eField = createLabeledNumberField({
    id: "inp-tool-torque-e",
    label: "ADAPTER LENGTH E (DRIVE TO FASTENER)",
    initialValue: "2",
    min: "0"
  });
  lenRow.append(lField.wrapEl, eField.wrapEl);

  const angleAndUnitRow = document.createElement("div");
  angleAndUnitRow.className = "tool-grid-2";
  const angleField = createLabeledNumberField({
    id: "inp-tool-torque-angle",
    label: "ADAPTER ANGLE θ (0° STRAIGHT, 90°, 180° BACK)",
    initialValue: "0",
    min: "0"
  });
  const lenUnitField = createLabeledSelectField<TorqueLengthUnit>({
    id: "sel-tool-torque-len-unit",
    label: "LENGTH UNIT (L & E)",
    options: [
      { value: "IN", label: "INCHES (IN)" },
      { value: "MM", label: "MILLIMETERS (MM)" }
    ],
    initialValue: "IN"
  });
  angleAndUnitRow.append(angleField.wrapEl, lenUnitField.wrapEl);

  // 0° / 90° / 180° quick chips
  const chipRow = document.createElement("div");
  chipRow.className = "tool-chip-row";
  const quickAngles = [0, 90, 180] as const;
  const chipBtns: HTMLButtonElement[] = [];

  for (const deg of quickAngles) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = deg === 0 ? "tool-chip-btn active" : "tool-chip-btn";
    chip.textContent = `${deg}°`;
    chip.setAttribute("aria-label", `SET ANGLE ${deg} DEGREES`);
    chip.addEventListener("click", () => {
      angleField.inputEl.value = String(deg);
      recalc();
    });
    chipBtns.push(chip);
    chipRow.appendChild(chip);
  }

  angleField.wrapEl.appendChild(chipRow);

  shell.inputsEl.append(
    modeTabs,
    diagramBox,
    torqueRow,
    lenRow,
    angleAndUnitRow
  );

  const recalc = (): void => {
    const torqueVal = Number.parseFloat(torqueField.inputEl.value);
    const L = Number.parseFloat(lField.inputEl.value);
    const E = Number.parseFloat(eField.inputEl.value);
    const angleDeg = Number.parseFloat(angleField.inputEl.value);
    const tUnit = torqueUnitField.selectEl.value as TorqueUnit;
    const lUnit = lenUnitField.selectEl.value as TorqueLengthUnit;

    quickAngles.forEach((deg, idx) => {
      chipBtns[idx]?.classList.toggle("active", Math.abs(angleDeg - deg) < 1e-6);
    });

    const res = computeTorqueExtension({
      mode,
      torqueValue: torqueVal,
      torqueUnit: tUnit,
      wrenchLengthL: L,
      extensionLengthE: E,
      lengthUnit: lUnit,
      angleDeg
    });

    shell.setFormula(res.equation, res.substituted);

    if (!res.ok) {
      shell.setOutput({
        label: "SAFETY / INPUT CHECK",
        primary: res.error ?? "CHECK INPUTS",
        warning: true
      });
      return;
    }

    shell.setOutput({
      label: res.extremeRatioWarning
        ? `${mode === "set_wrench" ? "SET WRENCH TO" : "APPLIED FASTENER TORQUE (Ta)"} • ${res.extremeRatioWarning}`
        : mode === "set_wrench"
          ? "SET WRENCH TO"
          : "APPLIED FASTENER TORQUE (Ta)",
      primary: `${res.outputTorque.toFixed(2)} ${tUnit}`,
      warning: Boolean(res.warning),
      secondary: [
        { label: "IN-LBS", value: `${res.equivalents.inLbs.toFixed(1)} IN-LBS` },
        { label: "FT-LBS", value: `${res.equivalents.ftLbs.toFixed(2)} FT-LBS` },
        { label: "N·M", value: `${res.equivalents.nm.toFixed(2)} N·M` },
        {
          label: "EFFECTIVE LEVER",
          value: `${res.effectiveLength.toFixed(2)} ${lUnit} (${res.ratioFactor.toFixed(2)}×)`
        }
      ]
    });
  };

  setModeBtn.addEventListener("click", () => {
    mode = "set_wrench";
    setModeBtn.classList.add("active");
    checkModeBtn.classList.remove("active");
    torqueValLabel.textContent = "TARGET FASTENER TORQUE (Ta)";
    recalc();
  });

  checkModeBtn.addEventListener("click", () => {
    mode = "check_applied";
    checkModeBtn.classList.add("active");
    setModeBtn.classList.remove("active");
    torqueValLabel.textContent = "WRENCH DIAL SETTING (Tw)";
    recalc();
  });

  for (const el of [
    torqueField.inputEl,
    lField.inputEl,
    eField.inputEl,
    angleField.inputEl,
    torqueUnitField.selectEl,
    lenUnitField.selectEl
  ]) {
    el.addEventListener("input", recalc);
    el.addEventListener("change", recalc);
  }

  recalc();
}
