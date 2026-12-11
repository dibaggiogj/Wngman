import { createFourPartToolShell, createLabeledSelectField } from "../tool-shell";
import { formatFixedLeadingZero } from "./calc-math";
import {
  ASME_FULL_THREAD_FACTOR,
  calculateTapAndClearance,
  THREAD_CATALOG,
  type ThreadSystem
} from "./tap-clear-data";

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "ASME B1.1 UNC / UNF (#4-40\u20131\"-14) & ISO METRIC (M3\u2013M16) CUT-TAP & CLEARANCE DRILL REFERENCE."
  );

  let system: ThreadSystem = "imperial";
  let toughMaterial = false;

  const sysTabs = document.createElement("div");
  sysTabs.className = "q19-tabs-2";
  sysTabs.dataset.singleRow = "true";

  const impBtn = document.createElement("button");
  impBtn.type = "button";
  impBtn.id = "btn-tap-sys-imperial";
  impBtn.className = "q19-tab-btn active";
  impBtn.textContent = "UNC / UNF (#4\u20131\")";

  const metBtn = document.createElement("button");
  metBtn.type = "button";
  metBtn.id = "btn-tap-sys-metric";
  metBtn.className = "q19-tab-btn";
  metBtn.textContent = "METRIC (M3\u2013M16)";
  sysTabs.append(impBtn, metBtn);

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

  const toughBtn = document.createElement("button");
  toughBtn.type = "button";
  toughBtn.id = "btn-tap-tough-toggle";
  toughBtn.className = "tool-chip-btn btn-full";
  toughBtn.setAttribute("aria-pressed", "false");
  toughBtn.textContent = "55%\u201365% TOUGH MATERIAL (STAINLESS / TITANIUM): OFF";

  shell.inputsEl.append(sysTabs, sizeField.wrapEl, toughBtn);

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

  const recalc = (): void => {
    toughBtn.classList.toggle("active", toughMaterial);
    toughBtn.setAttribute("aria-pressed", String(toughMaterial));
    toughBtn.textContent = toughMaterial
      ? "55%\u201365% TOUGH MATERIAL (STAINLESS / TITANIUM): ON"
      : "55%\u201365% TOUGH MATERIAL (STAINLESS / TITANIUM): OFF";

    const res = calculateTapAndClearance(sizeField.selectEl.value, toughMaterial);
    if (!res) {
      shell.setOutput({ label: "SELECT THREAD SIZE", primary: "---", warning: true });
      return;
    }

    const d = res.recommendedDrill;
    const actPctStr = `${formatFixedLeadingZero(res.actualEngagementPct, 1)}%`;
    const targetTag = res.toughMaterial ? "55%\u201365% TOUGH MATL" : "75% STANDARD";

    shell.setOutput({
      label: `CUT-TAP DRILL (${res.thread.label} \u2022 TARGET ${targetTag})`,
      primary: `${d.label} \u2014 ${formatFixedLeadingZero(d.decimalIn, 4)}" (${formatFixedLeadingZero(d.mm, 2)} MM) \u2022 ${actPctStr} ACTUAL`,
      secondary: [
        {
          label: "ACTUAL % ENGAGEMENT",
          value: `${actPctStr} (TARGET ${res.targetEngagementPct}%)`
        },
        {
          label: "IDEAL TAP BORE",
          value: `${formatFixedLeadingZero(res.idealTapDrillIn, 4)}" (${formatFixedLeadingZero(res.idealTapDrillMm, 2)} MM)`
        },
        {
          label: "CLOSE-FIT CLEARANCE",
          value: `${res.closeFit.label} \u2022 ${formatFixedLeadingZero(res.closeFit.decimalIn, 4)}" (${formatFixedLeadingZero(res.closeFit.mm, 2)} MM)`
        },
        {
          label: "FREE-FIT CLEARANCE",
          value: `${res.freeFit.label} \u2022 ${formatFixedLeadingZero(res.freeFit.decimalIn, 4)}" (${formatFixedLeadingZero(res.freeFit.mm, 2)} MM)`
        }
      ]
    });

    if (res.thread.system === "imperial") {
      shell.setFormula(
        `% THREAD = ((D_major \u2212 D_drill) / (${ASME_FULL_THREAD_FACTOR} \u00d7 P)) \u00d7 100`,
        `((${formatFixedLeadingZero(res.thread.majorIn, 4)}" \u2212 ${formatFixedLeadingZero(d.decimalIn, 4)}") / (${ASME_FULL_THREAD_FACTOR} \u00d7 ${formatFixedLeadingZero(res.thread.pitchIn, 5)}")) \u00d7 100 = ${actPctStr}`
      );
    } else {
      shell.setFormula(
        `% THREAD = ((D_major \u2212 D_drill) / (${ASME_FULL_THREAD_FACTOR} \u00d7 P)) \u00d7 100`,
        `((${formatFixedLeadingZero(res.thread.majorMm, 2)} MM \u2212 ${formatFixedLeadingZero(d.mm, 2)} MM) / (${ASME_FULL_THREAD_FACTOR} \u00d7 ${formatFixedLeadingZero(res.thread.pitchMm, 2)} MM)) \u00d7 100 = ${actPctStr}`
      );
    }
  };

  impBtn.addEventListener("click", () => {
    if (system === "imperial") return;
    system = "imperial";
    impBtn.classList.add("active");
    metBtn.classList.remove("active");
    rebuildSelect("imperial", "1/4-20");
    recalc();
  });

  metBtn.addEventListener("click", () => {
    if (system === "metric") return;
    system = "metric";
    metBtn.classList.add("active");
    impBtn.classList.remove("active");
    rebuildSelect("metric", "M6x1.0");
    recalc();
  });

  toughBtn.addEventListener("click", () => {
    toughMaterial = !toughMaterial;
    recalc();
  });

  sizeField.selectEl.addEventListener("change", recalc);
  recalc();
}
