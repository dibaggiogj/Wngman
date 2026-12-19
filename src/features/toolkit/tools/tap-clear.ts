import {
  createBorderedPillToggle,
  createFourPartToolShell,
  createSegmentedPillBar,
  selFld
} from "../tool-shell";
import { formatFixedLeadingZero } from "./calc-math";
import {
  calculateTapAndClearance,
  THREAD_CATALOG,
  type StandardDrillBit,
  type ThreadSystem
} from "./tap-clear-data";

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "none" });

  let system: ThreadSystem = "imperial";
  let toughMaterial = false;

  const getOptionsForSystem = (sys: ThreadSystem) =>
    THREAD_CATALOG.filter((t) => t.system === sys).map((t) => ({ value: t.id, label: t.label }));

  const sizeField = selFld(
    "sel-tap-thread-size",
    "THREAD SIZE & PITCH",
    getOptionsForSystem("imperial"),
    "1/4-20"
  );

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
      { value: "imperial", label: 'UNC / UNF (#4\u20131")', id: "btn-tap-sys-imperial" },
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

  const matTabs = createBorderedPillToggle<"standard" | "tough">(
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

  shell.topTabsSlotEl.appendChild(sysTabs.rowEl);
  shell.inputsEl.append(sizeField.wrapEl, matTabs.rowEl);

  const fmtIn = (v: number): string => `${formatFixedLeadingZero(v, 4)}"`;
  const fmtMm = (v: number): string => `${formatFixedLeadingZero(v, 2)} MM`;
  const fmtBit = (
    b: Pick<StandardDrillBit, "label" | "decimalIn" | "mm">,
    metric: boolean,
    sep: string
  ): string =>
    metric
      ? `${b.label} (${fmtIn(b.decimalIn)})`
      : `${b.label} ${sep} ${fmtIn(b.decimalIn)} (${fmtMm(b.mm)})`;

  const recalc = (): void => {
    const res = calculateTapAndClearance(sizeField.selectEl.value, toughMaterial);
    if (!res)
      return shell.setOutput({ label: "SELECT THREAD SIZE", primary: "---", state: "idle" });

    const d = res.recommendedDrill;
    const isMetric = res.thread.system === "metric";
    shell.setOutput({
      label: `CUT-TAP DRILL \u2022 ${res.thread.label}`,
      primary: fmtBit(d, isMetric, "\u2014"),
      copyText: d.label,
      secondary: [
        {
          label: "ACTUAL ENGAGEMENT",
          value: `${formatFixedLeadingZero(res.actualEngagementPct, 1)}% (TARGET ${res.targetEngagementPct}%)`
        },
        {
          label: "IDEAL TAP BORE",
          value: isMetric
            ? `${fmtMm(res.idealTapDrillMm)} (${fmtIn(res.idealTapDrillIn)})`
            : `${fmtIn(res.idealTapDrillIn)} (${fmtMm(res.idealTapDrillMm)})`
        },
        { label: "CLOSE-FIT CLEARANCE", value: fmtBit(res.closeFit, isMetric, "\u2022") },
        { label: "FREE-FIT CLEARANCE", value: fmtBit(res.freeFit, isMetric, "\u2022") }
      ]
    });
  };

  sizeField.selectEl.addEventListener("change", recalc);
  recalc();
}
