"use client";

import { useMemo, useState } from "react";
import { Icon } from "@/components/icons";
import { Badge } from "@/components/ui";

type Compiled = { fn: (x: number) => number } | { error: string };

function compile(source: string): Compiled {
  const s = source.toLowerCase().replace(/\s+/g, "").replace(/π/g, "pi");
  let i = 0;
  const peek = () => s[i];
  function expr(): number {
    let v = term();
    while (peek() === "+" || peek() === "-") {
      const op = s[i++];
      const r = term();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  function term(): number {
    let v = unary();
    while (peek() === "*" || peek() === "/") {
      const op = s[i++];
      const r = unary();
      if (op === "*") v *= r;
      else {
        if (r === 0) throw new Error("Division by zero");
        v /= r;
      }
    }
    return v;
  }
  function unary(): number {
    if (peek() === "-") { i++; return -unary(); }
    if (peek() === "+") { i++; return unary(); }
    return power();
  }
  function power(): number {
    const base = primary();
    if (peek() === "^") { i++; return Math.pow(base, unary()); }
    return base;
  }
  function primary(): number {
    if (peek() === "(") {
      i++;
      const v = expr();
      if (peek() !== ")") throw new Error("Missing closing parenthesis");
      i++;
      return v;
    }
    const rest = s.slice(i);
    const fn = /^(sin|cos|tan|sqrt|abs|ln|log|exp)\(/.exec(rest);
    if (fn) {
      i += fn[0].length;
      const v = expr();
      if (peek() !== ")") throw new Error("Missing closing parenthesis");
      i++;
      switch (fn[1]) {
        case "sin": return Math.sin(v);
        case "cos": return Math.cos(v);
        case "tan": return Math.tan(v);
        case "sqrt": return Math.sqrt(v);
        case "abs": return Math.abs(v);
        case "ln": return Math.log(v);
        case "log": return Math.log10(v);
        case "exp": return Math.exp(v);
      }
    }
    if (rest.startsWith("pi")) { i += 2; return Math.PI; }
    if (rest.startsWith("x")) { i += 1; return currentX; }
    if (rest.startsWith("e")) { i += 1; return Math.E; }
    const num = /^\d*\.?\d+/.exec(rest);
    if (num) { i += num[0].length; return Number(num[0]); }
    throw new Error("Unexpected input. Use numbers, x, + − × ÷ ^, and functions like sqrt(x).");
  }
  let currentX = 0;
  try {
    if (!s) return { error: "Enter an expression." };
    expr();
    if (i < s.length) return { error: `Unexpected “${s.slice(i, i + 12)}”` };
    return { fn: (x: number) => { currentX = x; try { return exprWithReset(); } catch { return NaN; } } };
  } catch (e) {
    return { error: (e as Error).message };
  }
  function exprWithReset(): number {
    i = 0;
    return expr();
  }
}

function Grid({ fn, error }: { fn: ((x: number) => number) | null; error?: string }) {
  const W = 660, H = 380, PAD = 34;
  const sx = (x: number) => PAD + ((x + 10) / 20) * (W - PAD * 2);
  const sy = (y: number) => H / 2 - (y / 10) * (H / 2 - PAD);
  const paths = useMemo(() => {
    if (!fn) return [];
    const lines: string[] = [];
    let current: string[] = [];
    for (let px = 0; px <= 520; px++) {
      const x = -10 + (px / 520) * 20;
      const y = fn(x);
      if (!Number.isFinite(y) || Math.abs(y) > 40) {
        if (current.length > 1) lines.push(current.join(" "));
        current = [];
        continue;
      }
      current.push(`${current.length ? "L" : "M"}${sx(x).toFixed(1)},${sy(Math.max(-15, Math.min(15, y))).toFixed(1)}`);
    }
    if (current.length > 1) lines.push(current.join(" "));
    return lines;
  }, [fn]);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 12 }} role="img" aria-label="Graph of the entered function from x equals negative ten to ten">
        {Array.from({ length: 21 }, (_, k) => k - 10).map((v) => (
          <g key={v}>
            <line x1={sx(v)} y1={PAD} x2={sx(v)} y2={H - PAD} stroke={v === 0 ? "var(--line-strong)" : "var(--line)"} strokeWidth={v === 0 ? 1.6 : 0.7} />
            <line x1={PAD} y1={sy(v)} x2={W - PAD} y2={sy(v)} stroke={v === 0 ? "var(--line-strong)" : "var(--line)"} strokeWidth={v === 0 ? 1.6 : 0.7} />
            {v !== 0 && v % 2 === 0 ? <><text x={sx(v)} y={H - PAD + 13} fontSize="9" fill="var(--text-3)" textAnchor="middle">{v}</text><text x={PAD - 8} y={sy(v) + 3} fontSize="9" fill="var(--text-3)" textAnchor="end">{v}</text></> : null}
          </g>
        ))}
        {paths.map((d, i) => <path key={i} d={d} fill="none" stroke="#2563eb" strokeWidth="2.4" strokeLinecap="round" />)}
        {error ? <text x={W / 2} y={H / 2} textAnchor="middle" fontSize="13" fill="var(--red)">{error}</text> : null}
      </svg>
      <div className="row-between tiny muted" style={{ marginTop: 4 }}><span>Drag-free view: x from −10 to 10</span><span>Use * for multiply, ^ for powers</span></div>
    </div>
  );
}

