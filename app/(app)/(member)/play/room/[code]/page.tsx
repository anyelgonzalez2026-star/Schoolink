import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one, db } from "@/lib/db";
import { joinPlayRoomAction, rematchPlayRoomAction } from "@/app/actions/learning";
import { Badge, Card, CardHeader, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { PlayRoom } from "@/components/learning/PlayRoom";
import { asJson } from "@/lib/utils";

export const metadata = { title: "Live game" };
const SECONDS = 20;

export default async function PlayRoomPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ error?: string }> }) {
  const user = await requireUser();
  const { code } = await params;
  const qp = await searchParams;
  const room = await one<{ id: string; quiz_id: string; host_id: string; code: string; status: string; started_at: string | null; created_at: string }>(
    "SELECT id, quiz_id, host_id, code, status, started_at, created_at FROM play_rooms WHERE upper(code) = ?", code.toUpperCase()
  );
  if (!room) notFound();
  const quiz = await one<{ id: string; school_id: string; class_id: string | null; title: string; mode: string }>("SELECT id, school_id, class_id, title, mode FROM quizzes WHERE id = ?", room.quiz_id);
  if (!quiz || !user.school_id || quiz.school_id !== user.school_id) notFound();
  const enrolled = quiz.class_id ? await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ?", quiz.class_id, user.id) : null;
  if (!enrolled && !isSchoolAdmin(user) && quiz.class_id) {
    const staff = ["teacher", "principal", "counselor", "it_admin", "assistant", "substitute"].includes(user.role);
    if (!staff && quiz.class_id) notFound();
  }
  const players = await all<{ user_id: string; name: string; avatar_color: string; score: number }>(
    `SELECT p.user_id, p.score, u.name, u.avatar_color FROM play_players p JOIN users u ON u.id = p.user_id
     WHERE p.room_id = ? ORDER BY p.score DESC, p.joined_at`, room.id
  );
  const isPlayer = players.some((p) => p.user_id === user.id);
  const isHost = room.host_id === user.id;
  const questions = await all<{ id: string; prompt: string; options: string; points: number; position: number }>(
    "SELECT id, prompt, options, points, position FROM questions WHERE quiz_id = ? AND type = 'mcq' ORDER BY position", room.quiz_id
  );
  let status = room.status;
  let index = -1;
  let question = null;
  let secondsLeft = 0;
  let myAnswer: string | null = null;
  if (status === "active" && room.started_at) {
    const elapsed = (Date.now() - new Date(room.started_at).getTime()) / 1000;
    index = Math.floor(elapsed / SECONDS);
    if (index >= questions.length) {
      await db.prepare("UPDATE play_rooms SET status = 'finished' WHERE id = ?").run(room.id);
      status = "finished";
      index = questions.length - 1;
    } else {
      const q = questions[index];
      question = { id: q.id, prompt: q.prompt, options: asJson<string[]>(q.options, []), points: q.points };
      secondsLeft = Math.max(0, Math.ceil(SECONDS - (elapsed % SECONDS)));
      const a = await one<{ answer: string }>("SELECT answer FROM play_answers WHERE room_id = ? AND question_id = ? AND user_id = ?", room.id, q.id, user.id);
      myAnswer = a?.answer ?? null;
    }
  }
  const report = status === "finished"
    ? await all<{ id: string; prompt: string; position: number; points: number; answered: number; correct_count: number }>(
      `SELECT q.id, q.prompt, q.position, q.points,
         (SELECT COUNT(*) FROM play_answers a WHERE a.room_id = ? AND a.question_id = q.id) AS answered,
         (SELECT COUNT(*) FROM play_answers a WHERE a.room_id = ? AND a.question_id = q.id AND a.correct = 1) AS correct_count
       FROM questions q WHERE q.quiz_id = ? AND q.type = 'mcq' ORDER BY q.position`,
      room.id, room.id, room.quiz_id
    )
    : [];
  const totalAnswers = report.reduce((n, r) => n + Number(r.answered), 0);
  const totalCorrect = report.reduce((n, r) => n + Number(r.correct_count), 0);
  const myStats = isPlayer && status === "finished"
    ? await one<{ answered: number; correct: number }>(
      "SELECT COUNT(*) AS answered, COALESCE(SUM(CASE WHEN correct = 1 THEN 1 ELSE 0 END),0) AS correct FROM play_answers WHERE room_id = ? AND user_id = ?",
      room.id, user.id
    )
    : undefined;
  const myScore = players.find((p) => p.user_id === user.id)?.score ?? 0;
  const myRank = players.findIndex((p) => p.user_id === user.id) + 1;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Live game"
        title={quiz.title}
        subtitle={`Room ${room.code} · ${players.length} player${players.length === 1 ? "" : "s"}`}
        actions={
          <div className="row wrap">
            <Badge tone={status === "active" ? "green" : status === "lobby" ? "amber" : "default"}>{status === "lobby" ? "Lobby" : status === "active" ? "Live" : "Finished"}</Badge>
            {isHost && status === "finished" ? (
              <form action={rematchPlayRoomAction}>
                <input type="hidden" name="room_id" value={room.id} />
                <button className="btn btn-sm btn-primary" type="submit"><Icon name="refresh" /> Rematch</button>
              </form>
            ) : null}
          </div>
        }
      />
      {qp.error ? <div className="alert alert-warn mb-2">{qp.error}</div> : null}
      {!isPlayer && status !== "finished" ? (
        <div className="card card-pad mb-2">
          <div className="row-between wrap">
            <div><strong className="small">You are not a player in this room yet.</strong><div className="tiny muted">Join to answer questions and appear on the leaderboard.</div></div>
            <form action={joinPlayRoomAction}><input type="hidden" name="code" value={room.code} /><button className="btn btn-primary" type="submit"><Icon name="play" /> Join room</button></form>
          </div>
        </div>
      ) : null}
      {status === "lobby" && isHost ? <div className="alert alert-info mb-2"><Icon name="info" /> Share code <strong>{room.code}</strong>. The game starts when you press Start. Each question lasts {SECONDS} seconds.</div> : null}
      <PlayRoom
        roomId={room.id}
        code={room.code}
        quizTitle={quiz.title}
        status={status}
        question={question}
        index={Math.max(0, index)}
        total={questions.length}
        secondsLeft={secondsLeft}
        players={players}
        myAnswer={myAnswer}
        isHost={isHost}
        isPlayer={isPlayer}
      />
      {status === "finished" ? (
        <div className="grid grid-2 mt-3">
          <Card>
            <CardHeader title="Game report" subtitle={`${totalAnswers} answer${totalAnswers === 1 ? "" : "s"} · ${totalCorrect} correct · ${report.length} questions`} />
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Question</th><th className="num">Answers</th><th className="num">Correct</th><th className="num">Accuracy</th></tr></thead>
                <tbody>
                  {report.map((r, i) => (
                    <tr key={r.id}>
                      <td><span className="tiny muted">Q{i + 1}</span> {r.prompt}</td>
                      <td className="num">{r.answered}</td>
                      <td className="num">{r.correct_count}</td>
                      <td className="num">{Number(r.answered) ? `${Math.round((Number(r.correct_count) / Number(r.answered)) * 100)}%` : "—"}</td>
                    </tr>
                  ))}
                  {!report.length ? <tr><td colSpan={4} className="muted">No multiple-choice questions were played.</td></tr> : null}
                </tbody>
              </table>
            </div>
            <div className="card-foot tiny muted">The report shows answer counts only. Correct answer keys are not sent to players after the game.</div>
          </Card>
          <Card>
            <CardHeader title={isPlayer ? "Your result" : "Class result"} subtitle={`Room ${room.code}`} />
            <div className="card-body stack-sm">
              {isPlayer ? (
                <>
                  <div className="row-between"><span>Your rank</span><strong>{myRank > 0 ? `#${myRank} of ${players.length}` : "—"}</strong></div>
                  <div className="row-between"><span>Your score</span><strong>{myScore} pts</strong></div>
                  <div className="row-between"><span>Your answers</span><strong>{myStats?.answered ?? 0} · {myStats?.correct ?? 0} correct</strong></div>
                </>
              ) : (
                <>
                  <div className="row-between"><span>Players</span><strong>{players.length}</strong></div>
                  <div className="row-between"><span>Top score</span><strong>{players[0]?.score ?? 0} pts</strong></div>
                  <div className="row-between"><span>Answer accuracy</span><strong>{totalAnswers ? `${Math.round((totalCorrect / totalAnswers) * 100)}%` : "—"}</strong></div>
                </>
              )}
              <p className="tiny muted" style={{ margin: 0 }}>Scores and answers are saved in the school database. Refresh the page to see late answers.</p>
            </div>
          </Card>
        </div>
      ) : null}
      <p className="tiny muted center" style={{ marginTop: 12 }}>Scores are saved in the school database. Answers are validated on the server, not in the browser.</p>
    </div>
  );
}
