"use client";

import { useEffect, useRef, useState } from "react";
import { submitChallengeAction } from "@/app/actions/games";
import { Badge } from "@/components/ui";
import { Icon } from "@/components/icons";
import type { GameAccessibility } from "@/lib/games";

type Question = { id: string; prompt: string; options: string[]; points: number };

export function GameChallenge({
  gameId, title, questions, seconds, accessibility, preview,
}: {
  gameId: string;
  title: string;
  questions: Question[];
  seconds: number;
  accessibility: GameAccessibility;
  preview: boolean;
}) {
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [left, setLeft] = useState(seconds);
  const [result, setResult] = useState<{ ok: boolean; score?: number; total?: number; correct?: number; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(Date.now());
  const question = questions[index];
  const selected = question ? answers[question.id] : "";
  const done = Object.keys(answers).length;
  const timerSeconds = accessibility.extra_time ? seconds * 2 : seconds;

  useEffect(() => {
    setLeft(timerSeconds);
  }, [index, timerSeconds]);

  useEffect(() => {
    if (result) return;
    const timer = setInterval(() => setLeft((value) => Math.max(0, value - 1)), 1000);
    return () => clearInterval(timer);
  }, [index, result]);

  useEffect(() => {
    if (left !== 0 || result) return;
    const timer = setTimeout(() => {
      if (index < questions.length - 1) setIndex((value) => value + 1);
    }, 700);
    return () => clearTimeout(timer);
  }, [left, index, questions.length, result]);

  function choose(option: string) {
    if (!question || result) return;
    setAnswers((current) => ({ ...current, [question.id]: option }));
  }

  function next() {
    if (index < questions.length - 1) setIndex((value) => value + 1);
  }

  async function finish() {
    if (busy || result) return;
    if (preview) {
      setResult({ ok: true, score: 0, total: 0, correct: 0 });
      return;
    }
    setBusy(true);
    const payload = Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer }));
    const duration = Math.max(1, Math.round((Date.now() - started.current) / 1000));
    const response = await submitChallengeAction(gameId, payload, duration);
    setBusy(false);
    setResult(response);
  }

  if (!questions.length) {
    return <div className="alert alert-warn">This challenge has no multiple-choice questions.</div>;
  }

  const surface = accessibility.high_contrast
    ? { background: "#0b1220", color: "#f8fafc", borderColor: "#334155" }
    : undefined;
  const promptSize = accessibility.large_text ? 24 : 18;

  return (
    <div style={{ transition: accessibility.reduce_motion ? "none" : undefined }}>
      <div className="card card-pad mb-2" style={surface}>
        <div className="row-between wrap" style={{ gap: 10 }}>
          <div>
            <div className="tiny" style={{ opacity: 0.72, textTransform: "uppercase", letterSpacing: ".1em" }}>{preview ? "Staff preview" : "Scored challenge"}</div>
            <h2 style={{ fontSize: 20 }}>{title}</h2>
            <div className="small" style={{ opacity: 0.8 }}>{done} of {questions.length} answered</div>
          </div>
          <Badge tone={left <= 5 ? "red" : "blue"}><Icon name="clock" size={12} /> {left}s</Badge>
        </div>
      </div>

      {result ? (
        <div className="card">
          <div className="card-body center" style={{ padding: 30 }}>
            {result.ok ? (
              <>
                <div className="stat-icon green" style={{ margin: "0 auto 12px", width: 52, height: 52 }}><Icon name="trophy" size={24} /></div>
                <h3 style={{ fontSize: 22 }}>{preview ? "Preview complete" : "Challenge complete"}</h3>
                {preview ? <p className="small muted">Preview does not save a score. Student attempts are scored on the server.</p> : (
                  <>
                    <p className="small muted">Your score is saved in the school database.</p>
                    <div className="grid grid-3 mt-2">
                      <div><div className="stat-label">Score</div><div className="stat-value">{result.score ?? 0}%</div></div>
                      <div><div className="stat-label">Correct</div><div className="stat-value">{result.correct ?? 0}</div></div>
                      <div><div className="stat-label">Points</div><div className="stat-value">{result.total ?? 0}</div></div>
                    </div>
                  </>
                )}
                <div className="row center mt-3" style={{ justifyContent: "center" }}>
                  <a className="btn" href={`/play/games/${gameId}`}>Back to game</a>
                  <a className="btn" href="/play/games">Game library</a>
                </div>
              </>
            ) : (
              <>
                <div className="stat-icon red" style={{ margin: "0 auto 12px", width: 52, height: 52 }}><Icon name="warning" size={24} /></div>
                <h3 style={{ fontSize: 19 }}>Could not submit</h3>
                <p className="small muted">{result.error || "Try again from the game page."}</p>
                <a className="btn" href={`/play/games/${gameId}`}>Back to game</a>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="card" style={surface}>
          <div className="card-head">
            <div>
              <h2 style={{ fontSize: promptSize, lineHeight: 1.35 }}>{question.prompt}</h2>
              <div className="sub">Question {index + 1} of {questions.length} · {question.points} point{question.points === 1 ? "" : "s"}</div>
            </div>
          </div>
          <div className="card-body">
            <div className="grid grid-2" role="group" aria-label="Answer choices">
              {question.options.map((option, optionIndex) => (
                <button
                  key={`${question.id}-${option}`}
                  type="button"
                  className={`option ${selected === option ? "selected" : ""}`}
                  aria-pressed={selected === option}
                  disabled={left <= 0 || busy}
                  onClick={() => choose(option)}
                  style={{ textAlign: "left", fontSize: accessibility.large_text ? 18 : undefined, color: surface ? "#f8fafc" : undefined }}
                >
                  <span className="badge badge-navy">{String.fromCharCode(65 + optionIndex)}</span>
                  <span>{option}</span>
                </button>
              ))}
            </div>
            <div className="row-between wrap mt-2" style={{ gap: 8 }}>
              <span className="small muted" aria-live="polite">{selected ? "Answer selected." : "Choose an answer."}</span>
              <div className="row">
                {index < questions.length - 1 ? (
                  <button type="button" className="btn btn-primary" onClick={next} disabled={!selected}>Next question</button>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={finish} disabled={busy || (!selected && left > 0)}>
                    {busy ? "Saving…" : preview ? "Finish preview" : "Submit challenge"}
                  </button>
                )}
              </div>
            </div>
            {left <= 0 ? <div className="alert alert-warn mt-2" role="status">Time is up for this question.{index < questions.length - 1 ? " Moving to the next one." : " Submit when ready."}</div> : null}
          </div>
        </div>
      )}
      <p className="tiny muted center" style={{ marginTop: 10 }}>Native buttons work with keyboard and screen readers. Answers are checked by the server.</p>
    </div>
  );
}
