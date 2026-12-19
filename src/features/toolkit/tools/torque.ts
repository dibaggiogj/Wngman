import {
  ensureToolPresetsLoaded,
  getToolPresetsSnapshot,
  saveTorqueLastState,
  type TorquePreset
} from "@entities/toolkit/presets";
import {
  createFourPartToolShell,
  createSegmentedPillBar,
  createUnifiedPresetBar,
  mkBtn,
  mkEl,
  mkRow,
  numFld,
  pairEls,
  parseStrictToolDecimal,
  selFld,
  setBtnActive,
  svgEl,
  svgLine
} from "../tool-shell";
import type { ModalHandle } from "@shared/ui/toast-modal";
import { formatLeadingZero } from "./calc-math";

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

function convertTorqueToFtLbs(val: number, unit: TorqueUnit): number {
  if (unit === "FT-LBS") return val;
  return unit === "IN-LBS" ? val / 12 : val / 1.35581795;
}

function failTorque(
  eq: string,
  error: string,
  substituted: string,
  effectiveLength = 0,
  cosTheta = 1
): TorqueCalcResult {
  return {
    ok: false,
    error,
    outputTorque: 0,
    effectiveLength,
    cosTheta,
    ratioFactor: 0,
    equivalents: { ftLbs: 0, inLbs: 0, nm: 0 },
    equation: eq,
    substituted
  };
}

const TORQUE_UNITS_OPTS = (["IN-LBS", "FT-LBS", "N·M"] as const).map((v) => ({
  value: v,
  label: v
}));
const torqueLbl = (m: TorqueMode): string =>
  m === "set_wrench" ? "TARGET TORQUE (TA)" : "WRENCH DIAL (TW)";

const torqueEq = (mode: TorqueMode): string =>
  mode === "set_wrench"
    ? "Tw = Ta \u00d7 L / (L + E \u00d7 cos(\u03b8))   [FAA AC 43.13-1B]"
    : "Ta = Tw \u00d7 (L + E \u00d7 cos(\u03b8)) / L   [FAA AC 43.13-1B]";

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
  const eq = torqueEq(mode);

  if (!Number.isFinite(torqueValue) || torqueValue <= 0)
    return failTorque(eq, "ENTER POSITIVE TORQUE", "TORQUE > 0");
  if (!Number.isFinite(L) || L <= 0) return failTorque(eq, "WRENCH LENGTH L MUST BE > 0", "L > 0");
  if (!Number.isFinite(E) || E < 0)
    return failTorque(eq, "ADAPTER LENGTH E CANNOT BE NEGATIVE", "E \u2265 0");
  if (!Number.isFinite(angleDeg) || angleDeg < 0 || angleDeg > 180)
    return failTorque(
      eq,
      "ANGLE \u03b8 MUST BE 0\u00b0\u2013180\u00b0",
      "0\u00b0..\u200b180\u00b0"
    );

  const rad = (angleDeg * Math.PI) / 180;
  const cosTheta = Math.abs(angleDeg - 90) < 1e-9 ? 0 : Math.cos(rad);
  const effectiveLength = L + E * cosTheta;

  if (effectiveLength <= 1e-6) {
    return failTorque(
      eq,
      "UNSAFE 180\u00b0 GEOMETRY \u2014 L MUST EXCEED EXTENSION E",
      `L + E \u00d7 cos(${angleDeg}\u00b0) = ${effectiveLength.toFixed(3)} ${lengthUnit} \u2264 0`,
      effectiveLength,
      cosTheta
    );
  }

  const ratioFactor = mode === "set_wrench" ? L / effectiveLength : effectiveLength / L;
  const outputTorque = torqueValue * ratioFactor;
  const ftLbs = convertTorqueToFtLbs(outputTorque, torqueUnit);
  const isExtremeRatio = ratioFactor > 2 || ratioFactor < 0.5;
  const extremeRatioWarning = isExtremeRatio
    ? `EXTREME LEVER RATIO (${ratioFactor.toFixed(2)}\u00d7)`
    : undefined;
  const lever = `(${L.toFixed(2)} + ${E.toFixed(2)} \u00d7 cos(${angleDeg}\u00b0))`;
  const substituted =
    mode === "set_wrench"
      ? `Tw = ${torqueValue.toFixed(2)} \u00d7 ${L.toFixed(2)} / ${lever} = ${outputTorque.toFixed(2)} ${torqueUnit}`
      : `Ta = ${torqueValue.toFixed(2)} \u00d7 ${lever} / ${L.toFixed(2)} = ${outputTorque.toFixed(2)} ${torqueUnit}`;

  return {
    ok: true,
    ...(isExtremeRatio ? { warning: true, extremeRatioWarning } : {}),
    outputTorque,
    effectiveLength,
    cosTheta,
    ratioFactor,
    equivalents: { ftLbs, inLbs: ftLbs * 12, nm: ftLbs * 1.35581795 },
    equation: eq,
    substituted
  };
}

