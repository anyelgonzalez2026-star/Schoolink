import Link from "next/link";
import { requireUser, isSchoolAdmin, isStaff, canAccessClass } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { createPuzzleAction } from "@/app/actions/games";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseGameMeta, type PuzzleMeta } from "@/lib/games";

export const metadata = { title: "Game puzzles" };

type Puzzle = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string;
};

export default async function PuzzlesPage({ searchParams }: { searchParams: Promise<{ error?: string; created?: string; q?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const staff = isStaff(user);
  const puzzles = user.school_id
    ? await all<Puzzle>(
      `SELECT * FROM records WHERE app = 'game_puzzle' AND school_id = ? ${staff ? "" : "AND status = 'published'"}
       ${q ? "AND (lower(title) LIKE ? OR lower(COALESCE(body,'')) LIKE ? OR lower(COALESCE(subtitle,'')) LIKE ?)" : ""}
       ORDER BY created_at DESC LIMIT 80`, user.school_id, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [])
    )
    : [];
  const visible = [];
  for (const puzzle of puzzles) {
    const meta = parseGameMeta<PuzzleMeta>(puzzle.meta, {});
    if (!staff && meta.class_id && !(await canAccessClass(user, meta.class_id))) continue;
    visible.push({ puzzle, meta });
  }
  const attempts = user.school_id
    ? await all<{ record_id: string; c: number; avg: number }>(
      `SELECT record_id, COUNT(*)::int AS c, COALESCE(AVG((data::jsonb ->> 'score')::numeric),0) AS avg
       FROM record_responses WHERE record_id IN (SELECT id FROM records WHERE app = 'game_puzzle' AND school_id = ?)
       GROUP BY record_id`, user.school_id
    )
    : [];
  const attemptMap = new Map(attempts.map((row) => [row.record_id, row]));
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
  const sets = staff && user.school_id
    ? await all<{ id: string; title: string; card_count: number; subject: string | null }>(
      `SELECT s.id, s.title, s.subject, (SELECT COUNT(*)::int FROM cards c WHERE c.set_id = s.id) AS card_count
       FROM study_sets s WHERE s.school_id = ? AND (s.owner_id = ? OR s.visibility != 'private' OR ? = 1)
       ORDER BY s.created_at DESC LIMIT 40`, user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0
    )
    : [];
  const classes = staff ? (await classesFor(user)).filter((c) => c.my_role === "teacher" || isSchoolAdmin(user)) : [];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Play"
        title="Matching puzzles"
        subtitle="Turn quiz answers or study cards into a matching activity. Results are scored and saved."
        actions={<Link href="/play" className="btn btn-sm"><Icon name="play" /> Live rooms</Link>}
      />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.created ? <div className="alert alert-success mb-2">Puzzle created and published.</div> : null}
      <Tabs items={[
        { href: "/play", label: "Live rooms", active: false },
        { href: "/play/games", label: "Games", active: false },
        { href: "/play/puzzles", label: "Puzzles", active: true, count: visible.length },
        { href: "/play/tournaments", label: "Tournaments", active: false },
        ...(staff ? [{ href: "/play/reports", label: "Reports", active: false }] : []),
      ]} wrap />
      <div className="grid grid-4 mb-3">
        <Stat label="Puzzles" value={visible.length} hint="Visible to you" icon="play" />
        <Stat label="Your puzzles" value={visible.filter(({ puzzle }) => puzzle.owner_id === user.id).length} hint="Created by you" icon="user" tone="blue" />
        <Stat label="Attempts" value={attempts.reduce((sum, row) => sum + Number(row.c), 0)} hint="Saved puzzle results" icon="activity" tone="purple" />
        <Stat label="Average" value={`${attempts.length ? Math.round(attempts.reduce((sum, row) => sum + Number(row.avg), 0) / attempts.length) : 0}%`} hint="Across attempts" icon="reports" tone="green" />
      </div>

      <div className="grid grid-wide">
        <Card>
          <CardHeader title="Puzzle shelf" subtitle={q ? `${visible.length} result${visible.length === 1 ? "" : "s"} for “${params.q}”` : `${visible.length} matching activit${visible.length === 1 ? "y" : "ies"}`} action={<form method="get" action="/play/puzzles" className="row" style={{ gap: 4 }}><input name="q" defaultValue={params.q || ""} placeholder="Search puzzles" aria-label="Search puzzles" style={{ width: 150, fontSize: 11.5 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" size={13} /></button>{q ? <Link className="btn btn-sm btn-ghost" href="/play/puzzles">Clear</Link> : null}</form>} />
          {visible.length ? (
            <div className="grid grid-auto card-body">
              {visible.map(({ puzzle, meta }) => {
                const stats = attemptMap.get(puzzle.id);
                return (
                  <Card key={puzzle.id}>
                    <div className="card-body">
                      <div className="row-between" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="study" /></div>
                        <Badge tone={puzzle.status === "published" ? "green" : "amber"}>{puzzle.status}</Badge>
                      </div>
                      <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}><Link href={`/play/puzzles/${puzzle.id}`} style={{ color: "var(--text)" }}>{puzzle.title}</Link></h3>
                      <div className="small muted">{meta.subject || "General"} · {meta.pairs?.length || 0} pairs · from {meta.source_type === "study" ? "study set" : "quiz"}</div>
                      <p className="small muted" style={{ margin: "8px 0", minHeight: 36 }}>{puzzle.body || meta.source_title || "Match the pairs before time runs out."}</p>
                      <div className="row-between">
                        <span className="tiny muted">{stats?.c || 0} attempt{stats?.c === 1 ? "" : "s"} · {formatDateTime(puzzle.created_at)}</span>
                        <Link className="btn btn-sm" href={`/play/puzzles/${puzzle.id}`}>Open <Icon name="arrowRight" /></Link>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : <Empty icon="study" title={q ? "No puzzles match" : "No puzzles yet"} message={q ? "Try another puzzle name or description." : staff ? "Build one from a quiz or a study set." : "Your teacher has not shared a matching puzzle yet."} />}
        </Card>

        <div className="stack">
          {staff ? (
            <>
              <Card>
                <CardHeader title="Create from a quiz" subtitle="Use up to ten complete multiple-choice prompt and answer pairs." />
                <form action={createPuzzleAction}>
                  <input type="hidden" name="source_type" value="quiz" />
                  <div className="card-body stack-sm">
                    <Field label="Puzzle title" htmlFor="quiz-puzzle-title" required><input id="quiz-puzzle-title" name="title" required maxLength={160} placeholder="e.g. Cell terms match" /></Field>
                    <Field label="Quiz" htmlFor="quiz-puzzle-source" required>
                      <select id="quiz-puzzle-source" name="source_id" required defaultValue=""><option value="" disabled>Choose a quiz</option>{quizzes.map((quiz) => <option key={quiz.id} value={quiz.id} disabled={quiz.question_count < 3}>{quiz.title} · {quiz.question_count} questions</option>)}</select>
                    </Field>
                    <div className="form-grid">
                      <Field label="Subject" htmlFor="quiz-puzzle-subject"><input id="quiz-puzzle-subject" name="subject" maxLength={80} placeholder="Biology" /></Field>
                      <Field label="Time limit" htmlFor="quiz-puzzle-time"><input id="quiz-puzzle-time" name="time_limit_sec" type="number" min={60} max={900} defaultValue={240} /></Field>
                    </div>
                    {classes.length ? <Field label="Class" htmlFor="quiz-puzzle-class"><select id="quiz-puzzle-class" name="class_id" defaultValue=""><option value="">Whole school</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field> : null}
                    <Field label="Description" htmlFor="quiz-puzzle-description"><textarea id="quiz-puzzle-description" name="description" rows={2} maxLength={3000} /></Field>
                    <label className="check"><input type="checkbox" name="large_text" /> Larger text</label>
                    <label className="check"><input type="checkbox" name="high_contrast" /> High contrast</label>
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create quiz puzzle</button>
                  </div>
                </form>
              </Card>
              <Card>
                <CardHeader title="Create from a study set" subtitle="Uses the front and back of up to ten cards." />
                <form action={createPuzzleAction}>
                  <input type="hidden" name="source_type" value="study" />
                  <div className="card-body stack-sm">
                    <Field label="Puzzle title" htmlFor="study-puzzle-title" required><input id="study-puzzle-title" name="title" required maxLength={160} placeholder="e.g. Vocabulary match" /></Field>
                    <Field label="Study set" htmlFor="study-puzzle-source" required>
                      <select id="study-puzzle-source" name="source_id" required defaultValue=""><option value="" disabled>Choose a study set</option>{sets.map((set) => <option key={set.id} value={set.id} disabled={set.card_count < 3}>{set.title} · {set.card_count} cards</option>)}</select>
                    </Field>
                    <Field label="Time limit" htmlFor="study-puzzle-time"><input id="study-puzzle-time" name="time_limit_sec" type="number" min={60} max={900} defaultValue={240} /></Field>
                    {classes.length ? <Field label="Class" htmlFor="study-puzzle-class"><select id="study-puzzle-class" name="class_id" defaultValue=""><option value="">Whole school</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field> : null}
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create study puzzle</button>
                  </div>
                </form>
              </Card>
            </>
          ) : (
            <Card><div className="card-body small muted">Puzzles are created by school staff. Open a published puzzle to play.</div></Card>
          )}
          <Card>
            <CardHeader title="Puzzle scoring" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Each pair is one match. Your score is the percentage of pairs matched correctly.</p>
              <p style={{ margin: 0 }}>The server checks every match and records the attempt. Empty attempts are not counted.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
