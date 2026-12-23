import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

function csvEscape(value: unknown): string {
  let s = String(value ?? "");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const assignment = await one<{
    id: string; class_id: string; school_id: string; title: string; points: number; due_at: string | null; teacher_id: string;
  }>(
    `SELECT a.id, a.class_id, a.school_id, a.title, a.points, a.due_at, c.teacher_id
     FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.id = ?`,
    id
  );
  if (!assignment) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!user.school_id || user.school_id !== assignment.school_id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (assignment.teacher_id !== user.id && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "Only the class teacher or a school administrator can export this sheet" }, { status: 403 });
  }

  const rows = await all<{
    name: string; status: string | null; submitted_at: string | null; grade: number | null; feedback: string | null;
  }>(
    `SELECT u.name, s.status, s.submitted_at, s.grade, s.feedback
     FROM enrollments e JOIN users u ON u.id = e.user_id
     LEFT JOIN submissions s ON s.student_id = u.id AND s.assignment_id = ?
     WHERE e.class_id = ? AND e.role = 'student'
     ORDER BY u.name`,
    assignment.id, assignment.class_id
  );

  const header = ["Student", "Status", "Submitted at", "Late", "Grade", "Maximum", "Percent", "Feedback"];
  const lines = rows.map((row) => {
    const late = row.submitted_at && assignment.due_at ? new Date(row.submitted_at) > new Date(assignment.due_at) : false;
    const percent = row.grade != null && assignment.points > 0 ? Math.round((row.grade / assignment.points) * 100) : "";
    return [
      row.name,
      row.status || "not submitted",
      row.submitted_at || "",
      late ? "yes" : "no",
      row.grade ?? "",
      assignment.points,
      percent,
      row.feedback || "",
    ];
  });
  const csv = [header.map(csvEscape).join(","), ...lines.map((line) => line.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "assignment.report.export", assignment.id, { rows: lines.length });

  const safeTitle = assignment.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60) || "assignment";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-${safeTitle}-grades.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
