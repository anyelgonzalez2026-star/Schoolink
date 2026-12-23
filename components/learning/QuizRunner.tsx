"use client";

import { useEffect, useRef, useState } from "react";
import { startAttemptAction, submitAttemptAction } from "@/app/actions/learning";
import { Icon } from "@/components/icons";
import { Badge } from "@/components/ui";

type Question = { id: string; type: string; prompt: string; options: string[]; points: number };

export function QuizRunner({ quizId, questions, timeLimitMin, title, accessCode = "" }: { quizId: string; questions: Question[]; timeLimitMin: number | null; title: string; accessCode?: string }) {
  const [seconds, setSeconds] = useState((timeLimitMin || 0) * 60);
  const [answered, setAnswered] = useState<Record<string, string>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [total, setTotal] = useState((timeLimitMin || 0) * 60);
  const [startError, setStartError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    let active = true;
    startAttemptAction(quizId, accessCode)
      .then((result) => {
        if (!active) return;
        if (!result.ok) {
          setStartError(result.error || "This assessment could not be started.");
          return;
        }
        setStarted(true);
        if (typeof result.seconds === "number") {
          setTotal(result.seconds);
          setSeconds(result.seconds);
        }
      })
      .catch(() => { if (active) setStartError("This assessment could not be started. Check your connection and reload the page."); });
    return () => { active = false; };
  }, [quizId, accessCode]);

  useEffect(() => {
    if (!total || !started) return;
    const timer = setInterval(() => {
      setSeconds((s) => {
        if (s <= 1) {
          clearInterval(timer);
          if (formRef.current && !submitting) {
            setSubmitting(true);
            formRef.current.requestSubmit();
          }
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [total, submitting, started]);

  return (
    <form action={submitAttemptAction} ref={formRef} onSubmit={() => setSubmitting(true)}>
      <input type="hidden" name="quiz_id" value={quizId} />
      <input type="hidden" name="access_code" value={accessCode} />
      {startError ? <div className="alert alert-danger mb-2" role="alert"><Icon name="warning" /> {startError}</div> : null}
      {!started && !startError ? <div className="alert alert-info mb-2"><Icon name="clock" /> Preparing your attempt and timer…</div> : null}
      <div className="row-between mb-2 wrap">
        <div className="row"><Badge tone="blue">{questions.length} questions</Badge><Badge>{questions.reduce((n, q) => n + q.points, 0)} points</Badge></div>
        {total ? (
          <div className={`badge ${seconds < 60 ? "badge-red" : seconds < 300 ? "badge-amber" : "badge-blue"}`} style={{ padding: "5px 10px" }}>
            <Icon name="clock" size={13} /> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} left
          </div>
        ) : <Badge tone="green">No time limit</Badge>}
      </div>
      <div className="stack">
        {questions.map((q, i) => (
          <div className="card card-pad" key={q.id}>
            <div className="row-between" style={{ alignItems: "flex-start", marginBottom: 10 }}>
              <div className="row" style={{ alignItems: "flex-start" }}>
                <span className="badge badge-navy" style={{ marginTop: 1 }}>{i + 1}</span>
                <strong style={{ fontSize: 14 }}>{q.prompt}</strong>
              </div>
              <span className="tiny muted">{q.points} pt{q.points === 1 ? "" : "s"}</span>
            </div>
            {q.type === "mcq" ? (
              <div className="stack-sm">
                {q.options.map((opt) => (
                  <label key={opt} className={`option ${answered[q.id] === opt ? "selected" : ""}`}>
                    <input type="radio" name={`answer_${q.id}`} value={opt} checked={answered[q.id] === opt} onChange={() => setAnswered((a) => ({ ...a, [q.id]: opt }))} />
                    <span>{opt}</span>
                  </label>
                ))}
              </div>
            ) : (
              <div>
                <label htmlFor={`answer_${q.id}`} className="sr-only">Your answer to question {i + 1}</label>
                <textarea id={`answer_${q.id}`} name={`answer_${q.id}`} placeholder="Write your answer…" rows={4} onChange={(e) => setAnswered((a) => ({ ...a, [q.id]: e.target.value }))} />
                <div className="hint">Written answers are reviewed by your teacher. Auto-graded questions count immediately.</div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="row-between card card-pad mt-2">
        <div className="small muted">{Object.values(answered).filter(Boolean).length} of {questions.length} answered</div>
        <button className="btn btn-primary btn-lg" type="submit" disabled={submitting || !!startError || !started}><Icon name="send" /> {submitting ? "Submitting…" : `Submit ${title}`}</button>
      </div>
    </form>
  );
}
