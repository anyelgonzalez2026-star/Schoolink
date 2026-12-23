"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, now, one, run, uid } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

const APPS = {
  workflow: "assessment_workflow",
  analysis: "assessment_analysis",
  progress: "student_progress_report",
} as const;
type RecordType = keyof typeof APPS;
type Criterion = { label: string; points: number };
type Meta = {
  class_id?: string;
  assignment_id?: string;
  quiz_id?: string;
  student_id?: string;
  note?: string;
  criteria?: Criterion[];
  passing_score?: number;
  late_penalty?: number;
  shared_with?: string[];
  review_note?: string;
  pinned?: boolean;
  guardian_ids?: string[];
  metrics?: Record<string, number | string | null>;
  applications?: Array<{ submission_id: string; score: number; at: string; by: string }>;
  generated_at?: string;
};
type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string;
  subtitle: string | null; body: string | null; status: string; visibility: string;
  meta: string | null; created_at: string; updated_at: string;
};

function clean(value: unknown, max = 500): string {
  return String(value ?? "").trim().slice(0, max);
}
function parse(value: string | null | undefined): Meta {
  try { const row = JSON.parse(value || "{}"); return row && typeof row === "object" ? row as Meta : {}; } catch { return {}; }
}
function requireStaff(user: SessionUser): string {
  if (!user.school_id || !isStaff(user)) throw new Error("School staff access is required.");
  return user.school_id;
}
function appFor(type: string): string {
  const app = APPS[type as RecordType];
  if (!app) throw new Error("Unknown assessment record type.");
  return app;
}
async function getRecord(user: SessionUser, type: string, id: string): Promise<RecordRow> {
  const schoolId = requireStaff(user);
  const row = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?", id, appFor(type), schoolId);
  if (!row) throw new Error("Record not found in your school.");
  return row;
}
function canManage(user: SessionUser, row: RecordRow): boolean {
  return row.owner_id === user.id || isSchoolAdmin(user);
}
function parseCriteria(raw: string, max: number): Criterion[] {
  return raw.split("\n").map((line) => {
    const [label, points] = line.split("|").map((part) => part.trim());
    const value = Math.round(Number(points) * 2) / 2;
    return { label: label.slice(0, 160), points: value };
  }).filter((row) => row.label && Number.isFinite(row.points) && row.points > 0)
    .slice(0, 10)
    .map((row) => ({ ...row, points: Math.min(max, row.points) }));
}

/* --------------------------- Grading workflows --------------------------- */

export async function saveAssessmentWorkflowAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const id = clean(formData.get("workflow_id"), 100);
  const title = clean(formData.get("title"), 160);
  const classId = clean(formData.get("class_id"), 80);
  const assignmentId = clean(formData.get("assignment_id"), 100);
  const note = clean(formData.get("note"), 2000);
  if (!title) redirect("/assess/insights?error=Add+a+workflow+title");
  if (!classId || !(await canAccessClass(user, classId))) redirect("/assess/insights?error=Choose+a+class+you+can+access");
  const assignment = await one<{ id: string; school_id: string; class_id: string; points: number; title: string }>(
    "SELECT id, school_id, class_id, points, title FROM assignments WHERE id = ?", assignmentId
  );
  if (!assignment || assignment.school_id !== schoolId || assignment.class_id !== classId) {
    redirect("/assess/insights?error=Choose+an+assignment+from+that+class");
  }
  const criteria = parseCriteria(clean(formData.get("criteria"), 3000), Math.max(1, assignment.points));
  if (!criteria.length) redirect("/assess/insights?error=Add+at+least+one+rubric+criterion+in+Label+|+Points+format");
  const total = criteria.reduce((sum, row) => sum + row.points, 0);
  if (total > assignment.points) redirect(`/assess/insights?error=Rubric+total+${total}+is+more+than+${assignment.points}+points`);
  const passing = Math.max(0, Math.min(assignment.points, Math.round(Number(formData.get("passing_score") || assignment.points * 0.6))));
  const latePenalty = Math.max(0, Math.min(100, Math.round(Number(formData.get("late_penalty") || 0))));
  const stamp = now();
  const meta: Meta = { class_id: classId, assignment_id: assignmentId, note, criteria, passing_score: passing, late_penalty: latePenalty, shared_with: [], review_note: "" };

  if (id) {
    const row = await getRecord(user, "workflow", id);
    if (!canManage(user, row)) throw new Error("Only the workflow owner or a school administrator can edit it.");
    const old = parse(row.meta);
    await run(
      "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      title, assignment.title, note || null, row.status === "archived" ? "archived" : "active",
      JSON.stringify({ ...meta, shared_with: old.shared_with || [], review_note: old.review_note || "", pinned: old.pinned, applications: old.applications || [] }),
      stamp, id, schoolId
    );
    await logAudit(user.id, schoolId, "assessment.workflow.update", id, { assignmentId, criteria: criteria.length });
    revalidatePath("/assess/insights");
    redirect(`/assess/insights?workflow=${id}&saved=1`);
  }

  const newId = uid("awork_");
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    newId, schoolId, APPS.workflow, user.id, title, assignment.title, note || null, "active", "private",
    JSON.stringify({ ...meta, generated_at: stamp }), stamp, stamp
  );
  await logAudit(user.id, schoolId, "assessment.workflow.create", newId, { assignmentId, criteria: criteria.length });
  revalidatePath("/assess/insights");
  redirect(`/assess/insights?workflow=${newId}&saved=created`);
}

export async function applyAssessmentWorkflowAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const workflowId = clean(formData.get("workflow_id"), 100);
  const workflow = await getRecord(user, "workflow", workflowId);
  if (!canManage(user, workflow)) throw new Error("Only the workflow owner or a school administrator can grade with it.");
  const meta = parse(workflow.meta);
  const submissionId = clean(formData.get("submission_id"), 100);
  const feedback = clean(formData.get("feedback"), 3000);
  if (!feedback) redirect(`/assess/insights?workflow=${workflowId}&error=Write+feedback+before+scoring`);
  const submission = await one<{ id: string; assignment_id: string; student_id: string; submitted_at: string | null }>(
    `SELECT s.id, s.assignment_id, s.student_id, s.submitted_at FROM submissions s
     JOIN assignments a ON a.id = s.assignment_id
     WHERE s.id = ? AND a.school_id = ? AND a.class_id = ? AND s.assignment_id = ?`,
    submissionId, schoolId, meta.class_id || "", meta.assignment_id || ""
  );
  if (!submission) throw new Error("Submission not found for this workflow assignment.");
  const assignment = await one<{ points: number; due_at: string | null; title: string }>(
    "SELECT points, due_at, title FROM assignments WHERE id = ? AND school_id = ?", meta.assignment_id || "", schoolId
  );
  if (!assignment) throw new Error("Assignment not found.");
  const criteria = meta.criteria || [];
  let score = 0;
  for (let index = 0; index < criteria.length; index++) {
    const raw = Number(formData.get(`criterion_${index}`) || 0);
    score += Math.max(0, Math.min(criteria[index].points, Number.isFinite(raw) ? raw : 0));
  }
  const late = !!(assignment.due_at && submission.submitted_at && new Date(submission.submitted_at) > new Date(assignment.due_at));
  const penalty = late ? Math.round(score * (meta.late_penalty || 0) / 100) : 0;
  const finalScore = Math.max(0, Math.min(assignment.points, Math.round((score - penalty) * 2) / 2));
  const stamp = now();
  await run(
    "UPDATE submissions SET grade = ?, feedback = ?, status = 'graded', graded_by = ?, graded_at = ? WHERE id = ? AND assignment_id = ?",
    finalScore, feedback, user.id, stamp, submissionId, meta.assignment_id || ""
  );
  const feedbackId = uid("afb_");
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    feedbackId, schoolId, "assessment_feedback", user.id, submissionId, assignment.title, feedback, "active", "private",
    JSON.stringify({ workflow_id: workflowId, submission_id: submissionId, student_id: submission.student_id, class_id: meta.class_id, assignment_id: meta.assignment_id }), stamp, stamp
  );
  const applications = [...(meta.applications || []), { submission_id: submissionId, score: finalScore, at: stamp, by: user.name }].slice(-30);
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...meta, applications }), stamp, workflowId);
  await notify([submission.student_id], {
    category: "grades",
    title: `Assessment feedback: ${assignment.title}`,
    body: `Score ${finalScore}/${assignment.points}. ${feedback.slice(0, 160)}`,
    link: "/reports",
    priority: "normal",
  });
  await logAudit(user.id, schoolId, "assessment.workflow.apply", workflowId, { submissionId, score: finalScore, late, penalty });
  revalidatePath("/assess/insights");
  revalidatePath("/assess");
  redirect(`/assess/insights?workflow=${workflowId}&scored=${submissionId}`);
}

/* -------------------------- Assessment analytics -------------------------- */

