import {
  createFourPartToolShell,
  createLabeledNumberField,
  createSectionHeadWithAction,
  mkBtn,
  mkEl,
  pairEls,
  parseStrictToolDecimal,
  setBtnActive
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
  const eq = "\u0394PSI = PSI_start \u2212 PSI_end   |   PSI/MIN = \u0394PSI / (T_sec / 60)   |   PSI/HR = PSI/MIN \u00d7 60";

  const fail = (error: string, substituted: string, deltaPsi = 0): LeakRateResult => ({
    ok: false,
    isPressureRise: false,
    error,
    deltaPsi,
    elapsedSeconds: 0,
    elapsedMinutes: 0,
    psiPerMin: 0,
    psiPerHr: 0,
    equation: eq,
    substituted
  });

  if (!Number.isFinite(startPsi) || !Number.isFinite(endPsi)) return fail("ENTER START & END PSI", "START & END PSI");
  const mins = Number.isFinite(minutes) ? minutes : 0;
  const secs = Number.isFinite(seconds) ? seconds : 0;
  if (mins < 0 || secs < 0) return fail("TIME CANNOT BE NEGATIVE", "MIN & SEC \u2265 0");
  const elapsedSeconds = mins * 60 + secs;
  if (elapsedSeconds <= 0) return fail("TIME MUST EXCEED 00:00", "T = 0s", startPsi - endPsi);

  const elapsedMinutes = elapsedSeconds / 60;
  const deltaPsi = startPsi - endPsi;
  const psiPerMin = deltaPsi / elapsedMinutes;
  const psiPerHr = psiPerMin * 60;
  return {
    ok: true,
    isPressureRise: deltaPsi < 0,
    deltaPsi,
    elapsedSeconds,
    elapsedMinutes,
    psiPerMin,
    psiPerHr,
    equation: eq,
    substituted: `\u0394PSI = ${startPsi.toFixed(1)} \u2212 ${endPsi.toFixed(1)} = ${deltaPsi.toFixed(2)} PSI over ${elapsedSeconds.toFixed(0)}s (${elapsedMinutes.toFixed(2)} min) \u2192 ${psiPerMin.toFixed(2)} PSI/MIN (${psiPerHr.toFixed(1)} PSI/HR)`
  };
}

