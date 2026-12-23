import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = {
  id: string;
  title: string;
  subject: string | null;
  level: string | null;
  published: number;
  owner_name: string;
  lesson_count: number;
  learners: number;
  completions: number;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !["teacher", "admin", "principal"].includes(user.role)) {
    return NextResponse.json({ error: "Only a teacher or school administrator can export Academy courses." }, { status: 403 });
  }
  const schoolWide = isSchoolAdmin(user);
  const rows = await all<Row>(
    `SELECT c.id, c.title, c.subject, c.level, c.published, u.name AS owner_name,
       (SELECT COUNT(*)::int FROM lessons l WHERE l.course_id = c.id) AS lesson_count,
       (SELECT COUNT(DISTINCT lp.user_id)::int FROM lesson_progress lp
          JOIN lessons l ON l.id = lp.lesson_id WHERE l.course_id = c.id AND lp.status = 'completed') AS learners,
       (SELECT COUNT(*)::int FROM lesson_progress lp
          JOIN lessons l ON l.id = lp.lesson_id WHERE l.course_id = c.id AND lp.status = 'completed') AS completions
     FROM courses c JOIN users u ON u.id = c.owner_id
     WHERE c.school_id = ? AND (? = 1 OR c.owner_id = ?)
     ORDER BY c.title`,
    user.school_id, schoolWide ? 1 : 0, user.id
  );
  const header = ["Course", "Subject", "Level", "Status", "Owner", "Lessons", "Learners", "Completed lessons"];
  const csvRows = rows.map((row) => [
    row.title,
    row.subject || "",
    row.level || "",
    row.published ? "published" : "draft",
    row.owner_name,
    row.lesson_count,
    row.learners,
    row.completions,
  ]);
  const csv = [header.map(csvEscape).join(","), ...csvRows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "course.report.export", "csv", {
    rows: csvRows.length,
    schoolWide,
  });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-academy-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
