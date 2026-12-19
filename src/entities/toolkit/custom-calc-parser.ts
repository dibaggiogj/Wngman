import { normalizeSmartInputText } from "@shared/lib/format";

export const CUSTOM_CALC_MODES = ["formula", "solver"] as const;
export type CustomCalcMode = (typeof CUSTOM_CALC_MODES)[number];

export const CUSTOM_CALC_ANGLE_UNITS = ["deg", "rad"] as const;
export type CustomCalcAngleUnit = (typeof CUSTOM_CALC_ANGLE_UNITS)[number];

export const CUSTOM_CALC_ICONS = [
  "fx",
  "ruler",
  "gauge",
  "wrench",
  "bolt",
  "wave",
  "plane",
  "layers"
] as const;
export type CustomCalcIconId = (typeof CUSTOM_CALC_ICONS)[number];

export const MAX_FORMULA_EXPR_LEN = 240;
export const MAX_FORMULA_VARS = 12;
const MAX_AST_TOKENS = 128;
const MAX_AST_DEPTH = 32;

export type MathFunctionName =
  | "sqrt"
  | "abs"
  | "sin"
  | "cos"
  | "tan"
  | "asin"
  | "acos"
  | "atan"
  | "log"
  | "ln"
  | "round"
  | "min"
  | "max";

export type MathAstNode =
  | { readonly k: "n"; readonly v: number }
  | { readonly k: "c"; readonly n: "PI" | "E"; readonly v: number }
  | { readonly k: "v"; readonly n: string }
  | { readonly k: "u"; readonly op: "-" | "+"; readonly a: MathAstNode }
  | {
      readonly k: "b";
      readonly op: "+" | "-" | "*" | "/" | "^";
      readonly l: MathAstNode;
      readonly r: MathAstNode;
    }
  | { readonly k: "f"; readonly fn: MathFunctionName; readonly a: readonly MathAstNode[] };

