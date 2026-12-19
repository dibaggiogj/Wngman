import {
  formatCalcNumber,
  type CustomCalcAngleUnit,
  type MathAstNode
} from "@entities/toolkit/custom-calc-parser";
export * from "@entities/toolkit/custom-calc-parser";

const MAX_SOLVER_EVALS = 640;
const die = (m: string): never => {
  throw m;
};

function sinDeg(deg: number): number {
  const n = ((deg % 360) + 360) % 360;
  return n === 0 || n === 180
    ? 0
    : n === 30 || n === 150
      ? 0.5
      : n === 90
        ? 1
        : n === 210 || n === 330
          ? -0.5
          : n === 270
            ? -1
            : Math.sin((deg * Math.PI) / 180);
}

function evalTrigDeg(fn: "sin" | "cos" | "tan", deg: number): number {
  if (fn === "sin") return sinDeg(deg);
  if (fn === "cos") return sinDeg(deg + 90);
  const norm = ((deg % 360) + 360) % 360;
  if (norm === 90 || norm === 270) die("TANGENT UNDEFINED");
  return norm === 45 || norm === 225
    ? 1
    : norm === 135 || norm === 315
      ? -1
      : norm === 0 || norm === 180
        ? 0
        : Math.tan((deg * Math.PI) / 180);
}

export function evaluateAstNode(
  node: MathAstNode,
  vars: Readonly<Record<string, number>>,
  angleUnit: CustomCalcAngleUnit
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  const radToUnit = (r: number): number => (angleUnit === "deg" ? (r * 180) / Math.PI : r);

  const run = (n: MathAstNode): number => {
    let out: number;
    if (n.k === "n" || n.k === "c") {
      out = n.v;
    } else if (n.k === "v") {
      const v = vars[n.n];
      if (typeof v !== "number" || !Number.isFinite(v)) return die(`INVALID ${n.n}`);
      out = v;
    } else if (n.k === "u") {
      const a = run(n.a);
      out = n.op === "-" ? -a : a;
    } else if (n.k === "b") {
      const l = run(n.l),
        r = run(n.r);
      if (n.op === "+") out = l + r;
      else if (n.op === "-") out = l - r;
      else if (n.op === "*") out = l * r;
      else if (n.op === "/") {
        if (r === 0) die("DIVISION BY ZERO");
        out = l / r;
      } else {
        if (l === 0 && r < 0) die("DIVISION BY ZERO");
        if (l < 0 && !Number.isInteger(r)) die("INVALID FRACTIONAL POWER");
        out = Math.pow(l, r);
      }
    } else {
      const vals = n.a.map(run);
      const x = vals[0]!;
      switch (n.fn) {
        case "sqrt":
          if (x < 0) die("NEGATIVE SQUARE ROOT");
          out = Math.sqrt(x);
          break;
        case "abs":
          out = Math.abs(x);
          break;
        case "sin":
        case "cos":
        case "tan":
          if (angleUnit === "deg") out = evalTrigDeg(n.fn, x);
          else if (n.fn === "tan" && Math.abs(Math.cos(x)) < 1e-15) return die("TANGENT UNDEFINED");
          else out = Math[n.fn](x);
          break;
        case "asin":
        case "acos":
          if (x < -1 || x > 1) die(`${n.fn.toUpperCase()} DOMAIN -1..1`);
          out = radToUnit(Math[n.fn](x));
          break;
        case "atan":
          out = radToUnit(Math.atan(x));
          break;
        case "log":
        case "ln":
          if (x <= 0) die(`${n.fn.toUpperCase()} DOMAIN > 0`);
          out = n.fn === "log" ? Math.log10(x) : Math.log(x);
          break;
        case "round": {
          const p = vals.length > 1 ? vals[1]! : 0;
          if (!Number.isInteger(p) || p < 0 || p > 10) die("ROUND DECIMALS 0..10");
          const f = Math.pow(10, p);
          out = Math.round(x * f) / f;
          break;
        }
        case "min":
          out = Math.min(...vals);
          break;
        case "max":
          out = Math.max(...vals);
          break;
      }
    }
    if (!Number.isFinite(out)) die("VALUE OUT OF RANGE");
    return out;
  };

  try {
    return { ok: true, value: run(node) };
  } catch (err: unknown) {
    return { ok: false, error: typeof err === "string" ? err : "MATH ERROR" };
  }
}