export function MathTools() {
  const [tab, setTab] = useState<"graph" | "solve" | "fractions">("graph");
  const [expr, setExpr] = useState("sin(x)");
  const compiled = useMemo(() => compile(expr), [expr]);
  const [a, setA] = useState("1");
  const [b, setB] = useState("-3");
  const [c, setC] = useState("2");
  const [fraction, setFraction] = useState(() => makeFraction());
  const [answer, setAnswer] = useState({ n: "", d: "" });
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [score, setScore] = useState({ correct: 0, tries: 0 });

  const solution = useMemo(() => {
    const an = Number(a), bn = Number(b), cn = Number(c);
    if (!Number.isFinite(an) || !Number.isFinite(bn) || !Number.isFinite(cn)) return { error: "Enter numbers for a, b, and c." };
    if (an === 0) {
      if (bn === 0) return { error: cn === 0 ? "Every value is a solution (0 = 0)." : "No solution (b and a are zero)." };
      return { roots: `${(-cn / bn).toFixed(3)}`, disc: null, vertex: null };
    }
    const disc = bn * bn - 4 * an * cn;
    const vx = -bn / (2 * an);
    const vy = an * vx * vx + bn * vx + cn;
    if (disc > 0) {
      const r1 = (-bn + Math.sqrt(disc)) / (2 * an);
      const r2 = (-bn - Math.sqrt(disc)) / (2 * an);
      return { roots: `x₁ = ${r1.toFixed(3)}, x₂ = ${r2.toFixed(3)}`, disc, vertex: `(${vx.toFixed(2)}, ${vy.toFixed(2)})` };
    }
    if (disc === 0) return { roots: `x = ${(-bn / (2 * an)).toFixed(3)} (double root)`, disc, vertex: `(${vx.toFixed(2)}, ${vy.toFixed(2)})` };
    const re = (-bn / (2 * an)).toFixed(3);
    const im = (Math.sqrt(-disc) / (2 * an)).toFixed(3);
    return { roots: `x = ${re} ± ${im}i`, disc, vertex: `(${vx.toFixed(2)}, ${vy.toFixed(2)})` };
  }, [a, b, c]);

  function checkFraction() {
    const answered = Number(answer.n) / Number(answer.d);
    if (!answer.n || !answer.d || Number(answer.d) === 0) { setFeedback({ ok: false, text: "Enter a numerator and a non-zero denominator." }); return; }
    const target = fraction.result;
    const ok = Math.abs(answered - target) < 0.000001;
    setScore((s) => ({ correct: s.correct + (ok ? 1 : 0), tries: s.tries + 1 }));
    setFeedback({ ok, text: ok ? `Correct. ${fraction.simplified}` : `Not quite. The answer is ${fraction.simplified}.` });
  }

  return (
    <div>
      <div className="tabs" style={{ marginBottom: 14 }}>
        <button className={`tab ${tab === "graph" ? "active" : ""}`} type="button" onClick={() => setTab("graph")}>Graphing calculator</button>
        <button className={`tab ${tab === "solve" ? "active" : ""}`} type="button" onClick={() => setTab("solve")}>Quadratic solver</button>
        <button className={`tab ${tab === "fractions" ? "active" : ""}`} type="button" onClick={() => setTab("fractions")}>Fraction practice</button>
      </div>

      {tab === "graph" ? (
        <div className="grid grid-wide">
          <div className="card card-pad">
            <label htmlFor="expression" className="label">f(x) =</label>
            <div className="row">
              <input id="expression" value={expr} onChange={(e) => setExpr(e.target.value)} placeholder="e.g. 2*x^2 - 3*x + 1" spellCheck={false} aria-describedby="expr-help" />
              <button className="btn btn-primary" type="button" onClick={() => setExpr(expr.trim() || "x")}><Icon name="activity" /> Plot</button>
            </div>
            <div id="expr-help" className="hint">Functions: sin, cos, tan, sqrt, abs, ln, log, exp. Constants: pi, e. Use x as the variable.</div>
            <div className="mt-2"><Grid fn={"fn" in compiled ? compiled.fn : null} error={"error" in compiled ? compiled.error : undefined} /></div>
          </div>
          <div className="stack">
            <div className="card card-pad">
              <h3 style={{ fontSize: 13, marginBottom: 8 }}>Try a function</h3>
              <div className="stack-sm">
                {["x^2", "sin(x)", "2*x + 1", "sqrt(abs(x))", "1/(x-2)", "x^3 - 3*x"].map((e) => (
                  <button key={e} className="btn btn-sm" type="button" style={{ justifyContent: "space-between" }} onClick={() => setExpr(e)}><span className="mono">{e}</span><Icon name="arrowRight" size={13} /></button>
                ))}
              </div>
            </div>
            <div className="card card-pad">
              <h3 style={{ fontSize: 13, marginBottom: 5 }}>Reading the graph</h3>
              <p className="small muted">Where the line crosses the horizontal axis is a root. Where it crosses the vertical axis is the y-intercept. A vertical gap means the function is undefined there.</p>
            </div>
          </div>
        </div>
      ) : null}

      {tab === "solve" ? (
        <div className="grid grid-wide">
          <div className="card card-pad">
            <h3 style={{ fontSize: 15, marginBottom: 3 }}>Solve ax² + bx + c = 0</h3>
            <p className="small muted">Enter coefficients. The solver uses the quadratic formula.</p>
            <div className="grid grid-3 mt-2">
              <div><label htmlFor="a">a</label><input id="a" value={a} onChange={(e) => setA(e.target.value)} inputMode="decimal" /></div>
              <div><label htmlFor="b">b</label><input id="b" value={b} onChange={(e) => setB(e.target.value)} inputMode="decimal" /></div>
              <div><label htmlFor="c">c</label><input id="c" value={c} onChange={(e) => setC(e.target.value)} inputMode="decimal" /></div>
            </div>
            <div className="card card-pad mt-2" style={{ background: "var(--surface-2)" }}>
              {"error" in solution ? <p className="small" style={{ margin: 0 }}>{solution.error}</p> : (
                <div className="stack-sm">
                  <div className="row-between"><span className="small muted">Roots</span><strong className="mono">{solution.roots}</strong></div>
                  {"disc" in solution && solution.disc != null ? <div className="row-between"><span className="small muted">Discriminant</span><strong className="mono">{solution.disc}</strong></div> : null}
                  {solution.vertex ? <div className="row-between"><span className="small muted">Vertex</span><strong className="mono">{solution.vertex}</strong></div> : null}
                  {solution.disc != null ? <div className="tiny muted">{solution.disc > 0 ? "Two real roots." : solution.disc === 0 ? "One repeated real root." : "Two complex roots."}</div> : null}
                </div>
              )}
            </div>
          </div>
          <div className="card card-pad">
            <h3 style={{ fontSize: 13, marginBottom: 8 }}>Worked example</h3>
            <p className="small muted">For 2x² − 4x − 6 = 0: a = 2, b = −4, c = −6.</p>
            <div className="stack-sm small mono" style={{ background: "var(--surface-2)", padding: 12, borderRadius: 9 }}>
              <div>Δ = b² − 4ac = 16 + 48 = 64</div>
              <div>x = (−b ± √Δ) / 2a</div>
              <div>x = (4 ± 8) / 4</div>
              <div>x = 3 or x = −1</div>
            </div>
            <button className="btn btn-sm mt-2" type="button" onClick={() => { setA("2"); setB("-4"); setC("-6"); }}>Load example</button>
          </div>
        </div>
      ) : null}

      {tab === "fractions" ? (
        <div className="grid grid-wide">
          <div className="card card-pad">
            <div className="row-between"><h3 style={{ fontSize: 15 }}>Fraction practice</h3><Badge tone={score.tries ? "green" : "blue"}>{score.correct} correct / {score.tries} tried</Badge></div>
            <div className="center" style={{ padding: "26px 0" }}>
              <div className="mono" style={{ fontSize: 34, letterSpacing: 2 }}>
                {fraction.a}/{fraction.b} <span style={{ color: "var(--text-3)" }}>{fraction.op}</span> {fraction.c}/{fraction.d}
              </div>
            </div>
            <div className="row" style={{ justifyContent: "center", gap: 8 }}>
              <label className="sr-only" htmlFor="num">Your numerator</label>
              <input id="num" value={answer.n} onChange={(e) => { setAnswer((v) => ({ ...v, n: e.target.value })); setFeedback(null); }} inputMode="numeric" style={{ width: 90, textAlign: "center" }} placeholder="num" aria-label="Numerator" />
              <span style={{ fontSize: 22 }}>/</span>
              <label className="sr-only" htmlFor="den">Your denominator</label>
              <input id="den" value={answer.d} onChange={(e) => { setAnswer((v) => ({ ...v, d: e.target.value })); setFeedback(null); }} inputMode="numeric" style={{ width: 90, textAlign: "center" }} placeholder="den" aria-label="Denominator" />
            </div>
            {feedback ? <div className={`alert ${feedback.ok ? "alert-success" : "alert-warn"} mt-2`}><Icon name={feedback.ok ? "checkCircle" : "info"} />{feedback.text}</div> : null}
            <div className="form-actions" style={{ justifyContent: "center" }}>
              <button className="btn btn-primary" type="button" onClick={checkFraction}>Check answer</button>
              <button className="btn" type="button" onClick={() => { setFraction(makeFraction()); setAnswer({ n: "", d: "" }); setFeedback(null); }}>New problem</button>
            </div>
          </div>
          <div className="card card-pad">
            <h3 style={{ fontSize: 13, marginBottom: 8 }}>How to work it out</h3>
            <ol className="small muted" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
              <li>Multiply the numerators and denominators for ×.</li>
              <li>For ÷, multiply by the reciprocal of the second fraction.</li>
              <li>For + and −, find a common denominator first.</li>
              <li>Simplify by dividing by the greatest common factor.</li>
            </ol>
            <p className="tiny muted">Your answer does not have to be simplified; the check compares value. The shown answer is simplified.</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function makeFraction() {
  const ops = ["+", "−", "×", "÷"] as const;
  const op = ops[Math.floor(Math.random() * ops.length)];
  const a = 1 + Math.floor(Math.random() * 6);
  const b = 2 + Math.floor(Math.random() * 6);
  const c = 1 + Math.floor(Math.random() * 6);
  const d = 2 + Math.floor(Math.random() * 6);
  let n = 0, den = 1;
  if (op === "+") { n = a * d + c * b; den = b * d; }
  if (op === "−") { n = a * d - c * b; den = b * d; }
  if (op === "×") { n = a * c; den = b * d; }
  if (op === "÷") { n = a * d; den = b * c; }
  if (den < 0) { n = -n; den = -den; }
  const g = gcd(Math.abs(n), den);
  const sn = n / g, sd = den / g;
  const simplified = sd === 1 ? `${sn}` : `${sn}/${sd}`;
  return { a, b, c, d, op, result: n / den, simplified };
}

function gcd(a: number, b: number): number {
  while (b) { const t = b; b = a % b; a = t; }
  return a || 1;
}
