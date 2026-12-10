import { createFourPartToolShell } from "../tool-shell";
import { formatLeadingZero, normalizeZero, parseSignedDecimal } from "./calc-math";

export type InterpolatorDirection = "x_to_y" | "y_to_x";

export interface SpanCheckpointRow {
  readonly pct: number;
  readonly isBuiltIn: boolean;
  readonly x: number;
  readonly y: number;
}

export type InterpolationOutcome =
  | {
      readonly ok: true;
      readonly direction: InterpolatorDirection;
      readonly inputValue: number;
      readonly outputValue: number;
      readonly spanPct: number;
      readonly extrapolating: boolean;
      readonly equationText: string;
      readonly substitutedText: string;
      readonly spanTable: readonly SpanCheckpointRow[];
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly spanTable: readonly SpanCheckpointRow[];
    };

const BUILT_IN_SPAN_PCTS = [25, 50, 75] as const;

export function buildLinearSpanTable(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  customPcts: readonly number[] = []
): readonly SpanCheckpointRow[] {
  if (![x1, y1, x2, y2].every(Number.isFinite)) return [];
  const builtInSet = new Set<number>(BUILT_IN_SPAN_PCTS);
  const allPcts = new Map<number, boolean>();
  for (const p of BUILT_IN_SPAN_PCTS) allPcts.set(p, true);
  for (const rawP of customPcts) {
    if (!Number.isFinite(rawP)) continue;
    const roundedP = normalizeZero(Number(rawP.toFixed(4)));
    if (!builtInSet.has(roundedP) && !allPcts.has(roundedP)) allPcts.set(roundedP, false);
  }
  return Array.from(allPcts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([pct, isBuiltIn]) => {
      const t = pct / 100;
      return {
        pct,
        isBuiltIn,
        x: normalizeZero(x1 + t * (x2 - x1)),
        y: normalizeZero(y1 + t * (y2 - y1))
      };
    });
}

export function computeLinearInterpolation(params: {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly lookup: number;
  readonly direction: InterpolatorDirection;
  readonly customPcts?: readonly number[];
}): InterpolationOutcome {
  const { x1, y1, x2, y2, lookup, direction } = params;
  const spanTable = buildLinearSpanTable(x1, y1, x2, y2, params.customPcts ?? []);

  if (![x1, y1, x2, y2, lookup].every(Number.isFinite)) {
    return { ok: false, error: "ENTER NUMERIC X1, Y1, X2, Y2 & LOOKUP VALUE", spanTable };
  }

  if (direction === "x_to_y") {
    const dx = x2 - x1;
    if (Math.abs(dx) < 1e-12) {
      return { ok: false, error: "X1 AND X2 CANNOT BE EQUAL (DIVISION BY ZERO)", spanTable };
    }
    const t = (lookup - x1) / dx;
    const outY = normalizeZero(y1 + t * (y2 - y1));
    if (!Number.isFinite(outY)) return { ok: false, error: "INTERPOLATED VALUE OUT OF RANGE", spanTable };
    const extrapolating = lookup < Math.min(x1, x2) - 1e-12 || lookup > Math.max(x1, x2) + 1e-12;
    return {
      ok: true,
      direction,
      inputValue: normalizeZero(lookup),
      outputValue: outY,
      spanPct: normalizeZero(t * 100),
      extrapolating,
      equationText: "Y = Y1 + ((X \u2212 X1) / (X2 \u2212 X1)) \u00d7 (Y2 \u2212 Y1)",
      substitutedText: `Y = ${formatLeadingZero(y1)} + ((${formatLeadingZero(lookup)} \u2212 ${formatLeadingZero(x1)}) / (${formatLeadingZero(x2)} \u2212 ${formatLeadingZero(x1)})) \u00d7 (${formatLeadingZero(y2)} \u2212 ${formatLeadingZero(y1)}) = ${formatLeadingZero(outY)}`,
      spanTable
    };
  }

  const dy = y2 - y1;
  if (Math.abs(dy) < 1e-12) {
    return { ok: false, error: "Y1 AND Y2 CANNOT BE EQUAL IN FIND X FROM Y MODE", spanTable };
  }
  const t = (lookup - y1) / dy;
  const outX = normalizeZero(x1 + t * (x2 - x1));
  if (!Number.isFinite(outX)) return { ok: false, error: "INTERPOLATED VALUE OUT OF RANGE", spanTable };
  const extrapolating = lookup < Math.min(y1, y2) - 1e-12 || lookup > Math.max(y1, y2) + 1e-12;
  return {
    ok: true,
    direction,
    inputValue: normalizeZero(lookup),
    outputValue: outX,
    spanPct: normalizeZero(t * 100),
    extrapolating,
    equationText: "X = X1 + ((Y \u2212 Y1) / (Y2 \u2212 Y1)) \u00d7 (X2 \u2212 X1)",
    substitutedText: `X = ${formatLeadingZero(x1)} + ((${formatLeadingZero(lookup)} \u2212 ${formatLeadingZero(y1)}) / (${formatLeadingZero(y2)} \u2212 ${formatLeadingZero(y1)})) \u00d7 (${formatLeadingZero(x2)} \u2212 ${formatLeadingZero(x1)}) = ${formatLeadingZero(outX)}`,
    spanTable
  };
}