const sText = (
  x: string | number,
  y: string | number,
  fill: string,
  sz: string,
  wt: string,
  txt: string,
  anchor?: string
) =>
  svgEl(
    "text",
    {
      x: String(x),
      y: String(y),
      fill,
      "font-size": sz,
      "font-weight": wt,
      ...(anchor ? { "text-anchor": anchor } : {})
    },
    txt
  );

function renderTorqueDiagramSvg(svg: SVGSVGElement, angleDeg: number): void {
  svg.replaceChildren();
  const deg = Number.isFinite(angleDeg) ? Math.max(0, Math.min(180, angleDeg)) : 0;
  const rad = (deg * Math.PI) / 180;
  const [px, py, armR] = [226, 70, 52];
  const [ex, ey] = [px + armR * Math.cos(rad), py - armR * Math.sin(rad)];

  const [acc, mut] = ["var(--accent)", "var(--text-muted)"];
  const beam = svgLine(36, py, px, py, "currentColor", "6");
  beam.setAttribute("stroke-linecap", "round");
  const arm = svgLine(px, py, ex, ey, acc, "4");
  arm.setAttribute("stroke-linecap", "round");
  svg.append(
    beam,
    svgEl("rect", { x: "28", y: String(py - 8), width: "34", height: "16", rx: "4", fill: acc }),
    svgLine(px, py, 312, py, mut, "1.5", "4 3"),
    svgEl("circle", {
      cx: String(px),
      cy: String(py),
      r: "7.5",
      fill: "var(--surface)",
      stroke: acc,
      "stroke-width": "3"
    }),
    arm,
    svgEl("circle", { cx: ex.toFixed(1), cy: ey.toFixed(1), r: "6.5", fill: acc })
  );

  if (deg >= 4) {
    const arcR = 24;
    svg.append(
      svgEl("path", {
        d: `M ${px + arcR} ${py} A ${arcR} ${arcR} 0 0 0 ${(px + arcR * Math.cos(rad)).toFixed(1)} ${(py - arcR * Math.sin(rad)).toFixed(1)}`,
        fill: "none",
        stroke: acc,
        "stroke-width": "1.8"
      }),
      sText(
        (px + (arcR + 11) * Math.cos(rad / 2)).toFixed(1),
        (py - (arcR + 8) * Math.sin(rad / 2) + 3).toFixed(1),
        acc,
        "11",
        "900",
        "\u03b8"
      )
    );
  }

  // L dimension callout + labels (FASTENER strictly last <text> node)
  svg.append(
    svgLine(45, 92, px, 92, mut, "1.4"),
    svgLine(45, 87, 45, 97, mut, "1.4"),
    svgLine(px, 87, px, 97, mut, "1.4"),
    sText(135, 106, "currentColor", "10.5", "900", "L (GRIP TO DRIVE)", "middle"),
    sText(
      306,
      18,
      acc,
      "10.5",
      "900",
      `E (ADAPTER \u2022 ${formatLeadingZero(deg, 1)}\u00b0)`,
      "middle"
    ),
    sText(
      deg > 120 ? (ex - 10).toFixed(1) : (ex + 11).toFixed(1),
      Math.max(14, Math.min(82, ey + 4)).toFixed(1),
      "currentColor",
      "10",
      "800",
      "FASTENER",
      deg > 120 ? "end" : "start"
    )
  );
}