async function analysisMetrics(schoolId: string, classId: string, quizId: string) {
  const rows = await all<{ attempts: number; average: number | null; best: number | null; worst: number | null; students: number }>(
    `SELECT COUNT(*)::int AS attempts, AVG(a.score * 100.0 / NULLIF(a.max_score,0)) AS average,
       MAX(a.score * 100.0 / NULLIF(a.max_score,0)) AS best, MIN(a.score * 100.0 / NULLIF(a.max_score,0)) AS worst,
       COUNT(DISTINCT a.user_id)::int AS students
     FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
     WHERE q.school_id = ? AND (? = '' OR q.class_id = ?) AND (? = '' OR q.id = ?) AND a.status = 'submitted'`,
    schoolId, classId, classId, quizId, quizId
  );
  const graded = await one<{ average: number | null; graded: number }>(
    `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS average, COUNT(*)::int AS graded
     FROM submissions s JOIN assignments a ON a.id = s.assignment_id
     WHERE a.school_id = ? AND (? = '' OR a.class_id = ?) AND s.status = 'graded'`,
    schoolId, classId, classId
  );
  const row = rows[0];
  return {
    scope: quizId ? "quiz" : classId ? "class" : "school",
    attempts: row?.attempts || 0,
    average_score: row?.average != null ? Math.round(row.average) : null,
    best_score: row?.best != null ? Math.round(row.best) : null,
    lowest_score: row?.worst != null ? Math.round(row.worst) : null,
    students: row?.students || 0,
    graded_submissions: graded?.graded || 0,
    grade_average: graded?.average != null ? Math.round(graded.average) : null,
  };
}

export async function saveAssessmentAnalysisAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const id = clean(formData.get("analysis_id"), 100);
  const title = clean(formData.get("title"), 160);
  const classId = clean(formData.get("class_id"), 80);
  const quizId = clean(formData.get("quiz_id"), 100);
  const note = clean(formData.get("note"), 3000);
  if (!title) redirect("/assess/insights?error=Add+an+analysis+title");
  if (classId && !(await canAccessClass(user, classId))) redirect("/assess/insights?error=Choose+a+class+you+can+access");
  if (quizId) {
    const quiz = await one<{ id: string; school_id: string; class_id: string | null }>("SELECT id, school_id, class_id FROM quizzes WHERE id = ?", quizId);
    if (!quiz || quiz.school_id !== schoolId || (classId && quiz.class_id && quiz.class_id !== classId)) redirect("/assess/insights?error=Choose+a+quiz+from+your+scope");
  }
  if (id) {
    const row = await getRecord(user, "analysis", id);
    if (!canManage(user, row)) throw new Error("Only the analysis owner or a school administrator can edit it.");
    const old = parse(row.meta);
    const metrics = old.metrics || await analysisMetrics(schoolId, classId, quizId);
    await run(
      "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      title, note || null,
      JSON.stringify({ ...old, class_id: classId, quiz_id: quizId, note, metrics }),
      now(), id, schoolId
    );
    await logAudit(user.id, schoolId, "assessment.analysis.update", id, { classId, quizId });
    revalidatePath("/assess/insights");
    redirect(`/assess/insights?analysis=${id}&saved=1`);
  }
  const metrics = await analysisMetrics(schoolId, classId, quizId);
  const newId = uid("aanalysis_");
  const stamp = now();
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    newId, schoolId, APPS.analysis, user.id, title, String(metrics.scope), note || null, "active", "private",
    JSON.stringify({ class_id: classId || undefined, quiz_id: quizId || undefined, note, metrics, shared_with: [], review_note: "", generated_at: stamp }), stamp, stamp
  );
  await logAudit(user.id, schoolId, "assessment.analysis.create", newId, { classId, quizId, metrics });
  revalidatePath("/assess/insights");
  redirect(`/assess/insights?analysis=${newId}&saved=created`);
}

/* ----------------------------- Shared actions ----------------------------- */

export async function organizeAssessmentRecordAction(formData: FormData) {
  const user = await requireUser();
  const type = clean(formData.get("record_type"), 20);
  const id = clean(formData.get("record_id"), 100);
  const mode = clean(formData.get("mode"), 20);
  const row = await getRecord(user, type, id);
  if (!canManage(user, row)) throw new Error("Only the owner or a school administrator can organize this record.");
  const meta = parse(row.meta);
  let status = row.status;
  if (mode === "pin") meta.pinned = !meta.pinned;
  if (mode === "archive") status = "archived";
  if (mode === "restore") status = type === "analysis" ? "active" : "active";
  await run("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", status, JSON.stringify(meta), now(), id);
  await logAudit(user.id, row.school_id, `assessment.${type}.${mode}`, id, { pinned: !!meta.pinned, status });
  revalidatePath(type === "progress" ? "/reports/insights" : "/assess/insights");
  redirect(type === "progress" ? `/reports/insights?report=${id}&saved=${mode}` : `/assess/insights?${type === "workflow" ? "workflow" : "analysis"}=${id}&saved=${mode}`);
}

