"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { submitPlayAnswerAction, startPlayRoomAction, endPlayRoomAction } from "@/app/actions/learning";
import { Icon } from "@/components/icons";
import { Badge } from "@/components/ui";

type Player = { user_id: string; name: string; avatar_color: string; score: number };
type Question = { id: string; prompt: string; options: string[]; points: number } | null;

export function PlayRoom({
  roomId, code, quizTitle, status, question, index, total, secondsLeft, players, myAnswer, isHost, isPlayer,
}: {
  roomId: string; code: string; quizTitle: string; status: string; question: Question; index: number; total: number;
  secondsLeft: number; players: Player[]; myAnswer: string | null; isHost: boolean; isPlayer: boolean;
}) {
  const router = useRouter();
  const [left, setLeft] = useState(secondsLeft);
  const [result, setResult] = useState<{ correct: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => { setLeft(secondsLeft); setResult(null); }, [secondsLeft, question?.id]);
  useEffect(() => {
    const poll = setInterval(() => router.refresh(), 2500);
    return () => clearInterval(poll);
  }, [router]);
  useEffect(() => {
    if (status !== "active") return;
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(t);
  }, [status, question?.id]);

  async function answer(option: string) {
    if (!question || busy) return;
    setBusy(true);
    const res = await submitPlayAnswerAction(roomId, question.id, option);
    setBusy(false);
    if (res.ok) setResult({ correct: !!res.correct, text: res.correct ? "Correct!" : "Not this time." });
    else setResult({ correct: false, text: res.error || "Could not submit." });
    router.refresh();
  }

  async function copyCode() {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {}
  }

  return (
    <div className="fade-in">
      <div className="card card-pad mb-2" style={{ background: "linear-gradient(120deg,#0b1f3f,#174a8c)", color: "#fff", borderColor: "#174a8c" }}>
        <div className="row-between wrap">
          <div>
            <div className="tiny" style={{ opacity: .7, textTransform: "uppercase", letterSpacing: ".12em" }}>Live game</div>
            <h2 style={{ fontSize: 21 }}>{quizTitle}</h2>
            <div className="small" style={{ color: "#c4d6ee" }}>{status === "lobby" ? "Waiting for players" : status === "active" ? "Question in progress" : "Final results"}</div>
          </div>
          <button className="btn" type="button" onClick={copyCode} style={{ background: "rgba(255,255,255,.12)", borderColor: "rgba(255,255,255,.25)", color: "#fff" }}>
            <span className="kbd" style={{ background: "rgba(255,255,255,.16)", borderColor: "rgba(255,255,255,.3)", color: "#fff", fontSize: 16, letterSpacing: ".16em" }}>{code}</span>
            {copied ? "Copied" : "Copy code"}
          </button>
        </div>
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <div className="card">
            <div className="card-head"><div><h2>{status === "lobby" ? "Lobby" : status === "finished" ? "Final standings" : `Question ${index + 1} of ${total}`}</h2><div className="sub">{isHost ? "You are hosting" : "Your game view"}</div></div>{status === "active" ? <Badge tone={left <= 5 ? "red" : "blue"}><Icon name="clock" size={12} /> {left}s</Badge> : null}</div>
            <div className="card-body">
              {status === "lobby" ? (
                <div className="center" style={{ padding: "26px 10px" }}>
                  <div className="stat-icon blue" style={{ margin: "0 auto 12px", width: 46, height: 46 }}><Icon name="play" size={22} /></div>
                  <h3 style={{ fontSize: 18 }}>Share the code {code}</h3>
                  <p className="small muted">Players join from Play → Join a game. The host starts when everyone is ready.</p>
                  {isHost ? <StartButton roomId={roomId} code={code} /> : <p className="small">Waiting for the host to start…</p>}
                </div>
              ) : status === "active" && question ? (
                <div>
                  <h3 style={{ fontSize: 18, marginBottom: 14 }}>{question.prompt}</h3>
                  <div className="grid grid-2">
                    {question.options.map((o, i) => {
                      const chosen = myAnswer === o;
                      return (
                        <button key={o} type="button" className={`option ${chosen ? "selected" : ""}`} onClick={() => answer(o)} disabled={busy || !!myAnswer || left <= 0} style={{ textAlign: "left" }}>
                          <span className="badge badge-navy">{String.fromCharCode(65 + i)}</span>
                          <span>{o}</span>
                        </button>
                      );
                    })}
                  </div>
                  {result ? <div className={`alert mt-2 ${result.correct ? "alert-success" : "alert-warn"}`}>{result.correct ? <Icon name="checkCircle" /> : <Icon name="info" />}{result.text}</div> : null}
                  {myAnswer && !result ? <div className="alert alert-info mt-2"><Icon name="check" />Answer locked in: {myAnswer}</div> : null}
                  {left <= 0 ? <p className="small muted center mt-2">Time is up. The next question loads automatically.</p> : null}
                </div>
              ) : (
                <div>
                  <div className="center" style={{ padding: 14 }}>
                    <div className="stat-icon purple" style={{ margin: "0 auto 10px", width: 46, height: 46 }}><Icon name="trophy" size={22} /></div>
                    <h3 style={{ fontSize: 19 }}>Game finished</h3>
                    <p className="small muted">Scores are saved. Start another game from Play.</p>
                  </div>
                  <Leaderboard players={players} />
                </div>
              )}
            </div>
          </div>
          {isPlayer && status === "active" ? <p className="tiny muted center">Answer before the timer ends. Each correct answer adds the question&apos;s points. You can answer each question once.</p> : null}
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-head"><h2>Players</h2><Badge tone="blue">{players.length}</Badge></div>
            <div className="list">
              {players.length ? players.map((p, i) => (
                <div key={p.user_id} className="list-item" style={{ alignItems: "center" }}>
                  <span className="badge badge-navy">{i + 1}</span>
                  <span className="avatar sm" style={{ background: p.avatar_color }}>{p.name.split(" ").map((n) => n[0]).slice(0, 2).join("")}</span>
                  <div className="title" style={{ flex: 1 }}>{p.name}</div>
                  <strong className="small">{p.score} pts</strong>
                </div>
              )) : <div className="empty" style={{ padding: 20 }}><p className="small muted">No players yet. Share the code.</p></div>}
            </div>
          </div>
          {isHost && status !== "finished" ? (
            <form action={endPlayRoomAction}>
              <input type="hidden" name="room_id" value={roomId} />
              <button className="btn btn-sm btn-block" type="submit">End game</button>
            </form>
          ) : null}
          <div className="card card-pad small muted">
            <strong style={{ color: "var(--text)" }}>How scoring works</strong>
            <p style={{ margin: "5px 0 0" }}>Each correct answer adds points. Answers are checked on the server. A player can answer each question once.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

function StartButton({ roomId, code }: { roomId: string; code: string }) {
  return (
    <form action={startPlayRoomAction} style={{ marginTop: 14 }}>
      <input type="hidden" name="room_id" value={roomId} />
      <input type="hidden" name="code" value={code} />
      <button className="btn btn-primary btn-lg" type="submit"><Icon name="play" /> Start game</button>
    </form>
  );
}

function Leaderboard({ players }: { players: Player[] }) {
  return (
    <div className="table-wrap">
      <table className="data">
        <thead><tr><th>Rank</th><th>Player</th><th className="num">Score</th></tr></thead>
        <tbody>
          {players.map((p, i) => (
            <tr key={p.user_id}><td><Badge tone={i === 0 ? "amber" : "default"}>{i + 1}</Badge></td><td>{p.name}</td><td className="num"><strong>{p.score}</strong></td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