export function renderTool(bodyEl: HTMLElement): () => void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "collapsed" });

  let timerStartUtcMs: number | null = null;
  let timerAccSec = 0;

  const psiHead = createSectionHeadWithAction("GAUGE READINGS", "inp-tool-leak-start", "CLEAR", "btn-leak-clear", () => {
    stopTimer();
    timerAccSec = 0;
    startField.inputEl.value = "";
    endField.inputEl.value = "";
    minField.inputEl.value = "";
    secField.inputEl.value = "";
    recalc();
    startField.inputEl.focus();
  });

  const startField = createLabeledNumberField({ id: "inp-tool-leak-start", label: "START PSI", initialValue: "", placeholder: "45.0" });
  const endField = createLabeledNumberField({ id: "inp-tool-leak-end", label: "END PSI", initialValue: "", placeholder: "42.5" });
  const psiRow = pairEls("tool-pair-2", startField.wrapEl, endField.wrapEl);

  const timeLbl = mkEl("label", undefined, "ELAPSED TIME (MIN : SEC)");
  timeLbl.htmlFor = "inp-tool-leak-min";

  const minField = createLabeledNumberField({ id: "inp-tool-leak-min", label: "", initialValue: "", placeholder: "MM", numericOnly: true });
  minField.inputEl.setAttribute("aria-label", "ELAPSED MINUTES");
  const secField = createLabeledNumberField({ id: "inp-tool-leak-sec", label: "", initialValue: "", placeholder: "SS", numericOnly: true });
  secField.inputEl.setAttribute("aria-label", "ELAPSED SECONDS");

  const timerBtn = mkBtn("btn-secondary tool-min44", "START", undefined, "btn-leak-timer");
  const timeWrap = pairEls("field-group", timeLbl, pairEls("leak-time-row", minField.inputEl, mkEl("span", "tool-colon-sep", ":"), secField.inputEl, timerBtn));

  const timeChips = mkEl("div", "tool-grid-3x2");
  const presetBtns: [number, HTMLButtonElement][] = [];
  for (const presetMin of [1, 3, 5, 10, 15, 60]) {
    const btn = mkBtn("tool-chip-btn", `${presetMin} MIN`, () => {
      stopTimer();
      timerAccSec = presetMin * 60;
      minField.inputEl.value = String(presetMin);
      secField.inputEl.value = "00";
      recalc();
    });
    presetBtns.push([presetMin, btn]);
    timeChips.appendChild(btn);
  }

  shell.inputsEl.append(psiHead.rowEl, psiRow, timeWrap, timeChips);

  const syncTimerDigits = (): void => {
    if (timerStartUtcMs === null) return;
    const totalSec = Math.max(0, timerAccSec + Math.floor((Date.now() - timerStartUtcMs) / 1000));
    minField.inputEl.value = String(Math.floor(totalSec / 60));
    secField.inputEl.value = String(totalSec % 60).padStart(2, "0");
    recalc();
  };

  const stopTimer = (): void => {
    if (timerStartUtcMs !== null) {
      timerAccSec = Math.max(0, timerAccSec + Math.floor((Date.now() - timerStartUtcMs) / 1000));
      timerStartUtcMs = null;
    }
    timerBtn.textContent = "START";
    timerBtn.classList.remove("btn-primary");
    timerBtn.classList.add("btn-secondary");
  };

  timerBtn.addEventListener("click", () => {
    if (timerStartUtcMs !== null) {
      syncTimerDigits();
      stopTimer();
    } else {
      const curM = minField.inputEl.value.trim() ? parseStrictToolDecimal(minField.inputEl.value) : 0;
      const curS = secField.inputEl.value.trim() ? parseStrictToolDecimal(secField.inputEl.value) : 0;
      timerAccSec = (Number.isFinite(curM) && curM > 0 ? Math.floor(curM) * 60 : 0) +
        (Number.isFinite(curS) && curS > 0 ? Math.floor(curS) : 0);
      timerStartUtcMs = Date.now();
      timerBtn.textContent = "STOP";
      timerBtn.classList.remove("btn-secondary");
      timerBtn.classList.add("btn-primary");
      syncTimerDigits();
    }
  });

  const tickId = setInterval(() => {
    if (timerStartUtcMs !== null) syncTimerDigits();
  }, 250);

  const recalc = (): void => {
    const rawStart = startField.inputEl.value.trim();
    const rawEnd = endField.inputEl.value.trim();
    const rawMin = minField.inputEl.value.trim();
    const rawSec = secField.inputEl.value.trim();

    const mins = rawMin ? parseStrictToolDecimal(rawMin) : 0;
    const secs = rawSec ? parseStrictToolDecimal(rawSec) : 0;
    const hasTime = rawMin.length > 0 || rawSec.length > 0;
    for (const [pMin, btn] of presetBtns) {
      setBtnActive(btn, hasTime && secs === 0 && Math.abs(mins - pMin) < 1e-6);
    }

    const eq = "\u0394PSI = PSI_start \u2212 PSI_end   |   PSI/MIN = \u0394PSI / (T_sec / 60)   |   PSI/HR = PSI/MIN \u00d7 60";
    const startPsi = parseStrictToolDecimal(rawStart);
    const endPsi = parseStrictToolDecimal(rawEnd);
    const hasSyntaxErr =
      (rawStart.length > 0 && !Number.isFinite(startPsi)) ||
      (rawEnd.length > 0 && !Number.isFinite(endPsi)) ||
      (rawMin.length > 0 && (!Number.isFinite(mins) || mins < 0)) ||
      (rawSec.length > 0 && (!Number.isFinite(secs) || secs < 0));

    if ((!rawStart || !rawEnd || !hasTime) && !hasSyntaxErr) {
      shell.setFormula(eq, "ENTER START PSI, END PSI & ELAPSED TIME");
      shell.setOutput({ label: "LEAK / DECAY RATE", primary: "---", state: "idle" });
      return;
    }

    const res = computeLeakRate({ startPsi, endPsi, minutes: mins, seconds: secs });
    shell.setFormula(res.equation, res.substituted);

    if (!res.ok) {
      shell.setOutput({
        label: "CHECK LEAK INPUTS",
        primary: res.error ?? "CHECK INPUTS",
        state: "caution"
      });
      return;
    }

    const totalSec = Math.round(res.elapsedSeconds);
    const durTag = `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;

    if (res.isPressureRise) {
      const rise = Math.abs(res.deltaPsi);
      shell.setOutput({
        label: `PRESSURE GAIN \u2022 OVER ${durTag} (END > START)`,
        primary: `+${rise.toFixed(2)} PSI GAIN (+${Math.abs(res.psiPerMin).toFixed(2)} PSI/MIN)`,
        state: "caution",
        secondary: [
          { label: "NET \u0394PSI", value: `+${rise.toFixed(2)} PSI` },
          { label: "HOURLY RATE", value: `+${Math.abs(res.psiPerHr).toFixed(1)} PSI / HR` }
        ]
      });
      return;
    }

    const rateStr = res.psiPerMin.toFixed(2);
    shell.setOutput({
      label: `LEAK RATE \u2022 OVER ${durTag}`,
      primary: `${rateStr} PSI / MIN`,
      copyText: rateStr,
      secondary: [
        { label: "TOTAL DROP (\u0394PSI)", value: `${res.deltaPsi.toFixed(2)} PSI` },
        { label: "HOURLY RATE", value: `${res.psiPerHr.toFixed(1)} PSI / HR` }
      ]
    });
  };

  for (const el of [startField.inputEl, endField.inputEl]) el.addEventListener("input", recalc);
  for (const el of [minField.inputEl, secField.inputEl]) {
    el.addEventListener("input", () => {
      if (timerStartUtcMs !== null) stopTimer();
      recalc();
    });
  }
  recalc();

  return () => {
    clearInterval(tickId);
    timerStartUtcMs = null;
  };
}