export function renderTool(bodyEl: HTMLElement, handle?: ModalHandle): () => void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "collapsed" });

  const initLast = getToolPresetsSnapshot().torqueLast;
  let mode: TorqueMode = initLast?.mode ?? "set_wrench";
  let lengthUnit: TorqueLengthUnit = initLast?.lengthUnit ?? "IN";
  let activePresetId = initLast?.activePresetId ?? "";

  const torqueField = numFld("inp-tool-torque-val", torqueLbl(mode), "E.G. 100");
  const torqueUnitField = selFld<TorqueUnit>(
    "sel-tool-torque-unit",
    "TORQUE UNIT",
    TORQUE_UNITS_OPTS,
    initLast?.torqueUnit ?? "IN-LBS"
  );
  const row1 = pairEls("tool-pair-65-35", torqueField.wrapEl, torqueUnitField.wrapEl);

  const lField = numFld(
    "inp-tool-torque-l",
    "WRENCH LENGTH L (GRIP TO DRIVE)",
    "E.G. 10",
    initLast?.lengthL ?? ""
  );
  const eField = numFld("inp-tool-torque-e", "ADAPTER LENGTH E", "E.G. 2");

  const btnIn = mkBtn(
    "tool-chip-btn torque-len-btn",
    "IN",
    () => {
      lengthUnit = "IN";
      persistWrench();
      recalc();
    },
    "btn-torque-unit-in"
  );
  const btnMm = mkBtn(
    "tool-chip-btn torque-len-btn",
    "MM",
    () => {
      lengthUnit = "MM";
      persistWrench();
      recalc();
    },
    "btn-torque-unit-mm"
  );
  const lenHead = mkRow(
    "tool-head-row",
    mkEl("label", undefined, "WRENCH & ADAPTER LENGTHS"),
    pairEls("torque-len-toggle", btnIn, btnMm)
  );
  const row2 = pairEls("tool-pair-2", lField.wrapEl, eField.wrapEl);

  const angleLbl = mkEl("label", undefined, "ADAPTER ANGLE \u03b8");
  angleLbl.htmlFor = "inp-tool-torque-angle";
  const angleInp = numFld("inp-tool-torque-angle", "", "E.G. 0", "0").inputEl;
  const angleRow = pairEls("torque-angle-row", angleInp);

  const quickAngles = [0, 90, 180] as const;
  const chipBtns = quickAngles.map((deg) => {
    const chip = mkBtn(
      "tool-chip-btn",
      `${deg}\u00b0`,
      () => {
        angleInp.value = String(deg);
        recalc();
      },
      undefined,
      `SET ANGLE ${deg} DEGREES`
    );
    angleRow.appendChild(chip);
    return chip;
  });
  const angleWrap = pairEls("field-group", angleLbl, angleRow);

  const persistWrench = (): void => {
    const lTrim = lField.inputEl.value.trim();
    void saveTorqueLastState({
      lengthUnit,
      torqueUnit: torqueUnitField.selectEl.value as TorqueUnit,
      mode,
      ...(lTrim ? { lengthL: lTrim } : {}),
      ...(activePresetId ? { activePresetId } : {})
    });
  };

  const presetBar = createUnifiedPresetBar({
    kind: "torque",
    modalTitle: "WRENCH PRESET",
    clearBtnId: "btn-torque-clear",
    headerHandle: handle,
    isActive: (p) => p.id === activePresetId,
    onSelect: (p) => {
      activePresetId = p.id;
      lField.inputEl.value = formatLeadingZero(p.lengthL, 4);
      lengthUnit = p.lengthUnit;
      if (p.torqueUnit) torqueUnitField.selectEl.value = p.torqueUnit;
      persistWrench();
      presetBar.refresh();
      recalc();
    },
    onDeleted: (deletedId) => {
      if (activePresetId === deletedId) {
        activePresetId = "";
        persistWrench();
      }
    },
    onClear: () => {
      torqueField.inputEl.value = "";
      eField.inputEl.value = "";
      angleInp.value = "0";
      recalc();
    },
    renderEditorFields: (host, existing) => {
      const fName = numFld(
        "inp-preset-torque-name",
        "WRENCH NAME / TOOL ID",
        "E.G. T000014",
        existing?.name ?? "",
        true,
        32
      );
      const fLen = numFld(
        "inp-preset-torque-l",
        "LENGTH L (GRIP TO DRIVE)",
        "E.G. 10",
        existing ? formatLeadingZero(existing.lengthL, 4) : lField.inputEl.value
      );
      const fLUnit = selFld<TorqueLengthUnit>(
        "sel-preset-torque-lunit",
        "L UNIT",
        [
          { value: "IN", label: "IN" },
          { value: "MM", label: "MM" }
        ],
        existing?.lengthUnit ?? lengthUnit
      );
      const fTUnit = selFld<string>(
        "sel-preset-torque-tunit",
        "DEFAULT TORQUE UNIT (OPTIONAL)",
        [{ value: "", label: "KEEP CURRENT" }, ...TORQUE_UNITS_OPTS],
        existing?.torqueUnit ?? torqueUnitField.selectEl.value
      );
      host.append(
        fName.wrapEl,
        pairEls("tool-pair-65-35", fLen.wrapEl, fLUnit.wrapEl),
        fTUnit.wrapEl
      );
      return (): Omit<TorquePreset, "id"> | { readonly error: string } => {
        const name = fName.inputEl.value.trim();
        const lenVal = parseStrictToolDecimal(fLen.inputEl.value);
        if (!name || !Number.isFinite(lenVal) || lenVal <= 0) {
          return { error: "ENTER WRENCH NAME & POSITIVE LENGTH L" };
        }
        const tu = fTUnit.selectEl.value as TorqueUnit | "";
        return {
          name,
          lengthL: lenVal,
          lengthUnit: fLUnit.selectEl.value as TorqueLengthUnit,
          ...(tu ? { torqueUnit: tu } : {})
        };
      };
    }
  });

  const modeSeg = createSegmentedPillBar<TorqueMode>(
    [
      { value: "set_wrench", label: "SET WRENCH (TW)", id: "btn-torque-mode-set" },
      { value: "check_applied", label: "APPLIED CHECK (TA)", id: "btn-torque-mode-check" }
    ],
    mode,
    (next) => {
      mode = next;
      torqueField.labelEl.textContent = torqueLbl(mode);
      persistWrench();
      recalc();
    }
  );

  const svg = svgEl("svg", {
    id: "torque-svg-diagram",
    viewBox: "0 0 416 112",
    role: "img",
    "aria-label": "TORQUE WRENCH L, E, AND ANGLE THETA DIAGRAM"
  });

  shell.topTabsSlotEl.appendChild(modeSeg.rowEl);
  shell.presetSlotEl.appendChild(presetBar.rootEl);
  shell.inputsEl.append(row1, lenHead, row2, angleWrap);
  shell.diagramsSlotEl.appendChild(pairEls("tool-svg-diagram is-torque", svg));

  const recalc = (): void => {
    setBtnActive(btnIn, lengthUnit === "IN");
    setBtnActive(btnMm, lengthUnit === "MM");

    const rawT = torqueField.inputEl.value.trim();
    const rawL = lField.inputEl.value.trim();
    const rawE = eField.inputEl.value.trim();
    const rawA = angleInp.value.trim();

    const torqueVal = parseStrictToolDecimal(rawT);
    const L = parseStrictToolDecimal(rawL);
    const E = parseStrictToolDecimal(rawE);
    const angleDeg = rawA ? parseStrictToolDecimal(rawA) : 0;
    const tUnit = torqueUnitField.selectEl.value as TorqueUnit;

    quickAngles.forEach((deg, idx) =>
      setBtnActive(chipBtns[idx], Number.isFinite(angleDeg) && Math.abs(angleDeg - deg) < 1e-6)
    );
    renderTorqueDiagramSvg(svg, Number.isFinite(angleDeg) ? angleDeg : 0);

    const anyBlank = !rawT || !rawL || !rawE;
    const hasTypedInvalid =
      (rawT.length > 0 && (!Number.isFinite(torqueVal) || torqueVal <= 0)) ||
      (rawL.length > 0 && (!Number.isFinite(L) || L <= 0)) ||
      (rawE.length > 0 && (!Number.isFinite(E) || E < 0)) ||
      (rawA.length > 0 && (!Number.isFinite(angleDeg) || angleDeg < 0 || angleDeg > 180));
    const preGeomUnsafe =
      !rawT &&
      rawL.length > 0 &&
      rawE.length > 0 &&
      Number.isFinite(L) &&
      L > 0 &&
      Number.isFinite(E) &&
      E >= 0 &&
      Number.isFinite(angleDeg) &&
      L + E * (Math.abs(angleDeg - 90) < 1e-9 ? 0 : Math.cos((angleDeg * Math.PI) / 180)) <= 1e-6;

    if (anyBlank && !hasTypedInvalid && !preGeomUnsafe) {
      shell.setFormula(torqueEq(mode), "ENTER TORQUE, WRENCH LENGTH L & ADAPTER LENGTH E");
      shell.setOutput({
        label: mode === "set_wrench" ? "SET WRENCH DIAL (TW)" : "APPLIED TORQUE (TA)",
        primary: "---",
        state: "idle"
      });
      return;
    }

    const res = computeTorqueExtension({
      mode,
      torqueValue: preGeomUnsafe ? 100 : torqueVal,
      torqueUnit: tUnit,
      wrenchLengthL: L,
      extensionLengthE: E,
      lengthUnit,
      angleDeg
    });
    shell.setFormula(res.equation, res.substituted);

    if (!res.ok) {
      shell.setOutput({
        label: "SAFETY / GEOMETRY CAUTION",
        primary: res.error ?? "CHECK INPUTS",
        state: "caution"
      });
      return;
    }

    const otherUnits = (
      [
        ["IN-LBS", res.equivalents.inLbs, 1],
        ["FT-LBS", res.equivalents.ftLbs, 2],
        ["N·M", res.equivalents.nm, 2]
      ] as const
    )
      .filter(([u]) => u !== tUnit)
      .map(([u, v, d]) => ({ label: u, value: `${formatLeadingZero(v, d)} ${u}` }));

    const outStr = res.outputTorque.toFixed(2);
    shell.setOutput({
      label: res.extremeRatioWarning
        ? `${mode === "set_wrench" ? "SET WRENCH (TW)" : "APPLIED TORQUE (TA)"} \u2022 ${res.extremeRatioWarning}`
        : mode === "set_wrench"
          ? "SET WRENCH DIAL (TW)"
          : "APPLIED FASTENER TORQUE (TA)",
      primary: `${outStr} ${tUnit}`,
      state: res.warning ? "caution" : "solved",
      copyText: outStr,
      secondary: [
        ...otherUnits,
        {
          label: "EFF. LEVER",
          value: `${formatLeadingZero(res.effectiveLength, 2)} ${lengthUnit}`
        },
        {
          label: mode === "set_wrench" ? "DIAL FACTOR" : "TORQUE GAIN",
          value: `${res.ratioFactor.toFixed(3)}\u00d7`
        }
      ]
    });
  };

  lField.inputEl.addEventListener("input", () => {
    const active = presetBar.getActivePreset();
    if (active && Math.abs(parseStrictToolDecimal(lField.inputEl.value) - active.lengthL) > 1e-6) {
      activePresetId = "";
      presetBar.refresh();
    }
    persistWrench();
    recalc();
  });
  torqueUnitField.selectEl.addEventListener("change", () => {
    persistWrench();
    recalc();
  });
  for (const el of [torqueField.inputEl, eField.inputEl, angleInp]) {
    el.addEventListener("input", recalc);
  }

  void ensureToolPresetsLoaded().then((snap) => {
    if (!svg.isConnected) return;
    if (snap.torqueLast && !lField.inputEl.value && snap.torqueLast.lengthL) {
      lField.inputEl.value = snap.torqueLast.lengthL;
      lengthUnit = snap.torqueLast.lengthUnit;
      torqueUnitField.selectEl.value = snap.torqueLast.torqueUnit;
      activePresetId = snap.torqueLast.activePresetId ?? "";
      if (snap.torqueLast.mode) {
        mode = snap.torqueLast.mode;
        modeSeg.setActive(mode);
        torqueField.labelEl.textContent = torqueLbl(mode);
      }
      presetBar.refresh();
      recalc();
    }
  });

  recalc();
  return () => presetBar.destroy();
}
