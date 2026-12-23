import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

export const runtime = "nodejs";

type Assignment = { id: string; class_id: string; school_id: string; title: string; teacher_id: string };
type Group = { id: string; title: string; status: string; meta: string | null; updated_at: string };
type Student = { id: string; name: string; email: string };

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id) return NextResponse.json({ error: "A school account is required." }, { status: 403 });
  const { id } = await params;
  const assignment = await one<Assignment>(
    `SELECT a.id, a.class_id, a.school_id, a.title, c.teacher_id
     FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.id = ?`,
    id
  );
  if (!assignment || assignment.school_id !== user.school_id) {
    return NextResponse.json({ error: "Assignment not found." }, { status: 404 });
  }
  if (assignment.teacher_id !== user.id && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "Only the class teacher or a school administrator can export groups." }, { status: 403 });
  }
  const [groups, roster] = await Promise.all([
    all<Group>(
      `SELECT id, title, status, meta, updated_at FROM records
       WHERE app = 'assignment_group' AND school_id = ?
         AND (meta::jsonb ->> 'assignment_id') = ? ORDER BY created_at`,
      assignment.school_id, assignment.id
    ),
    all<Student>(
      `SELECT u.id, u.name, u.email FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled' ORDER BY u.name`,
      assignment.class_id
    ),
  ]);
  const names = new Map(roster.map((student) => [student.id, student.name]));
  const header = ["Group", "Assignment", "Status", "Members", "Member count", "Reviewer", "Review note", "Updated"];
  const rows = groups.map((group) => {
    let meta: { member_ids?: string[]; reviewed_by_name?: string; review_note?: string } = {};
    try { meta = JSON.parse(group.meta || "{}"); } catch {}
    const members = (meta.member_ids || []).map((memberId) => names.get(memberId) || "Former student");
    return [group.title, assignment.title, group.status, members.join("; "), members.length, meta.reviewed_by_name || "", meta.review_note || "", group.updated_at];
  });
  const csv = [header, ...rows].map((row) => row.map(csvEscape).join(",")).join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "assignment.group.report", assignment.id, { groups: groups.length });
  const filename = `group-assignment-${assignment.id.replace(/[^A-Za-z0-9_-]+/g, "-")}.csv`;
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