export async function shareAssessmentRecordAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const type = clean(formData.get("record_type"), 20);
  const id = clean(formData.get("record_id"), 100);
  const targetId = clean(formData.get("target_user_id"), 100);
  const row = await getRecord(user, type, id);
  if (!canManage(user, row)) throw new Error("Only the owner or a school administrator can share this record.");
  const target = await one<{ id: string; name: string; role: string }>(
    "SELECT id, name, role FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    targetId, schoolId
  );
  if (!target) throw new Error("Choose an active staff member in your school.");
  const meta = parse(row.meta);
  meta.shared_with = [...new Set([...(meta.shared_with || []), target.id])];
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), id);
  await logAudit(user.id, schoolId, `assessment.${type}.share`, id, { targetId });
  revalidatePath(type === "progress" ? "/reports/insights" : "/assess/insights");
  redirect(type === "progress" ? `/reports/insights?report=${id}&saved=share` : `/assess/insights?${type === "workflow" ? "workflow" : "analysis"}=${id}&saved=share`);
}

export async function notifyAssessmentRecordAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const type = clean(formData.get("record_type"), 20);
  const id = clean(formData.get("record_id"), 100);
  const row = await getRecord(user, type, id);
  if (!canManage(user, row)) throw new Error("Only the owner or a school administrator can send this notice.");
  const recipients = parse(row.meta).shared_with || [];
  if (!recipients.length) redirect(`/assess/insights?${type === "workflow" ? "workflow" : "analysis"}=${id}&error=Share+this+record+before+notifying`);
  await notify(recipients, {
    category: "grades",
    title: `${type === "workflow" ? "Grading workflow" : "Assessment analysis"}: ${row.title}`,
    body: `${user.name} shared ${type === "workflow" ? "a grading workflow" : "an assessment analysis"} with you.`,
    link: type === "workflow" ? `/assess/insights?workflow=${id}` : `/assess/insights?analysis=${id}`,
    priority: "normal",
  });
  await logAudit(user.id, schoolId, `assessment.${type}.notify`, id, { recipients: recipients.length });
  revalidatePath("/assess/insights");
  redirect(`/assess/insights?${type === "workflow" ? "workflow" : "analysis"}=${id}&saved=notified`);
}

export async function reviewAssessmentRecordAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const type = clean(formData.get("record_type"), 20);
  const id = clean(formData.get("record_id"), 100);
  const note = clean(formData.get("review_note"), 1200);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can review this record.");
  if (!note) redirect(type === "progress" ? "/reports/insights?error=Add+a+review+note" : "/assess/insights?error=Add+a+review+note");
  const row = await getRecord(user, type, id);
  const meta = parse(row.meta);
  meta.review_note = note;
  await run("UPDATE records SET status = 'reviewed', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, schoolId);
  await logAudit(user.id, schoolId, `assessment.${type}.review`, id, { note });
  revalidatePath(type === "progress" ? "/reports/insights" : "/assess/insights");
  if (type === "progress") redirect(`/reports/insights?report=${id}&saved=reviewed`);
  redirect(`/assess/insights?${type === "workflow" ? "workflow" : "analysis"}=${id}&saved=reviewed`);
}

/* --------------------------- Progress reports --------------------------- */