export type ParsedEquationAst =
  | {
      readonly ok: true;
      readonly mode: "formula";
      readonly rhs: MathAstNode;
      readonly variables: readonly string[];
    }
  | {
      readonly ok: true;
      readonly mode: "solver";
      readonly lhs: MathAstNode;
      readonly rhs: MathAstNode;
      readonly variables: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

type Tok = readonly [k: "n" | "i" | "o" | "l" | "r" | "c", t: string, v?: number];

const FN_NAMES = new Set<MathFunctionName>([
  "sqrt",
  "abs",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "log",
  "ln",
  "round",
  "min",
  "max"
]);
const TRIG_CALL_RE = /\b(?:sin|cos|tan|asin|acos|atan)\s*\(/i;
export function expressionUsesTrig(exprRaw: string): boolean {
  return TRIG_CALL_RE.test(exprRaw);
}
const CTRL_RE = /[\p{Cc}\p{Cf}]/gu;
export const stripCalcCtrl = (s: string): string => s.replace(CTRL_RE, "");
const OP_MAP: Readonly<Record<string, string>> = {
  "+": "+",
  "-": "-",
  "\u2212": "-",
  "*": "*",
  "\u00d7": "*",
  "/": "/",
  "\u00f7": "/",
  "^": "^"
};

export function formatCalcNumber(val: number, maxDecimals = 6): string {
  if (!Number.isFinite(val)) return "ERR";
  if (val === 0) return "0";
  const sign = val < 0 ? "-" : "";
  const abs = Math.abs(val);
  let body =
    abs >= 1e-2 && abs < 1e12
      ? abs.toFixed(Math.max(0, Math.min(10, maxDecimals))).replace(/\.?0+$/, "")
      : abs >= 1e-10 && abs < 1e-2
        ? abs.toFixed(10).replace(/\.?0+$/, "")
        : abs
            .toExponential(4)
            .replace(/\.?0+(e)/i, "$1")
            .toUpperCase();
  if (!body || body === "0") return "0";
  if (body.startsWith(".")) body = `0${body}`;
  return `${sign}${body}`;
}

const fail = (error: string) => ({ ok: false as const, error });

function compileSide(
  exprRaw: string
):
  | { readonly ok: true; readonly ast: MathAstNode }
  | { readonly ok: false; readonly error: string } {
  const noWs = exprRaw.replace(/[\t\n\r ]/g, "");
  if (stripCalcCtrl(noWs) !== noWs) return fail("INVALID CHARACTER");
  const tokens: Tok[] = [];
  let depth = 0;
  const pushTok = (cur: Tok): string | null => {
    if (cur[0] === "l") depth += 1;
    else if (cur[0] === "r" && --depth < 0) return "UNBALANCED PARENTHESES";
    const prev = tokens[tokens.length - 1];
    if (prev) {
      const pConst = prev[0] === "i" && (prev[1] === "PI" || prev[1] === "E");
      if (
        (prev[0] === "n" || prev[0] === "r" || pConst) &&
        (cur[0] === "l" || cur[0] === "n" || cur[0] === "i") &&
        !(pConst && cur[0] === "l")
      ) {
        tokens.push(["o", "*"]);
      }
    }
    tokens.push(cur);
    return tokens.length > MAX_AST_TOKENS ? "FORMULA TOO LONG" : null;
  };

  let i = 0;
  while (i < exprRaw.length) {
    const ch = exprRaw[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const op = OP_MAP[ch];
    let err: string | null = null;
    if (ch === "(" || ch === ")" || ch === ",") {
      err = pushTok([ch === "(" ? "l" : ch === ")" ? "r" : "c", ch]);
      i += 1;
    } else if (op) {
      err = pushTok(["o", op]);
      i += 1;
    } else if (ch === "\u03c0" || ch === "\u03a0" || ch === "\u221a") {
      err = pushTok(["i", ch === "\u221a" ? "SQRT" : "PI"]);
      i += 1;
    } else if ((ch >= "0" && ch <= "9") || ch === ".") {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(exprRaw.slice(i));
      if (!m) return fail("INVALID NUMBER");
      const s = m[0]!;
      if (exprRaw[i + s.length] === ".") return fail("INVALID NUMBER");
      const v = Number(s);
      if (!Number.isFinite(v)) return fail("NUMBER OUT OF RANGE");
      err = pushTok(["n", s, v]);
      i += s.length;
    } else if (/[A-Za-z_]/.test(ch)) {
      const id = (/^[A-Za-z_][A-Za-z0-9_]*/.exec(exprRaw.slice(i))?.[0] ?? ch).toUpperCase();
      if (id.length > 24) return fail("VARIABLE TOO LONG");
      err = pushTok(["i", id]);
      i += id.length;
    } else {
      return fail(`INVALID CHARACTER '${ch}'`);
    }
    if (err) return fail(err);
  }
  if (tokens.length === 0) return fail("ENTER FORMULA");
  if (depth !== 0) return fail("UNBALANCED PARENTHESES");

  let pos = 0;
  const peek = (): Tok | undefined => tokens[pos];
  const take = (): Tok => tokens[pos++]!;
  const die = (m: string): never => {
    throw m;
  };

  const parseExpr = (d: number): MathAstNode => {
    if (d > MAX_AST_DEPTH) die("NESTING TOO DEEP");
    let l = parseMul(d + 1);
    while (peek()?.[0] === "o" && (peek()![1] === "+" || peek()![1] === "-")) {
      l = { k: "b", op: take()[1] as "+" | "-", l, r: parseMul(d + 1) };
    }
    return l;
  };
  const parseMul = (d: number): MathAstNode => {
    let l = parseUnary(d + 1);
    while (peek()?.[0] === "o" && (peek()![1] === "*" || peek()![1] === "/")) {
      l = { k: "b", op: take()[1] as "*" | "/", l, r: parseUnary(d + 1) };
    }
    return l;
  };
  const parseUnary = (d: number): MathAstNode => {
    if (d > MAX_AST_DEPTH) die("NESTING TOO DEEP");
    if (peek()?.[0] === "o" && (peek()![1] === "-" || peek()![1] === "+")) {
      return { k: "u", op: take()[1] as "-" | "+", a: parseUnary(d + 1) };
    }
    const base = parseAtom(d + 1);
    if (peek()?.[0] === "o" && peek()![1] === "^") {
      take();
      return { k: "b", op: "^", l: base, r: parseUnary(d + 1) };
    }
    return base;
  };
  const parseAtom = (d: number): MathAstNode => {
    const tok = peek();
    if (!tok) return die("INCOMPLETE FORMULA");
    if (tok[0] === "n") {
      take();
      return { k: "n", v: tok[2]! };
    }
    if (tok[0] === "l") {
      take();
      if (peek()?.[0] === "r") die("EMPTY '()'");
      const inner = parseExpr(d + 1);
      if (take()?.[0] !== "r") die("UNBALANCED PARENTHESES");
      return inner;
    }
    if (tok[0] === "i") {
      take();
      const upper = tok[1];
      const lower = upper.toLowerCase();
      const isCall = peek()?.[0] === "l";
      if (lower === "pi" || lower === "e") {
        if (isCall) die("PI AND E ARE RESERVED CONSTANTS");
        return { k: "c", n: lower === "pi" ? "PI" : "E", v: lower === "pi" ? Math.PI : Math.E };
      }
      if (FN_NAMES.has(lower as MathFunctionName)) {
        if (!isCall) die(`ADD '(...)' AFTER ${upper}`);
        take();
        if (peek()?.[0] === "r") die(`${upper}() NEEDS INPUT`);
        const a: MathAstNode[] = [parseExpr(d + 1)];
        while (peek()?.[0] === "c") {
          take();
          a.push(parseExpr(d + 1));
        }
        if (take()?.[0] !== "r") die("UNBALANCED PARENTHESES");
        const minA = lower === "min" || lower === "max" ? 2 : 1;
        const maxA = minA === 2 ? 8 : lower === "round" ? 2 : 1;
        if (a.length < minA || a.length > maxA) die(`${upper} INVALID ARGS`);
        return { k: "f", fn: lower as MathFunctionName, a };
      }
      if (isCall) die(`UNKNOWN FUNCTION ${upper}`);
      return { k: "v", n: upper };
    }
    return die(`UNEXPECTED '${tok[1]}'`);
  };

  try {
    const ast = parseExpr(0);
    return pos < tokens.length ? fail(`UNEXPECTED '${tokens[pos]![1]}'`) : { ok: true, ast };
  } catch (err: unknown) {
    return fail(typeof err === "string" ? err : "INVALID SYNTAX");
  }
}

function collectVars(node: MathAstNode, seen: Set<string>, out: string[]): boolean {
  if (node.k === "c") return true;
  if (node.k === "v") {
    if (!seen.has(node.n)) {
      seen.add(node.n);
      out.push(node.n);
    }
    return false;
  }
  if (node.k === "u") return collectVars(node.a, seen, out);
  if (node.k === "b") return collectVars(node.l, seen, out) || collectVars(node.r, seen, out);
  if (node.k === "f") {
    let hasC = false;
    for (const a of node.a) if (collectVars(a, seen, out)) hasC = true;
    return hasC;
  }
  return false;
}

export function parseEquationAst(expressionRaw: string, mode: CustomCalcMode): ParsedEquationAst {
  const trimmed = normalizeSmartInputText(expressionRaw).trim();
  if (!trimmed) return fail("ENTER FORMULA");
  if (trimmed.length > MAX_FORMULA_EXPR_LEN) return fail(`MAX ${MAX_FORMULA_EXPR_LEN} CHARS`);

  const parts = trimmed.split("=");
  if (mode === "formula") {
    if (parts.length > 1) return fail("REMOVE '=' OR SWITCH TO LHS = RHS");
    const r = compileSide(trimmed);
    if (!r.ok) return r;
    const vars: string[] = [];
    collectVars(r.ast, new Set(), vars);
    return vars.length > MAX_FORMULA_VARS
      ? fail(`MAX ${MAX_FORMULA_VARS} VARIABLES`)
      : { ok: true, mode: "formula", rhs: r.ast, variables: vars };
  }

  if (parts.length !== 2 || !parts[0]!.trim() || !parts[1]!.trim()) {
    return fail("ENTER ONE '=' BETWEEN SIDES");
  }
  const l = compileSide(parts[0]!);
  if (!l.ok) return l;
  const r = compileSide(parts[1]!);
  if (!r.ok) return r;

  const seen = new Set<string>();
  const vars: string[] = [];
  const hasConst = collectVars(l.ast, seen, vars) || collectVars(r.ast, seen, vars);
  if (vars.length === 0) {
    return fail(
      hasConst
        ? "PI AND E ARE RESERVED CONSTANTS — USE EXT, E1, OR VOLTS FOR A VARIABLE"
        : "ADD A VARIABLE TO SOLVE"
    );
  }
  return vars.length > MAX_FORMULA_VARS
    ? fail(`MAX ${MAX_FORMULA_VARS} VARIABLES`)
    : { ok: true, mode: "solver", lhs: l.ast, rhs: r.ast, variables: vars };
}

export function extractPreviewVariables(expressionRaw: string, mode: CustomCalcMode): string[] {
  const strict = parseEquationAst(expressionRaw, mode);
  if (strict.ok) return [...strict.variables];
  const seen = new Set<string>(),
    out: string[] = [];
  for (const m of expressionRaw.matchAll(/([A-Za-z_][A-Za-z0-9_]*)(\s*\()?/g)) {
    const u = m[1]!.toUpperCase(),
      l = u.toLowerCase();
    if (
      !m[2] &&
      u.length <= 24 &&
      l !== "pi" &&
      l !== "e" &&
      !FN_NAMES.has(l as MathFunctionName) &&
      !seen.has(u)
    ) {
      seen.add(u);
      if (out.push(u) >= MAX_FORMULA_VARS) break;
    }
  }
  return out;
}
