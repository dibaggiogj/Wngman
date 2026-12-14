import {
  createFourPartToolShell,
  createLabeledNumberField,
  parseStrictToolDecimal
} from "../tool-shell";

export type SheetMetalMode = "bend" | "rivet";

// FAA AC 43.13-1B empirical neutral-axis constant (0.0078 / 0.0174533 ≈ 0.4469 -> standard 0.446)
export const DEFAULT_AC4313_K_FACTOR = 0.446;

export interface BendCalcInput {
  readonly angleDeg: number;
  readonly radiusIn: number;
  readonly thicknessIn: number;
  readonly kFactor: number;
  readonly leg1In?: number;
  readonly leg2In?: number;
}

export interface BendCalcResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly bendAllowanceIn: number;
  readonly setbackIn: number;
  readonly flatLengthIn: number | null;
  readonly bendTangentLine1In: number | null;
  readonly bendTangentLine2In: number | null;
  readonly equation: string;
  readonly substituted: string;
}

export function computeSheetMetalBend(input: BendCalcInput): BendCalcResult {
  const { angleDeg: A, radiusIn: R, thicknessIn: T, kFactor: K, leg1In, leg2In } = input;
  const eq =
    "BA = (π / 180) × A × (R + K × T)   |   SB = (R + T) × tan(A / 2)   [FAA AC 43.13-1B Empirical K ≈ 0.446]";

  if (
    !Number.isFinite(A) ||
    A <= 0 ||
    A >= 180 ||
    !Number.isFinite(R) ||
    R < 0 ||
    !Number.isFinite(T) ||
    T <= 0 ||
    !Number.isFinite(K) ||
    K <= 0 ||
    K > 1
  ) {
    return {
      ok: false,
      error: "ENTER ANGLE (1°–179°), RADIUS ≥ 0, THICKNESS > 0 & K-FACTOR (0–1)",
      bendAllowanceIn: 0,
      setbackIn: 0,
      flatLengthIn: null,
      bendTangentLine1In: null,
      bendTangentLine2In: null,
      equation: eq,
      substituted: "AWAITING VALID BEND GEOMETRY"
    };
  }

  const bendAllowanceIn = (Math.PI / 180) * A * (R + K * T);
  const setbackIn = (R + T) * Math.tan(((A / 2) * Math.PI) / 180);

  const okLeg1 = typeof leg1In === "number" && Number.isFinite(leg1In) && leg1In > setbackIn;
  const okLeg2 = typeof leg2In === "number" && Number.isFinite(leg2In) && leg2In > setbackIn;
  const bendTangentLine1In = okLeg1 ? leg1In - setbackIn : null;
  const bendTangentLine2In = okLeg2 ? leg2In - setbackIn : null;
  const flatLengthIn =
    okLeg1 && okLeg2 ? leg1In + leg2In - 2 * setbackIn + bendAllowanceIn : null;

  const substituted = `BA = 0.017453 × ${A}° × (${R.toFixed(4)} + ${K.toFixed(3)} × ${T.toFixed(4)}) = ${bendAllowanceIn.toFixed(4)}"   |   SB = (${R.toFixed(4)} + ${T.toFixed(4)}) × tan(${(A / 2).toFixed(1)}°) = ${setbackIn.toFixed(4)}"`;

  return {
    ok: true,
    bendAllowanceIn,
    setbackIn,
    flatLengthIn,
    bendTangentLine1In,
    bendTangentLine2In,
    equation: eq,
    substituted
  };
}

export interface RivetShopLayoutResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly shopHeadDiaIn: number;
  readonly shopHeadHeightIn: number;
  readonly minEdgeDistIn: number;
  readonly pitchMinIn: number;
  readonly pitchMaxIn: number;
  readonly uncutLengthIn: number | null;
  readonly equation: string;
  readonly substituted: string;
}

