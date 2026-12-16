import { createUiIcon } from "@shared/ui/icons";
import {
  createClearableInputField,
  createFourPartToolShell,
  mkBtn,
  mkEl,
  pairEls,
  parseStrictToolDecimal,
  selFld,
  setBtnActive
} from "../tool-shell";
import { formatLeadingZero } from "./calc-math";

export type UnitCategory =
  | "torque"
  | "pressure"
  | "temp"
  | "length"
  | "weight"
  | "volume";

export interface UnitDefinition {
  readonly code: string;
  readonly label: string;
  readonly toBaseFactor?: number;
}

const uDef = (code: string, toBaseFactor?: number): UnitDefinition => ({
  code,
  label: code,
  ...(toBaseFactor !== undefined ? { toBaseFactor } : {})
});

export const UNIT_CATEGORIES: Readonly<
  Record<
    UnitCategory,
    {
      readonly label: string;
      readonly baseCode: string;
      readonly units: readonly UnitDefinition[];
    }
  >
> = {
  torque: {
    label: "TORQUE",
    baseCode: "FT-LBS",
    units: [uDef("IN-LBS", 1 / 12), uDef("FT-LBS", 1), uDef("N·M", 1 / 1.35581795)]
  },
  pressure: {
    label: "PRESSURE",
    baseCode: "KPA",
    units: [uDef("PSI", 6.89475729), uDef("BAR", 100), uDef("KPA", 1), uDef("INHG", 3.386389)]
  },
  temp: {
    label: "TEMP",
    baseCode: "°C",
    units: [uDef("°F"), uDef("°C")]
  },
  length: {
    label: "LENGTH",
    baseCode: "MM",
    units: [uDef("IN", 25.4), uDef("MM", 1), uDef("CM", 10), uDef("FT", 304.8), uDef("M", 1000)]
  },
  weight: {
    label: "WEIGHT",
    baseCode: "KG",
    units: [uDef("LBS", 0.45359237), uDef("KG", 1), uDef("OZ", 0.45359237 / 16), uDef("G", 0.001)]
  },
  volume: {
    label: "VOLUME",
    baseCode: "L",
    units: [uDef("US GAL", 3.78541178), uDef("L", 1), uDef("QTS", 0.946352946), uDef("FL OZ", 3.78541178 / 128), uDef("ML", 0.001)]
  }
};

export interface UnitConversionResult {
  readonly ok: boolean;
  readonly value: number;
  readonly allInCategory: readonly { readonly code: string; readonly value: number }[];
  readonly equation: string;
  readonly substituted: string;
}

const fmtUnitVal = (n: number): string => {
  const abs = Math.abs(n);
  return formatLeadingZero(n, abs >= 1000 ? 2 : abs >= 10 ? 3 : 4);
};

