"use client";

import { useEffect, useRef, useState } from "react";
import { saveScienceLabAction } from "@/app/actions/learning";
import { Icon } from "@/components/icons";
import { Badge } from "@/components/ui";

const ELEMENTS = [
  { z: 1, s: "H", n: "Hydrogen", c: "#38bdf8", mass: 1.008 },
  { z: 2, s: "He", n: "Helium", c: "#a78bfa", mass: 4.003 },
  { z: 3, s: "Li", n: "Lithium", c: "#f472b6", mass: 6.94 },
  { z: 4, s: "Be", n: "Beryllium", c: "#fb923c", mass: 9.012 },
  { z: 5, s: "B", n: "Boron", c: "#34d399", mass: 10.81 },
  { z: 6, s: "C", n: "Carbon", c: "#94a3b8", mass: 12.011 },
  { z: 7, s: "N", n: "Nitrogen", c: "#60a5fa", mass: 14.007 },
  { z: 8, s: "O", n: "Oxygen", c: "#f87171", mass: 15.999 },
  { z: 9, s: "F", n: "Fluorine", c: "#22d3ee", mass: 18.998 },
  { z: 10, s: "Ne", n: "Neon", c: "#c084fc", mass: 20.18 },
  { z: 11, s: "Na", n: "Sodium", c: "#fb7185", mass: 22.99 },
  { z: 12, s: "Mg", n: "Magnesium", c: "#fdba74", mass: 24.305 },
  { z: 13, s: "Al", n: "Aluminium", c: "#a3a3a3", mass: 26.982 },
  { z: 14, s: "Si", n: "Silicon", c: "#a8a29e", mass: 28.085 },
  { z: 15, s: "P", n: "Phosphorus", c: "#fb923c", mass: 30.974 },
  { z: 16, s: "S", n: "Sulfur", c: "#facc15", mass: 32.06 },
  { z: 17, s: "Cl", n: "Chlorine", c: "#4ade80", mass: 35.45 },
  { z: 18, s: "Ar", n: "Argon", c: "#c084fc", mass: 39.948 },
  { z: 19, s: "K", n: "Potassium", c: "#fb7185", mass: 39.098 },
  { z: 20, s: "Ca", n: "Calcium", c: "#fdba74", mass: 40.078 },
  { z: 26, s: "Fe", n: "Iron", c: "#f59e0b", mass: 55.845 },
  { z: 29, s: "Cu", n: "Copper", c: "#f97316", mass: 63.546 },
  { z: 30, s: "Zn", n: "Zinc", c: "#94a3b8", mass: 65.38 },
  { z: 35, s: "Br", n: "Bromine", c: "#b45309", mass: 79.904 },
  { z: 47, s: "Ag", n: "Silver", c: "#cbd5e1", mass: 107.87 },
  { z: 53, s: "I", n: "Iodine", c: "#7c3aed", mass: 126.9 },
  { z: 79, s: "Au", n: "Gold", c: "#eab308", mass: 196.97 },
  { z: 80, s: "Hg", n: "Mercury", c: "#94a3b8", mass: 200.59 },
  { z: 82, s: "Pb", n: "Lead", c: "#64748b", mass: 207.2 },
  { z: 92, s: "U", n: "Uranium", c: "#22c55e", mass: 238.03 },
];

const QUIZ = [
  { q: "What happens to water particles when water changes from liquid to gas?", a: ["They move faster and spread out", "They stop moving", "They form a fixed lattice", "They lose all energy"], answer: 0, why: "Heating adds energy, so particles move faster and escape into the gas phase." },
  { q: "Which state has a fixed volume but no fixed shape?", a: ["Solid", "Liquid", "Gas", "Plasma"], answer: 1, why: "Liquid particles stay close but can flow to take the shape of the container." },
  { q: "At what temperature does pure water boil at standard pressure?", a: ["0 °C", "50 °C", "100 °C", "212 °F only"], answer: 2, why: "Pure water boils at 100 °C (212 °F) at one atmosphere." },
  { q: "Which particle is found outside the nucleus?", a: ["Proton", "Neutron", "Electron", "Nucleon"], answer: 2, why: "Electrons occupy energy levels around the nucleus." },
  { q: "What is the atomic number of an element?", a: ["Number of neutrons", "Number of protons", "Total mass", "Number of bonds"], answer: 1, why: "The atomic number equals the number of protons in the nucleus." },
];

function stateFor(temp: number): { label: string; color: string; speed: number; note: string } {
  if (temp < 0) return { label: "Solid", color: "#0e7490", speed: 0.18, note: "Particles are locked in a lattice and vibrate in place." };
  if (temp < 100) return { label: "Liquid", color: "#2563eb", speed: 0.7, note: "Particles stay close but slide past each other." };
  return { label: "Gas", color: "#7c3aed", speed: 2.4, note: "Particles move quickly and fill the container." };
}