function makeSignedTextField(id: string, labelText: string, initialValue: string) {
  const wrapEl = document.createElement("div");
  wrapEl.className = "field-group";
  const labelEl = document.createElement("label");
  labelEl.htmlFor = id;
  labelEl.textContent = labelText;
  const inputEl = document.createElement("input");
  inputEl.type = "text";
  inputEl.inputMode = "text";
  inputEl.autocomplete = "off";
  inputEl.spellcheck = false;
  inputEl.id = id;
  inputEl.value = initialValue;
  wrapEl.append(labelEl, inputEl);
  return { wrapEl, labelEl, inputEl };
}

function makeSpanCell(text: string): HTMLSpanElement {
  const s = document.createElement("span");
  s.textContent = text;
  return s;
}

export function renderTool(bodyEl: HTMLElement): void {
  const shell = createFourPartToolShell(
    bodyEl,
    "2-POINT LINEAR INTERPOLATOR FOR SERVICING CHARTS, TRANSDUCERS (4\u201320 MA / 0\u20135 V) & SPAN LINEARITY CHECKS."
  );

  let direction: InterpolatorDirection = "x_to_y";
  const customPcts: number[] = [];

  const gridPt1 = document.createElement("div");
  gridPt1.className = "tool-grid-2";
  const fX1 = makeSignedTextField("inp-interp-x1", "POINT 1 \u2014 X1", "4");
  const fY1 = makeSignedTextField("inp-interp-y1", "POINT 1 \u2014 Y1", "0");
  gridPt1.append(fX1.wrapEl, fY1.wrapEl);

  const gridPt2 = document.createElement("div");
  gridPt2.className = "tool-grid-2";
  const fX2 = makeSignedTextField("inp-interp-x2", "POINT 2 \u2014 X2", "20");
  const fY2 = makeSignedTextField("inp-interp-y2", "POINT 2 \u2014 Y2", "100");
  gridPt2.append(fX2.wrapEl, fY2.wrapEl);

  const lookupGrid = document.createElement("div");
  lookupGrid.className = "tool-grid-2";
  const fLookup = makeSignedTextField("inp-interp-lookup", "LOOKUP X VALUE", "12");

  const swapWrap = document.createElement("div");
  swapWrap.className = "field-group";
  const swapLbl = document.createElement("label");
  swapLbl.textContent = "LOOKUP DIRECTION";
  const swapBtn = document.createElement("button");
  swapBtn.type = "button";
  swapBtn.id = "btn-interp-swap";
  swapBtn.className = "btn-secondary";
  swapBtn.textContent = "FIND X FROM Y";
  swapWrap.append(swapLbl, swapBtn);
  lookupGrid.append(fLookup.wrapEl, swapWrap);

  const extrapBanner = document.createElement("div");
  extrapBanner.id = "interp-extrap-banner";
  extrapBanner.className = "q19-amber-banner hidden";
  extrapBanner.textContent = "EXTRAPOLATING OUTSIDE RANGE";
  shell.inputsEl.append(gridPt1, gridPt2, lookupGrid, extrapBanner);

  const spanCard = document.createElement("div");
  spanCard.className = "tool-formula-box";
  const spanTitle = document.createElement("div");
  spanTitle.className = "tool-formula-head";
  spanTitle.textContent = "SPAN CHECKPOINTS (25% / 50% / 75% + CUSTOM %)";

  const addPctRow = document.createElement("div");
  addPctRow.className = "interp-add-row";
  const pctInput = document.createElement("input");
  pctInput.type = "text";
  pctInput.inputMode = "text";
  pctInput.autocomplete = "off";
  pctInput.spellcheck = false;
  pctInput.id = "inp-interp-custom-pct";
  pctInput.className = "interp-pct-input";
  pctInput.placeholder = "CUSTOM % (E.G. 10 OR 90)";
  pctInput.setAttribute("aria-label", "CUSTOM SPAN PERCENT");

  const addPctBtn = document.createElement("button");
  addPctBtn.type = "button";
  addPctBtn.id = "btn-interp-add-pct";
  addPctBtn.className = "btn-secondary";
  addPctBtn.textContent = "+ ADD %";
  addPctRow.append(pctInput, addPctBtn);

  const spanTableHost = document.createElement("div");
  spanTableHost.id = "interp-span-table";
  spanTableHost.className = "interp-span-table";
  spanCard.append(spanTitle, addPctRow, spanTableHost);
  shell.rootEl.appendChild(spanCard);

  const renderSpanRows = (rows: readonly SpanCheckpointRow[], validEndpoints: boolean): void => {
    spanTableHost.replaceChildren();
    const head = document.createElement("div");
    head.className = "interp-span-row is-head";
    head.append(makeSpanCell("SPAN %"), makeSpanCell("X VALUE"), makeSpanCell("Y VALUE"), makeSpanCell(""));
    spanTableHost.appendChild(head);

    if (!validEndpoints || rows.length === 0) {
      for (const p of BUILT_IN_SPAN_PCTS) {
        const row = document.createElement("div");
        row.className = "interp-span-row";
        row.append(makeSpanCell(`${p}%`), makeSpanCell("---"), makeSpanCell("---"), makeSpanCell(""));
        spanTableHost.appendChild(row);
      }
      return;
    }

    for (const r of rows) {
      const row = document.createElement("div");
      row.className = "interp-span-row";
      row.dataset.spanPct = formatLeadingZero(r.pct, 4);
      const actCell = makeSpanCell("");
      if (!r.isBuiltIn) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-secondary btn-icon-sq";
        delBtn.setAttribute("aria-label", `REMOVE ${formatLeadingZero(r.pct, 2)}%`);
        delBtn.textContent = "\u2715";
        delBtn.addEventListener("click", () => {
          const idx = customPcts.findIndex((v) => Math.abs(v - r.pct) < 1e-6);
          if (idx !== -1) {
            customPcts.splice(idx, 1);
            recalc();
          }
        });
        actCell.appendChild(delBtn);
      }
      row.append(
        makeSpanCell(`${formatLeadingZero(r.pct, 2)}%`),
        makeSpanCell(formatLeadingZero(r.x, 4)),
        makeSpanCell(formatLeadingZero(r.y, 4)),
        actCell
      );
      spanTableHost.appendChild(row);
    }
  };

  const eqForDir = (): string =>
    direction === "x_to_y"
      ? "Y = Y1 + ((X \u2212 X1) / (X2 \u2212 X1)) \u00d7 (Y2 \u2212 Y1)"
      : "X = X1 + ((Y \u2212 Y1) / (Y2 \u2212 Y1)) \u00d7 (X2 \u2212 X1)";

  const recalc = (): void => {
    fLookup.labelEl.textContent = direction === "x_to_y" ? "LOOKUP X VALUE" : "LOOKUP Y VALUE";
    swapBtn.textContent = direction === "x_to_y" ? "FIND X FROM Y" : "FIND Y FROM X";

    const x1 = parseSignedDecimal(fX1.inputEl.value);
    const y1 = parseSignedDecimal(fY1.inputEl.value);
    const x2 = parseSignedDecimal(fX2.inputEl.value);
    const y2 = parseSignedDecimal(fY2.inputEl.value);
    const lookup = parseSignedDecimal(fLookup.inputEl.value);
    const endpointsValid = x1 !== null && y1 !== null && x2 !== null && y2 !== null;

    if (!endpointsValid || lookup === null) {
      extrapBanner.classList.add("hidden");
      shell.setOutput({ label: "ENTER NUMERIC ENDPOINTS & LOOKUP VALUE", primary: "---", warning: true });
      shell.setFormula(eqForDir(), "AWAITING VALID NUMERIC INPUTS");
      renderSpanRows(endpointsValid ? buildLinearSpanTable(x1, y1, x2, y2, customPcts) : [], endpointsValid);
      return;
    }

    const res = computeLinearInterpolation({ x1, y1, x2, y2, lookup, direction, customPcts });
    renderSpanRows(res.spanTable, true);

    if (!res.ok) {
      extrapBanner.classList.add("hidden");
      shell.setOutput({ label: res.error, primary: "---", warning: true });
      shell.setFormula(eqForDir(), res.error);
      return;
    }

    extrapBanner.classList.toggle("hidden", !res.extrapolating);
    const outSym = direction === "x_to_y" ? "Y" : "X";
    const inSym = direction === "x_to_y" ? "X" : "Y";
    shell.setOutput({
      label: direction === "x_to_y" ? "INTERPOLATED Y OUTPUT (X \u2192 Y)" : "INTERPOLATED X OUTPUT (Y \u2192 X)",
      primary: `${outSym} = ${formatLeadingZero(res.outputValue, 6)}`,
      secondary: [
        { label: `LOOKUP ${inSym}`, value: formatLeadingZero(res.inputValue, 6) },
        { label: "SPAN POSITION", value: `${formatLeadingZero(res.spanPct, 2)}%` }
      ]
    });
    shell.setFormula(res.equationText, res.substitutedText);
  };

  swapBtn.addEventListener("click", () => {
    const vals = [fX1, fY1, fX2, fY2, fLookup].map((f) => parseSignedDecimal(f.inputEl.value));
    if (vals.every((v): v is number => v !== null)) {
      const curRes = computeLinearInterpolation({
        x1: vals[0]!, y1: vals[1]!, x2: vals[2]!, y2: vals[3]!, lookup: vals[4]!, direction, customPcts
      });
      if (curRes.ok) fLookup.inputEl.value = formatLeadingZero(curRes.outputValue, 6);
    }
    direction = direction === "x_to_y" ? "y_to_x" : "x_to_y";
    recalc();
  });

  const addCustomPct = (): void => {
    const val = parseSignedDecimal(pctInput.value);
    if (val === null || customPcts.length >= 12) return;
    if (!BUILT_IN_SPAN_PCTS.includes(val as 25 | 50 | 75) && !customPcts.some((p) => Math.abs(p - val) < 1e-6)) {
      customPcts.push(val);
    }
    pctInput.value = "";
    recalc();
  };

  addPctBtn.addEventListener("click", addCustomPct);
  pctInput.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter") { ev.preventDefault(); addCustomPct(); }
  });
  for (const field of [fX1, fY1, fX2, fY2, fLookup]) field.inputEl.addEventListener("input", recalc);
  recalc();
}
