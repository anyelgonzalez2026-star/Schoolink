import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  addQuestionAction, deleteQuestionAction, reviewAttemptAction,
  updateQuizSettingsAction, saveAssessmentAccommodationAction, deleteAssessmentAccommodationAction,
} from "@/app/actions/learning";
import { Badge, Card, CardHeader, Empty, PageHeader, Progress, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { QuizRunner } from "@/components/learning/QuizRunner";
import { setAssessmentStatusAction, saveAttemptFeedbackAction } from "@/app/actions/assessments";
import {
  updateAssessmentQuestionAction, moveAssessmentQuestionAction, duplicateAssessmentQuestionAction,
  saveAssessmentSectionAction, deleteAssessmentSectionAction, assignAssessmentSectionAction,
  saveDiagnosticBandsAction, saveAssessmentAccessibilityAction,
} from "@/app/actions/assess-extra";
import { asJson, formatDateTime } from "@/lib/utils";

export const metadata = { title: "Assessment" };

type QuestionRow = { id: string; type: string; prompt: string; options: string; answer: string; points: number; explanation: string | null; position: number };
type AttemptRow = { id: string; user_id: string; answers: string; score: number; max_score: number; status: string; submitted_at: string; student_name: string; avatar_color: string };
type QuizSettings = { access_code?: string; max_attempts?: number; randomize?: boolean; show_answers?: boolean; sections?: { id: string; title: string; position: number }[]; diagnostic_bands?: { developing_min?: number; secure_min?: number } };

type DiagnosticBands = { developing: number; secure: number };

function bandsOf(settings: QuizSettings): DiagnosticBands {
  const developing = Math.max(1, Math.min(99, Number(settings.diagnostic_bands?.developing_min) || 50));
  const secure = Math.max(developing + 1, Math.min(100, Number(settings.diagnostic_bands?.secure_min) || 70));
  return { developing, secure };
}

function diagnosticBand(score: number, maxScore: number, bands: DiagnosticBands): "Beginning" | "Developing" | "Secure" {
  const percent = maxScore > 0 ? (score / maxScore) * 100 : 0;
  if (percent >= bands.secure) return "Secure";
  if (percent >= bands.developing) return "Developing";
  return "Beginning";
}

function stableHash(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return hash;
}

function stableOrder<T extends { id: string }>(items: T[], seed: string): T[] {
  return [...items].sort((a, b) => stableHash(a.id + seed) - stableHash(b.id + seed));
}

export default async function QuizPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ attempt?: string; retake?: string; error?: string; code?: string; saved?: string; bank_added?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const qp = await searchParams;
  const quiz = await one<{ id: string; school_id: string; class_id: string | null; owner_id: string; title: string; description: string | null; mode: string; time_limit_min: number | null; status: string; settings: string | null; owner_name: string; class_name: string | null }>(
    `SELECT q.*, u.name AS owner_name, c.name AS class_name FROM quizzes q JOIN users u ON u.id = q.owner_id LEFT JOIN classes c ON c.id = q.class_id WHERE q.id = ?`, id
  );
  if (!quiz || quiz.school_id !== user.school_id) notFound();
  const isOwner = quiz.owner_id === user.id || isSchoolAdmin(user);
  const enrolled = quiz.class_id ? await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'", quiz.class_id, user.id) : null;
  const parentChild = user.role === "parent"
    ? (await all<{ student_id: string }>(
      `SELECT pl.student_id FROM parent_links pl WHERE pl.parent_id = ? AND pl.status = 'verified'
         AND (?::text IS NULL OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = ?::text AND e.user_id = pl.student_id AND e.status = 'enrolled'))`,
      user.id, quiz.class_id, quiz.class_id
    )).map((r) => r.student_id)
    : [];
  const classTeacher = quiz.class_id && !isOwner && isStaff(user)
    ? await one(
      `SELECT 1 FROM classes WHERE id = ? AND teacher_id = ?
       UNION SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled' AND role IN ('teacher','co_teacher')`,
      quiz.class_id, user.id, quiz.class_id, user.id
    )
    : null;
  const schoolWideStaff = !quiz.class_id && isStaff(user);
  const canView = isOwner || !!classTeacher || schoolWideStaff || (user.role === "student" && (enrolled || !quiz.class_id)) || (user.role === "parent" && parentChild.length > 0);
  if (!canView) notFound();

  const questions = await all<QuestionRow>("SELECT * FROM questions WHERE quiz_id = ? ORDER BY position", quiz.id);
  const attempts = isOwner
    ? await all<AttemptRow>(`SELECT a.*, u.name AS student_name, u.avatar_color FROM attempts a JOIN users u ON u.id = a.user_id WHERE a.quiz_id = ? AND a.status != 'in_progress' ORDER BY COALESCE(a.submitted_at, a.started_at) DESC`, quiz.id)
    : user.role === "parent"
      ? await all<AttemptRow>(`SELECT a.*, u.name AS student_name, u.avatar_color FROM attempts a JOIN users u ON u.id = a.user_id WHERE a.quiz_id = ? AND a.status != 'in_progress' AND a.user_id IN (${parentChild.map(() => "?").join(",") || "''"}) ORDER BY COALESCE(a.submitted_at, a.started_at) DESC`, quiz.id, ...parentChild)
      : await all<AttemptRow>(`SELECT a.*, u.name AS student_name, u.avatar_color FROM attempts a JOIN users u ON u.id = a.user_id WHERE a.quiz_id = ? AND a.status != 'in_progress' AND a.user_id = ? ORDER BY COALESCE(a.submitted_at, a.started_at) DESC`, quiz.id, user.id);

  const settings = asJson<QuizSettings>(quiz.settings || "{}", {}) || {};
  const sections = Array.isArray(settings.sections)
    ? settings.sections.filter((section) => section?.id && section?.title).sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0))
    : [];
  const sectionMappings = isOwner ? await all<{ title: string; meta: string | null }>(
    `SELECT title, meta FROM records WHERE app = 'assessment_question_section' AND school_id = ?
       AND (meta::jsonb ->> 'quiz_id') = ? AND status = 'active'`,
    quiz.school_id, quiz.id
  ) : [];
  const sectionByQuestion = new Map<string, string>();
  for (const mapping of sectionMappings) {
    let meta: { section_id?: string } = {};
    try { meta = JSON.parse(mapping.meta || "{}"); } catch {}
    const section = sections.find((row) => row.id === meta.section_id);
    if (section) sectionByQuestion.set(mapping.title, section.id);
  }
  const bands = bandsOf(settings);
  const bandCounts = { Beginning: 0, Developing: 0, Secure: 0 };
  for (const attempt of attempts) bandCounts[diagnosticBand(attempt.score, attempt.max_score, bands)] += 1;
  const codeRequired = !!settings.access_code && !isOwner && !isStaff(user);
  const codeOk = !codeRequired || String(qp.code || "").toUpperCase() === String(settings.access_code || "").toUpperCase();
  const maxAttempts = Math.max(0, Number(settings.max_attempts) || 0);
  const selected = qp.attempt ? attempts.find((a) => a.id === qp.attempt) ?? null : null;
  const selectedFeedback = selected ? await one<{ id: string; body: string | null; updated_at: string }>(
    "SELECT id, body, updated_at FROM records WHERE app = 'assessment_feedback' AND school_id = ? AND title = ? AND status = 'active' LIMIT 1",
    quiz.school_id, selected.id
  ) : null;
  const latest = attempts[0] ?? null;
  const selectedAnswers = selected ? asJson<Record<string, string>>(selected.answers, {}) : {};
  const hasShort = questions.some((q) => q.type === "short");
  const avg = attempts.length ? Math.round(attempts.reduce((n, a) => n + (a.max_score ? (a.score / a.max_score) * 100 : 0), 0) / attempts.length) : null;
  const canTake = quiz.status === "published" && user.role !== "parent" && !isOwner && !isStaff(user);
  const nextStatus = quiz.status === "published" ? "closed" : "published";
  const nextStatusLabel = quiz.status === "draft" ? "Publish assessment" : quiz.status === "closed" ? "Reopen assessment" : "Close assessment";
  const myAttemptCount = attempts.filter((a) => a.user_id === user.id).length;
  const attemptLimitReached = canTake && maxAttempts > 0 && myAttemptCount >= maxAttempts;
  const canRetake = canTake && !attemptLimitReached;
  const showRunner = canTake && codeOk && !attemptLimitReached && (!latest || qp.retake === "1");
  const revealAnswers = isOwner || isStaff(user) || quiz.mode === "practice" || quiz.mode === "diagnostic";
  const runnerQuestions = settings.randomize && canTake ? stableOrder(questions, `${user.id}:${quiz.id}`) : questions;

  const accommodationRows = isOwner ? await all<{ id: string; meta: string | null; body: string | null }>(
    "SELECT id, meta, body FROM records WHERE app = 'accommodation' AND school_id = ? AND (meta::jsonb ->> 'quiz_id') = ? AND status = 'active' ORDER BY created_at",
    quiz.school_id, quiz.id
  ) : [];
  const quizAccommodations = accommodationRows.map((row) => {
    let meta: { student_id?: string; student_name?: string; extra_minutes?: number } = {};
    try { meta = JSON.parse(row.meta || "{}"); } catch {}
    return { ...row, student_id: meta.student_id || "", student_name: meta.student_name || "Student", extra_minutes: Number(meta.extra_minutes) || 0 };
  });
  const accessibilityRows = isOwner ? await all<{ id: string; meta: string | null }>(
    `SELECT id, meta FROM records WHERE app = 'assessment_accessibility' AND school_id = ?
       AND (meta::jsonb ->> 'quiz_id') = ? AND status = 'active' ORDER BY created_at`,
    quiz.school_id, quiz.id
  ) : [];
  const accessibilityPreferences = accessibilityRows.map((row) => {
    let meta: { student_id?: string; student_name?: string; read_aloud?: boolean; large_text?: boolean; reduced_distraction?: boolean } = {};
    try { meta = JSON.parse(row.meta || "{}"); } catch {}
    return {
      ...row,
      student_id: meta.student_id || "",
      student_name: meta.student_name || "Student",
      read_aloud: !!meta.read_aloud,
      large_text: !!meta.large_text,
      reduced_distraction: !!meta.reduced_distraction,
    };
  });
  const myAccessibility = user.role === "student" ? await one<{ meta: string | null }>(
    `SELECT meta FROM records WHERE app = 'assessment_accessibility' AND school_id = ? AND status = 'active'
       AND (meta::jsonb ->> 'student_id') = ? AND (meta::jsonb ->> 'quiz_id') = ? LIMIT 1`,
    quiz.school_id, user.id, quiz.id
  ) : null;
  let myAccessibilityFlags: { read_aloud?: boolean; large_text?: boolean; reduced_distraction?: boolean } = {};
  try { myAccessibilityFlags = JSON.parse(myAccessibility?.meta || "{}"); } catch {}
  const myAccommodationRows = user.role === "student" ? await all<{ meta: string | null }>(
    `SELECT meta FROM records WHERE app = 'accommodation' AND school_id = ? AND status = 'active'
       AND (meta::jsonb ->> 'student_id') = ? AND ((meta::jsonb ->> 'quiz_id') = ? OR COALESCE(meta::jsonb ->> 'quiz_id', '') = '')`,
    quiz.school_id, user.id, quiz.id
  ) : [];
  let myExtraMinutes = 0;
  for (const row of myAccommodationRows) {
    try {
      const meta = JSON.parse(row.meta || "{}") as { extra_minutes?: number };
      myExtraMinutes = Math.max(myExtraMinutes, Math.max(0, Math.min(120, Number(meta.extra_minutes) || 0)));
    } catch {}
  }
  const runnerTime = quiz.time_limit_min ? quiz.time_limit_min + myExtraMinutes : null;
  const highest = attempts.length ? Math.max(...attempts.map((a) => a.score)) : null;
  const lowest = attempts.length ? Math.min(...attempts.map((a) => a.score)) : null;
  const questionStats = questions.map((q) => {
    let answered = 0;
    let correct = 0;
    for (const attempt of attempts) {
      const answers = asJson<Record<string, string>>(attempt.answers, {});
      const given = String(answers[q.id] || "").trim();
      if (!given) continue;
      answered += 1;
      if (q.type !== "short" && given.toLowerCase() === q.answer.trim().toLowerCase()) correct += 1;
    }
    return { ...q, answered, correct, accuracy: q.type === "short" || !answered ? null : Math.round((correct / answered) * 100) };
  });
  const eligibleStudents = isOwner
    ? quiz.class_id
      ? await all<{ id: string; name: string }>(
        "SELECT u.id, u.name FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled' ORDER BY u.name",
        quiz.class_id
      )
      : await all<{ id: string; name: string }>(
        "SELECT id, name FROM users WHERE school_id = ? AND role = 'student' AND status = 'active' ORDER BY name LIMIT 300",
        quiz.school_id
      )
    : [];

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/assess">Assess</Link><Icon name="chevron-right" size={12} /><span>{quiz.title}</span></div>
      <PageHeader
        eyebrow={`${quiz.mode} · ${quiz.class_name || "All classes"}`}
        title={quiz.title}
        subtitle={quiz.description || `Created by ${quiz.owner_name}.`}
        actions={<div className="row"><Badge tone="blue">{questions.length} questions</Badge><Badge>{questions.reduce((n, q) => n + q.points, 0)} points</Badge>{quiz.time_limit_min ? <Badge tone="amber">{quiz.time_limit_min} min</Badge> : null}</div>}
      />
      {qp.error ? <div className="alert alert-warn mb-2">{qp.error}</div> : null}
      {qp.saved ? <div className="alert alert-success mb-2">{qp.saved === "accommodation" ? "Accommodation saved." : qp.saved === "feedback" ? "Feedback saved and shared with the student." : qp.saved === "status" ? "Assessment status updated." : qp.saved === "section" ? "Assessment structure saved." : qp.saved === "order" ? "Question order updated." : qp.saved === "duplicate" ? "Question duplicated at the end." : qp.saved === "question" ? "Question updated." : qp.saved === "diagnostic" ? "Diagnostic bands saved." : qp.saved === "accessibility" ? "Accessible-assessment preferences saved." : "Assessment settings saved."}</div> : null}
      {quiz.status === "closed" && !isOwner ? <div className="alert alert-warn mb-2">This assessment is closed. You can still review your saved result; new attempts are not accepted.</div> : null}
      {qp.bank_added ? <div className="alert alert-success mb-2">Question copied from the bank.</div> : null}
      {canTake && codeRequired && !codeOk && qp.code ? <div className="alert alert-warn mb-2">That access code is not correct. Ask your teacher for the current code.</div> : null}
      {attemptLimitReached ? <div className="alert alert-warn mb-2">You have used all {maxAttempts} attempt{maxAttempts === 1 ? "" : "s"} for this assessment.</div> : null}
      {isOwner ? <div className="row wrap mb-2" style={{ gap: 6 }}><Badge tone={quiz.status === "published" ? "green" : "default"}>{quiz.status}</Badge><a className="btn btn-sm" href={`/api/assess/${quiz.id}/export`}><Icon name="download" /> Results CSV</a><a className="btn btn-sm" href={`/api/assess/${quiz.id}/analytics`}><Icon name="activity" /> Question analytics CSV</a></div> : null}

      {selected ? (
        <Card className="mb-2">
          <CardHeader
            title={`Result · ${selected.student_name}`}
            subtitle={`Submitted ${formatDateTime(selected.submitted_at)} · ${selected.status === "graded" ? "Graded" : "Awaiting written-answer review"}`}
            action={<div className="row wrap">{quiz.mode === "diagnostic" ? <Badge tone="purple">Diagnostic: {diagnosticBand(selected.score, selected.max_score, bands)}</Badge> : null}<Badge tone={selected.score / Math.max(1, selected.max_score) >= 0.7 ? "green" : "amber"}>{selected.score}/{selected.max_score}</Badge><Link href={`/assess/${quiz.id}`} className="btn btn-sm">Close</Link></div>}
          />
          <div className="card-body">
            <Progress value={selected.max_score ? (selected.score / selected.max_score) * 100 : 0} label="Score" tone={selected.score / Math.max(1, selected.max_score) >= 0.7 ? "green" : "amber"} />
            <div className="stack mt-2">
              {questions.map((q, i) => {
                const given = selectedAnswers[q.id] || "";
                const isMcq = q.type !== "short";
                const correct = isMcq && given.trim().toLowerCase() === q.answer.trim().toLowerCase();
                return (
                  <div key={q.id} className="card card-pad" style={{ boxShadow: "none" }}>
                    <div className="row-between" style={{ alignItems: "flex-start" }}>
                      <strong className="small">{i + 1}. {q.prompt}</strong>
                      {isMcq ? <Badge tone={correct ? "green" : "red"}>{correct ? "Correct" : "Incorrect"}</Badge> : <Badge tone={selected.status === "graded" ? "blue" : "amber"}>{selected.status === "graded" ? "Reviewed" : "Awaiting review"}</Badge>}
                    </div>
                    <div className="small" style={{ marginTop: 5 }}><span className="muted">{user.role === "student" ? "Your answer:" : "Answer:"}</span> {given || "No answer"}</div>
                    {isMcq && revealAnswers ? <div className="tiny muted">Correct answer: {q.answer}</div> : null}
                    {q.explanation && revealAnswers ? <div className="tiny muted" style={{ marginTop: 3 }}>{q.explanation}</div> : null}
                    {!revealAnswers ? <div className="tiny muted">The answer key stays hidden for this assessment. Your teacher can review it with you.</div> : null}
                  </div>
                );
              })}
            </div>
            {selectedFeedback?.body ? (
              <div className="alert alert-info" style={{ marginTop: 12 }}>
                <strong>Teacher feedback</strong>
                <div className="small" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{selectedFeedback.body}</div>
              </div>
            ) : null}
            {isOwner && selected && (
              <form action={saveAttemptFeedbackAction} className="mt-2">
                <input type="hidden" name="quiz_id" value={quiz.id} />
                <input type="hidden" name="attempt_id" value={selected.id} />
                <div className="field"><label htmlFor="attempt-feedback">Written feedback for this student</label><textarea id="attempt-feedback" name="feedback" rows={3} maxLength={2000} defaultValue={selectedFeedback?.body || ""} placeholder="What went well, and what should this student review next?" /></div>
                <button className="btn btn-sm" type="submit"><Icon name="notes" /> {selectedFeedback ? "Update feedback" : "Save feedback"}</button>
              </form>
            )}
            {isOwner && hasShort && selected.status !== "graded" ? (
              <form action={reviewAttemptAction} className="mt-2">
                <input type="hidden" name="attempt_id" value={selected.id} />
                <h3 style={{ fontSize: 13, marginBottom: 8 }}>Award points for written answers</h3>
                <div className="stack-sm">
                  {questions.filter((q) => q.type === "short").map((q) => (
                    <div key={q.id} className="row-between card card-pad" style={{ padding: "9px 12px" }}>
                      <span className="small" style={{ maxWidth: 420 }}>{q.prompt}<div className="tiny muted">Answer: {selectedAnswers[q.id] || "No answer"}</div></span>
                      <div className="row"><input name={`points_${q.id}`} type="number" min="0" max={q.points} defaultValue={0} style={{ width: 70 }} aria-label={`Points for ${q.prompt}`} /><span className="tiny muted">/ {q.points}</span></div>
                    </div>
                  ))}
                </div>
                <button className="btn btn-primary mt-2" type="submit"><Icon name="checkCircle" /> Save review and release score</button>
              </form>
            ) : null}
          </div>
        </Card>
      ) : null}

      {canTake && codeRequired && !codeOk ? (
        <Card className="mb-2">
          <CardHeader title="Access code required" subtitle="Enter the code from your teacher to open this assessment." action={<Badge tone="amber">Locked</Badge>} />
          <form method="get" className="card-body">
            {qp.retake ? <input type="hidden" name="retake" value="1" /> : null}
            <div className="field"><label htmlFor="assessment-code">Access code</label><input id="assessment-code" name="code" required autoComplete="off" placeholder="Enter code" style={{ textTransform: "uppercase", letterSpacing: ".12em" }} /></div>
            <button className="btn btn-primary" type="submit"><Icon name="lock" /> Unlock assessment</button>
            <p className="hint">The code is checked on the server. It is not stored in the page source.</p>
          </form>
        </Card>
      ) : null}

      {myAccessibilityFlags.read_aloud || myAccessibilityFlags.large_text || myAccessibilityFlags.reduced_distraction ? <div className="alert alert-info mb-2"><Icon name="accessibility" /> Your access preferences: {[myAccessibilityFlags.read_aloud ? "read aloud" : "", myAccessibilityFlags.large_text ? "larger text" : "", myAccessibilityFlags.reduced_distraction ? "reduced distraction" : ""].filter(Boolean).join(", ")}. Ask your teacher if you need another support.</div> : null}

      {showRunner ? (
        <Card className="mb-2">
          <CardHeader title={latest ? "Retake assessment" : "Take assessment"} subtitle="Answers are saved when you submit. Written answers are reviewed by your teacher." action={latest ? <Badge tone="amber">Retake</Badge> : null} />
          {myExtraMinutes && quiz.time_limit_min ? <div className="alert alert-info" style={{ margin: "0 16px 10px" }}><Icon name="clock" /> Extra time: {myExtraMinutes} minute{myExtraMinutes === 1 ? "" : "s"} added to this attempt.</div> : null}
          <div className="card-body"><QuizRunner quizId={quiz.id} questions={runnerQuestions.map((q) => ({ id: q.id, type: q.type, prompt: q.prompt, options: asJson<string[]>(q.options, []), points: q.points }))} timeLimitMin={runnerTime} title={quiz.title} accessCode={qp.code || ""} /></div>
        </Card>
      ) : null}

      {canTake && attemptLimitReached && !showRunner ? (
        <Card className="mb-2"><CardHeader title="No attempts remaining" subtitle="Your teacher can reset the attempt limit if you need another try." /></Card>
      ) : null}

      {latest && user.role === "student" && !selected && !showRunner ? (
        <Card className="mb-2">
          <CardHeader title="Your latest result" subtitle={formatDateTime(latest.submitted_at)} action={<Badge tone={latest.status === "graded" ? "green" : "amber"}>{latest.status}</Badge>} />
          <div className="card-body">
            <div className="grid grid-3">
              <Stat label="Score" value={`${latest.score}/${latest.max_score}`} icon="progress" tone="green" />
              <Stat label="Percent" value={`${latest.max_score ? Math.round((latest.score / latest.max_score) * 100) : 0}%`} icon="target" />
              <Stat label="Status" value={latest.status === "graded" ? "Graded" : "In review"} icon="clock" tone={latest.status === "graded" ? "green" : "amber"} />
            </div>
            <div className="form-actions"><Link className="btn btn-sm" href={`/assess/${quiz.id}?attempt=${latest.id}`}>View answers</Link>{canRetake ? <Link className="btn btn-sm" href={`/assess/${quiz.id}?retake=1${qp.code ? `&code=${encodeURIComponent(qp.code)}` : ""}`}>Retake</Link> : null}<a className="btn btn-sm" href={`/api/assess/${quiz.id}/export`}><Icon name="download" /> My results CSV</a></div>
          </div>
        </Card>
      ) : null}

      {user.role === "parent" ? (
        <Card><CardHeader title="Family view" subtitle="You see only verified children's results." action={<a className="btn btn-sm" href={`/api/assess/${quiz.id}/export`}><Icon name="download" /> Family CSV</a>} /><div className="card-body">{attempts.length ? <div className="list">{attempts.map((a) => <div key={a.id} className="row-between small" style={{ padding: "7px 0" }}><span>{a.student_name} · {formatDateTime(a.submitted_at)}</span><Link href={`/assess/${quiz.id}?attempt=${a.id}`} className="btn btn-sm">{a.score}/{a.max_score}</Link></div>)}</div> : <p className="small muted">No assessment attempts for your verified children yet.</p>}</div></Card>
      ) : null}

      {isOwner ? (
        <div className="grid grid-wide mt-2">
          <div className="stack">
            <Card id="structure">
              <CardHeader title="Sections and order" subtitle="Group questions into sections and control their order. Sections belong only to this assessment." />
              <form action={saveAssessmentSectionAction} className="card-body row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
                <input type="hidden" name="quiz_id" value={quiz.id} />
                <div className="field" style={{ flex: 1, minWidth: 180 }}><label htmlFor="section-title">New section</label><input id="section-title" name="title" maxLength={120} placeholder="e.g. Cell structure" required /></div>
                <button className="btn btn-sm" type="submit"><Icon name="plus" /> Add section</button>
              </form>
              <div className="list">
                {sections.map((section, index) => (
                  <div key={section.id} className="list-item" style={{ alignItems: "center" }}>
                    <span className="badge badge-navy">{index + 1}</span>
                    <form action={saveAssessmentSectionAction} className="row" style={{ flex: 1, gap: 6, minWidth: 0 }}>
                      <input type="hidden" name="quiz_id" value={quiz.id} />
                      <input type="hidden" name="section_id" value={section.id} />
                      <input name="title" defaultValue={section.title} aria-label={`Rename ${section.title}`} maxLength={120} style={{ minWidth: 0 }} />
                      <button className="btn btn-sm" type="submit">Rename</button>
                    </form>
                    <form action={deleteAssessmentSectionAction}><input type="hidden" name="quiz_id" value={quiz.id} /><input type="hidden" name="section_id" value={section.id} /><button className="icon-btn" type="submit" aria-label={`Delete ${section.title}`}><Icon name="trash" size={15} /></button></form>
                  </div>
                ))}
                {!sections.length ? <div className="card-body tiny muted">No sections yet. Questions stay in one ungrouped list until you add a section.</div> : null}
              </div>
            </Card>
            <Card id="questions">
              <CardHeader title="Questions and answer key" subtitle="Students never receive the answer key before submitting. Edit, reorder or duplicate a question without losing attempts." />
              <div className="list">
                {questions.map((q, i) => {
                  const sectionId = sectionByQuestion.get(q.id) || "";
                  const section = sections.find((row) => row.id === sectionId);
                  return (
                  <div key={q.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <span className="badge badge-navy" style={{ marginTop: 2 }}>{i + 1}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{q.prompt}</div>
                      <div className="sub">{section ? `${section.title} · ` : "Ungrouped · "}{q.type === "short" ? "Written answer" : "Multiple choice"} · {q.points} pt · answer: <strong>{q.answer}</strong></div>
                      {q.type === "mcq" ? <div className="tiny muted">{asJson<string[]>(q.options, []).join(" · ")}</div> : null}
                      <details style={{ marginTop: 6 }}>
                        <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit question</summary>
                        <form action={updateAssessmentQuestionAction} className="stack-sm mt-1">
                          <input type="hidden" name="quiz_id" value={quiz.id} />
                          <input type="hidden" name="question_id" value={q.id} />
                          <textarea name="prompt" defaultValue={q.prompt} rows={2} aria-label="Question text" required />
                          <div className="form-grid">
                            <select name="type" defaultValue={q.type} aria-label="Question type"><option value="mcq">Multiple choice</option><option value="short">Written answer</option></select>
                            <input name="points" type="number" min={1} max={100} defaultValue={q.points} aria-label="Points" />
                          </div>
                          <textarea name="options" defaultValue={asJson<string[]>(q.options, []).join("\n")} rows={3} placeholder="One option per line" aria-label="Answer options" />
                          <input name="answer" defaultValue={q.answer} aria-label="Correct answer" required />
                          <input name="explanation" defaultValue={q.explanation || ""} aria-label="Explanation" placeholder="Explanation (optional)" />
                          <button className="btn btn-sm" type="submit">Save question</button>
                        </form>
                        <form action={assignAssessmentSectionAction} className="row wrap mt-1" style={{ gap: 6 }}>
                          <input type="hidden" name="quiz_id" value={quiz.id} />
                          <input type="hidden" name="question_id" value={q.id} />
                          <select name="section_id" defaultValue={sectionId} aria-label={`Section for ${q.prompt}`}><option value="">Ungrouped</option>{sections.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}</select>
                          <button className="btn btn-sm" type="submit">Save section</button>
                        </form>
                      </details>
                    </div>
                    <div className="row wrap" style={{ gap: 3 }}>
                      <form action={moveAssessmentQuestionAction}><input type="hidden" name="quiz_id" value={quiz.id} /><input type="hidden" name="question_id" value={q.id} /><input type="hidden" name="direction" value="up" /><button className="icon-btn" type="submit" aria-label="Move question up" disabled={i === 0}>↑</button></form>
                      <form action={moveAssessmentQuestionAction}><input type="hidden" name="quiz_id" value={quiz.id} /><input type="hidden" name="question_id" value={q.id} /><input type="hidden" name="direction" value="down" /><button className="icon-btn" type="submit" aria-label="Move question down" disabled={i === questions.length - 1}>↓</button></form>
                      <form action={duplicateAssessmentQuestionAction}><input type="hidden" name="quiz_id" value={quiz.id} /><input type="hidden" name="question_id" value={q.id} /><button className="icon-btn" type="submit" aria-label="Duplicate question"><Icon name="plus" size={15} /></button></form>
                      <form action={deleteQuestionAction}><input type="hidden" name="quiz_id" value={quiz.id} /><input type="hidden" name="question_id" value={q.id} /><button className="icon-btn" type="submit" aria-label="Delete question"><Icon name="trash" size={15} /></button></form>
                    </div>
                  </div>
                  );
                })}
                {!questions.length ? <Empty icon="assess" title="No questions yet" message="Add a multiple-choice or written question below." /> : null}
              </div>
            </Card>
            <Card>
              <CardHeader title="Add a question" subtitle="For multiple choice, put one option per line. The answer must match an option exactly." />
              <form action={addQuestionAction}>
                <input type="hidden" name="quiz_id" value={quiz.id} />
                <div className="card-body">
                  <div className="field"><label htmlFor="prompt">Question</label><textarea id="prompt" name="prompt" rows={2} required /></div>
                  <div className="form-grid">
                    <div className="field"><label htmlFor="type">Type</label><select id="type" name="type"><option value="mcq">Multiple choice</option><option value="short">Written answer</option></select></div>
                    <div className="field"><label htmlFor="points">Points</label><input id="points" name="points" type="number" min="1" defaultValue={1} /></div>
                  </div>
                  <div className="field"><label htmlFor="options">Options (one per line)</label><textarea id="options" name="options" rows={4} placeholder={"Mitochondrion\nNucleus\nRibosome"} /></div>
                  <div className="field"><label htmlFor="answer">Correct answer / expected answer</label><input id="answer" name="answer" required /></div>
                  <div className="field"><label htmlFor="explanation">Explanation (optional)</label><input id="explanation" name="explanation" /></div>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Add question</button>
                </div>
              </form>
            </Card>
          </div>
          <div className="stack">
            <Card>
              <CardHeader title="Results analytics" subtitle={`${attempts.length} completed attempt${attempts.length === 1 ? "" : "s"} · average ${avg ?? "—"}%`} />
              <div className="card-body">
                <div className="grid grid-3 mb-2">
                  <Stat label="Average" value={avg != null ? `${avg}%` : "—"} icon="progress" tone="green" />
                  <Stat label="Highest" value={highest != null ? `${highest} pts` : "—"} icon="trophy" tone="blue" />
                  <Stat label="Lowest" value={lowest != null ? `${lowest} pts` : "—"} icon="activity" tone="amber" />
                </div>
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Question</th><th className="num">Answered</th><th className="num">Correct</th><th className="num">Accuracy</th></tr></thead>
                    <tbody>
                      {questionStats.map((q, i) => (
                        <tr key={q.id}>
                          <td><span className="tiny muted">Q{i + 1}</span> {q.prompt.length > 80 ? `${q.prompt.slice(0, 80)}…` : q.prompt}</td>
                          <td className="num">{q.answered}</td>
                          <td className="num">{q.type === "short" ? "—" : q.correct}</td>
                          <td className="num">{q.accuracy != null ? `${q.accuracy}%` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="tiny muted" style={{ marginTop: 8 }}>Written answers show the number of responses but need teacher review for accuracy. Students never see another student's answers.</p>
              </div>
            </Card>
            <Card>
              <CardHeader title="Submissions" subtitle={`${attempts.length} attempts · average ${avg ?? "—"}%`} />
              <div className="list">
                {attempts.map((a) => (
                  <Link key={a.id} href={`/assess/${quiz.id}?attempt=${a.id}`} className="list-item" style={{ color: "inherit", textDecoration: "none", alignItems: "center" }}>
                    <div className="avatar sm" style={{ background: a.avatar_color }}>{a.student_name.split(" ").map((n) => n[0]).slice(0, 2).join("")}</div>
                    <div style={{ flex: 1, minWidth: 0 }}><div className="title">{a.student_name}</div><div className="sub">{formatDateTime(a.submitted_at)}</div></div>
                    <div className="right"><Badge tone={a.status === "graded" ? "green" : "amber"}>{a.score}/{a.max_score}</Badge></div>
                  </Link>
                ))}
                {!attempts.length ? <p className="small muted" style={{ padding: 16 }}>No submissions yet.</p> : null}
              </div>
            </Card>
            <Card>
              <CardHeader title="Assessment lifecycle" subtitle="Draft, open and closed states are controlled here. Closing keeps results available but stops new attempts." action={<Badge tone={quiz.status === "published" ? "green" : "default"}>{quiz.status}</Badge>} />
              <form action={setAssessmentStatusAction} className="card-body">
                <input type="hidden" name="quiz_id" value={quiz.id} />
                <input type="hidden" name="status" value={nextStatus} />
                <p className="small muted" style={{ marginTop: 0 }}>{quiz.status === "published" ? "Students can start attempts now. Closing writes an audit entry and notifies the class." : quiz.status === "draft" ? "This assessment is still a draft. Publishing requires at least one question and notifies the class." : "The assessment is closed. Reopening requires at least one question and notifies the class."}</p>
                <button className={quiz.status === "published" ? "btn btn-sm btn-danger" : "btn btn-sm btn-primary"} type="submit"><Icon name={quiz.status === "published" ? "lock" : "refresh"} /> {nextStatusLabel}</button>
              </form>
            </Card>
            <Card>
              <CardHeader title="Assessment settings" subtitle="Security and timing are enforced on the server." />
              <form action={updateQuizSettingsAction} className="card-body stack-sm">
                <input type="hidden" name="quiz_id" value={quiz.id} />
                <div><label htmlFor="settings-mode">Mode</label><select id="settings-mode" name="mode" defaultValue={quiz.mode}><option value="assess">Assessment</option><option value="practice">Practice test</option><option value="diagnostic">Diagnostic</option><option value="live">Live quiz game</option></select></div>
                <div><label htmlFor="settings-time">Time limit (minutes, 0 for none)</label><input id="settings-time" name="time_limit" type="number" min={0} max={600} defaultValue={quiz.time_limit_min || 0} /></div>
                <div><label htmlFor="settings-code">Access code (optional)</label><input id="settings-code" name="access_code" defaultValue={settings.access_code || ""} placeholder="3–24 letters, numbers, _ or -" autoComplete="off" /></div>
                <div><label htmlFor="settings-attempts">Maximum attempts (0 for unlimited)</label><input id="settings-attempts" name="max_attempts" type="number" min={0} max={10} defaultValue={maxAttempts} /></div>
                <label className="check"><input type="checkbox" name="randomize" defaultChecked={!!settings.randomize} /> Shuffle question order for each student</label>
                <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save settings</button>
                <div className="tiny muted">Class: {quiz.class_name || "All classes"} · Questions: {questions.length} · Points: {questions.reduce((n, q) => n + q.points, 0)}</div>
              </form>
            </Card>
            {quiz.mode === "diagnostic" ? (
              <Card id="diagnostic">
                <CardHeader title="Diagnostic bands" subtitle="Set the percentage where each band starts. Bands appear on completed results." />
                <form action={saveDiagnosticBandsAction} className="card-body stack-sm">
                  <input type="hidden" name="quiz_id" value={quiz.id} />
                  <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}>
                    <div><label htmlFor="developing-min">Developing starts at (%)</label><input id="developing-min" name="developing_min" type="number" min={1} max={99} defaultValue={bands.developing} required /></div>
                    <div><label htmlFor="secure-min">Secure starts at (%)</label><input id="secure-min" name="secure_min" type="number" min={2} max={100} defaultValue={bands.secure} required /></div>
                  </div>
                  <button className="btn btn-sm" type="submit"><Icon name="save" /> Save diagnostic bands</button>
                </form>
                <div className="card-body row wrap" style={{ gap: 8 }}>
                  <Badge tone="amber">Beginning {bandCounts.Beginning}</Badge>
                  <Badge tone="blue">Developing {bandCounts.Developing}</Badge>
                  <Badge tone="green">Secure {bandCounts.Secure}</Badge>
                </div>
              </Card>
            ) : null}
            <Card>
              <CardHeader title="Accommodations" subtitle={`${quizAccommodations.length} active for this assessment`} />
              <form action={saveAssessmentAccommodationAction} className="card-body stack-sm">
                <input type="hidden" name="quiz_id" value={quiz.id} />
                <div><label htmlFor="accommodation-student">Student</label><select id="accommodation-student" name="student_id" required><option value="">Choose a student</option>{eligibleStudents.map((student) => <option key={student.id} value={student.id}>{student.name}</option>)}</select></div>
                <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}>
                  <div><label htmlFor="accommodation-minutes">Extra minutes</label><input id="accommodation-minutes" name="extra_minutes" type="number" min={1} max={120} defaultValue={10} required /></div>
                  <div><label htmlFor="accommodation-note">Note (optional)</label><input id="accommodation-note" name="note" placeholder="Reason or support note" /></div>
                </div>
                <button className="btn btn-sm" type="submit"><Icon name="plus" /> Save accommodation</button>
              </form>
              <div className="list">
                {quizAccommodations.map((accommodation) => (
                  <div key={accommodation.id} className="list-item">
                    <div className="list-icon"><Icon name="accessibility" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}><div className="title">{accommodation.student_name}</div><div className="sub">+{accommodation.extra_minutes} minutes{accommodation.body ? ` · ${accommodation.body}` : ""}</div></div>
                    <form action={deleteAssessmentAccommodationAction}><input type="hidden" name="quiz_id" value={quiz.id} /><input type="hidden" name="accommodation_id" value={accommodation.id} /><button className="icon-btn" type="submit" aria-label={`Remove accommodation for ${accommodation.student_name}`}><Icon name="trash" size={15} /></button></form>
                  </div>
                ))}
                {!quizAccommodations.length ? <div className="card-body tiny muted">No extra-time accommodations for this assessment. Eligible students receive the added time automatically.</div> : null}
              </div>
            </Card>
            <Card id="accessibility">
              <CardHeader title="Accessible assessment preferences" subtitle="Record read-aloud, larger-text or reduced-distraction support for one student. The student sees these preferences on the assessment page." />
              <form action={saveAssessmentAccessibilityAction} className="card-body stack-sm">
                <input type="hidden" name="quiz_id" value={quiz.id} />
                <div><label htmlFor="accessibility-student">Student</label><select id="accessibility-student" name="student_id" required><option value="">Choose a student</option>{eligibleStudents.map((student) => <option key={student.id} value={student.id}>{student.name}</option>)}</select></div>
                <label className="check"><input type="checkbox" name="read_aloud" /> Read questions aloud</label>
                <label className="check"><input type="checkbox" name="large_text" /> Use larger text</label>
                <label className="check"><input type="checkbox" name="reduced_distraction" /> Reduced-distraction view</label>
                <button className="btn btn-sm" type="submit"><Icon name="accessibility" /> Save preferences</button>
              </form>
              <div className="list">
                {accessibilityPreferences.map((preference) => (
                  <div key={preference.id} className="list-item">
                    <div className="list-icon"><Icon name="accessibility" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}><div className="title">{preference.student_name}</div><div className="sub">{[preference.read_aloud ? "Read aloud" : "", preference.large_text ? "Larger text" : "", preference.reduced_distraction ? "Reduced distraction" : ""].filter(Boolean).join(" · ")}</div></div>
                  </div>
                ))}
                {!accessibilityPreferences.length ? <div className="card-body tiny muted">No accessible-assessment preferences saved for this assessment.</div> : null}
              </div>
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}
