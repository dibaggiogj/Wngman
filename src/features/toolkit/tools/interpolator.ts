import type { InterpolatorPreset } from "@entities/toolkit/presets";
import {
  createCautionBanner,
  createFourPartToolShell,
  createLabeledNumberField,
  createSegmentedPillBar,
  createUnifiedPresetBar
} from "../tool-shell";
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
const SVG_NS = "http://www.w3.org/2000/svg";
const interpEq = (isXY: boolean): string =>
  isXY
    ? "Y = Y1 + ((X \u2212 X1) / (X2 \u2212 X1)) \u00d7 (Y2 \u2212 Y1)"
    : "X = X1 + ((Y \u2212 Y1) / (Y2 \u2212 Y1)) \u00d7 (X2 \u2212 X1)";

const txtField = (id: string, label: string, initialValue: string, placeholder: string, maxLength?: number) =>
  createLabeledNumberField({ id, label, initialValue, placeholder, textInputMode: true, ...(maxLength ? { maxLength } : {}) });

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

  const isXY = direction === "x_to_y";
  const a1 = isXY ? x1 : y1;
  const a2 = isXY ? x2 : y2;
  const b1 = isXY ? y1 : x1;
  const b2 = isXY ? y2 : x2;
  const da = a2 - a1;
  if (Math.abs(da) < 1e-12) {
    return {
      ok: false,
      error: isXY
        ? "X1 AND X2 CANNOT BE EQUAL (DIVISION BY ZERO)"
        : "Y1 AND Y2 CANNOT BE EQUAL IN FIND X FROM Y MODE",
      spanTable
    };
  }
  const t = (lookup - a1) / da;
  const out = normalizeZero(b1 + t * (b2 - b1));
  if (!Number.isFinite(out)) return { ok: false, error: "INTERPOLATED VALUE OUT OF RANGE", spanTable };
  const extrapolating = lookup < Math.min(a1, a2) - 1e-12 || lookup > Math.max(a1, a2) + 1e-12;
  const oSym = isXY ? "Y" : "X";
  return {
    ok: true,
    direction,
    inputValue: normalizeZero(lookup),
    outputValue: out,
    spanPct: normalizeZero(t * 100),
    extrapolating,
    equationText: interpEq(isXY),
    substitutedText: `${oSym} = ${formatLeadingZero(b1)} + ((${formatLeadingZero(lookup)} \u2212 ${formatLeadingZero(a1)}) / (${formatLeadingZero(a2)} \u2212 ${formatLeadingZero(a1)})) \u00d7 (${formatLeadingZero(b2)} \u2212 ${formatLeadingZero(b1)}) = ${formatLeadingZero(out)}`,
    spanTable
  };
}

function makeSignedInput(id: string, ariaLabel: string, placeholder: string): HTMLInputElement {
  const inp = createLabeledNumberField({ id, label: "", initialValue: "", placeholder, textInputMode: true }).inputEl;
  inp.setAttribute("aria-label", ariaLabel);
  return inp;
}

const makeSpanCell = (text: string): HTMLSpanElement => {
  const s = document.createElement("span");
  s.textContent = text;
  return s;
};

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Readonly<Record<string, string>>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

const svgLine = (x1: number, y1: number, x2: number, y2: number, stroke: string, w: string, dash?: string) =>
  svgEl("line", {
    x1: x1.toFixed(1), y1: y1.toFixed(1), x2: x2.toFixed(1), y2: y2.toFixed(1),
    stroke, "stroke-width": w, ...(dash ? { "stroke-dasharray": dash } : {})
  });

