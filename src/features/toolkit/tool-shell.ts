import { setNonDanglingText } from "@shared/ui/two-display-text";

const PRESERVED_AVIATION_TOKENS: Readonly<Record<string, string>> = {
  faa: "FAA",
  ac: "AC",
  "a/c": "A/C",
  us: "US",
  ui: "UI",
  mm: "MM",
  awg: "AWG",
  dc: "DC",
  unf: "UNF",
  unc: "UNC",
  isa: "ISA",
  iso: "ISO",
  asme: "ASME",
  "b1.1": "B1.1",
  pa: "PA",
  da: "DA",
  oat: "OAT",
  amm: "AMM",
  srm: "SRM",
  tds: "TDS",
  utc: "UTC",
  id: "ID",
  psi: "PSI",
  "ohm's": "Ohm's",
  "v/i/r/p": "V/I/R/P",
  "part a": "Part A",
  "part b": "Part B",
  "4–20 ma": "4–20 mA",
  "0–5 v": "0–5 V",
  "Δpsi": "ΔPSI",
  "psi/min": "PSI/MIN",
  "psi/hr": "PSI/HR",
  "28v": "28V",
  "115v": "115V",
  "43.13-1b": "43.13-1B",
  "a–z": "A–Z",
  "a-z": "A-Z",
  "m3–m16": "M3–M16"
};

export function toAviationSentenceCase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /[a-z]/.test(trimmed)) return trimmed;
  const lowered = trimmed.toLowerCase().replace(/\u03b4/g, "\u0394");
  const capped = lowered.replace(
    /^([^a-z0-9]*)([a-z])/,
    (_m, pre: string, ch: string) => `${pre}${ch.toUpperCase()}`
  );
  return capped.replace(
    /(ohm's|v\/i\/r\/p|a\/c|part a|part b|4–20 ma|0–5 v|Δpsi|psi\/min|psi\/hr|43\.13-1b|b1\.1|m3–m16|a[–-]z|an\d+(?:[–-]an\d+)?|\b(?:faa|ac|us|ui|mm|awg|dc|unf|unc|isa|iso|asme|pa|da|oat|amm|srm|tds|utc|id|psi|28v|115v)\b)/gi,
    (tok) => PRESERVED_AVIATION_TOKENS[tok.toLowerCase()] ?? tok.toUpperCase()
  );
}

function setAtomicParenText(el: HTMLElement, text: string): void {
  if (!text.includes("(")) {
    el.textContent = text;
    return;
  }
  el.replaceChildren();
  for (const part of text.split(/(\([^()]+\))/g)) {
    if (!part) continue;
    if (part.startsWith("(") && part.endsWith(")")) {
      const span = document.createElement("span");
      span.className = "u-nowrap";
      span.textContent = part;
      el.appendChild(span);
    } else {
      el.appendChild(document.createTextNode(part));
    }
  }
}

export interface ToolKeyValueReadout {
  readonly label: string;
  readonly value: string;
}

export interface FourPartToolShell {
  readonly rootEl: HTMLDivElement;
  readonly purposeEl: HTMLDivElement;
  readonly inputsEl: HTMLDivElement;
  readonly outputCardEl: HTMLDivElement;
  readonly outputLabelEl: HTMLDivElement;
  readonly outputPrimaryEl: HTMLDivElement;
  readonly outputSubgridEl: HTMLDivElement;
  readonly formulaBoxEl: HTMLDivElement;
  readonly formulaEqEl: HTMLDivElement;
  readonly formulaSubEl: HTMLDivElement;
  readonly setOutput: (params: {
    readonly label: string;
    readonly primary: string;
    readonly warning?: boolean;
    readonly secondary?: readonly ToolKeyValueReadout[];
  }) => void;
  readonly setFormula: (equation: string, substituted: string) => void;
}

