"use client";

import { useEffect, useRef, useState } from "react";
import { submitPuzzleResultAction } from "@/app/actions/games";
import { Badge, Progress } from "@/components/ui";
import { Icon } from "@/components/icons";
import type { GameAccessibility } from "@/lib/games";

type Item = { id: string; text: string };

export function PuzzleBoard({
  puzzleId, title, leftItems, rightItems, timeLimit, accessibility, preview,
}: {
  puzzleId: string;
  title: string;
  leftItems: Item[];
  rightItems: Item[];
  timeLimit: number;
  accessibility: GameAccessibility;
  preview: boolean;
}) {
  const [leftId, setLeftId] = useState<string | null>(null);
  const [matched, setMatched] = useState<Set<string>>(new Set());
  const [selections, setSelections] = useState<Array<{ leftId: string; rightId: string }>>([]);
  const [wrong, setWrong] = useState(0);
  const [left, setLeft] = useState(timeLimit);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; score?: number; matched?: number; total?: number; error?: string } | null>(null);
  const started = useRef(Date.now());

  useEffect(() => {
    if (result) return;
    const timer = setInterval(() => setLeft((value) => Math.max(0, value - 1)), 1000);
    return () => clearInterval(timer);
  }, [result]);

  useEffect(() => {
    if (left !== 0 || result || busy) return;
    const allMatched = matched.size === leftItems.length;
    if (allMatched) return;
    const timer = setTimeout(() => { void finish(); }, 400);
    return () => clearTimeout(timer);
    // finish is intentionally called once when the timer reaches zero.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);

  function chooseRight(rightId: string) {
    if (!leftId || result || matched.has(leftId) || matched.has(rightId)) return;
    const next = [...selections, { leftId, rightId }];
    setSelections(next);
    if (leftId === rightId) {
      const updated = new Set(matched);
      updated.add(leftId);
      setMatched(updated);
      setLeftId(null);
    } else {
      setWrong((value) => value + 1);
      setLeftId(null);
    }
  }

  async function finish() {
    if (busy || result) return;
    if (preview) {
      setResult({ ok: true, score: 0, matched: matched.size, total: leftItems.length });
      return;
    }
    setBusy(true);
    const duration = Math.max(1, Math.round((Date.now() - started.current) / 1000));
    const response = await submitPuzzleResultAction(puzzleId, selections, duration);
    setBusy(false);
    setResult(response);
  }

  const surface = accessibility.high_contrast ? { background: "#0b1220", color: "#f8fafc", borderColor: "#334155" } : undefined;
  const textSize = accessibility.large_text ? 17 : undefined;
  const complete = matched.size === leftItems.length;

  if (result) {
    return (
      <div className="card fade-in">
        <div className="card-body center" style={{ padding: 30 }}>
          {result.ok ? (
            <>
              <div className="stat-icon green" style={{ margin: "0 auto 12px", width: 52, height: 52 }}><Icon name="trophy" size={24} /></div>
              <h3 style={{ fontSize: 22 }}>{preview ? "Preview complete" : "Puzzle complete"}</h3>
              {preview ? <p className="small muted">Staff previews do not save a student result.</p> : (
                <>
                  <p className="small muted">Your result is saved in the school database.</p>
                  <div className="grid grid-3 mt-2">
                    <div><div className="stat-label">Score</div><div className="stat-value">{result.score ?? 0}%</div></div>
                    <div><div className="stat-label">Matched</div><div className="stat-value">{result.matched ?? 0}</div></div>
                    <div><div className="stat-label">Pairs</div><div className="stat-value">{result.total ?? 0}</div></div>
                  </div>
                </>
              )}
              <div className="row center mt-3" style={{ justifyContent: "center" }}>
                <a className="btn" href={`/play/puzzles/${puzzleId}`}>Back to puzzle</a>
                <a className="btn" href="/play/puzzles">Puzzle shelf</a>
              </div>
            </>
          ) : (
            <>
              <div className="stat-icon red" style={{ margin: "0 auto 12px", width: 52, height: 52 }}><Icon name="warning" size={24} /></div>
              <h3 style={{ fontSize: 19 }}>Could not submit</h3>
              <p className="small muted">{result.error || "Try again from the puzzle page."}</p>
              <a className="btn" href={`/play/puzzles/${puzzleId}`}>Back to puzzle</a>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="fade-in" style={{ transition: accessibility.reduce_motion ? "none" : undefined }}>
      <div className="card card-pad mb-2" style={surface}>
        <div className="row-between wrap" style={{ gap: 10 }}>
          <div><div className="tiny" style={{ opacity: 0.72, textTransform: "uppercase", letterSpacing: ".1em" }}>{preview ? "Staff preview" : "Matching puzzle"}</div><h2 style={{ fontSize: 20 }}>{title}</h2><div className="small" style={{ opacity: 0.8 }}>{matched.size} of {leftItems.length} matched · {wrong} miss{wrong === 1 ? "" : "es"}</div></div>
          <Badge tone={left <= 15 ? "red" : "blue"}><Icon name="clock" size={12} /> {left}s</Badge>
        </div>
      </div>
      <Progress value={(matched.size / Math.max(1, leftItems.length)) * 100} tone={complete ? "green" : "blue"} />
      <div className="grid grid-2 mt-2">
        <div className="card" style={surface}>
          <div className="card-head"><h2>Prompts</h2><span className="badge">{leftItems.length}</span></div>
          <div className="card-body stack-sm">
            {leftItems.map((item) => {
              const isMatched = matched.has(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`option ${leftId === item.id ? "selected" : ""}`}
                  aria-pressed={leftId === item.id}
                  disabled={isMatched}
                  onClick={() => setLeftId(item.id)}
                  style={{ textAlign: "left", opacity: isMatched ? 0.45 : 1, fontSize: textSize, color: surface ? "#f8fafc" : undefined }}
                >
                  <span className="badge badge-navy">{isMatched ? <Icon name="check" size={12} /> : "?"}</span>
                  <span>{item.text}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="card" style={surface}>
          <div className="card-head"><h2>Matches</h2><span className="badge">{rightItems.length}</span></div>
          <div className="card-body stack-sm">
            {rightItems.map((item) => {
              const isMatched = matched.has(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  className="option"
                  aria-label={`Match with ${item.text}`}
                  disabled={!leftId || isMatched || busy}
                  onClick={() => chooseRight(item.id)}
                  style={{ textAlign: "left", opacity: isMatched ? 0.45 : 1, fontSize: textSize, color: surface ? "#f8fafc" : undefined }}
                >
                  <span className="badge badge-navy">{isMatched ? <Icon name="check" size={12} /> : "→"}</span>
                  <span>{item.text}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="row-between wrap mt-2" style={{ gap: 8 }}>
        <span className="small muted" aria-live="polite">{leftId ? "Now choose its match on the right." : complete ? "Every pair is matched." : "Choose a prompt, then its match."}</span>
        <button className="btn btn-primary" type="button" onClick={finish} disabled={busy}>
          {busy ? "Saving…" : preview ? "Finish preview" : complete ? "Submit result" : "Finish early"}
        </button>
      </div>
      <p className="tiny muted center" style={{ marginTop: 10 }}>Use Tab and Enter or Space. Each pair can be matched once. The server checks the result.</p>
    </div>
  );
}
