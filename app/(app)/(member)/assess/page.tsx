import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  createQuizAction, createBankQuestionAction, updateBankQuestionAction,
  deleteBankQuestionAction, addBankQuestionToQuizAction,
} from "@/app/actions/learning";
import { classesFor } from "@/lib/queries";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Assess" };

export default async function AssessPage({ searchParams }: { searchParams: Promise<{ error?: string; bank?: string; bank_saved?: string; bank_q?: string; bank_subject?: string; bank_type?: string }> }) {
  const user = await requireUser();
  const qp = await searchParams;
  const classes = await classesFor(user);
  const quizzes = user.school_id ? await all<{ id: string; owner_id: string; title: string; description: string | null; mode: string; status: string; class_name: string | null; owner_name: string; question_count: number; attempts: number; my_best: number | null; my_max: number | null }>(
    `SELECT q.*, c.name AS class_name, u.name AS owner_name,
      (SELECT COUNT(*) FROM questions x WHERE x.quiz_id = q.id) AS question_count,
      (SELECT COUNT(*) FROM attempts a WHERE a.quiz_id = q.id) AS attempts,
      (SELECT MAX(a.score) FROM attempts a WHERE a.quiz_id = q.id AND a.user_id = ?) AS my_best,
      (SELECT MAX(a.max_score) FROM attempts a WHERE a.quiz_id = q.id AND a.user_id = ?) AS my_max
     FROM quizzes q JOIN users u ON u.id = q.owner_id LEFT JOIN classes c ON c.id = q.class_id
     WHERE q.school_id = ? AND (q.owner_id = ? OR ? = 1 OR q.class_id IS NULL OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = q.class_id AND e.user_id = ?))
     ORDER BY q.created_at DESC`,
    user.id, user.id, user.school_id, user.id, isStaff(user) ? 1 : 0, user.id
  ) : [];
  const myResults = quizzes.filter((q) => q.my_best != null).length;
  const reviewable = quizzes.reduce((n, q) => n + q.attempts, 0);
  const canUseBank = ["teacher", "assistant", "substitute", "admin", "principal"].includes(user.role);
  const bankQ = String(qp.bank_q || "").trim();
  const bankSubject = String(qp.bank_subject || "").trim();
  const bankType = ["mcq", "tf", "short"].includes(String(qp.bank_type)) ? String(qp.bank_type) : "";
  const bankRows = canUseBank && user.school_id
    ? await all<{ id: string; owner_id: string; title: string; subtitle: string | null; body: string | null; meta: string | null; updated_at: string }>(
      `SELECT id, owner_id, title, subtitle, body, meta, updated_at FROM records
       WHERE app = 'question_bank' AND school_id = ? AND status = 'active'
         AND (? = '' OR lower(title) LIKE ? OR lower(COALESCE(subtitle, '')) LIKE ? OR lower(COALESCE(body, '')) LIKE ?)
         AND (? = '' OR lower(meta::jsonb ->> 'subject') = ?)
         AND (? = '' OR (meta::jsonb ->> 'type') = ?)
       ORDER BY updated_at DESC LIMIT 200`,
      user.school_id, bankQ, `%${bankQ.toLowerCase()}%`, `%${bankQ.toLowerCase()}%`, `%${bankQ.toLowerCase()}%`,
      bankSubject, bankSubject.toLowerCase(), bankType, bankType
    )
    : [];
  const bankQuestions = bankRows.map((row) => {
    let meta: { type?: string; options?: string[]; answer?: string; points?: number } = {};
    try { meta = JSON.parse(row.meta || "{}"); } catch {}
    return {
      ...row,
      type: meta.type || "mcq",
      options: Array.isArray(meta.options) ? meta.options : [],
      answer: meta.answer || "",
      points: Math.max(1, Number(meta.points) || 1),
      subject: row.subtitle || "General",
    };
  });
  const ownedQuizzes = isStaff(user) ? quizzes.filter((q) => q.owner_id === user.id || isSchoolAdmin(user)) : [];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Assess"
        title="Assessments and practice tests"
        subtitle="Auto-graded questions and teacher-reviewed written answers. Results stay inside your school."
        actions={<div className="row wrap"><Link href="/assess/insights" className="btn"><Icon name="reports" /> Insights</Link><a href="#new-quiz" className="btn btn-primary"><Icon name="plus" /> New quiz</a></div>}
      />
      {qp.error ? <div className="alert alert-warn mb-2">{qp.error}</div> : null}
      {qp.bank_saved ? <div className="alert alert-success mb-2">Question saved to the school bank.</div> : null}
      <div className="grid grid-4 mb-3">
        <Stat label="Quizzes" value={quizzes.length} hint="Available to you" icon="assess" />
        <Stat label="Your results" value={myResults} hint="Quizzes completed" icon="progress" tone="green" />
        <Stat label="Submissions" value={reviewable} hint="Across the school" icon="users" tone="purple" />
        <Stat label="Practice mode" value={quizzes.filter((q) => q.mode !== "assess").length} hint="Low-stakes tests" icon="study" tone="amber" />
      </div>
      <div className="grid grid-auto">
        {quizzes.map((q) => (
          <Card key={q.id}>
            <div className="card-body">
              <div className="row-between"><Badge tone={q.mode === "assess" ? "blue" : q.mode === "live" ? "purple" : "green"}>{q.mode}</Badge><span className="row" style={{ gap: 6 }}><Badge tone={q.status === "published" ? "green" : "default"}>{q.status}</Badge><span className="tiny muted">{q.question_count} questions</span></span></div>
              <h3 style={{ fontSize: 16, marginTop: 8 }}><Link href={`/assess/${q.id}`} style={{ color: "var(--text)" }}>{q.title}</Link></h3>
              <div className="small muted">{q.class_name || "All classes"} · by {q.owner_name}</div>
              <p className="small muted" style={{ minHeight: 30 }}>{q.description || "No description."}</p>
              <div className="row-between">
                {q.my_best != null ? <Badge tone="green">Your best {q.my_best}/{q.my_max}</Badge> : <Badge>Not attempted</Badge>}
                <Link href={`/assess/${q.id}`} className="btn btn-sm">{isStaff(user) && q.owner_name === user.name ? "Manage" : "Open"} <Icon name="arrowRight" /></Link>
              </div>
            </div>
          </Card>
        ))}
      </div>
      {!quizzes.length ? <Card><Empty icon="assess" title="No assessments yet" message="Teachers can create a quiz below. Students see their class assessments here." /></Card> : null}

      {canUseBank ? (
        <Card className="mt-3" id="question-bank">
          <CardHeader title="Question bank" subtitle={`${bankQuestions.length} reusable question${bankQuestions.length === 1 ? "" : "s"} in your school`} />
          <div className="card-body">
            <form action="/assess" method="get" className="row wrap mb-2" style={{ gap: 8 }}>
              <input type="hidden" name="bank" value="1" />
              <input name="bank_q" defaultValue={qp.bank_q || ""} placeholder="Search questions" aria-label="Search question bank" style={{ minWidth: 180 }} />
              <input name="bank_subject" defaultValue={qp.bank_subject || ""} placeholder="Subject" aria-label="Filter by subject" style={{ width: 130 }} />
              <select name="bank_type" defaultValue={bankType} aria-label="Filter by question type">
                <option value="">All types</option>
                <option value="mcq">Multiple choice</option>
                <option value="tf">True / false</option>
                <option value="short">Written answer</option>
              </select>
              <button className="btn btn-sm" type="submit"><Icon name="search" /> Filter</button>
              {(bankQ || bankSubject || bankType) ? <Link href="/assess#question-bank" className="btn btn-sm btn-ghost">Clear</Link> : null}
            </form>
            <div className="grid grid-wide">
              <div className="stack">
                {bankQuestions.length ? bankQuestions.map((q) => (
                  <div key={q.id} className="card card-pad" style={{ boxShadow: "none" }}>
                    <div className="row-between wrap" style={{ alignItems: "flex-start" }}>
                      <div style={{ flex: 1, minWidth: 220 }}>
                        <strong className="small">{q.title}</strong>
                        <div className="tiny muted">{q.subject} · {q.type === "tf" ? "True / false" : q.type === "short" ? "Written answer" : "Multiple choice"} · {q.points} pt · answer: <strong>{q.answer}</strong></div>
                        {q.options.length ? <div className="tiny muted">{q.options.join(" · ")}</div> : null}
                        {q.body ? <div className="small muted" style={{ marginTop: 3 }}>{q.body}</div> : null}
                      </div>
                      <div className="row wrap" style={{ gap: 5 }}>
                        {ownedQuizzes.length ? (
                          <form action={addBankQuestionToQuizAction} className="row" style={{ gap: 4 }}>
                            <input type="hidden" name="question_id" value={q.id} />
                            <select name="quiz_id" aria-label={`Add ${q.title} to a quiz`} defaultValue={ownedQuizzes[0]?.id || ""}>
                              {ownedQuizzes.map((quiz) => <option key={quiz.id} value={quiz.id}>{quiz.title}</option>)}
                            </select>
                            <button className="btn btn-sm btn-primary" type="submit"><Icon name="plus" /> Add</button>
                          </form>
                        ) : null}
                        {q.owner_id === user.id || isSchoolAdmin(user) ? (
                          <form action={deleteBankQuestionAction}><input type="hidden" name="question_id" value={q.id} /><button className="icon-btn" type="submit" aria-label="Delete bank question"><Icon name="trash" size={15} /></button></form>
                        ) : null}
                      </div>
                    </div>
                    {q.owner_id === user.id || isSchoolAdmin(user) ? (
                      <details style={{ marginTop: 8 }}>
                        <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit bank question</summary>
                        <form action={updateBankQuestionAction} className="stack-sm mt-1">
                          <input type="hidden" name="question_id" value={q.id} />
                          <textarea name="prompt" defaultValue={q.title} rows={2} aria-label="Question text" required />
                          <div className="form-grid">
                            <input name="subject" defaultValue={q.subject === "General" ? "" : q.subject} placeholder="Subject" aria-label="Subject" />
                            <select name="type" defaultValue={q.type} aria-label="Question type"><option value="mcq">Multiple choice</option><option value="tf">True / false</option><option value="short">Written answer</option></select>
                          </div>
                          <textarea name="options" defaultValue={q.options.join("\n")} rows={3} placeholder="One option per line" aria-label="Answer options" />
                          <div className="form-grid">
                            <input name="answer" defaultValue={q.answer} placeholder="Correct answer" aria-label="Correct answer" required />
                            <input name="points" type="number" min={1} max={100} defaultValue={q.points} aria-label="Points" />
                          </div>
                          <input name="explanation" defaultValue={q.body || ""} placeholder="Explanation" aria-label="Explanation" />
                          <button className="btn btn-sm" type="submit">Save question</button>
                        </form>
                      </details>
                    ) : null}
                  </div>
                )) : <Empty icon="library" title="No bank questions match" message="Create a reusable question, or clear the filters." />}
              </div>
              <Card>
                <CardHeader title="Add a reusable question" subtitle="Saved to your school question bank. Only you or an administrator can edit it." />
                <form action={createBankQuestionAction} className="card-body stack-sm">
                  <div><label htmlFor="bank-prompt">Question</label><textarea id="bank-prompt" name="prompt" rows={2} required placeholder="What do you want to ask?" /></div>
                  <div className="form-grid">
                    <div><label htmlFor="bank-subject">Subject</label><input id="bank-subject" name="subject" placeholder="Biology" /></div>
                    <div><label htmlFor="bank-type">Type</label><select id="bank-type" name="type" defaultValue="mcq"><option value="mcq">Multiple choice</option><option value="tf">True / false</option><option value="short">Written answer</option></select></div>
                  </div>
                  <div><label htmlFor="bank-options">Options (one per line)</label><textarea id="bank-options" name="options" rows={3} placeholder={"Mitochondrion\nNucleus\nRibosome"} /></div>
                  <div className="form-grid">
                    <div><label htmlFor="bank-answer">Correct answer</label><input id="bank-answer" name="answer" required placeholder="Must match one option" /></div>
                    <div><label htmlFor="bank-points">Points</label><input id="bank-points" name="points" type="number" min={1} max={100} defaultValue={1} /></div>
                  </div>
                  <div><label htmlFor="bank-explanation">Explanation (optional)</label><input id="bank-explanation" name="explanation" placeholder="Why is this the answer?" /></div>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save to bank</button>
                </form>
              </Card>
            </div>
          </div>
        </Card>
      ) : null}

      {isStaff(user) ? (
        <Card className="mt-3" id="new-quiz">
          <CardHeader title="Create a quiz" subtitle="Add questions after the quiz is created." />
          <form action={createQuizAction}>
            <div className="card-body">
              <div className="form-grid">
                <div className="field"><label htmlFor="title">Quiz title</label><input id="title" name="title" required placeholder="e.g. Cell Biology Check-in" /></div>
                <div className="field"><label htmlFor="class_id">Class</label>
                  <select id="class_id" name="class_id" defaultValue="">
                    <option value="">All classes / practice</option>
                    {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              </div>
              <div className="form-grid">
                <div className="field"><label htmlFor="mode">Mode</label><select id="mode" name="mode"><option value="assess">Assessment</option><option value="practice">Practice test</option><option value="diagnostic">Diagnostic</option><option value="live">Live quiz game</option></select></div>
                <div className="field"><label htmlFor="time_limit">Time limit (minutes, 0 for none)</label><input id="time_limit" name="time_limit" type="number" min="0" defaultValue={0} /></div>
              </div>
              <div className="field"><label htmlFor="description">Description</label><input id="description" name="description" placeholder="What this assessment covers" /></div>
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create quiz</button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