export function createFourPartToolShell(
  bodyEl: HTMLElement,
  purposeText: string,
  noticeBannerText?: string
): FourPartToolShell {
  const rootEl = document.createElement("div");
  rootEl.className = "tool-modal-stack";

  // (a) 1-line plain-English Sentence-case purpose header
  const purposeEl = document.createElement("div");
  purposeEl.className = "tool-purpose-banner";
  setNonDanglingText(purposeEl, toAviationSentenceCase(purposeText));
  rootEl.appendChild(purposeEl);

  if (noticeBannerText) {
    const noticeEl = document.createElement("div");
    noticeEl.className = "tool-notice-banner";
    setNonDanglingText(noticeEl, noticeBannerText);
    rootEl.appendChild(noticeEl);
  }

  // (b) Explicit labeled inputs, units & presets section
  const inputsEl = document.createElement("div");
  inputsEl.className = "tool-inputs-section";
  rootEl.appendChild(inputsEl);

  // (c) High-contrast tabular-nums primary output card
  const outputCardEl = document.createElement("div");
  outputCardEl.className = "tool-output-card tabular-nums";

  const outputLabelEl = document.createElement("div");
  outputLabelEl.className = "tool-output-label";

  const outputPrimaryEl = document.createElement("div");
  outputPrimaryEl.className = "tool-output-primary tabular-nums";

  const outputSubgridEl = document.createElement("div");
  outputSubgridEl.className = "tool-output-subgrid hidden";

  outputCardEl.append(outputLabelEl, outputPrimaryEl, outputSubgridEl);
  rootEl.appendChild(outputCardEl);

  // (d) Inline disclosed formula, constants & live substituted math
  const formulaBoxEl = document.createElement("div");
  formulaBoxEl.className = "tool-formula-box tabular-nums";

  const formulaHeadEl = document.createElement("div");
  formulaHeadEl.className = "tool-formula-head";
  formulaHeadEl.textContent = "DISCLOSED FORMULA & LIVE SUBSTITUTED MATH";

  const formulaEqEl = document.createElement("div");
  formulaEqEl.className = "tool-formula-eq";

  const formulaSubEl = document.createElement("div");
  formulaSubEl.className = "tool-formula-sub tabular-nums";

  formulaBoxEl.append(formulaHeadEl, formulaEqEl, formulaSubEl);
  rootEl.appendChild(formulaBoxEl);

  bodyEl.appendChild(rootEl);

  return {
    rootEl,
    purposeEl,
    inputsEl,
    outputCardEl,
    outputLabelEl,
    outputPrimaryEl,
    outputSubgridEl,
    formulaBoxEl,
    formulaEqEl,
    formulaSubEl,
    setOutput: ({ label, primary, warning = false, secondary = [] }) => {
      outputCardEl.classList.toggle("is-warning", warning);
      outputLabelEl.textContent = label;
      setAtomicParenText(outputPrimaryEl, primary);

      outputSubgridEl.innerHTML = "";
      if (secondary.length === 0) {
        outputSubgridEl.classList.add("hidden");
        return;
      }
      outputSubgridEl.classList.remove("hidden");
      for (const kv of secondary) {
        const cell = document.createElement("div");
        cell.className = "tool-output-kv";
        const kEl = document.createElement("span");
        kEl.className = "tool-output-kv-k";
        kEl.textContent = kv.label;
        const vEl = document.createElement("span");
        vEl.className = "tool-output-kv-v tabular-nums";
        setAtomicParenText(vEl, kv.value);
        cell.append(kEl, vEl);
        outputSubgridEl.appendChild(cell);
      }
    },
    setFormula: (equation: string, substituted: string) => {
      formulaEqEl.textContent = equation;
      formulaSubEl.textContent = substituted;
    }
  };
}

const STRICT_TOOL_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export function parseStrictToolDecimal(raw: string): number {
  const cleaned = raw.trim().replace(/\u2212/g, "-");
  if (!cleaned || !STRICT_TOOL_DECIMAL_RE.test(cleaned)) {
    return Number.NaN;
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : Number.NaN;
}

export function ensureLeadingZeroText(raw: string): string {
  return raw
    .trim()
    .replace(/^([+-]?)\.(\d)/, "$10.$2")
    .replace(/^-0(?:\.0+)?$/, "0");
}

export function createLabeledNumberField(params: {
  readonly id: string;
  readonly label: string;
  readonly initialValue: string;
  readonly placeholder?: string;
  readonly step?: string;
  readonly min?: string;
  readonly textInputMode?: boolean;
}): { readonly wrapEl: HTMLDivElement; readonly inputEl: HTMLInputElement } {
  const wrapEl = document.createElement("div");
  wrapEl.className = "field-group";

  const lbl = document.createElement("label");
  lbl.htmlFor = params.id;
  lbl.textContent = params.label;

  const inputEl = document.createElement("input");
  inputEl.id = params.id;
  if (params.textInputMode) {
    inputEl.type = "text";
    inputEl.inputMode = "text";
    inputEl.autocomplete = "off";
    inputEl.autocapitalize = "characters";
    inputEl.setAttribute("autocorrect", "off");
    inputEl.spellcheck = false;
  } else {
    inputEl.type = "number";
    inputEl.inputMode = "decimal";
    inputEl.step = params.step ?? "any";
    if (params.min !== undefined) {
      inputEl.min = params.min;
    }
  }
  inputEl.value = params.initialValue;
  if (params.placeholder) {
    inputEl.placeholder = params.placeholder;
  }

  wrapEl.append(lbl, inputEl);
  return { wrapEl, inputEl };
}

export function createLabeledSelectField<T extends string>(params: {
  readonly id: string;
  readonly label: string;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly initialValue: T;
}): { readonly wrapEl: HTMLDivElement; readonly selectEl: HTMLSelectElement } {
  const wrapEl = document.createElement("div");
  wrapEl.className = "field-group";

  const lbl = document.createElement("label");
  lbl.htmlFor = params.id;
  lbl.textContent = params.label;

  const selectEl = document.createElement("select");
  selectEl.id = params.id;
  for (const opt of params.options) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    selectEl.appendChild(o);
  }
  selectEl.value = params.initialValue;

  wrapEl.append(lbl, selectEl);
  return { wrapEl, selectEl };
}