export function formatAstDisplay(
  node: MathAstNode,
  subs?: Readonly<Record<string, number>>
): string {
  if (node.k === "n") return formatCalcNumber(node.v);
  if (node.k === "c") return subs ? formatCalcNumber(node.v) : node.n;
  if (node.k === "v") {
    const v = subs?.[node.n];
    return typeof v === "number" && Number.isFinite(v)
      ? v < 0
        ? `(${formatCalcNumber(v)})`
        : formatCalcNumber(v)
      : node.n;
  }
  if (node.k === "u") {
    return node.op === "-"
      ? `(-${formatAstDisplay(node.a, subs)})`
      : formatAstDisplay(node.a, subs);
  }
  if (node.k === "b") {
    return `(${formatAstDisplay(node.l, subs)} ${node.op} ${formatAstDisplay(node.r, subs)})`;
  }
  return `${node.fn.toUpperCase()}(${node.a.map((a) => formatAstDisplay(a, subs)).join(", ")})`;
}

function inspectVar(node: MathAstNode, v: string): [number, boolean] {
  if (node.k === "v") return [node.n === v ? 1 : 0, false];
  if (node.k === "n" || node.k === "c") return [0, false];
  if (node.k === "u") return inspectVar(node.a, v);
  if (node.k === "f") {
    let c = 0,
      nl = false;
    for (const a of node.a) {
      const [ac, an] = inspectVar(a, v);
      c += ac;
      nl ||= an;
    }
    return [c, nl || (c > 0 && /^(sin|cos|tan|abs|round|min|max)$/.test(node.fn))];
  }
  const [lc, ln] = inspectVar(node.l, v),
    [rc, rn] = inspectVar(node.r, v);
  return [
    lc + rc,
    ln ||
      rn ||
      ((node.op === "*" || node.op === "/") && lc > 0 && rc > 0) ||
      (node.op === "^" && (rc > 0 || (lc > 0 && !(node.r.k === "n" && node.r.v === 1))))
  ];
}

export interface SolverOutcome {
  readonly ok: boolean;
  readonly root?: number;
  readonly leftValue?: number;
  readonly rightValue?: number;
  readonly multipleSolutionsPossible: boolean;
  readonly error?: string;
}