function renderLinearPlotSvg(
  svg: SVGSVGElement,
  x1: number | null,
  y1: number | null,
  x2: number | null,
  y2: number | null,
  solvedX?: number,
  solvedY?: number,
  extrapolating?: boolean
): void {
  svg.replaceChildren();
  const [xL, xR, yT, yB] = [28, 342, 14, 98];
  svg.append(
    svgLine(xL, yT, xL, yB, "var(--border-strong)", "1.5"),
    svgLine(xL, yB, xR, yB, "var(--border-strong)", "1.5")
  );
  if (x1 === null || y1 === null || x2 === null || y2 === null) {
    svg.appendChild(svgLine(54, 82, 316, 28, "var(--border-strong)", "1.5", "4 4"));
    return;
  }

  const allX = solvedX !== undefined ? [x1, x2, solvedX] : [x1, x2];
  const allY = solvedY !== undefined ? [y1, y2, solvedY] : [y1, y2];
  const [minX, maxX] = [Math.min(...allX), Math.max(...allX)];
  const [minY, maxY] = [Math.min(...allY), Math.max(...allY)];
  const mapX = (v: number): number =>
    maxX === minX ? (xL + xR) / 2 : xL + 20 + ((v - minX) / Math.max(maxX - minX, 1e-9)) * (xR - xL - 40);
  const mapY = (v: number): number =>
    maxY === minY ? (yT + yB) / 2 : yB - 12 - ((v - minY) / Math.max(maxY - minY, 1e-9)) * (yB - yT - 24);

  const [px1, py1, px2, py2] = [mapX(x1), mapY(y1), mapX(x2), mapY(y2)];
  svg.appendChild(svgLine(px1, py1, px2, py2, "var(--text)", "2"));

  const [segDx, segDy] = [px2 - px1, py2 - py1];
  const segLen = Math.hypot(segDx, segDy) || 1;
  const [nx, ny] = [(-segDy / segLen) * 4, (segDx / segLen) * 4];
  for (const frac of [0.25, 0.5, 0.75]) {
    const [tx, ty] = [px1 + segDx * frac, py1 + segDy * frac];
    svg.appendChild(svgLine(tx - nx, ty - ny, tx + nx, ty + ny, "var(--text-muted)", "1.4"));
  }

  if (solvedX !== undefined && solvedY !== undefined) {
    const [sx, sy] = [mapX(solvedX), mapY(solvedY)];
    if (extrapolating) {
      const near1 = Math.hypot(sx - px1, sy - py1) <= Math.hypot(sx - px2, sy - py2);
      svg.appendChild(svgLine(near1 ? px1 : px2, near1 ? py1 : py2, sx, sy, "var(--accent)", "2", "4 3"));
    }
    svg.append(
      svgLine(sx, sy, sx, yB, "var(--accent)", "1.2", "3 3"),
      svgLine(xL, sy, sx, sy, "var(--accent)", "1.2", "3 3")
    );
  }

  svg.append(
    svgEl("circle", { cx: px1.toFixed(1), cy: py1.toFixed(1), r: "3.6", fill: "var(--text)" }),
    svgEl("circle", { cx: px2.toFixed(1), cy: py2.toFixed(1), r: "3.6", fill: "var(--text)" })
  );
  if (solvedX !== undefined && solvedY !== undefined) {
    svg.appendChild(
      svgEl("circle", {
        cx: mapX(solvedX).toFixed(1), cy: mapY(solvedY).toFixed(1),
        r: "4.6", fill: "var(--accent)", stroke: "var(--bg-elev)", "stroke-width": "1.4"
      })
    );
  }
}

