import { NextResponse } from "next/server";
import { canAccessStudent, getCurrentUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { parseJsonObject } from "@/lib/accessibility";

export const dynamic = "force-dynamic";

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvResponse(header: string[], rows: Array<Array<string | number>>, filename: string) {
  const csv = [header.map(cell).join(","), ...rows.map((row) => row.map(cell).join(","))].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id) return NextResponse.json({ error: "A school account is required" }, { status: 403 });
  if (!isStaff(user) || user.role === "district_admin") {
    return NextResponse.json({ error: "Staff access is required for an accommodation report" }, { status: 403 });
  }
  const admin = isSchoolAdmin(user) || user.role === "counselor";
  const records = await all<{
    id: string; title: string; subtitle: string; body: string | null; status: string;
    meta: string | null; updated_at: string; owner_name: string | null;
  }>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.meta, r.updated_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'accommodation' AND r.school_id = ?
     ORDER BY r.updated_at DESC LIMIT 1000`,
    user.school_id
  );
  const allowed: typeof records = [];
  for (const record of records) {
    const meta = parseJsonObject(record.meta);
    const studentId = String(meta.student_id || "");
    if (!studentId) continue;
    if (admin || (await canAccessStudent(user, studentId))) allowed.push(record);
  }
  const out = allowed.map((record) => {
    const meta = parseJsonObject(record.meta);
    return [
      String(meta.student_name || ""),
      String(meta.type_label || record.subtitle || ""),
      Number(meta.extra_minutes) || 0,
      record.status,
      String(meta.start_date || ""),
      String(meta.end_date || ""),
      String(meta.quiz_title || ""),
      record.body || "",
      (Array.isArray(meta.shared_with) ? meta.shared_with.length : 0),
      record.owner_name || "",
      record.updated_at,
    ];
  });
  await logAudit(user.id, user.school_id, "accessibility.accommodation.report", "csv", { rows: out.length });
  return csvResponse(
    ["Student", "Support", "Extra minutes", "Status", "Start", "End", "Assessment", "Details", "Shared with", "Created by", "Updated"],
    out,
    `schoolink-accommodations-${new Date().toISOString().slice(0, 10)}.csv`
  );
}
