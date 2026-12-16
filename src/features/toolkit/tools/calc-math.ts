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
  return clean > 0 ? `+${formatted}` : `\u2212${formatted}`;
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