export function computeRivetShopProportions(
  diameterIn: number,
  gripIn?: number
): RivetShopLayoutResult {
  const eq =
    "Shop Dia = 1.5D   |   Shop Height = 0.5D   |   Min Edge = 2.0D   |   Pitch = 4D–6D   |   Length = Grip + 1.5D";

  if (!Number.isFinite(diameterIn) || diameterIn <= 0) {
    return {
      ok: false,
      error: "ENTER A POSITIVE RIVET SHANK DIAMETER D (INCHES)",
      shopHeadDiaIn: 0,
      shopHeadHeightIn: 0,
      minEdgeDistIn: 0,
      pitchMinIn: 0,
      pitchMaxIn: 0,
      uncutLengthIn: null,
      equation: eq,
      substituted: "AWAITING POSITIVE RIVET DIAMETER D"
    };
  }

  const shopHeadDiaIn = 1.5 * diameterIn;
  const shopHeadHeightIn = 0.5 * diameterIn;
  const minEdgeDistIn = 2.0 * diameterIn;
  const pitchMinIn = 4.0 * diameterIn;
  const pitchMaxIn = 6.0 * diameterIn;
  const uncutLengthIn =
    typeof gripIn === "number" && Number.isFinite(gripIn) && gripIn >= 0
      ? gripIn + 1.5 * diameterIn
      : null;

  return {
    ok: true,
    shopHeadDiaIn,
    shopHeadHeightIn,
    minEdgeDistIn,
    pitchMinIn,
    pitchMaxIn,
    uncutLengthIn,
    equation: eq,
    substituted: `D = ${diameterIn.toFixed(4)}" → 1.5D = ${shopHeadDiaIn.toFixed(4)}", 0.5D = ${shopHeadHeightIn.toFixed(4)}", 2D = ${minEdgeDistIn.toFixed(4)}", 4D–6D = ${pitchMinIn.toFixed(3)}"–${pitchMaxIn.toFixed(3)}"`
  };
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "COMPUTES SHEET METAL BEND ALLOWANCE, SETBACK, FLAT PATTERN & GENERAL SHOP-PRACTICE RIVET PROPORTIONS.",
    "GENERAL SHOP-PRACTICE FORMULAS (FAA AC 43.13-1B REF) — VERIFY SRM FOR REPAIR LIMITS"
  );

  let mode: SheetMetalMode = "bend";

  const tabs = document.createElement("div");
  tabs.className = "mode-tabs";
  const bendTab = document.createElement("button");
  bendTab.type = "button";
  bendTab.className = "mode-tab-btn active";
  bendTab.textContent = "BEND & FLAT PATTERN";
  const rivetTab = document.createElement("button");
  rivetTab.type = "button";
  rivetTab.className = "mode-tab-btn";
  rivetTab.textContent = "RIVET PROPORTIONS";
  tabs.append(bendTab, rivetTab);

  const formHost = document.createElement("div");
  formHost.className = "tool-inputs-section";
  shell.inputsEl.append(tabs, formHost);

  const renderMode = (): void => {
    bendTab.classList.toggle("active", mode === "bend");
    rivetTab.classList.toggle("active", mode === "rivet");
    formHost.innerHTML = "";

    if (mode === "bend") {
      const row1 = document.createElement("div");
      row1.className = "tool-grid-2";
      const angleF = createLabeledNumberField({
        id: "inp-sm-angle",
        label: "BEND ANGLE A (DEGREES)",
        initialValue: "90"
      });
      const kF = createLabeledNumberField({
        id: "inp-sm-k",
        label: "K-FACTOR (AC 43.13-1B REF = 0.446)",
        initialValue: String(DEFAULT_AC4313_K_FACTOR)
      });
      row1.append(angleF.wrapEl, kF.wrapEl);

      const row2 = document.createElement("div");
      row2.className = "tool-grid-2";
      const radiusF = createLabeledNumberField({
        id: "inp-sm-radius",
        label: "INSIDE BEND RADIUS R (IN)",
        initialValue: "0.125"
      });
      const thickF = createLabeledNumberField({
        id: "inp-sm-thick",
        label: "SHEET THICKNESS T (IN)",
        initialValue: "0.040"
      });
      row2.append(radiusF.wrapEl, thickF.wrapEl);

      const row3 = document.createElement("div");
      row3.className = "tool-grid-2";
      const leg1F = createLabeledNumberField({
        id: "inp-sm-leg1",
        label: "MOLD-LINE LEG 1 (IN — OPTIONAL)",
        initialValue: "2.000"
      });
      const leg2F = createLabeledNumberField({
        id: "inp-sm-leg2",
        label: "MOLD-LINE LEG 2 (IN — OPTIONAL)",
        initialValue: "1.500"
      });
      row3.append(leg1F.wrapEl, leg2F.wrapEl);

      formHost.append(row1, row2, row3);

      const recalcBend = (): void => {
        const res = computeSheetMetalBend({
          angleDeg: parseStrictToolDecimal(angleF.inputEl.value),
          radiusIn: parseStrictToolDecimal(radiusF.inputEl.value),
          thicknessIn: parseStrictToolDecimal(thickF.inputEl.value),
          kFactor: parseStrictToolDecimal(kF.inputEl.value),
          leg1In: parseStrictToolDecimal(leg1F.inputEl.value),
          leg2In: parseStrictToolDecimal(leg2F.inputEl.value)
        });
        shell.setFormula(res.equation, res.substituted);
        if (!res.ok) {
          shell.setOutput({
            label: "BEND ALLOWANCE & SETBACK",
            primary: res.error ?? "CHECK INPUTS",
            warning: true
          });
          return;
        }
        const secondary = [
          { label: "SETBACK (SB)", value: `${res.setbackIn.toFixed(4)}"` },
          {
            label: "DEVELOPED FLAT LENGTH",
            value:
              res.flatLengthIn !== null
                ? `${res.flatLengthIn.toFixed(4)}"`
                : "ENTER LEG 1 & LEG 2 > SB"
          },
          {
            label: "BEND TANGENT LINE 1",
            value:
              res.bendTangentLine1In !== null
                ? `${res.bendTangentLine1In.toFixed(4)}"`
                : "---"
          }
        ];
        if (leg2F.inputEl.value.trim().length > 0) {
          secondary.push({
            label: "BEND TANGENT LINE 2",
            value:
              res.bendTangentLine2In !== null
                ? `${res.bendTangentLine2In.toFixed(4)}"`
                : "ENTER LEG 2 > SB"
          });
        }
        shell.setOutput({
          label: "BEND ALLOWANCE (BA)",
          primary: `BA = ${res.bendAllowanceIn.toFixed(4)}"  •  SB = ${res.setbackIn.toFixed(4)}"`,
          secondary
        });
      };

      for (const el of [
        angleF.inputEl,
        kF.inputEl,
        radiusF.inputEl,
        thickF.inputEl,
        leg1F.inputEl,
        leg2F.inputEl
      ]) {
        el.addEventListener("input", recalcBend);
      }
      recalcBend();
      return;
    }

    const chips = document.createElement("div");
    chips.className = "tool-chip-row";
    const rivetPresets: readonly [string, string][] = [
      ["-3 (3/32\")", "0.09375"],
      ["-4 (1/8\")", "0.125"],
      ["-5 (5/32\")", "0.15625"],
      ["-6 (3/16\")", "0.1875"]
    ];

    const row = document.createElement("div");
    row.className = "tool-grid-2";
    const diaF = createLabeledNumberField({
      id: "inp-sm-rivet-d",
      label: "RIVET SHANK DIAMETER D (IN)",
      initialValue: "0.125"
    });
    const gripF = createLabeledNumberField({
      id: "inp-sm-rivet-grip",
      label: "MATERIAL GRIP THICKNESS (IN — OPT)",
      initialValue: "0.080"
    });
    row.append(diaF.wrapEl, gripF.wrapEl);

    const presetBtns: [number, HTMLButtonElement][] = [];
    for (const [label, val] of rivetPresets) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tool-chip-btn";
      btn.textContent = label;
      btn.addEventListener("click", () => {
        diaF.inputEl.value = val;
        recalcRivet();
      });
      presetBtns.push([Number(val), btn]);
      chips.appendChild(btn);
    }

    diaF.wrapEl.appendChild(chips);
    formHost.append(row);

    const recalcRivet = (): void => {
      const diaVal = parseStrictToolDecimal(diaF.inputEl.value);
      for (const [pVal, btn] of presetBtns) {
        btn.classList.toggle("active", Math.abs(diaVal - pVal) < 1e-6);
      }
      const res = computeRivetShopProportions(
        diaVal,
        parseStrictToolDecimal(gripF.inputEl.value)
      );
      shell.setFormula(res.equation, res.substituted);
      if (!res.ok) {
        shell.setOutput({
          label: "RIVET SHOP PROPORTIONS",
          primary: res.error ?? "ENTER POSITIVE DIAMETER",
          warning: true
        });
        return;
      }
      shell.setOutput({
        label: "DRIVEN SHOP HEAD (1.5D DIA × 0.5D HEIGHT)",
        primary: `${res.shopHeadDiaIn.toFixed(4)}" DIA  ×  ${res.shopHeadHeightIn.toFixed(4)}" HIGH`,
        secondary: [
          { label: "2.0D MIN EDGE DIST", value: `${res.minEdgeDistIn.toFixed(4)}"` },
          {
            label: "4D – 6D PITCH RANGE",
            value: `${res.pitchMinIn.toFixed(3)}" – ${res.pitchMaxIn.toFixed(3)}"`
          },
          {
            label: "UNCUT LENGTH (G + 1.5D)",
            value:
              res.uncutLengthIn !== null
                ? `${res.uncutLengthIn.toFixed(4)}"`
                : "---"
          }
        ]
      });
    };

    diaF.inputEl.addEventListener("input", recalcRivet);
    gripF.inputEl.addEventListener("input", recalcRivet);
    recalcRivet();
  };

  bendTab.addEventListener("click", () => {
    mode = "bend";
    renderMode();
  });
  rivetTab.addEventListener("click", () => {
    mode = "rivet";
    renderMode();
  });

  renderMode();
}
