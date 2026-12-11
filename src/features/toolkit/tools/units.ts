import { createUiIcon } from "@shared/ui/icons";

import {
  createFourPartToolShell,
  createLabeledNumberField,
  createLabeledSelectField,
  parseStrictToolDecimal
} from "../tool-shell";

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
    units: [
      { code: "IN-LBS", label: "IN-LBS (INCH-POUNDS)", toBaseFactor: 1 / 12 },
      { code: "FT-LBS", label: "FT-LBS (FOOT-POUNDS)", toBaseFactor: 1 },
      { code: "N·M", label: "N·M (NEWTON-METERS)", toBaseFactor: 1 / 1.35581795 }
    ]
  },
  pressure: {
    label: "PRESSURE",
    baseCode: "KPA",
    units: [
      { code: "PSI", label: "PSI", toBaseFactor: 6.89475729 },
      { code: "BAR", label: "BAR", toBaseFactor: 100 },
      { code: "KPA", label: "KPA (KILOPASCALS)", toBaseFactor: 1 },
      { code: "INHG", label: "INHG (INCHES MERCURY)", toBaseFactor: 3.386389 }
    ]
  },
  temp: {
    label: "TEMP",
    baseCode: "°C",
    units: [
      { code: "°F", label: "°F (FAHRENHEIT)" },
      { code: "°C", label: "°C (CELSIUS)" }
    ]
  },
  length: {
    label: "LENGTH",
    baseCode: "MM",
    units: [
      { code: "IN", label: "IN (INCHES)", toBaseFactor: 25.4 },
      { code: "MM", label: "MM (MILLIMETERS)", toBaseFactor: 1 },
      { code: "CM", label: "CM (CENTIMETERS)", toBaseFactor: 10 },
      { code: "FT", label: "FT (FEET)", toBaseFactor: 304.8 }
    ]
  },
  weight: {
    label: "WEIGHT",
    baseCode: "KG",
    units: [
      { code: "LBS", label: "LBS (POUNDS)", toBaseFactor: 0.45359237 },
      { code: "KG", label: "KG (KILOGRAMS)", toBaseFactor: 1 }
    ]
  },
  volume: {
    label: "VOLUME",
    baseCode: "L",
    units: [
      { code: "US GAL", label: "US GAL (GALLONS)", toBaseFactor: 3.78541178 },
      { code: "L", label: "L (LITERS)", toBaseFactor: 1 },
      { code: "QTS", label: "QTS (US QUARTS)", toBaseFactor: 0.946352946 }
    ]
  }
};

export interface UnitConversionResult {
  readonly ok: boolean;
  readonly value: number;
  readonly allInCategory: readonly { readonly code: string; readonly value: number }[];
  readonly equation: string;
  readonly substituted: string;
}

