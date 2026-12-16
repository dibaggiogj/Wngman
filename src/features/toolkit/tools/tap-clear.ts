import {
  createFourPartToolShell,
  createLabeledSelectField,
  createSegmentedPillBar
} from "../tool-shell";
import { formatFixedLeadingZero } from "./calc-math";
import {
  calculateTapAndClearance,
  THREAD_CATALOG,
  type ThreadSystem
} from "./tap-clear-data";

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "none" });

  let system: ThreadSystem = "imperial";
  let toughMaterial = false;

  const getOptionsForSystem = (sys: ThreadSystem) =>
    THREAD_CATALOG.filter((t) => t.system === sys).map((t) => ({
      value: t.id,
      label: t.label
    }));

  const sizeField = createLabeledSelectField({
    id: "sel-tap-thread-size",
    label: "THREAD SIZE & PITCH",
    options: getOptionsForSystem("imperial"),
    initialValue: "1/4-20"
  });

  const rebuildSelect = (nextSys: ThreadSystem, defaultId: string): void => {
    sizeField.selectEl.replaceChildren();
    for (const opt of getOptionsForSystem(nextSys)) {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      sizeField.selectEl.appendChild(o);
    }
    sizeField.selectEl.value = defaultId;
  };

  const sysTabs = createSegmentedPillBar<ThreadSystem>(
    [
      { value: "imperial", label: "UNC / UNF (#4\u20131\")", id: "btn-tap-sys-imperial" },
      { value: "metric", label: "METRIC (M3\u2013M16)", id: "btn-tap-sys-metric" }
    ],
    system,
    (next) => {
      if (next === system) return;
      system = next;
      rebuildSelect(next, next === "imperial" ? "1/4-20" : "M6x1.0");
      recalc();
    }
  );

  const matTabs = createSegmentedPillBar<"standard" | "tough">(
    [
      { value: "standard", label: "STANDARD (75%)", id: "btn-tap-mat-std" },
      { value: "tough", label: "TOUGH / SS-TI (55\u201365%)", id: "btn-tap-mat-tough" }
    ],
    "standard",
    (next) => {
      toughMaterial = next === "tough";
      recalc();
    }
  );

  shell.inputsEl.append(sysTabs.rowEl, sizeField.wrapEl, matTabs.rowEl);

  const recalc = (): void => {
    const res = calculateTapAndClearance(sizeField.selectEl.value, toughMaterial);
    if (!res) {
      shell.setOutput({ label: "SELECT THREAD SIZE", primary: "---", state: "idle" });
      return;
    }

    const d = res.recommendedDrill;
    const actPctStr = `${formatFixedLeadingZero(res.actualEngagementPct, 1)}%`;
    const isMetric = res.thread.system === "metric";
    const primary = isMetric
      ? `${d.label} (${formatFixedLeadingZero(d.decimalIn, 4)}")`
      : `${d.label} \u2014 ${formatFixedLeadingZero(d.decimalIn, 4)}" (${formatFixedLeadingZero(d.mm, 2)} MM)`;

    shell.setOutput({
      label: `CUT-TAP DRILL \u2022 ${res.thread.label}`,
      primary,
      copyText: d.label,
      secondary: [
        {
          label: "ACTUAL ENGAGEMENT",
          value: `${actPctStr} (TARGET ${res.targetEngagementPct}%)`
        },
        {
          label: "IDEAL TAP BORE",
          value: isMetric
            ? `${formatFixedLeadingZero(res.idealTapDrillMm, 2)} MM (${formatFixedLeadingZero(res.idealTapDrillIn, 4)}")`
            : `${formatFixedLeadingZero(res.idealTapDrillIn, 4)}" (${formatFixedLeadingZero(res.idealTapDrillMm, 2)} MM)`
        },
        {
          label: "CLOSE-FIT CLEARANCE",
          value: isMetric
            ? `${res.closeFit.label} (${formatFixedLeadingZero(res.closeFit.decimalIn, 4)}")`
            : `${res.closeFit.label} \u2022 ${formatFixedLeadingZero(res.closeFit.decimalIn, 4)}" (${formatFixedLeadingZero(res.closeFit.mm, 2)} MM)`
        },
        {
          label: "FREE-FIT CLEARANCE",
          value: isMetric
            ? `${res.freeFit.label} (${formatFixedLeadingZero(res.freeFit.decimalIn, 4)}")`
            : `${res.freeFit.label} \u2022 ${formatFixedLeadingZero(res.freeFit.decimalIn, 4)}" (${formatFixedLeadingZero(res.freeFit.mm, 2)} MM)`
        }
      ]
    });
  };

  sizeField.selectEl.addEventListener("change", recalc);
  recalc();
}