export function solveEquationForVariable(params: {
  readonly lhs: MathAstNode;
  readonly rhs: MathAstNode;
  readonly targetVar: string;
  readonly knownVars: Readonly<Record<string, number>>;
  readonly angleUnit: CustomCalcAngleUnit;
  readonly allowNegative?: boolean;
  readonly initialGuess?: number | null;
}): SolverOutcome {
  const allowNeg = Boolean(params.allowNegative);
  const [lc, ln] = inspectVar(params.lhs, params.targetVar);
  const [rc, rn] = inspectVar(params.rhs, params.targetVar);
  const multi = ln || rn || lc + rc > 1;
  if (lc + rc === 0) {
    return {
      ok: false,
      multipleSolutionsPossible: false,
      error: `VARIABLE ${params.targetVar} NOT IN EQUATION`
    };
  }

  let evalCount = 0,
    lastErr = "";
  const env: Record<string, number> = { ...params.knownVars };
  type EvalSample = readonly [l: number, r: number, d: number, s: number];
  const evalAt = (x: number): EvalSample | null => {
    if (evalCount >= MAX_SOLVER_EVALS || !Number.isFinite(x)) return null;
    evalCount += 1;
    env[params.targetVar] = x;
    const lr = evaluateAstNode(params.lhs, env, params.angleUnit);
    if (!lr.ok) {
      lastErr = lr.error;
      return null;
    }
    const rr = evaluateAstNode(params.rhs, env, params.angleUnit);
    if (!rr.ok) {
      lastErr = rr.error;
      return null;
    }
    const d = lr.value - rr.value;
    return Number.isFinite(d)
      ? [lr.value, rr.value, d, Math.max(1, Math.abs(lr.value), Math.abs(rr.value))]
      : null;
  };

  const idPts = (allowNeg ? [-3.17, 0.37, 1.73, 7.19] : [0.37, 1.73, 4.19, 11.31])
    .map(evalAt)
    .filter(Boolean);
  if (idPts.length >= 3 && idPts.every((v) => Math.abs(v![2]) <= 1e-11 * v![3])) {
    return { ok: false, multipleSolutionsPossible: true, error: `${params.targetVar} CANCELS OUT` };
  }

  const rawProbes = [
    0, 1e-7, 1e-5, 1e-3, 0.01, 0.05, 0.1, 1, 2, 5, 10, 50, 100, 500, 1e3, 5e3, 25e3, 1e5, 1e6, 1e7,
    1e9
  ];
  for (let r = 0.25; r <= 360; r += r < 6.5 ? 0.25 : 7.5) rawProbes.push(r);
  if (typeof params.initialGuess === "number" && Number.isFinite(params.initialGuess)) {
    const g = params.initialGuess;
    for (const d of [0, -1e-3, 1e-3, -0.1, 0.1, -1, 1, -10, 10])
      rawProbes.push(g + d, g * (1 + d * 0.1));
  }
  if (allowNeg) for (const p of [...rawProbes]) if (p > 0) rawProbes.push(-p);

  const probes = Array.from(
    new Set(rawProbes.filter((x) => Number.isFinite(x) && (allowNeg || x >= 0)))
  ).sort((a, b) => a - b);
  const samples: (readonly [number, EvalSample])[] = [];
  for (const x of probes) {
    const v = evalAt(x);
    if (v) samples.push([x, v]);
  }
  if (!samples.length) {
    return {
      ok: false,
      multipleSolutionsPossible: multi,
      error: lastErr || "EQUATION OUT OF DOMAIN"
    };
  }

  const roots: (readonly [number, number, number])[] = [];
  const accept = (cx: number): void => {
    if (!Number.isFinite(cx) || (!allowNeg && cx < -1e-9)) return;
    const x0 = !allowNeg && cx < 0 ? 0 : cx;
    let bx = Number(x0.toFixed(9)),
      br = evalAt(bx);
    if (!br || Math.abs(br[2]) > 1e-8 * br[3]) {
      bx = x0;
      br = evalAt(x0);
    }
    if (!br || Math.abs(br[2]) > 1e-8 * br[3]) return;
    if (Math.abs(bx) >= 1e4 && Math.abs(br[2]) > 0) {
      const h = evalAt(bx * 0.5),
        d2 = evalAt(bx * 2);
      if (h && d2 && h[2] * d2[2] > 0 && Math.abs(d2[2]) > 0 && Math.abs(d2[2]) < Math.abs(h[2]))
        return;
    }
    if (!roots.some((e) => Math.abs(e[0] - bx) <= 1e-5 * Math.max(1, Math.abs(bx)))) {
      roots.push([bx, br[0], br[1]]);
    }
  };

  for (const [sx, sv] of samples) if (Math.abs(sv[2]) <= 1e-9 * sv[3]) accept(sx);

  for (let i = 0; i < samples.length - 1 && evalCount < MAX_SOLVER_EVALS - 20; i++) {
    let a = samples[i]![0],
      fa = samples[i]![1][2],
      b = samples[i + 1]![0],
      fb = samples[i + 1]![1][2];
    if (fa * fb >= 0) continue;
    for (let iter = 0; iter < 54 && evalCount < MAX_SOLVER_EVALS; iter++) {
      let next = 0.5 * (a + b);
      if (Math.abs(fb - fa) > 1e-18) {
        const sec = b - (fb * (b - a)) / (fb - fa),
          m = 0.05 * Math.abs(b - a);
        if (sec > Math.min(a, b) + m && sec < Math.max(a, b) - m) next = sec;
      }
      const fn = evalAt(next) ?? evalAt((next = 0.5 * (a + b)));
      if (!fn) break;
      if (
        Math.abs(fn[2]) <= 1e-11 * fn[3] ||
        Math.abs(b - a) <= 1e-12 * Math.max(1, Math.abs(next))
      ) {
        accept(next);
        break;
      }
      if (fa * fn[2] <= 0) {
        b = next;
        fb = fn[2];
      } else {
        a = next;
        fa = fn[2];
      }
    }
    accept(0.5 * (a + b));
  }

  if (!roots.length && samples.length > 1) {
    let x0 = samples.reduce((a, b) =>
      Math.abs(b[1][2]) / b[1][3] < Math.abs(a[1][2]) / a[1][3] ? b : a
    )[0];
    let f0 = evalAt(x0)?.[2] ?? 0,
      x1 = x0 ? x0 * 1.001 : 0.01;
    for (let k = 0; k < 24; k++) {
      const e1 = evalAt(x1);
      if (!e1 || Math.abs(e1[2] - f0) <= 1e-18) break;
      const x2 = Math.max(allowNeg ? -1e12 : 0, x1 - (e1[2] * (x1 - x0)) / (e1[2] - f0));
      x0 = x1;
      f0 = e1[2];
      x1 = x2;
      if (Math.abs(e1[2]) <= 1e-10 * e1[3]) break;
    }
    accept(x1);
  }

  if (!roots.length) {
    return {
      ok: false,
      multipleSolutionsPossible: multi,
      error: !allowNeg ? "NO SOLUTION >= 0 — ENABLE ALLOW NEGATIVE" : "NO REAL SOLUTION FOUND"
    };
  }

  const g =
    typeof params.initialGuess === "number" && Number.isFinite(params.initialGuess)
      ? params.initialGuess
      : null;
  roots.sort((a, b) =>
    g !== null
      ? Math.abs(a[0] - g) - Math.abs(b[0] - g)
      : (a[0] >= 0 ? 0 : 1) - (b[0] >= 0 ? 0 : 1) || Math.abs(a[0]) - Math.abs(b[0])
  );
  const [rx, rl, rr] = roots[0]!;
  return {
    ok: true,
    root: rx,
    leftValue: rl,
    rightValue: rr,
    multipleSolutionsPossible: multi || roots.length > 1
  };
}
