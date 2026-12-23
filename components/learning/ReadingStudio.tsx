"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { saveReadingNoteAction } from "@/app/actions/learning";
import { Icon } from "@/components/icons";
import { Badge } from "@/components/ui";
import { PASSAGES } from "./passages";

export function ReadingStudio({ initialPassage }: { initialPassage?: string }) {
  const [passageId, setPassageId] = useState(PASSAGES.some((p) => p.id === initialPassage) ? initialPassage! : PASSAGES[0].id);
  const passage = PASSAGES.find((p) => p.id === passageId) || PASSAGES[0];
  const [size, setSize] = useState(17);
  const [spacing, setSpacing] = useState(1.7);
  const [notes, setNotes] = useState("");
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [checked, setChecked] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [rate, setRate] = useState(0.95);
  const utter = useRef<SpeechSynthesisUtterance | null>(null);

  const score = useMemo(() => passage.questions.reduce((n, q, i) => n + (answers[i] === q.answer ? 1 : 0), 0), [answers, passage]);

  useEffect(() => {
    setAnswers({}); setChecked(false); setNotes(""); stop();
  }, [passageId]);
  useEffect(() => () => { if (typeof window !== "undefined") window.speechSynthesis?.cancel(); }, []);

  function stop() {
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeaking(false);
  }

  function speak() {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    if (speaking) { stop(); return; }
    window.speechSynthesis.cancel();
    const text = `${passage.title}. ${passage.paragraphs.join(" ")}`;
    const u = new SpeechSynthesisUtterance(text);
    u.rate = rate;
    u.lang = "en-US";
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    utter.current = u;
    window.speechSynthesis.speak(u);
    setSpeaking(true);
  }

  return (
    <div className="grid grid-wide">
      <div className="stack">
        <div className="card card-pad">
          <div className="row wrap mb-2">
            {PASSAGES.map((p) => (
              <button key={p.id} type="button" className={`badge ${p.id === passage.id ? "badge-blue" : ""}`} style={{ padding: "5px 10px", cursor: "pointer" }} onClick={() => setPassageId(p.id)}>{p.title}</button>
            ))}
          </div>
          <div className="row-between wrap" style={{ marginBottom: 12 }}>
            <div>
              <h2 style={{ fontSize: 22 }}>{passage.title}</h2>
              <div className="row small muted" style={{ gap: 7, marginTop: 3 }}><Badge>{passage.subject}</Badge><Badge>{passage.level}</Badge><span>{passage.minutes} min read</span></div>
            </div>
            <div className="row">
              <label className="sr-only" htmlFor="text-size">Text size</label>
              <button className="btn btn-sm" type="button" onClick={() => setSize((s) => Math.max(13, s - 1))} aria-label="Smaller text">A−</button>
              <span className="tiny muted" style={{ width: 30, textAlign: "center" }}>{size}px</span>
              <button className="btn btn-sm" type="button" onClick={() => setSize((s) => Math.min(28, s + 1))} aria-label="Larger text">A+</button>
            </div>
          </div>
          <div className="toolbar" style={{ top: 62, borderRadius: 9, borderBottom: "1px solid var(--line)", marginBottom: 12 }}>
            <button type="button" className={`toolbar-btn ${speaking ? "active" : ""}`} onClick={speak} title="Read aloud" aria-label={speaking ? "Stop reading" : "Read aloud"}><Icon name={speaking ? "volume" : "mic"} size={16} /></button>
            <span className="tiny muted">{speaking ? "Reading aloud…" : "Text to speech"}</span>
            <div className="toolbar-sep" />
            <label className="tiny muted" htmlFor="rate">Speed</label>
            <input id="rate" type="range" min="0.6" max="1.6" step="0.05" value={rate} onChange={(e) => setRate(Number(e.target.value))} style={{ width: 90 }} />
            <div className="toolbar-sep" />
            <label className="tiny muted" htmlFor="spacing">Line spacing</label>
            <input id="spacing" type="range" min="1.4" max="2.4" step="0.1" value={spacing} onChange={(e) => setSpacing(Number(e.target.value))} style={{ width: 80 }} />
          </div>
          <article style={{ fontSize: size, lineHeight: spacing, maxWidth: 760, padding: "4px 2px" }} aria-label={`Reading passage: ${passage.title}`}>
            {passage.paragraphs.map((p, i) => <p key={i} style={{ marginBottom: 16 }}>{p}</p>)}
          </article>
        </div>

        <div className="card">
          <div className="card-head"><div><h2>Comprehension check</h2><div className="sub">Answer all questions, then check your understanding.</div></div><Badge tone={checked ? (score === passage.questions.length ? "green" : "amber") : "blue"}>{checked ? `${score}/${passage.questions.length}` : `${passage.questions.length} questions`}</Badge></div>
          <div className="card-body">
            <div className="stack">
              {passage.questions.map((q, qi) => (
                <div key={qi}>
                  <strong className="small">{qi + 1}. {q.prompt}</strong>
                  <div className="stack-sm mt-1">
                    {q.options.map((o, oi) => {
                      const selected = answers[qi] === oi;
                      const cls = checked ? (oi === q.answer ? "answer-correct" : selected ? "answer-wrong" : "") : selected ? "selected" : "";
                      return (
                        <label key={oi} className={`option ${cls}`}>
                          <input type="radio" name={`p_${qi}`} checked={selected} onChange={() => { setAnswers((a) => ({ ...a, [qi]: oi })); setChecked(false); }} disabled={checked} />
                          <span>{o}</span>
                        </label>
                      );
                    })}
                  </div>
                  {checked ? <p className={`tiny ${answers[qi] === q.answer ? "" : "muted"}`} style={{ marginTop: 5 }}>{answers[qi] === q.answer ? "Correct. " : "Review: "}{q.explanation}</p> : null}
                </div>
              ))}
            </div>
            <div className="form-actions">
              <button className="btn btn-primary" type="button" onClick={() => setChecked(true)} disabled={Object.keys(answers).length < passage.questions.length}>Check answers</button>
              {checked ? <button className="btn" type="button" onClick={() => { setChecked(false); setAnswers({}); }}>Try again</button> : null}
            </div>
          </div>
        </div>
      </div>

      <div className="stack">
        <div className="card">
          <div className="card-head"><h2>Your annotations</h2><Badge tone="purple">Private</Badge></div>
          <div className="card-body">
            <label htmlFor="annotations" className="label">Notes, questions, and vocabulary</label>
            <textarea id="annotations" value={notes} onChange={(e) => setNotes(e.target.value)} rows={7} placeholder="Write what you notice, questions you have, or words to look up…" />
            <form action={saveReadingNoteAction} className="mt-2">
              <input type="hidden" name="passage_id" value={passage.id} />
              <input type="hidden" name="title" value={`Reading note: ${passage.title}`} />
              <input type="hidden" name="notes" value={notes} />
              <input type="hidden" name="score" value={score} />
              <input type="hidden" name="total" value={passage.questions.length} />
              <button className="btn btn-primary btn-block" type="submit" disabled={!notes.trim()}><Icon name="save" /> Save to my records</button>
            </form>
            <p className="hint">Saved privately to your Schoolink records. Teachers cannot see it unless you share it.</p>
          </div>
        </div>
        <div className="card card-pad">
          <h3 style={{ fontSize: 13, marginBottom: 6 }}>Reading tools</h3>
          <div className="stack-sm small">
            <div className="row-between"><span>Adjustable text</span><Badge tone="green">On</Badge></div>
            <div className="row-between"><span>Text to speech</span><Badge tone="green">Supported</Badge></div>
            <div className="row-between"><span>Comprehension feedback</span><Badge tone="green">On</Badge></div>
            <div className="row-between"><span>Saved annotations</span><Badge tone="blue">Private</Badge></div>
          </div>
          <p className="tiny muted" style={{ marginTop: 10 }}>Speech availability depends on your device and browser. Your reading settings stay in this session; change global text size in Settings → Accessibility.</p>
        </div>
      </div>
    </div>
  );
}
