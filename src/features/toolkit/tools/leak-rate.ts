import {
  createFourPartToolShell,
  createLabeledNumberField,
  parseStrictToolDecimal
} from "../tool-shell";

export interface LeakRateInput {
  readonly startPsi: number;
  readonly endPsi: number;
  readonly minutes: number;
  readonly seconds: number;
}

export interface LeakRateResult {
  readonly ok: boolean;
  readonly isPressureRise: boolean;
  readonly error?: string;
  readonly deltaPsi: number;
  readonly elapsedSeconds: number;
  readonly elapsedMinutes: number;
  readonly psiPerMin: number;
  readonly psiPerHr: number;
  readonly equation: string;
  readonly substituted: string;
}

export function computeLeakRate(input: LeakRateInput): LeakRateResult {
  const { startPsi, endPsi, minutes, seconds } = input;
  const eq =
    "ΔPSI = PSI_start − PSI_end   |   PSI/MIN = ΔPSI / (T_sec / 60)   |   PSI/HR = PSI/MIN × 60";

  if (!Number.isFinite(startPsi) || !Number.isFinite(endPsi)) {
    return {
      ok: false,
      isPressureRise: false,
      error: "ENTER VALID START PSI AND END PSI VALUES",
      deltaPsi: 0,
      elapsedSeconds: 0,
      elapsedMinutes: 0,
      psiPerMin: 0,
      psiPerHr: 0,
      equation: eq,
      substituted: "AWAITING START & END PSI"
    };
  }

  const mins = Number.isFinite(minutes) ? minutes : 0;
  const secs = Number.isFinite(seconds) ? seconds : 0;
  if (mins < 0 || secs < 0) {
    return {
      ok: false,
      isPressureRise: false,
      error: "ELAPSED MINUTES AND SECONDS CANNOT BE NEGATIVE",
      deltaPsi: 0,
      elapsedSeconds: 0,
      elapsedMinutes: 0,
      psiPerMin: 0,
      psiPerHr: 0,
      equation: eq,
      substituted: "MINUTES & SECONDS MUST BE ≥ 0"
    };
  }

  const elapsedSeconds = mins * 60 + secs;
  if (elapsedSeconds <= 0) {
    return {
      ok: false,
      isPressureRise: false,
      error: "ELAPSED TIME MUST BE GREATER THAN 00:00",
      deltaPsi: startPsi - endPsi,
      elapsedSeconds: 0,
      elapsedMinutes: 0,
      psiPerMin: 0,
      psiPerHr: 0,
      equation: eq,
      substituted: "T_sec = 0s (DIVIDE-BY-ZERO BLOCKED)"
    };
  }

  const elapsedMinutes = elapsedSeconds / 60;
  const deltaPsi = startPsi - endPsi;
  const psiPerMin = deltaPsi / elapsedMinutes;
  const psiPerHr = psiPerMin * 60;
  const isPressureRise = deltaPsi < 0;

  const substituted = `ΔPSI = ${startPsi.toFixed(1)} − ${endPsi.toFixed(1)} = ${deltaPsi.toFixed(2)} PSI over ${elapsedSeconds.toFixed(0)}s (${elapsedMinutes.toFixed(2)} min) → ${psiPerMin.toFixed(2)} PSI/MIN (${psiPerHr.toFixed(1)} PSI/HR)`;

  return {
    ok: true,
    isPressureRise,
    deltaPsi,
    elapsedSeconds,
    elapsedMinutes,
    psiPerMin,
    psiPerHr,
    equation: eq,
    substituted
  };
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "COMPUTES TOTAL PRESSURE DROP (ΔPSI), PSI PER MINUTE & PSI PER HOUR FROM TIMED START/END GAUGE READINGS."
  );

  const psiRow = document.createElement("div");
  psiRow.className = "tool-grid-2";
  const startField = createLabeledNumberField({
    id: "inp-tool-leak-start",
    label: "START PRESSURE (PSI)",
    initialValue: "45.0"
  });
  const endField = createLabeledNumberField({
    id: "inp-tool-leak-end",
    label: "END PRESSURE (PSI)",
    initialValue: "42.5"
  });
  psiRow.append(startField.wrapEl, endField.wrapEl);

  const timeRow = document.createElement("div");
  timeRow.className = "tool-grid-2";
  const minField = createLabeledNumberField({
    id: "inp-tool-leak-min",
    label: "ELAPSED MINUTES (MM)",
    initialValue: "5"
  });
  const secField = createLabeledNumberField({
    id: "inp-tool-leak-sec",
    label: "ELAPSED SECONDS (SS)",
    initialValue: "0"
  });
  timeRow.append(minField.wrapEl, secField.wrapEl);

  const timeChips = document.createElement("div");
  timeChips.className = "tool-chip-row";
  const presetBtns: [number, HTMLButtonElement][] = [];
  for (const presetMin of [1, 3, 5, 10, 15, 60]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tool-chip-btn";
    btn.textContent = `${presetMin} MIN`;
    btn.addEventListener("click", () => {
      minField.inputEl.value = String(presetMin);
      secField.inputEl.value = "0";
      recalc();
    });
    presetBtns.push([presetMin, btn]);
    timeChips.appendChild(btn);
  }

  shell.inputsEl.append(psiRow, timeRow, timeChips);

  const recalc = (): void => {
    const mins = minField.inputEl.value.trim()
      ? parseStrictToolDecimal(minField.inputEl.value)
      : 0;
    const secs = secField.inputEl.value.trim()
      ? parseStrictToolDecimal(secField.inputEl.value)
      : 0;
    for (const [pMin, btn] of presetBtns) {
      btn.classList.toggle("active", secs === 0 && Math.abs(mins - pMin) < 1e-6);
    }
    const res = computeLeakRate({
      startPsi: parseStrictToolDecimal(startField.inputEl.value),
      endPsi: parseStrictToolDecimal(endField.inputEl.value),
      minutes: mins,
      seconds: secs
    });

    shell.setFormula(res.equation, res.substituted);

    if (!res.ok) {
      shell.setOutput({
        label: "LEAK RATE CHECK",
        primary: res.error ?? "CHECK INPUTS",
        warning: true
      });
      return;
    }

    if (res.isPressureRise) {
      const rise = Math.abs(res.deltaPsi);
      shell.setOutput({
        label: "PRESSURE RISE DETECTED (END PSI > START PSI)",
        primary: `PRESSURE ROSE +${rise.toFixed(2)} PSI (+${Math.abs(res.psiPerMin).toFixed(2)} PSI/MIN)`,
        warning: true,
        secondary: [
          { label: "NET ΔPSI", value: `+${rise.toFixed(2)} PSI RISE` },
          {
            label: "RATE / HR",
            value: `+${Math.abs(res.psiPerHr).toFixed(1)} PSI/HR`
          },
          {
            label: "ELAPSED",
            value: `${res.elapsedMinutes.toFixed(2)} MIN (${res.elapsedSeconds.toFixed(0)}S)`
          }
        ]
      });
      return;
    }

    shell.setOutput({
      label: "CALCULATED LEAK / DECAY RATE",
      primary: `${res.psiPerMin.toFixed(2)} PSI / MIN`,
      secondary: [
        { label: "TOTAL DROP (ΔPSI)", value: `${res.deltaPsi.toFixed(2)} PSI` },
        { label: "HOURLY RATE", value: `${res.psiPerHr.toFixed(1)} PSI / HR` },
        {
          label: "ELAPSED TIME",
          value: `${res.elapsedMinutes.toFixed(2)} MIN (${res.elapsedSeconds.toFixed(0)}S)`
        }
      ]
    });
  };

  for (const el of [
    startField.inputEl,
    endField.inputEl,
    minField.inputEl,
    secField.inputEl
  ]) {
    el.addEventListener("input", recalc);
  }

  recalc();
}
