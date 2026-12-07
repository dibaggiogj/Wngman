import {
  createFourPartToolShell,
  createLabeledNumberField,
  createLabeledSelectField
} from "../tool-shell";

export type AltimeterUnit = "INHG" | "HPA";
export type OatUnit = "C" | "F";

export interface DensityAltInput {
  readonly fieldElevationFt: number;
  readonly altimeter: number;
  readonly altimeterUnit: AltimeterUnit;
  readonly oat: number;
  readonly oatUnit: OatUnit;
}

export interface DensityAltResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly altimeterInHg: number;
  readonly oatC: number;
  readonly pressureAltitudeFt: number;
  readonly isaTempC: number;
  readonly isaDeviationC: number;
  readonly densityAltitudeFt: number;
  readonly equation: string;
  readonly substituted: string;
}

export function computeDensityAltitude(
  input: DensityAltInput
): DensityAltResult {
  const { fieldElevationFt, altimeter, altimeterUnit, oat, oatUnit } = input;
  const eq =
    "PA = Elev + (29.92 − Altim_inHg) × 1000   |   ISA_°C = 15 − 1.98 × (PA / 1000)   |   DA = PA + 118.8 × (OAT_°C − ISA_°C)";

  if (
    !Number.isFinite(fieldElevationFt) ||
    !Number.isFinite(altimeter) ||
    altimeter <= 0 ||
    !Number.isFinite(oat)
  ) {
    return {
      ok: false,
      error: "ENTER VALID FIELD ELEVATION, ALTIMETER SETTING & OAT",
      altimeterInHg: 0,
      oatC: 0,
      pressureAltitudeFt: 0,
      isaTempC: 0,
      isaDeviationC: 0,
      densityAltitudeFt: 0,
      equation: eq,
      substituted: "AWAITING VALID ATMOSPHERIC INPUTS"
    };
  }

  const altimeterInHg =
    altimeterUnit === "HPA" ? altimeter / 33.86389 : altimeter;
  const oatC = oatUnit === "F" ? ((oat - 32) * 5) / 9 : oat;

  const pressureAltitudeFt = fieldElevationFt + (29.92 - altimeterInHg) * 1000;
  const isaTempC = 15 - 1.98 * (pressureAltitudeFt / 1000);
  const isaDeviationC = oatC - isaTempC;
  const densityAltitudeFt = pressureAltitudeFt + 118.8 * isaDeviationC;

  const substituted = `PA = ${fieldElevationFt.toFixed(0)} + (29.92 − ${altimeterInHg.toFixed(2)}) × 1000 = ${pressureAltitudeFt.toFixed(0)} ft   |   ISA = ${isaTempC.toFixed(1)} °C   |   DA = ${pressureAltitudeFt.toFixed(0)} + 118.8 × (${oatC.toFixed(1)} − ${isaTempC.toFixed(1)}) = ${Math.round(densityAltitudeFt)} ft`;

  return {
    ok: true,
    altimeterInHg,
    oatC,
    pressureAltitudeFt,
    isaTempC,
    isaDeviationC,
    densityAltitudeFt,
    equation: eq,
    substituted
  };
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "COMPUTES PRESSURE ALTITUDE (PA), STANDARD ISA TEMP, ISA DEVIATION & DENSITY ALTITUDE (DA) FROM ELEVATION, ALTIMETER & OAT."
  );

  const elevField = createLabeledNumberField({
    id: "inp-tool-da-elev",
    label: "FIELD ELEVATION (FEET MSL)",
    initialValue: "5434"
  });

  const altRow = document.createElement("div");
  altRow.className = "tool-grid-2";
  const altField = createLabeledNumberField({
    id: "inp-tool-da-altim",
    label: "ALTIMETER SETTING",
    initialValue: "29.82"
  });
  const altUnitField = createLabeledSelectField<AltimeterUnit>({
    id: "sel-tool-da-altim-unit",
    label: "ALTIMETER UNIT",
    options: [
      { value: "INHG", label: "INHG (STD 29.92)" },
      { value: "HPA", label: "HPA / MB (STD 1013.25)" }
    ],
    initialValue: "INHG"
  });
  altRow.append(altField.wrapEl, altUnitField.wrapEl);

  const oatRow = document.createElement("div");
  oatRow.className = "tool-grid-2";
  const oatField = createLabeledNumberField({
    id: "inp-tool-da-oat",
    label: "OUTSIDE AIR TEMPERATURE (OAT)",
    initialValue: "32"
  });
  const oatUnitField = createLabeledSelectField<OatUnit>({
    id: "sel-tool-da-oat-unit",
    label: "OAT UNIT",
    options: [
      { value: "C", label: "°C (CELSIUS)" },
      { value: "F", label: "°F (FAHRENHEIT)" }
    ],
    initialValue: "C"
  });
  oatRow.append(oatField.wrapEl, oatUnitField.wrapEl);

  shell.inputsEl.append(elevField.wrapEl, altRow, oatRow);

  const recalc = (): void => {
    const res = computeDensityAltitude({
      fieldElevationFt: Number.parseFloat(elevField.inputEl.value),
      altimeter: Number.parseFloat(altField.inputEl.value),
      altimeterUnit: altUnitField.selectEl.value as AltimeterUnit,
      oat: Number.parseFloat(oatField.inputEl.value),
      oatUnit: oatUnitField.selectEl.value as OatUnit
    });

    shell.setFormula(res.equation, res.substituted);

    if (!res.ok) {
      shell.setOutput({
        label: "DENSITY ALTITUDE (DA)",
        primary: res.error ?? "CHECK INPUTS",
        warning: true
      });
      return;
    }

    const devSign = res.isaDeviationC >= 0 ? "+" : "";
    shell.setOutput({
      label: "DENSITY ALTITUDE (DA)",
      primary: `${Math.round(res.densityAltitudeFt).toLocaleString()} FT`,
      secondary: [
        {
          label: "PRESSURE ALT (PA)",
          value: `${Math.round(res.pressureAltitudeFt).toLocaleString()} FT`
        },
        { label: "ISA TEMP AT PA", value: `${res.isaTempC.toFixed(1)} °C` },
        {
          label: "ISA DEVIATION",
          value: `ISA ${devSign}${res.isaDeviationC.toFixed(1)} °C`
        },
        { label: "OAT (°C)", value: `${res.oatC.toFixed(1)} °C` }
      ]
    });
  };

  altUnitField.selectEl.addEventListener("change", () => {
    const cur = Number.parseFloat(altField.inputEl.value);
    if (Number.isFinite(cur) && cur > 0) {
      if (altUnitField.selectEl.value === "HPA" && cur < 100) {
        altField.inputEl.value = (cur * 33.86389).toFixed(1);
      } else if (altUnitField.selectEl.value === "INHG" && cur > 100) {
        altField.inputEl.value = (cur / 33.86389).toFixed(2);
      }
    }
    recalc();
  });

  for (const el of [
    elevField.inputEl,
    altField.inputEl,
    oatField.inputEl,
    oatUnitField.selectEl
  ]) {
    el.addEventListener("input", recalc);
    el.addEventListener("change", recalc);
  }

  recalc();
}
