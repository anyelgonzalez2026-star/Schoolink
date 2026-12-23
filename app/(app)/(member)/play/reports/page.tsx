import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { resolveGameReportAction } from "@/app/actions/games";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseGameMeta, type GameMeta, type PuzzleMeta } from "@/lib/games";

export const metadata = { title: "Game reports" };

export default async function GameReportsPage({ searchParams }: { searchParams: Promise<{ tab?: string; decided?: string; q?: string }> }) {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/dashboard");
  const params = await searchParams;
  const tab = params.tab === "moderation" ? "moderation" : "overview";
  const q = (params.q || "").trim();
  if (!user.school_id) redirect("/dashboard");
  const classes = await classesFor(user);
  const classIds = classes.map((c) => c.id);
  const admin = isSchoolAdmin(user);
  const classFilter = admin ? "" : classIds.length ? `AND (q.class_id IS NULL OR q.class_id IN (${classIds.map(() => "?").join(",")}))` : "AND q.class_id IS NULL";
  const classArgs = admin ? [] : classIds;

  const rooms = await all<{ id: string; code: string; status: string; quiz_title: string; host_name: string; class_name: string | null; created_at: string; players: number; answers: number; correct: number; average: number }>(
    `SELECT r.id, r.code, r.status, q.title AS quiz_title, u.name AS host_name, c.name AS class_name, r.created_at,
       (SELECT COUNT(*)::int FROM play_players p WHERE p.room_id = r.id) AS players,
       (SELECT COUNT(*)::int FROM play_answers a WHERE a.room_id = r.id) AS answers,
       (SELECT COUNT(*)::int FROM play_answers a WHERE a.room_id = r.id AND a.correct = 1) AS correct,
       (SELECT COALESCE(AVG(p.score),0) FROM play_players p WHERE p.room_id = r.id) AS average
     FROM play_rooms r JOIN quizzes q ON q.id = r.quiz_id JOIN users u ON u.id = r.host_id LEFT JOIN classes c ON c.id = q.class_id
     WHERE q.school_id = ? ${classFilter} ORDER BY r.created_at DESC LIMIT 50`,
    user.school_id, ...classArgs
  );
  const configs = await all<{ id: string; title: string; status: string; meta: string | null; attempts: number; average: number }>(
    `SELECT r.id, r.title, r.status, r.meta,
       (SELECT COUNT(*)::int FROM record_responses x WHERE x.record_id = r.id) AS attempts,
       (SELECT COALESCE(AVG((x.data::jsonb ->> 'score')::numeric),0) FROM record_responses x WHERE x.record_id = r.id) AS average
     FROM records r WHERE r.app = 'game_config' AND r.school_id = ? ${admin ? "" : "AND (r.owner_id = ? OR (r.meta::jsonb ->> 'class_id') = ANY(ARRAY[" + classIds.map(() => "?").join(",") + "]::text[]))"}
     ORDER BY r.updated_at DESC LIMIT 40`,
    ...(admin ? [user.school_id] : [user.school_id, user.id, ...classIds])
  );
  const puzzles = await all<{ id: string; title: string; meta: string | null; attempts: number; average: number }>(
    `SELECT r.id, r.title, r.meta,
       (SELECT COUNT(*)::int FROM record_responses x WHERE x.record_id = r.id) AS attempts,
       (SELECT COALESCE(AVG((x.data::jsonb ->> 'score')::numeric),0) FROM record_responses x WHERE x.record_id = r.id) AS average
     FROM records r WHERE r.app = 'game_puzzle' AND r.school_id = ? ORDER BY r.created_at DESC LIMIT 40`,
    user.school_id
  );
  const tournaments = await all<{ id: string; title: string; status: string; meta: string | null }>(
    "SELECT id, title, status, meta FROM records WHERE app = 'game_tournament' AND school_id = ? ORDER BY created_at DESC LIMIT 30", user.school_id
  );
  const reports = admin
    ? await all<{ id: string; title: string; body: string | null; created_at: string; meta: string | null; reporter: string }>(
      `SELECT r.id, r.title, r.body, r.created_at, r.meta, u.name AS reporter FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'game_moderation' AND r.school_id = ? AND r.status = 'open'
       ${q ? "AND (r.title ILIKE ? OR COALESCE(r.body,'') ILIKE ? OR u.name ILIKE ?)" : ""}
       ORDER BY r.created_at DESC LIMIT 50`,
      ...(q ? [user.school_id, `%${q}%`, `%${q}%`, `%${q}%`] : [user.school_id])
    )
    : [];
  const attempts = rooms.reduce((sum, room) => sum + Number(room.answers), 0);
  const live = rooms.filter((room) => room.status === "active").length;
  const challengeAttempts = configs.reduce((sum, config) => sum + Number(config.attempts), 0);
  const puzzleAttempts = puzzles.reduce((sum, puzzle) => sum + Number(puzzle.attempts), 0);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Play"
        title="Game reports"
        subtitle="Real room, answer, challenge, puzzle, and tournament data. Teacher views follow class access; administrators see the school."
        actions={<a className="btn btn-sm" href="/play/reports/export?type=rooms"><Icon name="download" /> CSV</a>}
      />
      {params.decided ? <div className="alert alert-success mb-2">Moderation decision saved.</div> : null}
      <Tabs items={[
        { href: "/play", label: "Live rooms", active: false },
        { href: "/play/games", label: "Games", active: false },
        { href: "/play/puzzles", label: "Puzzles", active: false },
        { href: "/play/tournaments", label: "Tournaments", active: false },
        { href: "/play/reports", label: "Reports", active: tab === "overview" },
        ...(admin ? [{ href: "/play/reports?tab=moderation", label: "Moderation", active: tab === "moderation", count: reports.length }] : []),
      ]} wrap />
      <div className="grid grid-4 mb-3">
        <Stat label="Rooms" value={rooms.length} hint={`${live} live now`} icon="play" tone={live ? "green" : "blue"} />
        <Stat label="Answers" value={attempts} hint="Server-checked live answers" icon="checkCircle" tone="purple" />
        <Stat label="Challenge attempts" value={challengeAttempts} hint="Saved solo games" icon="activity" />
        <Stat label="Puzzle attempts" value={puzzleAttempts} hint="Saved matching games" icon="study" tone="amber" />
      </div>

      {tab === "moderation" && admin ? (
        <Card>
          <CardHeader title="Moderation queue" subtitle={`${reports.length} open report${reports.length === 1 ? "" : "s"}`} action={
            <div className="row wrap" style={{ gap: 6 }}>
              <form method="get" action="/play/reports" className="row" style={{ gap: 4 }}>
                <input type="hidden" name="tab" value="moderation" />
                <input name="q" defaultValue={q} placeholder="Search reports" aria-label="Search moderation reports" style={{ width: 150 }} />
                <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
              </form>
              <a className="btn btn-sm" href="/play/reports/export?type=moderation"><Icon name="download" /> CSV</a>
            </div>
          } />
          {reports.length ? reports.map((report) => {
            const meta = (() => { try { return JSON.parse(report.meta || "{}") as { target_id?: string; target_title?: string; reason?: string }; } catch { return {}; } })();
            return (
              <div key={report.id} className="list-item" style={{ alignItems: "flex-start" }}>
                <div className="list-icon"><Icon name="warning" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 6 }}><strong className="small">{meta.target_title || report.title}</strong><Badge tone="amber">open</Badge></div>
                  <div className="sub">{meta.reason || report.body || "No reason given."} · {report.reporter}</div>
                  <div className="tiny muted">{formatDateTime(report.created_at)}</div>
                  <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                    {meta.target_id ? <Link className="btn btn-sm" href={`/play/games/${meta.target_id}`}>Open game</Link> : null}
                    <form action={resolveGameReportAction}><input type="hidden" name="report_id" value={report.id} /><input type="hidden" name="decision" value="dismissed" /><button className="btn btn-sm" type="submit">Dismiss</button></form>
                    <form action={resolveGameReportAction}><input type="hidden" name="report_id" value={report.id} /><input type="hidden" name="decision" value="actioned" /><button className="btn btn-sm btn-danger" type="submit">Hide game</button></form>
                  </div>
                </div>
              </div>
            );
          }) : <Empty icon="shield" title="No open reports" message="Student reports appear here for administrator review." />}
        </Card>
      ) : (
        <div className="stack">
          <Card>
            <CardHeader title="Live room results" subtitle="Players, answers, accuracy, and average score from saved rows" action={<a className="btn btn-sm" href="/play/reports/export?type=rooms"><Icon name="download" /> Export</a>} />
            {rooms.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Room</th><th>Quiz</th><th>Host</th><th>Status</th><th className="num">Players</th><th className="num">Answers</th><th className="num">Accuracy</th><th className="num">Avg score</th><th>When</th></tr></thead>
                  <tbody>
                    {rooms.map((room) => (
                      <tr key={room.id}>
                        <td className="mono tiny"><Link href={`/play/room/${room.code}`}>{room.code}</Link></td>
                        <td><strong className="small">{room.quiz_title}</strong><div className="tiny muted">{room.class_name || "Whole school"}</div></td>
                        <td className="small">{room.host_name}</td>
                        <td><Badge tone={room.status === "active" ? "green" : room.status === "lobby" ? "amber" : "default"}>{room.status}</Badge></td>
                        <td className="num">{room.players}</td>
                        <td className="num">{room.answers}</td>
                        <td className="num">{Number(room.answers) ? `${Math.round((Number(room.correct) / Number(room.answers)) * 100)}%` : "—"}</td>
                        <td className="num">{Math.round(Number(room.average))}</td>
                        <td className="small">{formatDateTime(room.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <div className="card-body"><p className="small muted">No live rooms yet.</p></div>}
          </Card>

          <div className="grid grid-2">
            <Card>
              <CardHeader title="Challenge games" subtitle="Solo accessible challenges" action={<a className="btn btn-sm" href="/play/reports/export?type=challenges"><Icon name="download" /> CSV</a>} />
              {configs.length ? configs.map((config) => {
                const meta = parseGameMeta<GameMeta>(config.meta, {});
                return (
                  <div key={config.id} className="row-between" style={{ padding: "9px 14px", borderTop: "1px solid var(--line)", gap: 8 }}>
                    <div style={{ minWidth: 0 }}><strong className="small">{config.title}</strong><div className="tiny muted">{meta.subject || "General"} · {meta.mode === "team" ? "Team" : "Individual"} · {config.status}</div></div>
                    <div className="small" style={{ whiteSpace: "nowrap" }}>{config.attempts} attempts · {Math.round(Number(config.average))}%</div>
                  </div>
                );
              }) : <div className="card-body"><p className="small muted">No game configs yet.</p></div>}
            </Card>
            <Card>
              <CardHeader title="Matching puzzles" subtitle="Scored matching activities" action={<a className="btn btn-sm" href="/play/reports/export?type=puzzles"><Icon name="download" /> CSV</a>} />
              {puzzles.length ? puzzles.map((puzzle) => {
                const meta = parseGameMeta<PuzzleMeta>(puzzle.meta, {});
                return (
                  <div key={puzzle.id} className="row-between" style={{ padding: "9px 14px", borderTop: "1px solid var(--line)", gap: 8 }}>
                    <div style={{ minWidth: 0 }}><strong className="small">{puzzle.title}</strong><div className="tiny muted">{meta.subject || "General"} · {meta.pairs?.length || 0} pairs</div></div>
                    <div className="small" style={{ whiteSpace: "nowrap" }}>{puzzle.attempts} attempts · {Math.round(Number(puzzle.average))}%</div>
                  </div>
                );
              }) : <div className="card-body"><p className="small muted">No puzzles yet.</p></div>}
            </Card>
          </div>

          <Card>
            <CardHeader title="Tournaments" action={<a className="btn btn-sm" href="/play/reports/export?type=tournaments"><Icon name="download" /> CSV</a>} />
            {tournaments.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Tournament</th><th>Status</th><th className="num">Participants</th><th className="num">Rooms</th><th className="num">Results</th></tr></thead>
                  <tbody>
                    {tournaments.map((tournament) => {
                      const meta = (() => { try { return JSON.parse(tournament.meta || "{}") as { participants?: string[]; room_ids?: string[]; results?: unknown[] } } catch { return {}; } })();
                      return (
                        <tr key={tournament.id}><td><Link href={`/play/tournaments/${tournament.id}`}>{tournament.title}</Link></td><td><Badge>{tournament.status}</Badge></td><td className="num">{meta.participants?.length || 0}</td><td className="num">{meta.room_ids?.length || 0}</td><td className="num">{meta.results?.length || 0}</td></tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <div className="card-body"><p className="small muted">No tournaments yet.</p></div>}
          </Card>
        </div>
      )}
    </div>
  );
}