export function renderTool(bodyEl: HTMLElement): () => void {
  const shell = createFourPartToolShell(bodyEl, { formulaMode: "collapsed" });

  let direction: InterpolatorDirection = "x_to_y";
  let activePresetId = "";
  let xAxisLabel = "";
  let yAxisLabel = "";
  const customPcts: number[] = [];

  const inpX1 = makeSignedInput("inp-interp-x1", "POINT 1 X1", "E.G. 0");
  const inpY1 = makeSignedInput("inp-interp-y1", "POINT 1 Y1", "E.G. 0");
  const inpX2 = makeSignedInput("inp-interp-x2", "POINT 2 X2", "E.G. 100");
  const inpY2 = makeSignedInput("inp-interp-y2", "POINT 2 Y2", "E.G. 50");
  const ptInputs = [inpX1, inpY1, inpX2, inpY2] as const;

  const fLookup = txtField("inp-interp-lookup", "LOOKUP X", "", "E.G. 50");

  const presetBar = createUnifiedPresetBar({
    kind: "interpolator",
    modalTitle: "INTERPOLATOR PRESET",
    clearBtnId: "btn-interp-clear",
    isActive: (p) => p.id === activePresetId,
    onSelect: (p) => {
      activePresetId = p.id;
      xAxisLabel = p.xLabel ?? "";
      yAxisLabel = p.yLabel ?? "";
      ([p.x1, p.y1, p.x2, p.y2] as const).forEach((v, i) => {
        ptInputs[i]!.value = v !== undefined ? formatLeadingZero(v, 6) : "";
      });
      presetBar.refresh();
      recalc();
    },
    onDeleted: (deletedId) => { if (activePresetId === deletedId) activePresetId = ""; },
    onClear: () => {
      const active = presetBar.getActivePreset();
      if (!(active && active.x1 === undefined)) {
        activePresetId = xAxisLabel = yAxisLabel = "";
      }
      for (const el of ptInputs) el.value = "";
      fLookup.inputEl.value = "";
      presetBar.refresh();
      recalc();
    },
    renderEditorFields: (host, existing) => {
      const fName = txtField("inp-preset-interp-name", "PRESET NAME", existing?.name ?? "", "E.G. STRUT CHART", 32);
      const axisPair = document.createElement("div");
      axisPair.className = "tool-pair-2";
      const fXLbl = txtField("inp-preset-interp-xlabel", "X LABEL (OPTIONAL)", existing?.xLabel ?? xAxisLabel, "E.G. °F, V, IN", 16);
      const fYLbl = txtField("inp-preset-interp-ylabel", "Y LABEL (OPTIONAL)", existing?.yLabel ?? yAxisLabel, "E.G. PSI, %, DEG", 16);
      axisPair.append(fXLbl.wrapEl, fYLbl.wrapEl);

      const curHasPts = ptInputs.every((el) => parseSignedDecimal(el.value) !== null);
      let tplMode: "fixed" | "axes_only" = existing
        ? existing.x1 !== undefined ? "fixed" : "axes_only"
        : curHasPts ? "fixed" : "axes_only";

      const ptsBox = document.createElement("div");
      ptsBox.className = "tool-pair-2";
      const ptSpecs = [
        ["x1", "PT 1 — X1", existing?.x1, inpX1.value, "E.G. 0"],
        ["y1", "PT 1 — Y1", existing?.y1, inpY1.value, "E.G. 0"],
        ["x2", "PT 2 — X2", existing?.x2, inpX2.value, "E.G. 100"],
        ["y2", "PT 2 — Y2", existing?.y2, inpY2.value, "E.G. 50"]
      ] as const;
      const eFields = ptSpecs.map(([key, lbl, exVal, curVal, ph]) => {
        const f = txtField(`inp-preset-interp-${key}`, lbl, exVal !== undefined ? formatLeadingZero(exVal, 6) : curVal, ph);
        ptsBox.appendChild(f.wrapEl);
        return f;
      });
      ptsBox.classList.toggle("hidden", tplMode !== "fixed");

      const modeSeg = createSegmentedPillBar(
        [
          { value: "fixed" as const, label: "FIXED ENDPOINTS", id: "btn-preset-interp-fixed" },
          { value: "axes_only" as const, label: "AXIS LABELS ONLY", id: "btn-preset-interp-axes" }
        ],
        tplMode,
        (next) => { tplMode = next; ptsBox.classList.toggle("hidden", next !== "fixed"); }
      );

      host.append(fName.wrapEl, axisPair, modeSeg.rowEl, ptsBox);
      return (): Omit<InterpolatorPreset, "id"> | { readonly error: string } => {
        const name = fName.inputEl.value.trim();
        if (!name) return { error: "ENTER PRESET NAME" };
        const xL = fXLbl.inputEl.value.trim();
        const yL = fYLbl.inputEl.value.trim();
        const base = { name, ...(xL ? { xLabel: xL } : {}), ...(yL ? { yLabel: yL } : {}) };
        if (tplMode === "axes_only") return base;
        const pVals = eFields.map((f) => parseSignedDecimal(f.inputEl.value));
        if (pVals.some((v) => v === null)) return { error: "ENTER ALL 4 ENDPOINTS OR SELECT AXIS LABELS ONLY" };
        return { ...base, x1: pVals[0]!, y1: pVals[1]!, x2: pVals[2]!, y2: pVals[3]! };
      };
    }
  });

  const matrixWrap = document.createElement("div");
  matrixWrap.className = "interp-pt-matrix";
  const colHeadX = makeSpanCell("X");
  colHeadX.id = "interp-col-x";
  colHeadX.className = "interp-pt-colhead";
  const colHeadY = makeSpanCell("Y");
  colHeadY.id = "interp-col-y";
  colHeadY.className = "interp-pt-colhead";
  const rowLbl1 = makeSpanCell("PT 1");
  rowLbl1.className = "interp-pt-rowlbl";
  const rowLbl2 = makeSpanCell("PT 2");
  rowLbl2.className = "interp-pt-rowlbl";
  matrixWrap.append(makeSpanCell(""), colHeadX, colHeadY, rowLbl1, inpX1, inpY1, rowLbl2, inpX2, inpY2);

  const dirBar = createSegmentedPillBar<InterpolatorDirection>(
    [
      { value: "x_to_y", label: "FIND Y (X \u2192 Y)", id: "btn-interp-dir-y" },
      { value: "y_to_x", label: "FIND X (Y \u2192 X)", id: "btn-interp-dir-x" }
    ],
    direction,
    (next) => {
      if (next === direction) return;
      const vals = [...ptInputs, fLookup.inputEl].map((el) => parseSignedDecimal(el.value));
      if (vals.every((v): v is number => v !== null)) {
        const curRes = computeLinearInterpolation({
          x1: vals[0]!, y1: vals[1]!, x2: vals[2]!, y2: vals[3]!, lookup: vals[4]!, direction, customPcts
        });
        if (curRes.ok) fLookup.inputEl.value = formatLeadingZero(curRes.outputValue, 6);
      }
      direction = next;
      recalc();
    }
  );

  const svgWrap = document.createElement("div");
  svgWrap.className = "tool-svg-diagram";
  const plotSvg = svgEl("svg", { id: "interp-svg-plot", viewBox: "0 0 360 116", role: "img", "aria-label": "2-POINT LINEAR INTERPOLATION PLOT" });
  svgWrap.appendChild(plotSvg);

  const extrapBanner = createCautionBanner("EXTRAPOLATING", "interp-extrap-banner");
  shell.inputsEl.append(presetBar.rootEl, matrixWrap, dirBar.rowEl, fLookup.wrapEl, svgWrap, extrapBanner);

  const spanCard = document.createElement("div");
  spanCard.className = "tool-formula-box";
  const spanTitle = document.createElement("div");
  spanTitle.className = "tool-formula-head";
  spanTitle.textContent = "SPAN CHECKPOINTS (25% / 50% / 75% + CUSTOM %)";

  const addPctRow = document.createElement("div");
  addPctRow.className = "interp-add-row";
  const pctInput = makeSignedInput("inp-interp-custom-pct", "CUSTOM SPAN PERCENT", "CUSTOM % (E.G. 10)");
  pctInput.className = "interp-pct-input";
  const addPctBtn = document.createElement("button");
  addPctBtn.type = "button";
  addPctBtn.id = "btn-interp-add-pct";
  addPctBtn.className = "btn-secondary tool-min44";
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
    head.append(
      makeSpanCell("SPAN %"),
      makeSpanCell(xAxisLabel ? `X (${xAxisLabel})` : "X VALUE"),
      makeSpanCell(yAxisLabel ? `Y (${yAxisLabel})` : "Y VALUE"),
      makeSpanCell("")
    );
    spanTableHost.appendChild(head);

    if (!validEndpoints || !rows.length) {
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
          if (idx !== -1) { customPcts.splice(idx, 1); recalc(); }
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

  const eqForDir = (): string => interpEq(direction === "x_to_y");

  const recalc = (): void => {
    colHeadX.textContent = xAxisLabel ? `X (${xAxisLabel})` : "X";
    colHeadY.textContent = yAxisLabel ? `Y (${yAxisLabel})` : "Y";
    const isXY = direction === "x_to_y";
    const inAxisUnit = isXY ? xAxisLabel : yAxisLabel;
    const outAxisUnit = isXY ? yAxisLabel : xAxisLabel;
    fLookup.labelEl.textContent = `LOOKUP ${isXY ? "X" : "Y"}${inAxisUnit ? ` (${inAxisUnit})` : ""}`;

    const rawAll = [...ptInputs.map((i) => i.value), fLookup.inputEl.value];
    const [x1, y1, x2, y2, lookup] = rawAll.map(parseSignedDecimal) as [
      number | null, number | null, number | null, number | null, number | null
    ];
    const endpointsValid = x1 !== null && y1 !== null && x2 !== null && y2 !== null;
    const hasSyntaxGarbage = rawAll.some((r, idx) => r.trim().length > 0 && [x1, y1, x2, y2, lookup][idx] === null);

    if (!endpointsValid || lookup === null) {
      extrapBanner.classList.add("hidden");
      renderLinearPlotSvg(plotSvg, x1, y1, x2, y2);
      renderSpanRows(endpointsValid ? buildLinearSpanTable(x1, y1, x2, y2, customPcts) : [], endpointsValid);
      shell.setOutput({
        label: hasSyntaxGarbage ? "CHECK NUMERIC INPUTS" : "INTERPOLATED OUTPUT",
        primary: "---",
        state: hasSyntaxGarbage ? "caution" : "idle"
      });
      shell.setFormula(eqForDir(), "ENTER ENDPOINTS & LOOKUP VALUE");
      return;
    }

    const res = computeLinearInterpolation({ x1, y1, x2, y2, lookup, direction, customPcts });
    renderSpanRows(res.spanTable, true);

    if (!res.ok) {
      extrapBanner.classList.add("hidden");
      renderLinearPlotSvg(plotSvg, x1, y1, x2, y2);
      shell.setOutput({ label: res.error, primary: "---", state: "caution" });
      shell.setFormula(eqForDir(), res.error);
      return;
    }

    extrapBanner.classList.toggle("hidden", !res.extrapolating);
    renderLinearPlotSvg(
      plotSvg, x1, y1, x2, y2,
      isXY ? res.inputValue : res.outputValue,
      isXY ? res.outputValue : res.inputValue,
      res.extrapolating
    );

    const outStr = formatLeadingZero(res.outputValue, 6);
    shell.setOutput({
      label: isXY ? "INTERPOLATED Y (X \u2192 Y)" : "INTERPOLATED X (Y \u2192 X)",
      primary: `${isXY ? "Y" : "X"} = ${outStr}${outAxisUnit ? ` ${outAxisUnit}` : ""} \u2022 ${formatLeadingZero(res.spanPct, 2)}% SPAN`,
      copyText: outStr,
      secondary: [
        { label: `LOOKUP ${isXY ? "X" : "Y"}`, value: `${formatLeadingZero(res.inputValue, 6)}${inAxisUnit ? ` ${inAxisUnit}` : ""}` },
        { label: "SPAN", value: `${formatLeadingZero(res.spanPct, 2)}%` }
      ]
    });
    shell.setFormula(res.equationText, res.substitutedText);
  };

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
  for (const inp of ptInputs) {
    inp.addEventListener("input", () => {
      const active = presetBar.getActivePreset();
      if (active && active.x1 !== undefined) { activePresetId = ""; presetBar.refresh(); }
      recalc();
    });
  }
  fLookup.inputEl.addEventListener("input", recalc);
  recalc();

  return () => presetBar.destroy();
}
