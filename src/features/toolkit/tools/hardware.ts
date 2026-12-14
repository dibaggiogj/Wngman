import { normalizeSmartInputText } from "@shared/lib/format";
import {
  createFourPartToolShell,
  createLabeledNumberField,
  createLabeledSelectField
} from "../tool-shell";

export interface AnBoltSpec {
  readonly dash: number;
  readonly code: string;
  readonly shankFraction: string;
  readonly nominalDecimalIn: number;
  readonly nominalMm: number;
  readonly threadUnf: string;
  readonly hexWrenchFraction: string;
}

/**
 * Verified aerospace AN3–AN16 bolt specification table:
 * - Preserves AN9 = 7/8" hex wrench (verified AN3–AN20 spec)
 * - Excludes non-existent AN11, AN13, and AN15 sizes
 * - Fixes AN12 = 1-1/16", AN14 = 1-1/4", and AN16 = 1-7/16"
 */
export const AN_BOLT_SPECS: readonly AnBoltSpec[] = [
  { dash: 3, code: "AN3", shankFraction: "3/16\"", nominalDecimalIn: 0.19, nominalMm: 4.826, threadUnf: "10-32 NF-3", hexWrenchFraction: "3/8\"" },
  { dash: 4, code: "AN4", shankFraction: "1/4\"", nominalDecimalIn: 0.25, nominalMm: 6.35, threadUnf: "1/4-28 NF-3", hexWrenchFraction: "7/16\"" },
  { dash: 5, code: "AN5", shankFraction: "5/16\"", nominalDecimalIn: 0.3125, nominalMm: 7.938, threadUnf: "5/16-24 NF-3", hexWrenchFraction: "1/2\"" },
  { dash: 6, code: "AN6", shankFraction: "3/8\"", nominalDecimalIn: 0.375, nominalMm: 9.525, threadUnf: "3/8-24 NF-3", hexWrenchFraction: "9/16\"" },
  { dash: 7, code: "AN7", shankFraction: "7/16\"", nominalDecimalIn: 0.4375, nominalMm: 11.113, threadUnf: "7/16-20 NF-3", hexWrenchFraction: "5/8\"" },
  { dash: 8, code: "AN8", shankFraction: "1/2\"", nominalDecimalIn: 0.5, nominalMm: 12.7, threadUnf: "1/2-20 NF-3", hexWrenchFraction: "3/4\"" },
  { dash: 9, code: "AN9", shankFraction: "9/16\"", nominalDecimalIn: 0.5625, nominalMm: 14.288, threadUnf: "9/16-18 NF-3", hexWrenchFraction: "7/8\"" },
  { dash: 10, code: "AN10", shankFraction: "5/8\"", nominalDecimalIn: 0.625, nominalMm: 15.875, threadUnf: "5/8-18 NF-3", hexWrenchFraction: "15/16\"" },
  { dash: 12, code: "AN12", shankFraction: "3/4\"", nominalDecimalIn: 0.75, nominalMm: 19.05, threadUnf: "3/4-16 NF-3", hexWrenchFraction: "1-1/16\"" },
  { dash: 14, code: "AN14", shankFraction: "7/8\"", nominalDecimalIn: 0.875, nominalMm: 22.225, threadUnf: "7/8-14 NF-3", hexWrenchFraction: "1-1/4\"" },
  { dash: 16, code: "AN16", shankFraction: "1\"", nominalDecimalIn: 1.0, nominalMm: 25.4, threadUnf: "1-14 NF-3", hexWrenchFraction: "1-7/16\"" }
];

/**
 * Parses an AN bolt length dash token strictly: accepts optional leading "-" ("-10" -> 10),
 * rejects decimals ("10.5") and non-digits without truncating.
 */
export function parseAnLengthDashInput(raw: number | string): number {
  if (typeof raw === "number") {
    return Number.isInteger(raw) ? raw : Number.NaN;
  }
  const cleaned = normalizeSmartInputText(raw).trim();
  const match = /^-?(\d+)$/.exec(cleaned);
  if (!match) return Number.NaN;
  return Number(match[1]!);
}

/**
 * Decodes standard AN bolt length dash numbers (1/8" increments where digits 8 & 9
 * are skipped: e.g., -4 = 4/8" = 0.500", -7 = 7/8" = 0.875", -10 = 1-0/8" = 1.000",
 * -12 = 1-2/8" = 1.250").
 */
