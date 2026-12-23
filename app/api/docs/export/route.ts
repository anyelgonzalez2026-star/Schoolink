import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import type { DocRow } from "@/components/productivity/access";

export const runtime = "nodejs";

type ReportRow = DocRow & { owner_name: string; revisions: number; comments: number };

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function words(html: string): number {
  return (html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim().split(/\s+/).filter(Boolean).length;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required for a document report." }, { status: 403 });
  }
  const broadAccess = ["admin", "principal", "it_admin", "librarian", "counselor"].includes(user.role) ? 1 : 0;
  const rows = await all<ReportRow>(
    `SELECT d.*, u.name AS owner_name,
       (SELECT COUNT(*)::int FROM doc_revisions r WHERE r.doc_id = d.id) AS revisions,
       (SELECT COUNT(*)::int FROM records c WHERE c.app = 'doc_comment' AND c.school_id = d.school_id
          AND (c.meta::jsonb ->> 'doc_id') = d.id) AS comments
     FROM docs d JOIN users u ON u.id = d.owner_id
     LEFT JOIN classes c ON c.id = d.class_id AND c.school_id = d.school_id
     WHERE d.school_id = ?
       AND (
         d.owner_id = ? OR ? = 1 OR d.visibility = 'school'
         OR (d.visibility = 'class' AND c.id IS NOT NULL AND (
           c.teacher_id = ?
           OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ? AND e.status = 'enrolled')
           OR EXISTS (
             SELECT 1 FROM parent_links pl JOIN enrollments pe ON pe.user_id = pl.student_id AND pe.class_id = c.id AND pe.status = 'enrolled'
             WHERE pl.parent_id = ? AND pl.status = 'verified'
           )
         ))
         OR EXISTS (
           SELECT 1 FROM records s
           WHERE s.app = 'doc_share' AND s.school_id = d.school_id AND s.status = 'active'
             AND (s.meta::jsonb ->> 'doc_id') = d.id
             AND (s.meta::jsonb ->> 'user_id') = ?
         )
       )
     ORDER BY d.updated_at DESC LIMIT 500`,
    user.school_id, user.id, broadAccess, user.id, user.id, user.id, user.id
  );
  const header = ["Title", "Owner", "Access", "Class", "Words", "Versions", "Comments", "Created", "Updated"];
  const csvRows = rows.map((row) => [
    row.title, row.owner_name, row.visibility, row.class_id || "", words(row.content), row.revisions, row.comments, row.created_at, row.updated_at,
  ]);
  const csv = [header.map(csvEscape).join(","), ...csvRows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "doc.report.export", "csv", { rows: csvRows.length, schoolWide: broadAccess === 1 });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-docs-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
