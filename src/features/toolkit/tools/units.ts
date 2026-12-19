import { createUiIcon } from "@shared/ui/icons";
import type { ModalHandle } from "@shared/ui/toast-modal";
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

export type UnitCategory = "torque" | "pressure" | "temp" | "length" | "weight" | "volume";

const UNIT_CATEGORIES: Readonly<Record<UnitCategory, readonly (readonly [string, number?])[]>> = {
  torque: [
    ["IN-LBS", 1 / 12],
    ["FT-LBS", 1],
    ["N·M", 1 / 1.35581795]
  ],
  pressure: [
    ["PSI", 6.89475729],
    ["BAR", 100],
    ["KPA", 1],
    ["INHG", 3.386389]
  ],
  temp: [["°F"], ["°C"]],
  length: [
    ["IN", 25.4],
    ["MM", 1],
    ["CM", 10],
    ["FT", 304.8],
    ["M", 1000]
  ],
  weight: [
    ["LBS", 0.45359237],
    ["KG", 1],
    ["OZ", 0.45359237 / 16],
    ["G", 0.001]
  ],
  volume: [
    ["US GAL", 3.78541178],
    ["L", 1],
    ["QTS", 0.946352946],
    ["FL OZ", 3.78541178 / 128],
    ["ML", 0.001]
  ]
};

export interface UnitConversionResult {
  readonly ok: boolean;
  readonly value: number;
  readonly allInCategory: readonly { readonly code: string; readonly value: number }[];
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
  if (!Number.isFinite(value)) return { ok: false, value: 0, allInCategory: [] };

  if (category === "temp") {
    const celsius = fromCode === "°F" ? ((value - 32) * 5) / 9 : value;
    const fahrenheit = (celsius * 9) / 5 + 32;
    return {
      ok: true,
      value: toCode === "°F" ? fahrenheit : celsius,
      allInCategory: [
        { code: "°F", value: fahrenheit },
        { code: "°C", value: celsius }
      ]
    };
  }

  const units = UNIT_CATEGORIES[category];
  const fromFactor = (units.find((u) => u[0] === fromCode) ?? units[0]!)[1] ?? 1;
  const toFactor = (units.find((u) => u[0] === toCode) ?? units[1] ?? units[0]!)[1] ?? 1;
  const baseVal = value * fromFactor;
  return {
    ok: true,
    value: baseVal / toFactor,
    allInCategory: units.map(([code, f = 1]) => ({ code, value: baseVal / f }))
  };
}

export function renderTool(bodyEl: HTMLElement, handle?: ModalHandle): void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "none" });
  let activeCat: UnitCategory = "torque";

  const catGrid = mkEl("div", "tool-grid-3x2");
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
    const btn = mkBtn("tool-chip-btn", catKey.toUpperCase(), () => {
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
    textInputMode: true,
    headerHandle: handle
  });
  const valInp = valField.inputEl;

  const fromSelect = selFld<string>("sel-tool-units-from", "FROM", [], "");
  const swapBtn = mkBtn(
    "btn-secondary btn-icon-sq tool-min44",
    "",
    undefined,
    "btn-units-swap",
    "SWAP UNITS"
  );
  swapBtn.appendChild(createUiIcon("unitSwap"));
  const toSelect = selFld<string>("sel-tool-units-to", "TO", [], "");
  shell.inputsEl.append(
    catGrid,
    valField.wrapEl,
    pairEls("units-swap-row", fromSelect.wrapEl, swapBtn, toSelect.wrapEl)
  );

  const populateUnitSelects = (): void => {
    const units = UNIT_CATEGORIES[activeCat];
    fromSelect.selectEl.replaceChildren();
    toSelect.selectEl.replaceChildren();
    for (const [code] of units) {
      const o1 = mkEl("option", undefined, code);
      const o2 = mkEl("option", undefined, code);
      o1.value = o2.value = code;
      fromSelect.selectEl.appendChild(o1);
      toSelect.selectEl.appendChild(o2);
    }
    fromSelect.selectEl.value = units[0]![0];
    toSelect.selectEl.value = (units[1] ?? units[0]!)[0];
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
