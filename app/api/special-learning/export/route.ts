import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

const STAFF_ROLES = ["teacher", "assistant", "counselor", "admin", "principal"];

type Row = {
  title: string;
  student_name: string | null;
  category: string | null;
  status: string;
  owner_name: string;
  updated_at: string;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !STAFF_ROLES.includes(user.role)) {
    return NextResponse.json({ error: "Only authorized school staff can export support notes." }, { status: 403 });
  }
  const schoolWide = isSchoolAdmin(user) || user.role === "counselor";
  const rows = await all<Row>(
    `SELECT r.title, s.name AS student_name, r.subtitle AS category, r.status,
       u.name AS owner_name, r.updated_at
     FROM records r
     LEFT JOIN users u ON u.id = r.owner_id
     LEFT JOIN users s ON s.id = (r.meta::jsonb ->> 'student_id')
     WHERE r.app = 'special' AND r.school_id = ? AND (? = 1 OR r.owner_id = ?)
     ORDER BY r.updated_at DESC`,
    user.school_id, schoolWide ? 1 : 0, user.id
  );
  const header = ["Student", "Support area", "Status", "Note owner", "Updated"];
  const csvRows = rows.map((row) => [
    row.student_name || row.title,
    row.category || "",
    row.status,
    row.owner_name || "",
    row.updated_at,
  ]);
  const csv = [header.map(csvEscape).join(","), ...csvRows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "special.report.export", "csv", {
    rows: csvRows.length,
    schoolWide,
  });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-support-notes-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