export function decodeAnLengthDash(rawDashInput: number | string): {
  readonly valid: boolean;
  readonly dashCode: number;
  readonly decimalIn: number;
  readonly mm: number;
  readonly fractionLabel: string;
  readonly substituted: string;
} {
  const rawDashCode = parseAnLengthDashInput(rawDashInput);
  if (!Number.isInteger(rawDashCode) || rawDashCode < 3 || rawDashCode > 80) {
    return {
      valid: false,
      dashCode: Number.NaN,
      decimalIn: 0,
      mm: 0,
      fractionLabel: "INVALID WHOLE-INTEGER DASH (E.G., 4..7, 10..17, -10)",
      substituted: "AN LENGTH DASH USES WHOLE INCHES (TENS) + EIGHTHS (0..7) — DECIMALS NOT USED"
    };
  }
  const wholeInches = Math.floor(rawDashCode / 10);
  const eighths = rawDashCode % 10;
  if (eighths === 8 || eighths === 9) {
    return {
      valid: false,
      dashCode: rawDashCode,
      decimalIn: 0,
      mm: 0,
      fractionLabel: "DIGITS 8 & 9 NOT USED IN AN EIGHTHS CODE (USE 10 FOR 1\")",
      substituted: `-${rawDashCode} INVALID: EIGHTHS DIGIT (${eighths}) MUST BE 0..7`
    };
  }

  const decimalIn = wholeInches + eighths / 8;
  const fracMap: Readonly<Record<number, string>> = {
    0: "",
    1: "1/8",
    2: "1/4",
    3: "3/8",
    4: "1/2",
    5: "5/8",
    6: "3/4",
    7: "7/8"
  };
  const fracPart = fracMap[eighths] ?? "";
  const fractionLabel =
    wholeInches > 0 && fracPart
      ? `${wholeInches}-${fracPart}"`
      : wholeInches > 0
        ? `${wholeInches}"`
        : `${fracPart}"`;

  return {
    valid: true,
    dashCode: rawDashCode,
    decimalIn,
    mm: decimalIn * 25.4,
    fractionLabel,
    substituted: `Length = ${wholeInches}" + ${eighths}/8" = ${decimalIn.toFixed(3)}" (${(decimalIn * 25.4).toFixed(2)} MM)`
  };
}

export function getAnBoltSpec(dash: number): AnBoltSpec | undefined {
  return AN_BOLT_SPECS.find((s) => s.dash === dash);
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "DECODES AN3–AN16 STANDARD BOLT DIAMETER (1/16\" STEPS), HEX WRENCH SIZE, UNF THREAD PITCH & 1/8\" LENGTH CODE.",
    "AN3–AN16 STANDARD BOLT (REF — VERIFY SPEC)"
  );

  const row = document.createElement("div");
  row.className = "tool-grid-2";

  const boltSelect = createLabeledSelectField<string>({
    id: "sel-tool-hw-dash",
    label: "BOLT DIAMETER CODE (AN3 – AN16)",
    options: AN_BOLT_SPECS.map((s) => ({
      value: String(s.dash),
      label: `${s.code} (${s.shankFraction} SHANK)`
    })),
    initialValue: "4"
  });

  const lenField = createLabeledNumberField({
    id: "inp-tool-hw-len",
    label: "LENGTH DASH CODE (-X IN 1/8\" STEPS)",
    initialValue: "10",
    placeholder: "E.G., 10 OR -10",
    textInputMode: true
  });
  row.append(boltSelect.wrapEl, lenField.wrapEl);

  const quickChips = document.createElement("div");
  quickChips.className = "tool-chip-row";
  const presetBtns: [number, HTMLButtonElement][] = [];
  for (const dash of [3, 4, 5, 6, 7, 8, 10, 12]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tool-chip-btn";
    btn.textContent = `AN${dash}`;
    btn.addEventListener("click", () => {
      boltSelect.selectEl.value = String(dash);
      recalc();
    });
    presetBtns.push([dash, btn]);
    quickChips.appendChild(btn);
  }

  boltSelect.wrapEl.appendChild(quickChips);
  shell.inputsEl.append(row);

  const recalc = (): void => {
    const dash = Number.parseInt(boltSelect.selectEl.value, 10);
    for (const [pDash, btn] of presetBtns) {
      btn.classList.toggle("active", dash === pDash);
    }
    const spec = getAnBoltSpec(dash) ?? AN_BOLT_SPECS[1]!;
    const lenDecoded = decodeAnLengthDash(lenField.inputEl.value);

    const callout = lenDecoded.valid
      ? `${spec.code}-${lenDecoded.dashCode}`
      : spec.code;

    shell.setOutput({
      label: `${callout} NOMINAL HARDWARE REFERENCE`,
      primary: `${spec.shankFraction} SHANK  •  ${spec.hexWrenchFraction} HEX WRENCH`,
      warning: !lenDecoded.valid,
      secondary: [
        {
          label: "SHANK DIAMETER",
          value: `${spec.nominalDecimalIn.toFixed(4)}" (${spec.nominalMm.toFixed(2)} MM)`
        },
        { label: "UNF THREAD PITCH", value: spec.threadUnf },
        { label: "STD HEX HEAD / WRENCH", value: spec.hexWrenchFraction },
        {
          label: `LENGTH CODE (-${Number.isFinite(lenDecoded.dashCode) ? lenDecoded.dashCode : "?"})`,
          value: lenDecoded.valid
            ? `${lenDecoded.fractionLabel} (${lenDecoded.decimalIn.toFixed(3)}")`
            : lenDecoded.fractionLabel
        }
      ]
    });

    shell.setFormula(
      "Diameter ≈ Dash / 16\" (AN3 = #10 / 0.1900\")   |   Length(-AB) = A\" + (B / 8)\" (B ∈ 0..7)",
      `${spec.code}: ${spec.dash}/16" nominal (${spec.nominalDecimalIn.toFixed(4)}")   |   ${lenDecoded.substituted}`
    );
  };

  boltSelect.selectEl.addEventListener("change", recalc);
  lenField.inputEl.addEventListener("input", recalc);
  recalc();
}