function formatNum(n: number): string {
  const abs = Math.abs(n);
  if (abs === 0) return "0";
  if (abs >= 1000) return n.toFixed(2);
  if (abs >= 10) return n.toFixed(3);
  return n.toFixed(4);
}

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
    let celsius = value;
    if (fromCode === "°F") {
      celsius = ((value - 32) * 5) / 9;
    }
    const fahrenheit = (celsius * 9) / 5 + 32;
    const out = toCode === "°F" ? fahrenheit : celsius;

    let eq = "T_out = T_in";
    let sub = `${formatNum(value)} ${fromCode} = ${formatNum(out)} ${toCode}`;
    if (fromCode === "°F" && toCode === "°C") {
      eq = "°C = (°F − 32) × 5 / 9";
      sub = `°C = (${value} − 32) × 5 / 9 = ${celsius.toFixed(2)} °C`;
    } else if (fromCode === "°C" && toCode === "°F") {
      eq = "°F = (°C × 9 / 5) + 32";
      sub = `°F = (${value} × 9 / 5) + 32 = ${fahrenheit.toFixed(2)} °F`;
    }

    return {
      ok: true,
      value: out,
      allInCategory: [
        { code: "°F", value: fahrenheit },
        { code: "°C", value: celsius }
      ],
      equation: eq,
      substituted: sub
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

  const allInCategory = cat.units.map((u) => ({
    code: u.code,
    value: baseVal / (u.toBaseFactor ?? 1)
  }));

  return {
    ok: true,
    value: out,
    allInCategory,
    equation: `1 ${fromDef.code} = ${formatNum(factor)} ${toDef.code}`,
    substituted: `${value} ${fromDef.code} × ${formatNum(factor)} = ${formatNum(out)} ${toDef.code}`
  };
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "CONVERTS AVIATION TORQUE, PRESSURE, TEMPERATURE, LENGTH, WEIGHT & VOLUME UNITS WITH EXPLICIT CONVERSION FACTORS."
  );

  let activeCat: UnitCategory = "torque";

  const catChips = document.createElement("div");
  catChips.className = "tool-chip-row";
  const catOrder: readonly UnitCategory[] = [
    "torque",
    "pressure",
    "temp",
    "length",
    "weight",
    "volume"
  ];
  const catButtons = new Map<UnitCategory, HTMLButtonElement>();

  for (const catKey of catOrder) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      catKey === activeCat ? "tool-chip-btn active" : "tool-chip-btn";
    btn.textContent = UNIT_CATEGORIES[catKey].label;
    btn.dataset.unitCategory = catKey;
    btn.addEventListener("click", () => {
      activeCat = catKey;
      for (const [k, b] of catButtons.entries()) {
        b.classList.toggle("active", k === activeCat);
      }
      populateUnitSelects();
      recalc();
    });
    catButtons.set(catKey, btn);
    catChips.appendChild(btn);
  }

  const valField = createLabeledNumberField({
    id: "inp-tool-units-val",
    label: "INPUT VALUE",
    initialValue: "120",
    textInputMode: true
  });

  const fromToRow = document.createElement("div");
  fromToRow.className = "tool-grid-2";

  const fromSelect = createLabeledSelectField<string>({
    id: "sel-tool-units-from",
    label: "FROM UNIT",
    options: [],
    initialValue: ""
  });
  const toSelect = createLabeledSelectField<string>({
    id: "sel-tool-units-to",
    label: "TO UNIT",
    options: [],
    initialValue: ""
  });
  fromToRow.append(fromSelect.wrapEl, toSelect.wrapEl);

  const swapBtn = document.createElement("button");
  swapBtn.type = "button";
  swapBtn.className = "btn-secondary btn-with-icon";
  swapBtn.append(
    createUiIcon("swapHoriz"),
    document.createTextNode("SWAP FROM / TO")
  );

  shell.inputsEl.append(catChips, valField.wrapEl, fromToRow, swapBtn);

  const populateUnitSelects = (): void => {
    const units = UNIT_CATEGORIES[activeCat].units;
    fromSelect.selectEl.innerHTML = "";
    toSelect.selectEl.innerHTML = "";
    units.forEach((u) => {
      const o1 = document.createElement("option");
      o1.value = u.code;
      o1.textContent = u.label;
      fromSelect.selectEl.appendChild(o1);

      const o2 = document.createElement("option");
      o2.value = u.code;
      o2.textContent = u.label;
      toSelect.selectEl.appendChild(o2);
    });
    fromSelect.selectEl.value = units[0]!.code;
    toSelect.selectEl.value = (units[1] ?? units[0]!).code;
  };

  const recalc = (): void => {
    const val = parseStrictToolDecimal(valField.inputEl.value);
    const fromCode = fromSelect.selectEl.value;
    const toCode = toSelect.selectEl.value;
    const res = convertAviationUnits(activeCat, val, fromCode, toCode);

    shell.setFormula(res.equation, res.substituted);

    if (!res.ok) {
      shell.setOutput({
        label: "FROM → TO",
        primary: "ENTER A VALID NUMBER",
        warning: true
      });
      return;
    }

    shell.setOutput({
      label: `${fromCode} → ${toCode}`,
      primary: `${formatNum(val)} ${fromCode} → ${formatNum(res.value)} ${toCode}`,
      secondary: res.allInCategory.map((item) => ({
        label: item.code,
        value: `${formatNum(item.value)} ${item.code}`
      }))
    });
  };

  swapBtn.addEventListener("click", () => {
    const prevFrom = fromSelect.selectEl.value;
    fromSelect.selectEl.value = toSelect.selectEl.value;
    toSelect.selectEl.value = prevFrom;
    recalc();
  });

  valField.inputEl.addEventListener("input", recalc);
  fromSelect.selectEl.addEventListener("change", recalc);
  toSelect.selectEl.addEventListener("change", recalc);

  populateUnitSelects();
  recalc();
}
