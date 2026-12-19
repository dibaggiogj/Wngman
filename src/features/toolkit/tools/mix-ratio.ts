import {
  ensureToolPresetsLoaded,
  getToolPresetsSnapshot,
  saveMixRatioLastState,
  type MixPresetWeightUnit,
  type MixRatioPreset
} from "@entities/toolkit/presets";
import {
  createClearableInputField,
  createFourPartToolShell,
  createSegmentedPillBar,
  createUnifiedPresetBar,
  mkEl,
  numFld,
  pairEls,
  parseStrictToolDecimal,
  selFld
} from "../tool-shell";
import type { ModalHandle } from "@shared/ui/toast-modal";
import { formatLeadingZero } from "./calc-math";

export type MixCalcMode = "target_total" | "given_part_a";
export type MixWeightUnit = "G" | "OZ" | "LBS" | "KG" | "g" | "oz" | "lbs" | "kg";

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

function formatMixWeight(weight: number, upperUnit: string): string {
  if (weight < 0.5) return weight.toFixed(3);
  if (upperUnit === "OZ" || upperUnit === "LBS" || upperUnit === "KG" || weight < 10) {
    return weight.toFixed(2);
  }
  return weight.toFixed(1);
}

const mixEq = (mode: MixCalcMode): string =>
  mode === "target_total"
    ? "W_A = W_total \u00d7 A / (A + B)   |   W_B = W_total \u00d7 B / (A + B)"
    : "W_B = W_A \u00d7 (B / A)   |   W_total = W_A + W_B";
const mixWeightLbl = (mode: MixCalcMode): string =>
  mode === "target_total" ? "TARGET WEIGHT" : "POURED PART A";

