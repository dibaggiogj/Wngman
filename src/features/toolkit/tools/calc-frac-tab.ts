import {
  evaluateFractionMath,
  formatRationalMixed,
  makeRational,
  parseFractionInchInput,
  type FracMathOp,
  type RationalInch
} from "./calc-math";

const FRAC_KEYS: readonly { readonly label: string; readonly r: RationalInch }[] = [
  { label: "1/2", r: { num: 1, den: 2 } },
  { label: "1/4", r: { num: 1, den: 4 } },
  { label: "1/8", r: { num: 1, den: 8 } },
  { label: "1/16", r: { num: 1, den: 16 } },
  { label: "1/32", r: { num: 1, den: 32 } },
  { label: "1/64", r: { num: 1, den: 64 } }
];

const OP_DEFS: readonly { readonly op: FracMathOp; readonly label: string }[] = [
  { op: "+", label: "+" },
  { op: "-", label: "\u2212" },
  { op: "*", label: "\u00d7" },
  { op: "/", label: "\u00f7" },
  { op: "halve", label: "HALVE" }
];

export interface FracMathPaneHandle {
  readonly paneEl: HTMLDivElement;
  readonly syncFormula: () => void;
}

export function mountFracMathPane(
  setFormula: (eq: string, sub: string) => void,
  isActiveTab: () => boolean
): FracMathPaneHandle {
  let activeTerm: "A" | "B" = "A";
  let fracOp: FracMathOp = "+";
  let lastValidResult: RationalInch | null = null;
  let currentFormulaSub = "";

  const paneEl = document.createElement("div");
  paneEl.className = "tool-modal-stack hidden";

  const termGrid = document.createElement("div");
  termGrid.className = "frac-term-grid";

  const makeTermCard = (which: "A" | "B", initialVal: string) => {
    const card = document.createElement("div");
    card.className = "frac-term-card";
    const head = document.createElement("div");
    head.className = "frac-term-head";
    const selBtn = document.createElement("button");
    selBtn.type = "button";
    selBtn.id = `btn-frac-select-${which.toLowerCase()}`;
    selBtn.className = "btn-secondary frac-select-btn";
    const clrBtn = document.createElement("button");
    clrBtn.type = "button";
    clrBtn.id = `btn-frac-clear-${which.toLowerCase()}`;
    clrBtn.className = "btn-secondary frac-clr-btn";
    clrBtn.setAttribute("aria-label", `CLEAR TERM ${which}`);
    clrBtn.textContent = "CLR";
    head.append(selBtn, clrBtn);

    const inp = document.createElement("input");
    inp.type = "text";
    inp.inputMode = "text";
    inp.autocomplete = "off";
    inp.setAttribute("autocorrect", "off");
    inp.spellcheck = false;
    inp.id = `inp-frac-term-${which.toLowerCase()}`;
    inp.setAttribute("aria-label", `TERM ${which} INCHES`);
    inp.value = initialVal;
    inp.placeholder = "E.G. 3/16 OR 1-5/16";
    card.append(head, inp);
    return { card, selBtn, clrBtn, inp };
  };

  const termA = makeTermCard("A", "1/8");
  const termB = makeTermCard("B", "3/16");
  termGrid.append(termA.card, termB.card);

  const opsRow = document.createElement("div");
  opsRow.className = "frac-ops-5";
  opsRow.dataset.singleRow = "true";
  const opBtns = new Map<FracMathOp, HTMLButtonElement>();

  for (const def of OP_DEFS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tool-chip-btn";
    b.dataset.fracOp = def.op;
    b.textContent = def.label;
    b.addEventListener("click", () => {
      fracOp = def.op;
      if (fracOp === "halve") activeTerm = "A";
      syncUi();
    });
    opBtns.set(def.op, b);
    opsRow.appendChild(b);
  }

  const fracKeysGrid = document.createElement("div");
  fracKeysGrid.className = "frac-keys-6";
  for (const fk of FRAC_KEYS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tool-chip-btn";
    b.dataset.fracAdd = fk.label;
    b.textContent = fk.label;
    b.setAttribute("aria-label", `ADD ${fk.label} INCH`);
    b.addEventListener("click", () => {
      const targetInp = activeTerm === "A" ? termA.inp : termB.inp;
      const curParsed = parseFractionInchInput(targetInp.value);
      const base = curParsed.ok ? curParsed.value : { num: 0, den: 1 };
      const next = makeRational(base.num * fk.r.den + fk.r.num * base.den, base.den * fk.r.den);
      if (next) {
        targetInp.value = formatRationalMixed(next, false);
        syncUi();
      }
    });
    fracKeysGrid.appendChild(b);
  }

  const fracUtilRow = document.createElement("div");
  fracUtilRow.className = "tsw-actions-2";
  const signToggleBtn = document.createElement("button");
  signToggleBtn.type = "button";
  signToggleBtn.id = "btn-frac-sign";
  signToggleBtn.className = "btn-secondary";
  signToggleBtn.textContent = "\u00b1 FLIP SIGN";
  signToggleBtn.addEventListener("click", () => {
    const targetInp = activeTerm === "A" ? termA.inp : termB.inp;
    const cur = parseFractionInchInput(targetInp.value);
    if (cur.ok && cur.value.num !== 0) {
      targetInp.value = formatRationalMixed({ num: -cur.value.num, den: cur.value.den }, false);
      syncUi();
    }
  });

  const useResBtn = document.createElement("button");
  useResBtn.type = "button";
  useResBtn.id = "btn-frac-use-result";
  useResBtn.className = "btn-secondary";
  useResBtn.textContent = "RESULT \u2192 TERM A";
  useResBtn.addEventListener("click", () => {
    if (lastValidResult) {
      termA.inp.value = formatRationalMixed(lastValidResult, false);
      activeTerm = "A";
      syncUi();
    }
  });
  fracUtilRow.append(signToggleBtn, useResBtn);

  const fracOutCard = document.createElement("div");
  fracOutCard.id = "frac-output-card";
  fracOutCard.className = "tool-output-card";
  const fracOutLbl = document.createElement("div");
  fracOutLbl.className = "tool-output-label";
  const fracTriGrid = document.createElement("div");
  fracTriGrid.className = "frac-tri-grid";

  const makeTriCell = (id: string, title: string) => {
    const cell = document.createElement("div");
    cell.className = "frac-tri-cell";
    const k = document.createElement("span");
    k.className = "frac-tri-k";
    k.textContent = title;
    const v = document.createElement("span");
    v.id = id;
    v.className = "frac-tri-v";
    cell.append(k, v);
    return { cell, v };
  };

  const cellFrac = makeTriCell("frac-out-reduced", "REDUCED FRACTION");
  const cellDec = makeTriCell("frac-out-decimal", "DECIMAL INCHES");
  const cellMm = makeTriCell("frac-out-mm", "MILLIMETERS");
  fracTriGrid.append(cellFrac.cell, cellDec.cell, cellMm.cell);
  fracOutCard.append(fracOutLbl, fracTriGrid);
  paneEl.append(termGrid, opsRow, fracKeysGrid, fracUtilRow, fracOutCard);

  const syncFormula = (): void => {
    setFormula("EXACT RATIONAL GCD REDUCTION   |   MM = IN \u00d7 25.4", currentFormulaSub);
  };

  const syncUi = (): void => {
    const isHalve = fracOp === "halve";
    termA.card.classList.toggle("is-selected", activeTerm === "A");
    termB.card.classList.toggle("is-selected", activeTerm === "B" && !isHalve);
    termB.card.classList.toggle("is-muted", isHalve);
    termB.inp.disabled = isHalve;
    termB.selBtn.disabled = isHalve;
    termB.clrBtn.disabled = isHalve;
    termA.selBtn.classList.toggle("active", activeTerm === "A");
    termB.selBtn.classList.toggle("active", activeTerm === "B" && !isHalve);
    termA.selBtn.textContent = activeTerm === "A" ? "TERM A \u2022 KEYS" : "TERM A";
    termB.selBtn.textContent = activeTerm === "B" && !isHalve ? "TERM B \u2022 KEYS" : "TERM B";
    for (const [opKey, btn] of opBtns.entries()) btn.classList.toggle("active", opKey === fracOp);

    const parsedA = parseFractionInchInput(termA.inp.value);
    const parsedB = isHalve ? null : parseFractionInchInput(termB.inp.value);

    const setInvalid = (msg: string): void => {
      lastValidResult = null;
      currentFormulaSub = msg;
      fracOutCard.classList.add("is-warning");
      fracOutLbl.textContent = msg;
      cellFrac.v.textContent = "---";
      cellDec.v.textContent = "---";
      cellMm.v.textContent = "---";
      if (isActiveTab()) syncFormula();
    };

    if (!parsedA.ok) return setInvalid(`TERM A: ${parsedA.error}`);
    if (!isHalve && parsedB && !parsedB.ok) return setInvalid(`TERM B: ${parsedB.error}`);

    const outcome = evaluateFractionMath(
      parsedA.value,
      fracOp,
      parsedB && parsedB.ok ? parsedB.value : undefined
    );
    if (!outcome.ok) return setInvalid(outcome.error);

    lastValidResult = outcome.value;
    currentFormulaSub = outcome.substitutedFormula;
    fracOutCard.classList.remove("is-warning");
    fracOutLbl.textContent = "EXACT RULER FRACTION, DECIMAL INCH & MILLIMETER RESULT";
    cellFrac.v.textContent = outcome.reducedDisplay;
    cellDec.v.textContent = outcome.decimalInDisplay;
    cellMm.v.textContent = outcome.mmDisplay;
    if (isActiveTab()) syncFormula();
  };

  termA.selBtn.addEventListener("click", () => { activeTerm = "A"; syncUi(); });
  termB.selBtn.addEventListener("click", () => { if (fracOp !== "halve") { activeTerm = "B"; syncUi(); } });
  termA.inp.addEventListener("focus", () => { activeTerm = "A"; syncUi(); });
  termB.inp.addEventListener("focus", () => { if (fracOp !== "halve") { activeTerm = "B"; syncUi(); } });
  termA.clrBtn.addEventListener("click", () => { activeTerm = "A"; termA.inp.value = "0"; syncUi(); });
  termB.clrBtn.addEventListener("click", () => { if (fracOp !== "halve") { activeTerm = "B"; termB.inp.value = "0"; syncUi(); } });
  termA.inp.addEventListener("input", syncUi);
  termB.inp.addEventListener("input", syncUi);
  syncUi();

  return { paneEl, syncFormula };
}
