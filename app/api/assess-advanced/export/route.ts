import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";

const APPS: Record<string, string> = {
  workflow: "assessment_workflow",
  analysis: "assessment_analysis",
  progress: "student_progress_report",
};

function cell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!user.school_id || !isStaff(user)) return NextResponse.json({ error: "School staff access is required." }, { status: 403 });
  const type = new URL(request.url).searchParams.get("type") || "workflow";
  const app = APPS[type];
  if (!app) return NextResponse.json({ error: "Unknown export type." }, { status: 400 });
  const rows = await all<{ id: string; owner_id: string; title: string; subtitle: string | null; status: string; meta: string | null; updated_at: string; owner_name: string | null }>(
    `SELECT r.id, r.owner_id, r.title, r.subtitle, r.status, r.meta, r.updated_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    app, user.school_id
  );
  const admin = isSchoolAdmin(user);
  const visible = rows.filter((row) => {
    if (row.owner_id === user.id || admin) return true;
    try { return (JSON.parse(row.meta || "{}").shared_with || []).includes(user.id); } catch { return false; }
  });
  const header = type === "progress"
    ? ["Student report", "Class", "Status", "Grade average", "Graded work", "Attendance", "Days", "Missing", "Quiz average", "Quiz attempts", "Review note", "Owner", "Updated"]
    : type === "analysis"
      ? ["Analysis", "Scope", "Status", "Attempts", "Average score", "Students", "Graded work", "Grade average", "Review note", "Owner", "Updated"]
      : ["Workflow", "Assignment", "Status", "Criteria", "Passing score", "Late penalty", "Applications", "Review note", "Owner", "Updated"];
  const body = visible.map((row) => {
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(row.meta || "{}"); } catch { meta = {}; }
    const metrics = (meta.metrics || {}) as Record<string, unknown>;
    if (type === "progress") return [row.title, row.subtitle || "", row.status, metrics.grade_average ?? "", metrics.graded_submissions ?? "", metrics.attendance_rate ?? "", metrics.attendance_days ?? "", metrics.missing_assignments ?? "", metrics.quiz_average ?? "", metrics.quiz_attempts ?? "", meta.review_note || "", row.owner_name || "", row.updated_at];
    if (type === "analysis") return [row.title, row.subtitle || "", row.status, metrics.attempts ?? 0, metrics.average_score ?? "", metrics.students ?? 0, metrics.graded_submissions ?? 0, metrics.grade_average ?? "", meta.review_note || "", row.owner_name || "", row.updated_at];
    const criteria = Array.isArray(meta.criteria) ? meta.criteria as Array<{ label?: string; points?: number }> : [];
    return [row.title, row.subtitle || "", row.status, criteria.map((item) => `${item.label}:${item.points}`).join("; "), meta.passing_score ?? "", meta.late_penalty ?? "", Array.isArray(meta.applications) ? meta.applications.length : 0, meta.review_note || "", row.owner_name || "", row.updated_at];
  });
  const csv = [header, ...body].map((line) => line.map(cell).join(",")).join("\n") + "\n";
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="assessment-${type}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
