import Link from "next/link";
import { requireUser, isStaff } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { hostPlayRoomAction, joinPlayRoomAction } from "@/app/actions/learning";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Play" };

export default async function PlayPage({ searchParams }: { searchParams: Promise<{ error?: string; q?: string }> }) {
  const user = await requireUser();
  const qp = await searchParams;
  const roomQ = (qp.q || "").trim().toLowerCase();
  const quizzes = user.school_id ? await all<{ id: string; title: string; mode: string; class_name: string | null; owner_name: string; question_count: number }>(
    `SELECT q.id, q.title, q.mode, c.name AS class_name, u.name AS owner_name,
      (SELECT COUNT(*) FROM questions x WHERE x.quiz_id = q.id) AS question_count
     FROM quizzes q JOIN users u ON u.id = q.owner_id LEFT JOIN classes c ON c.id = q.class_id
     WHERE q.school_id = ? AND q.status = 'published'
       AND (q.owner_id = ? OR ? = 1 OR q.class_id IS NULL OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = q.class_id AND e.user_id = ?))
     ORDER BY q.created_at DESC`, user.school_id, user.id, isStaff(user) ? 1 : 0, user.id
  ) : [];
  const rooms = user.school_id ? await all<{ id: string; code: string; status: string; title: string; host_name: string; players: number; created_at: string }>(
    `SELECT r.id, r.code, r.status, q.title, u.name AS host_name,
      (SELECT COUNT(*) FROM play_players p WHERE p.room_id = r.id) AS players, r.created_at
     FROM play_rooms r JOIN quizzes q ON q.id = r.quiz_id JOIN users u ON u.id = r.host_id
     WHERE q.school_id = ? AND r.status != 'finished'
       ${roomQ ? "AND (lower(q.title) LIKE ? OR lower(u.name) LIKE ? OR lower(r.code) LIKE ?)" : ""}
     ORDER BY r.created_at DESC LIMIT 12`, user.school_id, ...(roomQ ? [`%${roomQ}%`, `%${roomQ}%`, `%${roomQ}%`] : [])
  ) : [];
  const live = rooms.filter((r) => r.status === "active").length;
  const libraryCount = user.school_id ? (await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM records WHERE app = 'game_config' AND school_id = ? AND status = 'published'", user.school_id))?.c ?? 0 : 0;
  const puzzleCount = user.school_id ? (await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM records WHERE app = 'game_puzzle' AND school_id = ? AND status = 'published'", user.school_id))?.c ?? 0 : 0;
  const tournamentCount = user.school_id ? (await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM records WHERE app = 'game_tournament' AND school_id = ? AND status IN ('open','active')", user.school_id))?.c ?? 0 : 0;

  return (
    <div className="fade-in">
      <PageHeader eyebrow="Play" title="Live classroom games" subtitle="Host a quiz, share the code, and play together. Answers and scores are checked on the server." actions={<Link href="/play/games" className="btn btn-sm btn-primary"><Icon name="plus" /> Game library</Link>} />
      {qp.error ? <div className="alert alert-warn mb-2">{qp.error}</div> : null}
      <Tabs items={[
        { href: "/play", label: "Live rooms", active: true, count: rooms.length },
        { href: "/play/games", label: "Games", active: false, count: libraryCount },
        { href: "/play/puzzles", label: "Puzzles", active: false, count: puzzleCount },
        { href: "/play/tournaments", label: "Tournaments", active: false, count: tournamentCount },
        ...(isStaff(user) ? [{ href: "/play/libraries", label: "Libraries", active: false }, { href: "/play/reports", label: "Reports", active: false }] : []),
      ]} wrap />
      <div className="grid grid-4 mb-3">
        <Stat label="Live rooms" value={live} hint="In progress now" icon="play" tone={live ? "green" : "blue"} />
        <Stat label="Open lobbies" value={rooms.filter((r) => r.status === "lobby").length} hint="Waiting to start" icon="users" tone="amber" />
        <Stat label="Quiz games" value={quizzes.length} hint="Ready to host" icon="assess" tone="purple" />
        <Stat label="Your role" value={isStaff(user) ? "Host" : "Player"} hint={isStaff(user) ? "You can start games" : "Join with a code"} icon="trophy" />
      </div>
      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Open rooms" subtitle={roomQ ? `${rooms.length} result${rooms.length === 1 ? "" : "s"} for “${qp.q}”` : "Join a room with its code, or open a live room."} action={<form method="get" action="/play" className="row" style={{ gap: 4 }}><input name="q" defaultValue={qp.q || ""} placeholder="Search rooms or codes" aria-label="Search live rooms" style={{ width: 150, fontSize: 11.5 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" size={13} /></button>{roomQ ? <Link className="btn btn-sm btn-ghost" href="/play">Clear</Link> : null}</form>} />
            <div className="list">
              {rooms.map((r) => (
                <div key={r.id} className="list-item" style={{ alignItems: "center" }}>
                  <div className="list-icon"><Icon name={r.status === "active" ? "play" : "users"} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{r.title}</div>
                    <div className="sub">Host {r.host_name} · {r.players} player{r.players === 1 ? "" : "s"} · {formatDateTime(r.created_at)}</div>
                  </div>
                  <Badge tone={r.status === "active" ? "green" : "amber"}>{r.status}</Badge>
                  <Link href={`/play/room/${r.code}`} className="btn btn-sm">Open</Link>
                </div>
              ))}
              {!rooms.length ? <Empty icon="play" title={roomQ ? "No rooms match" : "No open rooms"} message={roomQ ? "Try another quiz title, host, or room code." : "Host a quiz to start a live game, or enter a code from your teacher."} /> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Quizzes you can host" subtitle={isStaff(user) ? "You can start a room from any quiz in your school." : "Only teachers can host live games."} />
            <div className="list">
              {quizzes.map((q) => (
                <div key={q.id} className="list-item" style={{ alignItems: "center" }}>
                  <div className="list-icon"><Icon name="assess" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{q.title}</div>
                    <div className="sub">{q.class_name || "All classes"} · {q.question_count} questions · by {q.owner_name}</div>
                  </div>
                  {isStaff(user) && q.question_count > 0 ? (
                    <form action={hostPlayRoomAction}>
                      <input type="hidden" name="quiz_id" value={q.id} />
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="play" /> Host</button>
                    </form>
                  ) : <Badge>{q.question_count ? "Preview" : "No questions"}</Badge>}
                </div>
              ))}
              {!quizzes.length ? <Empty icon="assess" title="No quiz games yet" message="Create a quiz in Assess first, then return here to host it." /> : null}
            </div>
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Join with a code" />
            <form action={joinPlayRoomAction}>
              <div className="card-body">
                <div className="field"><label htmlFor="code">Game code</label><input id="code" name="code" placeholder="e.g. K7M2QP" maxLength={8} autoCapitalize="characters" required style={{ textTransform: "uppercase", letterSpacing: ".2em", fontSize: 20, fontWeight: 700, textAlign: "center" }} /></div>
                <button className="btn btn-primary btn-block" type="submit"><Icon name="arrowRight" /> Join game</button>
                <p className="hint">The code is shown on the host screen. You must be in the same school as the quiz.</p>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="How it works" />
            <div className="card-body small muted">
              <ol style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
                <li>The teacher hosts a quiz and shares the code.</li>
                <li>Players join from this page.</li>
                <li>The host starts the game.</li>
                <li>Each question is timed. Correct answers score points.</li>
                <li>The leaderboard and scores are saved.</li>
              </ol>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
