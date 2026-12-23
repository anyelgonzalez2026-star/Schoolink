import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = {
  id: string; title: string; status: string; body: string | null; updated_at: string;
  class_id: string | null; due_at: string | null; owner_name: string; class_name: string | null; responses: number;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !["teacher", "admin", "principal", "it_admin"].includes(user.role)) {
    return NextResponse.json({ error: "A staff account is required for this report." }, { status: 403 });
  }
  const admin = isSchoolAdmin(user) || user.role === "it_admin" ? 1 : 0;
  const rows = await all<Row>(
    `SELECT r.id, r.title, r.status, r.body, r.updated_at,
       (r.meta::jsonb ->> 'class_id') AS class_id, (r.meta::jsonb ->> 'due_at') AS due_at,
       u.name AS owner_name, c.name AS class_name,
       (SELECT COUNT(*)::int FROM record_responses rr WHERE rr.record_id = r.id) AS responses
     FROM records r JOIN users u ON u.id = r.owner_id
     LEFT JOIN classes c ON c.id = (r.meta::jsonb ->> 'class_id')
     WHERE r.school_id = ? AND r.app = 'practice_activity' AND (r.meta::jsonb ->> 'subject') = 'science'
       AND (r.owner_id = ? OR ? = 1)
     ORDER BY r.updated_at DESC LIMIT 500`,
    user.school_id, user.id, admin
  );
  const header = ["Title", "Class", "Owner", "Status", "Due", "Responses", "Instructions", "Updated"];
  const lines = rows.map((row) => [row.title, row.class_name || "", row.owner_name, row.status, row.due_at || "", row.responses, row.body || "", row.updated_at]);
  const csv = [header.map(csvEscape).join(","), ...lines.map((line) => line.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "practice.report", "science", { rows: rows.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-science-practice-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
