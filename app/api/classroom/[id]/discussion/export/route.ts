import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";

function csvEscape(value: unknown): string {
  let s = String(value ?? "");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csvResponse(header: string[], rows: Array<Array<string | number>>, filename: string) {
  const csv = [header.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { id } = await context.params;
  const cls = await one<{ id: string; name: string; school_id: string; teacher_id: string }>(
    "SELECT id, name, school_id, teacher_id FROM classes WHERE id = ?", id
  );
  if (!cls || cls.school_id !== user.school_id) return NextResponse.json({ error: "Class not found" }, { status: 404 });
  const coTeacher = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", id, user.id);
  if (cls.teacher_id !== user.id && !coTeacher && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "Only class staff can export discussions" }, { status: 403 });
  }
  const rows = await all<{
    title: string; category: string; status: string; visibility: string; meta: string | null;
    owner_name: string; created_at: string; replies: number;
  }>(
    `SELECT r.title, r.subtitle AS category, r.status, r.visibility, r.meta, u.name AS owner_name, r.created_at,
       (SELECT COUNT(*)::int FROM records p WHERE p.app = 'class_discussion_post'
          AND (p.meta::jsonb ->> 'topic_id') = r.id) AS replies
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'class_discussion_topic' AND r.school_id = ? AND (r.meta::jsonb ->> 'class_id') = ?
     ORDER BY r.created_at DESC`, cls.school_id, id
  );
  const filename = `${cls.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "class"}-discussions.csv`;
  return csvResponse(
    ["Title", "Category", "Status", "Audience", "Pinned", "Locked", "Archived", "Replies", "Author", "Created"],
    rows.map((row) => {
      let meta: { pinned?: boolean; locked?: boolean; archived?: boolean } = {};
      try { meta = JSON.parse(row.meta || "{}"); } catch {}
      return [row.title, row.category || "", row.status, row.visibility, meta.pinned ? "yes" : "no",
        meta.locked ? "yes" : "no", meta.archived ? "yes" : "no", row.replies, row.owner_name, row.created_at];
    }),
    filename
  );
}
