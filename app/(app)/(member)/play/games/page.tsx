import Link from "next/link";
import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { createGameConfigAction } from "@/app/actions/games";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { parseGameMeta, type GameMeta } from "@/lib/games";

export const metadata = { title: "Game library" };

type Config = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

export default async function GamesPage({ searchParams }: { searchParams: Promise<{ q?: string; subject?: string; mode?: string; error?: string; saved?: string; deleted?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim();
  const subject = params.subject || "";
  const mode = params.mode || "";
  const staff = isStaff(user);
  const where = ["school_id = ?", "app = 'game_config'"];
  const args: unknown[] = [user.school_id || ""];
  if (!staff) where.push("status = 'published'", "visibility IN ('class','school')");
  if (q) {
    where.push("(title ILIKE ? OR COALESCE(subtitle,'') ILIKE ? OR COALESCE(body,'') ILIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (subject) { where.push("(meta::jsonb ->> 'subject') = ?"); args.push(subject); }
  if (mode) { where.push("(meta::jsonb ->> 'mode') = ?"); args.push(mode); }
  const configs = user.school_id
    ? await all<Config>(`SELECT * FROM records WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT 100`, ...args)
    : [];
  const quizIds = [...new Set(configs.map((c) => parseGameMeta<GameMeta>(c.meta, {}).quiz_id).filter(Boolean))] as string[];
  const quizzes = quizIds.length
    ? await all<{ id: string; title: string; class_id: string | null; question_count: number }>(
      `SELECT q.id, q.title, q.class_id, (SELECT COUNT(*)::int FROM questions x WHERE x.quiz_id = q.id AND x.type = 'mcq') AS question_count
       FROM quizzes q WHERE q.id IN (${quizIds.map(() => "?").join(",")})`, ...quizIds
    )
    : [];
  const quizMap = new Map(quizzes.map((quiz) => [quiz.id, quiz]));
  const availableQuizzes = staff && user.school_id
    ? await all<{ id: string; title: string; class_name: string | null; question_count: number }>(
      `SELECT q.id, q.title, c.name AS class_name,
         (SELECT COUNT(*)::int FROM questions x WHERE x.quiz_id = q.id AND x.type = 'mcq') AS question_count
       FROM quizzes q LEFT JOIN classes c ON c.id = q.class_id
       WHERE q.school_id = ? AND q.status = 'published'
         AND (q.owner_id = ? OR ? = 1 OR (q.class_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM enrollments e WHERE e.class_id = q.class_id AND e.user_id = ? AND e.role IN ('co_teacher','teacher')
         )))
       ORDER BY q.created_at DESC LIMIT 60`,
      user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0, user.id
    )
    : [];
  const classes = staff ? (await classesFor(user)).filter((c) => c.my_role === "teacher" || isSchoolAdmin(user)) : [];
  const subjects = [...new Set(configs.map((c) => parseGameMeta<GameMeta>(c.meta, {}).subject).filter(Boolean))] as string[];
  const published = configs.filter((c) => c.status === "published").length;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Play"
        title="Game library"
        subtitle="Create a challenge from a real quiz, choose accessibility supports, and share it with a class or the school."
        actions={<Link href="/play" className="btn btn-sm"><Icon name="play" /> Live rooms</Link>}
      />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Game updated.</div> : null}
      {params.deleted ? <div className="alert alert-success mb-2">Game deleted.</div> : null}
      <Tabs items={[
        { href: "/play", label: "Live rooms", active: false },
        { href: "/play/games", label: "Games", active: true, count: published },
        { href: "/play/puzzles", label: "Puzzles", active: false },
        { href: "/play/tournaments", label: "Tournaments", active: false },
        ...(staff ? [{ href: "/play/libraries", label: "Libraries", active: false }, { href: "/play/reports", label: "Reports", active: false }] : []),
      ]} wrap />
      <div className="grid grid-4 mb-3">
        <Stat label="Published games" value={published} hint="Open to their audience" icon="play" tone="green" />
        <Stat label="Your games" value={configs.filter((c) => c.owner_id === user.id).length} hint="Including drafts" icon="user" />
        <Stat label="Available quizzes" value={availableQuizzes.length} hint="With multiple-choice questions" icon="assess" tone="purple" />
        <Stat label="Accessible options" value={configs.filter((c) => parseGameMeta<GameMeta>(c.meta, {}).accessibility && Object.values(parseGameMeta<GameMeta>(c.meta, {}).accessibility || {}).some(Boolean)).length} hint="Large text, contrast or extra time" icon="accessibility" tone="blue" />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Game shelf" subtitle={`${configs.length} game${configs.length === 1 ? "" : "s"} match your filters`} />
            <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>
              <form method="get" action="/play/games" className="row wrap">
                <input name="q" defaultValue={q} placeholder="Search games" aria-label="Search games" style={{ flex: "1 1 200px" }} />
                <select name="subject" defaultValue={subject} aria-label="Filter by subject" style={{ maxWidth: 160 }}>
                  <option value="">All subjects</option>
                  {subjects.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
                <select name="mode" defaultValue={mode} aria-label="Filter by mode" style={{ maxWidth: 150 }}>
                  <option value="">All modes</option><option value="individual">Individual</option><option value="team">Team</option>
                </select>
                <button className="btn btn-sm" type="submit"><Icon name="search" /> Filter</button>
                {(q || subject || mode) ? <Link className="btn btn-sm btn-ghost" href="/play/games">Clear</Link> : null}
              </form>
            </div>
            {configs.length ? (
              <div className="grid grid-auto card-body">
                {configs.map((config) => {
                  const meta = parseGameMeta<GameMeta>(config.meta, {});
                  const quiz = meta.quiz_id ? quizMap.get(meta.quiz_id) : undefined;
                  const a11y = meta.accessibility || {};
                  return (
                    <Card key={config.id}>
                      <div className="card-body">
                        <div className="row-between" style={{ alignItems: "flex-start" }}>
                          <div className="list-icon"><Icon name="play" /></div>
                          <Badge tone={config.status === "published" ? "green" : config.status === "hidden" ? "red" : config.status === "archived" ? "default" : "amber"}>{config.status}</Badge>
                        </div>
                        <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}><Link href={`/play/games/${config.id}`} style={{ color: "var(--text)" }}>{config.title}</Link></h3>
                        <div className="small muted">{meta.subject || "General"} · {meta.mode === "team" ? "Team" : "Individual"} · {quiz?.question_count || 0} questions</div>
                        <p className="small muted" style={{ margin: "8px 0", minHeight: 38 }}>{config.body || meta.instructions || "No instructions yet."}</p>
                        <div className="pill-row" style={{ marginBottom: 8 }}>
                          {a11y.large_text ? <Badge>Large text</Badge> : null}
                          {a11y.high_contrast ? <Badge>High contrast</Badge> : null}
                          {a11y.extra_time ? <Badge>Extra time</Badge> : null}
                          {a11y.reduce_motion ? <Badge>Reduced motion</Badge> : null}
                        </div>
                        <div className="row-between">
                          <span className="tiny muted">{meta.seconds_per_question || 20}s per question · v{meta.version || 1}</span>
                          <Link className="btn btn-sm" href={`/play/games/${config.id}`}>Open <Icon name="arrowRight" /></Link>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            ) : <Empty icon="play" title="No games match" message={staff ? "Create a game from a quiz, or clear the filters." : "Published classroom games will appear here."} />}
          </Card>
        </div>

        <div className="stack">
          {staff ? (
            <Card>
              <CardHeader title="Create a game" subtitle="Multiple-choice questions only. The student challenge is scored on the server." />
              <form action={createGameConfigAction}>
                <div className="card-body stack-sm">
                  <Field label="Game title" htmlFor="game-title" required><input id="game-title" name="title" required maxLength={160} placeholder="e.g. Cell biology sprint" /></Field>
                  <Field label="Quiz" htmlFor="game-quiz" required>
                    <select id="game-quiz" name="quiz_id" required defaultValue="">
                      <option value="" disabled>Choose a published quiz</option>
                      {availableQuizzes.map((quiz) => <option key={quiz.id} value={quiz.id} disabled={!quiz.question_count}>{quiz.title} · {quiz.question_count} questions</option>)}
                    </select>
                  </Field>
                  <div className="form-grid">
                    <Field label="Subject" htmlFor="game-subject"><input id="game-subject" name="subject" maxLength={80} defaultValue="General" /></Field>
                    <Field label="Mode" htmlFor="game-mode"><select id="game-mode" name="mode" defaultValue="individual"><option value="individual">Individual</option><option value="team">Team</option></select></Field>
                  </div>
                  <div className="form-grid">
                    <Field label="Seconds per question" htmlFor="game-seconds"><input id="game-seconds" name="seconds_per_question" type="number" min={10} max={120} defaultValue={20} /></Field>
                    <Field label="Question limit" htmlFor="game-limit"><input id="game-limit" name="question_limit" type="number" min={1} max={30} defaultValue={10} /></Field>
                  </div>
                  {classes.length ? (
                    <Field label="Class" htmlFor="game-class" hint="Leave empty for a school game.">
                      <select id="game-class" name="class_id" defaultValue=""><option value="">Whole school</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                    </Field>
                  ) : null}
                  <Field label="Instructions" htmlFor="game-instructions"><textarea id="game-instructions" name="instructions" rows={3} maxLength={3000} placeholder="How should students play?" /></Field>
                  <Field label="Description" htmlFor="game-description"><textarea id="game-description" name="description" rows={2} maxLength={3000} /></Field>
                  <Field label="Audience" htmlFor="game-visibility" hint="A class game ignores this setting."><select id="game-visibility" name="visibility" defaultValue="school"><option value="school">Whole school</option><option value="private">Private</option></select></Field>
                  <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                    <legend className="small strong" style={{ marginBottom: 6 }}>Accessibility</legend>
                    <label className="check"><input type="checkbox" name="large_text" /> Larger question text</label>
                    <label className="check"><input type="checkbox" name="high_contrast" /> High-contrast play surface</label>
                    <label className="check"><input type="checkbox" name="extra_time" /> Extra time</label>
                    <label className="check"><input type="checkbox" name="reduce_motion" /> Reduce motion</label>
                  </fieldset>
                  <Field label="Publish" htmlFor="game-status"><select id="game-status" name="status" defaultValue="draft"><option value="draft">Save as draft</option><option value="published">Publish now</option></select></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create game</button>
                  {!availableQuizzes.length ? <p className="hint">Create a published quiz with multiple-choice questions in Assess first.</p> : null}
                </div>
              </form>
            </Card>
          ) : (
            <Card><div className="card-body small muted">Only school staff can create games. Published games appear on this shelf.</div></Card>
          )}
          <Card>
            <CardHeader title="How scoring works" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>The browser sends answers, and the server checks them against the quiz. A student cannot submit a score.</p>
              <p style={{ margin: 0 }}>Live rooms use the original host and join flow. Game configs add accessible solo challenges, puzzles, and tournaments.</p>
              <p style={{ margin: 0 }}>Reports read real room, answer, and challenge rows. Empty classes show zero, not invented progress.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
