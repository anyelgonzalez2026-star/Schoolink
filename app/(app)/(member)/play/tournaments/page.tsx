import Link from "next/link";
import { requireUser, isSchoolAdmin, isStaff, canAccessClass } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { createTournamentAction } from "@/app/actions/games";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseGameMeta, type TournamentMeta } from "@/lib/games";

export const metadata = { title: "Tournaments" };

type Tournament = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string;
};

export default async function TournamentsPage({ searchParams }: { searchParams: Promise<{ error?: string; created?: string; deleted?: string; q?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const staff = isStaff(user);
  const tournaments = user.school_id
    ? await all<Tournament>(
      `SELECT * FROM records WHERE app = 'game_tournament' AND school_id = ?
       ${q ? "AND (lower(title) LIKE ? OR lower(COALESCE(body,'')) LIKE ?)" : ""}
       ORDER BY created_at DESC LIMIT 60`,
      user.school_id, ...(q ? [`%${q}%`, `%${q}%`] : [])
    )
    : [];
  const visible: Tournament[] = [];
  for (const row of tournaments) {
    const meta = parseGameMeta<TournamentMeta>(row.meta, {});
    if (meta.class_id && !(await canAccessClass(user, meta.class_id))) continue;
    visible.push(row);
  }
  const quizzes = staff && user.school_id
    ? await all<{ id: string; title: string; question_count: number }>(
      `SELECT q.id, q.title, (SELECT COUNT(*)::int FROM questions x WHERE x.quiz_id = q.id AND x.type = 'mcq') AS question_count
       FROM quizzes q WHERE q.school_id = ? AND q.status = 'published'
         AND (q.owner_id = ? OR ? = 1 OR (q.class_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM enrollments e WHERE e.class_id = q.class_id AND e.user_id = ? AND e.role IN ('co_teacher','teacher')
         ))) ORDER BY q.created_at DESC LIMIT 40`,
      user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0, user.id
    )
    : [];
  const classes = staff ? (await classesFor(user)).filter((c) => c.my_role === "teacher" || isSchoolAdmin(user)) : [];
  const active = visible.filter((row) => row.status === "active").length;
  const open = visible.filter((row) => row.status === "open").length;

  return (
    <div className="fade-in">
      <PageHeader eyebrow="Play" title="Tournaments" subtitle="Run a class competition across live rooms. Results come from saved player scores, not typed-in winners." actions={<Link href="/play" className="btn btn-sm"><Icon name="play" /> Live rooms</Link>} />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.created ? <div className="alert alert-success mb-2">Tournament created and class notified.</div> : null}
      {params.deleted ? <div className="alert alert-success mb-2">Tournament deleted.</div> : null}
      <Tabs items={[
        { href: "/play", label: "Live rooms", active: false },
        { href: "/play/games", label: "Games", active: false },
        { href: "/play/puzzles", label: "Puzzles", active: false },
        { href: "/play/tournaments", label: "Tournaments", active: true, count: visible.length },
        ...(staff ? [{ href: "/play/reports", label: "Reports", active: false }] : []),
      ]} wrap />
      <div className="grid grid-4 mb-3">
        <Stat label="Open" value={open} hint="Students can join" icon="users" tone="amber" />
        <Stat label="Active" value={active} hint="Competition running" icon="play" tone="green" />
        <Stat label="Finished" value={visible.filter((row) => row.status === "finished").length} hint="Results saved" icon="trophy" tone="purple" />
        <Stat label="Hosted by you" value={visible.filter((row) => row.owner_id === user.id).length} hint="Your tournaments" icon="user" />
      </div>
      <div className="grid grid-wide">
        <Card>
          <CardHeader title="Tournament board" subtitle={q ? `${visible.length} result${visible.length === 1 ? "" : "s"} for “${params.q}”` : `${visible.length} competition${visible.length === 1 ? "" : "s"}`} action={<form method="get" action="/play/tournaments" className="row" style={{ gap: 4 }}><input name="q" defaultValue={params.q || ""} placeholder="Search tournaments" aria-label="Search tournaments" style={{ width: 150, fontSize: 11.5 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" size={13} /></button>{q ? <Link className="btn btn-sm btn-ghost" href="/play/tournaments">Clear</Link> : null}</form>} />
          {visible.length ? (
            <div className="grid grid-auto card-body">
              {visible.map((row) => {
                const meta = parseGameMeta<TournamentMeta>(row.meta, {});
                return (
                  <Card key={row.id}>
                    <div className="card-body">
                      <div className="row-between" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="trophy" /></div>
                        <Badge tone={row.status === "open" ? "amber" : row.status === "active" ? "green" : "default"}>{row.status}</Badge>
                      </div>
                      <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}><Link href={`/play/tournaments/${row.id}`} style={{ color: "var(--text)" }}>{row.title}</Link></h3>
                      <div className="small muted">{meta.format === "team" ? "Team" : "Individual"} · {meta.rounds || 1} round{(meta.rounds || 1) === 1 ? "" : "s"} · {meta.participants?.length || 0} joined</div>
                      <p className="small muted" style={{ margin: "8px 0", minHeight: 36 }}>{row.body || row.subtitle || "Classroom competition"}</p>
                      <div className="row-between">
                        <span className="tiny muted">{meta.starts_at ? formatDateTime(meta.starts_at) : formatDateTime(row.created_at)}</span>
                        <Link className="btn btn-sm" href={`/play/tournaments/${row.id}`}>Open <Icon name="arrowRight" /></Link>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : <Empty icon="trophy" title={q ? "No tournaments match" : "No tournaments yet"} message={q ? "Try another tournament name or description." : staff ? "Create a tournament from a published quiz." : "Your teacher has not opened a tournament yet."} />}
        </Card>
        <div className="stack">
          {staff ? (
            <Card>
              <CardHeader title="Create a tournament" subtitle="Link finished game rooms to build a real leaderboard." />
              <form action={createTournamentAction}>
                <div className="card-body stack-sm">
                  <Field label="Tournament name" htmlFor="tourney-title" required><input id="tourney-title" name="title" required maxLength={160} placeholder="e.g. Biology review cup" /></Field>
                  <Field label="Quiz" htmlFor="tourney-quiz" required>
                    <select id="tourney-quiz" name="quiz_id" required defaultValue=""><option value="" disabled>Choose a quiz</option>{quizzes.map((quiz) => <option key={quiz.id} value={quiz.id} disabled={!quiz.question_count}>{quiz.title} · {quiz.question_count} questions</option>)}</select>
                  </Field>
                  {classes.length ? <Field label="Class" htmlFor="tourney-class"><select id="tourney-class" name="class_id" defaultValue=""><option value="">Whole school</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field> : null}
                  <div className="form-grid">
                    <Field label="Format" htmlFor="tourney-format"><select id="tourney-format" name="format" defaultValue="individual"><option value="individual">Individual</option><option value="team">Team</option></select></Field>
                    <Field label="Rounds" htmlFor="tourney-rounds"><input id="tourney-rounds" name="rounds" type="number" min={1} max={10} defaultValue={3} /></Field>
                  </div>
                  <Field label="Starts" htmlFor="tourney-start"><input id="tourney-start" name="starts_at" type="datetime-local" /></Field>
                  <Field label="Description" htmlFor="tourney-description"><textarea id="tourney-description" name="description" rows={3} maxLength={3000} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create tournament</button>
                  {!quizzes.length ? <p className="hint">Create a published quiz with multiple-choice questions first.</p> : null}
                </div>
              </form>
            </Card>
          ) : <Card><div className="card-body small muted">Only school staff can create tournaments. Join an open class tournament from its page.</div></Card>}
          <Card>
            <CardHeader title="How results work" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Play a normal live room for the same quiz. When the room finishes, the host links it to the tournament.</p>
              <p style={{ margin: 0 }}>Finishing the tournament sums each player&apos;s saved room score. No result is invented.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
