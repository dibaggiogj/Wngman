import { normalizeSmartInputText } from "@shared/lib/format";

export type CalcEvalOutcome =
  | {
      readonly ok: true;
      readonly value: number;
      readonly formatted: string;
      readonly expandedFormula: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface RationalInch {
  readonly num: number;
  readonly den: number;
}

export type FracMathOp = "+" | "-" | "*" | "/" | "halve";

export type FracEvalOutcome =
  | {
      readonly ok: true;
      readonly value: RationalInch;
      readonly reducedDisplay: string;
      readonly improperDisplay: string;
      readonly decimalInDisplay: string;
      readonly mmDisplay: string;
      readonly substitutedFormula: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

const MAX_SAFE_MAG = 9_007_199_254_740_991;

export function normalizeZero(val: number): number {
  return !Number.isFinite(val) ? val : Math.abs(val) < 1e-12 ? 0 : val;
}

export function formatLeadingZero(val: number, maxDecimals = 6): string {
  if (!Number.isFinite(val)) return "---";
  const clean = normalizeZero(val);
  if (clean === 0) return "0";
  const sign = clean < 0 ? "-" : "";
  const abs = Math.abs(clean);
  let body: string;
  if (abs >= 1e-4 && abs < 1e12) {
    const places = Math.max(0, Math.min(10, maxDecimals));
    body = abs.toFixed(places).replace(/\.?0+$/, "");
  } else if (abs >= 1e-8 && abs < 1e-4) {
    body = abs.toFixed(8).replace(/\.?0+$/, "");
  } else {
    body = abs.toExponential(4).replace(/\.?0+(e)/i, "$1").toUpperCase();
  }
  if (!body || body === "0") return "0";
  if (body.startsWith(".")) body = `0${body}`;
  return `${sign}${body}`;
}

export function formatFixedLeadingZero(val: number, decimals: number): string {
  if (!Number.isFinite(val)) return "---";
  const places = Math.max(0, Math.min(8, decimals));
  const rounded = Number(val.toFixed(places));
  const clean = Object.is(rounded, -0) || Math.abs(rounded) < Math.pow(10, -places) * 0.5 ? 0 : rounded;
  const raw = clean.toFixed(places);
  if (raw.startsWith(".")) return `0${raw}`;
  if (raw.startsWith("-.")) return `-0${raw.slice(1)}`;
  return raw;
}

export function formatSignedDelta(val: number, maxDecimals = 4): string {
  if (!Number.isFinite(val)) return "---";
  const clean = normalizeZero(val);
  if (clean === 0) return "0";
  const formatted = formatLeadingZero(Math.abs(clean), maxDecimals);
  return clean > 0 ? `+${formatted}` : `-${formatted}`;
}

export function parseSignedDecimal(raw: string): number | null {
  const normalized = normalizeSmartInputText(raw).trim();
  if (!normalized) return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? normalizeZero(parsed) : null;
}

interface CalcOperandToken {
  readonly kind: "num";
  readonly rawValue: number;
  readonly isPercent: boolean;
}

interface CalcOpToken {
  readonly kind: "op";
  readonly op: "+" | "-" | "*" | "/";
}

type CalcToken = CalcOperandToken | CalcOpToken;

function mapOperatorChar(ch: string): "+" | "-" | "*" | "/" | null {
  if (ch === "+") return "+";
  if (ch === "-" || ch === "\u2212") return "-";
  if (ch === "*" || ch === "\u00d7" || ch === "x" || ch === "X") return "*";
  if (ch === "/" || ch === "\u00f7") return "/";
  return null;
}

function opSymbol(op: "+" | "-" | "*" | "/"): string {
  return op === "*" ? "\u00d7" : op === "/" ? "\u00f7" : op === "-" ? "\u2212" : "+";
}

export function tokenizeShopCalc(exprRaw: string): {
  readonly ok: true;
  readonly tokens: readonly CalcToken[];
} | {
  readonly ok: false;
  readonly error: string;
} {
  const s = normalizeSmartInputText(exprRaw).trim();
  if (!s) return { ok: false, error: "ENTER NUMBER" };

  const tokens: CalcToken[] = [];
  let i = 0;

  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    const expectOperand = tokens.length === 0 || tokens[tokens.length - 1]!.kind === "op";
    const maybeOp = mapOperatorChar(ch);

    if (maybeOp && !expectOperand) {
      tokens.push({ kind: "op", op: maybeOp });
      i += 1;
      continue;
    }

    if (
      expectOperand &&
      (ch === "+" || ch === "-" || ch === "\u2212" || ch === "." || (ch >= "0" && ch <= "9"))
    ) {
      let sign = 1;
      if (ch === "+" || ch === "-" || ch === "\u2212") {
        if (ch !== "+") sign = -1;
        i += 1;
        while (i < s.length && /\s/.test(s[i]!)) i += 1;
      }
      const numMatch = /^(?:\d+\.?\d*|\.\d+)/.exec(s.slice(i));
      if (!numMatch) {
        return { ok: false, error: "INCOMPLETE EXPRESSION" };
      }
      const numStr = numMatch[0]!;
      i += numStr.length;
      if (s[i] === ".") {
        return { ok: false, error: "INVALID DECIMAL" };
      }
      const rawVal = Number(numStr) * sign;
      if (!Number.isFinite(rawVal)) {
        return { ok: false, error: "VALUE OUT OF RANGE" };
      }
      while (i < s.length && /\s/.test(s[i]!)) i += 1;
      let isPercent = false;
      if (s[i] === "%") {
        isPercent = true;
        i += 1;
      }
      tokens.push({ kind: "num", rawValue: normalizeZero(rawVal), isPercent });
      continue;
    }

    return { ok: false, error: "INVALID EXPRESSION" };
  }

  if (tokens.length === 0 || tokens[tokens.length - 1]!.kind === "op") {
    return { ok: false, error: "INCOMPLETE EXPRESSION" };
  }

  return { ok: true, tokens };
}

interface ReducedTerm {
  readonly value: number;
  readonly isStandalonePercent: boolean;
  readonly rawPercentNumber: number;
  readonly formulaText: string;
}

export function evaluateShopCalcExpression(exprRaw: string): CalcEvalOutcome {
  const tokenized = tokenizeShopCalc(exprRaw);
  if (!tokenized.ok) return tokenized;
  const { tokens } = tokenized;

  const addTerms: ReducedTerm[] = [];
  const addOps: ("+" | "-")[] = [];

  const firstTok = tokens[0] as CalcOperandToken;
  let curTerm: ReducedTerm = firstTok.isPercent
    ? {
        value: firstTok.rawValue / 100,
        isStandalonePercent: true,
        rawPercentNumber: firstTok.rawValue,
        formulaText: `(${formatLeadingZero(firstTok.rawValue)} / 100)`
      }
    : {
        value: firstTok.rawValue,
        isStandalonePercent: false,
        rawPercentNumber: 0,
        formulaText: formatLeadingZero(firstTok.rawValue)
      };

  for (let idx = 1; idx < tokens.length; idx += 2) {
    const opTok = tokens[idx] as CalcOpToken;
    const rhsTok = tokens[idx + 1] as CalcOperandToken;

    if (opTok.op === "*" || opTok.op === "/") {
      const rhsVal = rhsTok.isPercent ? rhsTok.rawValue / 100 : rhsTok.rawValue;
      const rhsExpr = rhsTok.isPercent
        ? `(${formatLeadingZero(rhsTok.rawValue)} / 100)`
        : formatLeadingZero(rhsTok.rawValue);

      if (opTok.op === "/" && rhsVal === 0) {
        return { ok: false, error: "DIVISION BY ZERO" };
      }
      const combined = opTok.op === "*" ? curTerm.value * rhsVal : curTerm.value / rhsVal;
      if (!Number.isFinite(combined)) {
        return { ok: false, error: "VALUE OUT OF RANGE" };
      }
      curTerm = {
        value: normalizeZero(combined),
        isStandalonePercent: false,
        rawPercentNumber: 0,
        formulaText: `(${curTerm.formulaText} ${opSymbol(opTok.op)} ${rhsExpr})`
      };
    } else {
      addTerms.push(curTerm);
      addOps.push(opTok.op);
      curTerm = rhsTok.isPercent
        ? {
            value: rhsTok.rawValue / 100,
            isStandalonePercent: true,
            rawPercentNumber: rhsTok.rawValue,
            formulaText: `(${formatLeadingZero(rhsTok.rawValue)} / 100)`
          }
        : {
            value: rhsTok.rawValue,
            isStandalonePercent: false,
            rawPercentNumber: 0,
            formulaText: formatLeadingZero(rhsTok.rawValue)
          };
    }
  }
  addTerms.push(curTerm);

  let acc = addTerms[0]!.value;
  let formulaAcc = addTerms[0]!.formulaText;

  for (let k = 0; k < addOps.length; k += 1) {
    const op = addOps[k]!;
    const rhs = addTerms[k + 1]!;
    let delta: number;
    let deltaExpr: string;

    if (rhs.isStandalonePercent) {
      delta = (acc * rhs.rawPercentNumber) / 100;
      deltaExpr = `(${formatLeadingZero(acc)} \u00d7 ${formatLeadingZero(rhs.rawPercentNumber)} / 100)`;
    } else {
      delta = rhs.value;
      deltaExpr = rhs.formulaText;
    }

    acc = op === "+" ? acc + delta : acc - delta;
    if (!Number.isFinite(acc)) {
      return { ok: false, error: "VALUE OUT OF RANGE" };
    }
    acc = normalizeZero(acc);
    formulaAcc = `${formulaAcc} ${opSymbol(op)} ${deltaExpr}`;
  }

  const formatted = formatLeadingZero(acc, 8);
  return {
    ok: true,
    value: acc,
    formatted,
    expandedFormula: `${formulaAcc} = ${formatted}`
  };
}

export function gcdInt(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function makeRational(numRaw: number, denRaw: number): RationalInch | null {
  if (!Number.isFinite(numRaw) || !Number.isFinite(denRaw)) return null;
  const nInt = Math.trunc(numRaw);
  const dInt = Math.trunc(denRaw);
  if (dInt === 0) return null;
  if (Math.abs(nInt) > MAX_SAFE_MAG || Math.abs(dInt) > MAX_SAFE_MAG) return null;
  if (nInt === 0) return { num: 0, den: 1 };
  const sign = (nInt < 0) !== (dInt < 0) ? -1 : 1;
  const absN = Math.abs(nInt);
  const absD = Math.abs(dInt);
  const g = gcdInt(absN, absD);
  return { num: sign * (absN / g), den: absD / g };
}

export function formatRationalMixed(r: RationalInch, withQuote = true): string {
  const q = withQuote ? '"' : "";
  if (r.num === 0) return `0${q}`;
  const sign = r.num < 0 ? "-" : "";
  const absN = Math.abs(r.num);
  if (r.den === 1) return `${sign}${absN}${q}`;
  const whole = Math.floor(absN / r.den);
  const rem = absN % r.den;
  if (whole === 0) return `${sign}${rem}/${r.den}${q}`;
  return `${sign}${whole}-${rem}/${r.den}${q}`;
}

export function parseFractionInchInput(raw: string): {
  readonly ok: true;
  readonly value: RationalInch;
} | {
  readonly ok: false;
  readonly error: string;
} {
  const cleaned = normalizeSmartInputText(raw, true)
    .trim()
    .replace(/(?:IN|")$/i, "")
    .trim();
  if (!cleaned) return { ok: false, error: "ENTER INCH VALUE" };

  // 1. Mixed fraction: "2 3/16", "2-3/16", "-1 5/8", "-1-5/8"
  const mixedMatch = /^([+-]?\d+)(?:\s+|-)\s*(\d+)\s*\/\s*(\d+)$/.exec(cleaned);
  if (mixedMatch) {
    const wholeRaw = Number.parseInt(mixedMatch[1]!, 10);
    const num = Number.parseInt(mixedMatch[2]!, 10);
    const den = Number.parseInt(mixedMatch[3]!, 10);
    if (den === 0) return { ok: false, error: "DENOMINATOR CANNOT BE ZERO" };
    const isNeg = mixedMatch[1]!.trim().startsWith("-");
    const absWhole = Math.abs(wholeRaw);
    const totalNum = (isNeg ? -1 : 1) * (absWhole * den + num);
    const r = makeRational(totalNum, den);
    return r ? { ok: true, value: r } : { ok: false, error: "FRACTION OUT OF RANGE" };
  }

  // 2. Simple fraction: "3/16", "-5/32"
  const fracMatch = /^([+-]?\d+)\s*\/\s*(\d+)$/.exec(cleaned);
  if (fracMatch) {
    const num = Number.parseInt(fracMatch[1]!, 10);
    const den = Number.parseInt(fracMatch[2]!, 10);
    if (den === 0) return { ok: false, error: "DENOMINATOR CANNOT BE ZERO" };
    const r = makeRational(num, den);
    return r ? { ok: true, value: r } : { ok: false, error: "FRACTION OUT OF RANGE" };
  }

  // 3. Whole integer or decimal inch: "3", "-0.25", "0.3125"
  const dec = parseSignedDecimal(cleaned);
  if (dec !== null) {
    const scale = 1_000_000;
    const scaled = Math.round(dec * scale);
    const r = makeRational(scaled, scale);
    return r ? { ok: true, value: r } : { ok: false, error: "VALUE OUT OF RANGE" };
  }

  return { ok: false, error: "ENTER FRACTION (E.G. 3/16 OR 1-5/16)" };
}

export function evaluateFractionMath(
  a: RationalInch,
  op: FracMathOp,
  b?: RationalInch
): FracEvalOutcome {
  let res: RationalInch | null = null;
  let eqLeft = "";

  if (op === "halve") {
    res = makeRational(a.num, a.den * 2);
    eqLeft = `(${formatRationalMixed(a)}) \u00f7 2`;
  } else {
    if (!b) return { ok: false, error: "ENTER TERM B" };
    if (op === "/" && b.num === 0) {
      return { ok: false, error: "DIVISION BY ZERO" };
    }
    if (op === "+") {
      res = makeRational(a.num * b.den + b.num * a.den, a.den * b.den);
    } else if (op === "-") {
      res = makeRational(a.num * b.den - b.num * a.den, a.den * b.den);
    } else if (op === "*") {
      res = makeRational(a.num * b.num, a.den * b.den);
    } else {
      res = makeRational(a.num * b.den, a.den * b.num);
    }
    eqLeft = `${formatRationalMixed(a)} ${opSymbol(op)} ${formatRationalMixed(b)}`;
  }

  if (!res) {
    return { ok: false, error: "FRACTION OUT OF RANGE" };
  }

  const decIn = res.num / res.den;
  const mm = decIn * 25.4;
  const reducedDisplay = formatRationalMixed(res, true);
  const improperDisplay =
    res.den === 1 ? `${res.num}"` : `${res.num}/${res.den}"`;
  const decimalInDisplay = `${formatFixedLeadingZero(decIn, 4)} IN`;
  const mmDisplay = `${formatFixedLeadingZero(mm, 3)} MM`;

  return {
    ok: true,
    value: res,
    reducedDisplay,
    improperDisplay,
    decimalInDisplay,
    mmDisplay,
    substitutedFormula: `${eqLeft} = ${reducedDisplay} (${improperDisplay})   |   ${formatFixedLeadingZero(decIn, 4)} \u00d7 25.4 = ${mmDisplay}`
  };
}
