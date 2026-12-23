import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = {
  id: string; subject: string; type: string; class_name: string | null; creator_name: string | null;
  created_at: string; message_count: number; flagged_count: number; last_at: string | null;
};

function csv(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !isStaff(user) || user.role === "district_admin") {
    return NextResponse.json({ error: "A staff school account is required." }, { status: 403 });
  }
  const admin = isSchoolAdmin(user);
  const scope = admin
    ? "t.school_id = ?"
    : `t.school_id = ? AND (t.created_by = ? OR EXISTS (SELECT 1 FROM thread_members tm WHERE tm.thread_id = t.id AND tm.user_id = ?)
       OR (t.class_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM classes c2 WHERE c2.id = t.class_id AND (c2.teacher_id = ?
           OR EXISTS (SELECT 1 FROM enrollments e2 WHERE e2.class_id = c2.id AND e2.user_id = ? AND e2.role = 'co_teacher')))))`;
  const args: unknown[] = admin ? [user.school_id] : [user.school_id, user.id, user.id, user.id, user.id];
  const rows = await all<Row>(
    `SELECT t.id, t.subject, t.type, t.created_at, c.name AS class_name, u.name AS creator_name,
       (SELECT COUNT(*)::int FROM messages m WHERE m.thread_id = t.id) AS message_count,
       (SELECT COUNT(*)::int FROM messages m WHERE m.thread_id = t.id AND m.flagged = 1) AS flagged_count,
       (SELECT MAX(m.created_at) FROM messages m WHERE m.thread_id = t.id) AS last_at
     FROM threads t LEFT JOIN users u ON u.id = t.created_by LEFT JOIN classes c ON c.id = t.class_id
     WHERE ${scope}
     ORDER BY COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.thread_id = t.id), t.created_at) DESC
     LIMIT 1000`,
    ...args
  );
  const header = ["Subject", "Type", "Class", "Creator", "Messages", "Flagged", "Created", "Last activity"];
  const lines = [
    header.map(csv).join(","),
    ...rows.map((row) => [row.subject, row.type, row.class_name || "", row.creator_name || "", row.message_count, row.flagged_count, row.created_at, row.last_at || ""].map(csv).join(",")),
  ];
  await logAudit(user.id, user.school_id, "connect.report.export", "csv", { rows: rows.length, schoolWide: admin });
  return new NextResponse(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-connect-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
