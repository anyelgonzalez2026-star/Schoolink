"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { reviewCardAction } from "@/app/actions/learning";
import { Icon } from "@/components/icons";
import { Badge, Progress } from "@/components/ui";

type Card = { id: string; front: string; back: string; due_at: string | null; reps: number; interval_days: number };

const RATINGS = [
  { value: 1, label: "Again", hint: "1", tone: "red" as const, message: "See it tomorrow" },
  { value: 2, label: "Hard", hint: "2", tone: "amber" as const, message: "Short interval" },
  { value: 3, label: "Good", hint: "3", tone: "blue" as const, message: "Normal interval" },
  { value: 4, label: "Easy", hint: "4", tone: "green" as const, message: "Longer interval" },
];

export function StudyClient({ title, cards }: { title: string; cards: Card[] }) {
  const [queue, setQueue] = useState<Card[]>(() => [...cards].sort((a, b) => String(a.due_at).localeCompare(String(b.due_at))));
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reviews, setReviews] = useState(0);
  const [mistakes, setMistakes] = useState<Card[]>([]);
  const [done, setDone] = useState(false);
  const [lastInterval, setLastInterval] = useState<number | null>(null);

  const current = queue[index];
  const progress = queue.length ? Math.round((index / queue.length) * 100) : 0;

  const rate = useCallback(async (rating: number) => {
    if (!current || busy || !flipped) return;
    setBusy(true);
    const result = await reviewCardAction(current.id, rating);
    setReviews((n) => n + 1);
    if (rating < 3) setMistakes((m) => (m.some((c) => c.id === current.id) ? m : [...m, current]));
    setLastInterval(result.interval);
    setBusy(false);
    setFlipped(false);
    if (index + 1 >= queue.length) setDone(true);
    else setIndex((i) => i + 1);
  }, [current, busy, flipped, index, queue.length]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (done || !current) return;
      if (e.code === "Space") { e.preventDefault(); setFlipped((f) => !f); }
      if (flipped && ["1", "2", "3", "4"].includes(e.key)) { e.preventDefault(); rate(Number(e.key)); }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flipped, rate, done, current]);

  const mistakeCards = useMemo(() => mistakes, [mistakes]);

  function restart(onlyMistakes = false) {
    const next = onlyMistakes && mistakeCards.length ? mistakeCards : [...cards].sort(() => Math.random() - 0.5);
    setQueue(next);
    setIndex(0);
    setFlipped(false);
    setDone(false);
    setReviews(0);
    setLastInterval(null);
    if (!onlyMistakes) setMistakes([]);
  }

  if (!cards.length) {
    return (
      <div className="card empty">
        <div className="empty-icon"><Icon name="study" size={20} /></div>
        <h3>No cards yet</h3>
        <p>Add cards to this set with the form above to start studying.</p>
      </div>
    );
  }

  if (done) {
    return (
      <div className="card card-pad center" aria-live="polite">
        <div className="stat-icon green" style={{ margin: "0 auto 12px", width: 48, height: 48 }}><Icon name="trophy" size={24} /></div>
        <h2 style={{ fontSize: 22 }}>Session complete</h2>
        <p className="muted small">You reviewed {reviews} card{reviews === 1 ? "" : "s"} in {title}.</p>
        <div className="grid grid-3" style={{ maxWidth: 520, margin: "18px auto" }}>
          <div><div className="stat-value">{reviews}</div><div className="stat-label">Reviewed</div></div>
          <div><div className="stat-value">{mistakeCards.length}</div><div className="stat-label">Need work</div></div>
          <div><div className="stat-value">{lastInterval ?? 0}d</div><div className="stat-label">Last interval</div></div>
        </div>
        <div className="row center" style={{ justifyContent: "center" }}>
          <button className="btn btn-primary" onClick={() => restart(false)} type="button"><Icon name="refresh" /> Study again</button>
          {mistakeCards.length ? <button className="btn" onClick={() => restart(true)} type="button">Review mistakes</button> : null}
        </div>
        {mistakeCards.length ? (
          <div className="mt-3" style={{ textAlign: "left", maxWidth: 560, margin: "20px auto 0" }}>
            <h3 style={{ fontSize: 13, marginBottom: 8 }}>Mistake review</h3>
            <div className="stack-sm">
              {mistakeCards.map((c) => (
                <div key={c.id} className="row-between card card-pad" style={{ padding: "9px 12px" }}>
                  <span className="small"><strong>{c.front}</strong> → {c.back}</span>
                  <Badge tone="amber">Again or hard</Badge>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div aria-live="polite">
      <div className="row-between mb-2 wrap">
        <div className="row small">
          <Badge tone="blue">Card {index + 1} of {queue.length}</Badge>
          {current.due_at && new Date(current.due_at) <= new Date() ? <Badge tone="amber">Due now</Badge> : <Badge tone="green">Scheduled</Badge>}
          <span className="tiny muted">Reps: {current.reps}</span>
        </div>
        <button className="btn btn-sm btn-ghost" type="button" onClick={() => restart(false)}><Icon name="refresh" /> Shuffle</button>
      </div>
      <Progress value={progress} label="Session progress" />
      <div
        className={`flashcard mt-2 ${flipped ? "flipped" : ""}`}
        role="button"
        tabIndex={0}
        aria-label={flipped ? "Answer side. Press Space to show the term." : "Term side. Press Space to reveal the answer."}
        onClick={() => setFlipped((f) => !f)}
        onKeyDown={(e) => { if (e.key === "Enter") setFlipped((f) => !f); }}
      >
        <div className="flashcard-inner">
          <div className="flash-face">
            <div>
              <div className="tiny muted" style={{ textTransform: "uppercase", letterSpacing: ".1em", marginBottom: 10 }}>Term</div>
              <div className="term">{current.front}</div>
            </div>
            <div className="hint">Click or press Space to reveal</div>
          </div>
          <div className="flash-face back">
            <div>
              <div className="tiny" style={{ textTransform: "uppercase", letterSpacing: ".1em", marginBottom: 10, opacity: .7 }}>Answer</div>
              <div style={{ fontSize: 21, fontWeight: 600 }}>{current.back}</div>
            </div>
            <div className="hint">Rate how well you knew this</div>
          </div>
        </div>
      </div>
      {!flipped ? (
        <button className="btn btn-primary btn-block btn-lg mt-2" type="button" onClick={() => setFlipped(true)}>Show answer <Icon name="eye" /></button>
      ) : (
        <div className="mt-2">
          <div className="grid grid-4" style={{ gap: 8 }}>
            {RATINGS.map((r) => (
              <button key={r.value} type="button" className="btn" disabled={busy} onClick={() => rate(r.value)} style={{ flexDirection: "column", gap: 2, padding: "10px 6px" }}>
                <span className="row" style={{ gap: 5 }}><span className="kbd">{r.hint}</span> {r.label}</span>
                <span className="tiny muted">{r.message}</span>
              </button>
            ))}
          </div>
          {lastInterval != null ? <p className="tiny muted center" style={{ marginTop: 8 }}>Last card scheduled in {lastInterval} day{lastInterval === 1 ? "" : "s"}.</p> : null}
          <p className="tiny muted center">Use keys 1–4 to rate. Scheduling adapts to your answers.</p>
        </div>
      )}
    </div>
  );
}