async function progressMetrics(studentId: string, classId: string, schoolId: string) {
  const grade = await one<{ average: number | null; graded: number }>(
    `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS average, COUNT(*)::int AS graded
     FROM submissions s JOIN assignments a ON a.id = s.assignment_id
     WHERE a.school_id = ? AND a.class_id = ? AND s.student_id = ? AND s.status = 'graded'`,
    schoolId, classId, studentId
  );
  const attendance = await one<{ present: number; total: number }>(
    `SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END)::int AS present, COUNT(*)::int AS total
     FROM attendance WHERE class_id = ? AND student_id = ?`, classId, studentId
  );
  const missing = await one<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM assignments a WHERE a.class_id = ? AND a.school_id = ?
       AND a.due_at < ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)`,
    classId, schoolId, now(), studentId
  );
  const quiz = await one<{ average: number | null; attempts: number }>(
    `SELECT AVG(a.score * 100.0 / NULLIF(a.max_score,0)) AS average, COUNT(*)::int AS attempts
     FROM attempts a JOIN quizzes q ON q.id = a.quiz_id
     WHERE q.school_id = ? AND q.class_id = ? AND a.user_id = ? AND a.status = 'submitted'`,
    schoolId, classId, studentId
  );
  return {
    grade_average: grade?.average != null ? Math.round(grade.average) : null,
    graded_submissions: grade?.graded || 0,
    attendance_rate: attendance?.total ? Math.round((attendance.present / attendance.total) * 100) : null,
    attendance_days: attendance?.total || 0,
    missing_assignments: missing?.n || 0,
    quiz_average: quiz?.average != null ? Math.round(quiz.average) : null,
    quiz_attempts: quiz?.attempts || 0,
  };
}

export async function saveProgressReportAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const id = clean(formData.get("report_id"), 100);
  const classId = clean(formData.get("class_id"), 80);
  const studentId = clean(formData.get("student_id"), 100);
  const note = clean(formData.get("note"), 3000);
  if (!classId || !(await canAccessClass(user, classId))) redirect("/reports/insights?error=Choose+a+class+you+can+access");
  const student = await one<{ id: string; name: string; school_id: string }>("SELECT id, name, school_id FROM users WHERE id = ? AND role = 'student' AND status = 'active'", studentId);
  if (!student || student.school_id !== schoolId) redirect("/reports/insights?error=Choose+a+student+in+your+school");
  const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'", classId, studentId);
  if (!enrolled) redirect("/reports/insights?error=That+student+is+not+enrolled+in+the+class");
  const className = (await one<{ name: string }>("SELECT name FROM classes WHERE id = ?", classId))?.name || "Class";

  if (id) {
    const row = await getRecord(user, "progress", id);
    if (!canManage(user, row)) throw new Error("Only the report owner or a school administrator can edit it.");
    const old = parse(row.meta);
    if (old.student_id !== studentId || old.class_id !== classId) {
      throw new Error("A progress report keeps its original student and class.");
    }
    const metrics = await progressMetrics(studentId, classId, schoolId);
    await run(
      "UPDATE records SET body = ?, subtitle = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      note || null, className, JSON.stringify({ ...old, note, metrics, generated_at: old.generated_at }), now(), id, schoolId
    );
    await logAudit(user.id, schoolId, "assessment.progress.update", id, { studentId, classId });
    revalidatePath("/reports/insights");
    redirect(`/reports/insights?report=${id}&saved=1`);
  }

  const metrics = await progressMetrics(studentId, classId, schoolId);
  const newId = uid("progress_");
  const stamp = now();
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    newId, schoolId, APPS.progress, user.id, `${student.name} progress report`, className, note || null,
    "active", "private",
    JSON.stringify({ class_id: classId, student_id: studentId, note, metrics, shared_with: [], review_note: "", generated_at: stamp }), stamp, stamp
  );
  await logAudit(user.id, schoolId, "assessment.progress.create", newId, { studentId, classId, metrics });
  revalidatePath("/reports/insights");
  redirect(`/reports/insights?report=${newId}&saved=created`);
}

export async function notifyProgressGuardianAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const id = clean(formData.get("report_id"), 100);
  const row = await getRecord(user, "progress", id);
  if (!canManage(user, row)) throw new Error("Only the owner or a school administrator can send this report.");
  const meta = parse(row.meta);
  const parents = await all<{ id: string }>(
    `SELECT pl.parent_id AS id FROM parent_links pl JOIN users p ON p.id = pl.parent_id
     WHERE pl.student_id = ? AND pl.status = 'verified' AND p.status = 'active'`, meta.student_id || ""
  );
  if (!parents.length) redirect(`/reports/insights?report=${id}&error=No+verified+guardian+is+linked+to+this+student`);
  const guardianIds = parents.map((parent) => parent.id);
  await notify(guardianIds, {
    category: "grades",
    title: `Progress report: ${row.title}`,
    body: `${user.name} shared a progress update. Open it from your family reports page.`,
    link: `/reports/insights/${id}`,
    priority: "normal",
  });
  meta.guardian_ids = [...new Set([...(meta.guardian_ids || []), ...guardianIds])];
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), id);
  await logAudit(user.id, schoolId, "assessment.progress.guardian", id, { guardians: guardianIds.length });
  revalidatePath("/reports/insights");
  redirect(`/reports/insights?report=${id}&saved=guardian`);
}