export function convertAviationUnits(
  category: UnitCategory,
  value: number,
  fromCode: string,
  toCode: string
): UnitConversionResult {
  if (!Number.isFinite(value)) {
    return {
      ok: false,
      value: 0,
      allInCategory: [],
      equation: "SELECT UNITS AND ENTER A NUMERIC VALUE",
      substituted: "AWAITING NUMERIC INPUT"
    };
  }

  if (category === "temp") {
    const celsius = fromCode === "°F" ? ((value - 32) * 5) / 9 : value;
    const fahrenheit = (celsius * 9) / 5 + 32;
    const out = toCode === "°F" ? fahrenheit : celsius;
    const eq =
      fromCode === "°F" && toCode === "°C"
        ? "°C = (°F \u2212 32) \u00d7 5 / 9"
        : fromCode === "°C" && toCode === "°F"
          ? "°F = (°C \u00d7 9 / 5) + 32"
          : "T_out = T_in";
    return {
      ok: true,
      value: out,
      allInCategory: [
        { code: "°F", value: fahrenheit },
        { code: "°C", value: celsius }
      ],
      equation: eq,
      substituted: `${fmtUnitVal(value)} ${fromCode} = ${fmtUnitVal(out)} ${toCode}`
    };
  }

  const cat = UNIT_CATEGORIES[category];
  const fromDef = cat.units.find((u) => u.code === fromCode) ?? cat.units[0]!;
  const toDef = cat.units.find((u) => u.code === toCode) ?? cat.units[1] ?? cat.units[0]!;
  const fromFactor = fromDef.toBaseFactor ?? 1;
  const toFactor = toDef.toBaseFactor ?? 1;
  const baseVal = value * fromFactor;
  const factor = fromFactor / toFactor;
  const out = value * factor;

  return {
    ok: true,
    value: out,
    allInCategory: cat.units.map((u) => ({
      code: u.code,
      value: baseVal / (u.toBaseFactor ?? 1)
    })),
    equation: `1 ${fromDef.code} = ${fmtUnitVal(factor)} ${toDef.code}`,
    substituted: `${fmtUnitVal(value)} ${fromDef.code} \u00d7 ${fmtUnitVal(factor)} = ${fmtUnitVal(out)} ${toDef.code}`
  };
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "none" });
  let activeCat: UnitCategory = "torque";

  const catGrid = mkEl("div", "tool-grid-3x2");
  const catOrder: readonly UnitCategory[] = ["torque", "pressure", "temp", "length", "weight", "volume"];
  const catButtons = new Map<UnitCategory, HTMLButtonElement>();

  for (const catKey of catOrder) {
    const btn = mkBtn("tool-chip-btn", UNIT_CATEGORIES[catKey].label, () => {
      activeCat = catKey;
      for (const [k, b] of catButtons.entries()) setBtnActive(b, k === activeCat);
      populateUnitSelects();
      recalc();
    });
    btn.dataset.unitCategory = catKey;
    setBtnActive(btn, catKey === activeCat);
    catButtons.set(catKey, btn);
    catGrid.appendChild(btn);
  }

  const valField = createClearableInputField({
    id: "inp-tool-units-val",
    label: "INPUT VALUE",
    placeholder: "E.G. 120",
    clearId: "btn-units-clear",
    onClear: () => recalc(),
    textInputMode: true
  });
  const valInp = valField.inputEl;

  const fromSelect = selFld<string>("sel-tool-units-from", "FROM", [], "");
  const swapBtn = mkBtn("btn-secondary btn-icon-sq tool-min44", "", undefined, "btn-units-swap", "SWAP UNITS");
  swapBtn.appendChild(createUiIcon("unitSwap"));
  const toSelect = selFld<string>("sel-tool-units-to", "TO", [], "");
  shell.inputsEl.append(catGrid, valField.wrapEl, pairEls("units-swap-row", fromSelect.wrapEl, swapBtn, toSelect.wrapEl));

  const populateUnitSelects = (): void => {
    const units = UNIT_CATEGORIES[activeCat].units;
    fromSelect.selectEl.replaceChildren();
    toSelect.selectEl.replaceChildren();
    for (const u of units) {
      const o1 = document.createElement("option");
      o1.value = u.code;
      o1.textContent = u.label;
      const o2 = o1.cloneNode(true) as HTMLOptionElement;
      fromSelect.selectEl.appendChild(o1);
      toSelect.selectEl.appendChild(o2);
    }
    fromSelect.selectEl.value = units[0]!.code;
    toSelect.selectEl.value = (units[1] ?? units[0]!).code;
  };

  const recalc = (): void => {
    const raw = valInp.value.trim();
    const fromCode = fromSelect.selectEl.value;
    const toCode = toSelect.selectEl.value;
    if (!raw) {
      shell.setOutput({ label: `${fromCode} \u2192 ${toCode}`, primary: "---", state: "idle" });
      return;
    }
    const val = parseStrictToolDecimal(raw);
    const res = convertAviationUnits(activeCat, val, fromCode, toCode);
    if (!res.ok) {
      shell.setOutput({ label: "CHECK NUMERIC INPUT", primary: "---", state: "caution" });
      return;
    }

    const outStr = fmtUnitVal(res.value);
    const others = res.allInCategory
      .filter((item) => item.code !== fromCode && item.code !== toCode)
      .map((item) => ({ label: item.code, value: `${fmtUnitVal(item.value)} ${item.code}` }));

    shell.setOutput({
      label: `${fmtUnitVal(val)} ${fromCode} =`,
      primary: `${outStr} ${toCode}`,
      copyText: outStr,
      secondary: others
    });
  };

  swapBtn.addEventListener("click", () => {
    const prevFrom = fromSelect.selectEl.value;
    fromSelect.selectEl.value = toSelect.selectEl.value;
    toSelect.selectEl.value = prevFrom;
    recalc();
  });

  valInp.addEventListener("input", recalc);
  fromSelect.selectEl.addEventListener("change", recalc);
  toSelect.selectEl.addEventListener("change", recalc);

  populateUnitSelects();
  recalc();
}