export function computeMixRatioWeights(input: MixRatioInput): MixRatioResult {
  const { mode, ratioA, ratioB, inputWeight, unit } = input;
  const u = unit.toUpperCase();
  const eq = mixEq(mode);

  const failMix = (error: string): MixRatioResult => ({
    ok: false,
    error,
    partAWeight: 0,
    partBWeight: 0,
    totalWeight: 0,
    cumulativeScaleTarget: 0,
    actionReadout: "",
    equation: eq,
    substituted: error
  });
  if (!Number.isFinite(ratioA) || ratioA <= 0 || !Number.isFinite(ratioB) || ratioB <= 0) {
    return failMix("PART A & PART B MUST BE > 0");
  }
  if (!Number.isFinite(inputWeight) || inputWeight <= 0) {
    return failMix("ENTER A POSITIVE WEIGHT");
  }

  let partAWeight: number;
  let partBWeight: number;
  let totalWeight: number;
  let substituted: string;
  let actionReadout: string;

  if (mode === "target_total") {
    const sum = ratioA + ratioB;
    totalWeight = inputWeight;
    partAWeight = (totalWeight * ratioA) / sum;
    partBWeight = (totalWeight * ratioB) / sum;
    const fmtIn = formatMixWeight(totalWeight, u);
    const fmtA = formatMixWeight(partAWeight, u);
    const fmtB = formatMixWeight(partBWeight, u);
    substituted = `W_A = ${fmtIn} ${u} \u00d7 ${ratioA} / (${ratioA} + ${ratioB}) = ${fmtA} ${u}   |   W_B = ${fmtIn} ${u} \u00d7 ${ratioB} / ${sum} = ${fmtB} ${u}`;
    actionReadout = `${fmtA} ${u} PART A + ${fmtB} ${u} PART B`;
  } else {
    partAWeight = inputWeight;
    partBWeight = partAWeight * (ratioB / ratioA);
    totalWeight = partAWeight + partBWeight;
    const fmtA = formatMixWeight(partAWeight, u);
    const fmtB = formatMixWeight(partBWeight, u);
    const fmtTot = formatMixWeight(totalWeight, u);
    substituted = `W_B = ${fmtA} ${u} \u00d7 (${ratioB} / ${ratioA}) = ${fmtB} ${u}   |   W_total = ${fmtA} ${u} + ${fmtB} ${u} = ${fmtTot} ${u}`;
    actionReadout = `ADD ${fmtB} ${u} PART B`;
  }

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

export function renderTool(bodyEl: HTMLElement, handle?: ModalHandle): () => void {
  const shell = createFourPartToolShell(bodyEl, {
    noticeBannerText: "BY WEIGHT ONLY \u2014 VERIFY PRODUCT TDS",
    formulaMode: "collapsed"
  });

  const initLast = getToolPresetsSnapshot().mixLast;
  let mode: MixCalcMode = initLast?.mode ?? "target_total";
  let activePresetId = initLast?.activePresetId ?? "";

  const ratioAField = numFld(
    "inp-tool-mix-a",
    "PART A (BASE)",
    "E.G. 100",
    initLast?.ratioA ?? "100"
  );
  const ratioBField = numFld(
    "inp-tool-mix-b",
    "PART B (CURING)",
    "E.G. 10",
    initLast?.ratioB ?? "10"
  );
  const ratioRow = pairEls(
    "tool-colon-pair",
    ratioAField.wrapEl,
    mkEl("span", "tool-colon-sep", ":"),
    ratioBField.wrapEl
  );

  const mixUnitOpts = (["G", "OZ", "LBS", "KG"] as const).map((v) => ({ value: v, label: v }));
  const unitField = selFld<MixPresetWeightUnit>(
    "sel-tool-mix-unit",
    "UNIT",
    mixUnitOpts,
    initLast?.unit ?? "G"
  );

  const weightHead = createClearableInputField({
    id: "inp-tool-mix-weight",
    label: mixWeightLbl(mode),
    placeholder: "E.G. 55",
    clearId: "btn-mix-clear",
    onClear: () => recalc(),
    headerHandle: handle
  });
  const weightInp = weightHead.inputEl;
  const weightRow = pairEls("tool-pair-65-35", weightHead.wrapEl, unitField.wrapEl);

  const persistMix = (): void => {
    void saveMixRatioLastState({
      ratioA: ratioAField.inputEl.value.trim() || "100",
      ratioB: ratioBField.inputEl.value.trim() || "10",
      unit: unitField.selectEl.value as MixPresetWeightUnit,
      mode,
      ...(activePresetId ? { activePresetId } : {})
    });
  };

  const presetBar = createUnifiedPresetBar({
    kind: "mixRatio",
    modalTitle: "MIX PRESET",
    isActive: (p) => {
      if (activePresetId) return p.id === activePresetId;
      const rA = parseStrictToolDecimal(ratioAField.inputEl.value);
      const rB = parseStrictToolDecimal(ratioBField.inputEl.value);
      return Math.abs(rA - p.ratioA) < 1e-6 && Math.abs(rB - p.ratioB) < 1e-6;
    },
    onSelect: (p) => {
      activePresetId = p.id;
      ratioAField.inputEl.value = formatLeadingZero(p.ratioA, 4);
      ratioBField.inputEl.value = formatLeadingZero(p.ratioB, 4);
      if (p.unit) unitField.selectEl.value = p.unit;
      persistMix();
      presetBar.refresh();
      recalc();
    },
    onDeleted: (deletedId) => {
      if (activePresetId === deletedId) {
        activePresetId = "";
        persistMix();
      }
    },
    renderEditorFields: (host, existing) => {
      const fName = numFld(
        "inp-preset-mix-name",
        "COMPOUND / RATIO NAME",
        "E.G. PR-1422 B-2",
        existing?.name ?? "",
        true,
        32
      );
      const fA = numFld(
        "inp-preset-mix-a",
        "PART A",
        "E.G. 100",
        existing ? formatLeadingZero(existing.ratioA, 4) : ratioAField.inputEl.value
      );
      const fB = numFld(
        "inp-preset-mix-b",
        "PART B",
        "E.G. 10",
        existing ? formatLeadingZero(existing.ratioB, 4) : ratioBField.inputEl.value
      );
      const fUnit = selFld<string>(
        "sel-preset-mix-unit",
        "DEFAULT UNIT (OPTIONAL)",
        [{ value: "", label: "KEEP CURRENT" }, ...mixUnitOpts],
        existing?.unit ?? ""
      );
      host.append(fName.wrapEl, pairEls("tool-pair-2", fA.wrapEl, fB.wrapEl), fUnit.wrapEl);
      return (): Omit<MixRatioPreset, "id"> | { readonly error: string } => {
        const name = fName.inputEl.value.trim();
        const a = parseStrictToolDecimal(fA.inputEl.value);
        const b = parseStrictToolDecimal(fB.inputEl.value);
        if (!name || !Number.isFinite(a) || a <= 0 || !Number.isFinite(b) || b <= 0) {
          return { error: "ENTER PRESET NAME & POSITIVE A : B PARTS" };
        }
        const u = fUnit.selectEl.value as MixPresetWeightUnit | "";
        return { name, ratioA: a, ratioB: b, ...(u ? { unit: u } : {}) };
      };
    }
  });

  const modeSeg = createSegmentedPillBar<MixCalcMode>(
    [
      { value: "target_total", label: "TARGET TOTAL WEIGHT", id: "btn-mix-mode-total" },
      { value: "given_part_a", label: "GIVEN PART A \u2192 ADD B", id: "btn-mix-mode-part-a" }
    ],
    mode,
    (next) => {
      mode = next;
      weightHead.labelEl.textContent = mixWeightLbl(mode);
      persistMix();
      recalc();
    }
  );

  shell.topTabsSlotEl.appendChild(modeSeg.rowEl);
  shell.presetSlotEl.appendChild(presetBar.rootEl);
  shell.inputsEl.append(ratioRow, weightRow);

  const recalc = (): void => {
    const rawA = ratioAField.inputEl.value.trim();
    const rawB = ratioBField.inputEl.value.trim();
    const rawW = weightInp.value.trim();
    const rA = parseStrictToolDecimal(rawA);
    const rB = parseStrictToolDecimal(rawB);
    const w = parseStrictToolDecimal(rawW);
    const u = (unitField.selectEl.value as MixPresetWeightUnit) || "G";

    const ratioInvalid =
      !rawA || !rawB || !Number.isFinite(rA) || rA <= 0 || !Number.isFinite(rB) || rB <= 0;
    if (!rawW && !ratioInvalid) {
      shell.setFormula(
        mixEq(mode),
        `RATIO ${formatLeadingZero(rA, 4)} : ${formatLeadingZero(rB, 4)} \u2014 ENTER WEIGHT IN ${u}`
      );
      shell.setOutput({
        label: `MIX RATIO ${formatLeadingZero(rA, 4)}:${formatLeadingZero(rB, 4)}`,
        primary: "---",
        state: "idle"
      });
      return;
    }

    const res = computeMixRatioWeights({ mode, ratioA: rA, ratioB: rB, inputWeight: w, unit: u });
    shell.setFormula(res.equation, res.substituted);

    if (!res.ok) {
      shell.setOutput({
        label: "CHECK MIX INPUTS",
        primary: res.error ?? "CHECK RATIO & WEIGHT INPUTS",
        state: "caution"
      });
      return;
    }

    const fmtA = `${formatMixWeight(res.partAWeight, u)} ${u}`;
    const fmtB = `${formatMixWeight(res.partBWeight, u)} ${u}`;
    const fmtTot = `${formatMixWeight(res.totalWeight, u)} ${u}`;

    shell.setOutput({
      label: `MIX RATIO ${formatLeadingZero(rA, 4)}:${formatLeadingZero(rB, 4)} BY WEIGHT`,
      primary: res.actionReadout,
      copyText: res.actionReadout,
      secondary:
        mode === "target_total"
          ? [
              { label: "ADD B (TARED)", value: fmtB },
              { label: "SCALE TOTAL (NO TARE)", value: fmtTot }
            ]
          : [
              { label: "POURED PART A", value: fmtA },
              { label: "SCALE TOTAL (NO TARE)", value: fmtTot }
            ]
    });
  };

  for (const el of [ratioAField.inputEl, ratioBField.inputEl]) {
    el.addEventListener("input", () => {
      activePresetId = "";
      persistMix();
      presetBar.refresh();
      recalc();
    });
  }
  unitField.selectEl.addEventListener("change", () => {
    persistMix();
    recalc();
  });
  weightInp.addEventListener("input", recalc);

  void ensureToolPresetsLoaded().then((snap) => {
    if (!weightInp.isConnected || !snap.mixLast) return;
    ratioAField.inputEl.value = snap.mixLast.ratioA;
    ratioBField.inputEl.value = snap.mixLast.ratioB;
    unitField.selectEl.value = snap.mixLast.unit;
    activePresetId = snap.mixLast.activePresetId ?? "";
    if (snap.mixLast.mode) {
      mode = snap.mixLast.mode;
      modeSeg.setActive(mode);
      weightHead.labelEl.textContent = mixWeightLbl(mode);
    }
    presetBar.refresh();
    recalc();
  });

  recalc();
  return () => presetBar.destroy();
}
