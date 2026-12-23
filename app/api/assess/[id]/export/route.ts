import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[\",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

type QuizRow = { id: string; school_id: string; class_id: string | null; owner_id: string; title: string; status: string };
type AttemptReport = {
  id: string; student_name: string; score: number; max_score: number; status: string;
  submitted_at: string | null; feedback: string | null;
};

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const quiz = await one<QuizRow>(
    "SELECT id, school_id, class_id, owner_id, title, status FROM quizzes WHERE id = ?",
    id
  );
  if (!quiz) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!user.school_id || quiz.school_id !== user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const owner = quiz.owner_id === user.id || isSchoolAdmin(user);
  let rows: AttemptReport[] = [];
  if (owner) {
    rows = await all<AttemptReport>(
      `SELECT a.id, u.name AS student_name, a.score, a.max_score, a.status, a.submitted_at,
         (SELECT r.body FROM records r WHERE r.app = 'assessment_feedback' AND r.title = a.id AND r.status = 'active' LIMIT 1) AS feedback
       FROM attempts a JOIN users u ON u.id = a.user_id
       WHERE a.quiz_id = ? AND a.status != 'in_progress'
       ORDER BY COALESCE(a.submitted_at, a.started_at) DESC`,
      quiz.id
    );
  } else if (user.role === "student") {
    if (quiz.class_id) {
      const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'", quiz.class_id, user.id);
      if (!enrolled) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    rows = await all<AttemptReport>(
      `SELECT a.id, ?::text AS student_name, a.score, a.max_score, a.status, a.submitted_at,
         (SELECT r.body FROM records r WHERE r.app = 'assessment_feedback' AND r.title = a.id AND r.status = 'active' LIMIT 1) AS feedback
       FROM attempts a WHERE a.quiz_id = ? AND a.user_id = ? AND a.status != 'in_progress'
       ORDER BY COALESCE(a.submitted_at, a.started_at) DESC`,
      user.name, quiz.id, user.id
    );
  } else if (user.role === "parent") {
    const children = await all<{ student_id: string }>(
      "SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'",
      user.id
    );
    if (!children.length) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (quiz.class_id) {
      const childIds = children.map((row) => row.student_id);
      const linked = await one(
        `SELECT 1 FROM enrollments WHERE class_id = ? AND status = 'enrolled'
           AND user_id IN (${childIds.map(() => "?").join(",")}) LIMIT 1`,
        quiz.class_id, ...childIds
      );
      if (!linked) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const childIds = children.map((row) => row.student_id);
    rows = await all<AttemptReport>(
      `SELECT a.id, u.name AS student_name, a.score, a.max_score, a.status, a.submitted_at,
         (SELECT r.body FROM records r WHERE r.app = 'assessment_feedback' AND r.title = a.id AND r.status = 'active' LIMIT 1) AS feedback
       FROM attempts a JOIN users u ON u.id = a.user_id
       WHERE a.quiz_id = ? AND a.user_id IN (${childIds.map(() => "?").join(",")}) AND a.status != 'in_progress'
       ORDER BY COALESCE(a.submitted_at, a.started_at) DESC`,
      quiz.id, ...childIds
    );
  } else {
    return NextResponse.json({ error: "Only the assessment owner, a school administrator, the student or a verified guardian can export results." }, { status: 403 });
  }

  const header = ["Student", "Assessment", "Score", "Maximum", "Percent", "Status", "Submitted at", "Feedback"];
  const lines = rows.map((row) => [
    row.student_name,
    quiz.title,
    row.score,
    row.max_score,
    row.max_score > 0 ? Math.round((row.score / row.max_score) * 100) : "",
    row.status,
    row.submitted_at || "",
    row.feedback || "",
  ]);
  const csv = [header.map(csvEscape).join(","), ...lines.map((line) => line.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, quiz.school_id, "quiz.report.export", quiz.id, { rows: lines.length, scope: owner ? "class" : user.role });
  const safeTitle = quiz.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60) || "assessment";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-${safeTitle}-results.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