export function ScienceTools() {
  const [tab, setTab] = useState<"table" | "lab" | "quiz">("lab");
  const [element, setElement] = useState<(typeof ELEMENTS)[0] | null>(ELEMENTS[0]);
  const [temp, setTemp] = useState(25);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [observations, setObservations] = useState("");
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [checked, setChecked] = useState(false);
  const state = stateFor(temp);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const W = 620, H = 260;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    el.width = W * dpr; el.height = H * dpr;
    ctx.scale(dpr, dpr);
    const particles = Array.from({ length: 76 }, () => ({
      x: 30 + Math.random() * (W - 60), y: 25 + Math.random() * (H - 50),
      vx: (Math.random() - 0.5) * 1.4, vy: (Math.random() - 0.5) * 1.4,
      bx: 0, by: 0,
    }));
    particles.forEach((p) => { p.bx = p.x; p.by = p.y; });
    let raf = 0;
    let t = 0;
    function frame() {
      if (!ctx) return;
      t++;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = state.color + "0d";
      ctx.fillRect(0, 0, W, H);
      if (state.label === "Solid") {
        ctx.strokeStyle = state.color + "33";
        ctx.lineWidth = 1;
        for (let i = 0; i < particles.length; i += 2) {
          const a = particles[i], b = particles[i + 1];
          if (b) { ctx.beginPath(); ctx.moveTo(a.bx, a.by); ctx.lineTo(b.bx, b.by); ctx.stroke(); }
        }
      }
      for (const p of particles) {
        if (state.label === "Solid") {
          p.x = p.bx + Math.sin(t / 9 + p.by) * 2.2;
          p.y = p.by + Math.cos(t / 11 + p.bx) * 2.2;
        } else {
          p.x += p.vx * state.speed;
          p.y += p.vy * state.speed;
          if (p.x < 10 || p.x > W - 10) p.vx *= -1;
          if (p.y < 10 || p.y > H - 10) p.vy *= -1;
          p.x = Math.max(10, Math.min(W - 10, p.x));
          p.y = Math.max(10, Math.min(H - 10, p.y));
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, state.label === "Gas" ? 2.6 : 3.4, 0, Math.PI * 2);
        ctx.fillStyle = state.color;
        ctx.globalAlpha = 0.75;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(frame);
    }
    frame();
    return () => cancelAnimationFrame(raf);
  }, [state.color, state.label, state.speed]);

  const quizScore = QUIZ.reduce((n, q, i) => n + (answers[i] === q.answer ? 1 : 0), 0);

  return (
    <div>
      <div className="tabs">
        <button className={`tab ${tab === "lab" ? "active" : ""}`} type="button" onClick={() => setTab("lab")}>States of matter lab</button>
        <button className={`tab ${tab === "table" ? "active" : ""}`} type="button" onClick={() => setTab("table")}>Periodic table</button>
        <button className={`tab ${tab === "quiz" ? "active" : ""}`} type="button" onClick={() => setTab("quiz")}>Science check</button>
      </div>

      {tab === "lab" ? (
        <div className="grid grid-wide">
          <div className="card card-pad">
            <div className="row-between wrap">
              <div><h3 style={{ fontSize: 15 }}>Water particle model</h3><p className="tiny muted">Heat and cool the sample. This is a simplified model for learning.</p></div>
              <Badge tone={state.label === "Solid" ? "blue" : state.label === "Liquid" ? "green" : "purple"}>{state.label}</Badge>
            </div>
            <canvas ref={canvas} style={{ width: "100%", height: "auto", borderRadius: 10, marginTop: 12, border: "1px solid var(--line)" }} aria-label="Animated particle model of water" />
            <div className="row mt-2">
              <button className="btn btn-sm" type="button" onClick={() => setTemp((t) => Math.max(-50, t - 10))} aria-label="Cool by ten degrees">−10°</button>
              <input type="range" min="-50" max="150" value={temp} onChange={(e) => setTemp(Number(e.target.value))} aria-label="Temperature" />
              <button className="btn btn-sm" type="button" onClick={() => setTemp((t) => Math.min(150, t + 10))} aria-label="Heat by ten degrees">+10°</button>
            </div>
            <div className="row-between small"><strong>{temp} °C</strong><span className="muted">{state.note}</span></div>
            <div className="row-between tiny muted" style={{ marginTop: 4 }}><span>−50 °C</span><span>0 °C melting</span><span>100 °C boiling</span><span>150 °C</span></div>
          </div>
          <div className="stack">
            <div className="card card-pad">
              <h3 style={{ fontSize: 13, marginBottom: 6 }}>Record your observation</h3>
              <p className="tiny muted">Describe what changed when you heated the water. Save it as a virtual lab record.</p>
              <form action={saveScienceLabAction}>
                <input type="hidden" name="simulation" value="states-of-matter" />
                <input type="hidden" name="score" value={0} />
                <input type="hidden" name="total" value={0} />
                <div className="field"><label htmlFor="lab-title">Lab title</label><input id="lab-title" name="title" defaultValue="States of matter observation" /></div>
                <div className="field"><label htmlFor="lab-body">Observation</label><textarea id="lab-body" name="body" rows={4} value={observations} onChange={(e) => setObservations(e.target.value)} placeholder={`At ${temp} °C the particles…`} /></div>
                <button className="btn btn-primary btn-block" type="submit" disabled={!observations.trim()}><Icon name="save" /> Save lab record</button>
              </form>
            </div>
            <div className="card card-pad">
              <h3 style={{ fontSize: 13, marginBottom: 6 }}>Lab safety</h3>
              <ul className="small muted" style={{ paddingLeft: 18, margin: 0 }}>
                <li>Wear goggles for all heating experiments.</li>
                <li>Point test tubes away from people.</li>
                <li>Do not touch hot equipment.</li>
                <li>Report spills to your teacher.</li>
              </ul>
            </div>
          </div>
        </div>
      ) : null}

      {tab === "table" ? (
        <div className="grid grid-wide">
          <div className="card card-pad">
            <div className="row-between"><h3 style={{ fontSize: 15 }}>Periodic table (selected elements)</h3><span className="tiny muted">{ELEMENTS.length} elements</span></div>
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(78px, 1fr))", gap: 6, marginTop: 12 }}>
              {ELEMENTS.map((e) => (
                <button key={e.z} type="button" onClick={() => setElement(e)} className="card" style={{ padding: "7px 6px", textAlign: "left", cursor: "pointer", borderColor: element?.z === e.z ? "var(--blue)" : undefined, background: `${e.c}12` }} aria-label={`${e.n}, atomic number ${e.z}`}>
                  <div className="row-between tiny muted"><span>{e.z}</span><span>{e.mass.toFixed(1)}</span></div>
                  <div style={{ fontSize: 20, fontWeight: 700, color: e.c, lineHeight: 1.1 }}>{e.s}</div>
                  <div className="tiny truncate" style={{ color: "var(--text-2)" }}>{e.n}</div>
                </button>
              ))}
            </div>
          </div>
          <div className="card card-pad" style={{ alignSelf: "start" }}>
            {element ? (
              <div>
                <div className="row-between"><span className="badge" style={{ background: `${element.c}20`, borderColor: `${element.c}55`, color: element.c }}>{element.z}</span><Badge>{element.mass} u</Badge></div>
                <div style={{ fontSize: 46, fontWeight: 700, color: element.c, lineHeight: 1.2 }}>{element.s}</div>
                <h3 style={{ fontSize: 18 }}>{element.n}</h3>
                <p className="small muted">Atomic number {element.z}. Atomic mass {element.mass} u. Element samples are grouped by broad family colours in this view.</p>
                <div className="divider" />
                <div className="small"><strong>Model note:</strong> Atoms have protons and neutrons in the nucleus, with electrons around it. The atomic number tells you the number of protons.</div>
              </div>
            ) : <p className="small muted">Choose an element.</p>}
          </div>
        </div>
      ) : null}

      {tab === "quiz" ? (
        <div className="grid grid-wide">
          <div className="card card-pad">
            <div className="row-between mb-2"><h3 style={{ fontSize: 15 }}>Science check</h3><Badge tone={checked ? (quizScore >= 4 ? "green" : "amber") : "blue"}>{checked ? `${quizScore}/${QUIZ.length}` : "5 questions"}</Badge></div>
            <div className="stack">
              {QUIZ.map((q, i) => (
                <div key={i}>
                  <strong className="small">{i + 1}. {q.q}</strong>
                  <div className="stack-sm mt-1">
                    {q.a.map((o, oi) => {
                      const sel = answers[i] === oi;
                      const tone = checked ? (oi === q.answer ? "answer-correct" : sel ? "answer-wrong" : "") : sel ? "selected" : "";
                      return <label key={oi} className={`option ${tone}`}><input type="radio" name={`s_${i}`} checked={sel} onChange={() => { setAnswers((a) => ({ ...a, [i]: oi })); setChecked(false); }} disabled={checked} /><span>{o}</span></label>;
                    })}
                  </div>
                  {checked ? <p className="tiny muted" style={{ marginTop: 4 }}>{q.why}</p> : null}
                </div>
              ))}
            </div>
            <div className="form-actions">
              <button className="btn btn-primary" type="button" onClick={() => setChecked(true)} disabled={Object.keys(answers).length < QUIZ.length}>Check answers</button>
              <form action={saveScienceLabAction}>
                <input type="hidden" name="title" value="Science check results" />
                <input type="hidden" name="simulation" value="science-quiz" />
                <input type="hidden" name="body" value={`Scored ${quizScore} of ${QUIZ.length} on the science check.`} />
                <input type="hidden" name="score" value={quizScore} />
                <input type="hidden" name="total" value={QUIZ.length} />
                <button className="btn" type="submit" disabled={!checked}><Icon name="save" /> Save result</button>
              </form>
            </div>
          </div>
          <div className="card card-pad">
            <h3 style={{ fontSize: 13 }}>Quick facts</h3>
            <div className="stack-sm small muted">
              <div className="row-between"><span>States of matter</span><strong>Solid · liquid · gas</strong></div>
              <div className="row-between"><span>Water boils at</span><strong>100 °C</strong></div>
              <div className="row-between"><span>Water freezes at</span><strong>0 °C</strong></div>
              <div className="row-between"><span>Atomic number</span><strong>Protons</strong></div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
